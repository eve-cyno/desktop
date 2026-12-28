// The Stockpiles page on the fakes (store with the real engine, characters, clock, bus; the real view and the real queries). The copied text is the shopping list over the
// table order, the CSV has the fixed header, F2 saves a target, Delete asks first (frame 5.4), and: a character the host stops listing is out of Have, the shopping list and
// the CSV at once, and a stockpile that lost all its members says so once and counts every character.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeDb } from './fakes/db.js';
import { FakeCharacters } from './fakes/characters.js';
import { FakeClock } from './fakes/clock.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { openStore, type Store } from '../src/store/store.js';
import { EventBus } from '../src/sync/events.js';
import { createStockpilesPage, type StockpilesPage } from '../src/pages/stockpiles-page.js';
import { stockpileSave, stockpileTargetSet } from '../src/store/queries-stockpile.js';
import type { StockpileDef } from '../src/logic/stockpile.js';
import { decodeTypes } from '../src/logic/typespack.js';
import { decodeUniverse } from '../src/logic/universepack.js';
import type { Packs } from '../src/pages/list-feed.js';
import { typesPackBytes, universePackBytes, T } from './fixtures/packs.js';
import { loadBoard, frameByCaption, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf } from './helpers/boards.js';
import { NOW, JITA } from './fixtures/business.js';
import { S34_ED } from '../src/strings.js';
import { createIconLoader, setIcons, type TypeIconCall } from '../src/view/icons.js';

const A = 9001, B = 9002;
const AMARR = 60008494;
const KIT = 1, HUB = 2;
const def = (o: Partial<StockpileDef>): StockpileDef => ({ id: KIT, name: 'Ratting kit', multiplier: 1, nearPct: 80, places: [{ kind: 'place', id: JITA }], countJobs: false, countSell: false, countBuy: false, ...o });
const packs = (): Packs => {
  const t = typesPackBytes(), u = universePackBytes();
  return { types: decodeTypes(t, 'test'), universe: decodeUniverse(u, 'test'), typesBytes: t, universeBytes: u };
};

let itemId = 7_000_000_000;
function asset(db: FakeDb, owner: number, type: number, qty: number, root: number, flag = 'Hangar'): void {
  db.raw.prepare(`INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag, is_singleton, is_copy,
  parent_item_id, root_id, root_type, depth) VALUES (?, 'char', ?, ?, ?, ?, ?, 'station', ?, 0, 0, NULL, ?, 'other', 0)`).run(owner, owner, ++itemId, type, qty, root, flag, root);
}

async function rig(o: { seed?: boolean } = {}) {
  const clock = new FakeClock(NOW, 'UTC');
  const db = new FakeDb({ now: () => clock.now() });
  const store = await openStore(db);
  const characters = new FakeCharacters([{ id: A, name: 'Aster' }, { id: B, name: 'Corva' }]);
  const dom = makeDom();
  (dom.doc as unknown as { body: FakeNode }).body = dom.root; // copyInGesture puts its textarea in the body
  const bus = new EventBus();
  const said: Array<string | object | null> = [];
  const polite: string[] = [];
  if (o.seed !== false) {
    // "Ratting kit": Jita only, both characters. Tritanium 5,000 (have 4,000 + 500 = 4,500: near), Pyerite 100 (have 100: at), Rifter 2 (have 0: below; one fitted does not count).
    await store.write('t', [
      ...stockpileSave(def({}), [A, B], NOW).statements,
      ...stockpileTargetSet(KIT, T.tritanium, 5000).statements, ...stockpileTargetSet(KIT, T.pyerite, 100).statements, ...stockpileTargetSet(KIT, T.rifter, 2).statements,
      // "Hub minerals": limited to Corva alone
      ...stockpileSave(def({ id: HUB, name: 'Hub minerals', places: [] }), [B], NOW).statements, ...stockpileTargetSet(HUB, T.tritanium, 1000).statements,
    ]);
    asset(db, A, T.tritanium, 4000, JITA);
    asset(db, B, T.tritanium, 500, JITA);
    asset(db, A, T.tritanium, 9999, AMARR); // another place: not counted by "Ratting kit"
    asset(db, A, T.pyerite, 100, JITA);
    asset(db, A, T.rifter, 1, JITA, 'HiSlot0'); // fitted: not Have
  }
  const mk = (extra: Partial<Parameters<typeof createStockpilesPage>[0]> = {}): StockpilesPage => createStockpilesPage({
    store, bus, shell: { main: dom.root, root: dom.root, announcer: { polite: (t: string) => { polite.push(t); } } } as never, doc: dom.doc as never, characters, clock,
    packs: async () => packs(), say: (l) => { said.push(l); }, exportCsv: () => { said.push('export'); }, ...extra,
  });
  return { clock, db, store, characters, dom, bus, said, polite, mk };
}
type Rig = Awaited<ReturnType<typeof rig>>;
const settle = async (r: Pick<Rig, 'clock'>, ms = 1000): Promise<void> => { for (let t = 0; t < ms; t += 100) await r.clock.advance(100); };
const rows = (root: FakeNode): string[][] => byClass(root, 'as-row').filter((x) => !x.getAttribute('class')!.includes('as-head'))
  .map((x) => byClass(x, 'as-cell').map((c) => c.textContent.replace(/\s+/g, ' ').trim()));
