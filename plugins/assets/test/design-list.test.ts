// The grid (S06), loading (S14), busy (S15) and too many rows (S16) on the fake DOM against the frames of board-list and board-large.
// The grid is fed with the rows of the board frame (texts, accessible names, tooltips and price states read back from the board's own cells), then its
// whole tree is compared with the frame's `.as-grid` and `.as-count`: tag, classes (board-only `bd-*` dropped), every attribute (but tabindex and the
// height margins, checked in grid.test.ts) and every text. No exception list: the grid markup is the board's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, framesOf, findAll, textsOf, type BNode, type Frame } from './helpers/boards.js';
import { makeDom, type FakeNode } from './fakes/dom.js';
import { createGrid, createTooMany, COLUMNS, ROW_H, ROW_H_COMPACT, type Grid, type GridStatus } from '../src/view/grid.js';
import type { RowOut, SortKey } from '../src/worker/protocol.js';
import { FakeClock } from './fakes/clock.js';
import { createShell } from '../src/view/shell.js';
import { createSearch } from '../src/view/search.js';
import { createNoMatch } from '../src/view/empty.js';
import { FILTER_DEBOUNCE_MS } from '../src/view/announce.js';
import { S06, S07, S10, S12, S13, S14, S15, S16 } from '../src/strings.js';
import { createDetails, type DetailData, type DetailsEnv } from '../src/view/details.js';
import { openColumns, visibleColumns, type ColumnPrefs } from '../src/view/columns.js';
import * as T from '../src/strings.js';

type Canon = { tag: string; cls: string[]; attrs: [string, string][]; kids: (Canon | string)[] };
const SKIP = new Set(['tabindex', 'style', 'class']);
const merge = (kids: (Canon | string)[]): (Canon | string)[] => kids.reduce<(Canon | string)[]>((out, k) => {
  if (typeof k === 'string' && typeof out[out.length - 1] === 'string') out[out.length - 1] += k; else out.push(k);
  return out;
}, []).filter((k) => k !== '');
const classes = (s: string | null | undefined): string[] => [...new Set((s ?? '').split(/\s+/).filter((c) => c && !c.startsWith('bd-')))].sort();
function canonB(n: BNode): Canon {
  return {
    tag: n.tag, cls: classes(n.attrs.class), attrs: Object.entries(n.attrs).filter(([k]) => !SKIP.has(k)).sort(([a], [b]) => (a < b ? -1 : 1)),
    kids: merge(n.kids.map((k) => (k.tag === '#text' ? k.text ?? '' : canonB(k)))),
  };
}
/** Without `as-hs`, as helpers/boards.ts: the board draws no sideways scroll. */
function canonF(n: FakeNode): Canon {
  return {
    tag: n.tagName, cls: classes(n.getAttribute('class')).filter((c) => c !== 'as-hs'), attrs: [...n.attrs.entries()].filter(([k]) => !SKIP.has(k)).sort(([a], [b]) => (a < b ? -1 : 1)),
    kids: merge(n.childNodes.map((k) => (k.nodeType === 3 ? k.data : canonF(k)))),
  };
}
const rawText = (n: BNode): string => (n.tag === '#text' ? n.text ?? '' : n.kids.map(rawText).join(''));
const kid = (n: BNode, cls: string): BNode | undefined => findAll(n, cls)[0];
const num = (s: string): number => Number(s.replace(/,/g, ''));

// ---- the board frame as data ----------------------------------------------------------------------------------------------------
const LABEL_TO_ID = new Map(Object.values(COLUMNS).map((d) => [d.label, d.id]));
const STATE: Record<string, string> = { est: 'estimated' };

interface Parsed { cols: string[]; sort: SortKey[]; rowcount: number; start: number; rows: RowOut[]; selected: number[]; compact: boolean; status: GridStatus; of: number | null }

