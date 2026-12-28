// Custom prices (S25). The editor and the list on the fake DOM against the 5 frames of board-worth (class sets, ids, roles and aria values,
// nesting, texts), the editor's rules (the number of 0 or more, Applies to for blueprints, Remove only where a price is stored, the focus), the write path
// (a local `custom_price` row with no owner id, a refresh that reaches the Worker, value points left alone) and the page wiring (F2, Set custom price…, the Worth link).
// Board facts the comparison relies on: each frame names its dialog ids with its own prefix (`cp`, `cp2`, `cp3`), so the tests pass the same `idPrefix`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, framesOf, findAll, textsOf, shapeOfBoard, shapeOfFake, diffShapes, type Frame } from './helpers/boards.js';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { parsePrice, openCustomPrice, openCustomPriceList, type CustomPriceRow } from '../src/view/customprice.js';
import { createCustomPricer, BLUEPRINT_CATEGORY } from '../src/pages/customprice-page.js';
import { readPrices } from '../src/pages/list-feed.js';
import { customPriceSet, valuePointWrite } from '../src/store/queries-worth.js';
import { openStore } from '../src/store/store.js';
import { fakeHost } from './fakes/host.js';
import { S25 } from '../src/strings.js';
import { boot } from '../src/pages/main.js';
import { SCOPE_ASSETS } from './fakes/esi.js';
import { characterA } from './fixtures/assets.js';
import { FakeWorker } from './helpers/fake-worker.js';
import { T0, pressStart } from './helpers/rig.js';
import { fmtTime, type TimeOpts } from '../src/logic/format.js';
import { isoUtc } from '../src/view/time.js';
import type { TypesPack } from '../src/logic/typespack.js';

const board = loadBoard('worth');
const s25 = framesOf(board, 'S25');
const scrimOf = (f: Frame) => findAll(f.root, 'as-scrim')[0]!;
const harness = () => { const d = makeDom(); const host = d.doc.createElement('div'); d.root.appendChild(host); return { ...d, host }; };
const buttons = (root: FakeNode, text: string): FakeNode[] => byClass(root, 'as-btn').filter((b) => b.textContent === text);
const compare = (f: Frame, got: FakeNode, label: string): void => {
  assert.deepEqual(diffShapes(shapeOfBoard(scrimOf(f)), shapeOfFake(got)), [], `${label}: shape`);
  assert.deepEqual(textsOf(got), textsOf(scrimOf(f) as never), `${label}: texts`);
};
const noop = { onSave() {}, onClose() {} };

test('the board has the 5 frames of S25', () => {
  assert.equal(s25.length, 5);
});

// ---- the 5 frames ---------------------------------------------------------------------------------------------------------------
test('S25 frame 1: the editor for an item with a custom price, focus in the price', () => {
  const { doc, host } = harness();
  const dlg = openCustomPrice(doc, { host, idPrefix: 'cp', typeName: 'Strontium Clathrates', blueprint: false, variant: 'item', existing: () => 3000, esiLine: S25.esiAverage('2.9 k'), ...noop, onRemove() {} });
  compare(s25[0]!, dlg.root, 'frame 1');
  assert.equal(dlg.input.value, '3000');
  assert.equal(doc.activeElement === dlg.input, true);
});

test('S25 frame 2: the editor for a blueprint, Applies to Originals | Copies, no custom price yet', () => {
  const { doc, host } = harness();
  const dlg = openCustomPrice(doc, { host, idPrefix: 'cp2', typeName: 'Raven Blueprint', blueprint: true, variant: 'copy', existing: () => undefined, esiLine: S25.esiAverage('1.4 B'), ...noop });
  compare(s25[1]!, dlg.root, 'frame 2');
  assert.equal(dlg.input.value, '');
  const copies = elements(dlg.root).find((e) => e.getAttribute('role') === 'radio' && e.textContent === 'Copies')!;
  assert.equal(doc.activeElement === copies, true, 'the focus is on the chosen radio');
});

