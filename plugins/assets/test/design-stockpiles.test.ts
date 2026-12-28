// The Stockpiles view on the fake DOM against the frames of board-business: 5.1 (target edited in place), 5.2, 5.5 (no stockpiles yet) and the later frames
// `Add item button`, `Stockpiles tab, no scope button`, `Removed characters`, `Copy shopping list disabled` and `Target error`. Frame 5.4 (the delete question) is compared
// in stockpiles-page.test.ts, where the page opens it. Each frame is read back into a model (item, target, have, missing, state, the summary spans), the view draws it, and its
// `.as-split` is compared with the frame's: tag, classes (board-only `bd-*` dropped), roles and aria-* with their values, nesting, and the texts.
//
// Board facts the comparison allows for:
//  - The frames were drawn at different times, so their `.as-viewbar` buttons differ (5.1, 5.2 and 5.4 predate `Edit stockpile`; only `Add item button` has `+ Add item`). The view
//    always draws all five buttons (the Edit button included); the buttons a frame lacks are taken off the view before the comparison.
//  - The scope button is not in `.as-split`: that it is hidden on this tab is tested with the page in main-wiring (stockpiles-page.test.ts).
//  - Frame 5.1 draws the target cell open with the text typed so far (60); the data target is have + missing (50). The view opens the cell with the stored target.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, frameByCaption, findAll, textsOf, shapeOfBoard, shapeOfFake, diffShapes, type BNode, type Frame } from './helpers/boards.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createStockpilesView, parseTarget, sortStock, STOCK_COLUMNS, type AlsoCount, type StockLine, type StockpilesHost, type StockpilesModel } from '../src/view/stockpiles.js';
import { S34 } from '../src/strings.js';

const board = loadBoard('business');
const frame = (cap: string): Frame => frameByCaption(board, cap);
const splitOf = (f: Frame): BNode => findAll(f.root, 'as-split')[0]!;
const rawText = (n: BNode): string => (n.tag === '#text' ? n.text ?? '' : n.kids.map(rawText).join(''));
const num = (s: string): number => Number(s.replace(/[^\d.-]/g, ''));
const classes = (n: BNode): string[] => (n.attrs.class ?? '').split(/\s+/);

const STATE: Record<string, StockLine['state']> = { [S34.states.below]: 'below', [S34.states.near]: 'near', [S34.states.at]: 'at' };
const ALSO: Record<string, AlsoCount> = { [S34.sum.alsoChoices.jobs]: 'jobs', [S34.sum.alsoChoices.sell]: 'sell', [S34.sum.alsoChoices.buy]: 'buy' };

/** The frame as a model: the list, the summary spans and the rows (an open target cell counts have + missing as the stored target). */
function modelOf(f: Frame): StockpilesModel {
  const split = splitOf(f);
  const pli = findAll(split, 'as-pli');
  const stockpiles = pli.map((b, i) => ({ id: i + 1, name: rawText(b) }));
  const selectedAt = pli.findIndex((b) => b.attrs['aria-current'] === 'true');
  const sum = findAll(split, 'as-sum')[0];
  let summary: StockpilesModel['summary'] = null;
  if (sum) {
    const spans = sum.kids.filter((k) => k.tag === 'span');
    const bs = (s: BNode): string[] => s.kids.filter((k) => k.tag === 'b').map(rawText);
    const chars = spans[1]!;
    const tail = chars.kids.filter((k) => k.tag === '#text').map((k) => k.text ?? '').join('');
    const removed = /\((\d+) removed\)/.exec(tail);
    summary = {
      places: bs(spans[0]!), characters: { all: false, n: num(bs(chars)[0]!), removed: removed ? Number(removed[1]) : 0 },
      multiplier: num(bs(spans[2]!)[0]!), nearPct: num(bs(spans[3]!)[0]!), also: bs(spans[4]!).map((t) => ALSO[t]!),
    };
  }
  const rows = findAll(split, 'as-row').filter((r) => !classes(r).includes('as-head'));
  const lines = rows.map((r, i): StockLine => {
    const c = r.kids.filter((k) => classes(k).includes('as-cell'));
    const input = findAll(c[1]!, 'as-input')[0];
    const have = num(rawText(c[2]!)), missing = num(rawText(c[3]!));
    const target = input ? have + missing : num(rawText(c[1]!));
    return { typeId: i + 1, name: rawText(c[0]!).trim(), target, need: target, have, missing, state: STATE[rawText(c[4]!).trim()]! };
  });
  return { stockpiles, selected: selectedAt < 0 ? null : stockpiles[selectedAt]!.id, summary, lines };
}

