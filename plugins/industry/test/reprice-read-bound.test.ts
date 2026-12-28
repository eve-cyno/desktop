// The re-price read bound under a cold page: the real EsiGateway, TokenBucket,
// volume reader, FeeSource and cachePrices on the broker-share fake (20 burst, 1/s, instant answers), driven by a fake clock. After a
// reload a re-price reads every plan type cold at the 1/s share and the gateway serves its lanes in order, so a plan of more than about
// 30 types needs more than 30 s. The bound waits while the gateway answers; it refuses only when the reads stall (REPRICE_STALL_MS with
// no answer) or at the hard cap (REPRICE_MAX_MS), and a refused re-price stores nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { FakeStorage } from './fakes/storage.js';
import { FakeBroker, FakeClock, settle } from './fakes/esi.js';
import { Store } from '../src/store/store.js';
import type { ProjectEntry, Revision } from '../src/store/schema.js';
import { inputsHash } from '../src/plan/canonical.js';
import { reprice } from '../src/project/reprice.js';
import { cachePrices } from '../src/project/reprice-prices.js';
import type { CachePricesDeps, RepriceReads } from '../src/project/reprice-prices.js';
import * as repricePrices from '../src/project/reprice-prices.js';
import type { MarketCell, PriceCell } from '../src/prices/cache.js';
import type { Market } from '../src/prices/depth.js';
import { EsiGateway } from '../src/prices/gateway.js';
import { TokenBucket } from '../src/prices/bucket.js';
import { FeeSource } from '../src/prices/fees.js';
import { resetVolumesForTests, volumesOf } from '../src/prices/volume.js';
import type { StructureCell } from '../src/prices/structure.js';

/** The hard cap (read loosely, so the file compiles on a build without it). */
const MAX_MS = (repricePrices as unknown as { REPRICE_MAX_MS?: number }).REPRICE_MAX_MS ?? 180_000;
const STALL_MS = 30_000;

const START = Date.parse('2026-12-21T13:35:00Z');
const FUT = new Date(START + 86_400_000).toISOString();
const depth = (price: bigint) => ({ ladder: [{ price, qty: 100_000n }], fetchedAt: 'x', expiresAt: FUT, pages: 1 });
const STRUCT_HOME = { v: 1, kind: 'structure', structureId: 1035000007946, name: 'Home', characterId: 90000001 } as const;
const HUB_HOME = { v: 1, kind: 'hub', hub: 'amarr' } as const;
const HAUL = { rateH: 100_000, feeE4: 0, maxM3E4: 3_000_000, minRewardH: 0 };
const FROM = { side: false, home: false, haul: false };
const HAUL_STRUCT_BASIS = { v: 2, side: 'sell', hub: 'jita', home: STRUCT_HOME, haul: HAUL, from: FROM } as const;
const HUB_HOME_BASIS = { v: 2, side: 'sell', hub: 'jita', home: HUB_HOME, from: FROM } as const;

/** The broker's answer bodies: a type's volume, the adjusted prices, an order book (empty). */
const body = (p: EsiGetParams): unknown => {
  if (p.path.startsWith('/universe/types/')) return { type_id: Number(p.path.split('/')[3]), packaged_volume: 1, volume: 1 };
  if (p.path === '/markets/prices') return [{ type_id: 34, adjusted_price: 5, average_price: 5 }];
  return [];
};

/** The gateway's answered count, read loosely (absent on a build without it). */
const answeredOf = (g: EsiGateway): number => (g as unknown as { answered?: () => number }).answered?.() ?? 0;

/**
 * A cold page on the share fake: the share and the client bucket spent by `drained` page-open reads, the hub depth (`hubCold`) and a
 * hub Home (one lane-3 read per type) read through the gateway, a structure Home read through the gateway with its own bucket.
 */
