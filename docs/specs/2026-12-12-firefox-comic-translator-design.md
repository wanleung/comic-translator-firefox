# Comic Bubble Translator — Firefox extension design

Date: 2026-12-12
Status: approved for planning

## Intent

Read foreign-language comics in the browser without leaving the page. The
extension finds the speech bubbles on each comic page image, translates them
with a vision LLM on the user's LAN, and paints the translation **over** the
original text, so the page reads as a translated comic. It must work on any
site, not just one.

First target site: `https://comic.example.test/slide-1`
(Japanese doujin, 235 pages). Target language: user-selectable, 正體中文
(`zh-TW`) by default.

## Why now

The user's LAN model server already does OCR + translation + bubble
localisation in a single fast call, which removes the OCR toolchain that made
this kind of extension awkward before.

## Goals

- Works on any site whose comic pages are `<img>` elements, with no per-site
  rules and no site list to maintain.
- Handles the reference site's lazy-loading slide reader out of the box.
- Translates automatically as the reader scrolls, one page at a time.
- Translation covers the original text in place; the art around bubbles is
  untouched.
- Re-reading a page is instant (cached), and a page never costs GPU time
  twice.
- No local install beyond the extension itself.

## Non-goals

- Translating text that lives in the DOM rather than in an image.
- AI colourisation, page re-layout, SFX lettering, export of translated
  images.
- Per-site adapters, content-script rules in the manifest, or a server
  component of our own.
- Cross-device sync of cache or settings.

## Anti-goals

- Burning the GPU on 235 pages the reader never reaches.
- A wall of boxes that hides the art or makes the page unreadable.
- Anything the user must run in a terminal (no Python helper, no native
  messaging host, no tesseract).
- Silent failure: if a page cannot be translated, the page says so.

## Constraints

- Model server: OpenAI-compatible `POST http://localhost:4000/v1/chat/completions`
  (uvicorn, no CORS headers needed — the extension fetches from its own
  origin with host permissions). Measured against the live server:
  - `vision-uncensored` — OCR + translation + bubble boxes in one call,
    2.3 s on a synthetic page, 7.1 s on a real 8-bubble the reference site page, boxes
    verified tight (8/8, 0 missed).
  - `minicpm-v` — misreads glyphs; `deepseek-ocr` — ignores the image.
  - `uncensored` — text-only, 0.6 s per translation.
  - Accepts `image_url` with a `data:image/jpeg;base64,…` URL; **no
    `Authorization` header is required**, so options need no API-key field.
  - `max_tokens` must be set explicitly and generously (≥1500 for a
    15-bubble page): a truncated reply is the likeliest parse failure. The
    model emits a `reasoning` block before the answer, which is why
    completion tokens run high; the parser reads the final content only.
  - Returned boxes are fractions of the image actually sent, so they are
    scale-invariant and need no transform back to original pixels.
- Firefox 160 on the user's machine; Manifest V3.
- Comic image hosts serve `http://` URLs from a different origin than the
  `https://` page. Fetching from the extension's background avoids both
  mixed-content blocking and canvas tainting (`toDataURL` throws on a
  cross-origin image drawn in the page). Verified: `img.cdn.example.net` returns
  `access-control-allow-origin: *` and does not check the referer.
- the reference site specifics found in the page source: the slide page contains no
  `<img>` at load; `reader.m.mini.js` fetches `/item-1`,
  calls `mReader.initData({page_url:[...235 urls...]})` and injects images
  into `#content` lazily. The site has its own server-side translator
  (`mtr.js`) that renders a `.mtr-ov` overlay of boxes stored as image
  **fractions** `x,y,w,h`; we reuse that geometry idea.

## Resolved in review

Answers folded in after a fresh-builder read of the first draft:

- **Message channel.** Content script → worker over `runtime.sendMessage`
  with a request id; the worker answers `{ok:true, boxes}` via
  `sendResponse` when it is still alive, and always also broadcasts
  `tabs.sendMessage({type:'result', id, …})`. The content script keeps a
  pending-id registry and re-asks after a 30 s timeout, which is what makes
  a worker restart recoverable rather than a lost page. The popup reads
  per-tab progress from `storage.session`.
