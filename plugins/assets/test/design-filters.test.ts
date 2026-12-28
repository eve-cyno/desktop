// The filter bar (S08) and the filter entry dialog (S09) on the fake DOM against the frames of board-filters, and the bar wired into the Items list.
//
// Frames. S08: 2 of 2 (the row of chips with `Save…` and `Load`).
// S09: 9 of 11. The two date frames (Orders tab) are not drawn: the Items list has no date column, so its dialog has no date conditions.
// Shapes are compared with ids left out and `aria-label` / `aria-labelledby` of the dialog left out: the board gives the wide frame `aria-labelledby="as-flt-t"` and the
// solo frames `aria-label="Filter"`, and numbers the error ids per frame (`as-flt-e1` .. `e4`); both are checked by hand below. Texts, the selected options and the values are compared too.
// S11: 7 of 7 (the Load menu wide and narrow, the empty menu, the save dialog with a name and with none, the replace and the delete confirms). The same id rule:
// the wide frames carry `as-sf-hint` and `as-sv-t`, the solo frames none; checked by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, framesOf, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf, type BNode, type Frame } from './helpers/boards.js';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { createFilterBar, entryKey, keepOwners, parseStored, FILTER_KEY, type BarLabels } from '../src/view/filterbar.js';
import { S08 } from '../src/strings.js';
import { openConfirm, openSaveFilter, openSavedMenu, type SavedEntry } from '../src/view/savedfilters.js';
import { serializeFilter, type OwnerRefRow } from '../src/logic/ownerref.js';
import { bootPage, scanCells } from './helpers/removal-world.js';
import { LOCAL_TABLES } from '../src/store/schema.js';
import { openFilterEntry, ITEM_FIELDS, type EntryOpts } from '../src/view/filterentry.js';
import { el } from '../src/view/dom.js';
import { createNoMatch } from '../src/view/empty.js';
import { boot } from '../src/pages/main.js';
import { openStore } from '../src/store/store.js';
import { Requests, WorkerError } from '../src/pages/list-requests.js';
import { ListEngine } from '../src/worker/engine.js';
import { FilterError, runQuerySync, runQuery } from '../src/worker/query.js';
import { PATTERN_TIMEOUT_TEXT, type FilterEntry, type FilterSpec } from '../src/logic/filter.js';
import { MAX_TEXT, parseMessage, type Cond, type HolderChunkMsg, type Msg, type WorkerMsg } from '../src/worker/protocol.js';
import { fakeHost } from './fakes/host.js';
import { SCOPE_ASSETS } from './fakes/esi.js';
import { characterA } from './fixtures/assets.js';
import { FakeWorker } from './helpers/fake-worker.js';
import { T, typesPackBytes, universePackBytes } from './fixtures/packs.js';
import { T0, pressStart } from './helpers/rig.js';

const board = loadBoard('filters');
const rawText = (n: BNode): string => (n.tag === '#text' ? n.text ?? '' : n.kids.map(rawText).join(''));
const hasCls = (n: BNode, c: string): boolean => (n.attrs.class ?? '').split(/\s+/).includes(c);

// ---- S08 ------------------------------------------------------------------------------------------------------------------------
const PLACE = 'Kessra IV - Moon 3 - Sample Logistics Depot';
const labels: BarLabels = {
  col: (c) => (c === null ? 'Any column' : ({ name: 'Item', quantity: 'Quantity', owner: 'Owner', place: 'Place' } as Record<string, string>)[c] ?? c),
  place: () => PLACE,
};
const S08_SPEC: FilterSpec = {
  all: [
    { col: 'quantity', cond: { type: 'number', op: '>', value: 1000 } },
    { col: 'owner', cond: { type: 'owner', op: 'oneOf', ownerIds: [1, 2, 3] } },
    { col: 'place', cond: { type: 'place', op: 'in', placeIds: [60003760] }, off: true },
  ],
  anyOf: [{ col: 'name', cond: { type: 'text', op: 'contains', value: 'tritanium' } }, { col: 'name', cond: { type: 'text', op: 'contains', value: 'pyerite' } }],
};
const ATTRS = /^(role|aria-.+|data-any|data-off|type)$/;

function bar(spec: FilterSpec) {
  const { doc, root } = makeDom();
  const calls: string[] = [];
  const b = createFilterBar(doc, {
    count: el(doc, 'span', { class: 'as-count' }), labels,
    onAdd: () => calls.push('add'), onAddAny: () => calls.push('any'), onClear: () => calls.push('clear'), onEdit: (r) => calls.push(`edit ${r.group}:${r.index}`), onRemove: (r) => calls.push(`remove ${r.group}:${r.index}`),
    onSave: () => calls.push('save'), onLoad: () => calls.push('load'),
  });
  b.set(spec);
  root.appendChild(b.viewbar); root.appendChild(b.filters);
  return { b, calls, doc };
}

for (const [i, f] of framesOf(board, 'S08').entries()) {
  test(`S08 frame ${i + 1}: the chips and the buttons are the board's row`, () => {
    const want = findAll(f.root, 'as-filters')[0]!;
    const { b } = bar(S08_SPEC);
    assert.deepEqual(diffShapes(shapeOfBoard(want, { attrNames: ATTRS }), shapeOfFake(b.filters, { attrNames: ATTRS })), []);
    assert.deepEqual(textsOf(b.filters), textsOf(want));
  });
}

test('S08: with no filter the view bar holds `+ Filter` (board-list S06) and no row of chips', () => {
  const f = framesOf(loadBoard('list'), 'S06')[0]!;
  const want = findAll(f.root, 'as-vb-r')[0]!;
  const { b, calls } = bar({ all: [] });
  assert.equal(b.hasFilters, false);
  assert.deepEqual(diffShapes(shapeOfBoard(want, { attrNames: ATTRS }), shapeOfFake(byClass(b.viewbar, 'as-vb-r')[0]!, { attrNames: ATTRS })), []);
  assert.deepEqual(textsOf(byClass(b.viewbar, 'as-vb-r')[0]!), textsOf(want));
  byClass(b.viewbar, 'as-btn')[0]!.click();
  b.loadButton.click();
  assert.deepEqual(calls, ['add', 'load']);
  b.setLoadOpen(true);
  assert.equal(b.loadButton.getAttribute('aria-expanded'), 'true');
  b.set(S08_SPEC);
  assert.equal(b.loadButton.textContent, 'Load');
  assert.equal(b.loadButton.getAttribute('aria-expanded'), 'true', 'a redraw keeps the menu state');
});

test('S08: the buttons and the chips call back; the any-of chip is entry 0 of the group', () => {
  const { b, calls } = bar(S08_SPEC);
  const chips = byClass(b.filters, 'as-chip');
  chips[0]!.click(); chips[1]!.click(); chips[3]!.click();
  for (const name of ['+ Filter', '+ Any of', 'Save…', 'Load', 'Clear']) elements(b.filters).find((n) => n.tagName === 'button' && n.textContent === name)!.click();
  assert.deepEqual(calls, ['edit any:0', 'edit all:0', 'edit all:2', 'add', 'any', 'save', 'load', 'clear']);
});

test('S08: chip texts of every condition type', () => {
  const t = (e: FilterEntry): string => byClass(bar({ all: [e] }).b.filters, 'as-chip')[0]!.textContent;
  assert.equal(t({ col: null, cond: { type: 'text', op: 'matches', value: '^tri' } }), 'Any column matches pattern ^tri');
  assert.equal(t({ col: 'quantity', cond: { type: 'number', op: 'between', lo: 1000, hi: 2500.5 } }), 'Quantity between 1,000 and 2,500.5');
  assert.equal(t({ col: 'owner', cond: { type: 'owner', op: 'oneOf', ownerIds: [7] } }), 'Owner is one of 1 character');
  assert.equal(t({ col: 'copy', cond: { type: 'yesno', op: 'no' } }), 'copy is no');
  assert.equal(t({ col: 'name', cond: { type: 'text', op: 'notContains', value: 'x' }, off: true }), 'Item does not contain x (off)');
  assert.equal(t({ col: 'container', cond: { type: 'container', op: 'is', itemId: 5, holder: 0 } }), 'Container is 5');
});

// ---- S09 ------------------------------------------------------------------------------------------------------------------------
const OWNERS = ['Aster Quill', 'Brennik Sol', 'Corva Lune', 'Dask Morrow', 'Elin Varo', 'Halden Pike', 'Isra Tamm', 'Jorrin Vale', 'Kesa Ondrel', 'Lio Marsh', 'Maren Sotte', 'Nyle Orrin']
  .map((name, i) => ({ id: i + 1, name }));
const DLG_ATTRS = /^(role|aria-(?!label$|labelledby$|describedby$).+)$/;

function dialog(entry: FilterEntry | null, over: Partial<EntryOpts> = {}) {
  const { doc, root } = makeDom();
  const calls: string[] = [];
  const dlg = openFilterEntry(doc, {
    host: root, fields: ITEM_FIELDS, owners: OWNERS, entry,
    resolvePlace: (t) => (t === PLACE ? [60003760] : null), placeText: () => PLACE,
    onApply: (e) => { calls.push(`apply ${JSON.stringify(e)}`); return null; },
    onRemove: () => calls.push('remove'), onDuplicate: () => calls.push('duplicate'), onToggle: () => calls.push('toggle'), onClose: () => calls.push('close'),
    ...over,
  });
  const node = byClass(root, 'as-dlg')[0]!;
  return { dlg, doc, root, node, calls };
}
const boardDlg = (f: Frame): BNode => findAll(f.root, 'as-dlg')[0]!;
const walkB = (n: BNode, f: (x: BNode) => void): void => { f(n); n.kids.forEach((k) => walkB(k, f)); };
const walkF = (n: FakeNode, f: (x: FakeNode) => void): void => { f(n); n.childNodes.forEach((k) => walkF(k, f)); };

/** Selected option texts and input values, in document order, as the board shows them and as the fake DOM holds them. */
function stateOfBoard(n: BNode) {
  const out: string[] = [];
  walkB(n, (x) => {
    if (x.tag === 'select') out.push(`select=${rawText(x.kids.find((o) => o.attrs.selected !== undefined)!)}`);
    else if (x.tag === 'input') out.push(x.attrs.type === 'checkbox' ? 'checkbox=false' : `input=${x.attrs.value ?? ''}`);
  });
  return out;
}
function stateOfFake(n: FakeNode) {
  const out: string[] = [];
  walkF(n, (x) => {
    if (x.tagName === 'select') out.push(`select=${x.childNodes.find((o) => o.getAttribute('value') === x.value)!.textContent}`);
    else if (x.tagName === 'input') out.push(x.getAttribute('type') === 'checkbox' ? `checkbox=${(x as unknown as { checked: boolean }).checked === true}` : `input=${x.value}`);
  });
  return out;
}
function same(f: Frame, node: FakeNode, skip: { values?: boolean } = {}): void {
  const want = boardDlg(f);
  assert.deepEqual(diffShapes(shapeOfBoard(want, { ids: false, attrNames: DLG_ATTRS }), shapeOfFake(node, { ids: false, attrNames: DLG_ATTRS })), []);
  assert.deepEqual(textsOf(node), textsOf(want));
  if (!skip.values) assert.deepEqual(stateOfFake(node), stateOfBoard(want));
}
const setSel = (node: FakeNode, at: number, label: string): void => {
  const s = elements(node).filter((n) => n.tagName === 'select')[at]!;
  s.value = s.childNodes.find((o) => o.textContent === label)!.getAttribute('value')!;
  s.fire('change');
};
const inputs = (node: FakeNode): FakeNode[] => elements(node).filter((n) => n.tagName === 'input');
const button = (node: FakeNode, text: string): FakeNode => elements(node).find((n) => n.tagName === 'button' && n.textContent === text)!;
const errOf = (node: FakeNode): FakeNode | undefined => byClass(node, 'as-err')[0];

const FRAMES = framesOf(board, 'S09');
const QTY: FilterEntry = { col: 'quantity', cond: { type: 'number', op: '>', value: 1000 } };

test('S09 frame 1 (wide): the Quantity chip opened, focus in Value', () => {
  const { node, root, doc } = dialog(QTY);
  same(FRAMES[0]!, node);
  assert.equal(byClass(root, 'as-scrim').length, 1, 'the dialog sits in the scrim');
  assert.equal(node.getAttribute('aria-labelledby'), 'as-flt-t');
  assert.equal(elements(node).find((n) => n.tagName === 'h2')!.getAttribute('id'), 'as-flt-t');
  assert.equal(doc.activeElement, inputs(node)[0], 'the focus is in the Value input');
});

test('S09 frame 11 (narrow): the same dialog', () => {
  const { node } = dialog(QTY);
  same(FRAMES[10]!, node);
});

test('S09 frame 2: a new entry has Cancel and Apply only', () => {
  const { node, calls } = dialog(null);
  inputs(node)[0]!.value = 'hauler';
  same(FRAMES[1]!, node);
  button(node, 'Apply').click();
  return Promise.resolve().then(() => assert.deepEqual(calls.slice(0, 1), ['apply {"col":null,"cond":{"type":"text","op":"contains","value":"hauler"}}']));
});

test('S09 frame 3: a pattern that is not valid shows the reason under the field and keeps the dialog open', async () => {
  const { node, calls } = dialog({ col: 'name', cond: { type: 'text', op: 'matches', value: '(Hauler [0-9]' } });
  button(node, 'Apply').click();
  await Promise.resolve();
  const input = inputs(node)[0]!;
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.equal(input.getAttribute('aria-describedby'), errOf(node)!.getAttribute('id'));
  assert.match(errOf(node)!.textContent, /^This pattern is not valid: .+\.$/);
  assert.deepEqual(calls, [], 'nothing was applied');
  // the board's reason is its sample text; the engine's sentence is checked above
  const want = boardDlg(FRAMES[2]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want, { ids: false, attrNames: DLG_ATTRS }), shapeOfFake(node, { ids: false, attrNames: DLG_ATTRS })), []);
  assert.equal(findAll(want, 'as-err')[0]!.attrs.id, 'as-flt-e1');
});

