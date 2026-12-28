// `assets.industry` 1.0.0, character rows. The `IN` tests are the contract tests; the
// rest pin asOf per method, the absent switch (off), the handler's own params check (the broker is never trusted) and the fixed texts.
// Corporation rows: service-corp.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANSWER_MAX_BYTES } from '../src/service/common.js';
import { INDUSTRY_MESSAGES } from '../src/service/industry.js';
import { T } from './fixtures/packs.js';
import { CHAR_A, CHAR_B, HOUR, JITA, T0 } from './fixtures/worth.js';
import { CONSUMER, ctxOf, nameOf, refused, seedSync } from './helpers/owned.js';
import { INDUSTRY_LOG_LINE, industryCall, industryWorld, seedBlueprints, seedJobs, type IndustryWorld } from './helpers/industry.js';
import { inTransaction, seedStock } from './helpers/stock.js';

const AMARR_STATION = 60008494;
const STRUCTURE = 1_035_000_000_001;
const ok = (p: Promise<unknown>): Promise<any> => p;

/** Asset rows of blueprint types as the asset read stores them (the blueprint fallback reads is_copy and is_singleton). */
function seedBlueprintAssets(w: IndustryWorld, owner: number, rows: readonly { item: number; type: number; qty: number; copy: boolean; singleton: boolean; root: number; parent?: number }[]): void {
  const ins = w.db.raw.prepare(`INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag,
    is_singleton, is_copy, parent_item_id, root_id, root_type, depth) VALUES (?, 'char', ?, ?, ?, ?, ?, ?, 'Hangar', ?, ?, ?, ?, 'station', ?)`);
  for (const r of rows) {
    ins.run(owner, owner, r.item, r.type, r.qty, r.parent ?? r.root, r.parent === undefined ? 'station' : 'item', r.singleton ? 1 : 0, r.copy ? 1 : 0,
      r.parent ?? null, r.root, r.parent === undefined ? 0 : 1);
  }
}

const bp = (typeId: number, kind: 'original' | 'copy', quantity: number, me: number | null, te: number | null, runs: number | null, placeId: number, owner: number, itemKey: string) =>
  ({ typeId, kind, quantity, me, te, runs, placeId, holder: 'char', ownerKey: String(owner), itemKey });

/** A container at Jita holding a copy and an original stack; an original straight at Amarr; one blueprint whose own asset row says it is in a structure. */
function seedDetail(w: IndustryWorld): void {
  seedStock(w.db, CHAR_A, [
    { item: 4_100_000_000_001, type: T.cargoContainer, qty: 1, root: JITA },
    { item: 4_100_000_000_005, type: T.drakeBpc, qty: 1, root: STRUCTURE, parent: 4_100_000_000_009 },
    { item: 4_100_000_000_009, type: T.cargoContainer, qty: 1, root: STRUCTURE },
  ]);
  seedBlueprints(w.db, CHAR_A, [
    { item: 4_100_000_000_002, type: T.drakeBpc, qty: -2, loc: 4_100_000_000_001, me: 10, te: 20, runs: 7 },
    { item: 4_100_000_000_003, type: T.drakeBpc, qty: 3, loc: 4_100_000_000_001, me: 2, te: 4, runs: -1 },
    { item: 4_100_000_000_004, type: T.drakeBpc, qty: -1, loc: AMARR_STATION, me: 9, te: 18, runs: -1 },
    { item: 4_100_000_000_005, type: T.drakeBpc, qty: -1, loc: 4_100_000_000_009, me: 1, te: 2, runs: -1 },
  ]);
}

const job = (o: Record<string, unknown>) => ({
  activity: 1, blueprintTypeId: T.drakeBpc, productTypeId: T.drake, runs: 1, licensedRuns: 1, startAt: 1_000, endAt: 2_000, facilityId: JITA, placeId: JITA,
  holder: 'char', installedByCountedCharacter: true, ...o,
});

test('IN3 null ME/TE/runs without the scope: scope_missing and asset rows of a blueprint type give the fallback; kind from the asset row', async () => {
  const w = await industryWorld();
  seedSync(w.db, CHAR_B, { kind: 'blueprints', state: 'scope_missing', lastOkAt: null });
  seedBlueprintAssets(w, CHAR_B, [
    { item: 4_200_000_000_001, type: T.drakeBpc, qty: 1, copy: true, singleton: true, root: JITA },
    { item: 4_200_000_000_002, type: T.drakeBpc, qty: 1, copy: false, singleton: true, root: AMARR_STATION },
    { item: 4_200_000_000_003, type: T.drakeBpc, qty: 4, copy: false, singleton: false, root: AMARR_STATION },
    { item: 4_200_000_000_004, type: T.tritanium, qty: 50, copy: false, singleton: false, root: JITA },
  ]);
  const a = await ok(industryCall(w, 'blueprints', {}, { ctx: ctxOf([CHAR_B]) }));
  assert.deepEqual(a.rows, [
    bp(T.drakeBpc, 'copy', 1, null, null, null, JITA, CHAR_B, 'b1'),
    bp(T.drakeBpc, 'original', 1, null, null, null, AMARR_STATION, CHAR_B, 'b2'),
    bp(T.drakeBpc, 'original', 4, null, null, null, AMARR_STATION, CHAR_B, 'b3'),
  ]);
  // typeIds narrows the fallback too: a blueprint type that was not asked gives no rows.
  assert.deepEqual((await ok(industryCall(w, 'blueprints', { typeIds: [T.tritanium] }, { ctx: ctxOf([CHAR_B]) }))).rows, []);
  // A character with detail rows never takes the fallback, whatever its state; one that is ok with no rows has none.
  seedBlueprints(w.db, CHAR_B, [{ item: 4_200_000_000_009, type: T.drakeBpc, qty: -1, loc: JITA, me: 5, te: 6 }]);
  const b = await ok(industryCall(w, 'blueprints', {}, { ctx: ctxOf([CHAR_B]) }));
  assert.deepEqual(b.rows, [bp(T.drakeBpc, 'original', 1, 5, 6, null, JITA, CHAR_B, 'b1')]);
  seedBlueprintAssets(w, CHAR_A, [{ item: 4_200_000_000_011, type: T.drakeBpc, qty: 1, copy: true, singleton: true, root: JITA }]);
  assert.deepEqual((await ok(industryCall(w, 'blueprints', {}, { ctx: ctxOf([CHAR_A]) }))).rows, []);
});

