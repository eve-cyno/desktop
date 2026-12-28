// The stockpile editor and adding items. The editor on the fake DOM against the frames of board-business (its frames `Edit stockpile`, `Places picker`,
// `Empty Places`, `Editor errors`, `Name taken`), every error text, the member rule (every ticked = no refs; none ticked is refused), and the page with the real store
// engine: New stockpile, Edit stockpile, + Add item, Add to stockpile… from another tab, the Items row menu and the details button.
// The add-item dialog and the row menu have no frame: their markup is checked as written in view/stockpile-editor.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeDb } from './fakes/db.js';
import { FakeCharacters } from './fakes/characters.js';
import { FakeClock } from './fakes/clock.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { openStore } from '../src/store/store.js';
import { EventBus } from '../src/sync/events.js';
import { createStockpilesPage, type StockpilesPage } from '../src/pages/stockpiles-page.js';
import { stockpileSave, stockpileTargetSet } from '../src/store/queries-stockpile.js';
import type { StockpileDef } from '../src/logic/stockpile.js';
import { decodeTypes } from '../src/logic/typespack.js';
import { decodeUniverse } from '../src/logic/universepack.js';
import { buildPlaceIndex, searchTypes } from '../src/logic/placesearch.js';
import type { Packs } from '../src/pages/list-feed.js';
import { openStockpileEditor, openAddItem, openRowMenu, type EditorOpts, type EditorValue } from '../src/view/stockpile-editor.js';
import { createDetails, type DetailData } from '../src/view/details.js';
import { typesPackBytes, universePackBytes, T } from './fixtures/packs.js';
import { loadBoard, frameByCaption, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf, type BNode } from './helpers/boards.js';
import { NOW, JITA } from './fixtures/business.js';
import { S21, S34, S34_ED } from '../src/strings.js';

const board = loadBoard('business');
const dialogOf = (cap: string): BNode => findAll(frameByCaption(board, cap).root, 'as-scrim')[0]!;

// Ids, titles, labelledby and describedby differ between frames drawn at different times; the roles, aria names and values that matter are compared.
const SHAPE = { ids: false, valuesExcept: /^(aria-labelledby|aria-describedby|aria-controls|aria-activedescendant)$/ };

const NAMES = ['Aster Quill', 'Brennik Sol', 'Corva Lune', 'Dask Morrow', 'Elin Varo', 'Jory Thane', 'Kael Ardent', 'Mira Kestrel', 'Nim Corrow', 'Oren Vale', 'Sela Marsh', 'Tovan Reyes'];
const CHARS = NAMES.map((name, i) => ({ id: i + 1, name }));
const DEPOT = 'Kessra IV - Moon 3 - Sample Logistics Depot';
const RATTING = {
  name: 'Ratting kit', places: [{ kind: 'place' as const, id: 60000001, name: DEPOT }, { kind: 'system' as const, id: 30000001, name: 'Kessra' }], members: [1, 2, 3, 4],
  multiplier: 1, nearPct: 80, countJobs: true, countSell: false, countBuy: false,
};
const HITS = [
  { kind: 'place' as const, id: 60000002, name: 'Kessra Gate Citadel' }, { kind: 'place' as const, id: 60000003, name: 'Kessra VII - Sample Trade Hub' },
  { kind: 'system' as const, id: 30000001, name: 'Kessra' }, { kind: 'system' as const, id: 30000002, name: 'Kessrane' }, { kind: 'region' as const, id: 10000001, name: 'Kessra Reach' },
];

interface Rig { dom: ReturnType<typeof makeDom>; saved: EditorValue[]; closed: number; dlg: ReturnType<typeof openStockpileEditor>; scrim: FakeNode }
function editor(o: Partial<EditorOpts> & { fail?: boolean } = {}): Rig {
  const dom = makeDom();
  const saved: EditorValue[] = [];
  const r = { dom, saved, closed: 0 } as Rig;
  r.dlg = openStockpileEditor(dom.doc, {
    host: dom.root, initial: RATTING, characters: CHARS, takenNames: () => ['Hub minerals', 'Fuel blocks'], searchPlaces: () => HITS,
    onSave: async (v) => { if (o.fail) throw new Error('write failed'); saved.push(v); }, onClose: () => { r.closed++; }, ...o,
  });
  r.scrim = dom.root.childNodes[0]!;
  return r;
}
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const btn = (n: FakeNode, text: string): FakeNode => byClass(n, 'as-btn').find((b) => b.textContent.trim() === text)!;
const inputs = (n: FakeNode): FakeNode[] => byClass(n, 'as-input');
const nameIn = (r: Rig): FakeNode => inputs(r.scrim)[0]!;
const multIn = (r: Rig): FakeNode => inputs(r.scrim)[1]!;
const nearIn = (r: Rig): FakeNode => inputs(r.scrim)[2]!;
const placeIn = (r: Rig): FakeNode => byClass(r.scrim, 'as-tokens')[0]!.childNodes.find((c) => c.tagName === 'input')!;
const type = (i: FakeNode, v: string): void => { i.value = v; i.fire('input'); };
const errs = (n: FakeNode): string[] => byClass(n, 'as-err').map((e) => e.textContent);
type Box = FakeNode & { checked?: boolean };
const boxesOf = (n: FakeNode): Box[] => byClass(byClass(n, 'as-checks')[0]!, 'as-check').map((l) => l.childNodes[0]! as Box);

function same(cap: string, r: Rig): void {
  assert.deepEqual(diffShapes(shapeOfBoard(dialogOf(cap), SHAPE), shapeOfFake(r.scrim, SHAPE)), [], cap);
  assert.deepEqual(textsOf(r.scrim), textsOf(dialogOf(cap)), `${cap}: texts`);
}

