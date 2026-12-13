import test from 'node:test';
import assert from 'node:assert/strict';

import '../lib/ns.js';
import '../lib/settings.js';

const CT = globalThis.CT;
const { DEFAULTS, LANGS, mergeSettings, langName, siteIsEnabled, toggleSite, configProblem } = CT;

test('mergeSettings with no stored value yields the defaults', () => {
  assert.deepEqual(mergeSettings(undefined), DEFAULTS);
  assert.notEqual(mergeSettings(undefined).siteEnabled, DEFAULTS.siteEnabled);
});

test('mergeSettings overrides known keys only', () => {
  const merged = mergeSettings({ model: 'minicpm-v', bogus: 1 });
  assert.equal(merged.model, 'minicpm-v');
  assert.equal('bogus' in merged, false);
  for (const key of Object.keys(DEFAULTS)) {
    if (key === 'model') continue;
    assert.deepEqual(merged[key], DEFAULTS[key]);
  }
});

test('mergeSettings accepts a plain siteEnabled map and rejects anything else', () => {
  assert.deepEqual(mergeSettings({ siteEnabled: { 'a.com': false } }).siteEnabled, {
    'a.com': false,
  });
  assert.deepEqual(mergeSettings({ siteEnabled: 'nope' }).siteEnabled, {});
});

test('mergeSettings coerces numeric settings and rejects non-numeric ones', () => {
  assert.equal(mergeSettings({ maxEdge: '500' }).maxEdge, 500);
  assert.equal(mergeSettings({ maxEdge: 'abc' }).maxEdge, 760);
  assert.equal(mergeSettings({ quality: '0.9' }).quality, 0.9);
  assert.equal(mergeSettings({ quality: 'abc' }).quality, 0.75);
  assert.equal(mergeSettings({ fontScale: '1.5' }).fontScale, 1.5);
  assert.equal(mergeSettings({ fontScale: 'abc' }).fontScale, 1);
});

test('langName returns the model-facing language name', () => {
  assert.equal(langName('zh-CN'), 'Simplified Chinese');
  assert.equal(langName('zh-TW'), 'Traditional Chinese');
  assert.equal(langName('zz'), 'English');
});

test('the default target language is Traditional Chinese', () => {
  assert.equal(DEFAULTS.targetLang, 'zh-TW');
});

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
  assert.equal(configProblem(mergeSettings({ endpoint: 'localhost:4000/v1', model: 'm' })), '');
});

test('settings saved by an older version keep their endpoint', () => {
  const stored = mergeSettings({ endpoint: 'https://localhost:4000/v1', model: 'vision-uncensored' });
  assert.equal(stored.endpoint, 'https://localhost:4000/v1');
  assert.equal(configProblem(stored), '');
});

test('LANGS lists 12 complete entries', () => {
  assert.equal(LANGS.length, 12);
  for (const lang of LANGS) {
    assert.equal(typeof lang.code, 'string');
    assert.equal(typeof lang.name, 'string');
    assert.equal(typeof lang.model, 'string');
  }
});

test('siteIsEnabled is true unless the host is switched off', () => {
  assert.equal(siteIsEnabled({}, 'a.com'), true);
  assert.equal(siteIsEnabled({ 'a.com': false }, 'a.com'), false);
});

test('toggleSite drives siteIsEnabled', () => {
  assert.equal(siteIsEnabled(toggleSite({}, 'a.com', false), 'a.com'), false);
  assert.equal(siteIsEnabled(toggleSite({ 'a.com': false }, 'a.com', true), 'a.com'), true);
  const base = { 'a.com': false };
  toggleSite(base, 'a.com', true);
  assert.deepEqual(base, { 'a.com': false });
});