const button = (root: FakeNode, text: string): FakeNode => byClass(root, 'as-btn').find((b) => b.textContent.trim() === text)!;
const sline = (l: unknown): string => (typeof l === 'string' ? l : (l as FakeNode).textContent);
const summary = (root: FakeNode): string => byClass(root, 'as-sum')[0]!.textContent.replace(/\s+/g, ' ');

/** Opens the tab and shows "Ratting kit" (the first by name is "Hub minerals"). */
async function open(r: Rig, kit = true): Promise<StockpilesPage> {
  const p = r.mk();
  p.show();
  await settle(r);
  if (kit) { byClass(r.dom.root, 'as-pli').find((b) => b.textContent === 'Ratting kit')!.click(); await settle(r); }
  return p;
}

test('the table: Have counts the stockpile\'s characters at its places, fitted modules left out; Missing highest first; the summary line', async () => {
  const r = await rig();
  const p = await open(r);
  assert.deepEqual(rows(r.dom.root), [
    ['Tritanium', '5,000', '4,500', '500', 'Near target'],
    ['Rifter', '2', '0', '2', 'Below target'],
    ['Pyerite', '100', '100', '0', 'At target'],
  ]);
  assert.equal(summary(r.dom.root), 'Places: Jita IV - Moon 4 - Caldari Navy Assembly PlantCharacters: 2Multiplier: 1Near target from: 80 %Also count: none');
  assert.deepEqual(byClass(r.dom.root, 'as-pli').map((b) => b.textContent), ['Hub minerals', 'Ratting kit'], 'the list is by name');
  p.stop();
});

function jobRow(db: FakeDb, owner: number, product: number, runs: number, bp: number | null): void {
  db.raw.prepare(`INSERT INTO industry_job (owner_char_id, holder_id, job_id, activity_id, status, output_location_id, station_id, runs, product_type_id, blueprint_type_id)
  VALUES (?, ?, ?, 1, 'active', ?, ?, ?, ?, ?)`).run(owner, owner, ++itemId, JITA, JITA, runs, product, bp);
}
test('review G10 M-1: "Items in industry jobs" multiplies the runs by the pack quantity of the job\'s blueprint (OQ2 b); a pack that fails to load counts runs times 1', async () => {
  const r = await rig();
  await r.store.write('t', stockpileSave(def({ countJobs: true }), [A, B], NOW).statements); // blueprint 1001 makes 34 at 100 per run
  jobRow(r.db, A, T.tritanium, 3, 1001);
  const p = await open(r);
  assert.equal(rows(r.dom.root).find((x) => x[0] === 'Tritanium')![2], '4,800', '4,500 held + 3 runs x 100');
  p.stop();
  const r2 = await rig();
  await r2.store.write('t', stockpileSave(def({ countJobs: true }), [A, B], NOW).statements);
  jobRow(r2.db, A, T.tritanium, 3, 1001);
  const p2 = r2.mk({ packs: async () => { throw new Error('pack failed'); } });
  p2.show();
  await settle(r2);
  byClass(r2.dom.root, 'as-pli').find((b) => b.textContent === 'Ratting kit')!.click();
  await settle(r2);
  assert.ok(rows(r2.dom.root).some((x) => x[2] === '4,503'), 'no pack: 4,500 held + 3 runs x 1');
  p2.stop();
});

test('selecting another stockpile shows it: Hub minerals counts Corva only, at every place', async () => {
  const r = await rig();
  const p = await open(r);
  byClass(r.dom.root, 'as-pli').find((b) => b.textContent === 'Hub minerals')!.click();
  await settle(r);
  assert.deepEqual(rows(r.dom.root), [['Tritanium', '1,000', '500', '500', 'Below target']]);
  assert.equal(byClass(r.dom.root, 'as-pli').find((b) => b.getAttribute('aria-current') === 'true')!.textContent, 'Hub minerals');
  p.stop();
});

