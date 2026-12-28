// The page-side virtual table of the business tabs (Orders, Jobs, Wallet and Contracts). Markup and keys are the Items grid's
// (view/grid.ts, ported from board-list): `.as-grid[role=grid] > .as-vp > .as-row.as-head + .as-row*`, pooled rows (at most 80 elements), fixed row height,
// the list height made of margins on the first and the last row, a proxy scroll above 10 000 000 px. The difference is the data: the rows are on the page
// (the business tables are small and read-only), so the table asks `rowAt(index)` for the visible window only and no Worker round trip exists.
// Data goes in as text nodes (a cell's `fill` may add elements the view builds itself, never markup from data).
// Keys: arrows, Home, End, Ctrl+Home, Ctrl+End, PgUp, PgDn, Space, Shift+Arrow, Ctrl+A, Ctrl+C (tab-separated text). Enter and F2 do nothing (the tabs are
// read-only), except Enter opens a row when the host has `onOpen` (Contracts) and F2 / a double click edit one when it has `onEdit` (Stockpiles). ArrowUp from the first row reaches the sort buttons of the header: Left, Right, Home, End move, Enter or Space sorts (Shift adds a key), ArrowDown
// goes back to the rows.
import { el, icon, clear, type DocLike } from './dom.js';
import { geometry, FALLBACK_H, topRowAt, scrollTopOf, ROW_H, OVERSCAN, MAX_COPY_ROWS, addRange, removeIndex, inRanges, sizeOf, clip, clamp, minWidthOf, withIcon, type Range, type GridKeyEvent } from './grid.js';
import { S06, S38 } from '../strings.js';
import { bothBases, fmtInt, fmtIsk, fmtIskFull, fmtTime, inSentence, type TimeOpts } from '../logic/format.js';
import { timeEl } from './time.js';
import { activeIcons, type IconLoader } from './icons.js';
import type { PicVariant } from '../logic/pictures.js';
import { tsvCell } from '../logic/tsv.js';

export interface TCol {
  id: string;
  label: string;
  /** right-aligned number (`data-num`) */
  num?: boolean;
  /** kept in the narrow layout (`data-keep`) */
  keep?: boolean;
  /** grid track; its floor holds the heading with the sort mark (minWidthOf) */
  track: string;
  /** the cell leads with an item picture (a slot while pictures are on; its floor grows by the picture, ICON_PX) */
  icon?: boolean;
}
/** One cell. `text` is what a copy takes and what the cell shows unless `fill` is given; `fill` adds the cell's own nodes (a `<time>`, a status mark, an owner mark). */
export interface TCell {
  text: string;
  title?: string;
  /** The cell's accessible name when its text alone does not say it (a value: `4.8 M ISK`; a mark whose text is a dash: the reason). */
  label?: string;
  fill?(cell: any, doc: DocLike): void;
  /** The item whose picture leads the cell (only read in a column with `icon`). Without it the slot stays quiet. */
  icon?: { typeId: number; variant: PicVariant };
}
export interface TSort { col: string; dir: 'asc' | 'desc' }
export interface TableHost {
  /** A header click or Enter on a sort button: the view sorts and calls `setSort`. */
  onSort(col: string, additive: boolean): void;
  /** Ctrl+C: tab-separated text of the selected rows (the active row when none is selected), `rows` lines. */
  onCopy?(text: string, rows: number): void;
  /** Too many rows selected: the copy took the first MAX_COPY_ROWS. */
  announce?(text: string): void;
  /** Enter on a row or a double click on one of its cells opens it (the Contracts detail); without it, Enter does nothing. `index` is the row's index in the data. */
  onOpen?(index: number): void;
  /** F2 on a row, or a double click on one of its cells when the host has no `onOpen`: the host edits something of the row (the Stockpiles target). */
  onEdit?(index: number): void;
}
export interface Table<N = any> {
  /** `.as-grid` */
  root: N;
  /** `narrowTracks`: the tracks of the narrow layout for these columns; without it the option of createTable, else they follow from the columns. */
  setColumns(cols: readonly TCol[], narrowTracks?: string): void;
  setSort(keys: readonly TSort[]): void;
  /** The number of rows and the reader of one row; the shown rows are drawn again. */
  setData(count: number, rowAt: (index: number) => readonly TCell[]): void;
  resize(): void;
  rowElements(): number;
  selectedCount(): number;
  /** The selected rows as inclusive `[lo, hi]` index ranges, in list order (the Export menu). */
  selectedRanges(): Range[];
  /** Copies the selected rows as Ctrl+C does (the Export menu's Copy selected rows). */
  copySelected(): void;
  handleKey(e: GridKeyEvent): boolean;
  /** Makes the cell active and gives it the focus (the editor of a cell hands the focus back). */
  focusCell(row: number, col: number): void;
  /** The table is torn down (its page or tab goes): stops watching the viewport's size. Safe to call twice. */
  stop(): void;
}

