// The Orders (S30) and Jobs (S31) tabs on the fake DOM against the frames of board-business: 1.1, 1.2 (S30), 2.1, 2.2, 2.3 (S31) and 7.1 (the
// UTC basis). Each view is fed with the rows read back from the frame (item, kind, price, owner, status ...), then its tree is compared with the frame's `.as-main`:
// tag, classes (board-only `bd-*` dropped), ids, roles and aria-* with their values, nesting, the texts of every cell that is not a time, and the cell titles.
// Then the keyboard (arrows, Home, End, PgDn, Ctrl+Home, Ctrl+End, the sort header, Space, Shift+Arrow, Ctrl+A, Ctrl+C), the virtual window, and the page on the store.
//
// Board facts the comparison has to allow for:
//  - Frames 1.1 and 2.x draw their times as plain text; 7.1 draws a `<time>`. The view always draws `<time>`; for the local-basis frames the shape of the
//    view is compared with its `<time>` elements taken out. The texts of time cells are not compared there either: the board's own local texts disagree with its UTC
//    frame (`2 Nov 18:42` on the day of the status line). Time formatting has its own tests below, and 7.1 compares the time cells' datetime and title.
//  - Frame 7.1 draws a tooltip by hand (`aria-describedby` on the focused `<time>` and a `.bd-tip` outside the panel). The view uses the native `title`, so that one
//    attribute is taken off the board shape.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, frameByCaption, findAll, textsOf, shapeOfBoard, shapeOfFake, diffShapes, classSet, type BNode, type Frame, type Shape, type ShapeOpts } from './helpers/boards.js';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { createOrdersView, type OrdersFilter, type OrderLine, type OrdersModel, type OrdersView } from '../src/view/orders.js';
import { createJobsView, endsOf, type JobLine, type JobsModel, type JobsView } from '../src/view/jobs.js';
import { createTable, type TCell, type TCol } from '../src/view/table.js';
import { activityName } from '../src/logic/activities.js';
import { fmtIn, fmtTime, fmtIsk, fmtIskFull, type TimeOpts } from '../src/logic/format.js';
import { S06, S30, S31 } from '../src/strings.js';
import { balanceLines, contractLines, createBusinessPage, jobLines, journalLines, orderLines, ordersFoot, ownerStates, txnLines } from '../src/pages/business-page.js';
import type { CopyLine } from '../src/pages/export.js';
import { fakeHost } from './fakes/host.js';
import { openStore } from '../src/store/store.js';
import { EventBus } from '../src/sync/events.js';
import { seedWorth, worthFixture, CHAR_A, CHAR_B, T0, JITA } from './fixtures/worth.js';

const board = loadBoard('business');
const frame = (cap: string): Frame => frameByCaption(board, cap);
const mainOf = (f: Frame): BNode => findAll(f.root, 'as-main')[0]!;
const rawText = (n: BNode): string => (n.tag === '#text' ? n.text ?? '' : n.kids.map(rawText).join(''));
const num = (s: string): number => Number(s.replace(/[^\d.]/g, ''));
const HOUR = 3_600_000;

const NOW = Date.parse('2026-11-02T13:20:00Z');
const ZONE = 'Europe/Warsaw';
const LOCAL: TimeOpts = { basis: 'local', now: NOW, timeZone: ZONE };
const UTC: TimeOpts = { basis: 'utc', now: NOW, timeZone: ZONE };
/** The owner whose data is from 09:12 local (the attention mark of 1.1 and 2.x). */
const SINCE = Date.parse('2026-11-02T08:12:00Z');

// ---- the board frame as a model ---------------------------------------------------------------------------------------------------
const rowsOfGrid = (m: BNode): BNode[] => findAll(m, 'as-row').filter((r) => !(r.attrs.class ?? '').split(/\s+/).includes('as-head'));
const cellsOf = (r: BNode): BNode[] => r.kids.filter((k) => (k.attrs.class ?? '').split(/\s+/).includes('as-cell'));
/** The cell's own text without the hidden screen-reader span (the owner cell). */
const ownText = (c: BNode): string => c.kids.filter((k) => k.tag === '#text').map((k) => k.text ?? '').join('').trim();
const attn = (c: BNode): boolean => findAll(c, 'as-attn').length > 0;
const dash = (s: string): boolean => s.trim() === S06.cell.none;

/** Issue times of the rows of 7.1 (their `<time datetime>`), in row order. 1.1 draws the same rows as plain text. */
const issuedOf71 = (): number[] => rowsOfGrid(mainOf(frame('7.1 · S30-S33'))).map((r) => Date.parse(findAll(r, 'as-cell')[7]!.kids.find((k) => k.tag === 'time')!.attrs.datetime!));

function ordersOf(f: Frame): { rows: OrderLine[]; notGranted: number; foot: { sell: number; escrow: number } | null } {
  const m = mainOf(f);
  const issued = issuedOf71();
  const rows = rowsOfGrid(m).map((r, i): OrderLine => {
    const c = cellsOf(r);
    const buy = rawText(c[1]!) === S30.kind.buy;
    return {
      id: i + 1, item: rawText(c[0]!), buy, price: num(c[2]!.attrs.title!), remain: num(rawText(c[3]!)), total: num(rawText(c[4]!)), place: rawText(c[5]!), region: dash(rawText(c[6]!)) ? null : rawText(c[6]!),
      issuedAt: issued[i]!, expiresAt: issued[i]! + 90 * 24 * HOUR, owner: ownText(c[9]!), state: 'open', ownerSince: attn(c[9]!) ? SINCE : null, escrow: buy ? num(c[10]!.attrs.title!) : null,
    };
  });
  const banner = findAll(m, 'as-banner')[0];
  const foot = findAll(m, 'as-foot')[0];
  const amounts = foot ? foot.kids[0]!.kids.filter((k) => k.tag === 'span').map((s) => num(s.attrs.title!)) : [];
  return { rows, notGranted: banner ? num(rawText(banner)) : 0, foot: foot ? { sell: amounts[0]!, escrow: amounts[1]! } : null };
}
const STATUS = new Set(['active', 'ready', 'paused', 'delivered', 'cancelled', 'reverted']);
function jobsOf(f: Frame): JobLine[] {
  return rowsOfGrid(mainOf(f)).map((r, i): JobLine => {
    const c = cellsOf(r);
    const status = rawText(c[5]!).trim().toLowerCase();
    assert.ok(STATUS.has(status), status);
    // the board lists the rows by Ends; the times are made up in that order (a paused job has none and comes last)
    const at = status === 'active' ? NOW + (i + 1) * HOUR : NOW - 6 * HOUR + i * HOUR; // an active job ends later (one past its end reads Ready)
    return {
      id: i + 1, activity: rawText(c[0]!), blueprint: rawText(c[1]!), product: rawText(c[2]!), runs: num(rawText(c[3]!)), place: rawText(c[4]!), status,
      endAt: status === 'paused' ? null : at, completedAt: null, owner: ownText(c[7]!), ownerSince: attn(c[7]!) ? SINCE : null,
    };
  });
}

// ---- rendering ----------------------------------------------------------------------------------------------------------------------
/** The shell's panel: `.as-main` with its tabpanel role and name (the shell draws it; the view fills it). */
function panel(label: string): { doc: ReturnType<typeof makeDom>['doc']; main: FakeNode } {
  const { doc } = makeDom();
  const main = doc.createElement('div');
  main.setAttribute('class', 'as-main'); main.setAttribute('role', 'tabpanel'); main.setAttribute('aria-label', label);
  return { doc, main };
}
function renderOrders(m: OrdersModel, filter: OrdersFilter = 'all'): { view: OrdersView; main: FakeNode; doc: ReturnType<typeof makeDom>['doc'] } {
  const { doc, main } = panel('Orders');
  const view = createOrdersView(doc, main);
  view.setFilter(filter);
  view.render(m);
  return { view, main, doc };
}
function renderJobs(m: JobsModel, finished: boolean): { view: JobsView; main: FakeNode } {
  const { doc, main } = panel('Jobs');
  const view = createJobsView(doc, main);
  view.setShowFinished(finished);
  view.render(m);
  return { view, main };
}
/** The shape without `<time>` elements (the local-basis frames draw plain text) and without the attributes the board draws by hand. */
const without = (s: Shape, tag: string, attr: string): Shape => ({ ...s, attrs: s.attrs.filter((a) => !a.startsWith(`${attr}=`)), kids: s.kids.filter((k) => k.tag !== tag).map((k) => without(k, tag, attr)) });
const boardShape = (m: BNode, o: ShapeOpts = {}): Shape => without(shapeOfBoard(m, o), 'time-never', 'aria-describedby');
/** The first-milestone frames (1.1, 1.2, 7.1) predate the Closed radio: the view's fourth radio is taken off their comparison (frame 1.3 has it). */
const noClosed = (s: Shape): Shape => ({ ...s, kids: (s.cls.includes('as-seg') && s.kids.length === 4 ? s.kids.slice(0, 3) : s.kids).map(noClosed) });
/** Compares `as-hs` too: only the Contracts board draws the sideways scroll (helpers/boards.ts drops the class otherwise). */
const HS: ShapeOpts = { dropClasses: /^bd-/ };
const fakeShapeNoTime = (m: FakeNode, o: ShapeOpts = {}): Shape => without(shapeOfFake(m, o), 'time', 'aria-describedby');

/** Texts and titles of the cells of every row, a cell per entry; the time columns are left out (see the header). */
const cellTextsB = (m: BNode, skip: ReadonlySet<number>): string[][] => rowsOfGrid(m).map((r) => cellsOf(r).map((c, i) => (skip.has(i) ? '' : `${textsOf(c).join('|')}@${c.attrs.title ?? ''}`)));
const cellTextsF = (m: FakeNode, skip: ReadonlySet<number>): string[][] => byClass(m, 'as-row').filter((r) => r.getAttribute('class') === 'as-row')
  .map((r) => byClass(r, 'as-cell').map((c, i) => (skip.has(i) ? '' : `${textsOf(c).join('|')}@${/^(in |Expired$)/.test(textsOf(c).join('')) ? '' : c.getAttribute('title') ?? ''}`)));
// ^ a relative cell (`in 3 h`, `Expired`) carries the instant in both bases as its title; the board has none (divergence.md), so it is not compared.

const sortedRows = (rows: string[][]): string[][] => [...rows].sort((a, b) => a.join('\u0001').localeCompare(b.join('\u0001')));
const modelFor = (rows: OrderLine[], o: Partial<OrdersModel> = {}): OrdersModel => ({ rows, notGranted: 0, foot: null, time: LOCAL, ...o });

// ---- the board has the frames the tests rely on ---------------------------------------------------------------------------------------
test('the board has the frames the tests rely on', () => {
  for (const cap of ['1.1 · S30', '1.2 · S30', '2.1 · S31', '2.2 · S31', '2.3 · S31', '7.1 · S30-S33']) assert.ok(frame(cap), cap);
  assert.equal(ordersOf(frame('1.1 · S30')).rows.length, 9);
  assert.equal(jobsOf(frame('2.1 · S31')).length, 6);
  assert.equal(jobsOf(frame('2.2 · S31')).length, 10);
});

// ---- S30 ----------------------------------------------------------------------------------------------------------------------
test('S30 frame 1.1: classes, ids, roles, aria names and texts equal the board (All open, 2 characters not granted, footer)', () => {
  const f = frame('1.1 · S30'), data = ordersOf(f);
  const r = renderOrders(modelFor(data.rows, { notGranted: data.notGranted, foot: data.foot && { sell: data.foot.sell, escrow: data.foot.escrow } }));
  assert.deepEqual(diffShapes(boardShape(mainOf(f)), noClosed(fakeShapeNoTime(r.main))), []);
  const skip = new Set([7, 8]); // Issued and Expires are times
  // the board lists its rows by hand, not by Issued: compare as sets of rows
  assert.deepEqual(sortedRows(cellTextsF(r.main, skip)), sortedRows(cellTextsB(mainOf(f), skip)));
  assert.deepEqual(textsOf(findAll(mainOf(f), 'as-foot')[0]!), textsOf(byClass(r.main, 'as-foot')[0]!));
  assert.deepEqual(textsOf(findAll(mainOf(f), 'as-banner')[0]!), textsOf(byClass(r.main, 'as-banner')[0]!));
  assert.deepEqual(textsOf(findAll(mainOf(f), 'as-viewbar')[0]!), textsOf(byClass(r.main, 'as-viewbar')[0]!).slice(0, 3));
  assert.equal(data.notGranted, 2);
});

test('S30 frame 1.2: no open orders is the empty text under the filter, with no banner and no footer', () => {
  const f = frame('1.2 · S30');
  const r = renderOrders(modelFor([]));
  assert.deepEqual(diffShapes(boardShape(mainOf(f)), noClosed(fakeShapeNoTime(r.main))), []);
  assert.deepEqual(textsOf(r.main).filter((t) => t !== S30.filters.closed), textsOf(mainOf(f) as unknown as FakeNode & BNode));
});

test('S30 frame 7.1: the UTC basis (Issued (UTC), a <time datetime title> per cell) equals the board', () => {
  const f = frame('7.1 · S30-S33'), data = ordersOf(f);
  assert.equal(rowsOfGrid(mainOf(f)).length, data.rows.length);
  const r = renderOrders(modelFor(data.rows, { notGranted: data.notGranted, foot: data.foot && { sell: data.foot.sell, escrow: data.foot.escrow }, time: UTC }));
  // the panel of the frame: the same tree as 1.1 but for the header and the time cells
  const want = without(shapeOfBoard(mainOf(f)), 'time-never', 'aria-describedby');
  assert.deepEqual(diffShapes(want, noClosed(without(shapeOfFake(r.main), 'time-never', 'aria-describedby'))), []);
  const head = byClass(r.main, 'as-head')[0]!;
  assert.deepEqual(textsOf(head), textsOf(findAll(mainOf(f), 'as-head')[0]! as unknown as FakeNode & BNode));
  // datetime and the UTC half of the title; the text and the local half are not compared (the board's own frame mixes `13:02` and `2 Nov 17:42` for the same day and
  // draws August in winter time), and the board orders its rows by hand
  const times = (n: FakeNode | BNode): string[] => ('tagName' in n ? byClass(n, 'as-cell').filter((c) => c.getAttribute('aria-colindex') === '8').flatMap((c) => c.childNodes.filter((k) => k.tagName === 'time')) : findAll(n, 'as-cell').filter((c) => c.attrs['aria-colindex'] === '8').flatMap((c) => c.kids.filter((k) => k.tag === 'time')))
    .map((t: any) => ('tagName' in t ? `${t.getAttribute('datetime')}|${t.getAttribute('title').split(' · ')[0]}` : `${t.attrs.datetime}|${t.attrs.title.split(' · ')[0]}`)).sort();
  assert.deepEqual(times(r.main), times(mainOf(f)));
  assert.equal(times(r.main).length, 9);
});

test('S30: the class set of the view is the class set of the board frame', () => {
  const f = frame('1.1 · S30'), data = ordersOf(f);
  const r = renderOrders(modelFor(data.rows, { notGranted: 2, foot: { sell: 1, escrow: 2 } }));
  assert.deepEqual(classSet(shapeOfFake(r.main)), classSet(shapeOfBoard(mainOf(f), { dropClasses: /^(bd-.*)$/ })).filter((c) => c !== 'as-attn' || true));
});

test('S30: the filter shows open sell, open buy or all open; the footer stays; the radio group keeps one tab stop', () => {
  const data = ordersOf(frame('1.1 · S30'));
  const r = renderOrders(modelFor(data.rows, { foot: { sell: 5, escrow: 6 } }), 'sell');
  const count = (): number => byClass(r.main, 'as-row').filter((x) => x.getAttribute('class') === 'as-row').length;
  const sells = data.rows.filter((x) => !x.buy).length;
  assert.equal(count(), sells);
  r.view.setFilter('buy');
  assert.equal(count(), data.rows.length - sells);
  r.view.setFilter('all');
  assert.equal(count(), data.rows.length);
  assert.equal(byClass(r.main, 'as-foot').length, 1);
  const radios = byClass(r.main, 'as-seg')[0]!.childNodes;
  assert.deepEqual(radios.map((b) => b.getAttribute('aria-checked')), ['false', 'false', 'true', 'false']);
  assert.deepEqual(radios.map((b) => b.getAttribute('tabindex')), ['-1', '-1', '0', '-1']);
  // arrows move the choice and the focus
  r.doc.activeElement = radios[2]!;
  const ev = { key: 'ArrowLeft', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, target: radios[2]! };
  for (const f of byClass(r.main, 'as-seg')[0]!.listeners.get('keydown') ?? []) f(ev as never);
  assert.equal(r.view.filter(), 'buy');
  assert.equal(r.doc.activeElement, radios[1]);
});

test('S30: sorting by the header; later keys; a missing value goes last whichever the direction', () => {
  const rows: OrderLine[] = [
    { id: 1, item: 'B', buy: false, price: 5, remain: 1, total: 1, place: 'P', region: null, issuedAt: 100, expiresAt: null, owner: 'o', state: 'open', ownerSince: null, escrow: null },
    { id: 2, item: 'A', buy: true, price: 9, remain: 1, total: 1, place: 'P', region: 'R', issuedAt: null, expiresAt: null, owner: 'o', state: 'open', ownerSince: null, escrow: 7 },
    { id: 3, item: 'C', buy: false, price: 7, remain: 1, total: 1, place: 'P', region: 'Q', issuedAt: 300, expiresAt: null, owner: 'o', state: 'open', ownerSince: null, escrow: null },
  ];
  const r = renderOrders(modelFor(rows));
  const items = (): string[] => byClass(r.main, 'as-row').filter((x) => x.getAttribute('class') === 'as-row').map((x) => textsOf(x)[0]!);
  assert.deepEqual(items(), ['C', 'B', 'A'], 'Issued, newest first, the order without a time last');
  const hc = (label: string): FakeNode => byClass(r.main, 'as-hc').find((b) => b.textContent.startsWith(label))!;
  hc('Item').click();
  assert.deepEqual(items(), ['A', 'B', 'C']);
  assert.equal(hc('Item').parentNode!.getAttribute('aria-sort'), 'ascending');
  hc('Item').click();
  assert.deepEqual(items(), ['C', 'B', 'A']);
  assert.equal(hc('Item').parentNode!.getAttribute('aria-sort'), 'descending');
  hc('Region').click();
  assert.deepEqual(items(), ['C', 'A', 'B'], 'ascending, no region last');
  hc('Region').click();
  assert.deepEqual(items(), ['A', 'C', 'B'], 'descending, no region still last');
  assert.equal(byClass(r.main, 'as-cell').filter((c) => c.getAttribute('aria-sort') !== null).length, 1);
});