test('S09 frame 4: the Worker stopped the pattern: its sentence is in the error slot', async () => {
  // the board shows `(a+)+b`; the engine refuses nested repeats at once, so the pattern here is one it accepts and the value check is skipped
  const { node, calls } = dialog({ col: 'container', cond: { type: 'text', op: 'matches', value: 'a+b' } }, { onApply: () => PATTERN_TIMEOUT_TEXT });
  button(node, 'Apply').click();
  await new Promise((r) => setTimeout(r, 0));
  same(FRAMES[3]!, node, { values: true });
  assert.deepEqual(calls, []);
});

test('S09 frame 5: between with a second value that is not a number', async () => {
  const { node } = dialog(null);
  setSel(node, 0, 'Quantity');
  setSel(node, 1, 'between');
  const [lo, hi] = inputs(node);
  lo!.value = '1,000'; hi!.value = 'lots';
  button(node, 'Apply').click();
  await Promise.resolve();
  same(FRAMES[4]!, node);
  assert.equal(hi!.getAttribute('aria-invalid'), 'true');
  assert.equal(lo!.getAttribute('aria-invalid'), null);
});

test('S09 frame 6: an owner list with nothing picked', async () => {
  const { node } = dialog({ col: 'owner', cond: { type: 'owner', op: 'oneOf', ownerIds: [1] } });
  (inputs(node)[0] as unknown as { checked: boolean }).checked = false;
  button(node, 'Apply').click();
  await Promise.resolve();
  same(FRAMES[5]!, node);
});

test('S09 frame 7: a place, is in, an entry that is switched off', () => {
  const { node } = dialog({ col: 'place', cond: { type: 'place', op: 'in', placeIds: [60003760] }, off: true });
  same(FRAMES[6]!, node);
});

test('S09 frame 10: yes/no has no Value field; Turn on', () => {
  const { node } = dialog({ col: 'copy', cond: { type: 'yesno', op: 'yes' }, off: true });
  same(FRAMES[9]!, node);
});

test('S09: the frames that are not drawn are the date frames of the Orders tab', () => {
  assert.equal(FRAMES.length, 11);
  const dateFrames = FRAMES.filter((f) => f.caption.includes('date (Orders tab)'));
  assert.equal(dateFrames.length, 2);
  const { node } = dialog(null);
  const cols = elements(node).filter((n) => n.tagName === 'select')[0]!.childNodes.map((o) => o.textContent);
  assert.ok(!cols.includes('Issued') && !cols.includes('Expires'));
});

test('S09: the condition list follows the column type and resets when the type changes', () => {
  const { node } = dialog(null);
  const conds = (): string[] => elements(node).filter((n) => n.tagName === 'select')[1]!.childNodes.map((o) => o.textContent);
  assert.deepEqual(conds(), ['contains', 'does not contain', 'is', 'is not', 'matches pattern']);
  setSel(node, 0, 'Value');
  assert.deepEqual(conds(), ['=', '≠', '>', '≥', '<', '≤', 'between']);
  setSel(node, 0, 'Owner');
  assert.deepEqual(conds(), ['is one of']);
  setSel(node, 0, 'Place');
  assert.deepEqual(conds(), ['is in']);
  setSel(node, 0, 'Single item');
  assert.deepEqual(conds(), ['is yes', 'is no']);
  assert.equal(inputs(node).length, 0);
  setSel(node, 0, 'Any column');
  assert.deepEqual(conds(), ['contains', 'does not contain', 'is', 'is not', 'matches pattern']);
});

test('S09: Apply builds each type of entry; a bad number, an empty value, an unknown place and no owner are refused with the board sentence', async () => {
  const run = async (set: (n: FakeNode) => void): Promise<{ applied: string[]; err: string | undefined }> => {
    const { node, calls } = dialog(null);
    set(node);
    button(node, 'Apply').click();
    await Promise.resolve();
    return { applied: calls.filter((c) => c.startsWith('apply')), err: errOf(node)?.textContent };
  };
  let r = await run((n) => { setSel(n, 0, 'Quantity'); setSel(n, 1, '≥'); inputs(n)[0]!.value = '1,500.5'; });
  assert.deepEqual(r.applied, ['apply {"col":"quantity","cond":{"type":"number","op":"≥","value":1500.5}}']);
  r = await run((n) => { setSel(n, 0, 'Quantity'); inputs(n)[0]!.value = 'many'; });
  assert.equal(r.err, 'Enter a number.');
  r = await run((n) => { setSel(n, 0, 'Quantity'); setSel(n, 1, 'between'); const [a, b] = inputs(n); a!.value = '9'; b!.value = '3'; });
  assert.deepEqual(r.applied, ['apply {"col":"quantity","cond":{"type":"number","op":"between","lo":3,"hi":9}}'], 'a reversed range is put in order');
  r = await run((n) => { inputs(n)[0]!.value = '  '; });
  assert.equal(r.err, 'Enter a value.');
  r = await run((n) => { setSel(n, 0, 'Place'); inputs(n)[0]!.value = 'Nowhere'; });
  assert.equal(r.err, 'No place with that name.');
  r = await run((n) => { setSel(n, 0, 'Place'); inputs(n)[0]!.value = PLACE; });
  assert.deepEqual(r.applied, [`apply {"col":"place","cond":{"type":"place","op":"in","placeIds":[60003760]}}`]);
  r = await run((n) => { setSel(n, 0, 'Owner'); });
  assert.equal(r.err, 'Pick at least one owner.');
  r = await run((n) => { setSel(n, 0, 'Owner'); (inputs(n)[2] as unknown as { checked: boolean }).checked = true; (inputs(n)[0] as unknown as { checked: boolean }).checked = true; });
  assert.deepEqual(r.applied, ['apply {"col":"owner","cond":{"type":"owner","op":"oneOf","ownerIds":[1,3]}}']);
  r = await run((n) => { setSel(n, 0, 'Blueprint copy'); setSel(n, 1, 'is no'); });
  assert.deepEqual(r.applied, ['apply {"col":"copy","cond":{"type":"yesno","op":"no"}}']);
});

test('S09: the buttons of an entry that exists, Esc cancels, Tab stays inside, the focus goes back to the opener', () => {
  const { doc, root } = makeDom();
  const opener = el(doc, 'button', { type: 'button' }, ['chip']);
  root.appendChild(opener);
  opener.focus();
  const calls: string[] = [];
  const dlg = openFilterEntry(doc, {
    host: root, fields: ITEM_FIELDS, owners: OWNERS, entry: QTY, resolvePlace: () => null, placeText: () => '', onApply: () => null,
    onRemove: () => calls.push('remove'), onDuplicate: () => calls.push('duplicate'), onToggle: () => calls.push('toggle'), onClose: () => calls.push('close'),
  });
  const scrim = byClass(root, 'as-scrim')[0]!;
  scrim.fire('keydown', { key: 'Escape' });
  assert.equal(dlg.isOpen, false);
  assert.equal(doc.activeElement, opener);
  assert.deepEqual(calls, ['close']);
  for (const [name, call] of [['Remove', 'remove'], ['Duplicate', 'duplicate'], ['Turn off', 'toggle']] as const) {
    const again = dialog(QTY);
    button(again.node, name).click();
    assert.deepEqual(again.calls, ['close', call], name);
    assert.equal(again.dlg.isOpen, false);
  }
  const t = dialog(QTY);
  const last = button(t.node, 'Apply');
  last.focus();
  const e = t.root.childNodes.find((n) => hasCls2(n, 'as-scrim'))!.fire('keydown', { key: 'Tab' });
  assert.ok(e.defaultPrevented);
  assert.notEqual(t.doc.activeElement, last, 'Tab from the last control wraps to the first');
});
function hasCls2(n: FakeNode, c: string): boolean { return (n.getAttribute('class') ?? '').split(/\s+/).includes(c); }

test('S09: Enter in a field applies; the dialog closes on a null answer and stays on a sentence', async () => {
  let answer: string | null = 'This pattern took too long and was stopped. Try a simpler one.';
  const { node, dlg, root } = dialog(QTY, { onApply: () => answer });
  byClass(root, 'as-scrim')[0]!.fire('keydown', { key: 'Enter', target: inputs(node)[0]! });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(dlg.isOpen, true);
  assert.equal(errOf(node)!.textContent, answer);
  answer = null;
  button(node, 'Apply').click();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(dlg.isOpen, false);
});

// ---- the filter bar --------------------------------------------------------------------------------------------------------------------------
test('S10: Clear filters calls back (the page undoes the cause and moves the focus)', () => {
  const { doc } = makeDom();
  let cleared = 0;
  const nm = createNoMatch(doc, { filters: 2, search: false, onClearFilters: () => { cleared++; } });
  nm.clearFiltersBtn!.click();
  assert.equal(cleared, 1);
  assert.deepEqual(textsOf(nm.root).slice(0, 3), ['No items match', '2 filters are on.', 'Clear filters']);
});

// ---- S11 ------------------------------------------------------------------------------------------------------------------------
const S11F = framesOf(board, 'S11');
const ENTRIES: SavedEntry[] = [{ id: 3, name: 'Big ore', lost: 0 }, { id: 2, name: 'Kessra ships', lost: 0 }, { id: 1, name: 'Alt minerals', lost: 2 }];
const MENU_ATTRS = /^(role|aria-.+|tabindex|type)$/;
const NO_REF_ATTRS = /^(role|tabindex|type|aria-(?!label$|labelledby$|describedby$).+)$/;

function menu(entries: SavedEntry[] = ENTRIES) {
  const { doc, root } = makeDom();
  const calls: string[] = [];
  const anchor = el(doc, 'button', { type: 'button', class: 'as-btn sm' }, ['Load']);
  root.appendChild(anchor);
  anchor.focus();
  const m = openSavedMenu(doc, {
    host: root, anchor, entries,
    onLoad: (id, add) => calls.push(`load ${id}${add ? ' add' : ''}`), onRename: (id) => calls.push(`rename ${id}`), onDelete: (id) => calls.push(`delete ${id}`), onClose: () => calls.push('close'),
  });
  const node = byClass(root, 'as-sfm')[0]!;
  return { m, doc, root, node, calls, anchor };
}
const boardMenu = (f: Frame): BNode => findAll(f.root, 'as-sfm')[0]!;
const items = (node: FakeNode): FakeNode[] => elements(node).filter((n) => n.getAttribute('role') === 'menuitem');
const key = (n: FakeNode, k: string, more: Record<string, unknown> = {}) => n.fire('keydown', { key: k, ...more } as never);

test('S11 frame 1 (wide): the Load menu, one entry lost two characters, focus on the second entry', () => {
  const { node, doc } = menu();
  key(items(node)[0]!, 'ArrowDown');
  const want = boardMenu(S11F[0]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want, { attrNames: MENU_ATTRS }), shapeOfFake(node, { attrNames: MENU_ATTRS })), []);
  assert.deepEqual(textsOf(node), textsOf(want));
  assert.equal(doc.activeElement, items(node)[3], 'the name of Kessra ships');
  assert.equal(node.getAttribute('aria-describedby'), 'as-sf-hint');
});

test('S11 frame 7 (narrow): the same menu, focus on the first entry; it sits under Load, right edge on Load, 320 px (board-ot3-2 LM-1)', () => {
  const { doc, root } = makeDom();
  const anchor = el(doc, 'button', { type: 'button' }, ['Load']) as unknown as FakeNode & { getBoundingClientRect(): object };
  root.appendChild(anchor);
  (root as unknown as { getBoundingClientRect(): object }).getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 600, width: 400, height: 600 });
  anchor.getBoundingClientRect = () => ({ left: 300, top: 280, right: 340, bottom: 304, width: 40, height: 24 });
  openSavedMenu(doc, { host: root, anchor, entries: ENTRIES, onLoad() {}, onRename() {}, onDelete() {} });
  const node = byClass(root, 'as-sfm')[0]!;
  const want = boardMenu(S11F[6]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want, { ids: false, attrNames: NO_REF_ATTRS }), shapeOfFake(node, { ids: false, attrNames: NO_REF_ATTRS })), []);
  assert.deepEqual(textsOf(node), textsOf(want));
  assert.equal(doc.activeElement, items(node)[0]);
  assert.equal(node.getAttribute('style'), 'top:308px;left:20px;width:320px');
});

test('S11 frame 2: the Load menu with nothing saved', () => {
  const { node, doc } = menu([]);
  const want = boardMenu(S11F[1]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want, { attrNames: MENU_ATTRS }), shapeOfFake(node, { attrNames: MENU_ATTRS })), []);
  assert.deepEqual(textsOf(node), textsOf(want));
  assert.equal(doc.activeElement, items(node)[0]);
});

// "No saved filters yet." stayed open until Load was clicked again, even when clicking elsewhere.
const docFire = (doc: object, type: string, e: Record<string, unknown>): void => { for (const f of (doc as { listeners: Map<string, Array<(e: never) => void>> }).listeners.get(type) ?? []) f({ type, ...e } as never); };

