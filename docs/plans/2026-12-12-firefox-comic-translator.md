# Comic Bubble Translator (Firefox MV3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax to track progress.

**Goal:** A Firefox MV3 extension that finds speech bubbles in comic page images on any site, translates them with a LAN vision LLM, and paints the translation over the original text as the reader scrolls.

**Architecture:** MV3 extension, no build step, no dependencies. A content script finds comic-sized `<img>`s, watches them with `IntersectionObserver`, and asks the background context to translate each one; the background fetches the image bytes, downscales them, makes one `chat/completions` call to `vision-uncensored`, and caches the returned bubble boxes (fractions of the image) in `storage.local`. The content script renders one absolutely-positioned, `pointer-events: none` overlay layer per image with an opaque box and fitted text per bubble. All decision logic (parsing, geometry, cache keys, queue, prompt, predicates) lives in `lib/` as pure functions covered by `node --test`; the DOM and `browser.*` code stays thin.

**Tech Stack:** JavaScript (classic scripts, no modules), WebExtensions APIs (`storage`, `tabs`, `runtime`), `OffscreenCanvas`, `node --test`, Firefox 160. No npm dependencies, no bundler, no TypeScript.

**Spec:** `docs/specs/2026-12-12-firefox-comic-translator-design.md`

## Global Constraints

- Firefox 160, Manifest V3. Firefox ignores `background.service_worker` (bug 1573659), so the background is `background.scripts`; the manifest also names `service_worker` for Chrome, pointing at the same file.
- **No ES modules anywhere in extension code** — Firefox has no module content scripts and dynamic `import()` in content scripts is unreliable (bugs 1536094, 1803950). Every file is a classic script that attaches its exports to one global namespace object, `CT`, created by `lib/ns.js`. The manifest lists `lib/*.js` in dependency order before `background.js` / `content.js`; `popup.html` and `options.html` load them with ordered `<script src>` tags.
- `package.json` carries `"type": "module"` so the test files can use `import`; a lib file is valid ESM too (side-effect import, then read `globalThis.CT`), which is how the tests load it. Every file must be strict-mode safe: no undeclared assignments, no octal literals, no `with`.
- Nothing in `lib/` may touch `document`, `window`, `navigator`, or `browser`.
- Model server: `POST http://localhost:4000/v1/chat/completions`, model `vision-uncensored`, no `Authorization` header.
- `max_tokens` >= 1500 and `temperature: 0` on every vision call.
- Bubble boxes are fractions `x,y,w,h` in `0..1` of the image that was sent.
- Candidate thresholds: rendered >= 400 px on both edges, or natural >= 800 px on both edges.
- Sanity gates: keep an entry only if `0.001 <= w,h <= 0.6`, `x+w <= 1.02`, `y+h <= 1.02`, and `dst` is non-empty.
- Cache key: `sha1(url without query) + '|' + targetLang + '|' + model + '|' + maxEdge + '|p1'`.
- One vision request in flight globally; 120 s timeout per call; 2 retries with 1 s then 4 s backoff; failures are not cached.
- Overlay layer: `pointer-events: none`; only the retry badge takes clicks. Never wrap, replace, or re-parent the site's `<img>`.
- Default settings: `endpoint: http://localhost:4000/v1`, `model: vision-uncensored`, `targetLang: zh-TW` (正體中文), `enabled: true`, `siteEnabled: {}`, `maxEdge: 760`, `quality: 0.75`, `boxBg: #ffffff`, `boxFg: #111111`, `fontScale: 1`. `enabled` is the global master switch; `siteEnabled` is a `{host: false}` map of per-site opt-outs, so an absent host means enabled.
- No source-language setting: detection is always `auto`, and the model's per-page source language is not stored. (The spec's source-language option and cached source language are dropped — nothing reads them.)
- The manifest grows task by task: each task adds exactly the files it creates, so every path the manifest names exists at the end of every task. `test/manifest.test.js` enforces that.

## Message protocol

Fixed here because four surfaces share it. Messages are plain objects sent with `browser.runtime.sendMessage`; the background answers through `sendResponse` and also broadcasts `{type:'result', key, ok, boxes, err}` to the originating tab with `browser.tabs.sendMessage`, because the background context can unload before `sendResponse` lands.

| From | To | Message |
|---|---|---|
| content | background | `{type:'translate', key, url, order, tabId, bytes?}` — `bytes` is base64 JPEG for `blob:`/`data:` URLs the background cannot fetch |
| content | background | `{type:'progress', tabId, translated, pending, failed, visibleKeys}` — `visibleKeys` are the cache keys currently inside the viewport |
| content | background | `{type:'forget', key}` — drop one cache entry |
| popup | background | `{type:'progress', tabId}` -> `{translated, pending, failed}` |
| popup / options | background | `{type:'settings'}` -> settings object; `{type:'saveSettings', patch}` -> saved settings |
| background | tab | `{type:'result', key, ok, boxes?, err?}` |
| background | all tabs | `{type:'settingsChanged'}` |