// ---- the frames -----------------------------------------------------------------------------------------------------------------
test('5.3 the editor, focus on Name: New stockpile with the chips, the 12 characters (4 ticked), Multiplier, Near target and Also count', () => {
  const r = editor({ isNew: true });
  same('5.3 · S34', r);
  assert.equal(r.dom.doc.activeElement, nameIn(r), 'focus on Name');
  assert.equal(r.scrim.childNodes[0]!.getAttribute('role'), 'dialog');
  assert.equal(r.scrim.childNodes[0]!.getAttribute('aria-modal'), 'true');
});
test('Edit stockpile: the same fields titled Edit stockpile', () => { same('Edit stockpile ·', editor()); });
test('Places picker: typing kes shows the five results with their kind word; Kessra is already added and cannot be picked', () => {
  const r = editor();
  type(placeIn(r), 'kes');
  same('Places picker', r);
  const opts = byClass(r.scrim, 'as-mi');
  assert.deepEqual(opts.map((o) => o.getAttribute('aria-selected')), ['true', null, null, null, null]);
  assert.equal(opts[2]!.getAttribute('aria-disabled'), 'true');
  opts[2]!.click();
  assert.equal(byClass(r.scrim, 'as-chip').length, 2, 'a disabled result adds nothing');
});
test('L-11 Places input is a combobox from construction; aria-expanded follows the list; aria-controls names the listbox', () => {
  const r = editor();
  const inp = placeIn(r);
  assert.equal(inp.getAttribute('role'), 'combobox');
  assert.equal(inp.getAttribute('aria-autocomplete'), 'list');
  assert.equal(inp.getAttribute('aria-expanded'), 'false', 'closed before any typing');
  const id = inp.getAttribute('aria-controls');
  assert.ok(id, 'aria-controls is set while closed');
  type(inp, 'kes');
  assert.equal(inp.getAttribute('aria-expanded'), 'true');
  const list = byClass(r.scrim, 'as-menu')[0]!;
  assert.equal(list.getAttribute('role'), 'listbox');
  assert.equal(list.getAttribute('id'), id, 'aria-controls points at the listbox');
  assert.ok(byClass(r.scrim, 'as-mi').every((o) => o.getAttribute('role') === 'option'));
  inp.fire('keydown', { key: 'Escape', stopPropagation() {} } as never);
  assert.equal(inp.getAttribute('aria-expanded'), 'false', 'Esc closes the list');
  assert.equal(inp.getAttribute('aria-controls'), id);
  type(inp, 'kes');
  assert.equal(inp.getAttribute('aria-expanded'), 'true');
});
test('L-9: while the list shows, aria-activedescendant names the option Enter would pick (the aria-selected one); it goes with the list', () => {
  const r = editor();
  const inp = placeIn(r);
  assert.equal(inp.getAttribute('aria-activedescendant'), null, 'no list, no active option');
  type(inp, 'kes');
  const opts = byClass(r.scrim, 'as-mi');
  assert.equal(inp.getAttribute('aria-activedescendant'), opts[0]!.getAttribute('id'));
  assert.equal(opts[0]!.getAttribute('aria-selected'), 'true');
  opts[0]!.fire('keydown', { key: 'ArrowDown', preventDefault() {}, stopPropagation() {} } as never);
  assert.equal(opts[1]!.getAttribute('aria-selected'), 'true');
  assert.equal(inp.getAttribute('aria-activedescendant'), opts[1]!.getAttribute('id'), 'it follows the active option');
  inp.fire('keydown', { key: 'Escape', stopPropagation() {} } as never);
  assert.equal(inp.getAttribute('aria-activedescendant'), null, 'Esc closes the list and clears it');
});
test('review G10 N-4: the add-item Item input is a combobox from construction too', async () => {
  const r = await rig();
  await open(r);
  btn(r.dom.root, '+ Add item').click();
  await r.tick(100);
  const item = inputs(dialog(r))[0]!;
  assert.equal(item.getAttribute('role'), 'combobox');
  assert.equal(item.getAttribute('aria-autocomplete'), 'list');
  assert.equal(item.getAttribute('aria-expanded'), 'false');
  assert.ok(item.getAttribute('aria-controls'));
});
test('Empty Places: allowed; the field says Leave empty to count every place.', () => {
  const r = editor({ initial: { ...RATTING, places: [] } });
  same('Empty Places', r);
  assert.equal(byClass(r.scrim, 'as-help')[0]!.textContent, 'Leave empty to count every place.');
});
test('Editor errors: Save with no name, a multiplier of 0 and 120 % marks the three fields and keeps the dialog open', () => {
  const r = editor({ initial: { ...RATTING, name: '', multiplier: 0, nearPct: 120 } });
  btn(r.scrim, 'Save').click();
  same('Editor errors', r);
  assert.deepEqual(errs(r.scrim), ['Enter a name.', 'Enter a multiplier above 0.', 'Enter a percentage from 1 to 100.']);
  assert.equal(r.saved.length, 0);
  assert.equal(r.dom.doc.activeElement, nameIn(r), 'the first invalid field has the focus');
});
test('Name taken: A stockpile named "Hub minerals" already exists.', () => {
  const r = editor({ initial: { ...RATTING, name: 'Hub minerals' } });
  btn(r.scrim, 'Save').click();
  same('Name taken', r);
  assert.deepEqual(errs(r.scrim), ['A stockpile named "Hub minerals" already exists.']);
});

