// The tree view: the "Group by" bar and the treegrid of the Tree tab. Ported from design/board-tree-2026-11-03.html.
//
//   .as-viewbar.as-fixed   span.as-dim "Group by:", .as-seg[radiogroup] (Place, Owner), Expand all, Collapse all (.as-btn.sm), span.as-count (once the page sets it), span.as-vb-r with Reprocess… (with `onReprocess`)
//   .as-grid.as-tree[role=treegrid aria-label aria-rowcount]  >  .as-vp  >  .as-row[role=row aria-level aria-setsize aria-posinset aria-rowindex aria-expanded data-folder aria-selected]
//     (with `onReprocess` the focused row is the selected node: aria-selected="true"; `Reprocess…` sits in `span.as-vb-r` at the end of the bar, enabled while the selected node is a folder)
//     .as-cell.as-tcell[role=gridcell][style=--as-lvl:N]  .as-chev (folder) or .as-leaf, [.as-attn], .as-tname, .as-tmeta, [.as-ract: Show in list, Try again, Name this place…]
//
// The view shows a window of the visible rows: the Worker holds the tree (worker/tree.ts), the view asks `client.window(start, count)` for at most 200 rows and reuses
// its row elements (viewport rows + 2 × 6 overscan, never above 80). Opening, closing, the group-by switch and Expand/Collapse all go to the client, then the window is
// asked again. Answers older than the newest request are dropped. Keys: Up, Down, Home, End, PgUp, PgDn move the focus; Right opens a closed folder or goes to
// its first child; Left closes an open folder or goes to the parent; Enter opens or closes; Shift+Enter is Show in list; `*` opens everything below the focused folder;
// `t` is Try again and `n` is Name this place on the rows that draw those buttons (the buttons have tabindex -1 in the board, so these keys are their path).
// The row actions sit in `.as-ract` on every folder row (the CSS shows them on the focused or hovered row). Data goes in as text nodes only.
import { el, icon, clear, type DocLike } from './dom.js';
import { attnMark } from './chips.js';
import { placeLabelNodes } from './placename.js';
import { parseKey } from '../logic/tree.js';
import type { PlaceKind } from '../logic/places.js';
import { priceValue } from './price-mark.js';
import { S06, S53, TREE_TEXT } from '../strings.js';
import { fmtInt } from '../logic/format.js';
import { activeIcons, type IconLoader } from './icons.js';
import { MAX_TREE_WINDOW, PRICE_STATES, type TreeMode, type TreeRowOut } from '../worker/protocol.js';

/** Between the quantity and the value in the `meta` of a leaf row (worker/tree.ts). */
const META_SEP = ' · ';

const OVERSCAN = 6;
const WHEEL_ROWS = 3;
const DEFAULT_VIEWPORT = 28;