function parse(frame: Frame): Parsed {
  const grid = kid(frame.root, 'as-grid')!;
  const head = findAll(grid, 'as-head')[0]!;
  const hcells = head.kids.filter((k) => k.tag === 'div');
  const cols = hcells.map((c) => LABEL_TO_ID.get(kid(c, 'as-hc')!.kids.find((k) => k.tag === '#text')!.text!.trim())!);
  const keyed: { at: number; key: SortKey }[] = [];
  hcells.forEach((c, i) => {
    const s = c.attrs['aria-sort'];
    if (s) keyed.push({ at: 1, key: { col: cols[i]!, dir: s === 'ascending' ? 'asc' : 'desc' } });
    else if ((c.attrs.class ?? '').includes('as-sort2')) keyed.push({ at: num(rawText(kid(c, 'as-sk')!)), key: { col: cols[i]!, dir: c.attrs['data-dir'] === 'desc' ? 'desc' : 'asc' } });
  });
  const dataRows = findAll(grid, 'as-row').filter((r) => !(r.attrs.class ?? '').includes('as-head'));
  const rows = dataRows.map((r, i): RowOut => {
    const cells = r.kids.filter((k) => k.tag === 'div');
    let state = '';
    const out: RowOut = { row: i, itemId: i, cells: [], labels: [], titles: [], state };
    for (const c of cells) {
      const v = kid(c, 'as-v');
      if (v) {
        state = STATE[v.attrs['data-ps']!] ?? v.attrs['data-ps']!;
        out.cells.push(v.kids.find((k) => k.tag === '#text')?.text ?? ''); out.labels.push(c.attrs['aria-label'] ?? null);
      } else if (kid(c, 'as-attn')) {
        out.cells.push(c.kids.find((k) => k.tag === '#text')?.text ?? ''); out.labels.push(rawText(kid(c, 'as-sr')!));
      } else { out.cells.push(rawText(c)); out.labels.push(c.attrs['aria-label'] ?? null); }
      out.titles.push(c.attrs.title ?? null);
    }
    out.state = state;
    return out;
  });
  const count = kid(frame.root, 'as-count')!;
  const text = rawText(count).trim();
  let status: GridStatus = { kind: 'ready' }, of: number | null = null;
  const load = /^Loading items… ([\d,]+) of ([\d,]+)$/.exec(text);
  if (load) status = { kind: 'loading', loaded: num(load[1]!), total: num(load[2]!) };
  else if (text === T.S15.filtering) status = { kind: 'busy', what: 'filtering' };
  else if (text === T.S15.sorting) status = { kind: 'busy', what: 'sorting' };
  else { const m = /of ([\d,]+) items/.exec(text); if (m) of = num(m[1]!); }
  const start = Number(dataRows[0]!.attrs['aria-rowindex']) - 2;
  const selected = dataRows.flatMap((r, i) => (r.attrs['aria-selected'] === 'true' ? [start + i] : []));
  return { cols, sort: keyed.sort((a, b) => a.at - b.at).map((k) => k.key), rowcount: Number(grid.attrs['aria-rowcount']) - 1, start, rows, selected, compact: false, status, of };
}

/** Builds a grid and shows the frame's window: columns, sort, count, scroll position, rows, selection, status. */
function show(frame: Frame, compact: boolean) {
  const p = parse(frame);
  const { doc } = makeDom();
  const asked: { start: number; count: number; cols: string[] }[] = [];
  const grid = createGrid(doc, { requestWindow: (start, count, cols) => asked.push({ start, count, cols }) }, { columns: p.cols, compact, sort: p.sort });
  const h = compact ? ROW_H_COMPACT : ROW_H;
  grid.vp.clientHeight = Math.max(0, (p.rows.length - 12) * h); // the window is `ceil(h / rowH) + 12` rows
  grid.setCount(p.rowcount, p.of);
  const firstShown = (): number => Number(grid.vp.childNodes[1]!.getAttribute('aria-rowindex')) - 2;
  if (p.start > 0) {
    for (const d of [0, 1, -1, 2, -2, 3, -3]) { grid.scrollToRow(p.start + 6 + d); if (firstShown() === p.start) break; } // proxy mode rounds
    assert.equal(firstShown(), p.start, 'the window can be placed where the board frame shows it');
  }
  grid.setRows({ start: p.start, rows: p.rows });
  for (const i of p.selected) grid.vp.childNodes[1 + i - p.start]!.childNodes[0]!.fire('click', { ctrlKey: true } as never);
  grid.scrollToRow(p.start + 6); // a click moves the focus; put the window back
  if (p.start > 0) for (const d of [0, 1, -1, 2, -2, 3, -3]) { grid.scrollToRow(p.start + 6 + d); if (firstShown() === p.start) break; }
  grid.setStatus(p.status);
  return { grid, p, asked };
}

