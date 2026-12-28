// Corporation rows in `assets.stock` and `assets.industry`.
// A corporation is in scope when a counted character is its member (corp_link), the corporation is no NPC corporation, `shareCorp` is the boolean true
// and Assets holds an ok snapshot of the method's corp kind (`corp_assets`, `corp_blueprints`, `corp_jobs`: sync_state.subject_id = the corporation).
// Only the rows of the reader that took that snapshot are read; the reader's id never reaches an answer. A call with `holders` holding 'corp' gets the
// `corp` marker ('shared', 'sharing-off', 'none'), an answer and never an error; without 'corp' there is no marker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FakeDb } from './fakes/db.js';
import { T } from './fixtures/packs.js';
import { CHAR_A, CHAR_B, HOUR, JITA, T0 } from './fixtures/worth.js';
import { NOW, ctxOf } from './helpers/owned.js';
import { CORP_GRANTED, corpPermissions, itemIds, scanStock, seedStock, stockCall, stockWorld } from './helpers/stock.js';
import type { PermissionsPort } from '../src/ports.js';
import { industryCall, industryWorld, seedBlueprints, seedJobs } from './helpers/industry.js';
import { CORP_MAX_AGE_MS, CORP_MAX_SKEW_MS, KIND_SCOPE, corpMarker, corpPart, corpScopeFor, type CorpGate } from '../src/service/corp-scope.js';
import type { NamedQuery } from '../src/store/queries.js';

const ok = (p: Promise<unknown>): Promise<any> => p;
const AMARR_STATION = 60008494;
const CORP = 98_000_001;
const CORP_KEY = `corp-${CORP}`;
const NPC_CORP = 1_000_125;
const OFFICE = 1_600_000_000_001; // the corporation's office item in Jita
const OFFICE_AMARR = 1_600_000_000_002;
const OFFICE_TYPE = 27;
const BOTH = ['char', 'corp'];
/** The gate of a call at NOW with every corporation scope granted. */
const GATE: CorpGate = { now: NOW, granted: new Set(CORP_GRANTED) };

/** A corp_link row: `owner` is a member of `corp`; `reader` marks the stored reader. */
function link(db: FakeDb, owner: number, corp: number, reader = false): void {
  db.raw.prepare('INSERT INTO corp_link (owner_char_id, corporation_id, is_reader, roles, roles_checked_at) VALUES (?, ?, ?, ?, ?)')
    .run(owner, corp, reader ? 1 : 0, JSON.stringify(['Director', 'Factory_Manager']), T0);
}
/**
 * A sync_state row of a corporation kind, read by `reader`. `lastOkAt: null`: a run that never succeeded. The reader's own `roles` row is seeded ok
 * when it has none (a real reader always has one: the sync reads the roles before any corporation kind); rolesSync replaces it.
 */
function corpSync(db: FakeDb, reader: number, corp: number, kind: string, lastOkAt: number | null = T0 - HOUR): void {
  db.raw.prepare(`INSERT OR REPLACE INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, last_try_at, data_as_of, fails)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`).run(reader, kind, corp, lastOkAt === null ? 'error' : 'ok', T0 + HOUR, lastOkAt, T0, lastOkAt);
  db.raw.prepare(`INSERT OR IGNORE INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, last_try_at, data_as_of, fails)
    VALUES (?, 'roles', ?, 'ok', ?, ?, ?, ?, 0)`).run(reader, reader, T0 + HOUR, T0, T0, T0);
}
/** Sets the state of a corporation kind's sync_state row (a later run's outcome; `last_ok_at` keeps the old snapshot's time). */
function corpSyncState(db: FakeDb, reader: number, corp: number, kind: string, state: string): void {
  db.raw.prepare('UPDATE sync_state SET state = ? WHERE owner_char_id = ? AND kind = ? AND subject_id = ?').run(state, reader, kind, corp);
}
/** The office in Jita with 1000 tritanium in division 3 and a drake in division 1 (container content: a parent flag), read by `reader`. */
function seedCorpAssets(db: FakeDb, reader: number, corp = CORP): void {
  seedStock(db, reader, [
    { item: OFFICE, type: OFFICE_TYPE, qty: 1, root: JITA, flag: 'OfficeFolder', holderKind: 'corp', holderId: corp },
    { item: 1_600_000_000_101, type: T.tritanium, qty: 1000, root: JITA, parent: OFFICE, flag: 'CorpSAG3', holderKind: 'corp', holderId: corp },
    { item: 1_600_000_000_102, type: T.tritanium, qty: 5, root: JITA, parent: OFFICE, flag: 'CorpSAG1', holderKind: 'corp', holderId: corp },
  ]);
}
const charRow = (owner: number, quantity: number) => ({ typeId: T.tritanium, placeId: JITA, holder: 'char', ownerKey: String(owner), flagClass: 'hangar', quantity });
const corpRow = (division: number, quantity: number, key = CORP_KEY) => ({ typeId: T.tritanium, placeId: JITA, holder: 'corp', ownerKey: key, flagClass: `corp-division-${division}`, quantity });

/** A stock world: A and B each hold 100 tritanium in Jita; A is a member and the reader of CORP, whose assets are synced. */
async function corpStock(settings: Record<string, unknown> = { shareStock: true, shareCorp: true }) {
  const w = await stockWorld({ settings });
  seedStock(w.db, CHAR_A, [{ item: 11, type: T.tritanium, qty: 100, root: JITA }]);
  seedStock(w.db, CHAR_B, [{ item: 12, type: T.tritanium, qty: 100, root: JITA }]);
  link(w.db, CHAR_A, CORP, true);
  corpSync(w.db, CHAR_A, CORP, 'corp_assets');
  seedCorpAssets(w.db, CHAR_A);
  return w;
}

test('CP1 stockAt: shareCorp true plus an ok corp_assets snapshot gives corp rows (holder corp, ownerKey corp-<id>, corp-division-N) after the char rows', async () => {
  const w = await corpStock();
  const a = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: BOTH }));
  assert.equal(a.corp, 'shared');
  assert.deepEqual(a.rows, [charRow(CHAR_A, 100), charRow(CHAR_B, 100), corpRow(1, 5), corpRow(3, 1000)]);
  assert.equal(a.asOf, T0 - HOUR, 'the oldest snapshot: the corp one');
  assert.deepEqual(scanStock(a, 'stockAt', itemIds(w.db)), []);
  // holders ['corp'] alone: only the corp rows.
  const c = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: ['corp'] }));
  assert.deepEqual(c.rows, [corpRow(1, 5), corpRow(3, 1000)]);
  assert.equal(c.corp, 'shared');
});