- **Injection.** Static `content_scripts` entry on `<all_urls>`,
  `all_frames: true` (readers live in iframes), gated at runtime by the
  per-site enabled flag. `permissions: ["storage","tabs"]` plus
  `host_permissions: ["<all_urls>"]`. "No content-script rules in the
  manifest" meant no *per-site* rules, not no injection.
- **Overlay DOM.** Never wrap the site's `<img>` — that breaks site
  selectors, lazy-loaders and click handlers. The overlay layer is appended
  to the image's existing offset parent (or `document.body` with
  `position:fixed` tracking if there is none), `pointer-events: none` on the
  layer, `pointer-events: auto` only on the retry badge. the reference site's
  click-to-advance keeps working.
- **Cache key** = `sha1(url without query) + '|' + targetLang + '|' + model +
  '|' + maxEdge + '|p1'` (the `p1` is the prompt version). A page with zero
  bubbles is cached as a real result; a failed page is **not** cached, so
  retry re-requests. In-flight requests are deduped by key, so two tabs on
  the same book cost one call.
- **Sanity gates.** Entries are dropped unless `0.001 ≤ w,h ≤ 0.6` and the
  box lies inside the image; a page whose entries all get dropped, or whose
  reply is not parseable at all, is a **failure** (badge + retry), not an
  empty success. That is what keeps a hallucinated full-page box from
  blanking the art.
- **Languages** are a fixed list with display names and model-facing names
  (简体中文, 繁體中文, English, 日本語, 한국어, ไทย, Bahasa Indonesia, Español,
  Français, Deutsch, Русский, Tiếng Việt); the target name is interpolated
  into the prompt. Source stays `auto` — the model reports it back per page.
- **Unfetchable image URLs.** `blob:` and `data:` URLs are document-scoped,
  so the content script reads those bytes itself (canvas for `blob:`,
  decode for `data:`) and passes them to the worker; every other URL is
  fetched by the worker. One acquisition path per URL scheme, chosen by
  scheme, not by trial and error.
- **Tooling.** Plain JavaScript, ES modules, no build step and no bundler:
  `manifest.json` + `background.js` + `content.js` + `popup.*` +
  `options.*` + `lib/*.js` shared by import. Pure logic (JSON repair, box
  fitting, cache key, language list) lives in `lib/` so `node --test` can
  import it directly; nothing in `lib/` touches `document` or `browser`.

## Approaches considered

1. **Pure MV3 extension, one vision call per page, covering overlays.**
   Nothing to install; 2–8 s per page; boxes come from the model. **Chosen** —
   the spike shows the model's boxes are accurate enough that a separate OCR
   or segmentation stage buys nothing.
2. **Extension + local Python helper** (native messaging, tesseract OCR, then
   LLM translation). Faster and offline-capable OCR, but needs a resident
   service plus a binary the user must install, and tesseract is weakest
   exactly where this matters: segmenting bubbles on real art. Rejected for
   the no-terminal constraint.
3. **DOM-text only** (translate selectable text / alt text). Instant and free,
   but the reference site and most comic hosts ship bare `<img>`, so it does nothing on the
   pages that matter. Rejected.

## Architecture

```mermaid
flowchart LR
  CS[content script\nper page] -- observe / translate --> BG[background\nservice worker]
  BG -- queue, 1 at a time --> SRV[localhost:4000\nvision-uncensored]
  BG -- fetch image bytes --> CDN[comic image host]
  BG -- downscale 760px JPEG --> SRV
  BG -- boxes + translations --> CS
  CS -- absolutely positioned\noverlay divs --> IMG[page img]
  BG <--> CACHE[storage.local\ncache + settings]
```

### Content script

- `MutationObserver` on `document.documentElement` plus a scan at
  `document_idle` finds candidate images: `img` (and `source`/`background-image`
  only if trivial to add) whose rendered size is at least 400 px on both
  edges, or whose `naturalWidth`/`naturalHeight` are at least 800 px once
  loaded. Ads and icons fall below this.
- `IntersectionObserver` (rootMargin ~1.5 viewports ahead) decides *when* a
  candidate is worth paying for. On intersect, ask the background for a
  translation; on `document_idle` re-scan so lazily injected pages are picked
  up.