Storage layout: `storage.local` -> `settings` (object), `cache:<key>` -> `{boxes, at}`, `cacheIndex` -> `[[key, at], …]` newest first. `storage.session` -> `queue` (array of `{key, url, order, tabId, tries}`), `progress:<tabId>` -> `{translated, pending, failed}`, `visible:<tabId>` -> array of keys.

## File structure

```
manifest.json          MV3 manifest; script lists grow with each task
package.json           {"type":"module"} + test script
lib/ns.js              creates globalThis.CT
lib/settings.js        LANGS, DEFAULTS, mergeSettings, langName, siteIsEnabled, toggleSite
lib/sha1.js            sync pure sha1 hex
lib/cache.js           normalizeUrl, cacheKey, lruEvict, PROMPT_VERSION
lib/parse.js           CT.ParseError, parseBoxes
lib/layout.js          paintedRect, pickOrientation, estimateFontSize
lib/prompt.js          buildPrompt, buildBody
lib/queue.js           enqueue, takeNext, dropUnseen
lib/candidates.js      isComicImage, isFetchableUrl
background.js          message router, queue drain, fetch->downscale->call, cache
content.js             candidate scan, IntersectionObserver, overlay, badges
content.css            overlay, box, badge styling
popup.html / popup.js  on/off for the site, target language, progress, clear page cache
options.html / options.js  endpoint, model, language, size/quality, colours, cache
test/*.test.js         one file per lib module + manifest check
README.md              load-temporary instructions, the reference site verification
```

---

### Task 1: Scaffold, namespace, settings

