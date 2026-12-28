// The History view (S27 chart and table, S28) on the fake DOM against the frames of board-history: S27 1 year (daily), 7 days with Wallet off, the table,
// the narrow chart, the daily point and the daily partial point, and both S28 frames. The view is fed with buckets built here, then its tree is compared with the
// frame's `.as-hist`: tag, classes (board-only `bd-*` dropped), ids, roles and aria-* with their values, nesting, and the texts of the head and the notes.
//
// Board facts the comparison has to allow for:
//  - The `svg` is compared as an element only: its gridlines, labels, path and points depend on the data. Their class sets and counts are checked in the tests below.
//  - The frames draw the note `Older than 90 days: one point a day.` under 1 year. By decision (divergence.md) 1 year and All are daily for the
//    whole range and have no boundary, so the note shows only on a range that spans it (7, 30, 90 days). The shape tests take that note off the board frames; `the note` test
//    checks both cases.
//  - The frames' older hourly tooltips (7 days) have no both-bases line; the port adds it (divergence.md). The frames of the daily points carry it.
//  - The table frame draws times as text; the view draws `<time>` for an hour. The shape is compared without `<time>`, the row texts and titles in their own tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, frameByCaption, findAll, textsOf, shapeOfBoard, shapeOfFake, diffShapes, type BNode, type Frame, type Shape } from './helpers/boards.js';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { createHistoryView, tipCenter, niceScale, timeTicks, axisLabels, zonedMidnight, RANGES, type HistoryModel, type HistoryView } from '../src/view/history.js';
import { bucketize, dayLabel, type HistBucket, type HistPoint } from '../src/logic/history.js';
import { bothBases, type TimeOpts } from '../src/logic/format.js';
import { S27, S28, S23 } from '../src/strings.js';
import { LINE_KEYS } from '../src/view/worth.js';
import type { LineKey } from '../src/logic/worth.js';

const board = loadBoard('history');
const frame = (cap: string): Frame => frameByCaption(board, cap);
const histOf = (f: Frame): BNode => findAll(f.root, 'as-hist')[0]!;
const H = 3_600_000, DAY = 86_400_000;
const ALL_ON: Record<LineKey, boolean> = { items: true, wallet: true, sellOrders: true, escrow: true, contracts: true };
const NOW = Date.UTC(2026, 10, 3, 15, 0);
const LOCAL: TimeOpts = { basis: 'local', now: NOW, timeZone: 'UTC' };

// ---- builders -------------------------------------------------------------------------------------------------------------------------
function bucket(start: number, kind: 'hour' | 'day', total: number, o: { missing?: number; items?: number; priced?: number; lines?: Partial<Record<LineKey, number | null>> } = {}): HistBucket {
  return {
    start, kind, missing: o.missing ?? 0,
    lines: { items: total, wallet: null, sellOrders: null, escrow: null, contracts: null, ...o.lines },
    counts: { items: { items: o.items ?? 100, priced: o.priced ?? 96 }, sellOrders: { items: 0, priced: 0 }, contracts: { items: 0, priced: 0 } },
  };
}
const walk = (n: number, base: number): number => 400e9 + Math.sin(n / 7) * 5e9 + base;
function hourly(n: number, partial: readonly number[] = []): HistBucket[] {
  const first = Math.floor(NOW / H) * H - (n - 1) * H;
  return Array.from({ length: n }, (_, i) => bucket(first + i * H, 'hour', walk(i, 0), { missing: partial.includes(i) ? 2 : 0 }));
}
function daily(n: number, partial: readonly number[] = []): HistBucket[] {
  const first = Math.floor(NOW / DAY) * DAY - (n - 1) * DAY;
  return Array.from({ length: n }, (_, i) => bucket(first + i * DAY, 'day', walk(i, 0), { missing: partial.includes(i) ? 2 : 0 }));
}
function model(o: Partial<HistoryModel> & { buckets: readonly HistBucket[] }): HistoryModel {
  return { range: '7d', on: { ...ALL_ON }, view: 'chart', boundary: null, appliedDays: 90, firstPointAt: o.buckets[0]?.start ?? null, pointCount: o.buckets.length, historyHours: o.pointCount ?? o.buckets.length, time: LOCAL, width: 1000, ...o };
}
interface Rig { view: HistoryView<FakeNode>; log: { range: string[]; lines: Array<Record<LineKey, boolean>>; view: string[]; said: string[] }; doc: ReturnType<typeof makeDom>['doc'] }
function rig(m: HistoryModel): Rig {
  const { doc } = makeDom();
  const log = { range: [] as string[], lines: [] as Array<Record<LineKey, boolean>>, view: [] as string[], said: [] as string[] };
  const view = createHistoryView(doc, { onRange: (r) => log.range.push(r), onLines: (o) => log.lines.push(o), onView: (v) => log.view.push(v), announce: (t) => log.said.push(t) }) as unknown as HistoryView<FakeNode>;
  view.setModel(m);
  return { view, log, doc };
}
const ptip = (v: HistoryView<FakeNode>): FakeNode | undefined => byClass(v.root, 'as-ptip')[0];
const tipLines = (v: HistoryView<FakeNode>): string[] => textsOf(ptip(v)!);

