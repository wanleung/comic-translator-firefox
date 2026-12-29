(function () {
  if (!globalThis.CT) globalThis.CT = {};
  const CT = globalThis.CT;

  // Site-agnostic gate for "this <img> is a comic page, not an ad or icon":
  // either the box on screen is big enough to be a page, or the pixels behind
  // it are (lazy-loaded images report a large natural size before CSS has
  // sized them). A missing or zero metric fails both rules on its own.
  const MIN_RENDERED_EDGE = 400;
  const MIN_NATURAL_EDGE = 800;

  function isComicImage({ renderedW, renderedH, naturalW, naturalH }) {
    const rendered =
      renderedW >= MIN_RENDERED_EDGE && renderedH >= MIN_RENDERED_EDGE;
    const natural = naturalW >= MIN_NATURAL_EDGE && naturalH >= MIN_NATURAL_EDGE;
    return rendered || natural;
  }

  // The background can only fetch web URLs; `blob:` and `data:` URLs exist
  // solely in the content script's origin, so those must be read there and
  // shipped over as bytes instead.
  function isFetchableUrl(url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  }

  // 401/403 from an image host means the request was refused for who it came
  // from (a referer or session check), not that the URL is dead: the same URL
  // fetched from the page itself, with the page's own headers, is accepted.
  // Other statuses are not worth a second route — 404 is a dead URL and 5xx
  // is the host failing, which the retry ladder already covers.
  function isRefusalStatus(status) {
    return status === 401 || status === 403;
  }

  CT.isComicImage = isComicImage;
  CT.isFetchableUrl = isFetchableUrl;
  CT.isRefusalStatus = isRefusalStatus;
})();
