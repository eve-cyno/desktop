// The estimate mark of a stored total (summary.costLacks, schema 5): which prices count as not read, on cells of the real price cache, and
// what happens to the projects Industry 0.7.8 and 0.7.9 stored. The mark after the wizard's Create is in review-late-random.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { EsiGetParams, EsiResult, StorageNamespace } from '@eve-cyno/plugin-api';
import { FakeClock } from './fakes/esi.js';
import { FakeData, hubTable, order } from './fakes/data.js';
import { FakeStorage } from './fakes/storage.js';
import { Store } from '../src/store/store.js';
import type { ProjectEntry } from '../src/store/schema.js';
import { PriceCache } from '../src/prices/cache.js';
import type { MarketCell, PriceCell } from '../src/prices/cache.js';
import { projectParts, totalLacks } from '../src/project/total.js';
import type { Formula } from '../src/project/total.js';
import type { Live } from '../src/plan/snapshots.js';
import { homeCounts } from '../src/ui/home-line.js';
import { ZERO_SKILLS } from '../src/ui/wizard-steps.js';
import { createLive } from '../src/ui/wizard-plan.js';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const HOME = { v: 1, kind: 'station', stationId: 60099999, systemId: 30000001, regionId: 10000001, name: 'Home station' } as const;
const FROM = { side: true, home: true, haul: true };
const basis = (over: Record<string, unknown> = {}) => ({ priceBasis: { v: 2, side: 'sell', hub: 'jita', from: FROM, ...over } });
const JITA = basis(), WITH_HOME = basis({ home: HOME });

type Book = 'read' | 'out' | 'failed' | 'large' | 'empty';
const [READ, OUT, FAILED, LARGE, EMPTY, NEVER] = [34, 35, 36, 37, 38, 39] as const;
const BOOKS: Record<number, Book> = { [READ]: 'read', [OUT]: 'out', [FAILED]: 'failed', [LARGE]: 'large', [EMPTY]: 'empty' };

/** The real price cache; a type's book at the hub and at Home answers as told, and every type but NEVER is asked. `life`: how long an answer says it is good (ms). */
async function books(hub: Record<number, Book> = BOOKS, home: Record<number, Book> = {}, life = 300_000) {
  const clock = new FakeClock(NOW);
  const get = (_lane: number, p: EsiGetParams): Promise<EsiResult> => {
    const type = Number(p.query?.type_id), atHome = p.path.includes(String(HOME.regionId));
    const how = (atHome ? home : hub)[type] ?? 'read';
    if (how === 'out') return new Promise(() => undefined);
    if (how === 'failed') return Promise.reject(new Error('the read failed'));
    const body = how === 'empty' ? [] : [order({ order_id: type, type_id: type, price: atHome ? 5 : 10, volume_remain: 1_000_000, ...(atHome ? { location_id: HOME.stationId } : {}) })];
    return Promise.resolve({ status: 200, pages: how === 'large' ? 11 : 1, expiresAt: clock.now() + life, body } as unknown as EsiResult);
  };
  const all = [...new Set([...Object.keys(hub), ...Object.keys(home)].map(Number))];
  const cache = new PriceCache({ gateway: { get, answered: () => 0 } as never, data: new FakeData(clock, hubTable(Object.fromEntries(all.map((t) => [t, 10])))) as never, clock, timer: clock, characterId: 90000001 });
  void cache.request(all);
  void cache.requestMarket({ region: HOME.regionId, station: HOME.stationId }, Object.keys(home).map(Number));
  for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r));
  const live = (over: Partial<Live> = {}): Live => ({
    now: clock.now(), skills: ZERO_SKILLS, prices: all.map((t) => cache.cell(t)).filter((x): x is PriceCell => x !== undefined),
    ...(Object.keys(home).length === 0 ? {} : { home: new Map(Object.keys(home).map(Number).flatMap((t): Array<[number, MarketCell]> => { const x = cache.marketCell({ region: HOME.regionId, station: HOME.stationId }, t); return x === undefined ? [] : [[t, x]]; })) }),
    ...over,
  });
  return { clock, cache, live };
}
/** An engine answer that buys `types`; a reaction it runs per formula. */
const answer = (types: readonly number[], formulas: readonly Formula[] = [], incomplete = false) => ({
  nodes: formulas.flatMap((f) => f.nodes.map((key) => ({ key, activity: 11, demand: 1, stock: 0, runs: 1, blueprint: { typeId: f.typeId } }))),
  jobs: [], buyList: types.map((typeId) => ({ typeId, quantity: 3 })), totals: { incomplete, cost: { total: 500 } },
});
const formula = (typeId: number): Formula => ({ typeId, name: `Formula ${typeId}`, nodes: [`${typeId}0:11`] });