test('Also count: sell orders add their remaining units (an open personal order at the places; another place and a corporation order do not)', async () => {
  const r = await rig();
  const ins = r.db.raw.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, price, is_buy, volume_remain, volume_total, state, first_seen_at,
  last_seen_at, is_corporation) VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, 'open', 1, 1, ?)`);
  ins.run(A, A, 1, T.tritanium, JITA, 300, 300, 0);
  ins.run(A, A, 2, T.tritanium, AMARR, 70, 70, 0);
  ins.run(A, A, 3, T.tritanium, JITA, 60, 60, 1);
  await r.store.write('t', stockpileSave(def({ countSell: true }), [A, B], NOW).statements);
  const p = await open(r);
  assert.equal(rows(r.dom.root).find((x) => x[0] === 'Tritanium')![2], '4,800');
  assert.match(summary(r.dom.root), /Also count: Items in my sell orders/);
  p.stop();
});

test('Copy shopping list copies the shoppingList text over the table order, inside the click, and the status line reads Shopping list copied: <n> lines.', async () => {
  const r = await rig();
  const p = await open(r);
  const btn = button(r.dom.root, 'Copy shopping list');
  btn.focus();
  btn.click();
  assert.deepEqual(r.dom.doc.copied, ['Tritanium\t500\nRifter\t2']);
  assert.deepEqual(r.said.map(sline), ['Shopping list copied: 2 lines.']);
  assert.equal(r.dom.doc.activeElement, btn, 'the focus is back on the button');
  r.dom.doc.copyWorks = false;
  btn.click();
  assert.equal(sline(r.said.at(-1)), 'Could not copy. Export the rows as CSV.');
  p.stop();
});

test('nothing missing: Copy shopping list is disabled with the title Nothing is missing. and copies nothing', async () => {
  const r = await rig();
  await r.store.write('t', stockpileTargetSet(KIT, T.tritanium, 100).statements.concat(stockpileTargetSet(KIT, T.rifter, 0).statements));
  const p = await open(r);
  const btn = button(r.dom.root, 'Copy shopping list');
  assert.equal(btn.getAttribute('aria-disabled'), 'true');
  assert.equal(btn.getAttribute('title'), 'Nothing is missing.');
  btn.click();
  assert.deepEqual(r.dom.doc.copied, []);
  p.stop();
});

test('the CSV: item,type_id,target,have,missing,state in the table order; the in-pane Export CSV asks the host for the same export', async () => {
  const r = await rig();
  const p = await open(r);
  const ev = p.exportView()!;
  assert.equal(ev.canView, true);
  const src = ev.source(false);
  assert.equal(src.tab, 'stockpiles');
  assert.equal(src.header.join(','), 'item,type_id,target,have,missing,state');
  const out: Array<readonly unknown[]> = [];
  for await (const w of src.windows()) out.push(...w);
  assert.deepEqual(out, [['Tritanium', T.tritanium, 5000, 4500, 500, 'near'], ['Rifter', T.rifter, 2, 0, 2, 'below'], ['Pyerite', T.pyerite, 100, 100, 0, 'at']]);
  button(r.dom.root, 'Export CSV').click();
  assert.deepEqual(r.said, ['export']);
  p.stop();
});

test('F2 on a target, Enter: stockpile_item.target is written and the row re-counts; Esc writes nothing; a bad number keeps the cell and shows the message', async () => {
  const r = await rig();
  const p = await open(r);
  const grid = byClass(r.dom.root, 'as-grid')[0]!;
  const cell = (name: string): FakeNode => byClass(byClass(r.dom.root, 'as-row').find((x) => x.textContent.startsWith(name))!, 'as-cell')[1]!;
  cell('Rifter').click();
  grid.fire('keydown', { key: 'F2', target: cell('Rifter') } as never);
  let input = byClass(r.dom.root, 'as-cedit')[0]!;
  input.value = '-2';
  input.fire('input');
  input.fire('keydown', { key: 'Enter' } as never);
  assert.equal(byClass(r.dom.root, 'as-cedit').length, 1, 'still open');
  const bad = r.said.at(-1) as FakeNode;
  assert.equal(bad.textContent, 'Enter a target of 0 or more.');
  assert.equal(bad.getAttribute('data-tone'), 'bad');
  input.value = '1';
  input.fire('input');
  assert.equal(r.said.at(-1), null, 'the message goes when the user types');
  input.fire('keydown', { key: 'Enter' } as never);
  await settle(r);
  assert.deepEqual(rows(r.dom.root).find((x) => x[0] === 'Rifter'), ['Rifter', '1', '0', '1', 'Below target']);
  assert.equal(Number((await r.store.all({ name: 't', sql: 'SELECT target FROM stockpile_item WHERE stockpile_id = 1 AND type_id = ?1', params: [T.rifter] })).rows[0]![0]), 1);
  // Esc
  cell('Pyerite').click();
  grid.fire('keydown', { key: 'F2', target: cell('Pyerite') } as never);
  input = byClass(r.dom.root, 'as-cedit')[0]!;
  input.value = '5';
  input.fire('input');
  input.fire('keydown', { key: 'Escape' } as never);
  await settle(r);
  assert.equal(Number((await r.store.all({ name: 't', sql: 'SELECT target FROM stockpile_item WHERE stockpile_id = 1 AND type_id = ?1', params: [T.pyerite] })).rows[0]![0]), 100);
  p.stop();
});

test('5.4 Delete stockpile: the alertdialog opens with the focus on Cancel and the frame\'s shape; Cancel keeps the stockpile; Delete removes it, its items, refs and count', async () => {
  const r = await rig();
  const p = await open(r, false);
  const del = button(r.dom.root, 'Delete stockpile');
  del.focus();
  del.click();
  const scrim = byClass(r.dom.root, 'as-scrim')[0]!;
  const dlg = byClass(scrim, 'as-dlg')[0]!;
  assert.equal(dlg.getAttribute('role'), 'alertdialog');
  assert.equal(dlg.getAttribute('aria-modal'), 'true');
  assert.equal(p.isDialogOpen(), true);
  const cancel = byClass(scrim, 'as-btn').find((b) => b.textContent === 'Cancel')!;
  assert.equal(r.dom.doc.activeElement, cancel, 'the focus starts on Cancel');
  assert.equal(byClass(scrim, 'as-empty-t')[0]!.textContent, 'Delete the stockpile "Hub minerals"?', 'the first stockpile by name is shown');
  // the frame: classes, nesting and texts (the frame names the dialog by its title, the view by aria-label)
  const want = findAll(frameByCaption(loadBoard('business'), '5.4 · S34').root, 'as-scrim')[0]!;
  const drop = (s: ReturnType<typeof shapeOfBoard>): ReturnType<typeof shapeOfBoard> => ({ ...s, attrs: s.attrs.filter((a) => !a.startsWith('aria-label')), kids: s.kids.map(drop) });
  assert.deepEqual(diffShapes(drop(shapeOfBoard(want, { ids: false })), drop(shapeOfFake(scrim, { ids: false }))), []);
  assert.deepEqual(textsOf(scrim).slice(1), textsOf(want).slice(1), 'Cancel and Delete');
  cancel.click();
  assert.equal(byClass(r.dom.root, 'as-scrim').length, 0);
  assert.equal(p.isDialogOpen(), false);
  assert.equal(byClass(r.dom.root, 'as-pli').length, 2, 'Cancel keeps both');
  const left = (sql: string): number => Number((r.db.raw.prepare(sql).get() as { n: number }).n);
  const intact = (): void => {
    assert.equal(left('SELECT COUNT(*) n FROM stockpile'), 2);
    assert.equal(left('SELECT COUNT(*) n FROM stockpile_item WHERE stockpile_id = 2'), 1);
    assert.equal(left("SELECT COUNT(*) n FROM owner_ref WHERE ref = 'stockpile:2'"), 1);
    assert.equal(left("SELECT COUNT(*) n FROM ui_state WHERE key = 'stockpile-n:2'"), 1);
  };
  await settle(r);
  intact(); // no delete without a yes, not even after the writes had time to run
  // Esc closes it too
  del.click();
  await settle(r);
  intact(); // the question is open: still nothing deleted
  byClass(r.dom.root, 'as-scrim')[0]!.fire('keydown', { key: 'Escape' } as never);
  assert.equal(byClass(r.dom.root, 'as-scrim').length, 0);
  await settle(r);
  intact();
  assert.deepEqual(byClass(r.dom.root, 'as-pli').map((b) => b.textContent), ['Hub minerals', 'Ratting kit']);
  // Delete
  button(r.dom.root, 'Delete stockpile').click();
  byClass(r.dom.root, 'as-scrim')[0]!.childNodes[0]!.childNodes[1]!.childNodes[1]!.click();
  await settle(r);
  assert.equal(left('SELECT COUNT(*) n FROM stockpile'), 1);
  assert.equal(left('SELECT COUNT(*) n FROM stockpile_item WHERE stockpile_id = 2'), 0);
  assert.equal(left("SELECT COUNT(*) n FROM owner_ref WHERE ref = 'stockpile:2'"), 0);
  assert.equal(left("SELECT COUNT(*) n FROM ui_state WHERE key = 'stockpile-n:2'"), 0);
  assert.deepEqual(byClass(r.dom.root, 'as-pli').map((b) => b.textContent), ['Ratting kit']);
  p.stop();
});

test('5.5 no stockpiles: the empty text; + New stockpile, + Add item and Edit stockpile call the T7.4 hooks with the shown stockpile', async () => {
  const r = await rig({ seed: false });
  const calls: string[] = [];
  const p = r.mk({ hooks: { onNew: () => calls.push('new'), onEdit: (id) => calls.push(`edit ${id}`), onAddItem: (id) => calls.push(`add ${id}`) } });
  p.show();
  await settle(r);
  assert.equal(byClass(r.dom.root, 'as-empty')[0]!.textContent, 'No stockpiles yet. A stockpile says how many of each item you want in a place.');
  button(r.dom.root, '+ New stockpile').click();
  await r.store.write('t', stockpileSave(def({}), null, NOW).statements);
  p.refresh();
  await settle(r);
  button(r.dom.root, '+ Add item').click();
  button(r.dom.root, 'Edit stockpile').click();
  assert.deepEqual(calls, ['new', 'add 1', 'edit 1']);
  assert.equal(byClass(r.dom.root, 'as-empty')[0]!.textContent, 'This stockpile has no items yet.');
  p.stop();
});

test('a run-end of assets, orders or jobs reads again; another kind does not', async () => {
  const r = await rig();
  const p = await open(r);
  asset(r.db, A, T.rifter, 5, JITA);
  const ev = (kind: string) => ({ type: 'run-end', result: 'ok', job: { ownerCharId: A, kind, subjectId: A } }) as never;
  r.bus.emit(ev('names'));
  await settle(r);
  assert.equal(rows(r.dom.root).find((x) => x[0] === 'Rifter')![2], '0');
  r.bus.emit(ev('assets'));
  await settle(r);
  assert.equal(rows(r.dom.root).find((x) => x[0] === 'Rifter')![2], '5');
  p.stop();
});

// ---- removed characters ------------------------------------------------------------------------------------------------------------------------------
test('RF5c: a character the host stops listing is out of Have, the shopping list and the CSV at once; the summary counts the removed one', async () => {
  const r = await rig();
  const p = await open(r);
  assert.equal(rows(r.dom.root).find((x) => x[0] === 'Tritanium')![2], '4,500');
  r.characters.set([{ id: A, name: 'Aster' }]); // the guard hid Corva; her rows are still in the store
  p.refresh();
  assert.equal(p.exportView(), null, 'no export until the read after the hide is drawn');
  await settle(r);
  assert.equal(rows(r.dom.root).find((x) => x[0] === 'Tritanium')![2], '4,000', 'Corva\'s 500 are gone from Have');
  assert.equal(summary(r.dom.root).includes('Characters: 1 (1 removed)'), true, summary(r.dom.root));
  button(r.dom.root, 'Copy shopping list').click();
  assert.deepEqual(r.dom.doc.copied, ['Tritanium\t1000\nRifter\t2']);
  const out: Array<readonly unknown[]> = [];
  for await (const w of p.exportView()!.source(false).windows()) out.push(...w);
  assert.equal(out.find((x) => x[0] === 'Tritanium')![3], 4000);
  p.stop();
});

test('RF5c: a stockpile that lost all its members says so once and counts every character; nothing is written (the removal guard owns the cleanup)', async () => {
  const r = await rig();
  const p = await open(r, false);
  r.characters.set([{ id: A, name: 'Aster' }]); // Hub minerals was limited to Corva alone
  p.refresh();
  await settle(r);
  const lines = r.said.filter((l) => typeof l !== 'string' && l !== null).map((l) => (l as FakeNode).textContent);
  assert.deepEqual(lines, ['The stockpile "Hub minerals" has no characters left. It now counts all characters.']);
  const node = r.said.find((l) => typeof l !== 'string' && l !== null) as FakeNode;
  assert.equal(node.getAttribute('data-tone'), 'warn');
  assert.equal(node.getAttribute('class'), 'as-sline');
  // the line is not said again in this session, and the saved choice (Corva, count 1) is untouched
  p.refresh();
  await settle(r);
  assert.equal(r.said.filter((l) => typeof l !== 'string' && l !== null).length, 1, 'once');
  const n = (sql: string): number => Number((r.db.raw.prepare(sql).get() as { n: number }).n);
  assert.equal(n("SELECT COUNT(*) n FROM owner_ref WHERE ref = 'stockpile:2'"), 1);
  assert.equal(n("SELECT COUNT(*) n FROM ui_state WHERE key = 'stockpile-n:2'"), 1);
  byClass(r.dom.root, 'as-pli').find((b) => b.textContent === 'Hub minerals')!.click();
  await settle(r);
  assert.deepEqual(rows(r.dom.root), [['Tritanium', '1,000', '13,999', '0', 'At target']], 'Aster\'s 4,000 + 9,999, at every place');
  p.stop();
});

test('M1: a transient short characters list does not rewrite the stockpile: the full list brings its members back', async () => {
  const r = await rig();
  const p = await open(r, false);
  r.characters.set([{ id: A, name: 'Aster' }]); // one short read: Corva is missing
  p.refresh();
  await settle(r);
  assert.equal(r.said.filter((l) => typeof l !== 'string' && l !== null).length, 1, 'the line is shown');
  r.characters.set([{ id: A, name: 'Aster' }, { id: B, name: 'Corva' }]);
  p.refresh();
  await settle(r);
  byClass(r.dom.root, 'as-pli').find((b) => b.textContent === 'Hub minerals')!.click();
  await settle(r);
  assert.deepEqual(rows(r.dom.root), [['Tritanium', '1,000', '500', '500', 'Below target']], 'Corva only again');
  assert.match(summary(r.dom.root), /Characters: 1/);
  assert.equal(Number((r.db.raw.prepare("SELECT COUNT(*) n FROM owner_ref WHERE ref = 'stockpile:2'").get() as { n: number }).n), 1);
  p.stop();
});

test('RF5c: the line is not said while the host lists no character at all (a transient empty list changes nothing)', async () => {
  const r = await rig();
  const p = await open(r);
  r.characters.set([]);
  p.refresh();
  await settle(r);
  assert.equal(r.said.filter((l) => typeof l !== 'string' && l !== null).length, 0);
  assert.equal(Number((r.db.raw.prepare("SELECT COUNT(*) n FROM owner_ref WHERE ref = 'stockpile:2'").get() as { n: number }).n), 1, 'the list is kept');
  p.stop();
});

test('hide: the lost-characters line leaves the status line and the delete question closes', async () => {
  const r = await rig();
  const p = await open(r);
  r.characters.set([{ id: A, name: 'Aster' }]);
  p.refresh();
  await settle(r);
  button(r.dom.root, 'Delete stockpile').click();
  assert.equal(p.isDialogOpen(), true);
  p.hide();
  assert.equal(p.isDialogOpen(), false);
  assert.equal(r.said.at(-1), null);
  p.stop();
});

test('L5: leaving the tab clears the status line only while the lost-characters line is still the one shown', async () => {
  const r = await rig();
  const p = await open(r);
  r.characters.set([{ id: A, name: 'Aster' }]);
  p.refresh();
  await settle(r);
  // another line took the place (the shopping list copy)
  button(r.dom.root, 'Copy shopping list').click();
  const before = r.said.length;
  assert.match(sline(r.said.at(-1)), /^Shopping list copied/);
  p.hide();
  assert.equal(r.said.length, before, 'the copied line is left to its own timeout');
  p.stop();
});

test('L6: the in-pane Export CSV is disabled (aria-disabled, no click effect) while an export runs and when the stockpile has no lines', async () => {
  const r = await rig();
  const p = await open(r);
  const exp = button(r.dom.root, 'Export CSV');
  assert.equal(exp.getAttribute('aria-disabled'), null);
  exp.click();
  assert.equal(r.said.filter((l) => l === 'export').length, 1);
  p.setExporting(true);
  assert.equal(exp.getAttribute('aria-disabled'), 'true');
  exp.click();
  assert.equal(r.said.filter((l) => l === 'export').length, 1, 'no second export while one runs');
  p.setExporting(false);
  assert.equal(exp.getAttribute('aria-disabled'), null);
  // a stockpile with no items
  await r.store.write('t', stockpileSave(def({ id: 3, name: 'Empty' }), [A], NOW).statements);
  p.refresh();
  await settle(r);
  byClass(r.dom.root, 'as-pli').find((b) => b.textContent === 'Empty')!.click();
  await settle(r);
  const exp2 = button(r.dom.root, 'Export CSV');
  assert.equal(exp2.getAttribute('aria-disabled'), 'true');
  exp2.click();
  assert.equal(r.said.filter((l) => l === 'export').length, 1, 'no lines: nothing to export');
  p.stop();
});

test('owner-eye 10: a result line the page said (Shopping list copied) is cleared when the tab is left; leaving without one says nothing', async () => {
  const r = await rig();
  const p = await open(r);
  button(r.dom.root, 'Copy shopping list').click();
  assert.deepEqual(r.said.map(sline), ['Shopping list copied: 2 lines.']);
  p.hide();
  assert.equal(r.said.length, 2);
  assert.equal(r.said.at(-1), null, 'the line leaves with the tab');
  p.show(); await settle(r);
  p.hide();
  assert.equal(r.said.length, 2, 'no line to clear: no call');
  p.stop();
});

// The editor and the add-item dialog open once, however fast the clicks come.
test('M-3: a double click on + New stockpile, and + New stockpile then + Add item, open one modal; isDialogOpen is true while one is being opened', async () => {
  const r = await rig();
  const p = await open(r);
  const scrims = (): number => byClass(r.dom.root, 'as-scrim').length;
  button(r.dom.root, '+ New stockpile').click();
  button(r.dom.root, '+ New stockpile').click();
  assert.equal(p.isDialogOpen(), true, 'a dialog is on its way: the shell gate holds at once');
  await settle(r, 1000);
  assert.equal(scrims(), 1, 'one editor');
  button(r.dom.root, 'Cancel').click();
  assert.equal(scrims(), 0);
  assert.equal(p.isDialogOpen(), false);
  button(r.dom.root, '+ New stockpile').click();
  button(r.dom.root, '+ Add item').click();
  await settle(r, 1000);
  assert.equal(scrims(), 1, 'one modal, not two');
  assert.equal(p.closeDialog(), true, 'closeDialog closes it');
  assert.equal(scrims(), 0);
  assert.equal(p.closeDialog(), false);
  p.stop();
});

// Copy shopping list follows the same freshness rule as Ctrl+C and Export do.
test('L-1: Copy shopping list copies nothing between a refresh (guard hide) and the redraw', async () => {
  const r = await rig();
  const p = await open(r);
  p.refresh(); // fresh = false until the next read is drawn
  button(r.dom.root, 'Copy shopping list').click();
  assert.deepEqual(r.dom.doc.copied, [], 'the lines on screen may hold a character the host no longer lists');
  assert.equal(r.said.length, 0);
  await settle(r);
  button(r.dom.root, 'Copy shopping list').click();
  assert.equal(r.dom.doc.copied.length, 1, 'after the redraw it copies again');
  p.stop();
});

// Deleting the last stockpile moves the focus to + New stockpile (the pane that had it is gone).
test('M-7: Delete on the only stockpile leaves the focus on + New stockpile', async () => {
  const r = await rig();
  r.db.raw.prepare('DELETE FROM stockpile WHERE id <> 1').run();
  const p = await open(r, false);
  const del = button(r.dom.root, 'Delete stockpile');
  del.focus();
  del.click();
  byClass(r.dom.root, 'as-scrim')[0]!.childNodes.length; // the dialog
  button(r.dom.root, 'Delete').click();
  await settle(r, 1500);
  assert.equal(byClass(r.dom.root, 'as-pli').length, 0, 'no stockpile left');
  assert.equal(r.dom.doc.activeElement, button(r.dom.root, '+ New stockpile'));
  p.stop();
});

// The flag also guards the add-item dialog and the delete question, not only the editor.
test('FL-2 M-3: two quick + Add item clicks open one add dialog', async () => {
  const r = await rig();
  const p = await open(r);
  const scrims = (): number => byClass(r.dom.root, 'as-scrim').length;
  button(r.dom.root, '+ Add item').click();
  button(r.dom.root, '+ Add item').click();
  await settle(r, 1000);
  assert.equal(scrims(), 1, 'one add dialog');
  assert.equal(p.closeDialog(), true);
  assert.equal(scrims(), 0, 'nothing is left under it');
  p.stop();
});

test('FL-2 M-3: + New stockpile then Delete stockpile inside the read window open one modal', async () => {
  const r = await rig();
  const p = await open(r);
  const scrims = (): number => byClass(r.dom.root, 'as-scrim').length;
  button(r.dom.root, '+ New stockpile').click();
  button(r.dom.root, 'Delete stockpile').click();
  await settle(r, 1000);
  assert.equal(scrims(), 1, 'the editor only, no delete question under or over it');
  assert.equal(p.closeDialog(), true);
  assert.equal(scrims(), 0);
  p.stop();
});

// The opening flag holds the shell gate only while a read is pending; a read that fails or never settles must not hold it for good.
async function openWithListMode(r: Rig): Promise<{ p: StockpilesPage; mode: { v: 'ok' | 'hang' | 'fail' } }> {
  const mode = { v: 'ok' as 'ok' | 'hang' | 'fail' };
  const ch = Object.create(r.characters) as typeof r.characters;
  ch.list = () => (mode.v === 'hang' ? new Promise<never>(() => undefined) : mode.v === 'fail' ? Promise.reject(new Error('host down')) : r.characters.list());
  const p = r.mk({ characters: ch });
  p.show();
  await settle(r);
  return { p, mode };
}

test('FL-7: a characters read that fails frees the gate (finally) and no dialog shows', async () => {
  const r = await rig();
  const { p, mode } = await openWithListMode(r);
  mode.v = 'fail';
  button(r.dom.root, '+ New stockpile').click();
  assert.equal(p.isDialogOpen(), true, 'while the read is pending');
  await settle(r, 500);
  assert.equal(p.isDialogOpen(), false, 'the read failed: the gate is free');
  assert.equal(byClass(r.dom.root, 'as-scrim').length, 0);
  mode.v = 'ok';
  button(r.dom.root, '+ New stockpile').click();
  await settle(r, 500);
  assert.equal(byClass(r.dom.root, 'as-scrim').length, 1, 'the next try opens the editor');
  p.stop();
});

test('FL-7: a characters read that never settles: Esc (closeDialog) frees the gate, a later try opens, and the stale read opens nothing', async () => {
  const r = await rig();
  const { p, mode } = await openWithListMode(r);
  mode.v = 'hang';
  button(r.dom.root, '+ New stockpile').click();
  await settle(r, 5000);
  assert.equal(p.isDialogOpen(), true, 'still waiting');
  assert.equal(p.closeDialog(), true, 'Esc drops the pending open');
  assert.equal(p.isDialogOpen(), false, 'the gate is free');
  mode.v = 'ok';
  button(r.dom.root, '+ New stockpile').click();
  await settle(r, 500);
  assert.equal(byClass(r.dom.root, 'as-scrim').length, 1, 'the next try opens the editor');
  p.stop();
});

test('FL-7: hide() while the reads are pending: the editor does not open afterwards over another tab, and the gate is free', async () => {
  const r = await rig();
  const p = r.mk();
  p.show();
  await settle(r);
  button(r.dom.root, '+ New stockpile').click();
  p.hide(); // the reads are still pending
  assert.equal(p.isDialogOpen(), false, 'the gate is free at once');
  await settle(r, 1000);
  assert.equal(byClass(r.dom.root, 'as-scrim').length, 0, 'nothing opened after the tab left');
  p.stop();
});

// A read that never settles holds the gate until the user presses Esc. After a bounded wait (OPEN_MS, 10 s) the opening is dropped by itself and the
// page says its own line, S34_ED.openFailed, for both dialogs.
test('FL-7 timeout: an editor whose reads never settle gives up after 10 s, frees the gate, says the openFailed text, and the stale read opens nothing later', async () => {
  const r = await rig();
  const { p, mode } = await openWithListMode(r);
  mode.v = 'hang';
  r.said.length = 0;
  button(r.dom.root, '+ New stockpile').click();
  await settle(r, 9_000);
  assert.equal(p.isDialogOpen(), true, 'still waiting at 9 s');
  assert.deepEqual(r.said, []);
  await settle(r, 1_200);
  assert.equal(p.isDialogOpen(), false, 'the gate is free after 10 s');
  assert.deepEqual(r.said, [S34_ED.openFailed]);
  assert.equal(S34_ED.openFailed, 'The stockpile editor could not be opened. Try again.');
  assert.notEqual(S34_ED.openFailed, S34_ED.saveFailed);
  mode.v = 'ok';
  button(r.dom.root, '+ New stockpile').click();
  await settle(r, 500);
  assert.equal(byClass(r.dom.root, 'as-scrim').length, 1, 'the next try opens the editor');
  p.stop();
});
test('FL-7 timeout (r2 MS3): a read that settles AFTER the give-up (12 s) opens nothing', async () => {
  const r = await rig();
  const late: { go: () => void } = { go: () => undefined };
  const mode = { late: false };
  const ch = Object.create(r.characters) as typeof r.characters;
  ch.list = () => (mode.late ? new Promise((res) => { late.go = () => res(r.characters.list()); }) as ReturnType<typeof r.characters.list> : r.characters.list());
  const p = r.mk({ characters: ch });
  p.show(); await settle(r);
  mode.late = true;
  button(r.dom.root, '+ New stockpile').click();
  await settle(r, 10_500);
  assert.equal(p.isDialogOpen(), false, 'gave up');
  mode.late = false;
  late.go();
  await settle(r, 2_000);
  assert.equal(byClass(r.dom.root, 'as-scrim').length, 0, 'the late read opened nothing');
  assert.equal(p.isDialogOpen(), false);
  p.stop();
});
test('FL-7 timeout: an add-item dialog whose reads never settle gives up after 10 s with the openFailed text; a read that settles in time says nothing', async () => {
  const r = await rig();
  const mode = { hang: false };
  const p = r.mk({ packs: () => (mode.hang ? new Promise<never>(() => undefined) : Promise.resolve(packs())) });
  p.show();
  await settle(r);
  byClass(r.dom.root, 'as-pli').find((b) => b.textContent === 'Ratting kit')!.click(); await settle(r);
  mode.hang = true;
  r.said.length = 0;
  button(r.dom.root, '+ Add item').click();
  await settle(r, 9_000);
  assert.equal(p.isDialogOpen(), true);
  await settle(r, 1_200);
  assert.equal(p.isDialogOpen(), false);
  assert.deepEqual(r.said, [S34_ED.openFailed]);
  mode.hang = false;
  r.said.length = 0;
  button(r.dom.root, '+ Add item').click();
  await settle(r, 12_000);
  assert.equal(byClass(r.dom.root, 'as-scrim').length, 1, 'the dialog opened');
  assert.deepEqual(r.said, [], 'the timer of the finished opening did not fire');
  p.stop();
});

test('N-3 (r2 MS6): a stockpile saved from the editor is kept open (stockpiles:open holds its id)', async () => {
  const r = await rig();
  const p = r.mk();
  p.show(); await settle(r);
  button(r.dom.root, '+ New stockpile').click();
  await settle(r, 500);
  const scrim = byClass(r.dom.root, 'as-scrim')[0]!;
  const name = byClass(scrim, 'as-input')[0]!;
  name.value = 'Fresh kit'; name.fire('input');
  byClass(scrim, 'as-btn').find((b) => b.textContent.trim() === 'Save')!.click();
  await settle(r, 1000);
  const x = await r.store.all({ name: 't', sql: "SELECT id FROM stockpile WHERE name = 'Fresh kit'", params: [] });
  assert.equal(x.rows.length, 1, 'saved');
  const k = await r.store.all({ name: 't', sql: "SELECT value FROM ui_state WHERE key = 'stockpiles:open'", params: [] });
  assert.equal(String(k.rows[0]?.[0]), String(x.rows[0]![0]), 'its id is kept');
  p.stop();
});

// `ui_state` key `stockpiles:open`: the Stockpiles tab restores which stockpile was open. The value is the local stockpile id only.
const openKey = async (r: Rig): Promise<string | null> => {
  const x = await r.store.all({ name: 't', sql: "SELECT value FROM ui_state WHERE key = 'stockpiles:open'", params: [] });
  return x.rows.length === 0 ? null : String(x.rows[0]![0]);
};
const current = (r: Rig): string | null => byClass(r.dom.root, 'as-pli').find((b) => b.getAttribute('aria-current') === 'true')?.textContent ?? null;
test('N-3: the selected stockpile is kept in ui_state stockpiles:open (its id) and the next page shows it again; a missing id falls back to the first', async () => {
  const r = await rig();
  const p = r.mk();
  p.show(); await settle(r);
  assert.equal(current(r), 'Hub minerals', 'nothing stored: the first by name');
  assert.equal(await openKey(r), null, 'the default is not written');
  byClass(r.dom.root, 'as-pli').find((b) => b.textContent === 'Ratting kit')!.click(); await settle(r);
  assert.equal(await openKey(r), String(KIT), 'only the id');
  p.stop();
  const dom2 = makeDom();
  (dom2.doc as unknown as { body: FakeNode }).body = dom2.root;
  const q = createStockpilesPage({
    store: r.store, bus: new EventBus(), shell: { main: dom2.root, root: dom2.root, announcer: { polite: () => undefined } } as never, doc: dom2.doc as never, characters: r.characters, clock: r.clock,
    packs: async () => packs(), say: () => undefined, exportCsv: () => undefined,
  });
  q.show(); await settle(r);
  assert.equal(byClass(dom2.root, 'as-pli').find((b) => b.getAttribute('aria-current') === 'true')?.textContent, 'Ratting kit', 'restored');
  q.stop();
  await r.store.write('t', [{ sql: "INSERT OR REPLACE INTO ui_state (key, value) VALUES ('stockpiles:open', '999')", params: [] }]);
  const dom3 = makeDom();
  (dom3.doc as unknown as { body: FakeNode }).body = dom3.root;
  const p3 = createStockpilesPage({
    store: r.store, bus: new EventBus(), shell: { main: dom3.root, root: dom3.root, announcer: { polite: () => undefined } } as never, doc: dom3.doc as never, characters: r.characters, clock: r.clock,
    packs: async () => packs(), say: () => undefined, exportCsv: () => undefined,
  });
  p3.show(); await settle(r);
  assert.equal(byClass(dom3.root, 'as-pli').find((b) => b.getAttribute('aria-current') === 'true')?.textContent, 'Hub minerals', 'a stockpile that is gone: the first');
  p3.stop();
});

test('a blueprint in a stockpile asks the bp picture, a mineral the plain icon (the image server has no icon for a blueprint)', async () => {
  const r = await rig();
  await r.store.write('t', stockpileTargetSet(KIT, T.drakeBpc, 3).statements);
  const asked: string[] = [];
  const port: TypeIconCall = async (p) => { asked.push(`${p.typeId}:${p.variant}`); return null; };
  const loader = createIconLoader(port, { settleMs: 1, size: () => 32 });
  setIcons(loader);
  try {
    const p = await open(r);
    await new Promise<void>((x) => setTimeout(x, 40));
    assert.ok(asked.includes(`${T.drakeBpc}:bp`), asked.join());
    assert.ok(asked.includes(`${T.tritanium}:icon`), asked.join());
    assert.ok(!asked.includes(`${T.drakeBpc}:icon`), asked.join());
    p.stop();
  } finally { setIcons(null); loader.dispose(); }
});
