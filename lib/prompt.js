(function () {
  if (!globalThis.CT) globalThis.CT = {};
  const CT = globalThis.CT;

  // The model emits a reasoning block before the answer (~1000 tokens measured
  // on real pages) and a dense 12-bubble page used 1733 of 2048. A truncated
  // array is the likeliest parse failure and the parser rejects it outright, so
  // the ceiling is generous; it is a ceiling, not an allocation.
  const MAX_TOKENS = 8192;

  // Wording verified against the live model in the spike: it returns
  // correctly-shaped JSON with tight boxes on a real page. The literal keys,
  // `ONLY a JSON array`, `fractions` and `sound effects` are load-bearing —
  // the parser and the overlay both assume that shape, and test/prompt.test.js
  // pins them.
  function buildPrompt(target) {
    return [
      'You are given one page of a comic (manga, doujinshi, or webtoon).',
      'Find every speech bubble, thought bubble, and narration box that contains readable text.',
      '',
      'Reply with ONLY a JSON array: no markdown, no prose, no explanation before or after it.',
      'Each array element is one bubble, an object with exactly these keys:',
      '{"x":0.0,"y":0.0,"w":0.1,"h":0.1,"src":"original text","dst":"translation in ' + target + '"}',
      '',
      '- x, y, w, h are fractions of the image (0..1) of the rectangle that tightly bounds the bubble: x,y is its top-left corner, w its width, h its height. Do not include the tail of a thought bubble or surrounding artwork.',
      '- src is the original text exactly as printed, in its original language. Keep line breaks inside the text as the two characters \\n.',
      '- dst is the same text translated into ' + target + '. Keep line breaks as \\n, keep the original punctuation, and do not add notes or honorific explanations.',
      '- Skip sound effects (onomatopoeia drawn into the artwork) and any meaningless lettering; do not translate them.',
      '- Return at most 15 entries.',
      '- Keep the array flat: no wrapper object, no extra keys, no comments, trailing commas, or code fences.',
      '- If the page has no text bubbles at all, reply with [].',
    ].join('\n');
  }

  // The single vision call: prompt first, then the downscaled JPEG. `prompt`
  // comes from buildPrompt so the language in the text always matches the one
  // the caller resolved from settings.
  function buildBody({ settings, base64, prompt }) {
    return {
      model: settings.model,
      temperature: 0,
      max_tokens: MAX_TOKENS,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + base64 } },
          ],
        },
      ],
    };
  }

  CT.buildPrompt = buildPrompt;
  CT.buildBody = buildBody;
})();
