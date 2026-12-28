// The Track input builder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonicalJson, inputsHash } from '../src/plan/canonical.js';
import { TRACK_BOUNDS, TrackRefusal, buildTrackInput, nextJobFloors, ownBusy } from '../src/track/input.js';
import type { TrackLive } from '../src/track/input.js';
import { busyUntil } from '../src/plan/slots.js';
import { linkedEsiJobs } from '../src/track/links.js';
import { projectOrder } from '../src/track/order.js';
import { addClaims, emptyReserved, freeStock, reservedBy, reservesStock, reservedWire } from '../src/track/reserve.js';
import type { Skills } from '../src/plan/skills.js';
import { validateRevision } from '../src/store/validate.js';
import type { Basis, Fact, FacilityProfile, ProjectEntry, Revision, Settings, StockClaim } from '../src/store/schema.js';
import type { JobRow, JobsResult, StockAtResult } from '../src/assets/types.js';
import { FakeAssets, bareJob, stockRow } from './fakes/assets.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE_HELPER = join(HERE, '..', '..', '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Helper = any;
const helper = async (): Promise<Helper> => import(pathToFileURL(ENGINE_HELPER).href);

const SKILLS: Skills = { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5 };
const UUID = '01900000-0000-7000-8000-000000000001';
const iso = (ms: number): string => new Date(ms).toISOString();

function revision(input: Record<string, unknown>, basis: Basis | null, over: Partial<Revision> = {}): Revision {
  return {
    id: UUID, rev: 1, baseRev: null, createdAt: 1_800_000_000_000, basis, sdeBuild: '3682781_20261110', engineVersion: '2.1.0',
    inputsHash: '0'.repeat(64), input, ...over,
  };
}
const live = (over: Partial<TrackLive> = {}): TrackLive => ({ now: 1_800_000_600_000, skills: SKILLS, stockAsOf: null, jobsAsOf: null, ...over });

// ---- replay of the engine's own Track exit requests ----

const EXIT_IDS = ['track-start-gap', 'track-delivered-gap', 'track-ambiguous', 'track-reservation-input'];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Wire = any;

/** Rebuilds the plugin's sources from one request: the stored revision, the facts, the fake Assets rows and the reservations. */
async function sourcesOf(p: Wire): Promise<{ rev: Revision; facts: Fact[]; live: TrackLive; reserved: ReturnType<typeof emptyReserved> }> {
  const { skills, ...stored } = p.input as Record<string, unknown>;
  const wb = p.revision.basis;
  const basis: Basis | null = wb === undefined ? null : { claims: wb.claims, carried: wb.carried ?? {}, frozen: wb.frozen };
  const rev = revision(stored, basis, { rev: p.revision.rev, createdAt: p.revision.createdAt });
  rev.inputsHash = await inputsHash(rev.input, rev.basis);
  assert.deepEqual(validateRevision(rev), [], 'the request makes a storable revision');

  // ms -> ISO in the Store -> ms on the wire
  const facts: Fact[] = (p.facts ?? []).map((f: Wire) => ({ ...f, at: iso(f.at) }));

  let reserved = emptyReserved();
  const claims: StockClaim[] = [];
  for (const [place, types] of Object.entries((p.reservedElsewhere ?? {}) as Record<string, Record<string, number>>)) {
    for (const [type, q] of Object.entries(types)) claims.push({ typeId: Number(type), place: Number(place), quantity: q });
  }
  reserved = addClaims(reserved, claims, 'other-project');

  // Live stock is the free stock plus what the other project reserved.
  const assets = new FakeAssets();
  for (const [place, types] of Object.entries(p.snapshots.stock as Record<string, Record<string, number>>)) {
    for (const [type, q] of Object.entries(types)) {
      const back = p.reservedElsewhere?.[place]?.[type] ?? 0;
      assets.stock.push(stockRow(Number(type), Number(place), q + back, { ownerKey: 'c1' }));
    }
  }
  assets.jobs = (p.jobs ?? []).map((j: Wire): JobRow => ({
    licensedRuns: null, successfulRuns: null, ...j, holder: j.holder === 'corporation' ? 'corp' : 'char',
  }));
  const typeIds = [...new Set(assets.stock.map((r) => r.typeId))];
  assets.asOf = p.stockAsOf;
  const stock = (await assets.call({ interface: 'assets.stock', method: 'stockAt', params: { typeIds } })) as StockAtResult;
  assets.asOf = p.jobsAsOf;
  const jobs = (await assets.call({ interface: 'assets.industry', method: 'jobs', params: {} })) as JobsResult;
  const l = live({ now: p.now, skills: skills as Skills, stock: stock.rows, stockAsOf: stock.asOf, jobs: jobs.rows, jobsAsOf: jobs.asOf });
  return { rev, facts, live: l, reserved };
}

