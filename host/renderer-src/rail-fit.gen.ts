// GENERATED from host/shared/rail-fit.ts by scripts/sync-shared.mjs: do not edit.
// Rail fitting, pure and without imports: the host tests it, the page runs it with the slot count it measured.

/**
 * How many plugin items the rail shows and how many go to the "More" item. `slots` is the number of item places above the separator
 * (the page measures it from the rail's height, the item height and the gap). When everything fits nothing goes to More; otherwise
 * the last slot is the More item itself, so `slots - 1` plugins are shown.
 */
export function railFit(count: number, slots: number): { shown: number; more: number } {
  const n = Math.max(0, Math.floor(count) || 0);
  const k = Math.floor(slots);
  if (!(k >= 1)) return { shown: 0, more: n };
  if (n <= k) return { shown: n, more: 0 };
  return { shown: k - 1, more: n - (k - 1) };
}
