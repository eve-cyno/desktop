// The stockpile store and the Have queries. The privacy check for stockpiles, haveQuery against a direct sum, the order and job counts,
// the host's owner delete, and the delete of one stockpile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeDb } from './fakes/db.js';
import { openStore, type Store } from '../src/store/store.js';
import { FITTED_FLAG, type StockpileDef } from '../src/logic/stockpile.js';
import {
  buyQtyQuery, defOfRow, haveQuery, jobQtyQuery, sellQtyQuery, stockpileCountKey, stockpileCountsQuery, stockpileDelete, stockpileItemRemove,
  stockpileItemsQuery, stockpileMembersQuery, stockpileRef, stockpileSave, stockpilesQuery, stockpileTargetSet,
} from '../src/store/queries-stockpile.js';
import { scanCells } from './helpers/removal-world.js';

const C1 = 90001234, C2 = 90005678, C3 = 90009999;
const TRIT = 34, PYER = 35, ISO = 37;
const STATION = 60003760, SYSTEM = 30000142, OTHER = 60008494;
const NOW = 1_800_000_000_000;

const def = (o: Partial<StockpileDef> = {}): StockpileDef => ({
  id: 1, name: 'Ammo', multiplier: 1.5, nearPct: 80, places: [{ kind: 'place', id: STATION }], countJobs: true, countSell: false, countBuy: true, ...o,
});

async function world(): Promise<{ db: FakeDb; store: Store }> {
  const db = new FakeDb();
  const store = await openStore(db);
  return { db, store };
}

let itemId = 5_000_000_000;
function asset(db: FakeDb, owner: number, type: number, qty: number, root: number, flag = 'Hangar', kind = 'char'): void {
  db.raw.prepare(`INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag, is_singleton, is_copy,
  parent_item_id, root_id, root_type, depth) VALUES (?, ?, ?, ?, ?, ?, ?, 'station', ?, 0, 0, NULL, ?, 'other', 0)`).run(owner, kind, owner, ++itemId, type, qty, root, flag, root);
}
function order(db: FakeDb, owner: number, type: number, remain: number, loc: number, buy: boolean, state = 'open', corp = 0): void {
  db.raw.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, price, is_buy, volume_remain, volume_total, state, first_seen_at,
  last_seen_at, is_corporation) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 1, 1, ?)`).run(owner, owner, ++itemId, type, loc, buy ? 1 : 0, remain, remain, state, corp);
}
function job(db: FakeDb, owner: number, product: number, runs: number, status: string, o: { out?: number | null; station?: number; activity?: number; bp?: number | null } = {}): void {
  db.raw.prepare(`INSERT INTO industry_job (owner_char_id, holder_id, job_id, activity_id, status, output_location_id, station_id, runs, product_type_id, blueprint_type_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(owner, owner, ++itemId, o.activity ?? 1, status, o.out === undefined ? STATION : o.out, o.station ?? OTHER, runs, product, o.bp ?? null);
}
const asMap = (rows: unknown[][]): Record<number, number> => Object.fromEntries(rows.map((r) => [Number(r[0]), Number(r[1])]));

test('P3: a stockpile limited to two characters leaves no character id in stockpile or stockpile_item; the members are owner_ref rows', async () => {
  const { db, store } = await world();
  await store.write('t', [...stockpileSave(def(), [C1, C2, C1], NOW).statements, ...stockpileTargetSet(1, TRIT, 5000).statements, ...stockpileTargetSet(1, PYER, 10).statements]);
  assert.deepEqual(scanCells({ db } as never, ['stockpile', 'stockpile_item'], { ids: new Set([C1, C2, C3]), names: ['Aria Vex'] }), []);
  const m = await store.all(stockpileMembersQuery(1));
  assert.deepEqual(m.rows.map((r) => Number(r[0])).sort(), [C1, C2]);
  assert.equal((await store.all(stockpileCountsQuery())).rows.map((r) => `${String(r[0])}=${String(r[1])}`).join(), 'stockpile-n:1=2');
  assert.equal(stockpileRef(1), 'stockpile:1');
  assert.equal(stockpileCountKey(1), 'stockpile-n:1');
});