function same(grid: Grid<FakeNode>, frame: Frame): void {
  assert.deepEqual(canonF(grid.root), canonB(kid(frame.root, 'as-grid')!));
  assert.deepEqual(canonF(grid.count), canonB(kid(frame.root, 'as-count')!));
  assert.equal(grid.root.getAttribute('style'), kid(frame.root, 'as-grid')!.attrs.style, 'the track variables of the board');
}

// ---- S06 ------------------------------------------------------------------------------------------------------------------------
const list = loadBoard('list');
const large = loadBoard('large');

test('S06 frame 1 (wide, sorted by Value then Owner, three rows selected): the grid and the count are the board markup', () => {
  const f = framesOf(list, 'S06')[0]!;
  const { grid, p } = show(f, false);
  assert.deepEqual(p.sort.map((k) => `${k.col}:${k.dir}`), ['value:desc', 'owner:asc']);
  assert.equal(p.selected.length, 3);
  same(grid, f);
});

test('S06 frame 2 (optional columns, compact density, stale prices)', () => {
  const f = framesOf(list, 'S06')[1]!;
  const { grid, p } = show(f, true);
  assert.deepEqual(p.cols, ['name', 'quantity', 'price', 'value', 'group', 'system', 'flag', 'copy', 'itemId']);
  same(grid, f);
});

test('S06 frame 3 (narrow): the same markup; the narrow layout is CSS', () => {
  const f = framesOf(list, 'S06')[2]!;
  const { grid } = show(f, false);
  same(grid, f);
});

test('S06: the texts of the strings table are the board texts', () => {
  const heads = textsOf(findAll(framesOf(list, 'S06')[1]!.root, 'as-head')[0]!);
  for (const id of ['name', 'quantity', 'price', 'value', 'group', 'system', 'flag', 'copy', 'itemId'] as const) assert.ok(heads.includes(S06.columns[id]), id);
  const f0 = textsOf(findAll(framesOf(list, 'S06')[0]!.root, 'as-head')[0]!);
  for (const id of ['name', 'quantity', 'value', 'place', 'container', 'owner', 'volume'] as const) assert.ok(f0.includes(S06.columns[id]), id);
  assert.equal(textsOf(kid(framesOf(list, 'S06')[0]!.root, 'as-count')!).join(' '), `1,284 ${S06.countItems('1,284').trim()}${S06.countSelected('3')}`);
  assert.equal(textsOf(kid(framesOf(list, 'S07')[0]!.root, 'as-count')!).join(' '), `4 ${S06.countOf('1,284').trim()}`);
  const sr = textsOf(findAll(framesOf(list, 'S06')[0]!.root, 'as-sr')[0]!)[0];
  assert.equal(sr, S06.sortKey(2, 'asc'));
  assert.equal(S06.sorted('Owner', 'asc'), 'Sorted by Owner, lowest first');
  const marks = findAll(framesOf(list, 'S06')[1]!.root, 'as-pm').map((n) => rawText(n));
  assert.ok(marks.includes(S06.marks.stale) && marks.includes(S06.marks.custom));
  assert.ok(findAll(framesOf(list, 'S06')[0]!.root, 'as-pm').map((n) => rawText(n)).includes(S06.marks.est));
});

// ---- S14 ------------------------------------------------------------------------------------------------------------------------
test('S14 frame 1 (first screen): count "Loading items… n of m" and aria-busy', () => {
  const f = framesOf(large, 'S14')[0]!;
  const { grid, p } = show(f, false);
  assert.equal(p.status.kind, 'loading');
  assert.equal(grid.root.getAttribute('aria-busy'), 'true');
  assert.equal(grid.count.textContent, S14.count('214,906', '612,480'));
  same(grid, f);
});

test('S14 frame 2 (scrolled while loading, 612 k rows in proxy mode): the window the board draws, same markup', () => {
  const f = framesOf(large, 'S14')[1]!;
  const { grid, p } = show(f, false);
  assert.ok(p.start > 0);
  same(grid, f);
});

test('S14 frame 3 (narrow)', () => {
  const f = framesOf(large, 'S14')[2]!;
  same(show(f, false).grid, f);
});

// ---- S15 ------------------------------------------------------------------------------------------------------------------------
test('S15 frame 1 (Filtering…): the rows stay, aria-busy, count text', () => {
  const f = framesOf(large, 'S15')[0]!;
  const { grid } = show(f, false);
  assert.equal(grid.count.textContent, S15.filtering);
  assert.equal(grid.root.getAttribute('aria-busy'), 'true');
  same(grid, f);
});

