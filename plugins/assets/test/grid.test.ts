// The virtual grid on the fake DOM: the window, the scroll proxy over 1 000 000 rows, ARIA, roving focus, selection and keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createGrid, geometry, topRowAt, scrollTopOf, MAX_ELEMENTS, MAX_SCROLL_PX, ROW_H, ROW_H_COMPACT, type Grid, type GridHost } from '../src/view/grid.js';
import type { RowOut } from '../src/worker/protocol.js';
import { S06 } from '../src/strings.js';

const COLS = ['name', 'quantity', 'value'];
const rowOut = (i: number, state = 'fresh'): RowOut => ({ row: i, itemId: 1000 + i, cells: [`Item ${i}`, String(i + 1), `${i} k`], labels: [null, null, `${i} k ISK`], titles: [null, null, `${i},000 ISK`], state });

function setup(n: number, o: { h?: number; compact?: boolean; host?: Partial<GridHost> } = {}) {
  const { doc } = makeDom();
  const asked: { start: number; count: number; cols: string[] }[] = [];
  const events: string[] = [];
  const host: GridHost = {
    requestWindow: (start, count, cols) => asked.push({ start, count, cols }),
    onSort: (col, add) => events.push(`sort ${col} ${add}`),
    onOpen: (i) => events.push(`open ${i}`),
    onSelection: (k) => events.push(`selected ${k}`),
    onCopy: (r) => events.push(`copy ${JSON.stringify(r)}`),
    announce: (t) => events.push(`say ${t}`),
    ...o.host,
  };
  const grid = createGrid(doc, host, { columns: COLS, compact: o.compact });
  grid.vp.clientHeight = o.h ?? 600;
  grid.setCount(n);
  /** Answers the last window request from a generator of display rows. */
  const answer = (): void => { const a = asked[asked.length - 1]!; grid.setRows({ start: a.start, rows: Array.from({ length: a.count }, (_, k) => rowOut(a.start + k)) }); };
  return { grid, doc, asked, events, answer };
}
const dataRows = (g: Grid<FakeNode>): FakeNode[] => g.vp.childNodes.slice(1);
const rowIndex = (r: FakeNode): number => Number(r.getAttribute('aria-rowindex')) - 2;
const cellsOf = (r: FakeNode): FakeNode[] => r.childNodes;
const key = (g: Grid<FakeNode>, k: string, extra: object = {}): boolean => { let stopped = false; const r = g.handleKey({ key: k, preventDefault() { stopped = true; }, ...extra }); assert.equal(r, stopped); return r; };
const fire = (g: Grid<FakeNode>, k: string, extra: object = {}): void => { g.root.fire('keydown', { key: k, ...extra } as never); };

// ---- structure and ARIA ---------------------------------------------------------------------------------------------------------
test('structure: role grid, counts, header row, multiselectable, no busy flag', () => {
  const { grid } = setup(1284);
  const r = grid.root;
  assert.equal(r.getAttribute('class'), 'as-grid as-hs'); // as-hs: a page narrower than the columns scrolls sideways
  assert.equal(r.getAttribute('role'), 'grid');
  assert.equal(r.getAttribute('aria-label'), 'Items');
  assert.equal(r.getAttribute('aria-rowcount'), '1285');
  assert.equal(r.getAttribute('aria-colcount'), '3');
  assert.equal(r.getAttribute('aria-multiselectable'), 'true');
  assert.equal(r.hasAttribute('aria-busy'), false);
  const head = grid.vp.childNodes[0]!;
  assert.equal(head.getAttribute('class'), 'as-row as-head');
  assert.equal(head.getAttribute('aria-rowindex'), '1');
  assert.deepEqual(head.childNodes.map((c) => [c.getAttribute('role'), c.getAttribute('aria-colindex')]), [['columnheader', '1'], ['columnheader', '2'], ['columnheader', '3']]);
  assert.deepEqual(head.childNodes.map((c) => c.textContent), ['Item', 'Quantity', 'Value']);
  assert.equal(grid.count.textContent, '1,284 items');
  assert.equal(r.getAttribute('style'), '--as-cols:minmax(150px,2fr) 84px 108px;--as-minw:390px;--as-cols-n:minmax(0,1fr) 72px 104px');
});