test('replay: the four Track exit requests are rebuilt byte-equal (canonical JSON) from a stored revision, facts and Assets rows', async (t) => {
  const h = await helper();
  if (h.missingData()) { t.skip(`no data checkout: ${h.missingData()}`); return; }
  const reqs = new Map<string, Wire>();
  for (const line of h.requestLines('requests.ndjson') as string[]) {
    let r: Wire;
    try { r = JSON.parse(line); } catch { continue; } // line 10 is deliberately bad JSON
    if (EXIT_IDS.includes(r.id)) reqs.set(r.id, r);
  }
  assert.deepEqual([...reqs.keys()].sort(), [...EXIT_IDS].sort());
  for (const id of EXIT_IDS) {
    const p = reqs.get(id).params;
    const s = await sourcesOf(p);
    const built = buildTrackInput(s.rev, s.facts, s.live, { reserved: s.reserved });
    assert.equal(canonicalJson(built), canonicalJson(p), `${id}: the built TrackInput equals the request params`);
  }
});

// ---- the wire shapes ----

test('the plugin price basis stays out of the Track input, as it stays out of the Plan call; the other stored fields go', () => {
  const rev = revision({ targets: [], priceBasis: { v: 1, side: 'buy', hub: 'jita' } } as never, null);
  const out = buildTrackInput(rev, [], live({}));
  assert.equal('priceBasis' in out.input, false);
  assert.equal(JSON.stringify(Object.keys(out.input).sort()), JSON.stringify(['skills', 'targets']));
});

test('a market basis prices from the carried market cells; a cell not read (absent, pending, failed) is refused, never sent as hub sell', () => {
  const FUT = new Date(1_800_000_600_000 + 600_000).toISOString();
  const d = (ladder: Array<{ price: bigint; qty: bigint }>) => ({ ladder, fetchedAt: 'x', expiresAt: FUT, pages: 1 });
  const hub = { typeId: 34, state: 'depth' as const, pending: false, depth: d([{ price: 1000n, qty: 5000n }]) };
  const mk = { typeId: 34, state: 'depth' as const, pending: false, depth: d([{ price: 900n, qty: 50n }]) };
  const priceBasis = { v: 1, side: 'market', hub: 'jita', market: { v: 1, kind: 'hub', hub: 'jita' } };
  const rev = revision({ targets: [], priceBasis } as never, null);
  const unavailable = (e: unknown): boolean => e instanceof TrackRefusal && e.code === 'market_unavailable' && /my market/.test(e.message) && /hub/.test(e.message);
  assert.throws(() => buildTrackInput(rev, [], live({ prices: [hub] })), unavailable, 'no market read at all');
  assert.throws(() => buildTrackInput(rev, [], live({ prices: [hub], market: new Map() })), unavailable, 'a market read without the type');
  assert.throws(() => buildTrackInput(rev, [], live({ prices: [hub], market: new Map([[34, { typeId: 34, pending: true }]]) })), unavailable, 'still reading');
  assert.throws(() => buildTrackInput(rev, [], live({ prices: [hub], market: new Map([[34, { typeId: 34, pending: false, error: { code: 'esi_timeout', at: 'x' } }]]) })), unavailable, 'failed');
  const ok = buildTrackInput(rev, [], live({ prices: [hub], market: new Map([[34, mk]]) }));
  assert.equal(String(ok.snapshots.prices?.[34]?.unit), '900');
  assert.equal(String(ok.snapshots.prices?.[34]?.rest?.unit), '1000', 'the shortfall is priced from the hub through rest');
  assert.equal(buildTrackInput(rev, [], live()).snapshots.prices, undefined, 'no prices read: nothing to mislabel');
  const sell = buildTrackInput(revision({ targets: [] }, null), [], live({ prices: [hub] }));
  assert.equal(String(sell.snapshots.prices?.[34]?.unit), '1000');
});

test('jobs: null fields are absent on the wire, holders are spelled out, asOf null gives 0', () => {
  const rows = [bareJob(11), bareJob(12, { holder: 'corp', runs: 3, completedAt: 5, successfulRuns: null })];
  const out = buildTrackInput(revision({ targets: [] }, null), [], live({ jobs: rows, stockAsOf: null, jobsAsOf: null }));
  assert.equal(out.stockAsOf, 0);
  assert.equal(out.jobsAsOf, 0);
  assert.equal(canonicalJson(out.jobs), canonicalJson([
    { jobId: 11, activity: 1, status: 'active', holder: 'character', ownerKey: '90000001', installedByCountedCharacter: true },
    { jobId: 12, activity: 1, runs: 3, status: 'active', completedAt: 5, holder: 'corporation', ownerKey: '90000001', installedByCountedCharacter: true },
  ]));
});

