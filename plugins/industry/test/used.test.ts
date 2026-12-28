// The used-structures reader: the facilities of the user's jobs from the Assets service, NPC stations counted,
// structures read one at a time with /universe/structures/{id}, at most USED_READS_MAX per call and never more failed reads in one window than that.
// Job rows and ESI answers are untrusted, so several tests feed garbage. The reader keeps a slot in memory for each read until a 2xx answer;
// each test gives its own clock, far ahead of the test before, so no slot carries over. Asserts compare plain data, never a DOM node.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiResult } from '@eve-cyno/plugin-api';
import { USED_DENY_WINDOW_MS, USED_READS_MAX, usedStructures } from '../src/facilities/used.js';
import type { UsedAssets, UsedCatalog, UsedRead } from '../src/facilities/used.js';
import type { StructureEsi } from '../src/facilities/prefill.js';
import type { FacilityProfile } from '../src/facilities/model.js';
import type { Avail, JobRow, JobsResult } from '../src/assets/types.js';
import { LABEL_MAX } from '../src/facilities/label.js';
import { resetReadersForTests } from '../src/facilities/corp.js';

// The failed-answer window is shared with the corporation import (budget.ts): each test starts with it empty.
beforeEach(resetReadersForTests);

const JITA = 30000142; // high
const WH = 31000123;
const RAITARU = 35825; // catalog
const ASTRAHUS = 35832; // UPWELL_HULLS
const ANSIBLEX = 35841; // a jump gate: neither list
const S = (n: number): number => 1_035_000_000_000 + n;
const STATION = 60003760; // Jita 4-4

const catalog: UsedCatalog = { structures: [{ typeId: RAITARU }] };

