# First-run configuration design

**Date:** 2026-12-12
**Status:** for approval
**Builds on:** `docs/specs/2026-12-12-firefox-comic-translator-design.md`

## Intent

The extension is signed and installable, but it is only usable by someone who
already knows this machine's model server. A new reader who installs the xpi
gets a dead endpoint, and the only thing they see is a red retry badge on every
page. Nothing tells them the extension needs a setting, and nothing points at
where to set it.

The owner wants it to work as a common plugin: a stranger installs it, is told
what to fill in, fills it in once, and gets a working translator.

## What happens today

- `lib/settings.js` defaults `endpoint` to `https://localhost:4443/v1` and
  `model` to `vision-uncensored`. Both are this machine's LAN values; nobody
  else has them.
- `background.js` `gate()` rejects a job only when translation is switched off,
  the site is switched off, or the URL cannot be fetched. An unreachable
  endpoint is not a gate: the job runs, `callModel` fails, the job is retried
  twice with backoff, and the page ends up `failed`.
- `content.js` shows every failure as the same `重试 / Retry` badge. The error
  text from the background is carried in the result message and never shown.
- `options.html` already has every setting, and the manifest declares
  `options_ui`, but nothing links to it: no gear in the popup, no
  `runtime.onInstalled` hook. The route is `about:addons` → gear → Settings.
- There is no way to check a setting. A wrong endpoint is discovered by
  scrolling a comic and watching badges pile up.

## Goals

- A fresh install says what is missing, in words, without the reader having to
  find a settings page first.
- One click from wherever the reader is (comic page, popup) to the settings
  page.
- The settings page can prove a server is reachable, so a typo is caught there
  rather than on a comic page.
- The reader's own configuration is never overwritten by an update.
- One click from a comic page reaches the settings page, and configuring the
  server from that tab makes the pages that failed while unconfigured translate
  without a reload.

## Non-goals

- Folder/batch translation (held separately, see the conversation of
  2026-12-12).
- Translating the extension's own UI strings.
- Importing or exporting settings.
- A guided multi-step wizard. One page with fields is enough.
- **An API key / `Authorization` header.** Nothing in the settings model or in
  `CT.buildBody` sends one today, so the extension targets a server you run
  yourself. A hosted endpoint that demands a key answers HTTP 401 and the reader
  sees that in the badge's hover text; the README says so plainly instead of
  pretending the case works.

## Constraints

- No dependencies, no build step, no ES modules: every file is a classic script
  that exports onto `globalThis.CT` (`lib/ns.js`).
- Nothing in `lib/` may touch `document`, `window`, `navigator`, or `browser`.
  Decision logic that the browser code needs goes in `lib/` as a pure function
  and is covered by `node --test`.
- Firefox ignores `background.service_worker` (bug 1573659); the background runs
  from `background.scripts`.
- The existing message protocol and the 500-entry cache stay as they are.

## Approaches considered

**1. Keep a default endpoint, add a settings link.** Cheapest: one button in the
popup. Rejected — it leaves a wrong address as the default, so a stranger's
first run fails silently on a server they do not own, which is the failure this
design exists to remove.

**2. Default to `http://localhost:4000/v1`.** Right for someone running litellm
or Ollama on the same machine, wrong for everyone else, and `http` from an
`https` comic page is blocked as mixed content — the exact trap already fixed in
`c7f1226`. Rejected.

**3. No default endpoint; unconfigured is a named state.** Chosen. The extension
knows it is unconfigured, says so on the comic page and in the popup, opens the
settings page once on install, and refuses to spend a request until it is
filled. Costs the owner one re-entry of their own address (see "Migration").

## The design

### Unconfigured is one decision, in `lib/`

`lib/settings.js` defaults `endpoint` and `model` to the empty string, and
exports a pure predicate:

```js
CT.configProblem(settings) // → '' | 'model server' | 'model' | 'model server and model'
```

`mergeSettings` keeps treating an empty string as a real stored value, so
"cleared the field" and "never configured" are the same state.

### The background refuses to spend a request

`gate()` asks `CT.configProblem(settings)` first. A problem is a
`PermanentError` — no backoff, no retry — and the result message carries
`config: true` alongside `ok: false` and `err`, so the tab can tell "nobody is
configured" from "the translator failed".

### The comic page points at the fix

`content.js` keeps one badge style per state, as today, but a result with
`config: true` produces a **settings badge** instead of a retry badge: label
`⚙ 需要設定 / Set up`, and clicking it sends `{ type: 'openOptions' }` to the
background, which calls `browser.runtime.openOptionsPage()`. The content script
does not call `openOptionsPage` itself, so it needs no new API surface. The label
is one string for every kind of missing setting: it has to read at a glance from
the corner of a comic page, and the badge's `title` carries the precise reason.