test('IN4 with the scope: ME, TE and runs from the blueprint table; an original has runs null (D5); a stack of 3 is one row of quantity 3 (D4); placeId is the root', async () => {
  const w = await industryWorld();
  seedDetail(w);
  const a = await ok(industryCall(w, 'blueprints', {}, { ctx: ctxOf([CHAR_A]) }));
  assert.deepEqual(a.rows, [
    bp(T.drakeBpc, 'copy', 1, 10, 20, 7, JITA, CHAR_A, 'b1'),
    bp(T.drakeBpc, 'original', 3, 2, 4, null, JITA, CHAR_A, 'b2'),
    bp(T.drakeBpc, 'original', 1, 9, 18, null, AMARR_STATION, CHAR_A, 'b3'),
    bp(T.drakeBpc, 'original', 1, 1, 2, null, STRUCTURE, CHAR_A, 'b4'),
  ]);
  // typeIds narrows; a type with no blueprint gives no rows.
  assert.equal((await ok(industryCall(w, 'blueprints', { typeIds: [T.drakeBpc] }, { ctx: ctxOf([CHAR_A]) }))).rows.length, 4);
  assert.deepEqual((await ok(industryCall(w, 'blueprints', { typeIds: [T.tritanium] }, { ctx: ctxOf([CHAR_A]) }))).rows, []);
  // Rows sort by place before item id: a lower item id at Amarr comes after Jita. An original's stored runs never show, even when not -1.
  seedBlueprints(w.db, CHAR_A, [{ item: 4_099_999_999_999, type: T.drakeBpc, qty: -1, loc: AMARR_STATION, me: 3, te: 6, runs: 5 }]);
  assert.deepEqual((await ok(industryCall(w, 'blueprints', {}, { ctx: ctxOf([CHAR_A]) }))).rows, [
    bp(T.drakeBpc, 'copy', 1, 10, 20, 7, JITA, CHAR_A, 'b1'),
    bp(T.drakeBpc, 'original', 3, 2, 4, null, JITA, CHAR_A, 'b2'),
    bp(T.drakeBpc, 'original', 1, 3, 6, null, AMARR_STATION, CHAR_A, 'b3'),
    bp(T.drakeBpc, 'original', 1, 9, 18, null, AMARR_STATION, CHAR_A, 'b4'),
    bp(T.drakeBpc, 'original', 1, 1, 2, null, STRUCTURE, CHAR_A, 'b5'),
  ]);
});

test('IN5 itemKey: two copies of one type at one place differ; keys are b1..bn and no stored item id is in the answer', async () => {
  const w = await industryWorld();
  seedBlueprints(w.db, CHAR_A, [
    { item: 4_300_000_000_017, type: T.drakeBpc, qty: -2, loc: JITA, me: 10, te: 20, runs: 5 },
    { item: 4_300_000_000_023, type: T.drakeBpc, qty: -2, loc: JITA, me: 10, te: 20, runs: 5 },
  ]);
  seedSync(w.db, CHAR_B, { kind: 'blueprints', state: 'scope_missing', lastOkAt: null });
  seedBlueprintAssets(w, CHAR_B, [{ item: 4_300_000_000_031, type: T.drakeBpc, qty: 1, copy: true, singleton: true, root: JITA }]);
  const a = await ok(industryCall(w, 'blueprints', {}));
  assert.deepEqual(a.rows.map((r: { itemKey: string }) => r.itemKey), ['b1', 'b2', 'b3']);
  const json = JSON.stringify(a);
  for (const id of [4_300_000_000_017, 4_300_000_000_023, 4_300_000_000_031]) assert.ok(!json.includes(String(id)), `item id ${id} in the answer`);
  for (const r of a.rows) assert.deepEqual(Object.keys(r).sort(), ['holder', 'itemKey', 'kind', 'me', 'ownerKey', 'placeId', 'quantity', 'runs', 'te', 'typeId']);
});