**Files:**
- Create: `package.json`, `manifest.json`, `lib/ns.js`, `lib/settings.js`, `test/settings.test.js`, `test/manifest.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `globalThis.CT` — the single namespace every later file reads from and writes to. `lib/ns.js` is `if (!globalThis.CT) globalThis.CT = {};` and is always the first script.
  - `CT.LANGS: Array<{code, name, model}>` — 12 entries, codes `zh-CN zh-TW en ja ko th id es fr de ru vi`.
  - `CT.DEFAULTS: {endpoint, model, targetLang, enabled, siteEnabled, maxEdge, quality, boxBg, boxFg, fontScale}` with the values from Global Constraints.
  - `CT.mergeSettings(stored) -> settings` — defaults overridden by any known key in `stored`; unknown keys ignored; `maxEdge`/`quality`/`fontScale` coerced with `Number()` and rejected if `NaN`; `siteEnabled` accepted only when it is a plain object.
  - `CT.langName(code) -> string` — the `model` field for that code, falling back to `'English'`.
  - `CT.siteIsEnabled(siteEnabled, host) -> boolean` — absent host means `true`.
  - `CT.toggleSite(map, host, on) -> map` — new object; `on === true` deletes the host entry.

- [ ] **Step 1: Write the failing settings tests**

`test/settings.test.js` imports `../lib/ns.js` then `../lib/settings.js` and reads `globalThis.CT`. Assert: `mergeSettings(undefined)` deep-equals `DEFAULTS`; `mergeSettings({model:'minicpm-v', bogus:1})` keeps every other default and has no `bogus` key; `mergeSettings({siteEnabled:{'a.com':false}}).siteEnabled` deep-equals `{'a.com':false}`; `mergeSettings({siteEnabled:'nope'}).siteEnabled` deep-equals `{}`; `mergeSettings({maxEdge:'500'}).maxEdge === 500`; `mergeSettings({maxEdge:'abc'}).maxEdge === 760`; `langName('zh-CN') === 'Simplified Chinese'`; `langName('zh-TW') === 'Traditional Chinese'`; `langName('zz') === 'English'`; `DEFAULTS.targetLang === 'zh-TW'`; `LANGS.length === 12` and every entry has all three fields; `siteIsEnabled({}, 'a.com') === true`; `siteIsEnabled({'a.com':false}, 'a.com') === false`; `siteIsEnabled(toggleSite({}, 'a.com', false), 'a.com') === false`; `siteIsEnabled(toggleSite({'a.com':false}, 'a.com', true), 'a.com') === true`.

- [ ] **Step 2: Run them, confirm they fail**

Run: `npm test`
Expected: FAIL — `test/settings.test.js` cannot resolve `../lib/settings.js`.

- [ ] **Step 3: Write `lib/ns.js` and `lib/settings.js`**

`LANGS[].model` is the name the prompt shows the model (`Simplified Chinese`, `Traditional Chinese`, `English`, `Japanese`, `Korean`, `Thai`, `Indonesian`, `Spanish`, `French`, `German`, `Russian`, `Vietnamese`); `LANGS[].name` is the native display name (`简体中文`, `繁體中文`, `English`, `日本語`, `한국어`, `ไทย`, `Bahasa Indonesia`, `Español`, `Français`, `Deutsch`, `Русский`, `Tiếng Việt`). Each lib file starts with `if (!globalThis.CT) globalThis.CT = {};` (so it loads standalone under test) and ends by assigning its names onto `CT`.

- [ ] **Step 4: Write `package.json` and the first `manifest.json`**

`package.json`: `{"name":"comic-translator","private":true,"type":"module","scripts":{"test":"node --test test/"}}`.

`manifest.json` — only what exists so far: `manifest_version: 3`, `name: "Comic Bubble Translator"`, `version: "0.1.0"`, `description`, `permissions: ["storage","tabs"]`, `host_permissions: ["<all_urls>"]`. No `background`, `content_scripts`, `action`, or `options_ui` yet; later tasks add them along with their files.

- [ ] **Step 5: Write the manifest check and run all tests**

`test/manifest.test.js`: read and `JSON.parse` `manifest.json`; assert `manifest_version === 3`; collect every script/page path it references (`background.scripts`, `background.service_worker`, `content_scripts[].js`, `content_scripts[].css`, `action.default_popup`, `options_ui.page`) and assert each exists on disk; assert `background.scripts` and `content_scripts[0].js` both list `lib/ns.js` first when those keys are present.

Run: `npm test`
Expected: PASS (2 files).

- [ ] **Step 6: Commit**

```bash
git add package.json manifest.json lib/ns.js lib/settings.js test/settings.test.js test/manifest.test.js
git commit -m "feat: extension scaffold, CT namespace, and settings module"
```

---

### Task 2: sha1 and cache keys

**Review:** per-task — persisted format (the cache key and `cacheIndex` shape outlive the code that writes them)

**Files:**
- Create: `lib/sha1.js`, `lib/cache.js`, `test/sha1.test.js`, `test/cache.test.js`
- Modify: `manifest.json` (add `"background": {"scripts": ["lib/ns.js", "lib/settings.js", "lib/sha1.js", "lib/cache.js"]}`; Task 7 appends `background.js`)

**Interfaces:**
- Consumes: `CT` from `lib/ns.js`.
- Produces:
  - `CT.sha1(str) -> string` (40-char lowercase hex).
  - `CT.PROMPT_VERSION = 'p1'`.
  - `CT.normalizeUrl(url) -> string` — absolute URL with query and hash dropped and host lowercased, path kept as-is; `''` for an unparseable URL.
  - `CT.cacheKey({url, targetLang, model, maxEdge}) -> string`.
  - `CT.lruEvict(index, cap) -> string[]` — keys to delete so at most `cap` remain; `index` is newest-first and is not mutated.

- [ ] **Step 1: Write the failing sha1 tests**

`test/sha1.test.js` — `sha1('') === 'da39a3ee5e6b4b0d3255bfef95601890afd80709'`; `sha1('abc') === 'a9993e364706816aba3e25717850c26c9cd0d89d'`; `sha1('The quick brown fox jumps over the lazy dog') === '2fd4e1c67a2d28fced849ee1bb76e7391b93eb12'`; `sha1('a'.repeat(55))` and `sha1('a'.repeat(64))` each match `/^[0-9a-f]{40}$/` and differ from each other (padding across the 64-byte boundary); `sha1('日本語')` matches `/^[0-9a-f]{40}$/` (UTF-8, not UTF-16 code units).

- [ ] **Step 2: Run, confirm failure**

Run: `node --test test/sha1.test.js`
Expected: FAIL — cannot resolve `../lib/sha1.js`.

- [ ] **Step 3: Implement `sha1`**

Standard SHA-1 over UTF-8 bytes (`TextEncoder` is global in Node 16 and in both extension contexts). Sync, no dependencies.

- [ ] **Step 4: Write the failing cache tests**

`test/cache.test.js`:
- `normalizeUrl('http://Img.Cdn.Example.net/data/3373/41/001.jpg?verify=1797055200-abc') === 'http://img.cdn.example.net/data/3373/41/001.jpg'` — Review Focus 3: the reference site re-signs every URL, so the token must not reach the key.
- `cacheKey({url:'https://a/x.jpg?v=1', targetLang:'zh-CN', model:'vision-uncensored', maxEdge:760})` equals the same call with `v=2`, and differs from the same call with `model:'minicpm-v'`, with `maxEdge:512`, and with `targetLang:'en'`.
- `cacheKey({url:'not a url', targetLang:'en', model:'m', maxEdge:760})` returns a string and ends in `|en|m|760|p1`.
- `lruEvict([['a',3],['b',2],['c',1]], 2)` deep-equals `['c']`; `lruEvict([], 5)` and `lruEvict([['a',1]], 5)` deep-equals `[]`; the input array is unchanged (`deepStrictEqual` against a copy).

- [ ] **Step 5: Implement `lib/cache.js`, run tests**

Run: `node --test test/cache.test.js test/sha1.test.js`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add lib/sha1.js lib/cache.js test/sha1.test.js test/cache.test.js manifest.json
git commit -m "feat: sha1 and cache key/eviction logic"
```