test('revision: a null basis is left out, an empty carried is left out, the frozen maps are kept empty; the input keeps the carried keys and takes the live skills', () => {
  const input = { targets: [{ typeId: 17317, quantity: 1 }], reserve: { reserve: true }, assignmentUnit: 'character', skills: { industry: 0 } };
  const none = buildTrackInput(revision(input, null), [], live());
  assert.deepEqual(none.revision, { rev: 1, createdAt: 1_800_000_000_000 });
  assert.deepEqual(none.input, { targets: [{ typeId: 17317, quantity: 1 }], reserve: { reserve: true }, assignmentUnit: 'character', skills: SKILLS });
  assert.equal('facts' in none || 'jobs' in none || 'places' in none || 'linkedElsewhere' in none || 'reservedElsewhere' in none, false);
  assert.deepEqual(none.options, {});

  const frozen = { attempts: {}, runCaps: {}, blueprints: {} };
  const empty = buildTrackInput(revision(input, { claims: [], carried: {}, frozen }), [], live());
  assert.equal(canonicalJson(empty.revision), canonicalJson({ rev: 1, createdAt: 1_800_000_000_000, basis: { claims: [], frozen } }));
  const carried = buildTrackInput(revision(input, { claims: [], carried: { '4312:1:1': 19 }, frozen }), [], live(), { otherWip: true });
  assert.deepEqual(carried.revision.basis?.carried, { '4312:1:1': 19 });
  assert.deepEqual(carried.options, { otherWip: true });
});

test('places from the facility profiles: the structure or station id to its system and structure type (0 for an NPC station)', () => {
  const base = { label: 'x', security: 'null' as const, rigTypeIds: [], source: {} };
  const profiles: FacilityProfile[] = [
    { ...base, id: 'a', kind: 'structure', structureTypeId: 35825, structureId: 1040000000001, systemId: 30000001 },
    { ...base, id: 'b', kind: 'npc', stationId: 60003760, systemId: 30000142 },
    { ...base, id: 'c', kind: 'structure', systemId: 30000003 }, // no place id: not a place
  ];
  const out = buildTrackInput(revision({ targets: [] }, null), [], live(), { profiles, linkedElsewhere: [9, 3, 9] });
  assert.equal(canonicalJson(out.places), canonicalJson({ 1040000000001: { systemId: 30000001, structureTypeId: 35825 }, 60003760: { systemId: 30000142, structureTypeId: 0 } }));
  assert.deepEqual(out.linkedElsewhere, [3, 9]);
});

// a facility the user left out of stockPlaces is still a place for the jobs, but no stock is read or invented there.
test('a facility outside stockPlaces is a place with no stock', () => {
  const base = { label: 'x', security: 'null' as const, rigTypeIds: [], source: {} };
  const profiles: FacilityProfile[] = [{ ...base, id: 'a', kind: 'structure', structureTypeId: 35825, structureId: 1040000000001, systemId: 30000001 }];
  const out = buildTrackInput(revision({ targets: [], stockPlaces: [60003760] }, null), [], live({ stock: [{ typeId: 34, placeId: 60003760, quantity: 5 } as never] }), { profiles });
  assert.ok(1040000000001 in (out.places as object));
  const stock = (out.snapshots as { stock?: Record<string, unknown> }).stock ?? {};
  assert.equal(stock['1040000000001'], undefined);
});

test('facts: at goes out in ms, the store order is kept, a note is never sent (the engine never reads it and takes 256 bytes)', () => {
  const facts: Fact[] = [
    { id: 'b', at: iso(2000), kind: 'job_linked', jobKey: '1001:1:1', esiJobId: 77, note: 'n'.repeat(500) },
    { id: 'a', at: iso(1000), kind: 'step_done_manual', step: 'buy:34', quantity: 0 },
  ];
  const out = buildTrackInput(revision({ targets: [] }, null), facts, live());
  assert.deepEqual(out.facts, [
    { id: 'b', at: 2000, kind: 'job_linked', jobKey: '1001:1:1', esiJobId: 77 },
    { id: 'a', at: 1000, kind: 'step_done_manual', step: 'buy:34', quantity: 0 },
  ]);
});

// ---- links ----

test('linkedEsiJobs equals the engine links on the engine facts fixture (corrections, unlinks, moves); without the key list it keeps a link rule 8 drops', async (t) => {
  const h = await helper();
  if (h.missingData()) { t.skip(`no data checkout: ${h.missingData()}`); return; }
  const fixture = JSON.parse(h.show('industry/testdata/track/facts.json'));
  const golden = JSON.parse(h.show('industry/testdata/track/facts.golden.json'));
  const facts: Fact[] = fixture.facts.map((f: Wire) => ({ ...f, at: iso(f.at) }));
  const engine = new Set<number>(golden.jobs.filter((j: Wire) => typeof j.esiJobId === 'number').map((j: Wire) => j.esiJobId));
  assert.deepEqual([...engine], [77]);
  const keys = new Set<string>(golden.jobs.map((j: Wire) => j.jobKey ?? j.id));
  assert.deepEqual([...linkedEsiJobs(facts, keys)].sort(), [...engine].sort());
  // x2 links 1001:1:99, a key outside the basis list: kept without the list (the conservative side: never offered here).
  assert.deepEqual([...linkedEsiJobs(facts)].sort((a, b) => a - b), [77, 99]);
});