test('IN5b D11: a blueprint in a container or ship whose asset row is missing is dropped, never answered with the container or ship id as placeId', async () => {
  const w = await industryWorld();
  const CONTAINER = 4_600_000_000_101, SHIP = 4_600_000_000_102, KNOWN_CONTAINER = 4_600_000_000_103;
  // Only the known container has an asset row (the others: assets never synced, or bought after the last snapshot).
  seedStock(w.db, CHAR_A, [{ item: KNOWN_CONTAINER, type: T.cargoContainer, qty: 1, root: AMARR_STATION }]);
  // A Hangar location with no asset row is answered only as a station id or a structure whose lookup answered ok.
  w.db.raw.prepare(`INSERT INTO structure (owner_char_id, structure_id, state, name, system_id, type_id, fetched_at, retry_at) VALUES (?, ?, 'ok', NULL, NULL, NULL, ?, ?)`)
    .run(CHAR_A, STRUCTURE, T0, T0 + HOUR);
  seedBlueprints(w.db, CHAR_A, [
    { item: 4_600_000_000_001, type: T.drakeBpc, qty: -2, loc: CONTAINER, flag: 'Unlocked', me: 1, te: 2, runs: 3 },
    { item: 4_600_000_000_002, type: T.drakeBpc, qty: -1, loc: SHIP, flag: 'Cargo', me: 1, te: 2 },
    { item: 4_600_000_000_003, type: T.drakeBpc, qty: -1, loc: CONTAINER, flag: 'Locked', me: 1, te: 2 },
    // Positive controls: straight in a station or structure hangar with no asset row at all, and in a container whose row is stored.
    { item: 4_600_000_000_004, type: T.drakeBpc, qty: -1, loc: STRUCTURE, flag: 'Hangar', me: 4, te: 8 },
    { item: 4_600_000_000_005, type: T.drakeBpc, qty: -1, loc: JITA, flag: 'Hangar', me: 5, te: 10 },
    { item: 4_600_000_000_006, type: T.drakeBpc, qty: -1, loc: KNOWN_CONTAINER, flag: 'Unlocked', me: 6, te: 12 },
  ]);
  const a = await ok(industryCall(w, 'blueprints', {}, { ctx: ctxOf([CHAR_A]) }));
  assert.deepEqual(a.rows, [
    bp(T.drakeBpc, 'original', 1, 5, 10, null, JITA, CHAR_A, 'b1'),
    bp(T.drakeBpc, 'original', 1, 6, 12, null, AMARR_STATION, CHAR_A, 'b2'),
    bp(T.drakeBpc, 'original', 1, 4, 8, null, STRUCTURE, CHAR_A, 'b3'),
  ]);
  const json = JSON.stringify(a);
  for (const id of [CONTAINER, SHIP, KNOWN_CONTAINER]) assert.ok(!json.includes(String(id)), `item id ${id} in the answer`);
});

test('IN5c D11: only Hangar falls back to location_id; Deliveries or AssetSafety without an asset row is dropped even at a station, and placed by its own asset row when stored', async () => {
  const w = await industryWorld();
  // The Deliveries blueprint at Amarr has its own asset row (the asset read lists deliveries too): placed at that row's root.
  seedStock(w.db, CHAR_A, [{ item: 4_700_000_000_003, type: T.drakeBpc, qty: 1, root: AMARR_STATION, flag: 'Deliveries' }]);
  seedBlueprints(w.db, CHAR_A, [
    { item: 4_700_000_000_001, type: T.drakeBpc, qty: -1, loc: JITA, flag: 'Deliveries', me: 1, te: 2 },
    { item: 4_700_000_000_002, type: T.drakeBpc, qty: -1, loc: JITA, flag: 'AssetSafety', me: 1, te: 2 },
    { item: 4_700_000_000_003, type: T.drakeBpc, qty: -1, loc: AMARR_STATION, flag: 'Deliveries', me: 3, te: 6 },
  ]);
  const a = await ok(industryCall(w, 'blueprints', {}, { ctx: ctxOf([CHAR_A]) }));
  assert.deepEqual(a.rows, [bp(T.drakeBpc, 'original', 1, 3, 6, null, AMARR_STATION, CHAR_A, 'b1')]);
});

/** A: active, paused and ready jobs, a delivered job completed at 5,000, a cancelled one that ended at 3,000 and a delivered one with only a start. */
function seedHistory(w: IndustryWorld): void {
  seedJobs(w.db, CHAR_A, [
    { job: 11, activity: 1, status: 'active', start: 100, end: 9_000 },
    { job: 12, activity: 1, status: 'paused', start: 100, end: 9_000 },
    { job: 13, activity: 1, status: 'ready', start: 100, end: 1_500 },
    { job: 14, activity: 1, status: 'delivered', start: 100, end: 4_900, completed: 5_000 },
    { job: 15, activity: 1, status: 'cancelled', start: 100, end: 3_000, completed: null },
    { job: 16, activity: 1, status: 'delivered', start: 6_500, end: null, completed: null },
  ]);
}
const ids = (a: { rows: { jobId: number }[] }): number[] => a.rows.map((r) => r.jobId);