test('save: an upsert; members null means every character (no refs, no count); the list and items read back', async () => {
  const { store } = await world();
  await store.write('t', stockpileSave(def(), [C1], NOW).statements);
  await store.write('t', stockpileSave(def({ name: 'Ammo 2', countSell: true, places: [{ kind: 'system', id: SYSTEM }, { kind: 'region', id: 10000002 }] }), null, NOW + 1).statements);
  const list = (await store.all(stockpilesQuery())).rows.map(defOfRow);
  assert.deepEqual(list, [def({ name: 'Ammo 2', countSell: true, places: [{ kind: 'system', id: SYSTEM }, { kind: 'region', id: 10000002 }] })]);
  assert.equal((await store.all(stockpileMembersQuery(1))).rows.length, 0);
  assert.equal((await store.all(stockpileCountsQuery())).rows.length, 0);
  await store.write('t', stockpileTargetSet(1, TRIT, 10).statements);
  await store.write('t', stockpileTargetSet(1, TRIT, 20).statements);
  await store.write('t', stockpileTargetSet(99, TRIT, 20).statements); // no such stockpile: nothing
  assert.deepEqual((await store.all(stockpileItemsQuery(1))).rows.map((r) => [Number(r[0]), Number(r[1])]), [[TRIT, 20]]);
  await store.write('t', stockpileItemRemove(1, TRIT).statements);
  assert.equal((await store.all(stockpileItemsQuery(1))).rows.length, 0);
});

test('a damaged place list reads as every place', () => {
  assert.deepEqual(defOfRow([1, 'x', 1, 80, 'not json', 1, 0, 0, 1]).places, []);
  assert.deepEqual(defOfRow([1, 'x', 1, 80, '[{"kind":"bad","id":1},{"kind":"place","id":0},{"kind":"place","id":5}]', 1, 0, 0, 1]).places, [{ kind: 'place', id: 5 }]);
});

test('delete: the stockpile, its items, its refs and its count go in one write; another stockpile stays', async () => {
  const { db, store } = await world();
  for (const id of [1, 2]) {
    await store.write('t', [...stockpileSave(def({ id, name: `S${id}` }), [C1, C2], NOW).statements, ...stockpileTargetSet(id, TRIT, 5).statements]);
  }
  const r = await store.write('t', stockpileDelete(1).statements);
  assert.ok(r);
  const n = (sql: string): number => Number((db.raw.prepare(sql).get() as { n: number }).n);
  assert.equal(n('SELECT count(*) n FROM stockpile'), 1);
  assert.equal(n('SELECT count(*) n FROM stockpile_item WHERE stockpile_id = 1'), 0);
  assert.equal(n("SELECT count(*) n FROM owner_ref WHERE ref = 'stockpile:1'"), 0);
  assert.equal(n("SELECT count(*) n FROM ui_state WHERE key = 'stockpile-n:1'"), 0);
  assert.equal(n("SELECT count(*) n FROM owner_ref WHERE ref = 'stockpile:2'"), 2);
  assert.equal(n('SELECT count(*) n FROM stockpile_item WHERE stockpile_id = 2'), 1);
});