test('S25 frame 3: the error after Save, ESI has no price for this item', () => {
  const { doc, host } = harness();
  let saved = 0;
  const dlg = openCustomPrice(doc, { host, idPrefix: 'cp3', typeName: 'Commemorative Plaque', blueprint: false, variant: 'item', existing: () => undefined, esiLine: S25.esiNone, onSave() { saved++; }, onClose() {} });
  dlg.input.value = '-5';
  buttons(dlg.root, 'Save')[0]!.click();
  compare(s25[2]!, dlg.root, 'frame 3');
  assert.equal(saved, 0);
  assert.equal(dlg.input.getAttribute('aria-invalid'), 'true');
  assert.equal(doc.activeElement === dlg.input, true, 'the focus goes back to the field');
});

const BOARD_ROWS: CustomPriceRow[] = [
  { typeId: 1, variant: 'item', name: 'Strontium Clathrates', applies: '–', price: '3.0 k ISK', priceTitle: '3,000 ISK', set: '2 Nov 14:20', setIso: '2026-11-02T13:20:00Z', setTitle: '2026-11-02 14:20 local · 2026-11-02 13:20 UTC' },
  { typeId: 2, variant: 'copy', name: 'Raven Blueprint', applies: 'Copies', price: '25.0 M ISK', priceTitle: '25,000,000 ISK', set: '28 Oct 09:40', setIso: '2026-10-28T08:40:00Z', setTitle: '2026-10-28 09:40 local · 2026-10-28 08:40 UTC' },
  { typeId: 3, variant: 'item', name: 'Mobile Depot', applies: '–', price: '70.0 k ISK', priceTitle: '70,000 ISK', set: '12 Sep 2025', setIso: '2025-09-12T10:00:00Z', setTitle: '2025-09-12 12:00 local · 2025-09-12 10:00 UTC' },
];
test('S25 frame 4: the list, focus on the first Edit', () => {
  const { doc, host } = harness();
  const list = openCustomPriceList(doc, { host, idPrefix: 'cpl', rows: BOARD_ROWS, onEdit() {}, onRemove() {} });
  compare(s25[3]!, list.root, 'frame 4');
  assert.equal(doc.activeElement === buttons(list.root, 'Edit')[0], true);
});

test('S25 frame 5: the list when there are none, focus on Close', () => {
  const { doc, host } = harness();
  const list = openCustomPriceList(doc, { host, rows: [], onEdit() {}, onRemove() {} });
  compare(s25[4]!, list.root, 'frame 5');
  assert.equal(doc.activeElement?.getAttribute('aria-label'), 'Close');
});

// ---- the editor's rules ---------------------------------------------------------------------------------------------------------
test('parsePrice takes a plain number of 0 or more and nothing else', () => {
  for (const [t, v] of [['0', 0], ['3000', 3000], [' 12.5 ', 12.5], ['.5', 0.5], ['7.', 7]] as const) assert.equal(parsePrice(t), v, t);
  for (const t of ['', ' ', '-5', 'abc', '1e3', '1,5', '1 000', '9'.repeat(400), '--1', '+3']) assert.equal(parsePrice(t), null, t);
});

test('the error is exactly "Enter a price of 0 or more." and typing clears it', () => {
  const { doc, host } = harness();
  const dlg = openCustomPrice(doc, { host, typeName: 'X', blueprint: false, variant: 'item', existing: () => undefined, esiLine: S25.esiNone, ...noop });
  assert.equal(S25.errPrice, 'Enter a price of 0 or more.');
  dlg.input.value = '';
  buttons(dlg.root, 'Save')[0]!.click();
  assert.deepEqual(byClass(dlg.root, 'as-err').map((n) => n.textContent), ['Enter a price of 0 or more.']);
  dlg.input.value = '5';
  dlg.input.fire('input');
  assert.equal(byClass(dlg.root, 'as-err').length, 0);
  assert.equal(dlg.input.getAttribute('aria-invalid'), null);
  assert.equal(dlg.isOpen, true);
});

test('Save and Enter send the variant and the number, then close; 0 is a price', () => {
  const { doc, host } = harness();
  const got: unknown[] = [];
  const a = openCustomPrice(doc, { host, typeName: 'X', blueprint: false, variant: 'item', existing: () => undefined, esiLine: S25.esiNone, onSave: (v) => got.push(v), onClose() {} });
  a.input.value = '0';
  a.input.fire('keydown', { key: 'Enter' });
  assert.deepEqual(got, [{ variant: 'item', isk: 0 }]);
  assert.equal(a.isOpen, false);
});