test('rows: aria-rowindex = index + 2, aria-colindex, gridcell role, text nodes only, numbers right-aligned by data-num', () => {
  const { grid, answer } = setup(1284);
  answer();
  const rows = dataRows(grid);
  assert.deepEqual(rows.slice(0, 3).map(rowIndex), [0, 1, 2]);
  const c = cellsOf(rows[2]!);
  assert.deepEqual(c.map((x) => x.getAttribute('role')), ['gridcell', 'gridcell', 'gridcell']);
  assert.deepEqual(c.map((x) => x.textContent), ['Item 2', '3', '2 k']);
  assert.equal(c[1]!.hasAttribute('data-num'), true);
  assert.equal(c[0]!.hasAttribute('data-num'), false);
  assert.equal(c[0]!.hasAttribute('data-keep'), true);
  assert.equal(c[2]!.getAttribute('aria-label'), '2 k ISK');
  assert.equal(c[2]!.getAttribute('title'), '2,000 ISK');
  assert.equal(rows[2]!.getAttribute('aria-selected'), 'false');
});

test('value cells: price marks of S24 (stale clock, custom pencil, est., pending bar, missing dash)', () => {
  const { grid, asked } = setup(5);
  const mk = (i: number, state: string, cell: string): RowOut => ({ row: i, itemId: i, cells: ['n', '1', cell], labels: [null, null, 'x'], titles: [null, null, null], state });
  grid.setRows({ start: 0, rows: [mk(0, 'fresh', '1 M'), mk(1, 'stale', '2 M'), mk(2, 'custom', '3 M'), mk(3, 'estimated', '~4 M'), mk(4, 'pending', '')] });
  const v = (i: number): FakeNode => cellsOf(dataRows(grid)[i]!)[2]!.childNodes[0]!;
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => v(i).getAttribute('data-ps')), ['fresh', 'stale', 'custom', 'est', 'pending']);
  assert.equal(byClass(v(1), 'as-pm')[0]!.textContent, 'stale');
  assert.equal(byClass(v(1), 'as-ico').length, 1);
  assert.equal(byClass(v(2), 'as-pm')[0]!.textContent, 'custom');
  assert.equal(byClass(v(3), 'as-pm')[0]!.textContent, 'est.');
  assert.equal(byClass(v(3), 'as-ico').length, 0);
  assert.equal(byClass(v(0), 'as-pm').length, 0);
  assert.equal(byClass(v(4), 'as-pend').length, 1);
  assert.ok(asked.length > 0);
});

test('owner with attention: ! mark, name, hidden text', () => {
  const { grid } = setup(1);
  grid.setColumns(['name', 'owner']);
  grid.setRows({ start: 0, rows: [{ row: 0, itemId: 1, cells: ['A', 'Dask Morrow'], labels: [null, ', data from 09:12: needs re-authorising.'], titles: [null, 'Data from 09:12: needs re-authorising.'], state: 'fresh' }] });
  const cell = cellsOf(dataRows(grid)[0]!)[1]!;
  assert.equal(byClass(cell, 'as-attn')[0]!.textContent, '!');
  assert.equal(byClass(cell, 'as-attn')[0]!.getAttribute('aria-hidden'), 'true');
  assert.equal(byClass(cell, 'as-sr')[0]!.textContent, ', data from 09:12: needs re-authorising.');
  assert.equal(cell.getAttribute('title'), 'Data from 09:12: needs re-authorising.');
  assert.equal(cell.hasAttribute('aria-label'), false);
});

// ---- the window and the Worker ------------------------------------------------------------------------------------------------------
test('window request: first screen asks rows 0.. for the viewport plus overscan, with the column ids; never more than 79 + header', () => {
  const { asked } = setup(10_000, { h: 600 });
  assert.deepEqual(asked[0], { start: 0, count: Math.ceil(600 / ROW_H) + 12, cols: COLS });
  const tall = setup(10_000, { h: 5000 });
  assert.equal(tall.asked[0]!.count, MAX_ELEMENTS - 1);
  assert.equal(tall.grid.rowElements(), MAX_ELEMENTS);
});

test('a short list shows only its rows', () => {
  const { grid, asked } = setup(3);
  assert.equal(asked[0]!.count, 3);
  assert.equal(dataRows(grid).length, 3);
  const none = setup(0);
  assert.equal(none.grid.rowElements(), 1);
  assert.equal(none.grid.root.getAttribute('aria-rowcount'), '1');
});