// ---- the checks -------------------------------------------------------------------------------------------------------------------
test('each error text, exactly; an error goes when the field is fixed', () => {
  const r = editor();
  type(nameIn(r), '   '); type(multIn(r), '-1'); type(nearIn(r), '0');
  btn(r.scrim, 'Save').click();
  assert.deepEqual(errs(r.scrim), ['Enter a name.', 'Enter a multiplier above 0.', 'Enter a percentage from 1 to 100.']);
  assert.equal(nameIn(r).getAttribute('aria-invalid'), 'true');
  type(nameIn(r), 'Kit');
  assert.deepEqual(errs(r.scrim), ['Enter a multiplier above 0.', 'Enter a percentage from 1 to 100.'], 'the name error went with the typing');
  assert.equal(nameIn(r).getAttribute('aria-invalid'), null);
  for (const bad of ['0', 'abc', '', '1e999']) { type(multIn(r), bad); btn(r.scrim, 'Save').click(); assert.ok(errs(r.scrim).includes('Enter a multiplier above 0.'), `multiplier ${bad}`); }
  for (const bad of ['0', '101', '12.5', 'abc', '']) { type(nearIn(r), bad); btn(r.scrim, 'Save').click(); assert.ok(errs(r.scrim).includes('Enter a percentage from 1 to 100.'), `percentage ${bad}`); }
  type(multIn(r), '1,5'); type(nearIn(r), '100');
  btn(r.scrim, 'Save').click();
  assert.deepEqual(errs(r.scrim), []);
  assert.equal(r.saved.length, 1);
  assert.equal(r.saved[0]!.multiplier, 1.5, 'a comma is a decimal point');
  assert.equal(r.saved[0]!.nearPct, 100);
});
test('the target error of the in-place edit is S34.targetError: Enter a target of 0 or more.', () => { assert.equal(S34.targetError, 'Enter a target of 0 or more.'); });
test('ticking every character stores no members (null: a character added later counts too); a subset stores the ids; none is refused with S21.errPick', () => {
  const r = editor({ initial: { ...RATTING, members: null } });
  assert.equal(boxesOf(r.scrim).every((b) => b.checked === true), true, 'null = all ticked');
  btn(r.scrim, 'Save').click();
  assert.equal(r.saved[0]!.members, null);

  const s = editor();
  assert.deepEqual(boxesOf(s.scrim).map((b) => b.checked), [true, true, true, true, ...Array(8).fill(false)]);
  btn(s.scrim, 'Save').click();
  assert.deepEqual(s.saved[0]!.members, [1, 2, 3, 4]);

  const t = editor();
  btn(t.scrim, 'Select none').click();
  btn(t.scrim, 'Save').click();
  assert.deepEqual(errs(t.scrim), [S21.errPick]);
  assert.equal(t.saved.length, 0, 'an empty list is never saved');
  assert.equal(byClass(t.scrim, 'as-field').find((f) => f.getAttribute('aria-label') === 'Characters')!.getAttribute('aria-describedby') !== null, true);
  boxesOf(t.scrim)[0]!.checked = true; boxesOf(t.scrim)[0]!.fire('change');
  assert.deepEqual(errs(t.scrim), [], 'a tick takes the error away');
  btn(t.scrim, 'Select all').click();
  btn(t.scrim, 'Save').click();
  assert.equal(t.saved[0]!.members, null, 'Select all, then Save: every character');
});
test('Save passes the values: trimmed name, places as ids and kinds, the three Also count choices', () => {
  const r = editor();
  type(nameIn(r), '  Kit  ');
  const also = byClass(byClass(r.scrim, 'as-fs')[0]!, 'as-check').map((l) => l.childNodes[0]! as Box);
  also[0]!.checked = false; also[1]!.checked = true; also[2]!.checked = true;
  btn(r.scrim, 'Save').click();
  assert.deepEqual(r.saved[0], {
    name: 'Kit', places: [{ kind: 'place', id: 60000001 }, { kind: 'system', id: 30000001 }], members: [1, 2, 3, 4], multiplier: 1, nearPct: 80, countJobs: false, countSell: true, countBuy: true,
  });
});
test('picking a result adds a chip and clears the field; the chip button removes it; with no chip the help line returns', () => {
  const r = editor({ initial: { ...RATTING, places: [] } });
  type(placeIn(r), 'kes');
  byClass(r.scrim, 'as-mi')[0]!.click();
  assert.deepEqual(byClass(r.scrim, 'as-chip').map((c) => c.textContent), ['Kessra Gate Citadel place']);
  assert.equal(byClass(r.scrim, 'as-help').length, 0);
  assert.equal(byClass(r.scrim, 'as-mi').length, 0, 'the list closed');
  assert.equal(placeIn(r).value, '');
  const x = byClass(byClass(r.scrim, 'as-chip')[0]!, 'as-ib')[0]!;
  assert.equal(x.getAttribute('aria-label'), 'Remove Kessra Gate Citadel');
  x.click();
  assert.equal(byClass(r.scrim, 'as-chip').length, 0);
  assert.equal(byClass(r.scrim, 'as-help')[0]!.textContent, 'Leave empty to count every place.');
});
test('keys: Down moves the focus into the results, Up and Down move through them, Enter picks, Esc closes the list first and the dialog next', () => {
  const r = editor({ initial: { ...RATTING, places: [] } });
  type(placeIn(r), 'kes');
  placeIn(r).fire('keydown', { key: 'ArrowDown' } as never);
  const opts = byClass(r.scrim, 'as-mi');
  assert.equal(r.dom.doc.activeElement, opts[0]);
  opts[0]!.fire('keydown', { key: 'ArrowDown' } as never);
  assert.equal(r.dom.doc.activeElement, opts[1]);
  assert.equal(opts[1]!.getAttribute('aria-selected'), 'true');
  opts[1]!.fire('keydown', { key: 'ArrowUp' } as never);
  opts[0]!.fire('keydown', { key: 'ArrowUp' } as never);
  assert.equal(r.dom.doc.activeElement, placeIn(r), 'Up on the first result goes back to the field');
  placeIn(r).fire('keydown', { key: 'Escape', stopPropagation() {} } as never);
  assert.equal(byClass(r.scrim, 'as-mi').length, 0, 'Esc closed the list');
  assert.equal(r.dlg.isOpen, true);
  type(placeIn(r), 'kes');
  placeIn(r).fire('keydown', { key: 'Enter' } as never);
  assert.deepEqual(byClass(r.scrim, 'as-chip').map((c) => c.textContent), ['Kessra Gate Citadel place'], 'Enter in the field picks the highlighted result, it does not save');
  assert.equal(r.saved.length, 0);
  r.scrim.fire('keydown', { key: 'Escape' } as never);
  assert.equal(r.dlg.isOpen, false);
  assert.equal(r.closed, 1);
});
test('review G9 L-4: Tab from a result goes on from the field (the focus is not lost to the dialog\'s Close button); Shift+Tab too', () => {
  for (const shiftKey of [false, true]) {
    const r = editor({ initial: { ...RATTING, places: [] } });
    type(placeIn(r), 'kes');
    placeIn(r).fire('keydown', { key: 'ArrowDown' } as never);
    const opt = byClass(r.scrim, 'as-mi')[0]!;
    assert.equal(r.dom.doc.activeElement, opt);
    opt.fire('keydown', { key: 'Tab', shiftKey } as never);
    assert.equal(byClass(r.scrim, 'as-mi').length, 0, 'the list closed');
    assert.equal(r.dom.doc.activeElement, placeIn(r), `focus back on the field (shift ${shiftKey}), so the browser steps on from there`);
  }
});
test('Enter in a text field saves; Cancel and Close leave with no save; a rejected write keeps the dialog open with a message', async () => {
  const r = editor();
  nameIn(r).fire('keydown', { key: 'Enter' } as never);
  await settle();
  assert.equal(r.saved.length, 1);
  assert.equal(r.dlg.isOpen, false, 'a saved editor closes');
  const c = editor();
  btn(c.scrim, 'Cancel').click();
  assert.equal(c.dlg.isOpen, false); assert.equal(c.saved.length, 0);
  const x = editor();
  byClass(x.scrim, 'as-ib').find((b) => b.getAttribute('aria-label') === 'Close')!.click();
  assert.equal(x.dlg.isOpen, false);
  const f = editor({ fail: true });
  btn(f.scrim, 'Save').click();
  await settle();
  assert.equal(f.dlg.isOpen, true);
  assert.deepEqual(errs(f.scrim), [S34_ED.saveFailed]);
  assert.equal(btn(f.scrim, 'Save').hasAttribute('disabled'), false, 'Save works again');
});
test('the place index: stations, known structures, systems and regions, each with its kind; prefix first; empty text gives nothing', () => {
  const t = typesPackBytes(), u = universePackBytes();
  const packs = { types: decodeTypes(t, 'x'), universe: decodeUniverse(u, 'x') };
  const ix = buildPlaceIndex(packs, [{ id: 1_000_000_000_001, name: 'Jita Keepstar' }]);
  assert.deepEqual(ix.search('jita').map((h) => `${h.kind}:${h.name}`), ['place:Jita IV - Moon 4 - Caldari Navy Assembly Plant', 'place:Jita Keepstar', 'system:Jita']);
  assert.deepEqual(ix.search('forge').map((h) => `${h.kind}:${h.name}`), ['region:The Forge']);
  assert.deepEqual(ix.search('  '), []);
  assert.equal(buildPlaceIndex(null, []).search('jita').length, 0);
  const types = searchTypes(packs.types, 'drake');
  assert.deepEqual(types.map((x) => x.name), ['Drake', 'Drake Blueprint']);
  assert.equal(types[0]!.group, 'Combat Battlecruiser');
});

