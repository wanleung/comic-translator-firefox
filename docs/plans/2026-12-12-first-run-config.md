# First-run configuration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans (native) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax to track progress.

**Goal:** A fresh install tells the reader that no model server is configured, points them at the settings page in one click, and lets them prove the server answers from that page.

**Architecture:** "Is this extension configured?" is one pure function in `lib/settings.js`, read by the content script (which paints a settings badge instead of spending a request), the background (which refuses the job as a backstop), the popup (which says it in words and always offers Settings), and `runtime.onInstalled` (which opens Settings only while unconfigured). The options page gains a Test server button that calls the endpoint directly.

**Tech Stack:** JavaScript classic scripts on the `globalThis.CT` namespace, WebExtensions APIs (`storage`, `runtime`, `tabs`), `node --test` for `lib/`, real-browser verification with `web-ext run` for DOM code.

**Spec:** `docs/specs/2026-12-12-first-run-config-design.md`

## Global Constraints

- Firefox 160, Manifest V3. No dependencies, no build step, no TypeScript.
- **No ES modules in extension code.** Every file is a classic script that attaches exports to `globalThis.CT`; `package.json` carries `"type": "module"` only so `test/*.test.js` can `import` a lib file for its side effects and then read `globalThis.CT`.
- Nothing in `lib/` may touch `document`, `window`, `navigator`, or `browser`.
- Firefox ignores `background.service_worker` (bug 1573659); the background runs from `background.scripts`. Do not remove that list.
- The overlay layer stays `pointer-events: none`; only badges take a click.
- Test command: `npm test` (runs `node --test test/`, Node 16). Focused: `node --test test/settings.test.js`.
- Live check command (needs `DISPLAY=:1`): `~/.cache/ct-tools/node_modules/.bin/web-ext run --source-dir . --no-input --start-url <url>`.
- Commit by path (`git add <file>`), never `git add -A` or `-a`.

## Review Focus

- **Settings stored by an older version** (endpoint already saved): after the default flips to empty, that install must behave exactly as before and must not open the options page on update.
- **Endpoint set but the server is down or the address is wrong:** the page keeps the retry badge, never the settings badge, and the hover text carries the real error.
- **Endpoint set, model name wrong:** Test server must distinguish "server answered, it does not know that model" from "cannot connect", and name the URL it tried. An emptied endpoint or model must be named as the missing field, not sent as `'/chat/completions'`.
- **A reasoning model asked for a tiny answer:** the probe must not read a healthy server as broken. Measured on this server: `max_tokens: 8` → HTTP 200, `finish_reason: "length"`, empty `content`; `max_tokens: 200` → `OK` in 0.4 s.
- **`http:` endpoint:** reachable from the options page (`moz-extension:` document) but blocked as mixed content from an `https` comic page. A passing test must not promise what the comic page cannot do.
- **Unconfigured with a comic page already open:** the settings badge appears on the visible page without scrolling, and no request is spent on it.
- **Configuring the server from the options tab:** the comic page recovers without a reload, and a popup that is already open stops showing the notice.

---

### Task 1: `configProblem` and empty model-server defaults

**Review:** per-task — data migration

**Files:**
- Modify: `lib/settings.js` (`DEFAULTS`, new `configProblem`, export)
- Modify: `test/settings.test.js`

**Interfaces:**
- Consumes: nothing new.
- Produces: `CT.configProblem(settings) → string` — `''` when configured, otherwise a phrase naming what is missing: `'model server'`, `'model'`, or `'model server and model'`. `CT.DEFAULTS.endpoint === ''` and `CT.DEFAULTS.model === ''`.

- [ ] **Step 1: Write the failing tests** in `test/settings.test.js`, following that file's existing style:

```js
test('a fresh install has no model server and no model', () => {
  assert.equal(DEFAULTS.endpoint, '');
  assert.equal(DEFAULTS.model, '');
});

test('configProblem is empty only when endpoint and model are both set', () => {
  assert.equal(configProblem(mergeSettings({})), 'model server and model');
  assert.equal(configProblem(mergeSettings({ endpoint: 'https://a/v1' })), 'model');
  assert.equal(configProblem(mergeSettings({ model: 'm' })), 'model server');
  assert.equal(configProblem(mergeSettings({ endpoint: 'https://a/v1', model: 'm' })), '');
});

test('whitespace and an emptied field both count as unconfigured', () => {
  assert.equal(configProblem(mergeSettings({ endpoint: '   ', model: 'm' })), 'model server');
  assert.equal(configProblem(mergeSettings({ endpoint: 'https://a/v1', model: '  ' })), 'model');
});

test('a scheme is not required to count as configured', () => {
  assert.equal(configProblem(mergeSettings({ endpoint: 'localhost:4443/v1', model: 'm' })), '');
});

test('settings saved by an older version keep their endpoint', () => {
  const stored = mergeSettings({ endpoint: 'https://localhost:4443/v1', model: 'vision-uncensored' });
  assert.equal(stored.endpoint, 'https://localhost:4443/v1');
  assert.equal(configProblem(stored), '');
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `node --test test/settings.test.js`
Expected: FAIL — `DEFAULTS.endpoint` is `https://localhost:4443/v1`, and `configProblem` is not defined.

- [ ] **Step 3: Implement**

In `lib/settings.js`: set `endpoint: ''` and `model: ''` in `DEFAULTS`, with a comment that an unset server is a state the UI must surface rather than a wrong guess at someone's LAN address. Add `configProblem(settings)` that trims both fields and returns `''` or the phrase the tests name, and export it as `CT.configProblem`.

- [ ] **Step 4: Run the tests**

Run: `node --test test/settings.test.js && npm test`
Expected: all pass (9 files, 0 fail).

- [ ] **Step 5: Commit**

```bash
git add lib/settings.js test/settings.test.js
git commit -m "feat: treat an unset model server as an unconfigured state"
```

---

### Task 2: The background refuses to spend a request, and can open Settings

**Files:**
- Modify: `background.js` (`gate`, `runJob`, the message router, a new `onInstalled` listener)

No unit test: the decision is Task 1's pure function, and everything here is `browser.*` wiring checked in the browser by Tasks 3-5.

**Interfaces:**
- Consumes: `CT.configProblem(settings)` from Task 1.
- Produces: a failure result of the shape `{ type: 'result', key, ok: false, err: string, config: true }` when the extension is unconfigured (no `config` key otherwise); a `{ type: 'openOptions' }` runtime message answered with `{ ok: true }`.

- [ ] **Step 1: Make the gate see configuration**

In `gate(settings, job)`, before the existing checks: when `CT.configProblem(settings)` is non-empty, `throw new PermanentError('no model server configured — open the add-on settings')`. It must stay a `PermanentError` so the job skips the retry ladder.

- [ ] **Step 2: Carry the flag to the tab**

`runJob` declares `const settings = await readSettings();` inside its `try`, so it is not visible in the `catch`. Hoist it: `let settings = null;` above the `try`, plain assignment inside. Then in the `catch`, when `settings` is non-null and `CT.configProblem(settings)` is non-empty, add `config: true` to the object passed to `sendResult` in both branches of the `PermanentError || tries > BACKOFF_MS.length` test. Do not match on the message text, and keep `err` as `describeError(err)`.

- [ ] **Step 3: Answer `openOptions`**

Add a `case 'openOptions'` to the `browser.runtime.onMessage` switch that calls `browser.runtime.openOptionsPage()` and resolves `{ ok: true }`.

- [ ] **Step 4: Open Settings on a fresh install only**

Add a `browser.runtime.onInstalled` listener: read the settings, and when `CT.configProblem(settings)` is non-empty call `browser.runtime.openOptionsPage()`. Gated on the setting and not on `details.reason`, so an update that finds a configured extension opens nothing (Review Focus, line 1).

- [ ] **Step 5: Check it parses and the suite is still green**

Run: `node --check background.js && npm test`
Expected: no output from `--check`, 9 files pass.

- [ ] **Step 6: Commit**

```bash
git add background.js
git commit -m "feat: block translation until a model server is configured"
```

---

### Task 3: The comic page points at the fix

**Files:**
- Modify: `content.js` (`ask`, `applyResult`, `syncBadge`, `setBadge`, `track`)
- Modify: `content.css` (a `.ct-badge--config` rule)

**Interfaces:**
- Consumes: `CT.configProblem(settings)` from Task 1; the `config: true` result flag and the `{ type: 'openOptions' }` message from Task 2.
- Produces: a third badge state, `ct-badge--config`, whose click sends `{ type: 'openOptions' }`.

- [ ] **Step 1: Decide before spending a request**

