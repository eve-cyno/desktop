// Re-pricing a created project: revision n+1 with the basis copied verbatim, the input
// plus the new price basis with explicit decisions, a fresh inputsHash. The jobs, the match floors, the claims and the facts do not move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FakeStorage } from './fakes/storage.js';
import { Store } from '../src/store/store.js';
import type { ProjectEntry, Revision } from '../src/store/schema.js';
import { inputsHash } from '../src/plan/canonical.js';
import { reprice, REPRICE_CHANGES_JOBS } from '../src/project/reprice.js';
import { cachePrices } from '../src/project/reprice-prices.js';
import type { RepricePrices } from '../src/project/reprice-prices.js';
import * as repricePrices from '../src/project/reprice-prices.js';
import type { IndexProfile as IndexProfileT } from '../src/plan/fees.js';
import { bidOf } from '../src/prices/basis.js';
import { PriceCache } from '../src/prices/cache.js';
import type { MarketCell, PriceCell } from '../src/prices/cache.js';
import { FeeSource } from '../src/prices/fees.js';
import { EsiGateway } from '../src/prices/gateway.js';
import { resetVolumesForTests, volumesOf } from '../src/prices/volume.js';
import { FakeBroker, FakeClock, settle } from './fakes/esi.js';
import { REPLAN_ENGINE_TOO_LARGE } from '../src/track/replan.js';
import { FakeData, OrdersBook, depthFile, hubTable, order } from './fakes/data.js';

const ID = '01900000-0000-7000-8000-0000000000a1';
/** The parts a re-price read names as not landed (read loosely, so the test also runs on a build without the field). */
const missingOf = (r: unknown): unknown => (r as { missing?: unknown }).missing;
/** The reads-missing text (read loosely, so the file compiles on a build without it). */
const readsMissingText = (parts: readonly string[]): unknown => (repricePrices as unknown as { readsMissingText?: (p: readonly string[]) => string }).readsMissingText?.(parts);
const CREATED = 1_800_000_000_000;
const NOW = CREATED + 3_600_000;
const BASIS = {
  claims: [{ place: 60003760, typeId: 34, quantity: 10 }],
  carried: { '4247:1:1': 2 },
  frozen: { attempts: { '11:8': 3 }, runCaps: {}, blueprints: {} },
};
const FLOORS = { '587:1:1': CREATED, '4247:1:1': CREATED + 5 };

async function project(created = CREATED, extra: Partial<Revision> = {}): Promise<{ store: Store; entry: ProjectEntry; rev1: Revision }> {
  const CREATED_AT = created;
  const input = { targets: [{ typeId: 587, quantity: 1 }], decisions: { '34:0': { choice: 'buy', decidedBy: 'user', pinned: true } } };
  const rev1 = {
    id: ID, rev: 1, baseRev: null, createdAt: CREATED_AT, basis: BASIS, sdeBuild: 'sde-1', engineVersion: '2.3.0',
    inputsHash: await inputsHash(input, BASIS as never), input, takenFacts: ['f1'], jobFloors: FLOORS, ...extra,
  } as unknown as Revision;
  const entry: ProjectEntry = {
    id: ID, name: 'Rifter', status: 'active', priority: 0, headRev: 1, createdAt: new Date(CREATED_AT).toISOString(),
    summary: { derived: true, asOf: new Date(CREATED_AT).toISOString(), stages: [], jobsTotal: 2, costTotal: '100' },
  };
  const store = await Store.open(new FakeStorage(), { now: () => CREATED_AT + 3_600_000 });
  await store.createProject(entry, rev1);
  return { store, entry, rev1 };
}

/** A plan client that answers the same two jobs, a node the input never decided, and a complete cost. */
function client(jobs = ['587:1:1', '4247:1:1']): { plan(p: Record<string, unknown>): Promise<unknown>; calls: Record<string, unknown>[] } {
  const calls: Record<string, unknown>[] = [];
  return {
    calls,
    plan: (p) => {
      calls.push(p);
      return Promise.resolve({
        engineVersion: '2.3.0', sdeBuild: 'sde-1', jobs: jobs.map((id) => ({ id })),
        nodes: [{ key: '587:1', kind: 'manufacturing', runs: 1, demand: 1 }],
        totals: { incomplete: false, cost: { total: 90 } },
      });
    },
  };
}
const live = { ok: true as const, value: { now: NOW, skills: { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5 }, stockAsOf: null, jobsAsOf: null } };

test('reprice: revision n+1 copies the basis verbatim, keeps the floors, takes the new price basis and explicit decisions', async () => {
  const { store, entry, rev1 } = await project();
  const r = await reprice(store, client(), entry, live, { v: 1, side: 'buy', hub: 'jita' });
  assert.ok(r.ok, JSON.stringify(r));
  const head = store.getRev(ID, 2)!;
  assert.equal(store.getProjectIndex()[0]!.headRev, 2);
  assert.equal(head.baseRev, 1);
  assert.equal(JSON.stringify(head.basis), JSON.stringify(rev1.basis), 'the basis is copied as written');
  assert.equal(JSON.stringify(head.jobFloors), JSON.stringify(FLOORS));
  assert.equal(JSON.stringify(head.takenFacts), JSON.stringify(['f1']));
  assert.equal(JSON.stringify(head.input.priceBasis), JSON.stringify({ v: 1, side: 'buy', hub: 'jita' }));
  assert.equal(JSON.stringify(head.input.targets), JSON.stringify(rev1.input.targets));
  const d = head.input.decisions as Record<string, { choice: string; decidedBy: string }>;
  assert.equal(d['34:0']!.decidedBy, 'user', 'the user decision stays');
  assert.equal(d['587:1']!.choice, 'build', 'the undecided node is written out');
  assert.equal(head.inputsHash, await inputsHash(head.input, head.basis as never), 'a fresh hash of the new input');
  assert.notEqual(head.inputsHash, rev1.inputsHash);
  assert.equal(store.getRev(ID, 1)!.inputsHash, rev1.inputsHash, 'revision 1 is not touched');
  assert.equal(store.getFacts(ID).length, 0, 'no fact is written: nothing is linked or unlinked');
  assert.equal(store.getProjectIndex()[0]!.summary?.costTotal, '90', 'the card shows the new cost');
});

test('reprice: back to hub sell drops the stored basis', async () => {
  const { store, entry } = await project();
  assert.ok((await reprice(store, client(), entry, live, { v: 1, side: 'buy', hub: 'jita' })).ok);
  const e2 = store.getProjectIndex()[0]!;
  const r = await reprice(store, client(), e2, live, undefined);
  assert.ok(r.ok);
  assert.equal('priceBasis' in store.getRev(ID, 3)!.input, false);
});

const ASSUME = {
  longestJobS: 86_400, fromSlots: true, slotLimits: { '90000001': { manufacturing: 10 } },
  invention: { science1: 4, science2: 4, encryption: 3, fromSkills: false },
};
const V2 = { v: 2, side: 'buy', hub: 'jita', haul: { rateH: 120_000, feeE4: 150, maxM3E4: 3_500_000_000, minRewardH: 1_000_000 }, from: { side: true, home: false, haul: true } };