---

### Task 3: Model reply parser

**Files:**
- Create: `lib/parse.js`, `test/parse.test.js`
- Modify: `manifest.json` (append `"lib/parse.js"` to `background.scripts`)

**Interfaces:**
- Consumes: `CT` from `lib/ns.js`.
- Produces:
  - `CT.ParseError` — an `Error` subclass, `instanceof Error` true.
  - `CT.parseBoxes(text) -> {boxes: Box[]}` where `Box = {x, y, w, h, src, dst}`. Throws `ParseError` when the reply holds no parseable array, or an array whose entries all fail the gates. Returns `{boxes: []}` for a valid empty array.

- [ ] **Step 1: Write the failing tests**

`test/parse.test.js`, with a `valid = {x:0.1,y:0.2,w:0.2,h:0.1,src:'あ',dst:'啊'}` fixture:
- Clean array of two valid entries -> both returned, `dst` intact, sorted reading order (`y` then `x`).
- Fenced reply (three backticks + `json` around the array) and prose-wrapped reply (`Here you go: […] hope that helps`) -> same result as clean.
- Truncated mid-object (`'[{"x":0.1,"y":0.1,"w":0.1,"h":0.1,"src":"a","ds'`) -> throws `ParseError`; the salvageable prefix is **not** returned half-written (Review Focus 1).
- `w: 0.95` (over the 0.6 gate) and `h: 0.0005` (under 0.001) -> dropped; if they were the only entries -> `ParseError`.
- `x: 0.9, w: 0.5` (overhang past 1.02) -> dropped.
- `dst: ''`, `dst` missing, `dst: '   '` -> dropped.
- `[]` -> `{boxes: []}` (Review Focus 5: a cover page is a real answer).
- `'I cannot read this image.'` -> `ParseError`.
- Numbers as strings (`"w": "0.1"`) -> accepted via `Number()`; a non-numeric `w` -> that entry dropped.
- 20 valid entries -> all 20 returned (the 15-entry cap is a prompt instruction, not a parser limit).

- [ ] **Step 2: Run, confirm failure**

Run: `node --test test/parse.test.js`
Expected: FAIL — cannot resolve `../lib/parse.js`.

- [ ] **Step 3: Implement `parseBoxes`**

Approach: strip code fences; take the substring from the first `[` to the last `]`; `JSON.parse` it. If that throws, fall back to per-object extraction with `/\{[^{}]*\}/g` + `JSON.parse` per match, and accept the fallback only when the recovered objects all carry the six fields — otherwise a truncated tail would masquerade as a complete page. Then gate, coerce, clamp `x,y,w,h` into `[0,1]`, and sort.

- [ ] **Step 4: Run tests, confirm pass**

Run: `node --test test/parse.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/parse.js test/parse.test.js manifest.json
git commit -m "feat: tolerant parser for vision model bubble replies"
```

---

### Task 4: Geometry and text fitting

**Files:**
- Create: `lib/layout.js`, `test/layout.test.js`
- Modify: `manifest.json` (append `"lib/layout.js"` to `background.scripts`; Task 8 adds it to `content_scripts[0].js`)

**Interfaces:**
- Consumes: `CT` from `lib/ns.js`.
- Produces:
  - `CT.paintedRect({left, top, width, height, naturalWidth, naturalHeight, objectFit, objectPosition}) -> {left, top, width, height}` — the rect of the *visible* pixels, in the same coordinate space as the input. Any `objectFit` other than `contain`/`scale-down` returns the input unchanged; `scale-down` also caps the scale at 1; `objectPosition` is parsed as two percentages, defaulting to `50% 50%`.
  - `CT.pickOrientation(box) -> 'vertical' | 'horizontal'` — `'vertical'` when `h > w * 1.2`.
  - `CT.estimateFontSize({text, boxW, boxH, orientation, fontScale}) -> number` — starting size in px, integer, never below 6, never above 40, scaled by `fontScale`.

- [ ] **Step 1: Write the failing tests**