test('S11 menu leaves like the other menus: a press outside (empty menu and filled one), Esc wherever the focus is, a focus move away; Load and the menu itself keep it', () => {
  for (const entries of [[], ENTRIES]) {
    const { doc, root, node, calls, anchor } = menu(entries);
    const outside = el(doc, 'button', { type: 'button' }, ['Elsewhere']);
    root.appendChild(outside);
    outside.focus();
    docFire(doc, 'pointerdown', { target: node });
    assert.equal(byClass(root, 'as-sfm').length, 1, 'a press inside the menu keeps it');
    docFire(doc, 'pointerdown', { target: anchor });
    assert.equal(byClass(root, 'as-sfm').length, 1, 'a press on Load is its own toggle');
    docFire(doc, 'pointerdown', { target: outside });
    assert.equal(byClass(root, 'as-sfm').length, 0, `a press elsewhere closes it (${entries.length} entries)`);
    assert.deepEqual(calls, ['close']);
    assert.equal(doc.activeElement, outside, 'and the focus stays where the user put it');
  }
  const esc = menu([]);
  esc.anchor.focus();
  docFire(esc.doc, 'keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(byClass(esc.root, 'as-sfm').length, 0, 'Esc closes it with the focus off the item');
  assert.equal(esc.doc.activeElement, esc.anchor, 'and the focus goes back to Load');
  assert.deepEqual(esc.calls, ['close']);
  const gone = menu();
  const stray = el(gone.doc, 'button', { type: 'button' }, ['Stray']);
  gone.root.appendChild(stray);
  gone.node.fire('focusout', { relatedTarget: items(gone.node)[1]! } as never);
  assert.equal(byClass(gone.root, 'as-sfm').length, 1, 'a focus move inside the menu keeps it');
  gone.node.fire('focusout', { relatedTarget: stray } as never);
  assert.equal(byClass(gone.root, 'as-sfm').length, 0, 'a focus move to an outside element closes it');
  docFire(gone.doc, 'pointerdown', { target: stray });
  assert.deepEqual(gone.calls, ['close'], 'a closed menu ignores later presses and keys');
});

test('S11 menu: a click loads, Ctrl+click and Ctrl+Enter add, Rename and Delete call back; every choice closes the menu and the focus leaves it', () => {
  const pick = (f: (node: FakeNode) => void): string[] => { const { node, calls, root } = menu(); f(node); assert.equal(byClass(root, 'as-sfm').length, 0, 'closed'); return calls; };
  assert.deepEqual(pick((n) => items(n)[0]!.click()), ['load 3', 'close']);
  assert.deepEqual(pick((n) => items(n)[3]!.fire('click', { ctrlKey: true } as never)), ['load 2 add', 'close']);
  assert.deepEqual(pick((n) => items(n)[6]!.fire('click', { metaKey: true } as never)), ['load 1 add', 'close']);
  assert.deepEqual(pick((n) => key(items(n)[0]!, 'Enter')), ['load 3', 'close']);
  assert.deepEqual(pick((n) => key(items(n)[0]!, 'Enter', { ctrlKey: true })), ['load 3 add', 'close']);
  assert.deepEqual(pick((n) => items(n)[4]!.click()), ['rename 2', 'close']);
  assert.deepEqual(pick((n) => items(n)[8]!.click()), ['delete 1', 'close']);
});

test('S11 menu keys: Up and Down move between entries, Left and Right within one, Home and End; Esc and Tab close and give the focus back to Load', () => {
  const { node, doc, calls, anchor, root } = menu();
  const at = (): number => items(node).indexOf(doc.activeElement as FakeNode);
  const press = (k: string): void => { key(doc.activeElement as FakeNode, k); };
  press('ArrowRight'); assert.equal(at(), 1);
  press('ArrowRight'); assert.equal(at(), 2);
  press('ArrowRight'); assert.equal(at(), 0, 'Right wraps within the entry');
  press('ArrowLeft'); assert.equal(at(), 2);
  press('ArrowDown'); assert.equal(at(), 5, 'Down keeps the column');
  press('ArrowUp'); press('ArrowUp'); assert.equal(at(), 8, 'Up wraps');
  press('Home'); assert.equal(at(), 0);
  press('End'); assert.equal(at(), 6);
  assert.deepEqual(items(node).map((n) => n.getAttribute('tabindex')), ['-1', '-1', '-1', '-1', '-1', '-1', '0', '-1', '-1'], 'one tab stop');
  const esc = key(doc.activeElement as FakeNode, 'Escape');
  assert.equal(esc.defaultPrevented, true);
  assert.equal(byClass(root, 'as-sfm').length, 0);
  assert.equal(doc.activeElement, anchor);
  assert.deepEqual(calls, ['close']);
  const again = menu();
  key(items(again.node)[0]!, 'Tab');
  assert.equal(byClass(again.root, 'as-sfm').length, 0);
  assert.deepEqual(again.calls, ['close']);
  const empty = menu([]);
  key(items(empty.node)[0]!, 'Enter');
  assert.deepEqual(empty.calls, [], 'the empty item does nothing');
});

function saveDlg(over: Partial<Parameters<typeof openSaveFilter>[1]> = {}) {
  const { doc, root } = makeDom();
  const calls: string[] = [];
  const opener = el(doc, 'button', { type: 'button' }, ['Save…']);
  root.appendChild(opener);
  opener.focus();
  const d = openSaveFilter(doc, { host: root, tab: 'Items', taken: (n) => n === 'Big ore', onSave: (n, replace) => calls.push(`save ${n}${replace ? ' replace' : ''}`), onClose: () => calls.push('close'), ...over });
  return { d, doc, root, calls, opener, node: byClass(root, 'as-dlg')[0]! };
}

test('S11 frame 3 (wide): Save filter with a name, focus in Name', () => {
  const { root, node, doc } = saveDlg();
  inputs(node)[0]!.value = 'Big ore';
  const want = findAll(S11F[2]!.root, 'as-scrim')[0]!;
  const got = byClass(root, 'as-scrim')[0]!;
  assert.deepEqual(diffShapes(shapeOfBoard(want), shapeOfFake(got)), []);
  assert.deepEqual(textsOf(got), textsOf(want));
  assert.deepEqual(stateOfFake(got), stateOfBoard(want));
  assert.equal(doc.activeElement, inputs(node)[0]);
});

test('S11 frame 4: Save with no name shows the error under the field', () => {
  const { node, calls, doc } = saveDlg();
  inputs(node)[0]!.value = '   ';
  button(node, 'Save').click();
  const want = boardDlg(S11F[3]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want, { ids: false, attrNames: DLG_ATTRS }), shapeOfFake(node, { ids: false, attrNames: DLG_ATTRS })), []);
  assert.deepEqual(textsOf(node), textsOf(want));
  assert.equal(inputs(node)[0]!.getAttribute('aria-describedby'), 'as-sv-e');
  assert.equal(errOf(node)!.getAttribute('id'), 'as-sv-e');
  assert.equal(doc.activeElement, inputs(node)[0]);
  assert.deepEqual(calls, []);
  inputs(node)[0]!.value = 'Mine';
  key(inputs(node)[0]!, 'Enter');
  assert.deepEqual(calls, ['save Mine', 'close'], 'Enter saves; the name is trimmed');
});

test('S11 frame 5: the name exists: the replace question, focus on Cancel; Cancel goes back to the name, Replace saves over it', () => {
  const { node, calls, root, doc, opener } = saveDlg();
  inputs(node)[0]!.value = ' Big ore ';
  button(node, 'Save').click();
  const dlgs = byClass(root, 'as-dlg');
  assert.equal(dlgs.length, 2, 'the question opens over the save dialog');
  const q = dlgs[1]!;
  const want = boardDlg(S11F[4]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want), shapeOfFake(q)), []);
  assert.deepEqual(textsOf(q), textsOf(want));
  assert.equal(doc.activeElement, button(q, 'Cancel'));
  button(q, 'Cancel').click();
  assert.equal(byClass(root, 'as-dlg').length, 1);
  assert.equal(doc.activeElement, inputs(node)[0]);
  assert.deepEqual(calls, []);
  button(node, 'Save').click();
  button(byClass(root, 'as-dlg')[1]!, 'Replace').click();
  assert.deepEqual(calls, ['save Big ore replace', 'close']);
  assert.equal(byClass(root, 'as-dlg').length, 0);
  assert.equal(doc.activeElement, opener);
});

test('S11 rename: the save dialog with the old name; the same name is no question; Esc cancels', () => {
  const { node, calls, root } = saveDlg({ name: 'Big ore' });
  assert.equal(inputs(node)[0]!.value, 'Big ore');
  button(node, 'Save').click();
  assert.equal(byClass(root, 'as-dlg').length, 0, 'its own name is not a clash');
  assert.deepEqual(calls, ['save Big ore', 'close']);
  const esc = saveDlg();
  key(byClass(esc.root, 'as-scrim')[0]!, 'Escape');
  assert.deepEqual(esc.calls, ['close']);
});

test('S11 frame 6: the delete question, focus on Cancel; Delete calls back, Cancel does not', () => {
  const { doc, root } = makeDom();
  let ok = 0;
  const c = openConfirm(doc, { host: root, text: 'Delete the filter "Big ore"?', ok: 'Delete', onOk: () => { ok++; } });
  const q = byClass(root, 'as-dlg')[0]!;
  const want = boardDlg(S11F[5]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want), shapeOfFake(q)), []);
  assert.deepEqual(textsOf(q), textsOf(want));
  assert.equal(doc.activeElement, button(q, 'Cancel'));
  button(q, 'Cancel').click();
  assert.equal(ok, 0);
  assert.equal(c.isOpen, false);
  openConfirm(doc, { host: root, text: 'x', ok: 'Delete', onOk: () => { ok++; } });
  button(byClass(root, 'as-dlg')[0]!, 'Delete').click();
  assert.equal(ok, 1);
  assert.equal(byClass(root, 'as-dlg').length, 0);
});

test('S11: the frames are the seven of the board', () => {
  assert.equal(S11F.length, 7);
});

test('stored filters: a text value over MAX_TEXT (saved earlier, live or named) is never read back, so the Worker never gets bad_message', () => {
  const LIVE = 'filter:live:items';
  const none = { spec: { all: [] }, lost: 0, refused: true };
  const text = (value: string): FilterEntry => ({ col: 'name', cond: { type: 'text', op: 'contains', value } });
  assert.deepEqual(parseStored({ all: [text('a'.repeat(MAX_TEXT))] }, LIVE, []).spec, { all: [text('a'.repeat(MAX_TEXT))] }, 'the limit itself is kept');
  for (const raw of [{ all: [text('a'.repeat(MAX_TEXT + 1))] }, { all: [QTY], anyOf: [text('b'.repeat(9000))] }]) {
    const got = parseStored(JSON.stringify(raw), 'filter:saved:3', []);
    assert.deepEqual(got, none);
    assert.deepEqual(parseStored(raw, LIVE, []), none);
    assert.equal(parseMessage({ type: 'query', gen: 1, sort: [{ col: 'name', dir: 'asc' }], conds: [{ k: 'filter', spec: got.spec }] })?.type, 'query', 'what is read back goes through the Worker check');
  }
});

// ---- what is kept --------------------------------------------------------------------------------------------------------
test('stored filters: no owner id and no container condition in the JSON; parseStored resolves the owner refs of its own ref only, reads only what the Worker accepts, whole', () => {
  const O1 = 90000001, O2 = 90000002, LIVE = 'filter:live:items';
  const own = (ids: number[]): FilterEntry => ({ col: 'owner', cond: { type: 'owner', op: 'oneOf', ownerIds: ids } });
  const spec: FilterSpec = { all: [QTY, own([O1]), { col: 'container', cond: { type: 'container', op: 'is', itemId: 1004, holder: 0 } }], anyOf: [own([O2])] };
  const s = serializeFilter(spec, LIVE);
  assert.ok(!/9000000|1004|container|ownerIds/.test(s.json));
  assert.deepEqual(parseStored(s.json, LIVE, s.refs), { spec: { all: [QTY, own([O1])], anyOf: [own([O2])] }, lost: 0 });
  assert.deepEqual(parseStored(JSON.parse(s.json), LIVE, s.refs).spec, { all: [QTY, own([O1])], anyOf: [own([O2])] }, 'the object form too');
  assert.deepEqual(parseStored(s.json, LIVE, s.refs.filter((r) => r.holderId !== O2)), { spec: { all: [QTY, own([O1])] }, lost: 1 }, 'a lost owner is counted and its condition goes');
  const none = { spec: { all: [] }, lost: 0, refused: true };
  assert.deepEqual(parseStored('not json', LIVE, []), none);
  for (const cond of [{ type: 'number', op: '=', value: 1234567890123 }, { type: 'number', op: 'between', lo: 1, hi: 2 }, { type: 'text', op: 'is', value: '1234567890123' }]) {
    assert.deepEqual(parseStored({ all: [QTY], anyOf: [{ col: 'itemId', cond }] }, LIVE, []), none, `an Item ID condition is never read back (${cond.op})`);
  }
  assert.deepEqual(parseStored({ all: [{ col: 'x', cond: { type: 'text', op: 'nope', value: 1 } }, QTY] }, LIVE, []), none, 'half a filter is no filter');
  assert.deepEqual(parseStored({ all: [QTY, own([1])] }, LIVE, []), none, 'an owner id in the stored form is refused');
  assert.deepEqual(parseStored({ all: [QTY, { col: 'container', cond: { type: 'container', op: 'is', itemId: 5, holder: 0 } }] }, LIVE, []), none, 'a container condition is never read back');
  const ref = (r: string, n: unknown = 1): unknown => ({ all: [QTY, { col: 'owner', cond: { type: 'owner', op: 'oneOf', ref: r, n } }] });
  const q20: OwnerRefRow[] = [{ ownerCharId: O1, ref: 'q20:c1', holderKind: 'char', holderId: O1 }, { ownerCharId: O1, ref: 'filter:saved:7', holderKind: 'char', holderId: O1 }];
  for (const r of ['q20:c1', 'filter:saved:7', 'filter:live:items2', 'filter:live:items#x']) assert.deepEqual(parseStored(ref(r), LIVE, q20), none, `a ref of another holder (${r}) is never read`);
  for (const n of [-1, 1.5, '1', null]) assert.deepEqual(parseStored(ref(LIVE, n), LIVE, []), none, `n ${String(n)}`);
  assert.deepEqual(parseStored(ref(`${LIVE}#2`, 3), LIVE, []), { spec: { all: [QTY] }, lost: 3 });
  // A stored owner condition is exactly {type, op, ref, n}: ids beside the ref, or any other key, are refused even when the ref resolves.
  const mine: OwnerRefRow[] = [{ ownerCharId: O1, ref: LIVE, holderKind: 'char', holderId: O1 }];
  assert.deepEqual(parseStored(ref(LIVE), LIVE, mine), { spec: { all: [QTY, own([O1])] }, lost: 0 });
  const extra = (k: string, v: unknown): unknown => ({ all: [QTY, { col: 'owner', cond: { type: 'owner', op: 'oneOf', ref: LIVE, n: 1, [k]: v } }] });
  assert.deepEqual(parseStored(extra('ownerIds', [O2]), LIVE, mine), none, 'owner ids next to a ref are refused');
  assert.deepEqual(parseStored(extra('note', 'x'), LIVE, mine), none, 'an unknown key is refused');
});