The retry badge keeps its current behaviour. The error text from the background
becomes the badge's `title`, so hovering explains any failure, configured or
not.

**Unconfigured is decided per page, before any request.** A the reference site album tracks a
hundred images, and asking for each one while unconfigured costs a queue write, a
drain tick and a result broadcast for a job that cannot run. The content script
already holds the settings and re-reads them on every `settingsChanged`
broadcast, so `ask()` asks `CT.configProblem(settings)` first: a problem marks
that page as needing configuration, paints the settings badge, and returns
without sending. Every page the reader reaches therefore points at the fix, and
the extension spends nothing.

The background's gate stays as the backstop for a content script holding a stale
settings copy, and its `config: true` result flag is what turns that page's badge
from a retry badge into the settings badge.

Configuring the server from another tab recovers the page without a reload
through the path that already exists: `applySettings()` re-reads the settings and
calls `rekey()`, which re-asks every visible page that is not `done` via
`reportThenAsk(reask, true)` — and that `true` clears `askedKey`, so a page
holding a settings badge is asked again even though `ask()` would otherwise treat
a page the background already answered as answered.

### The popup says it plainly

The popup always shows a **Settings** button that calls
`browser.runtime.openOptionsPage()`, configured or not — a configured reader
wants the route too. When `CT.configProblem(settings)` is non-empty it also
shows a notice, in its own element rather than the progress line, because the
progress line is rewritten by a one-second poll:

| `configProblem` | notice |
|---|---|
| `model server` | `No model server set — open Settings to choose one.` |
| `model` | `No model name set — open Settings to fill it in.` |
| `model server and model` | the endpoint notice; the model field sits beside it |

The popup reads settings once today, so it gains a `settingsChanged` listener:
filling in the endpoint in the options tab has to clear the notice in a popup
that is already open.

### The settings page proves the server

- The endpoint and model fields are labelled required, and the endpoint hint
  states the `https` requirement and the private-CA case (already documented in
  the README's "Endpoint scheme and certificate trust").
- A **Test server** button posts one minimal `chat/completions` request from the
  options page itself and reports success or the error. It fetches directly: the
  options page is an extension page and `host_permissions` already covers
  `<all_urls>`, so no background message is needed.
- Testing does not save, and saving does not test. The fields keep committing on
  `change` exactly as today, and the probe uses the values as typed so a typo is
  caught before it is stored.

**The probe body is `max_tokens: 200`, not a tiny budget.** Measured on this
server on 2026-12-13: `max_tokens: 8` returns HTTP 200 with
`finish_reason: "length"` and `message.content` empty, because the model spends
its budget on a reasoning block first (`lib/prompt.js` records the same effect at
~1000 tokens on real pages). A probe that demanded answer text at 8 tokens would
call a healthy server broken. At 200 tokens the same call answers `OK` in 0.4 s.

**Success is HTTP 200 carrying a `choices` array**, whatever `finish_reason`
says: the probe proves reachability and that the model name resolves, not that
the model can follow an instruction. A non-200 reports the status plus the
server's own `error.message` when the body carries one — litellm answers HTTP 400
with `Invalid model name passed in model=…` for a wrong name, which is exactly
the sentence the reader needs. A network failure reports the URL it tried.

**An `http:` endpoint gets a warning with the success.** The options page is a
`moz-extension:` document, so it can reach an `http:` server that a comic page
served over `https` cannot — the failure already fixed in `c7f1226`. A passing
test on an `http:` endpoint therefore says so, rather than promising something the
comic page will not do.

### First run opens the settings page

`background.js` adds `browser.runtime.onInstalled`: when
`CT.configProblem(await readSettings())` is non-empty, open the options page.
Gated on the setting rather than on the install reason, so it fires on the first
run after an install *or* after a settings wipe, and never again once a server is
configured. An update that finds a configured extension opens nothing.

### Migration for this machine

The owner's stored settings already carry the LAN endpoint, so an update changes
nothing for them. Clearing the endpoint field is the way to see the new first-run
path.

`configProblem` tests emptiness only. A scheme-less or `http:` endpoint is
"configured" and stays configured: the predicate's job is "has anyone typed
anything here", and a wrong-but-present address is a different failure with a
different message, caught by the Test button and by the badge's hover text.

## Left to the builder

- How the Test button reports progress while the request is in flight.
- Test names and how `configProblem` cases are tabulated.
- Whether the README's Install section gains a "First run" subsection or the
  Configure section absorbs it.