test('S30: times follow the basis; Expires is relative; a missing value is a dash; the attention mark carries its text', () => {
  const row: OrderLine = {
    id: 1, item: 'X', buy: true, price: 1500, remain: 2, total: 3, place: 'P', region: null, issuedAt: Date.parse('2026-11-02T13:02:00Z'), expiresAt: NOW - 1, owner: 'Dask', state: 'open', ownerSince: SINCE, escrow: null,
  };
  for (const [t, issued, since] of [[LOCAL, '14:02', 'Data from 09:12: needs re-authorising.'], [UTC, '13:02', 'Data from 08:12 UTC: needs re-authorising.']] as const) {
    const { main } = renderOrders(modelFor([row], { time: t }));
    const cells = byClass(main, 'as-cell').filter((c) => c.getAttribute('role') === 'gridcell');
    assert.equal(textsOf(cells[7]!)[0], issued);
    assert.equal(cells[7]!.childNodes[0]!.tagName, 'time');
    assert.equal(textsOf(cells[8]!)[0], S30.expired);
    assert.equal(textsOf(cells[6]!)[0], S06.cell.none);
    assert.equal(textsOf(cells[10]!)[0], S06.cell.none, 'a buy order without an escrow amount');
    assert.equal(cells[9]!.getAttribute('title'), since);
    assert.deepEqual(textsOf(cells[9]!), ['!', 'Dask', `, ${since.charAt(0).toLowerCase()}${since.slice(1)}`]);
    assert.equal(cells[2]!.getAttribute('title'), fmtIskFull(1500));
    assert.equal(textsOf(cells[2]!)[0], fmtIsk(1500));
  }
  assert.equal(fmtTime(Date.parse('2026-11-02T13:02:00Z'), UTC), '13:02');
  assert.equal(fmtIn(NOW + 4 * HOUR + 20 * 60_000, NOW), 'in 4 h 20 min');
});

// ---- S31 ----------------------------------------------------------------------------------------------------------------------
for (const [cap, finished, rows] of [['2.1 · S31', false, 6], ['2.2 · S31', true, 10], ['2.3 · S31', false, 0]] as const) {
  test(`S31 frame ${cap.slice(0, 3)}: classes, ids, roles, aria names and texts equal the board (${finished ? 'Show finished on' : 'default filter'}, ${rows} rows)`, () => {
    const f = frame(cap), data = jobsOf(f);
    assert.equal(data.length, rows);
    const r = renderJobs({ rows: data, time: LOCAL }, finished);
    assert.deepEqual(diffShapes(boardShape(mainOf(f)), fakeShapeNoTime(r.main)), []);
    const skip = new Set([6]); // Ends is a time
    assert.deepEqual(cellTextsF(r.main, skip), cellTextsB(mainOf(f), skip));
    assert.deepEqual(textsOf(findAll(mainOf(f), 'as-foot')[0]!), textsOf(byClass(r.main, 'as-foot')[0]!));
    assert.deepEqual(textsOf(findAll(mainOf(f), 'as-viewbar')[0]!), textsOf(byClass(r.main, 'as-viewbar')[0]!));
  });
}

test('S31: the default filter hides paused and finished jobs; Show finished shows all six statuses sorted by Ends, paused (no end) last', () => {
  const all = jobsOf(frame('2.2 · S31'));
  const r = renderJobs({ rows: [...all].reverse(), time: LOCAL }, false);
  const statuses = (): string[] => byClass(r.main, 'as-st').map((s) => s.textContent);
  assert.deepEqual(statuses(), ['Ready', 'Ready', 'Active', 'Active', 'Active', 'Active']);
  r.view.setShowFinished(true);
  assert.deepEqual(statuses(), ['Reverted', 'Cancelled', 'Delivered', 'Ready', 'Ready', 'Active', 'Active', 'Active', 'Active', 'Paused']);
  assert.equal(byClass(r.main, 'as-btn')[0]!.getAttribute('aria-pressed'), 'true');
  const hc = byClass(r.main, 'as-hc').find((b) => b.textContent.startsWith('Ends'))!;
  hc.click();
  assert.equal(statuses().at(-1), 'Paused', 'descending: the job without an end is still last');
  assert.equal(statuses()[0], 'Active');
});

test('S31: Ends by status (active relative, ready since, finished time, paused dash); times follow the basis', () => {
  const base: JobLine = { id: 1, activity: 'Manufacturing', blueprint: 'B', product: null, runs: null, place: 'P', status: 'active', endAt: NOW + 3 * HOUR + 12 * 60_000, completedAt: null, owner: 'o', ownerSince: null };
  const done = Date.parse('2026-10-27T10:15:00Z');
  const rows: JobLine[] = [
    base, { ...base, id: 2, status: 'ready', endAt: Date.parse('2026-11-02T21:10:00Z') }, { ...base, id: 3, status: 'delivered', endAt: done - HOUR, completedAt: done },
    { ...base, id: 4, status: 'paused', endAt: null }, { ...base, id: 5, status: 'mystery', endAt: null, completedAt: null },
  ];
  assert.equal(endsOf(rows[2]!), done);
  for (const [t, ready, fin] of [[LOCAL, 'ready since 22:10', '27 Oct 11:15'], [UTC, 'ready since 21:10 UTC', '27 Oct 10:15']] as const) {
    const r = renderJobs({ rows, time: t }, true);
    const ends = byClass(r.main, 'as-cell').filter((c) => c.getAttribute('aria-colindex') === '7' && c.getAttribute('role') === 'gridcell').map((c) => c.textContent);
    // sorted by Ends: delivered (27 Oct), active (in 3 h), ready (tonight), then the ones without an end
    assert.deepEqual(ends.slice(0, 3), [fin, 'in 3 h 12 min', ready]);
    assert.deepEqual(ends.slice(3), [S06.cell.none, S06.cell.none]);
    const head = byClass(r.main, 'as-head')[0]!;
    assert.equal(textsOf(head).includes('Ends'), true);
  }
  assert.equal(activityName(1), 'Manufacturing');
  assert.deepEqual([3, 4, 5, 7, 8, 9, 11].map(activityName), ['Researching Time Efficiency', 'Researching Material Efficiency', 'Copying', 'Reverse Engineering', 'Invention', 'Reactions', 'Reactions']);
  assert.equal(activityName(99), 'Activity 99');
});

// ---- the keyboard ----------------------------------------------------------------------------------------------------------------------
const COLS: TCol[] = [{ id: 'a', label: 'Alpha', track: '1fr', keep: true }, { id: 'b', label: 'Beta', num: true, track: '1fr' }, { id: 'c', label: 'Gamma', track: '1fr' }];
function tableRig(count: number) {
  const { doc } = makeDom();
  const log = { sort: [] as string[], copied: [] as string[], said: [] as string[] };
  const t = createTable(doc, {
    onSort: (c, add) => { log.sort.push(`${c}${add ? '+' : ''}`); },
    onCopy: (text) => { log.copied.push(text); },
    announce: (s) => { log.said.push(s); },
  }, { label: 'Test', columns: COLS });
  const vp = t.root.childNodes[0]!;
  vp.clientHeight = 30 + 28 * 10;
  t.setData(count, (i): TCell[] => [{ text: `a${i}` }, { text: String(i) }, { text: `c${i}` }]);
  const key = (k: string, mods: { ctrlKey?: boolean; shiftKey?: boolean } = {}): boolean => {
    const target = doc.activeElement ?? byClass(t.root, 'as-cell').find((c) => c.getAttribute('tabindex') === '0')!;
    const ev = { key: k, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...mods };
    return t.handleKey(ev as never);
  };
  const stop = (): { row: number; col: number } => {
    const c = byClass(t.root, 'as-cell').find((x) => x.getAttribute('tabindex') === '0')!;
    return { row: Number(c.parentNode!.getAttribute('aria-rowindex')), col: Number(c.getAttribute('aria-colindex')) };
  };
  return { doc, t, vp, log, key, stop, root: t.root };
}

test('keyboard: arrows, Home, End, Ctrl+Home, Ctrl+End, PgDn and PgUp move the one tab stop and the focus', () => {
  const r = tableRig(100);
  assert.deepEqual(r.stop(), { row: 2, col: 1 });
  r.key('ArrowDown'); r.key('ArrowDown'); r.key('ArrowRight');
  assert.deepEqual(r.stop(), { row: 4, col: 2 });
  assert.equal((r.doc.activeElement as FakeNode).getAttribute('aria-colindex'), '2');
  r.key('ArrowUp'); assert.deepEqual(r.stop(), { row: 3, col: 2 }); r.key('ArrowDown');
  r.key('End'); assert.deepEqual(r.stop(), { row: 4, col: 3 });
  r.key('ArrowRight'); assert.deepEqual(r.stop(), { row: 4, col: 3 }, 'no wrap');
  r.key('Home'); assert.deepEqual(r.stop(), { row: 4, col: 1 });
  r.key('End', { ctrlKey: true }); assert.deepEqual(r.stop(), { row: 101, col: 3 });
  r.key('Home', { ctrlKey: true }); assert.deepEqual(r.stop(), { row: 2, col: 1 });
  r.key('PageDown'); assert.equal(r.stop().row, 2 + 10, 'a page is the visible rows');
  r.key('PageUp'); assert.equal(r.stop().row, 2);
  assert.equal(byClass(r.root, 'as-cell').filter((c) => c.getAttribute('tabindex') === '0').length, 1);
  assert.equal(r.key('Enter'), false, 'read-only: Enter does nothing');
  assert.equal(r.key('F2'), false);
});

test('keyboard: ArrowUp from the first row reaches the sort buttons; arrows move, Enter and Space sort, Shift adds a key, ArrowDown returns', () => {
  const r = tableRig(20);
  r.key('ArrowRight');
  r.key('ArrowUp');
  const hc = byClass(r.root, 'as-hc');
  assert.equal(r.doc.activeElement, hc[1]);
  r.key('ArrowRight'); assert.equal(r.doc.activeElement, hc[2]);
  r.key('Home'); assert.equal(r.doc.activeElement, hc[0]);
  r.key('End'); assert.equal(r.doc.activeElement, hc[2]);
  r.key('Enter'); r.key(' '); r.key('Enter', { shiftKey: true });
  assert.deepEqual(r.log.sort, ['c', 'c', 'c+']);
  r.key('ArrowDown');
  assert.equal((r.doc.activeElement as FakeNode).getAttribute('role'), 'gridcell');
  assert.equal(r.stop().col, 3);
  // the sort marks follow setSort, and the sort is announced
  r.t.setSort([{ col: 'b', dir: 'desc' }, { col: 'a', dir: 'asc' }]);
  const th = byClass(r.root, 'as-head')[0]!.childNodes;
  assert.deepEqual(th.map((c) => c.getAttribute('aria-sort')), [null, 'descending', null]);
  assert.equal(th[0]!.getAttribute('class'), 'as-cell as-sort2');
  assert.deepEqual(r.log.said, [S06.sorted('Beta', 'desc')]);
});

test('keyboard: Space selects, Shift+Arrow extends, Ctrl+A selects all, Ctrl+C copies tab-separated text', () => {
  const r = tableRig(20);
  r.key(' ');
  assert.equal(r.t.selectedCount(), 1);
  r.key(' ');
  assert.equal(r.t.selectedCount(), 0);
  r.key('ArrowDown', { shiftKey: true }); r.key('ArrowDown', { shiftKey: true });
  assert.equal(r.t.selectedCount(), 3);
  assert.deepEqual(byClass(r.root, 'as-row').filter((x) => x.getAttribute('aria-selected') === 'true').map((x) => x.getAttribute('aria-rowindex')), ['2', '3', '4']);
  r.key('c', { ctrlKey: true });
  assert.deepEqual(r.log.copied, ['a0\t0\tc0\na1\t1\tc1\na2\t2\tc2']);
  r.key('a', { ctrlKey: true });
  assert.equal(r.t.selectedCount(), 20);
  r.key('c', { ctrlKey: true });
  assert.equal(r.log.copied[1]!.split('\n').length, 20);
  assert.equal(r.key('a'), false, 'a plain letter is not ours');
});

test('AU-M3 table Ctrl+C: tabs and line breaks in a cell become one space, so a row stays one line of the same columns', () => {
  const { doc } = makeDom();
  const copied: string[] = [];
  const t = createTable(doc, { onSort: () => undefined, onCopy: (text) => { copied.push(text); }, announce: () => undefined }, { label: 'Test', columns: COLS });
  t.root.childNodes[0]!.clientHeight = 300;
  t.setData(2, (i): TCell[] => [{ text: i === 0 ? 'a\tb\nc' : 'x\r\n\r\ny' }, { text: String(i) }, { text: `c${i}` }]);
  const cell = byClass(t.root, 'as-cell').find((c) => c.getAttribute('tabindex') === '0')!;
  t.handleKey({ key: 'a', ctrlKey: true, target: cell, defaultPrevented: false, preventDefault() {} } as never);
  t.handleKey({ key: 'c', ctrlKey: true, target: cell, defaultPrevented: false, preventDefault() {} } as never);
  assert.deepEqual(copied, ['a b c\t0\tc0\nx y\t1\tc1']);
});

test('virtual table: at most 80 row elements, the window follows scrollTop, the list height is made of margins', () => {
  const r = tableRig(100_000);
  assert.ok(r.t.rowElements() <= 80, String(r.t.rowElements()));
  r.vp.scrollTop = 28 * 5000;
  for (const f of r.vp.listeners.get('scroll') ?? []) f({} as never);
  assert.ok(r.t.rowElements() <= 80);
  const rows = byClass(r.root, 'as-row').filter((x) => x.getAttribute('aria-rowindex') !== '1');
  const first = Number(rows[0]!.getAttribute('aria-rowindex'));
  assert.ok(first > 4900 && first <= 5002, String(first));
  assert.equal(r.root.getAttribute('aria-rowcount'), '100001');
  assert.match(rows[0]!.getAttribute('style') ?? '', /margin-top:\d+px/);
  assert.match(rows.at(-1)!.getAttribute('style') ?? '', /margin-bottom:\d+px/);
  assert.equal(textsOf(rows[0]!)[0], `a${first - 2}`);
});

// ---- S30: Closed -----------------------------------------------------------------------------------------------------------------------
const STATE_WORD: Record<string, string> = { Expired: 'expired', Cancelled: 'cancelled', Closed: 'gone' };
function closedOf(f: Frame): { rows: OrderLine[] } {
  const rows = rowsOfGrid(mainOf(f)).map((r, i): OrderLine => {
    const c = cellsOf(r);
    const buy = rawText(c[1]!) === S30.kind.buy;
    return {
      id: i + 1, item: rawText(c[0]!), buy, price: num(c[2]!.attrs.title!), remain: num(rawText(c[3]!)), total: num(rawText(c[4]!)), place: rawText(c[5]!), region: rawText(c[6]!),
      issuedAt: NOW - (i + 1) * 24 * HOUR, expiresAt: null, owner: ownText(c[9]!), state: STATE_WORD[rawText(c[8]!)]!, ownerSince: null, escrow: null,
    };
  });
  return { rows };
}
const OPEN_ROWS = (): OrderLine[] => [
  { id: 100, item: 'Open sell', buy: false, price: 5, remain: 1, total: 1, place: 'P', region: 'R', issuedAt: NOW - HOUR, expiresAt: NOW + HOUR, owner: 'o', state: 'open', ownerSince: null, escrow: null },
  { id: 101, item: 'Open buy', buy: true, price: 5, remain: 1, total: 1, place: 'P', region: 'R', issuedAt: NOW - 2 * HOUR, expiresAt: NOW + HOUR, owner: 'o', state: 'open', ownerSince: null, escrow: 9 },
];

test('S30 frame 1.3 (M2, Closed): classes, roles, aria names and texts equal the board; State replaces Expires; the note sits in the footer', () => {
  const f = frame('1.3 · S30'), data = closedOf(f);
  assert.equal(data.rows.length, 6);
  const r = renderOrders(modelFor([...data.rows, ...OPEN_ROWS()], { foot: { sell: 117_212_400, escrow: 37_240_000 } }), 'closed');
  assert.deepEqual(diffShapes(boardShape(mainOf(f)), fakeShapeNoTime(r.main)), []);
  const skip = new Set([7]);
  assert.deepEqual(sortedRows(cellTextsF(r.main, skip)), sortedRows(cellTextsB(mainOf(f), skip)));
  assert.deepEqual(textsOf(findAll(mainOf(f), 'as-foot')[0]!), textsOf(byClass(r.main, 'as-foot')[0]!));
  assert.deepEqual(textsOf(findAll(mainOf(f), 'as-viewbar')[0]!), textsOf(byClass(r.main, 'as-viewbar')[0]!));
  assert.equal(textsOf(byClass(r.main, 'as-note')[0]!)[0], 'ESI keeps 90 days of order history; Assets keeps what it has seen.');
});