// ---- the engine side ------------------------------------------------------------------------------------------------------------
const NOW = 1_800_000_000_000;
const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
function engine(): ListEngine {
  const e = new ListEngine();
  e.run({ type: 'init', types: buf(typesPackBytes()), universe: buf(universePackBytes()), timeZone: 'UTC', timeBasis: 'utc', now: NOW });
  e.run({ type: 'places', roots: [{ id: 60003760, kind: 'station', label: 'Jita IV', systemId: 30000142 }] });
  e.run({ type: 'holders', holders: [{ idx: 0, ownerId: 9001, name: 'Alpha', attention: false, dataAsOf: NOW }] });
  e.run({ type: 'load-begin', gen: 1, total: 5 });
  const n = 5, root = Float64Array.from([60003760, 60003760, 60003760, 60003760, 60003760]);
  const m: HolderChunkMsg = {
    type: 'holder-chunk', gen: 1, holder: 0, itemId: Float64Array.from([100, 101, 102, 103, 104]), typeId: Int32Array.from([T.tritanium, T.pyerite, T.rifter, T.tritanium, T.drake]),
    quantity: Float64Array.from([1500, 1000, 1, 20, 1]), locationId: root, rootId: root, rootType: new Uint8Array(n), flag: new Uint16Array(n), flagNames: ['Hangar'],
    bits: new Uint8Array(n), depth: new Uint8Array(n), names: [],
  };
  e.run(m);
  e.run({ type: 'load-end', gen: 1 });
  return e;
}

test('a pattern is timed on the slices only: the time a yield hands to the page is not the filter\'s', () => {
  const e = engine();
  let now = 0;
  const conds: Cond[] = [{ k: 'filter', spec: { all: [{ col: 'name', cond: { type: 'text', op: 'matches', value: 'a' } }] } }];
  const g = (await_: number) => {
    const it = (function* () { return yield* runQuery(e.cols, { sort: [], conds }, { clock: () => now, yieldEvery: 1 }); })();
    for (;;) { const s = it.next(); if (s.done) return s.value; now += await_; }
  };
  const res = g(10_000); // ten seconds between the slices, none inside them
  assert.equal(res.count, 3);
  assert.throws(() => runQuerySync(e.cols, { sort: [], conds }, { clock: (() => { let c = 0; return () => (c++ === 0 ? 0 : 500); })() }), (err: unknown) => err instanceof FilterError && err.code === 'pattern_timeout');
});

test('the Container column is filterable: the text is the one the cell shows', () => {
  const e = engine();
  const ids = (value: string): number => runQuerySync(e.cols, { sort: [], conds: [{ k: 'filter', spec: { all: [{ col: 'container', cond: { type: 'text', op: 'contains', value } }] } }] }, { env: e.env }).count;
  assert.equal(ids('hang'), 5);
  assert.equal(ids('nothing'), 0);
});

test('a Worker error reaches the waiting request with its sentence, not only its code', async () => {
  const sent: Msg[] = [];
  let push: (m: WorkerMsg) => void = () => undefined;
  const client = { send: (m: Msg) => { sent.push(m); }, onMessage: (f: (m: WorkerMsg) => void) => { push = f; } } as never;
  const r = new Requests(client);
  const p = r.details().detail(0);
  void p;
  const q = r.tree().expandAll();
  const gen = (sent[1] as { gen: number }).gen;
  push({ type: 'error', gen, code: 'pattern_invalid', text: 'This pattern is not valid: x.' });
  await assert.rejects(q, (err: unknown) => err instanceof WorkerError && err.code === 'pattern_invalid' && err.text === 'This pattern is not valid: x.' && err.message === 'pattern_invalid');
});

// A Worth error (`of: 'worth'`) belongs to the Worth page; a waiting tree or detail request is not failed by it, whatever its gen.
test('an error that belongs to a Worth request does not fail a waiting tree or detail request; an error without `of` still does', async () => {
  const sent: Msg[] = [];
  let push: (m: WorkerMsg) => void = () => undefined;
  const client = { send: (m: Msg) => { sent.push(m); }, onMessage: (f: (m: WorkerMsg) => void) => { push = f; } } as never;
  const r = new Requests(client);
  let treeDone: string | null = null, detailDone: string | null | undefined;
  const t = r.tree().expandAll().then(() => { treeDone = 'ok'; }, (e: unknown) => { treeDone = `rejected ${(e as Error).message}`; });
  const d = r.details().detail(0).then((v) => { detailDone = v === null ? 'null' : 'data'; });
  const top = Math.max(...sent.map((m) => (m as { gen: number }).gen));
  push({ type: 'error', gen: top + 10, code: 'internal', of: 'worth' });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(treeDone, null, 'the tree request still waits');
  assert.equal(detailDone, undefined, 'the detail request still waits');
  push({ type: 'error', gen: top, code: 'internal' });
  await Promise.all([t, d]);
  assert.equal(treeDone, 'rejected internal', 'an error without `of` still fails what it covers');
  assert.equal(detailDone, 'null');
});

// ---- the page ------------------------------------------------------------------------------------------------------------------
async function rig(id = 1) {
  const h = fakeHost({ start: T0, characters: [{ id, name: 'Dask Morrow' }], settings: { hourlyDays: 90, syncPaused: false } });
  h.esi.account(id, { scopes: [SCOPE_ASSETS], assets: characterA() });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  await openStore(h.db);
  await pressStart(h);
  const dom = makeDom();
  const workers: FakeWorker[] = [];
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: () => { const w = new FakeWorker(); workers.push(w); return w; } } });
  for (let t = 0; t < 120_000; t += 1000) await h.clock.advance(1000);
  return { h, dom, app, workers };
}
const tick = async (h: Awaited<ReturnType<typeof rig>>['h'], n = 3): Promise<void> => { for (let i = 0; i < n; i++) await h.clock.advance(1000); };
const countText = (root: FakeNode): string => byClass(root, 'as-count')[0]?.textContent ?? '';
const scrim = (root: FakeNode): FakeNode | undefined => byClass(root, 'as-scrim')[0];
const stored = async (h: Awaited<ReturnType<typeof rig>>['h']): Promise<string | null> => {
  const r = await h.db.query({ sql: 'SELECT value FROM ui_state WHERE key = ?1', params: [FILTER_KEY], limit: 1 });
  return r.rows.length === 0 ? null : String(r.rows[0]![0]);
};
const addFilter = (root: FakeNode): void => { elements(root).find((n) => n.tagName === 'button' && n.textContent === '+ Filter')!.click(); };

test('page: + Filter opens the dialog; Apply filters the list, shows the chip and the count, and keeps the filter in ui_state', async () => {
  const { h, dom, app } = await rig();
  const all = Number(/^([\d,]+) items$/.exec(countText(dom.root))![1]!.replace(/,/g, ''));
  addFilter(dom.root);
  const d = scrim(dom.root)!.childNodes[0]!;
  setSel(d, 0, 'Item');
  inputs(d)[0]!.value = 'tritanium';
  button(d, 'Apply').click();
  await tick(h);
  assert.equal(scrim(dom.root), undefined, 'the dialog closed');
  const chip = byClass(dom.root, 'as-chip')[0]!;
  assert.equal(chip.textContent, 'Item contains tritanium');
  assert.match(countText(dom.root), new RegExp(`^\\d+ of ${all.toLocaleString('en-US')} items$`));
  assert.equal(await stored(h), JSON.stringify({ all: [{ col: 'name', cond: { type: 'text', op: 'contains', value: 'tritanium' } }] }));
  void app;
});

// ---- the page: saved filters (S11) and the live filter in owner_ref -----------------------------------------------------------------
const BIG = 90000001; // a character id no fixture count or type id can be mistaken for
type H = Awaited<ReturnType<typeof rig>>['h'];
const q20Rows = (h: H): string => JSON.stringify(h.db.raw.prepare("SELECT * FROM owner_ref WHERE ref LIKE 'q20:%' ORDER BY ref, owner_char_id").all());
const refRowsOf = (h: H, like: string): [string, number][] =>
  (h.db.raw.prepare('SELECT ref, holder_id FROM owner_ref WHERE ref LIKE ? ORDER BY ref, holder_id').all(like) as { ref: string; holder_id: number }[]).map((r) => [r.ref, Number(r.holder_id)]);
const savedRows = (h: H): [number, string, string][] =>
  (h.db.raw.prepare('SELECT id, view, name FROM saved_filter ORDER BY id').all() as { id: number; view: string; name: string }[]).map((r) => [Number(r.id), r.view, r.name]);
const btn = (root: FakeNode, text: string): FakeNode | undefined => elements(root).find((n) => n.tagName === 'button' && n.textContent === text);
const chips = (root: FakeNode): string[] => byClass(root, 'as-chip').map((c) => c.textContent);
/** Load opens its menu once the saved filters are read from the store. */
const openMenu = async (h: H, root: FakeNode): Promise<FakeNode> => { btn(root, 'Load')!.click(); await tick(h, 1); return byClass(root, 'as-sfm')[0]!; };
async function ownerFilter(h: H, root: FakeNode): Promise<void> {
  addFilter(root);
  const d = scrim(root)!.childNodes[0]!;
  setSel(d, 0, 'Owner');
  (inputs(d).find((i) => i.getAttribute('type') === 'checkbox') as unknown as { checked: boolean }).checked = true;
  button(d, 'Apply').click();
  await tick(h);
}
async function saveAs(h: H, root: FakeNode, name: string): Promise<FakeNode | undefined> {
  btn(root, 'Save…')!.click();
  const d = byClass(root, 'as-dlg')[0]!;
  inputs(d)[0]!.value = name;
  button(d, 'Save').click();
  await tick(h);
  return byClass(root, 'as-dlg')[0];
}
const noId = (h: H): string[] => scanCells(h, LOCAL_TABLES, { ids: new Set([BIG]), names: [] });

test('page S11: Save… keeps the filter by name; its owner is an owner_ref row and no local cell holds the id (P3); the q20 rows are untouched', async () => {
  const { h, dom } = await rig(BIG);
  const q20 = q20Rows(h);
  assert.notEqual(q20, '[]', 'precondition: the sync wrote the q20 index map');
  await ownerFilter(h, dom.root);
  assert.deepEqual(chips(dom.root), ['Owner is one of 1 character']);
  assert.equal(await stored(h), JSON.stringify({ all: [{ col: 'owner', cond: { type: 'owner', op: 'oneOf', ref: 'filter:live:items', n: 1 } }] }), 'the live filter keeps a ref');
  assert.deepEqual(refRowsOf(h, 'filter:%'), [['filter:live:items', BIG]]);
  assert.equal(await saveAs(h, dom.root, '  Mine '), undefined, 'the dialog closed');
  assert.deepEqual(savedRows(h), [[1, 'items', 'Mine']]);
  assert.deepEqual(refRowsOf(h, 'filter:%'), [['filter:live:items', BIG], ['filter:saved:1', BIG]]);
  assert.deepEqual(noId(h), []);
  assert.equal(q20Rows(h), q20);
  assert.equal(dom.doc.activeElement, btn(dom.root, 'Save…'), 'the focus is back on Save…');
});

test('page S11: Load puts a saved filter in place, Ctrl+click adds it; the menu shows what was lost; Esc closes the menu through the shell', async () => {
  const { h, dom } = await rig(BIG);
  await ownerFilter(h, dom.root);
  await saveAs(h, dom.root, 'Mine');
  btn(dom.root, 'Clear')!.click();
  await tick(h);
  assert.deepEqual(chips(dom.root), []);
  let m = await openMenu(h, dom.root);
  assert.equal(btn(dom.root, 'Load')!.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(items(m).map((i) => i.textContent), ['Mine', 'Rename', 'Delete']);
  items(m)[0]!.click();
  await tick(h);
  assert.deepEqual(chips(dom.root), ['Owner is one of 1 character']);
  assert.equal(btn(dom.root, 'Load')!.getAttribute('aria-expanded'), 'false');
  m = await openMenu(h, dom.root);
  items(m)[0]!.fire('click', { ctrlKey: true } as never);
  await tick(h);
  assert.deepEqual(chips(dom.root), ['Owner is one of 1 character', 'Owner is one of 1 character'], 'added to the current filter');
  // a saved filter whose character went: counted in the menu
  h.db.raw.prepare("INSERT INTO saved_filter (id, view, name, spec, updated_at) VALUES (5, 'items', 'Old pair', ?, 1)").run(JSON.stringify({ all: [{ col: 'owner', cond: { type: 'owner', op: 'oneOf', ref: 'filter:saved:5', n: 2 } }] }));
  h.db.raw.prepare("INSERT INTO owner_ref (owner_char_id, ref, holder_kind, holder_id) VALUES (?, 'filter:saved:5', 'char', ?)").run(BIG, BIG);
  m = await openMenu(h, dom.root);
  assert.ok(items(m).some((i) => i.textContent === 'Old pair (1 character removed)'), items(m).map((i) => i.textContent).join('|'));
  // Esc as the shell sees it on the document (the key map's `dialog` target closes the page's open dialog or menu)
  const ev = { type: 'keydown', key: 'Escape', target: dom.root, defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; } };
  for (const f of dom.doc.listeners.get('keydown') ?? []) f(ev as never);
  assert.equal(ev.defaultPrevented, true);
  assert.equal(byClass(dom.root, 'as-sfm').length, 0);
  assert.equal(dom.doc.activeElement, btn(dom.root, 'Load'));
});