test('CP1 blueprints: corp blueprints answer at the root of the corporation asset they sit in; one whose place is not stored is dropped', async () => {
  const w = await industryWorld({ settings: { shareIndustry: true, shareCorp: true } });
  link(w.db, CHAR_A, CORP, true);
  corpSync(w.db, CHAR_A, CORP, 'corp_blueprints');
  corpSync(w.db, CHAR_A, CORP, 'corp_assets', T0 - 2 * HOUR);
  seedStock(w.db, CHAR_A, [{ item: OFFICE, type: OFFICE_TYPE, qty: 1, root: JITA, flag: 'OfficeFolder', holderKind: 'corp', holderId: CORP }]);
  seedBlueprints(w.db, CHAR_A, [
    { item: 501, type: T.drakeBpc, qty: -1, loc: JITA },
    { item: 601, type: T.drakeBpc, qty: -2, runs: 7, me: 10, te: 20, loc: OFFICE, flag: 'CorpSAG2', holderKind: 'corp', holderId: CORP },
    { item: 602, type: T.drakeBpc, qty: -1, loc: 1_600_000_009_999, flag: 'CorpSAG2', holderKind: 'corp', holderId: CORP },
    { item: 603, type: T.drakeBpc, qty: -1, loc: JITA, flag: 'Hangar', holderKind: 'corp', holderId: CORP },
  ]);
  const a = await ok(industryCall(w, 'blueprints', { holders: BOTH }));
  assert.equal(a.corp, 'shared');
  assert.deepEqual(a.rows.map((r: any) => [r.holder, r.ownerKey, r.kind, r.runs, r.me, r.placeId, r.itemKey]), [
    ['char', String(CHAR_A), 'original', null, 0, JITA, 'b1'],
    ['corp', CORP_KEY, 'copy', 7, 10, JITA, 'b2'],
  ]);
  assert.equal(a.asOf, T0 - 2 * HOUR, 'the corp place comes from the corp asset snapshot');
  const json = JSON.stringify(a);
  for (const id of [OFFICE, 601, 602, 603, 1_600_000_009_999]) assert.ok(!json.includes(String(id)), `${id} leaked`);
});

test('CP2 shareCorp true with no ok snapshot gives corp none and the char rows unchanged, for corp_assets, corp_blueprints and corp_jobs', async () => {
  for (const lastOk of ['absent', null] as const) {
    const w = await stockWorld({ settings: { shareStock: true, shareCorp: true } });
    seedStock(w.db, CHAR_A, [{ item: 11, type: T.tritanium, qty: 100, root: JITA }]);
    link(w.db, CHAR_A, CORP, true);
    seedCorpAssets(w.db, CHAR_A);
    if (lastOk === null) corpSync(w.db, CHAR_A, CORP, 'corp_assets', null);
    corpSync(w.db, CHAR_A, CORP, 'corp_jobs'); // another kind's snapshot does not count
    const charOnly = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }));
    const a = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: BOTH }));
    assert.equal(a.corp, 'none');
    assert.deepEqual(a.rows, charOnly.rows);
    assert.equal(a.asOf, charOnly.asOf);
    const p = await ok(stockCall(w, 'places', { holders: BOTH }));
    assert.equal(p.corp, 'none');
  }
  const i = await industryWorld({ settings: { shareIndustry: true, shareCorp: true } });
  link(i.db, CHAR_A, CORP, true);
  corpSync(i.db, CHAR_A, CORP, 'corp_assets');
  corpSync(i.db, CHAR_A, CORP, 'corp_blueprints', null);
  seedStock(i.db, CHAR_A, [{ item: OFFICE, type: OFFICE_TYPE, qty: 1, root: JITA, flag: 'OfficeFolder', holderKind: 'corp', holderId: CORP }]);
  seedBlueprints(i.db, CHAR_A, [
    { item: 501, type: T.drakeBpc, qty: -1, loc: JITA },
    { item: 601, type: T.drakeBpc, qty: -1, loc: OFFICE, flag: 'CorpSAG2', holderKind: 'corp', holderId: CORP },
  ]);
  seedJobs(i.db, CHAR_A, [{ job: 1, activity: 1, status: 'active' }, { job: 2, activity: 1, status: 'active', holderId: CORP }]);
  const bpChar = await ok(industryCall(i, 'blueprints', {}));
  const bp = await ok(industryCall(i, 'blueprints', { holders: BOTH }));
  assert.equal(bp.corp, 'none');
  assert.deepEqual(bp.rows, bpChar.rows);
  const jobsChar = await ok(industryCall(i, 'jobs', {}));
  const jobs = await ok(industryCall(i, 'jobs', { holders: BOTH }));
  assert.equal(jobs.corp, 'none');
  assert.deepEqual(jobs.rows, jobsChar.rows);
  assert.deepEqual(jobs.rows.map((r: any) => r.jobId), [1]);
});

test('CP3 shareCorp missing or false gives corp sharing-off and no corp rows, never an error; turning it on gives rows on the next call', async () => {
  for (const settings of [{ shareStock: true }, { shareStock: true, shareCorp: false }, { shareStock: true, shareCorp: 'true' }]) {
    const w = await corpStock(settings);
    const a = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: BOTH }));
    assert.equal(a.corp, 'sharing-off');
    assert.deepEqual(a.rows, [charRow(CHAR_A, 100), charRow(CHAR_B, 100)]);
    assert.equal(a.asOf, T0, 'the corp snapshot does not age an answer without corp rows');
    const p = await ok(stockCall(w, 'places', { holders: ['corp'] }));
    assert.deepEqual(p, { asOf: T0, places: [], corp: 'sharing-off' });
    w.settings.set('shareCorp', true);
    const b = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: BOTH }));
    assert.equal(b.corp, 'shared');
    assert.equal(b.rows.length, 4);
  }
  const i = await industryWorld({ settings: { shareIndustry: true } });
  link(i.db, CHAR_A, CORP, true);
  corpSync(i.db, CHAR_A, CORP, 'corp_jobs');
  seedJobs(i.db, CHAR_A, [{ job: 2, activity: 1, status: 'active', holderId: CORP }]);
  assert.deepEqual(await ok(industryCall(i, 'jobs', { holders: ['corp'] })), { asOf: T0, rows: [], corp: 'sharing-off' });
  assert.deepEqual(await ok(industryCall(i, 'blueprints', { holders: ['corp'] })), { asOf: T0, rows: [], corp: 'sharing-off' });
  i.settings.set('shareCorp', true);
  assert.deepEqual((await ok(industryCall(i, 'jobs', { holders: ['corp'] }))).rows.map((r: any) => r.jobId), [2]);
  assert.deepEqual(i.logs.filter((l) => !l.endsWith(' ok')), []);
});