test('Applies to is for blueprints only: an item has no radiogroup, a blueprint has one with the copy variant for copies only', () => {
  const { doc, host } = harness();
  const item = openCustomPrice(doc, { host, typeName: 'X', blueprint: false, variant: 'copy', existing: () => undefined, esiLine: S25.esiNone, ...noop });
  assert.equal(elements(item.root).filter((e) => e.getAttribute('role') === 'radiogroup').length, 0);
  assert.equal(item.variant(), 'item', 'a non-blueprint is always the item variant');
  item.close();
  const state = (d: ReturnType<typeof openCustomPrice>): string[] => elements(d.root).filter((e) => e.getAttribute('role') === 'radio').map((r) => `${r.textContent}=${r.getAttribute('aria-checked')}/${r.getAttribute('tabindex')}`);
  const original = openCustomPrice(doc, { host, typeName: 'Raven Blueprint', blueprint: true, variant: 'item', existing: () => undefined, esiLine: S25.esiNone, ...noop });
  assert.deepEqual(state(original), ['Originals=true/0', 'Copies=false/-1']);
  original.close();
  const copy = openCustomPrice(doc, { host, typeName: 'Raven Blueprint', blueprint: true, variant: 'copy', existing: () => undefined, esiLine: S25.esiNone, ...noop });
  assert.deepEqual(state(copy), ['Originals=false/-1', 'Copies=true/0']);
});

test('switching Applies to shows the price of that variant and Remove only where one is stored; arrows move the choice', () => {
  const { doc, host } = harness();
  const stored: Record<string, number> = { item: 100 };
  const removed: string[] = [], saved: unknown[] = [];
  const dlg = openCustomPrice(doc, {
    host, typeName: 'Raven Blueprint', blueprint: true, variant: 'item', existing: (v) => stored[v], esiLine: S25.esiNone,
    onSave: (v) => saved.push(v), onRemove: (v) => removed.push(v), onClose() {},
  });
  assert.equal(dlg.input.value, '100');
  assert.equal(buttons(dlg.root, 'Remove custom price').length, 1);
  const [orig, cop] = elements(dlg.root).filter((e) => e.getAttribute('role') === 'radio');
  orig!.fire('keydown', { key: 'ArrowRight' });
  assert.equal(dlg.variant(), 'copy');
  assert.equal(dlg.input.value, '');
  assert.equal(buttons(dlg.root, 'Remove custom price').length, 0);
  assert.equal(doc.activeElement === cop, true);
  cop!.fire('keydown', { key: 'ArrowLeft' });
  assert.equal(dlg.variant(), 'item');
  assert.equal(dlg.input.value, '100');
  cop!.click();
  dlg.input.value = '7';
  buttons(dlg.root, 'Save')[0]!.click();
  assert.deepEqual(saved, [{ variant: 'copy', isk: 7 }]);
  const again = openCustomPrice(doc, { host, typeName: 'R', blueprint: true, variant: 'item', existing: (v) => stored[v], esiLine: S25.esiNone, onSave() {}, onRemove: (v) => removed.push(v), onClose() {} });
  buttons(again.root, 'Remove custom price')[0]!.click();
  assert.deepEqual(removed, ['item']);
  assert.equal(again.isOpen, false);
});

test('keyboard (A3): the editor traps Tab, Esc closes it and the focus returns to the opener', () => {
  const { doc, host } = harness();
  const opener = doc.createElement('button');
  host.appendChild(opener);
  opener.focus();
  let closed = 0;
  const dlg = openCustomPrice(doc, { host, typeName: 'X', blueprint: false, variant: 'item', existing: () => 5, esiLine: S25.esiNone, onSave() {}, onRemove() {}, onClose() { closed++; } });
  const tabbable = elements(dlg.root).filter((e) => ['button', 'input'].includes(e.tagName.toLowerCase()));
  tabbable.at(-1)!.focus();
  assert.equal(dlg.root.fire('keydown', { key: 'Tab' }).defaultPrevented, true);
  assert.equal(doc.activeElement === tabbable[0], true, 'Tab on the last control wraps to the first');
  dlg.root.fire('keydown', { key: 'Tab', shiftKey: true });
  assert.equal(doc.activeElement === tabbable.at(-1), true, 'Shift+Tab on the first wraps to the last');
  const esc = dlg.root.fire('keydown', { key: 'Escape' });
  assert.equal(esc.defaultPrevented, true);
  assert.equal(dlg.isOpen, false);
  assert.equal(closed, 1);
  assert.equal(doc.activeElement === opener, true);
});