test('scrolling: the window moves, row elements are reused, missing rows are blank until the answer, a repeated render asks once', () => {
  const { grid, asked, answer } = setup(10_000);
  answer();
  const before = dataRows(grid);
  grid.vp.scrollTop = 100 * ROW_H;
  grid.vp.fire('scroll');
  assert.deepEqual(dataRows(grid), before, 'the same elements');
  assert.equal(rowIndex(dataRows(grid)[0]!), 94);
  assert.equal(cellsOf(dataRows(grid)[0]!)[0]!.textContent, '', 'no row yet: blank, not the old text');
  const n = asked.length;
  assert.deepEqual(asked[n - 1]!.start, 94);
  grid.vp.fire('scroll');
  assert.equal(asked.length, n, 'the same window is not asked twice');
  answer();
  assert.equal(cellsOf(dataRows(grid)[6]!)[0]!.textContent, 'Item 100');
});

test('linear mode: the height is two margins; first.margin-top + rows + last.margin-bottom = rows x 28', () => {
  const { grid, answer } = setup(10_000);
  grid.vp.scrollTop = 500 * ROW_H;
  grid.vp.fire('scroll'); answer();
  const rows = dataRows(grid);
  const mt = Number(/margin-top:(\d+)px/.exec(rows[0]!.getAttribute('style') ?? '')![1]);
  const mb = Number(/margin-bottom:(\d+)px/.exec(rows[rows.length - 1]!.getAttribute('style') ?? '')![1]);
  assert.equal(mt, (500 - 6) * ROW_H);
  assert.equal(mt + rows.length * ROW_H + mb, 10_000 * ROW_H);
  assert.equal(rows.slice(1, -1).every((r) => !r.hasAttribute('style')), true);
});

test('compact density: 22 px rows', () => {
  const { grid, asked } = setup(10_000, { compact: true });
  assert.equal(asked[0]!.count, Math.ceil(600 / ROW_H_COMPACT) + 12);
  grid.vp.scrollTop = 100 * ROW_H_COMPACT;
  grid.vp.fire('scroll');
  assert.equal(rowIndex(dataRows(grid)[0]!), 94);
  grid.setCompact(false);
  grid.vp.scrollTop = 100 * ROW_H;
  grid.vp.fire('scroll');
  assert.equal(rowIndex(dataRows(grid)[0]!), 94);
});

test('geometry: the proxy starts above 10 000 000 px and maps both ways', () => {
  assert.equal(geometry(357_142, 28, 600).proxy, false);
  const g = geometry(357_143, 28, 600);
  assert.equal(g.proxy, true);
  assert.equal(g.contentH, MAX_SCROLL_PX);
  const big = geometry(1_000_000, 28, 600);
  assert.equal(topRowAt(big, 0), 0);
  assert.equal(topRowAt(big, 30 + MAX_SCROLL_PX - 600), 1_000_000 - big.visible);
  for (const row of [0, 1, 777, 500_000, 999_000]) assert.ok(Math.abs(topRowAt(big, scrollTopOf(big, row)) - row) <= 1, String(row));
});