export interface TreePage { start: number; total: number; rows: readonly TreeRowOut[] }
/** The page's side of the Worker messages `tree-mode`, `tree-toggle`, `tree-expand` (expandAll, collapseAll) and `tree-window` (the client adds `gen` and drops answers out of order). */
export interface TreeClient {
  setMode(mode: TreeMode): Promise<unknown>;
  toggle(key: string, open: boolean, all?: boolean): Promise<unknown>;
  expandAll(): Promise<unknown>;
  collapseAll(): Promise<unknown>;
  window(start: number, count: number): Promise<TreePage>;
}
export interface TreeOpts {
  client: TreeClient;
  /** The picture loader; omitted: the page's (activeIcons); null: no pictures. */
  icons?: IconLoader | null;
  /** Rows that fit in the viewport (the host sets it from the height and the row height, 28 px or 22 px compact). */
  viewportRows?: number;
  mode?: TreeMode;
  /** Kind of a place by its root id (`logic/places.ts`): decides Try again and Name this place…. */
  placeKind?(rootId: number): PlaceKind | undefined;
  /** The formatted time of the data of an owner (key `o:<id>`) that needs re-authorising, else null: draws the `!` mark. */
  attention?(ownerKey: string): string | null;
  onShowInList?(key: string): void;
  onTryAgain?(rootId: number): void;
  onNamePlace?(rootId: number): void;
  /** `Reprocess…` in the bar, on the selected node (the focused row) while it is a folder; `label` is the name of the node. Without it the bar has no such button. */
  onReprocess?(key: string, label: string): void;
  onError?(e: unknown): void;
}
export interface TreeView<N = any> {
  bar: N; grid: N;
  /** Appends the view bar and the grid to the tab panel. */
  mount(parent: { appendChild(n: any): any }): void;
  readonly mode: TreeMode;
  readonly total: number;
  /** Index (0-based, among the visible rows) of the first row element. */
  readonly top: number;
  /** Key of the row with the roving tab stop, or null before the first load. */
  readonly focusKey: string | null;
  /** The count line at the right end of the bar: `N items`, or `N of M items` while a search or a filter narrows the list (`of` is M, else null). */
  setCount(n: number, of?: number | null): void;
  /** Asks the client for the window and draws it. */
  load(): Promise<void>;
  /** Resolves when no request is running. */
  settled(): Promise<void>;
  /** Moves the DOM focus to the row with the tab stop. */
  focus(): void;
  /** `viewportRows`: the rows that fit at the TALLEST row height (the scroll bound); `coverRows`: the rows that cover the panel at the SHORTEST row height (how many to draw, so no blank band shows below the last row; default `viewportRows`). */
  resize(viewportRows: number, coverRows?: number): void;
  scrollTo(top: number): void;
  setMode(mode: TreeMode): Promise<void>;
}

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

