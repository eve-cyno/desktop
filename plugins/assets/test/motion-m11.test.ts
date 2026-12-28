// Motion (board-assets-motion): the status line flips `data-rev` only when the sync state changes, the grid marks the rows a sync
// changed by item key (`data-new`, cleared at 1300 ms), the first-run bar is a kept node scaled by `--as-x`, and the level reaches the `.as` root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { FakeClock } from './fakes/clock.js';
import { createShell } from '../src/view/shell.js';
import { createStatusView } from '../src/view/status.js';
import { statusModel, type StatusInput, type StatusRow, type SyncState } from '../src/logic/statusline.js';
import { createGrid, MARK_MS, ARM_MS, type Grid } from '../src/view/grid.js';
import { createFirstSync, xOf } from '../src/view/firstrun.js';
import { applyTheme, markRoot, motionOf, FALLBACK_THEME } from '../src/theme.js';
import { fakeThemeDoc, mkRoot, HOST_DARK } from './fakes/theme.js';
import type { RowOut } from '../src/worker/protocol.js';
import type { CharProgress, FirstSyncView } from '../src/logic/firstsync.js';

// ---- the status line ------------------------------------------------------------------------------------------------------------
const at = (hm: string): number => Date.parse(`2026-11-02T${hm}:00Z`);
const NOW = at('14:40');
const names = new Map([[1, 'Dask Morrow'], [2, 'Corva Lune'], [3, 'Jory Thane']]);
const arow = (id: number, o: Partial<StatusRow> = {}): StatusRow => ({ ownerCharId: id, kind: 'assets', subjectId: id, state: 'ok', nextDueAt: at('15:20'), lastOkAt: at('14:20'), lastTryAt: at('14:20'), errorCode: null, errorNote: null, ...o });
const input = (rows: StatusRow[], o: Partial<StatusInput> = {}): StatusInput => ({
  rows, price: { fetchedAt: NOW - 12 * 60_000, nextDueAt: NOW + 3_600_000, errorCode: null }, names, now: NOW, basis: 'local', timeZone: 'UTC', staleHours: 6, syncPaused: false, cycle: null, running: new Set(), upToDate: null, ...o,
});
const cycle = (finished: number, page: number): StatusInput['cycle'] => ({ characters: 3, finished, who: 'Dask Morrow', page, pages: 4 });
function rig() {
  const { doc } = makeDom();
  const shell = createShell(doc, { clock: new FakeClock(NOW) });
  const view = createStatusView(doc, shell, { onDetails() {} });
  const sline = (): FakeNode => shell.status.childNodes[0] as FakeNode;
  return { shell, view, sline, status: shell.status as FakeNode };
}

test('statusModel names the state of the sync line', () => {
  const st = (i: StatusInput): SyncState | null => statusModel(i).state;
  assert.equal(st(input([arow(1)], { syncPaused: true })), 'paused');
  assert.equal(st(input([arow(1)], { pausedUntil: NOW + 60_000 })), 'paused');
  assert.equal(st(input([arow(1)], { cycle: cycle(0, 1) })), 'syncing');
  assert.equal(st(input([arow(1, { state: 'error', errorCode: '503' })])), 'failing');
  assert.equal(st(input([arow(1)], { upToDate: { nextAssetDueAt: at('15:20') } })), 'upToDate');
  assert.equal(st(input([arow(1)])), 'synced');
  assert.equal(st(input([arow(1), arow(2, { state: 'reauth' })])), 'attention');
  assert.equal(st(input([arow(1), { ...arow(1), kind: 'blueprints', state: 'incomplete' }])), 'partial');
  assert.equal(st(input([])), null);
});