test('S30 Closed: the labels are orderStateLabel; the filter splits open from final; the footer under Closed equals the footer under All open', () => {
  const rows = [...closedOf(frame('1.3 · S30')).rows, ...OPEN_ROWS()];
  const rr = renderOrders(modelFor(rows, { foot: { sell: 1_000, escrow: 50_000 } }), 'all');
  const count = (m: FakeNode): number => byClass(m, 'as-row').filter((x) => x.getAttribute('class') === 'as-row').length;
  assert.equal(count(rr.main), 2, 'All open shows open rows only; a final row never shows there');
  const open = textsOf(byClass(rr.main, 'as-foot')[0]!).join('|');
  rr.view.setFilter('closed');
  assert.equal(count(rr.main), 6);
  const states = byClass(rr.main, 'as-st').map((s) => textsOf(s).join(''));
  assert.deepEqual([...states].sort(), ['Cancelled', 'Cancelled', 'Closed', 'Expired', 'Expired', 'Expired'].sort());
  const closedFoot = byClass(rr.main, 'as-foot')[0]!;
  assert.equal(textsOf(closedFoot).filter((t) => !t.startsWith('ESI keeps')).join('|'), open, 'same amounts and words as under All open');
  assert.deepEqual(rr.view.shownLines().map((o) => o.state).sort(), ['cancelled', 'cancelled', 'expired', 'expired', 'expired', 'gone']);
  rr.view.setFilter('sell');
  assert.equal(count(rr.main), 1);
  assert.equal(byClass(rr.main, 'as-note').length, 0, 'the note shows under Closed only');
  rr.view.setFilter('closed');
  rr.view.render(modelFor([]));
  assert.equal(textsOf(byClass(rr.main, 'as-empty')[0]!)[0], S30.emptyClosed);
  assert.equal(byClass(rr.main, 'as-note').length, 1, 'the note stays with no closed order and no open one');
});

test('S30 Closed (page): history rows are listed as Closed rows; the footer counts the open orders only', async () => {
  const r = await pageRig((h) => {
    const ins = h.db.raw.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, price, is_buy, volume_remain, volume_total, issued_at, state, duration, escrow, is_corporation, region_id, first_seen_at, last_seen_at)
      VALUES (?, ?, ?, 34, ?, 1000, 0, 5, 5, ?, ?, 90, NULL, 0, NULL, 1, 1)`);
    ins.run(CHAR_A, CHAR_A, 9001, JITA, T0 - 30 * HOUR, 'expired');
    ins.run(CHAR_A, CHAR_A, 9002, JITA, T0 - 40 * HOUR, 'cancelled');
  });
  r.page.show('orders');
  await r.flush();
  const rows = (): FakeNode[] => byClass(r.main, 'as-row').filter((x) => x.getAttribute('class') === 'as-row');
  assert.equal(rows().length, 5, 'All open: the final rows do not show');
  const footAll = textsOf(byClass(r.main, 'as-foot')[0]!).join('|');
  const radios = byClass(r.main, 'as-seg')[0]!.childNodes;
  (radios[3] as FakeNode).click();
  assert.equal(rows().length, 4, 'Closed: o3 o4 (gone) and the two history rows');
  const states = byClass(r.main, 'as-st').map((s) => textsOf(s).join('')).sort();
  assert.deepEqual(states, ['Cancelled', 'Closed', 'Closed', 'Expired']);
  assert.equal(textsOf(byClass(r.main, 'as-foot')[0]!).filter((t) => !t.startsWith('ESI keeps') && !t.startsWith('Outbid marks are off')).join('|'), footAll.split('|Outbid marks are off')[0]);
  r.page.stop();
});

// ---- the page on the store ----------------------------------------------------------------------------------------------------------
async function pageRig(seed?: (h: ReturnType<typeof fakeHost>) => void, scope?: { members(view: never): number[] | null }) {
  const h = fakeHost({ start: T0, characters: [{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }], timeZone: 'UTC' });
  const store = await openStore(h.db);
  seedWorth(h.db, worthFixture());
  seed?.(h);
  const { doc, main } = panel('Orders');
  const body = doc.createElement('div'); // the shell's .as-body: the detail panel of the Contracts tab is its child, after .as-main
  body.appendChild(main);
  const said: string[] = [];
  const events = new EventBus();
  const wanted: string[] = [];
  const page = createBusinessPage({ host: h, store, doc, shell: { main, announcer: { polite: (t: string) => { said.push(t); } } } as never, events, ...(scope ? { scope: scope as never } : {}), wantContractItems: (o, c) => { wanted.push(`${o}:${c}`); } });
  const flush = async (): Promise<void> => { await h.clock.advance(200); for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
  return { h, store, doc, main, body, page, events, flush, said, wanted };
}

test('page: Orders reads the open personal orders, names, places and the Worth lines R1 and R2 as the footer', async () => {
  const r = await pageRig();
  assert.equal(r.page.show('orders'), true);
  await r.flush();
  const rows = byClass(r.main, 'as-row').filter((x) => x.getAttribute('class') === 'as-row');
  assert.equal(rows.length, 5, 'o1 o2 o5 o7 o8: not the corporation orders (R4) and not the gone ones');
  const cells = (row: FakeNode): string[] => byClass(row, 'as-cell').map((c) => textsOf(c).join(''));
  const all = rows.map(cells);
  assert.ok(all.every((c) => c[9] === 'Aster'), 'Owner is the 10th column (the Market column is drawn only while the marks are on)');
  assert.ok(all.some((c) => c[0] === 'Unknown type 999999'));
  assert.ok(all.some((c) => c[5] === 'Jita IV - Moon 4 - Caldari Navy Assembly Plant'));
  const foot = byClass(r.main, 'as-foot')[0]!;
  assert.deepEqual(elements(foot).filter((s) => s.tagName === 'span' && s.getAttribute('title')).map((s) => s.getAttribute('title')), ['1,000 ISK', '50,000 ISK']);
  assert.equal(byClass(r.main, 'as-banner').filter((b) => b.getAttribute('data-tone')).length, 0);
  r.page.stop();
});

test('page: a character whose orders are not granted shows the banner; one that needs re-authorising shows the mark with the time its data is from', async () => {
  const r = await pageRig((h) => {
    h.db.raw.prepare("UPDATE sync_state SET state = 'scope_missing' WHERE owner_char_id = ? AND kind = 'orders'").run(CHAR_B);
    h.db.raw.prepare("UPDATE sync_state SET state = 'reauth', last_ok_at = ? WHERE owner_char_id = ? AND kind = 'orders'").run(T0 - 3 * HOUR, CHAR_A);
  });
  r.page.show('orders');
  await r.flush();
  assert.equal(textsOf(byClass(r.main, 'as-banner').find((b) => b.getAttribute('data-tone'))!)[0], S30.notGranted('1 character'));
  assert.ok(byClass(r.main, 'as-attn').length > 0);
  assert.deepEqual(ownerStates([{ owner_char_id: 1, state: 'reauth', last_ok_at: 5 }, { owner_char_id: 2, state: 'scope_missing', last_ok_at: null }]), { notGranted: 1, since: new Map([[1, 5]]) });
  r.page.stop();
});

test('page: Orders reads again when orders_history ends ok (closed rows and RF1 final rows would stay stale until the next orders run)', async () => {
  const r = await pageRig();
  r.page.show('orders');
  await r.flush();
  const rows = (): number => byClass(r.main, 'as-row').filter((x) => x.getAttribute('class') === 'as-row').length;
  const before = rows();
  r.h.db.raw.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, price, is_buy, volume_remain, volume_total, issued_at, state, duration, escrow, is_corporation, region_id, first_seen_at, last_seen_at)
    VALUES (?, ?, 9101, 34, ?, 1000, 0, 5, 5, ?, 'open', 90, NULL, 0, NULL, 1, 1)`).run(CHAR_A, CHAR_A, JITA, T0 - HOUR);
  r.events.emit({ type: 'run-end', job: { kind: 'orders_history', ownerCharId: CHAR_A } as never, result: 'ok' } as never);
  await r.flush();
  assert.equal(rows(), before + 1, 'an orders_history run end reads the tab again');
  r.page.stop();
});

test('page: the footer follows computeWorth: R1 needs the snapshot, a corporation order never counts; no rows, no footer', () => {
  const row = (o: Record<string, unknown>) => ({ owner_char_id: 1, holder_id: 1, order_id: 1, type_id: 34, is_buy: 0, price: 5, volume_remain: 10, volume_total: 10, location_id: JITA, region_id: null, issued_at: T0, duration: 90, escrow: null, state: 'open', is_corporation: 0, average: 5, adjusted: 4, custom: null, ...o }) as never;
  const o = { bookFetchedAt: T0 - HOUR, staleHours: 6, now: T0 };
  assert.deepEqual(ordersFoot([row({}), row({ order_id: 2, is_buy: 1, escrow: 70 })], { ...o, snapshots: new Map([['1:1', T0]]) }), { sell: 50, escrow: 70 });
  assert.deepEqual(ordersFoot([row({})], { ...o, snapshots: new Map([['1:1', T0 - 1]]) }), { sell: 0, escrow: 0 }, 'issued after the snapshot');
  assert.deepEqual(ordersFoot([row({ is_corporation: 1 })], { ...o, snapshots: new Map([['1:1', T0]]) }), { sell: 0, escrow: 0 });
  assert.deepEqual(ordersFoot([row({})], { ...o, snapshots: new Map() }), { sell: null, escrow: 0 }, 'no snapshot: no R1 value, a dash (review)');
  assert.equal(ordersFoot([], { ...o, snapshots: new Map() }), null);
  // closed-only rows carry no open amount: no footer
  assert.equal(ordersFoot([row({ state: 'expired' }), row({ order_id: 2, state: 'cancelled', is_buy: 1, escrow: 70 })], { ...o, snapshots: new Map([['1:1', T0]]) }), null);
});

test('page: Jobs reads every job, shows active and ready, and Show finished shows all; a run that ended ok reads again; another tab hides the page', async () => {
  const r = await pageRig();
  r.page.show('jobs');
  await r.flush();
  const count = (): number => Number(byClass(r.main, 'as-grid')[0]!.getAttribute('aria-rowcount')) - 1;
  assert.equal(count(), 14, '8 active and 6 ready');
  byClass(r.main, 'as-btn').find((b) => b.textContent === S31.showFinished)!.click();
  assert.equal(count(), 20);
  assert.equal(byClass(r.main, 'as-cell').find((c) => c.getAttribute('role') === 'gridcell')!.textContent, 'Manufacturing');
  r.h.db.raw.prepare("UPDATE industry_job SET status = 'delivered' WHERE job_id = 1").run();
  r.events.emit({ type: 'run-end', job: { kind: 'jobs', ownerCharId: CHAR_A } as never, result: 'ok' } as never);
  await r.flush();
  assert.equal(count(), 20);
  assert.equal(byClass(r.main, 'as-st').filter((s) => s.textContent === 'Delivered').length, 7);
  assert.equal(r.page.show('worth'), false);
  r.h.db.raw.prepare("UPDATE industry_job SET status = 'delivered' WHERE job_id = 2").run();
  r.events.emit({ type: 'run-end', job: { kind: 'jobs', ownerCharId: CHAR_A } as never, result: 'ok' } as never);
  await r.flush();
  assert.equal(byClass(r.main, 'as-st').filter((s) => s.textContent === 'Delivered').length, 7, 'hidden: not read');
  r.page.stop();
});

test('page: the Export menu reads the shown rows and the selection at one point: a redraw before the pick does not mix them (S43)', async () => {
  const r = await pageRig();
  r.page.show('jobs');
  await r.flush();
  const showFinished = (): void => byClass(r.main, 'as-btn').find((b) => b.textContent === S31.showFinished)!.click();
  showFinished();
  const cell = byClass(r.main, 'as-cell').find((c) => c.getAttribute('role') === 'gridcell')!;
  const ev = { key: 'a', ctrlKey: true, target: cell, defaultPrevented: false, preventDefault() {} };
  for (const f of byClass(r.main, 'as-grid')[0]!.listeners.get('keydown') ?? []) f(ev as never);
  const view = r.page.exportView()!; // the menu opens: 20 jobs shown, all selected
  assert.equal(view.selected, 20);
  showFinished(); // the finished jobs go before the pick: 14 shown, the selection cut to 14
  const source = view.source(true);
  assert.equal(source.count, 20, 'the selection the menu named, of the rows it named');
  let rows = 0;
  for await (const w of source.windows()) rows += w.length;
  assert.equal(rows, 20);
  r.page.stop();
});

test('page: Ctrl+C copies through the clipboard and says how many rows', async () => {
  const r = await pageRig();
  const written: string[] = [];
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (t: string) => { written.push(t); } } }, configurable: true, writable: true });
  try {
    r.page.show('jobs');
    await r.flush();
    const cell = byClass(r.main, 'as-cell').find((c) => c.getAttribute('role') === 'gridcell')!;
    const ev = { key: 'c', ctrlKey: true, target: cell, defaultPrevented: false, preventDefault() {} };
    for (const f of byClass(r.main, 'as-grid')[0]!.listeners.get('keydown') ?? []) f(ev as never);
    for (let i = 0; i < 10; i++) await new Promise((x) => setImmediate(x));
    assert.equal(written.length, 1);
    assert.equal(written[0]!.split('\t').length, 8);
    assert.deepEqual(r.said, ['Copied 1 row.']);
  } finally { delete (globalThis as { navigator?: unknown }).navigator; r.page.stop(); }
});

test('page: Copy selected rows of the Export menu hands `copied` to the menu (board-data 1.4), with no announcement; a refused copy is announced only', async () => {
  const r = await pageRig();
  const was = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let ok = true;
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async () => { if (!ok) throw new Error('refused'); } } }, configurable: true, writable: true });
  try {
    r.page.show('jobs');
    await r.flush();
    const cell = byClass(r.main, 'as-cell').find((c) => c.getAttribute('role') === 'gridcell')!;
    const ev = { key: 'a', ctrlKey: true, target: cell, defaultPrevented: false, preventDefault() {} };
    for (const f of byClass(r.main, 'as-grid')[0]!.listeners.get('keydown') ?? []) f(ev as never);
    const lines: CopyLine[] = [];
    const view = r.page.exportView()!;
    view.copy((l) => lines.push(l));
    await r.flush();
    assert.deepEqual(lines, [{ kind: 'copied', rows: view.selected }]);
    assert.deepEqual(r.said, []);
    ok = false;
    r.page.exportView()!.copy((l) => lines.push(l));
    await r.flush();
    assert.equal(lines.length, 1);
    assert.deepEqual(r.said, ['Could not copy. Export the rows as CSV.']);
  } finally { if (was) Object.defineProperty(globalThis, 'navigator', was); else delete (globalThis as { navigator?: unknown }).navigator; r.page.stop(); }
});

// ====================================================================================================================================================
// The Wallet (S32) and Contracts (S33) tabs against the frames 3.1 (Journal, 18 432 entries), 3.2 (Transactions), 3.3 (no entries), 4.1 and 4.6 (S33)
// and 7.2 (Wallet in the UTC basis). Each view is fed with the rows read back from the frame, then its tree is compared with the frame's `.as-main`.
// Board facts the comparison has to allow for:
//  - Frame 3.1 draws a board-only line (`.bd-vw`, "Virtual window: DOM rows ...") inside the panel: it is taken out of the board tree. It also draws 48 rows of 18 432; the view
//    draws a window of at most 80, so both trees are cut to their first two rows.
//  - The local frames draw their times as plain text; 7.2 draws `<time>`. As for S30 the view's `<time>` elements are taken out of the shape of a local frame.
//  - The note of 3.1 reads `since 4 Aug 09:12.`; the view writes `since <time>` and, in the UTC basis, ` UTC` after the element (frame 7.2).
// ====================================================================================================================================================
import { createWalletView, type BalanceLine, type JournalLine, type TxnLine, type WalletModel, type WalletView } from '../src/view/wallet.js';
import { createContractsView, type ContractLine, type ContractsModel, type ContractsView } from '../src/view/contracts.js';
import { S32, S33 } from '../src/strings.js';
import { writtenOut, fmtVolume, header } from '../src/logic/format.js';

/** The board tree without its board-only elements (`bd-*` classes: the virtual window line, the tooltip). */
function stripBd(n: BNode): BNode {
  return { ...n, kids: n.kids.filter((k) => !(k.attrs.class ?? '').split(/\s+/).some((c) => c.startsWith('bd-') && !c.startsWith('bd-focus'))).map(stripBd) };
}
/** Every `.as-vp` cut to its head and its first `n` rows. */
function cutRows(s: Shape, n: number): Shape {
  const rows = s.kids.filter((k) => k.cls.includes('as-row') && !k.cls.includes('as-head'));
  return { ...s, kids: s.kids.filter((k) => !rows.includes(k) || rows.indexOf(k) < n).map((k) => cutRows(k, n)) };
}
const wholeShape = (m: BNode, o: ShapeOpts = {}): Shape => cutRows(without(shapeOfBoard(stripBd(m), o), 'time-never', 'aria-describedby'), 2);
const wholeFake = (m: FakeNode, o: ShapeOpts = {}): Shape => cutRows(without(shapeOfFake(m, o), 'time', 'aria-describedby'), 2);
const wholeShapeUtc = (m: BNode): Shape => cutRows(without(shapeOfBoard(stripBd(m)), 'time-never', 'aria-describedby'), 2);
const wholeFakeUtc = (m: FakeNode, o: ShapeOpts = {}): Shape => cutRows(without(shapeOfFake(m, o), 'time-never', 'aria-describedby'), 2);
const gridRows = (m: FakeNode, label: string): FakeNode[] => byClass(m, 'as-grid').filter((g) => g.getAttribute('aria-label') === label).flatMap((g) => byClass(g, 'as-row').filter((r) => r.getAttribute('class') === 'as-row'));
const money = (c: BNode): number => { const t = c.attrs.title ?? ''; return (t.startsWith('−') || t.startsWith('-') ? -1 : 1) * num(t); };

