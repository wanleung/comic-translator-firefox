// Content script: finds comic page <img>s, asks the background to translate
// them, and paints the translation over the original bubbles.
//
// Classic script listed after every lib/*.js in content_scripts[].js, so all
// the decision logic arrives on the CT global. No module syntax, and nothing
// is declared at top level: this file runs in the page's global scope
// alongside the site's own scripts.

(function () {
  'use strict';

  const CT = globalThis.CT;

  // A candidate is worth paying for once it is 1.5 viewports away, which gives
  // the one-request-at-a-time queue a page or two of lead time.
  const ROOT_MARGIN = '150% 0px';
  const SCAN_DEBOUNCE_MS = 300;
  const PROGRESS_DEBOUNCE_MS = 300;
  // A page with no answer after 30 s is probably stuck behind a long queue or
  // was dropped by the visibility filter; re-ask twice, then show the retry
  // badge. The background gives up on its own after three failed tries, so
  // this is the backstop for work that never ran at all.
  const REASK_MS = 30000;
  const MAX_REASKS = 2;
  const MIN_FONT_PX = 6;
  const SHRINK_FACTOR = 0.93;
  const MAX_SHRINK_STEPS = 20;
  // A box may widen this much past its own width to fit its text, but never
  // past the right edge of the image.
  const MAX_GROW = 1.5;
  const BUSY_LABEL = '…';
  const RETRY_LABEL = '重试 / Retry';
  const CONFIG_LABEL = '⚙ 需要設定 / Set up';

  // A content script cannot read its own tab id, so every message carries
  // `tabId: null` and the background fills it in from the message sender.
  const TAB_ID = null;

  // One record per candidate image: {img, url, key, askedKey, state, retries,
  // timer, visible, layer, host, boxEls, badge, boxes, laidW, laidH,
  // needsConfig, lastError}.
  // `state` is 'idle' | 'pending' | 'done' | 'failed'; `askedKey` is the cache
  // key the current ask went out under, so a repeat intersection of a page
  // already asked for under this key costs nothing.
  const pages = new Map();

  let settings = null;
  let started = false;
  let mutationObserver = null;
  let intersectionObserver = null;
  let scanTimer = 0;
  let progressTimer = 0;
  let relayoutFrame = 0;
  let progressQueued = false;
  let progressChain = Promise.resolve();

  /* ---------------------------------------------------------------- messages */

  function readSettings() {
    return browser.runtime.sendMessage({ type: 'settings' });
  }

  // A batch of intersections changes the state of several pages at once, so
  // reports are queued through a promise chain instead of being fired per
  // change: the calls coalesce, and a report always reaches the background
  // before the translate messages that follow it.
  function sendProgress() {
    if (!progressQueued) {
      progressQueued = true;
      progressChain = progressChain
        .then(function () {
          progressQueued = false;
          return flushProgress();
        })
        .catch(function (err) {
          // A lost report must not wedge the chain for every report behind it.
          console.warn('[ct] progress report failed', err);
        });
    }
    return progressChain;
  }

  function flushProgress() {
    let translated = 0;
    let pending = 0;
    let failed = 0;
    const visibleKeys = [];
    for (const page of pages.values()) {
      if (page.state === 'done') translated += 1;
      else if (page.state === 'pending') pending += 1;
      else if (page.state === 'failed') failed += 1;
      // The background's dropUnseen judges every queued job against this list,
      // so it must be the keys actually on screen, not the ones merely known.
      if (page.key && inViewport(page.img)) visibleKeys.push(page.key);
    }
    return browser.runtime
      .sendMessage({
        type: 'progress',
        tabId: TAB_ID,
        translated: translated,
        pending: pending,
        failed: failed,
        visibleKeys: visibleKeys,
      });
  }

  function onMessage(message) {
    if (!message || typeof message.type !== 'string') return undefined;
    if (message.type === 'result') {
      // A result for a key no page here asks about any more (the target
      // language changed while it was in flight) is stale and must not be
      // painted. The same image can appear twice in one document, and the
      // background dedupes that to one job, so every page under the key is
      // answered.
      for (const page of pagesWithKey(message.key)) {
        applyResult(page, message.ok === true, message.boxes, message.err, message.config === true);
      }
      return undefined;
    }
    if (message.type === 'settingsChanged') {
      applySettings();
      return undefined;
    }
    if (message.type === 'fetchBytes') {
      // The background's own fetch of this URL was refused by the host, so it
      // is asking the page to read it: a fetch from here carries the page's
      // Referer and cookies, which is what those hosts check. The reply is raw
      // base64, the same contract blob: and data: pages already use.
      return readBytes(message.url).then(
        function (base64) {
          return { ok: true, bytes: base64 };
        },
        function (err) {
          return { ok: false, err: describe(err) };
        },
      );
    }
    return undefined;
  }

  function pagesWithKey(key) {
    const found = [];
    for (const page of pages.values()) {
      if (page.key === key) found.push(page);
    }
    return found;
  }

  /* ------------------------------------------------------------------- setup */

  function siteAllowed() {
    return settings.enabled && CT.siteIsEnabled(settings.siteEnabled, location.hostname);
  }

  function start() {
    if (started) return;
    started = true;
    intersectionObserver = new IntersectionObserver(onIntersect, { rootMargin: ROOT_MARGIN });
    mutationObserver = new MutationObserver(onMutations);
    mutationObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src', 'style', 'class', 'width', 'height'],
    });
    window.addEventListener('resize', onRelayout);
    // Capture on the document rather than the window: a reader that scrolls an
    // inner element fires scroll on that element, and those events do not
    // reach the window.
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    // An <img> load event does not bubble, so capture it on the document: this
    // is both the relayout trigger for a tracked page and the discovery
    // trigger for one whose metrics only exist once its bytes arrived.
    document.addEventListener('load', onLoad, true);
    scan();
    // The background's visibility filter only knows what has already been
    // reported, so this first report has to precede the first translate.
    sendProgress();
  }

  function stop() {
    if (mutationObserver) {
      mutationObserver.disconnect();
      mutationObserver = null;
    }
    if (intersectionObserver) {
      intersectionObserver.disconnect();
      intersectionObserver = null;
    }
    window.removeEventListener('resize', onRelayout);
    document.removeEventListener('scroll', onScroll, { capture: true });
    document.removeEventListener('load', onLoad, true);
    clearTimeout(scanTimer);
    clearTimeout(progressTimer);
    scanTimer = 0;
    progressTimer = 0;
    if (relayoutFrame) {
      cancelAnimationFrame(relayoutFrame);
      relayoutFrame = 0;
    }
    for (const page of pages.values()) {
      clearTimeout(page.timer);
      removeOverlay(page);
    }
    pages.clear();
    started = false;
    // Zeros and an empty viewport list, so the background stops paying for
    // pages this tab is no longer showing.
    sendProgress();
  }

  /* ---------------------------------------------------------------- discovery */

  function scheduleScan() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, SCAN_DEBOUNCE_MS);
  }

  // Our own layer, boxes and badges are mutations of the observed subtree too,
  // so a relayout would otherwise schedule a document-wide scan every frame it
  // runs. Only a change the site made itself is worth re-scanning for.
  function onMutations(records) {
    for (const record of records) {
      // A write inside our own subtree — including the text nodes that
      // `textContent =` creates inside a box or badge — is never the site's
      // doing, and a text node is not an element so the per-node test below
      // cannot recognise it as ours.
      if (isOurs(record.target)) continue;
      if (record.type === 'attributes') return scheduleScan();
      // childList: the record's target is the container, which is one of the
      // site's own elements even when everything added to it is ours, so the
      // nodes have to be judged instead of the target.
      for (const node of record.addedNodes) if (!isOurs(node)) return scheduleScan();
      for (const node of record.removedNodes) if (!isOurs(node)) return scheduleScan();
    }
  }

  function isOurs(node) {
    return node.nodeType === 1 && node.closest('.ct-ov') !== null;
  }

  function scan() {
    for (const img of document.querySelectorAll('img')) {
      // A tracked page needs no re-measurement: the predicate only ever turns
      // an untracked image into a tracked one.
      if (pages.has(img)) continue;
      const rect = img.getBoundingClientRect();
      if (
        !CT.isComicImage({
          renderedW: rect.width,
          renderedH: rect.height,
          naturalW: img.naturalWidth,
          naturalH: img.naturalHeight,
        })
      ) {
        continue;
      }
      track(img);
    }
    prune();
  }

  function track(img) {
    if (pages.has(img)) return;
    if (!imageUrl(img)) return;
    pages.set(img, {
      img: img,
      url: '',
      key: null,
      askedKey: null,
      // True once the background has answered for `key`, either way. A page can
      // be `failed` without ever having been answered: the background drops a
      // queued job once the reader scrolls past it, and the re-ask budget then
      // runs out. Only an answered page may keep its answer across
      // intersections.
      answered: false,
      // Badge state: `needsConfig` picks the settings badge over the retry
      // badge, `lastError` is the badge's hover text.
      needsConfig: false,
      lastError: '',
      state: 'idle',
      retries: 0,
      timer: 0,
      visible: false,
      layer: null,
      host: null,
      boxEls: [],
      badge: null,
      boxes: null,
      laidW: 0,
      laidH: 0,
    });
    if (intersectionObserver) intersectionObserver.observe(img);
  }

  // A slide reader recycles its <img> elements as the album changes; a record
  // whose image left the document would otherwise hold the overlay, the
  // pending timer, and the element itself forever.
  function prune() {
    for (const [img, page] of pages) {
      if (img.isConnected) continue;
      clearTimeout(page.timer);
      if (intersectionObserver) intersectionObserver.unobserve(img);
      removeOverlay(page);
      pages.delete(img);
    }
  }

  function imageUrl(img) {
    return img.currentSrc || img.src || '';
  }

  function onIntersect(entries) {
    const toAsk = [];
    for (const entry of entries) {
      const page = pages.get(entry.target);
      if (!page) continue;
      page.visible = entry.isIntersecting;
      if (entry.isIntersecting) toAsk.push(page);
    }
    if (toAsk.length > 0) reportThenAsk(toAsk, false);
  }

  // The background filters queued jobs against the last viewport report it has
  // received, so the keys about to be asked for must already be in that report:
  // report first, then ask. `reset` drops the record that keeps a page already
  // asked for under its current key from being sent a second time.
  function reportThenAsk(list, reset) {
    sendProgress().then(function () {
      for (const page of list) {
        if (reset) page.askedKey = null;
        ask(page);
      }
    });
  }

  /* -------------------------------------------------------------------- asking */

  function ask(page) {
    if (!page.img.isConnected) return;
    const url = imageUrl(page.img);
    if (!url) return;
    page.url = url;
    page.key = CT.cacheKey({
      url: url,
      targetLang: settings.targetLang,
      model: settings.model,
      maxEdge: settings.maxEdge,
    });
    // Deciding this locally costs nothing and keeps an unconfigured extension
    // from queueing a job the background would refuse anyway, so the badge
    // points at Settings instead of at retry.
    if (CT.configProblem(settings)) {
      page.needsConfig = true;
      page.lastError = 'no model server configured — open the add-on settings';
      page.state = 'failed';
      render(page);
      sendProgress();
      return;
    }
    // A page recovering through rekey() drops the settings badge as soon as it
    // is asked again, rather than waiting for the answer to come back. The
    // hover text goes with it: the busy badge must not wear the last failure.
    page.needsConfig = false;
    page.lastError = '';
    // Repeat intersections must not re-send for a page that has been answered
    // for this key, or for one already in flight. A page that ran out of re-ask
    // attempts without ever being answered is neither: the reader coming back
    // to it is the signal that the work is wanted again, so it gets a fresh
    // budget instead of a permanent retry badge.
    if (page.askedKey === page.key) {
      if (page.answered || page.state === 'pending') return;
      page.retries = 0;
    }
    page.askedKey = page.key;
    page.state = 'pending';
    // render() places the layer as well as creating it: a badge inside a layer
    // with no geometry would sit at the layer's origin, not the image corner.
    render(page);
    armReask(page);
    // Distance from the viewport top: ascending is the order the reader will
    // reach them in, which is what the background's queue sorts on. Absolute,
    // so a page already scrolled past cannot outrank the one in front of them.
    const order = Math.round(Math.abs(page.img.getBoundingClientRect().top));
    if (CT.isFetchableUrl(url)) sendTranslate(page, order, null);
    else {
      readBytes(url).then(
        function (base64) {
          // The key may have moved on while the bytes were being read.
          if (page.askedKey === page.key) sendTranslate(page, order, base64);
        },
        function (err) {
          applyResult(page, false, null, 'could not read image bytes: ' + describe(err));
        },
      );
    }
  }

  function sendTranslate(page, order, base64) {
    const key = page.key;
    const message = {
      type: 'translate',
      key: key,
      url: page.url,
      order: order,
      tabId: TAB_ID,
    };
    // blob: and data: URLs only exist in this document, so the background
    // cannot fetch them and the bytes have to travel with the request.
    if (base64) message.bytes = base64;
    browser.runtime
      .sendMessage(message)
      .then(function (reply) {
        // A cache hit answers inline; a queued page comes back later as the
        // background's result broadcast.
        if (reply && reply.cached && page.askedKey === key) {
          applyResult(page, true, reply.boxes, null);
        }
      })
      .catch(function (err) {
        console.warn('[ct] translate request failed', err);
      });
    sendProgress();
  }

  function readBytes(url) {
    // The payload of a base64 data: URL is already the base64 the background
    // wants, so it needs no decoding round trip. A URL-encoded payload does, and
    // fetch reads those just as well as it reads blob:.
    if (url.slice(0, 5) === 'data:' && url.indexOf(';base64,') !== -1) {
      return Promise.resolve(url.slice(url.indexOf(';base64,') + ';base64,'.length));
    }
    return fetch(url)
      .then(function (response) {
        if (!response.ok) throw new Error('local image fetch failed: HTTP ' + response.status);
        return response.arrayBuffer();
      })
      .then(function (buffer) {
        // No Buffer in this scope, and btoa needs a binary string; chunked
        // because fromCharCode takes a bounded number of arguments.
        const bytes = new Uint8Array(buffer);
        const chunk = 0x8000;
        let binary = '';
        for (let start = 0; start < bytes.length; start += chunk) {
          binary += String.fromCharCode.apply(null, bytes.subarray(start, start + chunk));
        }
        return btoa(binary);
      });
  }

  function armReask(page) {
    clearTimeout(page.timer);
    page.timer = setTimeout(function () {
      page.timer = 0;
      if (page.state !== 'pending') return;
      if (page.retries >= MAX_REASKS) {
        applyResult(page, false, null, 'no answer from the translator');
        // That message is the absence of an answer, not an answer: keep the page
        // eligible so scrolling back to it re-asks.
        page.answered = false;
        return;
      }
      page.retries += 1;
      // Force a fresh send for the same key: the job may have been dropped by
      // the visibility filter while this page was off screen.
      page.askedKey = null;
      ask(page);
    }, REASK_MS);
  }

  function retry(page) {
    const key = page.key;
    page.retries = 0;
    page.askedKey = null;
    page.answered = false;
    page.needsConfig = false;
    // The cached answer may be the thing that is wrong, so drop it first and
    // only re-ask once the delete has landed.
    browser.runtime
      .sendMessage({ type: 'forget', key: key })
      .catch(function (err) {
        console.warn('[ct] forget failed', err);
      })
      .then(function () {
        ask(page);
      });
  }

  function applyResult(page, ok, boxes, err, config) {
    clearTimeout(page.timer);
    page.timer = 0;
    page.answered = true;
    if (ok) {
      page.state = 'done';
      page.retries = 0;
      page.needsConfig = false;
      page.lastError = '';
      page.boxes = Array.isArray(boxes) ? boxes : [];
      // The model saying "no bubbles" is a real answer: nothing to paint, and
      // a cover page must not keep a badge or a retry loop.
      if (page.boxes.length === 0) removeOverlay(page);
      else render(page);
    } else {
      page.state = 'failed';
      // The background tags a refusal from its config gate with `config`, so
      // the badge offers Settings instead of a doomed retry.
      page.needsConfig = config === true;
      page.lastError = err || 'translation failed';
      // Whatever was already painted stays painted; the badge offers a retry.
      render(page);
      console.warn('[ct] ' + page.url + ': ' + (err || 'translation failed'));
    }
    sendProgress();
  }

  function describe(err) {
    return err && err.message ? err.message : String(err);
  }

  /* ------------------------------------------------------------------ overlay */

  function positionedAncestor(el) {
    for (let node = el.parentElement; node; node = node.parentElement) {
      if (getComputedStyle(node).position !== 'static') return node;
    }
    return null;
  }

  function ensureLayer(page) {
    if (page.layer && page.layer.isConnected) return page.layer;
    // The layer is never allowed to eat a click: some readers turn pages with
    // fixed click-zone divs over the whole viewport, and only the badges may
    // take a pointer. Inline styles so no site stylesheet can undo them.
    const host = positionedAncestor(page.img) || document.body;
    const layer = document.createElement('div');
    layer.className = 'ct-ov';
    layer.style.position = host === document.body ? 'fixed' : 'absolute';
    layer.style.pointerEvents = 'none';
    layer.style.zIndex = '2147483000';
    host.appendChild(layer);
    page.layer = layer;
    page.host = host;
    page.boxEls = [];
    page.badge = null;
    return layer;
  }

  function removeOverlay(page) {
    if (page.layer) page.layer.remove();
    page.layer = null;
    page.host = null;
    page.boxEls = [];
    page.badge = null;
    page.laidW = 0;
    page.laidH = 0;
  }

  // The painted pixels, in viewport coordinates. A page <img> is usually sized
  // by CSS with object-fit: contain, so the element box is bigger than the
  // pixels and the fractions have to be mapped into the painted rect.
  function paintedRectOf(img) {
    const rect = img.getBoundingClientRect();
    const style = getComputedStyle(img);
    return CT.paintedRect({
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      objectFit: style.objectFit,
      objectPosition: style.objectPosition,
    });
  }

  // The layer's own coordinate space: the padding-box origin of its containing
  // block for an absolutely positioned layer, the viewport for a fixed one.
  function toLayerSpace(page, painted) {
    if (page.host === document.body) {
      return { left: painted.left, top: painted.top };
    }
    const hostRect = page.host.getBoundingClientRect();
    return {
      left: painted.left - hostRect.left - page.host.clientLeft,
      top: painted.top - hostRect.top - page.host.clientTop,
    };
  }

  function placeLayer(page, painted) {
    const origin = toLayerSpace(page, painted);
    page.layer.style.left = origin.left + 'px';
    page.layer.style.top = origin.top + 'px';
    page.layer.style.width = painted.width + 'px';
    page.layer.style.height = painted.height + 'px';
    page.laidW = painted.width;
    page.laidH = painted.height;
  }

  function render(page) {
    if (!page.img.isConnected) return;
    const painted = paintedRectOf(page.img);
    if (!(painted.width > 0) || !(painted.height > 0)) return;
    const layer = ensureLayer(page);
    placeLayer(page, painted);
    paintBoxes(page);
    syncBadge(page);
  }

  function paintBoxes(page) {
    const layer = page.layer;
    if (!layer) return;
    const width = page.laidW;
    const height = page.laidH;
    for (const el of page.boxEls) el.remove();
    page.boxEls = [];
    if (!page.boxes || page.boxes.length === 0) return;
    for (const box of page.boxes) {
      const left = Math.round(box.x * width);
      const top = Math.round(box.y * height);
      const boxW = Math.max(1, Math.round(box.w * width));
      const boxH = Math.max(1, Math.round(box.h * height));
      const el = document.createElement('div');
      el.className = 'ct-bx';
      el.style.left = left + 'px';
      el.style.top = top + 'px';
      el.style.width = boxW + 'px';
      el.style.height = boxH + 'px';
      el.style.background = settings.boxBg;
      el.style.color = settings.boxFg;
      const orientation = CT.pickOrientation({ w: boxW, h: boxH });
      if (orientation === 'vertical') el.style.writingMode = 'vertical-rl';
      el.textContent = box.dst;
      layer.appendChild(el);
      page.boxEls.push(el);
      fitText(page, el, box.dst, boxW, boxH, orientation, left);
    }
  }

  function overflows(el) {
    return el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
  }

  function shrinkToFit(el, size) {
    for (let step = 0; step < MAX_SHRINK_STEPS && size > MIN_FONT_PX && overflows(el); step += 1) {
      size = Math.max(MIN_FONT_PX, size * SHRINK_FACTOR);
      el.style.fontSize = Math.round(size) + 'px';
    }
    return size;
  }

  // estimateFontSize is an area heuristic, so the real fit is found by
  // measuring: shrink until the text fits or the floor is reached, and if it
  // still overflows at the floor let the box widen inside the image.
  function fitText(page, el, text, boxW, boxH, orientation, left) {
    let size = CT.estimateFontSize({
      text: text,
      boxW: boxW,
      boxH: boxH,
      orientation: orientation,
      fontScale: settings.fontScale,
    });
    el.style.fontSize = size + 'px';
    size = shrinkToFit(el, size);
    if (!overflows(el)) return;
    const grown = Math.min(boxW * MAX_GROW, page.laidW - left);
    if (grown > boxW + 1) {
      el.style.width = Math.round(grown) + 'px';
      shrinkToFit(el, size);
    }
  }

  /* -------------------------------------------------------------------- badge */

  function syncBadge(page) {
    if (!page.layer) return;
    if (page.needsConfig) setBadge(page, 'ct-badge--config', CONFIG_LABEL, openOptions);
    else if (page.state === 'pending') setBadge(page, 'ct-badge--busy', BUSY_LABEL);
    else if (page.state === 'failed') setBadge(page, 'ct-badge--fail', RETRY_LABEL, function () {
      retry(page);
    });
    else removeBadge(page);
  }

  // The content script has no options-page API of its own; the background
  // answers this by calling browser.runtime.openOptionsPage().
  function openOptions() {
    browser.runtime.sendMessage({ type: 'openOptions' }).catch(function (err) {
      console.warn('[ct] openOptions failed', err);
    });
  }

  function setBadge(page, modifier, label, onClick) {
    let badge = page.badge;
    if (!badge || !badge.isConnected) {
      badge = document.createElement('button');
      badge.type = 'button';
      page.layer.appendChild(badge);
      page.badge = badge;
    }
    // One badge element survives a state change, so the handler is replaced on
    // every call rather than accumulated; onclick (not addEventListener) is
    // what makes the replace complete. The busy badge passes no handler, and
    // the button still takes a click.
    badge.onclick = function (event) {
      event.preventDefault();
      event.stopPropagation();
      if (onClick) onClick();
    };
    badge.className = 'ct-badge ' + modifier;
    badge.textContent = label;
    // Hover text so a wrong endpoint is distinguishable from a dead one
    // without opening a console.
    badge.title = page.lastError;
  }

  function removeBadge(page) {
    if (page.badge) page.badge.remove();
    page.badge = null;
  }

  /* ------------------------------------------------------- relayout / events */

  function relayout() {
    for (const page of pages.values()) {
      if (!page.img.isConnected) continue;
      // An absolutely positioned layer moves with its containing block, so a
      // page off screen needs no work at all. A `fixed` layer does not scroll
      // with the page, so it must be repositioned even when its image is off
      // screen — otherwise it would sit in the viewport over the wrong art.
      // Skipping the absolute case keeps a scroll frame cheap on a reader with
      // a couple of hundred tracked pages.
      if (page.host !== document.body && !inViewport(page.img)) continue;
      // The layer lives inside the site's own DOM, so a reader that throws away
      // a page's container takes the layer with it: a page with boxes to show
      // has to rebuild it rather than just move it.
      const hasBoxes = page.boxes && page.boxes.length > 0;
      if (hasBoxes && (!page.layer || !page.layer.isConnected)) {
        render(page);
        continue;
      }
      if (!page.layer) {
        // A page asked for while its <img> had no rendered size has no layer
        // yet; the pending badge appears as soon as there is geometry to put it
        // on.
        if (page.state !== 'idle') render(page);
        continue;
      }
      const painted = paintedRectOf(page.img);
      if (!(painted.width > 0) || !(painted.height > 0)) continue;
      if (painted.width !== page.laidW || painted.height !== page.laidH) {
        // The painted size moved, so every px offset and every fitted font
        // size is stale: re-render the boxes rather than just move the layer.
        render(page);
      } else {
        const origin = toLayerSpace(page, painted);
        page.layer.style.left = origin.left + 'px';
        page.layer.style.top = origin.top + 'px';
      }
    }
  }

  function onRelayout() {
    if (relayoutFrame) return;
    relayoutFrame = requestAnimationFrame(function () {
      relayoutFrame = 0;
      relayout();
    });
  }

  function onScroll() {
    onRelayout();
    clearTimeout(progressTimer);
    progressTimer = setTimeout(sendProgress, PROGRESS_DEBOUNCE_MS);
  }

  function onLoad(event) {
    const el = event.target;
    if (!el || String(el.tagName).toUpperCase() !== 'IMG') return;
    const page = pages.get(el);
    if (!page) {
      scheduleScan();
      return;
    }
    // Natural size only exists once the bytes are in, so the painted rect every
    // box is placed from has just changed.
    onRelayout();
    // A reader that reuses one <img> for the next page changes its source
    // without adding an element, so this is where a new page is noticed.
    if (imageUrl(el) !== page.url) {
      // The boxes on screen belong to the previous page; leaving them up would
      // paint the old translation over the new art until the answer lands.
      page.boxes = null;
      page.state = 'idle';
      page.retries = 0;
      clearTimeout(page.timer);
      page.timer = 0;
      page.askedKey = null;
      removeOverlay(page);
      ask(page);
    }
  }

  function inViewport(img) {
    if (!img.isConnected) return false;
    const rect = img.getBoundingClientRect();
    return (
      rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth
    );
  }

  /* -------------------------------------------------------------- settings */

  function applySettings() {
    readSettings().then(
      function (stored) {
        settings = CT.mergeSettings(stored);
        if (!siteAllowed()) {
          if (started) stop();
          return;
        }
        // The site was off when this script ran, and the popup just turned it
        // on: discovery has not happened yet, so do it now rather than wait
        // for a reload.
        if (!started) {
          start();
          return;
        }
        rekey();
      },
      function (err) {
        console.warn('[ct] settings re-read failed', err);
      },
    );
  }

  // The cache key carries targetLang, model and maxEdge, so a settings change
  // moves every page onto a new key. Visible pages are re-asked (the background
  // answers from cache when it has the new key, and queues when it does not);
  // painted pages are re-rendered so new colours and font scale apply at once.
  function rekey() {
    const reask = [];
    for (const page of pages.values()) {
      if (!page.img.isConnected) continue;
      const url = imageUrl(page.img);
      if (!url) continue;
      page.url = url;
      const key = CT.cacheKey({
        url: url,
        targetLang: settings.targetLang,
        model: settings.model,
        maxEdge: settings.maxEdge,
      });
      const moved = key !== page.key;
      page.key = key;
      // Re-render through render(): the layer may have been discarded with its
      // container, and new colours or font scale need the boxes rebuilt anyway.
      if (page.boxes && page.boxes.length > 0) render(page);
      if (!moved && page.state === 'done') continue;
      if (page.visible) reask.push(page);
    }
    reportThenAsk(reask, true);
  }

  /* -------------------------------------------------------------------- boot */

  readSettings().then(
    function (stored) {
      settings = CT.mergeSettings(stored);
      browser.runtime.onMessage.addListener(onMessage);
      // Off for this host: no observers, no scanning, no overlay — but the
      // settingsChanged listener above stays, so the popup can turn the whole
      // thing on without a reload.
      if (siteAllowed()) start();
    },
    function (err) {
      console.warn('[ct] settings read failed; translation disabled for this page', err);
    },
  );
})();