export function createTree<D extends DocLike>(doc: D, o: TreeOpts): TreeView<ReturnType<D['createElement']>> {
  const d = doc as any;
  const T = TREE_TEXT;
  const client = o.client;
  let mode: TreeMode = o.mode ?? 'place';
  let viewport = Math.max(1, o.viewportRows ?? DEFAULT_VIEWPORT);
  let cover = viewport;
  let top = 0, total = 0, focus = 0;
  /** The selected node: its key, name and kind. It stays while the row is outside the window (scrolling moves the tab stop, not the selection). */
  let focusKey: string | null = null, focusLabel = '', focusFolder = false;
  let rows: readonly TreeRowOut[] = [];
  let gen = 0, inflight = 0;
  const waiters: Array<() => void> = [];
  const pool: any[] = [];

  /** The focused row is the selected node only where the page gives `Reprocess…` (the older boards of the tree draw no selected row). */
  const selecting = o.onReprocess !== undefined;
  const count = (): number => Math.min(MAX_TREE_WINDOW, Math.max(viewport, cover) + 2 * OVERSCAN);
  const maxTop = (): number => Math.max(0, total - viewport);

  // ---- requests
  /** Runs `fn` and counts it as a running request; errors go to `onError`. */
  function run(fn: () => Promise<void>): Promise<void> {
    inflight++;
    grid.setAttribute('aria-busy', 'true');
    return fn().catch((e) => { o.onError?.(e); }).finally(() => {
      inflight--;
      if (inflight === 0) {
        grid.removeAttribute('aria-busy');
        for (const w of waiters.splice(0)) w();
      }
    });
  }
  const settled = (): Promise<void> => (inflight === 0 ? Promise.resolve() : new Promise<void>((r) => waiters.push(r)));

  async function refresh(): Promise<void> {
    const mine = ++gen;
    let page = await client.window(top, count());
    if (mine !== gen) return;
    // the tree got shorter (a folder closed, Collapse all): ask again from the new end
    if (page.rows.length === 0 && page.total > 0 && top > 0) {
      top = Math.max(0, page.total - count());
      page = await client.window(top, count());
      if (mine !== gen) return;
    }
    total = page.total; top = page.start; rows = page.rows;
    const at = focusKey === null ? -1 : rows.findIndex((r) => r.key === focusKey);
    if (at >= 0) { focus = top + at; select(rows[at]!); }
    else if (rows.length > 0) {
      focus = clamp(focus, top, top + rows.length - 1);
      if (focusKey === null) select(rows[focus - top]!);
    }
    paint();
  }
  function select(r: TreeRowOut): void { focusKey = r.key; focusLabel = r.label; focusFolder = r.folder; }
  const load = (): Promise<void> => run(refresh);
  const act = (fn: () => Promise<unknown>): Promise<void> => run(async () => { await fn(); await refresh(); });

  // ---- drawing
  const rowPlace = (key: string): number | null => {
    const parts = parseKey(key);
    const last = parts?.[parts.length - 1];
    return last && last.kind === 'p' ? last.n : null;
  };

  /** The place actions of a folder row: its root id, and which of Try again (`t`) and Name this place (`n`) it has. */
  function placeActions(r: TreeRowOut): { place: number; tryAgain: boolean; name: boolean } | null {
    if (!r.folder) return null;
    const place = rowPlace(r.key);
    if (place === null) return null;
    const kind = o.placeKind?.(place);
    return { place, tryAgain: kind === 'no_access', name: kind === 'no_access' || kind === 'unknown' || kind === 'named' };
  }

  function actions(r: TreeRowOut): any {
    if (!r.folder) return null;
    const pa = placeActions(r);
    const btns = [el(doc, 'button', { type: 'button', class: 'as-btn sm', tabindex: '-1', 'aria-keyshortcuts': 'Shift+Enter', onclick: () => o.onShowInList?.(r.key) }, [T.showInList])];
    if (pa?.tryAgain) btns.push(el(doc, 'button', { type: 'button', class: 'as-btn sm', tabindex: '-1', title: T.tryAgainTitle, onclick: () => o.onTryAgain?.(pa.place) }, [T.tryAgain]));
    if (pa?.name) btns.push(el(doc, 'button', { type: 'button', class: 'as-btn sm', tabindex: '-1', onclick: () => o.onNamePlace?.(pa.place) }, [T.namePlace]));
    return el(doc, 'span', { class: 'as-ract' }, btns);
  }

  /** The content of `.as-tmeta`: the text, with the value after the last ` · ` drawn as the grid draws values (price marks) when the row has a price state. */
  function metaParts(r: TreeRowOut): any[] {
    const cut = r.meta.lastIndexOf(META_SEP);
    if (r.ps === undefined || cut < 0) return [r.meta];
    return [r.meta.slice(0, cut + META_SEP.length), priceValue(doc, PRICE_STATES[r.ps] ?? '', r.meta.slice(cut + META_SEP.length))];
  }

  const icons = o.icons === undefined ? activeIcons() : o.icons?.enabled ? o.icons : null;
  const slotOf = new WeakMap<object, any>(); // one slot per pooled row element: a cell is built again at every draw, the slot (and its place in the loader) stays
  function cell(r: TreeRowOut, index: number, rowEl?: any): any {
    const parts = parseKey(r.key);
    const last = parts?.[parts.length - 1];
    const since = last && last.kind === 'o' && parts!.length === 1 ? (o.attention?.(r.key) ?? null) : null;
    const mark = since === null ? null : attnMark(doc, since);
    // The no-access tooltip belongs to the name, the rest (rows without a price) to the totals.
    const noAccess = r.title.startsWith(T.noAccessTitle);
    const nameTitle = noAccess ? T.noAccessTitle : '';
    const metaTitle = noAccess ? r.title.slice(T.noAccessTitle.length).trim() : r.title;
    const isPlace = last?.kind === 'p';
    // the full label is the title (the pattern of table.ts tipCell): a name cut at narrow width is whole there; the no-access note stays the title of its own row
    const name = el(doc, 'span', { class: 'as-tname', title: nameTitle || r.tip || r.label }, isPlace ? placeLabelNodes(doc, r.label) : [r.label]);
    const meta = el(doc, 'span', { class: 'as-tmeta', title: metaTitle || null }, [...metaParts(r), mark?.hidden]);
    const lead = r.folder
      ? el(doc, 'span', { class: 'as-chev', 'aria-hidden': 'true', onclick: () => { focusAt(index); void act(() => client.toggle(r.key, !r.open)); } }, [icon(doc, 'chev')])
      : el(doc, 'span', { class: 'as-leaf' });
    let pic: any = null;
    if (icons && r.typeId !== undefined && rowEl) {
      pic = slotOf.get(rowEl) ?? icons.slot(doc);
      slotOf.set(rowEl, pic);
      icons.bind(pic, r.typeId ?? null, r.variant ?? 'icon');
    } else if (icons && rowEl && slotOf.has(rowEl)) icons.bind(slotOf.get(rowEl), null);
    return el(doc, 'div', {
      class: 'as-cell as-tcell', role: 'gridcell', 'data-keep': true, tabindex: index === focus ? '0' : '-1', style: `--as-lvl:${r.level}`,
      onclick: () => focusAt(index),
    }, [lead, pic, mark?.mark, name, meta, actions(r)]);
  }

  function fill(rowEl: any, r: TreeRowOut, index: number): void {
    rowEl.setAttribute('aria-level', String(r.level));
    rowEl.setAttribute('aria-setsize', String(r.setSize));
    rowEl.setAttribute('aria-posinset', String(r.posInSet));
    rowEl.setAttribute('aria-rowindex', String(index + 1));
    rowEl.setAttribute('aria-selected', selecting && r.key === focusKey ? 'true' : 'false');
    if (r.folder) { rowEl.setAttribute('aria-expanded', r.open ? 'true' : 'false'); rowEl.setAttribute('data-folder', '1'); }
    else { rowEl.removeAttribute('aria-expanded'); rowEl.removeAttribute('data-folder'); }
    clear(rowEl);
    rowEl.appendChild(cell(r, index, rowEl));
  }

  function paint(): void {
    const hadFocus = grid.contains(d.activeElement);
    grid.setAttribute('aria-rowcount', String(total));
    // one tab stop: the focused row, or the first row when the focus is outside the window
    if (focus < top || focus >= top + rows.length) { focus = top; if (focusKey === null && rows.length > 0) select(rows[0]!); }
    if (total === 0) focusKey = null;
    while (pool.length < rows.length) pool.push(el(doc, 'div', { class: 'as-row', role: 'row' }));
    pool.forEach((rowEl, i) => {
      if (i < rows.length) { fill(rowEl, rows[i]!, top + i); if (rowEl.parentNode !== vp) vp.appendChild(rowEl); }
      else if (rowEl.parentNode === vp) vp.removeChild(rowEl);
    });
    syncReprocess();
    if (hadFocus) focusCell();
  }

  const cellAt = (index: number): any => {
    const rowEl = vp.childNodes[index - top];
    return rowEl ? rowEl.firstChild : null;
  };
  function focusCell(): void { cellAt(focus)?.focus(); }
  function markFocus(): void {
    vp.childNodes.forEach((rowEl: any, i: number) => {
      rowEl.firstChild?.setAttribute('tabindex', top + i === focus ? '0' : '-1');
      rowEl.setAttribute('aria-selected', selecting && rows[i]?.key === focusKey ? 'true' : 'false');
    });
    syncReprocess();
  }
  /** `Reprocess…` is enabled while the selected node is a folder: everything inside it is the input (the panel says when none of it can be reprocessed). */
  function syncReprocess(): void {
    if (!reprocessBtn) return;
    if (focusKey !== null && focusFolder) reprocessBtn.removeAttribute('disabled'); else reprocessBtn.setAttribute('disabled', '');
  }
  /** Moves the focus to a row of the shown window. */
  function focusAt(index: number): void {
    if (index < top || index >= top + rows.length) return;
    focus = index; select(rows[index - top]!);
    markFocus(); focusCell();
  }
  /** Moves the focus to any visible row, scrolling the window when the row is outside it. */
  function moveTo(index: number): Promise<void> {
    index = clamp(index, 0, Math.max(0, total - 1));
    if (index >= top && index < top + rows.length) { focusAt(index); return Promise.resolve(); }
    focus = index; focusKey = null;
    top = index < top ? index : index - count() + 1;
    top = clamp(top, 0, Math.max(0, total - count()));
    return run(async () => { await refresh(); focusCell(); });
  }

  // ---- keys
  const current = (): TreeRowOut | undefined => rows[focus - top];

  async function parentIndex(r: TreeRowOut): Promise<number> {
    for (let j = focus - top - 1; j >= 0; j--) if (rows[j]!.level < r.level) return top + j;
    for (let end = top; end > 0;) {
      const start = Math.max(0, end - MAX_TREE_WINDOW);
      const page = await client.window(start, end - start);
      for (let j = page.rows.length - 1; j >= 0; j--) if (page.rows[j]!.level < r.level) return page.start + j;
      end = start;
    }
    return -1;
  }

  function onKey(e: any): void {
    const t = e.target;
    const tag = String(t?.tagName ?? '').toLowerCase();
    if (tag === 'button' || tag === 'input' || e.ctrlKey && e.key !== 'Home' && e.key !== 'End' || e.metaKey || e.altKey || e.isComposing) return;
    const r = current();
    if (!r) return;
    const page = Math.max(1, viewport - 1);
    const go = (p: Promise<unknown>): void => { e.preventDefault(); void p; };
    switch (e.key) {
      case 'ArrowDown': return go(moveTo(focus + 1));
      case 'ArrowUp': return go(moveTo(focus - 1));
      case 'PageDown': return go(moveTo(focus + page));
      case 'PageUp': return go(moveTo(focus - page));
      case 'Home': return go(moveTo(0));
      case 'End': return go(moveTo(total - 1));
      case 'ArrowRight':
        if (!r.folder) return;
        return go(r.open ? moveTo(focus + 1) : act(() => client.toggle(r.key, true)));
      case 'ArrowLeft':
        if (r.folder && r.open) return go(act(() => client.toggle(r.key, false)));
        return go(run(async () => { const p = await parentIndex(r); if (p >= 0) await moveTo(p); }));
      case 'Enter':
        if (e.shiftKey) return go(Promise.resolve(r.folder ? o.onShowInList?.(r.key) : undefined));
        if (!r.folder) return;
        return go(act(() => client.toggle(r.key, !r.open)));
      case '*':
        if (!r.folder) return;
        return go(act(() => client.toggle(r.key, true, true)));
      // The other two row actions have their own keys: `t` is Try again, `n` is Name this place (only on the rows that draw the button)
      case 't': case 'T': {
        const pa = placeActions(r);
        if (!pa?.tryAgain || e.shiftKey) return;
        return go(Promise.resolve(o.onTryAgain?.(pa.place)));
      }
      case 'n': case 'N': {
        const pa = placeActions(r);
        if (!pa?.name || e.shiftKey) return;
        return go(Promise.resolve(o.onNamePlace?.(pa.place)));
      }
      default:
    }
  }

  function onWheel(e: any): void {
    const dy = Number(e.deltaY ?? 0);
    if (dy === 0) return;
    const next = clamp(top + (dy > 0 ? WHEEL_ROWS : -WHEEL_ROWS), 0, maxTop());
    if (next === top) return;
    e.preventDefault?.();
    top = next;
    void load();
  }

  // ---- bar and grid
  const radios = (['place', 'owner'] as const).map((m) => el(doc, 'button', {
    type: 'button', role: 'radio', 'aria-checked': m === mode ? 'true' : 'false', tabindex: m === mode ? '0' : '-1',
    onclick: () => { void view.setMode(m); },
    onkeydown: (e: any) => {
      const k = e.key;
      if (k !== 'ArrowRight' && k !== 'ArrowLeft' && k !== 'ArrowDown' && k !== 'ArrowUp') return;
      e.preventDefault?.();
      const other = m === 'place' ? 'owner' : 'place';
      void view.setMode(other).then(() => radios[other === 'place' ? 0 : 1]!.focus());
    },
  }, [m === 'place' ? T.place : T.owner]));
  const expandBtn = el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => { void act(() => client.expandAll()); } }, [T.expandAll]);
  const collapseBtn = el(doc, 'button', {
    type: 'button', class: 'as-btn sm',
    onclick: () => { top = 0; focus = 0; focusKey = null; void act(() => client.collapseAll()); },
  }, [T.collapseAll]);
  const countEl = el(doc, 'span', { class: 'as-count' });
  const reprocessBtn = o.onReprocess === undefined ? null : el(doc, 'button', {
    type: 'button', class: 'as-btn sm', disabled: true,
    onclick: () => { if (focusKey !== null && focusFolder) o.onReprocess?.(focusKey, focusLabel); },
  }, [S53.button]);
  const right = reprocessBtn === null ? null : el(doc, 'span', { class: 'as-vb-r' }, [reprocessBtn]);
  const bar = el(doc, 'div', { class: 'as-viewbar as-fixed' }, [
    el(doc, 'span', { class: 'as-dim' }, [T.groupBy]),
    el(doc, 'div', { class: 'as-seg', role: 'radiogroup', 'aria-label': T.groupByLabel }, radios),
    expandBtn, collapseBtn, right,
  ]);
  const vp = el(doc, 'div', { class: 'as-vp' });
  const gridLabel = (): string => (mode === 'place' ? T.gridPlace : T.gridOwner);
  const grid = el(doc, 'div', {
    class: 'as-grid as-tree', role: 'treegrid', 'aria-label': gridLabel(), style: '--as-cols:minmax(0,1fr);--as-cols-n:minmax(0,1fr)',
    onkeydown: onKey, onwheel: onWheel,
  }, [vp]);

  const view: TreeView<ReturnType<D['createElement']>> = {
    bar, grid,
    setCount(n, of = null) {
      if (countEl.parentNode === null) bar.insertBefore(countEl, right);
      clear(countEl);
      countEl.appendChild(el(doc, 'b', {}, [fmtInt(n)]));
      countEl.appendChild(doc.createTextNode(of === null ? S06.countItems(fmtInt(n)) : S06.countOf(fmtInt(of))));
    },
    mount(parent) { parent.appendChild(bar); parent.appendChild(grid); },
    get mode() { return mode; },
    get total() { return total; },
    get top() { return top; },
    get focusKey() { return focusKey; },
    load, settled,
    focus: focusCell,
    resize(rowsInView, coverRows = rowsInView) {
      viewport = Math.max(1, rowsInView);
      cover = Math.max(viewport, Math.floor(coverRows));
      top = clamp(top, 0, maxTop());
      void load();
    },
    scrollTo(row) { top = clamp(row, 0, maxTop()); void load(); },
    setMode(next) {
      if (next === mode) return Promise.resolve();
      mode = next; top = 0; focus = 0; focusKey = null;
      radios.forEach((b, i) => { const on = (i === 0) === (mode === 'place'); b.setAttribute('aria-checked', on ? 'true' : 'false'); b.setAttribute('tabindex', on ? '0' : '-1'); });
      grid.setAttribute('aria-label', gridLabel());
      return act(() => client.setMode(next));
    },
  };
  return view;
}