test('IN6 sinceMs serves stored history: before completed_at keeps a delivered job, after drops it; active jobs always come; activeOnly gives active, paused, ready', async () => {
  const w = await industryWorld();
  seedHistory(w);
  const ctx = ctxOf([CHAR_A]);
  assert.deepEqual(ids(await ok(industryCall(w, 'jobs', {}, { ctx }))), [11, 12, 13, 14, 15, 16], 'no sinceMs: every stored job');
  assert.deepEqual(ids(await ok(industryCall(w, 'jobs', { sinceMs: 4_000 }, { ctx }))), [11, 12, 13, 14, 16]);
  assert.deepEqual(ids(await ok(industryCall(w, 'jobs', { sinceMs: 5_000 }, { ctx }))), [11, 12, 13, 14, 16], 'the bound is inclusive');
  assert.deepEqual(ids(await ok(industryCall(w, 'jobs', { sinceMs: 5_001 }, { ctx }))), [11, 12, 13, 16], 'completed_at decides, not end_at');
  assert.deepEqual(ids(await ok(industryCall(w, 'jobs', { sinceMs: 2_999 }, { ctx }))), [11, 12, 13, 14, 15, 16], 'end_at when there is no completed_at');
  assert.deepEqual(ids(await ok(industryCall(w, 'jobs', { sinceMs: 7_000 }, { ctx }))), [11, 12, 13], 'start_at when there is neither');
  assert.deepEqual(ids(await ok(industryCall(w, 'jobs', { activeOnly: true }, { ctx }))), [11, 12, 13]);
  assert.deepEqual(ids(await ok(industryCall(w, 'jobs', { activeOnly: true, sinceMs: 0 }, { ctx }))), [11, 12, 13]);
  assert.deepEqual(ids(await ok(industryCall(w, 'jobs', { activeOnly: false, sinceMs: 0 }, { ctx }))), [11, 12, 13, 14, 15, 16]);
  // A corporation job stored by the same character (holder is not the owner) is not a character row.
  seedJobs(w.db, CHAR_A, [{ job: 17, activity: 1, status: 'active', holderId: 98_000_001 }]);
  assert.deepEqual(ids(await ok(industryCall(w, 'jobs', {}, { ctx }))), [11, 12, 13, 14, 15, 16]);
});

test('IN7 successfulRuns only for activity 8; cost and probability never appear; completedAt only when stored', async () => {
  const w = await industryWorld();
  seedJobs(w.db, CHAR_A, [
    { job: 21, activity: 8, status: 'delivered', completed: 2_100, successful: 3, probability: 0.4 },
    { job: 22, activity: 1, status: 'delivered', completed: 2_200, successful: 5 },
    { job: 23, activity: 8, status: 'active', successful: null },
  ]);
  const a = await ok(industryCall(w, 'jobs', {}, { ctx: ctxOf([CHAR_A]) }));
  assert.deepEqual(a.rows, [
    job({ jobId: 21, activity: 8, status: 'delivered', completedAt: 2_100, successfulRuns: 3, ownerKey: String(CHAR_A) }),
    job({ jobId: 22, status: 'delivered', completedAt: 2_200, ownerKey: String(CHAR_A) }),
    job({ jobId: 23, activity: 8, status: 'active', successfulRuns: null, ownerKey: String(CHAR_A) }),
  ]);
  const json = JSON.stringify(a);
  assert.ok(!json.includes('cost') && !json.includes('probability') && !json.includes('1234.5'));
});

test('IN10 installedByCountedCharacter is installer_id in C; placeId is station_id ?? facility_id (D13)', async () => {
  const w = await industryWorld();
  seedJobs(w.db, CHAR_A, [
    { job: 31, activity: 1, status: 'active', installer: CHAR_B },
    { job: 32, activity: 1, status: 'active', installer: 123_456, station: null, facility: STRUCTURE },
    { job: 33, activity: 1, status: 'active', installer: null, station: null, facility: null },
    { job: 34, activity: 1, status: 'active', station: AMARR_STATION, facility: STRUCTURE },
  ]);
  const both = await ok(industryCall(w, 'jobs', {}));
  assert.deepEqual(both.rows.map((r: { installedByCountedCharacter: boolean; placeId: number | null; facilityId: number | null }) => [r.installedByCountedCharacter, r.placeId, r.facilityId]),
    [[true, JITA, JITA], [false, STRUCTURE, STRUCTURE], [false, null, null], [true, AMARR_STATION, STRUCTURE]]);
  // B outside C: A's job that B installed is not installed by a counted character.
  const onlyA = await ok(industryCall(w, 'jobs', {}, { ctx: ctxOf([CHAR_A]) }));
  assert.equal(onlyA.rows[0].installedByCountedCharacter, false);
  w.characters.set([{ id: CHAR_A, name: nameOf(CHAR_A) }]);
  assert.equal((await ok(industryCall(w, 'jobs', {}))).rows[0].installedByCountedCharacter, false, 'B is no longer listed: not counted');
});