// ---- the frames as models -----------------------------------------------------------------------------------------------------------------
const SIDE72 = (): BNode => findAll(mainOf(frame('7.2 · S32')), 'as-side')[0]!;
const trOf = (t: BNode, part: string): BNode[] => (findAll(t, 'as-tbl')[0]!.kids.find((k) => k.tag === part)?.kids ?? []).filter((k) => k.tag === 'tr');
/** The twelve balances of the side table, with their `Updated` instants read from the UTC frame. */
function balancesOf(): BalanceLine[] {
  return trOf(SIDE72(), 'tbody').map((tr): BalanceLine => {
    const [c0, c1, c2] = tr.kids.filter((k) => k.tag === 'td') as [BNode, BNode, BNode];
    return {
      owner: ownText(c0), balance: money(c1), asOf: Date.parse(c2.kids.find((k) => k.tag === 'time')!.attrs.datetime!), ownerSince: attn(c0) ? Date.parse(c2.kids.find((k) => k.tag === 'time')!.attrs.datetime!) : null,
    };
  });
}
const SINCE_NOTE = Date.parse('2026-08-04T08:12:00Z');
const gridDataRows = (f: Frame): BNode[] => rowsOfGrid(mainOf(f));
/** The board lists the rows of 3.2 newest first but gives their instants only in 7.2, which draws other rows after the second: `utc` takes the instants of 7.2 (frame 7.2), else they are made up in the board's order. */
function txnsOf(utc?: boolean): TxnLine[] {
  const utcRows = gridDataRows(frame('7.2 · S32'));
  return gridDataRows(frame('3.2 · S32')).map((r, i): TxnLine => {
    const c = cellsOf(r), q = num(rawText(c[3]!)), unit = money(c[4]!);
    return {
      id: i + 1, owner: rawText(c[1]!), at: utc ? Date.parse(findAll(utcRows[i]!, 'as-cell')[0]!.kids.find((k) => k.tag === 'time')!.attrs.datetime!) : NOW - i * 15 * 60_000, item: rawText(c[2]!), quantity: q, unitPrice: unit,
      buy: rawText(c[6]!) === S30.kind.buy, place: rawText(c[7]!), client: rawText(c[8]!),
    };
  });
}
const JBASE = Date.parse('2026-09-14T19:05:00Z');
/** The 48 journal rows of 3.1, then older filler up to `total` entries. */
function journalOf(total: number): JournalLine[] {
  const board = gridDataRows(frame('3.1 · S32')).map((r, i): JournalLine => {
    const c = cellsOf(r), reason = rawText(c[6]!);
    return {
      id: 1_000_000 - i, owner: rawText(c[1]!), at: JBASE - i * 7 * 60_000, refType: rawText(c[2]!).toLowerCase().replace(/ /g, '_'), amount: money(c[3]!), balance: money(c[4]!),
      description: rawText(c[5]!), reason: dash(reason) ? null : reason,
    };
  });
  const out = [...board];
  for (let i = board.length; i < total; i++) out.push({ id: 1_000_000 - i, owner: 'Aster Quill', at: JBASE - i * 7 * 60_000, refType: 'player_trading', amount: i, balance: 1000 + i, description: `Entry ${i}`, reason: null });
  return out;
}
const wallet = (o: Partial<WalletModel> = {}): WalletModel => ({ balances: balancesOf(), journal: [], transactions: [], since: SINCE_NOTE, time: LOCAL, ...o });
function renderWallet(m: WalletModel, tab: 'journal' | 'transactions' = 'journal'): { view: WalletView; main: FakeNode; doc: ReturnType<typeof makeDom>['doc'] } {
  const { doc, main } = panel('Wallet');
  const view = createWalletView(doc, main);
  view.setTab(tab);
  view.render(m);
  return { view, main, doc };
}

test('the board has the Wallet and Contracts frames the tests rely on', () => {
  for (const cap of ['3.1 · S32', '3.2 · S32', '3.3 · S32', '4.1 · S33', '4.6 · S33', '7.2 · S32']) assert.ok(frame(cap), cap);
  assert.equal(balancesOf().length, 12);
  assert.equal(journalOf(10).length, 48);
  assert.equal(txnsOf().length, 12);
});

// ---- S32 ----------------------------------------------------------------------------------------------------------------------------
test('S32 frame 3.1: Journal with 18 432 entries: classes, ids, roles, aria names and the first rows equal the board; a window of at most 80 rows', () => {
  const f = frame('3.1 · S32');
  const r = renderWallet(wallet({ journal: journalOf(18_432) }));
  // the board draws the window scrolled to row 4202 (`aria-rowindex=4202`), the view draws it at the top: that one value is not compared
  const opts = { valuesExcept: /^aria-rowindex$/ };
  assert.deepEqual(diffShapes(wholeShape(mainOf(f), opts), wholeFake(r.main, opts)), []);
  const rows = gridRows(r.main, 'Journal');
  assert.ok(rows.length <= 80 && rows.length > 0, String(rows.length));
  const cell = (row: FakeNode): string[] => byClass(row, 'as-cell').map((c, i) => (i === 0 ? '' : `${textsOf(c).join('|')}@${c.getAttribute('title') ?? ''}`));
  const want = gridDataRows(f).slice(0, 2).map((x) => cellsOf(x).map((c, i) => (i === 0 ? '' : `${textsOf(c).join('|')}@${c.attrs.title ?? ''}`)));
  assert.deepEqual(rows.slice(0, 2).map(cell), want);
  assert.equal(byClass(r.main, 'as-grid')[0]!.getAttribute('aria-rowcount'), '18433');
  assert.equal(r.view.journal.rowElements() <= 80, true);
});

test('S32 frame 3.1: the balances (character, balance title, updated, attention mark) and the All row equal the board', () => {
  const f = frame('3.1 · S32');
  const r = renderWallet(wallet({ journal: journalOf(100) }));
  const side = byClass(r.main, 'as-side')[0]!;
  const bside = findAll(mainOf(f), 'as-side')[0]!;
  assert.deepEqual(textsOf(side).filter((t) => !/^\d\d?:\d\d$/.test(t)), textsOf(bside as never).filter((t) => !/^\d\d?:\d\d$/.test(t)));
  const titles = (n: FakeNode | BNode): string[] => ('tagName' in n ? elements(n).filter((e) => e.tagName === 'td' || e.tagName === 'tr') : []).map((e) => (e as FakeNode).getAttribute('title') ?? '');
  const btitles = (n: BNode): string[] => { const o: string[] = []; const go = (x: BNode): void => { if (x.tag === 'td') o.push(x.attrs.title ?? ''); x.kids.forEach(go); }; go(n); return o; };
  assert.deepEqual(titles(side).filter(Boolean), btitles(bside).filter(Boolean));
  const total = byClass(side, 'as-tot')[0]!;
  assert.deepEqual(textsOf(total), ['All', '5.1 B', S06.cell.none]);
  assert.equal(total.childNodes[1]!.getAttribute('title'), '5,119,180,980 ISK');
  assert.equal(balancesOf().reduce((s, b) => s + b.balance, 0), 5_119_180_980);
});

test('S32 frame 3.2: Transactions: classes, ids, roles, aria names and the texts of every cell equal the board', () => {
  const f = frame('3.2 · S32');
  const r = renderWallet(wallet({ transactions: txnsOf() }), 'transactions');
  assert.deepEqual(diffShapes(wholeShape(mainOf(f)), wholeFake(r.main)), []);
  const rows = gridRows(r.main, 'Transactions');
  assert.equal(rows.length, 12);
  const cell = (c: FakeNode | BNode, i: number): string => (i === 0 ? '' : `${textsOf(c as never).join('|')}@${'tagName' in c ? c.getAttribute('title') ?? '' : c.attrs.title ?? ''}`);
  const board = gridDataRows(f).map((x) => cellsOf(x).map(cell));
  assert.deepEqual(rows.map((x) => byClass(x, 'as-cell').map(cell)), board);
  assert.deepEqual(textsOf(byClass(r.main, 'as-head')[0]!), textsOf(findAll(mainOf(f), 'as-head')[0]! as never));
});

test('S32 frame 3.3: no wallet entries is the empty text and the note, the balances stay', () => {
  const f = frame('3.3 · S32');
  const r = renderWallet(wallet());
  assert.deepEqual(diffShapes(wholeShape(mainOf(f)), wholeFake(r.main)), []);
  assert.deepEqual(textsOf(byClass(r.main, 'as-empty')[0]!), [S32.empty]);
  const note = textsOf(byClass(r.main, 'as-note')[0]!);
  assert.deepEqual(note, [S32.noteLead.trim(), fmtTime(SINCE_NOTE, LOCAL), S32.noteEnd]);
  assert.equal(S32.noteLead, 'ESI keeps 30 days of journal. Assets keeps everything it has read since ');
  assert.equal(S32.noteLeadTxn, 'ESI keeps 30 days of transactions. Assets keeps everything it has read since ', 'approved by the coordinator 2026-11-09 (not the owner); Transactions only (owner-eye 18)');
});

test('S32: switching the sub-tab changes the note at once (journal, transactions)', () => {
  const r = renderWallet(wallet({ transactions: txnsOf() }), 'journal');
  const lead = (): string => byClass(r.main, 'as-note')[0]!.childNodes[0]!.textContent;
  assert.equal(lead(), S32.noteLead);
  r.view.setTab('transactions');
  assert.equal(lead(), S32.noteLeadTxn);
  r.view.setTab('journal');
  assert.equal(lead(), S32.noteLead);
});

test('S32 frame 7.2: the UTC basis: Updated (UTC), Time (UTC), a <time datetime title> per cell and the note `since <time> UTC.`', () => {
  const f = frame('7.2 · S32');
  const r = renderWallet(wallet({ transactions: txnsOf(true), time: UTC }), 'transactions');
  assert.deepEqual(diffShapes(wholeShapeUtc(mainOf(f)), wholeFakeUtc(r.main)), []);
  assert.deepEqual(textsOf(byClass(r.main, 'as-head')[0]!), textsOf(findAll(mainOf(f), 'as-head')[0]! as never));
  assert.deepEqual(textsOf(byClass(r.main, 'as-side')[0]!).slice(0, 4), textsOf(findAll(mainOf(f), 'as-side')[0]! as never).slice(0, 4));
  const times = (n: FakeNode | BNode): string[] => (('tagName' in n ? elements(n).filter((e) => e.tagName === 'time').map((t) => `${t.getAttribute('datetime')}|${t.getAttribute('title')}|${t.textContent}`)
    : (() => { const o: string[] = []; const go = (x: BNode): void => { if (x.tag === 'time') o.push(`${x.attrs.datetime}|${x.attrs.title}|${rawText(x)}`); x.kids.forEach(go); }; go(n); return o; })()));
  const got = times(r.main), want = times(stripBd(mainOf(f)));
  assert.deepEqual(got.map((t) => t.split('|')[0]).sort(), want.map((t) => t.split('|')[0]).sort(), 'the same instants');
  // the title is both bases, UTC first, with the zone of the test (the board draws winter time for August; compared on the UTC half)
  assert.deepEqual(got.map((t) => t.split('|')[1]!.split(' · ')[0]).sort(), want.map((t) => t.split('|')[1]!.split(' · ')[0]).sort());
  const note = byClass(r.main, 'as-note')[0]!;
  assert.equal(note.childNodes.length, 3);
  assert.equal(note.childNodes[0]!.textContent, S32.noteLeadTxn);
  assert.equal(note.childNodes[1]!.tagName, 'time');
  assert.equal(note.childNodes[2]!.textContent, ' UTC.');
});

test('S32: the sub-tabs are a tablist (one tab stop, arrows, Home and End); the panel is named after the tab; the other tab is not drawn', () => {
  const r = renderWallet(wallet({ journal: journalOf(100), transactions: txnsOf() }));
  const tabs = byClass(r.main, 'as-stab');
  const tabpanel = (): FakeNode => elements(r.main).find((e) => e.getAttribute('role') === 'tabpanel' && e.getAttribute('class') === 'as-pane')!;
  assert.deepEqual(tabs.map((t) => t.textContent), ['Journal', 'Transactions']);
  assert.deepEqual(tabs.map((t) => t.getAttribute('aria-selected')), ['true', 'false']);
  assert.equal(tabpanel().getAttribute('aria-label'), 'Journal');
  const key = (k: string, target: FakeNode): void => { const ev = { key: k, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } }; for (const f of byClass(r.main, 'as-stabs')[0]!.listeners.get('keydown') ?? []) f(ev as never); };
  key('ArrowRight', tabs[0]!);
  assert.equal(r.view.tab(), 'transactions');
  assert.deepEqual(tabs.map((t) => t.getAttribute('tabindex')), ['-1', '0']);
  assert.equal(r.doc.activeElement, tabs[1]);
  assert.equal(tabpanel().getAttribute('aria-label'), 'Transactions');
  assert.equal(byClass(r.main, 'as-grid').length, 1);
  assert.equal(byClass(r.main, 'as-grid')[0]!.getAttribute('aria-label'), 'Transactions');
  key('ArrowRight', tabs[1]!);
  assert.equal(r.view.tab(), 'journal', 'wraps');
  key('End', tabs[0]!); assert.equal(r.view.tab(), 'transactions');
  key('Home', tabs[1]!); assert.equal(r.view.tab(), 'journal');
  tabs[1]!.click();
  assert.equal(r.view.tab(), 'transactions');
});

test('S32: the journal sorts by the header (Time newest first; later keys; a missing value last); Amount and Balance are signed, a dash for none', () => {
  const rows: JournalLine[] = [
    { id: 1, owner: 'B', at: 100, refType: 'player_trading', amount: 5, balance: 10, description: 'x', reason: null },
    { id: 2, owner: 'A', at: 300, refType: 'bounty_prizes', amount: -1500, balance: null, description: null, reason: 'why' },
    { id: 3, owner: 'C', at: 200, refType: 'market_escrow', amount: null, balance: 7, description: 'z', reason: null },
  ];
  const r = renderWallet(wallet({ journal: rows }));
  const col = (i: number): string[] => gridRows(r.main, 'Journal').map((x) => textsOf(byClass(x, 'as-cell')[i]!)[0]!);
  assert.deepEqual(col(1), ['A', 'C', 'B'], 'newest first');
  assert.deepEqual(col(2), ['Bounty prizes', 'Market escrow', 'Player trading'], 'ref_type written out');
  assert.deepEqual(col(3), ['−1.5 k', S06.cell.none, '+5']);
  assert.deepEqual(byClass(gridRows(r.main, 'Journal')[0]!, 'as-cell')[3]!.getAttribute('title'), '−1,500 ISK');
  assert.deepEqual(col(4), [S06.cell.none, '7', '10']);
  assert.deepEqual(col(5), [S06.cell.none, 'z', 'x']);
  const hc = (label: string): FakeNode => byClass(r.main, 'as-hc').find((b) => b.textContent.startsWith(label))!;
  hc('Character').click();
  assert.deepEqual(col(1), ['A', 'B', 'C']);
  hc('Amount').click();
  assert.deepEqual(col(1), ['B', 'A', 'C'], 'highest first, the entry without an amount last');
  hc('Amount').click();
  assert.deepEqual(col(1), ['A', 'B', 'C'], 'lowest first, still last');
  assert.equal(byClass(r.main, 'as-grid')[0]!.childNodes[0]!.childNodes[0]!.childNodes.filter((c) => c.getAttribute('aria-sort') !== null).length, 1);
});

test('S32: times follow the basis; the balance of a character that needs re-authorising carries the mark and the time its data is from', () => {
  const b: BalanceLine[] = [{ owner: 'Dask', balance: 45_012_400, asOf: Date.parse('2026-11-02T13:18:00Z'), ownerSince: SINCE }, { owner: 'Aster', balance: 640, asOf: Date.parse('2026-11-02T13:18:00Z'), ownerSince: null }];
  for (const [t, upd, since, head] of [[LOCAL, '14:18', 'Data from 09:12: needs re-authorising.', 'Updated'], [UTC, '13:18', 'Data from 08:12 UTC: needs re-authorising.', 'Updated (UTC)']] as const) {
    const r = renderWallet(wallet({ balances: b, time: t }));
    const side = byClass(r.main, 'as-side')[0]!;
    const tds = elements(side).filter((e) => e.tagName === 'td');
    // the rows are sorted by name: Aster (no mark) first, then Dask
    assert.equal(tds[0]!.getAttribute('title'), null);
    assert.equal(tds[3]!.getAttribute('title'), since);
    assert.deepEqual(textsOf(tds[3]!), ['!', 'Dask', `, ${since.charAt(0).toLowerCase()}${since.slice(1)}`]);
    assert.equal(tds[5]!.childNodes[0]!.tagName, 'time');
    assert.equal(tds[5]!.textContent, upd);
    assert.equal(elements(side).filter((e) => e.tagName === 'th')[2]!.textContent, head);
    assert.deepEqual(textsOf(byClass(side, 'as-tot')[0]!).slice(0, 2), ['All', '45.0 M']);
    assert.deepEqual(byClass(side, 'as-tot')[0]!.childNodes[1]!.getAttribute('title'), '45,013,040 ISK');
  }
  assert.equal(header('Time', 'utc'), 'Time (UTC)');
});

test('S32: a journal entry without a description or reason, and a transaction without a place or client, show a dash', () => {
  const r = renderWallet(wallet({ journal: [{ id: 1, owner: 'A', at: 1, refType: 'x', amount: 0, balance: 0, description: null, reason: null }], transactions: [{ id: 1, owner: 'A', at: 1, item: 'I', quantity: 1, unitPrice: 2, buy: false, place: null, client: null }] }));
  assert.deepEqual(byClass(gridRows(r.main, 'Journal')[0]!, 'as-cell').slice(1).map((c) => textsOf(c)[0]), ['A', 'X', '0', '0', S06.cell.none, S06.cell.none]);
  r.view.setTab('transactions');
  assert.deepEqual(byClass(gridRows(r.main, 'Transactions')[0]!, 'as-cell').slice(1).map((c) => textsOf(c)[0]), ['A', 'I', '1', '2', '2', 'Sell', S06.cell.none, S06.cell.none]);
});