/** The tracks of the narrow layout for the `keep` columns: a fixed track stays, a free one keeps its share without its floor; with no free one the first takes the room.
 *  The same for the head and every row: with `auto` tracks each row sizes its own and the numbers leave their headings. */
export function narrowTracksOf(cols: readonly TCol[]): string {
  const kept = cols.filter((c) => c.keep).map((c) => c.track.replace(/^minmax\(\d+px,/, 'minmax(0,'));
  return (kept.some((t) => t.startsWith('minmax(')) ? kept : ['minmax(0,1fr)', ...kept.slice(1)]).join(' ');
}

export function createTable<D extends DocLike>(doc: D, host: TableHost, opts: { label: string; columns: readonly TCol[]; sort?: readonly TSort[]; /** The tracks of the narrow layout (`--as-cols-n`, one per `keep` column in column order); without it they follow from the columns (narrowTracksOf). */ narrowTracks?: string; /** The picture loader; omitted: the page's (activeIcons); null: no pictures. */ icons?: IconLoader | null }): Table<ReturnType<D['createElement']>> {
  const loader = opts.icons === undefined ? activeIcons() : opts.icons?.enabled ? opts.icons : null;
  const slots = new WeakMap<object, any>();
  let cols: TCol[] = [...opts.columns];
  const trackOf = (c: TCol): string => (c.icon === true && loader ? withIcon(c.track) : c.track);
  let sort: TSort[] = [...(opts.sort ?? [])];
  let count = 0;
  let rowAt: (i: number) => readonly TCell[] = () => [];
  let sel: Range[] = [];
  let anchor = 0;
  let active: { row: number; col: number } = { row: 0, col: 0 };
  let first = 0, shown = 0;
  const pool: { row: any; cells: any[] }[] = [];

  const head = el(doc, 'div', { class: 'as-row as-head', role: 'row', 'aria-rowindex': 1 });
  const vp = el(doc, 'div', { class: 'as-vp' }, [head]);
  const root = el(doc, 'div', { class: 'as-grid as-hs', role: 'grid', 'aria-label': opts.label, 'aria-multiselectable': 'true' }, [vp]);

  const headIndex = (n: any): number => (n ? Array.from<any>(head.childNodes).findIndex((c) => c.childNodes[0] === n) : -1);
  function focusHead(ci: number): void { head.childNodes[clamp(ci, 0, Math.max(0, cols.length - 1))]?.childNodes[0]?.focus(); }
  function paintHead(): void {
    const hadFocus = headIndex((doc as any).activeElement); // the header is drawn again after a sort: the focus stays on the column
    clear(head);
    cols.forEach((d, ci) => {
      const k = sort.findIndex((s) => s.col === d.id);
      const dir = k >= 0 ? sort[k]!.dir : 'asc';
      const kids: any[] = [d.label, icon(doc, 'down')];
      if (k >= 0 && sort.length > 1) kids.push(el(doc, 'span', { class: 'as-sk', 'aria-hidden': 'true' }, [String(k + 1)]));
      if (k >= 1) kids.push(el(doc, 'span', { class: 'as-sr' }, [S06.sortKey(k + 1, dir)]));
      head.appendChild(el(doc, 'div', {
        class: ['as-cell', k >= 1 && 'as-sort2'], role: 'columnheader', 'aria-colindex': ci + 1, 'aria-sort': k === 0 ? (dir === 'asc' ? 'ascending' : 'descending') : null,
        'data-num': d.num === true, 'data-keep': d.keep === true, 'data-dir': k >= 1 ? dir : null,
      }, [el(doc, 'button', { type: 'button', class: 'as-hc', tabindex: '-1', style: d.num === true ? 'flex-direction:row-reverse' : null, onclick: (e: any) => host.onSort(d.id, e?.shiftKey === true) }, kids)]));
    });
    if (hadFocus >= 0) focusHead(hadFocus);
  }

  function newRow(): { row: any; cells: any[] } {
    const cells = cols.map((c, ci) => el(doc, 'div', { class: 'as-cell', role: 'gridcell', 'aria-colindex': ci + 1, 'data-num': c.num === true, 'data-keep': c.keep === true, tabindex: '-1' }));
    const row = el(doc, 'div', { class: 'as-row', role: 'row' }, cells);
    const p = pool.length;
    cells.forEach((c, ci) => {
      // a click inside a cell editor (an input or a button the cell holds) bubbles up here: the cell must not be drawn again under it
      c.addEventListener('click', (e: any) => { if (inEditor(e)) return; pick(first + p, ci, e); });
      c.addEventListener('dblclick', (e: any) => { if (inEditor(e)) return; if (first + p >= count) return; if (host.onOpen) host.onOpen(first + p); else host.onEdit?.(first + p); });
    });
    return { row, cells };
  }
  const inEditor = (e: any): boolean => ['input', 'button'].includes((e?.target?.tagName ?? '').toLowerCase());
  function fillCell(cell: any, c: TCell | undefined, col?: TCol): void {
    clear(cell);
    let pic: any = null;
    if (col?.icon === true && loader) {
      pic = slots.get(cell) ?? loader.slot(doc);
      slots.set(cell, pic);
    }
    cell.removeAttribute('title');
    cell.removeAttribute('aria-label');
    if (pic) { cell.appendChild(pic); loader!.bind(pic, c?.icon?.typeId ?? null, c?.icon?.variant ?? 'icon'); }
    if (!c) return;
    if (c.label !== undefined) cell.setAttribute('aria-label', c.label);
    if (c.title !== undefined) cell.setAttribute('title', c.title);
    if (c.label !== undefined) cell.setAttribute('aria-label', c.label);
    if (c.fill) c.fill(cell, doc);
    else if (c.text !== '') cell.appendChild(doc.createTextNode(c.text));
  }

  // Before layout (or detached) clientHeight is 0: draw a screenful so a tab never opens on 2 x OVERSCAN rows; the observer below draws again at the real size.
  const viewH = (): number => (vp.clientHeight > 0 ? vp.clientHeight : FALLBACK_H);
  function render(): void {
    const g = geometry(count, ROW_H, viewH());
    root.setAttribute('aria-rowcount', String(count + 1));
    if (count === 0 || cols.length === 0) {
      while (pool.length > 0) vp.removeChild(pool.pop()!.row);
      first = 0; shown = 0;
      return;
    }
    // an open cell editor (an input in a cell) keeps its focus and caret over the redraw: its node is put back by the cell's `fill` and focused again
    const had = (doc as any).activeElement;
    const keep = had && (had.tagName ?? '').toLowerCase() === 'input' && vp.contains?.(had) ? { node: had, from: had.selectionStart, to: had.selectionEnd } : null;
    const st = vp.scrollTop; // read once, before any style changes (see grid.ts)
    const top = topRowAt(g, st);
    first = clamp(top - OVERSCAN, 0, Math.max(0, count - g.dom));
    shown = Math.min(g.dom, count - first);
    while (pool.length < shown) { const r = newRow(); pool.push(r); vp.appendChild(r.row); }
    while (pool.length > shown) vp.removeChild(pool.pop()!.row);
    const tabRow = clamp(active.row, first, first + shown - 1);
    for (let p = 0; p < shown; p++) {
      const idx = first + p, { row, cells } = pool[p]!;
      const data = rowAt(idx);
      row.setAttribute('aria-rowindex', String(idx + 2));
      row.setAttribute('aria-selected', inRanges(sel, idx) ? 'true' : 'false');
      cells.forEach((c, ci) => { fillCell(c, data[ci], cols[ci]); c.setAttribute('tabindex', idx === tabRow && ci === active.col ? '0' : '-1'); });
      row.removeAttribute('style');
    }
    if (keep && (doc as any).activeElement !== keep.node && keep.node.parentNode) {
      keep.node.focus();
      if (typeof keep.from === 'number' && typeof keep.to === 'number') try { keep.node.setSelectionRange?.(keep.from, keep.to); } catch { /* an input type without a selection */ }
    }
    const marginTop = g.proxy ? Math.max(0, st - (top - first) * ROW_H) : first * ROW_H;
    const marginBottom = Math.max(0, g.contentH - marginTop - shown * ROW_H);
    if (marginTop > 0) pool[0]!.row.setAttribute('style', `margin-top:${marginTop}px`);
    if (marginBottom > 0) {
      const last = pool[shown - 1]!.row, was = last.getAttribute('style');
      last.setAttribute('style', `${was ? `${was};` : ''}margin-bottom:${marginBottom}px`);
    }
  }

  function setActive(row: number, c: number, focus: boolean): void {
    active = { row: clamp(row, 0, Math.max(0, count - 1)), col: clamp(c, 0, Math.max(0, cols.length - 1)) };
    const g = geometry(count, ROW_H, viewH());
    const top = topRowAt(g, vp.scrollTop);
    if (active.row < top) vp.scrollTop = scrollTopOf(g, active.row);
    else if (active.row >= top + g.visible) vp.scrollTop = scrollTopOf(g, active.row - g.visible + 1);
    render();
    if (focus) pool[active.row - first]?.cells[active.col]?.focus();
  }
  function pick(index: number, ci: number, e: any): void {
    if (index >= count) return;
    if (e?.shiftKey) sel = addRange([], Math.min(anchor, index), Math.max(anchor, index));
    else if (e?.ctrlKey || e?.metaKey) { sel = inRanges(sel, index) ? removeIndex(sel, index) : addRange(sel, index, index); anchor = index; }
    else { sel = [[index, index]]; anchor = index; }
    setActive(index, ci, true);
  }

  function copy(): void {
    const ranges = clip(sel.length > 0 ? sel : [[active.row, active.row]], MAX_COPY_ROWS);
    const lines: string[] = [];
    for (const r of ranges) for (let i = r[0]; i <= r[1]; i++) lines.push(rowAt(i).map((c) => tsvCell(c.text)).join('\t'));
    host.onCopy?.(lines.join('\n'), lines.length);
  }

  function headerKey(e: GridKeyEvent, ci: number): boolean {
    if (e.ctrlKey || e.metaKey) return false;
    switch (e.key) {
      case 'ArrowRight': focusHead(ci + 1); break;
      case 'ArrowLeft': focusHead(ci - 1); break;
      case 'Home': focusHead(0); break;
      case 'End': focusHead(cols.length - 1); break;
      case 'ArrowDown': if (count > 0) setActive(active.row, ci, true); break;
      case 'Enter': case ' ': host.onSort(cols[ci]!.id, e.shiftKey === true); break;
      default: return false;
    }
    e.preventDefault();
    return true;
  }

  function handleKey(e: GridKeyEvent): boolean {
    if (e.isComposing || e.altKey || cols.length === 0) return false;
    const hc = headIndex(e.target);
    if (hc >= 0) return headerKey(e, hc);
    if (count === 0) return false;
    if (['button', 'input'].includes((e.target?.tagName ?? '').toLowerCase())) return false; // a cell editor (an input) keeps its own keys
    const ctrl = !!(e.ctrlKey || e.metaKey), shift = !!e.shiftKey;
    const g = geometry(count, ROW_H, viewH());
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
      case 'End': if (ctrl) { row = last; c = cols.length - 1; } else c = cols.length - 1; break;
      case ' ': move = false; break;
      case 'F2': if (!host.onEdit || ctrl || shift) return false; host.onEdit(active.row); e.preventDefault(); return true;
      case 'Enter': if (!host.onOpen || ctrl || shift) return false; host.onOpen(active.row); e.preventDefault(); return true;
      case 'a': case 'A': if (!ctrl) return false; sel = [[0, last]]; render(); e.preventDefault(); return true;
      case 'c': case 'C': if (!ctrl) return false; copy(); e.preventDefault(); return true;
      default: return false;
    }
    e.preventDefault();
    if (!move) { sel = inRanges(sel, active.row) ? removeIndex(sel, active.row) : addRange(sel, active.row, active.row); anchor = active.row; render(); return true; }
    row = clamp(row, 0, last);
    if (shift && e.key.startsWith('Arrow')) { sel = addRange([], Math.min(anchor, row), Math.max(anchor, row)); setActive(row, c, true); return true; }
    anchor = row;
    setActive(row, c, true);
    return true;
  }
  root.addEventListener('keydown', (e: any) => handleKey(e));
  vp.addEventListener('scroll', () => render());
  const RO = (globalThis as { ResizeObserver?: new (f: () => void) => { observe(n: unknown): void; disconnect?(): void } }).ResizeObserver;
  const watcher = RO ? new RO(() => render()) : null;
  watcher?.observe(vp); // the first layout, a window resize, a tab shown again

  function setColumns(next: readonly TCol[], narrowTracks: string | undefined = opts.narrowTracks): void {
    cols = [...next];
    root.setAttribute('aria-colcount', String(cols.length));
    root.setAttribute('style', `--as-cols:${cols.map(trackOf).join(' ')};--as-minw:${minWidthOf(cols.map((d) => ({ track: trackOf(d) })))}px;--as-cols-n:${narrowTracks ?? narrowTracksOf(cols)}`);
    while (pool.length > 0) vp.removeChild(pool.pop()!.row);
    active = { row: active.row, col: clamp(active.col, 0, Math.max(0, cols.length - 1)) };
    paintHead();
    render();
  }
  setColumns(cols);

  return {
    root, setColumns, resize: render,
    stop() { watcher?.disconnect?.(); },
    setSort(keys) {
      const was = sort[0];
      sort = [...keys];
      paintHead();
      const k = sort[0];
      if (k && (k.col !== was?.col || k.dir !== was?.dir)) host.announce?.(S06.sorted(cols.find((c) => c.id === k.col)?.label ?? k.col, k.dir));
    },
    setData(n, reader) {
      count = Math.max(0, n); rowAt = reader;
      sel = sel.map((r): Range => [r[0], Math.min(r[1], count - 1)]).filter((r) => r[0] <= r[1]);
      active = { row: clamp(active.row, 0, Math.max(0, count - 1)), col: active.col };
      render();
    },
    rowElements() { return vp.childNodes.length; },
    selectedCount() { return sizeOf(sel); },
    selectedRanges() { return sel.map((r): Range => [r[0], r[1]]).sort((a, b) => a[0] - b[0]); },
    copySelected: copy,
    handleKey,
    focusCell: (row, c) => setActive(row, c, true),
  } as Table<ReturnType<D['createElement']>>;
}