// ---- 1 000 000 rows ------------------------------------------------------------------------------------------------------------
test('L4: 1 000 000 rows: the scroll proxy is on, at most 80 row elements at the top, in the middle and at the end, the last row is reachable', () => {
  const { grid, answer } = setup(1_000_000);
  assert.equal(grid.root.getAttribute('aria-rowcount'), '1000001');
  const total = (): number => { const r = dataRows(grid); const mt = Number(/margin-top:(\d+)px/.exec(r[0]!.getAttribute('style') ?? '')?.[1] ?? 0); const mb = Number(/margin-bottom:(\d+)px/.exec(r[r.length - 1]!.getAttribute('style') ?? '')?.[1] ?? 0); return mt + r.length * ROW_H + mb; };
  for (const at of [0, 0.5, 1]) {
    grid.vp.scrollTop = Math.round(at * (30 + MAX_SCROLL_PX - 600));
    grid.vp.fire('scroll'); answer();
    assert.equal(MAX_ELEMENTS, 80);
    assert.ok(grid.rowElements() <= 80, `${at}: ${grid.rowElements()} elements`);
    assert.equal(total(), MAX_SCROLL_PX, `${at}: the scroll height stays 10 000 000 px`);
    assert.ok(grid.rowElements() > 1);
  }
  const rows = dataRows(grid);
  assert.equal(rowIndex(rows[rows.length - 1]!), 999_999, 'the last row is in the DOM at the bottom');
  assert.equal(rows[rows.length - 1]!.getAttribute('aria-rowindex'), '1000001');
  assert.equal(cellsOf(rows[rows.length - 1]!)[0]!.textContent, 'Item 999999');
  grid.vp.scrollTop = 0; grid.vp.fire('scroll');
  assert.equal(rowIndex(dataRows(grid)[0]!), 0);
  grid.vp.scrollTop = Math.round(0.5 * (30 + MAX_SCROLL_PX - 600)); grid.vp.fire('scroll');
  assert.ok(Math.abs(grid.topRow() - 499_980) < 40, `middle: ${grid.topRow()}`);
});

// ---- count line and status ------------------------------------------------------------------------------------------------------
test('count line: items, of, selected; loading and busy texts; aria-busy follows the status', () => {
  const { grid } = setup(4);
  grid.setCount(4, 1284);
  assert.equal(grid.count.textContent, '4 of 1,284 items');
  assert.equal(byClass(grid.count, 'as-count').length + grid.count.childNodes.filter((c) => c.tagName === 'b').length, 1);
  grid.setStatus({ kind: 'loading', loaded: 431_770, total: 612_480 });
  assert.equal(grid.count.textContent, 'Loading items… 431,770 of 612,480');
  assert.equal(grid.root.getAttribute('aria-busy'), 'true');
  grid.setStatus({ kind: 'busy', what: 'filtering' });
  assert.equal(grid.count.textContent, 'Filtering…');
  grid.setStatus({ kind: 'busy', what: 'sorting' });
  assert.equal(grid.count.textContent, 'Sorting…');
  grid.setStatus({ kind: 'ready' });
  assert.equal(grid.root.hasAttribute('aria-busy'), false);
  assert.equal(grid.count.textContent, '4 of 1,284 items');
});

test('busy: the rows on screen stay as they were', () => {
  const { grid, answer } = setup(1000);
  answer();
  grid.setStatus({ kind: 'busy', what: 'sorting' });
  grid.invalidate();
  assert.equal(cellsOf(dataRows(grid)[3]!)[0]!.textContent, 'Item 3');
});

// ---- sort -------------------------------------------------------------------------------------------------------------------------
test('header click asks for a sort, Shift+click adds a key', () => {
  const { grid, events } = setup(10);
  const hc = (i: number): FakeNode => grid.vp.childNodes[0]!.childNodes[i]!.childNodes[0]!;
  hc(2).click();
  hc(0).fire('click', { shiftKey: true } as never);
  assert.deepEqual(events, ['sort value false', 'sort name true']);
});

test('setSort: aria-sort on the first key, the second key marked with .as-sort2, number and hidden text; one key shows no number; announces once', () => {
  const { grid, events } = setup(10);
  grid.setSort([{ col: 'value', dir: 'desc' }]);
  const head = grid.vp.childNodes[0]!.childNodes;
  assert.equal(head[2]!.getAttribute('aria-sort'), 'descending');
  assert.equal(byClass(grid.vp.childNodes[0]!, 'as-sk').length, 0);
  grid.setSort([{ col: 'value', dir: 'desc' }, { col: 'name', dir: 'asc' }]);
  const h = grid.vp.childNodes[0]!.childNodes;
  assert.equal(h[2]!.getAttribute('aria-sort'), 'descending');
  assert.equal(byClass(h[2]!, 'as-sk')[0]!.textContent, '1');
  assert.equal(h[0]!.getAttribute('class'), 'as-cell as-sort2');
  assert.equal(h[0]!.getAttribute('data-dir'), 'asc');
  assert.equal(h[0]!.hasAttribute('aria-sort'), false);
  assert.equal(byClass(h[0]!, 'as-sk')[0]!.textContent, '2');
  assert.equal(byClass(h[0]!, 'as-sr')[0]!.textContent, ', sort key 2, lowest first');
  assert.deepEqual(events.filter((e) => e.startsWith('say')), [`say ${S06.sorted('Value', 'desc')}`]);
});