test('linkedEsiJobs: a later link moves an ESI id, an unlink removes it, a correction of a correction restores it', () => {
  const f = (id: string, at: number, kind: Fact['kind'], o: Partial<Fact> = {}): Fact => ({ id, at: iso(at), kind, ...o });
  assert.deepEqual([...linkedEsiJobs([f('1', 1, 'job_linked', { jobKey: '1:1:1', esiJobId: 5 }), f('2', 2, 'job_linked', { jobKey: '1:1:1', esiJobId: 6 })])], [6]);
  assert.deepEqual([...linkedEsiJobs([f('1', 1, 'job_linked', { jobKey: '1:1:1', esiJobId: 5 }), f('2', 2, 'job_unlinked', { jobKey: '1:1:1' })])], []);
  const linked = f('1', 1, 'job_linked', { jobKey: '1:1:1', esiJobId: 5 });
  assert.deepEqual([...linkedEsiJobs([f('3', 3, 'correction', { ref: '2' }), f('2', 2, 'correction', { ref: '1' }), linked])], [5]);
  assert.deepEqual([...linkedEsiJobs([f('2', 2, 'correction', { ref: '1' }), linked])], []);
  // a correction must name an earlier fact; one that names a later fact is ignored
  assert.deepEqual([...linkedEsiJobs([f('0', 0, 'correction', { ref: '1' }), linked])], [5]);
});

// ---- order and reservations ----

function entry(id: string, createdAt: string, status: ProjectEntry['status'] = 'active'): ProjectEntry {
  return { id, name: id, status, priority: 0, headRev: 1, createdAt, summary: { derived: true, asOf: createdAt } };
}

test('order: settings.priority first in its order, then createdAt, then id; ids not in the index are skipped', () => {
  const index = [entry('b', '2026-12-02T00:00:00.000Z'), entry('a', '2026-12-02T00:00:00.000Z'), entry('c', '2026-12-01T00:00:00.000Z'), entry('d', '2026-12-03T00:00:00.000Z')];
  const settings: Settings = { priority: ['d', 'gone', 'b'] };
  assert.deepEqual(projectOrder(index, settings).map((e) => e.id), ['d', 'b', 'c', 'a']);
  assert.deepEqual(projectOrder(index, {}).map((e) => e.id), ['c', 'a', 'b', 'd']);
});

test('free stock across three projects: only an active project with reserve on reserves, sums add, the floor is 0, every reserver is named', () => {
  const P = 1040000000001;
  const index = [entry('one', '2026-12-01T00:00:00.000Z'), entry('two', '2026-12-02T00:00:00.000Z'), entry('three', '2026-12-03T00:00:00.000Z'), entry('paused', '2026-11-01T00:00:00.000Z', 'paused')];
  const inputs: Record<string, Record<string, unknown>> = {
    one: { reserve: { reserve: true } }, two: { reserve: { countBuilt: true } }, three: { reserve: { reserve: true } }, paused: { reserve: { reserve: true } },
  };
  const claimsOpen: Record<string, StockClaim[]> = {
    paused: [{ typeId: 34, place: P, quantity: 1000 }],
    one: [{ typeId: 34, place: P, quantity: 60 }, { typeId: 35, place: P, quantity: 500 }],
    two: [{ typeId: 34, place: P, quantity: 30 }],
    three: [{ typeId: 34, place: P, quantity: 1 }],
  };
  const live = { [P]: { 34: 100, 35: 200, 36: 7 } };
  const order = projectOrder(index, { priority: ['one'] });
  assert.deepEqual(order.map((e) => e.id), ['one', 'paused', 'two', 'three']);
  let reserved = emptyReserved();
  const free: Record<string, Record<number, Record<number, number>>> = {};
  for (const e of order) {
    free[e.id] = freeStock(live, reserved);
    if (reservesStock(e, inputs[e.id]!)) reserved = addClaims(reserved, claimsOpen[e.id]!, e.id);
  }
  assert.deepEqual(free.one, { [P]: { 34: 100, 35: 200, 36: 7 } });
  assert.deepEqual(free.paused, { [P]: { 34: 40, 35: 0, 36: 7 } }, 'a paused project reserves nothing');
  assert.deepEqual(free.two, { [P]: { 34: 40, 35: 0, 36: 7 } });
  assert.deepEqual(free.three, { [P]: { 34: 40, 35: 0, 36: 7 } }, 'reserve off (countBuilt only) reserves nothing');
  assert.deepEqual(live, { [P]: { 34: 100, 35: 200, 36: 7 } }, 'the live stock is not changed');
  assert.deepEqual(reservedBy(reserved, P, 34), ['one', 'three'], 'every reserver, in order; reserve off and paused are not named');
  assert.deepEqual(reservedBy(reserved, P, 36), []);
  assert.equal(canonicalJson(reservedWire(reserved)), canonicalJson({ [P]: { 34: 61, 35: 500 } }));
  assert.equal(reservedWire(emptyReserved()), undefined);
});