interface Calls { messages: Array<string | null>; targets: Array<[number, number]> }
function draw(cap: string) {
  const f = frame(cap);
  const m = modelOf(f);
  const { doc, root } = makeDom();
  const calls: Calls = { messages: [], targets: [] };
  const host: StockpilesHost = {
    onSelect() {}, onNew() {}, onAddItem() {}, onEdit() {}, onDelete() {}, onCopyList() {}, onExportCsv() {},
    onTarget: (t, n) => calls.targets.push([t, n]), onTargetMessage: (t) => calls.messages.push(t),
  };
  const view = createStockpilesView(doc, host);
  root.appendChild(view.root);
  view.setModel(m);
  // the buttons the frame does not draw
  const want = new Set(findAll(splitOf(f), 'as-viewbar')[0]?.kids.filter((k) => k.tag === 'button').map((k) => rawText(k).trim()) ?? []);
  for (const b of byClass(view.root, 'as-viewbar')[0]?.childNodes ?? []) if (!want.has(b.textContent.trim())) b.remove();
  return { f, m, doc, root, view, calls };
}
function compare(cap: string): ReturnType<typeof draw> {
  const r = draw(cap);
  assert.deepEqual(diffShapes(shapeOfBoard(splitOf(r.f)), shapeOfFake(r.view.root)), [], cap);
  assert.deepEqual(textsOf(r.view.root), textsOf(splitOf(r.f)), `${cap}: texts`);
  return r;
}
const rowNode = (root: FakeNode, name: string): FakeNode => byClass(root, 'as-row').find((r) => r.getAttribute('role') === 'row' && !r.getAttribute('class')!.includes('as-head') && r.textContent.includes(name))!;
const targetCell = (root: FakeNode, name: string): FakeNode => byClass(rowNode(root, name), 'as-cell')[1]!;
const key = (n: FakeNode, k: string, extra: object = {}) => n.fire('keydown', { key: k, ...extra } as never);
/** Moves the table's active row down `n` rows with ArrowDown (no row gets selected, as in the frames) and returns the cell of column `col` there. */
function arrowTo(root: FakeNode, n: number, col = 1): FakeNode {
  const grid = byClass(root, 'as-grid')[0]!;
  for (let i = 0; i < n; i++) key(grid, 'ArrowDown', { target: byClass(grid, 'as-cell').find((c) => c.getAttribute('role') === 'gridcell')! });
  return byClass(byClass(root, 'as-row').filter((x) => x.getAttribute('role') === 'row' && !x.getAttribute('class')!.includes('as-head'))[n]!, 'as-cell')[col]!;
}

test('5.5 no stockpiles yet: the list header alone and the empty text', () => { compare('5.5 · S34'); });
test('r3 L4 5.6 narrow (360 px): the list, the five buttons, the summary and the table equal the renderer', () => { compare('5.6 · S34'); });
test('5.2 the table, the summary and the five columns (sorted by Missing, highest first)', () => {
  const r = compare('5.2 · S34');
  assert.equal(r.view.shownLines().map((l) => l.name).join('|'), 'Antimatter Charge M|Cap Booster 400|Hobgoblin II|Vexor Navy Issue|Mobile Depot|Nanite Repair Paste|Medium Armor Repairer II');
});
test('Add item button: + Add item, Copy, Export CSV, Edit and Delete in the pane', () => { compare('Add item button'); });
test('Stockpiles tab, no scope button: the pane without + Add item', () => { compare('Stockpiles tab, no scope button'); });
test('Removed characters: Characters: 3 (1 removed)', () => { compare('Removed characters ·'); });
test('Copy shopping list disabled: aria-disabled and the title Nothing is missing.', () => {
  const r = compare('Copy shopping list disabled');
  assert.equal(r.view.copyBtn.getAttribute('title'), 'Nothing is missing.');
});
test('Copy shopping list is enabled while an item is missing, and a click on the disabled button does nothing', () => {
  const r = draw('5.2 · S34');
  assert.equal(r.view.copyBtn.getAttribute('aria-disabled'), null);
  assert.equal(r.view.copyBtn.getAttribute('title'), null);
  const d = draw('Copy shopping list disabled');
  let n = 0;
  const { doc, root } = makeDom();
  const view = createStockpilesView(doc, { onSelect() {}, onNew() {}, onAddItem() {}, onEdit() {}, onDelete() {}, onCopyList: () => n++, onExportCsv() {}, onTarget() {}, onTargetMessage() {} });
  root.appendChild(view.root);
  view.setModel(d.m);
  view.copyBtn.click();
  assert.equal(n, 0, 'disabled: no copy');
  view.setModel(r.m);
  view.copyBtn.click();
  assert.equal(n, 1);
});