function coldPage(o: { drained: number; hubCold: boolean }) {
  resetVolumesForTests();
  const clock = new FakeClock(START);
  const broker = new FakeBroker(clock, 0);
  const esi = { get: async (p: EsiGetParams): Promise<EsiResult> => ({ ...(await broker.get(p)), body: body(p) }) };
  const gateway = new EsiGateway({ esi, clock, timer: clock });
  for (let i = 0; i < o.drained; i++) void gateway.get(3, { characterId: 1, path: '/markets/10000002/orders', query: { type_id: 900_000 + i } }).catch(() => undefined);
  const hubRead = new Set<number>();
  const homeRead = new Set<number>();
  const structRead = new Set<number>();
  const own = new TokenBucket(clock);
  const orders = (region: number, t: number) => gateway.get(3, { characterId: 1, path: `/markets/${region}/orders`, query: { type_id: t } });
  const cache = {
    request: async (ids: readonly number[]): Promise<void> => {
      if (!o.hubCold) { ids.forEach((t) => hubRead.add(t)); return; }
      await Promise.all(ids.map((t) => orders(10000002, t).then(() => { hubRead.add(t); })));
    },
    cell: (t: number): PriceCell | undefined => (hubRead.has(t) ? { typeId: t, state: 'depth', pending: false, depth: depth(1000n) } as PriceCell : { typeId: t, pending: true } as PriceCell),
    requestMarket: async (_m: Market, ids: readonly number[]): Promise<void> => { await Promise.all(ids.map((t) => orders(10000043, t).then(() => { homeRead.add(t); }))); },
    marketCell: (_m: Market, t: number): MarketCell | undefined => (homeRead.has(t) ? { typeId: t, pending: false, depth: depth(900n) } : { typeId: t, pending: true }),
  };
  const structures = {
    request: (_id: number, ids: readonly number[]): Promise<void> =>
      gateway.get(3, { characterId: 1, path: `/markets/structures/${STRUCT_HOME.structureId}` }, { bucket: own }).then(() => { ids.forEach((t) => structRead.add(t)); }),
    cell: (sid: number, t: number): StructureCell | undefined =>
      (structRead.has(t) ? { structureId: sid, typeId: t, pending: false, state: 'ok', depth: depth(800n) } as StructureCell : undefined),
  };
  const fees = new FeeSource({ gateway, clock, characterId: 1 });
  const deps = {
    cache, fees, structures, hub: () => 'jita' as const, timer: clock,
    volumes: (ids: readonly number[]) => volumesOf(gateway, ids, 1),
    progress: () => answeredOf(gateway),
  };
  return { clock, broker, gateway, deps, prices: cachePrices(deps as unknown as CachePricesDeps) };
}

/** Moves the fake clock a second at a time until `p` settles (at most `maxS` seconds); the settled value and the fake ms it took. */
async function drive<T>(clock: FakeClock, p: Promise<T>, maxS = 400): Promise<{ v: T; ms: number }> {
  const t0 = clock.now();
  let done = false, at = t0;
  void p.then(() => { done = true; at = clock.now(); }, () => { done = true; at = clock.now(); });
  await settle();
  for (let i = 0; i < maxS && !done; i++) { await clock.advance(1_000); await settle(); }
  return { v: await p, ms: at - t0 };
}

const missingOf = (r: RepriceReads): readonly string[] => r.missing ?? [];
const typesN = (n: number): number[] => Array.from({ length: n }, (_, i) => 1000 + i);

// ---- the end-to-end re-price ---------------------------------------------------------------------------------------------------------
const ID = '01900000-0000-7000-8000-0000000000b7';
const BASIS = { claims: [], carried: {}, frozen: { attempts: {}, runCaps: {}, blueprints: {} } };

async function project(): Promise<{ store: Store; entry: ProjectEntry }> {
  const input = { targets: [{ typeId: 587, quantity: 1 }], decisions: {} };
  const rev1 = {
    id: ID, rev: 1, baseRev: null, createdAt: START - 3_600_000, basis: BASIS, sdeBuild: 'sde-1', engineVersion: '2.3.0',
    inputsHash: await inputsHash(input, BASIS as never), input, takenFacts: [], jobFloors: {},
  } as unknown as Revision;
  const entry: ProjectEntry = {
    id: ID, name: 'Rifter', status: 'active', priority: 0, headRev: 1, createdAt: new Date(START - 3_600_000).toISOString(),
    summary: { derived: true, asOf: new Date(START - 3_600_000).toISOString(), stages: [], jobsTotal: 1, costTotal: '100' },
  };
  const store = await Store.open(new FakeStorage(), { now: () => START });
  await store.createProject(entry, rev1);
  return { store, entry };
}