test('the sync line keeps its node and flips data-rev on a state change only, never for counts inside one state', () => {
  const { view, sline, status } = rig();
  view.update(input([arow(1)], { cycle: cycle(0, 1) }));
  const node = sline();
  assert.equal(node.hasAttribute('data-rev'), false, 'the first draw does not fade');
  view.update(input([arow(1)], { cycle: cycle(0, 3) })); // page 1 -> 3 of 4: a count
  view.update(input([arow(1)], { cycle: cycle(1, 1) })); // character 1 -> 2 of 3: a count
  assert.equal(sline(), node, 'the node stays');
  assert.equal(node.hasAttribute('data-rev'), false, 'counts never flip');
  assert.match(node.textContent, /Syncing 2 of 3/);
  view.update(input([arow(1)])); // syncing -> synced
  assert.equal(sline(), node);
  assert.equal(node.getAttribute('data-rev'), 'a');
  assert.match(node.textContent, /^Synced at/);
  view.update(input([arow(1, { lastOkAt: at('14:30') })])); // the time inside the state moves
  assert.equal(node.getAttribute('data-rev'), 'a', 'the time inside one state does not flip');
  view.update(input([arow(1)], { upToDate: { nextAssetDueAt: at('15:20') } })); // synced -> up to date
  assert.equal(node.getAttribute('data-rev'), 'b', 'the next change restarts the fade (a <-> b)');
  view.update(input([arow(1), arow(2, { state: 'reauth' })])); // -> attention
  assert.equal(node.getAttribute('data-rev'), 'a');
  assert.equal(status.childNodes[0], node);
});

test('a redraw puts nothing back: nodes in place are not taken out (a re-inserted node replays its animation), extras and gone lines are', () => {
  const { shell, view, status } = rig();
  view.update(input([arow(1)]));
  const [sync, prices] = [...status.childNodes];
  const moved: FakeNode[] = [];
  const ins = status.insertBefore.bind(status), rm = status.removeChild.bind(status);
  status.insertBefore = ((n: FakeNode, ref: FakeNode | null) => { moved.push(n); return ins(n, ref); }) as never;
  status.removeChild = ((n: FakeNode) => { moved.push(n); return rm(n); }) as never;
  view.update(input([arow(1)]));
  assert.deepEqual(moved, [], 'a redraw with the same lines touches no node');
  assert.deepEqual([...status.childNodes], [sync, prices]);
  shell.setStatus([sync as never, 'a note', prices as never]);
  assert.equal(status.childNodes.length, 3);
  assert.equal(status.childNodes[0], sync);
  assert.equal(status.childNodes[2], prices);
  assert.deepEqual(moved.length, 1, 'only the note went in');
  shell.setStatus([sync as never]);
  assert.equal(status.childNodes.length, 1);
});

test('title and tone follow the new line on the kept node', () => {
  const { view, sline } = rig();
  view.update(input([arow(1)]));
  const node = sline();
  assert.ok(node.getAttribute('title'));
  view.update(input([arow(1)], { syncPaused: true }));
  assert.equal(sline(), node);
  assert.equal(node.hasAttribute('title'), false);
  view.update(input([arow(1)], { pausedUntil: NOW + 60_000 }));
  assert.equal(node.getAttribute('data-tone'), 'warn');
  view.update(input([arow(1)], { syncPaused: true }));
  assert.equal(node.hasAttribute('data-tone'), false);
});

// ---- the grid -------------------------------------------------------------------------------------------------------------------
const COLS = ['name', 'quantity', 'value'];
const mk = (id: number, qty = id + 1): RowOut => ({ row: id, itemId: 1000 + id, cells: [`Item ${id}`, String(qty), `${id} k`], labels: [null, null, null], titles: [null, null, null], state: 'fresh' });
function grid(n: number, h = 600) {
  const { doc } = makeDom();
  const clock = new FakeClock(0);
  const asked: { start: number; count: number }[] = [];
  const g = createGrid(doc, { requestWindow: (start, count) => asked.push({ start, count }) }, { columns: COLS, clock });
  g.vp.clientHeight = h;
  g.setCount(n);
  /** Answers the last window request from `make(index)`. */
  const answer = (make: (i: number) => RowOut): void => { const a = asked[asked.length - 1]!; g.setRows({ start: a.start, rows: Array.from({ length: a.count }, (_, k) => make(a.start + k)) }); };
  return { g, clock, asked, answer };
}
const dataRows = (g: Grid<FakeNode>): FakeNode[] => g.vp.childNodes.slice(1);
const marked = (g: Grid<FakeNode>): string[] => dataRows(g).filter((r) => r.hasAttribute('data-new')).map((r) => `${r.childNodes[0]!.textContent}=${r.getAttribute('data-new')}`);
const VISIBLE = Math.ceil((600 - 30) / 28); // rows in the viewport at scrollTop 0 (the rest of the pool is overscan)

