import test from 'node:test';
import assert from 'node:assert/strict';

import '../lib/ns.js';
import '../lib/sha1.js';

const CT = globalThis.CT;
const { sha1 } = CT;

test('sha1 matches the known vectors for empty and short inputs', () => {
  assert.equal(sha1(''), 'da39a3ee5e6b4b0d3255bfef95601890afd80709');
  assert.equal(sha1('abc'), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  assert.equal(
    sha1('The quick brown fox jumps over the lazy dog'),
    '2fd4e1c67a2d28fced849ee1bb76e7391b93eb12'
  );
});

test('sha1 pads correctly across the 64-byte block boundary', () => {
  assert.equal(sha1('a'.repeat(55)), 'c1c8bbdc22796e28c0e15163d20899b65621d65a');
  assert.equal(sha1('a'.repeat(64)), '0098ba824b5c16427bd7a1122a5a442a25ec644d');
  // 56 bytes leaves no room for the terminator in the first block, forcing
  // a whole extra padding block.
  assert.equal(sha1('a'.repeat(56)), 'c2db330f6083854c99d4b5bfb6e8f29f201be699');
});

test('sha1 hashes UTF-8 bytes, not UTF-16 code units', () => {
  assert.equal(sha1('日本語'), 'c12140a0ffb4e56481b4fe0a7a25040c2eafa9ca');
});