`test/layout.test.js`:
- `objectFit:'fill'` (and a missing `objectFit`) -> input rect returned unchanged.
- `objectFit:'contain'`, element 800x800 at `left:100, top:50`, natural 1000x1500, `objectPosition:'50% 50%'` -> `width:533, height:800`, `left` offset 133 from the input `left`, `top` unchanged.
- Same but `objectPosition:'0% 0%'` -> `left`/`top` unchanged, size 533x800.
- `objectFit:'scale-down'`, element 2000x2000, natural 400x300 -> 400x300 (no upscaling).
- `pickOrientation({w:0.1,h:0.4}) === 'vertical'`; `pickOrientation({w:0.4,h:0.1}) === 'horizontal'`; `pickOrientation({w:0.2,h:0.2}) === 'horizontal'`.
- `estimateFontSize`: longer text -> smaller; larger box -> larger; a tall narrow box with `orientation:'vertical'` gives the same size as the mirrored wide box with `'horizontal'`; every result is an integer in `[6, 40]`; `fontScale: 2` on a huge box still returns <= 40; `fontScale: 0.5` returns <= the `fontScale: 1` result.

- [ ] **Step 2: Run, confirm failure**

Run: `node --test test/layout.test.js`
Expected: FAIL — cannot resolve `../lib/layout.js`.

- [ ] **Step 3: Implement `lib/layout.js`**

`estimateFontSize` is an area heuristic, not a measurement: `fs = sqrt((boxW * boxH) / max(1, units))` where `units` sums the text's width units (CJK 1, Latin 0.5) across the lines the text's own `\n` implies, and the content script shrinks the result in a measure loop. Keep it deterministic so the tests can compare relative sizes.

- [ ] **Step 4: Run tests, confirm pass**

Run: `node --test test/layout.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/layout.js test/layout.test.js manifest.json
git commit -m "feat: painted-rect and bubble text fitting geometry"
```

---

### Task 5: Prompt and request body

**Files:**
- Create: `lib/prompt.js`, `test/prompt.test.js`
- Modify: `manifest.json` (append `"lib/prompt.js"` to `background.scripts`)

**Interfaces:**
- Consumes: `CT.langName` from `lib/settings.js`.
- Produces:
  - `CT.buildPrompt(targetLangModelName) -> string`.
  - `CT.buildBody({settings, base64, prompt}) -> object` — the JSON body for `chat/completions`.

- [ ] **Step 1: Write the failing tests**

`test/prompt.test.js`:
- `buildPrompt('Simplified Chinese')` contains `ONLY a JSON array`, `Simplified Chinese`, the literal keys `"x"`, `"y"`, `"w"`, `"h"`, `"src"`, `"dst"`, the word `fractions`, and `sound effects`.
- `buildBody({settings: mergeSettings(), base64: 'QUJD', prompt: 'P'})` -> `model === 'vision-uncensored'`, `temperature === 0`, `max_tokens >= 1500`, `messages[0].content[0].type === 'text'`, `messages[0].content[0].text === 'P'`, `messages[0].content[1].image_url.url === 'data:image/jpeg;base64,QUJD'`.
- `buildBody` with `settings.targetLang` set to `'en'` and `prompt: buildPrompt(langName('en'))` puts `English` and not `Simplified Chinese` in the body text.

- [ ] **Step 2: Run, confirm failure**

Run: `node --test test/prompt.test.js`
Expected: FAIL — cannot resolve `../lib/prompt.js`.

- [ ] **Step 3: Implement `lib/prompt.js`**

The prompt is the one verified in the spike, widened: one comic page; find every speech bubble, thought bubble and narration box; reply with ONLY a JSON array, no markdown, no prose; per entry `{"x":0.0,"y":0.0,"w":0.1,"h":0.1,"src":"original text","dst":"translation in <target>"}`; `x,y,w,h` are fractions of the image (0..1) bounding the bubble; keep line breaks as `\n`; skip sound effects and meaningless lettering; at most 15 entries. Keep the array flat — no wrapper object.

- [ ] **Step 4: Run tests, confirm pass**

Run: `node --test test/prompt.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/prompt.js test/prompt.test.js manifest.json
git commit -m "feat: bubble-detection prompt and request body builder"
```

---

### Task 6: Queue and candidate predicates

**Review:** per-task — concurrency (one in-flight request, dedupe across tabs, resume after the background context unloads)

**Files:**
- Create: `lib/queue.js`, `lib/candidates.js`, `test/queue.test.js`, `test/candidates.test.js`
- Modify: `manifest.json` (append `"lib/queue.js"`, `"lib/candidates.js"` to `background.scripts`)

