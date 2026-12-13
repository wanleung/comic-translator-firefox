import test from 'node:test';
import assert from 'node:assert/strict';

import '../lib/ns.js';
import '../lib/layout.js';

const CT = globalThis.CT;
const { paintedRect, pickOrientation, estimateFontSize } = CT;

test('objectFit fill or missing returns the input rect unchanged', () => {
  const rect = { left: 10, top: 20, width: 800, height: 600, naturalWidth: 1000, naturalHeight: 1500 };
  const same = { left: 10, top: 20, width: 800, height: 600 };
  assert.deepEqual(paintedRect(rect), same);
  assert.deepEqual(paintedRect({ ...rect, objectFit: 'fill' }), same);
  assert.deepEqual(paintedRect({ ...rect, objectFit: 'cover' }), same);
});

test('objectFit contain maps the box to the visible pixels, centred', () => {
  const out = paintedRect({
    left: 100,
    top: 50,
    width: 800,
    height: 800,
    naturalWidth: 1000,
    naturalHeight: 1500,
    objectFit: 'contain',
    objectPosition: '50% 50%',
  });
  assert.equal(out.width, 533);
  assert.equal(out.height, 800);
  assert.equal(out.left, 100 + 133);
  assert.equal(out.top, 50);
});

test('objectFit contain with objectPosition 0% 0% pins the painted rect to the top left', () => {
  const out = paintedRect({
    left: 100,
    top: 50,
    width: 800,
    height: 800,
    naturalWidth: 1000,
    naturalHeight: 1500,
    objectFit: 'contain',
    objectPosition: '0% 0%',
  });
  assert.deepEqual(out, { left: 100, top: 50, width: 533, height: 800 });
});

test('objectFit scale-down never upscales', () => {
  const out = paintedRect({
    left: 0,
    top: 0,
    width: 2000,
    height: 2000,
    naturalWidth: 400,
    naturalHeight: 300,
    objectFit: 'scale-down',
  });
  assert.deepEqual(out, { left: 800, top: 850, width: 400, height: 300 });
});

test('paintedRect returns the input when the image has no intrinsic size yet', () => {
  const rect = { left: 5, top: 7, width: 640, height: 480, naturalWidth: 0, naturalHeight: 0, objectFit: 'contain' };
  assert.deepEqual(paintedRect(rect), { left: 5, top: 7, width: 640, height: 480 });
});

test('pickOrientation calls a clearly tall box vertical', () => {
  assert.equal(pickOrientation({ w: 0.1, h: 0.4 }), 'vertical');
  assert.equal(pickOrientation({ w: 0.4, h: 0.1 }), 'horizontal');
  assert.equal(pickOrientation({ w: 0.2, h: 0.2 }), 'horizontal');
});

test('longer text gets a smaller font in the same box', () => {
  const short = estimateFontSize({ text: '你好世界', boxW: 60, boxH: 40, orientation: 'horizontal', fontScale: 1 });
  const long = estimateFontSize({
    text: '你好世界你好世界你好世界你好世界你好世界你好世界你好世界你好世界',
    boxW: 60,
    boxH: 40,
    orientation: 'horizontal',
    fontScale: 1,
  });
  assert.ok(short > long, `${short} should exceed ${long}`);
});

test('a larger box gets a larger font for the same text', () => {
  const text = '你好世界你好';
  const small = estimateFontSize({ text, boxW: 40, boxH: 30, orientation: 'horizontal', fontScale: 1 });
  const big = estimateFontSize({ text, boxW: 60, boxH: 45, orientation: 'horizontal', fontScale: 1 });
  assert.ok(big > small, `${big} should exceed ${small}`);
});

test('CJK counts as a full width unit, Latin as half', () => {
  const cjk = estimateFontSize({ text: '你好世界', boxW: 60, boxH: 40, orientation: 'horizontal', fontScale: 1 });
  const latin = estimateFontSize({ text: 'abcd', boxW: 60, boxH: 40, orientation: 'horizontal', fontScale: 1 });
  assert.ok(latin > cjk, `${latin} should exceed ${cjk}`);
});

test('newlines split lines but add no width units', () => {
  const split = estimateFontSize({ text: '你好\n世界', boxW: 60, boxH: 40, orientation: 'horizontal', fontScale: 1 });
  const joined = estimateFontSize({ text: '你好世界', boxW: 60, boxH: 40, orientation: 'horizontal', fontScale: 1 });
  assert.equal(split, joined);
});

test('the area heuristic is symmetric between a tall box and its mirror', () => {
  // Long enough that neither estimate sits on the 40px cap, so the equality
  // is the heuristic's own and not the clamp's.
  const text = '你好世界你好世界你好世界你好世界';
  const vertical = estimateFontSize({ text, boxW: 40, boxH: 200, orientation: 'vertical', fontScale: 1 });
  const horizontal = estimateFontSize({ text, boxW: 200, boxH: 40, orientation: 'horizontal', fontScale: 1 });
  assert.ok(vertical > 6 && vertical < 40, String(vertical));
  assert.equal(vertical, horizontal);
});

test('every estimate is an integer within [6, 40]', () => {
  const texts = ['', 'a', '你好', 'Hello world, this is a fairly long bubble line.', '你好世界'.repeat(30)];
  const boxes = [
    { w: 1, h: 1 },
    { w: 10, h: 10 },
    { w: 500, h: 500 },
    { w: 2, h: 400 },
  ];
  for (const text of texts) {
    for (const box of boxes) {
      for (const fontScale of [0.5, 1, 2]) {
        const size = estimateFontSize({ text, boxW: box.w, boxH: box.h, orientation: 'horizontal', fontScale });
        assert.ok(Number.isInteger(size) && size >= 6 && size <= 40, `${text.length}/${box.w}x${box.h}/${fontScale} -> ${size}`);
      }
    }
  }
});

test('fontScale 2 on a huge box is still capped at 40', () => {
  const size = estimateFontSize({ text: 'hi', boxW: 4000, boxH: 4000, orientation: 'horizontal', fontScale: 2 });
  assert.equal(size, 40);
});

test('fontScale 0.5 never exceeds the unscaled estimate', () => {
  const params = { text: '你好世界你好世界', boxW: 80, boxH: 50, orientation: 'horizontal' };
  assert.ok(estimateFontSize({ ...params, fontScale: 0.5 }) <= estimateFontSize({ ...params, fontScale: 1 }));
});