// ---- S33 ----------------------------------------------------------------------------------------------------------------------------
const TYPES: Record<string, string> = { 'Item exchange': 'item_exchange', Auction: 'auction', Courier: 'courier', Loan: 'loan', Unknown: 'unknown' };
const inDays = (t: string): number => { const d = /(\d+) d/.exec(t), h = /(\d+) h/.exec(t), m = /(\d+) min/.exec(t); return NOW + ((d ? Number(d[1]) : 0) * 24 + (h ? Number(h[1]) : 0)) * HOUR + (m ? Number(m[1]) * 60_000 : 0); };
function contractsOf(f: Frame): ContractLine[] {
  return gridDataRows(f).map((r, i): ContractLine => {
    const c = cellsOf(r), t = (k: number): string => rawText(c[k]!), d = (k: number): string | null => (dash(t(k)) ? null : t(k));
    const money0 = (k: number): number | null => (dash(t(k)) ? null : num(c[k]!.attrs.title!));
    return {
      id: i + 1, type: TYPES[t(0)]!, status: t(1).toLowerCase().replace(/ /g, '_'), title: d(2), issuer: t(3), assignee: d(4), price: money0(5), reward: money0(6), collateral: money0(7),
      volume: num(t(8)), issuedAt: NOW - (i + 1) * 3 * HOUR, expiresAt: inDays(t(10)), from: d(11), to: d(12), owner: ownText(c[13]!), ownerSince: attn(c[13]!) ? SINCE : null,
    };
  });
}
function renderContracts(m: ContractsModel, filter: 'outstanding' | 'finished' | 'all' = 'outstanding'): { view: ContractsView; main: FakeNode; doc: ReturnType<typeof makeDom>['doc'] } {
  const { doc, main } = panel('Contracts');
  const view = createContractsView(doc, main);
  view.setFilter(filter);
  view.render(m);
  return { view, main, doc };
}
const cmodel = (rows: ContractLine[], t: TimeOpts = LOCAL): ContractsModel => ({ rows, time: t });

test('S33 frame 4.1: classes (as-hs included), ids, roles, aria names and the texts of the 14 columns equal the board', () => {
  const f = frame('4.1 · S33'), rows = contractsOf(f);
  assert.equal(rows.length, 6);
  const r = renderContracts(cmodel(rows));
  assert.deepEqual(diffShapes(boardShape(mainOf(f), HS), fakeShapeNoTime(r.main, HS)), []);
  const skip = new Set([9]); // Issued is a time
  assert.deepEqual(cellTextsF(r.main, skip), cellTextsB(mainOf(f), skip).map((x, i) => x.map((t, k) => (k === 9 ? '' : t))));
  assert.deepEqual(textsOf(byClass(r.main, 'as-head')[0]!), textsOf(findAll(mainOf(f), 'as-head')[0]! as never));
  assert.deepEqual(textsOf(byClass(r.main, 'as-foot')[0]!), textsOf(findAll(mainOf(f), 'as-foot')[0]! as never));
  assert.deepEqual(textsOf(byClass(r.main, 'as-viewbar')[0]!), textsOf(findAll(mainOf(f), 'as-viewbar')[0]! as never));
  assert.equal(byClass(r.main, 'as-grid')[0]!.getAttribute('style'), '--as-cols:92px 84px minmax(126px,1fr) minmax(98px,.8fr) minmax(98px,.8fr) 64px 64px 91px 80px 106px 72px minmax(126px,1fr) minmax(126px,1fr) 68px;--as-minw:1475px;--as-cols-n:92px 84px minmax(0,1fr)');
  assert.equal(S33.note, 'ESI lists contracts of the last 30 days. Assets keeps older ones it has seen.');
});

test('r3 S33 frames 4.7 and 4.8 (narrow, 360 px): the narrow columns are Type, Status and Title, the sideways scroll stops, and the real renderer draws the same shape in both sub-tabs', () => {
  const NARROW = '--as-cols:92px 84px minmax(126px,1fr) minmax(98px,.8fr) minmax(98px,.8fr) 64px 64px 91px 80px 106px 72px minmax(126px,1fr) minmax(126px,1fr) 68px;--as-minw:1475px;--as-cols-n:92px 84px minmax(0,1fr)';
  for (const [cap, corp] of [['4.7 · S33', false], ['4.8 · S33', true]] as const) {
    const f = frame(cap), rows = contractsOf(f);
    assert.ok(rows.length >= 3, `${cap}: rows`);
    const bgrid = findAll(mainOf(f), 'as-grid')[0]!;
    assert.equal(bgrid.attrs.style, NARROW, `${cap}: the board's tracks are the page's, with the three narrow ones`);
    const bkeep = findAll(findAll(mainOf(f), 'as-head')[0]!, 'as-cell').filter((c) => 'data-keep' in c.attrs).map((c) => textsOf(c).join(''));
    assert.deepEqual(bkeep, ['Type', 'Status', 'Title'], `${cap}: board`);
    const { doc, main } = panel('Contracts');
    const view = createContractsView(doc, main);
    view.render(corp ? { rows: [], corp: rows, time: LOCAL } : { rows, corp: [], time: LOCAL });
    if (corp) view.setSub('corporation');
    const grid = byClass(main, 'as-grid')[0]!;
    assert.equal(grid.getAttribute('style'), NARROW, `${cap}: the page`);
    const keep = byClass(byClass(main, 'as-head')[0]!, 'as-cell').filter((c) => c.getAttribute('data-keep') !== null).map((c) => textsOf(c).join(''));
    assert.deepEqual(keep, ['Type', 'Status', 'Title'], `${cap}: page`);
    for (const row of byClass(main, 'as-row').slice(1)) assert.deepEqual(byClass(row, 'as-cell').map((c) => c.getAttribute('data-keep') !== null), [true, true, true, false, false, false, false, false, false, false, false, false, false, false], `${cap}: data cells`);
    assert.deepEqual(diffShapes(boardShape(mainOf(f)), fakeShapeNoTime(main)), [], cap);
  }
});

test('S33 frame 4.6: no contracts is the empty text under the filter, with the note', () => {
  const f = frame('4.6 · S33');
  const r = renderContracts(cmodel([]));
  assert.deepEqual(diffShapes(boardShape(mainOf(f)), fakeShapeNoTime(r.main)), []);
  assert.deepEqual(textsOf(r.main), textsOf(mainOf(f) as never));
});

test('S33: the filter shows Outstanding (outstanding and in progress), Finished (the rest) or All; the radio group keeps one tab stop and answers the arrows', () => {
  const base = contractsOf(frame('4.1 · S33'))[0]!;
  const rows = [base, { ...base, id: 2, status: 'in_progress' }, { ...base, id: 3, status: 'finished' }, { ...base, id: 4, status: 'finished_issuer' }, { ...base, id: 5, status: 'cancelled' }, { ...base, id: 6, status: 'rejected' }];
  const r = renderContracts(cmodel(rows));
  const count = (): number => gridRows(r.main, 'Contracts').length;
  assert.equal(count(), 2);
  r.view.setFilter('finished'); assert.equal(count(), 4);
  r.view.setFilter('all'); assert.equal(count(), 6);
  const radios = byClass(r.main, 'as-seg')[0]!.childNodes;
  assert.deepEqual(radios.map((b) => b.getAttribute('aria-checked')), ['false', 'false', 'true']);
  assert.deepEqual(radios.map((b) => b.getAttribute('tabindex')), ['-1', '-1', '0']);
  r.doc.activeElement = radios[2]!;
  const ev = { key: 'ArrowLeft', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, target: radios[2]! };
  for (const f of byClass(r.main, 'as-seg')[0]!.listeners.get('keydown') ?? []) f(ev as never);
  assert.equal(r.view.filter(), 'finished');
  assert.equal(r.doc.activeElement, radios[1]);
  // a filter that leaves no row shows the empty text and the note
  r.view.setFilter('outstanding');
  const none = renderContracts(cmodel([{ ...base, status: 'finished' }]));
  assert.equal(byClass(none.main, 'as-empty').length, 1);
  assert.equal(byClass(none.main, 'as-foot').length, 1);
});

test('S33: statuses and types are written out; unknown words are shown as sent; a dash for none; zero reward and collateral are a dash, a zero price is 0', () => {
  const base = contractsOf(frame('4.1 · S33'))[0]!;
  const rows: ContractLine[] = [
    { ...base, id: 1, status: 'in_progress', type: 'courier', title: null, assignee: null, price: 0, reward: 0, collateral: 0, volume: 0.01, from: null, to: null },
    { ...base, id: 2, status: 'finished_contractor', type: 'weird', issuedAt: base.issuedAt! - 1 },
    { ...base, id: 3, status: 'outstanding', type: 'loan', expiresAt: NOW - 1, issuedAt: base.issuedAt! - 2 },
  ];
  const r = renderContracts(cmodel(rows), 'all');
  const cells = gridRows(r.main, 'Contracts').map((x) => byClass(x, 'as-cell'));
  assert.deepEqual(cells.map((c) => textsOf(c[0]!)[0]), ['Courier', 'Unknown', 'Loan']);
  assert.deepEqual(cells.map((c) => textsOf(c[1]!)[0]), ['In progress', 'Finished contractor', 'Expired']);
  assert.deepEqual([2, 4, 5, 6, 7, 11, 12].map((k) => textsOf(cells[0]![k]!)[0]), [S06.cell.none, S06.cell.none, '0', S06.cell.none, S06.cell.none, S06.cell.none, S06.cell.none]);
  assert.equal(textsOf(cells[0]![8]!)[0], fmtVolume(0.01));
  assert.equal(cells[0]![5]!.getAttribute('title'), '0 ISK');
  assert.equal(textsOf(cells[2]![10]!)[0], S33.expired);
  assert.equal(S33.type.item_exchange, 'Item exchange');
});

test('S33: sorting by the header (Issued newest first, a missing value last either way); times follow the basis; the attention mark carries its text', () => {
  const base = contractsOf(frame('4.1 · S33'))[0]!;
  const rows: ContractLine[] = [
    { ...base, id: 1, title: 'B', price: 5, issuedAt: Date.parse('2026-11-02T13:02:00Z'), ownerSince: SINCE, owner: 'Dask' },
    { ...base, id: 2, title: 'A', price: null, issuedAt: Date.parse('2026-10-27T10:15:00Z') },
    { ...base, id: 3, title: 'C', price: 7, issuedAt: Date.parse('2026-11-01T10:15:00Z') },
  ];
  const r = renderContracts(cmodel(rows), 'all');
  const titles = (): string[] => gridRows(r.main, 'Contracts').map((x) => textsOf(byClass(x, 'as-cell')[2]!)[0]!);
  assert.deepEqual(titles(), ['B', 'C', 'A']);
  const hc = (label: string): FakeNode => byClass(r.main, 'as-hc').find((b) => b.textContent.startsWith(label))!;
  hc('Title').click(); assert.deepEqual(titles(), ['A', 'B', 'C']);
  hc('Price').click(); assert.deepEqual(titles(), ['C', 'B', 'A'], 'highest first, no price last');
  hc('Price').click(); assert.deepEqual(titles(), ['B', 'C', 'A'], 'lowest first, no price still last');
  for (const [t, issued, since, head] of [[LOCAL, '14:02', 'Data from 09:12: needs re-authorising.', 'Issued'], [UTC, '13:02', 'Data from 08:12 UTC: needs re-authorising.', 'Issued (UTC)']] as const) {
    const x = renderContracts(cmodel([rows[0]!], t), 'all');
    const c = byClass(gridRows(x.main, 'Contracts')[0]!, 'as-cell');
    assert.equal(textsOf(c[9]!)[0], issued);
    assert.equal(c[9]!.childNodes[0]!.tagName, 'time');
    assert.equal(c[13]!.getAttribute('title'), since);
    assert.equal(byClass(x.main, 'as-hc').find((b) => b.textContent.startsWith('Issued'))!.textContent, head);
  }
});

// ---- the keyboard of both tables -------------------------------------------------------------------------------------------------------
function keyOn(main: FakeNode, doc: ReturnType<typeof makeDom>['doc'], grid: FakeNode, k: string, mods: { ctrlKey?: boolean; shiftKey?: boolean } = {}): void {
  const active = doc.activeElement as FakeNode | null;
  const target = active && elements(grid).includes(active) ? active : byClass(grid, 'as-cell').find((c) => c.getAttribute('tabindex') === '0')!;
  const ev = { key: k, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...mods };
  for (const f of grid.listeners.get('keydown') ?? []) f(ev as never);
  void main;
}
const stopOf = (grid: FakeNode): { row: number; col: number } => {
  const c = byClass(grid, 'as-cell').find((x) => x.getAttribute('tabindex') === '0')!;
  return { row: Number(c.parentNode!.getAttribute('aria-rowindex')), col: Number(c.getAttribute('aria-colindex')) };
};

test('keyboard, Journal and Contracts: arrows, Home, End, Ctrl+Home, Ctrl+End and the sort header work on both tables', () => {
  const w = renderWallet(wallet({ journal: journalOf(3000) }));
  const jg = byClass(w.main, 'as-grid')[0]!;
  assert.deepEqual(stopOf(jg), { row: 2, col: 1 });
  keyOn(w.main, w.doc, jg, 'ArrowDown'); keyOn(w.main, w.doc, jg, 'ArrowRight');
  assert.deepEqual(stopOf(jg), { row: 3, col: 2 });
  keyOn(w.main, w.doc, jg, 'End'); assert.deepEqual(stopOf(jg), { row: 3, col: 7 });
  keyOn(w.main, w.doc, jg, 'Home'); assert.deepEqual(stopOf(jg), { row: 3, col: 1 });
  keyOn(w.main, w.doc, jg, 'End', { ctrlKey: true }); assert.deepEqual(stopOf(jg), { row: 3001, col: 7 });
  keyOn(w.main, w.doc, jg, 'Home', { ctrlKey: true }); assert.deepEqual(stopOf(jg), { row: 2, col: 1 });
  keyOn(w.main, w.doc, jg, 'ArrowUp');
  const hcs = byClass(jg, 'as-hc');
  assert.equal(w.doc.activeElement, hcs[0]);
  keyOn(w.main, w.doc, jg, 'ArrowRight'); keyOn(w.main, w.doc, jg, 'Enter');
  assert.equal(byClass(jg, 'as-head')[0]!.childNodes[1]!.getAttribute('aria-sort'), 'ascending', 'Enter on Character sorts it');
  assert.ok(w.view.journal.rowElements() <= 80);

  const c = renderContracts(cmodel(contractsOf(frame('4.1 · S33'))), 'all');
  const cg = byClass(c.main, 'as-grid')[0]!;
  keyOn(c.main, c.doc, cg, 'ArrowDown'); keyOn(c.main, c.doc, cg, 'ArrowDown'); keyOn(c.main, c.doc, cg, 'End');
  assert.deepEqual(stopOf(cg), { row: 4, col: 14 });
  keyOn(c.main, c.doc, cg, 'End', { ctrlKey: true }); assert.deepEqual(stopOf(cg), { row: 7, col: 14 });
  keyOn(c.main, c.doc, cg, 'Home', { ctrlKey: true }); assert.deepEqual(stopOf(cg), { row: 2, col: 1 });
  keyOn(c.main, c.doc, cg, 'ArrowUp');
  keyOn(c.main, c.doc, cg, 'ArrowRight'); keyOn(c.main, c.doc, cg, ' ');
  assert.equal(byClass(cg, 'as-head')[0]!.childNodes[1]!.getAttribute('aria-sort'), 'ascending', 'Space on Status sorts it');
  assert.equal(byClass(cg, 'as-head')[0]!.childNodes[9]!.getAttribute('aria-sort'), null);
});

// ---- the Wallet and Contracts tabs on the store -------------------------------------------------------------------------------------------
function seedWallet(h: ReturnType<typeof fakeHost>, journal: number, txns: number): void {
  const j = h.db.raw.prepare('INSERT INTO journal (owner_char_id, holder_id, division, id, at, ref_type, amount, balance, description, reason) VALUES (?1, ?1, 1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)');
  for (let i = 0; i < journal; i++) j.run(i % 2 === 0 ? CHAR_A : CHAR_B, i + 1, T0 - i * 60_000, 'player_trading', i % 3 === 0 ? -100 : 250, 1000 + i, i === 0 ? null : `entry ${i}`, i === 0 ? null : '');
  // a corporation division row (holder is not the owner) must not show
  h.db.raw.prepare('INSERT INTO journal (owner_char_id, holder_id, division, id, at, ref_type, amount, balance) VALUES (?1, 99, 1, 1, ?2, ?3, 1, 1)').run(CHAR_A, T0, 'corp');
  const t = h.db.raw.prepare('INSERT INTO txn (owner_char_id, holder_id, division, id, at, type_id, quantity, unit_price, client_id, location_id, is_buy) VALUES (?1, ?1, 1, ?2, ?3, 34, ?4, ?5, ?6, ?7, ?8)');
  for (let i = 0; i < txns; i++) t.run(CHAR_A, i + 1, T0 - i * 60_000, 10 + i, 5, i === 0 ? 777 : null, JITA, i % 2);
  h.db.raw.prepare("INSERT INTO entity_name (owner_char_id, entity_id, category, name, fetched_at) VALUES (?1, 777, 'character', 'Teo Brask', 1), (?1, 778, 'character', '', 1)").run(CHAR_A);
}

