import test from 'node:test';
import assert from 'node:assert/strict';

import '../lib/ns.js';
import '../lib/sha1.js';
import '../lib/cache.js';

const CT = globalThis.CT;
const { PROMPT_VERSION, normalizeUrl, cacheKey, lruEvict } = CT;

test('PROMPT_VERSION is the version baked into every cache key', () => {
  assert.equal(PROMPT_VERSION, 'p1');
});

test('normalizeUrl drops the query, the hash, and the host case', () => {
  assert.equal(
    normalizeUrl('http://Img.Cdn.Example.net/data/3373/41/001.jpg?verify=1797055200-abc'),
    'http://img.cdn.example.net/data/3373/41/001.jpg'
  );
  assert.equal(normalizeUrl('https://a.com/x.jpg#2'), 'https://a.com/x.jpg');
});

test('normalizeUrl keeps the path as-is', () => {
  assert.equal(normalizeUrl('https://a.com/Data/001.JPG'), 'https://a.com/Data/001.JPG');
});

test('normalizeUrl returns the empty string for an unparseable URL', () => {
  assert.equal(normalizeUrl('not a url'), '');
});

test('cacheKey ignores the query but tracks model, size, and language', () => {
  const base = { url: 'https://a/x.jpg?v=1', targetLang: 'zh-CN', model: 'vision-uncensored', maxEdge: 760 };
  const key = cacheKey(base);
  assert.equal(cacheKey({ ...base, url: 'https://a/x.jpg?v=2' }), key);
  assert.notEqual(cacheKey({ ...base, model: 'minicpm-v' }), key);
  assert.notEqual(cacheKey({ ...base, maxEdge: 512 }), key);
  assert.notEqual(cacheKey({ ...base, targetLang: 'en' }), key);
});

test('cacheKey ends in |targetLang|model|maxEdge|PROMPT_VERSION even for an unparseable URL', () => {
  const key = cacheKey({ url: 'not a url', targetLang: 'en', model: 'm', maxEdge: 760 });
  assert.equal(typeof key, 'string');
  assert.ok(key.endsWith('|en|m|760|p1'), key);
});

test('lruEvict returns the oldest keys beyond the cap', () => {
  assert.deepEqual(lruEvict([['a', 3], ['b', 2], ['c', 1]], 2), ['c']);
});

test('lruEvict returns nothing when at or under the cap', () => {
  assert.deepEqual(lruEvict([], 5), []);
  assert.deepEqual(lruEvict([['a', 1]], 5), []);
});

test('lruEvict does not mutate its input', () => {
  const index = [['a', 3], ['b', 2], ['c', 1]];
  const copy = [['a', 3], ['b', 2], ['c', 1]];
  lruEvict(index, 2);
  assert.deepStrictEqual(index, copy);
});
