// Popup: per-site on/off, target language, live progress for the active tab,
// and a "clear this page" button.
//
// Classic script loaded after lib/ns.js and lib/settings.js, so the language
// list and the site-map helpers arrive on the CT global. Settings are read and
// written only through the background's message protocol; the popup never
// touches storage.local.settings itself.

(function () {
  'use strict';

  const CT = globalThis.CT;

  // The background keeps per-tab progress in storage.session and the content
  // script pushes a new report on every state change, so the popup just
  // re-asks on a timer while it is open.
  const POLL_MS = 1000;

  const siteEnabledEl = document.getElementById('site-enabled');
  const siteLabelEl = document.getElementById('site-label');
  const langSelectEl = document.getElementById('target-lang');
  const progressEl = document.getElementById('progress');
  const configNoticeEl = document.getElementById('config-notice');
  const clearBtnEl = document.getElementById('clear-page');
  const optionsBtnEl = document.getElementById('open-options');
  const statusEl = document.getElementById('status');

  let tabId = null;
  let host = '';
  let settings = null;

  function setStatus(text) {
    statusEl.textContent = text;
  }

  function fail(context, err) {
    console.warn('[ct popup] ' + context, err);
    setStatus(context + ' failed');
  }

  /* ---------------------------------------------------------------- controls */

  // Its own element because refreshProgress rewrites #progress on a one-second
  // poll; a warning living there would be erased by the next tick.
  function renderNotice(settings) {
    const problem = CT.configProblem(settings);
    if (problem === 'model') {
      configNoticeEl.textContent = 'No model name set — open Settings to fill it in.';
    } else if (problem) {
      configNoticeEl.textContent = 'No model server set — open Settings to choose one.';
    }
    configNoticeEl.hidden = problem === '';
  }

  function renderSettings() {
    if (!host) {
      siteEnabledEl.disabled = true;
      siteLabelEl.textContent = 'Not available on this page';
    } else {
      siteEnabledEl.checked = CT.siteIsEnabled(settings.siteEnabled, host);
      siteLabelEl.textContent = 'Translate ' + host;
    }
    langSelectEl.value = settings.targetLang;
    renderNotice(settings);
  }

  siteEnabledEl.addEventListener('change', function () {
    if (!settings || !host) return;
    const next = CT.toggleSite(settings.siteEnabled, host, siteEnabledEl.checked);
    browser.runtime
      .sendMessage({ type: 'saveSettings', patch: { siteEnabled: next } })
      .then(function (saved) {
        settings = saved;
      })
      .catch(function (err) {
        fail('saving the site setting', err);
      });
  });

  langSelectEl.addEventListener('change', function () {
    if (!settings) return;
    browser.runtime
      .sendMessage({ type: 'saveSettings', patch: { targetLang: langSelectEl.value } })
      .then(function (saved) {
        settings = saved;
      })
      .catch(function (err) {
        fail('saving the target language', err);
      });
  });

  // Always visible, not only when the notice is up: a configured reader wants
  // the route to the options page too.
  optionsBtnEl.addEventListener('click', function () {
    browser.runtime.openOptionsPage().catch(function (err) {
      fail('opening settings', err);
    });
  });

  /* ---------------------------------------------------------------- progress */

  function refreshProgress() {
    if (tabId === null) return Promise.resolve();
    return browser.runtime
      .sendMessage({ type: 'progress', tabId: tabId })
      .then(function (p) {
        progressEl.textContent =
          p.translated + ' translated · ' + p.pending + ' pending · ' + p.failed + ' failed';
      })
      .catch(function (err) {
        fail('reading progress', err);
      });
  }

  /* -------------------------------------------------------------- clear page */

  // The keys this tab last reported live in the background's session record
  // `visible:<tabId>` (the visibleKeys half of the content script's progress
  // message), so that is what gets forgotten.
  clearBtnEl.addEventListener('click', function () {
    if (tabId === null) return;
    const name = 'visible:' + tabId;
    browser.storage.session
      .get(name)
      .then(function (stored) {
        const keys = Array.isArray(stored[name]) ? stored[name] : [];
        if (keys.length === 0) {
          setStatus('This page has not requested any translation.');
          return null;
        }
        return keys
          .reduce(function (chain, key) {
            return chain.then(function () {
              return browser.runtime.sendMessage({ type: 'forget', key: key });
            });
          }, Promise.resolve())
          .then(function () {
            setStatus('Cleared ' + keys.length + ' page' + (keys.length === 1 ? '' : 's') + '.');
            return refreshProgress();
          });
      })
      .catch(function (err) {
        fail('clearing this page', err);
      });
  });

  /* -------------------------------------------------------- settings changes */

  // The popup reads settings once at open, so a change made in the options tab
  // while it sits open would leave the notice and the language select stale
  // until the reader closes and reopens it.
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

  /* -------------------------------------------------------------------- init */

  for (const lang of CT.LANGS) {
    const option = document.createElement('option');
    option.value = lang.code;
    option.textContent = lang.name;
    langSelectEl.appendChild(option);
  }

  browser.tabs
    .query({ active: true, currentWindow: true })
    .then(function (tabs) {
      if (!tabs || tabs.length === 0) return null;
      tabId = tabs[0].id;
      try {
        host = new URL(tabs[0].url).hostname;
      } catch {
        host = '';
      }
      return browser.runtime.sendMessage({ type: 'settings' });
    })
    .then(function (loaded) {
      if (!loaded) return null;
      settings = loaded;
      renderSettings();
      return refreshProgress();
    })
    .catch(function (err) {
      fail('opening the popup', err);
    });

  setInterval(refreshProgress, POLL_MS);
})();