// ---- keyboard ---------------------------------------------------------------------------------------------------------------------
const tabbed = (g: Grid<FakeNode>): string[] => dataRows(g).flatMap((r) => cellsOf(r).filter((c) => c.getAttribute('tabindex') === '0').map((c) => `${rowIndex(r)}:${c.getAttribute('aria-colindex')}`));

test('roving tabindex: one cell has tabindex 0 (the first cell at the start); arrows move it and the focus', () => {
  const { grid, doc, answer } = setup(1000);
  answer();
  assert.deepEqual(tabbed(grid), ['0:1']);
  fire(grid, 'ArrowDown'); fire(grid, 'ArrowDown'); fire(grid, 'ArrowRight');
  assert.deepEqual(tabbed(grid), ['2:2']);
  assert.equal(doc.activeElement, cellsOf(dataRows(grid)[2]!)[1]);
  fire(grid, 'ArrowLeft'); fire(grid, 'ArrowLeft'); fire(grid, 'ArrowUp');
  assert.deepEqual(tabbed(grid), ['1:1']);
  fire(grid, 'ArrowUp'); fire(grid, 'ArrowUp');
  assert.deepEqual(tabbed(grid), ['0:1'], 'stops at the first row');
});

test('M2 #12: ArrowDown and PageDown on the last row stay there, they never wrap to row 0', () => {
  const { grid, answer } = setup(3);
  answer();
  fire(grid, 'ArrowDown'); fire(grid, 'ArrowDown');
  assert.deepEqual(tabbed(grid), ['2:1']);
  fire(grid, 'ArrowDown');
  assert.deepEqual(tabbed(grid), ['2:1'], 'ArrowDown at the end keeps the last row');
  fire(grid, 'PageDown');
  assert.deepEqual(tabbed(grid), ['2:1'], 'PageDown at the end keeps the last row');
});

test('Home, End, PgDn, PgUp, Ctrl+End, Ctrl+Home; the window follows the focus', () => {
  const { grid, answer } = setup(1000);
  answer();
  fire(grid, 'End'); assert.deepEqual(tabbed(grid), ['0:3']);
  fire(grid, 'Home'); assert.deepEqual(tabbed(grid), ['0:1']);
  const visible = geometry(1000, ROW_H, 600).visible;
  fire(grid, 'PageDown'); answer();
  assert.deepEqual(tabbed(grid), [`${visible}:1`]);
  fire(grid, 'PageUp'); answer();
  assert.deepEqual(tabbed(grid), ['0:1']);
  fire(grid, 'End', { ctrlKey: true }); answer();
  assert.deepEqual(tabbed(grid), ['999:3']);
  assert.equal(rowIndex(dataRows(grid)[dataRows(grid).length - 1]!), 999);
  fire(grid, 'Home', { ctrlKey: true }); answer();
  assert.deepEqual(tabbed(grid), ['0:1']);
  assert.equal(rowIndex(dataRows(grid)[0]!), 0);
});

test('Space toggles the row, Shift+Arrow extends, Ctrl+A selects all, the count says how many', () => {
  const { grid, events, answer } = setup(1000);
  answer();
  fire(grid, 'ArrowDown');
  fire(grid, ' ');
  assert.equal(dataRows(grid)[1]!.getAttribute('aria-selected'), 'true');
  assert.equal(grid.count.textContent, '1,000 items · 1 selected');
  fire(grid, ' ');
  assert.equal(dataRows(grid)[1]!.getAttribute('aria-selected'), 'false');
  fire(grid, 'ArrowDown', { shiftKey: true }); fire(grid, 'ArrowDown', { shiftKey: true });
  assert.deepEqual(dataRows(grid).slice(0, 5).map((r) => r.getAttribute('aria-selected')), ['false', 'true', 'true', 'true', 'false']);
  fire(grid, 'ArrowUp', { shiftKey: true });
  assert.equal(grid.selectedCount(), 2);
  fire(grid, 'a', { ctrlKey: true });
  assert.equal(grid.selectedCount(), 1000);
  assert.equal(grid.count.textContent, '1,000 items · 1,000 selected');
  assert.equal(events.at(-1), 'selected 1000');
  grid.clearSelection();
  assert.equal(grid.selectedCount(), 0);
  assert.equal(grid.count.textContent, '1,000 items');
});