test('the free stock reaches the snapshots and the reservations reach reservedElsewhere', () => {
  const P = 1040000000001;
  const reserved = addClaims(emptyReserved(), [{ typeId: 44, place: P, quantity: 500 }], 'x');
  const out = buildTrackInput(revision({ targets: [] }, null), [], live({ stock: [stockRow(44, P, 76), stockRow(34, P, 5)] }), { reserved });
  assert.equal(canonicalJson(out.snapshots), canonicalJson({ stock: { [P]: { 34: 5, 44: 0 } } }));
  assert.equal(canonicalJson(out.reservedElsewhere), canonicalJson({ [P]: { 44: 500 } }));
});

// ---- bounds ----

test('an input past an engine bound is refused by name before any call', () => {
  const rev = revision({ targets: [] }, null);
  const code = (fn: () => unknown): string => {
    try { fn(); } catch (e) { assert.equal(e instanceof TrackRefusal, true, String(e)); return (e as TrackRefusal).code; }
    return 'none';
  };
  const fact = (i: number, o: Partial<Fact> = {}): Fact => ({ id: `f${i}`, at: iso(i), kind: 'delivered_seen', jobKey: '1:1:1', ...o });
  const many = (n: number): Fact[] => Array.from({ length: n }, (_, i) => fact(i));
  assert.equal(code(() => buildTrackInput(rev, many(TRACK_BOUNDS.facts), live())), 'none');
  assert.equal(code(() => buildTrackInput(rev, many(TRACK_BOUNDS.facts + 1), live())), 'too_many_facts');
  assert.equal(code(() => buildTrackInput(rev, [fact(1), fact(1)], live())), 'fact_id_repeated');
  assert.equal(code(() => buildTrackInput(rev, [fact(1, { nodeKey: 'é'.repeat(129) })], live())), 'fact_too_long');
  assert.equal(code(() => buildTrackInput(rev, [fact(1, { at: 'not a time' })], live())), 'fact_time');
  const jobs = (n: number): JobRow[] => Array.from({ length: n }, (_, i) => bareJob(i + 1));
  assert.equal(code(() => buildTrackInput(rev, [], live({ jobs: jobs(TRACK_BOUNDS.jobs) }))), 'none');
  assert.equal(code(() => buildTrackInput(rev, [], live({ jobs: jobs(TRACK_BOUNDS.jobs + 1) }))), 'too_many_jobs');
  // A job id the answer holds twice (a character and a corporation row) goes out once, the first row, so one row never blocks Track.
  assert.deepEqual(buildTrackInput(rev, [], live({ jobs: [bareJob(3), bareJob(3, { holder: 'corp' })] })).jobs?.map((j) => j.holder), ['character']);
  assert.equal(code(() => buildTrackInput(rev, [], live(), { linkedElsewhere: Array.from({ length: TRACK_BOUNDS.linkedElsewhere + 1 }, (_, i) => i) })), 'too_many_linked');
  const frozen = { attempts: {}, runCaps: {}, blueprints: {} };
  const claims = Array.from({ length: TRACK_BOUNDS.claims + 1 }, (_, i) => ({ typeId: 34, place: i, quantity: 1 }));
  assert.equal(code(() => buildTrackInput(revision({}, { claims, carried: {}, frozen }), [], live())), 'too_many_claims');
  const lines = Array.from({ length: TRACK_BOUNDS.reservedLines + 1 }, (_, i) => ({ typeId: 34, place: i, quantity: 1 }));
  assert.equal(code(() => buildTrackInput(rev, [], live(), { reserved: addClaims(emptyReserved(), lines, 'x') })), 'too_many_reserved');
  const huge = addClaims(addClaims(emptyReserved(), [{ typeId: 34, place: 1, quantity: 1e15 }], 'x'), [{ typeId: 34, place: 1, quantity: 1 }], 'y');
  assert.equal(code(() => buildTrackInput(rev, [], live(), { reserved: huge })), 'reserved_out_of_range');
  const base = { label: 'x', security: 'null' as const, rigTypeIds: [], source: {}, kind: 'npc' as const, systemId: 1 };
  const profiles: FacilityProfile[] = Array.from({ length: TRACK_BOUNDS.places + 1 }, (_, i) => ({ ...base, id: `p${i}`, stationId: 60000000 + i }));
  assert.equal(code(() => buildTrackInput(rev, [], live(), { profiles })), 'too_many_places');
});