// ---- cells the business tabs share -----------------------------------------------------------------------------------------------
/** The cell with the item picture of `typeId` in front (a column with `icon` draws it; without a type the slot stays quiet). */
export const withPic = (c: TCell, typeId: number | null | undefined, variant: PicVariant = 'icon'): TCell => (typeId === null || typeId === undefined ? c : { ...c, icon: { typeId, variant } });
/** A missing value is a dash (S06.cell.none). */
export const dashCell = (): TCell => ({ text: S06.cell.none });
export const textCell = (text: string): TCell => ({ text });
/** A text cell a narrow column can clip: the full text is the cell title. */
export const tipCell = (text: string): TCell => ({ text, title: text });
export const intCell = (n: number | null): TCell => (n === null ? dashCell() : { text: fmtInt(n) });
/** ISK: the short figure, the full figure in the title. */
export const iskCell = (n: number | null): TCell => (n === null ? dashCell() : { text: fmtIsk(n), title: fmtIskFull(n) });
/** A time in the cell basis: a `<time>` with the instant in both bases in its title. `sentence` adds ` UTC` in the UTC basis (a time after a word). */
export function timeCell(ms: number | null, t: TimeOpts, o: { before?: string; sentence?: boolean } = {}): TCell {
  if (ms === null) return dashCell();
  const lead = o.before ?? '';
  const text = `${lead}${o.sentence ? inSentence(ms, t) : fmtTime(ms, t)}`;
  return { text, fill(cell, doc) { if (lead) cell.appendChild(doc.createTextNode(lead)); cell.appendChild(timeEl(doc as any, ms, { ...t, sentence: o.sentence })); } };
}
/** A relative time (`in 3 h`, `Expired`): the text, and the instant in both bases as the cell title. The page redraws it every minute. */
export const relCell = (text: string, ms: number, t: TimeOpts): TCell => ({ text, title: bothBases(ms, t.basis, t.timeZone) });
/** The owner: the name, and for a character that needs attention the `!` mark, the hidden text and the cell title. `since` is when its data is from. */
export function ownerCell(name: string, since: number | null, t: TimeOpts): TCell {
  if (since === null) return { text: name };
  const when = inSentence(since, t);
  return {
    text: name, title: S38.ownerNote(when),
    fill(cell, doc) {
      cell.appendChild(el(doc, 'span', { class: 'as-attn', 'aria-hidden': 'true' }, [S38.ownerMark]));
      cell.appendChild(doc.createTextNode(name));
      cell.appendChild(el(doc, 'span', { class: 'as-sr' }, [S38.ownerHidden(when)]));
    },
  };
}