test('owner-eye 6: names that differ by a number sort numerically (Moon 4 before Moon 10)', () => {
  const ix = buildPlaceIndex(null, [{ id: 1_000_000_000_011, name: 'Zed Moon 10' }, { id: 1_000_000_000_012, name: 'Zed Moon 11' }, { id: 1_000_000_000_004, name: 'Zed Moon 4' }]);
  assert.deepEqual(ix.search('zed').map((h) => h.name), ['Zed Moon 4', 'Zed Moon 10', 'Zed Moon 11']);
});

// ---- the page with the real store -------------------------------------------------------------------------------------------------
const A = 9001, B = 9002, C = 9003;
const KIT = 1;
const def = (o: Partial<StockpileDef>): StockpileDef => ({ id: KIT, name: 'Ratting kit', multiplier: 1, nearPct: 80, places: [{ kind: 'place', id: JITA }], countJobs: false, countSell: false, countBuy: false, ...o });
const packs = (): Packs => {
  const t = typesPackBytes(), u = universePackBytes();
  return { types: decodeTypes(t, 'test'), universe: decodeUniverse(u, 'test'), typesBytes: t, universeBytes: u };
};
let itemId = 7_100_000_000;
function asset(db: FakeDb, owner: number, typeId: number, qty: number, root: number): void {
  db.raw.prepare(`INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag, is_singleton, is_copy,
  parent_item_id, root_id, root_type, depth) VALUES (?, 'char', ?, ?, ?, ?, ?, 'station', 'Hangar', 0, 0, NULL, ?, 'other', 0)`).run(owner, owner, ++itemId, typeId, qty, root, root);
}
async function rig() {
  const clock = new FakeClock(NOW, 'UTC');
  const db = new FakeDb({ now: () => clock.now() });
  const store = await openStore(db);
  const characters = new FakeCharacters([{ id: A, name: 'Aster' }, { id: B, name: 'Corva' }]);
  const dom = makeDom();
  (dom.doc as unknown as { body: FakeNode }).body = dom.root;
  const said: Array<string | object | null> = [];
  await store.write('t', [...stockpileSave(def({}), [A, B], NOW).statements, ...stockpileTargetSet(KIT, T.tritanium, 5000).statements]);
  asset(db, A, T.tritanium, 4000, JITA);
  const page: StockpilesPage = createStockpilesPage({
    store, bus: new EventBus(), shell: { main: dom.root, root: dom.root, announcer: { polite() {} } } as never, doc: dom.doc as never, characters, clock,
    packs: async () => packs(), say: (l) => { said.push(l); }, exportCsv() {},
  });
  const tick = async (ms = 1000): Promise<void> => { for (let t = 0; t < ms; t += 100) await clock.advance(100); await settle(); };
  const sline = (l: unknown): string => (typeof l === 'string' ? l : (l as FakeNode).textContent);
  const rows = async (q: { name: string; sql: string; keyset: string[] }): Promise<unknown[][]> => (await store.all({ ...q, params: [] })).rows as unknown[][];
  return { clock, db, store, characters, dom, said, page, tick, sline, rows };
}
type PRig = Awaited<ReturnType<typeof rig>>;
async function open(r: PRig): Promise<void> { r.page.show(); await r.tick(); }
const dialog = (r: PRig): FakeNode => byClass(r.dom.root, 'as-dlg')[0]!;
const summary = (r: PRig): string => byClass(r.dom.root, 'as-sum')[0]!.textContent.replace(/\s+/g, ' ');
const refsQ = { name: 't.refs', sql: "SELECT ref, owner_char_id FROM owner_ref WHERE ref LIKE 'stockpile:%' ORDER BY 1, 2", keyset: ['ref', 'owner_char_id'] };
const spQ = { name: 't.sp', sql: 'SELECT id, name, multiplier, near_pct, places, count_jobs, count_sell_orders, count_buy_orders FROM stockpile ORDER BY id', keyset: ['id'] };
const countQ = { name: 't.cnt', sql: "SELECT key, value FROM ui_state WHERE key LIKE 'stockpile-n:%'", keyset: ['key'] };
const itemsQ = { name: 't.items', sql: 'SELECT stockpile_id, type_id, target FROM stockpile_item ORDER BY 1, 2', keyset: ['stockpile_id', 'type_id'] };