test('no sync, no mark: the first fill and a plain redraw mark nothing', () => {
  const { g, answer } = grid(100);
  answer(mk);
  assert.deepEqual(marked(g), []);
  answer((i) => mk(i, 99));
  assert.deepEqual(marked(g), [], 'a changed row without a sync is no news');
});

test('after a sync a new or changed row in the viewport gets data-new="a"; unchanged rows and the overscan stay unmarked; the mark clears at 1300 ms', async () => {
  const { g, clock, answer } = grid(100);
  answer(mk);
  g.expectChanges();
  g.setCount(100); // the page asks again after the swap: the answer follows
  answer((i) => (i === 2 || i === 5 || i === VISIBLE - 1 || i === VISIBLE || i === VISIBLE + 2 ? mk(i, 777) : mk(i)));
  assert.deepEqual(marked(g), ['Item 2=a', 'Item 5=a', `Item ${VISIBLE - 1}=a`], 'the last viewport row is marked, row VISIBLE (the first overscan row) and VISIBLE+2 are not');
  assert.equal(MARK_MS, 1300, 'the board clears the mark by timer at 1300 ms');
  await clock.advance(1299);
  assert.equal(marked(g).length, 3, 'still marked at 1299 ms');
  await clock.advance(1);
  assert.deepEqual(marked(g), [], 'cleared at 1300 ms');
});

test('a new item (an id the grid never saw) is marked once the grid has seen rows', () => {
  const { g, answer } = grid(100);
  answer(mk);
  g.expectChanges();
  g.setCount(101);
  answer((i) => (i === 3 ? mk(900) : i > 3 ? mk(i - 1) : mk(i))); // item 900 inserted at 3, the rest shifts down by one
  assert.deepEqual(marked(g), ['Item 900=a']);
});

test('the mark follows the item key, not the pooled row: a scroll rebinds rows', () => {
  const { g, answer, asked } = grid(1000);
  answer(mk);
  g.expectChanges();
  g.setCount(1000);
  answer((i) => (i === 3 ? mk(i, 777) : mk(i)));
  assert.deepEqual(marked(g), ['Item 3=a']);
  const was = dataRows(g).find((r) => r.hasAttribute('data-new'))!;
  // the user scrolls down 10 rows: pool row p now shows item p + 4; item 3 is above the pool (it is overscan above first)
  g.vp.scrollTop = 28 * 10;
  g.vp.fire('scroll');
  assert.equal(marked(g).length, 0, 'the row that showed item 3 is rebound and drops the mark');
  assert.equal(was.hasAttribute('data-new'), false);
  // back up: item 3 is bound again (to the same or another pooled row) and still carries its mark within the 1300 ms
  g.vp.scrollTop = 0;
  g.vp.fire('scroll');
  const a = asked[asked.length - 1]!;
  g.setRows({ start: a.start, rows: Array.from({ length: a.count }, (_, k) => (a.start + k === 3 ? mk(3, 777) : mk(a.start + k))) });
  assert.deepEqual(marked(g), ['Item 3=a']);
});