test('page S11: Rename asks before it replaces another name; Delete asks first; the refs go with the filter; q20 rows untouched', async () => {
  const { h, dom } = await rig(BIG);
  const q20 = q20Rows(h);
  await ownerFilter(h, dom.root);
  await saveAs(h, dom.root, 'One');
  await saveAs(h, dom.root, 'Two');
  assert.deepEqual(savedRows(h), [[1, 'items', 'One'], [2, 'items', 'Two']]);
  // Save under a name that exists: the replace question; Replace keeps the id of the old one
  btn(dom.root, 'Save…')!.click();
  inputs(byClass(dom.root, 'as-dlg')[0]!)[0]!.value = 'One';
  button(byClass(dom.root, 'as-dlg')[0]!, 'Save').click();
  const q = byClass(dom.root, 'as-dlg')[1]!;
  assert.equal(q.getAttribute('role'), 'alertdialog');
  button(q, 'Replace').click();
  await tick(h);
  assert.deepEqual(savedRows(h), [[1, 'items', 'One'], [2, 'items', 'Two']]);
  // Rename Two to One: the question, then One goes and Two takes its name
  let m = await openMenu(h, dom.root);
  const rename = items(m).find((i) => i.getAttribute('aria-label') === 'Rename Two')!;
  rename.click();
  const d = byClass(dom.root, 'as-dlg')[0]!;
  assert.equal(inputs(d)[0]!.value, 'Two');
  inputs(d)[0]!.value = 'One';
  button(d, 'Save').click();
  button(byClass(dom.root, 'as-dlg')[1]!, 'Replace').click();
  await tick(h);
  assert.deepEqual(savedRows(h), [[2, 'items', 'One']]);
  assert.deepEqual(refRowsOf(h, 'filter:saved:%'), [['filter:saved:2', BIG]], 'the replaced filter took its refs with it');
  // Delete: Cancel keeps it, Delete removes it and its refs
  m = await openMenu(h, dom.root);
  items(m).find((i) => i.getAttribute('aria-label') === 'Delete One')!.click();
  button(byClass(dom.root, 'as-dlg')[0]!, 'Cancel').click();
  await tick(h);
  assert.deepEqual(savedRows(h), [[2, 'items', 'One']]);
  m = await openMenu(h, dom.root);
  items(m).find((i) => i.getAttribute('aria-label') === 'Delete One')!.click();
  const c = byClass(dom.root, 'as-dlg')[0]!;
  assert.equal(c.getAttribute('aria-label'), 'Delete the filter "One"?');
  button(c, 'Delete').click();
  await tick(h);
  assert.deepEqual(savedRows(h), []);
  assert.deepEqual(refRowsOf(h, 'filter:saved:%'), []);
  assert.deepEqual(refRowsOf(h, 'filter:live:%'), [['filter:live:items', BIG]], 'the live filter is not touched');
  assert.equal(q20Rows(h), q20, 'no filter operation touched a q20 row');
  assert.deepEqual(noId(h), []);
});

test('page: the live owner filter comes back after a restart from owner_ref; ui_state holds no id and is not written again', async () => {
  const { h, dom, app } = await rig(BIG);
  await ownerFilter(h, dom.root);
  const before = await stored(h);
  app.stop();
  const dom2 = makeDom();
  const app2 = await bootPage(h, dom2);
  await tick(h, 10);
  assert.deepEqual(chips(dom2.root), ['Owner is one of 1 character']);
  assert.equal(await stored(h), before);
  assert.deepEqual(noId(h), []);
  app2.stop();
});

// ---- no item id is kept; a refused saved filter changes nothing; adding a saved filter never widens the current one ----------
const ITEM_ID = 1234567890123; // an item id no fixture count, type id or time can be mistaken for
const putSaved = (h: H, id: number, name: string, spec: unknown): void => {
  h.db.raw.prepare("INSERT INTO saved_filter (id, view, name, spec, updated_at) VALUES (?, 'items', ?, ?, 1)").run(id, name, JSON.stringify(spec));
};
const pickSaved = async (h: H, root: FakeNode, name: string, add = false): Promise<void> => {
  const m = await openMenu(h, root);
  const it = items(m).find((i) => i.textContent === name)!;
  if (add) it.fire('click', { ctrlKey: true } as never); else it.click();
  await tick(h);
};
const nameHas = (v: string): FilterEntry => ({ col: 'name', cond: { type: 'text', op: 'contains', value: v } });

test('page P3: an Item ID condition filters the list but is kept nowhere: not in ui_state, not in a saved filter, not in any local cell (spec 5.2, 5.3, 10 P3)', async () => {
  const { h, dom } = await rig(BIG);
  await ownerFilter(h, dom.root);
  addFilter(dom.root);
  const d = scrim(dom.root)!.childNodes[0]!;
  setSel(d, 0, 'Item ID');
  setSel(d, 1, '=');
  inputs(d)[0]!.value = String(ITEM_ID);
  button(d, 'Apply').click();
  await tick(h);
  assert.deepEqual(chips(dom.root), ['Owner is one of 1 character', 'Item ID = 1,234,567,890,123'], 'the condition is on screen (memory)');
  assert.equal(await stored(h), JSON.stringify({ all: [{ col: 'owner', cond: { type: 'owner', op: 'oneOf', ref: 'filter:live:items', n: 1 } }] }), 'the live filter keeps no item id');
  assert.equal(await saveAs(h, dom.root, 'By id'), undefined);
  assert.deepEqual(savedRows(h), [[1, 'items', 'By id']]);
  assert.deepEqual(scanCells(h, LOCAL_TABLES, { ids: new Set([ITEM_ID, BIG]), names: [] }), [], 'no local cell holds the item id (saved or live)');
});

test('page: a saved filter that is refused (an Item ID or a container condition, broken JSON) leaves the current filter as it is, loaded or added', async () => {
  const { h, dom, workers } = await rig(BIG);
  await ownerFilter(h, dom.root);
  const before = await stored(h);
  putSaved(h, 5, 'By id', { all: [{ col: 'itemId', cond: { type: 'number', op: '=', value: ITEM_ID } }] });
  putSaved(h, 6, 'Inside', { all: [{ col: 'container', cond: { type: 'container', op: 'is', itemId: 1004, holder: 0 } }] });
  h.db.raw.prepare("INSERT INTO saved_filter (id, view, name, spec, updated_at) VALUES (7, 'items', 'Broken', '{not json', 1)").run();
  const sent = workers.at(-1)!.queries.length;
  for (const name of ['By id', 'Inside', 'Broken']) {
    for (const add of [false, true]) {
      await pickSaved(h, dom.root, name, add);
      assert.deepEqual(chips(dom.root), ['Owner is one of 1 character'], `${name}${add ? ' (add)' : ''}`);
    }
  }
  assert.equal(workers.at(-1)!.queries.length, sent, 'nothing was asked');
  assert.equal(await stored(h), before);
});

test('page: Ctrl adds a saved filter without widening the current one: a one-entry any-of group joins the all group; two groups of two or more merge; past 64 entries nothing changes', async () => {
  const { h, dom, workers } = await rig(BIG);
  putSaved(h, 21, 'Trit', { all: [], anyOf: [nameHas('trit')] });
  putSaved(h, 22, 'Pyer', { all: [], anyOf: [nameHas('pyer')] });
  putSaved(h, 23, 'A pair', { all: [], anyOf: [nameHas('a1'), nameHas('a2')] });
  putSaved(h, 24, 'C pair', { all: [], anyOf: [nameHas('c1'), nameHas('c2')] });
  putSaved(h, 25, 'Many', { all: Array.from({ length: 40 }, (_, i) => nameHas(`x${i}`)) });
  await pickSaved(h, dom.root, 'Trit');
  assert.deepEqual(chips(dom.root), ['Any of: Item contains trit']);
  await pickSaved(h, dom.root, 'Pyer', true);
  assert.deepEqual(chips(dom.root), ['Item contains trit', 'Item contains pyer'], 'both must match: one-entry groups are conditions of their own');
  await pickSaved(h, dom.root, 'A pair');
  await pickSaved(h, dom.root, 'Trit', true);
  assert.deepEqual(chips(dom.root), ['Any of: Item contains a1 or Item contains a2', 'Item contains trit'], 'the added one-entry group joins the all group');
  await pickSaved(h, dom.root, 'C pair', true);
  // Two groups of two or more have no exact form in one any-of group: they merge (docs/open_design_sync/divergence.md).
  assert.deepEqual(chips(dom.root), ['Any of: Item contains a1 or Item contains a2 or Item contains c1 or Item contains c2', 'Item contains trit']);
  await pickSaved(h, dom.root, 'Many');
  assert.equal(chips(dom.root).length, 40);
  const sent = workers.at(-1)!.queries.length;
  await pickSaved(h, dom.root, 'Many', true);
  assert.equal(chips(dom.root).length, 40, 'past 64 entries the filter stays as it is');
  assert.equal(workers.at(-1)!.queries.length, sent, 'nothing was asked');
  assert.match(countText(dom.root), /items$/, 'the list is not an error');
});

test('keepOwners: only the listed owners stay; a condition left empty goes, and an any-of group left empty with it; nothing removed is the same filter', () => {
  const own = (ids: number[], off?: boolean): FilterEntry => (off ? { col: 'owner', cond: { type: 'owner', op: 'oneOf', ownerIds: ids }, off } : { col: 'owner', cond: { type: 'owner', op: 'oneOf', ownerIds: ids } });
  const spec: FilterSpec = { all: [nameHas('trit'), own([1, 2]), own([1], true)], anyOf: [own([1])] };
  assert.deepEqual(keepOwners(spec, new Set([2, 3])), { all: [nameHas('trit'), own([2])] });
  assert.deepEqual(keepOwners({ all: [], anyOf: [own([1]), nameHas('x')] }, new Set([2])), { all: [], anyOf: [nameHas('x')] });
  assert.equal(keepOwners(spec, new Set([1, 2])), spec, 'unchanged: the same object (no query is sent)');
});

// ---- the watchdog must not loop on the last good filter ------------------------------------------------------------------------
/** A Worker that never answers a query whose filter has an active `matches` entry (a pattern that runs away on rows that arrived later). */
const hang = { on: false }; // shared: a fresh Worker hangs the same way
class HangOnMatches extends FakeWorker {
  override postMessage(m: unknown): void {
    const mm = m as { type?: string; conds?: { spec?: FilterSpec }[] };
    const entries = (mm.conds ?? []).flatMap((c) => [...(c.spec?.all ?? []), ...(c.spec?.anyOf ?? [])]);
    if (hang.on && mm.type === 'query' && entries.some((e) => e.cond.type === 'text' && e.cond.op === 'matches' && e.off !== true)) { this.queries.push(JSON.stringify(mm.conds)); return; }
    super.postMessage(m);
  }
}
test('AU-I1 review: the last good filter holds a pattern that hangs on later rows: one watchdog stop, the pattern comes back as an off chip, no second stop', { timeout: 120_000 }, async () => {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'Dask Morrow' }], settings: { hourlyDays: 90, syncPaused: false } });
  h.esi.account(1, { scopes: [SCOPE_ASSETS], assets: characterA() });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  await openStore(h.db);
  await pressStart(h);
  const dom = makeDom();
  const workers: HangOnMatches[] = [];
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: () => { const w = new HangOnMatches(); workers.push(w); return w; } } });
  for (let t = 0; t < 120_000; t += 1000) await h.clock.advance(1000);
  addFilter(dom.root);
  let d = scrim(dom.root)!.childNodes[0]!;
  setSel(d, 0, 'Item'); setSel(d, 1, 'matches pattern');
  inputs(d)[0]!.value = '^tri';
  button(d, 'Apply').click();
  await tick(h);
  assert.deepEqual(chips(dom.root), ['Item matches pattern ^tri'], 'precondition: the pattern is the last good filter');
  hang.on = true;
  addFilter(dom.root);
  d = scrim(dom.root)!.childNodes[0]!;
  setSel(d, 0, 'Item');
  inputs(d)[0]!.value = 'x';
  button(d, 'Apply').click();
  for (let t = 0; t < 40_000; t += 1000) await h.clock.advance(1000); // several watchdog periods
  assert.equal(workers.length, 2, 'one watchdog stop, one fresh Worker, no second stop');
  const last = JSON.parse(workers.at(-1)!.queries.at(-1)!) as { spec: FilterSpec }[];
  assert.ok(last.every((c) => c.spec.all.every((e) => e.cond.type !== 'text' || e.cond.op !== 'matches' || e.off === true)), 'the query sent last has no active matches entry');
  assert.equal(chips(dom.root).length, 1, 'the pattern stays on screen as a chip (off), the user can edit it');
  void app;
});