// ---- shapes ---------------------------------------------------------------------------------------------------------------------------
const without = (s: Shape, tag: string): Shape => ({ ...s, kids: s.kids.filter((k) => k.tag !== tag).map((k) => without(k, tag)) });
/** The svg as an element only. */
const noSvgKids = (s: Shape): Shape => (s.tag === 'svg' ? { ...s, kids: [] } : { ...s, kids: s.kids.map(noSvgKids) });
function cutRows(s: Shape, n: number): Shape {
  const rows = s.kids.filter((k) => k.cls.includes('as-row') && !k.cls.includes('as-head'));
  return { ...s, kids: s.kids.filter((k) => !rows.includes(k) || rows.indexOf(k) < n).map((k) => cutRows(k, n)) };
}
/** The board's note `Older than <d> days` taken off (shown only where the range spans the boundary). */
function noOlderNote(n: BNode): BNode {
  const kids = n.kids.filter((k) => !(k.tag === 'p' && textsOf(k)[0]?.startsWith('Older than')));
  return { ...n, kids: kids.map(noOlderNote) };
}
const boardShape = (f: Frame): Shape => noSvgKids(without(shapeOfBoard(noOlderNote(histOf(f))), 'time-never'));
const fakeShape = (n: FakeNode): Shape => noSvgKids(without(shapeOfFake(n), 'time'));
const headTexts = (n: BNode | FakeNode): string[] => textsOf(('tagName' in n ? byClass(n, 'as-hhead')[0]! : findAll(n, 'as-hhead')[0]!) as never);
const noteTexts = (n: BNode | FakeNode): string[] => textsOf(('tagName' in n ? byClass(n, 'as-wnotes')[0]! : findAll(n, 'as-wnotes')[0]!) as never).filter((t) => !t.startsWith('Older than'));

test('the board has the frames the tests rely on', () => {
  for (const c of ['S27 1 year', 'S27 7 days, Wallet', 'S27 Show as table', 'S27 Narrow', 'S27 Daily point focused', 'S27 a daily partial', 'S27 gap', 'S28 Not enough', 'S28 Narrow', 'S28 Short range']) assert.ok(frame(c));
});

// ---- S27 chart frames -----------------------------------------------------------------------------------------------------------------
test('S27 1 year: the chart with a focused point equals the frame (shape and texts)', () => {
  const r = rig(model({ range: '1y', buckets: daily(365, [360, 361, 362, 363, 364]) }));
  r.view.chart.fire('focus');
  for (let i = 0; i < 6; i++) r.view.chart.fire('keydown', { key: 'ArrowLeft' }); // the frame focuses a point that is not partial
  assert.deepEqual(diffShapes(boardShape(frame('S27 1 year')), fakeShape(r.view.root)), []);
  assert.deepEqual(headTexts(r.view.root), headTexts(histOf(frame('S27 1 year'))));
  assert.deepEqual(noteTexts(r.view.root), noteTexts(histOf(frame('S27 1 year'))));
});

test('S27 7 days, Wallet off: every hourly point drawn, partial points hollow, focus on a partial point', () => {
  const buckets = hourly(169, [20, 100, 101, 140, 160]);
  const on = { ...ALL_ON, wallet: false };
  const r = rig(model({ range: '7d', on, buckets }));
  r.view.chart.fire('focus');
  assert.deepEqual(diffShapes(boardShape(frame('S27 7 days, Wallet')), fakeShape(r.view.root)), []);
  assert.deepEqual(headTexts(r.view.root), headTexts(histOf(frame('S27 7 days, Wallet'))));
  const circles = elements(r.view.chart).filter((n) => n.tagName === 'circle' && n.getAttribute('class') === 'as-cp');
  assert.equal(circles.length, 169, 'a dot per point in 7 days (the focus ring is an .as-cf circle, not a dot)');
  assert.equal(circles.filter((c) => c.hasAttribute('data-partial')).length, 5);
  assert.ok(circles.filter((c) => c.hasAttribute('data-partial')).every((c) => c.getAttribute('r') === '3.2'));
});

test('S27 narrow (30 days): the chart redraws at the pane width and takes no tooltip before it has focus', () => {
  const r = rig(model({ range: '30d', width: 330, buckets: hourly(720, [100, 300, 400, 500, 650]) }));
  assert.deepEqual(diffShapes(boardShape(frame('S27 Narrow')), fakeShape(r.view.root)), []);
  assert.deepEqual(headTexts(r.view.root), headTexts(histOf(frame('S27 Narrow'))));
  assert.equal(elements(r.view.chart).find((n) => n.tagName === 'svg')!.getAttribute('viewBox'), '0 0 330 220');
  assert.equal(ptip(r.view), undefined);
  const wide = rig(model({ range: '30d', width: 900, buckets: hourly(720) }));
  assert.equal(elements(wide.view.chart).find((n) => n.tagName === 'svg')!.getAttribute('viewBox'), '0 0 1000 300');
});

test('S27 daily point focused (T1.1): `<date> (UTC day) · <isk> ISK · <p> % priced`, then the both-bases line; the frame shape', () => {
  const d = Date.UTC(2026, 5, 16);
  const buckets = [...daily(60).map((b, i) => ({ ...b, start: d - (60 - i) * DAY })), bucket(d, 'day', 366.8e9, { items: 100, priced: 94 }), bucket(d + DAY, 'day', 367e9)];
  const r = rig(model({ range: '1y', buckets, time: { basis: 'local', now: NOW, timeZone: 'Europe/Warsaw' } }));
  r.view.chart.fire('focus');
  r.view.chart.fire('keydown', { key: 'ArrowLeft' });
  const f = frame('S27 Daily point focused');
  assert.deepEqual(diffShapes(boardShape(f), fakeShape(r.view.root)), []);
  const want = textsOf(findAll(f.root, 'as-ptip')[0]!);
  assert.deepEqual(tipLines(r.view).slice(0, -1), want.slice(0, -1));
  assert.equal(tipLines(r.view).at(-1), bothBases(d, 'local', 'Europe/Warsaw'));
  assert.equal(tipLines(r.view)[0], '16 Jun (UTC day) · 366.8 B ISK · 94 % priced');
  assert.deepEqual(r.log.said.at(-1), want[0], 'the polite region reads the first line (the frame\'s .as-sr)');
  assert.equal(textsOf(findAll(f.root, 'as-sr')[0]!)[0], want[0]);
});