test('totalLacks: waiting, failed and never asked books count; a read, an empty and a too large one do not', async () => {
  const { live } = await books();
  const count = (types: number[], input = JITA, over: Partial<Live> = {}) => totalLacks(answer(types), live(over), input, []);
  assert.deepEqual([OUT, FAILED, NEVER].map((t) => count([t])), [{ books: 1 }, { books: 1 }, { books: 1 }]);
  assert.deepEqual([READ, EMPTY, LARGE].map((t) => count([t])), [undefined, undefined, undefined]);
  assert.deepEqual(count([READ, OUT, FAILED, LARGE, EMPTY, NEVER]), { books: 3 });
  assert.deepEqual(count([OUT, OUT]), { books: 1 }, 'a type counts once');
  assert.deepEqual(count([READ]), undefined, 'the book of a type the plan builds is no part of the total');
  assert.deepEqual(count([OUT, FAILED], JITA, { ownPrices: { [String(OUT)]: '700' } as never }), { books: 1 }, 'an own price needs no book');
  assert.deepEqual(count([READ, OUT], basis({ side: 'buy' })), { books: 1 }, 'at Jita buy a read book is read too');
  assert.deepEqual(count([READ, OUT], {} as never), { books: 1 }, 'and with no stored basis');
  assert.equal(totalLacks({ ...answer([]), buyList: [{ typeId: OUT, quantity: 0 }] }, live(), JITA, []), undefined, 'nothing is bought');
});

test('totalLacks: a book past its age counts until it is read again', async () => {
  const { live, clock } = await books();
  await clock.advance(14 * 60_000);
  assert.equal(totalLacks(answer([READ]), live(), JITA, []), undefined);
  await clock.advance(2 * 60_000);
  assert.deepEqual(totalLacks(answer([READ]), live(), JITA, []), { books: 1 });
});

test('the mark follows the end of the book itself: 30 minutes for one with an end of its own, as from the order-book file, 15 for one from ESI; at the hub and at Home, also in Create', async () => {
  const read: Record<number, Book> = { [READ]: 'read' };
  for (const [life, fresh, old] of [[30 * 60_000, 29, 30], [300_000, 14, 15]] as const) {
    for (const input of [JITA, WITH_HOME]) {
      const { cache, clock, live } = await books(read, read, life);
      const c = { s: { basis: input.priceBasis, volumes: new Map(), volumeNone: new Set(), stale: new Map(), paste: '', selected: null }, deps: { hub: 'jita', prices: cache, clock } } as unknown as Parameters<typeof createLive>[0];
      const marks = (): unknown[] => [totalLacks(answer([READ]), live(), input, []), totalLacks(answer([READ]), createLive(c, live()), input, [])];
      await clock.advance(fresh * 60_000);
      assert.deepEqual(marks(), [undefined, undefined], `${fresh} minutes`);
      assert.equal(createLive(c, live()).hubOld, undefined);
      await clock.advance((old - fresh) * 60_000);
      assert.deepEqual(marks(), [{ books: 1 }, { books: 1 }], `${old} minutes`);
      assert.deepEqual([...createLive(c, live()).hubOld!], [READ]);
    }
  }
});

test('the line about Home: orders a newer book has replaced since are old at their own end, as the plan took them', async () => {
  const read: Record<number, Book> = { [READ]: 'read' };
  const { live, clock } = await books(read, read, 30 * 60_000);
  const used = live(), depth = used.home!.get(READ)!.depth!;
  const taken = new Map([[READ, { pending: false, at: depth.fetchedAt, until: Date.parse(depth.expiresAt) }]]);
  await clock.advance(20 * 60_000);
  const newer = new Map([[READ, { pending: false, at: new Date(clock.now()).toISOString(), until: clock.now() + 1_800_000 }]]);
  const at = homeCounts([READ], used, newer, clock.now(), taken);
  assert.deepEqual([at.aged, at.nextAt], [0, NOW + 30 * 60_000]);
  await clock.advance(10 * 60_000);
  assert.equal(homeCounts([READ], used, newer, clock.now(), taken).aged, 1);
});