test('IN2 counted characters only, on both methods: outside ctx, unlisted, unsynced never appear; the characterIds filter narrows', async () => {
  const w = await industryWorld({ synced: [CHAR_A] });
  seedBlueprints(w.db, CHAR_A, [{ item: 4_400_000_000_001, type: T.drakeBpc, qty: -1, loc: JITA }]);
  seedBlueprints(w.db, CHAR_B, [{ item: 4_400_000_000_002, type: T.drakeBpc, qty: -1, loc: JITA }]);
  seedJobs(w.db, CHAR_A, [{ job: 41, activity: 1, status: 'active' }]);
  seedJobs(w.db, CHAR_B, [{ job: 42, activity: 1, status: 'active' }]);
  const owners = (a: { rows: { ownerKey: string }[] }): string[] => a.rows.map((r) => r.ownerKey);
  // B has no sync_state row of either kind: never counted.
  assert.deepEqual(owners(await ok(industryCall(w, 'blueprints', {}))), [String(CHAR_A)]);
  assert.deepEqual(owners(await ok(industryCall(w, 'jobs', {}))), [String(CHAR_A)]);
  seedSync(w.db, CHAR_B, { kind: 'blueprints' });
  seedSync(w.db, CHAR_B, { kind: 'jobs' });
  assert.deepEqual(owners(await ok(industryCall(w, 'blueprints', {}))), [String(CHAR_A), String(CHAR_B)]);
  assert.deepEqual(owners(await ok(industryCall(w, 'jobs', {}))), [String(CHAR_A), String(CHAR_B)]);
  // Outside ctx.
  assert.deepEqual(owners(await ok(industryCall(w, 'blueprints', {}, { ctx: ctxOf([CHAR_B]) }))), [String(CHAR_B)]);
  assert.deepEqual(owners(await ok(industryCall(w, 'jobs', {}, { ctx: ctxOf([CHAR_B]) }))), [String(CHAR_B)]);
  // The filter narrows; an unknown id is dropped.
  assert.deepEqual(owners(await ok(industryCall(w, 'blueprints', { characterIds: [CHAR_A, 9999] }))), [String(CHAR_A)]);
  assert.deepEqual(owners(await ok(industryCall(w, 'jobs', { characterIds: [CHAR_B] }))), [String(CHAR_B)]);
  // Attested but not listed by the host.
  w.characters.set([{ id: CHAR_B, name: nameOf(CHAR_B) }]);
  assert.deepEqual(owners(await ok(industryCall(w, 'blueprints', {}))), [String(CHAR_B)]);
  assert.deepEqual(owners(await ok(industryCall(w, 'jobs', {}))), [String(CHAR_B)]);
  // Nobody counted: asOf null, no rows.
  assert.deepEqual(await ok(industryCall(w, 'jobs', {}, { ctx: ctxOf([CHAR_A]) })), { asOf: null, rows: [] });
});

test('asOf: blueprints is the oldest last_ok_at of the blueprints rows of C, jobs that of the jobs rows; holders [corp] adds no rows', async () => {
  const w = await industryWorld();
  seedSync(w.db, CHAR_A, { kind: 'blueprints', lastOkAt: T0 - HOUR });
  seedSync(w.db, CHAR_B, { kind: 'jobs', lastOkAt: T0 - 2 * HOUR });
  seedSync(w.db, CHAR_A, { kind: 'assets', lastOkAt: T0 - 5 * HOUR });
  seedDetail(w);
  seedJobs(w.db, CHAR_A, [{ job: 51, activity: 1, status: 'active' }]);
  assert.equal((await ok(industryCall(w, 'blueprints', {}))).asOf, T0 - HOUR);
  assert.equal((await ok(industryCall(w, 'jobs', {}))).asOf, T0 - 2 * HOUR);
  assert.equal((await ok(industryCall(w, 'jobs', {}, { ctx: ctxOf([CHAR_A]) }))).asOf, T0);
  // holders ['corp'] with shareCorp off: no rows, the marker, the character asOf. Corporation rows: service-corp.test.ts.
  assert.deepEqual(await ok(industryCall(w, 'blueprints', { holders: ['corp'] })), { asOf: T0 - HOUR, rows: [], corp: 'sharing-off' });
  assert.deepEqual(await ok(industryCall(w, 'jobs', { holders: ['corp'] })), { asOf: T0 - 2 * HOUR, rows: [], corp: 'sharing-off' });
  assert.equal((await ok(industryCall(w, 'jobs', { holders: ['char', 'corp'] }))).rows.length, 1);
  // A scope_missing character with no snapshot still counts (its fallback rows), and gives the blueprints answer no asOf of its own.
  seedSync(w.db, CHAR_B, { kind: 'blueprints', state: 'scope_missing', lastOkAt: null });
  assert.equal((await ok(industryCall(w, 'blueprints', {}))).asOf, T0 - HOUR);
  // Its fallback rows come from the asset snapshot: once it has some, that snapshot's last_ok_at counts. A's older asset snapshot never does (A has detail).
  seedSync(w.db, CHAR_B, { kind: 'assets', lastOkAt: T0 - 3 * HOUR });
  assert.equal((await ok(industryCall(w, 'blueprints', {}))).asOf, T0 - HOUR, 'no fallback rows: the asset snapshot does not count');
  seedBlueprintAssets(w, CHAR_B, [{ item: 4_200_000_000_021, type: T.drakeBpc, qty: 1, copy: true, singleton: true, root: JITA }]);
  assert.equal((await ok(industryCall(w, 'blueprints', {}))).asOf, T0 - 3 * HOUR);
  assert.equal((await ok(industryCall(w, 'blueprints', {}, { ctx: ctxOf([CHAR_B]) }))).asOf, T0 - 3 * HOUR, 'B alone: its asset snapshot');
  assert.equal((await ok(industryCall(w, 'blueprints', {}, { ctx: ctxOf([CHAR_A]) }))).asOf, T0 - HOUR);
});