// ---- a hang from a NEW pattern must not switch off the good patterns ------------------------------------------------------------
/** Hangs only on a query with an active `matches` entry that holds `zz`. */
class HangOnZz extends FakeWorker {
  override postMessage(m: unknown): void {
    const mm = m as { type?: string; conds?: { spec?: FilterSpec }[] };
    const entries = (mm.conds ?? []).flatMap((c) => [...(c.spec?.all ?? []), ...(c.spec?.anyOf ?? [])]);
    if (mm.type === 'query' && entries.some((e) => e.cond.type === 'text' && e.cond.op === 'matches' && e.off !== true && JSON.stringify(e.cond).includes('zz'))) { this.queries.push(JSON.stringify(mm.conds)); return; }
    super.postMessage(m);
  }
}
test('AU-I1 review 2: a new pattern hangs, the good pattern stays on: the new one is dropped, the next query has the good one active', { timeout: 120_000 }, async () => {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'Dask Morrow' }], settings: { hourlyDays: 90, syncPaused: false } });
  h.esi.account(1, { scopes: [SCOPE_ASSETS], assets: characterA() });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  await openStore(h.db);
  await pressStart(h);
  const dom = makeDom();
  const workers: HangOnZz[] = [];
  await boot(h, dom.doc, dom.root, { list: { createWorker: () => { const w = new HangOnZz(); workers.push(w); return w; } } });
  for (let t = 0; t < 120_000; t += 1000) await h.clock.advance(1000);
  const addPattern = async (text: string): Promise<void> => {
    addFilter(dom.root);
    const d = scrim(dom.root)!.childNodes[0]!;
    setSel(d, 0, 'Item'); setSel(d, 1, 'matches pattern');
    inputs(d)[0]!.value = text;
    button(d, 'Apply').click();
    await tick(h);
  };
  await addPattern('^tri');
  assert.deepEqual(chips(dom.root), ['Item matches pattern ^tri'], 'precondition: P1 is the last good filter');
  await addPattern('zz');
  for (let t = 0; t < 40_000; t += 1000) await h.clock.advance(1000);
  assert.equal(workers.length, 2, 'one watchdog stop, one fresh Worker');
  const last = JSON.parse(workers.at(-1)!.queries.at(-1)!) as { spec: FilterSpec }[];
  const es = last.flatMap((c) => c.spec.all);
  assert.equal(es.length, 1, 'the new pattern is gone');
  assert.ok(JSON.stringify(es[0]).includes('^tri') && es[0]!.off !== true, 'P1 is still on');
  assert.deepEqual(chips(dom.root), ['Item matches pattern ^tri']);
});

// ---- a pattern is the same pattern whatever the key order of its condition -----------------------------------------------------
test('AU-I1 review 3: the good filter holds a pattern with its keys in another order than the dialog builds them: its own hang still turns it off after one stop', { timeout: 120_000 }, async () => {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'Dask Morrow' }], settings: { hourlyDays: 90, syncPaused: false } });
  h.esi.account(1, { scopes: [SCOPE_ASSETS], assets: characterA() });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  hang.on = false;
  await openStore(h.db);
  await pressStart(h);
  h.db.raw.prepare("INSERT INTO saved_filter (id, view, name, spec, updated_at) VALUES (1, 'items', 'tri', ?, 1)")
    .run('{"all":[{"cond":{"value":"^tri","op":"matches","type":"text"},"col":"name"}]}'); // keys in the reverse of the dialog's order
  const dom = makeDom();
  const workers: HangOnMatches[] = [];
  await boot(h, dom.doc, dom.root, { list: { createWorker: () => { const w = new HangOnMatches(); workers.push(w); return w; } } });
  for (let t = 0; t < 120_000; t += 1000) await h.clock.advance(1000);
  await pickSaved(h, dom.root, 'tri');
  assert.deepEqual(chips(dom.root), ['Item matches pattern ^tri'], 'precondition: the saved pattern is the last good filter');
  hang.on = true;
  byClass(dom.root, 'as-chip')[0]!.click(); // edit it and apply it unchanged: the dialog builds the same condition with its own key order
  button(scrim(dom.root)!.childNodes[0]!, 'Apply').click();
  for (let t = 0; t < 40_000; t += 1000) await h.clock.advance(1000);
  hang.on = false;
  assert.equal(workers.length, 2, 'one watchdog stop, one fresh Worker, no second stop');
  assert.deepEqual(chips(dom.root).length, 1, 'the pattern stays as a chip (off)');
});

test('AU-I1 review 3: entryKey is the same for one pattern condition built with its keys in another order, and differs for another pattern', () => {
  const a: FilterEntry = { col: 'name', cond: { type: 'text', op: 'matches', value: '^tri' } };
  const b = { col: 'name', cond: { value: '^tri', op: 'matches', type: 'text' } } as FilterEntry;
  assert.equal(entryKey(a), entryKey(b));
  assert.notEqual(entryKey(a), entryKey({ ...a, cond: { type: 'text', op: 'matches', value: '^tr' } }));
  assert.notEqual(entryKey(a), entryKey({ ...a, col: 'group' }));
});

// ---- a kept filter whose pattern is now over the length cap ------------------------------------------------------------------
test('AU-I1 carry: the live filter kept with a pattern over 500 characters comes back refused: the S09 text shows, the pattern chip is off, no query loop', { timeout: 120_000 }, async () => {
  const { h, app } = await rig();
  app.stop();
  const long = 'a'.repeat(501);
  h.db.raw.prepare('INSERT OR REPLACE INTO ui_state (key, value) VALUES (?, ?)')
    .run(FILTER_KEY, JSON.stringify({ all: [{ col: 'name', cond: { type: 'text', op: 'matches', value: long } }, nameHas('trit')] }));
  const dom = makeDom();
  const workers: FakeWorker[] = [];
  const app2 = await bootPage(h, dom, workers);
  await tick(h, 10);
  const sent = workers.flatMap((w) => w.queries).length;
  assert.ok(dom.root.textContent.includes('This pattern is too long. Use at most 500 characters.'), 'the refusal shows where the other filter refusals show');
  assert.deepEqual(chips(dom.root), [`Item matches pattern ${long} (off)`, 'Item contains trit'], 'the pattern stays on screen as an off chip the user can edit');
  const last = JSON.parse(workers.at(-1)!.queries.at(-1)!) as { spec: FilterSpec }[];
  const es = last.flatMap((c) => c.spec.all);
  assert.ok(es.some((x) => x.cond.type === 'text' && x.cond.op === 'matches' && x.off === true), 'the refused pattern is sent off');
  assert.ok(es.some((x) => x.cond.type === 'text' && x.cond.op === 'contains' && x.off !== true), 'the other entries stay on');
  assert.match(countText(dom.root), /of [\d,]+ items$/, 'the list answered with the rest of the filter');
  await tick(h, 10);
  assert.equal(workers.flatMap((w) => w.queries).length, sent, 'no further query: the page does not loop on the refused filter');
  app2.stop();
});

test('AU-I1 carry review: the live filter kept with one valid pattern and one over 500 characters comes back with only the refused pattern off', { timeout: 120_000 }, async () => {
  const { h, app } = await rig();
  app.stop();
  const long = 'a'.repeat(501);
  h.db.raw.prepare('INSERT OR REPLACE INTO ui_state (key, value) VALUES (?, ?)')
    .run(FILTER_KEY, JSON.stringify({ all: [{ col: 'name', cond: { type: 'text', op: 'matches', value: '^tri' } }, { col: 'name', cond: { type: 'text', op: 'matches', value: long } }, nameHas('trit')] }));
  const dom = makeDom();
  const workers: FakeWorker[] = [];
  const app2 = await bootPage(h, dom, workers);
  await tick(h, 10);
  const sent = workers.flatMap((w) => w.queries).length;
  assert.ok(dom.root.textContent.includes('This pattern is too long. Use at most 500 characters.'), 'the refusal shows');
  assert.deepEqual(chips(dom.root), ['Item matches pattern ^tri', `Item matches pattern ${long} (off)`, 'Item contains trit'], 'only the refused pattern is off');
  const last = JSON.parse(workers.at(-1)!.queries.at(-1)!) as { spec: FilterSpec }[];
  const es = last.flatMap((c) => c.spec.all);
  assert.ok(es.some((x) => x.cond.type === 'text' && x.cond.op === 'matches' && x.cond.value === '^tri' && x.off !== true), 'the valid pattern is sent on');
  assert.ok(es.some((x) => x.cond.type === 'text' && x.cond.op === 'matches' && x.cond.value === long && x.off === true), 'the refused pattern is sent off');
  await tick(h, 10);
  assert.equal(workers.flatMap((w) => w.queries).length, sent, 'no further query: the page does not loop on the refused filter');
  app2.stop();
});

test('AU-I1 carry review: Turn on of an off chip whose pattern is over 500 characters: the dialog closes, the Worker refuses, the S09 text is announced politely', { timeout: 120_000 }, async () => {
  const { h, app } = await rig();
  app.stop();
  const long = 'a'.repeat(501);
  h.db.raw.prepare('INSERT OR REPLACE INTO ui_state (key, value) VALUES (?, ?)')
    .run(FILTER_KEY, JSON.stringify({ all: [{ col: 'name', cond: { type: 'text', op: 'matches', value: long }, off: true }, nameHas('trit')] }));
  const dom = makeDom();
  const workers: FakeWorker[] = [];
  const app2 = await bootPage(h, dom, workers);
  await tick(h, 10);
  const polite = (): string => (byClass(dom.root, 'as-sr').find((n) => n.getAttribute('aria-live') === 'polite')?.textContent ?? '').trim();
  assert.deepEqual(chips(dom.root), [`Item matches pattern ${long} (off)`, 'Item contains trit'], 'precondition: the kept filter is accepted, its pattern off');
  assert.ok(!dom.root.textContent.includes('This pattern is too long.'), 'precondition: nothing refused yet');
  byClass(dom.root, 'as-chip')[0]!.click();
  button(scrim(dom.root)!.childNodes[0]!, 'Turn on').click();
  await tick(h, 10);
  assert.equal(scrim(dom.root), undefined, 'the dialog closed before the Worker answered');
  assert.equal(polite(), 'This pattern is too long. Use at most 500 characters.', 'the refusal is announced');
  assert.deepEqual(chips(dom.root), [`Item matches pattern ${long} (off)`, 'Item contains trit'], 'the filter on screen stays');
  app2.stop();
});

test('AU-I1 carry: a saved filter with a pattern over 500 characters is refused on Load: the S09 text is announced and the filter on screen stays', { timeout: 120_000 }, async () => {
  const { h, dom, workers } = await rig();
  putSaved(h, 1, 'Long', { all: [{ col: 'name', cond: { type: 'text', op: 'matches', value: 'a'.repeat(501) } }] });
  await pickSaved(h, dom.root, 'Long');
  const sent = workers.flatMap((w) => w.queries).length;
  assert.ok(dom.root.textContent.includes('This pattern is too long. Use at most 500 characters.'), 'the refusal is announced and not replaced by the count of the filter that came back');
  assert.deepEqual(chips(dom.root), [], 'the filter on screen (none) stays');
  await tick(h, 10);
  assert.equal(workers.flatMap((w) => w.queries).length, sent, 'no further query');
});

test('AU-I1 carry: a pasted pattern of 5 000 characters (past the 4 096 a Worker message carries) is refused in the open dialog with the S09 text; nothing is sent', { timeout: 120_000 }, async () => {
  const { h, dom, workers } = await rig();
  const sent = workers.flatMap((w) => w.queries).length;
  addFilter(dom.root);
  const d = scrim(dom.root)!.childNodes[0]!;
  setSel(d, 0, 'Item'); setSel(d, 1, 'matches pattern');
  // A nested shape far past the cap: the dialog answers on length alone and never compiles it.
  const long = '(?:b|'.repeat(714) + 'a' + ')?'.repeat(714) + '!';
  assert.equal(long.length, 5000);
  inputs(d)[0]!.value = long;
  button(d, 'Apply').click();
  await tick(h);
  assert.equal(errOf(d)!.textContent, 'This pattern is too long. Use at most 500 characters.');
  assert.equal(inputs(d)[0]!.getAttribute('aria-invalid'), 'true');
  assert.ok(scrim(dom.root), 'the dialog stays open');
  assert.deepEqual(chips(dom.root), [], 'nothing was applied');
  await tick(h, 10);
  assert.equal(workers.flatMap((w) => w.queries).length, sent, 'nothing was sent to the Worker');
  assert.match(countText(dom.root), /items$/, 'the list is not an error');
});

test('AU-I1 carry: the dialog refuses a pattern over 500 characters in the S09 error slot, same markup as frame 3, and keeps the dialog open', async () => {
  const { node, calls } = dialog({ col: 'name', cond: { type: 'text', op: 'matches', value: 'a'.repeat(501) } });
  button(node, 'Apply').click();
  await Promise.resolve();
  assert.equal(errOf(node)!.textContent, 'This pattern is too long. Use at most 500 characters.');
  assert.equal(inputs(node)[0]!.getAttribute('aria-invalid'), 'true');
  assert.deepEqual(calls, [], 'nothing was applied');
  const want = boardDlg(FRAMES[2]!);
  assert.deepEqual(diffShapes(shapeOfBoard(want, { ids: false, attrNames: DLG_ATTRS }), shapeOfFake(node, { ids: false, attrNames: DLG_ATTRS })), []);
});

test('S09: a text value over MAX_TEXT is refused in the dialog with a plain sentence, never applied (the Worker would refuse the whole query)', async () => {
  const { node, calls } = dialog(null);
  inputs(node)[0]!.value = 'x'.repeat(4097);
  button(node, 'Apply').click();
  await Promise.resolve();
  assert.deepEqual(calls.filter((c) => c.startsWith('apply')), []);
  assert.equal(errOf(node)?.textContent, 'The value is too long: 4,096 characters at most.');
  inputs(node)[0]!.value = 'x'.repeat(4096);
  button(node, 'Apply').click();
  await Promise.resolve();
  assert.equal(calls.filter((c) => c.startsWith('apply')).length, 1);
});

// ---- polish item 9: the saved filter's name on the bar; the Any of dialog says OR -------------------------------------------------------------
const fname = (root: FakeNode): string | undefined => byClass(root, 'as-fname')[0]?.textContent;

test('polish 9 bar: setSaved shows the name, and "(modified)" once edited; nothing without a name', () => {
  const { b } = bar(S08_SPEC);
  assert.equal(byClass(b.filters, 'as-fname').length, 0);
  b.setSaved('Mine', false);
  assert.equal(byClass(b.filters, 'as-fname')[0]!.textContent, 'Saved filter: Mine');
  b.setSaved('Mine', true);
  assert.equal(byClass(b.filters, 'as-fname')[0]!.textContent, 'Saved filter: Mine (modified)');
  b.setSaved(null, false);
  assert.equal(byClass(b.filters, 'as-fname').length, 0);
});