/** A plan client whose nodes buy each of `ids` and whose cost sums the snapshot units it was sent. */
function client(ids: readonly number[]) {
  return {
    plan: (p: Record<string, unknown>) => {
      const px = ((p.snapshots as Record<string, unknown> | undefined)?.prices ?? {}) as Record<string, { unit: bigint }>;
      const total = Object.values(px).reduce((a, e) => a + e.unit, 0n);
      return Promise.resolve({
        engineVersion: '2.4.0', sdeBuild: 'sde-1', jobs: [{ id: '587:1:1' }],
        nodes: [{ key: '587:1', kind: 'manufacturing', runs: 1, demand: 1, typeId: 587 }, ...ids.map((t) => ({ key: `${t}:0`, kind: 'buy', demand: 1, typeId: t }))],
        totals: { incomplete: Object.keys(px).length === 0, cost: { total } },
      });
    },
  };
}
const live = { ok: true as const, value: { now: START, skills: { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5 }, stockAsOf: null, jobsAsOf: null } };

// ---- cases -------------------------------------------------------------------------------------------------------------------------------
test('reprice read bound (F1 T1): 60 cold types with the share spent, a haul and a structure Home: every read lands, nothing missing', async () => {
  const pg = coldPage({ drained: 20, hubCold: false });
  try {
    const { v: r, ms } = await drive(pg.clock, pg.prices(typesN(60), HAUL_STRUCT_BASIS as never, []));
    assert.deepEqual(missingOf(r), [], `nothing is missing (took ${ms} ms)`);
    assert.equal(r.volumes?.size, 60, 'every volume landed');
    assert.equal(r.home?.size, 60, 'the structure Home landed');
    assert.equal(r.adjustedPrices !== undefined, true, 'the fees landed');
    assert.equal(ms > STALL_MS, true, `the reads took longer than one stall window (${ms} ms), so a fixed 30 s bound cannot hold them`);
    assert.equal(ms < MAX_MS, true, 'and ended before the cap');
  } finally { pg.gateway.dispose(); resetVolumesForTests(); }
});

test('reprice read bound (F1 T2): the same cold page re-prices end to end and writes revision n+1', async () => {
  const pg = coldPage({ drained: 20, hubCold: false });
  try {
    const { store, entry } = await project();
    const { v: r } = await drive(pg.clock, reprice(store, client(typesN(60)), entry, live, HAUL_STRUCT_BASIS as never, {}, undefined, pg.prices));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(store.getProjectIndex()[0]!.headRev, 2, 'revision n+1 is the head');
    assert.equal(store.getRev(ID, 2) !== null, true, 'revision 2 was written');
  } finally { pg.gateway.dispose(); resetVolumesForTests(); }
});

test('reprice read bound (F1 T3): a hub Home that is not the Settings hub, 60 cold cells, lands', async () => {
  const pg = coldPage({ drained: 20, hubCold: true });
  try {
    const { v: r, ms } = await drive(pg.clock, pg.prices(typesN(60), HUB_HOME_BASIS as never, []));
    assert.deepEqual(missingOf(r), [], `nothing is missing (took ${ms} ms)`);
    assert.equal(r.home?.size, 60, 'every Home cell landed');
    assert.equal(ms > STALL_MS, true, `the reads took longer than one stall window (${ms} ms)`);
  } finally { pg.gateway.dispose(); resetVolumesForTests(); }
});