test('S27 a daily partial point (T1.1): hollow, with the Partial line for the UTC day above the both-bases line', () => {
  const d = Date.UTC(2026, 5, 16);
  const buckets = [...daily(30).map((b, i) => ({ ...b, start: d - (30 - i) * DAY })), bucket(d, 'day', 366.8e9, { missing: 2, items: 100, priced: 94 }), bucket(d + DAY, 'day', 367e9)];
  const r = rig(model({ range: '1y', buckets }));
  r.view.chart.fire('focus');
  r.view.chart.fire('keydown', { key: 'ArrowLeft' });
  const f = frame('S27 a daily partial');
  assert.deepEqual(diffShapes(boardShape(f), fakeShape(r.view.root)), []);
  const want = textsOf(findAll(f.root, 'as-ptip')[0]!);
  assert.deepEqual(tipLines(r.view).slice(0, -1), want.slice(0, -1));
  assert.equal(tipLines(r.view).at(-1), bothBases(d, 'local', 'UTC'));
  const partial = elements(r.view.chart).filter((n) => n.tagName === 'circle' && n.hasAttribute('data-partial'));
  assert.equal(partial.length, 1, 'only the partial point is drawn in 1 year; it is hollow (CSS .as-cp[data-partial])');
});

test('S27 an hourly partial point adds `Partial: <n> characters had no update in this hour.`; one character reads singular', () => {
  const buckets = hourly(30, [28]);
  const r = rig(model({ range: '7d', buckets }));
  r.view.chart.fire('focus');
  r.view.chart.fire('keydown', { key: 'ArrowLeft' });
  const t = tipLines(r.view);
  assert.equal(t.length, 3);
  assert.equal(t[1], 'Partial: 2 characters had no update in this hour.');
  assert.equal(t[2], bothBases(buckets[28]!.start, 'local', 'UTC'));
  assert.equal(S27.partialHour('1', true), 'Partial: 1 character had no update in this hour.');
  assert.equal(S27.partialDay('1', true), 'Partial: 1 character had no update on this UTC day.');
});

// ---- S28 ------------------------------------------------------------------------------------------------------------------------------
test('S28 too short: the frame (title, icon, `Not enough history yet`, the first point\'s time); no ranges, no toggles, no notes', () => {
  for (const [cap, width] of [['S28 Not enough', 1000], ['S28 Narrow', 330]] as const) {
    const first = Date.UTC(2026, 10, 3, 13, 20);
    const r = rig(model({ range: '7d', buckets: [bucket(first, 'hour', 400e9)], pointCount: 1, firstPointAt: first, width }));
    const f = frame(cap);
    assert.deepEqual(diffShapes(without(shapeOfBoard(histOf(f)), 'time-never'), shapeOfFake(r.view.root)), [], cap);
    assert.deepEqual(textsOf(r.view.root), textsOf(histOf(f)), cap);
  }
  const utc = rig(model({ buckets: [], pointCount: 0, firstPointAt: Date.UTC(2026, 10, 3, 13, 20), time: { basis: 'utc', now: NOW, timeZone: 'Europe/Warsaw' } }));
  assert.equal(textsOf(byClass(utc.view.root, 'as-empty')[0]!).at(-1), 'Assets adds a point after each asset update, about once an hour. The first point is from 13:20 UTC.');
  assert.equal(S28.title, 'Not enough history yet');
});

// A short range of a longer history: fewer than two points in the range while the whole history has more. The title stays with the Range
// control (no swap button: nothing to swap), then the S28 text with the first point of the history. The board has the frame `S28 Short range ...`.
test('S28 short range of a long history: the frame (title, Range control, no swap button, icon, text with the first point)', () => {
  const first = Date.UTC(2026, 9, 1, 13, 20);
  const r = rig(model({ range: '7d', buckets: [], pointCount: 0, historyHours: 960, firstPointAt: first, width: 1000 }));
  const f = frame('S28 Short range');
  assert.deepEqual(diffShapes(without(shapeOfBoard(histOf(f)), 'time-never'), shapeOfFake(r.view.root)), []);
  assert.deepEqual(textsOf(r.view.root), textsOf(histOf(f)));
  assert.equal(r.view.radios['7d'].getAttribute('aria-checked'), 'true');
  assert.equal(byClass(r.view.root, 'as-hswap').length, 0, 'no swap button');
});