**Interfaces:**
- Consumes: `CT` from `lib/ns.js`.
- Produces:
  - `CT.Job` shape: `{key, url, order, tabId, tries}`.
  - `CT.enqueue(pending, job) -> Job[]` — unchanged if `key` is already queued; otherwise appended and re-sorted by `order` ascending. Never mutates `pending`.
  - `CT.takeNext(pending) -> [Job|null, Job[]]`.
  - `CT.dropUnseen(pending, visibleKeys) -> Job[]`.
  - `CT.isComicImage({renderedW, renderedH, naturalW, naturalH}) -> boolean` — thresholds from Global Constraints; a missing or zero metric is not a candidate.
  - `CT.isFetchableUrl(url) -> boolean` — `true` for `http:`/`https:`, `false` for `blob:`/`data:`/anything unparseable.

- [ ] **Step 1: Write the failing tests**

`test/queue.test.js`:
- `enqueue([], job)` deep-equals `[job]`; `enqueue([job], {...job, url:'other'})` has length 1 (same key deduped — Review Focus 4).
- `enqueue` with a lower `order` puts the new job first; the original array is unchanged (`deepStrictEqual` against a copy).
- `takeNext([])` deep-equals `[null, []]`; `takeNext([a,b])` deep-equals `[a, [b]]`.
- `dropUnseen([a,b,c], ['b'])` deep-equals `[b]`; `dropUnseen([a,b], [])` deep-equals `[]`.

`test/candidates.test.js`:
- `{renderedW:800, renderedH:600, naturalW:0, naturalH:0}` -> `true`; `{renderedW:300, renderedH:200, naturalW:1000, naturalH:1500}` -> `true` (natural-size rule); `{renderedW:300, renderedH:200, naturalW:100, naturalH:100}` -> `false`; all zero -> `false`; `undefined` metrics -> `false`.
- `isFetchableUrl('https://a/x.jpg')` and `'http://a/x.jpg'` -> `true`; `'blob:https://a/uuid'`, `'data:image/png;base64,AA'`, `'garbage'`, `''` -> `false`.

- [ ] **Step 2: Run, confirm failure**

Run: `node --test test/queue.test.js test/candidates.test.js`
Expected: FAIL — cannot resolve the modules.

- [ ] **Step 3: Implement both modules, run tests**

Run: `node --test test/queue.test.js test/candidates.test.js`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add lib/queue.js lib/candidates.js test/queue.test.js test/candidates.test.js manifest.json
git commit -m "feat: translation queue and comic-image candidate predicates"
```

---

### Task 7: Background context

**Review:** per-task — concurrency

**Files:**
- Create: `background.js`
- Modify: `manifest.json` (append `"background.js"` to `background.scripts`, and add `"service_worker": "background.js"`)

**Interfaces:**
- Consumes: `mergeSettings`, `langName`, `siteIsEnabled`; `cacheKey`, `lruEvict`, `PROMPT_VERSION`; `parseBoxes`, `ParseError`; `buildPrompt`, `buildBody`; `enqueue`, `takeNext`, `dropUnseen`; `isFetchableUrl`.
- Produces: the message protocol table; `storage.local` keys `settings`, `cache:<key>`, `cacheIndex`; `storage.session` keys `queue`, `progress:<tabId>`.

- [ ] **Step 1: Implement the message router**

`browser.runtime.onMessage.addListener` returning a promise for every `type` in the table. `translate` resolves `{ok:true, boxes, cached:true}` when the cache holds the key; otherwise it `enqueue`s into `storage.session.queue` and resolves `{ok:true, pending:true}` — the finished page always arrives as a `tabs.sendMessage` broadcast, so the content script never depends on `sendResponse` surviving a context unload (Review Focus 4). `settingsChanged` is broadcast after every `saveSettings`.

- [ ] **Step 2: Implement the pipeline**

`fetch(url, {credentials:'include'})` -> `blob()` -> `createImageBitmap` -> `OffscreenCanvas` with the long edge clamped to `settings.maxEdge` -> `convertToBlob({type:'image/jpeg', quality: settings.quality})` -> base64 from the `ArrayBuffer` (no `Buffer` in this context) -> `fetch(settings.endpoint + '/chat/completions', {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(buildBody({settings, base64, prompt: buildPrompt(langName(settings.targetLang))})), signal: AbortSignal.timeout(120000)})` -> `parseBoxes(json.choices[0].message.content)`. A `bytes` field on the request replaces fetch+downscale (the content script already sent JPEG bytes for `blob:`/`data:` URLs).

- [ ] **Step 3: Implement retry, drain, and cache write**

One in-flight job. Before each `takeNext`, `dropUnseen` the queue against the union of every `visible:<tabId>` array, so a page the reader scrolled past is dropped rather than paid for (the job already in flight finishes). On failure, `tries++` and re-queue with 1 s then 4 s delay; after the third failure broadcast `{ok:false, err}` and leave the cache untouched (Review Focus 6: a wrong port must surface, not silently do nothing). On success write `cache:<key> = {boxes, at: Date.now()}`, push the key onto the front of `cacheIndex`, `lruEvict` with cap 500, and delete the evicted `cache:` keys. On startup read `storage.session.queue` and drain it; each finished job pulls the next from the same array, so an unload mid-book resumes rather than loses work.

- [ ] **Step 4: Verify statically, then by hand in Firefox**

Run: `npm test`
Expected: PASS (no `lib/` regression), including `test/manifest.test.js` with `background.js` now referenced.

Run: `node --input-type=module -e "await import('./background.js')"`
Expected: FAIL with `ReferenceError: browser is not defined` — proof the file parses and that `browser` is its only external.

Firefox: `about:debugging` -> This Firefox -> Load Temporary Add-on -> `manifest.json`. Open `https://comic.example.test/slide-1`, then in the background console run
`browser.runtime.sendMessage({type:'translate', key:'manual-test', url:'<a real page_url from the network tab>', order:1, tabId:<tab id>})`
and confirm a `result` broadcast with >= 1 box within ~15 s, and that a second identical call returns `cached:true` instantly.

