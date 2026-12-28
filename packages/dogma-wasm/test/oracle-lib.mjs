// Comparison helpers of the oracle.

/**
 * The only masked JSON paths. Adding one needs a reviewed decision quoted in a comment right here.
 * None has been added beyond the first list.
 */
export const MASKS = Object.freeze({
  ready: ['loadMs', 'workers', 'evalMs', 'evaluationsPerSolve.convert'],
  info: ['workers', 'evalMs', 'evaluationsPerSolve.convert'],
});

function dropPath(obj, path) {
  const keys = path.split('.');
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (o === null || typeof o !== 'object') return;
    o = o[keys[i]];
  }
  if (o !== null && typeof o === 'object') delete o[keys[keys.length - 1]];
}

/** Applies the `info` masks to an `info` answer line (the result object only); every other line is returned untouched, byte for byte. */
export function maskLine(method, line) {
  if (method !== 'info') return line;
  const msg = JSON.parse(line);
  if (JSON.stringify(msg) !== line) throw new Error('oracle: an info line is not canonical JSON; re-serialising it would hide a byte difference');
  if (msg && typeof msg === 'object' && msg.result && typeof msg.result === 'object') for (const p of MASKS.info) dropPath(msg.result, p);
  return JSON.stringify(msg);
}

/** The `engine.ready` data with the ready masks applied, serialised (the Worker hands the page parsed data, not the line). */
export function maskReady(data) {
  const copy = JSON.parse(JSON.stringify(data));
  for (const p of MASKS.ready) dropPath(copy, p);
  return JSON.stringify(copy);
}

const f64 = new Float64Array(1);
const u64 = new BigInt64Array(f64.buffer);
const ordered = (x) => { f64[0] = x; const b = u64[0]; return b < 0n ? -(b & 0x7fffffffffffffffn) : b; };
/** Distance in units in the last place between two finite float64 values (0 for -0 and 0). */
export function ulpDistance(a, b) {
  if (a === b) return 0;
  const d = ordered(a) - ordered(b);
  return Number(d < 0n ? -d : d);
}

/** Walks two parsed values: strings, booleans, null, keys (and their order) and array lengths exact, numbers as float64 pairs. Returns the largest ulp or -1. */
function walk(a, b, acc) {
  if (typeof a === 'number' && typeof b === 'number') { acc.max = Math.max(acc.max, ulpDistance(a, b)); return true; }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => walk(x, b[i], acc));
  const ka = Object.keys(a); const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && walk(a[k], b[k], acc));
}

/** The class of an answer pair: `byte-equal`, `value-equal` (with the largest ulp seen) or `different`. */
export function classify(a, b) {
  if (a === b) return { cls: 'byte-equal', maxUlp: 0 };
  let pa; let pb;
  try { pa = JSON.parse(a); pb = JSON.parse(b); } catch { return { cls: 'different', maxUlp: -1 }; }
  const acc = { max: 0 };
  return walk(pa, pb, acc) ? { cls: 'value-equal', maxUlp: acc.max } : { cls: 'different', maxUlp: -1 };
}