test('page: Wallet reads the balances, the journal (windowed to at most 80 rows), the transactions with names and places, and the note since the first run', async () => {
  const r = await pageRig((h) => { seedWallet(h, 500, 3); h.db.raw.prepare("INSERT INTO meta (key, value) VALUES ('first_run_done_at', ?1)").run(String(T0 - 5 * 24 * HOUR)); });
  assert.equal(r.page.show('wallet'), true);
  await r.flush();
  const side = byClass(r.main, 'as-side')[0]!;
  assert.deepEqual(elements(side).filter((e) => e.tagName === 'tbody')[0]!.childNodes.map((tr) => textsOf(tr)[0]), ['Aster', 'Corva']);
  assert.equal(gridRows(r.main, 'Journal').length <= 80, true);
  assert.equal(Number(byClass(r.main, 'as-grid')[0]!.getAttribute('aria-rowcount')), 501, 'the corporation row is not counted: 500 entries and the head');
  assert.equal(byClass(r.main, 'as-note').length, 1);
  assert.equal(elements(byClass(r.main, 'as-note')[0]!).filter((e) => e.tagName === 'time')[0]!.getAttribute('datetime'), new Date(T0 - 5 * 24 * HOUR).toISOString().replace('.000Z', 'Z'));
  r.page.stop();
});

test('page: Wallet Transactions shows the item, the place, the client name and a dash for a client without a name', async () => {
  const r = await pageRig((h) => seedWallet(h, 2, 3));
  r.page.show('wallet');
  await r.flush();
  const view = byClass(r.main, 'as-stabs')[0]!;
  const tab = view.childNodes.find((b) => textsOf(b)[0] === S32.tabs.transactions)!;
  tab.click();
  const rows = gridRows(r.main, 'Transactions');
  assert.equal(rows.length, 3);
  const cell = (row: FakeNode, i: number): string => textsOf(byClass(row, 'as-cell')[i]!)[0]!;
  const bySizes = rows.map((x) => [cell(x, 3), cell(x, 8)]);
  assert.deepEqual(bySizes, [['10', 'Teo Brask'], ['11', S06.cell.none], ['12', S06.cell.none]]);
  assert.equal(cell(rows[0]!, 7), 'Jita IV - Moon 4 - Caldari Navy Assembly Plant');
  r.page.stop();
});

test('page: Wallet with no entry shows the empty text; a ended wallet or journal run reads again', async () => {
  const r = await pageRig();
  r.page.show('wallet');
  await r.flush();
  assert.equal(byClass(r.main, 'as-empty').length, 1);
  seedWallet(r.h, 3, 0);
  r.events.emit({ type: 'run-end', job: { kind: 'journal', ownerCharId: CHAR_A } as never, result: 'ok' } as never);
  await r.flush();
  assert.equal(byClass(r.main, 'as-empty').length, 0);
  assert.equal(gridRows(r.main, 'Journal').length, 3);
  r.page.stop();
});

test('page: Wallet marks a character that needs re-authorising with the time its wallet data is from', async () => {
  const r = await pageRig((h) => h.db.raw.prepare("UPDATE sync_state SET state = 'reauth', last_ok_at = ? WHERE owner_char_id = ? AND kind = 'wallet'").run(T0 - 3 * HOUR, CHAR_A));
  r.page.show('wallet');
  await r.flush();
  assert.equal(byClass(r.main, 'as-attn').length, 1);
  r.page.stop();
});

test('page: Contracts lists every personal contract of the listed characters once (issued by or assigned to one, not for a corporation: R4), outstanding first, finished under Finished', async () => {
  const r = await pageRig();
  assert.equal(r.page.show('contracts'), true);
  await r.flush();
  const count = (): number => gridRows(r.main, 'Contracts').length;
  // A issued 501 503 504 505 506 507 509; 508 is a corporation's; 501 is also in B's rows (assigned to B) and shows once, as A's; 502 is assigned to B by a
  // third party. The third-party rule belongs to Worth, not to display (S33 has Issuer and Assignee columns).
  assert.equal(count(), 7, 'outstanding and in progress: all but the finished 506; 509 is past its expiry, reads Expired and stays here (round 7)');
  const view = byClass(r.main, 'as-seg')[0]!;
  view.childNodes[2]!.click();
  assert.equal(count(), 8);
  const cells = gridRows(r.main, 'Contracts').map((x) => byClass(x, 'as-cell').map((c) => textsOf(c)[0]));
  const types = cells.map((c) => c[0]);
  assert.ok(types.includes('Courier') && types.includes('Auction'));
  const prices = cells.map((c) => c[5]);
  assert.equal(prices.filter((p) => p === fmtIsk(2_000_000)).length, 1, '501 once');
  const of502 = cells.find((c) => c[5] === fmtIsk(800_000))!;
  assert.ok(of502, '502, assigned to B, is listed');
  assert.equal(of502[3], S06.cell.none, 'an issuer without a name is a dash, not its id');
  assert.equal(of502.at(-1), 'Corva');
  assert.equal(cells.find((c) => c[5] === fmtIsk(2_000_000))!.at(-1), 'Aster', 'an own-to-own contract keeps the issuer\'s row');
  assert.deepEqual([...new Set(cells.map((c) => c[3]))].sort(), ['Aster', S06.cell.none].sort());
  r.page.stop();
});

test('page: Contracts needs no row from a character that has none: the empty text and the note; a ended contracts run reads again', async () => {
  const r = await pageRig((h) => h.db.raw.prepare('DELETE FROM contract').run());
  r.page.show('contracts');
  await r.flush();
  assert.equal(byClass(r.main, 'as-empty').length, 1);
  r.h.db.raw.prepare("INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, issued_at, price) VALUES (?1, ?1, 1, 'loan', 'outstanding', ?1, ?2, 5)").run(CHAR_A, T0);
  r.events.emit({ type: 'run-end', job: { kind: 'contracts', ownerCharId: CHAR_A } as never, result: 'ok' } as never);
  await r.flush();
  assert.equal(gridRows(r.main, 'Contracts').length, 1);
  assert.equal(r.page.show('worth'), false);
  r.page.stop();
});

// ---- relative times redraw, one timer ----------------------------------------------------------------------------------------------
const expiresTexts = (main: FakeNode): string[] => byClass(main, 'as-row').filter((x) => x.getAttribute('class') === 'as-row').map((row) => byClass(row, 'as-cell')[8]!).map((c) => `${textsOf(c).join('')}@${c.getAttribute('title') ?? ''}`);

test('page (review): the relative cells (Orders, Expires) are drawn again every 60 s with a fake clock, and carry both bases in their title', async () => {
  const r = await pageRig();
  r.page.show('orders');
  await r.flush();
  const before = expiresTexts(r.main);
  assert.ok(before.every((t) => /^(in |Expired)/.test(t) && t.includes(' local · ') && t.includes(' UTC')), before.join(' / '));
  r.h.clock.jump(5 * HOUR);
  await r.h.clock.advance(60_000);
  for (let i = 0; i < 40; i++) await new Promise((x) => setImmediate(x));
  const after = expiresTexts(r.main);
  assert.notDeepEqual(after, before, 'the cells moved on');
  r.page.stop();
});

test('page (review): one timer; hiding the tab (another tab, stop) leaves none', async () => {
  const r = await pageRig();
  r.page.show('orders');
  await r.flush();
  assert.equal(r.h.clock.pending, 1, 'one redraw timer');
  r.page.show('jobs');
  await r.flush();
  assert.equal(r.h.clock.pending, 1, 'still one: the new tab replaced it');
  assert.equal(r.page.show('worth'), false);
  assert.equal(r.h.clock.pending, 0, 'hidden: no timer');
  r.page.show('contracts');
  await r.flush();
  assert.equal(r.h.clock.pending, 1);
  r.page.stop();
  assert.equal(r.h.clock.pending, 0, 'stopped: no timer');
});

// ---- a character the host no longer lists --------------------------------------------------------------------------------------------------
/** The CSV the Export menu would write for the shown tab: the header and every row (the cells as text). */
async function csvOf(page: ReturnType<typeof createBusinessPage>): Promise<string> {
  const ev = page.exportView();
  assert.ok(ev);
  const src = ev.source(false);
  const out: string[] = [src.header.join(',')];
  for await (const w of src.windows()) for (const row of w) out.push(row.map((c) => (c === null ? '' : String(c))).join(','));
  return out.join('\n');
}
const holdsId = (text: string, id: number): boolean => new RegExp(`(^|\\D)${id}(\\D|$)`).test(text);

test('page: an owner the host no longer lists (hidden, rows still stored) is in no business tab, no footer, no banner and no CSV, and never under its id', async () => {
  const r = await pageRig((h) => {
    seedWallet(h, 6, 2);
    h.db.raw.prepare("UPDATE sync_state SET state = 'scope_missing' WHERE owner_char_id = ? AND kind = 'orders'").run(CHAR_A);
  });
  // precondition: A is everywhere while listed
  r.page.show('orders');
  await r.flush();
  assert.ok(gridRows(r.main, 'Orders').length > 0 && byClass(r.main, 'as-foot').length === 1 && byClass(r.main, 'as-banner').filter((b) => b.getAttribute('data-tone')).length === 1);
  assert.ok((await csvOf(r.page)).includes('Aster'));
  // the host revokes A; the removal guard hides it and the page reads again (main.ts: onHide)
  r.h.characters.set([{ id: CHAR_B, name: 'Corva' }]);
  r.page.refresh();
  await r.flush();
  const clean = async (tab: string): Promise<void> => {
    const text = r.main.textContent;
    assert.ok(!text.includes('Aster') && !holdsId(text, CHAR_A), `${tab}: ${text}`);
    const csv = await csvOf(r.page);
    assert.ok(!csv.includes('Aster') && !holdsId(csv, CHAR_A), `${tab} CSV: ${csv}`);
  };
  assert.equal(gridRows(r.main, 'Orders').length, 0, 'Orders: A\'s orders are gone at once');
  assert.equal(byClass(r.main, 'as-foot').length, 0, 'no footer: the totals count no hidden row');
  assert.equal(byClass(r.main, 'as-banner').filter((b) => b.getAttribute('data-tone')).length, 0, 'the not-granted banner counts no hidden owner');
  await clean('orders');
  r.page.show('jobs');
  await r.flush();
  assert.equal(gridRows(r.main, 'Jobs').length, 0);
  await clean('jobs');
  r.page.show('wallet');
  await r.flush();
  const side = byClass(r.main, 'as-side')[0]!;
  assert.deepEqual(elements(side).filter((e) => e.tagName === 'tbody')[0]!.childNodes.map((tr) => textsOf(tr)[0]), ['Corva']);
  assert.equal(gridRows(r.main, 'Journal').length, 3, 'B\'s three entries only');
  await clean('wallet journal');
  byClass(r.main, 'as-stabs')[0]!.childNodes.find((b) => textsOf(b)[0] === S32.tabs.transactions)!.click();
  assert.equal(gridRows(r.main, 'Transactions').length, 0);
  await clean('wallet transactions');
  r.page.show('contracts');
  await r.flush();
  byClass(r.main, 'as-seg')[0]!.childNodes[2]!.click();
  const cells = gridRows(r.main, 'Contracts').map((x) => byClass(x, 'as-cell').map((c) => textsOf(c)[0]));
  assert.equal(cells.length, 2, '501 and 502 from B\'s rows; nothing of A\'s');
  assert.ok(cells.every((c) => c.at(-1) === 'Corva'));
  assert.equal(cells.find((c) => c[5] === fmtIsk(2_000_000))![3], S06.cell.none, 'the issuer A of 501 is not named by a list A has left, nor shown by its id');
  assert.equal(cells.find((c) => c[5] === fmtIsk(800_000))![3], S06.cell.none, 'the issuer of 502 is not named from A\'s rows (A\'s sync resolved 777)');
  await clean('contracts');
  r.page.stop();
});

test('page: an owner, issuer or assignee without a name is a dash in every business mapper, never its id', () => {
  const ID = 93_000_001;
  const o = { packs: null, places: new Map<number, string>(), names: new Map<number, string>(), since: new Map<number, number>(), clients: new Map<number, string>() };
  const own = { owner_char_id: ID, holder_id: ID };
  const lines = [
    orderLines([{ ...own, order_id: 1, type_id: 34, is_buy: 0, price: 1, volume_remain: 1, volume_total: 1, location_id: JITA, region_id: null, issued_at: null, duration: null, escrow: null }], o),
    jobLines([{ ...own, job_id: 1, activity_id: 1, status: 'active', blueprint_type_id: null, product_type_id: null, runs: 1, facility_id: null, station_id: null, end_at: null, completed_at: null }], o),
    balanceLines([{ ...own, balance: 1, as_of: T0 }], o),
    journalLines([{ ...own, id: 1, at: T0, ref_type: 'x', amount: 1, balance: 1, description: null, reason: null }], o.names),
    txnLines([{ ...own, id: 1, at: T0, type_id: 34, quantity: 1, unit_price: 1, client_id: ID, location_id: null, is_buy: 0 }], o),
    contractLines([{ ...own, contract_id: 1, contract_type: 'item_exchange', status: 'outstanding', issuer_id: ID, assignee_id: ID, start_location_id: null, end_location_id: null }], o),
  ];
  for (const l of lines) {
    assert.equal(JSON.stringify(l).includes(String(ID)), false, JSON.stringify(l));
    assert.equal((l[0] as { owner: string }).owner, S06.cell.none);
  }
  const c = lines[5]![0] as { issuer: string; assignee: string | null };
  assert.equal(c.issuer, S06.cell.none);
  assert.equal(c.assignee, null, 'the view draws a dash');
});

// ---- the tick survives a failed read; a re-shown tab exports nothing stale; places from listed owners only ---------------------------
test('page (review Q1): a failed read keeps the redraw timer, so the relative times move on at the next tick', async () => {
  const r = await pageRig();
  r.page.show('orders');
  await r.flush();
  const before = expiresTexts(r.main);
  const list = r.h.characters.list.bind(r.h.characters);
  let fail = true;
  r.h.characters.list = async () => { if (fail) throw new Error('host busy'); return list(); };
  await r.h.clock.advance(60_000);
  await r.flush();
  assert.equal(r.h.clock.pending, 1, 'the failed read armed the next tick');
  fail = false;
  r.h.clock.jump(5 * HOUR);
  await r.h.clock.advance(60_000);
  await r.flush();
  assert.notDeepEqual(expiresTexts(r.main), before, 'the next tick read and drew again');
  assert.equal(r.h.clock.pending, 1);
  r.page.stop();
});

test('page (review Q1): a tab shown again (or refreshed) exports nothing until its first read after that is drawn: its last lines may hold a hidden owner', async () => {
  const r = await pageRig();
  r.page.show('orders');
  await r.flush();
  assert.ok((await csvOf(r.page)).includes('Aster'), 'precondition: the Orders CSV holds A');
  r.page.show('jobs');
  await r.flush();
  r.h.characters.set([{ id: CHAR_B, name: 'Corva' }]);
  r.page.show('orders');
  assert.equal(r.page.exportView(), null, 'shown again, not yet read: no Export view (no CSV, no copy)');
  await r.flush();
  const csv = await csvOf(r.page);
  assert.ok(!csv.includes('Aster') && !holdsId(csv, CHAR_A), csv);
  // the guard's refresh: the shown lines are stale until the read that follows is drawn
  r.h.characters.set([{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }]);
  r.page.refresh();
  await r.flush();
  assert.ok((await csvOf(r.page)).includes('Aster'), 'precondition: A is listed again');
  r.h.characters.set([{ id: CHAR_B, name: 'Corva' }]);
  r.page.refresh();
  assert.equal(r.page.exportView(), null, 'refreshed, not yet drawn: no Export view');
  await r.flush();
  assert.ok(!(await csvOf(r.page)).includes('Aster'));
  r.page.stop();
});

