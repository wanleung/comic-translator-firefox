(function () {
  if (!globalThis.CT) globalThis.CT = {};
  const CT = globalThis.CT;

  const PROMPT_VERSION = 'p1';

  // Comic hosts often re-sign every image URL per session (?verify=token-sig),
  // so the query and hash must not reach the key or the cache never hits.
  function normalizeUrl(url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return '';
    }
    // The URL parser already lower-cases the host; only the query and hash
    // need to be dropped.
    parsed.search = '';
    parsed.hash = '';
    return parsed.href;
  }

  function cacheKey({ url, targetLang, model, maxEdge }) {
    return CT.sha1(normalizeUrl(url)) + '|' + targetLang + '|' + model + '|' + maxEdge + '|' + PROMPT_VERSION;
  }

  // `index` is [[key, at], …] newest first; returns the keys to delete so at
  // most `cap` remain, without mutating `index`.
  function lruEvict(index, cap) {
    if (index.length <= cap) return [];
    return index.slice(cap).map(function (entry) {
      return entry[0];
    });
  }

  CT.PROMPT_VERSION = PROMPT_VERSION;
  CT.normalizeUrl = normalizeUrl;
  CT.cacheKey = cacheKey;
  CT.lruEvict = lruEvict;
})();