test('the list: Edit and Remove call back, a remove keeps the focus in the list, the last one leaves the empty frame with the focus on Close', () => {
  const { doc, host } = harness();
  let rows = [...BOARD_ROWS];
  const edited: number[] = [], removed: number[] = [];
  const list = openCustomPriceList(doc, { host, rows, onEdit: (r) => edited.push(r.typeId), onRemove: (r) => removed.push(r.typeId) });
  buttons(list.root, 'Edit')[1]!.click();
  buttons(list.root, 'Remove')[1]!.click();
  assert.deepEqual([edited, removed], [[2], [2]]);
  buttons(list.root, 'Remove')[1]!.focus();
  rows = rows.filter((r) => r.typeId !== 2);
  list.update(rows);
  assert.equal(byClass(list.root, 'as-tbl')[0]!.childNodes[1]!.childNodes.length, 2);
  assert.equal(doc.activeElement === buttons(list.root, 'Edit')[1], true, 'the Edit now at that place');
  list.update([]);
  assert.equal(byClass(list.root, 'as-help')[0]!.textContent, "No custom prices. Set one from an item's details.");
  assert.equal(list.root.firstChild.getAttribute('aria-label'), 'Custom prices');
  assert.equal(doc.activeElement?.getAttribute('aria-label'), 'Close');
  list.update(BOARD_ROWS);
  assert.equal(list.root.firstChild.getAttribute('aria-labelledby'), 'cpl-t');
  assert.equal(list.root.firstChild.getAttribute('aria-label'), null);
});

// ---- the write path -------------------------------------------------------------------------------------------------------------
const TIME = { basis: 'utc', timeZone: 'UTC', now: T0 } as const;
const NAMES: Record<number, string> = { 34: 'Tritanium', 100: 'Raven Blueprint', 200: 'Mobile Depot' };
const typesPack = { typeName: (id: number) => NAMES[id] ?? `Unknown type ${id}`, type: (id: number) => (id === 100 ? { category: BLUEPRINT_CATEGORY } : { category: 4 }) } as unknown as TypesPack;

async function pricerRig() {
  const h = fakeHost({ start: T0 });
  const store = await openStore(h.db);
  await store.write('seed', [{ sql: 'INSERT INTO price (type_id, average, adjusted) VALUES (?1, ?2, ?3)', params: [34, 5, 5.5] }, { sql: 'INSERT INTO price (type_id, average, adjusted) VALUES (?1, ?2, ?3)', params: [100, 1.4e9, 1.5e9] }]);
  const writes: string[] = [];
  const spy = { all: store.all.bind(store), write: async (name: string, st: Parameters<typeof store.write>[1]) => { writes.push(name); return store.write(name, st); } };
  const dom = makeDom();
  const before = dom.doc.createElement('div'); dom.root.appendChild(before);
  let feed = await readPrices(store, 6);
  const sent: Awaited<ReturnType<typeof readPrices>>['msg'][] = [];
  let dead = false;
  const clock: { time: TimeOpts } = { time: TIME };
  const pricer = createCustomPricer({
    doc: dom.doc, host: h, store: spy, root: dom.root, before, types: () => typesPack, prices: () => feed, isDead: () => dead,
    time: () => clock.time,
    refresh: async () => { feed = await readPrices(store, 6); sent.push(feed.msg); },
  });
  const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); await h.clock.advance(0); };
  return { h, store, dom, pricer, writes, sent, flush, clock, kill: () => { dead = true; } };
}
const dialog = (root: FakeNode): FakeNode => byClass(root, 'as-dlg')[0]!;
const input = (root: FakeNode): FakeNode => elements(dialog(root)).find((e) => e.tagName === 'input')!;

