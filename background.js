// Background context: message router, one-request-at-a-time translation queue,
// vision pipeline, and cache.
//
// Classic script, listed after every lib/*.js in background.scripts, so all the
// decision logic arrives on the CT global. No module syntax, and nothing is
// declared at top level: Firefox loads background-page scripts into one shared
// scope, so a stray top-level name there is a collision waiting to happen.

(function () {
  'use strict';

  const CT = globalThis.CT;

  const CACHE_CAP = 500;
  const REQUEST_TIMEOUT_MS = 120000;
  // One entry per retry: the first failure waits 1 s, the second 4 s, and the
  // third gives up and reports the page as failed.
  const BACKOFF_MS = [1000, 4000];
  // How long a queued job is exempt from the visibility filter; see
  // visibleQueue.
  const ENQUEUE_GRACE_MS = 15000;

  // Keys whose request is running right now, so a second tab asking for the
  // same page cannot re-queue work already paid for. In-memory only: after an
  // unload the job has left the queue as well, and the content script's re-ask
  // puts it back.
  const inFlight = new Set();
  let draining = false;
  // Set when something asks for work while the drain loop is between its last
  // queue read and its exit, so that request is not lost.
  let rerun = false;

  // Retrying cannot fix these, so they skip the backoff and report at once: the
  // user switched translation off, or the URL is one the background cannot fetch.
  class PermanentError extends Error {
    constructor(message) {
      super(message);
      this.name = 'PermanentError';
    }
  }

  /* ------------------------------------------------------------------ storage */

  // A storage read and its write are separate awaits, so two messages that
  // read-modify-write the same key can silently drop one another's change. Each
  // key group gets a promise chain that serialises its updates.
  function createLock() {
    let tail = Promise.resolve();
    return function run(task) {
      const result = tail.then(task);
      // A failed update must not wedge the chain for everyone behind it.
      tail = result.catch(function () {});
      return result;
    };
  }
  const withQueue = createLock();
  const withCacheIndex = createLock();

  async function readSettings() {
    const stored = await browser.storage.local.get('settings');
    return CT.mergeSettings(stored.settings);
  }

  async function saveSettings(patch) {
    const current = await readSettings();
    const merged = Object.assign({}, current, patch && typeof patch === 'object' ? patch : {});
    const settings = CT.mergeSettings(merged);
    await browser.storage.local.set({ settings });
    return settings;
  }

  async function readQueue() {
    const stored = await browser.storage.session.get('queue');
    return Array.isArray(stored.queue) ? stored.queue : [];
  }

  // The cached boxes for `key`, or null when nothing usable is stored.
  async function cachedBoxes(key) {
    const name = 'cache:' + key;
    const stored = await browser.storage.local.get(name);
    const entry = stored[name];
    return entry && Array.isArray(entry.boxes) ? entry.boxes : null;
  }

  async function readCacheIndex() {
    const stored = await browser.storage.local.get('cacheIndex');
    return Array.isArray(stored.cacheIndex) ? stored.cacheIndex : [];
  }

  /* ------------------------------------------------------------------ results */

  // A finished page always goes out as a tabs.sendMessage broadcast: the content
  // script must never depend on sendResponse surviving a context unload, so the
  // broadcast is the delivery that counts.
  async function sendResult(tabId, result) {
    if (typeof tabId !== 'number') return;
    try {
      await browser.tabs.sendMessage(tabId, result);
    } catch (err) {
      // Nothing is listening in that tab: a page the extension cannot inject
      // into, or a tab id typed by hand in the console. The content script
      // re-asks after its own timeout, so surface it and carry on.
      console.warn('[ct] result broadcast to tab ' + tabId + ' failed', err);
    }
  }

  /* ---------------------------------------------------------------- pipeline */

  // No Buffer in this context, so base64 by hand. Chunked because
  // String.fromCharCode takes a bounded number of arguments and a page image is
  // hundreds of kilobytes.
  async function blobToBase64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const CHUNK = 0x8000;
    let binary = '';
    for (let start = 0; start < bytes.length; start += CHUNK) {
      binary += String.fromCharCode.apply(null, bytes.subarray(start, start + CHUNK));
    }
    return btoa(binary);
  }

  async function encodeJpeg(canvas, quality) {
    if (typeof canvas.convertToBlob === 'function') {
      return blobToBase64(await canvas.convertToBlob({ type: 'image/jpeg', quality }));
    }
    // Either an OffscreenCanvas build without convertToBlob or the canvas
    // element created below, which never has it: the background page has a
    // document, so toDataURL does the same job.
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    return dataUrl.slice(dataUrl.indexOf(',') + 1);
  }

  // Fetch the page image and re-encode it with the long edge clamped to
  // settings.maxEdge. The model returns fractions of the image it was sent, so
  // the downscale needs no transform on the way back.
  async function fetchBase64(url, settings) {
    const response = await fetch(url, { credentials: 'include' });
    if (!response.ok) {
      // The status rides on the error so runJob can tell a refusal (401/403:
      // the host disliked who was asking) from a dead or broken URL.
      const err = new Error('image fetch failed: HTTP ' + response.status + ' ' + url);
      err.status = response.status;
      throw err;
    }
    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);
    try {
      const scale = Math.min(1, settings.maxEdge / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      let canvas;
      if (typeof OffscreenCanvas === 'function') {
        canvas = new OffscreenCanvas(width, height);
      } else {
        canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
      }
      canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
      return await encodeJpeg(canvas, settings.quality);
    } finally {
      bitmap.close();
    }
  }

  async function callModel(settings, base64) {
    let response;
    try {
      response = await fetch(settings.endpoint + '/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          CT.buildBody({
            settings,
            base64,
            prompt: CT.buildPrompt(CT.langName(settings.targetLang)),
          }),
        ),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      // A wrong port or a dead server lands here. It has to surface as an error
      // the reader can act on, not a silent no-op.
      throw new Error(
        'model call to ' + settings.endpoint + ' failed: ' + (err && err.message ? err.message : String(err)),
      );
    }
    if (!response.ok) {
      throw new Error('model server returned HTTP ' + response.status + ' from ' + settings.endpoint);
    }
    const json = await response.json();
    const choice = Array.isArray(json.choices) ? json.choices[0] : null;
    const content = choice && choice.message ? choice.message.content : undefined;
    if (typeof content !== 'string') throw new Error('model server reply carried no message content');
    return CT.parseBoxes(content).boxes;
  }

  // Gates that make a job pointless before a single token is spent. The message
  // protocol carries only the image URL, so the per-site check sees the image
  // host; the content script applies the same gate to the page host first.
  function gate(settings, job) {
    if (CT.configProblem(settings)) {
      throw new PermanentError('no model server configured — open the add-on settings');
    }
    if (!settings.enabled) throw new PermanentError('translation is switched off');
    let host = '';
    try {
      host = new URL(job.url).hostname;
    } catch {
      host = '';
    }
    if (!CT.siteIsEnabled(settings.siteEnabled, host)) {
      throw new PermanentError('translation is switched off for ' + host);
    }
    if (!job.bytes && !CT.isFetchableUrl(job.url)) {
      throw new PermanentError('the background cannot fetch ' + job.url);
    }
  }

  /* -------------------------------------------------------------------- cache */

  async function cacheWrite(key, boxes) {
    await withCacheIndex(async function () {
      const at = Date.now();
      const index = await readCacheIndex();
      const next = [[key, at]].concat(
        index.filter(function (entry) {
          return entry[0] !== key;
        }),
      );
      const evicted = CT.lruEvict(next, CACHE_CAP);
      const write = {};
      write['cache:' + key] = { boxes, at };
      write.cacheIndex = next.slice(0, CACHE_CAP);
      await browser.storage.local.set(write);
      if (evicted.length > 0) {
        await browser.storage.local.remove(
          evicted.map(function (name) {
            return 'cache:' + name;
          }),
        );
      }
    });
  }

  async function forgetKey(key) {
    await withCacheIndex(async function () {
      await browser.storage.local.remove('cache:' + key);
      const index = await readCacheIndex();
      const next = index.filter(function (entry) {
        return entry[0] !== key;
      });
      await browser.storage.local.set({ cacheIndex: next });
    });
  }

  /* -------------------------------------------------------------------- queue */

  // A content script cannot read its own tab id, so it sends `tabId: null` and
  // the sender carries the answer. The popup and the background console are the
  // only senders without a tab, and there the message's own tabId stands.
  function resolveTabId(message, sender) {
    if (typeof message.tabId === 'number') return message.tabId;
    if (sender && sender.tab && typeof sender.tab.id === 'number') return sender.tab.id;
    return message.tabId;
  }

  function makeJob(message, tabId) {
    const job = {
      key: message.key,
      url: message.url,
      order: Number(message.order) || 0,
      tabId: tabId,
      tries: 0,
      enqueuedAt: Date.now(),
    };
    // blob: and data: URLs exist only inside the content script's document, so
    // it reads those bytes itself and ships them over as base64 JPEG.
    if (typeof message.bytes === 'string' && message.bytes !== '') job.bytes = message.bytes;
    return job;
  }

  // The union of every tab's reported viewport. null means no tab has ever
  // reported, and then nothing may be dropped: a job asked for from the
  // background console, or one that arrives before the first progress report,
  // has no visibility record to be judged against.
  async function visibleUnion() {
    const session = await browser.storage.session.get();
    let reported = false;
    const union = [];
    for (const name of Object.keys(session)) {
      if (name.indexOf('visible:') !== 0) continue;
      const keys = session[name];
      if (!Array.isArray(keys)) continue;
      reported = true;
      for (const key of keys) union.push(key);
    }
    return reported ? union : null;
  }

  // Adds `job` unless the same key is already queued (enqueue dedupes), so two
  // tabs on one book cost one call.
  function queueJob(job) {
    return withQueue(async function () {
      const pending = await readQueue();
      // Dedupe means the queued copy wins, and it carries the tab that asked
      // first — which may have closed by the time the job runs, stranding the
      // result in sendResult's catch while the tab still waiting re-asks until
      // its budget runs out. Re-point the queued copy at the newest requester.
      // Only tabId changes: order and enqueuedAt stay as queued, so queue
      // order and the visibility grace window are untouched. Safe to write
      // here because every queue writer holds this same lock.
      const queued = pending.find(function (entry) {
        return entry.key === job.key;
      });
      if (queued) queued.tabId = job.tabId;
      await browser.storage.session.set({ queue: CT.enqueue(pending, job) });
    });
  }

  // dropUnseen over the queue, except for the jobs inside the grace window. The
  // union only holds progress reports that have already landed in storage, so it
  // lags the very tab that just asked: filtering a job in the tick it was
  // enqueued would answer `{ok:true, pending:true}` and then never report
  // anything for it. The filter exists to stop paying for pages the reader
  // scrolled past, not to discard the page the reader just reached.
  function visibleQueue(queue, visible) {
    if (!visible) return queue;
    const deadline = Date.now() - ENQUEUE_GRACE_MS;
    const fresh = [];
    const aged = [];
    for (const job of queue) {
      if (job.enqueuedAt > deadline) fresh.push(job);
      else aged.push(job);
    }
    // Re-sorted by distance so the grace window cannot reorder the queue;
    // Array#sort is stable, exactly as in CT.enqueue.
    return fresh.concat(CT.dropUnseen(aged, visible)).sort(function (a, b) {
      return a.order - b.order;
    });
  }

  // Takes the next job to run, or null when the queue is empty. The remainder is
  // written before the request starts, so an unload mid-translation still leaves
  // every other page queued.
  function takeJob(visible) {
    return withQueue(async function () {
      const [job, rest] = CT.takeNext(visibleQueue(await readQueue(), visible));
      await browser.storage.session.set({ queue: rest });
      return job || null;
    });
  }

  function requeue(job, tries) {
    return queueJob(Object.assign({}, job, { tries }));
  }

  function sleep(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  // A parse failure means the server answered and the model's reply was junk;
  // anything else is the call itself. The reader needs the difference: one is
  // worth a retry, the other is a wrong endpoint.
  function describeError(err) {
    const message = err && err.message ? err.message : String(err);
    return err instanceof CT.ParseError ? 'model reply unusable: ' + message : message;
  }

  // Ask the page to read the image itself. A content script's fetch carries
  // the page's own Referer and cookies, so a host that refuses the extension's
  // request (pixiv's i.pximg.net answers 403 to a moz-extension: referer)
  // accepts this one.
  async function fetchBytesViaTab(job) {
    const reply = await browser.tabs.sendMessage(job.tabId, {
      type: 'fetchBytes',
      url: job.url,
    });
    if (reply && reply.ok === true && typeof reply.bytes === 'string' && reply.bytes !== '') {
      return reply.bytes;
    }
    throw new Error('the page could not read the image: ' + ((reply && reply.err) || 'no answer'));
  }

  async function readImageBytes(job, settings) {
    if (job.bytes) return job.bytes;
    try {
      return await fetchBase64(job.url, settings);
    } catch (err) {
      if (!CT.isRefusalStatus(err && err.status)) throw err;
      return fetchBytesViaTab(job);
    }
  }

  async function runJob(job) {
    inFlight.add(job.key);
    let settings = null;
    try {
      settings = await readSettings();
      gate(settings, job);
      const base64 = await readImageBytes(job, settings);
      const boxes = await callModel(settings, base64);
      await cacheWrite(job.key, boxes);
      await sendResult(job.tabId, { type: 'result', key: job.key, ok: true, boxes });
    } catch (err) {
      const tries = (job.tries || 0) + 1;
      const result = {
        type: 'result',
        key: job.key,
        ok: false,
        err: describeError(err),
      };
      // "Nobody is configured" is a different failure for the tab than "the
      // translator failed": it earns a link to Settings, not a retry badge.
      if (settings && CT.configProblem(settings)) result.config = true;
      if (err instanceof PermanentError || tries > BACKOFF_MS.length) {
        await sendResult(job.tabId, result);
      } else {
        // Re-queue first, then wait: the job is never absent from storage, so an
        // unload during the backoff still leaves it queued.
        await requeue(job, tries);
        await sleep(BACKOFF_MS[tries - 1]);
      }
    } finally {
      inFlight.delete(job.key);
    }
  }

  // One request in flight globally. Each finished job comes back here for the
  // next one, so the loop is also the resume path after a context unload — no
  // alarm is needed to re-arm it.
  async function drainLoop() {
    for (;;) {
      const visible = await visibleUnion();
      const job = await takeJob(visible);
      if (!job) return;
      await runJob(job);
    }
  }

  function startDrain() {
    draining = true;
    drainLoop()
      .catch(function (err) {
        console.warn('[ct] queue drain failed', err);
      })
      .then(function () {
        draining = false;
        // Something asked for work while the loop was reading an empty queue;
        // run once more so that request is not stranded until the next message.
        if (rerun) {
          rerun = false;
          startDrain();
        }
      });
  }

  function kick() {
    if (draining) rerun = true;
    else startDrain();
  }

  /* ------------------------------------------------------------------- router */

  async function handleTranslate(message, tabId) {
    const boxes = await cachedBoxes(message.key);
    if (boxes) return { ok: true, boxes, cached: true };
    if (!inFlight.has(message.key)) await queueJob(makeJob(message, tabId));
    kick();
    return { ok: true, pending: true };
  }

  async function handleProgress(message, tabId) {
    // A content script report carries the counts; the popup asks with just a
    // tabId and gets back whatever the last report left behind.
    if (typeof message.translated === 'number') {
      const write = {};
      write['progress:' + tabId] = {
        translated: message.translated,
        pending: message.pending,
        failed: message.failed,
      };
      write['visible:' + tabId] = Array.isArray(message.visibleKeys) ? message.visibleKeys : [];
      await browser.storage.session.set(write);
      return { ok: true };
    }
    const name = 'progress:' + tabId;
    const stored = await browser.storage.session.get(name);
    return stored[name] || { translated: 0, pending: 0, failed: 0 };
  }

  async function handleSaveSettings(patch) {
    const settings = await saveSettings(patch);
    try {
      // runtime.sendMessage reaches the content scripts in every tab plus the
      // popup and options page, and skips this (the sender) listener.
      await browser.runtime.sendMessage({ type: 'settingsChanged' });
    } catch {
      // No popup, options page, or content script is open, so there is nobody
      // to notify; the rejection is Firefox's "receiving end does not exist".
    }
    return settings;
  }

  browser.runtime.onMessage.addListener(function (message, sender) {
    if (!message || typeof message.type !== 'string') return undefined;
    switch (message.type) {
      case 'translate':
        return handleTranslate(message, resolveTabId(message, sender));
      case 'progress':
        return handleProgress(message, resolveTabId(message, sender));
      case 'forget':
        return forgetKey(message.key).then(function () {
          return { ok: true };
        });
      case 'settings':
        return readSettings();
      case 'saveSettings':
        return handleSaveSettings(message.patch);
      case 'openOptions':
        return browser.runtime.openOptionsPage().then(function () {
          return { ok: true };
        });
      default:
        return undefined;
    }
  });

  // A fresh install has no endpoint or model, so take the reader to Settings
  // once. Deliberately not gated on details.reason: an update that finds the
  // extension unconfigured (e.g. storage was cleared) should open it too, and
  // a configured one never does.
  browser.runtime.onInstalled.addListener(async function () {
    try {
      const settings = await readSettings();
      if (CT.configProblem(settings)) await browser.runtime.openOptionsPage();
    } catch (err) {
      // An async listener's rejection would be unhandled here; surface it.
      console.warn('[ct] opening options on install failed', err);
    }
  });

  // A closed tab's visibility report would otherwise hold its keys in the union
  // forever, and its progress record would be read back for whichever tab id
  // Firefox hands out next.
  browser.tabs.onRemoved.addListener(function (tabId) {
    browser.storage.session
      .remove(['visible:' + tabId, 'progress:' + tabId])
      .catch(function (err) {
        console.warn('[ct] clearing session state for closed tab ' + tabId + ' failed', err);
      });
  });

  // Firefox re-runs this script every time it revives the background page, so
  // this is also the resume path: whatever was queued before an unload is picked
  // up here.
  kick();
})();