test('S15 frame 2 (Sorting…, compact)', () => {
  const f = framesOf(large, 'S15')[1]!;
  const { grid } = show(f, true);
  assert.equal(grid.count.textContent, S15.sorting);
  same(grid, f);
});

test('S15 frame 3 (narrow, Filtering…)', () => {
  const f = framesOf(large, 'S15')[2]!;
  same(show(f, false).grid, f);
});

test('S15: ready again removes aria-busy and shows the count', () => {
  const f = framesOf(large, 'S15')[0]!;
  const { grid } = show(f, false);
  grid.setStatus({ kind: 'ready' });
  assert.equal(grid.root.hasAttribute('aria-busy'), false);
  assert.equal(grid.count.textContent, '612,480 items');
});

// ---- S16 ------------------------------------------------------------------------------------------------------------------------
test('S16 frames (wide and narrow): .as-empty with title, text, two buttons; no icon', () => {
  for (const f of framesOf(large, 'S16')) {
    const { doc } = makeDom();
    const v = createTooMany(doc, { count: 2_184_300, cap: 2_000_000 });
    assert.deepEqual(canonF(v.root), canonB(kid(f.root, 'as-empty')!));
    assert.equal(textsOf(v.root).join(' | '), [S16.title, S16.body('2,184,300', '2,000,000'), S16.choose, S16.tree].join(' | '));
  }
});

test('S16: the buttons call back', () => {
  const { doc } = makeDom();
  const hits: string[] = [];
  const v = createTooMany(doc, { count: 3_000_000, cap: 2_000_000, onChoose: () => hits.push('choose'), onTree: () => hits.push('tree') });
  v.chooseBtn.click(); v.treeBtn.click();
  assert.deepEqual(hits, ['choose', 'tree']);
});

// ---- S07: the search box of the bar -----------------------------------------------------------------------------------------------
// The shell builds `.as-search` (icon, input); view/search.ts adds the clear button and the typed text. Compared: the box subtree and the polite region.
async function searchBox(frame: Frame, text: string, enterMode: boolean) {
  const { doc } = makeDom();
  const clock = new FakeClock(0);
  const sh = createShell(doc, { clock });
  const search = createSearch(doc, { box: sh.searchBox, input: sh.searchInput }, { client: { search: () => {} }, announcer: sh.announcer, timers: clock, enterMode });
  if (text !== '') search.setText(text);
  search.setCount(4, 1284);
  await clock.advance(FILTER_DEBOUNCE_MS);
  return { sh, search, box: kid(frame.root, 'as-search')! };
}

test('S07 frame 1 (wide, "hauler" typed): the box has the clear button, the value and the count announcement', async () => {
  const f = framesOf(list, 'S07')[0]!;
  const { sh, box } = await searchBox(f, 'hauler', false);
  assert.deepEqual(canonF(sh.searchBox), canonB(box));
  assert.equal(sh.searchInput.value, 'hauler');
  assert.equal(sh.announcer.region.textContent.trim(), rawText(kid(f.root, 'as-sr')!).trim());
  assert.equal(sh.announcer.region.textContent.trim(), '4 of 1,284 items');
});

test('S07 frame 2 (searchOnEnter on, empty box): the Enter placeholder, no clear button', async () => {
  const f = framesOf(list, 'S07')[1]!;
  const { sh, box } = await searchBox(f, '', true);
  assert.deepEqual(canonF(sh.searchBox), canonB(box));
  assert.equal(sh.searchInput.getAttribute('placeholder'), S07.placeholderEnter);
});

test('S07 frame 3 (narrow, box opened from the Search button): the same box markup', async () => {
  const f = framesOf(list, 'S07')[2]!;
  const { sh, box } = await searchBox(f, 'hauler', false);
  assert.deepEqual(canonF(sh.searchBox), canonB(box));
});

test('S07: the strings are the board texts', () => {
  const f = framesOf(list, 'S07')[0]!;
  const input = findAll(f.root, 'as-search')[0]!.kids.find((k) => k.tag === 'input')!;
  assert.equal(input.attrs.placeholder, T.SHELL.searchPlaceholder);
  assert.equal(findAll(f.root, 'as-ib').find((b) => b.attrs['aria-label'] === 'Clear search')!.attrs['aria-label'], S07.clear);
  assert.equal(S07.announce('4', '1,284'), rawText(kid(f.root, 'as-sr')!).trim());
});