// ---- the table ------------------------------------------------------------------------------------------------------------------------
test('S27 Show as table (30 days): the grid equals the frame (head and first rows), newest first, partial hours tagged', () => {
  const buckets = hourly(720, [14, 400]);
  const r = rig(model({ range: '30d', view: 'table', buckets }));
  const f = frame('S27 Show as table');
  const want = cutRows(boardShape(f), 2), got = cutRows(fakeShape(r.view.root), 2);
  assert.deepEqual(diffShapes(want, got), []);
  assert.deepEqual(headTexts(r.view.root), headTexts(histOf(f)));
  assert.deepEqual(noteTexts(r.view.root), noteTexts(histOf(f)));
  const head = byClass(r.view.root, 'as-head')[0]!;
  assert.deepEqual(byClass(head, 'as-hc').map((c) => c.textContent), ['Time', 'Total', 'Items', 'Wallet', 'Sell orders', 'Buy escrow', 'Contracts', 'Priced']);
  assert.equal(byClass(r.view.root, 'as-grid')[0]!.getAttribute('aria-rowcount'), '721');
  // Every column has a floor that holds its heading with the sort mark and an amount; the table scrolls sideways below them (`as-hs`).
  const cols = byClass(r.view.root, 'as-grid')[0]!.getAttribute('style')!;
  assert.equal(cols.split(';')[0], '--as-cols:150px minmax(64px,1fr) minmax(64px,1fr) minmax(64px,1fr) minmax(98px,1fr) minmax(91px,1fr) minmax(84px,1fr) 72px');
  assert.equal(cols.split(';')[0], findAll(histOf(f), 'as-grid')[0]!.attrs.style!.split(';')[0], 'the board has the same tracks');
  const rows = byClass(r.view.root, 'as-row').filter((x) => !byClass(x, 'as-hc').length);
  const times = rows.map((x) => byClass(x, 'as-cell')[0]!);
  assert.equal(times[0]!.textContent, '15:00', 'newest first');
  const cells = byClass(rows[0]!, 'as-cell');
  assert.equal(cells[1]!.getAttribute('title'), `${Math.round(buckets.at(-1)!.lines.items!).toLocaleString('en-US')} ISK`);
  assert.equal(cells[7]!.textContent, '96 %');
  assert.equal(cells[3]!.textContent, '–', 'a line with no data is a dash, never 0');
});

test('S27 table: a partial hour carries the tag with the hour text; a daily row reads `(UTC day)` in both bases', () => {
  for (const basis of ['local', 'utc'] as const) {
    const t: TimeOpts = { basis, now: NOW, timeZone: 'Pacific/Auckland' };
    const day = Date.UTC(2026, 8, 3);
    const r = rig(model({ range: '1y', view: 'table', time: t, buckets: [bucket(day, 'day', 1e9, { missing: 1 }), bucket(day + DAY, 'day', 2e9)] }));
    const rows = byClass(r.view.root, 'as-row').filter((x) => !byClass(x, 'as-hc').length);
    const first = byClass(rows[1]!, 'as-cell')[0]!;
    assert.equal(first.textContent, '3 Sep (UTC day) Partial', basis);
    assert.equal(byClass(first, 'as-tag')[0]!.getAttribute('title'), 'Partial: 1 character had no update on this UTC day.');
    assert.equal(first.getAttribute('title'), bothBases(day, basis, 'Pacific/Auckland'));
    assert.equal(byClass(rows[0]!, 'as-cell')[0]!.textContent, '4 Sep (UTC day)');
    assert.equal(byClass(r.view.root, 'as-hc')[0]!.textContent, basis === 'utc' ? 'Time (UTC)' : 'Time');
  }
  const r = rig(model({ range: '7d', view: 'table', buckets: hourly(20, [19]) }));
  const first = byClass(byClass(r.view.root, 'as-row').filter((x) => !byClass(x, 'as-hc').length)[0]!, 'as-cell')[0]!;
  assert.equal(first.textContent, '15:00 Partial');
  assert.equal(byClass(first, 'as-tag')[0]!.getAttribute('data-tone'), 'warn');
  assert.equal(byClass(first, 'as-tag')[0]!.getAttribute('title'), 'Partial: 2 characters had no update in this hour.');
});

// ---- the day label -------------------------------------------------------------------------------------------------------------
test('RF4 a daily point says UTC day in both bases and in any zone; its date is the UTC date', () => {
  const day = Date.UTC(2026, 8, 3);
  for (const timeZone of ['Pacific/Auckland', 'Asia/Kolkata', 'America/Los_Angeles']) {
    for (const basis of ['local', 'utc'] as const) {
      const r = rig(model({ range: '1y', time: { basis, now: NOW, timeZone }, buckets: [bucket(day - DAY, 'day', 1e9), bucket(day, 'day', 2e9)] }));
      r.view.chart.fire('focus');
      assert.equal(tipLines(r.view)[0], '3 Sep (UTC day) · 2.0 B ISK · 96 % priced', `${timeZone} ${basis}`);
      assert.equal(r.view.pointText(0), '2 Sep (UTC day) · 1.0 B ISK · 96 % priced');
    }
  }
  assert.equal(dayLabel(day, NOW), '3 Sep');
});

// ---- chart parts ----------------------------------------------------------------------------------------------------------------------
test('the boundary line and the note `Older than <d> days: one point a day.` show only where the range spans the window', () => {
  const classes = (m: HistoryModel): string[] => elements(rig(m).view.chart).map((n) => n.getAttribute('class') ?? '');
  const buckets = [...daily(40).map((b, i) => ({ ...b, start: NOW - (60 - i) * DAY })), ...hourly(48)];
  const span = model({ range: '90d', buckets, boundary: NOW - 30 * DAY, appliedDays: 30 });
  assert.ok(classes(span).includes('as-cb'));
  assert.deepEqual(textsOf(byClass(rig(span).view.root, 'as-wnotes')[0]!).at(-1), 'Older than 30 days: one point a day.');
  const oneYear = model({ range: '1y', buckets: daily(365), boundary: null });
  assert.ok(!classes(oneYear).includes('as-cb'));
  assert.equal(textsOf(byClass(rig(oneYear).view.root, 'as-wnotes')[0]!).length, 2);
  assert.equal(S27.notes.older('90'), 'Older than 90 days: one point a day.');
  assert.equal(S27.notes.now, 'Shows the characters in EVE-Cyno now. A removed character\'s history is deleted with it.');
});