test('jobs: a row that cannot count is left out before the jobs bound: older than the revision, off the project\'s places, or a corporation row no counted character installed', () => {
  const C = 1_800_000_000_000;
  const fac = (placeId?: number): Record<string, unknown> => ({ structureTypeId: 35825, rigTypeIds: [], security: 'null', ...(placeId === undefined ? {} : { placeId }) });
  const placed = revision({ targets: [], manufacturing: fac(100), reactions: fac(200), facilities: { cap: fac(300) } }, null);
  const open = revision({ targets: [], manufacturing: fac(100), reactions: fac() }, null);
  const done = (jobId: number, over: Partial<JobRow> = {}): JobRow =>
    bareJob(jobId, { status: 'delivered', runs: 1, blueprintTypeId: 1, productTypeId: 2, startAt: C, facilityId: 100, ...over });
  const ids = (rev: Revision, rows: JobRow[], facts: Fact[] = []): number[] => (buildTrackInput(rev, facts, live({ jobs: rows })).jobs ?? []).map((j) => j.jobId);

  // Five thousand and one delivered rows from before the revision: none counts, so none goes out and nothing is refused.
  const old = Array.from({ length: TRACK_BOUNDS.jobs + 1 }, (_, i) => done(i + 1, { startAt: C - 1 }));
  assert.deepEqual(ids(placed, old), []);
  // The same at a place the project does not use.
  assert.deepEqual(ids(placed, Array.from({ length: TRACK_BOUNDS.jobs + 1 }, (_, i) => done(i + 1, { facilityId: 999 }))), []);

  const rows = [
    done(1),                                                         // kept: at the floor, at a project place
    done(2, { startAt: C - 1 }),                                     // out: older than the revision
    done(3, { startAt: C - 1 }),                                     // kept: a fact names it
    done(4, { startAt: C - 1, status: 'active' }),                   // kept: running (it can be an unmatched job inside the plan)
    done(5, { startAt: C - 1, status: 'paused' }),                   // kept: running
    done(6, { startAt: null }),                                      // out: no start, never a candidate (rule 8)
    done(7, { facilityId: null }),                                   // out: no facility (rule 8)
    done(8, { facilityId: 999 }),                                    // out: off the project's places
    done(9, { facilityId: 300 }), done(10, { facilityId: 200 }),     // kept: the other profiles' places
    done(11, { startAt: C - 1, activity: 2 }),                       // kept: an activity the engine warns about
    done(12, { holder: 'corp', installedByCountedCharacter: false }), // out: rule 7, ignored by the engine
    done(13, { startAt: C - 1, status: 'cancelled' }),               // out
  ];
  const link: Fact = { id: 'f1', at: iso(C), kind: 'job_linked', jobKey: '2:1:1', esiJobId: 3 };
  assert.deepEqual(ids(placed, rows, [link]), [1, 3, 4, 5, 9, 10, 11]);
  // A profile with no place can match any facility (rule 3, facility_unknown): no row is left out for its place.
  assert.deepEqual(ids(open, rows, [link]), [1, 3, 4, 5, 8, 9, 10, 11]);

  // Rule 7 against a fact and an unknown activity: a corporation row a fact names is kept (it gives a linked job's state); one no fact
  // names is left out even for an activity the engine does not read, as the engine ignores it before its activity warning.
  const corp = { holder: 'corp' as const, installedByCountedCharacter: false };
  const named14: Fact = { id: 'f2', at: iso(C), kind: 'job_linked', jobKey: '2:1:2', esiJobId: 14 };
  assert.deepEqual(ids(placed, [done(14, corp)], [named14]), [14]);
  assert.deepEqual(ids(placed, [done(15, { ...corp, activity: 2 })]), []);
  // The filter runs before the one-row-per-id rule: a left-out corporation row first never drops the character row of the same id.
  assert.deepEqual(buildTrackInput(placed, [], live({ jobs: [done(16, corp), done(16)] })).jobs?.map((j) => `${j.jobId}:${j.holder}`), ['16:character']);
});

test('K2.11: an ESI reaction row of activity 11 is a row the engine reads (2.3.0, E6), so the row rules apply to it as to activity 9', () => {
  const C = 1_800_000_000_000;
  const fac = (placeId: number): Record<string, unknown> => ({ structureTypeId: 35836, rigTypeIds: [], security: 'null', placeId });
  const rev = revision({ targets: [], manufacturing: fac(100), reactions: fac(200) }, null);
  const row = (jobId: number, activity: number, over: Partial<JobRow> = {}): JobRow =>
    bareJob(jobId, { activity, status: 'delivered', runs: 1, blueprintTypeId: 1, productTypeId: 2, startAt: C, facilityId: 200, ...over });
  const ids = (rows: JobRow[]): number[] => (buildTrackInput(rev, [], live({ jobs: rows })).jobs ?? []).map((j) => j.jobId);
  for (const activity of [9, 11]) {
    assert.deepEqual(ids([row(1, activity)]), [1], `activity ${activity}: a candidate row goes out`);
    assert.deepEqual(ids([row(2, activity, { startAt: C - 1 })]), [], `activity ${activity}: a row older than the floor stays out`);
    assert.deepEqual(ids([row(3, activity, { status: 'cancelled' })]), [], `activity ${activity}: a cancelled row stays out`);
    assert.deepEqual(ids([row(4, activity, { facilityId: 999 })]), [], `activity ${activity}: a row off the project's places stays out`);
  }
});