test('Save writes one local custom_price row (no owner id), refreshes the prices, and touches nothing else: value points keep the prices of their time', async () => {
  const r = await pricerRig();
  await r.store.write(...(() => { const w = valuePointWrite({ ownerCharId: 1, holderKind: 'char', holderId: 1, takenAt: T0 - 1000, tier: 'hour', itemsIsk: 99, walletIsk: 0, sellOrdersIsk: 0, escrowIsk: 0, contractsIsk: 0, items: 1, priced: 1, sellItems: 0, sellPriced: 0, contractItems: 0, contractPriced: 0, nullLines: 0, priceAsOf: T0 }); return [w.name, w.statements] as const; })());
  const points = async () => JSON.stringify((await r.store.all({ name: 't.vp', sql: 'SELECT * FROM value_point', params: [], keyset: ['owner_char_id', 'holder_kind', 'holder_id', 'taken_at'] })).rows);
  const before = await points();
  r.writes.length = 0;
  r.pricer.edit({ typeId: 34, copy: false });
  assert.equal(byClass(r.dom.root, 'as-help')[0]!.textContent, 'ESI average: 5 ISK');
  input(r.dom.root).value = '3000';
  buttons(r.dom.root, 'Save')[0]!.click();
  await r.flush();
  assert.deepEqual(r.writes, ['prices.custom.set']);
  const t = await r.store.all({ name: 't.cp', sql: 'SELECT * FROM custom_price', params: [], keyset: ['type_id', 'variant'] });
  assert.deepEqual(t.columns, ['type_id', 'variant', 'isk', 'set_at'], 'a local row: no owner id');
  assert.deepEqual(t.rows, [[34, 'item', 3000, T0]]);
  assert.equal(r.sent.length, 1, 'one prices message');
  assert.deepEqual(r.sent[0]!.custom, [{ typeId: 34, variant: 'item', isk: 3000, setAt: T0 }]);
  assert.equal(await points(), before, 'the value point is not rewritten');
  assert.equal(byClass(r.dom.root, 'as-dlg').length, 0);
});

test('a second Save replaces the price; Remove deletes the row and sends the prices again', async () => {
  const r = await pricerRig();
  r.pricer.edit({ typeId: 34, copy: false });
  input(r.dom.root).value = '10';
  buttons(r.dom.root, 'Save')[0]!.click();
  await r.flush();
  r.pricer.edit({ typeId: 34, copy: false });
  assert.equal(input(r.dom.root).value, '10', 'the stored price fills the field');
  input(r.dom.root).value = '20';
  buttons(r.dom.root, 'Save')[0]!.click();
  await r.flush();
  assert.deepEqual(r.sent.at(-1)!.custom.map((c) => c.isk), [20]);
  r.pricer.edit({ typeId: 34, copy: false });
  buttons(r.dom.root, 'Remove custom price')[0]!.click();
  await r.flush();
  assert.deepEqual(r.sent.at(-1)!.custom, []);
  assert.equal(r.sent.length, 3);
});

test('a blueprint copy has its own price variant: the copy opens on Copies and saves variant copy; the original saves item', async () => {
  const r = await pricerRig();
  r.pricer.edit({ typeId: 100, copy: true });
  assert.equal(elements(dialog(r.dom.root)).find((e) => e.getAttribute('aria-checked') === 'true')!.textContent, 'Copies');
  assert.equal(byClass(r.dom.root, 'as-help')[0]!.textContent, 'ESI average: 1.4 B ISK');
  input(r.dom.root).value = '25000000';
  buttons(r.dom.root, 'Save')[0]!.click();
  await r.flush();
  r.pricer.edit({ typeId: 100, copy: false });
  elements(dialog(r.dom.root)).find((e) => e.textContent === 'Originals')!.click();
  input(r.dom.root).value = '1';
  buttons(r.dom.root, 'Save')[0]!.click();
  await r.flush();
  assert.deepEqual(r.sent.at(-1)!.custom.map((c) => `${c.variant}:${c.isk}`).sort(), ['copy:25000000', 'item:1']);
});

test('an item with no ESI price says so', async () => {
  const r = await pricerRig();
  r.pricer.edit({ typeId: 200, copy: false });
  assert.equal(byClass(r.dom.root, 'as-help')[0]!.textContent, 'ESI has no price for this item.');
  assert.equal(elements(r.dom.root).filter((e) => e.getAttribute('role') === 'radiogroup').length, 0);
});

