(function () {
  if (!globalThis.CT) globalThis.CT = {};
  const CT = globalThis.CT;

  const LANGS = [
    { code: 'zh-CN', name: '简体中文', model: 'Simplified Chinese' },
    { code: 'zh-TW', name: '繁體中文', model: 'Traditional Chinese' },
    { code: 'en', name: 'English', model: 'English' },
    { code: 'ja', name: '日本語', model: 'Japanese' },
    { code: 'ko', name: '한국어', model: 'Korean' },
    { code: 'th', name: 'ไทย', model: 'Thai' },
    { code: 'id', name: 'Bahasa Indonesia', model: 'Indonesian' },
    { code: 'es', name: 'Español', model: 'Spanish' },
    { code: 'fr', name: 'Français', model: 'French' },
    { code: 'de', name: 'Deutsch', model: 'German' },
    { code: 'ru', name: 'Русский', model: 'Russian' },
    { code: 'vi', name: 'Tiếng Việt', model: 'Vietnamese' },
  ];

  const DEFAULTS = {
    // An unset model server is a state the UI must surface, not a wrong guess
    // at someone's LAN address. The endpoint should be https: a fetch of an
    // http endpoint from an https comic page is blocked as mixed content.
    endpoint: '',
    model: '',
    targetLang: 'zh-TW',
    enabled: true,
    siteEnabled: {},
    maxEdge: 760,
    quality: 0.75,
    boxBg: '#ffffff',
    boxFg: '#111111',
    fontScale: 1,
  };

  const NUMERIC_KEYS = ['maxEdge', 'quality', 'fontScale'];

  function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  function mergeSettings(stored) {
    const settings = Object.assign({}, DEFAULTS, {
      siteEnabled: Object.assign({}, DEFAULTS.siteEnabled),
    });
    if (!isPlainObject(stored)) return settings;
    for (const key of Object.keys(DEFAULTS)) {
      if (!(key in stored)) continue;
      const value = stored[key];
      if (NUMERIC_KEYS.indexOf(key) !== -1) {
        const n = Number(value);
        if (!Number.isNaN(n)) settings[key] = n;
      } else if (key === 'siteEnabled') {
        if (isPlainObject(value)) settings.siteEnabled = Object.assign({}, value);
      } else {
        settings[key] = value;
      }
    }
    return settings;
  }

  function langName(code) {
    for (const lang of LANGS) {
      if (lang.code === code) return lang.model;
    }
    return 'English';
  }

  // Returns '' when the settings name a usable model server, otherwise a
  // phrase naming what is missing: 'model server', 'model', or
  // 'model server and model'. A scheme is not required to count as set.
  function configProblem(settings) {
    const endpoint = String(settings.endpoint || '').trim();
    const model = String(settings.model || '').trim();
    if (endpoint && model) return '';
    if (!endpoint && !model) return 'model server and model';
    return endpoint ? 'model' : 'model server';
  }

  function siteIsEnabled(siteEnabled, host) {
    return siteEnabled[host] !== false;
  }

  function toggleSite(map, host, on) {
    const next = Object.assign({}, map);
    if (on === true) delete next[host];
    else next[host] = false;
    return next;
  }

  CT.LANGS = LANGS;
  CT.DEFAULTS = DEFAULTS;
  CT.mergeSettings = mergeSettings;
  CT.configProblem = configProblem;
  CT.langName = langName;
  CT.siteIsEnabled = siteIsEnabled;
  CT.toggleSite = toggleSite;
})();