- Overlay: one `div` per image, `position:absolute` over the image's painted
  rect inside a `position:relative` wrapper (the image's parent, created if
  needed), sized in px from `getBoundingClientRect`. `object-fit: contain`
  and `scale-down` are corrected with `naturalWidth/Height` + `object-position`
  so boxes track the visible pixels, not the element box — the same correction
  the reference site's `mtr.js` makes.
- Per bubble: a `div` at `x,y,w,h` fractions of the image rect, opaque
  background, translated text inside. Font size is fitted by measuring and
  shrinking until the text fits; if it still overflows, the box is allowed to
  grow within the image bounds. `writing-mode: vertical-rl` is used when a
  box is taller than it is wide, which is most Japanese bubbles.
- Relayout on `resize`, `scroll`, and image `load`, throttled with
  `requestAnimationFrame`.
- the reference site ships its own server-side translator whose `.mtr-ov` boxes are
  Chinese regardless of our setting. Ours wins: no skip and no language
  matching — our layer sits above it at a higher z-index and its opaque
  boxes cover the site's text. No observer on the site's overlay is needed,
  because nothing here depends on it.
- Per-image status: a small corner badge while translating, and a visible
  "translation failed — retry" affordance on error.

### Background service worker

- Settings (defaults): endpoint `http://localhost:4000/v1`, model
  `vision-uncensored`, target language `正體中文` (`zh-TW`), source `auto`,
  enabled `true`, max image edge `760`, JPEG quality `0.75`, box background
  `#ffffff`, text colour `#111`, font scale `1`.
- Queue: one in-flight request globally, oldest viewport-first request next;
  requests for images far off-screen are dropped, not queued.
- Pipeline per image: `fetch(url)` → `createImageBitmap` → `OffscreenCanvas`
  downscale (long edge = max edge) → `convertToBlob({type:'image/jpeg'})` →
  base64 → one `chat/completions` call with `temperature: 0`.
- Cache key: `sha1(normalised url) + '|' + targetLang`, value = box array +
  source language + timestamp. Stored in `storage.local` with an LRU cap
  (~500 pages); `storage.local` is chosen over IndexedDB because the payloads
  are small JSON and the quota is generous.
- MV3 service workers die after 30 s idle. The queue therefore lives in
  `storage.session` and each request is idempotent (cache check first), so a
  worker restart resumes rather than loses work. Timeouts: 120 s per call,
  2 retries with backoff, then the page is marked failed.

### Prompt

Returns only a JSON array; no prose. Per bubble:
`{"x":0.0,"y":0.0,"w":0.1,"h":0.1,"src":"original text","dst":"translation"}`
with `x,y,w,h` as fractions of the image, `\n` preserved inside text, sound
effects skipped, capped at 15 entries per page. The parser must tolerate
markdown fences and stray prose around the array (the model occasionally adds
them) and drop entries whose numbers are out of range.

### Popup / options

- Popup: master on/off for the current site, target language, page status
  (n translated / n pending), clear this page's cache.
- Options page: endpoint, model, target language, source language, max edge,
  quality, box colours, font scale, cache size and a "clear cache" button.
- Settings live in `storage.sync` where size allows, `storage.local` for the
  cache.

## Left to the builder

- Exact prompt wording, and any wording that measurably improves box tightness.
- Candidate-image thresholds, if the 400/800 px defaults misfire on a site.
- Whether to also handle `background-image` pages (not needed for the reference site).
- Test layout and how much of the pure logic (JSON repair, box fitting, cache
  key) to cover; the extension itself is verified by hand in Firefox.

## Verification

- `about:debugging` → "Load Temporary Add-on" → open the the reference site slide URL →
  scroll: pages fill in one by one, boxes sit on bubbles, no double overlay
  with the site's own translator, scrolling back is instant (cache hit).
- Options page pointed at a wrong port → pages show the failed state, not a
  silent nothing.
- Pure-logic checks (JSON repair, fraction clamping, cache key) run under
  `node --test`; Firefox 160 is installed locally for the manual pass.