test('CP4 holders omitted (or char only) means no corp rows and no corp key', async () => {
  const w = await corpStock();
  for (const params of [{ typeIds: [T.tritanium] }, { typeIds: [T.tritanium], holders: ['char'] }]) {
    const a = await ok(stockCall(w, 'stockAt', params));
    assert.equal('corp' in a, false);
    assert.deepEqual(a.rows, [charRow(CHAR_A, 100), charRow(CHAR_B, 100)]);
  }
  const p = await ok(stockCall(w, 'places', {}));
  assert.equal('corp' in p, false);
  const i = await industryWorld({ settings: { shareIndustry: true, shareCorp: true } });
  link(i.db, CHAR_A, CORP, true);
  corpSync(i.db, CHAR_A, CORP, 'corp_jobs');
  seedJobs(i.db, CHAR_A, [{ job: 2, activity: 1, status: 'active', holderId: CORP }]);
  for (const m of ['blueprints', 'jobs'] as const) {
    const a = await ok(industryCall(i, m, {}));
    assert.equal('corp' in a, false);
    assert.deepEqual(a.rows, []);
  }
});

test('CP5 a corporation whose only member left the ctx or the host list gives no rows', async () => {
  const w = await corpStock();
  const onlyB = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: BOTH }, { ctx: ctxOf([CHAR_B]) }));
  assert.equal(onlyB.corp, 'none');
  assert.deepEqual(onlyB.rows, [charRow(CHAR_B, 100)]);
  w.characters.set([{ id: CHAR_B, name: 'B' }]);
  const gone = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: BOTH }));
  assert.equal(gone.corp, 'none');
  assert.deepEqual(gone.rows, [charRow(CHAR_B, 100)]);
  const p = await ok(stockCall(w, 'places', { holders: ['corp'] }));
  assert.deepEqual(p.places, []);
});

test('CP6 after a reader change only the new reader rows are answered; the reader id never appears', async () => {
  const w = await stockWorld({ settings: { shareStock: true, shareCorp: true } });
  link(w.db, CHAR_A, CORP);
  link(w.db, CHAR_B, CORP, true);
  // The old reader A's sync_state is gone (corpJobRowDeletes) but a stale row of its old snapshot is left: it never counts.
  seedStock(w.db, CHAR_A, [{ item: 1_600_000_000_201, type: T.tritanium, qty: 77, root: JITA, flag: 'CorpSAG4', holderKind: 'corp', holderId: CORP }]);
  corpSync(w.db, CHAR_B, CORP, 'corp_assets');
  seedCorpAssets(w.db, CHAR_B);
  const a = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: BOTH }, { ctx: ctxOf([CHAR_A]) }));
  assert.equal(a.corp, 'shared');
  assert.deepEqual(a.rows, [corpRow(1, 5), corpRow(3, 1000)]);
  assert.ok(!JSON.stringify(a).includes(String(CHAR_B)), 'the reader is never named');
  assert.deepEqual(scanStock(a, 'stockAt', new Set([...itemIds(w.db), CHAR_B])), []);
  const p = await ok(stockCall(w, 'places', { holders: BOTH }, { ctx: ctxOf([CHAR_A]) }));
  assert.ok(!JSON.stringify(p).includes(String(CHAR_B)));
  assert.deepEqual(scanStock(p, 'places', new Set([...itemIds(w.db), CHAR_B])), []);
  // Jobs: the reader B stored the corp jobs; A is counted alone.
  const i = await industryWorld({ settings: { shareIndustry: true, shareCorp: true } });
  link(i.db, CHAR_A, CORP);
  link(i.db, CHAR_B, CORP, true);
  corpSync(i.db, CHAR_B, CORP, 'corp_jobs');
  seedJobs(i.db, CHAR_A, [{ job: 3, activity: 1, status: 'active', holderId: CORP }]); // the old reader's leftover
  seedJobs(i.db, CHAR_B, [{ job: 4, activity: 1, status: 'active', holderId: CORP, installer: CHAR_B }]);
  const j = await ok(industryCall(i, 'jobs', { holders: ['corp'] }, { ctx: ctxOf([CHAR_A]) }));
  assert.deepEqual(j.rows.map((r: any) => [r.jobId, r.ownerKey, r.installedByCountedCharacter]), [[4, CORP_KEY, false]]);
  assert.ok(!JSON.stringify(j).includes(String(CHAR_B)));
});

test('CP7 an NPC corporation is never in scope', async () => {
  const w = await stockWorld({ settings: { shareStock: true, shareCorp: true } });
  link(w.db, CHAR_A, NPC_CORP, true);
  corpSync(w.db, CHAR_A, NPC_CORP, 'corp_assets');
  seedCorpAssets(w.db, CHAR_A, NPC_CORP);
  const a = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: BOTH }));
  assert.equal(a.corp, 'none');
  assert.deepEqual(a.rows, []);
  const i = await industryWorld({ settings: { shareIndustry: true, shareCorp: true } });
  link(i.db, CHAR_A, NPC_CORP, true);
  corpSync(i.db, CHAR_A, NPC_CORP, 'corp_jobs');
  seedJobs(i.db, CHAR_A, [{ job: 5, activity: 1, status: 'active', holderId: NPC_CORP }]);
  const j = await ok(industryCall(i, 'jobs', { holders: ['corp'] }));
  assert.deepEqual([j.corp, j.rows], ['none', []]);
});