test('the match floor is the project\'s createdAt, not the revision\'s: a job started between revision 1 and revision 2 still counts after revision 2 (K1.14, D1)', () => {
  const C = 1_800_000_000_000;
  const rev2 = revision({ targets: [] }, null, { rev: 2, baseRev: 1, createdAt: C + 3_600_000 });
  const rows = [bareJob(1, { status: 'delivered', runs: 1, blueprintTypeId: 1, productTypeId: 2, startAt: C + 60_000, facilityId: 100 })];
  const out = buildTrackInput(rev2, [], live({ jobs: rows }), { projectCreatedAt: C });
  assert.deepEqual((out.jobs ?? []).map((j) => j.jobId), [1], 'the row started after the project, before revision 2, still goes out');
  assert.equal(out.revision.createdAt, C, 'the engine floor (match rule 4) is the project\'s createdAt');
  assert.equal(out.revision.rev, 2);
  // With no project time the revision's own time stays the floor.
  const bare = buildTrackInput(rev2, [], live({ jobs: rows }));
  assert.deepEqual(bare.jobs ?? [], []);
  assert.equal(bare.revision.createdAt, C + 3_600_000);
});

test('K2.2: the revision\'s takenFacts go to Track as revision.takenFacts, and none is sent when it has none', () => {
  const basis: Basis = { claims: [], carried: {}, frozen: { attempts: {}, runCaps: {}, blueprints: {} } };
  const plain = buildTrackInput(revision({ targets: [] }, basis), [], live());
  assert.equal(Object.hasOwn(plain.revision, 'takenFacts'), false);
  const taken = ['01900000-0000-7000-8000-0000000000f1', 'f2'];
  const rev = revision({ targets: [] }, basis, { takenFacts: taken });
  const ti = buildTrackInput(rev, [], live());
  assert.deepEqual(ti.revision.takenFacts, taken);
  ti.revision.takenFacts!.push('x');
  assert.deepEqual(rev.takenFacts, taken, 'the stored revision is not changed through the input');
});

test('K2.10: the revision\'s jobFloors go to Track as revision.jobFloors, a copy, and none is sent when it has none', () => {
  const basis: Basis = { claims: [], carried: {}, frozen: { attempts: {}, runCaps: {}, blueprints: {} } };
  const plain = buildTrackInput(revision({ targets: [] }, basis), [], live(), { projectCreatedAt: 1 });
  assert.equal(Object.hasOwn(plain.revision, 'jobFloors'), false);
  const floors = { '4312:1:1': 1_800_000_600_000, '4247:1:1': 1_800_000_000_000 };
  const rev = revision({ targets: [] }, basis, { jobFloors: floors, createdAt: 1_800_000_600_000 });
  const ti = buildTrackInput(rev, [], live(), { projectCreatedAt: 1_800_000_000_000 });
  assert.deepEqual(ti.revision.jobFloors, floors);
  assert.equal(ti.revision.createdAt, 1_800_000_000_000, 'a key the floors do not name keeps the project\'s createdAt (K1.14)');
  ti.revision.jobFloors!['4312:1:1'] = 0;
  assert.equal(rev.jobFloors!['4312:1:1'], 1_800_000_600_000, 'the stored revision is not changed through the input');
});

test('K2.10: nextJobFloors keeps a head key\'s floor, gives a key new to the plan `now`, and leaves out an id that is no job key', () => {
  const head = { jobFloors: { '4312:1:1': 5 } };
  const jobs = (...ids: string[]): { id: string }[] => ids.map((id) => ({ id }));
  assert.deepEqual(nextJobFloors(head, jobs('4312:1:1', '4247:1:1'), jobs('4312:1:1', '4247:1:1', '16663:11:1', 'j1'), 2, 9),
    { '4312:1:1': 5, '4247:1:1': 2, '16663:11:1': 9 });
  assert.deepEqual(nextJobFloors({}, jobs('4247:1:1'), jobs('4247:1:1', '4312:1:1'), 2, 9), { '4247:1:1': 2, '4312:1:1': 9 }, 'a head written before K2.10');
  assert.deepEqual(nextJobFloors({}, undefined, undefined, 2, 9), {});
  const many = jobs(...Array.from({ length: 5_001 }, (_, i) => `4312:1:${i + 1}`));
  assert.equal(nextJobFloors({}, [], many, 2, 9), undefined, 'more keys than Track takes: none');
  assert.equal(Object.keys(nextJobFloors({}, [], many.slice(1), 2, 9) ?? {}).length, 5_000);
});