test('a marked row that moves to another pooled row by a scroll keeps its mark on the item', () => {
  const { g, answer, asked } = grid(1000);
  answer(mk);
  g.expectChanges();
  g.setCount(1000);
  answer((i) => (i === 12 ? mk(i, 777) : mk(i)));
  assert.deepEqual(marked(g), ['Item 12=a']);
  const pooled = (): number => dataRows(g).findIndex((r) => r.childNodes[0]!.textContent === 'Item 12');
  const p0 = pooled();
  g.vp.scrollTop = 28 * 4;
  g.vp.fire('scroll');
  const a = asked[asked.length - 1]!;
  g.setRows({ start: a.start, rows: Array.from({ length: a.count }, (_, k) => (a.start + k === 12 ? mk(12, 777) : mk(a.start + k))) });
  const p1 = pooled();
  assert.equal(p1 >= 0, true);
  assert.deepEqual(marked(g), ['Item 12=a']);
  assert.ok(p0 >= 0);
});

test('a second change of the same item flips a <-> b and restarts its 1300 ms (the first timer must not clear it)', async () => {
  const { g, clock, answer } = grid(100);
  answer(mk);
  g.expectChanges();
  g.setCount(100);
  answer((i) => (i === 1 ? mk(i, 5) : mk(i)));
  assert.deepEqual(marked(g), ['Item 1=a']);
  await clock.advance(500);
  g.expectChanges(); // the next swap's query
  g.setCount(100);
  answer((i) => (i === 1 ? mk(i, 6) : mk(i)));
  assert.deepEqual(marked(g), ['Item 1=b']);
  await clock.advance(900); // 1400 ms after the first mark: its timer (1300) is cleared
  assert.deepEqual(marked(g), ['Item 1=b']);
  await clock.advance(400); // 1800 ms: the second timer ran
  assert.deepEqual(marked(g), []);
});

test('the window ends with the first answer that covers the viewport; price and value cells and the price state are no change', () => {
  const { g, answer } = grid(100);
  answer(mk);
  g.expectChanges();
  g.setCount(100);
  answer((i) => ({ ...mk(i), cells: [`Item ${i}`, String(i + 1), `${i + 5} k`], state: 'stale' })); // only the value changed
  assert.deepEqual(marked(g), []);
  g.setCount(100);
  answer((i) => (i === 1 ? mk(i, 5) : mk(i)));
  assert.deepEqual(marked(g), [], 'the window is over after the first answer');
});

test('every other query ends the window: sort, filter, search, scope, a price or place refresh', () => {
  for (const trigger of ['sort', 'filter', 'search', 'scope', 'prices', 'places']) {
    const { g, answer } = grid(100);
    answer(mk);
    g.expectChanges();
    g.endChanges(); // the page calls this from sendQuery for every query that is not the swap's (list-page: sendQuery)
    g.setCount(100);
    answer((i) => (i === 1 ? mk(i, 5) : i === 2 ? mk(902) : mk(i)));
    assert.deepEqual(marked(g), [], trigger);
  }
});

test('an answer for rows elsewhere does not end the window; the next one that covers the viewport does', () => {
  const { g, answer } = grid(1000);
  answer(mk);
  g.expectChanges();
  g.setCount(1000);
  g.setRows({ start: 400, rows: [mk(400, 777)] }); // rows far from the viewport
  assert.deepEqual(marked(g), []);
  answer((i) => (i === 3 ? mk(i, 777) : mk(i)));
  assert.deepEqual(marked(g), ['Item 3=a']);
});

test('stop clears the mark timers and the window', async () => {
  const { g, clock, answer } = grid(100);
  answer(mk);
  g.expectChanges();
  g.setCount(100);
  answer((i) => (i === 1 ? mk(i, 5) : mk(i)));
  assert.equal(clock.pending > 0, true);
  g.stop();
  assert.equal(clock.pending, 0);
});