/** Each test runs on its own minute: a clock far from every other test's, so the slots of failed reads never carry over. */
let clockBase = 1_800_000_000_000;
function clock(): { now: () => number; advance: (ms: number) => void } {
  clockBase += 100 * USED_DENY_WINDOW_MS;
  let t = clockBase;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

const job = (over: Partial<JobRow> = {}): JobRow => ({
  jobId: 1, activity: 1, blueprintTypeId: 1, productTypeId: 2, runs: 1, licensedRuns: 1, status: 'active', startAt: 1, endAt: 2,
  facilityId: S(1), placeId: S(1), holder: 'char', ownerKey: 'char:1', installedByCountedCharacter: true, ...over,
});

function fakeAssets(answer: Avail<JobsResult>) {
  const calls: unknown[] = [];
  const assets: UsedAssets = { async jobs(opts) { calls.push(opts); return answer; } };
  return { assets, calls };
}
const jobsOf = (rows: unknown[]): Avail<JobsResult> => ({ ok: true, value: { asOf: 1, rows: rows as JobRow[] } });

type Answer = { status: number; body?: unknown; fromCache?: boolean } | { throw: string; message?: string };

/** A fake structure port: answers keyed by structure id; an id with no entry is a Raitaru in Jita named after its id. */
function fakeEsi(answers: Record<number, Answer> = {}, granted = true) {
  const paths: string[] = [];
  let grants = 0;
  const esi: StructureEsi = {
    async granted() { grants++; return granted; },
    async get(path: string): Promise<EsiResult> {
      paths.push(path);
      const id = Number(path.split('/')[3]);
      const a: Answer = answers[id] ?? { status: 200, body: { name: `Structure ${id}`, type_id: RAITARU, solar_system_id: JITA, owner_id: 98000001 } };
      if ('throw' in a) throw Object.assign(new Error(a.message ?? a.throw), { code: a.throw });
      return { status: a.status, body: a.body ?? null, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: a.fromCache ?? false };
    },
  };
  return { esi, paths, grants: () => grants };
}

const profile = (id: string, structureId: number): FacilityProfile => ({
  id, label: 'Home', kind: 'structure', structureTypeId: RAITARU, structureId, systemId: JITA, security: 'high', rigTypeIds: [], source: {},
});

const ids = (r: UsedRead): number[] => r.rows.map((x) => x.structureId);

test('structures you used from faked job rows', async () => {
  const { assets, calls } = fakeAssets(jobsOf([
    job({ jobId: 1, facilityId: S(2), holder: 'char' }),
    job({ jobId: 2, facilityId: S(1), holder: 'corp', ownerKey: 'corp:98000001' }),
    job({ jobId: 3, facilityId: S(2), holder: 'corp', ownerKey: 'corp:98000001' }), // dedupe
    job({ jobId: 4, facilityId: null }), // skipped
  ]));
  const { esi, paths } = fakeEsi();
  const c = clock();
  const r = await usedStructures(assets, esi, [], 0, { catalog, now: c.now });
  assert.deepEqual(calls, [{ holders: ['char', 'corp'] }]);
  assert.deepEqual(paths, [`/universe/structures/${S(1)}`, `/universe/structures/${S(2)}`]);
  assert.deepEqual(r.rows, [
    { structureId: S(1), already: false, structureTypeId: RAITARU, systemId: JITA, security: 'high', name: `Structure ${S(1)}` },
    { structureId: S(2), already: false, structureTypeId: RAITARU, systemId: JITA, security: 'high', name: `Structure ${S(2)}` },
  ]);
  assert.equal(r.more, null);
  assert.equal(r.state, undefined);
  assert.equal(r.npcStations, 0);
  assert.equal(r.unreadable, 0);
  assert.equal(r.badRows, 0);
});

test('untrusted job rows: every field is checked, a bad row is counted and never read', async () => {
  const { assets } = fakeAssets(jobsOf([
    null, 'x', [], job({ facilityId: -5 }), job({ facilityId: 1.5 }), job({ facilityId: Number.MAX_SAFE_INTEGER + 2 }),
    job({ facilityId: '1035000000001' as unknown as number }), job({ holder: 'alliance' as 'char' }), job({ facilityId: S(3) }),
  ]));
  const { esi, paths } = fakeEsi();
  const r = await usedStructures(assets, esi, [], 0, { catalog, now: clock().now });
  assert.deepEqual(paths, [`/universe/structures/${S(3)}`]);
  assert.equal(r.badRows, 8);
  assert.deepEqual(ids(r), [S(3)]);
  // an answer whose rows are no list is a failed read, not a throw
  const odd = await usedStructures({ async jobs() { return { ok: true, value: { asOf: 1, rows: 'no' } } as unknown as Avail<JobsResult>; } }, esi, [], 0, { catalog, now: clock().now });
  assert.equal(odd.state, 'failed');
  assert.deepEqual(odd.rows, []);
});

test('NPC stations counted, not listed', async () => {
  const { assets } = fakeAssets(jobsOf([
    job({ facilityId: STATION }), job({ facilityId: STATION }), job({ facilityId: 60000000 }), job({ facilityId: 63999999 }),
    job({ facilityId: 59999999 }), job({ facilityId: 64000000 }), // neither a station nor a structure (share.ts STATION_MIN..MAX): other
    job({ facilityId: 50000000 }),
    job({ facilityId: S(1) }),
  ]));
  const { esi, paths } = fakeEsi();
  const r = await usedStructures(assets, esi, [], 0, { catalog, now: clock().now });
  assert.equal(r.npcStations, 3);
  assert.equal(r.other, 3);
  assert.deepEqual(ids(r), [S(1)]);
  assert.deepEqual(paths, [`/universe/structures/${S(1)}`]);
});

test('at most 15 reads per call, then more', async () => {
  assert.equal(USED_READS_MAX, 15);
  const { assets } = fakeAssets(jobsOf(Array.from({ length: 20 }, (_, i) => job({ jobId: i + 1, facilityId: S(20 - i) }))));
  const { esi, paths } = fakeEsi();
  const c = clock();
  const first = await usedStructures(assets, esi, [], 0, { catalog, now: c.now });
  assert.equal(paths.length, 15);
  assert.deepEqual(ids(first), Array.from({ length: 15 }, (_, i) => S(i + 1)));
  assert.equal(first.more, S(15));
  const second = await usedStructures(assets, esi, [], first.more!, { catalog, now: c.now });
  assert.equal(paths.length, 20);
  assert.deepEqual(ids(second), [S(16), S(17), S(18), S(19), S(20)]);
  assert.equal(second.more, null);
  // a cursor that is no structure id starts from the beginning
  const bad = await usedStructures(assets, fakeEsi().esi, [], -1 as number, { catalog, now: c.now });
  assert.deepEqual(ids(bad).slice(0, 1), [S(1)]);
});

test('403 counted as not readable', async () => {
  const { assets } = fakeAssets(jobsOf([job({ facilityId: S(1) }), job({ facilityId: S(2) }), job({ facilityId: S(3) })]));
  const { esi } = fakeEsi({ [S(1)]: { status: 403, body: { error: 'Forbidden' } }, [S(3)]: { status: 500 } });
  const r = await usedStructures(assets, esi, [], 0, { catalog, now: clock().now });
  assert.equal(r.unreadable, 1);
  assert.equal(r.failed, 1);
  assert.deepEqual(ids(r), [S(2)]);
  assert.equal(r.more, null);
});

test('a 403 storm never reaches the broker structure window: 15 403s in a minute, then a wait', async () => {
  const all = Array.from({ length: 40 }, (_, i) => job({ jobId: i + 1, facilityId: S(i + 1) }));
  const { assets } = fakeAssets(jobsOf(all));
  const answers: Record<number, Answer> = {};
  for (let i = 1; i <= 40; i++) answers[S(i)] = { status: 403 };
  const { esi, paths } = fakeEsi(answers);
  const c = clock();
  const a = await usedStructures(assets, esi, [], 0, { catalog, now: c.now });
  assert.equal(a.unreadable, 15);
  assert.equal(a.more, S(15));
  c.advance(10_000);
  const b = await usedStructures(assets, esi, [], a.more!, { catalog, now: c.now });
  assert.equal(paths.length, 15, 'no read while the last minute holds 15 403s');
  assert.equal(b.state, 'wait');
  assert.equal(b.more, S(15));
  assert.deepEqual(b.rows, []);
  // past the window the reads go on
  c.advance(USED_DENY_WINDOW_MS);
  const d = await usedStructures(assets, esi, [], b.more!, { catalog, now: c.now });
  assert.equal(paths.length, 30);
  assert.equal(d.unreadable, 15);
  assert.equal(d.more, S(30));
  // the broker never caches a 403: one marked fromCache still counts
  const cached: Record<number, Answer> = {};
  for (let i = 1; i <= 40; i++) cached[S(i)] = { status: 403, fromCache: true };
  const e = fakeEsi(cached);
  const c2 = clock();
  const x = await usedStructures(assets, e.esi, [], 0, { catalog, now: c2.now });
  c2.advance(1_000);
  const y = await usedStructures(assets, e.esi, [], x.more!, { catalog, now: c2.now });
  assert.equal(x.unreadable, 15);
  assert.equal(y.state, 'wait');
  assert.equal(e.paths.length, 15);
  assert.equal(y.waitMs, USED_DENY_WINDOW_MS - 1_000, 'the wait ends when the oldest failed read leaves the window');
});

const allOf = (n: number, a: Answer): Record<number, Answer> => Object.fromEntries(Array.from({ length: n }, (_, i) => [S(i + 1), a]));
const jobsFor = (n: number) => fakeAssets(jobsOf(Array.from({ length: n }, (_, i) => job({ jobId: i + 1, facilityId: S(i + 1) })))).assets;

test('two concurrent calls (a double click) against all 403s send at most 15 reads', async () => {
  const assets = jobsFor(40);
  const { esi, paths } = fakeEsi(allOf(40, { status: 403 }));
  const c = clock();
  const [a, b] = await Promise.all([
    usedStructures(assets, esi, [], 0, { catalog, now: c.now }),
    usedStructures(assets, esi, [], 0, { catalog, now: c.now }),
  ]);
  assert.ok(paths.length <= USED_READS_MAX, `sent ${paths.length}`);
  assert.equal(a.unreadable + b.unreadable, paths.length);
  assert.ok(a.state === 'wait' || b.state === 'wait');
});

test('every failed read counts in the window: two presses in an ESI outage never reach the broker ErrorBudget', async () => {
  for (const status of [500, 502, 404, 420]) {
    const assets = jobsFor(40);
    const { esi, paths } = fakeEsi(allOf(40, { status }));
    const c = clock();
    const a = await usedStructures(assets, esi, [], 0, { catalog, now: c.now });
    assert.equal(a.failed, 15);
    const b = await usedStructures(assets, esi, [], a.more!, { catalog, now: c.now });
    assert.equal(paths.length, 15, `status ${status}`);
    assert.equal(b.state, 'wait');
  }
  // a thrown error that is one failed read counts too; a 200 with a bad body was no error at the broker and does not
  const assets = jobsFor(40);
  const thrown = fakeEsi(allOf(40, { throw: 'internal' }));
  const c = clock();
  const a = await usedStructures(assets, thrown.esi, [], 0, { catalog, now: c.now });
  const b = await usedStructures(assets, thrown.esi, [], a.more!, { catalog, now: c.now });
  assert.equal(b.state, 'wait');
  const bad = fakeEsi(allOf(40, { status: 200, body: [] }));
  const c2 = clock();
  const x = await usedStructures(assets, bad.esi, [], 0, { catalog, now: c2.now });
  const y = await usedStructures(assets, bad.esi, [], x.more!, { catalog, now: c2.now });
  assert.equal(x.failed + y.failed, 30);
  assert.equal(y.state, undefined);
});

test('a partly used window: 5 earlier failed reads leave 10 for the next call, then a wait', async () => {
  const c = clock();
  const early = fakeEsi(allOf(5, { status: 403 }));
  const first = await usedStructures(jobsFor(5), early.esi, [], 0, { catalog, now: c.now });
  assert.equal(first.unreadable, 5);
  assert.equal(first.more, null);
  c.advance(20_000);
  const { esi, paths } = fakeEsi(allOf(40, { status: 403 }));
  const r = await usedStructures(jobsFor(40), esi, [], 0, { catalog, now: c.now });
  assert.equal(paths.length, 10);
  assert.equal(r.unreadable, 10);
  assert.equal(r.state, 'wait');
  assert.equal(r.more, S(10));
  assert.equal(r.waitMs, USED_DENY_WINDOW_MS - 20_000);
});

/** A port whose one read hangs until `answer` is called; `called` resolves when the read went out. */
function hangingEsi() {
  let answer!: (r: EsiResult) => void;
  let called!: () => void;
  const out = new Promise<void>((res) => { called = res; });
  const esi: StructureEsi = {
    async granted() { return true; },
    get() { called(); return new Promise<EsiResult>((res) => { answer = res; }); },
  };
  const forbidden: EsiResult = { status: 403, body: null, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false };
  return { esi, out, answer403: () => answer(forbidden) };
}

test('a read still out holds its slot past the window, and a failed one counts from its answer', async () => {
  // still out after a full window: its slot is not dropped
  const c = clock();
  const h = hangingEsi();
  const pending = usedStructures(jobsFor(1), h.esi, [], 0, { catalog, now: c.now });
  await h.out;
  c.advance(USED_DENY_WINDOW_MS + 5_000);
  const b = fakeEsi(allOf(40, { status: 403 }));
  const r = await usedStructures(jobsFor(40), b.esi, [], 0, { catalog, now: c.now });
  assert.equal(b.paths.length, USED_READS_MAX - 1);
  assert.equal(r.state, 'wait');
  h.answer403();
  await pending;
  // a slow read that fails counts from its answer, not from when it went out
  const c2 = clock();
  const h2 = hangingEsi();
  const slow = usedStructures(jobsFor(1), h2.esi, [], 0, { catalog, now: c2.now });
  await h2.out;
  c2.advance(60_000);
  h2.answer403();
  assert.equal((await slow).unreadable, 1);
  c2.advance(10_000);
  const d = fakeEsi(allOf(40, { status: 403 }));
  await usedStructures(jobsFor(40), d.esi, [], 0, { catalog, now: c2.now });
  assert.equal(d.paths.length, USED_READS_MAX - 1);
});

test('the window survives clock jumps: the default clock is monotonic, and an entry ahead of now is kept', async (t) => {
  // default clock: performance.now, not Date.now
  let mono = clock().now();
  let wall = 1_700_000_000_000;
  t.mock.method(performance, 'now', () => mono);
  t.mock.method(Date, 'now', () => wall);
  const assets = jobsFor(40);
  const { esi, paths } = fakeEsi(allOf(40, { status: 403 }));
  const a = await usedStructures(assets, esi, [], 0, { catalog });
  assert.equal(paths.length, 15);
  wall += 24 * 3600_000; // the wall clock jumps a day ahead
  mono += 1_000;
  const b = await usedStructures(assets, esi, [], a.more!, { catalog });
  assert.equal(paths.length, 15, 'a wall-clock jump frees nothing');
  assert.equal(b.state, 'wait');
  mono += USED_DENY_WINDOW_MS;
  await usedStructures(assets, esi, [], a.more!, { catalog });
  assert.equal(paths.length, 30);
  t.mock.restoreAll();
  // an injected clock that jumps back: the entries now ahead of it still hold the window, for at most one window
  const c = clock();
  const e = fakeEsi(allOf(40, { status: 403 }));
  const x = await usedStructures(assets, e.esi, [], 0, { catalog, now: c.now });
  c.advance(-3600_000);
  const y = await usedStructures(assets, e.esi, [], x.more!, { catalog, now: c.now });
  assert.equal(e.paths.length, 15);
  assert.equal(y.state, 'wait');
  assert.ok(y.waitMs! > 0 && y.waitMs! <= USED_DENY_WINDOW_MS, `waitMs ${y.waitMs}`);
  c.advance(USED_DENY_WINDOW_MS);
  await usedStructures(assets, e.esi, [], x.more!, { catalog, now: c.now });
  assert.equal(e.paths.length, 30);
});

test('the gateway stop reasons stop the read and keep what was read', async () => {
  const { assets } = fakeAssets(jobsOf([1, 2, 3, 4].map((n) => job({ jobId: n, facilityId: S(n) }))));
  for (const code of ['rate_limited', 'esi_paused', 'gateway_disposed'] as const) {
    const { esi, paths } = fakeEsi({ [S(2)]: { throw: code } });
    const r = await usedStructures(assets, esi, [], 0, { catalog, now: clock().now });
    assert.equal(r.state, code);
    assert.deepEqual(ids(r), [S(1)]);
    assert.equal(r.more, S(1), 'the next press starts at the structure that stopped the read');
    assert.equal(paths.length, 2);
  }
  // a token without the scope, and a dead refresh token, stop too: every later read would fail the same way
  for (const [a, state] of [
    [{ throw: 'not_permitted', message: 'character 1 has not granted esi-universe.read_structures.v1; re-authorise it' }, 'no-token-scope'],
    [{ throw: 'unavailable', message: 're-authorization needed' }, 'reauth'],
    [{ throw: 'not_permitted', message: "the plugin's manifest does not list esi-universe.read_structures.v1" }, 'no-grant'],
  ] as const) {
    const { esi, paths } = fakeEsi({ [S(1)]: a });
    const r = await usedStructures(assets, esi, [], 0, { catalog, now: clock().now });
    assert.equal(r.state, state);
    assert.equal(r.more, 0);
    assert.equal(paths.length, 1);
  }
  // any other thrown error, a not_permitted of another text included, is one failed read
  for (const a of [{ throw: 'internal', message: 'boom' }, { throw: 'not_permitted', message: 'something else' }]) {
    const { esi } = fakeEsi({ [S(1)]: a });
    const r = await usedStructures(assets, esi, [], 0, { catalog, now: clock().now });
    assert.equal(r.failed, 1);
    assert.equal(r.state, undefined);
    assert.deepEqual(ids(r), [S(2), S(3), S(4)]);
  }
});

test('no scope: nothing is read', async () => {
  const { assets } = fakeAssets(jobsOf([job({ facilityId: S(1) }), job({ facilityId: STATION })]));
  const { esi, paths } = fakeEsi({}, false);
  const r = await usedStructures(assets, esi, [], 0, { catalog, now: clock().now });
  assert.equal(r.state, 'no-scope');
  assert.deepEqual(paths, []);
  assert.equal(r.npcStations, 1);
  assert.equal(r.more, 0);
});

test('already a profile is flagged', async () => {
  const { assets } = fakeAssets(jobsOf([job({ facilityId: S(1) }), job({ facilityId: S(2) }), job({ facilityId: S(3) })]));
  const { esi, paths } = fakeEsi();
  const profiles = [profile('a', S(2)), profile('b', S(2)), { ...profile('c', S(9)) }, { ...profile('d', 0), structureId: undefined }];
  const r = await usedStructures(assets, esi, profiles, 0, { catalog, now: clock().now });
  assert.deepEqual(paths, [`/universe/structures/${S(1)}`, `/universe/structures/${S(3)}`], 'a structure in a profile costs no read');
  assert.deepEqual(r.rows[1], { structureId: S(2), already: true, profileId: 'a' });
  assert.deepEqual(r.rows.map((x) => x.already), [false, true, false]);
});

test('each Assets-unavailable state', async () => {
  for (const state of ['sharing-off', 'not-official', 'no-data', 'failed'] as const) {
    const { assets } = fakeAssets({ ok: false, state, message: `msg ${state}` });
    const { esi, paths } = fakeEsi();
    const r = await usedStructures(assets, esi, [], 0, { catalog, now: clock().now });
    assert.equal(r.state, state);
    assert.equal(r.message, `msg ${state}`);
    assert.deepEqual(r.rows, []);
    assert.equal(r.more, null);
    assert.deepEqual(paths, []);
  }
  // a throwing source is the failed state, with no text of its own
  const r = await usedStructures({ async jobs() { throw new Error('secret detail'); } }, fakeEsi().esi, [], 0, { catalog, now: clock().now });
  assert.equal(r.state, 'failed');
  assert.ok(!String(r.message).includes('secret detail'));
});

test('a type outside the catalog and UPWELL_HULLS is not offered', async () => {
  const { assets } = fakeAssets(jobsOf([1, 2, 3, 4, 5, 6, 7].map((n) => job({ jobId: n, facilityId: S(n) }))));
  const { esi } = fakeEsi({
    [S(1)]: { status: 200, body: { name: 'Gate', type_id: ANSIBLEX, solar_system_id: JITA } },
    [S(2)]: { status: 200, body: { name: 'Home', type_id: ASTRAHUS, solar_system_id: WH } },
    [S(3)]: { status: 200, body: { name: 'Nowhere', type_id: RAITARU, solar_system_id: 30999999 } }, // no such system
    [S(4)]: { status: 200, body: { name: 'x'.repeat(LABEL_MAX + 1), type_id: RAITARU, solar_system_id: JITA } },
    [S(5)]: { status: 200, body: { type_id: '35825', solar_system_id: JITA } },
    [S(6)]: { status: 200, body: [] },
    [S(7)]: { status: 200, body: { name: 7, type_id: RAITARU, solar_system_id: JITA } },
  });
  const r = await usedStructures(assets, esi, [], 0, { catalog, now: clock().now });
  assert.equal(r.notIndustry, 1);
  assert.equal(r.failed, 3);
  assert.deepEqual(r.rows, [
    { structureId: S(2), already: false, structureTypeId: ASTRAHUS, systemId: WH, security: 'null', name: 'Home' },
    { structureId: S(4), already: false, structureTypeId: RAITARU, systemId: JITA, security: 'high', name: null },
    { structureId: S(7), already: false, structureTypeId: RAITARU, systemId: JITA, security: 'high', name: null },
  ]);
});