// ---- the target cell -------------------------------------------------------------------------------------------------------------------
test('5.1 F2 turns the target cell into input.as-input.as-cedit; the frame is matched; Esc cancels and the focus returns to the cell', () => {
  const r = draw('5.1 · S34');
  const cell = arrowTo(r.root, 2);
  assert.equal(cell, targetCell(r.root, 'Hobgoblin II'));
  key(byClass(r.view.root, 'as-grid')[0]!, 'F2', { target: cell });
  const input = byClass(cell, 'as-input')[0]!;
  assert.ok(input, 'the input is in the cell');
  assert.equal(input.getAttribute('class'), 'as-input as-cedit');
  assert.equal(input.getAttribute('aria-label'), 'Target for Hobgoblin II');
  assert.equal(input.value, '50');
  assert.equal(r.doc.activeElement, input, 'the input has the focus');
  assert.deepEqual(diffShapes(shapeOfBoard(splitOf(r.f)), shapeOfFake(r.view.root)), []);
  input.value = '60';
  input.fire('input');
  const esc = key(input, 'Escape');
  assert.equal(esc.defaultPrevented, true);
  assert.equal(byClass(r.view.root, 'as-cedit').length, 0, 'the cell is a cell again');
  assert.equal(targetCell(r.root, 'Hobgoblin II').textContent, '50', 'Esc keeps the stored target');
  assert.deepEqual(r.calls.targets, [], 'nothing saved');
  assert.equal(r.doc.activeElement, targetCell(r.root, 'Hobgoblin II'), 'the focus is back on the target cell');
});

test('a double click on a cell opens the target editor too', () => {
  const r = draw('5.1 · S34');
  rowNode(r.root, 'Cap Booster 400').childNodes[0]!.fire('dblclick');
  assert.equal(byClass(r.view.root, 'as-cedit').length, 1);
  assert.equal(r.view.editing(), 2);
});

test('Enter saves a whole number of 0 or more: the host hears (type id, target), the cell shows it, the focus returns', () => {
  const r = draw('5.1 · S34');
  const cell = targetCell(r.root, 'Hobgoblin II');
  cell.click();
  key(byClass(r.view.root, 'as-grid')[0]!, 'F2', { target: cell });
  const input = byClass(cell, 'as-input')[0]!;
  input.value = ' 60 ';
  input.fire('input');
  key(input, 'Enter');
  assert.deepEqual(r.calls.targets, [[3, 60]]);
  assert.equal(r.view.editing(), null);
  assert.equal(targetCell(r.root, 'Hobgoblin II').textContent, '60');
  assert.equal(r.doc.activeElement, targetCell(r.root, 'Hobgoblin II'));
  // 0 is a target
  const cell2 = targetCell(r.root, 'Cap Booster 400');
  cell2.click();
  key(byClass(r.view.root, 'as-grid')[0]!, 'F2', { target: cell2 });
  const in2 = byClass(cell2, 'as-input')[0]!;
  in2.value = '0';
  in2.fire('input');
  key(in2, 'Enter');
  assert.deepEqual(r.calls.targets.at(-1), [2, 0]);
});

test('Target error: a negative number keeps the cell open, marks it invalid and the host shows the message; typing clears it', () => {
  const r = draw('Target error');
  const cell = arrowTo(r.root, 2);
  key(byClass(r.view.root, 'as-grid')[0]!, 'F2', { target: cell });
  const input = byClass(cell, 'as-input')[0]!;
  input.value = '-5';
  input.fire('input');
  key(input, 'Enter');
  assert.deepEqual(r.calls.targets, []);
  assert.equal(r.view.editing(), 3, 'still open');
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.deepEqual(r.calls.messages, ['Enter a target of 0 or more.']);
  assert.deepEqual(diffShapes(shapeOfBoard(splitOf(r.f)), shapeOfFake(r.view.root)), []);
  input.value = '5';
  input.fire('input');
  assert.equal(input.getAttribute('aria-invalid'), null);
  assert.equal(r.calls.messages.at(-1), null, 'the message goes');
});

test('parseTarget: whole numbers of 0 or more only', () => {
  for (const [t, want] of [['0', 0], ['12', 12], [' 7 ', 7], ['', null], ['-1', null], ['1.5', null], ['1e3', null], ['abc', null], ['99999999999999999999', null]] as const) assert.equal(parseTarget(t), want, t);
});

