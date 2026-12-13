import test from 'node:test';
import assert from 'node:assert/strict';

import '../lib/ns.js';
import '../lib/parse.js';

const CT = globalThis.CT;
const { ParseError, parseBoxes } = CT;

const valid = { x: 0.1, y: 0.2, w: 0.2, h: 0.1, src: 'あ', dst: '啊' };

function box(over) {
  return { ...valid, ...over };
}

function reply(entries) {
  return JSON.stringify(entries);
}

test('ParseError is an Error subclass', () => {
  const err = new ParseError('boom');
  assert.ok(err instanceof Error);
  assert.ok(err instanceof ParseError);
  assert.equal(err.message, 'boom');
});

test('a clean array returns every entry, in reading order', () => {
  const lower = box({ x: 0.1, y: 0.6, dst: '下' });
  const upper = box({ x: 0.5, y: 0.1, dst: '上' });
  const { boxes } = parseBoxes(reply([lower, upper]));
  assert.equal(boxes.length, 2);
  assert.deepEqual(boxes.map((b) => b.dst), ['上', '下']);
  assert.deepEqual(boxes[1], lower);
});

test('reading order breaks a y tie by x', () => {
  const right = box({ x: 0.5, y: 0.1, dst: '右' });
  const left = box({ x: 0.1, y: 0.1, dst: '左' });
  const { boxes } = parseBoxes(reply([right, left]));
  assert.deepEqual(boxes.map((b) => b.dst), ['左', '右']);
});

test('a markdown-fenced array parses like a clean one', () => {
  const entries = [valid, box({ x: 0.5, y: 0.7, dst: '好' })];
  const fenced = '```json\n' + reply(entries) + '\n```';
  assert.deepEqual(parseBoxes(fenced), parseBoxes(reply(entries)));
});

test('prose around the array parses like a clean one', () => {
  const entries = [valid, box({ x: 0.5, y: 0.7, dst: '好' })];
  const prose = 'Here you go: ' + reply(entries) + ' hope that helps';
  assert.deepEqual(parseBoxes(prose), parseBoxes(reply(entries)));
});

test('a reply with no array at all throws', () => {
  assert.throws(() => parseBoxes('I cannot read this image.'), ParseError);
  assert.throws(() => parseBoxes(''), ParseError);
  assert.throws(() => parseBoxes(undefined), ParseError);
});

test('a reply truncated mid-object throws instead of returning the prefix', () => {
  assert.throws(
    () => parseBoxes('[{"x":0.1,"y":0.1,"w":0.1,"h":0.1,"src":"a","ds'),
    ParseError
  );
});

test('a truncated tail after complete objects throws instead of a short page', () => {
  const truncated =
    '[{"x":0.1,"y":0.1,"w":0.1,"h":0.1,"src":"a","dst":"甲"},{"x":0.2,"y":0.1,"w":0.1,"h":0.1,"src":"b","ds';
  assert.throws(() => parseBoxes(truncated), ParseError);
});

test('an unbalanced bracket in trailing prose still yields the objects', () => {
  const entries = [valid];
  const text = 'Answer: ' + reply(entries) + ' (the ] bracket is not the end)';
  assert.deepEqual(parseBoxes(text), { boxes: [valid] });
});

test('boxes over the size gate are dropped', () => {
  const wide = box({ w: 0.95, dst: '宽' });
  const flat = box({ h: 0.0005, dst: '扁' });
  const { boxes } = parseBoxes(reply([wide, flat, valid]));
  assert.deepEqual(boxes, [valid]);
});

test('boxes under the size gate are dropped', () => {
  const hairline = box({ h: 0.0009, dst: '细' });
  assert.deepEqual(parseBoxes(reply([hairline, valid])).boxes, [valid]);
});

test('a page whose only entries fail the size gates throws', () => {
  assert.throws(() => parseBoxes(reply([box({ w: 0.95 }), box({ h: 0.0005 })])), ParseError);
});

test('a box hanging past the right or bottom edge is dropped', () => {
  const overRight = box({ x: 0.9, w: 0.5, dst: '右' });
  const overBottom = box({ y: 0.9, h: 0.5, dst: '下' });
  assert.throws(() => parseBoxes(reply([overRight])), ParseError);
  assert.throws(() => parseBoxes(reply([overBottom])), ParseError);
});

test('an entry with no usable dst is dropped', () => {
  const noDst = { ...valid };
  delete noDst.dst;
  assert.deepEqual(parseBoxes(reply([box({ dst: '' }), box({ dst: '   ' }), noDst, valid])).boxes, [
    valid,
  ]);
});

test('a page whose only entries have no dst throws', () => {
  assert.throws(() => parseBoxes(reply([box({ dst: '' })])), ParseError);
});

test('entries that are not objects are dropped', () => {
  assert.throws(() => parseBoxes('[1,"nope",null,true]'), ParseError);
});

test('an empty array is a valid answer', () => {
  assert.deepEqual(parseBoxes('[]'), { boxes: [] });
  assert.deepEqual(parseBoxes('No bubbles here: []'), { boxes: [] });
});

test('numeric fields given as strings are accepted', () => {
  const asText = { x: '0.1', y: '0.2', w: '0.2', h: '0.1', src: 'あ', dst: '啊' };
  assert.deepEqual(parseBoxes(reply([asText])).boxes, [valid]);
});

test('an entry with a non-numeric size is dropped', () => {
  assert.throws(() => parseBoxes(reply([box({ w: 'wide' })])), ParseError);
  assert.throws(() => parseBoxes(reply([box({ h: null })])), ParseError);
});

test('coordinates outside the page are clamped into [0, 1]', () => {
  const left = box({ x: -0.2, y: -0.1, dst: '左' });
  const right = box({ x: 1.015, y: 0.2, w: 0.001, dst: '右' });
  const { boxes } = parseBoxes(reply([left, right]));
  assert.deepEqual(boxes, [
    box({ x: 0, y: 0, dst: '左' }),
    box({ x: 1, y: 0.2, w: 0.001, dst: '右' }),
  ]);
});

test('all 20 entries of a long page come back; the 15-entry cap is a prompt rule', () => {
  const entries = [];
  for (let i = 0; i < 20; i += 1) {
    entries.push(box({ x: 0.01 * (i % 10), y: 0.01 * (i % 10), dst: 'b' + i }));
  }
  const { boxes } = parseBoxes(reply(entries));
  assert.equal(boxes.length, 20);
});