test('the chart group, the ranges and the toggles: roles, names, values and callbacks', () => {
  const r = rig(model({ range: '30d', buckets: [bucket(NOW - H, 'hour', 400e9, { lines: { items: 398.1e9, wallet: 9.8e9, sellOrders: 3.2e9, escrow: 1.1e9, contracts: 125.4e6 } }), bucket(NOW, 'hour', 401e9, { lines: { items: 398.1e9, wallet: 9.8e9, sellOrders: 3.2e9, escrow: 1.1e9, contracts: 125.4e6 } })] }));
  const chart = r.view.chart;
  assert.equal(chart.getAttribute('tabindex'), '0');
  assert.equal(chart.getAttribute('role'), 'group');
  assert.equal(chart.getAttribute('aria-label'), 'Value over time');
  assert.equal(elements(chart).find((n) => n.tagName === 'svg')!.getAttribute('aria-hidden'), 'true');
  const seg = byClass(r.view.root, 'as-seg')[0]!;
  assert.equal(seg.getAttribute('role'), 'radiogroup');
  assert.equal(seg.getAttribute('aria-label'), 'Range');
  assert.deepEqual(RANGES.map((k) => r.view.radios[k].textContent), ['7 days', '30 days', '90 days', '1 year', 'All']);
  assert.deepEqual(RANGES.map((k) => r.view.radios[k].getAttribute('aria-checked')), ['false', 'true', 'false', 'false', 'false']);
  assert.deepEqual(RANGES.map((k) => r.view.radios[k].getAttribute('tabindex')), ['-1', '0', '-1', '-1', '-1']);
  assert.deepEqual(LINE_KEYS.map((k) => r.view.toggles[k].textContent), ['Items 398.1 B', 'Wallet 9.8 B', 'Sell orders 3.2 B', 'Buy escrow 1.1 B', 'Contracts 125.4 M']);
  assert.equal(r.view.toggles.sellOrders.getAttribute('title'), S23.lineTips.sellOrders);
  r.view.radios['90d'].click();
  r.view.toggles.wallet.click();
  r.view.swap.click();
  assert.deepEqual(r.log.range, ['90d']);
  assert.deepEqual(r.log.lines, [{ ...ALL_ON, wallet: false }]);
  assert.deepEqual(r.log.view, ['table']);
  assert.equal(r.view.swap.textContent, 'Show as table');
  r.view.radios['30d'].fire('keydown', {}); // no key: nothing happens
  const seg2 = byClass(r.view.root, 'as-seg')[0]!;
  const e = seg2.fire('keydown', { key: 'ArrowRight' });
  assert.equal(e.defaultPrevented, true);
  assert.deepEqual(r.log.range, ['90d', '90d']);
});

test('L-10: two quick Range arrow presses before the read lands move one step each; the landed model takes over', () => {
  const buckets = hourly(10);
  const r = rig(model({ range: '7d', buckets }));
  const seg = byClass(r.view.root, 'as-seg')[0]!;
  seg.fire('keydown', { key: 'ArrowRight' });
  seg.fire('keydown', { key: 'ArrowRight' });
  assert.deepEqual(r.log.range, ['30d', '90d']);
  r.view.setModel(model({ range: '90d', buckets }));
  seg.fire('keydown', { key: 'ArrowLeft' });
  assert.deepEqual(r.log.range, ['30d', '90d', '30d']);
  r.view.setModel(model({ range: '30d', buckets }));
  r.view.setModel(model({ range: '7d', buckets })); // the model changes on its own: the arrows step from it again
  seg.fire('keydown', { key: 'ArrowRight' });
  assert.deepEqual(r.log.range, ['30d', '90d', '30d', '30d']);
});

test('keys: Left and Right move between points and announce the tooltip text; Home and End jump; the focus ring and tooltip follow; blur hides them', () => {
  const buckets = hourly(10);
  const r = rig(model({ range: '7d', buckets }));
  const said = r.log.said;
  r.view.chart.fire('focus');
  assert.equal(r.view.focusedPoint(), 9);
  assert.equal(said.length, 1);
  r.view.chart.fire('keydown', { key: 'ArrowLeft' });
  assert.equal(r.view.focusedPoint(), 8);
  assert.equal(said.at(-1), r.view.pointText(8));
  r.view.chart.fire('keydown', { key: 'Home' });
  assert.equal(r.view.focusedPoint(), 0);
  r.view.chart.fire('keydown', { key: 'ArrowLeft' });
  assert.equal(r.view.focusedPoint(), 0, 'stops at the first point');
  r.view.chart.fire('keydown', { key: 'End' });
  r.view.chart.fire('keydown', { key: 'ArrowRight' });
  assert.equal(r.view.focusedPoint(), 9, 'stops at the last point');
  assert.equal(byClass(r.view.chart, 'as-cf').length, 1);
  assert.equal(ptip(r.view)!.getAttribute('role'), 'tooltip');
  const ev = r.view.chart.fire('keydown', { key: 'a' });
  assert.equal(ev.defaultPrevented, false);
  r.view.chart.fire('blur');
  assert.equal(ptip(r.view), undefined);
  assert.equal(byClass(r.view.chart, 'as-cf').length, 0);
  // a new model keeps the chart element (and the focus on it)
  const chart = r.view.chart;
  r.view.setModel(model({ range: '7d', buckets: hourly(12) }));
  assert.equal(r.view.chart, chart);
});

