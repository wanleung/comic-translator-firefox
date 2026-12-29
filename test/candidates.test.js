import test from 'node:test';
import assert from 'node:assert/strict';

import '../lib/ns.js';
import '../lib/candidates.js';

const CT = globalThis.CT;
const { isComicImage, isFetchableUrl, isRefusalStatus } = CT;

test('a large rendered box qualifies even with no natural size yet', () => {
  assert.equal(isComicImage({ renderedW: 800, renderedH: 600, naturalW: 0, naturalH: 0 }), true);
});

test('a large natural size qualifies even when the element is small', () => {
  assert.equal(isComicImage({ renderedW: 300, renderedH: 200, naturalW: 1000, naturalH: 1500 }), true);
});

test('a small image on both edges is not a candidate', () => {
  assert.equal(isComicImage({ renderedW: 300, renderedH: 200, naturalW: 100, naturalH: 100 }), false);
});

test('all-zero metrics are not a candidate', () => {
  assert.equal(isComicImage({ renderedW: 0, renderedH: 0, naturalW: 0, naturalH: 0 }), false);
});

test('missing metrics are not a candidate', () => {
  assert.equal(isComicImage({}), false);
  assert.equal(isComicImage({ renderedW: undefined, renderedH: undefined, naturalW: undefined, naturalH: undefined }), false);
});

test('one short edge disqualifies an otherwise large box', () => {
  assert.equal(isComicImage({ renderedW: 900, renderedH: 100, naturalW: 0, naturalH: 0 }), false);
  assert.equal(isComicImage({ renderedW: 0, renderedH: 0, naturalW: 1200, naturalH: 100 }), false);
});

test('http and https URLs are fetchable by the background', () => {
  assert.equal(isFetchableUrl('https://a/x.jpg'), true);
  assert.equal(isFetchableUrl('http://a/x.jpg'), true);
});

test('blob and data URLs are only readable by the content script', () => {
  assert.equal(isFetchableUrl('blob:https://a/uuid'), false);
  assert.equal(isFetchableUrl('data:image/png;base64,AA'), false);
});

test('unparseable and empty URLs are not fetchable', () => {
  assert.equal(isFetchableUrl('garbage'), false);
  assert.equal(isFetchableUrl(''), false);
});

test('a refused fetch is worth retrying from the page', () => {
  assert.equal(isRefusalStatus(401), true);
  assert.equal(isRefusalStatus(403), true);
});

test('other failures are not a refusal to read the image', () => {
  assert.equal(isRefusalStatus(200), false);
  assert.equal(isRefusalStatus(404), false);
  assert.equal(isRefusalStatus(503), false);
  assert.equal(isRefusalStatus(undefined), false);
});