test('params: the handler checks them again (bad_params with the fixed text); the broker refuses them too', async () => {
  const w = await industryWorld();
  const bad = [
    ['blueprints', { typeIds: [] }], ['blueprints', { typeIds: [0] }], ['blueprints', { typeIds: Array.from({ length: 1001 }, (_, i) => i + 1) }],
    ['blueprints', { sinceMs: 0 }], ['blueprints', { holders: [] }], ['blueprints', { holders: ['char', 'char'] }], ['blueprints', { characterIds: [1.5] }],
    ['jobs', { sinceMs: -1 }], ['jobs', { sinceMs: 1.5 }], ['jobs', { activeOnly: 'yes' }], ['jobs', { typeIds: [34] }], ['jobs', { holders: ['npc'] }],
    ['jobs', []], ['jobs', null],
  ] as const;
  for (const [m, p] of bad) {
    await refused(w.svc[m](p, CONSUMER, ctxOf([CHAR_A])), 'bad_params', INDUSTRY_MESSAGES.badParams);
    await refused(industryCall(w, m, p), 'bad_params');
  }
  assert.ok(await ok(industryCall(w, 'blueprints', { typeIds: Array.from({ length: 1000 }, (_, i) => i + 1) })));
  assert.ok(await ok(industryCall(w, 'jobs', { sinceMs: 0, activeOnly: false, holders: ['char'], characterIds: [CHAR_A] })));
});

test('IN12 no blueprint type list (no packs, or it fails): characters with detail are answered, fallback characters give no rows, no error', async () => {
  for (const mode of ['none', 'fail'] as const) {
    const w = await industryWorld({ blueprintTypes: mode });
    seedDetail(w);
    seedSync(w.db, CHAR_B, { kind: 'blueprints', state: 'scope_missing', lastOkAt: null });
    seedBlueprintAssets(w, CHAR_B, [{ item: 4_500_000_000_001, type: T.drakeBpc, qty: 1, copy: true, singleton: true, root: JITA }]);
    const a = await ok(industryCall(w, 'blueprints', {}));
    assert.equal(a.rows.length, 4, mode);
    assert.ok(a.rows.every((r: { ownerKey: string }) => r.ownerKey === String(CHAR_A)), mode);
  }
});

test('IN1 size guard on blueprints: exactly ANSWER_MAX_BYTES (ASCII, one byte a character) is answered; one byte more is unavailable with no rows', async () => {
  const w = await industryWorld({ synced: [CHAR_A] });
  const N = 1650;
  const item = (i: number) => 8_000_000_000 + i;
  inTransaction(w.db, () => {
    seedBlueprints(w.db, CHAR_A, Array.from({ length: N }, (_, i) => ({ item: item(i), type: T.drakeBpc, qty: -2, loc: JITA, me: 10, te: 20, runs: 10 })));
  });
  const base = JSON.stringify(await industryCall(w, 'blueprints', {})).length;
  let missing = ANSWER_MAX_BYTES - base;
  assert.ok(missing > 0 && missing < (N - 1) * 14, `base ${base}`);
  const up = w.db.raw.prepare('UPDATE blueprint SET runs = ? WHERE item_id = ?');
  let i = 0;
  inTransaction(w.db, () => {
    for (; missing > 0; i += 1) { const d = Math.min(14, missing); up.run(10 ** (1 + d), item(i)); missing -= d; }
  });
  const exact = await ok(industryCall(w, 'blueprints', {}));
  assert.equal(new TextEncoder().encode(JSON.stringify(exact)).length, ANSWER_MAX_BYTES);
  assert.equal(exact.rows.length, N);
  up.run(100, item(i)); // one more digit
  const err = await refused(industryCall(w, 'blueprints', {}), 'unavailable', INDUSTRY_MESSAGES.tooLarge);
  assert.equal(Object.keys(err).includes('rows'), false);
});

test('IN1 size guard on jobs: exactly ANSWER_MAX_BYTES (ASCII, one byte a character) is answered; one byte more is unavailable', async () => {
  const w = await industryWorld({ synced: [CHAR_A] });
  const N = 920;
  inTransaction(w.db, () => {
    seedJobs(w.db, CHAR_A, Array.from({ length: N }, (_, i) => ({ job: 100_000 + i, activity: 1, status: 'active', runs: 1 })));
  });
  const base = JSON.stringify(await industryCall(w, 'jobs', {})).length;
  let missing = ANSWER_MAX_BYTES - base;
  assert.ok(missing > 0 && missing < (N - 1) * 14, `base ${base}`);
  const up = w.db.raw.prepare('UPDATE industry_job SET runs = ? WHERE job_id = ?');
  let i = 0;
  inTransaction(w.db, () => {
    for (; missing > 0; i += 1) { const d = Math.min(14, missing); up.run(10 ** d, 100_000 + i); missing -= d; }
  });
  const exact = await ok(industryCall(w, 'jobs', {}));
  assert.equal(new TextEncoder().encode(JSON.stringify(exact)).length, ANSWER_MAX_BYTES);
  up.run(10, 100_000 + i);
  await refused(industryCall(w, 'jobs', {}), 'unavailable', INDUSTRY_MESSAGES.tooLarge);
});

test('IN8 20,000 stored delivered jobs with no sinceMs: unavailable (size), never a cut answer; a later sinceMs fits', async () => {
  const w = await industryWorld({ synced: [CHAR_A] });
  inTransaction(w.db, () => {
    seedJobs(w.db, CHAR_A, Array.from({ length: 20_000 }, (_, i) => ({ job: 200_000 + i, activity: 1, status: 'delivered', completed: 10_000 + i })));
  });
  await refused(industryCall(w, 'jobs', {}), 'unavailable', INDUSTRY_MESSAGES.tooLarge);
  const late = await ok(industryCall(w, 'jobs', { sinceMs: 10_000 + 19_990 }));
  assert.equal(late.rows.length, 10);
});