test('reprice keeps assume on the new revision', async () => {
  const { store, entry } = await project(CREATED, { assume: ASSUME } as Partial<Revision>);
  const r = await reprice(store, client(), entry, live, { v: 1, side: 'buy', hub: 'jita' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(store.getRev(ID, 2)!.assume, ASSUME);
  assert.deepEqual(store.getRev(ID, 1)!.assume, ASSUME, 'revision 1 keeps its own');
  // A head without assume gives a revision without it.
  const { store: s2, entry: e2 } = await project();
  assert.ok((await reprice(s2, client(), e2, live, { v: 1, side: 'buy', hub: 'jita' })).ok);
  assert.equal('assume' in s2.getRev(ID, 2)!, false);
});

test('reprice with an undefined basis still deletes priceBasis', async () => {
  const { store, entry } = await project();
  assert.ok((await reprice(store, client(), entry, live, V2 as never)).ok);
  assert.deepEqual(store.getRev(ID, 2)!.input.priceBasis, V2, 'a v2 basis is stored as given');
  const r = await reprice(store, client(), store.getProjectIndex()[0]!, live, undefined);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal('priceBasis' in store.getRev(ID, 3)!.input, false, 'Undo to an absent basis');
});

test('reprice: jobs that would differ refuse and write nothing', async () => {
  const { store, entry } = await project();
  const answers = [['587:1:1', '4247:1:1'], ['587:1:1']];
  const c = { plan: (p: Record<string, unknown>) => client(answers.shift()).plan(p) };
  const r = await reprice(store, c, entry, live, { v: 1, side: 'buy', hub: 'jita' });
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.message, REPRICE_CHANGES_JOBS);
  assert.equal(store.getProjectIndex()[0]!.headRev, 1);
  assert.equal(store.getRev(ID, 2), null);
});

test('reprice: a revision with no basis is refused', async () => {
  const { entry, rev1 } = await project();
  const noBasis = { ...rev1, rev: 1, basis: null } as Revision;
  const s2 = await Store.open(new FakeStorage(), { now: () => NOW });
  await s2.createProject(entry, noBasis);
  const r = await reprice(s2, client(), entry, live, { v: 1, side: 'buy', hub: 'jita' });
  assert.equal(r.ok, false);
});

test('reprice: a default decision that the new basis would flip stays as the head had it, so the job ids match', async () => {
  const { store, entry } = await project();
  const seen: Array<Record<string, unknown>> = [];
  // Under the new basis (the second call) the engine would buy the node, so it runs no job, unless the head's decision is sent along.
  const flipping = {
    plan: (p: Record<string, unknown>) => {
      seen.push(p);
      const dec = (p.decisions ?? {}) as Record<string, { choice: string }>;
      const flips = seen.length === 2 && dec['587:1'] === undefined;
      return Promise.resolve({
        engineVersion: '2.3.0', sdeBuild: 'sde-1', jobs: (flips ? ['4247:1:1'] : ['587:1:1', '4247:1:1']).map((id) => ({ id })),
        nodes: [{ key: '587:1', kind: 'manufacturing', runs: 1, demand: 1 }], totals: { incomplete: false, cost: { total: 90 } },
      });
    },
  };
  const r = await reprice(store, flipping, entry, live, { v: 1, side: 'buy', hub: 'jita' });
  assert.ok(r.ok, JSON.stringify(r));
  const sent = seen[1]!.decisions as Record<string, { choice: string }> | undefined;
  assert.equal(sent?.['587:1']?.choice, 'build', 'the new-basis plan is sent the head\'s decision for the node');
});

const MK = { v: 1, side: 'market', hub: 'jita', market: { v: 1, kind: 'hub', hub: 'amarr' } } as const;
const FUT = new Date(NOW + 600_000).toISOString();
const depth = (price: bigint) => ({ ladder: [{ price, qty: 50n }], fetchedAt: 'x', expiresAt: FUT, pages: 1 });
const HUB34 = { typeId: 34, state: 'depth' as const, pending: false, depth: { ladder: [{ price: 1000n, qty: 100000n }], fetchedAt: 'x', expiresAt: FUT, pages: 1 } };

/** A plan client whose nodes name type 34 and whose cost is the sum of the snapshot units it was sent (complete only when priced). */
function summing(): { plan(p: Record<string, unknown>): Promise<unknown>; calls: Record<string, unknown>[] } {
  const calls: Record<string, unknown>[] = [];
  return {
    calls,
    plan: (p) => {
      calls.push(p);
      const px = ((p.snapshots as Record<string, unknown> | undefined)?.prices ?? {}) as Record<string, { unit: bigint; rest?: { unit: bigint } }>;
      const total = Object.values(px).reduce((a, e) => a + e.unit, 0n);
      return Promise.resolve({
        engineVersion: '2.4.0', sdeBuild: 'sde-1', jobs: [{ id: '587:1:1' }, { id: '4247:1:1' }],
        nodes: [{ key: '587:1', kind: 'manufacturing', runs: 1, demand: 1, typeId: 587 }, { key: '34:0', kind: 'buy', demand: 10, typeId: 34 }],
        totals: { incomplete: Object.keys(px).length === 0, cost: { total } },
      });
    },
  };
}
const source = (market: Map<number, MarketCell>): RepricePrices & { asked: unknown[] } => {
  const asked: unknown[] = [];
  const f: RepricePrices = async (ids, basis) => { asked.push({ ids: [...ids], side: basis.side }); return { prices: [HUB34], ...(basis.side === 'market' ? { market } : {}) }; };
  return Object.assign(f, { asked });
};

test('reprice: to my market prices from the carried market cells, the shortfall through the hub, and the card shows that cost', async () => {
  const { store, entry } = await project();
  const c = summing();
  const src = source(new Map([[34, { typeId: 34, pending: false, depth: depth(900n) }]]));
  const r = await reprice(store, c, entry, live, MK as never, {}, undefined, src);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(JSON.stringify(src.asked), JSON.stringify([{ ids: [587, 34], side: 'market' }]), 'the source is asked for the plan\'s types under the new basis');
  const sent = (c.calls[1]!.snapshots as { prices: Record<string, { unit: bigint; rest?: { unit: bigint } }> }).prices[34]!;
  assert.equal(String(sent.unit), '900');
  assert.equal(String(sent.rest?.unit), '1000');
  assert.equal('prices' in ((c.calls[0]!.snapshots ?? {}) as object), false, 'the head is planned on Track\'s price-free view');
  assert.equal(store.getProjectIndex()[0]!.summary?.costTotal, '900');
  assert.equal(JSON.stringify(store.getRev(ID, 2)!.input.priceBasis), JSON.stringify(MK));
});

test('reprice: to my market with a cell still reading or failed refuses by name, writes nothing, and never prices it at the hub', async () => {
  for (const cell of [{ typeId: 34, pending: true }, { typeId: 34, pending: false, error: { code: 'esi_timeout', at: 'x' } }, undefined]) {
    const { store, entry } = await project();
    const m = new Map<number, MarketCell>(cell === undefined ? [] : [[34, cell]]);
    const r = await reprice(store, summing(), entry, live, MK as never, {}, undefined, source(m));
    assert.equal(r.ok, false, JSON.stringify(cell));
    assert.match(r.ok === false ? r.message : '', /my market could not be read for 1 item/);
    assert.match(r.ok === false ? r.message : '', /hub numbers/);
    assert.equal(store.getProjectIndex()[0]!.headRev, 1);
    assert.equal(store.getProjectIndex()[0]!.summary?.costTotal, '100', 'the stored card is untouched');
  }
});

test('reprice: away from a market head to hub sell goes through on Track\'s price-free view of the head', async () => {
  const { store: s0, entry } = await project();
  const head = s0.getRev(ID, 1)!;
  const input = { ...head.input, priceBasis: MK };
  const rev = { ...head, input, inputsHash: await inputsHash(input, BASIS as never) } as unknown as Revision;
  const s2 = await Store.open(new FakeStorage(), { now: () => NOW });
  await s2.createProject(entry, rev);
  const r = await reprice(s2, summing(), entry, live, undefined, {}, undefined, source(new Map()));
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal('priceBasis' in s2.getRev(ID, 2)!.input, false, 'hub sell is stored as absent');
  assert.equal(s2.getProjectIndex()[0]!.summary?.costTotal, '1000', 'the hub sell cost');
});

test('reprice: a plan with an unknown price drops the card cost: the old basis\'s sum is never shown as current', async () => {
  const { store, entry } = await project();
  const open = { plan: (p: Record<string, unknown>) => client().plan(p).then((r) => ({ ...(r as object), totals: { incomplete: true, cost: { total: 50 } } })) };
  const r = await reprice(store, open, entry, live, { v: 1, side: 'buy', hub: 'jita' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(store.getProjectIndex()[0]!.summary?.costTotal, undefined, 'no cost is known at the new basis, so none is shown');
  assert.equal(store.getProjectIndex()[0]!.summary?.jobsTotal, 2, 'the rest of the card stays');
  assert.equal(store.getProjectIndex()[0]!.headRev, 2);
});

/** The real price cache on fake ESI and a fake hub table, Jita the Settings hub. */
function realCache(start: number) {
  const clock = new FakeClock(start);
  const broker = new FakeBroker(clock, 5_000);
  const book = new OrdersBook(clock, broker);
  const gateway = new EsiGateway({ esi: book.port(), clock, timer: clock });
  const data = new FakeData(clock, hubTable({ 34: 6 }, undefined, { buy: { 34: 4 }, buyVolume: { 34: 1000 } }), 0);
  const cache = new PriceCache({ gateway, data, clock, timer: clock, characterId: 90000001 });
  book.set(34, [[order({ order_id: 1, type_id: 34, price: 6, volume_remain: 1_000_000 }), order({ order_id: 2, type_id: 34, price: 4.5, volume_remain: 1_000_000, is_buy_order: true })]]);
  book.set(34, [[order({ order_id: 3, type_id: 34, price: 7, volume_remain: 50, location_id: 60008494 })]], 10000043);
  return { clock, broker, book, data, cache };
}
/** Runs `p` while the fake clock moves on, so the cache's reads land. */
async function landing<T>(clock: FakeClock, p: Promise<T>): Promise<T> {
  let done = false;
  void p.finally(() => { done = true; });
  for (let i = 0; i < 60 && !done; i++) { await clock.advance(1_000); await settle(); }
  return p;
}

test('reprice (real price cache): sell to buy shows the buy-basis cost on the card, not the old sell cost', async () => {
  const T = Date.parse('2026-12-04T12:00:00Z');
  const { store, entry } = await project(T - 3_600_000);
  const q = realCache(T);
  const prices = cachePrices({ cache: q.cache, hub: () => 'jita', timer: q.clock });
  const now = { ok: true as const, value: { ...live.value, now: T } };
  const r = await landing(q.clock, reprice(store, summing(), entry, now, { v: 1, side: 'buy', hub: 'jita' }, {}, undefined, prices));
  assert.ok(r.ok, JSON.stringify(r));
  const bid = bidOf(q.cache.cell(34)!, q.clock.now());
  assert.equal(String(bid), '450', 'the depth\'s best bid');
  assert.equal(store.getProjectIndex()[0]!.summary?.costTotal, '450', 'the card shows the buy-basis cost');
});

test('reprice (real price cache): to another hub as my market prices from its book, and a failed read of it refuses visibly', async () => {
  const T = Date.parse('2026-12-04T12:00:00Z');
  const { store, entry } = await project(T - 3_600_000);
  const q = realCache(T);
  const prices = cachePrices({ cache: q.cache, hub: () => 'jita', timer: q.clock });
  const now = { ok: true as const, value: { ...live.value, now: T } };
  const r = await landing(q.clock, reprice(store, summing(), entry, now, MK as never, {}, undefined, prices));
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(store.getProjectIndex()[0]!.summary?.costTotal, '700', 'the Amarr book\'s sell');

  const b = await project(T - 3_600_000);
  const q2 = realCache(T);
  q2.book.status.set(34, 500);
  const p2 = cachePrices({ cache: q2.cache, hub: () => 'jita', timer: q2.clock });
  const bad = await landing(q2.clock, reprice(b.store, summing(), b.entry, now, MK as never, {}, undefined, p2));
  assert.equal(bad.ok, false);
  assert.match(bad.ok === false ? bad.message : '', /my market could not be read/);
  assert.equal(b.store.getProjectIndex()[0]!.headRev, 1);
});

test('reprice (real price cache): Re-price takes a newer order-book file at the hub, at Home and at my market, though the held books are fresh', async () => {
  const T = Date.parse('2026-12-04T12:00:00Z');
  const now = { ok: true as const, value: { ...live.value, now: T } };
  const amarr = { v: 1, kind: 'hub', hub: 'amarr' };
  const file = (hub: number, other: number, asOf: number): unknown => depthFile(
    [order({ order_id: 1, type_id: 34, price: hub }), order({ order_id: 2, type_id: 34, price: other, location_id: 60008494 })], { asOf, nextBuildAt: T - 1_000, hubs: ['jita', 'amarr'] });
  for (const [name, basis, cost] of [
    ['the hub', { v: 1, side: 'sell', hub: 'jita' }, '800'],
    ['my market', MK, '500'],
    ['Home', { v: 2, side: 'sell', hub: 'jita', home: amarr, from: { side: false, home: false, haul: false } }, '500'],
  ] as const) {
    const { store, entry } = await project(T - 3_600_000);
    const q = realCache(T);
    q.data.depth = file(6, 7, T - 600_000);
    await landing(q.clock, Promise.all([q.cache.request([34]), q.cache.requestMarket({ region: 10000043, station: 60008494 }, [34])]));
    q.data.depth = file(8, 5, T - 60_000);
    const r = await landing(q.clock, reprice(store, summing(), entry, now, basis as never, {}, undefined, cachePrices({ cache: q.cache, hub: () => 'jita', timer: q.clock })));
    assert.ok(r.ok, `${name}: ${JSON.stringify(r)}`);
    assert.equal(store.getProjectIndex()[0]!.summary?.costTotal, cost, name);
    assert.equal(q.broker.calls.length, 0, `${name}: no order call`);
  }
});

test('reprice: a market read that never settles is given up after the bound and refused by name, never waited on forever', async () => {
  const T = Date.parse('2026-12-04T12:00:00Z');
  const { store, entry } = await project(T - 3_600_000);
  const q = realCache(T);
  const hang = { ...q.cache, request: q.cache.request.bind(q.cache), cell: q.cache.cell.bind(q.cache), requestMarket: () => new Promise<void>(() => undefined), marketCell: (_m: unknown, t: number) => ({ typeId: t, pending: true }) };
  const prices = cachePrices({ cache: hang, hub: () => 'jita', timer: q.clock, timeoutMs: 20_000 });
  const now = { ok: true as const, value: { ...live.value, now: T } };
  const r = await landing(q.clock, reprice(store, summing(), entry, now, MK as never, {}, undefined, prices));
  assert.equal(r.ok, false);
  assert.match(r.ok === false ? r.message : '', /still reading/);
  assert.equal(store.getProjectIndex()[0]!.headRev, 1);
});

// ---- The re-price reads packaged volumes only with a usable haul ---------------------------------------------------------
test('reprice reads (T8a, Q7b): volumes are read only when the basis has a usable haul, bounded, nulls dropped, a failed read is missing', async () => {
  const q = realCache(Date.parse('2026-12-04T12:00:00Z'));
  const asked: number[][] = [];
  const read = (v: ReadonlyMap<number, number | null> | 'fail') => async (ids: readonly number[]) => { asked.push([...ids]); if (v === 'fail') throw new Error('gateway down'); return v; };
  const haul = { rateH: 100_000, feeE4: 0, maxM3E4: 3_000_000, minRewardH: 0 };
  const withHaul = { side: 'sell' as const, hub: 'jita' as const, haul, from: { side: false, home: false, haul: false } };
  const noHaul = { side: 'sell' as const, hub: 'jita' as const };

  const a = await landing(q.clock, cachePrices({ cache: q.cache, hub: () => 'jita', timer: q.clock, volumes: read(new Map([[34, 0.01], [35, null], [36, 1.2345678]])) })([34, 35, 36], withHaul, []));
  assert.deepEqual([...(a.volumes ?? [])], [[34, 100n], [36, 12346n]], 'm3 x 10^4 as a bigint, the unknown one left out');
  assert.deepEqual(asked, [[34, 35, 36]]);

  const b = await landing(q.clock, cachePrices({ cache: q.cache, hub: () => 'jita', timer: q.clock, volumes: read(new Map([[34, 0.01]])) })([34], noHaul, []));
  assert.equal(b.volumes, undefined, 'no haul, no volumes');
  assert.equal(asked.length, 1, 'and no read was made');

  assert.equal(missingOf(a), undefined, 'a type that answered with no usable volume is not missing: it prices unhauled');

  const c = await landing(q.clock, cachePrices({ cache: q.cache, hub: () => 'jita', timer: q.clock, volumes: read('fail') })([34], withHaul, []));
  assert.equal(c.volumes, undefined, 'a failed read is no answer');
  assert.deepEqual(missingOf(c), ['volumes'], 'IND-STEP0 Q7b: and it is named as missing, so the re-price refuses');
  assert.equal(asked.length, 2);
});

// The Undo of a side switch on the project Prices page is one more re-price, so it writes the next revision and rewrites no old one.
test('reprice: an Undo writes a new revision and never rewrites the old one', async () => {
  const { store, entry } = await project();
  const V2 = { v: 2, side: 'sell', hub: 'jita', from: { side: true, home: true, haul: true } };
  assert.ok((await reprice(store, client(), entry, live, V2 as never)).ok);
  const e2 = store.getProjectIndex()[0]!;
  assert.equal(e2.headRev, 2);
  assert.ok((await reprice(store, client(), e2, live, { ...V2, side: 'buy' } as never)).ok);
  const rev2 = structuredClone(store.getRev(ID, 2)), rev3 = structuredClone(store.getRev(ID, 3));
  const e3 = store.getProjectIndex()[0]!;
  assert.equal(e3.headRev, 3);
  assert.ok((await reprice(store, client(), e3, live, V2 as never)).ok);
  assert.equal(store.getProjectIndex()[0]!.headRev, 4, 'the Undo is the next revision');
  assert.deepEqual(store.getRev(ID, 3), rev3, 'and so is the switched one the Undo undoes');
  assert.deepEqual(store.getRev(ID, 2), rev2, 'the revision before the switch is unchanged');
  assert.equal((store.getRev(ID, 3)!.input as { priceBasis: { side: string } }).priceBasis.side, 'buy', 'the switched revision keeps its basis');
  assert.equal((store.getRev(ID, 4)!.input as { priceBasis: { side: string } }).priceBasis.side, 'sell');
});

test('both re-price plans use the head\'s slot limits', async () => {
  const slots = new Map([[90000001, { manufacturing: 11, science: 3, reactions: 3 }]]);
  const withSlots = { ok: true as const, value: { ...live.value, slots } };
  const run = async (extra: Partial<Revision>) => {
    const { store, entry } = await project(CREATED, extra);
    const c = client();
    const r = await reprice(store, c, entry, withSlots, { v: 1, side: 'buy', hub: 'jita' });
    assert.ok(r.ok, JSON.stringify(r));
    kept = store.getRev(ID, 2)!.assume;
    return c.calls.map((p) => (p.snapshots as { slots?: unknown } | undefined)?.slots);
  };
  let kept: Revision['assume'];
  const headAssume = { longestJobS: 86_400, fromSlots: false, slotLimits: { '90000001': { manufacturing: 4 } } };
  const capped = await run({ assume: headAssume } as Partial<Revision>);
  assert.deepEqual(kept, headAssume, 'the new revision keeps the head\'s assume');
  assert.deepEqual(capped, [{ 90000001: { manufacturing: 4, science: 3, reactions: 3 } }, { 90000001: { manufacturing: 4, science: 3, reactions: 3 } }]);
  assert.deepEqual(await run({}), [{ 90000001: { manufacturing: 11, science: 3, reactions: 3 } }, { 90000001: { manufacturing: 11, science: 3, reactions: 3 } }], 'a head without assume sends the live totals');
});

// ---- A re-price reads the Home market the basis names ------------------------------------------------------------------
const HOME_ST = { v: 1, kind: 'station', stationId: 60008494, systemId: 30002187, regionId: 10000043, name: 'Home' } as const;
const HOME_REF = { region: 10000043, station: 60008494 };
const hubCell = (t: number) => ({ typeId: t, state: 'depth' as const, pending: false, depth: { ladder: [{ price: 1000n, qty: 100000n }], fetchedAt: 'x', expiresAt: FUT, pages: 1 } });
const homeBasis = (home: unknown, hub = 'jita') => ({ v: 2, side: 'sell', hub, home, from: { side: false, home: false, haul: false } }) as never;

/** A cache that records what is asked of it; `market` answers marketCell by the ref's station. */
function spyCache(answer: (t: number) => MarketCell | undefined = (t) => ({ typeId: t, pending: false, depth: depth(900n) })) {
  const asked: { market: unknown[]; hub: number[][] } = { market: [], hub: [] };
  const cache = {
    request: async (ids: readonly number[]) => { asked.hub.push([...ids]); },
    cell: (t: number) => hubCell(t),
    requestMarket: async (m: unknown) => { asked.market.push(m); },
    marketCell: (_m: unknown, t: number) => answer(t),
  };
  return { asked, cache };
}
const clockT = () => new FakeClock(Date.parse('2026-12-04T12:00:00Z'));

test('reprice reads (home): a re-price reads a station Home and returns its cells', async () => {
  const s = spyCache();
  const r = await cachePrices({ cache: s.cache, hub: () => 'jita', timer: clockT() })([34, 35], homeBasis(HOME_ST), []);
  assert.equal(JSON.stringify(s.asked.market), JSON.stringify([HOME_REF]), 'the Home station is asked for');
  assert.equal([...(r.home?.keys() ?? [])].join(','), '34,35');
  assert.equal(String(r.home?.get(34)?.depth?.ladder[0]?.price), '900');
});

test('reprice reads (home): a re-price reads a structure Home through the structure reader', async () => {
  const ST = { v: 1, kind: 'structure', structureId: 1035000007946, name: 'Home', characterId: 90000001 };
  const calls: unknown[] = [];
  let state: 'ok' | 'no_access' | undefined = 'ok';
  const structures = {
    request: async (id: number, ids: readonly number[]) => { calls.push([id, [...ids]]); },
    cell: (id: number, t: number) => ({ structureId: id, typeId: t, pending: false, ...(state === undefined ? {} : { state }), depth: depth(800n) }),
  };
  const s = spyCache();
  const p = cachePrices({ cache: s.cache, hub: () => 'jita', timer: clockT(), structures: structures as never });
  const r = await p([34], homeBasis(ST), []);
  assert.equal(JSON.stringify(calls), JSON.stringify([[1035000007946, [34]]]));
  assert.equal(String(r.home?.get(34)?.depth?.ladder[0]?.price), '800');
  assert.equal(s.asked.market.length, 0, 'the market read is not used for a structure');
  state = 'no_access';
  const refused = await p([34], homeBasis(ST), []);
  assert.equal(refused.home, undefined, 'a refused cell: no Home at all');
  assert.equal(missingOf(refused), undefined, 'IND-STEP0 Q7b: a lasting structure state is Home off (plan line 475), not a missing read');
  const none = await cachePrices({ cache: s.cache, hub: () => 'jita', timer: clockT() })([34], homeBasis(ST), []);
  assert.equal(none.home, undefined, 'no structure reader: no Home');
  assert.equal(missingOf(none), undefined, 'and nothing to wait for');
});

test('reprice reads (home): a Home at the basis hub reads nothing more', async () => {
  const s = spyCache();
  const r = await cachePrices({ cache: s.cache, hub: () => 'jita', timer: clockT() })([34], homeBasis({ v: 1, kind: 'hub', hub: 'amarr' }, 'amarr'), []);
  assert.equal(s.asked.market.length, 0);
  assert.equal(r.home, undefined);
});

test('reprice reads (home): a Home at the Settings hub uses the hub\'s own cells', async () => {
  const s = spyCache();
  const r = await cachePrices({ cache: s.cache, hub: () => 'jita', timer: clockT() })([34], homeBasis({ v: 1, kind: 'hub', hub: 'jita' }, 'amarr'), []);
  assert.equal(s.asked.market.length, 0, 'no market request');
  assert.equal(String(r.home?.get(34)?.depth?.ladder[0]?.price), '1000', 'the cache\'s own cell');
});

test('reprice reads (home, Q7b): a Home read that never answers ends at the timeout and is named as missing', async () => {
  const q = clockT();
  const s = spyCache();
  const asked: unknown[] = [];
  const hang = { ...s.cache, requestMarket: (m: unknown) => { asked.push(m); return new Promise<void>(() => undefined); }, marketCell: (_m: unknown, t: number) => ({ typeId: t, pending: true }) };
  const p = cachePrices({ cache: hang, hub: () => 'jita', timer: q, timeoutMs: 20_000 })([34], homeBasis(HOME_ST), []);
  await landing(q, p);
  const r = await p;
  assert.equal(JSON.stringify(asked), JSON.stringify([HOME_REF]), 'the Home read ran (it asked for the Home station) and the timeout cut it');
  assert.equal(r.home?.get(34)?.pending === true || r.home === undefined, true);
  const cells = [...(r.home?.values() ?? [])];
  assert.equal(cells.some((c) => c.depth !== undefined), false, 'no usable Home cell');
  assert.deepEqual(missingOf(r), ['home'], 'IND-STEP0 Q7b: the Home read is named as missing, so the re-price refuses');
});

test('reprice (home): a basis with a cheaper Home prices the plan from Home, through the real re-price', async () => {
  const { store, entry } = await project();
  const c = summing();
  const s = spyCache();
  const prices = cachePrices({ cache: s.cache, hub: () => 'jita', timer: clockT() });
  const r = await reprice(store, c, entry, live, homeBasis(HOME_ST, 'jita') as never, {}, undefined, prices);
  assert.ok(r.ok, JSON.stringify(r));
  const sent = (c.calls[1]!.snapshots as { prices: Record<string, { unit: bigint; rest?: { unit: bigint } }> }).prices[34]!;
  assert.equal(String(sent.unit), '900', 'Home\'s ask is in front');
  assert.equal(String(sent.rest?.unit), '1000', 'the hub prices the rest');
  assert.equal(store.getProjectIndex()[0]!.summary?.costTotal, '1800', 'the card is Home-priced: both plan types at 900 (the hub would give 2000)');
});

test('reprice (home): the head\'s plan carries no Home from the live read, and a stale Home never reaches the new plan', async () => {
  const { store, entry } = await project();
  const c = summing();
  // The live read carries a usable, cheaper Home cell; the prices source returns the hub's cell and no Home of its own.
  const liveHome = { ok: true as const, value: { ...live.value, prices: [HUB34], home: new Map([[34, { typeId: 34, pending: false, depth: depth(900n) }]]) } };
  const prices: RepricePrices = async () => ({ prices: [HUB34] });
  const r = await reprice(store, c, entry, liveHome as never, homeBasis(HOME_ST, 'jita') as never, {}, undefined, prices);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal('prices' in ((c.calls[0]!.snapshots ?? {}) as object), false, 'the head is planned on the price-free view: no Home step');
  const sent = (c.calls[1]!.snapshots as { prices: Record<string, { unit: bigint; rest?: { unit: bigint } }> }).prices[34]!;
  assert.equal(String(sent.unit), '1000', 'the new plan is priced from the hub: the live read\'s Home is not carried in');
  assert.equal(sent.rest, undefined, 'no Home step in front of the hub');
});

// ---- A re-price whose reads did not land refuses, never stores a partial cost -------------------------------------------
const STRUCT_HOME = { v: 1, kind: 'structure', structureId: 1035000007946, name: 'Home', characterId: 90000001 } as const;
const HAUL_BASIS = { v: 2, side: 'sell', hub: 'jita', haul: { rateH: 100_000, feeE4: 0, maxM3E4: 3_000_000, minRewardH: 0 }, from: { side: false, home: false, haul: false } } as const;
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);
const FEES_OK = {
  adjustedPrices: async () => ({ ok: true as const, data: new Map([[34, 100n]]), fetchedAt: 'x', expiresAt: FUT }),
  costIndices: async () => ({ ok: true as const, data: new Map([[30000142, { 1: 50 }]]), fetchedAt: 'x', expiresAt: FUT }),
};
const FAILED_READ = { ok: false as const, error: { code: 'esi_timeout', at: 'x' } };
const PROFILE = { label: 'Pilot A', systemId: 30000142 };

/** The re-price refused: the message names `part`, nothing was written, and the stored head and card stay. */
function refusedBy(r: Awaited<ReturnType<typeof reprice>>, store: Store, part: RegExp, why: string): void {
  assert.equal(r.ok, false, `${why}: refused`);
  const msg = r.ok === false ? r.message : '';
  assert.match(msg, part, `${why}: names the part`);
  assert.match(msg, /could not be read in time \(still reading or the read failed\), so nothing was re-priced\. Try again in a moment\./, `${why}: the reads-missing text`);
  assert.equal(r.ok === false && r.state, 'failed', `${why}: the re-price error state`);
  assert.equal(store.getProjectIndex()[0]!.headRev, 1, `${why}: the head stays`);
  assert.equal(store.getRev(ID, 2), null, `${why}: no revision written`);
  assert.equal(store.getProjectIndex()[0]!.summary?.costTotal, '100', `${why}: the stored card cost stays`);
}
/** The re-price went through: revision 2 is the head and the card has a cost. */
function pricedOk(r: Awaited<ReturnType<typeof reprice>>, store: Store, why: string): void {
  assert.ok(r.ok, `${why}: ${JSON.stringify(r)}`);
  assert.equal(store.getProjectIndex()[0]!.headRev, 2, `${why}: revision n+1`);
  assert.equal(typeof store.getProjectIndex()[0]!.summary?.costTotal, 'string', `${why}: the card has a cost`);
}

test('reprice (Q7b a): a structure Home whose read never settles refuses by name and writes nothing', async () => {
  const { store, entry } = await project();
  const q = clockT();
  const structures = { request: () => never<void>(), cell: (id: number, t: number) => ({ structureId: id, typeId: t, pending: true }) };
  const prices = cachePrices({ cache: spyCache().cache, hub: () => 'jita', timer: q, structures: structures as never });
  const r = await landing(q, reprice(store, summing(), entry, live, homeBasis(STRUCT_HOME), {}, undefined, prices));
  refusedBy(r, store, /^The Home market prices could not/, 'structure read never settles');
  // A structure read that settles but leaves a failed cell refuses as well.
  const b = await project();
  const failed = { request: async () => undefined, cell: (id: number, t: number) => ({ structureId: id, typeId: t, pending: false, state: 'failed' as const, error: { code: 'esi_error', at: 'x' } }) };
  const p2 = cachePrices({ cache: spyCache().cache, hub: () => 'jita', timer: clockT(), structures: failed as never });
  refusedBy(await reprice(b.store, summing(), b.entry, live, homeBasis(STRUCT_HOME), {}, undefined, p2), b.store, /^The Home market prices could not/, 'structure cell failed');
});

test('reprice (Q7b a2): a station Home whose read never settles, or whose cells stay pending, refuses by name', async () => {
  const { store, entry } = await project();
  const q = clockT();
  const hang = { ...spyCache().cache, requestMarket: () => never<void>(), marketCell: (_m: unknown, t: number) => ({ typeId: t, pending: true }) };
  const r = await landing(q, reprice(store, summing(), entry, live, homeBasis(HOME_ST), {}, undefined, cachePrices({ cache: hang, hub: () => 'jita', timer: q })));
  refusedBy(r, store, /^The Home market prices could not/, 'station read never settles');
  const b = await project();
  const pending = spyCache((t) => ({ typeId: t, pending: true }));
  const r2 = await reprice(b.store, summing(), b.entry, live, homeBasis(HOME_ST), {}, undefined, cachePrices({ cache: pending.cache, hub: () => 'jita', timer: clockT() }));
  refusedBy(r2, b.store, /^The Home market prices could not/, 'station cells stay pending');
  // A Home at the Settings hub whose cell is still reading is a Home read that did not land too.
  const c = await project();
  const hubPending = { ...spyCache().cache, cell: (t: number) => ({ ...hubCell(t), pending: true }) };
  const r3 = await reprice(c.store, summing(), c.entry, live, homeBasis({ v: 1, kind: 'hub', hub: 'jita' }, 'amarr'), {}, undefined, cachePrices({ cache: hubPending, hub: () => 'jita', timer: clockT() }));
  refusedBy(r3, c.store, /^The Home market prices could not/, 'Home at the Settings hub still reading');
});

test('reprice (Q7b b): a haul whose volume read never settles, or whose type read is refused, refuses by name', async () => {
  const { store, entry } = await project();
  const q = clockT();
  const hang = cachePrices({ cache: spyCache().cache, hub: () => 'jita', timer: q, volumes: () => never() });
  refusedBy(await landing(q, reprice(store, summing(), entry, live, HAUL_BASIS as never, {}, undefined, hang)), store, /^The item volumes for hauling could not/, 'volume read never settles');
  resetVolumesForTests();
  const b = await project();
  const gateway = { get: async (): Promise<never> => { throw Object.assign(new Error('rate limited'), { code: 'rate_limited' }); } };
  const limited = cachePrices({ cache: spyCache().cache, hub: () => 'jita', timer: clockT(), volumes: (ids) => volumesOf(gateway, ids, 90000001) });
  refusedBy(await reprice(b.store, summing(), b.entry, live, HAUL_BASIS as never, {}, undefined, limited), b.store, /^The item volumes for hauling could not/, 'a type read refused rate_limited');
  resetVolumesForTests();
});

test('reprice (Q7b c): fee reads that never settle or fail refuse by name', async () => {
  const { store, entry } = await project();
  const q = clockT();
  const hang = cachePrices({ cache: spyCache().cache, hub: () => 'jita', timer: q, fees: { ...FEES_OK, adjustedPrices: () => never() } as never });
  refusedBy(await landing(q, reprice(store, summing(), entry, live, { v: 1, side: 'buy', hub: 'jita' }, {}, undefined, hang)), store, /^The job fees could not/, 'adjusted prices never settle');
  const b = await project();
  const bad = cachePrices({ cache: spyCache().cache, hub: () => 'jita', timer: clockT(), fees: { ...FEES_OK, adjustedPrices: async () => FAILED_READ } as never });
  refusedBy(await reprice(b.store, summing(), b.entry, live, { v: 1, side: 'buy', hub: 'jita' }, {}, undefined, bad), b.store, /^The job fees could not/, 'adjusted prices ok:false');
});

test('reprice (Q7b d): a cost index read that failed, or profiles whose indices disagree, refuse', async () => {
  const withProfiles = (fees: unknown, profiles: readonly IndexProfileT[]): RepricePrices => {
    const cp = cachePrices({ cache: spyCache().cache, hub: () => 'jita', timer: clockT(), fees: fees as never });
    return (ids, b) => cp(ids, b, profiles);
  };
  const { store, entry } = await project();
  const r = await reprice(store, summing(), entry, live, { v: 1, side: 'buy', hub: 'jita' }, {}, undefined, withProfiles({ ...FEES_OK, costIndices: async () => FAILED_READ }, [PROFILE]));
  refusedBy(r, store, /^The job fees could not/, 'indices error');
  const b = await project();
  const clash = [{ label: 'Pilot A', systemId: 30000142, costIndexE4: { 1: 50 } }, { label: 'Pilot B', systemId: 30000142, costIndexE4: { 1: 70 } }] as IndexProfileT[];
  const r2 = await reprice(b.store, summing(), b.entry, live, { v: 1, side: 'buy', hub: 'jita' }, {}, undefined, withProfiles(FEES_OK, clash));
  assert.equal(r2.ok, false, 'a refused profile refuses the re-price');
  assert.match(r2.ok === false ? r2.message : '', /Profiles "Pilot A" and "Pilot B" in the same system set different manufacturing cost indices/, 'with the fee code\'s conflict text');
  assert.equal(b.store.getProjectIndex()[0]!.headRev, 1);
  assert.equal(b.store.getRev(ID, 2), null);
  assert.equal(b.store.getProjectIndex()[0]!.summary?.costTotal, '100');
});

test('reprice (Q7b e): with every read landed the re-price writes revision n+1 with its cost', async () => {
  const { store, entry } = await project();
  const structures = { request: async () => undefined, cell: (id: number, t: number) => ({ structureId: id, typeId: t, pending: false, state: 'ok' as const, depth: depth(800n) }) };
  const cp = cachePrices({ cache: spyCache().cache, hub: () => 'jita', timer: clockT(), fees: FEES_OK, structures: structures as never, volumes: async (ids) => new Map(ids.map((i) => [i, 0.01] as const)) });
  const all: RepricePrices = (ids, b) => cp(ids, b, [PROFILE]);
  const basis = { ...HAUL_BASIS, home: STRUCT_HOME };
  const reads = await all([34], basis as never, []);
  assert.equal(missingOf(reads), undefined, 'nothing is missing');
  pricedOk(await reprice(store, summing(), entry, live, basis as never, {}, undefined, all), store, 'all reads landed');
});

test('reprice (Q7b h): a structure Home refused for a lasting reason prices without Home and is not refused (plan line 475)', async () => {
  for (const state of ['no_access', 'no_scope'] as const) {
    const { store, entry } = await project();
    const c = summing();
    const structures = { request: async () => undefined, cell: (id: number, t: number) => ({ structureId: id, typeId: t, pending: false, state }) };
    const prices = cachePrices({ cache: spyCache().cache, hub: () => 'jita', timer: clockT(), structures: structures as never });
    pricedOk(await reprice(store, c, entry, live, homeBasis(STRUCT_HOME), {}, undefined, prices), store, state);
    const sent = (c.calls[1]!.snapshots as { prices: Record<string, { unit: bigint; rest?: unknown }> }).prices[34]!;
    assert.equal(String(sent.unit), '1000', `${state}: priced at the hub`);
    assert.equal(sent.rest, undefined, `${state}: no Home step`);
  }
});

test('reprice (Q7b i): a type answered with no usable volume prices unhauled and is not refused (plan line 397)', async () => {
  resetVolumesForTests();
  const { store, entry } = await project();
  const gateway = { get: async () => ({ status: 200, body: { name: 'no volume fields' }, pages: null, lastModified: null, etag: null, expiresAt: 0, fromCache: false }) as never };
  const prices = cachePrices({ cache: spyCache().cache, hub: () => 'jita', timer: clockT(), volumes: (ids) => volumesOf(gateway, ids, 90000001) });
  const reads = await prices([34], HAUL_BASIS as never, []);
  assert.equal(reads.volumes, undefined, 'no volume lands');
  assert.equal(missingOf(reads), undefined, 'and none is missing');
  pricedOk(await reprice(store, summing(), entry, live, HAUL_BASIS as never, {}, undefined, prices), store, 'no usable volume');
  resetVolumesForTests();
});

test('cachePrices (Q7b g): a never-settling Home, volume or fee read each names its part, in a fixed order', async () => {
  const q = clockT();
  const hang = { ...spyCache().cache, requestMarket: () => never<void>(), marketCell: (_m: unknown, t: number) => ({ typeId: t, pending: true }) };
  const one = async (deps: Partial<Parameters<typeof cachePrices>[0]>, basis: unknown, profiles: readonly IndexProfileT[] = []) => {
    const p = cachePrices({ cache: spyCache().cache, hub: () => 'jita', timer: q, ...deps })([34], basis as never, profiles);
    return landing(q, p);
  };
  assert.deepEqual(missingOf(await one({ cache: hang }, homeBasis(HOME_ST))), ['home']);
  assert.deepEqual(missingOf(await one({ volumes: () => never() }, HAUL_BASIS)), ['volumes']);
  assert.deepEqual(missingOf(await one({ fees: { ...FEES_OK, adjustedPrices: () => never() } as never }, { side: 'sell', hub: 'jita' })), ['fees']);
  assert.deepEqual(missingOf(await one({ fees: { ...FEES_OK, costIndices: () => never() } as never }, { side: 'sell', hub: 'jita' }, [PROFILE])), ['fees']);
  const allThree = await one({ cache: hang, volumes: () => never(), fees: { ...FEES_OK, adjustedPrices: () => never() } as never }, { ...HAUL_BASIS, home: HOME_ST });
  assert.deepEqual(missingOf(allThree), ['home', 'volumes', 'fees'], 'all three, in the fixed order');
  assert.equal(readsMissingText(['fees', 'home', 'volumes']), 'The Home market prices, item volumes for hauling and job fees could not be read in time (still reading or the read failed), so nothing was re-priced. Try again in a moment.');
  assert.equal(readsMissingText(['fees', 'home']), 'The Home market prices and job fees could not be read in time (still reading or the read failed), so nothing was re-priced. Try again in a moment.');
  // Landed fees with no profiles read no indices and are not missing.
  assert.equal(missingOf(await one({ fees: FEES_OK as never }, { side: 'sell', hub: 'jita' })), undefined);
});

// ---- A Home at the Settings hub whose read failed refuses, as a station Home does --------------------------------------
const HUB_HOME = { v: 1, kind: 'hub', hub: 'jita' } as const;
const FAILED_CELL = (t: number) => ({ typeId: t, state: 'failed' as const, pending: false, error: { code: 'esi_error', at: 'x' } });

test('reprice (Q7b2 j): a Home at the Settings hub whose cell failed with no depth refuses by name and writes nothing', async () => {
  const { store, entry } = await project();
  const failed = { ...spyCache().cache, cell: (t: number) => FAILED_CELL(t) };
  const prices = cachePrices({ cache: failed, hub: () => 'jita', timer: clockT() });
  assert.deepEqual(missingOf(await prices([34], homeBasis(HUB_HOME, 'amarr'), [])), ['home'], 'the failed hub cell is a Home read that did not land');
  refusedBy(await reprice(store, summing(), entry, live, homeBasis(HUB_HOME, 'amarr'), {}, undefined, prices), store, /^The Home market prices could not/, 'Home at the Settings hub, read failed');
  // A failed cell that still holds a lasting answer (too large to read) has landed: it is not a missing read.
  const tooLarge = { ...spyCache().cache, cell: (t: number) => ({ ...FAILED_CELL(t), state: 'estimate' as const, depthReason: 'depth_too_large' as const }) };
  const r = await cachePrices({ cache: tooLarge, hub: () => 'jita', timer: clockT() })([34], homeBasis(HUB_HOME, 'amarr'), []);
  assert.equal(missingOf(r), undefined, 'a lasting depthReason is landed, as on the station branch');
  // A failed cell that kept an older depth has landed too: it prices from that depth, as today.
  const kept = { ...spyCache().cache, cell: (t: number) => ({ ...hubCell(t), state: 'failed' as const, error: { code: 'esi_error', at: 'x' } }) };
  const k = await cachePrices({ cache: kept, hub: () => 'jita', timer: clockT() })([34], homeBasis(HUB_HOME, 'amarr'), []);
  assert.equal(missingOf(k), undefined, 'a failed read that kept its depth is landed');
  assert.equal(String(k.home?.get(34)?.depth?.ladder[0]?.price), '1000', 'and the Home cell carries that depth');
  assert.equal(k.home?.get(34)?.error, undefined, 'the Home cell pricing uses is mapped as before (no error carried)');
});

test('reprice (Q7b2 j2): a Home at the Settings hub with every cell landed writes rev n+1 with today\'s cost', async () => {
  const { store, entry } = await project();
  const c = summing();
  // With Home at the Settings hub, cachePrices reads the hub prices and the Home cells from the same cell(t), so both carry the 1300 depth.
  // Home steps lead only when cheaper than the hub entry (homeEntry: s.price < jita.unit), so here Home is never in front: the hub entry is sent.
  const homeCell = (t: number) => ({ ...hubCell(t), depth: { ladder: [{ price: 1300n, qty: 100000n }], fetchedAt: 'x', expiresAt: FUT, pages: 1 } });
  const prices = cachePrices({ cache: { ...spyCache().cache, cell: homeCell }, hub: () => 'jita', timer: clockT() });
  const read = await prices([34, 35], homeBasis(HUB_HOME, 'amarr'), []);
  assert.deepEqual([...(read.home?.keys() ?? [])].sort(), [34, 35], 'the Home cells of both types are in the read');
  assert.equal(String(read.home?.get(34)?.depth?.ladder[0]?.price), '1300', 'type 34 carries the 1300 depth');
  assert.equal(String(read.home?.get(35)?.depth?.ladder[0]?.price), '1300', 'type 35 carries the 1300 depth');
  pricedOk(await reprice(store, c, entry, live, homeBasis(HUB_HOME, 'amarr'), {}, undefined, prices), store, 'Home at the Settings hub, all landed');
  const sent = (c.calls[1]!.snapshots as { prices: Record<string, { unit: bigint; rest?: { unit: bigint } }> }).prices[34]!;
  assert.equal(String(sent.unit), '1300', 'the hub entry is sent at 1300 (Home is not cheaper, so never in front)');
  assert.equal(store.getProjectIndex()[0]!.summary?.costTotal, '2600', 'two types at 1300 each: pricing for a landed hub Home is unchanged');
});

test('reprice (Q7b2 k): a station Home cell that failed with no depth refuses by name', async () => {
  const { store, entry } = await project();
  const s = spyCache((t) => ({ typeId: t, pending: false, error: { code: 'esi_error', at: 'x' } }));
  const prices = cachePrices({ cache: s.cache, hub: () => 'jita', timer: clockT() });
  refusedBy(await reprice(store, summing(), entry, live, homeBasis(HOME_ST), {}, undefined, prices), store, /^The Home market prices could not/, 'station Home cell failed');
});

test('reprice (Q7b2 l): a structure Home with some cells in a lasting state and some unread prices with Home off', async () => {
  const asked: number[][] = [];
  const structures = {
    request: async (_id: number, ids: readonly number[]) => { asked.push([...ids]); },
    cell: (id: number, t: number) => (t === 34 ? { structureId: id, typeId: t, pending: false, state: 'no_access' as const } : { structureId: id, typeId: t, pending: true }),
  };
  const cp = cachePrices({ cache: spyCache().cache, hub: () => 'jita', timer: clockT(), structures: structures as never });
  const reads = await cp([34, 35], homeBasis(STRUCT_HOME), []);
  assert.equal(missingOf(reads), undefined, 'a lasting cell beside an unread one is Home off, not a missing read');
  assert.equal(reads.home, undefined, 'and no Home cell is used');
  // Through the re-price, the plan's types are asked with an unread one added, so the read is mixed there too.
  const mixed: RepricePrices = (ids, b, p) => cp([...ids, 35], b, p);
  const { store, entry } = await project();
  const c = summing();
  pricedOk(await reprice(store, c, entry, live, homeBasis(STRUCT_HOME), {}, undefined, mixed), store, 'mixed structure Home');
  assert.equal(asked.at(-1)!.includes(34) && asked.at(-1)!.includes(35), true, 'the last structure read was mixed');
  const sent = (c.calls[1]!.snapshots as { prices: Record<string, { unit: bigint; rest?: unknown }> }).prices[34]!;
  assert.equal(String(sent.unit), '1000', 'priced at the hub');
  assert.equal(sent.rest, undefined, 'no Home step');
});

test('reprice: an engine answer past the size cap is refused in the words of a re-plan and writes nothing', { timeout: 30_000 }, async () => {
  const { store, entry } = await project();
  const tooLarge = Object.assign(new Error('industry: the answer is larger than the client takes'), { name: 'IndustryError', code: 'too_large' });
  const r = await reprice(store, { plan: () => Promise.reject(tooLarge) }, entry, live, { v: 1, side: 'buy', hub: 'jita' });
  assert.equal(r.ok ? '' : r.message, REPLAN_ENGINE_TOO_LARGE);
  assert.equal(store.getProjectIndex()[0]!.headRev, 1);
});

// ---- A formula's own failed read leaves that formula unpriced and never refuses the re-price -------------------------------------
const FORMULA = 46200;
/** `summing()` with a running reaction in the plan; the formula is no item of it, so only the project total can hold its price. */
function reacting(): ReturnType<typeof summing> {
  const base = summing();
  return { calls: base.calls, plan: async (p) => {
    const a = await base.plan(p) as { nodes: unknown[]; totals: { incomplete: boolean; cost: { total: bigint } } };
    // The engine counts its own items only: the formula's price is not in its cost.
    const px = ((p.snapshots as Record<string, unknown> | undefined)?.prices ?? {}) as Record<string, { unit: bigint }>;
    return { ...a, nodes: [...a.nodes, { key: '16654:11', kind: 'reaction', activity: 11, runs: 1, demand: 10, stock: 0, typeId: 16654, blueprint: { typeId: FORMULA } }],
      totals: { ...a.totals, cost: { total: a.totals.cost.total - (px[FORMULA]?.unit ?? 0n) } } };
  } };
}
const FORMULA_NOTE = ['1 formula not priced, left out of the total'];
type Deps = Parameters<typeof cachePrices>[0];
const notesOf = (r: unknown): unknown => (r as { notes?: unknown }).notes;
const readFailed = (t: number): MarketCell => ({ typeId: t, pending: false, error: { code: 'esi_error', at: 'x' } });
const KI17: ReadonlyArray<{ name: string; basis: unknown; deps(bad: (t: number) => boolean): Partial<Deps>; refusal: RegExp }> = [
  { name: 'a failed volume under hauling', basis: HAUL_BASIS, refusal: /^The item volumes for hauling could not/,
    deps: (bad) => ({ volumes: async (ids) => new Map(ids.map((i) => [i, bad(i) ? 'failed' as const : 0.01] as const)) }) },
  { name: 'a volume read that never ends', basis: HAUL_BASIS, refusal: /^The item volumes for hauling could not/,
    deps: (bad) => ({ volumes: (ids) => (ids.some(bad) ? never() : Promise.resolve(new Map(ids.map((i) => [i, 0.01] as const)))) }) },
  { name: 'a failed station Home cell', basis: homeBasis(HOME_ST), refusal: /^The Home market prices could not/,
    deps: (bad) => ({ cache: spyCache((t) => (bad(t) ? readFailed(t) : { typeId: t, pending: false, depth: depth(900n) })).cache }) },
  { name: 'a station Home read that never ends', basis: homeBasis(HOME_ST), refusal: /^The Home market prices could not/,
    deps: (bad) => ({ cache: { ...spyCache((t) => (bad(t) ? { typeId: t, pending: true } : { typeId: t, pending: false, depth: depth(900n) })).cache,
      requestMarket: (_m, ids) => (ids.some(bad) ? never<void>() : Promise.resolve()) } }) },
  { name: 'a failed cell of a Home at the Settings hub', basis: homeBasis(HUB_HOME, 'amarr'), refusal: /^The Home market prices could not/,
    deps: (bad) => ({ cache: { ...spyCache().cache, cell: (t) => (bad(t) ? FAILED_CELL(t) : hubCell(t)) } }) },
  { name: 'a failed structure Home cell', basis: homeBasis(STRUCT_HOME), refusal: /^The Home market prices could not/,
    deps: (bad) => ({ structures: { request: async () => undefined, cell: (id, t) => (bad(t) ? { structureId: id, typeId: t, pending: false, state: 'failed', error: { code: 'esi_error', at: 'x' } }
      : { structureId: id, typeId: t, pending: false, state: 'ok', depth: depth(900n) }) } }) },
  { name: 'a failed cell of my market', basis: MK, refusal: /my market could not be read for 1 item/,
    deps: (bad) => ({ cache: spyCache((t) => (bad(t) ? readFailed(t) : { typeId: t, pending: false, depth: depth(900n) })).cache }) },
  { name: 'a failed hub cell', basis: { v: 1, side: 'sell', hub: 'jita' }, refusal: /^$/, deps: (bad) => ({ cache: { ...spyCache().cache, cell: (t) => (bad(t) ? FAILED_CELL(t) : hubCell(t)) } }) },
];
const ki17 = (q: FakeClock, deps: Partial<Deps>): RepricePrices => cachePrices({ cache: spyCache().cache, hub: () => 'jita', timer: q, ownedBlueprints: async () => new Set(), ...deps });
/** The plan of `summing()` names no market type for its products 587 and 16654 here, so only 34 and the formula are read. */
for (const c of KI17) {
  test(`reprice (KI-17): ${c.name} of a formula alone: re-priced without it and named; with every read landed the total holds it`, async () => {
    const run = async (bad: (t: number) => boolean) => {
      const { store, entry } = await project();
      const q = clockT();
      const r = await landing(q, reprice(store, reacting(), entry, live, c.basis as never, {}, undefined, ki17(q, c.deps(bad))));
      return { r, store, cost: store.getProjectIndex()[0]!.summary?.costTotal };
    };
    const all = await run(() => false);
    assert.ok(all.r.ok, JSON.stringify(all.r));
    assert.equal(notesOf(all.r), undefined, 'nothing is left out');
    const left = await run((t) => t === FORMULA);
    assert.ok(left.r.ok, `not refused: ${left.r.ok ? '' : left.r.message}`);
    assert.equal(left.store.getProjectIndex()[0]!.headRev, 2);
    assert.deepEqual(notesOf(left.r), FORMULA_NOTE, 'the formula is named in the words of Review');
    assert.ok(BigInt(all.cost!) > BigInt(left.cost!), `the total without the formula (${left.cost}) is the full one (${all.cost}) less its price`);
    if (c.refusal.source !== '^$') {
      const own = await run((t) => t === 34);
      assert.equal(own.r.ok, false, 'an item of the plan still refuses');
      assert.match(own.r.ok ? '' : own.r.message, c.refusal);
      assert.equal(own.store.getProjectIndex()[0]!.headRev, 1);
    }
  });
}

test('reprice: at hub buy the formula of a running reaction costs its sell price, so the total differs from hub sell only by the items bought at the bid', async () => {
  const bidAsk = (t: number) => ({ typeId: t, state: 'depth' as const, pending: false, depth: { ladder: [{ price: 1000n, qty: 100000n }], buyLadder: [{ price: 5n, qty: 100n }], fetchedAt: 'x', expiresAt: FUT, pages: 1 } });
  const costAt = async (side: 'sell' | 'buy') => {
    const { store, entry } = await project();
    const q = clockT();
    const r = await landing(q, reprice(store, reacting(), entry, live, { v: 1, side, hub: 'jita' } as never, {}, undefined, ki17(q, { cache: { ...spyCache().cache, cell: bidAsk } })));
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(notesOf(r), undefined, 'the formula has an ask: nothing is left out');
    return BigInt(store.getProjectIndex()[0]!.summary?.costTotal as string);
  };
  const sell = await costAt('sell'), buy = await costAt('buy');
  // Three items the plan prices: 1000 at sell, the bid 5 at buy (995 less each). The formula is 1000 at both; at the bid the difference would be 3980.
  assert.equal(sell - buy, 2985n);
});

// ---- the mark of the total (summary.costLacks): what a re-priced total misses ----
const OLD_MARK = { books: 9, formulas: 4 };
/** A project whose total misses OLD_MARK. */
async function marked(at = CREATED): Promise<{ store: Store; entry: ProjectEntry }> {
  const { store, entry } = await project(at);
  assert.ok(await store.patchEntry(ID, { headRev: 1, status: 'active' }, { summary: { ...entry.summary, costLacks: OLD_MARK } }));
  return { store, entry: store.getProjectIndex()[0]! };
}
/** `reacting()` that buys 34 and 35, so both are in the total. */
function buying(): ReturnType<typeof summing> {
  const base = reacting();
  return { calls: base.calls, plan: async (p) => {
    const a = await base.plan(p) as { nodes: unknown[] };
    return { ...a, nodes: [...a.nodes, { key: '35:0', kind: 'buy', demand: 5, typeId: 35 }], buyList: [{ typeId: 34, quantity: 10 }, { typeId: 35, quantity: 5 }] };
  } };
}
const estimateCell = (t: number) => ({ typeId: t, state: 'estimate' as const, pending: true, estimate: { unit: 1100n, asOf: 'x', hub: 'jita' as const } });
const sellAt = (home?: unknown) => (home === undefined ? { v: 1, side: 'sell', hub: 'jita' } : homeBasis(home)) as never;
/** Re-prices a marked project with `deps` over the cache's reads and returns what is stored. */
async function remark(basis: unknown, deps: Partial<Deps>): Promise<{ r: Awaited<ReturnType<typeof reprice>>; summary: ProjectEntry['summary']; store: Store }> {
  const { store, entry } = await marked();
  const q = clockT();
  const r = await landing(q, reprice(store, buying(), entry, live, basis as never, {}, undefined, ki17(q, deps)));
  return { r, summary: store.getProjectIndex()[0]!.summary, store };
}
const refusal = (r: Awaited<ReturnType<typeof reprice>>): string => (r.ok ? 'stored' : r.message);
const booksOut = (n: string): string => `${n} could not be read, so nothing was re-priced. Try again in a few minutes.`;
const hubOut = (...out: number[]): Partial<Deps> => ({ cache: { ...spyCache().cache, cell: (t) => (out.includes(t) ? estimateCell(t) : hubCell(t)) } });

test('reprice (mark): with every order book read the mark is gone', async () => {
  const { r, summary } = await remark(sellAt(), {});
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(typeof summary.costTotal, 'string');
  assert.equal('costLacks' in summary, false);
});

test('reprice (mark): order books still out are counted anew, a formula with its price from an estimate too', async () => {
  for (const [out, want] of [[[35], { books: 1 }], [[34, 35], { books: 2 }], [[34, 35, FORMULA], { books: 3 }]] as const) {
    const { r, summary } = await remark(sellAt(), hubOut(...out));
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(summary.costLacks, want, out.join());
  }
});

test('reprice (mark): a formula left out because its read failed is counted as a formula', async () => {
  const bad = await remark(sellAt(HOME_ST), { cache: spyCache((t) => (t === FORMULA ? readFailed(t) : { typeId: t, pending: false, depth: depth(900n) })).cache });
  assert.ok(bad.r.ok, JSON.stringify(bad.r));
  assert.deepEqual(notesOf(bad.r), FORMULA_NOTE);
  assert.deepEqual(bad.summary.costLacks, { formulas: 1 });
  const both = await remark(sellAt(), { cache: { ...spyCache().cache, cell: (t) => (t === FORMULA ? FAILED_CELL(t) : t === 35 ? estimateCell(t) : hubCell(t)) } });
  assert.deepEqual(both.summary.costLacks, { books: 1, formulas: 1 });
});

test('reprice (mark): a Home the player cannot read is not waited for; one book too large for Home is not either', async () => {
  const at = (state: string) => ({ request: async () => undefined, cell: (id: number, t: number) => ({ structureId: id, typeId: t, pending: false, state, error: { code: 'x', at: 'x' } }) }) as never;
  const noAccess = await remark(sellAt(STRUCT_HOME), { structures: at('no_access') });
  assert.ok(noAccess.r.ok, JSON.stringify(noAccess.r));
  assert.equal(noAccess.summary.costLacks, undefined);
  const noReader = await remark(sellAt(STRUCT_HOME), {});
  assert.ok(noReader.r.ok, JSON.stringify(noReader.r));
  assert.equal(noReader.summary.costLacks, undefined);
  // The Settings hub as the Home of a project priced at another hub: the same cells, with the reason a book never comes.
  const tooLarge = await remark(homeBasis(HUB_HOME, 'amarr'), { cache: { ...spyCache().cache, cell: (t) => (t === 35 ? { ...estimateCell(t), pending: false, depthReason: 'depth_too_large' } : hubCell(t)) } });
  assert.ok(tooLarge.r.ok, JSON.stringify(tooLarge.r));
  assert.equal(tooLarge.summary.costLacks, undefined);
});

test('reprice (mark): a refused re-price leaves the entry and the revision byte-equal', async () => {
  const { store, entry } = await marked();
  const was = JSON.stringify([store.getProjectIndex(), store.getRev(ID, 1)]);
  const q = clockT();
  const r = await landing(q, reprice(store, buying(), entry, live, sellAt(HOME_ST), {}, undefined, ki17(q, { cache: spyCache(readFailed).cache })));
  assert.equal(r.ok, false);
  assert.equal(JSON.stringify([store.getProjectIndex(), store.getRev(ID, 1)]), was);
  assert.equal(store.getRev(ID, 2), null);
});

test('reprice (mark): a dropped total takes its mark with it', async () => {
  const { store, entry } = await marked();
  const c = buying();
  const open = { plan: async (p: Record<string, unknown>) => ({ ...(await c.plan(p) as object), totals: { incomplete: true, cost: { total: 50n } } }) };
  const q = clockT();
  const r = await landing(q, reprice(store, open, entry, live, sellAt(), {}, undefined, ki17(q, {})));
  assert.ok(r.ok, JSON.stringify(r));
  const { summary } = store.getProjectIndex()[0]!;
  assert.deepEqual(['costTotal' in summary, 'costLacks' in summary], [false, false]);
});

test('reprice (mark): a project Industry 0.7.9 stored keeps its jobs, finish and stored basis under a re-price at the same side', async () => {
  const kept = JSON.parse(readFileSync(new URL('../../test/fixtures/industry-0.7.9/ishtar-1.json', import.meta.url), 'utf8')) as Record<string, unknown>;
  const store = await Store.open(new FakeStorage({ initial: kept }), { now: () => NOW });
  const entry = store.getProjectIndex()[0]!, head = structuredClone(store.getRev(entry.id, entry.headRev)!);
  const { costTotal: _was, ...rest } = structuredClone(entry.summary);
  const at = { ok: true as const, value: { ...live.value, now: head.createdAt + 60_000 } };
  const q = clockT();
  const again = (deps: Partial<Deps>) => landing(q, reprice(store, buying(), entry, at, head.input.priceBasis as never, {}, undefined, ki17(q, deps)));
  const was = JSON.stringify([store.getProjectIndex(), head]);
  assert.equal(refusal(await again(hubOut(35))), booksOut('1 order book'), 'its total has no mark, so it counts as one with every book read');
  assert.equal(JSON.stringify([store.getProjectIndex(), store.getRev(entry.id, entry.headRev)]), was);
  const r = await again({});
  assert.ok(r.ok, JSON.stringify(r));
  const now = store.getProjectIndex()[0]!, rev = store.getRev(entry.id, now.headRev)!;
  assert.equal(now.headRev, entry.headRev + 1);
  const { costTotal, costLacks, ...left } = now.summary;
  assert.equal(typeof costTotal, 'string');
  assert.equal(costLacks, undefined);
  assert.deepEqual(left, rest, 'the jobs, the stages and the finish');
  assert.deepEqual([rev.input.priceBasis, rev.basis, rev.jobFloors], [head.input.priceBasis, head.basis, head.jobFloors]);
});

// ---- a re-price at the same side never makes a total worse ----
/** A plan that buys 60 of each of `types` (more than `depth` sells), each at the price it is sent, and a store whose total misses `books` order books. */
async function buysOf(types: readonly number[], books: number, priceBasis?: unknown): Promise<{ store: Store; entry: ProjectEntry; plan: ReturnType<typeof summing> }> {
  const { store, entry, rev1 } = await project();
  const input = { ...rev1.input, ...(priceBasis === undefined ? {} : { priceBasis }) };
  const s2 = await Store.open(new FakeStorage(), { now: () => NOW });
  const summary = { ...entry.summary, ...(books === 0 ? {} : { costLacks: { books } }) };
  await s2.createProject({ ...entry, summary }, { ...rev1, input, inputsHash: await inputsHash(input as never, BASIS as never) } as unknown as Revision);
  void store;
  const base = summing();
  const plan = { calls: base.calls, plan: async (p: Record<string, unknown>) => {
    const a = await base.plan(p) as { nodes: unknown[] };
    return { ...a, nodes: [a.nodes[0], ...types.map((t) => ({ key: `${t}:0`, kind: 'buy', demand: 1, typeId: t }))], buyList: types.map((typeId) => ({ typeId, quantity: 60 })) };
  } };
  return { store: s2, entry: s2.getProjectIndex()[0]!, plan };
}
const SEVEN = [34, 35, 36, 37, 38, 39, 40];
const JITA_SELL = { v: 1, side: 'sell', hub: 'jita' }, JITA_BUY = { v: 1, side: 'buy', hub: 'jita' };
const stored = (store: Store): string => JSON.stringify([store.getProjectIndex(), [1, 2, 3].map((n) => store.getRev(ID, n))]);

test('reprice (never worse): five books missing: two or five missing are stored, six are refused and nothing is written', async () => {
  for (const [out, ok] of [[0, true], [2, true], [5, true], [6, false]] as const) {
    const { store, entry, plan } = await buysOf(SEVEN, 5);
    const was = stored(store), q = clockT();
    const r = await landing(q, reprice(store, plan, entry, live, JITA_SELL as never, {}, undefined, ki17(q, hubOut(...SEVEN.slice(0, out)))));
    if (ok) {
      assert.equal(refusal(r), 'stored', String(out));
      assert.deepEqual(store.getProjectIndex()[0]!.summary.costLacks, out === 0 ? undefined : { books: out });
    } else {
      assert.equal(refusal(r), booksOut('6 order books'));
      assert.equal(stored(store), was);
    }
  }
});

test('reprice (never worse): a plan without a total does not take the stored one away while a book is out', async () => {
  const { store, entry, plan } = await buysOf(SEVEN, 5);
  const was = stored(store), q = clockT();
  const open = { plan: async (p: Record<string, unknown>) => ({ ...(await plan.plan(p) as object), totals: { incomplete: true, cost: { total: 50n } } }) };
  const r = await landing(q, reprice(store, open, entry, live, JITA_SELL as never, {}, undefined, ki17(q, hubOut(34))));
  assert.equal(refusal(r), booksOut('1 order book'));
  assert.equal(stored(store), was);
});

test('reprice (never worse): Home and hauling do not make another side; the hub, the side and my market do', async () => {
  const HOME = homeBasis(HOME_ST);
  const cases: ReadonlyArray<readonly [string, unknown, unknown, boolean]> = [
    ['the same', JITA_BUY, JITA_BUY, false], ['no basis is hub sell', undefined, JITA_SELL, false], ['a Home more', undefined, HOME, false], ['hauling less', HAUL_BASIS, JITA_SELL, false],
    ['sell to buy', undefined, JITA_BUY, true], ['buy to sell', JITA_BUY, undefined, true], ['another hub', undefined, { ...JITA_SELL, hub: 'amarr' }, true], ['to my market', undefined, MK, true],
    ['another market', { ...MK, market: { v: 1, kind: 'hub', hub: 'dodixie' } }, MK, true], ['the same market', MK, MK, false],
  ];
  for (const [name, from, to, ok] of cases) {
    const { store, entry, plan } = await buysOf([34, 35], 0, from);
    const q = clockT();
    const r = await landing(q, reprice(store, plan, entry, live, to as never, {}, undefined, ki17(q, { ...hubOut(35), volumes: async (ids) => new Map(ids.map((i) => [i, 0.01] as const)) })));
    assert.equal(refusal(r), ok ? 'stored' : booksOut('1 order book'), name);
    if (ok) assert.deepEqual(store.getProjectIndex()[0]!.summary.costLacks, { books: 1 }, name);
  }
});

const NOTHING = (books: string): string => `Nothing changed: the order ${books} could still not be read. Try again in a few minutes.`;

test('reprice (nothing changed): the same total, prices and missing books write no revision and say so; more than three times too', async () => {
  for (const [types, text] of [[[34, 35], NOTHING('books of 2 items')], [[34], NOTHING('book of 1 item')]] as const) {
    const { store, plan } = await buysOf(SEVEN, 5);
    const again = async (): Promise<string> => { const q = clockT(); return refusal(await landing(q, reprice(store, plan, store.getProjectIndex()[0]!, live, JITA_SELL as never, {}, undefined, ki17(q, hubOut(...types))))); };
    assert.equal(await again(), 'stored', 'the first one changes the total');
    const was = stored(store);
    for (let i = 0; i < 4; i++) assert.equal(await again(), text);
    assert.equal(stored(store), was, 'the entry and the revisions are byte-equal');
    assert.equal(store.getProjectIndex()[0]!.headRev, 2);
  }
});

test('reprice (nothing changed): a book that never answers does not block a project: another total, count or price basis is written', async () => {
  const { store, plan } = await buysOf(SEVEN, 5);
  let unit = 1000n;
  const go = async (basis: unknown, ...out: number[]): Promise<string> => {
    const q = clockT();
    const cell = (t: number): PriceCell => (out.includes(t) ? estimateCell(t) : { ...hubCell(t), depth: { ...hubCell(t).depth, ladder: [{ price: unit, qty: 100_000n }] } }) as PriceCell;
    return refusal(await landing(q, reprice(store, plan, store.getProjectIndex()[0]!, live, basis as never, {}, undefined, ki17(q, { cache: { ...spyCache().cache, cell } }))));
  };
  const head = (): number => store.getProjectIndex()[0]!.headRev;
  assert.equal(await go(JITA_SELL, 34), 'stored');
  assert.equal(await go(JITA_SELL, 34), NOTHING('book of 1 item'));
  unit = 1200n;
  assert.equal(await go(JITA_SELL, 34), 'stored', 'the same count, another total');
  assert.deepEqual([head(), store.getProjectIndex()[0]!.summary.costLacks], [3, { books: 1 }]);
  assert.equal(await go({ ...JITA_SELL, hub: 'amarr' }, 34), 'stored', 'another hub, even at the same total');
  assert.equal(head(), 4);
});

test('reprice (nothing changed): with every book read, and without a total on both sides', async () => {
  const { store, plan } = await buysOf([34, 35], 0);
  const go = async (p: { plan(q: Record<string, unknown>): Promise<unknown> }): Promise<string> => { const q = clockT(); return refusal(await landing(q, reprice(store, p, store.getProjectIndex()[0]!, live, JITA_SELL as never, {}, undefined, ki17(q, {})))); };
  assert.equal(await go(plan), 'stored');
  assert.equal(await go(plan), 'Nothing changed: the total is the same.');
  const open = { plan: async (p: Record<string, unknown>) => ({ ...(await plan.plan(p) as object), totals: { incomplete: true, cost: { total: 50n } } }) };
  assert.equal(await go(open), 'stored', 'a total that is gone is a change');
  assert.equal(await go(open), 'Nothing changed: the total is still unknown.');
  assert.equal(store.getProjectIndex()[0]!.headRev, 3);
});

/** The real price cache, fee reads (held for an hour) and gateway on fake ESI; `off()` lets every call, or those to Amarr, fail from then on. */
function realReads(types: readonly number[]) {
  const clock = new FakeClock(NOW);
  const book = new OrdersBook(clock, new FakeBroker(clock, 100));
  const port = book.port();
  let down: 'all' | 'amarr' | null = null;
  const esi = { get: async (p: Parameters<typeof port.get>[0]) => {
    if (down === 'all' || (down === 'amarr' && p.path.includes('10000043'))) throw Object.assign(new Error('esi_error'), { code: 'esi_error' });
    const r = await port.get(p), hour = clock.now() + 3_600_000;
    if (p.path === '/markets/prices') return { ...r, expiresAt: hour, body: types.map((t) => ({ type_id: t, adjusted_price: 5, average_price: 5 })) };
    return p.path === '/industry/systems' ? { ...r, expiresAt: hour, body: [{ solar_system_id: 30000142, cost_indices: [{ activity: 'manufacturing', cost_index: 0.05 }] }] } : r;
  } };
  const gateway = new EsiGateway({ esi, clock, timer: clock });
  const row = (v: number) => Object.fromEntries(types.map((t) => [t, v]));
  const data = new FakeData(clock, hubTable(row(11), undefined, { buy: row(9), buyVolume: row(1000) }), 0);
  const cache = new PriceCache({ gateway, data, clock, timer: clock, characterId: 90000001 });
  for (const t of types) book.set(t, [[order({ order_id: t, type_id: t, price: 12.5, volume_remain: 1_000_000 }), order({ order_id: 100 + t, type_id: t, price: 10, volume_remain: 1_000_000, is_buy_order: true })]]);
  for (const t of types) book.set(t, [[order({ order_id: 200 + t, type_id: t, price: 9.5, volume_remain: 1_000_000, location_id: 60008494 })]], 10000043);
  const prices = cachePrices({ cache, fees: new FeeSource({ gateway, clock, characterId: 90000001 }), hub: () => 'jita', timer: clock, now: () => clock.now() });
  return { clock, prices, off: (what: 'all' | 'amarr' = 'all') => { down = what; } };
}

test('reprice (never worse, real cache, fees and gateway): with ESI off for 20 minutes a fully read total stays as it is; a switch of the side stores a marked total', async () => {
  const q = realReads([587, 34, 35]);
  const { store, plan } = await buysOf([34, 35], 0);
  const to = (basis: unknown) => landing(q.clock, reprice(store, plan, { id: ID }, { ok: true, value: { ...live.value, now: q.clock.now() } }, basis as never, {}, undefined, q.prices));
  assert.equal(refusal(await to(JITA_SELL)), 'stored');
  const full = store.getProjectIndex()[0]!.summary;
  assert.deepEqual([typeof full.costTotal, 'costLacks' in full], ['string', false]);
  q.off();
  await q.clock.advance(20 * 60_000);
  const was = stored(store);
  assert.equal(refusal(await to(JITA_SELL)), booksOut('2 order books'));
  assert.equal(stored(store), was, 'the entry and the revisions are byte-equal');
  assert.equal(refusal(await to(JITA_BUY)), 'stored');
  const bought = store.getProjectIndex()[0]!.summary;
  assert.equal(typeof bought.costTotal, 'string', 'the hub estimate still gives a total');
  assert.notEqual(bought.costTotal, full.costTotal);
  assert.deepEqual(bought.costLacks, { books: 2 });
});

// Track's own read, whose time the prices are judged by, may be from before the books went old: a book that is old when the reads end counts all the same.
for (const [where, basis, what] of [
  ['the hub', JITA_SELL, 'all'],
  ['Home', homeBasis({ v: 1, kind: 'hub', hub: 'amarr' }), 'amarr'],
  ['my market', MK, 'amarr'],
] as const) {
  test(`reprice (real cache): an old book of ${where} that cannot be read again never passes for a read one, whenever Track ran last`, async () => {
    for (const from of ['the same prices', 'the other side'] as const) {
      const q = realReads([587, 34, 35]);
      const { store, plan } = await buysOf([34, 35], 0);
      const ran = q.clock.now();
      const to = (side: unknown) => landing(q.clock, reprice(store, plan, { id: ID }, { ok: true, value: { ...live.value, now: ran } }, side as never, {}, undefined, q.prices));
      assert.equal(refusal(await to(basis)), 'stored');
      assert.equal('costLacks' in store.getProjectIndex()[0]!.summary, false);
      if (from === 'the other side') assert.equal(refusal(await to(JITA_BUY)), 'stored');
      q.off(what);
      await q.clock.advance(20 * 60_000);
      const was = stored(store), again = refusal(await to(basis));
      if (from === 'the same prices') {
        assert.equal(again, booksOut('2 order books'));
        assert.equal(stored(store), was, 'the entry and the revisions are byte-equal');
      } else {
        assert.equal(again, 'stored');
        const { costTotal, costLacks } = store.getProjectIndex()[0]!.summary;
        assert.deepEqual([typeof costTotal, costLacks], ['string', { books: 2 }], 'the old books price, and the total says so');
      }
    }
  });
}

// ---- what changes while a re-price reads (up to minutes) stays changed ----
test('reprice: a pause, an archive, a rename and a Track tick during a slow read are kept; only the cost is the re-price\'s own', async () => {
  const index = (store: Store): ProjectEntry => store.getProjectIndex()[0]!;
  const tick = { derived: true, asOf: new Date(NOW).toISOString(), stages: [], jobsTotal: 9, costTotal: '777', costLacks: { books: 4 } } as ProjectEntry['summary'];
  const cases: ReadonlyArray<readonly [string, (store: Store, e: ProjectEntry) => Promise<unknown>, Partial<ProjectEntry>]> = [
    ['pause', (s) => s.setStatus(ID, 'paused'), { status: 'paused' }],
    ['archive', (s) => s.setStatus(ID, 'archived'), { status: 'archived' }],
    ['rename', (s, e) => s.putProjectIndex([{ ...e, name: 'Renamed' }]), { name: 'Renamed' }],
    ['tick', (s, e) => s.patchEntry(ID, { headRev: 1, status: e.status }, { summary: tick }), { summary: tick }],
    ['tick that ends it', (s, e) => s.patchEntry(ID, { headRev: 1, status: e.status }, { summary: tick, status: 'done' }), { summary: tick, status: 'done' }],
  ];
  for (const [name, change, kept] of cases) {
    const { store, entry } = await project();
    let release = (): void => undefined, asked = (): void => undefined;
    const held = new Promise<void>((r) => { release = r; }), reading = new Promise<void>((r) => { asked = r; });
    const slow: RepricePrices = async () => { asked(); await held; return { prices: [HUB34] }; };
    const p = reprice(store, summing(), entry, live, JITA_BUY as never, {}, undefined, slow);
    await reading;
    await change(store, index(store));
    release();
    const r = await p;
    assert.ok(r.ok, `${name}: ${JSON.stringify(r)}`);
    const { costLacks: _marks, ...summary } = { ...entry.summary, ...kept.summary };
    assert.deepEqual(index(store), { ...entry, ...kept, headRev: 2, summary: { ...summary, costTotal: '1000' } }, name);
  }
});

test('reprice reads (volumes): an invention plan with a haul reads the engine volumes and takes a blueprint the pack holds at 0 from ESI, never refusing for it', async () => {
  resetVolumesForTests();
  const esi: number[] = [];
  const gateway = { get: async (_l: number, p: { path: string }) => { esi.push(Number(p.path.split('/').pop())); return { status: 200, body: { packaged_volume: 0.01 }, pages: null, lastModified: null, etag: null, expiresAt: 0, fromCache: false } as never; } };
  // Stork: its datacore inputs come from the pack; the invented blueprint 37617 is 0 there and is left out of the answer.
  const engine = async (ids: readonly number[]): Promise<ReadonlyMap<number, number>> => new Map(ids.filter((i) => i !== 37617).map((i) => [i, 1.5] as const));
  const s = spyCache();
  const r = await cachePrices({ cache: s.cache, hub: () => 'jita', timer: clockT(), volumes: (ids) => volumesOf(gateway, ids, 90000001, engine) })([34, 32877, 37617], HAUL_BASIS as never, []);
  assert.equal(r.missing, undefined, 'no read part is missing');
  assert.deepEqual(esi, [37617], 'only the blueprint the engine left out went to ESI');
  assert.deepEqual([...r.volumes!.keys()].sort((a, b) => a - b), [34, 32877, 37617]);
  assert.equal(r.volumes!.get(37617), 100n);
  assert.equal(r.volumes!.get(32877), 15_000n);
  resetVolumesForTests();
});