- [ ] **Step 5: Commit**

```bash
git add background.js manifest.json
git commit -m "feat: background queue, vision pipeline, and cache"
```

---

### Task 8: Content script and overlay

**Files:**
- Create: `content.js`, `content.css`
- Modify: `manifest.json` (add `content_scripts: [{matches:["<all_urls>"], js:[lib files in dependency order…, "content.js"], css:["content.css"], run_at:"document_idle", all_frames:true}]`)

**Interfaces:**
- Consumes: `isComicImage`, `isFetchableUrl`; `paintedRect`, `pickOrientation`, `estimateFontSize`; `cacheKey`; `mergeSettings`, `siteIsEnabled`; the message protocol.
- Produces: DOM classes `ct-ov` (layer), `ct-bx` (bubble), `ct-badge`, `ct-badge--busy`, `ct-badge--fail`; a `{type:'progress'}` report after every state change.

- [ ] **Step 1: Implement discovery**

Gate on `settings.enabled && siteIsEnabled(settings.siteEnabled, location.hostname)`; bail out of the whole script when the site is off. Scan at load and on every debounced (300 ms) `MutationObserver` batch over `document.documentElement` for `img` elements passing `isComicImage` on their current metrics; `IntersectionObserver` with `rootMargin: '150% 0px'` decides when to ask. A `WeakSet` of asked elements plus the cache key keeps repeat intersections free. On intersect send `{type:'translate', key, url, order, tabId}` where `order` is the element's distance from the viewport top, so the background's `order` sort is viewport-first. For `!isFetchableUrl(url)`, read the bytes first — `blob:` via `fetch(url).then(r => r.arrayBuffer())` then base64, `data:` by stripping the prefix — and send `bytes`. Keep a `Map<key, retries>` and re-ask after 30 s with no result, twice, then show the failed badge.

- [ ] **Step 2: Implement the overlay**

One `div.ct-ov` per image, appended to the image's nearest positioned ancestor (walk up with `getComputedStyle`) or `document.body` when there is none; `position:absolute` (`fixed` for the body case), `pointer-events:none`, `z-index: 2147483000`. Position it from `CT.paintedRect` fed `img.getBoundingClientRect()` minus the parent's rect and its `clientLeft`/`clientTop`, with the image's `object-fit` and `object-position`. Per box: `div.ct-bx` at `x*W, y*H, w*W, h*H` px, `background: settings.boxBg`, `color: settings.boxFg`, `writing-mode: vertical-rl` when `pickOrientation` says so, `font-size` from `estimateFontSize`, then the measure-and-shrink loop (`x 0.93`, floor 6 px, at most 20 iterations) and a grow step that widens the box up to 1.5x its width while staying inside the image rect when the text still overflows. `white-space: pre-wrap` so `\n` survives.

- [ ] **Step 3: Implement badges, relayout, and settings changes**

`ct-badge` in the image's top-right corner: `…` while pending, removed on success, `重试 / Retry` on failure with `pointer-events:auto` and a click that sends `{type:'forget', key}` then re-sends `translate`. Report `{type:'progress', tabId, translated, pending, failed, visibleKeys}` after every state change and on every debounced scroll, so the background can drop queued pages this tab no longer shows. Relayout on `resize`, passive `scroll` (rAF-throttled) and image `load`. On `{type:'settingsChanged'}`, re-read settings, re-key every overlay against the new `targetLang`, and re-render from cache.

- [ ] **Step 4: Verify on the target site**