test('toggles change the line, not the points: a line switched off leaves the others; every line off draws no line', () => {
  const b = (n: number): HistBucket => bucket(NOW - n * H, 'hour', 5, { lines: { items: 5, wallet: 7, sellOrders: null, escrow: null, contracts: null } });
  const buckets = [b(2), b(1), b(0)];
  const off = rig(model({ range: '7d', buckets, on: { ...ALL_ON, wallet: false } }));
  assert.match(byClass(off.view.chart, 'as-cl')[0]!.getAttribute('points')!, /^\S+ \S+ \S+$/);
  const none = rig(model({ range: '7d', buckets, on: { items: false, wallet: false, sellOrders: false, escrow: false, contracts: false } }));
  assert.equal(byClass(none.view.chart, 'as-cl').length, 0);
  none.view.chart.fire('focus');
  assert.equal(none.view.focusedPoint(), null);
});

test('axis: whole-day ticks in the cell basis, `D Mon` labels with the year where it changes; nice ISK steps', () => {
  const t0 = Date.UTC(2026, 9, 28, 20, 0), t1 = Date.UTC(2026, 10, 4, 12, 0);
  const utc = timeTicks(t0, t1, 'UTC', 18);
  assert.deepEqual(axisLabels(utc, t1, 'UTC'), ['29 Oct', '30 Oct', '31 Oct', '1 Nov', '2 Nov', '3 Nov', '4 Nov']);
  const nz = timeTicks(t0, t1, 'Pacific/Auckland', 18); // local midnights of Auckland: 11:00 UTC the day before (NZDT +13)
  assert.ok(nz.every((t) => new Date(t).getUTCHours() === 11));
  const kolkata = timeTicks(t0, t1, 'Asia/Kolkata', 18);
  assert.ok(kolkata.every((t) => new Date(t).getUTCHours() === 18 && new Date(t).getUTCMinutes() === 30));
  assert.equal(zonedMidnight(2026, 10, 25, 'Europe/Warsaw'), Date.UTC(2026, 9, 24, 22, 0), 'CEST on 25 Oct 00:00');
  assert.equal(zonedMidnight(2026, 10, 26, 'Europe/Warsaw'), Date.UTC(2026, 9, 25, 23, 0), 'CET on 26 Oct 00:00');
  // a year: month starts every 2 months, the first with its year
  const y0 = Date.UTC(2025, 10, 20), y1 = Date.UTC(2026, 10, 3);
  assert.deepEqual(axisLabels(timeTicks(y0, y1, 'UTC', 18), y1, 'UTC'), ['1 Dec 2025', '1 Jan 2026', '1 Feb', '1 Mar', '1 Apr', '1 May', '1 Jun', '1 Jul', '1 Aug', '1 Sep', '1 Oct', '1 Nov']);
  assert.deepEqual(axisLabels(timeTicks(y0, y1, 'UTC', 6), y1, 'UTC'), ['1 Dec 2025', '1 Feb', '1 Apr', '1 Jun', '1 Aug', '1 Oct']);
  const s = niceScale(281e9, 439e9, 5);
  assert.ok(s.lo <= 281e9 && s.hi >= 439e9);
  assert.ok(s.ticks.length >= 4 && s.ticks.length <= 7);
  const flat = niceScale(5, 5, 5);
  assert.ok(flat.hi > flat.lo);
});

test('the view builds with data as text only (no markup) and is fed by bucketize', () => {
  const pt = (holder: number, takenAt: number): HistPoint => ({ holder, takenAt, tier: 'hour', lines: { items: 1e9, wallet: 0, sellOrders: 0, escrow: 0, contracts: 0 }, nullLines: 0b01110, items: 10, priced: 9, sellItems: 0, sellPriced: 0, contractItems: 0, contractPriced: 0 });
  const points = [0, 1, 2, 3].map((n) => pt(1, NOW - n * H));
  const { buckets, boundary } = bucketize(points, { range: '7d', now: NOW, appliedDays: 90 });
  const r = rig(model({ range: '7d', buckets, boundary, pointCount: points.length }));
  r.view.chart.fire('focus');
  assert.equal(tipLines(r.view)[0], '15:00 · 1.0 B ISK · 90 % priced');
});

// ---- focus tooltip stays inside the chart ----------------------------------------------------------------------------------------------
test('tipCenter: the tooltip centre is clamped so both edges stay inside the box', () => {
  assert.equal(tipCenter(500, 200, 1000), 500, 'middle: untouched');
  assert.equal(tipCenter(20, 200, 1000), 100, 'left edge: half the tooltip from the left');
  assert.equal(tipCenter(990, 200, 1000), 900, 'right edge: half the tooltip from the right');
  assert.equal(tipCenter(100, 200, 1000), 100, 'exactly touching: untouched');
  assert.equal(tipCenter(300, 200, 250), 150, 'narrow box: right clamp');
  assert.equal(tipCenter(10, 200, 250), 100, 'narrow box: left clamp');
  assert.equal(tipCenter(5, 400, 300), 150, 'tooltip wider than the box: centred');
  assert.equal(tipCenter(295, 400, 300), 150);
  assert.equal(tipCenter(20, 200, 1000, 54), 154, 'inset: the left edge stays right of the axis labels');
  assert.equal(tipCenter(500, 200, 1000, 54), 500, 'inset: untouched in the middle');
  assert.equal(tipCenter(5, 400, 300, 54), 177, 'inset: wider than the plot: centred in the plot');
});

