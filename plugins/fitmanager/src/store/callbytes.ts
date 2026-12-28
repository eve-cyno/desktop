// The size of a database call's params the way the host counts it (host/src/preload-plugin.ts `exceedsBytes`: a call over 2 MiB never leaves the page, `too_large`).
// The host store packs its writes under a margin below that cap with this count, so a write is never refused for size. Plain JSON-like values only.
export const CALL_CAP_BYTES = 2 * 1024 * 1024;
/** what one write may carry: 1.5 MiB, a margin below the cap for the call's own envelope and the count's rounding */
export const WRITE_BUDGET_BYTES = 1536 * 1024;

export function paramBytes(root: unknown): number {
  let n = 0;
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const v = stack.pop();
    switch (typeof v) {
      case 'string': n += v.length + 2; break;
      case 'number': n += Number.isFinite(v) ? String(v).length : 4; break;
      case 'boolean': n += 5; break;
      case 'bigint': n += 8; break;
      case 'undefined': case 'function': case 'symbol': n += 1; break;
      case 'object': {
        if (v === null) { n += 4; break; }
        if (Array.isArray(v)) { n += v.length + 2; for (const x of v) stack.push(x); break; }
        const keys = Object.keys(v);
        n += keys.length * 4 + 2;
        for (const k of keys) { n += k.length; stack.push((v as Record<string, unknown>)[k]); }
      }
    }
  }
  return n;
}

/** Groups items in order so that no group holds more than `maxItems` items or `budget` counted bytes (an item over the budget goes alone). */
export function pack<T>(items: readonly T[], bytesOf: (t: T) => number, maxItems: number, budget: number = WRITE_BUDGET_BYTES): T[][] {
  const out: T[][] = []; let cur: T[] = []; let bytes = 0;
  for (const it of items) {
    const size = bytesOf(it);
    if (cur.length > 0 && (cur.length >= maxItems || bytes + size > budget)) { out.push(cur); cur = []; bytes = 0; }
    cur.push(it); bytes += size;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}