test('reprice read bound (F1 T4): a read that never answers, with no other answer landing, refuses after the stall window, nothing stored', async () => {
  const clock = new FakeClock(START);
  const gateway = new EsiGateway({ esi: new FakeBroker(clock, 0), clock, timer: clock });
  const warm = {
    request: async () => undefined,
    cell: (t: number) => ({ typeId: t, state: 'depth', pending: false, depth: depth(1000n) }) as PriceCell,
    requestMarket: async () => undefined,
    marketCell: () => undefined,
  };
  const structures = { request: () => new Promise<void>(() => undefined), cell: (id: number, t: number) => ({ structureId: id, typeId: t, pending: true }) as StructureCell };
  const deps = { cache: warm, structures, hub: () => 'jita' as const, timer: clock, progress: () => answeredOf(gateway) };
  try {
    const { store, entry } = await project();
    const basis = { v: 2, side: 'sell', hub: 'jita', home: STRUCT_HOME, from: FROM };
    const { v: r, ms } = await drive(clock, reprice(store, client([34]), entry, live, basis as never, {}, undefined, cachePrices(deps as unknown as CachePricesDeps)));
    assert.equal(r.ok, false, 'refused');
    assert.equal(r.ok === false ? r.message : '', 'The Home market prices could not be read in time (still reading or the read failed), so nothing was re-priced. Try again in a moment.');
    assert.equal(ms >= STALL_MS && ms <= STALL_MS + 1_000, true, `refused at the stall window, not later (${ms} ms)`);
    assert.equal(store.getProjectIndex()[0]!.headRev, 1, 'the head stays');
    assert.equal(store.getRev(ID, 2), null, 'no revision written');
    assert.equal(store.getProjectIndex()[0]!.summary?.costTotal, '100', 'the stored card cost stays');
  } finally { gateway.dispose(); }
});

test('reprice read bound (F1 T5): reads that keep answering but never complete the set refuse at the hard cap, nothing stored', async () => {
  // 300 cold hub-Home cells at 1/s: the gateway answers every second, but the set needs about 300 s.
  const pg = coldPage({ drained: 20, hubCold: false });
  try {
    const { store, entry } = await project();
    const { v: r, ms } = await drive(pg.clock, reprice(store, client(typesN(300)), entry, live, HUB_HOME_BASIS as never, {}, undefined, pg.prices), 600);
    assert.equal(r.ok, false, 'refused');
    assert.equal(r.ok === false ? r.message : '', 'The Home market prices could not be read in time (still reading or the read failed), so nothing was re-priced. Try again in a moment.');
    assert.equal(ms >= MAX_MS && ms <= MAX_MS + 1_000, true, `refused at the cap, while the reads still answered (${ms} ms)`);
    assert.equal(store.getProjectIndex()[0]!.headRev, 1, 'the head stays');
    assert.equal(store.getRev(ID, 2), null, 'no revision written');
  } finally { pg.gateway.dispose(); resetVolumesForTests(); }
});

test('gateway answered (F1): an answer and an error count; a requeued rate refusal and a call timed out do not', async () => {
  const clock = new FakeClock(START);
  const broker = new FakeBroker(clock, 0);
  let hang = false;
  const esi = { get: (p: EsiGetParams): Promise<EsiResult> => (hang ? new Promise<EsiResult>(() => undefined) : broker.get(p)) };
  const gateway = new EsiGateway({ esi, clock, timer: clock });
  try {
    await gateway.get(1, { characterId: 1, path: '/a' });
    assert.equal(answeredOf(gateway), 1, 'an answer counts');
    broker.failNext.push(FakeBroker.error('esi_error'));
    await gateway.get(1, { characterId: 1, path: '/b' }).catch(() => undefined);
    assert.equal(answeredOf(gateway), 2, 'an error passed to the caller counts');
    broker.drain(20);
    const refused = gateway.get(1, { characterId: 1, path: '/c' });
    // The broker's share is spent: the first try is refused and put back, the gateway waits a refill period, the next try answers.
    await clock.advance(3_000);
    await refused;
    assert.equal(broker.refusals >= 1, true, 'the call was refused for the rate first');
    assert.equal(answeredOf(gateway), 3, 'a refusal put back in its lane does not count; its later answer counts once');
    hang = true;
    const out = gateway.get(1, { characterId: 1, path: '/d' }).catch((e: { code?: string }) => e.code);
    await clock.advance(21_000);
    assert.equal(await out, 'esi_timeout');
    assert.equal(answeredOf(gateway), 3, 'a call given up after the call timeout does not count');
  } finally { gateway.dispose(); }
});