test('totalLacks: with a Home its book counts too, not for a Home that is the hub, cannot be read or has too many orders', async () => {
  const all: Record<number, Book> = { [READ]: 'read', [OUT]: 'read', [FAILED]: 'read', [LARGE]: 'read', [EMPTY]: 'read' };
  const { live } = await books(all, BOOKS);
  const count = (types: number[], input = WITH_HOME, over: Partial<Live> = {}) => totalLacks(answer(types), live(over), input, []);
  assert.deepEqual([READ, EMPTY, LARGE].map((t) => count([t])), [undefined, undefined, undefined]);
  assert.deepEqual([OUT, FAILED].map((t) => count([t])), [{ books: 1 }, { books: 1 }]);
  assert.deepEqual(count([OUT, FAILED], WITH_HOME, { ownPrices: { [String(OUT)]: '700' } as never }), { books: 1 });
  assert.deepEqual(count([READ, OUT, FAILED], WITH_HOME, { home: undefined }), { books: 3 }, 'no Home book came');
  assert.equal(count([READ, OUT, FAILED], WITH_HOME, { home: undefined, homeOff: true }), undefined, 'the player may not read that Home');
  assert.equal(count([OUT], basis({ home: { v: 1, kind: 'hub', hub: 'jita' } })), undefined, 'Home is the hub');
  assert.equal(count([OUT], JITA), undefined, 'no Home');
  assert.equal(count([OUT], { priceBasis: { v: 1, side: 'market', hub: 'jita', market: HOME } } as never, { market: live().home }) !== undefined, true, 'a chosen market is read from its own cells');
  assert.equal(count([READ], { priceBasis: { v: 1, side: 'market', hub: 'jita', market: HOME } } as never, { market: live().home, home: undefined }), undefined);
  const hubOut = await books({ [READ]: 'out' }, { [READ]: 'read' });
  assert.deepEqual(totalLacks(answer([READ]), hubOut.live(), WITH_HOME, []), { books: 1 }, 'the hub price decides which Home orders are used');
});

test('totalLacks counts for Home the items the line about Home prices says are not read or could not be', async () => {
  const types = [READ, OUT, FAILED, LARGE, EMPTY, NEVER];
  const { live, cache, clock } = await books(Object.fromEntries(types.map((t) => [t, 'read' as const])), BOOKS);
  const now = live(), seen = new Map([...now.home!].map(([t, x]) => [t, { pending: x.pending, ...(x.depth ? { at: x.depth.fetchedAt } : {}), ...(x.error ? { bad: x.error.code } : {}) }] as const));
  for (let mask = 1; mask < 2 ** types.length; mask++) {
    const bought = types.filter((_, i) => mask & (1 << i));
    const n = homeCounts(bought, now, seen, clock.now());
    assert.equal(totalLacks(answer(bought), now, WITH_HOME, [])?.books ?? 0, n.failed + n.waiting, bought.join());
  }
  const { failed, waiting, large, aged } = homeCounts(types, now, seen, clock.now());
  assert.deepEqual({ failed, waiting, large, aged }, { failed: 1, waiting: 2, large: 1, aged: 0 });
  assert.equal(cache.marketCell({ region: HOME.regionId, station: HOME.stationId }, NEVER), undefined);
});

test('Create: at a Home that is the hub of Settings a book with too many orders is not waited for', async () => {
  const { cache, clock, live } = await books();
  const input = basis({ hub: 'amarr', home: { v: 1, kind: 'hub', hub: 'jita' } });
  const c = { s: { basis: input.priceBasis, volumes: new Map(), stale: new Map(), paste: '', selected: null }, deps: { hub: 'jita', prices: cache, clock } } as unknown as Parameters<typeof createLive>[0];
  const count = (t: number): unknown => totalLacks(answer([t]), createLive(c, live()), input, []);
  assert.deepEqual([READ, EMPTY, LARGE].map(count), [undefined, undefined, undefined]);
  assert.deepEqual([OUT, FAILED].map(count), [{ books: 1 }, { books: 1 }]);
});