test('round 4: the name shows right after Save, follows Rename, goes with Delete, and a refused Load keeps the previous name', async () => {
  const { h, dom } = await rig(BIG);
  await ownerFilter(h, dom.root);
  assert.equal(fname(dom.root), undefined);
  await saveAs(h, dom.root, 'Mine');
  await tick(h);
  assert.equal(fname(dom.root), 'Saved filter: Mine', 'the name appears after Save, no Load needed');
  let m = await openMenu(h, dom.root);
  items(m).find((i) => i.getAttribute('aria-label') === 'Rename Mine')!.click();
  const d = byClass(dom.root, 'as-dlg')[0]!;
  inputs(d)[0]!.value = 'Yours';
  button(d, 'Save').click();
  await tick(h);
  assert.equal(fname(dom.root), 'Saved filter: Yours', 'Rename updates the shown name');
  putSaved(h, 77, 'Bad', { all: [nameHas('(a+)+b')] });
  putSaved(h, 78, 'Bad2', { all: [{ col: 'name', cond: { type: 'text', op: 'matches', value: '(a+)+b' } }] });
  await pickSaved(h, dom.root, 'Bad2');
  assert.equal(fname(dom.root), 'Saved filter: Yours', 'a Load the Worker refuses leaves the name of the filter that is back');
  m = await openMenu(h, dom.root);
  items(m).find((i) => i.getAttribute('aria-label') === 'Delete Yours')!.click();
  button(byClass(dom.root, 'as-dlg')[0]!, 'Delete').click();
  await tick(h);
  assert.equal(fname(dom.root), undefined, 'Delete clears the name');
});

test('polish 9 dialog: the Any of dialog says the conditions are OR; the plain dialog has no such line', () => {
  const { doc, root } = makeDom();
  const o = { host: root, fields: ITEM_FIELDS, owners: OWNERS, resolvePlace: () => null, placeText: () => '', onApply: () => null };
  const plain = openFilterEntry(doc, { ...o, entry: null });
  assert.doesNotMatch(rawFake(root), /\(OR\)/);
  plain.close();
  openFilterEntry(doc, { ...o, entry: null, anyOf: true });
  assert.match(rawFake(root), /Show items matching any of these conditions \(OR\)\./);
});
const rawFake = (n: FakeNode): string => n.textContent;

test('polish 9 page: loading a saved filter shows its name; an edit marks it modified; Clear drops the name', async () => {
  const { h, dom } = await rig(BIG);
  putSaved(h, 31, 'Trit only', { all: [nameHas('trit')] });
  await pickSaved(h, dom.root, 'Trit only');
  assert.equal(fname(dom.root), 'Saved filter: Trit only');
  byClass(dom.root, 'as-chip')[0]!.click();
  const d = scrim(dom.root)!.childNodes[0]!;
  inputs(d)[0]!.value = 'pyer';
  button(d, 'Apply').click();
  await tick(h);
  assert.equal(fname(dom.root), 'Saved filter: Trit only (modified)');
  await pickSaved(h, dom.root, 'Trit only');
  assert.equal(fname(dom.root), 'Saved filter: Trit only', 'loading again restores it');
  btn(dom.root, 'Clear')!.click();
  await tick(h);
  assert.equal(fname(dom.root), undefined);
});

test('round 5 C3: renaming another filter onto the loaded name leaves no unmodified "Saved filter" claim', async () => {
  const { h, dom } = await rig(BIG);
  await ownerFilter(h, dom.root);
  await saveAs(h, dom.root, 'One');
  await saveAs(h, dom.root, 'Two');
  assert.equal(fname(dom.root), 'Saved filter: Two');
  const m = await openMenu(h, dom.root);
  items(m).find((i) => i.getAttribute('aria-label') === 'Rename One')!.click();
  const d = byClass(dom.root, 'as-dlg')[0]!;
  inputs(d)[0]!.value = 'Two';
  button(d, 'Save').click();
  button(byClass(dom.root, 'as-dlg')[1]!, 'Replace').click();
  await tick(h);
  assert.equal(fname(dom.root), undefined, 'the loaded Two was replaced by One: the bar names no filter');
});

// ---- the business tabs (frames 1.3 and the S09 date frames) -----------------------------------------------------------------
import { frameByCaption } from './helpers/boards.js';
import { businessFields } from '../src/logic/business-cols.js';
import { parseDateValue } from '../src/logic/filter.js';
import { createTabFilter, jobRow, journalRow, orderRow, txnRow } from '../src/pages/business-filter.js';
import { createOrdersView, type OrderLine } from '../src/view/orders.js';
import { createJobsView, type JobLine } from '../src/view/jobs.js';
import { createWalletView, type JournalLine, type TxnLine } from '../src/view/wallet.js';
import { liveFilterRef as liveRefOf } from '../src/store/ownerref.js';
import type { Store } from '../src/store/store.js';

const bizDialog = (entry: FilterEntry | null, date?: EntryOpts['date']) => dialog(entry, { fields: businessFields('orders'), ...(date ? { date } : {}) });

test('S09 date frame (Orders): before, no date: Apply says Enter a date. in the place of the help, and the dialog stays', async () => {
  const { node, calls } = bizDialog(null);
  setSel(node, 0, 'Expires');
  button(node, 'Apply').click();
  await Promise.resolve();
  assert.equal(errOf(node)!.textContent, 'Enter a date.');
  assert.equal(byClass(node, 'as-help').length, 0, 'the help gives way to the error');
  assert.equal(inputs(node)[0]!.getAttribute('aria-invalid'), 'true');
  assert.equal(inputs(node)[0]!.getAttribute('aria-describedby'), errOf(node)!.getAttribute('id'));
  assert.deepEqual(calls, []);
  const f = FRAMES.find((x) => x.caption.startsWith('S09: date (Orders tab), before'))!;
  same(f, node);
  inputs(node)[0]!.value = '2026-11-01';
  button(node, 'Apply').click();
  await Promise.resolve();
  assert.equal(byClass(node, 'as-err').length, 0);
  assert.equal(calls.length, 2, 'apply, then close');
  assert.match(calls[0]!, /"type":"date","op":"before","value":\d+/);
});

test('S09 date frame (Orders): in the last … days, an entry with Remove, Duplicate and Turn off; the number must be above 0', async () => {
  const { node, calls } = bizDialog({ col: 'issued', cond: { type: 'date', op: 'lastDays', n: 7 } });
  same(FRAMES.find((x) => x.caption.startsWith('S09: date (Orders tab), in the last'))!, node);
  inputs(node)[0]!.value = '0';
  button(node, 'Apply').click();
  await Promise.resolve();
  assert.equal(errOf(node)!.textContent, 'Enter a number.');
  inputs(node)[0]!.value = '12';
  setSel(node, 1, 'in the last … hours');
  inputs(node)[0]!.value = '12';
  button(node, 'Apply').click();
  await Promise.resolve();
  assert.deepEqual(calls, ['apply {"col":"issued","cond":{"type":"date","op":"lastHours","n":12}}', 'close']);
});

for (const [basis, caption, help] of [['local', 'Date entry in local time', 'In local time'], ['utc', 'Date entry in UTC', 'In UTC (EVE time)']] as const) {
  test(`S09 date frame: ${caption}: after a date, the help under Value reads ${help}`, () => {
    const date = { basis, timeZone: 'Pacific/Auckland' };
    const at = parseDateValue('2026-11-01', basis, date.timeZone)!;
    const { node } = bizDialog({ col: 'issued', cond: { type: 'date', op: 'after', value: at } }, date);
    same(frameByCaption(board, caption), node);
    assert.equal(byClass(node, 'as-help')[0]!.textContent, help);
    assert.equal(inputs(node)[0]!.getAttribute('aria-describedby'), byClass(node, 'as-help')[0]!.getAttribute('id'));
  });
}

/** The page's filter of a view over a store that holds `spec` as the kept live filter, drawn into a view (the frames of the business tabs). */
async function bizBar(view: 'orders' | 'jobs' | 'journal' | 'transactions', spec: FilterSpec) {
  const { doc, root } = makeDom();
  const main = doc.createElement('div') as unknown as FakeNode;
  root.appendChild(main);
  const json = serializeFilter(spec, liveRefOf(view)).json;
  const store = {
    async all(q: { name: string }) { return q.name === 'filter.live.load' ? { columns: ['value'], rows: [[json]] } : { columns: [], rows: [] }; },
    async write() { return []; },
  } as unknown as Store;
  const said: string[] = [];
  let redraw = (): void => undefined;
  const tf = createTabFilter({ doc, store, clock: { now: () => NOW_B }, view, tab: 'Orders', root: () => root, before: () => null, announce: (t) => { said.push(t); }, isDead: () => false, changed: () => redraw() });
  await tf.load();
  const time = { basis: 'local' as const, now: NOW_B, timeZone: 'UTC' };
  tf.sync([{ id: 1, name: 'Aster' }], time);
  return { doc, main, tf, said, time, setRedraw: (f: () => void) => { redraw = f; } };
}
const NOW_B = Date.UTC(2026, 10, 9, 14, 20);
const barsOf = (f: Frame, main: FakeNode): void => {
  for (const cls of ['as-viewbar', 'as-filters']) {
    const want = findAll(f.root, cls)[0]!, got = byClass(main, cls)[0]!;
    assert.deepEqual(diffShapes(shapeOfBoard(want, { attrNames: ATTRS }), shapeOfFake(got, { attrNames: ATTRS })), [], cls);
    assert.deepEqual(textsOf(got), textsOf(want), cls);
  }
};

test('T1.3 frame Orders: the Issued in the last 7 days chip, the count 8 of 9 orders, the footer ignores the filter', async () => {
  const f = frameByCaption(board, 'Orders · filter bar with Issued in the last 7 days');
  const b = await bizBar('orders', { all: [{ col: 'issued', cond: { type: 'date', op: 'lastDays', n: 7 } }] });
  const view = createOrdersView(b.doc, b.main, { filter: b.tf.ui });
  const line = (id: number, daysAgo: number): OrderLine => ({
    id, item: 'Mexallon', buy: false, price: 72, remain: 5, total: 5, place: 'Talvik II', region: null, issuedAt: NOW_B - daysAgo * 86_400_000, expiresAt: NOW_B + 86_400_000,
    owner: 'Aster', state: 'open', ownerSince: null, escrow: null,
  });
  const rows = [...Array.from({ length: 8 }, (_, i) => line(i + 1, i % 5)), line(9, 30)];
  const render = (): void => view.render({ rows, notGranted: 0, foot: { sell: 117_212_400, escrow: 37_240_000 }, time: b.time, pass: b.tf.pass(rows, orderRow) });
  render();
  // the 1.3 frame was drawn before Show gained Closed: the frame has three radios, the view four; the fourth is left out of the comparison
  const seg = byClass(b.main, 'as-seg')[0]!;
  assert.equal(textsOf(seg.childNodes[3]!).join(''), 'Closed');
  seg.removeChild(seg.childNodes[3]!);
  barsOf(f, b.main);
  assert.equal(byClass(b.main, 'as-count')[0]!.textContent, '8 of 9 orders');
  assert.equal(textsOf(byClass(b.main, 'as-foot')[0]!).join(''), textsOf(findAll(f.root, 'as-foot')[0]!).join(''));
});

test('T1.3 frame Jobs: Place contains Udoven, the count 2 of 6 jobs, the Show finished button first', async () => {
  const f = frameByCaption(board, 'Jobs · filter bar with Place contains Udoven');
  const b = await bizBar('jobs', { all: [{ col: 'place', cond: { type: 'text', op: 'contains', value: 'Udoven' } }] });
  const view = createJobsView(b.doc, b.main, { filter: b.tf.ui });
  const job = (id: number, place: string): JobLine => ({
    id, activity: 'Manufacturing', blueprint: 'Drake Blueprint', product: 'Drake', runs: 1, place, status: 'active', endAt: NOW_B + 3_600_000, completedAt: null, owner: 'Aster', ownerSince: null,
  });
  const rows = [job(1, 'Udoven VII'), job(2, 'Udoven VII'), job(3, 'Jita IV'), job(4, 'Jita IV'), job(5, 'Amarr VIII'), job(6, 'Amarr VIII')];
  view.render({ rows, time: b.time, pass: b.tf.pass(rows, (j) => jobRow(j, NOW_B)) });
  barsOf(f, b.main);
  assert.equal(byClass(b.main, 'as-count')[0]!.textContent, '2 of 6 jobs');
});

test('T1.3 frames Wallet: the bar sits under the sub-tabs; Journal reads 4 of 18,432 entries, Transactions 4 of 12 transactions', async () => {
  for (const [view, caption, count, spec] of [
    ['journal', 'Wallet Journal · filter bar under the sub-tabs', '4 of 18,432 entries', { all: [{ col: 'type', cond: { type: 'text', op: 'contains', value: 'Contract' } }] }],
    ['transactions', 'Wallet Transactions · filter bar under the sub-tabs', '4 of 12 transactions', { all: [{ col: 'kind', cond: { type: 'text', op: 'contains', value: 'Buy' } }] }],
  ] as const) {
    const f = frameByCaption(board, caption);
    const j = await bizBar('journal', view === 'journal' ? (spec as unknown as FilterSpec) : { all: [] });
    const t = await bizBar('transactions', view === 'transactions' ? (spec as unknown as FilterSpec) : { all: [] });
    const w = createWalletView(j.doc, j.main, { filters: { journal: j.tf.ui, transactions: t.tf.ui } });
    const journal: JournalLine[] = Array.from({ length: 18_432 }, (_, i) => ({ id: i + 1, owner: 'Aster', at: NOW_B - i * 60_000, refType: i < 4 ? 'contract_price' : 'player_trading', amount: 1, balance: 1, description: null, reason: null }));
    const txns: TxnLine[] = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, owner: 'Aster', at: NOW_B - i * 60_000, item: 'Tritanium', quantity: 1, unitPrice: 5, buy: i < 4, place: null, client: null }));
    w.render({ balances: [], journal, transactions: txns, since: null, time: j.time, passJournal: j.tf.pass(journal, journalRow), passTransactions: t.tf.pass(txns, txnRow) });
    if (view === 'transactions') w.setTab('transactions');
    barsOf(f, j.main);
    assert.equal(byClass(j.main, 'as-count')[0]!.textContent, count);
  }
});