test('page (review Q1): a place takes its structure name only from the rows of a listed owner', async () => {
  const SID = 1_035_000_000_001, HIDDEN = 93_000_777;
  const r = await pageRig((h) => {
    const o = h.db.raw.prepare("SELECT order_id FROM market_order WHERE owner_char_id = ? AND state = 'open' AND is_corporation = 0 LIMIT 1").get(CHAR_A) as { order_id: number };
    h.db.raw.prepare('UPDATE market_order SET location_id = ? WHERE order_id = ?').run(SID, o.order_id);
    h.db.raw.prepare('INSERT INTO structure (owner_char_id, structure_id, state, name, system_id, type_id, fetched_at, retry_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(HIDDEN, SID, 'ok', 'Hidden Fortizar', 30000142, 35833, T0, 0);
  });
  r.page.show('orders');
  await r.flush();
  const text = r.main.textContent;
  assert.ok(!text.includes('Hidden Fortizar'), `an unlisted owner's structure row names no place: ${text}`);
  assert.ok(text.includes(S06.cell.unknownPlace(SID)));
  r.h.db.raw.prepare('INSERT INTO structure (owner_char_id, structure_id, state, name, system_id, type_id, fetched_at, retry_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(CHAR_B, SID, 'ok', 'Corva Fortizar', 30000142, 35833, T0, 0);
  r.page.refresh();
  await r.flush();
  assert.ok(r.main.textContent.includes('Corva Fortizar'), 'a listed owner\'s row names it');
  r.page.stop();
});

// ---- a read in flight across a refresh draws nothing; Ctrl+C copies no stale line ----------------------------------------------------
for (const how of ['refresh', 'show again'] as const) {
  test(`page (review S): a read that started before a ${how} (its owner list still holds A, the guard has hidden it since) draws nothing and re-enables no export`, async () => {
    const r = await pageRig();
    r.h.characters.set([{ id: CHAR_B, name: 'Corva' }]);
    r.page.show('orders');
    await r.flush();
    assert.ok(!r.main.textContent.includes('Aster'), 'precondition: A is not listed, not drawn');
    // A is listed again; a read starts and holds after it read the host's list (A in it)
    r.h.characters.set([{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }]);
    const list = r.h.characters.list.bind(r.h.characters);
    const gate: { release: (() => void) | null } = { release: null };
    r.h.characters.list = async () => {
      const got = await list();
      if (gate.release === null) await new Promise<void>((done) => { gate.release = done; });
      return got;
    };
    r.page.refresh();
    await r.flush();
    assert.ok(gate.release, 'precondition: the read holds on the host\'s list');
    // the guard hides A and the tab is refreshed (or shown again); the held read (with A) ends before the new read starts (its timer has not fired)
    r.h.characters.set([{ id: CHAR_B, name: 'Corva' }]);
    if (how === 'refresh') r.page.refresh();
    else { r.page.show('jobs'); r.page.show('orders'); }
    gate.release!();
    for (let i = 0; i < 40; i++) await new Promise((x) => setImmediate(x));
    assert.ok(!r.main.textContent.includes('Aster'), `the held read drew nothing: ${r.main.textContent}`);
    assert.equal(r.page.exportView(), null, 'and enabled no Export view');
    await r.flush();
    assert.ok(r.page.exportView(), 'the new read is drawn');
    assert.ok(!r.main.textContent.includes('Aster') && !(await csvOf(r.page)).includes('Aster'));
    r.page.stop();
  });
}

test('page (review S): Ctrl+C between the guard\'s refresh (or a show) and the next draw copies nothing: the lines on screen may hold a hidden owner', async () => {
  const r = await pageRig();
  const written: string[] = [];
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (t: string) => { written.push(t); } } }, configurable: true, writable: true });
  const ctrl = (key: string): void => {
    const cell = byClass(r.main, 'as-cell').find((c) => c.getAttribute('role') === 'gridcell')!;
    const ev = { key, ctrlKey: true, target: cell, defaultPrevented: false, preventDefault() {} };
    for (const f of byClass(r.main, 'as-grid')[0]!.listeners.get('keydown') ?? []) f(ev as never);
  };
  const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise((x) => setImmediate(x)); };
  try {
    r.page.show('orders');
    await r.flush();
    ctrl('a');
    ctrl('c');
    await settle();
    assert.equal(written.length, 1, 'precondition: a drawn tab copies');
    assert.ok(written[0]!.includes('Aster'), 'precondition: the copy holds A');
    r.h.characters.set([{ id: CHAR_B, name: 'Corva' }]);
    r.page.refresh();
    ctrl('a');
    ctrl('c');
    await settle();
    assert.equal(written.length, 1, 'refreshed, not yet drawn: nothing copied');
    await r.flush();
    assert.equal(byClass(r.main, 'as-grid').length, 0, 'drawn: B has no order, so no table (and nothing of A) to copy from');
    // the copy comes back with the next draw (A listed again here, so the tab has rows)
    r.h.characters.set([{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }]);
    r.page.refresh();
    await r.flush();
    ctrl('a');
    ctrl('c');
    await settle();
    assert.equal(written.length, 2, 'drawn again: the copy works');
    // shown again: its last lines are on screen until the read after the show is drawn (A may have been hidden meanwhile)
    r.page.show('jobs');
    await r.flush();
    r.page.show('orders');
    ctrl('a');
    ctrl('c');
    await settle();
    assert.equal(written.length, 2, 'shown again, not yet drawn: nothing copied');
  } finally { delete (globalThis as { navigator?: unknown }).navigator; r.page.stop(); }
});

// ---- the table is drawn before layout (clientHeight 0) -----------------------------------------------------------------------------------
test('B1 table first render with clientHeight 0 draws a screenful, not 2 x OVERSCAN rows', () => {
  const { doc } = makeDom();
  const t = createTable(doc, { onSort: () => undefined }, { label: 'Test', columns: COLS });
  t.setData(100, (i): TCell[] => [{ text: `a${i}` }, { text: String(i) }, { text: `c${i}` }]);
  assert.ok(t.rowElements() > 25, `rows drawn: ${t.rowElements()}`);
});

test('B1 table draws again when the viewport gets its size after the first render (ResizeObserver)', () => {
  const watching: { nodes: unknown[]; f: () => void }[] = [];
  const g = globalThis as { ResizeObserver?: unknown };
  const had = g.ResizeObserver;
  g.ResizeObserver = class { w = { nodes: [] as unknown[], f: () => undefined as void }; constructor(f: () => void) { this.w.f = f; watching.push(this.w); } observe(n: unknown) { this.w.nodes.push(n); } disconnect() {} };
  try {
    const { doc } = makeDom();
    const t = createTable(doc, { onSort: () => undefined }, { label: 'Test', columns: COLS });
    const vp = t.root.childNodes[0]!;
    t.setData(500, (i): TCell[] => [{ text: `a${i}` }, { text: String(i) }, { text: `c${i}` }]);
    const before = t.rowElements();
    vp.clientHeight = 30 + 28 * 60;
    watching.filter((w) => w.nodes.includes(vp)).forEach((w) => w.f());
    assert.ok(t.rowElements() > before, `${before} -> ${t.rowElements()}`);
    assert.equal(t.rowElements(), 75);
  } finally { if (had === undefined) delete g.ResizeObserver; else g.ResizeObserver = had; }
});

test('I2 an active job whose end has passed reads Ready, with ready since, not "in under 1 min"', () => {
  const base: JobLine = { id: 1, activity: 'Manufacturing', blueprint: 'B', product: null, runs: null, place: 'P', status: 'active', endAt: NOW - 5 * HOUR, completedAt: null, owner: 'o', ownerSince: null };
  const r = renderJobs({ rows: [base, { ...base, id: 2, endAt: NOW + 2 * HOUR }], time: UTC }, false);
  assert.deepEqual(byClass(r.main, 'as-st').map((s) => s.textContent), ['Ready', 'Active']);
  const ends = byClass(r.main, 'as-cell').filter((c) => c.getAttribute('aria-colindex') === '7' && c.getAttribute('role') === 'gridcell').map((c) => c.textContent);
  assert.match(ends[0]!, /^ready since /);
  assert.equal(ends[1], 'in 2 h');
});

test('R5 table.stop() disconnects its ResizeObserver; the business page stop() stops every table it made', async () => {
  const live = new Set<object>();
  const g = globalThis as { ResizeObserver?: unknown };
  const had = g.ResizeObserver;
  g.ResizeObserver = class { constructor(_f: () => void) { live.add(this); } observe() {} disconnect() { live.delete(this); } };
  try {
    const { doc } = makeDom();
    const t = createTable(doc, { onSort: () => undefined }, { label: 'Test', columns: COLS });
    assert.equal(live.size, 1);
    t.stop();
    assert.equal(live.size, 0, 'disconnected');
    t.stop(); // twice is harmless
    const h = fakeHost({ start: T0 });
    const store = await openStore(h.db);
    const dom = makeDom();
    const main = dom.doc.createElement('div') as unknown as FakeNode;
    dom.root.appendChild(main);
    const page = createBusinessPage({ host: h, store, doc: dom.doc, shell: { main, announcer: { polite: () => {} } } as never, events: new EventBus() });
    for (const tab of ['orders', 'jobs', 'contracts', 'wallet']) page.show(tab as never);
    assert.ok(live.size >= 4, `tables observe: ${live.size}`);
    page.stop();
    assert.equal(live.size, 0, 'every table disconnected');
  } finally { if (had === undefined) delete g.ResizeObserver; else g.ResizeObserver = had; }
});

// ---- the contract items detail (S33, frames 4.2-4.5 and "Contract detail, gone") ----------------------------------------------------------
import { S33_M2 } from '../src/strings.js';
import type { ContractDetail } from '../src/view/contracts.js';

/** The first frame of the caption: 4.2 is drawn again for a corporation contract below it, and every frame twice (dark and light). */
const frame1 = (cap: string): Frame => board.frames.find((f) => f.caption.includes(cap))!;
const detailOf = (f: Frame): BNode => findAll(f.root, 'as-detail')[0]!;
function detailRig(rows: ContractLine[] = contractsOf(frame('4.1 · S33')).slice(0, 2)) {
  const { doc, main } = panel('Contracts');
  const body = doc.createElement('div');
  body.appendChild(main);
  const opened: ContractLine[] = [];
  let closed = 0;
  const view = createContractsView(doc, main, { onOpen: (c) => { opened.push(c); }, onCloseDetail: () => { closed++; } });
  view.render(cmodel(rows));
  const aside = (): FakeNode | undefined => body.childNodes.find((n) => n.getAttribute('class') === 'as-detail');
  /** Opens the first row (as Enter does) unless one is open, then draws `d` for it. */
  const put = (d: ContractDetail): void => {
    if (view.detailId() === null) keyOn(main, doc, byClass(main, 'as-grid')[0]!, 'Enter');
    view.setDetail({ ...d, id: view.detailId()! });
  };
  return { doc, main, body, view, opened, aside, closed: () => closed, rows, put };
}
const SHOW: ContractDetail = {
  id: 1, title: 'Drone swap', state: 'ok', note: null,
  give: [{ name: 'Hobgoblin II', quantity: 10, copy: false }], ask: [{ name: 'Nanite Repair Paste', quantity: 300, copy: false }],
};

test('S33 frame 4.2 (wide, no width known): the opened row gives aside.as-detail with the contract title, You give and You ask for, and no field list', () => {
  const r = detailRig();
  r.put(SHOW);
  assert.deepEqual(diffShapes(shapeOfBoard(detailOf(frame1('4.2 · S33'))), shapeOfFake(r.aside()!)), []);
  assert.equal(r.aside()!.getAttribute('aria-label'), 'Drone swap');
  assert.deepEqual(textsOf(r.aside()!), textsOf(detailOf(frame1('4.2 · S33'))));
});

test('S33 frame 4.5 (narrow sheet, 420 px): the rig is 420 px wide, so the sheet lists the eleven columns the frame shows; dt texts and values (but the times) equal the frame', () => {
  const f = frame('4.5 · S33');
  const r = detailRig();
  (r.body as { clientWidth: number }).clientWidth = 420;
  r.put(SHOW);
  assert.deepEqual(diffShapes(shapeOfBoard(detailOf(f)), shapeOfFake(r.aside()!)), []);
  const list = (n: FakeNode, tag: string): string[] => byClass(n, 'as-cfields')[0]!.childNodes.filter((c) => c.tagName === tag).map((c) => c.textContent);
  const blist = (tag: string): string[] => findAll(detailOf(f), 'as-cfields')[0]!.kids.filter((k) => k.tag === tag).map((k) => textsOf(k as never).join(''));
  assert.equal(list(r.aside()!, 'dt').length, 11);
  assert.deepEqual(list(r.aside()!, 'dt'), blist('dt'));
  assert.deepEqual(list(r.aside()!, 'dd').filter((_, i) => i !== 6 && i !== 7), blist('dd').filter((_, i) => i !== 6 && i !== 7));
  assert.equal(r.aside()!.getAttribute('aria-label'), 'Drone swap');
});

test('r3 re-review L2: the sheet shows the contract as the list has it now: a redraw with a changed line and setDetail show the new values', () => {
  const rows = contractsOf(frame('4.7 · S33'));
  const r = detailRig(rows);
  (r.body as { clientWidth: number }).clientWidth = 360;
  r.put({ ...SHOW, title: 'Hauling kit' });
  const dd = (n: FakeNode): string[] => byClass(n, 'as-cfields')[0]!.childNodes.filter((c) => c.tagName === 'dd').map((c) => c.textContent);
  const before = dd(r.aside()!);
  assert.equal(before[2], '0', 'Price as opened');
  r.view.render(cmodel(rows.map((c, i) => (i === 0 ? { ...c, price: 45_000_000, issuer: 'Somebody Else' } : c))));
  r.view.setDetail({ ...SHOW, title: 'Hauling kit', id: r.view.detailId()! });
  const after = dd(r.aside()!);
  assert.equal(after[0], 'Somebody Else');
  assert.equal(after[2], '45.0 M');
});

test('r3 re-review L3 (frame 4.10): an owner that needs re-authorising keeps the ! mark and the hidden text in the sheet, where the Owner column is hidden', () => {
  const f = frame('4.10 · S33');
  const rows = contractsOf(frame('4.7 · S33'));
  const r = detailRig([{ ...rows[0]!, ownerSince: SINCE }, ...rows.slice(1)]);
  (r.body as { clientWidth: number }).clientWidth = 360;
  r.put({ ...SHOW, title: 'Hauling kit' });
  const owner = byClass(r.aside()!, 'as-cfields')[0]!.childNodes.filter((c) => c.tagName === 'dd').at(-1)!;
  assert.equal(byClass(owner, 'as-attn').length, 1, 'the mark');
  assert.equal(byClass(owner, 'as-sr').length, 1, 'the hidden text');
  assert.equal(byClass(owner, 'as-attn')[0]!.getAttribute('aria-hidden'), 'true');
  assert.deepEqual(diffShapes(shapeOfBoard(detailOf(f)), shapeOfFake(r.aside()!)), []);
  const bowner = findAll(detailOf(f), 'as-cfields')[0]!.kids.filter((k) => k.tag === 'dd').at(-1)!;
  assert.deepEqual(textsOf(owner).map((t) => t.replace(/data from .*?:/, 'data from X:')), textsOf(bowner as never).map((t) => t.replace(/data from .*?:/, 'data from X:')));
});


test('S33 frame 4.3: while items_state is none the panel reads Loading items…', () => {
  const r = detailRig();
  r.put({ id: 1, title: 'Hauler spares', state: 'none', note: null, give: [], ask: [] });
  assert.deepEqual(diffShapes(shapeOfBoard(detailOf(frame('4.3 · S33'))), shapeOfFake(r.aside()!)), []);
  assert.equal(S33_M2.loading, 'Loading items…');
  assert.deepEqual(textsOf(r.aside()!).slice(-1), [S33_M2.loading]);
});

test('S33 frame 4.4: an error reads "Items could not be read: <reason>. Trying again later."; the gone frame has the ESI text and no retry line', () => {
  const r = detailRig();
  r.put({ id: 1, title: 'Minerals to hub', state: 'error', note: 'ESI error 503', give: [], ask: [] });
  assert.deepEqual(diffShapes(shapeOfBoard(detailOf(frame('4.4 · S33'))), shapeOfFake(r.aside()!)), []);
  assert.deepEqual(textsOf(r.aside()!).slice(-1), ['Items could not be read: ESI error 503. Trying again later.']);
  assert.equal(r.aside()!.getAttribute('aria-label'), 'Minerals to hub');
  r.put({ id: 1, title: 'Minerals to hub', state: 'gone', note: 'ESI error 404', give: [], ask: [] });
  const g = frame('Contract detail, gone');
  assert.deepEqual(diffShapes(shapeOfBoard(detailOf(g)), shapeOfFake(r.aside()!)), []);
  assert.deepEqual(textsOf(r.aside()!).slice(-1), ['Items could not be read: ESI no longer lists the items of this contract.']);
  assert.deepEqual(textsOf(r.aside()!).slice(-1), textsOf(detailOf(g)).slice(-1));
  assert.equal(byClass(r.aside()!, 'as-st').length, 1);
});

test('S33 detail: Enter and a double click open the row; Back, Close and Esc close it and give the focus back to the opening cell', () => {
  const r = detailRig();
  const grid = byClass(r.main, 'as-grid')[0]!;
  keyOn(r.main, r.doc, grid, 'Enter');
  assert.equal(r.opened.length, 1);
  assert.equal(r.view.detailId(), r.opened[0]!.id);
  assert.deepEqual(textsOf(r.aside()!).slice(-1), [S33_M2.loading], 'the panel opens at once, loading');
  assert.equal(r.aside()!.getAttribute('aria-label'), r.opened[0]!.title ?? 'Item exchange');
  const x = byClass(r.aside()!, 'as-detail-x')[0]!;
  x.click();
  assert.equal(r.aside(), undefined);
  assert.equal(r.view.detailId(), null);
  assert.equal(r.closed(), 1);
  byClass(r.main, 'as-cell').filter((c) => c.getAttribute('role') === 'gridcell')[1]!.fire('dblclick');
  assert.equal(r.opened.length, 2);
  byClass(r.aside()!, 'as-back')[0]!.click();
  assert.equal(r.aside(), undefined);
  keyOn(r.main, r.doc, grid, 'Enter');
  r.aside()!.fire('keydown', { key: 'Escape' } as never);
  assert.equal(r.aside(), undefined);
});

test('S33 detail: a copy shows the Blueprint copy mark, a side with no item is left out, items go in as text, the panel follows a re-render and goes with detach()', () => {
  const r = detailRig();
  r.put({ id: 1, title: '<b>x</b>', state: 'ok', note: null, give: [{ name: 'Rifter Blueprint', quantity: 1, copy: true }], ask: [] });
  assert.deepEqual(byClass(r.aside()!, 'as-sect-h').map((h) => textsOf(h)[0]), ['You give']);
  assert.ok(textsOf(r.aside()!).includes('Blueprint copy'));
  assert.equal(r.aside()!.getAttribute('aria-label'), '<b>x</b>');
  r.view.render(cmodel(r.rows));
  assert.ok(r.aside(), 'a re-render keeps the panel');
  r.view.render(cmodel([]));
  assert.equal(r.aside(), undefined, 'the contract is no longer in the rows (a hidden owner): the panel closes');
  r.view.render(cmodel(r.rows));
  r.put(SHOW);
  assert.ok(r.aside());
  r.view.detach();
  assert.equal(r.aside(), undefined, 'another tab opened');
});