test('K2.8: stockAsOfByOwner carries the read time of each owner whose job rows go out (null is 0), and none when no such owner was read', () => {
  const rev = revision({ targets: [] }, null);
  const job = (jobId: number, ownerKey: string): JobRow => bareJob(jobId, { ownerKey });
  const byOwner = { a: 1_800_000_300_000, b: null, c: 1_800_000_100_000 };
  const out = buildTrackInput(rev, [], live({ jobs: [job(1, 'a'), job(2, 'b'), job(3, 'z')], stockAsOfByOwner: byOwner }));
  assert.deepEqual(out.stockAsOfByOwner, { a: 1_800_000_300_000, b: 0 }, 'c has no row that goes out, z was not read');
  assert.equal(Object.hasOwn(buildTrackInput(rev, [], live({ jobs: [job(1, 'z')], stockAsOfByOwner: byOwner })), 'stockAsOfByOwner'), false);
  assert.equal(Object.hasOwn(buildTrackInput(rev, [], live({ jobs: [job(1, 'a')] })), 'stockAsOfByOwner'), false);
  const code = (fn: () => unknown): string => {
    try { fn(); } catch (e) { assert.equal(e instanceof TrackRefusal, true, String(e)); return (e as TrackRefusal).code; }
    return 'none';
  };
  const owners = (n: number): { jobs: JobRow[]; map: Record<string, number> } => {
    const keys = Array.from({ length: n }, (_, i) => `o${i}`);
    return { jobs: keys.map((k, i) => job(i + 1, k)), map: Object.fromEntries(keys.map((k) => [k, 1])) };
  };
  const ok = owners(TRACK_BOUNDS.owners);
  assert.equal(code(() => buildTrackInput(rev, [], live({ jobs: ok.jobs, stockAsOfByOwner: ok.map }))), 'none');
  const over = owners(TRACK_BOUNDS.owners + 1);
  assert.equal(code(() => buildTrackInput(rev, [], live({ jobs: over.jobs, stockAsOfByOwner: over.map }))), 'too_many_owners');
  const long = 'é'.repeat(129);
  assert.equal(code(() => buildTrackInput(rev, [], live({ jobs: [job(1, long)], stockAsOfByOwner: { [long]: 1 } }))), 'owner_too_long');
});

// Slot limits and the project's own running jobs: a job a fact names keeps its busy entry, unlinked jobs are trimmed first.
test('buildTrackInput: under a slot limit a job a fact names keeps its busy entry and the unlinked jobs are trimmed first', () => {
  const now = 1_800_000_600_000;
  const char = 90000001;
  const run = (id: number, secs: number): JobRow => bareJob(id, { ownerKey: String(char), startAt: now - 1000, endAt: now + secs * 1000 });
  // 11 manufacturing slots; 9 jobs: the project's own one frees last (200 s), the other 8 free at 10..80 s. Cap 3: 11 - 3 = 8 slots are other work's.
  const rows = [run(1, 200), ...[10, 20, 30, 40, 50, 60, 70, 80].map((s, i) => run(100 + i, s))];
  const slots = new Map([[char, { manufacturing: 11, science: 11, reactions: 11 }]]);
  const busy = new Map([[char, busyUntil(rows, char, now)]]);
  const rev = revision({ targets: [] }, null, { assume: { longestJobS: 86_400, fromSlots: false, slotLimits: { [String(char)]: { manufacturing: 3 } } } } as Partial<Revision>);
  const sent = (facts: Fact[]) => buildTrackInput(rev, facts, live({ now, jobs: rows, slots, busy })).snapshots as { slots: Record<string, { manufacturing: number }>; busyUntil?: Record<string, { manufacturing?: number[] }> };
  const linked: Fact = { id: 'f1', at: iso(now - 500), kind: 'job_linked', jobKey: '1001:1:1', esiJobId: 1 } as Fact;
  const withLink = sent([linked]);
  assert.equal(withLink.slots[char]!.manufacturing, 3);
  assert.deepEqual(withLink.busyUntil?.[char]?.manufacturing, [200], 'the linked job keeps its entry, the other work is trimmed away');
  assert.deepEqual(sent([]).busyUntil?.[char]?.manufacturing, [10], 'unlinked, it counts as other work: the earliest of 9 is over the 8 other-work slots');
  assert.deepEqual(ownBusy(live({ now, jobs: rows, slots }), [linked]).get(char), { manufacturing: [200] });
});

// Track's engine input carries the science sites like every Plan call; the stored revision does not.
test('buildTrackInput sends activity:3|4|5|8 at the manufacturing profile of group picks and leaves rev.input untouched', () => {
  const rev = revision({ targets: [], facilities: [{ id: 'Home' }], assign: { 'group:1': 'Home', 'group:2': 'Home' } } as never, null);
  const before = structuredClone(rev.input);
  const out = buildTrackInput(rev, [], live({}));
  const sent = out.input.assign as Record<string, string>;
  assert.deepEqual([3, 4, 5, 8].map((a) => sent[`activity:${a}`]), Array(4).fill('Home'), 'the science selectors go to the engine');
  assert.deepEqual(rev.input, before, 'the stored revision input is byte-equal');
  assert.equal('activity:3' in (rev.input.assign as object), false, 'nothing science is stored');
});
