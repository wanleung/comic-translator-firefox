import test from 'node:test';
import assert from 'node:assert/strict';

import '../lib/ns.js';
import '../lib/settings.js';
import '../lib/prompt.js';

const CT = globalThis.CT;
const { mergeSettings, langName, buildPrompt, buildBody } = CT;

test('buildPrompt states the reply contract the parser depends on', () => {
  const prompt = buildPrompt('Simplified Chinese');
  assert.equal(typeof prompt, 'string');
  for (const needle of [
    'ONLY a JSON array',
    'Simplified Chinese',
    '"x"',
    '"y"',
    '"w"',
    '"h"',
    '"src"',
    '"dst"',
    'fractions',
    'sound effects',
  ]) {
    assert.ok(prompt.includes(needle), `prompt is missing: ${needle}`);
  }
});

test('buildPrompt covers every bubble kind and stays a flat array', () => {
  const prompt = buildPrompt('English');
  assert.ok(prompt.includes('speech bubble'));
  assert.ok(prompt.includes('thought bubble'));
  assert.ok(prompt.includes('narration box'));
  assert.ok(prompt.includes('no markdown'));
  assert.ok(prompt.includes('at most 15'));
});

test('buildPrompt names the target language in the dst example and the instruction', () => {
  const prompt = buildPrompt('Traditional Chinese');
  assert.ok(prompt.includes('"dst":"translation in Traditional Chinese"'));
  assert.ok(prompt.includes('Traditional Chinese'));
});

test('buildBody produces the chat/completions request for one vision call', () => {
  const settings = mergeSettings({ model: 'vision-uncensored' });
  const body = buildBody({ settings, base64: 'QUJD', prompt: 'P' });
  assert.equal(body.model, 'vision-uncensored');
  assert.equal(body.temperature, 0);
  assert.ok(body.max_tokens >= 1500, `max_tokens too small: ${body.max_tokens}`);
  assert.equal(body.messages.length, 1);
  assert.equal(body.messages[0].role, 'user');
  assert.equal(body.messages[0].content[0].type, 'text');
  assert.equal(body.messages[0].content[0].text, 'P');
  assert.equal(body.messages[0].content[1].type, 'image_url');
  assert.equal(body.messages[0].content[1].image_url.url, 'data:image/jpeg;base64,QUJD');
});

test('buildBody serialises to JSON with nothing dropped', () => {
  const body = buildBody({ settings: mergeSettings(), base64: 'QUJD', prompt: 'P' });
  assert.deepEqual(JSON.parse(JSON.stringify(body)), body);
});

test('the body text carries the language of the prompt it was handed', () => {
  const settings = mergeSettings({ targetLang: 'en' });
  const body = buildBody({ settings, base64: 'QUJD', prompt: buildPrompt(langName('en')) });
  const text = body.messages[0].content[0].text;
  assert.ok(text.includes('English'));
  assert.equal(text.includes('Simplified Chinese'), false);
});