test('totalLacks: at my market an unread hub book counts only where the orders there do not cover the line', async () => {
  const hubOut: Record<number, Book> = { [READ]: 'out', [FAILED]: 'failed', [LARGE]: 'large', [EMPTY]: 'out' };
  const { live } = await books(hubOut, { [READ]: 'read', [FAILED]: 'read', [LARGE]: 'read', [EMPTY]: 'empty' });
  const input = { priceBasis: { v: 1, side: 'market', hub: 'jita', market: HOME } } as never;
  const at = (quantity: number, over: Partial<Live> = {}) => (typeId: number): unknown => totalLacks({ ...answer([]), buyList: [{ typeId, quantity }] }, live({ market: live().home, home: undefined, ...over }), input, []);
  assert.deepEqual([READ, FAILED, LARGE].map(at(1_000_000)), [undefined, undefined, undefined], 'the last order there is just enough');
  assert.deepEqual([READ, FAILED, LARGE].map(at(1_000_001)), [{ books: 1 }, { books: 1 }, undefined], 'the rest is bought at the hub');
  assert.deepEqual(at(1)(EMPTY), { books: 1 }, 'nothing is sold there');
  assert.deepEqual(at(1, { market: undefined })(READ), { books: 1 }, 'my market was not read');
  const twice = { ...answer([]), buyList: [{ typeId: READ, quantity: 600_000 }, { typeId: READ, quantity: 600_000 }] };
  assert.deepEqual(totalLacks(twice, live({ market: live().home, home: undefined }), input, []), { books: 1 }, 'two lines of a type share the orders');
  assert.equal(totalLacks(answer([], [formula(READ)]), live({ market: live().home, home: undefined }), input, [formula(READ)]), undefined, 'a formula is one of its kind');
  assert.deepEqual(totalLacks(answer([READ]), live(), WITH_HOME, []), { books: 1 }, 'with a Home beside the hub the hub book decides');
});

test('totalLacks: old Home orders whose new read is out count once per type, whatever else is missing for it', async () => {
  const { live } = await books({ [READ]: 'read', [OUT]: 'out', [LARGE]: 'large' }, { [READ]: 'read', [OUT]: 'read', [LARGE]: 'read' });
  const old = (...types: number[]) => live({ homeOld: new Set(types) });
  const at = (types: number[], on: Live, buys: Formula[] = []) => totalLacks(answer(types, buys), on, WITH_HOME, buys);
  assert.equal(at([READ], old()), undefined);
  assert.deepEqual(at([READ], old(READ)), { books: 1 });
  assert.deepEqual(at([OUT], old(OUT)), { books: 1 }, 'the hub book is out too');
  assert.deepEqual(at([LARGE], old(LARGE)), { books: 1 }, 'the hub has too many orders, Home does not');
  assert.deepEqual(at([READ, READ], old(READ)), { books: 1 }, 'bought on two lines');
  assert.deepEqual(at([READ], old(READ), [formula(READ)]), { books: 1 }, 'bought and a formula');
  assert.deepEqual(at([READ, OUT, LARGE], old(READ, OUT, LARGE)), { books: 3 });
  assert.equal(at([READ], old(OUT)), undefined, 'an item the plan does not buy');
  assert.equal(at([READ], { ...old(READ), homeOff: true }), undefined, 'a Home the player cannot read');
  assert.equal(at([READ], { ...old(READ), ownPrices: { [String(READ)]: '700' } as never }), undefined, 'an own price');
  assert.equal(totalLacks(answer([READ]), old(READ), JITA, []), undefined, 'no Home');
});

test('totalLacks: a formula to buy counts by its book when it is in the total, and as a formula when it has no price', async () => {
  const { live } = await books();
  const buys = [formula(OUT), formula(READ), formula(NEVER), formula(EMPTY)];
  const plan = answer([FAILED, OUT], buys);
  assert.deepEqual(totalLacks(plan, live(), JITA, buys), { books: 2, formulas: 2 }, 'bought and a formula at once counts once');
  assert.deepEqual(projectParts(plan, live(), JITA, buys)!.formulas!.lines.filter((l) => l.cost === null).map((l) => l.typeId), [NEVER, EMPTY], 'the two left out');
  assert.deepEqual(totalLacks(plan, live(), JITA, [formula(NEVER)]), { books: 2, formulas: 1 });
  assert.deepEqual(totalLacks(plan, live(), JITA, []), { books: 2 }, 'every formula is owned');
  assert.deepEqual(totalLacks(answer([], [formula(NEVER)]), live(), JITA, [formula(NEVER)]), { formulas: 1 });
  assert.equal(totalLacks(answer([READ]), live(), JITA, [formula(NEVER)]), undefined, 'a formula the plan does not run');
});

