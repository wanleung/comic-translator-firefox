(function () {
  if (!globalThis.CT) globalThis.CT = {};
  const CT = globalThis.CT;

  const MIN_FONT = 6;
  const MAX_FONT = 40;

  // Han, kana, and CJK punctuation occupy one em; everything else is treated
  // as half an em, which is close enough for a first guess at a bubble size.
  const CJK = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uff60]/;

  // Only the two-percentage form `object-position` takes on the target site is
  // understood; anything else (keywords, lengths) falls back to centred.
  function parsePosition(value) {
    const parts = typeof value === 'string' ? value.trim().split(/\s+/) : [];
    const out = [0.5, 0.5];
    for (let i = 0; i < 2; i += 1) {
      const match = parts[i] ? /^(-?\d+(?:\.\d+)?)%$/.exec(parts[i]) : null;
      if (match) out[i] = Math.min(1, Math.max(0, Number(match[1]) / 100));
    }
    return out;
  }

  // A comic <img> is usually sized by CSS with `object-fit: contain`, so the
  // element box is larger than the pixels actually painted and bubble
  // fractions have to be mapped into the painted rect, not the element box.
  function paintedRect(rect) {
    const box = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    const fit = rect.objectFit;
    if (fit !== 'contain' && fit !== 'scale-down') return box;
    const nw = rect.naturalWidth;
    const nh = rect.naturalHeight;
    if (!(nw > 0) || !(nh > 0) || !(rect.width > 0) || !(rect.height > 0)) return box;

    let scale = Math.min(rect.width / nw, rect.height / nh);
    // `scale-down` is `contain` that refuses to enlarge.
    if (fit === 'scale-down') scale = Math.min(scale, 1);

    const width = Math.round(nw * scale);
    const height = Math.round(nh * scale);
    const position = parsePosition(rect.objectPosition);
    return {
      left: rect.left + Math.floor((rect.width - width) * position[0]),
      top: rect.top + Math.floor((rect.height - height) * position[1]),
      width,
      height,
    };
  }

  function pickOrientation(box) {
    return box.h > box.w * 1.2 ? 'vertical' : 'horizontal';
  }

  function widthUnits(text) {
    let units = 0;
    for (const ch of String(text || '')) {
      if (ch !== '\n') units += CJK.test(ch) ? 1 : 0.5;
    }
    return units;
  }

  // A starting guess, not a measurement: the content script shrinks it in a
  // measure loop. `orientation` is not part of the area heuristic — the
  // estimate is deliberately symmetric — it is here so the call site reads
  // clearly and so a future vertical metric has a seam.
  function estimateFontSize({ text, boxW, boxH, orientation, fontScale }) {
    const units = Math.max(1, widthUnits(text));
    const scale = Number.isFinite(fontScale) ? fontScale : 1;
    const raw = Math.sqrt((boxW * boxH) / units) * scale;
    return Math.min(MAX_FONT, Math.max(MIN_FONT, Math.round(raw)));
  }

  CT.paintedRect = paintedRect;
  CT.pickOrientation = pickOrientation;
  CT.estimateFontSize = estimateFontSize;
})();
