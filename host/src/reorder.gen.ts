// GENERATED from host/shared/reorder.ts by scripts/sync-shared.mjs: do not edit.
// Tile and row reordering (Home tiles; the character rows and cards), pure and without imports: the host tests it, the pages run it with the rectangles they measured.

export type Rect = { left: number; top: number; width: number; height: number };

/**
 * Where a dragged tile lands. `tiles` are the rectangles of the plugin tiles in list order (the dragged tile's slot included, "Add plugin"
 * never: it stays last, so a point past the last tile, over "Add plugin" too, lands after the last plugin). `from` is the dragged tile's
 * index (0-based). The point (x, y) is in the same coordinates as the rectangles.
 * - `index`: the dragged tile's index in the new order (0-based): the list with the tile taken out and put into the gap.
 * - `mark`: the index of the tile that draws the drop line (`.dmark` on its left edge), or, with `right`, the row's last tile that
 *   draws it on its right edge (`.dmark.r`, the gap after a row's last tile or after the last tile of the list).
 * The gap is chosen by row first (the point's y against the rows), then by the tile halves of that row (x). No tiles gives
 * `{ index: 0, mark: -1, right: false }`.
 */
export function dropIndex(tiles: Rect[], x: number, y: number, from: number): { index: number; mark: number; right: boolean } {
  const n = tiles.length;
  if (n === 0) return { index: 0, mark: -1, right: false };
  // Rows: a tile starts a new row when it sits lower than half a tile height below the first tile of the row before it.
  const rows: { first: number; last: number }[] = [];
  for (let i = 0; i < n; i++) {
    const row = rows[rows.length - 1];
    if (row && tiles[i].top < tiles[row.first].top + tiles[row.first].height / 2) row.last = i;
    else rows.push({ first: i, last: i });
  }
  // The row owning y: the first one whose lower edge, with half the gap to the next row, is below y; else the last.
  let r = rows.length - 1;
  for (let k = 0; k < rows.length - 1; k++) {
    const bottom = Math.max(...tiles.slice(rows[k].first, rows[k].last + 1).map(t => t.top + t.height));
    const next = tiles[rows[k + 1].first].top;
    if (y < (bottom + next) / 2) { r = k; break; }
  }
  const row = rows[r];
  // The gap: before the first tile of the row whose middle is right of x, else after the row's last tile.
  let gap = row.last + 1;
  const lastBottom = Math.max(...tiles.slice(row.first, row.last + 1).map(t => t.top + t.height));
  const below = r === rows.length - 1 && y > lastBottom; // under the last row (where "Add plugin" may sit alone on a row): the end of the list
  if (below) gap = n;
  else for (let i = row.first; i <= row.last; i++) if (x < tiles[i].left + tiles[i].width / 2) { gap = i; break; }
  const f = Number.isFinite(from) ? Math.max(0, Math.min(n - 1, Math.floor(from))) : 0;
  const index = gap > f ? gap - 1 : gap;
  if (gap === n) return { index, mark: n - 1, right: true };
  if (gap === row.last + 1) return { index, mark: row.last, right: true };
  return { index, mark: gap, right: false };
}

/**
 * Where a dragged row lands in a one-column list (the character rows): `rows` are the rectangles of the rows in list order (the
 * dragged row's slot included), `from` its index, `y` the pointer. The gap is before the first row whose middle is below y, else after
 * the last row; a point above the first row or below the last one stays at that end. The answer has `dropIndex`'s shape: `mark` is the
 * row that draws the line on its top edge (`.rmark`), or with `right` the last row, on its bottom edge (`.rmark.b`).
 */
export function dropIndexList(rows: Rect[], y: number, from: number): { index: number; mark: number; right: boolean } {
  const n = rows.length;
  if (n === 0) return { index: 0, mark: -1, right: false };
  let gap = n;
  for (let i = 0; i < n; i++) if (y < rows[i].top + rows[i].height / 2) { gap = i; break; }
  const f = Number.isFinite(from) ? Math.max(0, Math.min(n - 1, Math.floor(from))) : 0;
  const index = gap > f ? gap - 1 : gap;
  return gap === n ? { index, mark: n - 1, right: true } : { index, mark: gap, right: false };
}

/** "1st", "2nd", "3rd", "4th", ... "11th", "12th", "13th", "21st", "22nd". */
export function ordinal(n: number): string {
  const k = Math.abs(Math.trunc(n));
  const teen = k % 100 >= 11 && k % 100 <= 13;
  const suffix = teen ? 'th' : k % 10 === 1 ? 'st' : k % 10 === 2 ? 'nd' : k % 10 === 3 ? 'rd' : 'th';
  return `${n}${suffix}`;
}

/** `ids` with `id` moved one place earlier (-1) or later (+1); null when `id` is not there or already at that end. */
export function moveBy<T>(ids: T[], id: T, delta: -1 | 1): T[] | null {
  const i = ids.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= ids.length) return null;
  const out = ids.slice();
  out[i] = ids[j];
  out[j] = id;
  return out;
}

/** `ids` with `id` taken out and put at index `to` (clamped to the list); null when `id` is not there or already at that index. */
export function moveTo<T>(ids: T[], id: T, to: number): T[] | null {
  const i = ids.indexOf(id);
  if (i < 0 || !Number.isFinite(to)) return null;
  const k = Math.max(0, Math.min(ids.length - 1, Math.floor(to)));
  if (k === i) return null;
  const out = ids.filter((_, x) => x !== i);
  out.splice(k, 0, id);
  return out;
}
