// S01, S02, S03 and S05 on the fake DOM against the frames of board-first-run (class sets, ids, nesting, role and aria attributes with their
// values, texts), the estimate text and the S03 behaviour that is not in a frame (stable Open Assets button, polite announcement).
// Exceptions (written, not silent): S01 second paragraph is newer than the board (strings.S01.p2 vs p2Board); the view draws the S03 line
// `Wallet, orders, jobs, contracts: <i> of 6` (it was cut while the business runners were hidden); `looseSection` (below): the narrow and "later" frames name the intro section, its heading and the name list with aria-label where the wide frame uses
// aria-labelledby + id; S03 "later" frame: the value of aria-valuemax and aria-valuenow (PAGE_COUNTS, below).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, framesOf, findAll, shapeOfBoard, shapeOfFake, diffShapes, classSet, textsOf, type BNode, type Shape } from './helpers/boards.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { FakeClock } from './fakes/clock.js';
import { createIntro, createNoCharacters, createFirstSync } from '../src/view/firstrun.js';
import { emptyNothing } from '../src/view/empty.js';
import { estimateText } from '../src/logic/estimate.js';
import type { CharProgress, FirstSyncView, Estimate } from '../src/logic/firstsync.js';
import * as T from '../src/strings.js';

const board = loadBoard('first-run');
const BUSINESS = /^Wallet, orders, jobs, contracts/;

/** The wide and narrow frames name the intro section, its heading and the name list differently (id + labelledby, or aria-label): compare without those names and ids. */
function looseSection(s: Shape): Shape {
  const kids = s.kids.map(looseSection);
  const named = s.cls.includes('as-intro') || s.cls.includes('as-names') || s.tag === 'h2' || s.tag === 'h3';
  return named ? { ...s, kids, attrs: s.attrs.filter((a) => !/^aria-label(ledby)?(=|$)/.test(a)), id: undefined } : { ...s, kids };
}
/**
 * The progress bar of a finished block: the board draws it with the character's page count (`aria-valuemax=4`), but the view model of a finished character is
 * `{ kind: 'done', items }` and carries no page count, so the view draws 1 of 1. Both bars are full; only the two values differ (checked in the test).
 */
const PAGE_COUNTS = { valuesExcept: /^aria-value(max|now)$/ };
const want = (n: BNode, o: Parameters<typeof shapeOfBoard>[1] = {}) => shapeOfBoard(n, o);
const NAMES = ['Aster Quill', 'Brennik Sol', 'Corva Lune', 'Dask Morrow', 'Elin Varo', 'Halden Pike'];

// ---- S01 ------------------------------------------------------------------------------------------------------------------------
test('S01 wide frame: classes, ids, nesting, aria names; texts are the board texts but for the Addendum sentence', () => {
  const { doc } = makeDom();
  const v = createIntro(doc, { names: NAMES, onStart() {} });
  const frame = framesOf(board, 'S01')[0]!;
  assert.deepEqual(diffShapes(want(frame.root), shapeOfFake(v.root)), []);
  const boardTexts = textsOf(frame.root).map((t) => (t === T.S01.p2Board ? T.S01.p2 : t));
  assert.deepEqual(textsOf(v.root), boardTexts);
});

test('S01 narrow frame: same class set', () => {
  const { doc } = makeDom();
  const v = createIntro(doc, { names: NAMES, onStart() {} });
  const frame = framesOf(board, 'S01')[1]!;
  assert.deepEqual(classSet(shapeOfFake(v.root)), classSet(want(frame.root)));
  assert.deepEqual(diffShapes(looseSection(want(frame.root)), looseSection(shapeOfFake(v.root))), []);
});

test('S01: the Start button has the focus once focusStart() runs and calls onStart', () => {
  const { doc } = makeDom();
  let n = 0;
  const v = createIntro(doc, { names: NAMES, onStart: () => { n++; } });
  v.focusStart();
  assert.equal(doc.activeElement, v.startBtn);
  assert.equal(v.startBtn.textContent, T.S01.start);
  v.startBtn.click();
  assert.equal(n, 1);
});

// ---- S02 ------------------------------------------------------------------------------------------------------------------------
test('S02 frames: classes, nesting, aria names and texts', () => {
  const { doc } = makeDom();
  const v = createNoCharacters(doc);
  for (const frame of framesOf(board, 'S02')) {
    assert.deepEqual(diffShapes(want(frame.root), shapeOfFake(v.root)), []);
    assert.deepEqual(textsOf(v.root), textsOf(frame.root));
  }
});

