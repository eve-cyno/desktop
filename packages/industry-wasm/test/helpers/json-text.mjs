// JSON text helpers that never parse numbers, so an int64 above 2^53 stays exact.
//   minifyJson(text)         removes the whitespace outside strings (the MarshalIndent text of a golden becomes the engine's compact form)
//   memberRaw(line, key)     the raw text of a top-level member of a JSON object line, cut by a string-aware scanner
//   integerTokens(text)      the integer literals outside strings, as text, in order

/** Index just past the string that starts at `i` (text[i] is the opening quote); an escape skips the next unit. */
function stringEnd(text, i) {
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '\\') j++;
    else if (text[j] === '"') return j + 1;
  }
  throw new Error('json-text: unterminated string');
}

const SPACE = new Set([' ', '\t', '\n', '\r']);

export function minifyJson(text) {
  let out = '';
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '"') { const e = stringEnd(text, i); out += text.slice(i, e); i = e; } else { if (!SPACE.has(c)) out += c; i++; }
  }
  return out;
}

/** The raw text of member `key` of the top-level object in `line` (undefined when absent). */
export function memberRaw(line, key) {
  let i = 0;
  while (SPACE.has(line[i])) i++;
  if (line[i] !== '{') throw new Error('json-text: not an object');
  i++;
  for (;;) {
    while (SPACE.has(line[i])) i++;
    if (line[i] === '}') return undefined;
    if (line[i] === ',') { i++; continue; }
    if (line[i] !== '"') throw new Error(`json-text: a key was expected at ${i}`);
    const kEnd = stringEnd(line, i);
    const name = JSON.parse(line.slice(i, kEnd));
    i = kEnd;
    while (SPACE.has(line[i])) i++;
    if (line[i] !== ':') throw new Error(`json-text: ':' expected at ${i}`);
    i++;
    while (SPACE.has(line[i])) i++;
    const start = i;
    let depth = 0;
    for (; i < line.length; i++) {
      const c = line[i];
      if (c === '"') { i = stringEnd(line, i) - 1; continue; }
      if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') { if (depth === 0) break; depth--; }
      else if (c === ',' && depth === 0) break;
    }
    if (name === key) return line.slice(start, i).trimEnd();
  }
}

/** Integer literals (no fraction, no exponent) outside strings, as text. */
export function integerTokens(text) {
  const out = [];
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '"') { i = stringEnd(text, i); continue; }
    if (c === '-' || (c >= '0' && c <= '9')) {
      let j = i + 1;
      while (j < text.length && /[0-9.eE+-]/.test(text[j])) j++;
      const tok = text.slice(i, j);
      if (/^-?\d+$/.test(tok)) out.push(tok);
      i = j;
      continue;
    }
    i++;
  }
  return out;
}

/** Index of the first difference between two strings, -1 when equal (assert on this, never on a 170 KB string). */
export function firstDiff(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : n;
}