test('a model that arrives while a cell is open waits for it; the open cell keeps its text', () => {
  const r = draw('5.1 · S34');
  const cell = targetCell(r.root, 'Hobgoblin II');
  cell.click();
  key(byClass(r.view.root, 'as-grid')[0]!, 'F2', { target: cell });
  const input = byClass(cell, 'as-input')[0]!;
  input.value = '77';
  input.fire('input');
  r.view.setModel({ ...r.m, lines: r.m.lines.map((l) => (l.name === 'Hobgoblin II' ? { ...l, have: 40, missing: 10 } : l)) });
  assert.equal(byClass(r.view.root, 'as-cedit').length, 1, 'the cell is still open');
  assert.equal(byClass(r.view.root, 'as-cedit')[0]!.value, '77');
  key(byClass(r.view.root, 'as-cedit')[0]!, 'Escape');
  assert.equal(rowNode(r.root, 'Hobgoblin II').textContent.includes('10'), true, 'the waiting model is drawn on close');
});

// ---- sorting ---------------------------------------------------------------------------------------------------------------------------
test('the columns are Item, Target, Have, Missing, State; the default sort is Missing, highest first, ties keep the order given', () => {
  assert.deepEqual(STOCK_COLUMNS.map((c) => c.label), ['Item', 'Target', 'Have', 'Missing', 'State']);
  const mk = (typeId: number, name: string, missing: number, state: StockLine['state']): StockLine => ({ typeId, name, target: 10, need: 10, have: 10 - missing, missing, state });
  const rows = [mk(1, 'B', 0, 'at'), mk(2, 'A', 5, 'near'), mk(3, 'C', 5, 'below'), mk(4, 'D', 9, 'below')];
  assert.deepEqual(sortStock(rows, [{ col: 'missing', dir: 'desc' }]).map((l) => l.name), ['D', 'A', 'C', 'B']);
  assert.deepEqual(sortStock(rows, [{ col: 'item', dir: 'asc' }]).map((l) => l.name), ['A', 'B', 'C', 'D']);
  assert.deepEqual(sortStock(rows, [{ col: 'state', dir: 'asc' }]).map((l) => l.state), ['below', 'below', 'near', 'at']);
});

// ---- the open target editor survives a click inside it and a scroll of the viewport
function openEditor(): { r: ReturnType<typeof draw>; cell: FakeNode; input: FakeNode } {
  const r = draw('5.2 · S34');
  const cell = arrowTo(r.root, 0);
  key(byClass(r.view.root, 'as-grid')[0]!, 'F2', { target: cell });
  const input = byClass(r.view.root, 'as-cedit')[0]!;
  return { r, cell, input };
}
test('H1 a click on the open editor reaches the cell as a bubbled click and does not destroy the input', () => {
  const { r, cell, input } = openEditor();
  r.doc.activeElement = null;
  input.focus();
  input.value = '12';
  input.fire('input');
  cell.fire('click', { target: input } as never); // the browser bubbles the input's click to the gridcell
  const now = byClass(r.view.root, 'as-cedit');
  assert.equal(now.length, 1);
  assert.equal(now[0], input, 'the same input node');
  assert.equal(r.doc.activeElement, input, 'the focus stays in the input');
  assert.equal(input.value, '12');
  key(input, 'Enter');
  assert.deepEqual(r.calls.targets.at(-1)![1], 12, 'the typed digits are saved');
});
test('H1 a click on another cell of the row still picks it', () => {
  const { r, cell } = openEditor();
  const row = cell.parentNode!;
  const other = byClass(row, 'as-cell')[0]!;
  other.fire('click', { target: other } as never);
  assert.equal(r.doc.activeElement, other, 'the click on a plain cell focuses it');
});
test('H1 a scroll of the viewport while editing keeps the input node, its text and its focus', () => {
  const { r, input } = openEditor();
  input.focus();
  input.value = '345';
  input.fire('input');
  const vp = byClass(r.view.root, 'as-vp')[0]!;
  for (const f of vp.listeners.get('scroll') ?? []) f({} as never);
  const now = byClass(r.view.root, 'as-cedit');
  assert.equal(now.length, 1);
  assert.equal(now[0], input, 'the same input node');
  assert.equal(input.value, '345');
  assert.equal(r.doc.activeElement, input, 'the focus is back in the input');
  key(input, 'Enter');
  assert.deepEqual(r.calls.targets.at(-1)![1], 345);
});