test('CP8 corp jobs: installedByCountedCharacter is true iff the installer is a counted character', async () => {
  const i = await industryWorld({ settings: { shareIndustry: true, shareCorp: true } });
  link(i.db, CHAR_A, CORP, true);
  link(i.db, CHAR_B, CORP);
  corpSync(i.db, CHAR_A, CORP, 'corp_jobs', T0 - 3 * HOUR);
  seedJobs(i.db, CHAR_A, [
    { job: 1, activity: 1, status: 'active' },
    { job: 41, activity: 1, status: 'active', holderId: CORP, installer: CHAR_A },
    { job: 42, activity: 1, status: 'active', holderId: CORP, installer: CHAR_B },
    { job: 43, activity: 1, status: 'active', holderId: CORP, installer: 123_456 },
  ]);
  const both = await ok(industryCall(i, 'jobs', { holders: BOTH }));
  assert.equal(both.corp, 'shared');
  assert.equal(both.asOf, T0 - 3 * HOUR);
  assert.deepEqual(both.rows.map((r: any) => [r.jobId, r.holder, r.ownerKey, r.installedByCountedCharacter]), [
    [1, 'char', String(CHAR_A), true], [41, 'corp', CORP_KEY, true], [42, 'corp', CORP_KEY, true], [43, 'corp', CORP_KEY, false],
  ]);
  const onlyA = await ok(industryCall(i, 'jobs', { holders: ['corp'] }, { ctx: ctxOf([CHAR_A]) }));
  assert.deepEqual(onlyA.rows.map((r: any) => [r.jobId, r.installedByCountedCharacter]), [[41, true], [42, false], [43, false]]);
  assert.ok(!JSON.stringify(onlyA).includes('cost'));
});

test('CP8-installerId (1.1.0, K2.7): a corp job row carries installerId iff its installer is a counted character; a char row never does', async () => {
  const i = await industryWorld({ settings: { shareIndustry: true, shareCorp: true } });
  link(i.db, CHAR_A, CORP, true);
  link(i.db, CHAR_B, CORP);
  corpSync(i.db, CHAR_A, CORP, 'corp_jobs', T0 - 3 * HOUR);
  seedJobs(i.db, CHAR_A, [
    { job: 1, activity: 1, status: 'active' },
    { job: 41, activity: 1, status: 'active', holderId: CORP, installer: CHAR_A },
    { job: 42, activity: 1, status: 'active', holderId: CORP, installer: CHAR_B },
    { job: 43, activity: 1, status: 'active', holderId: CORP, installer: 123_456 },
  ]);
  const both = await ok(industryCall(i, 'jobs', { holders: BOTH }));
  assert.deepEqual(both.rows.map((r: any) => [r.jobId, 'installerId' in r ? r.installerId : 'none']), [[1, 'none'], [41, CHAR_A], [42, CHAR_B], [43, 'none']]);
  assert.ok(!JSON.stringify(both).includes('123456'), 'an installer outside the counted characters never reaches the answer');
  // CHAR_B leaves the ctx: its job keeps its row but loses its installerId.
  const onlyA = await ok(industryCall(i, 'jobs', { holders: ['corp'] }, { ctx: ctxOf([CHAR_A]) }));
  assert.deepEqual(onlyA.rows.map((r: any) => [r.jobId, 'installerId' in r ? r.installerId : 'none']), [[41, CHAR_A], [42, 'none'], [43, 'none']]);
});

test('CP1-asOfByOwner (1.1.0, K2.7): with corp rows read, asOfByOwner holds corp-<id> at that snapshot beside each counted character; the reader id is no key of its own', async () => {
  const w = await corpStock();
  const a = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: BOTH }));
  assert.equal(a.corp, 'shared');
  assert.deepEqual(a.asOfByOwner, { [String(CHAR_A)]: T0, [String(CHAR_B)]: T0, [CORP_KEY]: T0 - HOUR });
  assert.equal(a.asOf, T0 - HOUR);
  assert.deepEqual(scanStock(a, 'stockAt', itemIds(w.db)), []);
  // Corp off: no corp key.
  const off = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }));
  assert.deepEqual(off.asOfByOwner, { [String(CHAR_A)]: T0, [String(CHAR_B)]: T0 });
});

test('CP9 places: holderKinds char+corp for a station holding both, corp alone for an office only, only under CP1 conditions', async () => {
  const w = await corpStock();
  seedStock(w.db, CHAR_A, [{ item: OFFICE_AMARR, type: OFFICE_TYPE, qty: 1, root: AMARR_STATION, flag: 'OfficeFolder', holderKind: 'corp', holderId: CORP }]);
  const p = await ok(stockCall(w, 'places', { holders: BOTH }));
  assert.equal(p.corp, 'shared');
  assert.deepEqual(p.places.map((x: any) => [x.placeId, x.holderKinds]), [[JITA, ['char', 'corp']], [AMARR_STATION, ['corp']]]);
  assert.deepEqual(scanStock(p, 'places', itemIds(w.db)), []);
  const c = await ok(stockCall(w, 'places', { holders: ['corp'] }));
  assert.deepEqual(c.places.map((x: any) => [x.placeId, x.holderKinds]), [[JITA, ['corp']], [AMARR_STATION, ['corp']]]);
  const charOnly = await ok(stockCall(w, 'places', { holders: ['char'] }));
  assert.deepEqual(charOnly.places.map((x: any) => [x.placeId, x.holderKinds]), [[JITA, ['char']]]);
  w.settings.set('shareCorp', false);
  const off = await ok(stockCall(w, 'places', { holders: BOTH }));
  assert.deepEqual(off.places.map((x: any) => [x.placeId, x.holderKinds]), [[JITA, ['char']]]);
  assert.equal(off.corp, 'sharing-off');
});

