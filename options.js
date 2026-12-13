// Options page: one control per settings key, saved through the background's
// {type:'saveSettings'} message (which broadcasts settingsChanged to the
// content scripts itself, so this page broadcasts nothing).
//
// Classic script loaded after lib/ns.js and lib/settings.js; the language list
// arrives on the CT global.

(function () {
  'use strict';

  const CT = globalThis.CT;

  const fields = {
    endpoint: { el: document.getElementById('endpoint'), read: readText },
    model: { el: document.getElementById('model'), read: readText },
    targetLang: { el: document.getElementById('target-lang'), read: readText },
    maxEdge: { el: document.getElementById('maxEdge'), read: readNumber },
    quality: { el: document.getElementById('quality'), read: readNumber },
    boxBg: { el: document.getElementById('boxBg'), read: readText },
    boxFg: { el: document.getElementById('boxFg'), read: readText },
    fontScale: { el: document.getElementById('fontScale'), read: readNumber },
  };

  const testServerBtnEl = document.getElementById('test-server');
  const cacheCountEl = document.getElementById('cache-count');
  const clearCacheBtnEl = document.getElementById('clear-cache');
  const statusEl = document.getElementById('status');

  function setStatus(text) {
    statusEl.textContent = text;
  }

  function fail(context, err) {
    console.warn('[ct options] ' + context, err);
    setStatus(context + ' failed');
  }

  function readText(el) {
    return el.value.trim();
  }

  function readNumber(el) {
    // An <input type=number> with an unparseable value reports '' rather than
    // the text, and Number('') is 0 — a setting nobody means.
    return el.value === '' ? NaN : Number(el.value);
  }

  /* ------------------------------------------------------------------- save */

  // The settings as they were last loaded or saved, so a rejected edit can be
  // put back rather than left sitting in the field unsaved.
  let current = null;

  for (const key of Object.keys(fields)) {
    fields[key].el.addEventListener('change', function () {
      const value = fields[key].read(fields[key].el);
      // An emptied number field would save as 0, which is not a setting anyone
      // means: put the stored value back instead.
      if (typeof value === 'number' && Number.isNaN(value)) {
        fields[key].el.value = current ? current[key] : '';
        setStatus('Enter a number for ' + key + '.');
        return;
      }
      const patch = {};
      patch[key] = value;
      browser.runtime
        .sendMessage({ type: 'saveSettings', patch: patch })
        .then(function (saved) {
          current = saved;
          setStatus('Saved.');
        })
        .catch(function (err) {
          fail('saving ' + key, err);
        });
    });
  }

  /* ------------------------------------------------------------------ cache */

  function refreshCacheCount() {
    return browser.storage.local
      .get('cacheIndex')
      .then(function (stored) {
        const count = Array.isArray(stored.cacheIndex) ? stored.cacheIndex.length : 0;
        cacheCountEl.textContent = 'Cache: ' + count + ' page' + (count === 1 ? '' : 's');
      })
      .catch(function (err) {
        fail('reading the cache index', err);
      });
  }

  clearCacheBtnEl.addEventListener('click', function () {
    // Remove every stored cache entry, not just the ones still in the index,
    // so an index that drifted from the entries cannot leave bytes behind.
    browser.storage.local
      .get()
      .then(function (all) {
        const names = Object.keys(all).filter(function (name) {
          return name.indexOf('cache:') === 0;
        });
        names.push('cacheIndex');
        return browser.storage.local.remove(names);
      })
      .then(function () {
        setStatus('Cache cleared.');
        return refreshCacheCount();
      })
      .catch(function (err) {
        fail('clearing the cache', err);
      });
  });

  /* ------------------------------------------------------------- test server */

  // One minimal chat completion, sent from this page: host_permissions covers
  // <all_urls>, so an extension page may fetch the endpoint directly.
  testServerBtnEl.addEventListener('click', function () {
    const endpoint = readText(fields.endpoint.el);
    const model = readText(fields.model.el);
    // The typed values rather than `current`, so a typo is tested before it is
    // saved — and an emptied field is named instead of posted as '/chat/completions'.
    if (endpoint === '') {
      setStatus('Enter the OpenAI-compatible endpoint first.');
      return;
    }
    if (model === '') {
      setStatus('Enter the model name first.');
      return;
    }

    const url = endpoint + '/chat/completions';
    testServerBtnEl.disabled = true;
    setStatus('Testing ' + url + '…');
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: model,
        // 200 tokens is load-bearing: this deployment runs a reasoning model
        // that spends its budget on a reasoning block before answering, so at
        // 8 it returns HTTP 200 with finish_reason "length" and empty content —
        // a healthy server reading as broken.
        max_tokens: 200,
        temperature: 0,
        messages: [{ role: 'user', content: 'Reply with the single word OK' }],
      }),
    })
      .then(function (response) {
        // An error page need not be JSON; the status is still worth reporting.
        return response
          .json()
          .catch(function () {
            return null;
          })
          .then(function (json) {
            if (response.ok && json && Array.isArray(json.choices)) {
              // This page can reach an http: server an https comic page cannot,
              // so a pass here must not promise what the comic page can do.
              setStatus(
                'OK — ' +
                  model +
                  ' answered' +
                  (endpoint.indexOf('http:') === 0
                    ? ' (but http: will be blocked on https comic pages)'
                    : '') +
                  '.'
              );
            } else {
              // litellm answers 400 with "Invalid model name passed in
              // model=…" for a name the server does not know: that is a
              // reachable server, not a connection failure.
              const detail = json && json.error && json.error.message ? ': ' + json.error.message : '';
              setStatus('server answered HTTP ' + response.status + detail);
            }
          });
      })
      .catch(function (err) {
        setStatus('cannot reach ' + url + ': ' + err.message);
      })
      .finally(function () {
        testServerBtnEl.disabled = false;
      });
  });

  /* ------------------------------------------------------------------- init */

  for (const lang of CT.LANGS) {
    const option = document.createElement('option');
    option.value = lang.code;
    option.textContent = lang.name;
    fields.targetLang.el.appendChild(option);
  }

  // Fills the fields from the background, and doubles as the refresh path for
  // settingsChanged: a change made in the popup or in another options tab has
  // to land in these inputs, or the page keeps offering a stale value to edit.
  function loadSettings() {
    return browser.runtime
      .sendMessage({ type: 'settings' })
      .then(function (settings) {
        current = settings;
        for (const key of Object.keys(fields)) {
          // A number or text field commits on `change`, i.e. on blur, so an
          // edit in the field the reader is typing into is not saved yet —
          // overwriting it here would throw their keystrokes away. Their edit
          // wins: it lands on blur, after this refresh.
          if (document.activeElement === fields[key].el) continue;
          fields[key].el.value = settings[key];
        }
      })
      .catch(function (err) {
        fail('loading settings', err);
      });
  }

  // The background broadcasts settingsChanged after every successful save, and
  // runtime.sendMessage skips the sender's own listener, so this page's saves
  // do not come back around to reload the fields it just wrote.
  browser.runtime.onMessage.addListener(function (message) {
    if (message && message.type === 'settingsChanged') loadSettings();
    return undefined;
  });

  loadSettings();

  refreshCacheCount();
})();