test('+ New stockpile: every character ticked stores no refs and no count; no place counts every place; a character added later counts', async () => {
  const r = await rig();
  await open(r);
  btn(r.dom.root, '+ New stockpile').click();
  await r.tick(100);
  const dlg = dialog(r);
  assert.equal(byClass(dlg, 'as-dlg-h')[0]!.textContent.startsWith('New stockpile'), true);
  assert.deepEqual(boxesOf(dlg).map((b) => b.checked), [true, true]);
  type(inputs(dlg)[0]!, 'Hub minerals');
  btn(dlg, 'Save').click();
  await r.tick();
  assert.equal((await r.rows(spQ)).length, 2);
  assert.deepEqual((await r.rows(refsQ)).filter((x) => x[0] === 'stockpile:2'), [], 'no owner_ref rows');
  assert.deepEqual((await r.rows(countQ)).filter((x) => x[0] === 'stockpile-n:2'), [], 'no stockpile-n count');
  assert.equal(byClass(r.dom.root, 'as-pli').find((b) => b.getAttribute('aria-current') === 'true')!.textContent, 'Hub minerals', 'the new stockpile is shown');
  assert.match(summary(r), /^Places: All placesCharacters: AllMultiplier: 1Near target from: 80 %Also count: Jobs|Also count: Items in industry jobs/);
  // a new character counts in a stockpile with no member list
  await r.store.write('t', stockpileTargetSet(2, T.tritanium, 100).statements);
  asset(r.db, C, T.tritanium, 70, JITA);
  r.characters.set([{ id: A, name: 'Aster' }, { id: B, name: 'Corva' }, { id: C, name: 'Dask' }]);
  r.page.refresh();
  await r.tick();
  const cells = byClass(byClass(r.dom.root, 'as-row').filter((x) => !x.getAttribute('class')!.includes('as-head'))[0]!, 'as-cell').map((c) => c.textContent.trim());
  assert.deepEqual(cells.slice(0, 4), ['Tritanium', '100', '4,070', '0'], 'Aster 4,000 + the new character 70');
  r.page.stop();
});
test('+ New stockpile with a name that exists: the error shows and nothing is written', async () => {
  const r = await rig();
  await open(r);
  btn(r.dom.root, '+ New stockpile').click();
  await r.tick(100);
  type(inputs(dialog(r))[0]!, 'Ratting kit');
  btn(dialog(r), 'Save').click();
  await r.tick();
  assert.deepEqual(errs(dialog(r)), ['A stockpile named "Ratting kit" already exists.']);
  assert.equal((await r.rows(spQ)).length, 1);
  r.page.stop();
});
test('Edit stockpile: the fields hold the stockpile; Save keeps its id and items, writes the members and their count; its own name is not a clash', async () => {
  const r = await rig();
  await open(r);
  btn(r.dom.root, 'Edit stockpile').click();
  await r.tick(100);
  const dlg = dialog(r);
  assert.equal(byClass(dlg, 'as-dlg-h')[0]!.textContent.startsWith('Edit stockpile'), true);
  assert.equal(inputs(dlg)[0]!.value, 'Ratting kit');
  assert.deepEqual(byClass(dlg, 'as-chip').map((c) => c.textContent), ['Jita IV - Moon 4 - Caldari Navy Assembly Plant place']);
  assert.deepEqual(boxesOf(dlg).map((b) => b.checked), [true, true], 'both were members');
  boxesOf(dlg)[1]!.checked = false;
  type(inputs(dlg)[1]!, '2');
  btn(dlg, 'Save').click();
  await r.tick();
  assert.deepEqual(await r.rows(refsQ), [['stockpile:1', A]]);
  assert.deepEqual(await r.rows(countQ), [['stockpile-n:1', '1']]);
  assert.deepEqual(await r.rows(itemsQ), [[1, T.tritanium, 5000]], 'items kept');
  assert.equal((await r.rows(spQ))[0]![2], 2, 'multiplier');
  assert.match(summary(r), /Characters: 1Multiplier: 2/);
  r.page.stop();
});
test('Places in the editor: a system found by name is saved as a system; clearing every place saves a stockpile for every place', async () => {
  const r = await rig();
  await open(r);
  btn(r.dom.root, 'Edit stockpile').click();
  await r.tick(100);
  const dlg = dialog(r);
  const field = byClass(dlg, 'as-tokens')[0]!.childNodes.find((c) => c.tagName === 'input')!;
  type(field, 'amar');
  assert.deepEqual(byClass(dlg, 'as-mi').map((o) => o.textContent), ['Amarr VIII (Oris) - Emperor Family Academyplace', 'Amarrsystem']);
  byClass(dlg, 'as-mi')[1]!.click();
  btn(dlg, 'Save').click();
  await r.tick();
  assert.deepEqual(JSON.parse(String((await r.rows(spQ))[0]![4])), [{ kind: 'place', id: JITA }, { kind: 'system', id: 30002187 }]);
  btn(r.dom.root, 'Edit stockpile').click();
  await r.tick(100);
  for (const x of byClass(dialog(r), 'as-chip')) byClass(x, 'as-ib')[0]!.click();
  btn(dialog(r), 'Save').click();
  await r.tick();
  assert.deepEqual(JSON.parse(String((await r.rows(spQ))[0]![4])), []);
  assert.match(summary(r), /^Places: All places/);
  r.page.stop();
});
test('Edit stockpile when every member is gone from the host: the editor shows every character ticked', async () => {
  const r = await rig();
  await open(r);
  r.characters.set([{ id: C, name: 'Dask' }]);
  btn(r.dom.root, 'Edit stockpile').click();
  await r.tick(100);
  assert.deepEqual(boxesOf(dialog(r)).map((b) => b.checked), [true]);
  r.page.stop();
});
test('review G9 L-7: an edit while the host lists fewer characters keeps the refs of the unlisted ones (a short list, and an empty list)', async () => {
  for (const listed of [[{ id: A, name: 'Aster' }], []]) {
    const r = await rig();
    await open(r);
    r.characters.set(listed);
    btn(r.dom.root, 'Edit stockpile').click();
    await r.tick(100);
    type(inputs(dialog(r))[0]!, 'Ratting kit 2');
    btn(dialog(r), 'Save').click();
    await r.tick();
    assert.deepEqual((await r.rows(refsQ)).filter((x) => x[0] === 'stockpile:1'), [['stockpile:1', A], ['stockpile:1', B]], `host lists ${listed.length}: both refs stay`);
    assert.deepEqual((await r.rows(countQ)).filter((x) => x[0] === 'stockpile-n:1'), [['stockpile-n:1', '2']], 'the count stays 2');
    r.page.stop();
  }
});
test('review G9 L-8: a new stockpile takes max id + 1 (ids 1 and 3 give 4), and an id taken meanwhile is never overwritten', async () => {
  const r = await rig();
  await r.store.write('t', stockpileSave(def({ id: 3, name: 'Third' }), [A], NOW).statements);
  await open(r);
  btn(r.dom.root, '+ New stockpile').click();
  await r.tick(100);
  type(inputs(dialog(r))[0]!, 'Fourth');
  btn(dialog(r), 'Save').click();
  await r.tick();
  assert.deepEqual((await r.rows(spQ)).map((x) => [x[0], x[1]]), [[1, 'Ratting kit'], [3, 'Third'], [4, 'Fourth']]);
  // another writer takes id 5 between the open and the save: the new stockpile fails into saveFailed and 5 stays as it is
  btn(r.dom.root, '+ New stockpile').click();
  await r.tick(100);
  await r.store.write('t', stockpileSave(def({ id: 5, name: 'Taken' }), [B], NOW).statements);
  type(inputs(dialog(r))[0]!, 'Fifth');
  btn(dialog(r), 'Save').click();
  await r.tick();
  assert.deepEqual(errs(dialog(r)), [S34_ED.saveFailed]);
  assert.deepEqual((await r.rows(spQ)).filter((x) => x[0] === 5).map((x) => x[1]), ['Taken'], 'no overwrite');
  assert.deepEqual((await r.rows(refsQ)).filter((x) => x[0] === 'stockpile:5'), [['stockpile:5', B]]);
  r.page.stop();
});
test('review G9 L-9 and L-10: Add item when the stockpile is gone (0 rows written) is a failure, not "Added"; the dialog stays open with add.failed', async () => {
  const r = await rig();
  await open(r);
  btn(r.dom.root, '+ Add item').click();
  await r.tick(100);
  const dlg = dialog(r);
  type(inputs(dlg)[0]!, 'pyerite'); byClass(dlg, 'as-mi')[0]!.click(); type(inputs(dlg)[1]!, '300');
  await r.store.write('t', [{ sql: 'DELETE FROM stockpile', params: [] }]);
  btn(dlg, 'Add').click();
  await r.tick();
  assert.equal(r.said.some((l) => l !== null && r.sline(l).startsWith('Added ')), false, 'no success line');
  assert.equal(byClass(r.dom.root, 'as-dlg').length, 1, 'the dialog stays open');
  assert.equal(dialog(r).textContent.includes(S34_ED.add.failed), true);
  assert.deepEqual(await r.rows(itemsQ), [[1, T.tritanium, 5000]], 'Pyerite was not written');
  r.page.stop();
});
test('+ Add item: the stockpile is fixed; searching Pyer and picking sets the item with its target; an item already in it gets the new target; a bad target is refused', async () => {
  const r = await rig();
  await open(r);
  btn(r.dom.root, '+ Add item').click();
  await r.tick(100);
  const dlg = dialog(r);
  assert.equal(byClass(dlg, 'as-dlg-h')[0]!.textContent.startsWith('Add item'), true);
  assert.equal(byClass(dlg, 'as-radio').length + dlg.childNodes.length > 0, true);
  const item = inputs(dlg)[0]!, target = inputs(dlg)[1]!;
  btn(dlg, 'Add').click();
  assert.deepEqual(errs(dlg), ['Pick an item.', 'Enter a target of 0 or more.']);
  type(item, 'pyer');
  assert.deepEqual(byClass(dlg, 'as-mi').map((o) => o.textContent), ['PyeriteMineral']);
  byClass(dlg, 'as-mi')[0]!.click();
  type(target, '-5');
  btn(dlg, 'Add').click();
  assert.deepEqual(errs(dlg), ['Enter a target of 0 or more.']);
  type(target, '250');
  btn(dlg, 'Add').click();
  await r.tick();
  assert.deepEqual(await r.rows(itemsQ), [[1, T.tritanium, 5000], [1, T.pyerite, 250]]);
  assert.equal(r.said.some((l) => l !== null && r.sline(l) === 'Added Pyerite to the stockpile "Ratting kit".'), true, 'the status line says what was added');
  assert.equal(byClass(r.dom.root, 'as-dlg').length, 0, 'the dialog closed');
  assert.deepEqual(byClass(r.dom.root, 'as-row').filter((x) => !x.getAttribute('class')!.includes('as-head')).map((x) => byClass(x, 'as-cell')[0]!.textContent.trim()).sort(), ['Pyerite', 'Tritanium']);
  // the same item again: the target is replaced
  btn(r.dom.root, '+ Add item').click();
  await r.tick(100);
  type(inputs(dialog(r))[0]!, 'pyerite'); byClass(dialog(r), 'as-mi')[0]!.click(); type(inputs(dialog(r))[1]!, '300'); btn(dialog(r), 'Add').click();
  await r.tick();
  assert.deepEqual(await r.rows(itemsQ), [[1, T.tritanium, 5000], [1, T.pyerite, 300]]);
  r.page.stop();
});
test('Add to stockpile… from another tab: the item is fixed, the stockpile is chosen from the list (the first by name is ticked), the target is typed', async () => {
  const r = await rig();
  await r.store.write('t', stockpileSave(def({ id: 2, name: 'Ammo' }), null, NOW).statements);
  r.page.addToStockpile({ id: T.rifter, name: 'Rifter' });
  await r.tick(100);
  const dlg = dialog(r);
  assert.equal(byClass(dlg, 'as-dlg-h')[0]!.textContent.startsWith('Add to stockpile'), true);
  assert.equal(dlg.textContent.includes('Rifter'), true);
  const radios = byClass(dlg, 'as-check').map((l) => l.childNodes[0]! as Box);
  assert.deepEqual(byClass(dlg, 'as-check').map((l) => l.textContent), ['Ammo', 'Ratting kit']);
  assert.deepEqual(radios.map((x) => x.checked), [true, false]);
  radios[1]!.checked = true; radios[1]!.fire('change');
  assert.deepEqual(radios.map((x) => x.checked), [false, true]);
  type(inputs(dlg)[0]!, '4');
  btn(dlg, 'Add').click();
  await r.tick();
  assert.deepEqual(await r.rows(itemsQ), [[1, T.tritanium, 5000], [1, T.rifter, 4]]);
  assert.equal(r.page.isDialogOpen(), false);
  r.page.stop();
});
test('Add to stockpile… with no stockpile: the dialog says so and Add is disabled', async () => {
  const r = await rig();
  await r.store.write('t', [{ sql: 'DELETE FROM stockpile', params: [] }]);
  r.page.addToStockpile({ id: T.rifter, name: 'Rifter' });
  await r.tick(100);
  assert.equal(dialog(r).textContent.includes(S34_ED.add.noStockpiles), true);
  assert.equal(btn(dialog(r), 'Add').hasAttribute('disabled'), true);
  r.page.stop();
});