test('CP10 a reader whose kind is now no_role stops serving: its old snapshot gives corp none and no corp rows; a new reader beside it serves', async () => {
  const w = await corpStock();
  corpSyncState(w.db, CHAR_A, CORP, 'corp_assets', 'no_role');
  const charOnly = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium] }));
  const a = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: BOTH }));
  assert.equal(a.corp, 'none');
  assert.deepEqual(a.rows, [charRow(CHAR_A, 100), charRow(CHAR_B, 100)]);
  assert.equal(a.asOf, charOnly.asOf, 'the refused snapshot does not age the answer');
  const p = await ok(stockCall(w, 'places', { holders: ['corp'] }));
  assert.deepEqual([p.corp, p.places], ['none', []]);
  const i = await industryWorld({ settings: { shareIndustry: true, shareCorp: true } });
  link(i.db, CHAR_A, CORP, true);
  corpSync(i.db, CHAR_A, CORP, 'corp_jobs');
  corpSyncState(i.db, CHAR_A, CORP, 'corp_jobs', 'no_role');
  seedJobs(i.db, CHAR_A, [{ job: 2, activity: 1, status: 'active', holderId: CORP }]);
  const j = await ok(industryCall(i, 'jobs', { holders: ['corp'] }));
  assert.deepEqual([j.corp, j.rows], ['none', []]);
  // The former reader A keeps its no_role row (the 6 h memory); the new reader B holds an ok snapshot: B's pair answers.
  link(w.db, CHAR_B, CORP);
  corpSync(w.db, CHAR_B, CORP, 'corp_assets', T0 - 2 * HOUR);
  const s = await corpScopeFor(w.store, [CHAR_A, CHAR_B], 'corp_assets', GATE);
  assert.deepEqual(s.pairs, [{ corp: CORP, reader: CHAR_B, at: T0 - 2 * HOUR }]);
  assert.equal(s.asOf, T0 - 2 * HOUR);
});

test('CP11 blueprints: a corp_blueprints snapshot without any corp_assets snapshot to place it gives corp none, not shared with zero rows', async () => {
  const w = await industryWorld({ settings: { shareIndustry: true, shareCorp: true } });
  link(w.db, CHAR_A, CORP, true);
  corpSync(w.db, CHAR_A, CORP, 'corp_blueprints', T0 - 5 * HOUR);
  seedStock(w.db, CHAR_A, [{ item: OFFICE, type: OFFICE_TYPE, qty: 1, root: JITA, flag: 'OfficeFolder', holderKind: 'corp', holderId: CORP }]);
  seedBlueprints(w.db, CHAR_A, [
    { item: 501, type: T.drakeBpc, qty: -1, loc: JITA },
    { item: 601, type: T.drakeBpc, qty: -1, loc: OFFICE, flag: 'CorpSAG2', holderKind: 'corp', holderId: CORP },
  ]);
  const charOnly = await ok(industryCall(w, 'blueprints', {}));
  const a = await ok(industryCall(w, 'blueprints', { holders: BOTH }));
  assert.equal(a.corp, 'none');
  assert.deepEqual(a.rows, charOnly.rows);
  assert.equal(a.asOf, charOnly.asOf, 'an unplaceable corp snapshot does not age the answer');
  const c = await ok(industryCall(w, 'blueprints', { holders: ['corp'] }));
  assert.deepEqual([c.corp, c.rows], ['none', []]);
  // A corp_assets snapshot of the same corporation turns it on.
  corpSync(w.db, CHAR_A, CORP, 'corp_assets');
  const on = await ok(industryCall(w, 'blueprints', { holders: ['corp'] }));
  assert.deepEqual([on.corp, on.rows.length, on.asOf], ['shared', 1, T0 - 5 * HOUR]);
});

test('CP12 reader tie-break: the stored reader beats a newer snapshot of another member; among non-stored readers the newest snapshot wins', async () => {
  for (const [olderFirst, label] of [[true, 'seeded oldest first'], [false, 'seeded newest first']] as const) {
    const w = await stockWorld({ settings: { shareStock: true, shareCorp: true } });
    link(w.db, CHAR_A, CORP, true);
    link(w.db, CHAR_B, CORP);
    const seeds: [number, number][] = olderFirst ? [[CHAR_A, T0 - 3 * HOUR], [CHAR_B, T0 - HOUR]] : [[CHAR_B, T0 - HOUR], [CHAR_A, T0 - 3 * HOUR]];
    for (const [r, at] of seeds) corpSync(w.db, r, CORP, 'corp_assets', at);
    const s = await corpScopeFor(w.store, [CHAR_A, CHAR_B], 'corp_assets', GATE);
    assert.deepEqual(s.pairs, [{ corp: CORP, reader: CHAR_A, at: T0 - 3 * HOUR }], `stored reader wins (${label})`);
    // No stored reader: the newest snapshot, in either seed order.
    w.db.raw.prepare('UPDATE corp_link SET is_reader = 0').run();
    const n = await corpScopeFor(w.store, [CHAR_A, CHAR_B], 'corp_assets', GATE);
    assert.deepEqual(n.pairs, [{ corp: CORP, reader: CHAR_B, at: T0 - HOUR }], `newest wins (${label})`);
  }
});

test('CP13 corpPart: only the boolean true reads the corporation store; any other shareCorp is sharing-off with no store read', async () => {
  const w = await corpStock();
  let reads = 0;
  const counting = { all: (q: NamedQuery) => { reads += 1; return w.store.all(q); } };
  for (const shareCorp of [undefined, false, 'true', 1, {}, [true]]) {
    const settings = shareCorp === undefined ? {} : { shareCorp };
    assert.deepEqual(await corpPart(counting, settings, BOTH, [CHAR_A], 'corp_assets', GATE), { marker: 'sharing-off', scope: null }, String(shareCorp));
    assert.equal(corpMarker(settings, { pairs: [{ corp: CORP, reader: CHAR_A, at: T0 }] }), 'sharing-off');
  }
  assert.equal(reads, 0, 'no store read without the boolean true');
  assert.equal(await corpPart(counting, { shareCorp: true }, ['char'], [CHAR_A], 'corp_assets', GATE), null);
  assert.equal(reads, 0, 'no store read without corp in holders');
  const on = await corpPart(counting, { shareCorp: true }, BOTH, [CHAR_A], 'corp_assets', GATE);
  assert.equal(on?.marker, 'shared');
  assert.ok(reads > 0);
});