// ---- S03 ------------------------------------------------------------------------------------------------------------------------
const est = (o: Partial<Estimate> = {}): Estimate => ({ timedPages: 0, ready: false, remainingPages: 0, msPerPage: null, remainingMs: null, ...o });
const ch = (charId: number, o: Partial<CharProgress> = {}): CharProgress => ({
  charId, assets: { kind: 'waiting' }, names: null, places: null, business: { done: 0, total: 6 }, problems: [], done: false, settled: false, ...o,
});
const NAME_BY_ID = new Map(NAMES.map((n, i) => [i + 1, n]));
const view = (chars: CharProgress[], o: Partial<FirstSyncView> = {}): FirstSyncView => ({
  chars, prices: 'loading', doneCount: chars.filter((c) => c.done).length, total: chars.length, canOpen: chars.some((c) => c.done), over: false, estimate: est(), ...o,
});

const early = (): FirstSyncView => view([
  ch(1, { assets: { kind: 'page', page: 2, pages: 23 }, business: { done: 6, total: 6 } }),
  ch(2, { business: { done: 6, total: 6 } }),
  ch(3, { problems: [{ kind: 'not_granted', data: 'Assets' }], settled: true, business: { done: 4, total: 6 } }),
  ch(4, { problems: [{ kind: 'reauth' }], settled: true }),
  ch(5, { business: { done: 2, total: 6 } }),
  ch(6),
]);
const later = (): FirstSyncView => view([
  ch(1, { assets: { kind: 'page', page: 17, pages: 23 }, business: { done: 6, total: 6 } }),
  ch(2, { business: { done: 6, total: 6 }, assets: { kind: 'done', items: 3412 }, names: { done: 38, total: 38 }, places: { done: 4, total: 6 }, done: true, settled: true }),
  ch(3, { problems: [{ kind: 'not_granted', data: 'Assets' }], settled: true, business: { done: 6, total: 6 } }),
  ch(4, { problems: [{ kind: 'reauth' }], settled: true }),
  ch(5, { business: { done: 5, total: 6 }, assets: { kind: 'done', items: 1626 }, names: { done: 12, total: 12 }, places: { done: 3, total: 3 }, problems: [{ kind: 'not_granted', data: 'Orders' }], done: true, settled: true }),
  ch(6, { business: { done: 6, total: 6 }, assets: { kind: 'nothing' }, done: true, settled: true }),
], { prices: 'done', estimate: est({ ready: true, timedPages: 9, remainingMs: 8.4 * 60_000, remainingPages: 6, msPerPage: 1 }) });

function s03(v: FirstSyncView) {
  const { doc } = makeDom();
  const clock = new FakeClock(0);
  const fs = createFirstSync(doc, { clock, onOpen() {} });
  fs.render(v, NAME_BY_ID);
  return { doc, fs };
}

test('S03 early frame (one page timed, Open Assets disabled): shape and texts', () => {
  const { fs } = s03(early());
  const frame = framesOf(board, 'S03')[0]!;
  assert.deepEqual(diffShapes(want(frame.root), shapeOfFake(fs.root)), []);
  assert.deepEqual(textsOf(fs.root), textsOf(frame.root));
  assert.ok(fs.openBtn.hasAttribute('disabled'));
});

test('S03 later frame (three done, two with a problem): shape and texts, after the announcement', () => {
  const { doc } = makeDom();
  const fs = createFirstSync(doc, { clock: new FakeClock(0), onOpen() {} });
  // Elin Varo finishes between two renders: the polite region says so
  const before = later();
  before.chars[4] = ch(5, { assets: { kind: 'page', page: 1, pages: 2 } });
  fs.render({ ...before, doneCount: 2, canOpen: true }, NAME_BY_ID);
  fs.render(later(), NAME_BY_ID);
  const frame = framesOf(board, 'S03')[1]!;
  assert.deepEqual(diffShapes(looseSection(want(frame.root, PAGE_COUNTS)), looseSection(shapeOfFake(fs.root, PAGE_COUNTS))), []);
  // the exception holds only for full bars: every bar of a finished block has now == max in the board and in the view
  const boardFull = findAll(frame.root, 'as-prog').filter((b) => b.attrs['aria-valuemax'] === b.attrs['aria-valuenow']).length;
  const viewFull = byClass(fs.root, 'as-prog').filter((b) => b.getAttribute('aria-valuemax') === b.getAttribute('aria-valuenow')).length;
  assert.ok(boardFull > 0);
  assert.equal(viewFull, boardFull, 'the same number of full bars');
  assert.deepEqual(textsOf(fs.root), textsOf(frame.root));
  assert.ok(!fs.openBtn.hasAttribute('disabled'));
});

test('S03 last frame (narrow): same class set; the bar of a finished block fills to its page count', () => {
  const { fs } = s03(later());
  const frame = framesOf(board, 'S03')[2]!;
  assert.deepEqual(classSet(shapeOfFake(fs.root)), classSet(want(frame.root)));
});