In `ask(page)`, after `page.url`/`page.key` are set and before `page.state = 'pending'`: when `CT.configProblem(settings)` is non-empty, set `page.needsConfig = true`, `page.lastError = 'no model server configured — open the add-on settings'`, `page.state = 'failed'`, call `render(page)`, and return — nothing is sent and no re-ask timer is armed. When it is empty, set `page.needsConfig = false` before continuing, so a page recovering through `rekey()` drops the settings badge as soon as it is asked again rather than waiting for the answer.

- [ ] **Step 2: Track the new page fields**

`track()` initialises `needsConfig: false` and `lastError: ''` beside `answered: false`.

- [ ] **Step 3: Route a config failure to the same badge**

Widen `applyResult(page, ok, boxes, err)` to `applyResult(page, ok, boxes, err, config)` and pass `message.config === true` at its one call site in `onMessage` (`content.js:114`). In the failure branch record `page.needsConfig = config === true` and `page.lastError = err || 'translation failed'`; the success branch clears both to `false` / `''`.

- [ ] **Step 4: Give the badge its label and its click**

`CONFIG_LABEL = '⚙ 需要設定 / Set up'` beside the existing `RETRY_LABEL`. Change `setBadge(page, modifier, label)` to `setBadge(page, modifier, label, onClick)`: the handler is attached when the button is created and replaced on every call, since one badge element survives a state change. `syncBadge` prefers the config badge — `if (page.needsConfig) setBadge(page, 'ct-badge--config', CONFIG_LABEL, openOptions);` before the pending/failed branches — where `openOptions` is `function openOptions() { browser.runtime.sendMessage({ type: 'openOptions' }).catch(function (err) { console.warn('[ct] openOptions failed', err); }); }`. The retry badge passes its existing `function () { retry(page); }`.

- [ ] **Step 5: Put the error text where it can be read**

`setBadge` sets `badge.title = page.lastError` on every call, so a wrong endpoint is distinguishable from a dead one without opening a console (Review Focus, line 2).

- [ ] **Step 6: Clear it when the reader retries**

`retry(page)` clears `page.needsConfig` where it already resets `retries` and `askedKey`.

- [ ] **Step 7: Style it**

In `content.css`, add `.ct-badge--config` beside `.ct-badge--fail`: same shape, `cursor: pointer`, `background: #1d4ed8` with white text, so it reads as an action rather than the red of a failure.

- [ ] **Step 8: Verify in a real browser**

```bash
~/.cache/ct-tools/node_modules/.bin/web-ext run --source-dir . --no-input \
  --start-url "https://comic.example.test/slide-1"
```

With the endpoint field emptied in the options page: the visible page shows the blue `⚙ 需要設定 / Set up` badge without scrolling (Review Focus, line 6), clicking it opens the options page in a tab, and the background console shows no `translate` job queued. Then fill the endpoint in that options tab: the badge on the comic page turns into painted boxes with no reload (Review Focus, line 7). With the endpoint restored to a wrong port, the badge is the red retry badge and its hover text names the connection failure.

- [ ] **Step 9: Commit**

```bash
git add content.js content.css
git commit -m "feat: point the reader at Settings when no server is configured"
```

---

### Task 4: The popup says it in words and always offers Settings

**Files:**
- Modify: `popup.html` (a notice element and a Settings button)
- Modify: `popup.js` (`renderSettings`, a `settingsChanged` listener, the new button)

**Interfaces:**
- Consumes: `CT.configProblem(settings)` from Task 1.
- Produces: nothing consumed by other tasks.

- [ ] **Step 1: Add the elements**

In `popup.html`: `<p id="config-notice" hidden></p>` before `#progress`, and `<button id="open-options" type="button">Settings</button>` after the clear-cache button. Grab both in `popup.js` beside the existing `getElementById` calls, and give the button a handler calling `browser.runtime.openOptionsPage()`. The button is always visible: a configured reader wants the route too.

- [ ] **Step 2: Show the notice from the settings it holds**

Add `function renderNotice(settings)` that sets `configNoticeEl.textContent` and `configNoticeEl.hidden` from `CT.configProblem(settings)`: `'model server'` and `'model server and model'` → `No model server set — open Settings to choose one.`; `'model'` → `No model name set — open Settings to fill it in.`; `''` → hidden. It is its own element because `refreshProgress` rewrites `#progress` on a one-second poll. Call it from `renderSettings()` (which runs at init and on every settings change) and from the `settingsChanged` listener added in the next step.

- [ ] **Step 3: Keep an open popup current**

`popup.js` reads settings once today. Add:

```js
browser.runtime.onMessage.addListener(function (message) {
  if (message && message.type === 'settingsChanged') {
    return browser.runtime
      .sendMessage({ type: 'settings' })
      .then(function (loaded) {
        settings = loaded;
        renderSettings();
        return null;
      })
      .catch(function (err) {
        fail('reloading settings', err);
      });
  }
  return undefined;
});
```

- [ ] **Step 4: Verify in a real browser**

Same `web-ext run` as Task 3. Open the action popup with the endpoint emptied: the notice names the missing server and Settings opens the options page. Fill the endpoint in that options tab and reopen the popup: the notice is gone and the counts are back. With the popup left open while the endpoint is filled in another tab, the notice clears without closing the popup (Review Focus, line 7).

- [ ] **Step 5: Commit**

```bash
git add popup.html popup.js
git commit -m "feat: popup names a missing model server and opens Settings"
```

---

### Task 5: The options page proves the server answers

**Files:**
- Modify: `options.html` (required labels, a Test server button)
- Modify: `options.js` (`testServer`)

**Interfaces:**
- Consumes: nothing from other tasks; reads the endpoint and model as typed in the fields.
- Produces: nothing consumed by other tasks.

- [ ] **Step 1: Mark the fields and add the button**

In `options.html`: label the endpoint and model fields required, add `<button id="test-server" type="button">Test server</button>` inside the Model server fieldset, and extend the endpoint hint to state that `https` is required from `https` comic pages and that a private CA certificate must be imported into Firefox first.

- [ ] **Step 2: Implement `testServer`**

Read `fields.endpoint.el.value.trim()` and `fields.model.el.value.trim()` — the typed values, not `current`, so a typo is tested before it is saved. When either is empty, name the field through `setStatus` and send nothing (Review Focus, line 3). Otherwise POST to `endpoint + '/chat/completions'` with:

```js
{ model: model, max_tokens: 200, temperature: 0,
  messages: [{ role: 'user', content: 'Reply with the single word OK' }] }
```

`max_tokens: 200` is load-bearing: at 8 this reasoning model returns HTTP 200 with `finish_reason: "length"` and empty `content`, which would call a healthy server broken (Review Focus, line 4). Judge the response:

- `response.ok` and `Array.isArray(json.choices)` → `setStatus('OK — ' + model + ' answered' + (endpoint starts with 'http:' ? ' (but http: will be blocked on https comic pages)' : '') + '.')` — the options page can reach an `http:` server that an `https` comic page cannot (Review Focus, line 5).
- `!response.ok` → read `json.error.message` when present and report `server answered HTTP <status>: <that message>`; litellm answers HTTP 400 with `Invalid model name passed in model=…` for a wrong name (Review Focus, line 3).
- a rejected `fetch` → `cannot reach <endpoint>/chat/completions: <message>`.

Disable the button before the request and re-enable it in a `finally`.

- [ ] **Step 3: Verify in a real browser**

`web-ext run`, open the options page, and check all four outcomes: correct endpoint (`OK — vision-uncensored answered`), wrong port (`cannot reach …`), wrong model name (`HTTP 400` naming the model), emptied endpoint (names the field). Confirm the button re-enables after each.

- [ ] **Step 4: Commit**

```bash
git add options.html options.js
git commit -m "feat: test the model server from the settings page"
```

---

### Task 6: Document the first run

**Files:**
- Modify: `README.md`
- Modify: `manifest.json` (`version`)

**Interfaces:**
- Consumes: the behaviour from Tasks 1-5.
- Produces: nothing.

- [ ] **Step 1: Write the first-run section**

In `README.md`, between `## Install` and `## Configure`: a short `## First run` saying a new install has no model server, opens the settings page on its own, and shows a `⚙ 需要設定 / Set up` badge on comic pages until one is set. In `## Configure`, add the Test server button, the Settings button in the popup, and one line stating that a server requiring an `Authorization` key is not supported — a hosted endpoint answers HTTP 401 and the badge's hover text shows it.

- [ ] **Step 2: Bump the version**

`manifest.json` `version` → `0.1.2`. AMO keys a build by extension ID **and** version, so a signed rebuild needs the bump (the Install section already warns about this).

- [ ] **Step 3: Check the manifest test and the suite**

Run: `node --test test/manifest.test.js && npm test`
Expected: pass.

- [ ] **Step 4: Commit**

```bash
git add README.md manifest.json
git commit -m "docs: document the first-run setup path"
```