test('CP14 corp blueprints: only an asset row places one; CorpDeliveries at a station without its asset row is dropped, with it placed at its root', async () => {
  const w = await industryWorld({ settings: { shareIndustry: true, shareCorp: true } });
  link(w.db, CHAR_A, CORP, true);
  corpSync(w.db, CHAR_A, CORP, 'corp_blueprints');
  corpSync(w.db, CHAR_A, CORP, 'corp_assets');
  seedStock(w.db, CHAR_A, [{ item: 701, type: T.drakeBpc, qty: 1, root: AMARR_STATION, flag: 'CorpDeliveries', holderKind: 'corp', holderId: CORP }]);
  seedBlueprints(w.db, CHAR_A, [
    { item: 700, type: T.drakeBpc, qty: -1, loc: JITA, flag: 'CorpDeliveries', holderKind: 'corp', holderId: CORP },
    { item: 702, type: T.drakeBpc, qty: -1, loc: JITA, flag: 'AssetSafety', holderKind: 'corp', holderId: CORP },
    { item: 703, type: T.drakeBpc, qty: -1, loc: JITA, flag: 'Hangar', holderKind: 'corp', holderId: CORP },
    { item: 701, type: T.drakeBpc, qty: -1, me: 7, loc: AMARR_STATION, flag: 'CorpDeliveries', holderKind: 'corp', holderId: CORP },
  ]);
  const a = await ok(industryCall(w, 'blueprints', { holders: ['corp'] }));
  assert.deepEqual(a.rows.map((r: any) => [r.ownerKey, r.me, r.placeId]), [[CORP_KEY, 7, AMARR_STATION]]);
});

// A corporation root of type 'unknown' (an unreached container) or an unresolved 'item' (a ship parked in another player's carrier)
// is never a placeId or a place, in stock rows, places and blueprints alike.
test('CP15 D11 corp roots: unknown, unresolved and forbidden item roots are never answered; an ok structure root is', async () => {
  const UNREACHED = 1_600_000_100_001, FOREIGN_SHIP = 1_600_000_100_002, STRUCT = 1_035_000_000_777;
  const w = await corpStock();
  w.db.raw.prepare(`INSERT INTO structure (owner_char_id, structure_id, state, name, system_id, type_id, fetched_at, retry_at) VALUES (?, ?, 'ok', 'Corp Keep', 30000142, 35832, ?, ?)`)
    .run(CHAR_A, STRUCT, T0, T0 + HOUR);
  const forbid = (db: typeof w.db) => db.raw.prepare(`INSERT INTO structure (owner_char_id, structure_id, state, name, system_id, type_id, fetched_at, retry_at) VALUES (?, ?, 'forbidden', NULL, NULL, NULL, ?, ?)`)
    .run(CHAR_A, FOREIGN_SHIP, T0, T0 + HOUR); // a 403 on a foreign ship id is no place
  forbid(w.db);
  const corpSeed = { holderKind: 'corp' as const, holderId: CORP };
  seedStock(w.db, CHAR_A, [
    { item: 1_600_000_100_101, type: T.tritanium, qty: 11, root: UNREACHED, rootType: 'unknown', flag: 'CorpSAG1', ...corpSeed },
    { item: 1_600_000_100_102, type: T.tritanium, qty: 12, root: FOREIGN_SHIP, rootType: 'item', flag: 'CorpSAG1', ...corpSeed },
    { item: 1_600_000_100_103, type: T.tritanium, qty: 13, root: STRUCT, rootType: 'item', flag: 'CorpSAG1', ...corpSeed },
  ]);
  const a = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: ['corp'] }));
  assert.deepEqual(a.rows.map((r: any) => [r.placeId, r.quantity]), [[JITA, 5], [JITA, 1000], [STRUCT, 13]]);
  const p = await ok(stockCall(w, 'places', { holders: ['corp'] }));
  assert.deepEqual(p.places.map((x: any) => x.placeId), [JITA, STRUCT]);
  for (const id of [UNREACHED, FOREIGN_SHIP]) for (const ans of [a, p]) assert.ok(!JSON.stringify(ans).includes(String(id)), `${id} leaked`);

  const i = await industryWorld({ settings: { shareIndustry: true, shareCorp: true } });
  link(i.db, CHAR_A, CORP, true);
  corpSync(i.db, CHAR_A, CORP, 'corp_blueprints');
  corpSync(i.db, CHAR_A, CORP, 'corp_assets');
  seedStock(i.db, CHAR_A, [
    { item: 801, type: T.drakeBpc, qty: 1, root: UNREACHED, rootType: 'unknown', flag: 'CorpSAG2', ...corpSeed },
    { item: 802, type: T.cargoContainer, qty: 1, root: FOREIGN_SHIP, rootType: 'item', flag: 'CorpSAG2', ...corpSeed },
    { item: 804, type: T.drakeBpc, qty: 1, root: STRUCT, rootType: 'item', flag: 'CorpSAG2', ...corpSeed },
  ]);
  i.db.raw.prepare(`INSERT INTO structure (owner_char_id, structure_id, state, name, system_id, type_id, fetched_at, retry_at) VALUES (?, ?, 'ok', 'Corp Keep', 30000142, 35832, ?, ?)`)
    .run(CHAR_A, STRUCT, T0, T0 + HOUR);
  forbid(i.db);
  seedBlueprints(i.db, CHAR_A, [
    { item: 801, type: T.drakeBpc, qty: -1, loc: 1_600_000_100_999, flag: 'CorpSAG2', ...corpSeed },
    { item: 803, type: T.drakeBpc, qty: -1, loc: 802, flag: 'CorpSAG2', ...corpSeed },
    { item: 804, type: T.drakeBpc, qty: -1, me: 4, loc: STRUCT, flag: 'CorpSAG2', ...corpSeed },
  ]);
  const b = await ok(industryCall(i, 'blueprints', { holders: ['corp'] }));
  assert.deepEqual(b.rows.map((r: any) => [r.me, r.placeId]), [[4, STRUCT]]);
  for (const id of [UNREACHED, FOREIGN_SHIP]) assert.ok(!JSON.stringify(b).includes(String(id)), `${id} leaked`);
});

// ---- a corporation pair answers only with the corporation scopes granted to the plugin, a sound reader
// (neither the pair's own sync_state row nor the reader's `roles` row in no_role, scope_missing or reauth) and a snapshot at most 24 hours old. The
// pairs are filtered before the reader is chosen, and the corp_assets pair that places corporation blueprints obeys the same rules.

const ROLES_SCOPE = 'esi-characters.read_corporation_roles.v1';
const KIND_SCOPE_OF = {
  corp_assets: 'esi-assets.read_corporation_assets.v1', corp_blueprints: 'esi-corporations.read_blueprints.v1', corp_jobs: 'esi-industry.read_corporation_jobs.v1',
} as const;
type Kind = keyof typeof KIND_SCOPE_OF;
const KINDS: readonly Kind[] = ['corp_assets', 'corp_blueprints', 'corp_jobs'];