test('the comparison window ends: after ARM_MS, and at a scroll by the user (not at the grid\'s own scroll)', async () => {
  const a = grid(1000);
  a.answer(mk);
  a.g.expectChanges();
  await a.clock.advance(ARM_MS);
  a.g.setCount(1000);
  a.answer((i) => mk(i, 777));
  assert.deepEqual(marked(a.g), [], 'too late');
  const b = grid(1000);
  b.answer(mk);
  b.g.expectChanges();
  b.g.vp.scrollTop = 28 * 3;
  b.g.vp.fire('scroll');
  b.g.setCount(1000);
  b.answer((i) => mk(i, 777));
  assert.deepEqual(marked(b.g), [], 'the user scrolled: rows that come in are not news');
  const c = grid(1000);
  c.answer(mk);
  c.g.expectChanges();
  c.g.scrollToRow(40); // the page restores the anchor after the swap
  c.g.vp.fire('scroll'); // the browser's event for that move
  c.g.setCount(1000);
  c.answer((i) => mk(i, 777));
  assert.ok(marked(c.g).length > 0, 'the grid\'s own scroll leaves the window open');
});

test('a column change forgets what was seen: nothing is new after it', () => {
  const { g, answer } = grid(100);
  answer(mk);
  g.setColumns(['name', 'value']);
  g.expectChanges();
  answer((i) => ({ ...mk(i), cells: [`Item ${i}`, `${i} k`] })); // the cells of the new columns differ from the old text of the same items
  assert.deepEqual(marked(g), []);
});

// ---- the first-run bar ----------------------------------------------------------------------------------------------------------
const ch = (charId: number, o: Partial<CharProgress> = {}): CharProgress => ({ charId, assets: { kind: 'waiting' }, names: null, places: null, business: { done: 0, total: 6 }, problems: [], done: false, settled: false, ...o });
const view = (chars: CharProgress[]): FirstSyncView => ({ chars, prices: 'loading', doneCount: 0, total: chars.length, canOpen: false, over: false, estimate: { timedPages: 0, ready: false, remainingPages: 0, msPerPage: null, remainingMs: null } });

test('xOf: done / total, 0 to 1, three decimals; no end is 0', () => {
  assert.equal(xOf(1, 4), 0.25);
  assert.equal(xOf(1, 3), 0.333);
  assert.equal(xOf(5, 4), 1);
  assert.equal(xOf(0, 0), 0);
});

test('S03: a redraw keeps the section, the list and the bar\'s <li> in the page (the bar is never detached, so its transition can run)', () => {
  const { doc } = makeDom();
  const fs = createFirstSync(doc, { clock: new FakeClock(0), onOpen() {} });
  const names = new Map([[1, 'Aster Quill'], [2, 'Corva Lune']]);
  fs.render(view([ch(1, { assets: { kind: 'page', page: 1, pages: 4 } }), ch(2)]), names);
  const section = byClass(fs.root, 'as-fs-c')[0]!;
  const bar = byClass(fs.root, 'as-prog')[0]!;
  const trail: string[] = [];
  const detach = (n: FakeNode): FakeNode => { const rm = n.removeChild.bind(n); n.removeChild = ((c: FakeNode) => { trail.push(c.label()); return rm(c); }) as never; return n; };
  [bar, bar.parentNode!, byClass(fs.root, 'as-fs-l')[0]!, section].forEach(detach);
  fs.render(view([ch(1, { assets: { kind: 'page', page: 2, pages: 4 } }), ch(2)]), names);
  fs.render(view([ch(1, { assets: { kind: 'page', page: 3, pages: 4 }, names: { done: 1, total: 5 } }), ch(2)]), names);
  assert.equal(byClass(fs.root, 'as-fs-c')[0], section, 'the same section');
  assert.equal(byClass(fs.root, 'as-prog')[0], bar, 'the same bar');
  assert.equal(bar.isDetached(), false);
  assert.equal(bar.childNodes[0]!.getAttribute('style'), '--as-x:0.75');
  assert.ok(!trail.some((t) => /as-prog|as-fs-b/.test(t)), `the bar and its li were never taken out: ${trail.join(' ')}`);
  assert.deepEqual(byClass(fs.root, 'as-fs-c').map((n) => n.getAttribute('aria-label')), ['Aster Quill', 'Corva Lune']);
  fs.render(view([ch(2)]), names); // a character leaves
  assert.equal(byClass(fs.root, 'as-fs-c').length, 1);
});