test('before / after chips: the title says what the condition takes; the dialog stores the range (`to`)', async () => {
  const day = (t: string): number => parseDateValue(t, 'local', 'UTC')!;
  const b = await bizBar('orders', { all: [
    { col: 'issued', cond: { type: 'date', op: 'after', value: day('2026-11-09'), to: day('2026-11-10') } },
    { col: 'expires', cond: { type: 'date', op: 'before', value: day('2026-11-09') } },
    { col: 'issued', cond: { type: 'date', op: 'after', value: day('2026-11-09 14:05'), to: day('2026-11-09 14:06') } },
    { col: 'issued', cond: { type: 'date', op: 'lastDays', n: 1 } },
    { col: 'issued', cond: { type: 'date', op: 'lastHours', n: 1 } },
    { col: 'issued', cond: { type: 'date', op: 'lastDays', n: 2 } },
  ] });
  const view = createOrdersView(b.doc, b.main, { filter: b.tf.ui });
  const rows: OrderLine[] = [{ id: 1, item: 'Mexallon', buy: false, price: 72, remain: 5, total: 5, place: 'Talvik II', region: null, issuedAt: NOW_B, expiresAt: NOW_B, owner: 'Aster', state: 'open', ownerSince: null, escrow: null }];
  view.render({ rows, notGranted: 0, foot: { sell: 1, escrow: 0 }, time: b.time, pass: b.tf.pass(rows, orderRow) });
  const chipNodes = byClass(b.main, 'as-chip');
  assert.deepEqual(chipNodes.map((c) => c.textContent), [
    'Issued after 2026-11-09', 'Expires before 2026-11-09', 'Issued after 2026-11-09 14:05', 'Issued in the last day', 'Issued in the last hour', 'Issued in the last 2 days']);
  assert.deepEqual(chipNodes.map((c) => c.getAttribute('title')), [
    'after 2026-11-09 = from 2026-11-10 00:00', 'before 2026-11-09 = up to 2026-11-08 23:59', 'after 2026-11-09 14:05 = from 2026-11-09 14:06', null, null, null]
    .map((t) => (t === null ? S08.removeHint : `${t} ${S08.removeHint}`))); // every chip also says how to take it off
});

test('D7: Ctrl or Cmd + click and Delete / Backspace take one chip off at once; a plain click still edits; the any-of chip is its whole group', () => {
  const { b, calls } = bar(S08_SPEC);
  const chips = byClass(b.filters, 'as-chip');
  const anyChip = chips.find((c) => c.getAttribute('data-any') === '1')!;
  const first = chips.find((c) => c.getAttribute('data-any') !== '1')!;
  first.fire('click', { ctrlKey: false } as never);
  assert.deepEqual(calls, ['edit all:0'], 'a plain click edits');
  first.fire('click', { ctrlKey: true, preventDefault() {} } as never);
  first.fire('click', { metaKey: true, preventDefault() {} } as never);
  first.fire('keydown', { key: 'Delete', preventDefault() {} } as never);
  first.fire('keydown', { key: 'Backspace', preventDefault() {} } as never);
  first.fire('keydown', { key: 'a', preventDefault() {} } as never);
  anyChip.fire('click', { ctrlKey: true, preventDefault() {} } as never);
  assert.deepEqual(calls, ['edit all:0', 'remove all:0', 'remove all:0', 'remove all:0', 'remove all:0', 'remove any:0']);
  assert.ok(chips.every((c) => (c.getAttribute('title') ?? '').includes('Ctrl+click or press Delete')), 'every chip carries the hint');
});

test('D7: on a business tab Ctrl+click on a chip takes that filter off at once and keeps the other; Delete on the last one leaves none', async () => {
  const b = await bizBar('orders', { all: [
    { col: 'issued', cond: { type: 'date', op: 'lastDays', n: 7 } },
    { col: 'place', cond: { type: 'text', op: 'contains', value: 'Jita' } },
  ] });
  const chips = (): FakeNode[] => byClass(b.tf.ui.filters, 'as-chip');
  assert.equal(chips().length, 2);
  chips()[0]!.fire('click', { ctrlKey: true, preventDefault() {} } as never);
  assert.equal(chips().length, 1);
  assert.equal(b.tf.ui.activeCount, 1);
  assert.match(chips()[0]!.textContent, /Jita/, 'the other filter stays');
  chips()[0]!.fire('keydown', { key: 'Delete', preventDefault() {} } as never);
  assert.equal(b.tf.ui.hasFilters, false);
  assert.equal(chips().length, 0);
});

test('D7: on the Items tab Ctrl+click on a chip takes the filter off and the list is asked again; Delete takes the next one', { timeout: 120_000 }, async () => {
  const { h, app } = await rig();
  app.stop();
  h.db.raw.prepare('INSERT OR REPLACE INTO ui_state (key, value) VALUES (?, ?)')
    .run(FILTER_KEY, JSON.stringify({ all: [nameHas('trit'), nameHas('pyer')] }));
  const dom = makeDom();
  const workers: FakeWorker[] = [];
  const app2 = await bootPage(h, dom, workers);
  await tick(h, 10);
  assert.deepEqual(chips(dom.root), ['Item contains trit', 'Item contains pyer']);
  byClass(dom.root, 'as-chip')[0]!.fire('click', { ctrlKey: true, preventDefault() {} } as never);
  await tick(h, 10);
  assert.deepEqual(chips(dom.root), ['Item contains pyer']);
  const last = JSON.parse(workers.at(-1)!.queries.at(-1)!) as { spec: FilterSpec }[];
  assert.equal(last.flatMap((c) => c.spec.all).length, 1, 'the query carries the one filter that is left');
  byClass(dom.root, 'as-chip')[0]!.fire('keydown', { key: 'Delete', preventDefault() {} } as never);
  await tick(h, 10);
  assert.deepEqual(chips(dom.root), []);
  app2.stop();
});

test('D7: on the Items tab a second quick remove before the Worker answered is ignored (the chips on screen still hold the old positions)', { timeout: 120_000 }, async () => {
  const { h, app } = await rig();
  app.stop();
  h.db.raw.prepare('INSERT OR REPLACE INTO ui_state (key, value) VALUES (?, ?)')
    .run(FILTER_KEY, JSON.stringify({ all: [nameHas('trit'), nameHas('pyer'), nameHas('mex')] }));
  const dom = makeDom();
  const workers: FakeWorker[] = [];
  const app2 = await bootPage(h, dom, workers);
  await tick(h, 10);
  const [a, b] = byClass(dom.root, 'as-chip');
  a!.fire('click', { ctrlKey: true, preventDefault() {} } as never);
  b!.fire('click', { ctrlKey: true, preventDefault() {} } as never); // same tick: the bar was not redrawn yet
  await tick(h, 10);
  assert.deepEqual(chips(dom.root), ['Item contains pyer', 'Item contains mex'], 'only the first chip went');
  app2.stop();
});

// ---- the pattern hint (board-ot3) and the pattern against two Contains filters -------------------------------------
import { evalFilter } from '../src/logic/filter.js';
const ot3 = loadBoard('ot3');
const HINT = 'A pattern is tested on one column at a time. Two Contains filters on Any column can match in different columns, so they can find more rows.';

test('PT-1 pattern dialog: the help under Value says what a pattern is tested on, only for matches pattern, and an error takes its place', async () => {
  const { node } = dialog({ col: 'name', cond: { type: 'text', op: 'matches', value: '(?=.*navy).*charge' } });
  same(frameByCaption(ot3, 'Filter on Item, matches pattern, wide'), node);
  assert.equal(byClass(node, 'as-help')[0]!.textContent, HINT);
  assert.equal(inputs(node)[0]!.getAttribute('aria-describedby'), byClass(node, 'as-help')[0]!.getAttribute('id'));
  setSel(node, 1, 'contains');
  assert.equal(byClass(node, 'as-help').length, 0, 'the other conditions have no help');
  assert.equal(inputs(node)[0]!.getAttribute('aria-describedby'), null);
  setSel(node, 1, 'matches pattern');
  assert.equal(byClass(node, 'as-help')[0]!.textContent, HINT, 'and it comes back');
  inputs(node)[0]!.value = '(';
  button(node, 'Apply').click();
  await Promise.resolve();
  assert.equal(byClass(node, 'as-help').length, 0, 'a bad pattern shows its error in the place of the help');
  assert.ok(errOf(node)!.textContent.startsWith('This pattern is not valid'));
});

test('PT-1 pattern dialog on Any column: the same help', () => {
  const { node } = dialog({ col: null, cond: { type: 'text', op: 'matches', value: '(?=.*navy).*charge' } });
  same(frameByCaption(ot3, 'Narrow 340 px'), node);
});

test('PT-2 the chip of a pattern entry has the hint in its title, in front of the remove hint; other chips keep theirs', () => {
  const t = (e: FilterEntry): string => byClass(bar({ all: [e] }).b.filters, 'as-chip')[0]!.getAttribute('title')!;
  assert.equal(t({ col: 'name', cond: { type: 'text', op: 'matches', value: '(?=.*navy).*charge' } }), `${HINT} ${S08.removeHint}`);
  assert.equal(t({ col: null, cond: { type: 'text', op: 'matches', value: 'x' } }), `${HINT} ${S08.removeHint}`);
  assert.equal(t({ col: 'name', cond: { type: 'text', op: 'contains', value: 'navy' } }), S08.removeHint);
  const board = frameByCaption(ot3, 'Chip of a pattern entry');
  assert.equal(findAll(board.root, 'as-chip')[0]!.attrs.title, `${HINT} ${S08.removeHint}`, 'the board draws the same title');
});

test('A6 regression: on the Item column the pattern (?=.*navy).*charge and the two Contains filters give the same rows; on Any column they can differ, which the help says', () => {
  const rows = [
    { name: 'Caldari Navy Antimatter Charge M', group: 'Hybrid Charge' },
    { name: 'Navy Charge Pack', group: 'Container' },
    { name: 'Charge Navy Pack', group: 'Container' },
    { name: 'Caldari Navy Void M', group: 'Hybrid Charge' }, // navy in the name, charge only in the group
    { name: 'Federation Hull', group: 'Frigate' },
    { name: 'NAVY CHARGE', group: 'x' },
  ];
  const pass = (spec: FilterSpec): number[] => rows.flatMap((r, i) => (evalFilter(spec, r, 0) ? [i] : []));
  const contains = (col: string | null, value: string): FilterEntry => ({ col, cond: { type: 'text', op: 'contains', value } });
  const pattern = (col: string | null): FilterEntry => ({ col, cond: { type: 'text', op: 'matches', value: '(?=.*navy).*charge' } });
  assert.deepEqual(pass({ all: [pattern('name')] }), pass({ all: [contains('name', 'navy'), contains('name', 'charge')] }), 'one column: the same rows');
  assert.deepEqual(pass({ all: [pattern('name')] }), [0, 1, 2, 5], 'the unanchored lookahead finds both words in either order, like Contains');
  const two = pass({ all: [contains(null, 'navy'), contains(null, 'charge')] });
  assert.deepEqual(two, [0, 1, 2, 3, 5], 'Any column: navy in one column and charge in another also counts');
  assert.deepEqual(pass({ all: [pattern(null)] }), [0, 1, 2, 5], 'a pattern needs both words in one cell, so it finds fewer rows (not row 3)');
});

// ---- the Load menu under Load (board-ot3-2) ----------------------------------------------------------------------------------
test('LM-1 the empty menu and the menu with entries are the board frames; the empty line takes no focus ring and the menu is placed by the button', () => {
  const ot32 = loadBoard('ot3-2');
  const open = (entries: typeof ENTRIES) => {
    const { doc, root } = makeDom();
    const anchor = el(doc, 'button', { type: 'button' }, ['Load']) as unknown as FakeNode & { getBoundingClientRect(): object };
    root.appendChild(anchor);
    (root as unknown as { getBoundingClientRect(): object }).getBoundingClientRect = () => ({ left: 0, top: 0, right: 640, bottom: 400, width: 640, height: 400 });
    anchor.getBoundingClientRect = () => ({ left: 580, top: 6, right: 628, bottom: 30, width: 48, height: 24 });
    openSavedMenu(doc, { host: root, anchor, entries, onLoad() {}, onRename() {}, onDelete() {} });
    return byClass(root, 'as-sfm')[0]!;
  };
  const empty = open([]);
  const want = boardMenu(frameByCaption(ot32, 'Empty, wide 640 px'));
  // the board draws the line with tabindex -1; the menu moves the roving stop onto it (Esc and the arrows need the focus), and style.css draws no ring there
  const NO_TAB = /^(role|aria-(?!label$|labelledby$|describedby$).+)$/;
  assert.deepEqual(diffShapes(shapeOfBoard(want, { ids: false, attrNames: NO_TAB }), shapeOfFake(empty, { ids: false, attrNames: NO_TAB })), []);
  assert.deepEqual(textsOf(empty), textsOf(want));
  assert.equal(empty.getAttribute('style'), 'top:34px;left:308px;width:320px', 'right edge on the right edge of Load (628)');
  const full = open(ENTRIES);
  assert.equal(full.getAttribute('style'), 'top:34px;left:308px;width:320px');
});
