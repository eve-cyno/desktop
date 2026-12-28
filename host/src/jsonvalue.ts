// The one rule set for "a plugin value must be plain JSON" (plugin storage, service params and results). Pure (no Electron).
//  - Size first: jsonWidth counts the exact UTF-8 size of the JSON text, with early exit once the caller's cap is passed, so
//    an enormous value is refused before anything serialises it; only a value inside the cap is walked.
//  - The walk accepts null, booleans, finite numbers, strings, arrays and plain objects (Object.prototype or null prototype).
//    It refuses a hole in an array, an own `__proto__` key (JSON.parse creates one; spreading it would change a prototype),
//    anything deeper than MAX_JSON_DEPTH and anything with more nodes than the node cap (MAX_JSON_NODES, or half the byte cap + 1
//    when that is more: a node is at least 2 bytes of JSON, so every value inside the byte cap passes the node rule).
export const MAX_JSON_NODES = 200_000;
export const MAX_JSON_DEPTH = 64;

function walk(root: unknown, maxNodes: number): 'ok' | 'not_json' | 'too_deep' {
  let nodes = 0;
  const go = (x: unknown, depth: number): 'ok' | 'not_json' | 'too_deep' => {
    if (depth > MAX_JSON_DEPTH) return 'too_deep';
    if (++nodes > maxNodes) return 'not_json';
    if (x === null || typeof x === 'string' || typeof x === 'boolean') return 'ok';
    if (typeof x === 'number') return Number.isFinite(x) ? 'ok' : 'not_json';
    if (Array.isArray(x)) {
      for (let i = 0; i < x.length; i++) {
        if (!(i in x)) return 'not_json';
        const r = go(x[i], depth + 1);
        if (r !== 'ok') return r;
      }
      return 'ok';
    }
    if (typeof x !== 'object') return 'not_json';
    const proto = Object.getPrototypeOf(x);
    if (proto !== Object.prototype && proto !== null) return 'not_json';
    if (Object.hasOwn(x, '__proto__')) return 'not_json';
    for (const i of Object.values(x)) {
      const r = go(i, depth + 1);
      if (r !== 'ok') return r;
    }
    return 'ok';
  };
  return go(root, 0);
}

export type JsonCheck =
  | { ok: true; text: string; bytes: number }
  | { ok: false; reason: 'not_json' | 'too_large' | 'too_deep' };

/** Width in UTF-8 bytes of `s` as a JSON string literal (quotes and escapes included); stops once `limit` is passed. */
function stringWidth(s: string, limit: number): number {
  let n = 2;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20) n += (c >= 8 && c <= 10) || c === 12 || c === 13 ? 2 : 6;
    else if (c === 0x22 || c === 0x5c) n += 2;
    else if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdfff) {
      if (c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) { n += 4; i++; } else n += 6; // pair, or a lone surrogate (escaped)
    } else n += 3;
    if (n > limit) return n;
  }
  return n;
}

/**
 * The exact UTF-8 byte length of `JSON.stringify(value)` for plain-JSON input, or `cap + 1` as soon as the running count passes
 * `cap`. Iterative (an explicit stack), so its cost is O(cap) for any plain structure: a cycle, a sparse array with a huge
 * length or a 300 MB string. A typed array or buffer view, or a boxed String, Number or Boolean, is not plain JSON: it throws
 * (checkJson answers `not_json`) before its keys are listed, because listing them would cost O(length). An array element that is undefined, a function or a symbol counts as `null`; an object key with such a value is skipped.
 */
export function jsonWidth(value: unknown, cap: number): number {
  let n = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const v = stack.pop();
    switch (typeof v) {
      case 'string': n += stringWidth(v, cap - n); break;
      case 'number': n += Number.isFinite(v) ? String(v).length : 4; break;
      case 'boolean': n += v ? 4 : 5; break;
      case 'object': {
        if (v === null) { n += 4; break; }
        if (ArrayBuffer.isView(v) || v instanceof String || v instanceof Number || v instanceof Boolean) throw new TypeError('not plain JSON');
        if (Array.isArray(v)) {
          n += 2 + (v.length > 0 ? v.length - 1 : 0); // brackets and commas
          if (n > cap) return cap + 1;
          for (let i = 0; i < v.length; i++) {
            const x = v[i];
            stack.push(x === undefined || typeof x === 'function' || typeof x === 'symbol' ? null : x);
          }
        } else {
          const o = v as Record<string, unknown>;
          let k = 0;
          for (const key of Object.keys(o)) {
            const x = o[key];
            if (x === undefined || typeof x === 'function' || typeof x === 'symbol') continue;
            n += stringWidth(key, cap - n) + 1 + (k++ > 0 ? 1 : 0); // "key", the colon and the comma before it
            if (n > cap) return cap + 1;
            stack.push(x);
          }
          n += 2;
        }
        break;
      }
      default: break; // undefined, a function or a symbol at the root (JSON.stringify gives undefined); a bigint (stringify throws later)
    }
    if (n > cap) return cap + 1;
  }
  return n;
}

/** Checks `value` against the rules above and a cap of `maxBytes` UTF-8 bytes of JSON text; returns the text on success. */
export function checkJson(value: unknown, maxBytes: number): JsonCheck {
  const maxNodes = Math.max(MAX_JSON_NODES, Math.floor(maxBytes / 2) + 1);
  let width: number;
  try { width = jsonWidth(value, maxBytes); } catch { return { ok: false, reason: 'not_json' }; } // a throwing getter or proxy
  if (width > maxBytes) {
    // Too large to serialise. A cycle looks endlessly large to the count but is a bad value, not a big one: the walk (bounded by
    // its depth and node caps) tells the two apart.
    return { ok: false, reason: walk(value, maxNodes) === 'too_deep' ? 'too_deep' : 'too_large' };
  }
  let text: string | undefined;
  try { text = JSON.stringify(value); } catch { return { ok: false, reason: 'not_json' }; } // BigInt, a cycle, a throwing getter
  if (text === undefined) return { ok: false, reason: 'not_json' };
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > maxBytes) return { ok: false, reason: 'too_large' };
  const r = walk(value, maxNodes);
  return r === 'ok' ? { ok: true, text, bytes } : { ok: false, reason: r };
}
