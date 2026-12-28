import { test } from 'node:test';
import assert from 'node:assert/strict';
import { characterA } from './fixtures/assets.js';
import { HOLDER, OWNER, assetRows, openFresh, seedSync, stage, stageRows, swap, type DbRow } from './store-util.js';
import type { FakeDb } from './fakes/db.js';

// The WITH RECURSIVE tree of the swap on the hand fixture of character A.
const JITA = 60003760;
const STRUCTURE = 1020000000001;

async function swapped(): Promise<{ db: FakeDb; by: (id: number) => DbRow }> {
  const { db, store } = await openFresh();
  seedSync(db);
  await stage(store, stageRows(characterA()));
  await swap(store);
  const rows = assetRows(db, OWNER, HOLDER);
  return { db, by: (id) => { const r = rows.find((x) => x.item_id === id); assert.ok(r, `row ${id}`); return r; } };
}
const tree = (r: DbRow) => ({ parent: r.parent_item_id, root: r.root_id, type: r.root_type, depth: r.depth });

test('NPC station hangar rows are roots: root_type station, depth 0, no parent', async () => {
  const { by } = await swapped();
  for (const id of [1, 2, 3, 1001, 1002, 1003, 1030, 1031, 1032]) assert.deepEqual(tree(by(id)), { parent: null, root: JITA, type: 'station', depth: 0 }, String(id));
});

test('contents of a ship: parent is the ship, root is the station, depth 1', async () => {
  const { by } = await swapped();
  assert.deepEqual(tree(by(1011)), { parent: 1001, root: JITA, type: 'station', depth: 1 });
  assert.deepEqual(tree(by(1012)), { parent: 1001, root: JITA, type: 'station', depth: 1 });
  assert.deepEqual(tree(by(1021)), { parent: 1002, root: JITA, type: 'station', depth: 1 });
});

test('the depth-3 container chain: parents, one root, depths 0..3', async () => {
  const { by } = await swapped();
  assert.deepEqual(tree(by(1003)), { parent: null, root: JITA, type: 'station', depth: 0 });
  assert.deepEqual(tree(by(1004)), { parent: 1003, root: JITA, type: 'station', depth: 1 });
  assert.deepEqual(tree(by(1005)), { parent: 1004, root: JITA, type: 'station', depth: 2 });
  assert.deepEqual(tree(by(1006)), { parent: 1005, root: JITA, type: 'station', depth: 3 });
});

test('an item in space is a root_type solar_system', async () => {
  const { by } = await swapped();
  assert.deepEqual(tree(by(1050)), { parent: null, root: 30000142, type: 'solar_system', depth: 0 });
});

test('items whose container is not in the list (a structure) are roots of root_type item, root_id the structure', async () => {
  const { by } = await swapped();
  for (const id of [1040, 1041]) assert.deepEqual(tree(by(id)), { parent: null, root: STRUCTURE, type: 'item', depth: 0 }, String(id));
});

test('a two-row cycle is unreachable: both rows become unknown roots with depth 0 and no parent', async () => {
  const { by } = await swapped();
  assert.deepEqual(tree(by(1100)), { parent: null, root: 1101, type: 'unknown', depth: 0 });
  assert.deepEqual(tree(by(1101)), { parent: null, root: 1100, type: 'unknown', depth: 0 });
});

test('the 18-deep chain: depths 0..16 follow the tree, the two rows past the limit are unknown roots', async () => {
  const { by } = await swapped();
  assert.deepEqual(tree(by(1200)), { parent: null, root: JITA, type: 'station', depth: 0 });
  for (let d = 1; d <= 16; d++) assert.deepEqual(tree(by(1200 + d)), { parent: 1199 + d, root: JITA, type: 'station', depth: d }, `depth ${d}`);
  assert.deepEqual(tree(by(1217)), { parent: null, root: 1216, type: 'unknown', depth: 0 });
  assert.deepEqual(tree(by(1218)), { parent: null, root: 1217, type: 'unknown', depth: 0 });
});

test('every staged row lands in asset exactly once, and the query finishes on the cyclic fixture', async () => {
  const { db } = await swapped();
  const rows = assetRows(db, OWNER, HOLDER);
  const ids = characterA().map((r) => r.item_id);
  assert.equal(rows.length, ids.length);
  assert.equal(new Set(rows.map((r) => r.item_id)).size, ids.length);
});

test('totals by root_type over the fixture: station / solar_system / item / unknown', async () => {
  const { db } = await swapped();
  const n = (t: string) => assetRows(db, OWNER, HOLDER).filter((r) => r.root_type === t).length;
  const rowsA = characterA();
  const unknown = 4; // 1100, 1101, 1217, 1218
  assert.equal(n('unknown'), unknown);
  assert.equal(n('item'), 2);
  assert.equal(n('solar_system'), 1);
  assert.equal(n('station'), rowsA.length - unknown - 2 - 1);
});

test('rows of other holders are not walked: a child whose parent sits in another holder is a root here', async () => {
  const { db, store } = await openFresh();
  seedSync(db);
  const rows = stageRows(characterA()).filter((r) => r.item_id === 1011); // cargo of ship 1001, which is not staged for this holder
  await stage(store, rows);
  await swap(store);
  assert.deepEqual(tree(assetRows(db, OWNER, HOLDER)[0]!), { parent: null, root: 1001, type: 'item', depth: 0 });
});