test('totalLacks: nothing without a total', async () => {
  const { live } = await books();
  assert.equal(totalLacks(answer([OUT], [], true), live(), JITA, []), undefined);
  assert.equal(totalLacks(answer([OUT], [formula(NEVER)]), live(), JITA, null), undefined);
  assert.equal(totalLacks(answer([OUT]), null, JITA, []), undefined);
});

// ---- the projects 0.7.8 and 0.7.9 stored ----
const FIXTURES = new URL('../../test/fixtures/', import.meta.url);
const stored = (version: string, name: string) => JSON.parse(readFileSync(new URL(`industry-${version}/${name}.json`, FIXTURES), 'utf8')) as Record<string, unknown>;
const bytes = (s: FakeStorage, but: string[] = []): string[][] => s.ownKeys().filter((k) => !but.includes(k)).sort().map((k) => [k, JSON.stringify(s.peek(k))]);

for (const version of ['0.7.8', '0.7.9']) {
  for (const name of ['ishtar-1', 'revelation-3']) {
    test(`a project Industry ${version} stored (${name}) opens byte-equal, without a mark`, async () => {
      const s = new FakeStorage({ initial: stored(version, name) });
      const before = bytes(s, ['meta']), meta = s.peek('meta') as { schema: number; createdAt: string };
      assert.equal(meta.schema, 4);
      const st = await Store.open(s, { now: () => NOW });
      assert.deepEqual(bytes(s, ['meta']), before);
      assert.deepEqual(s.writes().map((w) => [w.op, w.key]), [['set', 'meta']], 'the only key written');
      const { schema, createdAt } = s.peek('meta') as typeof meta;
      assert.deepEqual({ schema, createdAt }, { schema: 5, createdAt: meta.createdAt });
      const [entry, ...more] = st.getProjectIndex();
      assert.equal(more.length, 0);
      assert.match(entry!.summary.costTotal!, /^\d+$/);
      assert.equal('costLacks' in entry!.summary, false);
      assert.ok(st.getRev(entry!.id, 1) !== null, 'its plan opens');
    });
  }
}

test('Industry 0.7.9 refuses a store with a marked project and changes no key', async () => {
  const s = new FakeStorage({ initial: stored('0.7.9', 'ishtar-1') });
  const Old = ((await import(new URL('industry-0.7.9/store/store.js', FIXTURES).href)) as { Store: { open(s: StorageNamespace, o?: { now?: () => number }): Promise<unknown> } }).Store;
  await Old.open(s, { now: () => NOW });
  assert.equal(s.writes().length, 0, '0.7.9 opens its own store');
  const st = await Store.open(s, { now: () => NOW });
  const entry = st.getProjectIndex()[0]!;
  const marked: ProjectEntry = { ...entry, summary: { ...entry.summary, costLacks: { books: 12, formulas: 2 } } };
  await st.putProjectIndex([marked]);
  const before = bytes(s), writes = s.writes().length;
  await assert.rejects(Old.open(s, { now: () => NOW }), (e: Error & { code?: string }) => e.code === 'schema_newer');
  assert.deepEqual(bytes(s), before);
  assert.equal(s.writes().length, writes);
  assert.deepEqual((await Store.open(s, { now: () => NOW })).getProjectIndex(), [marked], 'and this build reads the mark back');
});

const HAUL = { rateH: 100_000, feeE4: 100, maxM3E4: 3_000_000, minRewardH: 5_000 };
const HAULED = basis({ home: HOME, haul: HAUL });