test('clicks: plain selects one, Ctrl toggles, Shift selects a range; double click opens', () => {
  const { grid, events, answer } = setup(1000);
  answer();
  const cell = (i: number): FakeNode => cellsOf(dataRows(grid)[i]!)[0]!;
  cell(2).fire('click');
  cell(5).fire('click', { ctrlKey: true } as never);
  assert.deepEqual(dataRows(grid).slice(0, 7).map((r) => r.getAttribute('aria-selected')), ['false', 'false', 'true', 'false', 'false', 'true', 'false']);
  cell(8).fire('click', { shiftKey: true } as never);
  assert.equal(grid.selectedCount(), 4, 'range from the last anchor (row 5) to row 8');
  dataRows(grid)[3]!.fire('dblclick');
  assert.equal(events.at(-1), 'open 3');
});

test('Enter opens the active row; Ctrl+C hands the selected ranges (at most 50 000 rows) to the page', () => {
  const { grid, events, answer } = setup(100_000);
  answer();
  fire(grid, 'ArrowDown'); fire(grid, 'Enter');
  assert.equal(events.at(-1), 'open 1');
  fire(grid, 'c', { ctrlKey: true });
  assert.equal(events.at(-1), 'copy [[1,1]]', 'no selection: the active row');
  fire(grid, 'a', { ctrlKey: true });
  fire(grid, 'c', { ctrlKey: true });
  assert.equal(events.at(-1), 'copy [[0,49999]]');
});

test('keys the grid does not own are not consumed; a header button keeps its own keys', () => {
  const { grid } = setup(10);
  assert.equal(key(grid, 'x'), false);
  assert.equal(key(grid, 'Escape'), false);
  assert.equal(key(grid, 'a'), false);
  assert.equal(grid.handleKey({ key: 'Enter', target: { tagName: 'BUTTON' }, preventDefault() {} }), false);
  assert.equal(grid.handleKey({ key: 'ArrowDown', isComposing: true, preventDefault() {} }), false);
});

test('selection is clipped when the result shrinks; the active row stays inside', () => {
  const { grid } = setup(100);
  fire(grid, 'a', { ctrlKey: true });
  grid.setCount(10);
  assert.equal(grid.selectedCount(), 10);
  fire(grid, 'End', { ctrlKey: true });
  grid.setCount(3);
  assert.deepEqual(tabbed(grid).length, 1);
  assert.equal(dataRows(grid).length, 3);
});

test('columns: setColumns rebuilds header and rows, sets aria-colcount and the track variable', () => {
  const { grid, asked } = setup(10);
  grid.setColumns(['name', 'quantity', 'price', 'value', 'group', 'system', 'flag', 'copy', 'itemId']);
  assert.equal(grid.root.getAttribute('aria-colcount'), '9');
  assert.equal(grid.root.getAttribute('style')!.split(';')[0], '--as-cols:minmax(150px,2fr) 84px 100px 108px minmax(90px,1fr) minmax(64px,.6fr) minmax(70px,.7fr) 122px 112px');
  assert.deepEqual(asked.at(-1)!.cols, ['name', 'quantity', 'price', 'value', 'group', 'system', 'flag', 'copy', 'itemId']);
  assert.equal(cellsOf(dataRows(grid)[0]!).length, 9);
});

test('no markup is parsed: setting innerHTML on the grid nodes throws, so a view that did would fail here', () => {
  const { grid, answer } = setup(5);
  answer();
  assert.throws(() => { (grid.root as unknown as { innerHTML: string }).innerHTML = 'x'; });
});

// ---- the viewport has no height when the grid draws (hidden behind the empty state, or before layout) -----------------------------
test('I1 a grid drawn at clientHeight 0 asks for a screenful, not 2 x OVERSCAN rows', () => {
  const { grid, asked } = setup(500, { h: 0 });
  assert.ok(asked.at(-1)!.count > 25, `asked ${asked.at(-1)!.count}`);
  assert.ok(dataRows(grid).length > 25);
});