test('IN9 shareIndustry false is `sharing is off in Assets` on both methods; on again answers the next call, no restart', async () => {
  const w = await industryWorld({ settings: { shareIndustry: false } });
  seedDetail(w);
  await refused(industryCall(w, 'blueprints', {}), 'unavailable', INDUSTRY_MESSAGES.sharingOff);
  await refused(industryCall(w, 'jobs', {}), 'unavailable', INDUSTRY_MESSAGES.sharingOff);
  w.settings.set('shareIndustry', true);
  assert.ok((await ok(industryCall(w, 'blueprints', {}))).rows.length > 0);
  w.settings.set('shareIndustry', false);
  await refused(industryCall(w, 'jobs', {}), 'unavailable', INDUSTRY_MESSAGES.sharingOff);
});

test('IN9b only the boolean true turns shareIndustry on: absent (an unchecked stored value, S1) or a non-boolean is `sharing is off in Assets` on every method', async () => {
  for (const settings of [{}, { shareIndustry: 'yes' }, { shareIndustry: 1 }, { shareIndustry: 'true' }, { shareIndustry: null }] as Record<string, unknown>[]) {
    const w = await industryWorld({ settings });
    seedDetail(w);
    await refused(industryCall(w, 'blueprints', {}), 'unavailable', INDUSTRY_MESSAGES.sharingOff);
    await refused(industryCall(w, 'jobs', {}), 'unavailable', INDUSTRY_MESSAGES.sharingOff);
  }
  const w = await industryWorld({ settings: { shareIndustry: true } });
  seedDetail(w);
  assert.ok((await ok(industryCall(w, 'blueprints', {}))).rows.length > 0);
  assert.ok(await ok(industryCall(w, 'jobs', {})));
  w.settings.set('shareStock', false);
  assert.ok(await ok(industryCall(w, 'jobs', {})), 'another service\'s switch does not apply');
  w.settings.set('shareIndustry', 0);
  await refused(industryCall(w, 'jobs', {}), 'unavailable', INDUSTRY_MESSAGES.sharingOff);
});

test('IN11 log: exactly one line per call, `assets.industry.<method> <code>`', async () => {
  const w = await industryWorld();
  await industryCall(w, 'blueprints', {});
  await industryCall(w, 'jobs', {});
  await refused(w.svc.jobs({ sinceMs: -1 }, CONSUMER, ctxOf([CHAR_A])), 'bad_params');
  await refused(w.svc.blueprints({}, CONSUMER, undefined), 'bad_params');
  await refused(industryCall(w, 'jobs', {}, { consumer: 'dev.evecyno.other' }), 'unavailable');
  w.settings.set('shareIndustry', false);
  await refused(industryCall(w, 'blueprints', {}), 'unavailable');
  assert.deepEqual(w.logs, [
    'assets.industry.blueprints ok', 'assets.industry.jobs ok', 'assets.industry.jobs bad_params', 'assets.industry.blueprints bad_params',
    'assets.industry.jobs unavailable', 'assets.industry.blueprints unavailable',
  ]);
  for (const l of w.logs) assert.match(l, INDUSTRY_LOG_LINE);
});

test('messages: fixed, digit-free, shared texts are the kernel\'s', async () => {
  const { SERVICE_MESSAGES } = await import('../src/service/common.js');
  for (const k of Object.keys(SERVICE_MESSAGES) as (keyof typeof SERVICE_MESSAGES)[]) assert.equal(INDUSTRY_MESSAGES[k], SERVICE_MESSAGES[k]);
  for (const t of Object.values(INDUSTRY_MESSAGES)) assert.doesNotMatch(t, /\d/);
});

// The host refuses `pattern` in a contributed schema): the result schema no longer holds the status shape, so the service keeps it.
// A stored job whose status is not 1-20 of [a-z_] is never answered (the old schema made the whole call fail); the other jobs still are.
test('a stored job whose status is not 1-20 lowercase letters or underscores is left out; the others are answered', async () => {
  const w = await industryWorld();
  seedJobs(w.db, CHAR_A, [
    { job: 21, activity: 1, status: 'active' }, { job: 22, activity: 1, status: 'Active' }, { job: 23, activity: 1, status: 'x'.repeat(21) },
    { job: 24, activity: 1, status: '' }, { job: 25, activity: 1, status: 'in_progress' }, { job: 26, activity: 1, status: 'ready 1' },
  ]);
  const a = await ok(industryCall(w, 'jobs', {}, { ctx: ctxOf([CHAR_A]) }));
  assert.deepEqual(a.rows.map((r: { jobId: number; status: string }) => [r.jobId, r.status]), [[21, 'active'], [25, 'in_progress']]);
});