// ---- the entry points on the Items tab ----------------------------------------------------------------------------------------------
test('the Items row menu: one entry, Add to stockpile…; a pick closes the menu and hands the focus target over; Esc closes with the focus back', () => {
  const { doc, root } = makeDom();
  const opener = doc.createElement('button'); root.appendChild(opener); opener.focus();
  const picked: unknown[] = [];
  const m = openRowMenu(doc, { host: root, at: { x: 40, y: 60 }, onPick: (back) => picked.push(back) });
  const menu = byClass(root, 'as-menu')[0]!;
  assert.equal(menu.getAttribute('role'), 'menu');
  assert.equal(menu.getAttribute('style'), 'left:40px;top:60px');
  assert.deepEqual(byClass(menu, 'as-mi').map((i) => [i.getAttribute('role'), i.textContent]), [['menuitem', 'Add to stockpile…']]);
  assert.equal(doc.activeElement, byClass(menu, 'as-mi')[0]);
  menu.childNodes[0]!.fire('keydown', { key: 'Escape', stopPropagation() {} } as never);
  menu.fire('keydown', { key: 'Escape', stopPropagation() {} } as never);
  assert.equal(m.isOpen, false);
  assert.equal(doc.activeElement, opener);
  const again = openRowMenu(doc, { host: root, at: null, onPick: (back) => picked.push(back) });
  byClass(root, 'as-mi')[0]!.click();
  assert.equal(again.isOpen, false);
  assert.deepEqual(picked, [opener], 'the opener is handed on');
});
test('the Items row menu stays inside the page: at the right and the bottom edge it moves in before it takes the focus', () => {
  const { doc, root } = makeDom();
  const at = (x: number, y: number, room = { width: 908, height: 600 }): string | null => {
    const proto = Object.getPrototypeOf(root) as { getBoundingClientRect?: unknown };
    let atFocus: string | null = null;
    proto.getBoundingClientRect = function (this: unknown) { return this === root ? room : { width: 200, height: 40 }; };
    try {
      const m = openRowMenu(doc, { host: root, at: { x, y }, onPick() {} });
      atFocus = byClass(root, 'as-menu')[0]!.getAttribute('style');
      m.close();
    } finally { delete proto.getBoundingClientRect; }
    return atFocus;
  };
  assert.equal(at(40, 60), 'left:40px;top:60px', 'room enough: at the pointer');
  assert.equal(at(805, 60), 'left:700px;top:60px');
  assert.equal(at(40, 590), 'left:40px;top:552px');
  assert.equal(at(805, 590, { width: 180, height: 30 }), 'left:8px;top:8px', 'a page smaller than the menu');
});
test('the details panel: Add to stockpile… appears only when the page wires it, and passes the type id and name', async () => {
  const f = {
    row: 3, itemId: 1, typeId: 37, variant: 'icon', state: 'fresh', cells: { name: 'Isogen', quantity: '1' }, labels: {}, titles: {}, quantity: 1, single: false, copy: false, customName: null,
    owner: { holder: 0, ownerId: 9001, name: 'A', dataAsOf: 1 }, attention: false, place: null, unitVolume: 0.01,
  } as unknown as DetailData;
  const make = (host: Parameters<typeof createDetails>[1]['host']) => {
    const { doc } = makeDom();
    const body = doc.createElement('div');
    const d = createDetails(doc, { body, client: { detail: async () => f, find: async () => f }, env: { time: () => ({ basis: 'local', now: NOW, timeZone: 'UTC' }), priceFetchedAt: () => null, customSetAt: () => null }, host });
    return { body, d };
  };
  const plain = make({});
  await plain.d.open(3);
  assert.equal(byClass(byClass(plain.body, 'as-actions')[0]!, 'as-btn').length, 4);
  const hits: string[] = [];
  const wired = make({ onAddToStockpile: (id, name) => hits.push(`${id} ${name}`) });
  await wired.d.open(3);
  const buttons = byClass(byClass(wired.body, 'as-actions')[0]!, 'as-btn');
  assert.deepEqual(buttons.map((b) => b.textContent), ['Show in tree', 'Only this item', 'Set custom price…', 'Copy', 'Add to stockpile…']);
  buttons[4]!.click();
  assert.deepEqual(hits, ['37 Isogen']);
});
test('openAddItem markup with a fixed item and a fixed stockpile: no search field, no radios', () => {
  const { doc, root } = makeDom();
  const added: unknown[] = [];
  const dlg = openAddItem(doc, { host: root, stockpiles: [{ id: 5, name: 'Kit' }], stockpileId: 5, type: { id: 34, name: 'Tritanium' }, searchTypes: () => [], onAdd: async (...a) => { added.push(a); } });
  assert.equal(byClass(root, 'as-tokens').length, 0);
  assert.equal(byClass(root, 'as-check').length, 0);
  assert.equal(root.textContent.includes('Tritanium'), true);
  assert.equal(root.textContent.includes('Kit'), true);
  assert.equal(doc.activeElement, inputs(root)[0], 'the focus starts on Target');
  type(inputs(root)[0]!, '0');
  btn(root, 'Add').click();
  assert.deepEqual(added, [[5, 34, 0]], 'a target of 0 is allowed');
  void dlg;
});