function openRig(scope?: { members(view: never): number[] | null }) {
  return pageRig((h) => {
    const set = h.db.raw.prepare('UPDATE contract SET title = ?2 WHERE contract_id = ?1');
    set.run(501, 'Drone swap'); set.run(503, 'Hauler spares'); set.run(504, 'Minerals to hub'); set.run(505, 'Old one');
    h.db.raw.prepare("UPDATE contract SET items_state = 'ok' WHERE contract_id = 501 AND owner_char_id = ?1").run(CHAR_B);
    const ins = h.db.raw.prepare('INSERT INTO contract_item (owner_char_id, holder_id, contract_id, record_id, type_id, quantity, raw_quantity, is_included, is_singleton) VALUES (?1, ?1, 501, ?2, ?3, ?4, ?5, ?6, 0)');
    ins.run(CHAR_B, 1, 34, 10, null, 1);
    ins.run(CHAR_B, 2, 35, 300, null, 0);
    ins.run(CHAR_B, 3, 36, 1, -2, 1);
    h.db.raw.prepare("UPDATE contract SET items_state = 'error', items_note = 'ESI error 503' WHERE contract_id = 504").run();
    h.db.raw.prepare("UPDATE contract SET items_state = 'gone', items_note = 'ESI error 404' WHERE contract_id = 505").run();
  }, scope);
}
type Rig = Awaited<ReturnType<typeof openRig>>;
const asideOf = (r: Rig): FakeNode | undefined => r.body.childNodes.find((n) => n.getAttribute('class') === 'as-detail');
async function openByTitle(r: Rig, title: string): Promise<void> {
  const row = gridRows(r.main, 'Contracts').find((x) => textsOf(byClass(x, 'as-cell')[2]!)[0] === title)!;
  byClass(row, 'as-cell')[0]!.fire('dblclick');
  await r.flush();
}

test('page: a contract whose only ok owner is its ASSIGNEE (501: issuer A, assignee B) shows the lists swapped: give = not included, ask for = included; a copy is marked, nothing is asked', async () => {
  const r = await openRig();
  r.page.show('contracts');
  await r.flush();
  await openByTitle(r, 'Drone swap');
  const a = asideOf(r)!;
  assert.equal(a.getAttribute('aria-label'), 'Drone swap');
  assert.deepEqual(byClass(a, 'as-sect-h').map((h) => textsOf(h)[0]), ['You give', 'You ask for']);
  const lists = byClass(a, 'as-sect-l').map((l) => l.childNodes.map((li) => textsOf(li).join('|')));
  assert.deepEqual(lists, [['Pyerite|300'], ['Tritanium|10', 'Mexallon|Blueprint copy|1']]);
  assert.deepEqual(r.wanted, []);
  r.page.stop();
});

const itemsOf = (r: Rig): string[][] => byClass(asideOf(r)!, 'as-sect-l').map((l) => l.childNodes.map((li) => textsOf(li).join('|')));
const putItems = (r: Rig, owner: number, id: number, rows: Array<[number, number, number, number]>): void => {
  r.h.db.raw.prepare("UPDATE contract SET items_state = 'ok' WHERE contract_id = ?1 AND owner_char_id = ?2").run(id, owner);
  const ins = r.h.db.raw.prepare('INSERT INTO contract_item (owner_char_id, holder_id, contract_id, record_id, type_id, quantity, raw_quantity, is_included, is_singleton) VALUES (?1, ?1, ?2, ?3, ?4, ?5, NULL, ?6, 0)');
  rows.forEach(([rec, type, qty, inc]) => ins.run(owner, id, rec, type, qty, inc));
};

test('page: a contract whose ok owner is its ISSUER (502 row of A made A-issued) shows give = included, ask for = not included', async () => {
  const r = await openRig();
  r.h.db.raw.prepare("UPDATE contract SET title = 'Issued by A', issuer_id = ?1, assignee_id = 777 WHERE contract_id = 503").run(CHAR_A);
  putItems(r, CHAR_A, 503, [[1, 34, 5, 1], [2, 36, 7, 0]]);
  r.page.show('contracts');
  await r.flush();
  await openByTitle(r, 'Issued by A');
  assert.deepEqual(itemsOf(r), [['Tritanium|5'], ['Mexallon|7']]);
  r.page.stop();
});

test('page: both parties listed and ok: the ISSUER wins whichever owner comes first in the host list (deterministic)', async () => {
  for (const order of [[CHAR_A, CHAR_B], [CHAR_B, CHAR_A]]) {
    const r = await openRig();
    r.h.characters.set(order.map((id) => ({ id, name: id === CHAR_A ? 'Aster' : 'Corva' })));
    putItems(r, CHAR_A, 501, [[1, 34, 1, 1], [2, 36, 2, 0]]); // A is the issuer of 501
    r.page.show('contracts');
    await r.flush();
    await openByTitle(r, 'Drone swap');
    assert.deepEqual(itemsOf(r), [['Tritanium|1'], ['Mexallon|2']], `owners ${order.join(',')}: the issuer's view`);
    r.page.stop();
  }
});

test('page: a loan, and an ok read with no items, show one plain line; a row that no listed owner holds any more does not load forever', async () => {
  const NONE = 'This contract has no items to show.';
  const r = await openRig();
  r.h.db.raw.prepare("UPDATE contract SET contract_type = 'loan', title = 'A loan' WHERE contract_id = 503").run();
  r.h.db.raw.prepare("UPDATE contract SET title = 'Empty ok' WHERE contract_id = 504").run();
  r.h.db.raw.prepare("UPDATE contract SET items_state = 'ok' WHERE contract_id = 504").run();
  r.page.show('contracts');
  await r.flush();
  await openByTitle(r, 'A loan');
  assert.deepEqual(textsOf(asideOf(r)!).slice(-1), [NONE]);
  await openByTitle(r, 'Empty ok');
  assert.deepEqual(textsOf(asideOf(r)!).slice(-1), [NONE]);
  r.h.db.raw.prepare('DELETE FROM contract WHERE contract_id = 505').run();
  await openByTitle(r, 'Old one');
  assert.deepEqual(textsOf(asideOf(r)!).slice(-1), [NONE], 'no listed owner holds the row: not Loading items…');
  assert.deepEqual(r.wanted, []);
  r.page.stop();
});

test('page: a refresh while the items are still none asks once only (the open asked)', async () => {
  const r = await openRig();
  r.page.show('contracts');
  await r.flush();
  await openByTitle(r, 'Hauler spares');
  assert.deepEqual(r.wanted, [`${CHAR_A}:503`]);
  r.events.emit({ type: 'run-end', job: { kind: 'contracts', ownerCharId: CHAR_A } as never, result: 'ok' } as never);
  await r.flush();
  r.events.emit({ type: 'run-end', job: { kind: 'contract_items', ownerCharId: CHAR_B } as never, result: 'ok' } as never);
  await r.flush();
  assert.deepEqual(textsOf(asideOf(r)!).slice(-1), [S33_M2.loading]);
  assert.deepEqual(r.wanted, [`${CHAR_A}:503`], 'asked once');
  r.page.stop();
});

test('page: items_state none shows Loading items… and asks wantContractItems once; a contract_items run-end fills the open panel without a click', async () => {
  const r = await openRig();
  r.page.show('contracts');
  await r.flush();
  await openByTitle(r, 'Hauler spares');
  assert.deepEqual(textsOf(asideOf(r)!).slice(-1), [S33_M2.loading]);
  assert.deepEqual(r.wanted, [`${CHAR_A}:503`]);
  r.h.db.raw.prepare("UPDATE contract SET items_state = 'ok' WHERE contract_id = 503").run();
  r.h.db.raw.prepare('INSERT INTO contract_item (owner_char_id, holder_id, contract_id, record_id, type_id, quantity, raw_quantity, is_included, is_singleton) VALUES (?1, ?1, 503, 1, 34, 5, NULL, 1, 0)').run(CHAR_A);
  r.events.emit({ type: 'run-end', job: { kind: 'contract_items', ownerCharId: CHAR_A } as never, result: 'ok' } as never);
  await r.flush();
  assert.deepEqual(byClass(asideOf(r)!, 'as-sect-h').map((h) => textsOf(h)[0]), ['You give']);
  assert.deepEqual(r.wanted, [`${CHAR_A}:503`], 'asked once');
  r.page.stop();
});

test('S33 a 403: the stored note `refused` (and the older `ESI error 403`) reads "ESI refused access to the items of this contract."; a 404 stays "no longer lists"', () => {
  const r = detailRig();
  for (const note of ['refused', 'ESI error 403']) {
    r.put({ id: 1, title: 'Minerals to hub', state: 'gone', note, give: [], ask: [] });
    assert.deepEqual(textsOf(r.aside()!).slice(-1), ['Items could not be read: ESI refused access to the items of this contract.'], note);
  }
  r.put({ id: 1, title: 'Minerals to hub', state: 'gone', note: 'ESI error 404', give: [], ask: [] });
  assert.deepEqual(textsOf(r.aside()!).slice(-1), ['Items could not be read: ESI no longer lists the items of this contract.']);
});

test('page: a gone contract keeps its stored note: 403 (refused / ESI error 403) reads the refused text, 404 and an unknown note read the no-longer-lists text', async () => {
  const cases: Array<[string, string]> = [
    ['refused', 'Items could not be read: ESI refused access to the items of this contract.'],
    ['ESI error 403', 'Items could not be read: ESI refused access to the items of this contract.'],
    ['ESI error 404', 'Items could not be read: ESI no longer lists the items of this contract.'],
    ['something else', 'Items could not be read: ESI no longer lists the items of this contract.'],
  ];
  for (const [note, text] of cases) {
    const r = await pageRig((h) => {
      h.db.raw.prepare('UPDATE contract SET title = ?2 WHERE contract_id = ?1').run(505, 'Old one');
      h.db.raw.prepare("UPDATE contract SET items_state = 'gone', items_note = ?1 WHERE contract_id = 505").run(note);
    });
    r.page.show('contracts');
    await r.flush();
    await openByTitle(r, 'Old one');
    assert.deepEqual(textsOf(asideOf(r)!).slice(-1), [text], note);
    r.page.stop();
  }
});

test('page: error shows the reason and the retry line; gone shows the ESI text; neither asks again', async () => {
  const r = await openRig();
  r.page.show('contracts');
  await r.flush();
  await openByTitle(r, 'Minerals to hub');
  assert.deepEqual(textsOf(asideOf(r)!).slice(-1), ['Items could not be read: ESI error 503. Trying again later.']);
  await openByTitle(r, 'Old one');
  assert.deepEqual(textsOf(asideOf(r)!).slice(-1), ['Items could not be read: ESI no longer lists the items of this contract.']);
  assert.deepEqual(r.wanted, []);
  r.page.stop();
});

test('page: the panel goes when another tab opens, and when its owner is no longer listed', async () => {
  const r = await openRig();
  r.page.show('contracts');
  await r.flush();
  await openByTitle(r, 'Drone swap');
  assert.ok(asideOf(r));
  r.page.show('orders');
  assert.equal(asideOf(r), undefined);
  r.page.show('contracts');
  await r.flush();
  assert.equal(asideOf(r), undefined, 'a tab shown again starts closed');
  r.page.stop();
});

// ---- a narrowed scope on the business tabs ------------------------------------------------------------------------------------------
test('T6.4 Contracts under the scope of B: B\'s rows only (once), the detail panel still opens and fills', async () => {
  const r = await openRig({ members: (v: string) => (v === 'contracts' ? [CHAR_B] : null) } as never);
  r.page.show('contracts');
  await r.flush();
  byClass(r.main, 'as-seg')[0]!.childNodes[2]!.click();
  const cells = gridRows(r.main, 'Contracts').map((x) => byClass(x, 'as-cell').map((c) => textsOf(c)[0]));
  assert.equal(cells.length, 2, '501 and 502 from B\'s rows; none of A\'s own');
  assert.ok(cells.every((c) => c.at(-1) === 'Corva'));
  assert.equal(cells.filter((c) => c[5] === fmtIsk(2_000_000)).length, 1, '501 once');
  await openByTitle(r, 'Drone swap');
  assert.deepEqual(itemsOf(r), [['Pyerite|300'], ['Tritanium|10', 'Mexallon|Blueprint copy|1']], 'the items of B\'s read, under the narrowed scope');
  const csv = (await csvOf(r.page)).split('\n');
  assert.equal(csv.length, 1 + 2, 'the CSV follows the scope: the header and the two rows shown');
  r.page.stop();
});

test('T6.4 Orders under a scope: Closed rows and the footer follow the members; the owner list of the filter still holds every listed character', async () => {
  const seed = (h: ReturnType<typeof fakeHost>): void => {
    const ins = h.db.raw.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, price, is_buy, volume_remain, volume_total, issued_at, state, duration, escrow, is_corporation, region_id, first_seen_at, last_seen_at)
      VALUES (?, ?, ?, 34, ?, 1000, 0, 5, 5, ?, ?, 90, NULL, 0, NULL, 1, 1)`);
    ins.run(CHAR_A, CHAR_A, 9001, JITA, T0 - 30 * HOUR, 'expired');
    ins.run(CHAR_A, CHAR_A, 9002, JITA, T0 - 40 * HOUR, 'cancelled');
  };
  const rows = (r: { main: FakeNode }): number => byClass(r.main, 'as-row').filter((x) => x.getAttribute('class') === 'as-row').length;
  const run = async (members: number[] | null) => {
    const r = await pageRig(seed, { members: (v: string) => (v === 'orders' ? members : null) } as never);
    r.page.show('orders');
    await r.flush();
    const open = rows(r), foot = byClass(r.main, 'as-foot').map((f) => textsOf(f).join('|'));
    (byClass(r.main, 'as-seg')[0]!.childNodes[3] as FakeNode).click();
    const closed = rows(r);
    r.page.stop();
    return { open, foot, closed };
  };
  const all = await run(null), a = await run([CHAR_A]), b = await run([CHAR_B]);
  assert.deepEqual([all.open, all.closed], [5, 4]);
  assert.deepEqual([a.open, a.closed, a.foot], [all.open, all.closed, all.foot], 'every order is A\'s: the scope of A changes nothing');
  assert.deepEqual([b.open, b.closed, b.foot], [0, 0, []], 'the scope of B holds no order: no row, no footer');
});

// The stored notes of the items run are codes; the panel says them in words (reasonText), never raw.
test('M-4: timeout, malformed answer and store error read in words; ESI error 503 stays as the board says', () => {
  const r = detailRig();
  const line = (note: string | null): string => { r.put({ id: 1, title: 'T', state: 'error', note, give: [], ask: [] }); return textsOf(r.aside()!).slice(-1)[0]!; };
  assert.equal(line('timeout'), 'Items could not be read: ESI did not answer in time. Trying again later.');
  assert.equal(line('malformed answer'), "Items could not be read: ESI's answer could not be read. Trying again later.");
  assert.equal(line('store error'), 'Items could not be read: EVE-Cyno could not store them. Trying again later.');
  assert.equal(line('ESI error 503'), 'Items could not be read: ESI error 503. Trying again later.');
  assert.equal(line(null), 'Items could not be read: ESI error. Trying again later.');
});

// A re-read that drops the open contract closes its panel; the focus that was in the panel goes to the grid, not nowhere.
test('L-3: the panel with the focus closes on a re-read that drops its contract, and the focus lands in the grid', () => {
  const r = detailRig();
  r.put(SHOW);
  const close = byClass(r.aside()!, 'as-detail-x')[0]!;
  close.focus();
  assert.equal(r.doc.activeElement, close);
  r.view.render(cmodel(r.rows.slice(1))); // the open contract (id 1) is gone, another stays
  assert.equal(r.aside(), undefined);
  assert.ok(r.doc.activeElement, 'the focus is not null');
  assert.equal(byClass(r.main, 'as-grid')[0]!.contains(r.doc.activeElement) || r.doc.activeElement === byClass(r.main, 'as-grid')[0], true);
});

// The same, when no row is left: the focus goes to the checked Show radio, not nowhere.
test('FL-8: the panel with the focus closes on a re-read that empties the list, and the focus lands on the checked Show radio', () => {
  const r = detailRig();
  r.put(SHOW);
  const close = byClass(r.aside()!, 'as-detail-x')[0]!;
  close.focus();
  r.view.render(cmodel([]));
  assert.equal(r.aside(), undefined);
  const active = r.doc.activeElement;
  assert.ok(active, 'the focus is not null');
  assert.equal(active!.getAttribute('role'), 'radio');
  assert.equal(active!.getAttribute('aria-checked'), 'true');
});

test('r3 H1 S33 frame 4.9 (narrow sheet): the opened contract lists the eleven columns the narrow table leaves out, with the table headings; the wide panel has no list', () => {
  const f = frame('4.9 · S33');
  const rows = contractsOf(frame('4.7 · S33'));
  const rig = (width: number) => {
    const r = detailRig(rows);
    (r.body as { clientWidth: number }).clientWidth = width;
    r.put({ ...SHOW, title: 'Hauling kit' });
    return r;
  };
  const narrow = rig(360);
  assert.deepEqual(diffShapes(shapeOfBoard(detailOf(f)), shapeOfFake(narrow.aside()!)), []);
  const dts = (n: FakeNode): string[] => byClass(n, 'as-cfields')[0]!.childNodes.filter((c) => c.tagName === 'dt').map((c) => c.textContent);
  const want = findAll(detailOf(f), 'as-cfields')[0]!.kids.filter((k) => k.tag === 'dt').map((k) => textsOf(k as never).join(''));
  assert.deepEqual(dts(narrow.aside()!), want);
  assert.deepEqual(want, ['Issuer', 'Assignee', 'Price', 'Reward', 'Collateral', 'Volume', 'Issued', 'Expires', 'From', 'To', 'Owner']);
  const dds = (n: FakeNode): string[] => byClass(n, 'as-cfields')[0]!.childNodes.filter((c) => c.tagName === 'dd').map((c) => c.textContent);
  const wantDd = findAll(detailOf(f), 'as-cfields')[0]!.kids.filter((k) => k.tag === 'dd').map((k) => textsOf(k as never).join(''));
  assert.deepEqual(dds(narrow.aside()!).filter((_, i) => i !== 6 && i !== 7), wantDd.filter((_, i) => i !== 6 && i !== 7), 'values equal the table cells (Issued and Expires are times)');
  const wide = detailRig(rows);
  (wide.body as { clientWidth: number }).clientWidth = 1280;
  wide.put(SHOW);
  assert.deepEqual(diffShapes(shapeOfBoard(detailOf(frame1('4.2 · S33'))), shapeOfFake(wide.aside()!)), [], 'the wide panel is the 4.2 frame');
  assert.equal(byClass(rig(0).aside()!, 'as-cfields').length, 0, 'no width known: no list');
});