/** The `roles` sync_state row of `owner` (its subject is the owner itself) in `state`. */
function rolesSync(db: FakeDb, owner: number, state: string): void {
  db.raw.prepare(`INSERT OR REPLACE INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, last_try_at, data_as_of, fails)
    VALUES (?, 'roles', ?, ?, ?, ?, ?, ?, 0)`).run(owner, owner, state, NOW + HOUR, T0, T0, T0);
}

interface CorpCase {
  /** A fresh permissions port per world; null: the namespace is absent. Default: every corporation scope granted. */
  perms?: () => Pick<PermissionsPort, 'get'> | null;
  /** `last_ok_at` of A's pair of each kind. Default NOW - 2 h. */
  at?: Partial<Record<Kind, number>>;
  /** Runs on each world's db after the seeds. */
  tweak?: (db: FakeDb) => void;
}
type Seen = [marker: string, corpRows: number];
/** stockAt, blueprints and jobs with holders ['corp'] over A (member and stored reader of CORP) holding a snapshot of each kind: each answer's marker and corp row count. */
async function corpAnswers(o: CorpCase = {}): Promise<Record<'stockAt' | 'blueprints' | 'jobs', Seen>> {
  const perms = o.perms === undefined ? {} : { permissions: o.perms() };
  const at = (k: Kind): number => o.at?.[k] ?? NOW - 2 * HOUR;
  const w = await stockWorld({ settings: { shareStock: true, shareCorp: true }, ...perms });
  link(w.db, CHAR_A, CORP, true);
  corpSync(w.db, CHAR_A, CORP, 'corp_assets', at('corp_assets'));
  seedCorpAssets(w.db, CHAR_A);
  o.tweak?.(w.db);
  const i = await industryWorld({ settings: { shareIndustry: true, shareCorp: true }, ...(o.perms === undefined ? {} : { permissions: o.perms() }) });
  link(i.db, CHAR_A, CORP, true);
  for (const k of KINDS) corpSync(i.db, CHAR_A, CORP, k, at(k));
  seedStock(i.db, CHAR_A, [{ item: OFFICE, type: OFFICE_TYPE, qty: 1, root: JITA, flag: 'OfficeFolder', holderKind: 'corp', holderId: CORP }]);
  seedBlueprints(i.db, CHAR_A, [{ item: 601, type: T.drakeBpc, qty: -1, loc: OFFICE, flag: 'CorpSAG2', holderKind: 'corp', holderId: CORP }]);
  seedJobs(i.db, CHAR_A, [{ job: 2, activity: 1, status: 'active', holderId: CORP }]);
  o.tweak?.(i.db);
  const seen = (a: any): Seen => [a.corp, a.rows.filter((r: any) => r.holder === 'corp').length];
  return {
    stockAt: seen(await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: ['corp'] }))),
    blueprints: seen(await ok(industryCall(i, 'blueprints', { holders: ['corp'] }))),
    jobs: seen(await ok(industryCall(i, 'jobs', { holders: ['corp'] }))),
  };
}
const NONE: Record<'stockAt' | 'blueprints' | 'jobs', Seen> = { stockAt: ['none', 0], blueprints: ['none', 0], jobs: ['none', 0] };
const SHARED: Record<'stockAt' | 'blueprints' | 'jobs', Seen> = { stockAt: ['shared', 2], blueprints: ['shared', 1], jobs: ['shared', 1] };

test('CS-scopes-withdrawn: without the corporation scopes granted to the plugin no corporation pair answers; the roles scope alone is not enough', async () => {
  assert.deepEqual(KIND_SCOPE, KIND_SCOPE_OF);
  assert.deepEqual(await corpAnswers(), SHARED, 'control: every scope granted');
  assert.deepEqual(await corpAnswers({ perms: () => corpPermissions([]) }), NONE, 'no corporation scope');
  assert.deepEqual(await corpAnswers({ perms: () => corpPermissions([ROLES_SCOPE]) }), NONE, 'the roles scope alone');
  assert.deepEqual(await corpAnswers({ perms: () => corpPermissions(CORP_GRANTED.filter((s) => s !== ROLES_SCOPE)) }), NONE, 'every kind scope without the roles scope');
  // One kind's scope withdrawn: that kind stops; corp_assets also stops the blueprints, whose places it gives.
  const without = (k: Kind) => ({ perms: () => corpPermissions(CORP_GRANTED.filter((s) => s !== KIND_SCOPE_OF[k])) });
  assert.deepEqual(await corpAnswers(without('corp_assets')), { ...SHARED, stockAt: ['none', 0], blueprints: ['none', 0] });
  assert.deepEqual(await corpAnswers(without('corp_blueprints')), { ...SHARED, blueprints: ['none', 0] });
  assert.deepEqual(await corpAnswers(without('corp_jobs')), { ...SHARED, jobs: ['none', 0] });
});

test('CS-reader-reauth: a pair in reauth or scope_missing, or a reader whose roles row is in reauth, scope_missing or no_role, answers nothing', async () => {
  for (const state of ['reauth', 'scope_missing']) {
    assert.deepEqual(await corpAnswers({ tweak: (db) => { for (const k of KINDS) corpSyncState(db, CHAR_A, CORP, k, state); } }), NONE, `pair ${state}`);
  }
  for (const state of ['reauth', 'scope_missing', 'no_role']) {
    assert.deepEqual(await corpAnswers({ tweak: (db) => rolesSync(db, CHAR_A, state) }), NONE, `roles ${state}`);
  }
  for (const state of ['ok', 'error']) {
    assert.deepEqual(await corpAnswers({ tweak: (db) => rolesSync(db, CHAR_A, state) }), SHARED, `roles ${state} still answers`);
  }
});

test('CS-reader-no-roles: a reader whose roles row is in never, or who has no roles row at all, answers nothing (a real reader always has an ok one)', async () => {
  assert.deepEqual(await corpAnswers({ tweak: (db) => rolesSync(db, CHAR_A, 'never') }), NONE, 'roles never');
  const dropRoles = (db: FakeDb): void => { db.raw.prepare("DELETE FROM sync_state WHERE kind = 'roles' AND owner_char_id = ?").run(CHAR_A); };
  assert.deepEqual(await corpAnswers({ tweak: dropRoles }), NONE, 'no roles row');
});