// ---- sorting the tabs share -------------------------------------------------------------------------------------------------------
/** Rows sorted by the keys; a row without a value for a key goes last in both directions; `tie` orders what the keys leave equal. */
export function sortRows<T>(rows: readonly T[], keys: readonly TSort[], valueOf: (col: string, row: T) => string | number | null, tie: (a: T, b: T) => number): T[] {
  const out = [...rows];
  out.sort((a, b) => {
    for (const s of keys) {
      const x = valueOf(s.col, a), y = valueOf(s.col, b);
      if (x === null || y === null) { if (x === y) continue; return x === null ? 1 : -1; }
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
      if (c !== 0) return s.dir === 'asc' ? c : -c;
    }
    return tie(a, b);
  });
  return out;
}
/** A header click: the same first column flips; another column starts lowest first (numbers and times: highest first); Shift adds a key or flips a later one. */
export function nextSort(keys: readonly TSort[], col: string, additive: boolean, numeric: boolean): TSort[] {
  const at = keys.findIndex((k) => k.col === col);
  const flip = (k: TSort): TSort => ({ col: k.col, dir: k.dir === 'asc' ? 'desc' : 'asc' });
  if (additive) return at < 0 ? [...keys, { col, dir: numeric ? 'desc' : 'asc' }] : keys.map((k, i) => (i === at ? flip(k) : k));
  if (at === 0) return [flip(keys[0]!)];
  return [{ col, dir: numeric ? 'desc' : 'asc' }];
}