test('the list shows name, Applies to, price and set time, newest first; Remove writes and the row leaves; Edit opens the editor on top', async () => {
  const r = await pricerRig();
  await r.store.write('seed', [customPriceSet(34, 'item', 3000, T0 - 3 * 86_400_000), customPriceSet(100, 'copy', 25_000_000, T0 - 3600_000), customPriceSet(100, 'item', 4, T0 - 7200_000), customPriceSet(200, 'item', 70_000, T0 - 400 * 86_400_000)].flatMap((w) => w.statements));
  r.sent.length = 0;
  await r.pricer.openList();
  const cells = (): string[][] => byClass(r.dom.root, 'as-tbl')[0]!.childNodes[1]!.childNodes.map((tr) => tr.childNodes.slice(0, 4).map((td) => td.textContent));
  assert.deepEqual(cells(), [
    ['Raven Blueprint', 'Copies', '25.0 M ISK', fmtTime(T0 - 3600_000, TIME)],
    ['Raven Blueprint', 'Originals', '4 ISK', fmtTime(T0 - 7200_000, TIME)],
    ['Tritanium', '–', '3.0 k ISK', fmtTime(T0 - 3 * 86_400_000, TIME)],
    ['Mobile Depot', '–', '70.0 k ISK', fmtTime(T0 - 400 * 86_400_000, TIME)],
  ]);
  assert.equal(byClass(r.dom.root, 'as-tbl')[0]!.childNodes[1]!.childNodes[0]!.childNodes[2]!.getAttribute('title'), '25,000,000 ISK');
  buttons(r.dom.root, 'Remove')[0]!.click();
  await r.flush();
  assert.equal(cells().length, 3);
  assert.match(cells()[2]![3]!, /^\d{1,2} [A-Z][a-z]{2} \d{4}$/, 'a date of an earlier year has no clock time');
  assert.match(cells()[1]![3]!, /^\d{1,2} [A-Z][a-z]{2} \d{2}:\d{2}$/, 'a date of this year has the clock time');
  assert.equal(r.sent.length, 1);
  buttons(r.dom.root, 'Edit')[0]!.click();
  assert.equal(byClass(r.dom.root, 'as-dlg').length, 2, 'the editor is on top of the list');
  assert.equal(elements(dialog(r.dom.root)).length > 0, true);
  r.pricer.close();
  assert.equal(byClass(r.dom.root, 'as-dlg').length, 0);
});

test('a dead page opens nothing', async () => {
  const r = await pricerRig();
  r.kill();
  r.pricer.edit({ typeId: 34, copy: false });
  await r.pricer.openList();
  assert.equal(byClass(r.dom.root, 'as-dlg').length, 0);
});

// ---- the page: F2, Set custom price…, the Worth link, the Worker --------------------------------------------------------------------
async function appRig() {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'Dask Morrow' }], settings: { hourlyDays: 90, syncPaused: false } });
  h.esi.account(1, { scopes: [SCOPE_ASSETS], assets: characterA() });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  await openStore(h.db);
  await pressStart(h);
  const dom = makeDom();
  const workers: FakeWorker[] = [];
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: () => { const w = new FakeWorker(); workers.push(w); return w; } } });
  const settle = async (ms = 120_000): Promise<void> => { for (let t = 0; t < ms; t += 1000) await h.clock.advance(1000); };
  await settle();
  return { h, dom, app, settle };
}
const customCells = (root: FakeNode): FakeNode[] => elements(root).filter((e) => e.getAttribute('data-ps') === 'custom');
const customRows = async (h: Awaited<ReturnType<typeof appRig>>['h']) => (await h.db.query({ sql: 'SELECT type_id, variant, isk FROM custom_price', params: [], limit: 50 })).rows;

test('F2 on a row opens the editor; Save writes custom_price and the Worker value becomes custom', async () => {
  const r = await appRig();
  assert.equal(customCells(r.dom.root).length, 0);
  byClass(r.dom.root, 'as-grid')[0]!.fire('keydown', { key: 'F2' });
  await r.settle(2000);
  assert.equal(byClass(r.dom.root, 'as-dlg').length, 1);
  assert.ok(byClass(r.dom.root, 'as-dlg-h')[0]!.textContent.startsWith('Custom price: '));
  input(r.dom.root).value = '123456';
  buttons(r.dom.root, 'Save')[0]!.click();
  await r.settle(2000);
  const rows = await customRows(r.h);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]![2], 123456);
  assert.equal(byClass(r.dom.root, 'as-dlg').length, 0);
  assert.ok(customCells(r.dom.root).length > 0, 'the grid shows the custom state');
  r.app.stop();
});