test('haveQuery equals a direct SQL sum; fitted modules, corporation holdings and other owners are left out; roots and every place', async () => {
  const { db, store } = await world();
  asset(db, C1, TRIT, 1000, STATION); asset(db, C1, TRIT, 500, STATION, 'Cargo'); asset(db, C2, TRIT, 250, STATION); asset(db, C3, TRIT, 9999, STATION);
  asset(db, C1, TRIT, 40, OTHER); asset(db, C1, TRIT, 7, SYSTEM, 'Hangar');
  asset(db, C1, PYER, 3, STATION, 'HiSlot0'); asset(db, C1, PYER, 4, STATION, 'RigSlot2'); asset(db, C1, PYER, 5, STATION, 'SubSystemSlot1'); asset(db, C1, PYER, 6, STATION, 'MedSlot1');
  asset(db, C1, PYER, 8, STATION, 'LoSlot7'); asset(db, C1, PYER, 11, STATION, 'DroneBay'); asset(db, C1, PYER, 2, STATION, 'Cargo');
  asset(db, C1, ISO, 77, STATION, 'Hangar', 'corp');
  const direct = (owners: number[], roots: number[] | null): Record<number, number> => {
    const sql = `SELECT type_id, SUM(quantity) q FROM asset WHERE holder_kind = 'char' AND owner_char_id IN (${owners.join(',')}) AND type_id IN (${TRIT},${PYER},${ISO})
      ${roots ? `AND root_id IN (${roots.join(',')})` : ''} GROUP BY type_id`;
    const rows = (db.raw.prepare(sql).all() as { type_id: number; q: number }[]).filter(() => true);
    return Object.fromEntries(rows.map((r) => [r.type_id, r.q]));
  };
  const have = async (owners: number[], roots: number[] | null): Promise<Record<number, number>> => asMap((await store.all(haveQuery(owners, [TRIT, PYER, ISO], roots))).rows);
  // all fitted rows are in the direct sum for PYER, so compare the fitted-free part by hand
  const h1 = await have([C1, C2], [STATION]);
  assert.equal(h1[TRIT], 1750);
  assert.equal(h1[PYER], 13, 'Cargo 2 + DroneBay 11; HiSlot, MedSlot, LoSlot, RigSlot and SubSystemSlot are fitted');
  assert.equal(h1[ISO], undefined, 'a corporation holding is not the character\'s');
  assert.equal((await have([C1, C2], null))[TRIT], 1797);
  assert.equal((await have([C1, C2], [STATION, OTHER, SYSTEM]))[TRIT], 1797);
  assert.equal((await have([C1], [SYSTEM]))[TRIT], 7);
  assert.deepEqual(await have([], null), {});
  assert.equal(direct([C1, C2], [STATION])[TRIT], 1750);
  assert.equal((await have([C1, C2], [STATION]))[TRIT], direct([C1, C2], [STATION])[TRIT]);
});

test('the SQL fitted-flag test agrees with FITTED_FLAG on every slot name and on near misses', async () => {
  const { db, store } = await world();
  const flags = ['HiSlot0', 'HiSlot7', 'MedSlot3', 'LoSlot0', 'RigSlot2', 'SubSystemSlot4', 'Hangar', 'Cargo', 'DroneBay', 'HiSlot', 'HiSlotX', 'MedSlots1', 'Rig1', 'FighterBay', 'Slot1', 'SubSystemSlot'];
  flags.forEach((f, i) => asset(db, C1, 1000 + i, 1, STATION, f));
  const counted = new Set((await store.all(haveQuery([C1], flags.map((_, i) => 1000 + i), null))).rows.map((r) => Number(r[0]) - 1000));
  assert.deepEqual(flags.filter((_, i) => counted.has(i)).sort(), flags.filter((f) => !FITTED_FLAG.test(f)).sort());
});

test('sellQtyQuery and buyQtyQuery: open own orders at the roots only; closed, gone and corporation orders and other owners are left out', async () => {
  const { db, store } = await world();
  order(db, C1, TRIT, 100, STATION, false); order(db, C2, TRIT, 50, STATION, false); order(db, C3, TRIT, 999, STATION, false);
  order(db, C1, TRIT, 10, OTHER, false); order(db, C1, TRIT, 7, STATION, false, 'expired'); order(db, C1, TRIT, 8, STATION, false, 'gone'); order(db, C1, TRIT, 9, STATION, false, 'open', 1);
  order(db, C1, TRIT, 300, STATION, true); order(db, C1, PYER, 20, STATION, true); order(db, C1, TRIT, 1, STATION, true, 'cancelled');
  assert.deepEqual(asMap((await store.all(sellQtyQuery([C1, C2], [TRIT, PYER], [STATION]))).rows), { [TRIT]: 150 });
  assert.deepEqual(asMap((await store.all(sellQtyQuery([C1, C2], [TRIT], null))).rows), { [TRIT]: 160 });
  assert.deepEqual(asMap((await store.all(buyQtyQuery([C1], [TRIT, PYER], [STATION]))).rows), { [TRIT]: 300, [PYER]: 20 });
  assert.deepEqual(asMap((await store.all(buyQtyQuery([C1], [TRIT], [OTHER]))).rows), {});
});