// ---- S10: no match ------------------------------------------------------------------------------------------------------------------
test('S10 frames: .as-empty with funnel or magnifier, title, body lines and the buttons that undo the cause', () => {
  const frames = framesOf(list, 'S10');
  assert.equal(frames.length, 3);
  const cases = [{ filters: 2, search: false }, { filters: 0, search: true }, { filters: 2, search: true }];
  frames.forEach((f, i) => {
    const { doc } = makeDom();
    const v = createNoMatch(doc, cases[i]!);
    assert.deepEqual(canonF(v.root), canonB(kid(f.root, 'as-empty')!), `frame ${i + 1}`);
  });
});

test('S10: texts, 1 filter plural, the buttons call back and the first button takes the focus', () => {
  const f = framesOf(list, 'S10')[2]!;
  assert.equal(textsOf(kid(f.root, 'as-empty')!).join(' | '), [S10.title, S10.filters(2, '2'), S10.search, S10.clearFilters, S10.clearSearch].join(' | '));
  const { doc } = makeDom();
  const hits: string[] = [];
  const v = createNoMatch(doc, { filters: 1, search: true, onClearFilters: () => hits.push('filters'), onClearSearch: () => hits.push('search') });
  assert.equal(textsOf(v.root)[1], '1 filter is on.');
  v.focus();
  assert.equal(doc.activeElement, v.clearFiltersBtn);
  v.clearFiltersBtn!.click(); v.clearSearchBtn!.click();
  assert.deepEqual(hits, ['filters', 'search']);
  const one = createNoMatch(doc, { filters: 0, search: true });
  assert.equal(one.clearFiltersBtn, null);
  one.focus();
  assert.equal(doc.activeElement, one.clearSearchBtn);
});

// ---- S12: the details panel -----------------------------------------------------------------------------------------------------------
// Each frame is read back into a `detail` reply (cells, tooltip, price state, times) and the panel built from it is compared with the frame's `aside`: tag, classes,
// every attribute (tabindex aside), every text. No exception list. The board's "now" is 3 Nov 2026 15:00 (the custom price was set the day before).
const NOW = Date.UTC(2026, 10, 3, 15, 0);
function atTime(s: string): number {
  const m = /^(\d+) Nov (\d\d):(\d\d)$/.exec(s), h = /^(\d\d):(\d\d)$/.exec(s);
  if (m) return Date.UTC(2026, 10, Number(m[1]), Number(m[2]), Number(m[3]));
  if (h) return Date.UTC(2026, 10, 3, Number(h[1]), Number(h[2]));
  throw new Error(`board time ${s}`);
}
const dd = (dl: BNode, label: string): BNode => dl.kids[dl.kids.findIndex((k) => k.tag === 'dt' && rawText(k) === label) + 1]!;

