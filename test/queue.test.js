import test from 'node:test';
import assert from 'node:assert/strict';

import '../lib/ns.js';
import '../lib/queue.js';

const CT = globalThis.CT;
const { enqueue, takeNext, dropUnseen } = CT;

function job(key, order) {
  return { key, url: `https://a/${key}.jpg`, order, tabId: 1, tries: 0 };
}

test('enqueue on an empty queue returns the job', () => {
  const a = job('a', 0);
  assert.deepStrictEqual(enqueue([], a), [a]);
});

test('enqueue dedupes by key even when the other fields differ', () => {
  const a = job('a', 0);
  const queued = enqueue([], a);
  const again = enqueue(queued, { ...a, url: 'other' });
  assert.equal(again.length, 1);
  assert.deepStrictEqual(again[0], a);
});

test('enqueue sorts by order ascending', () => {
  const later = job('a', 5);
  const sooner = job('b', 1);
  assert.deepStrictEqual(enqueue([later], sooner), [sooner, later]);
});

test('enqueue keeps insertion order for equal order values', () => {
  const first = job('a', 3);
  const second = job('b', 3);
  assert.deepStrictEqual(enqueue([first], second), [first, second]);
});

test('enqueue does not mutate the array the caller read from storage', () => {
  const later = job('a', 5);
  const original = [later];
  const copy = [{ ...later }];
  const out = enqueue(original, job('b', 1));
  assert.deepStrictEqual(original, copy);
  assert.notEqual(out, original);
});

test('takeNext on an empty queue yields nothing to do', () => {
  assert.deepStrictEqual(takeNext([]), [null, []]);
});

test('takeNext takes the first job and returns the rest', () => {
  const a = job('a', 0);
  const b = job('b', 1);
  const original = [a, b];
  const copy = [{ ...a }, { ...b }];
  assert.deepStrictEqual(takeNext(original), [a, [b]]);
  assert.deepStrictEqual(original, copy);
});

test('dropUnseen keeps only jobs whose key is in the viewport', () => {
  const a = job('a', 0);
  const b = job('b', 1);
  const c = job('c', 2);
  assert.deepStrictEqual(dropUnseen([a, b, c], ['b']), [b]);
});

test('dropUnseen with nothing visible empties the queue', () => {
  const a = job('a', 0);
  const b = job('b', 1);
  assert.deepStrictEqual(dropUnseen([a, b], []), []);
});

test('dropUnseen does not mutate its input', () => {
  const a = job('a', 0);
  const original = [a];
  const copy = [{ ...a }];
  dropUnseen(original, []);
  assert.deepStrictEqual(original, copy);
});