test('I1 after a new result the rows of the old one are not taken for the new rows when the viewport grows', () => {
  const { grid, asked, answer } = setup(500, { h: 1000 });
  answer(); // the old result: 48 rows cached
  grid.vp.clientHeight = 600;
  grid.setCount(300); // a new search
  answer(); // the new rows of the short window
  const before = asked.length;
  grid.vp.clientHeight = 1000;
  grid.resize();
  assert.equal(asked.length, before + 1, 'rows 34 and below are still the old result: asked for again');
  assert.equal(asked.at(-1)!.count, dataRows(grid).length);
});

test('R3: after setColumns no cached row counts as fresh: a scroll back to rows drawn for the old columns asks for them again', () => {
  const { grid, asked, answer } = setup(1000);
  answer();
  grid.vp.scrollTop = 100 * ROW_H; grid.vp.fire('scroll');
  answer();
  grid.vp.scrollTop = 103 * ROW_H; grid.vp.fire('scroll');
  answer(); // the rows around 100 are fresh for the old columns
  grid.setColumns(['name', 'owner']);
  const n = asked.length;
  grid.vp.scrollTop = 100 * ROW_H; grid.vp.fire('scroll');
  assert.ok(asked.length > n, 'asked again');
  assert.deepEqual(asked.at(-1)!.cols, ['name', 'owner']);
});

// ---- the row menu's three ways in ----------------------------------------------------------------------------------------------------
test('row menu: the ContextMenu key and Shift+F10 open it on the active row (at null); the right button gives the pointer and selects the row; F10 alone does nothing; no host.onMenu, no key use', () => {
  const menus: string[] = [];
  const { grid, answer } = setup(10, { host: { onMenu: (i, at) => menus.push(`${i} ${at ? `${at.x},${at.y}` : 'null'}`) } });
  answer();
  fire(grid, 'ArrowDown'); fire(grid, 'ArrowDown');
  fire(grid, 'ContextMenu');
  fire(grid, 'F10', { shiftKey: true });
  fire(grid, 'F10');
  assert.deepEqual(menus, ['2 null', '2 null']);
  dataRows(grid)[4]!.fire('contextmenu', { clientX: 30, clientY: 40, preventDefault() {} } as never);
  assert.deepEqual(menus.at(-1), '4 30,40');
  const plain = setup(10);
  plain.answer();
  assert.equal(key(plain.grid, 'ContextMenu'), false, 'a grid with no menu leaves the key to the browser');
});

// The sort arrow of a right-aligned header sits on the left of its label, so the label ends where the values end (the arrow's 16 px gutter was on the right).
test('owner-eye 15: a numeric header button puts the sort arrow before the label (row-reverse); a text header does not', async () => {
  const { makeDom, byClass } = await import('./fakes/dom.js');
  const { createTable } = await import('../src/view/table.js');
  const dom = makeDom();
  const t = createTable(dom.doc as never, { onSort() {} } as never, { label: 'T', columns: [{ id: 'a', label: 'A', num: false, track: '1fr' }, { id: 'b', label: 'B', num: true, track: '1fr' }], sort: [] } as never);
  dom.root.appendChild(t.root);
  const hc = byClass(t.root, 'as-hc');
  assert.equal(hc[0]!.getAttribute('style'), null);
  assert.equal(hc[1]!.getAttribute('style'), 'flex-direction:row-reverse');
});

// The Items grid header (view/grid.ts) puts the arrow of a numeric column before its label too, as the table header does.
test('owner-eye 15 (r2 MG1): the Items grid header buttons of numeric columns are row-reverse, text columns are not', async () => {
  const { byClass } = await import('./fakes/dom.js');
  const s = setup(10);
  const hc = byClass(s.grid.root, 'as-hc');
  assert.ok(hc.length > 2, 'header buttons');
  const styles = hc.map((b) => b.getAttribute('style'));
  assert.ok(styles.includes('flex-direction:row-reverse'), 'a numeric column is reversed');
  assert.ok(styles.includes(null), 'a text column is not');
  const quantity = hc.find((b) => b.textContent.trim().startsWith('Quantity'));
  assert.equal(quantity?.getAttribute('style'), 'flex-direction:row-reverse', 'Quantity is numeric');
  assert.equal(hc.find((b) => b.textContent.trim().startsWith('Item'))?.getAttribute('style'), null);
});