function readDetail(frame: Frame): { fields: DetailData; env: DetailsEnv } {
  const a = kid(frame.root, 'as-detail')!;
  const dl = kid(a, 'as-dl')!;
  const f = S12.fields;
  const heading = rawText(findAll(a, 'as-detail-h')[0]!.kids.find((k) => k.tag === 'h2')!);
  const priceDd = dd(dl, f.price), valueDd = dd(dl, f.value);
  const vNode = kid(valueDd, 'as-v')!;
  const ps = vNode.attrs['data-ps']!;
  const state = STATE[ps] ?? ps;
  const priceText = priceDd.kids.filter((k) => k.tag === '#text').map((k) => k.text).join('');
  const reason = rawText(priceDd.kids.find((k) => k.tag === 'small') ?? { tag: 'x', attrs: {}, kids: [] });
  const volume = rawText(dd(dl, f.volume));
  const [eachText, totalText] = volume.includes(' each, ') ? volume.split(' each, ') : ['', volume];
  const typeText = rawText(dd(dl, f.type));
  const synced = /^Data from (.*)$/.exec(rawText(dd(dl, f.synced)))![1]!;
  const age = /fetched (\d+) (min|h) ago/.exec(reason);
  const custom = /^Your price, set (.*)$/.exec(reason);
  const price = state === 'missing' ? '–' : state === 'pending' ? '' : priceText.split(' ISK each')[0]!;
  const fields: DetailData = {
    row: 0, itemId: num(rawText(dd(dl, f.itemId))), typeId: 7, variant: 'icon', state, quantity: num(rawText(dd(dl, f.quantity))), single: rawText(dd(dl, f.single)) === 'Yes', copy: rawText(dd(dl, f.copy)) === 'Yes',
    cells: {
      name: heading, quantity: rawText(dd(dl, f.quantity)), price, value: (vNode.kids.find((k) => k.tag === '#text')?.text ?? '').replace(/ ISK$/, ''), volume: totalText,
      group: rawText(dd(dl, f.group)), category: rawText(dd(dl, f.category)), owner: rawText(dd(dl, f.owner)), place: rawText(dd(dl, f.place)), container: rawText(dd(dl, f.container)),
      flag: rawText(dd(dl, f.flag)), single: '', copy: rawText(dd(dl, f.copy)), itemId: rawText(dd(dl, f.itemId)),
    },
    labels: {}, titles: { value: valueDd.kids[0]!.tag === 'span' && valueDd.kids[0]!.attrs.title !== undefined ? valueDd.kids[0]!.attrs.title : null },
    customName: heading === typeText ? null : heading.slice(typeText.length + 2, -1),
    owner: { holder: 0, ownerId: 1, name: rawText(dd(dl, f.owner)), dataAsOf: atTime(synced) }, attention: false, place: null,
    unitVolume: eachText === '' ? null : Number(eachText.replace(/[^\d.]/g, '')),
  };
  const env: DetailsEnv = {
    time: () => ({ basis: 'local', now: NOW, timeZone: 'UTC' }),
    priceFetchedAt: () => (age ? NOW - Number(age[1]) * (age[2] === 'h' ? 3_600_000 : 60_000) : NOW - 12 * 60_000),
    customSetAt: () => (custom ? atTime(custom[1]!) : null),
  };
  return { fields, env };
}

async function panelFor(frame: Frame, narrow: boolean) {
  const { fields, env } = readDetail(frame);
  const { doc } = makeDom();
  const body = doc.createElement('div');
  const details = createDetails(doc, { body, client: { detail: async () => fields, find: async () => fields }, env, narrow });
  await details.open(0);
  return { aside: body.childNodes[0]!, doc };
}

test('S12 frame 1 (wide, Isogen, fresh price): the panel is the board markup, Close details has the focus', async () => {
  const f = framesOf(list, 'S12')[0]!;
  const { aside, doc } = await panelFor(f, false);
  assert.deepEqual(canonF(aside), canonB(kid(f.root, 'as-detail')!));
  assert.equal(doc.activeElement, aside.childNodes[0]!.childNodes[2]);
});

test('S12 frames 2-7 (named ship stale, estimated adjusted, estimated copy, missing, custom, pending): the panel is the board markup', async () => {
  const frames = framesOf(list, 'S12');
  assert.equal(frames.length, 8);
  const want = ['Stale', 'Estimated', 'Estimated', 'Missing', 'Custom', 'Pending'];
  for (let i = 1; i <= 6; i++) {
    const f = frames[i]!;
    const { aside } = await panelFor(f, false);
    assert.deepEqual(canonF(aside), canonB(kid(f.root, 'as-detail')!), f.caption);
    assert.ok(textsOf(kid(f.root, 'as-detail')!).join(' ').includes(want[i - 1]!), f.caption);
  }
});

test('S12 frame 8 (narrow sheet, focus on Back): the same markup, Back has the focus', async () => {
  const f = framesOf(list, 'S12')[7]!;
  const { aside, doc } = await panelFor(f, true);
  assert.deepEqual(canonF(aside), canonB(kid(f.root, 'as-detail')!));
  assert.equal(doc.activeElement, aside.childNodes[0]!.childNodes[0]);
});

