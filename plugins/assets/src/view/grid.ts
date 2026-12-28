// The Items grid and the "too many rows" block. Markup is ported from board-list and board-large:
//
//   .as-count                         the count line (the host puts it in .as-viewbar)
//   .as-grid[role=grid]               aria-rowcount, aria-colcount, aria-multiselectable, aria-busy while loading or busy; --as-cols / --as-minw / --as-cols-n
//     .as-vp                          the scroll box; keeps the sticky header and only the rows in view plus an overscan
//       .as-row.as-head[role=row]     header cells with .as-hc buttons; aria-sort on the first key, .as-sort2 and .as-sk on the others
//       .as-row[role=row]*            data rows (at most 79 + the header = 80 elements, reused), .as-cell[role=gridcell] with roving tabindex
//
// Virtual list: the board has no spacer element, so the height of the list is made of two margins (the first row's margin-top, the last row's
// margin-bottom), the way the board's own scrolled frame does it. Rows are fixed height (28 px, 22 px compact). Above 10 000 000 px the scroll height is
// fixed and scrollTop maps proportionally onto the rows (the last row stays reachable). Rows arrive from the Worker (`rows` messages) through
// `setRows`; the grid asks for a window with `host.requestWindow` and shows the previous text until the answer comes (rows stay).
// Data goes in as text nodes only. Keyboard: arrows, Home, End, Ctrl+Home, Ctrl+End, PgUp, PgDn, Space, Shift+Arrow, Ctrl+A, Ctrl+C, Enter.
// The sort buttons of the header (tabindex -1 in the board) are reached with ArrowUp from the first row: Left, Right, Home, End move, Enter or Space sorts,
// Shift+Enter adds a key, ArrowDown goes back to the rows. The header is drawn again on a sort and the focus stays on the column.
import { el, icon, clear, type DocLike } from './dom.js';
import { fmtInt } from '../logic/format.js';
import { S06, S14, S15, S16, SHELL } from '../strings.js';
import { priceValue } from './price-mark.js';
import type { ColId, RowOut, SortKey } from '../worker/protocol.js';
import { activeIcons, type IconLoader } from './icons.js';