test('totalLacks: a hauled type whose volume is not read counts as a book; one that has no volume at all does not', async () => {
  // Every book is read, at the hub and at Home: only the volume decides.
  const all: Record<number, Book> = { [READ]: 'read', [OUT]: 'read', [EMPTY]: 'read' };
  const { live } = await books(all, all);
  const count = (types: number[], over: Partial<Live> = {}, input = HAULED) => totalLacks(answer(types), live(over), input, []);
  const reading = { volumeNone: new Set<number>() };
  assert.equal(count([READ, OUT]), undefined, 'volumes are not read: nothing is waited for');
  assert.equal(count([READ, OUT], reading), undefined, 'Home fills the whole line, so nothing is hauled from the hub');
  // From here Home's book gives nothing (the player may not read it), so the hub fills the line and its volume is needed.
  const hubFills = { homeOff: true as const, home: undefined };
  assert.deepEqual(count([READ, OUT], { ...hubFills, ...reading, volumes: new Map([[READ, 40_000n]]) }), { books: 1 }, 'one volume is read, one is not');
  assert.deepEqual(count([READ, OUT], { ...hubFills, ...reading }), { books: 2 }, 'a read that failed or is out leaves the type unread');
  assert.equal(count([READ, OUT], { ...hubFills, volumeNone: new Set([READ, OUT]) }), undefined, 'a type with no volume is never hauled, so it is not waited for');
  assert.equal(count([READ, OUT], { ...hubFills, ...reading, ownPrices: { [String(READ)]: '700', [String(OUT)]: '700' } as never }), undefined, 'an own price is never hauled');
  assert.equal(count([READ, OUT], { ...hubFills, ...reading }, basis({ home: HOME })), undefined, 'no haul in the basis');
  assert.equal(count([READ, OUT], { ...reading }, basis({ home: { v: 1, kind: 'hub', hub: 'jita' }, haul: HAUL })), undefined, 'Home is the hub: nothing is hauled');
});

test('Create: a book past its age still prices its type and marks the total, for the hub, a station Home and a structure Home, also when ESI fails at once', async () => {
  // Every book is read, then the clock passes their age and a re-read would fail: Create plans from what it holds.
  const allRead: Record<number, Book> = { [READ]: 'read' };
  const { cache, clock, live } = await books(allRead, allRead);
  const structure = { id: 1_000_000_000_001 } as const;
  const at = (basisInput: ReturnType<typeof basis>, structures?: unknown) => ({ s: { basis: basisInput.priceBasis, volumes: new Map(), volumeNone: new Set(), stale: new Map(), paste: '', selected: null }, deps: { hub: 'jita', prices: cache, clock, ...(structures === undefined ? {} : { structures }) } }) as unknown as Parameters<typeof createLive>[0];
  const fresh = (c: Parameters<typeof createLive>[0], input: ReturnType<typeof basis>): unknown => totalLacks(answer([READ]), createLive(c, live()), input, []);
  assert.equal(fresh(at(JITA), JITA), undefined, 'a fresh hub book is read');
  assert.equal(fresh(at(WITH_HOME), WITH_HOME), undefined, 'a fresh station Home book is read');
  await clock.advance(16 * 60_000);
  // The hub.
  const hubLive = createLive(at(JITA), live());
  assert.equal(hubLive.prices![0]!.state, 'depth', 'the old book still prices its type');
  assert.deepEqual(totalLacks(answer([READ]), hubLive, JITA, []), { books: 1 }, 'and marks the total');
  // A station Home: its old book prices and marks too (the hub book is the same old one).
  const homeLive = createLive(at(WITH_HOME), live());
  assert.ok(homeLive.home?.get(READ)?.depth !== undefined, 'the old Home book prices');
  assert.deepEqual(totalLacks(answer([READ]), homeLive, WITH_HOME, []), { books: 1 });
  // A structure Home whose read failed after the book was taken.
  const book = cache.marketCell({ region: HOME.regionId, station: HOME.stationId }, READ)!.depth!;
  const structures = { cell: () => ({ typeId: READ, pending: false, state: 'failed', depth: book }) };
  const inStructure = basis({ home: { v: 1, kind: 'structure', structureId: structure.id, systemId: 30000001, name: 'Keepstar' } });
  const sLive = createLive(at(inStructure, structures), live({ home: undefined }));
  assert.ok(sLive.home?.get(READ)?.depth !== undefined, 'the old structure book prices');
  assert.equal(sLive.homeOld?.has(READ), true);
  assert.deepEqual(totalLacks(answer([READ]), { ...sLive, prices: live().prices!.map((x) => ({ ...x, state: 'depth' as const, depth: { ...x.depth!, expiresAt: new Date(clock.now() + 3_600_000).toISOString() } })) }, inStructure, []), { books: 1 }, 'the structure book marks the total while the hub book is read');
});