test('owner-eye 2: a tooltip that fits stays on single lines (no wrap), measured unwrapped; the 340 px board cap applies only when it must wrap', () => {
  const r = rig(model({ range: '1y', buckets: daily(40) }));
  const chart = r.view.chart as any;
  chart.clientWidth = 1000;
  r.view.chart.fire('keydown', { key: 'Home' });
  (ptip(r.view) as any).offsetWidth = 380; // two lines of about 52 monospace characters
  r.view.chart.fire('keydown', { key: 'ArrowRight' });
  const st = ptip(r.view)!.getAttribute('style')!;
  assert.match(st, /white-space:nowrap/);
  assert.match(st, /max-width:none/);
  assert.equal(tipLines(r.view).length, 2, 'the board draws two lines');
});

test('the focus tooltip is clamped inside the chart at both ends, and nothing is clamped when the box cannot be measured', () => {
  const r = rig(model({ range: '1y', buckets: daily(40) }));
  const chart = r.view.chart as any;
  r.view.chart.fire('keydown', { key: 'Home' });
  assert.match(ptip(r.view)!.getAttribute('style')!, /^left:\d+(\.\d)?%/, 'unmeasured (fake DOM): the percent position stays');
  chart.clientWidth = 800;
  (ptip(r.view) as any).offsetWidth = 300;
  r.view.chart.fire('keydown', { key: 'ArrowRight' });
  r.view.chart.fire('keydown', { key: 'Home' });
  const left = (): number => Number(/left:(-?[\d.]+)px/.exec(ptip(r.view)!.getAttribute('style')!)![1]);
  assert.equal(left(), 193.2, 'first point: the tooltip starts at the plot edge (54/1000 of 800 = 43.2 px), so it never covers the y-axis labels');
  r.view.chart.fire('keydown', { key: 'End' });
  assert.equal(left(), 650, 'last point: the tooltip ends at the right edge');
  chart.clientWidth = 200;
  r.view.chart.fire('keydown', { key: 'Home' });
  assert.equal(left(), 105.4, 'tooltip wider than the plot: centred in the plot (right of the axis labels)');
  assert.match(ptip(r.view)!.getAttribute('style')!, /max-width:189\.2px/, 'and held to the plot width, wrapping');
  assert.match(ptip(r.view)!.getAttribute('style')!, /white-space:normal/);
});

// ---- a gap with no data is not drawn as a line ---------------------------------------------------------------------------------------
const polylines = (v: HistoryView<FakeNode>): string[] => byClass(v.chart, 'as-cl').map((n) => n.getAttribute('points')!);
const marks = (v: HistoryView<FakeNode>): FakeNode[] => elements(v.chart).filter((n) => n.tagName === 'circle' && n.getAttribute('class') === 'as-cp');
test('owner-eye 3: hours with no bucket break the line; both ends of the gap are hollow marks, and the area breaks too', () => {
  const all = hourly(60);
  const buckets = all.filter((_, i) => i < 20 || i > 25); // 20..25 have no data (six hours)
  const r = rig(model({ range: '7d', buckets }));
  const lines = polylines(r.view);
  assert.equal(lines.length, 2, 'two segments');
  assert.equal(lines[0]!.split(' ').length, 20);
  assert.equal(lines[1]!.split(' ').length, 34);
  assert.equal(byClass(r.view.chart, 'as-ca').length, 2, 'the fill stops at the gap too');
  const hollow = marks(r.view).filter((c) => c.hasAttribute('data-partial'));
  assert.equal(hollow.length, 2, 'the two points that border the gap');
  const xs = byClass(r.view.chart, 'as-cl').map((n) => n.getAttribute('points')!.split(' '));
  assert.equal(hollow[0]!.getAttribute('cx'), xs[0]!.at(-1)!.split(',')[0]);
  assert.equal(hollow[1]!.getAttribute('cx'), xs[1]![0]!.split(',')[0]);
});
test('owner-eye 3: a single point between two gaps is drawn as a hollow mark; buckets one hour apart (even after a carried hour) stay one line', () => {
  const all = hourly(40);
  const lone = all.filter((_, i) => i < 10 || i === 15 || i > 20);
  const r = rig(model({ range: '30d', buckets: lone }));
  assert.equal(polylines(r.view).length, 2, 'the lone point has no segment to draw');
  assert.equal(marks(r.view).filter((c) => c.hasAttribute('data-partial')).length, 3, 'the end before the first gap, the lone point, the start after the second gap');
  const whole = rig(model({ range: '7d', buckets: hourly(60, [5, 6, 30]) }));
  assert.equal(polylines(whole.view).length, 1, 'partial hours are carried, not gaps');
});
test('owner-eye 3: daily buckets more than a day apart break the line', () => {
  const d = daily(30).filter((_, i) => i !== 12 && i !== 13);
  const r = rig(model({ range: '1y', buckets: d }));
  assert.equal(polylines(r.view).length, 2);
});
// The day/hour boundary. A day bucket covers [start, start + 1 day); the gap rule across kinds compares the first bucket's start with the END of the
// day bucket: more than one hour of nothing between them breaks the line, like two same-kind neighbours more than one step apart.
const D0 = Math.floor(NOW / DAY) * DAY;
const dayRun = (n: number, lastStart: number): HistBucket[] => Array.from({ length: n }, (_, i) => bucket(lastStart - (n - 1 - i) * DAY, 'day', walk(i, 0)));
const hourRun = (n: number, firstStart: number): HistBucket[] => Array.from({ length: n }, (_, i) => bucket(firstStart + i * H, 'hour', walk(i, 0)));
test('FL-3: the last day bucket and the first hour bucket 50 days apart: the line and the fill break, both ends hollow', () => {
  const buckets = [...dayRun(5, D0 - 60 * DAY), ...hourRun(10, D0 - 10 * DAY)];
  const r = rig(model({ range: '90d', buckets }));
  assert.equal(polylines(r.view).length, 2, 'two segments');
  assert.equal(byClass(r.view.chart, 'as-ca').length, 2, 'two fills');
  const hollow = marks(r.view).filter((c) => c.hasAttribute('data-partial'));
  assert.equal(hollow.length, 2, 'the last day point and the first hour point');
  const xs = byClass(r.view.chart, 'as-cl').map((n) => n.getAttribute('points')!.split(' '));
  assert.equal(hollow[0]!.getAttribute('cx'), xs[0]!.at(-1)!.split(',')[0]);
  assert.equal(hollow[1]!.getAttribute('cx'), xs[1]![0]!.split(',')[0]);
});
test('FL-3: exactly one hour between the end of the last day bucket and the first hour is no gap; more than one hour is', () => {
  const lastDay = D0 - DAY; // ends at D0
  const one = rig(model({ range: '90d', buckets: [...dayRun(5, lastDay), ...hourRun(10, D0 + H)] }));
  assert.equal(polylines(one.view).length, 1);
  assert.equal(marks(one.view).filter((c) => c.hasAttribute('data-partial')).length, 0);
  const two = rig(model({ range: '90d', buckets: [...dayRun(5, lastDay), ...hourRun(10, D0 + H + 1)] }));
  assert.equal(polylines(two.view).length, 2);
});
test('FL-3: a day bucket that overlaps the first hour (the cutoff day) is no gap', () => {
  const r = rig(model({ range: '90d', buckets: [...dayRun(5, D0 - 3 * DAY), ...hourRun(10, D0 - 3 * DAY + 15 * H)] }));
  assert.equal(polylines(r.view).length, 1);
});
test('owner-eye 3: no gap, no change: one line, one fill, no extra marks', () => {
  const r = rig(model({ range: '30d', buckets: hourly(50) }));
  assert.equal(polylines(r.view).length, 1);
  assert.equal(byClass(r.view.chart, 'as-ca').length, 1);
  assert.equal(marks(r.view).filter((c) => c.hasAttribute('data-partial')).length, 0);
});