// ---- columns --------------------------------------------------------------------------------------------------------------------
export interface ColumnDef { id: ColId; label: string; /** right-aligned number (`data-num`) */ num: boolean; /** kept in the narrow layout (`data-keep`) */ keep: boolean; /** grid track */ track: string; /** the cell starts with the item's picture (the Item column) */ icon?: boolean }
const col = (id: keyof typeof S06.columns, track: string, num = false, keep = false, icon = false): ColumnDef => ({ id, label: S06.columns[id], num, keep, track, ...(icon ? { icon: true } : {}) });
/** The picture and the gap after it (.as-pic: 20 px and 8 px): a column that carries one keeps its floor for the text and adds this. Only while pictures are on (no host `images`: no slot, no floor). */
export const ICON_PX = 28;
export const withIcon = (track: string): string => track.replace(/^(minmax\()?(\d+)px/, (_m, mm: string | undefined, n: string) => `${mm ?? ''}${Number(n) + ICON_PX}px`);
/** Every floor holds the column's heading with its sort mark; a grid narrower than its floors scrolls sideways (minWidthOf). Tracks are the board's where a frame draws the column; Category, Region and Single item are not drawn there (a design gap). */
export const COLUMNS: Readonly<Record<string, ColumnDef>> = Object.fromEntries([
  col('name', 'minmax(150px,2fr)', false, true, true), col('quantity', '84px', true, true), col('price', '100px', true), col('value', '108px', true, true),
  col('place', 'minmax(110px,1.4fr)'), col('container', 'minmax(100px,1.2fr)'), col('owner', 'minmax(70px,.9fr)'), col('volume', '96px', true),
  col('group', 'minmax(90px,1fr)'), col('category', 'minmax(80px,1fr)'), col('system', 'minmax(64px,.6fr)'), col('region', 'minmax(80px,.8fr)'), col('flag', 'minmax(70px,.7fr)'),
  col('single', '100px'), col('copy', '122px'), col('itemId', '112px', true),
].map((c) => [c.id, c]));
export const DEFAULT_COLUMNS: readonly ColId[] = ['name', 'quantity', 'value', 'place', 'container', 'owner', 'volume'];
/** Tracks of the narrow layout: Item, Quantity, Value. */
export const NARROW_TRACKS = 'minmax(0,1fr) 72px 104px';
/** The narrowest a wide table can be with nothing cut: the floors of its tracks, the 12 px gaps and the row's padding (24 px). Every table of the plugin (this grid and
 *  table.ts) scrolls sideways below it: `as-hs`, `--as-minw`. */
export const minWidthOf = (cols: readonly { track: string }[]): number => cols.reduce((n, c) => n + Number(/^(?:minmax\()?(\d+)px/.exec(c.track)?.[1] ?? 0), 0) + (cols.length - 1) * 12 + 24;

// ---- geometry (pure) -----------------------------------------------------------------------------------------------------------
export const ROW_H = 28;
export const ROW_H_COMPACT = 22;
/** Height of the sticky header row (.as-head in the plugin CSS). */
export const HEAD_PX = 30;
export const OVERSCAN = 6;
/** The viewport height assumed while the real one is unknown: 0 before layout, or while the grid is out of the page (behind the empty state). */
export const FALLBACK_H = 600;
/** Row elements in the scroll box, header included. */
export const MAX_ELEMENTS = 80;
export const MAX_SCROLL_PX = 10_000_000;
/** Most rows a copy takes. */
export const MAX_COPY_ROWS = 50_000;
/** How long a changed row carries `data-new` (the board clears the mark by timer: 1200 ms of mark plus 100 ms), and how long after a sync the grid still compares the rows that arrive. */
export const MARK_MS = 1300;
export const ARM_MS = 8000;
/** The items whose last-seen text the grid keeps to tell a changed row from an unchanged one. */
export const SEEN_MAX = 5000;

export interface Geometry { count: number; rowH: number; clientH: number; visible: number; contentH: number; proxy: boolean; dom: number }
export function geometry(count: number, rowH: number, clientH: number): Geometry {
  const full = count * rowH;
  const proxy = full > MAX_SCROLL_PX;
  return {
    count, rowH, clientH, proxy, contentH: proxy ? MAX_SCROLL_PX : full,
    visible: Math.max(1, Math.floor((clientH - HEAD_PX) / rowH)),
    dom: Math.max(0, Math.min(MAX_ELEMENTS - 1, Math.ceil(clientH / rowH) + 2 * OVERSCAN, count)),
  };
}
export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
/** The row at the top of the view for a scrollTop (`round(scrollTop / (scrollHeight - clientHeight) x (rows - visible))` in proxy mode). */
export function topRowAt(g: Geometry, scrollTop: number): number {
  const last = Math.max(0, g.count - g.visible);
  if (!g.proxy) return clamp(Math.floor(scrollTop / g.rowH), 0, last);
  const range = HEAD_PX + g.contentH - g.clientH;
  return clamp(Math.round((scrollTop / range) * last), 0, last);
}
/** The scrollTop that puts `row` at the top of the view (the inverse of `topRowAt`, up to rounding). */
export function scrollTopOf(g: Geometry, row: number): number {
  const last = Math.max(0, g.count - g.visible);
  if (!g.proxy) return Math.min(row, last) * g.rowH;
  const range = HEAD_PX + g.contentH - g.clientH;
  return last === 0 ? 0 : Math.round((Math.min(row, last) / last) * range);
}

// ---- selection (ranges of display indices) -------------------------------------------------------------------------------------
export type Range = readonly [number, number];
export function addRange(rs: readonly Range[], lo: number, hi: number): Range[] {
  const out: Range[] = [];
  let a = lo, b = hi;
  for (const r of rs) {
    if (r[1] < a - 1 || r[0] > b + 1) out.push(r);
    else { a = Math.min(a, r[0]); b = Math.max(b, r[1]); }
  }
  out.push([a, b]);
  return out.sort((x, y) => x[0] - y[0]);
}
export function removeIndex(rs: readonly Range[], i: number): Range[] {
  const out: Range[] = [];
  for (const r of rs) {
    if (i < r[0] || i > r[1]) { out.push(r); continue; }
    if (r[0] < i) out.push([r[0], i - 1]);
    if (r[1] > i) out.push([i + 1, r[1]]);
  }
  return out;
}
export const inRanges = (rs: readonly Range[], i: number): boolean => rs.some((r) => i >= r[0] && i <= r[1]);
export const sizeOf = (rs: readonly Range[]): number => rs.reduce((n, r) => n + r[1] - r[0] + 1, 0);
export function clip(rs: readonly Range[], max: number): Range[] {
  const out: Range[] = [];
  let left = max;
  for (const r of rs) {
    if (left <= 0) break;
    const hi = Math.min(r[1], r[0] + left - 1);
    out.push([r[0], hi]);
    left -= hi - r[0] + 1;
  }
  return out;
}

// ---- the grid -----------------------------------------------------------------------------------------------------------------
/** What the page gives the grid: the window request goes to the Worker client, the rest is the page's reaction. */
export interface GridHost {
  /** Ask for `count` (at most 80) display rows from `start`; the answer comes back through `Grid.setRows`. */
  requestWindow(start: number, count: number, cols: ColId[]): void;
  /** A header click: sort by the column; `additive` for Shift+click (add a key). The page sends the query and calls `setSort`. */
  onSort?(col: ColId, additive: boolean): void;
  /** Enter or a double click on a row: open the details. */
  onOpen?(index: number): void;
  /** F2 on a row: set a custom price for its type. */
  onSetPrice?(index: number): void;
  /** The context menu of a row: the right button (`at` is the pointer) or the ContextMenu key and Shift+F10 on the active row (`at` is null). `Add to stockpile…`. */
  onMenu?(index: number, at: { x: number; y: number } | null): void;
  /** The selection changed. */
  onSelection?(selected: number): void;
  /** Ctrl+C: the selected display ranges (inclusive), at most 50 000 rows. */
  onCopy?(ranges: ReadonlyArray<readonly [number, number]>): void;
  /** A polite announcement (`Sorted by Owner, lowest first`). */
  announce?(text: string): void;
}
/** Timers of the grid: the page's clock; the global one when none is given. */
export type GridClock = { setTimeout(f: () => void, ms: number): unknown; clearTimeout(h: unknown): void };

export type GridStatus =
  | { kind: 'ready' }
  /** The column set is still loading, `loaded` of `total` rows. */
  | { kind: 'loading'; loaded: number; total: number }
  /** The Worker took more than 150 ms. */
  | { kind: 'busy'; what: 'filtering' | 'sorting' };

export interface GridKeyEvent { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean; isComposing?: boolean; target?: { tagName?: string } | null; preventDefault(): void }

export interface Grid<N = any> {
  /** `.as-grid` */
  root: N;
  /** `.as-vp` */
  vp: N;
  /** `.as-count` for the view bar */
  count: N;
  setColumns(ids: readonly ColId[]): void;
  setSort(keys: readonly SortKey[]): void;
  setCompact(on: boolean): void;
  /** Rows in the result; `of` is the total before the filter or the search (`4 of 1,284 items`), null for none. Clips the selection. */
  setCount(n: number, of?: number | null): void;
  setStatus(s: GridStatus): void;
  /** Display rows of a `rows` answer. Rows outside the window the grid shows are kept only for the next render. */
  setRows(m: { start: number; rows: readonly RowOut[] }): void;
  /** The shown rows may be wrong (prices, names, places changed): ask again; the old text stays until the answer. */
  invalidate(): void;
  /**
   * The query the page just sent follows an assets swap. The first answer that covers the viewport is compared with the text last seen for the same
   * item (`itemId`, without the price and value cells: a price refresh is no change); a row in the viewport that is new or changed gets `data-new` (a, or b
   * when it is marked already) for MARK_MS. Nothing is marked while the grid has seen no rows yet (the first fill is no change). The window ends with that
   * answer, at `endChanges` (every other query: sort, filter, search, scope, a price or place refresh), at a scroll by the user and after ARM_MS. The mark
   * belongs to the item, not to the pooled row: a row rebound to another item by a scroll drops it, the marked item shows it wherever its row is.
   */
  expectChanges(): void;
  /** The comparison window ends (a query that is not a swap's). */
  endChanges(): void;
  /** The page is gone: the mark timers and the window timer stop. */
  stop(): void;
  /** The scroll box changed size, or the font did: render again. */
  resize(): void;
  scrollToRow(index: number): void;
  /** The row at the top of the view. */
  topRow(): number;
  clearSelection(): void;
  selectedCount(): number;
  /** The selected rows as inclusive `[lo, hi]` index ranges, in list order (the Export menu). */
  selectedRanges(): Range[];
  /** Row elements in the scroll box, header included. */
  rowElements(): number;
  /** The keyboard map for the grid; true when the key was consumed. */
  handleKey(e: GridKeyEvent): boolean;
}

interface Pos { row: number; col: number }

export function createGrid<D extends DocLike>(doc: D, host: GridHost, opts: { columns?: readonly ColId[]; compact?: boolean; sort?: readonly SortKey[]; clock?: GridClock; icons?: IconLoader | null } = {}): Grid<ReturnType<D['createElement']>> {
  let defs: ColumnDef[] = [];
  const icons: IconLoader | null = opts.icons === undefined ? activeIcons() : (opts.icons !== null && opts.icons.enabled ? opts.icons : null);
  /** The picture slot of each pooled cell: it stays in the cell, whatever item the row shows now. */
  const slots = new WeakMap<object, any>();
  const trackOf = (d: ColumnDef): string => (icons !== null && d.icon === true ? withIcon(d.track) : d.track);
  let sort: SortKey[] = [...(opts.sort ?? [])];
  let rowH = opts.compact ? ROW_H_COMPACT : ROW_H;
  let count = 0, of: number | null = null;
  let status: GridStatus = { kind: 'ready' };
  let sel: Range[] = [];
  let anchor = 0;
  let active: Pos = { row: 0, col: 0 };
  let first = 0, shown = 0;
  let lastAsk = '';
  const cache = new Map<number, RowOut>();
  /** The rows of `cache` that came after the last `setCount`: the others are of the old result, shown until the new ones arrive but never taken for them. */
  const fresh = new Set<number>();
  const viewH = (): number => (vp.clientHeight > 0 ? vp.clientHeight : FALLBACK_H);
  const pool: { row: any; cells: any[] }[] = [];
  // What the grid last saw of each item (its text), the items marked now, and the comparison window a sync opens
  const clock: GridClock = opts.clock ?? { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h as never) };
  const seen = new Map<number, string>();
  const marks = new Map<number, { rev: 'a' | 'b'; timer: unknown }>();
  let armTimer: unknown = null;
  /** The scrollTop the grid itself set last: the scroll event it causes is not the user's, and does not end the comparison window. */
  let ownScroll: number | null = null;
  /** The text of a row without its price and value cells (and without the price state): only the items' own data counts as a change. */
  const sigOf = (r: RowOut): string => r.cells.filter((_, ci) => defs[ci]?.id !== 'value' && defs[ci]?.id !== 'price').join('\u001f');

  const countEl = el(doc, 'span', { class: 'as-count' });
  const head = el(doc, 'div', { class: 'as-row as-head', role: 'row', 'aria-rowindex': 1 });
  const vp = el(doc, 'div', { class: 'as-vp' }, [head]);
  const root = el(doc, 'div', { class: 'as-grid as-hs', role: 'grid', 'aria-label': SHELL.tabs.items, 'aria-multiselectable': 'true' }, [vp]);

  // ---- columns and header
  /** Index of the header cell whose sort button is `n`, or -1. */
  const headIndex = (n: any): number => (n ? Array.from<any>(head.childNodes).findIndex((c) => c.childNodes[0] === n) : -1); // childNodes is a NodeList in the browser
  function focusHead(ci: number): void { head.childNodes[clamp(ci, 0, Math.max(0, defs.length - 1))]?.childNodes[0]?.focus(); }
  function paintHead(): void {
    const hadFocus = headIndex((doc as any).activeElement); // the header is drawn again after a sort: the focus stays on the column
    clear(head);
    defs.forEach((d, ci) => {
      const k = sort.findIndex((s) => s.col === d.id);
      const dir = k >= 0 ? sort[k]!.dir : 'asc';
      const kids: any[] = [d.label, icon(doc, 'down')];
      if (k >= 0 && (sort.length > 1)) kids.push(el(doc, 'span', { class: 'as-sk', 'aria-hidden': 'true' }, [String(k + 1)]));
      if (k >= 1) kids.push(el(doc, 'span', { class: 'as-sr' }, [S06.sortKey(k + 1, dir)]));
      head.appendChild(el(doc, 'div', {
        class: ['as-cell', k >= 1 && 'as-sort2'], role: 'columnheader', 'aria-colindex': ci + 1, 'aria-sort': k === 0 ? (dir === 'asc' ? 'ascending' : 'descending') : null,
        'data-num': d.num, 'data-keep': d.keep, 'data-dir': k >= 1 ? dir : null,
      }, [el(doc, 'button', { type: 'button', class: 'as-hc', tabindex: '-1', style: d.num ? 'flex-direction:row-reverse' : null, onclick: (e: any) => host.onSort?.(d.id, e?.shiftKey === true) }, kids)]));
    });
    if (hadFocus >= 0) focusHead(hadFocus);
  }
  function setColumns(ids: readonly ColId[]): void {
    defs = ids.map((id) => COLUMNS[id]).filter((d): d is ColumnDef => d !== undefined);
    root.setAttribute('aria-colcount', String(defs.length));
    root.setAttribute('style', `--as-cols:${defs.map(trackOf).join(' ')};--as-minw:${minWidthOf(defs.map((d) => ({ track: trackOf(d) })))}px;--as-cols-n:${NARROW_TRACKS}`);
    while (pool.length > 0) vp.removeChild(pool.pop()!.row);
    active = { row: active.row, col: clamp(active.col, 0, Math.max(0, defs.length - 1)) };
    paintHead();
    lastAsk = '';
    fresh.clear(); // the cells are positional: rows drawn for the old columns are drawn again
    seen.clear(); // and the text of an item is the text of those columns
    render();
  }

  // ---- count line and busy flag
  function paintCount(): void {
    clear(countEl);
    const add = (...n: any[]): void => n.forEach((x) => countEl.appendChild(typeof x === 'string' ? doc.createTextNode(x) : x));
    if (status.kind === 'loading') add(S14.count(fmtInt(status.loaded), fmtInt(status.total)));
    else if (status.kind === 'busy') add(status.what === 'filtering' ? S15.filtering : S15.sorting);
    else {
      add(el(doc, 'b', {}, [fmtInt(count)]), of === null ? S06.countItems(fmtInt(count)) : S06.countOf(fmtInt(of)));
      const k = sizeOf(sel);
      if (k > 0) add(S06.countSelected(fmtInt(k)));
    }
    if (status.kind === 'ready') root.removeAttribute('aria-busy'); else root.setAttribute('aria-busy', 'true');
  }

  // ---- rows
  function newRow(): { row: any; cells: any[] } {
    const cells = defs.map((_, ci) => el(doc, 'div', { class: 'as-cell', role: 'gridcell', 'aria-colindex': ci + 1, 'data-num': defs[ci]!.num, 'data-keep': defs[ci]!.keep, tabindex: '-1' }));
    const row = el(doc, 'div', { class: 'as-row', role: 'row' }, cells);
    const p = pool.length;
    cells.forEach((c, ci) => c.addEventListener('click', (e: any) => pick(first + p, ci, e)));
    row.addEventListener('dblclick', () => host.onOpen?.(first + p));
    row.addEventListener('contextmenu', (e: any) => {
      const index = first + p;
      if (index >= count || !host.onMenu) return;
      e.preventDefault?.();
      if (!inRanges(sel, index)) pick(index, 0, null);
      host.onMenu(index, { x: Number(e.clientX) || 0, y: Number(e.clientY) || 0 });
    });
    return { row, cells };
  }

  function fillCell(cell: any, d: ColumnDef, r: RowOut | undefined, ci: number): void {
    clear(cell);
    cell.removeAttribute('aria-label'); cell.removeAttribute('title');
    const pic = icons !== null && d.icon === true ? (slots.get(cell) ?? (slots.set(cell, icons.slot(doc)), slots.get(cell))) : null;
    if (!r) { if (pic !== null) icons!.bind(pic, null); return; }
    if (pic !== null) { cell.appendChild(pic); icons!.bind(pic, r.typeId, r.variant); }
    const text = r.cells[ci] ?? '', label = r.labels[ci] ?? null, title = r.titles[ci] ?? null;
    if (title !== null) cell.setAttribute('title', title);
    if (d.id === 'value' || d.id === 'price') {
      if (label !== null) cell.setAttribute('aria-label', label);
      cell.appendChild(priceValue(doc, r.state, text));
    } else if (d.id === 'owner' && label !== null) {
      cell.appendChild(el(doc, 'span', { class: 'as-attn', 'aria-hidden': 'true' }, ['!']));
      cell.appendChild(doc.createTextNode(text));
      cell.appendChild(el(doc, 'span', { class: 'as-sr' }, [label]));
    } else if (text !== '') cell.appendChild(doc.createTextNode(text));
  }

  /** The `data-new` of a pooled row follows the item it shows (a row rebound to another item by a scroll drops it). */
  function paintMark(row: any, itemId: number | undefined): void {
    const m = itemId === undefined ? undefined : marks.get(itemId);
    if (m === undefined) { if (row.hasAttribute('data-new')) row.removeAttribute('data-new'); } else if (row.getAttribute('data-new') !== m.rev) row.setAttribute('data-new', m.rev);
  }
  function paintMarks(): void { for (let p = 0; p < shown; p++) paintMark(pool[p]!.row, cache.get(first + p)?.itemId); }
  function mark(itemId: number): void {
    const had = marks.get(itemId);
    if (had) clock.clearTimeout(had.timer);
    marks.set(itemId, { rev: had?.rev === 'a' ? 'b' : 'a', timer: clock.setTimeout(() => { marks.delete(itemId); paintMarks(); }, MARK_MS) });
  }
  /** The rows of a `rows` answer, compared with what the grid saw of the same items; only rows in the viewport are marked. The first answer that covers the viewport ends the window. */
  function compare(start: number, rows: readonly RowOut[]): void {
    if (armTimer === null) return;
    const g = geometry(count, rowH, viewH());
    const top = topRowAt(g, vp.scrollTop);
    const bottom = top + Math.ceil((viewH() - HEAD_PX) / rowH); // exclusive
    if (rows.length === 0 || start >= bottom || start + rows.length <= top) return; // an answer for rows elsewhere: not this window's
    const baseline = seen.size > 0;
    rows.forEach((r, i) => {
      const idx = start + i;
      if (baseline && seen.get(r.itemId) !== sigOf(r) && idx >= top && idx < bottom) mark(r.itemId);
    });
    endChanges();
  }
  function endChanges(): void { if (armTimer !== null) { clock.clearTimeout(armTimer); armTimer = null; } }
  function remember(rows: readonly RowOut[]): void {
    for (const r of rows) { seen.delete(r.itemId); seen.set(r.itemId, sigOf(r)); }
    while (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value as number);
  }

  function render(): void {
    const g = geometry(count, rowH, viewH());
    root.setAttribute('aria-rowcount', String(count + 1));
    if (count === 0 || defs.length === 0) {
      while (pool.length > 0) vp.removeChild(pool.pop()!.row);
      first = 0; shown = 0;
      return;
    }
    const st = vp.scrollTop; // read once, before any style changes: a later read forces a layout of the shortened list and the browser clamps scrollTop to it
    const top = topRowAt(g, st);
    first = clamp(top - OVERSCAN, 0, Math.max(0, count - g.dom));
    shown = Math.min(g.dom, count - first);
    while (pool.length < shown) { const r = newRow(); pool.push(r); vp.appendChild(r.row); }
    while (pool.length > shown) vp.removeChild(pool.pop()!.row);
    const tabRow = clamp(active.row, first, first + shown - 1);
    for (let p = 0; p < shown; p++) {
      const idx = first + p, r = cache.get(idx), { row, cells } = pool[p]!;
      row.setAttribute('aria-rowindex', String(idx + 2));
      row.setAttribute('aria-selected', inRanges(sel, idx) ? 'true' : 'false');
      cells.forEach((c, ci) => { fillCell(c, defs[ci]!, r, ci); c.setAttribute('tabindex', idx === tabRow && ci === active.col ? '0' : '-1'); });
      row.removeAttribute('style');
      paintMark(row, r?.itemId);
    }
    // the height of the list: margins on the first and the last row
    const marginTop = g.proxy ? Math.max(0, st - (top - first) * rowH) : first * rowH;
    const marginBottom = Math.max(0, g.contentH - marginTop - shown * rowH);
    if (marginTop > 0) pool[0]!.row.setAttribute('style', `margin-top:${marginTop}px`);
    if (marginBottom > 0) {
      const last = pool[shown - 1]!.row, st = last.getAttribute('style');
      last.setAttribute('style', `${st ? `${st};` : ''}margin-bottom:${marginBottom}px`);
    }
    // ask for the rows that are not here yet
    const key = `${first}:${shown}:${defs.map((d) => d.id).join(',')}`;
    let missing = false;
    for (let i = first; i < first + shown; i++) if (!fresh.has(i)) { missing = true; break; }
    if ((missing || lastAsk === '') && key !== lastAsk) { lastAsk = key; host.requestWindow(first, shown, defs.map((d) => d.id)); }
    prune();
  }
  function prune(): void {
    if (cache.size <= 4 * Math.max(shown, 1)) return;
    for (const k of [...cache.keys()]) if (k < first - shown || k >= first + 2 * shown) { cache.delete(k); fresh.delete(k); }
  }

  // ---- selection, focus and keys
  function emitSelection(): void { paintCount(); host.onSelection?.(sizeOf(sel)); }
  function setActive(row: number, c: number, focus: boolean): void {
    active = { row: clamp(row, 0, Math.max(0, count - 1)), col: clamp(c, 0, Math.max(0, defs.length - 1)) };
    scrollIntoView(active.row);
    render();
    if (focus) pool[active.row - first]?.cells[active.col]?.focus();
  }
  function scrollIntoView(row: number): void {
    const g = geometry(count, rowH, viewH());
    const top = topRowAt(g, vp.scrollTop);
    if (row < top) { vp.scrollTop = scrollTopOf(g, row); ownScroll = vp.scrollTop; }
    else if (row >= top + g.visible) { vp.scrollTop = scrollTopOf(g, row - g.visible + 1); ownScroll = vp.scrollTop; }
  }
  function pick(index: number, ci: number, e: any): void {
    if (index >= count) return;
    if (e?.shiftKey) sel = addRange([], Math.min(anchor, index), Math.max(anchor, index));
    else if (e?.ctrlKey || e?.metaKey) { sel = inRanges(sel, index) ? removeIndex(sel, index) : addRange(sel, index, index); anchor = index; }
    else { sel = [[index, index]]; anchor = index; }
    setActive(index, ci, true);
    emitSelection();
  }

  /** Keys on a sort button of the header (no other key leads here: ArrowUp from the first row gets here): Left, Right, Home, End move, Enter and Space sort (Shift adds a key), Down goes back to the rows. */
  function headerKey(e: GridKeyEvent, ci: number): boolean {
    if (e.ctrlKey || e.metaKey) return false;
    switch (e.key) {
      case 'ArrowRight': focusHead(ci + 1); break;
      case 'ArrowLeft': focusHead(ci - 1); break;
      case 'Home': focusHead(0); break;
      case 'End': focusHead(defs.length - 1); break;
      case 'ArrowDown': if (count > 0) setActive(active.row, ci, true); break;
      case 'Enter': case ' ': host.onSort?.(defs[ci]!.id, e.shiftKey === true); break;
      default: return false;
    }
    e.preventDefault();
    return true;
  }

  function handleKey(e: GridKeyEvent): boolean {
    if (e.isComposing || e.altKey || defs.length === 0) return false;
    const hc = headIndex(e.target);
    if (hc >= 0) return headerKey(e, hc);
    if (count === 0) return false;
    if ((e.target?.tagName ?? '').toLowerCase() === 'button') return false;
    const ctrl = !!(e.ctrlKey || e.metaKey), shift = !!e.shiftKey;
    const g = geometry(count, rowH, viewH());
    const last = count - 1;
    let row = active.row, c = active.col, move = true;
    if (e.key === 'ArrowUp' && active.row === 0 && !ctrl && !shift) { focusHead(active.col); e.preventDefault(); return true; }
    switch (e.key) {
      case 'ArrowDown': row++; break;
      case 'ArrowUp': row--; break;
      case 'ArrowRight': c++; break;
      case 'ArrowLeft': c--; break;
      case 'PageDown': row += g.visible; break;
      case 'PageUp': row -= g.visible; break;
      case 'Home': if (ctrl) { row = 0; c = 0; } else c = 0; break;
      case 'End': if (ctrl) { row = last; c = defs.length - 1; } else c = defs.length - 1; break;
      case ' ': move = false; break;
      case 'a': case 'A': if (!ctrl) return false; sel = [[0, last]]; emitSelection(); e.preventDefault(); return true;
      case 'c': case 'C': if (!ctrl) return false; host.onCopy?.(clip(sel.length > 0 ? sel : [[active.row, active.row]], MAX_COPY_ROWS)); e.preventDefault(); return true;
      case 'Enter': host.onOpen?.(active.row); e.preventDefault(); return true;
      case 'F2': if (ctrl || e.altKey) return false; host.onSetPrice?.(active.row); e.preventDefault(); return true;
      case 'ContextMenu': if (!host.onMenu) return false; host.onMenu(active.row, null); e.preventDefault(); return true;
      case 'F10': if (!shift || ctrl || e.altKey || !host.onMenu) return false; host.onMenu(active.row, null); e.preventDefault(); return true;
      default: return false;
    }
    e.preventDefault();
    if (!move) { sel = inRanges(sel, active.row) ? removeIndex(sel, active.row) : addRange(sel, active.row, active.row); anchor = active.row; emitSelection(); render(); return true; }
    row = clamp(row, 0, last);
    if (shift && e.key.startsWith('Arrow')) { sel = addRange([], Math.min(anchor, row), Math.max(anchor, row)); setActive(row, c, true); emitSelection(); return true; }
    anchor = row;
    setActive(row, c, true);
    return true;
  }
  root.addEventListener('keydown', (e: any) => handleKey(e));
  vp.addEventListener('scroll', () => {
    if (ownScroll !== null && vp.scrollTop === ownScroll) ownScroll = null; // the grid's own move (a key, an anchor): the comparison window stays
    else endChanges(); // the user scrolled: the rows that come in are not news
    render();
  });

  setColumns(opts.columns ?? DEFAULT_COLUMNS);
  paintCount();

  return {
    root, vp, count: countEl, setColumns,
    setSort(keys) {
      const was = sort[0];
      sort = [...keys];
      paintHead();
      const k = sort[0];
      if (k && (k.col !== was?.col || k.dir !== was?.dir)) host.announce?.(S06.sorted(COLUMNS[k.col]?.label ?? k.col, k.dir));
    },
    setCompact(on) { rowH = on ? ROW_H_COMPACT : ROW_H; render(); },
    setCount(n, total = null) {
      count = Math.max(0, n); of = total;
      sel = sel.map((r): Range => [r[0], Math.min(r[1], count - 1)]).filter((r) => r[0] <= r[1]);
      active = { row: clamp(active.row, 0, Math.max(0, count - 1)), col: active.col };
      lastAsk = ''; // the order may have changed: ask again
      fresh.clear();
      paintCount();
      render();
    },
    setStatus(s) { status = s; paintCount(); },
    setRows(m) {
      compare(m.start, m.rows);
      remember(m.rows);
      m.rows.forEach((r, i) => { cache.set(m.start + i, r); fresh.add(m.start + i); });
      render();
    },
    expectChanges() {
      endChanges();
      armTimer = clock.setTimeout(() => { armTimer = null; }, ARM_MS);
    },
    endChanges,
    stop() {
      endChanges();
      for (const m of marks.values()) clock.clearTimeout(m.timer);
      marks.clear();
    },
    invalidate() { lastAsk = ''; render(); },
    resize() { render(); },
    scrollToRow(index) {
      const g = geometry(count, rowH, viewH());
      vp.scrollTop = scrollTopOf(g, clamp(index, 0, Math.max(0, count - 1)));
      ownScroll = vp.scrollTop;
      render();
    },
    topRow() { return topRowAt(geometry(count, rowH, viewH()), vp.scrollTop); },
    clearSelection() { if (sel.length === 0) return; sel = []; emitSelection(); render(); },
    selectedCount() { return sizeOf(sel); },
    selectedRanges() { return sel.map((r): Range => [r[0], r[1]]).sort((a, b) => a[0] - b[0]); },
    rowElements() { return vp.childNodes.length; },
    handleKey,
  } as Grid<ReturnType<D['createElement']>>;
}

// ---- Too many rows ---------------------------------------------------------------------------------------------------------
/** `.as-empty` of board-large: the layers icon, a title, one paragraph and two buttons. `cap` is the row cap (2 000 000). */
export function createTooMany<D extends DocLike>(doc: D, p: { count: number; cap: number; onChoose?(): void; onTree?(): void }) {
  const choose = el(doc, 'button', { type: 'button', class: 'as-btn primary', 'aria-haspopup': 'dialog', onclick: () => p.onChoose?.() }, [S16.choose]);
  const tree = el(doc, 'button', { type: 'button', class: 'as-btn', onclick: () => p.onTree?.() }, [S16.tree]);
  const root = el(doc, 'div', { class: 'as-empty' }, [
    icon(doc, 'layers'),
    el(doc, 'h2', { class: 'as-empty-t' }, [S16.title]),
    el(doc, 'p', {}, [S16.body(fmtInt(p.count), fmtInt(p.cap))]),
    el(doc, 'div', { class: 'as-btns' }, [choose, tree]),
  ]);
  return { root, chooseBtn: choose, treeBtn: tree };
}
