(function () {
  if (!globalThis.CT) globalThis.CT = {};
  const CT = globalThis.CT;

  const FIELDS = ['x', 'y', 'w', 'h', 'src', 'dst'];

  // Sanity gates from the plan: a bubble must be a plausible fraction of the
  // page and must not hang off the right or bottom edge.
  const MIN_EDGE = 0.001;
  const MAX_EDGE = 0.6;
  const MAX_OVERHANG = 1.02;

  class ParseError extends Error {
    constructor(message) {
      super(message);
      this.name = 'ParseError';
    }
  }

  function clamp(value) {
    if (value < 0) return 0;
    if (value > 1) return 1;
    return value;
  }

  // Strings are what the model produces when it feels chatty about numbers;
  // anything else (null, true, 'wide') becomes NaN and drops its entry.
  function toNumber(value) {
    if (typeof value === 'number') return value;
    if (typeof value === 'string' && value.trim() !== '') return Number(value);
    return NaN;
  }

  function stripFences(text) {
    return text.replace(/```[a-zA-Z]*\n?/g, '');
  }

  // The region from the first '[' to the last ']' of the stripped reply.
  function arrayRegion(text) {
    const start = text.indexOf('[');
    if (start === -1) return '';
    const end = text.lastIndexOf(']');
    if (end < start) return '';
    return text.slice(start, end + 1);
  }

  function hasAllFields(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    return FIELDS.every(function (field) {
      return Object.prototype.hasOwnProperty.call(value, field);
    });
  }

  // A region whose braces do not balance ends inside a half-written object, so
  // whatever the per-object scan recovered is a truncated page, not a short one.
  function bracesBalance(region) {
    let depth = 0;
    for (let i = 0; i < region.length; i += 1) {
      if (region[i] === '{') depth += 1;
      else if (region[i] === '}') depth -= 1;
      if (depth < 0) return false;
    }
    return depth === 0;
  }

  // Whole objects only: `\{[^{}]*\}` cannot match an object that was cut off,
  // so a truncated tail leaves an unbalanced brace for `bracesBalance` to catch.
  function salvageObjects(region) {
    const matches = region.match(/\{[^{}]*\}/g);
    if (!matches || matches.length === 0) return null;
    const objects = [];
    for (let i = 0; i < matches.length; i += 1) {
      let value;
      try {
        value = JSON.parse(matches[i]);
      } catch {
        return null;
      }
      // Half an object usually means half a record; refuse the whole page
      // rather than paint a partial translation over the art.
      if (!hasAllFields(value)) return null;
      objects.push(value);
    }
    return objects;
  }

  function readEntries(region) {
    let parsed;
    try {
      parsed = JSON.parse(region);
    } catch {
      if (!bracesBalance(region)) {
        throw new ParseError('model reply is truncated mid-object');
      }
      const salvaged = salvageObjects(region);
      if (!salvaged) throw new ParseError('no complete bubble objects in model reply');
      return salvaged;
    }
    if (!Array.isArray(parsed)) throw new ParseError('model reply is not a JSON array');
    return parsed;
  }

  function keepEntry(entry) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const x = toNumber(entry.x);
    const y = toNumber(entry.y);
    const w = toNumber(entry.w);
    const h = toNumber(entry.h);
    if (![x, y, w, h].every(Number.isFinite)) return null;
    if (w < MIN_EDGE || w > MAX_EDGE || h < MIN_EDGE || h > MAX_EDGE) return null;
    if (x + w > MAX_OVERHANG || y + h > MAX_OVERHANG) return null;
    if (typeof entry.dst !== 'string' || entry.dst.trim() === '') return null;
    return { x: clamp(x), y: clamp(y), w: clamp(w), h: clamp(h), src: entry.src, dst: entry.dst };
  }

  function readingOrder(a, b) {
    if (a.y !== b.y) return a.y - b.y;
    return a.x - b.x;
  }

  function parseBoxes(text) {
    if (typeof text !== 'string') throw new ParseError('model reply is not text');
    const region = arrayRegion(stripFences(text));
    if (region === '') throw new ParseError('no JSON array in model reply');
    const entries = readEntries(region);
    const boxes = [];
    for (let i = 0; i < entries.length; i += 1) {
      const box = keepEntry(entries[i]);
      if (box) boxes.push(box);
    }
    // An array that parsed but yielded nothing usable is a failed page; an
    // empty array is the model saying the page has no bubbles, which is real.
    if (boxes.length === 0 && entries.length > 0) {
      throw new ParseError('every bubble entry failed the sanity gates');
    }
    boxes.sort(readingOrder);
    return { boxes };
  }

  CT.ParseError = ParseError;
  CT.parseBoxes = parseBoxes;
})();