// ---- the gap frame (2026-11-09; divergence.md) --------------------------------------------------------------------------------------
// `S27 gap` is the real renderer's markup for 7 days with 20 hours missing: the line and the fill break, both points beside the gap are hollow (data-partial), the others are dots.
// Unlike the frames above, this one is compared with its svg children: tag, class, data-partial and every coordinate attribute, in order.
test('S27 gap: a stretch with no data breaks the line and the fill and hollows both ends; the board frame equals the renderer, svg included', () => {
  const first = Math.floor(NOW / H) * H - 168 * H;
  const buckets = Array.from({ length: 169 }, (_, i) => bucket(first + i * H, 'hour', walk(i, 0), { lines: { wallet: 9.8e9, sellOrders: 3.2e9, escrow: 1.1e9, contracts: 125.4e6 } })).filter((_, i) => i < 90 || i >= 110);
  const r = rig(model({ range: '7d', buckets }));
  const f = frame('S27 gap');
  assert.deepEqual(diffShapes(without(shapeOfBoard(histOf(f)), 'time-never'), without(shapeOfFake(r.view.root), 'time')), []);
  assert.deepEqual(headTexts(r.view.root), headTexts(histOf(f)));
  assert.deepEqual(noteTexts(r.view.root), noteTexts(histOf(f)));
  const SVG_ATTRS = ['class', 'data-partial', 'd', 'points', 'cx', 'cy', 'r', 'x', 'y', 'x1', 'x2', 'y1', 'y2', 'viewBox', 'text-anchor'];
  const want: string[] = [];
  const walkB = (n: BNode): void => { for (const k of n.kids) { if (k.tag === '#text') continue; if (n.tag === 'svg' || ['line', 'text', 'path', 'polyline', 'circle'].includes(k.tag)) want.push(`${k.tag} ${SVG_ATTRS.map((a) => `${a}=${k.attrs[a] ?? ''}`).join(' ')} ${textsOf(k).join('')}`); walkB(k); } };
  const svgB = findAll(histOf(f), 'as-chart')[0]!.kids.find((k) => k.tag === 'svg')!;
  walkB(svgB);
  const got = elements(r.view.chart).filter((n) => n.tagName !== 'svg').map((n) => `${n.tagName} ${SVG_ATTRS.map((a) => `${a}=${n.getAttribute(a) ?? ''}`).join(' ')} ${n.textContent}`);
  assert.deepEqual(got, want);
  assert.equal(elements(r.view.chart).find((n) => n.tagName === 'svg')!.getAttribute('viewBox'), svgB.attrs['viewBox']);
  // the drawing itself: two segments, two fills, exactly the two points beside the gap are hollow, the others are dots (7 days)
  const polylines = elements(r.view.chart).filter((n) => n.tagName === 'polyline');
  assert.equal(polylines.length, 2);
  assert.equal(byClass(r.view.chart, 'as-ca').length, 2);
  const marks = elements(r.view.chart).filter((n) => n.tagName === 'circle' && n.getAttribute('class') === 'as-cp');
  assert.equal(marks.length, 149);
  assert.equal(marks.filter((c) => c.hasAttribute('data-partial')).length, 2);
});