Run: `npm test`
Expected: PASS, including `test/manifest.test.js` asserting `content_scripts[0].js[0] === 'lib/ns.js'` and that every listed path exists.

Firefox, temporary add-on, `https://comic.example.test/slide-1`, scroll one page at a time and confirm: (a) boxes land on bubbles; (b) clicking the left/right click-zones still turns pages — the layer must not eat the click (Review Focus 2); (c) with the site's own `.mtr-ov` translator enabled, our opaque boxes cover its text rather than doubling it; (d) scrolling back is instant with no new background request in the console (cache hit); (e) a cover page with no bubbles shows no badge and no retry loop (Review Focus 5); (f) the popup's on/off for `comic.example.test` removes every overlay without a reload.

- [ ] **Step 5: Commit**

```bash
git add content.js content.css manifest.json
git commit -m "feat: content script overlay with scroll-triggered translation"
```

---

### Task 9: Popup, options, README

**Files:**
- Create: `popup.html`, `popup.js`, `options.html`, `options.js`, `README.md`
- Modify: `manifest.json` (add `action.default_popup`, `options_ui.page`, `browser_specific_settings.gecko.id`)

**Interfaces:**
- Consumes: `LANGS`, `DEFAULTS`, `mergeSettings`, `siteIsEnabled`, `toggleSite`; the message protocol; `storage.local.cacheIndex`.
- Produces: nothing consumed by other tasks.

- [ ] **Step 1: Popup**

`popup.html` loads `lib/ns.js`, `lib/settings.js`, then `popup.js` with plain `<script src>` tags. A checkbox bound to `siteIsEnabled(settings.siteEnabled, tabHost)` writing through `toggleSite` + `{type:'saveSettings'}`; a `<select>` of `LANGS` bound to `settings.targetLang`; a progress line rendering `{translated, pending, failed}` from `{type:'progress', tabId}`; a "clear this page" button sending `{type:'forget', key}` for each key the tab reported. Get the tab with `browser.tabs.query({active:true, currentWindow:true})`.

- [ ] **Step 2: Options page**

One control per settings key: endpoint (text), model (text with a `<datalist>` of `vision-uncensored`, `vision`, `minicpm-v`, `uncensored`), target language (`LANGS`), max edge (number), quality (number, step 0.05), box background and text colour (`<input type=color>`), font scale (number, step 0.1). Save on `change` via `{type:'saveSettings', patch}` (which broadcasts `settingsChanged`). Below that: cache entry count from `cacheIndex.length` and a "clear cache" button that removes every `cache:` key plus `cacheIndex`.

- [ ] **Step 3: README**

Install (load temporary add-on from `about:debugging`), configuration (endpoint / model / language), the the reference site verification list from Task 8 Step 4, `npm test`, and the two known limits: comics whose text lives in the DOM are out of scope, and pages whose host blocks the background's image fetch fall back to content-script bytes only for `blob:`/`data:` URLs.

- [ ] **Step 4: Verify**

Run: `npm test`
Expected: PASS, including `test/manifest.test.js` now asserting every path the manifest names exists.

Firefox: open the popup on the the reference site tab and confirm the progress numbers move as pages translate; switch the target language to `English` and confirm the open page re-renders in English without a reload; open options, set the endpoint to `http://localhost:9999/v1`, reload the comic tab, and confirm every visible page reaches the retry badge rather than staying silent (Review Focus 6); restore the endpoint, clear the cache, and confirm pages re-request.

- [ ] **Step 5: Commit**

```bash
git add popup.html popup.js options.html options.js README.md manifest.json
git commit -m "feat: popup, options page, and install instructions"
```

---

## Review Focus

1. **A truncated model reply** (15 bubbles of CJK easily exceeds a small `max_tokens`) must surface as a failed page with a retry badge, never as a half-translated page — `test/parse.test.js`, Task 3.
2. **Click-to-advance readers** (the reference site's `.click-zone` layer) must keep working with our overlay on top: `pointer-events: none` everywhere but the badge — Task 8 Step 4(b), manual.
3. **Re-signed image URLs** (`?verify=…` changes per session) must still hit the cache, so a re-read never re-pays the GPU — `test/cache.test.js`, Task 2.
4. **Background unload mid-book** (idle kill with a 235-page queue): pending jobs resume from `storage.session`, and a key already queued is never enqueued twice — `test/queue.test.js`, Task 6, plus Task 7 Step 1.
5. **A page with no bubbles** (cover, credits, splash) is a successful empty answer: cached, no badge, no retry loop — `test/parse.test.js`, Task 3, plus Task 8 Step 4(e).
6. **An unreachable or wrong endpoint** must produce a visible failed state after retries, not silence — Task 7 Step 3 and Task 9 Step 4.