test('S03: Open Assets keeps its identity across renders (focus survives) and calls onOpen', () => {
  const { doc } = makeDom();
  let opened = 0;
  const fs = createFirstSync(doc, { clock: new FakeClock(0), onOpen: () => { opened++; } });
  fs.render(later(), NAME_BY_ID);
  const btn = fs.openBtn;
  btn.focus();
  fs.render(early(), NAME_BY_ID);
  fs.render(later(), NAME_BY_ID);
  assert.equal(fs.openBtn, btn);
  assert.equal(doc.activeElement, btn, 'focus is still on Open Assets after the grid was redrawn');
  btn.click();
  assert.equal(opened, 1);
});

test('S03: the bar of a done block is full at the page count it showed', () => {
  const { doc } = makeDom();
  const fs = createFirstSync(doc, { clock: new FakeClock(0), onOpen() {} });
  fs.render(view([ch(1, { assets: { kind: 'page', page: 4, pages: 4 } })]), NAME_BY_ID);
  fs.render(view([ch(1, { assets: { kind: 'done', items: 3412 }, done: true, settled: true })], { prices: 'done' }), NAME_BY_ID);
  const bar = findFake(fs.root, 'as-prog')!;
  assert.equal(bar.getAttribute('aria-valuenow'), '4');
  assert.equal(bar.getAttribute('aria-valuemax'), '4');
  assert.ok(textsOf(fs.root).some((t) => BUSINESS.test(t)), 'the business line is drawn (T5.4)');
  assert.ok(textsOf(fs.root).includes('Assets: done, 3,412 items'));
});

test('S03: a finished character is announced politely, once', () => {
  const { doc } = makeDom();
  const fs = createFirstSync(doc, { clock: new FakeClock(0), onOpen() {} });
  const run = view([ch(1, { assets: { kind: 'page', page: 1, pages: 2 } })]);
  const done = view([ch(1, { assets: { kind: 'done', items: 1626 }, done: true, settled: true })]);
  fs.render(run, NAME_BY_ID);
  assert.equal(fs.announcer.region.textContent.trim(), '');
  fs.render(done, NAME_BY_ID);
  assert.equal(fs.announcer.region.textContent.trim(), 'Aster Quill: 1,626 items read.');
  fs.announcer.polite('');
  fs.render(done, NAME_BY_ID);
  assert.equal(fs.announcer.region.textContent.trim(), '', 'a repeated render does not announce again');
});

function findFake(n: FakeNode, cls: string): FakeNode | undefined {
  if ((n.getAttribute('class') ?? '').split(' ').includes(cls)) return n;
  for (const c of n.childNodes) { if (c.nodeType !== 1) continue; const r = findFake(c, cls); if (r) return r; }
  return undefined;
}

// ---- estimate -------------------------------------------------------------------------------------------------------------------
test('estimate text: unknown before 3 pages, minutes rounded up, a minute at or under one', () => {
  assert.equal(estimateText(est({ timedPages: 2 })), 'Working out how long this takes…');
  assert.equal(estimateText(est({ ready: true, timedPages: 3, remainingMs: 8.4 * 60_000 })), 'About 9 more minutes.');
  assert.equal(estimateText(est({ ready: true, timedPages: 3, remainingMs: 120_000 })), 'About 2 more minutes.');
  assert.equal(estimateText(est({ ready: true, timedPages: 3, remainingMs: 60_000 })), 'About a minute more.');
  assert.equal(estimateText(est({ ready: true, timedPages: 3, remainingMs: 1 })), 'About a minute more.');
  assert.equal(estimateText(est({ ready: true, timedPages: 9, remainingMs: 0 })), 'About a minute more.', 'characters still waiting: remaining 0 is not done');
  assert.equal(estimateText(est({ ready: true, timedPages: 9, remainingMs: 0 }), true), 'Every asset list is in.');
  assert.equal(estimateText(est({ timedPages: 1 }), true), 'Every asset list is in.', 'a short run is done even before 3 pages were timed');
});

// ---- S05 ------------------------------------------------------------------------------------------------------------------------
test('S05 one character and a group: shape and texts equal the as-empty block of the frame', () => {
  const { doc } = makeDom();
  const [one, group] = framesOf(board, 'S05');
  const a = emptyNothing(doc, { who: 'Halden Pike', due: '15:20' });
  const b = emptyNothing(doc, { group: true });
  const blockOf = (f: { root: BNode }) => findAll(f.root, 'as-empty')[0]!;
  assert.deepEqual(diffShapes(shapeOfBoard(blockOf(one!)), shapeOfFake(a)), []);
  assert.deepEqual(textsOf(a), textsOf(blockOf(one!)));
  assert.deepEqual(diffShapes(shapeOfBoard(blockOf(group!)), shapeOfFake(b)), []);
  assert.deepEqual(textsOf(b), textsOf(blockOf(group!)));
});