// The Stockpile radios are one group; only the checked radio is a Tab stop, the arrows (native to the radios) move inside it.
test('L-8: Tab in the add-item dialog passes the unchecked Stockpile radios; the checked one is the stop', () => {
  const { doc, root } = makeDom();
  openAddItem(doc, { host: root, stockpiles: [{ id: 5, name: 'Kit' }, { id: 6, name: 'Hub' }, { id: 7, name: 'Gate' }], stockpileId: null, type: null, searchTypes: () => [], onAdd: async () => {} });
  const radios = byClass(root, 'as-check').map((l) => l.childNodes[0]! as FakeNode);
  assert.equal(radios.length, 3);
  const scrim = byClass(root, 'as-scrim')[0]!;
  const tab = (shiftKey = false): void => { scrim.fire('keydown', { key: 'Tab', shiftKey }); };
  const itemIn = inputs(root)[0]!;
  itemIn.focus();
  tab();
  assert.equal(doc.activeElement, radios[0], 'the checked radio is the stop');
  tab();
  assert.equal(doc.activeElement, inputs(root)[1], 'the next stop is Target, not the second radio');
  tab(true);
  assert.equal(doc.activeElement, radios[0], 'Shift+Tab lands on the checked radio');
  (radios[2] as any).checked = true; radios[2]!.fire('change');
  tab(true); itemIn.focus(); tab();
  assert.equal(doc.activeElement, radios[2], 'after the choice moves, the stop moves with it');
});