test('S03: a known-end bar sets --as-x on its <i>, never a width, and the node stays across redraws', () => {
  const { doc } = makeDom();
  const fs = createFirstSync(doc, { clock: new FakeClock(0), onOpen() {} });
  const names = new Map([[1, 'Aster Quill']]);
  fs.render(view([ch(1, { assets: { kind: 'page', page: 1, pages: 4 } })]), names);
  const bar = byClass(fs.root, 'as-prog')[0]!;
  const bi = bar.childNodes[0]!;
  assert.equal(bi.getAttribute('style'), '--as-x:0.25');
  assert.ok(!/width/.test(bi.getAttribute('style')!));
  assert.equal(bar.getAttribute('aria-valuenow'), '1');
  fs.render(view([ch(1, { assets: { kind: 'page', page: 3, pages: 4 } })]), names);
  const again = byClass(fs.root, 'as-prog')[0]!;
  assert.equal(again, bar, 'the same bar node');
  assert.equal(again.childNodes[0], bi, 'and the same <i>');
  assert.equal(bi.getAttribute('style'), '--as-x:0.75');
  assert.equal(again.getAttribute('aria-valuenow'), '3');
  // a bar with no end keeps its own look (wait / busy, not scaled) and no --as-x
  fs.render(view([ch(1, { assets: { kind: 'reading' } })]), names);
  const busy = byClass(fs.root, 'as-prog')[0]!;
  assert.equal(busy.getAttribute('data-state'), 'busy');
  assert.equal(busy.childNodes[0]!.hasAttribute('style'), false);
  fs.render(view([ch(1, { assets: { kind: 'done', items: 10 }, done: true, settled: true })]), names);
  assert.equal(byClass(fs.root, 'as-prog')[0]!.childNodes[0]!.getAttribute('style'), '--as-x:1');
});

// ---- the level on the root ------------------------------------------------------------------------------------------------------
test('motionOf: the host level; an invalid value and the fallback are no answer', () => {
  assert.equal(motionOf({ ...HOST_DARK, motion: 'off' }), 'off');
  assert.equal(motionOf({ ...HOST_DARK, motion: 'reduced' }), 'reduced');
  assert.equal(motionOf(HOST_DARK), 'full');
  assert.equal(motionOf({ ...HOST_DARK, motion: 'weird' as never }), null);
  assert.equal(motionOf(FALLBACK_THEME), null);
});

test('applyTheme writes data-motion on <html> and every .as root; a theme with none removes it; markRoot copies it to a new root', () => {
  const doc = fakeThemeDoc();
  const root = doc.addRoot();
  const removed: string[] = [];
  doc.documentElement.removeAttribute = (k) => { doc.attrs.delete(k); removed.push(k); };
  (root as { removeAttribute?: (k: string) => void }).removeAttribute = (k) => { root.attrs.delete(k); };
  applyTheme(doc, { ...HOST_DARK, motion: 'reduced' });
  assert.equal(doc.attrs.get('data-motion'), 'reduced');
  assert.equal(root.attrs.get('data-motion'), 'reduced');
  const late = mkRoot();
  markRoot(doc, late);
  assert.equal(late.attrs.get('data-motion'), 'reduced');
  applyTheme(doc, { ...HOST_DARK, motion: 'off' });
  assert.equal(root.attrs.get('data-motion'), 'off');
  applyTheme(doc, { ...HOST_DARK, motion: undefined as never });
  assert.equal(doc.attrs.has('data-motion'), false);
  assert.equal(root.attrs.has('data-motion'), false);
});