test('D11 a blueprint whose root is unknown (unreached container), an unresolved item (a ship in another player\'s carrier) or forbidden is dropped, detail and fallback alike', async () => {
  const w = await industryWorld();
  const UNREACHED = 4_800_000_000_101, FOREIGN_SHIP = 4_800_000_000_102, LOCKED = 4_800_000_000_103;
  // A 403 answers both a locked structure and a foreign ship id, so a forbidden row makes neither a place.
  for (const id of [LOCKED, FOREIGN_SHIP]) {
    w.db.raw.prepare(`INSERT INTO structure (owner_char_id, structure_id, state, name, system_id, type_id, fetched_at, retry_at) VALUES (?, ?, 'forbidden', NULL, NULL, NULL, ?, ?)`)
      .run(CHAR_A, id, T0, T0 + HOUR);
  }
  // A: detail rows. Each blueprint's own asset row carries the root; the container one sits in an asset row whose root is the foreign ship.
  seedStock(w.db, CHAR_A, [
    { item: 4_800_000_000_001, type: T.drakeBpc, qty: 1, root: UNREACHED, rootType: 'unknown' },
    { item: 4_800_000_000_002, type: T.drakeBpc, qty: 1, root: FOREIGN_SHIP, rootType: 'item' },
    { item: 4_800_000_000_010, type: T.cargoContainer, qty: 1, root: FOREIGN_SHIP, rootType: 'item' },
    { item: 4_800_000_000_004, type: T.drakeBpc, qty: 1, root: LOCKED, rootType: 'item' },
  ]);
  seedBlueprints(w.db, CHAR_A, [
    { item: 4_800_000_000_001, type: T.drakeBpc, qty: -1, loc: 4_800_000_000_099, flag: 'Unlocked', me: 1, te: 2 },
    { item: 4_800_000_000_002, type: T.drakeBpc, qty: -1, loc: 4_800_000_000_098, flag: 'Cargo', me: 1, te: 2 },
    { item: 4_800_000_000_003, type: T.drakeBpc, qty: -1, loc: 4_800_000_000_010, flag: 'Unlocked', me: 1, te: 2 },
    { item: 4_800_000_000_004, type: T.drakeBpc, qty: -1, loc: LOCKED, flag: 'Hangar', me: 4, te: 8 },
  ]);
  // B: the scope_missing fallback, from asset rows alone.
  seedSync(w.db, CHAR_B, { kind: 'blueprints', state: 'scope_missing', lastOkAt: null });
  seedBlueprintAssets(w, CHAR_B, [
    { item: 4_800_000_000_201, type: T.drakeBpc, qty: 1, copy: true, singleton: true, root: UNREACHED },
    { item: 4_800_000_000_202, type: T.drakeBpc, qty: 1, copy: true, singleton: true, root: FOREIGN_SHIP },
    { item: 4_800_000_000_203, type: T.drakeBpc, qty: 1, copy: true, singleton: true, root: JITA },
  ]);
  w.db.raw.prepare(`UPDATE asset SET root_type = 'unknown' WHERE owner_char_id = ? AND root_id = ?`).run(CHAR_B, UNREACHED);
  w.db.raw.prepare(`UPDATE asset SET root_type = 'item' WHERE owner_char_id = ? AND root_id = ?`).run(CHAR_B, FOREIGN_SHIP);
  const a = await ok(industryCall(w, 'blueprints', {}));
  assert.deepEqual(a.rows.map((r: { ownerKey: string; placeId: number }) => [r.ownerKey, r.placeId]), [[String(CHAR_B), JITA]]);
  const json = JSON.stringify(a);
  for (const id of [UNREACHED, FOREIGN_SHIP, LOCKED]) assert.ok(!json.includes(String(id)), `${id} leaked`);
});

test('D11 a Hangar blueprint with no asset rows answers its location only when it is a station or an ok structure; a container id is dropped', async () => {
  const w = await industryWorld();
  const CONTAINER = 4_800_000_000_301, KEEP = 1_035_000_000_301, LOCKED = 1_035_000_000_302;
  const st = w.db.raw.prepare(`INSERT INTO structure (owner_char_id, structure_id, state, name, system_id, type_id, fetched_at, retry_at) VALUES (?, ?, ?, NULL, NULL, NULL, ?, ?)`);
  st.run(CHAR_A, KEEP, 'ok', T0, T0 + HOUR);
  st.run(CHAR_A, LOCKED, 'forbidden', T0, T0 + HOUR);
  seedBlueprints(w.db, CHAR_A, [
    { item: 4_800_000_000_311, type: T.drakeBpc, qty: -1, loc: CONTAINER, flag: 'Hangar', me: 1, te: 2 },
    { item: 4_800_000_000_312, type: T.drakeBpc, qty: -1, loc: JITA, flag: 'Hangar', me: 2, te: 4 },
    { item: 4_800_000_000_313, type: T.drakeBpc, qty: -1, loc: KEEP, flag: 'Hangar', me: 3, te: 6 },
    { item: 4_800_000_000_314, type: T.drakeBpc, qty: -1, loc: LOCKED, flag: 'Hangar', me: 4, te: 8 },
  ]);
  const a = await ok(industryCall(w, 'blueprints', {}, { ctx: ctxOf([CHAR_A]) }));
  assert.deepEqual(a.rows.map((r: { me: number; placeId: number }) => [r.me, r.placeId]).sort((x: number[], y: number[]) => x[0]! - y[0]!), [[2, JITA], [3, KEEP]]);
  for (const id of [CONTAINER, LOCKED]) assert.ok(!JSON.stringify(a).includes(String(id)), `${id} leaked`);
});