test('jobQtyQuery: manufacturing jobs that are active, paused or ready, at the output place or the station', async () => {
  const { db, store } = await world();
  job(db, C1, TRIT, 10, 'active'); job(db, C1, TRIT, 5, 'paused'); job(db, C2, TRIT, 2, 'ready');
  job(db, C1, TRIT, 99, 'delivered'); job(db, C1, TRIT, 98, 'cancelled'); job(db, C1, TRIT, 97, 'active', { activity: 3 }); job(db, C3, TRIT, 96, 'active');
  job(db, C1, PYER, 4, 'active', { out: null, station: STATION }); // no output place: the station
  job(db, C1, PYER, 6, 'active', { out: OTHER, station: STATION }); // the output place wins
  assert.deepEqual(asMap((await store.all(jobQtyQuery([C1, C2], [TRIT, PYER], [STATION]))).rows), { [TRIT]: 17, [PYER]: 4 });
  assert.deepEqual(asMap((await store.all(jobQtyQuery([C1, C2], [TRIT, PYER], null))).rows), { [TRIT]: 17, [PYER]: 10 });
});

test('jobQtyQuery (OQ2 b): units = runs times the per-run quantity of the job\'s blueprint; no entry (or no blueprint) keeps runs times 1', async () => {
  const { db, store } = await world();
  job(db, C1, TRIT, 3, 'active', { bp: 1001 }); job(db, C1, TRIT, 2, 'paused', { bp: 1001 }); // 100 per run
  job(db, C1, PYER, 4, 'active', { bp: 7777 }); // blueprint not in the map
  job(db, C1, PYER, 6, 'ready'); // ESI sent no blueprint type
  job(db, C1, ISO, 7, 'active', { bp: 1004 });
  const q = (types: number[]) => store.all(jobQtyQuery([C1], types, null, { 1001: [TRIT, 100], 1004: [ISO, 5] }));
  assert.deepEqual(asMap((await q([TRIT, PYER, ISO])).rows), { [TRIT]: 500, [PYER]: 10, [ISO]: 35 });
  assert.deepEqual(asMap((await store.all(jobQtyQuery([C1], [TRIT], null))).rows), { [TRIT]: 5 }, 'no map: runs times 1');
  assert.deepEqual(asMap((await store.all(jobQtyQuery([C1], [TRIT], null, {}))).rows), { [TRIT]: 5 });
});

test('review G10 L-1: a blueprint\'s quantity applies only to the product the pack names; a job of another product of that blueprint keeps runs times 1', async () => {
  const { db, store } = await world();
  job(db, C1, TRIT, 3, 'active', { bp: 2000 }); // pack: 2000 makes TRIT at 100 per run
  job(db, C1, PYER, 3, 'active', { bp: 2000 }); // a second product of 2000 that the pack does not hold
  const map = { 2000: [TRIT, 100] } as const;
  assert.deepEqual(asMap((await store.all(jobQtyQuery([C1], [TRIT, PYER], null, map))).rows), { [TRIT]: 300, [PYER]: 3 });
  assert.deepEqual(asMap((await store.all(jobQtyQuery([C1], [PYER], null, map))).rows), { [PYER]: 3 });
});

test('RF5b: the host deletes one of two members: the refs hold 1 and stockpile-n stays 2 (the input of "(1 removed)"); the stockpile itself stays', async () => {
  const { db, store } = await world();
  await store.write('t', stockpileSave(def(), [C1, C2], NOW).statements);
  db.deleteOwner(C1);
  const members = (await store.all(stockpileMembersQuery(1))).rows.map((r) => Number(r[0]));
  assert.deepEqual(members, [C2]);
  assert.equal((await store.all(stockpileCountsQuery())).rows[0]![1], '2');
  assert.equal((await store.all(stockpilesQuery())).rows.length, 1);
});

test('stockpilesQuery lists by name, whatever the insert order', async () => {
  const { store } = await world();
  await store.write('t', stockpileSave(def({ id: 1, name: 'Zulu' }), null, NOW).statements);
  await store.write('t', stockpileSave(def({ id: 2, name: 'Alpha' }), null, NOW).statements);
  await store.write('t', stockpileSave(def({ id: 3, name: 'Mike' }), null, NOW).statements);
  assert.deepEqual((await store.all(stockpilesQuery())).rows.map(defOfRow).map((d) => d.id), [2, 3, 1]);
});

test('stockpileSave refuses an empty member list (the editor must refuse it; null is every character)', () => {
  assert.throws(() => stockpileSave(def(), [], NOW), RangeError);
  assert.doesNotThrow(() => stockpileSave(def(), null, NOW));
  assert.doesNotThrow(() => stockpileSave(def(), [C1], NOW));
});