// The details panel refreshes under the add dialog; the focus stays in the dialog, and Esc returns it to the new Add to stockpile… button.
test('M-8: a details refresh under the add dialog does not take the focus; closing returns it to the rebuilt Add to stockpile… button', async () => {
  const f = {
    row: 3, itemId: 1, typeId: 37, variant: 'icon', state: 'fresh', cells: { name: 'Isogen', quantity: '1' }, labels: {}, titles: {}, quantity: 1, single: false, copy: false, customName: null,
    owner: { holder: 0, ownerId: 9001, name: 'A', dataAsOf: 1 }, attention: false, place: null, unitVolume: 0.01,
  } as unknown as DetailData;
  const { doc, root } = makeDom();
  const body = doc.createElement('div');
  root.appendChild(body);
  let dialog: ReturnType<typeof openAddItem> | null = null;
  const d = createDetails(doc, {
    body, client: { detail: async () => f, find: async () => f }, env: { time: () => ({ basis: 'local', now: NOW, timeZone: 'UTC' }), priceFetchedAt: () => null, customSetAt: () => null },
    host: { onAddToStockpile: (_id, _name, back) => { dialog = openAddItem(doc, { host: root, stockpiles: [{ id: 5, name: 'Kit' }], stockpileId: 5, type: { id: 37, name: 'Isogen' }, searchTypes: () => [], onAdd: async () => {}, returnFocus: back }); } },
  });
  await d.open(3);
  const add = (): FakeNode => byClass(byClass(body, 'as-actions')[0]!, 'as-btn').find((b) => b.textContent === 'Add to stockpile…')!;
  add().focus();
  add().click();
  const target = doc.activeElement;
  assert.ok(target && byClass(root, 'as-scrim')[0]!.contains(target), 'the focus is in the dialog');
  const logged = doc.focusLog.length;
  await d.refresh();
  assert.equal(doc.activeElement, target, 'the refresh left the focus in the dialog');
  assert.equal(doc.focusLog.slice(logged).some((n) => byClass(body, 'as-detail')[0]!.contains(n)), false, 'FL-1 (MM8): the rebuilt panel never took the focus, not even for a moment');
  dialog!.close();
  assert.equal(doc.activeElement, add(), 'back on the rebuilt button, not on a detached one');
});