test('CS-snapshot-future: a snapshot more than 5 minutes in the future (the clock stepped back) answers nothing; one exactly 5 minutes ahead answers', async () => {
  const all = (t: number) => ({ at: { corp_assets: t, corp_blueprints: t, corp_jobs: t } });
  assert.equal(CORP_MAX_SKEW_MS, 5 * 60_000);
  assert.deepEqual(await corpAnswers(all(NOW + 5 * 60_000 + 1)), NONE, '5 minutes and 1 ms ahead');
  assert.deepEqual(await corpAnswers(all(NOW + 5 * 60_000)), SHARED, 'exactly 5 minutes ahead');
});

test('CS-snapshot-25h: a corporation snapshot older than 24 hours answers nothing; one 23 hours old answers with its rows and its age', async () => {
  const all = (t: number) => ({ at: { corp_assets: t, corp_blueprints: t, corp_jobs: t } });
  assert.equal(CORP_MAX_AGE_MS, 24 * HOUR, 'milliseconds, the unit of clock.now() and last_ok_at');
  assert.deepEqual(await corpAnswers(all(NOW - 25 * HOUR)), NONE);
  assert.deepEqual(await corpAnswers(all(NOW - 24 * HOUR)), SHARED, 'exactly 24 hours still answers');
  assert.deepEqual(await corpAnswers(all(NOW - 23 * HOUR)), SHARED);
  const w = await corpStock();
  w.db.raw.prepare("UPDATE sync_state SET last_ok_at = ? WHERE kind = 'corp_assets'").run(NOW - 23 * HOUR);
  const a = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: BOTH }));
  assert.equal(a.corp, 'shared');
  assert.deepEqual(a.rows, [charRow(CHAR_A, 100), charRow(CHAR_B, 100), corpRow(1, 5), corpRow(3, 1000)]);
  assert.equal(a.asOf, NOW - 23 * HOUR);
});

test('CS-fresh-other-reader: the stored reader whose pair is too old does not hide another member whose pair is fresh', async () => {
  const w = await stockWorld({ settings: { shareStock: true, shareCorp: true } });
  link(w.db, CHAR_A, CORP, true);
  link(w.db, CHAR_B, CORP);
  corpSync(w.db, CHAR_A, CORP, 'corp_assets', NOW - 25 * HOUR);
  corpSync(w.db, CHAR_B, CORP, 'corp_assets', NOW - HOUR);
  seedCorpAssets(w.db, CHAR_B);
  const a = await ok(stockCall(w, 'stockAt', { typeIds: [T.tritanium], holders: ['corp'] }));
  assert.equal(a.corp, 'shared');
  assert.deepEqual(a.rows, [corpRow(1, 5), corpRow(3, 1000)]);
  const s = await corpScopeFor(w.store, [CHAR_A, CHAR_B], 'corp_assets', GATE);
  assert.deepEqual([s.pairs, s.asOf], [[{ corp: CORP, reader: CHAR_B, at: NOW - HOUR }], NOW - HOUR]);
  const i = await industryWorld({ settings: { shareIndustry: true, shareCorp: true } });
  link(i.db, CHAR_A, CORP, true);
  link(i.db, CHAR_B, CORP);
  corpSync(i.db, CHAR_A, CORP, 'corp_jobs', NOW - 25 * HOUR);
  corpSync(i.db, CHAR_B, CORP, 'corp_jobs', NOW - HOUR);
  seedJobs(i.db, CHAR_B, [{ job: 3, activity: 1, status: 'active', holderId: CORP }]);
  const j = await ok(industryCall(i, 'jobs', { holders: ['corp'] }));
  assert.deepEqual([j.corp, j.rows.map((r: any) => r.jobId), j.asOf], ['shared', [3], NOW - HOUR]);
});

test('CS-blueprints-assets-stale: a fresh corp_blueprints pair whose corp_assets pair is older than 24 hours answers nothing', async () => {
  const a = await corpAnswers({ at: { corp_assets: NOW - 25 * HOUR } });
  assert.deepEqual(a.blueprints, ['none', 0]);
  assert.deepEqual(a.jobs, ['shared', 1], 'the jobs need no asset snapshot');
  const r = await corpAnswers({ tweak: (db) => corpSyncState(db, CHAR_A, CORP, 'corp_assets', 'reauth') });
  assert.deepEqual(r.blueprints, ['none', 0], 'the corp_assets pair in reauth');
});

test('CS-no-permissions: no permissions namespace, or a get that rejects or throws, counts as none granted; get is read once per call and only when needed', async () => {
  assert.deepEqual(await corpAnswers({ perms: () => null }), NONE, 'no namespace');
  assert.deepEqual(await corpAnswers({ perms: () => ({ get: () => Promise.reject(new Error('down')) }) }), NONE, 'a rejected get');
  assert.deepEqual(await corpAnswers({ perms: () => ({ get: () => { throw new Error('broken'); } }) }), NONE, 'a get that throws');
  assert.deepEqual(await corpAnswers({ perms: () => ({ get: async () => ({ granted: { esi: 'x' as any }, declined: {} }) }) }), NONE, 'a malformed answer');
  assert.deepEqual(await corpAnswers({ perms: () => ({ get: async () => null as any }) }), NONE, 'a get that resolves null');
  assert.deepEqual(await corpAnswers({ perms: () => ({ get: async () => ({}) as any }) }), NONE, 'a get that resolves {}');
  const trap = { get granted(): never { throw new Error('trap'); }, declined: {} };
  assert.deepEqual(await corpAnswers({ perms: () => ({ get: async () => trap as any }) }), NONE, 'an answer whose granted throws on access');
  let calls = 0;
  const counting = corpPermissions();
  const port = { get: () => { calls += 1; return counting.get(); } };
  const i = await industryWorld({ settings: { shareIndustry: true, shareCorp: true }, permissions: port });
  link(i.db, CHAR_A, CORP, true);
  for (const k of KINDS) corpSync(i.db, CHAR_A, CORP, k);
  await ok(industryCall(i, 'blueprints', { holders: BOTH }));
  assert.equal(calls, 1, 'blueprints reads two kinds with one get');
  await ok(industryCall(i, 'jobs', { holders: ['char'] }));
  assert.equal(calls, 1, 'no get without corp in holders');
  i.settings.set('shareCorp', false);
  await ok(industryCall(i, 'jobs', { holders: BOTH }));
  assert.equal(calls, 1, 'no get with shareCorp off');
});