test('S12: the strings table is the board text', () => {
  const frames = framesOf(list, 'S12');
  const f = kid(frames[0]!.root, 'as-detail')!;
  const dl = kid(f, 'as-dl')!;
  assert.deepEqual(dl.kids.filter((k) => k.tag === 'dt').map(rawText), Object.values(S12.fields));
  assert.deepEqual(kid(f, 'as-actions')!.kids.map(rawText), Object.values(S12.actions));
  assert.equal(rawText(findAll(f, 'as-back')[0]!), S12.back);
  assert.equal(findAll(f, 'as-detail-x')[0]!.attrs['aria-label'], S12.close);
  const dls = frames.map((fr) => rawText(kid(kid(fr.root, 'as-detail')!, 'as-dl')!));
  for (const s of [S12.reasonAdjusted, S12.reasonCopy, S12.reasonMissing, S12.reasonPending, S12.reasonAverage('12 min'), S12.reasonAverage('7 h'), S12.reasonCustom('2 Nov 14:20')]) {
    assert.ok(dls.some((t) => t.includes(s)), s);
  }
  for (const s of Object.values(S12.state)) assert.ok(dls.some((t) => t.includes(` · ${s}`)), s);
  assert.ok(dls.some((t) => t.includes(S12.volume('0.01 m³', '924 m³'))));
  assert.ok(dls.some((t) => t.includes(S12.syncedFrom('2 Nov 09:12'))));
  assert.equal(S12.priceEach('45'), '45 ISK each');
  assert.equal(S12.isk('4.2 M'), '4.2 M ISK');
});

// ---- S13: the column chooser ----------------------------------------------------------------------------------------------------------
// The frame's rows give the prefs (order, unchecked rows hidden) and the dialog built from them is compared with the frame's `.as-scrim`. One exception, in
// divergence.md: the narrow frame names the dialog with `aria-label="Columns"` and has no title id, the wide frame uses `aria-labelledby`; the port uses the wide form for
// both (a title that labels the dialog is announced the same way), so the dialog's two name attributes and the title id are left out of the narrow comparison.
function readColumns(frame: Frame): ColumnPrefs {
  const rs = findAll(frame.root, 'as-colrow');
  const order = rs.map((r) => LABEL_TO_ID.get(r.attrs['aria-label']!)!);
  const hidden = rs.filter((r) => !('checked' in findAll(r, 'as-check')[0]!.kids[0]!.attrs)).map((r) => LABEL_TO_ID.get(r.attrs['aria-label']!)!);
  return { v: 1, order, hidden };
}
function columnsDialog(frame: Frame) {
  const { doc } = makeDom();
  const host = doc.createElement('div');
  const sr = doc.createElement('div');
  host.appendChild(sr);
  return openColumns(doc, { host, before: sr, prefs: readColumns(frame), onChange: () => {} });
}
function unname(c: Canon): Canon {
  const dlg = c.cls.includes('as-dlg'), h2 = c.tag === 'h2';
  return {
    ...c, attrs: c.attrs.filter(([k]) => !(dlg && (k === 'aria-label' || k === 'aria-labelledby')) && !(h2 && k === 'id')),
    kids: c.kids.map((k) => (typeof k === 'string' ? k : unname(k))),
  };
}

test('S13 frame 1 (wide, Price and Group on, Price moved up): the dialog is the board markup', () => {
  const f = framesOf(list, 'S13')[0]!;
  assert.deepEqual(visibleColumns(readColumns(f)), ['name', 'quantity', 'price', 'value', 'place', 'container', 'owner', 'volume', 'group']);
  assert.deepEqual(canonF(columnsDialog(f).root), canonB(kid(f.root, 'as-scrim')!));
});

test('S13 frame 2 (narrow): the same rows and buttons; only the dialog\'s name attributes differ (divergence.md)', () => {
  const f = framesOf(list, 'S13')[1]!;
  const board = kid(f.root, 'as-scrim')!;
  assert.equal(findAll(board, 'as-dlg')[0]!.attrs['aria-label'], 'Columns');
  assert.deepEqual(unname(canonF(columnsDialog(f).root)), unname(canonB(board)));
});

test('S13: the strings table is the board text', () => {
  const f = framesOf(list, 'S13')[0]!;
  assert.equal(rawText(findAll(f.root, 'as-dlg-h')[0]!), S13.title);
  assert.deepEqual(findAll(findAll(f.root, 'as-dlg-f')[0]!, 'as-btn').map(rawText), [S13.reset, S13.done]);
  const ib = findAll(f.root, 'as-colrow')[1]!.kids.filter((k) => k.tag === 'button');
  assert.deepEqual(ib.map((b) => b.attrs['aria-label']), [S13.moveUp, S13.moveDown]);
  assert.deepEqual(ib.map((b) => b.attrs.title), [S13.moveUp, S13.moveDown]);
  assert.deepEqual(readColumns(f).order, Object.keys(COLUMNS), 'the board lists the sixteen columns in the grid\'s order');
});