test('Set custom price… in the details opens the editor for that item', async () => {
  const r = await appRig();
  byClass(r.dom.root, 'as-grid')[0]!.fire('keydown', { key: 'Enter' });
  await r.settle(2000);
  const open = buttons(r.dom.root, 'Set custom price…')[0]!;
  open.click();
  await r.settle(500);
  assert.equal(byClass(r.dom.root, 'as-dlg').length, 1);
  buttons(r.dom.root, 'Cancel')[0]!.click();
  assert.equal(byClass(r.dom.root, 'as-dlg').length, 0);
  assert.equal(await customRows(r.h).then((x) => x.length), 0);
  r.app.stop();
});

test('Custom prices (n) on the Worth tab opens the list', async () => {
  const r = await appRig();
  byClass(r.dom.root, 'as-grid')[0]!.fire('keydown', { key: 'F2' });
  await r.settle(2000);
  input(r.dom.root).value = '9';
  buttons(r.dom.root, 'Save')[0]!.click();
  await r.settle(2000);
  byClass(r.dom.root, 'as-tab')[2]!.click();
  await r.settle(2000);
  const link = byClass(r.dom.root, 'as-link').find((b) => b.textContent.startsWith('Custom prices'))!;
  assert.equal(link.textContent, 'Custom prices (1)');
  link.click();
  await r.settle(500);
  assert.equal(byClass(r.dom.root, 'as-dlg').length, 1);
  assert.equal(byClass(r.dom.root, 'as-dlg-h')[0]!.textContent.startsWith('Custom prices'), true);
  assert.equal(byClass(r.dom.root, 'as-tbl').length >= 1, true);
  r.app.stop();
});

test('the Set column (review): the header carries the basis, the cell is a <time datetime title>', () => {
  const { doc, host } = harness();
  const list = openCustomPriceList(doc, { host, rows: BOARD_ROWS, basis: 'utc', onEdit() {}, onRemove() {} });
  const heads = textsOf(list.root);
  assert.ok(heads.includes('Set (UTC)'), 'header: Set (UTC)');
  const times = (function walk(n: FakeNode, out: FakeNode[] = []): FakeNode[] { if (n.tagName === 'time') out.push(n); for (const c of n.childNodes ?? []) walk(c as FakeNode, out); return out; })(list.root);
  assert.equal(times.length, 3);
  assert.equal(times[0]!.getAttribute('datetime'), '2026-11-02T13:20:00Z');
  assert.equal(times[0]!.getAttribute('title'), '2026-11-02 14:20 local · 2026-11-02 13:20 UTC');
  const local = openCustomPriceList(doc, { host, rows: BOARD_ROWS, onEdit() {}, onRemove() {} });
  assert.ok(textsOf(local.root).includes('Set'), 'local basis: plain Set');
});

test('the Set column (review): a basis change while the list is open moves the header and the rows together', async () => {
  const r = await pricerRig();
  await r.store.write('seed', [customPriceSet(34, 'item', 3000, T0 - 3600_000), customPriceSet(200, 'item', 70_000, T0 - 7200_000)].flatMap((w) => w.statements));
  await r.pricer.openList();
  const heads = (): string[] => byClass(r.dom.root, 'as-tbl')[0]!.childNodes[0]!.childNodes[0]!.childNodes.map((th) => th.textContent);
  assert.ok(heads().includes('Set (UTC)'), heads().join('|'));
  r.clock.time = { ...TIME, basis: 'local' };
  buttons(r.dom.root, 'Remove')[0]!.click();
  await r.flush();
  assert.ok(heads().includes('Set'), `header follows the basis: ${heads().join('|')}`);
  const firstSet = byClass(r.dom.root, 'as-tbl')[0]!.childNodes[1]!.childNodes[0]!.childNodes[3]!.textContent;
  assert.equal(firstSet, fmtTime(T0 - 7200_000, r.clock.time));
});

test('the Set column (review): the ISO instant comes from the shared time helper', () => {
  assert.equal(isoUtc(Date.UTC(2026, 10, 2, 13, 20, 59, 999)), '2026-11-02T13:20:59Z');
});
