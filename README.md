# Comic Bubble Translator

A Firefox extension (Manifest V3) that translates comic speech bubbles in
place. It sends each page image to a local OpenAI-compatible vision model,
gets back the bubble boxes plus their translated text, and paints opaque
boxes over the original lettering. Nothing is uploaded anywhere except to the
model server you configure.

## Install

Either of these. The first is what you want while editing the code, the second
is permanent.

**Temporary (until Firefox restarts)**

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Press **Load Temporary Add-on…**.
3. Pick `manifest.json` in this directory.

**Permanent (signed build)**

Release Firefox only installs signed add-ons, so build one and install the
result with `about:addons → ⚙ → Install Add-on From File…`:

```sh
AMO_API_KEY=… AMO_API_SECRET=… \
  web-ext sign --source-dir . --channel unlisted \
  --api-key "$AMO_API_KEY" --api-secret "$AMO_API_SECRET"
```

The key pair comes from `https://addons.mozilla.org/developers/addon/api/key/`
(free account). `--channel unlisted` signs for self-install with no review
queue. AMO keys builds by extension ID **and version**, so bump `version` in
`manifest.json` before each signing run or the API answers
`Version x.y.z already exists`. The signed file lands in `web-ext-artifacts/`.

## First run

A new install has no model server: the endpoint and model fields start empty,
and no page is translated until both are filled in. The Options page opens by
itself when the extension installs — or updates — and finds either of them
missing. Until both are set, a page that scrolls into view carries a blue
`⚙ 需要設定 / Set up` badge in its top-right corner instead of a retry badge, and
clicking that badge opens the Options page too. Filling in both fields is the
whole job: open comic pages pick the server up without a reload.

## Configure

Open the add-on's **Options** page from `about:addons` (or the gear icon in
`about:debugging`), or press **Settings** in the toolbar popup.

| Setting | What it does |
| --- | --- |
| Endpoint | Base URL of your OpenAI-compatible server, without `/chat/completions`. Required; empty on a new install. |
| Model | Model name sent to that server. Required; empty on a new install. The datalist offers `vision-uncensored`, `vision`, `minicpm-v`, `uncensored`; any name the server accepts works. |
| Target language | Language the bubbles are rewritten into. |
| Max image edge | Longest edge in pixels the page image is downscaled to before it is sent. Smaller is faster and cheaper; below ~600 px small lettering starts to blur. |
| JPEG quality | Quality of that re-encode. |
| Box background / text colour | Colours of the covering boxes. |
| Font scale | Multiplier on the fitted text size. |

Every field saves as soon as you change it, and open comic pages re-render
from cache without a reload.

**Test server**, under the Model field, sends one minimal chat completion to
the endpoint as typed — a typo is caught before it is saved. It answers
`OK — <model> answered.`, `server answered HTTP <status>` (plus the server's own
error text when it sends one) when it replies but rejects the request, or
`cannot reach <url>: …` when nothing answers at all. A pass on an `http:`
endpoint carries a warning: the options page can reach it, an https comic page
cannot.

There is no field for an API key: a server that demands an `Authorization`
header is not supported. A hosted endpoint answers `HTTP 401`, the page shows
the retry badge, and its hover text names the status.

### Endpoint scheme and certificate trust

Use an **https** endpoint. The background page fetches the model server itself,
and Firefox blocks an `http://` fetch made from an `https://` comic page as
mixed content — every page then fails with `NetworkError` and shows the retry
badge.

If your server's certificate comes from a private CA, Firefox must trust that
CA: **Settings → Privacy & Security → View Certificates → Authorities →
Import**, select your CA certificate file, and tick "Trust this CA to identify
websites". Without it the https fetch fails the same way.

The toolbar popup holds the two settings worth reaching for: an on/off switch
for the current site's host, and the target language. It also shows the active
tab's page counts (translated / pending / failed), a button that drops the
cached translations for the pages currently in view, and a **Settings** button
that opens the Options page. While the settings are incomplete it says so at
the top, naming what is missing.

## Checking it works

With a comic open on any site, scroll one page at a time and confirm:

1. Boxes land on the bubbles, with the translated text inside them.
2. Clicking the left/right halves of the page still turns pages: the overlay
   must not eat the click.
3. With the site's own translator overlay also enabled, our opaque boxes
   cover its text rather than doubling it.
4. Scrolling back up is instant, with no new request in the browser console
   (that is a cache hit).
5. A cover page with no bubbles shows no badge and does not keep retrying.
6. Turning the site off in the popup removes every overlay without a reload.

A page that fails shows a `重试 / Retry` badge in its top-right corner;
clicking it drops the cached answer and asks again.

## Tests

```sh
npm test
```

Node 16.20 or newer, no dependencies. The tests cover the pure logic in
`lib/` — cache keys and LRU eviction, JSON repair in model replies, box
fitting, the language list, settings merge and unconfigured-state check, the
queue, candidate image selection, SHA-1 — plus a check that every path the
manifest names exists.

## Known limits

- **Text that lives in the DOM is out of scope.** Only page `<img>`s are
  translated. Sites that render lettering as HTML text (or that typeset the
  comic itself) are left alone.
- **Some image hosts refuse the background's fetch.** When a host answers 401
  or 403 — it disliked who was asking, usually the `moz-extension:` referer —
  the background asks the page to read the image instead, and a content
  script's fetch carries the page's own referer and cookies, which those hosts
  accept. A host that refuses for another reason (a dead URL, a server error)
  is not retried that way, and the page shows the retry badge. `blob:` and
  `data:` URLs always travel from the page, because they exist only there.

## License

MIT — see [LICENSE](LICENSE).
