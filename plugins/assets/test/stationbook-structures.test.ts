// The structure branch of the station-book runner, end to end through the engine on the fake ESI (`GET /markets/structures/{id}`, scope
// `structure_markets`, 403 without docking access) and the real store engine. Virtual time only.
// Structure ids and names are invented (outside the real id ranges): nothing here is a real structure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiPort } from '../src/ports.js';
import { openStore, type Store } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { ordersRunner } from '../src/sync/market-run.js';
import { stationBookRunner } from '../src/sync/stationbook-run.js';
import { structuresRunner } from '../src/sync/runners.js';
import { addWatchStation, removeWatchStation, setOutbidBatch } from '../src/store/stations.js';
import { NO_ROLE_MS } from '../src/logic/backoff.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_ORDERS, SCOPE_STRUCTURE_MARKETS, SCOPE_STRUCTURES, type BusinessData, type EsiBookOrder, type RequestRecord } from './fakes/esi.js';
import { HOUR, NOW, iso, orderRow } from './fixtures/business.js';
import { pressStart } from './helpers/rig.js';

const A = 9001;
const B = 9002;
const C = 9003;
const D = 9004;
const E = 9005;
const R = 10000002; // a region (game data)
const X = 34;
const Y = 35;
const SM = [SCOPE_ORDERS, SCOPE_STRUCTURE_MARKETS];
const PLAIN = [SCOPE_ORDERS];
const sid = (n: number): number => 9_990_000_000_500 + n; // invented structure ids
const SA = sid(1);
const MARKET = /^\/markets\/structures\/\d+$/;
const DENY = /^\/(universe|markets)\/structures\/\d+$/; // the broker's structure deny set (structureDenyTemplates): one shared window

interface Call { at: number; characterId: number; path: string; query: Record<string, string | number | boolean> | undefined }
interface CharSpec { id: number; name?: string; scopes?: string[]; orders: BusinessData['orders'] }
interface Rig { h: FakeHost; engine: Engine; store: Store; calls: Call[]; esi: EsiPort; mkEngine(): Engine; engines: Engine[]; stuck: string | null; onGet: ((c: Call) => void) | null; failRead: string | null }
async function rig(chars: CharSpec[], o: { bookPageSize?: number; lookups?: boolean } = {}): Promise<Rig> {
  const h = fakeHost({
    start: NOW, characters: chars.map((c, i) => ({ id: c.id, name: c.name ?? ['Alpha', 'Beta'][i]! })),
    esi: { regionBooks: true, ...(o.bookPageSize !== undefined ? { bookPageSize: o.bookPageSize } : {}) },
  });
  for (const c of chars) h.esi.account(c.id, { scopes: c.scopes ?? SM, business: { orders: c.orders, wallet: 0, journal: [], transactions: [], jobs: [], contracts: [] } });
  const store = await openStore(h.db);
  await pressStart(h);
  const calls: Call[] = [];
  const esi: EsiPort = {
    get: async p => {
      const c = { at: h.clock.now(), characterId: p.characterId, path: p.path, query: p.query };
      calls.push(c);
      rig.onGet?.(c); // a test reads the store as a request goes out
      return h.esi.get(p);
    },
    lookup: p => h.esi.lookup(p),
  };
  const engines: Engine[] = [];
  // The engines' store, bounded: a runner that is due again at the same virtual moment for ever (a cycle that returns `nextDueAt: now` while the deny window
  // is full) loops on microtasks only, with no timer and no ESI call, so neither the fake clock nor the test timeout can end it. Past LOOP_CALLS store calls at
  // one virtual moment every engine of the rig stops and `second` fails the test with the reason, instead of the file hanging.
  const LOOP_CALLS = 20_000;
  let at = -1, n = 0;
  const count = (): void => {
    if (h.clock.now() !== at) { at = h.clock.now(); n = 0; }
    if (++n === LOOP_CALLS) { rig.stuck = `${LOOP_CALLS} store calls at virtual +${at - NOW} ms: an engine loop at one virtual time`; for (const e of engines) e.stop(); }
  };
  const bounded: Store = {
    all: q => {
      count();
      if (rig.failRead !== null && q.name === rig.failRead) { rig.failRead = null; return Promise.reject(Object.assign(new Error('database is down'), { code: 'unavailable' })); } // one read fails
      return store.all(q);
    },
    pages: q => { count(); return store.pages(q); },
    write: (name, statements) => { count(); return store.write(name, statements); },
  };
  const mkEngine = (): Engine => {
    // `lookups`: the name-lookup runner (`GET /universe/structures/{id}`) runs too, on the same deny window of the broker.
    const e = new Engine({
      store: bounded, esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand,
      runners: o.lookups === true ? [ordersRunner, stationBookRunner, structuresRunner] : [ordersRunner, stationBookRunner],
      ...(o.lookups === true ? { pack: async () => ({ shipOrContainer: new Set<number>(), npcStations: new Set<number>(), systems: new Set<number>(), typeNameOf: () => '' }) } : {}),
    });
    engines.push(e);
    return e;
  };
  const rig: Rig = { h, engine: mkEngine(), store, calls, esi, mkEngine, engines, stuck: null, onGet: null, failRead: null };
  return rig;
}
/** One virtual second; fails when the rig's store bound stopped an engine loop at one virtual time (rig: LOOP_CALLS). */
async function second(r: Rig): Promise<void> {
  await r.h.clock.advance(1000);
  if (r.stuck !== null) assert.fail(r.stuck);
}
async function advance(r: Rig, ms: number): Promise<void> { for (let t = 0; t < ms; t += 1000) await second(r); }
const all = (r: Rig, sql: string): Record<string, unknown>[] => (r.h.db.raw.prepare(sql).all() as Record<string, unknown>[]).map(x => ({ ...x }));
const marketCalls = (r: Rig, from = 0): Call[] => r.calls.filter(c => c.at >= from && MARKET.test(c.path));
const rows = (r: Rig) => all(r, 'SELECT location_id, type_id, best_sell, best_buy, sell_volume, buy_volume, as_of FROM station_book ORDER BY location_id, type_id');
const meta = (r: Rig, key: string): unknown => all(r, `SELECT value FROM meta WHERE key = '${key}'`)[0]?.value;
/** The structure 403s ESI answered on the paths `re` matches, in order. */
const denied = (r: Rig, re: RegExp = MARKET): RequestRecord[] => r.h.esi.requests.filter(q => q.status === 403 && re.test(q.path));
/** The most 403s on `re` in any broker window (t - 60 s, t] ending at a 403 (budget.go: the entries after now - ErrorWindow). */
function busiest(r: Rig, re: RegExp): number {
  const at = denied(r, re).map(q => q.at);
  return Math.max(0, ...at.map(t => at.filter(x => x > t - 60_000 && x <= t).length));
}
const dueAt = (r: Rig, owner: number): number => Number(all(r, `SELECT next_due_at FROM sync_state WHERE owner_char_id = ${owner} AND kind = 'station_book' AND subject_id = 0`)[0]!.next_due_at);
const turnOn = (r: Rig) => r.store.write('t.on', setOutbidBatch(true).statements);
const watch = async (r: Rig, id: number): Promise<void> => { assert.deepEqual(await addWatchStation(r.store, { locationId: id, kind: 'structure', regionId: R, now: r.h.clock.now() }), { ok: true }); };
const mine = (id: number, loc: number, type: number) => orderRow(id, { location_id: loc, type_id: type, region_id: R });
let nextId = 70_000;
const bo = (o: Partial<EsiBookOrder> & { location_id: number; price: number; is_buy_order: boolean }): EsiBookOrder => ({
  order_id: nextId++, type_id: X, volume_remain: 10, volume_total: 10, range: 'station', issued: iso(NOW - 2 * HOUR), duration: 90, min_volume: 1, ...o,
});
async function start(r: Rig, ids: number[]): Promise<void> {
  await turnOn(r);
  await r.engine.start();
  for (const id of ids) await watch(r, id);
  await r.engine.nudge('station_book', A, 0);
}

test('pages: one read set per structure, every page, the first without `page`, every type in it; own orders are excluded by id; one write per finished book', async () => {
  const r = await rig([{ id: A, orders: [mine(1, SA, X), mine(2, SA, Y)] }], { bookPageSize: 2 });
  r.h.esi.structureBook(SA, [
    bo({ location_id: SA, price: 90, is_buy_order: false, order_id: 1 }), // the user's own sell order: never the best "other"
    bo({ location_id: SA, price: 140, is_buy_order: false }), bo({ location_id: SA, price: 30, is_buy_order: true }),
    bo({ location_id: SA, price: 12, is_buy_order: true, type_id: Y }), bo({ location_id: SA, price: 20, is_buy_order: false, type_id: Y, order_id: 2 }),
  ], [A]);
  await start(r, [SA]);
  await advance(r, 20_000);
  const first = marketCalls(r);
  assert.deepEqual(first.map(c => [c.path, c.query]), [[`/markets/structures/${SA}`, undefined], [`/markets/structures/${SA}`, { page: 2 }], [`/markets/structures/${SA}`, { page: 3 }]], 'three pages, the first without page, no type_id');
  assert.ok(first.every(c => c.characterId === A));
  const got = rows(r);
  assert.deepEqual(got.map(x => [x.type_id, x.best_sell, x.best_buy, x.sell_volume, x.buy_volume]), [[X, 140, 30, 10, 10], [Y, null, 12, 0, 10]]);
  assert.equal(meta(r, `structure_status:${SA}`), undefined, 'a finished book leaves no status');
});

test('an unfinished book keeps its rows and age and gives no new marks: a page lost after page 1', async () => {
  const r = await rig([{ id: A, orders: [mine(1, SA, X)] }], { bookPageSize: 2 });
  const book = (p: number) => [bo({ location_id: SA, price: p, is_buy_order: false }), bo({ location_id: SA, price: p + 1, is_buy_order: false }), bo({ location_id: SA, price: p + 2, is_buy_order: false })];
  r.h.esi.structureBook(SA, book(130), [A]);
  await start(r, [SA]);
  await advance(r, 20_000);
  const old = rows(r);
  assert.equal(old[0]!.best_sell, 130);
  r.h.esi.structureBook(SA, book(50), [A]);
  r.h.esi.fault({ path: MARKET, page: 2, times: 50 }, { status: 404 });
  await advance(r, 1_300_000);
  assert.ok(marketCalls(r).some(c => c.query?.page === 2 && c.at > NOW + 60_000), 'page 2 was asked again');
  assert.deepEqual(rows(r), old, 'the rows and their as_of are as they were');
  assert.equal(meta(r, 'station_book_stop'), undefined, 'a lost page is not a stop');
});

test('M4.3: a 403 blocks the (structure, character) pair for 6 h, the next character reads, and the block survives a restart', async () => {
  const r = await rig([{ id: A, orders: [mine(1, SA, X)] }, { id: B, orders: [mine(2, SA, X)] }]);
  r.h.esi.structureBook(SA, [bo({ location_id: SA, price: 100, is_buy_order: false })], [B]); // only B may dock
  await start(r, [SA]);
  await advance(r, 20_000);
  assert.deepEqual(marketCalls(r).map(c => c.characterId), [A, B], 'A is refused once, then B reads (in the cycle the 403 made due)');
  assert.equal(rows(r).length, 1);
  const until = Number(meta(r, `structure_block:${SA}:${A}`));
  assert.ok(Math.abs(until - (NOW + NO_ROLE_MS)) < 60_000, `the block lasts 6 h (plan 3b item 7), got ${until - NOW}`);
  assert.equal(meta(r, `structure_block:${SA}:${B}`), undefined, 'B has no block');
  // A restart: a new engine on the same store; the block is read from the store
  r.engine.stop();
  const again = r.mkEngine();
  await again.start();
  const mark = r.h.clock.now();
  await advance(r, 1_300_000);
  const later = marketCalls(r, mark);
  assert.ok(later.length >= 1, 'the books are read again after the next orders sync');
  assert.ok(later.every(c => c.characterId === B), 'A is not asked inside its 6 h');
  // Past 6 h A is asked again (and refused again)
  await advance(r, NO_ROLE_MS);
  const past = marketCalls(r, mark + 1_300_000 + 1);
  assert.ok(past.some(c => c.characterId === A), 'A is asked again after 6 h');
  assert.deepEqual(r.h.esi.pauses, [], 'the broker never paused the plugin (structure deny budget, H4b)');
  again.stop();
});

test('M4.3: 10 structures that refuse every character cost at most 10 403s, one per structure, and none once their pairs are blocked', async () => {
  const ids = Array.from({ length: 10 }, (_, i) => sid(10 + i));
  const r = await rig([{ id: A, orders: ids.map((id, i) => mine(100 + i, id, X)) }]);
  for (const id of ids) r.h.esi.structureBook(id, [bo({ location_id: id, price: 100, is_buy_order: false })], []); // nobody may dock
  await start(r, ids);
  await advance(r, 30_000);
  assert.equal(marketCalls(r).length, 10, 'one 403 per structure');
  assert.equal(new Set(marketCalls(r).map(c => c.path)).size, 10);
  assert.equal(r.h.esi.requests.filter(q => q.status === 403).length, 10);
  assert.deepEqual(all(r, "SELECT count(*) AS n FROM meta WHERE key LIKE 'structure_block:%'")[0], { n: 10 });
  assert.equal(all(r, "SELECT count(*) AS n FROM meta WHERE key LIKE 'structure_status:%' AND value = 'no_access'")[0]!.n, 10);
  const n = r.calls.length;
  await advance(r, 1_300_000); // the next orders sync runs the cycle again: every pair is blocked, no request
  assert.equal(marketCalls(r).length, 10, 'no further 403 inside the 6 h');
  assert.ok(r.calls.length > n, 'the orders sync itself ran');
  assert.equal(r.h.esi.isPaused(), false, 'the plugin was never paused');
  assert.deepEqual(r.h.esi.pauses, [], 'and never was: no structure_deny pause');
});

test('M4.3: with two characters a cycle still sends at most one 403 per structure (the other character follows in a later cycle, paced by the deny window)', async () => {
  const ids = Array.from({ length: 10 }, (_, i) => sid(30 + i));
  const r = await rig([{ id: A, orders: ids.map((id, i) => mine(100 + i, id, X)) }, { id: B, orders: [] }]);
  for (const id of ids) r.h.esi.structureBook(id, [bo({ location_id: id, price: 100, is_buy_order: false })], []);
  await start(r, ids);
  await advance(r, 120_000);
  const calls = marketCalls(r);
  assert.equal(calls.length, 20, 'each (structure, character) pair is refused once');
  assert.equal(new Set(calls.map(c => `${c.path}:${c.characterId}`)).size, 20);
  assert.deepEqual(new Set(calls.slice(0, 10).map(c => c.path)).size, 10, 'the first cycle sent one 403 for each of the 10 structures');
  assert.ok(calls.slice(0, 10).every(c => c.characterId === A) && calls.slice(10).every(c => c.characterId === B));
  assert.ok(busiest(r, MARKET) <= 14, `at most 14 structure-market 403s in any 60 s, got ${busiest(r, MARKET)}`);
  assert.deepEqual(r.h.esi.pauses, [], 'the 20 403s never paused the plugin');
  await advance(r, 1_300_000);
  assert.equal(marketCalls(r).length, 20, 'nothing more while both pairs are blocked');
});

test('no reader any more: the scope turned off clears the station_book rows, the watch row stays, and the state says there is no market access; a character that is gone does the same', async () => {
  const r = await rig([{ id: A, orders: [mine(1, SA, X)] }]);
  r.h.esi.structureBook(SA, [bo({ location_id: SA, price: 100, is_buy_order: false })], [A]);
  await start(r, [SA]);
  await advance(r, 20_000);
  assert.equal(rows(r).length, 1);
  // The user turns structure markets off for A (the host answers not_permitted with no request behind it)
  r.h.esi.account(A, { scopes: PLAIN, business: { orders: [mine(1, SA, X)], wallet: 0, journal: [], transactions: [], jobs: [], contracts: [] } });
  const asked = r.h.esi.requests.length;
  await advance(r, 1_300_000);
  assert.equal(rows(r).length, 0, 'the book rows are cleared');
  assert.deepEqual(all(r, 'SELECT location_id, kind FROM watch_station'), [{ location_id: SA, kind: 'structure' }], 'the watch row stays');
  assert.equal(meta(r, `structure_status:${SA}`), 'no_access', 'the row says: No market access at this structure.');
  assert.equal(r.h.esi.requests.filter(q => MARKET.test(q.path) && q.at > NOW + 60_000).length, 0, 'no ESI request was made for it');
  assert.ok(r.h.esi.requests.length >= asked);
  // The scope comes back: the next cycle reads and the status goes
  r.h.esi.account(A, { scopes: SM, business: { orders: [mine(1, SA, X)], wallet: 0, journal: [], transactions: [], jobs: [], contracts: [] } });
  await advance(r, 1_300_000);
  assert.equal(rows(r).length, 1);
  assert.equal(meta(r, `structure_status:${SA}`), undefined);

  // A second world: B holds the scope, A does not; B is removed
  const q = await rig([{ id: A, scopes: PLAIN, orders: [mine(1, SA, X)] }, { id: B, orders: [mine(2, SA, X)] }]);
  q.h.esi.structureBook(SA, [bo({ location_id: SA, price: 100, is_buy_order: false })], [B]);
  await start(q, [SA]);
  await advance(q, 20_000);
  assert.deepEqual([...new Set(q.h.esi.requests.filter(x => MARKET.test(x.path)).map(x => x.characterId))], [B], 'A holds no scope: the host refuses it with no request; only B reaches ESI');
  assert.equal(rows(q).length, 1);
  q.h.characters.set([{ id: A, name: 'Alpha' }]);
  await advance(q, 1_300_000);
  assert.equal(rows(q).length, 0, 'the only reader was removed: its rows are cleared');
  assert.equal(meta(q, `structure_status:${SA}`), 'no_access');
  assert.equal(all(q, 'SELECT * FROM watch_station').length, 1);
});

test('nobody holds the group yet: no request, no rows, status no_scope (SD-1, SD-5); removing the structure removes its status and blocks', async () => {
  const r = await rig([{ id: A, scopes: PLAIN, orders: [mine(1, SA, X)] }]);
  await start(r, [SA]);
  await advance(r, 20_000);
  assert.equal(r.h.esi.requests.filter(q => MARKET.test(q.path)).length, 0);
  assert.equal(meta(r, `structure_status:${SA}`), 'no_scope');
  await r.store.write('t.block', [{ sql: "INSERT INTO meta (key, value) VALUES (?1, '1')", params: [`structure_block:${SA}:${A}`] }]);
  await removeWatchStation(r.store, SA);
  assert.deepEqual(all(r, "SELECT key FROM meta WHERE key LIKE 'structure_%'"), []);
});

test('A-5: a watched structure where only a character the host no longer lists holds an open order is not read', async () => {
  const SB = sid(2);
  const r = await rig([{ id: A, orders: [mine(1, SA, X)] }, { id: B, orders: [mine(2, SB, X)] }]);
  r.h.esi.structureBook(SA, [bo({ location_id: SA, price: 100, is_buy_order: false })], [A, B]);
  r.h.esi.structureBook(SB, [bo({ location_id: SB, price: 100, is_buy_order: false })], [A, B]);
  await start(r, [SA, SB]);
  await advance(r, 20_000);
  assert.deepEqual([...new Set(marketCalls(r).map(c => c.path))].sort(), [`/markets/structures/${SA}`, `/markets/structures/${SB}`].sort(), 'both characters listed: both are read');
  r.h.characters.set([{ id: A, name: 'Alpha' }]); // B turned off for the plugin: hidden at once, its rows stay until the removal guard (this rig runs none)
  const mark = r.h.clock.now();
  await r.engine.nudge('station_book', A, 0);
  await advance(r, 20_000);
  assert.equal(all(r, `SELECT count(*) AS n FROM market_order WHERE owner_char_id = ${B} AND state = 'open' AND location_id = ${SB}`)[0]!.n, 1, 'B\'s open order at SB is still stored (the case under test)');
  assert.deepEqual([...new Set(marketCalls(r, mark).map(c => c.path))], [`/markets/structures/${SA}`], 'SB is not read: only B, turned off, holds an order there');
});

test('a structure with no open order of the user is not read', async () => {
  const r = await rig([{ id: A, orders: [] }]);
  r.h.esi.structureBook(SA, [bo({ location_id: SA, price: 100, is_buy_order: false })], [A]);
  await start(r, [SA]);
  await advance(r, 20_000);
  assert.equal(marketCalls(r).length, 0);
});

// ---- pacing: structure-market 403s keep to StructureDenyBudget - 1 - LOOKUPS_PER_WINDOW = 14 in any rolling 60 s ----

const refusing = (r: Rig, ids: number[]): void => { for (const id of ids) r.h.esi.structureBook(id, [bo({ location_id: id, price: 100, is_buy_order: false })], []); };
const ordersAt = (ids: number[], from = 100) => ids.map((id, i) => mine(from + i, id, X));
/** One forbidden structure the name lookups ask (`GET /universe/structures/{id}`, the lookup runner's route), sent every 12 s: 5 in any 60 s, all 403. */
const LOOKED = sid(900);
async function advanceWithLookups(r: Rig, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 1000) {
    if ((r.h.clock.now() - NOW) % 12_000 === 0) void r.h.esi.get({ characterId: A, path: `/universe/structures/${LOOKED}` }).catch(() => undefined);
    await second(r);
  }
}

test('M4.3 pacing: 10 structures x 5 characters, all refusing: 50 403s, one per pair, never more than 14 in 60 s, no pause, every pair tried within 5 minutes', async () => {
  const ids = Array.from({ length: 10 }, (_, i) => sid(50 + i));
  const r = await rig([
    { id: A, orders: ordersAt(ids) },
    ...[[B, 'Beta'], [C, 'Gamma'], [D, 'Delta'], [E, 'Epsilon']].map(([id, name]) => ({ id: id as number, name: name as string, orders: [] })),
  ]);
  refusing(r, ids);
  await start(r, ids);
  const t0 = r.h.clock.now();
  await advance(r, 6 * 60_000);
  const d = denied(r);
  assert.equal(d.length, 50, 'one 403 per (structure, character) pair');
  assert.equal(new Set(d.map(q => `${q.path}:${q.characterId}`)).size, 50);
  assert.ok(busiest(r, MARKET) <= 14, `at most 14 in any 60 s, got ${busiest(r, MARKET)}`);
  assert.deepEqual(r.h.esi.pauses, []);
  assert.ok(Math.max(...d.map(q => q.at)) - t0 <= 5 * 60_000, `every pair tried within 5 virtual minutes, last at +${Math.max(...d.map(q => q.at)) - t0} ms`);
});

test('M4.3 pacing: 25 structures x 1 character: the first cycle sends 14 and is due when the window frees; every structure is tried once; no pause', async () => {
  const ids = Array.from({ length: 25 }, (_, i) => sid(100 + i));
  const r = await rig([{ id: A, orders: ordersAt(ids) }]);
  refusing(r, ids);
  await start(r, ids);
  await advance(r, 20_000);
  const first = denied(r);
  assert.equal(first.length, 14, 'the first cycle stops at the 14th 403');
  assert.equal(dueAt(r, A), first[0]!.at + 60_000, 'the job is due when the first 403 leaves the window');
  await advance(r, 3 * 60_000);
  const d = denied(r);
  assert.equal(d.length, 25, 'all 25 are tried');
  assert.equal(new Set(d.map(q => q.path)).size, 25, 'no structure gets two 403s');
  assert.ok(d[14]!.at >= first[0]!.at + 60_000, 'the 15th waits for the window');
  assert.ok(busiest(r, MARKET) <= 14, `got ${busiest(r, MARKET)}`);
  assert.deepEqual(r.h.esi.pauses, []);
});

test('M4.3 pacing: the name lookups\' 5 403s a minute share the window with the structure market (5 + 14 = 19 < 20): no pause', async () => {
  const ids = Array.from({ length: 25 }, (_, i) => sid(100 + i));
  const r = await rig([{ id: A, scopes: [...SM, SCOPE_STRUCTURES], orders: ordersAt(ids) }]);
  refusing(r, ids);
  r.h.esi.structure(LOOKED, { name: 'Invented Keep', access: 'forbidden' });
  await advanceWithLookups(r, 50_000); // five lookup 403s in the window before the market burst
  assert.equal(denied(r, /^\/universe\/structures\//).length, 5);
  await start(r, ids);
  await advanceWithLookups(r, 4 * 60_000);
  assert.equal(denied(r).length, 25, 'all 25 structures are tried');
  assert.ok(denied(r, /^\/universe\/structures\//).length >= 20, 'the lookups went on all along');
  assert.ok(busiest(r, DENY) <= 19, `the shared window never reaches the budget, got ${busiest(r, DENY)}`);
  assert.deepEqual(r.h.esi.pauses, []);
});

test('M4.3 pacing: a restart less than 60 s after 14 403s sends nothing until the window frees (the window is seeded from the block rows)', async () => {
  const ids = Array.from({ length: 20 }, (_, i) => sid(200 + i));
  const r = await rig([{ id: A, orders: ordersAt(ids) }]);
  refusing(r, ids);
  await start(r, ids);
  await advance(r, 10_000);
  const first = denied(r);
  assert.equal(first.length, 14);
  r.engine.stop();
  await r.engine.idle();
  const again = r.mkEngine();
  await again.start();
  await again.nudge('station_book', A, 0); // as the Stations dialog does after an add
  await advance(r, first[0]!.at + 60_000 - r.h.clock.now() - 1000);
  assert.equal(denied(r).length, 14, 'nothing is sent before the broker window frees');
  await advance(r, 90_000);
  assert.equal(denied(r).length, 20, 'the rest follow once it frees');
  assert.ok(busiest(r, MARKET) <= 14, `got ${busiest(r, MARKET)}`);
  assert.deepEqual(r.h.esi.pauses, []);
  again.stop();
});

test('M4.3 pacing: a restart less than 60 s after 5 name-lookup 403s and 14 market 403s sends nothing until the window frees (both windows are seeded)', async () => {
  const ids = Array.from({ length: 20 }, (_, i) => sid(600 + i));
  const looked = Array.from({ length: 10 }, (_, i) => sid(700 + i)); // held by A, refused to every character: the lookup runner asks them 5 a minute
  const LOOKUP = /^\/universe\/structures\//;
  const r = await rig([{ id: A, scopes: [...SM, SCOPE_STRUCTURES], orders: ordersAt(ids) }], { lookups: true });
  refusing(r, ids);
  looked.forEach((id, i) => {
    r.h.esi.structure(id, { name: `Invented Keep ${i}`, access: 'forbidden' });
    r.h.db.raw.prepare("INSERT INTO asset VALUES (?1, 'char', ?1, ?2, 34, 1, ?3, 'item', 'Hangar', 0, 0, NULL, ?3, 'item', 0)").run(A, 800 + i, id);
  });
  await turnOn(r);
  await r.engine.start({ spread: false });
  for (const id of ids) await watch(r, id);
  await r.engine.nudge('station_book', A, 0);
  await advance(r, 40_000); // the restart comes 40 s after the burst: the seed must keep rows older than half the window, at their own time
  assert.equal(denied(r, LOOKUP).length, 5, 'five name lookups, all refused');
  assert.equal(denied(r).length, 14, 'fourteen structure-market 403s');
  assert.deepEqual(r.h.esi.pauses, [], '5 + 14 = 19 < 20');
  const first = Math.min(...denied(r, DENY).map(q => q.at));
  r.engine.stop();
  await r.engine.idle();
  const again = r.mkEngine();
  await again.start({ spread: false });
  await again.nudge('station_book', A, 0); // as the Stations dialog does after an add
  await again.nudge('structures', A, 0); // as an asset swap does (it queues `structures`)
  await advance(r, first + 60_000 - r.h.clock.now() - 1000);
  assert.equal(denied(r, DENY).length, 19, 'nothing is sent before the broker window frees: neither a lookup nor a market read');
  await advance(r, 3 * 60_000);
  const lookups = denied(r, LOOKUP);
  assert.ok(lookups[5]!.at <= lookups[0]!.at + 60_000 + 10_000, `the 6th lookup goes when the 1st leaves the window (seeded at its own time), at +${lookups[5]!.at - lookups[0]!.at} ms`);
  assert.equal(denied(r).length, 20, 'every market structure is tried');
  assert.equal(denied(r, LOOKUP).length, 10, 'every lookup is asked');
  assert.ok(busiest(r, DENY) <= 19, `the shared window never reaches the budget, got ${busiest(r, DENY)}`);
  assert.deepEqual(r.h.esi.pauses, []);
  again.stop();
});

test('M4.3 pacing: a second lookup run in the session does not count the session\'s lookups twice (the seed is read once per session)', async () => {
  const looked = Array.from({ length: 5 }, (_, i) => sid(720 + i));
  const r = await rig([{ id: A, scopes: [...SM, SCOPE_STRUCTURES], orders: [] }], { lookups: true });
  const hold = (id: number, i: number): void => {
    r.h.esi.structure(id, { name: `Invented Keep ${i}`, access: 'forbidden' });
    r.h.db.raw.prepare("INSERT INTO asset VALUES (?1, 'char', ?1, ?2, 34, 1, ?3, 'item', 'Hangar', 0, 0, NULL, ?3, 'item', 0)").run(A, 820 + i, id);
  };
  looked.slice(0, 3).forEach(hold);
  await r.engine.start({ spread: false });
  await advance(r, 20_000);
  const LOOKUP = /^\/universe\/structures\//;
  assert.equal(denied(r, LOOKUP).length, 3, 'three lookups: the queue is drained, the window has room for two more');
  looked.slice(3).forEach((id, i) => hold(id, 3 + i));
  const mark = r.h.clock.now();
  await r.engine.nudge('structures', A, 0); // as an asset swap does
  await advance(r, 15_000);
  assert.equal(denied(r, LOOKUP).filter(q => q.at >= mark).length, 2, 'the two new places are asked at once: 3 + 2 = 5 in the window');
  assert.deepEqual(r.h.esi.pauses, []);
});

test('M4.3 pacing: a failed read of the lookup seed seeds nothing and the next run reads it again', async () => {
  const r = await rig([{ id: A, scopes: [...SM, SCOPE_STRUCTURES], orders: [] }], { lookups: true });
  const LS = sid(740);
  r.h.esi.structure(LS, { name: 'Invented Keep', access: 'forbidden' });
  r.h.db.raw.prepare("INSERT INTO asset VALUES (?1, 'char', ?1, 840, 34, 1, ?2, 'item', 'Hangar', 0, 0, NULL, ?2, 'item', 0)").run(A, LS);
  r.failRead = 'structures.rows'; // the seed reads the rows first: that read fails once
  await r.engine.start({ spread: false });
  await advance(r, 5 * 60_000);
  assert.equal(r.failRead, null, 'the read failed once');
  assert.equal(denied(r, /^\/universe\/structures\//).length, 1, 'a later run seeded the window and asked');
});

test('M4.3: a 403 on page 2 with nobody left to read keeps the old book and is not tried again before the next nudge', async () => {
  // A (first: it reads for the plugin) lacks the group and is skipped with no request; B reads. B is refused on page 2 and is the last candidate.
  const r = await rig([{ id: A, scopes: PLAIN, orders: [mine(1, SA, X)] }, { id: B, orders: [mine(2, SA, X)] }], { bookPageSize: 1 });
  r.h.esi.cacheAgeMs = null; // every read reaches the fake ESI
  const book = (p: number) => [bo({ location_id: SA, price: p, is_buy_order: false }), bo({ location_id: SA, price: p + 1, is_buy_order: false })];
  r.h.esi.structureBook(SA, book(100), [B]);
  await start(r, [SA]);
  await advance(r, 20_000);
  const old = rows(r);
  assert.equal(old.length, 1);
  r.h.esi.fault({ path: MARKET, page: 2, times: 1 }, { status: 403 });
  const mark = r.h.clock.now();
  await r.engine.nudge('station_book', A, 0);
  await advance(r, 30_000);
  assert.deepEqual(r.h.esi.requests.filter(q => q.at >= mark && MARKET.test(q.path)).map(q => [q.characterId, q.query?.page ?? 1, q.status]), [[B, 1, 304], [B, 2, 403]], 'A is refused by the host with no request (no group); B revalidates page 1 (unchanged) and is refused on page 2');
  assert.deepEqual(rows(r), old, 'the book and its age stay');
  assert.notEqual(meta(r, `structure_status:${SA}`), 'no_access', 'no cycle ran after the refusal (none was due)');
  assert.ok(Number(meta(r, `structure_block:${SA}:${B}`)) > r.h.clock.now());
});

test('M4.3 pacing: a 403 on page 2 blocks the pair like page 1 and counts in the window; the cycle goes on', async () => {
  const SP = sid(300); // read first (lowest id), two pages; page 2 refuses once
  const ids = Array.from({ length: 14 }, (_, i) => sid(301 + i));
  const r = await rig([{ id: A, orders: [mine(1, SP, X), ...ordersAt(ids)] }], { bookPageSize: 1 });
  r.h.esi.structureBook(SP, [bo({ location_id: SP, price: 100, is_buy_order: false }), bo({ location_id: SP, price: 101, is_buy_order: false })], [A]);
  refusing(r, ids);
  r.h.esi.fault({ path: MARKET, page: 2, times: 1 }, { status: 403 });
  await start(r, ids.concat(SP));
  await advance(r, 5_000);
  assert.equal(denied(r).length, 14, 'the page-2 403 and 13 structures in the same cycle: the 14th structure waits for the window');
  assert.ok(Number(meta(r, `structure_block:${SP}:${A}`)) > r.h.clock.now(), 'the page-2 403 blocks (SP, A) as a page-1 403 does');
  assert.equal(meta(r, 'station_book_stop'), undefined, 'a page-2 403 is an answer, not a stop');
  assert.equal(all(r, `SELECT state FROM sync_state WHERE owner_char_id = ${A} AND kind = 'station_book'`)[0]!.state, 'ok', 'the cycle did not fail');
  await advance(r, 60_000);
  assert.equal(denied(r).length, 15);
  assert.equal(marketCalls(r).filter(c => c.path === `/markets/structures/${SP}`).length, 2, 'SP is not asked again inside the block');
  assert.ok(busiest(r, MARKET) <= 14, `got ${busiest(r, MARKET)}`);
  assert.deepEqual(r.h.esi.pauses, []);
});

test('M4.3: a 403 on page 2 keeps the old book and its age; the next character reads it in a later cycle', async () => {
  const r = await rig([{ id: A, orders: [mine(1, SA, X)] }, { id: B, orders: [] }], { bookPageSize: 1 });
  r.h.esi.cacheAgeMs = null; // every read reaches the fake ESI: the nudge below starts the cycle, no orders sync does
  const book = (p: number) => [bo({ location_id: SA, price: p, is_buy_order: false }), bo({ location_id: SA, price: p + 1, is_buy_order: false })];
  r.h.esi.structureBook(SA, book(100), [A, B]);
  await start(r, [SA]);
  await advance(r, 20_000);
  const old = rows(r);
  assert.equal(old.length, 1);
  assert.equal(old[0]!.best_sell, 100);
  r.h.esi.structureBook(SA, book(50), [A, B]);
  r.h.esi.fault({ path: MARKET, page: 2, times: 1 }, { status: 403 });
  let seen: Record<string, unknown>[] | null = null;
  r.onGet = c => { if (c.characterId === B && MARKET.test(c.path) && seen === null) seen = rows(r); };
  const mark = r.h.clock.now();
  await r.engine.nudge('station_book', A, 0);
  await advance(r, 30_000);
  assert.deepEqual(marketCalls(r, mark).slice(0, 4).map(c => [c.characterId, c.query?.page ?? 1]), [[A, 1], [A, 2], [B, 1], [B, 2]], 'A is refused on page 2, then B reads both pages');
  assert.equal(marketCalls(r, mark).filter(c => c.characterId === A).length, 2, 'A is not asked again inside its block');
  const [, refused, byB] = marketCalls(r, mark);
  assert.ok(byB!.at - refused!.at <= 10_000, `B follows in the next cycle (the window has room), not at the next orders sync: +${byB!.at - refused!.at} ms`);
  assert.deepEqual(seen, old, 'until B read, the book and its age were as they were');
  assert.equal(rows(r)[0]!.best_sell, 50, 'B wrote the new book');
  assert.ok(Number(meta(r, `structure_block:${SA}:${A}`)) > r.h.clock.now(), 'A is blocked');
  assert.equal(meta(r, 'station_book_stop'), undefined);
  assert.deepEqual(r.h.esi.pauses, []);
});

test('M4.3 pacing: at 6 h + 1 s the blocks of the 25 expire together and the new burst is paced, with no pause', async () => {
  const ids = Array.from({ length: 25 }, (_, i) => sid(400 + i));
  const r = await rig([{ id: A, orders: ordersAt(ids) }]);
  refusing(r, ids);
  await start(r, ids);
  await advance(r, 3 * 60_000);
  const firstRound = denied(r);
  assert.equal(firstRound.length, 25);
  await advance(r, Math.max(...firstRound.map(q => q.at)) + NO_ROLE_MS + 1000 - r.h.clock.now()); // every block is over
  const mark = r.h.clock.now();
  assert.equal(all(r, "SELECT value FROM meta WHERE key LIKE 'structure_block:%'").filter(x => Number(x.value) > mark).length, 0, 'no block is left in force');
  await r.engine.nudge('station_book', A, 0);
  await advance(r, 3 * 60_000);
  const second = denied(r).filter(q => q.at >= mark);
  assert.equal(second.length, 25, 'every structure is asked again once');
  assert.equal(new Set(second.map(q => q.path)).size, 25);
  assert.ok(busiest(r, MARKET) <= 14, `got ${busiest(r, MARKET)}`);
  assert.deepEqual(r.h.esi.pauses, []);
});

// ---- smaller cases ----

test('a 404 on page 1 (ESI does not know the structure any more) clears its book rows and says there is no market access', async () => {
  const SG = sid(500);
  const r = await rig([{ id: A, orders: [mine(1, SG, X)] }]);
  r.h.esi.structureBook(SG, [bo({ location_id: SG, price: 100, is_buy_order: false })], [A]);
  await start(r, [SG]);
  await advance(r, 20_000);
  assert.equal(rows(r).length, 1);
  r.h.esi.fault({ path: MARKET, times: 100 }, { status: 404 });
  await advance(r, 1_300_000);
  assert.ok(marketCalls(r).length >= 2, 'the structure was asked again');
  assert.equal(rows(r).length, 0, 'the old book goes: it would keep its age for ever');
  assert.equal(meta(r, `structure_status:${SG}`), 'no_access');
  assert.equal(meta(r, 'station_book_stop'), undefined, 'a 404 is not a stop');
});

// ---- a structure ESI does not know waits 24 h (the wait for a lookup 404, logic/structures.ts GONE_MS), so it costs one 404 a day in the
// broker's error budget (30 in 60 s), not one per cycle. The Stations dialog has no Try again (Add, Remove, Turn on for, Not now, Done): removing it drops the wait.
const GONE = 24 * HOUR;
/** A's station_book job: the time of its last cycle that ended `ok`. */
const lastOk = (r: Rig): number => Number(all(r, `SELECT last_ok_at FROM sync_state WHERE owner_char_id = ${A} AND kind = 'station_book' AND subject_id = 0`)[0]?.last_ok_at);
/** When ESI's 404s on the structure market came (the answer, after the fake's latency): the wait counts from there. */
const answered404 = (r: Rig): number[] => r.h.esi.requests.filter(q => q.status === 404 && MARKET.test(q.path)).map(q => q.at);

test('A-6: a 404 on page 1 holds the structure for 24 h (meta structure_gone): no cycle of that day asks it again; after 24 h the next cycle asks, and a read clears the wait', async () => {
  const SG = sid(501);
  const r = await rig([{ id: A, orders: [mine(1, SG, X)] }]); // no structureBook for SG: ESI answers 404 (destroyed or unanchored)
  await start(r, [SG]);
  await advance(r, 20_000);
  assert.equal(marketCalls(r).length, 1, 'the first cycle asks once');
  assert.equal(answered404(r).length, 1);
  const at = answered404(r)[0]!;
  assert.equal(meta(r, `structure_gone:${SG}`), String(at + GONE), 'the wait ends 24 h after the 404');
  assert.equal(meta(r, `structure_status:${SG}`), 'no_access', 'the row says: No market access at this structure.');
  // Every orders sync (about every 20 min) makes the job due: the day's cycles end `ok` and none asks SG.
  const cycles = new Set<number>();
  while (r.h.clock.now() < at + GONE - 60_000) { await advance(r, 60_000); cycles.add(lastOk(r)); }
  await advance(r, at + GONE - 1000 - r.h.clock.now());
  assert.ok(cycles.size >= 60, `the cycles of the day ran (got ${cycles.size})`);
  assert.equal(marketCalls(r).length, 1, 'no cycle inside the 24 h asks again');
  // The wait is over: the next cycle asks again. ESI knows the structure again here, so the book is read, and the expired wait goes with the status.
  r.h.esi.structureBook(SG, [bo({ location_id: SG, price: 100, is_buy_order: false })], [A]);
  await advance(r, 1000);
  await r.engine.nudge('station_book', A, 0);
  await advance(r, 20_000);
  assert.equal(marketCalls(r).length, 2, 'asked again once the 24 h are over');
  assert.ok(marketCalls(r)[1]!.at >= at + GONE);
  assert.equal(rows(r).length, 1, 'the book is read');
  assert.equal(meta(r, `structure_gone:${SG}`), undefined, 'the expired wait is tidied');
  assert.equal(meta(r, `structure_status:${SG}`), undefined);
});

test('A-6: a structure removed and added again within the 24 h is asked on the next cycle: the removal deletes its wait with its status and blocks', async () => {
  const SG = sid(502);
  const r = await rig([{ id: A, orders: [mine(1, SG, X)] }]);
  await start(r, [SG]);
  await advance(r, 20_000);
  assert.equal(marketCalls(r).length, 1);
  assert.equal(meta(r, `structure_gone:${SG}`), String(answered404(r)[0]! + GONE));
  await removeWatchStation(r.store, SG);
  assert.equal(meta(r, `structure_gone:${SG}`), undefined, 'the removal deletes the wait');
  await watch(r, SG);
  await r.engine.nudge('station_book', A, 0); // the Stations dialog nudges the engine after an add
  await advance(r, 20_000);
  assert.equal(marketCalls(r).length, 2, 'asked again at once, well inside the 24 h');
  assert.equal(meta(r, `structure_gone:${SG}`), String(answered404(r)[1]! + GONE), 'a second 404: a new wait');
});

test('tidy: the block of a character the host no longer lists stays until it ends; the block of a removed character (its rows gone) goes', async () => {
  const r = await rig([{ id: A, orders: [mine(1, SA, X)] }, { id: B, orders: [mine(2, SA, X)] }]);
  r.h.esi.structureBook(SA, [bo({ location_id: SA, price: 100, is_buy_order: false })], [A]);
  await r.store.write('t.block', [{ sql: 'INSERT INTO meta (key, value) VALUES (?1, ?2)', params: [`structure_block:${SA}:${B}`, String(NOW + NO_ROLE_MS)] }]);
  await start(r, [SA]);
  await advance(r, 20_000);
  r.h.characters.set([{ id: A, name: 'Alpha' }]); // B turned off for the plugin: hidden, its rows stay until the removal guard or the host's delete
  await advance(r, 1_300_000);
  assert.ok(marketCalls(r).filter(c => c.at > NOW + 60_000).length >= 1, 'a later cycle ran');
  assert.equal(meta(r, `structure_block:${SA}:${B}`), String(NOW + NO_ROLE_MS), 'a disabled character keeps its block (a re-enable before the removal guard deletes its rows costs no 403; this rig runs no guard)');
  await r.store.write('t.h7', [{ sql: 'DELETE FROM sync_state WHERE owner_char_id = ?1', params: [B] }]); // the host deleted B's rows
  await advance(r, 1_300_000);
  assert.equal(meta(r, `structure_block:${SA}:${B}`), undefined, 'a removed character leaves no block behind');
});

test('a character that holds the group but needs re-authorization is not reported as missing the group (no no_scope), and no book is cleared for it', async () => {
  const r = await rig([{ id: A, scopes: PLAIN, orders: [mine(1, SA, X)] }, { id: B, orders: [mine(2, SA, X)] }]);
  r.h.esi.structureBook(SA, [bo({ location_id: SA, price: 100, is_buy_order: false })], [B]);
  await start(r, [SA]);
  await advance(r, 20_000);
  assert.equal(rows(r).length, 1, 'B read the book');
  r.h.esi.account(B, { scopes: SM, token: 'dead', business: { orders: [mine(2, SA, X)], wallet: 0, journal: [], transactions: [], jobs: [], contracts: [] } });
  await r.store.write('t.noscope', [{ sql: 'INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)', params: [`structure_status:${SA}`, 'no_scope'] }]); // a stale status
  await r.engine.nudge('station_book', A, 0);
  await advance(r, 20_000);
  assert.notEqual(meta(r, `structure_status:${SA}`), 'no_scope', 'B holds the scope: the row must not say it lacks it');
  assert.equal(rows(r).length, 1, 'the book and its age stay until B is signed in again');

  // Never read: A lacks the group, B holds it but its token needs the user
  const q = await rig([{ id: A, scopes: PLAIN, orders: [mine(1, SA, X)] }, { id: B, orders: [mine(2, SA, X)] }]);
  q.h.esi.account(B, { scopes: SM, token: 'dead', business: { orders: [mine(2, SA, X)], wallet: 0, journal: [], transactions: [], jobs: [], contracts: [] } });
  q.h.esi.structureBook(SA, [bo({ location_id: SA, price: 100, is_buy_order: false })], [B]);
  await start(q, [SA]);
  await advance(q, 20_000);
  assert.equal(q.h.esi.requests.filter(x => MARKET.test(x.path)).length, 0);
  assert.notEqual(meta(q, `structure_status:${SA}`), 'no_scope', 'B holds the scope (it needs re-authorization): not no_scope');
});

// ---- a removal during a running cycle leaves nothing behind ----
test('a station and a structure removed while a cycle reads them: the rows and the structure meta the cycle wrote after the removal are gone after the next run', async () => {
  const S1 = 60_000_001; // an NPC station of R (not a hub)
  const r = await rig([{ id: A, orders: [mine(1, S1, X), mine(2, SA, X)] }], { bookPageSize: 1 });
  r.h.esi.regionBook(R, X, [bo({ location_id: S1, price: 100, is_buy_order: false })]);
  r.h.esi.structureBook(SA, [bo({ location_id: SA, price: 100, is_buy_order: false }), bo({ location_id: SA, price: 101, is_buy_order: false })], [A]);
  r.h.esi.fault({ path: MARKET, page: 2, times: 1 }, { status: 503 }); // the cycle stops on the structure's page 2, before its end
  await turnOn(r);
  await r.engine.start();
  assert.deepEqual(await addWatchStation(r.store, { locationId: S1, kind: 'station', regionId: R, now: r.h.clock.now() }), { ok: true });
  await watch(r, SA);
  // the Stations dialog's remove (or Delete my own data) lands while the cycle's read of each is in flight
  const removed = new Set<number>();
  r.onGet = c => {
    const id = c.path === `/markets/${R}/orders` ? S1 : MARKET.test(c.path) && c.query === undefined ? SA : null;
    if (id !== null && !removed.has(id)) { removed.add(id); void removeWatchStation(r.store, id); }
  };
  await r.engine.nudge('station_book', A, 0);
  await advance(r, 20_000);
  assert.deepEqual([...removed].sort(), [SA, S1].sort(), 'both were removed mid-read');
  assert.equal(all(r, 'SELECT count(*) AS n FROM watch_station')[0]!.n, 0);
  const left = (): unknown[] => [
    ...all(r, `SELECT location_id FROM station_book WHERE location_id IN (${S1}, ${SA})`).map(x => x.location_id),
    ...all(r, `SELECT key FROM meta WHERE key LIKE 'structure_%:${SA}' OR key LIKE 'structure_%:${SA}:%'`).map(x => x.key),
  ];
  assert.ok(left().length > 0, 'the stopped cycle wrote after the removal (the case under test)');
  await advance(r, 1_300_000); // the next orders sync makes the job due: nothing is watched, so it runs idle
  assert.ok(r.calls.filter(c => c.path === `/characters/${A}/orders`).length >= 2, 'a later orders sync ran');
  assert.deepEqual(left(), [], 'no station_book row and no structure_* meta of a removed location');
});

// ---- the orphan cleanup on the two paths the test above does not reach ----
test('a completed cycle: a structure removed while the cycle reads it leaves no station_book row and no structure_* meta; the watched station keeps its rows', async () => {
  const S1 = 60_000_001;
  const r = await rig([{ id: A, orders: [mine(1, S1, X), mine(2, SA, X)] }]);
  r.h.esi.regionBook(R, X, [bo({ location_id: S1, price: 100, is_buy_order: false })]);
  r.h.esi.structureBook(SA, [bo({ location_id: SA, price: 100, is_buy_order: false })], [A]);
  await turnOn(r);
  await r.engine.start();
  assert.deepEqual(await addWatchStation(r.store, { locationId: S1, kind: 'station', regionId: R, now: r.h.clock.now() }), { ok: true });
  await watch(r, SA);
  let removed = false;
  r.onGet = c => { if (!removed && MARKET.test(c.path) && c.query === undefined) { removed = true; void removeWatchStation(r.store, SA); } }; // lands while the structure's read is in flight
  await r.engine.nudge('station_book', A, 0);
  await advance(r, 20_000);
  assert.ok(removed, 'SA was removed mid-read');
  assert.equal(meta(r, 'station_book_stop'), undefined, 'the cycle completed (no stop)');
  assert.deepEqual(all(r, `SELECT location_id FROM station_book WHERE location_id = ${SA}`), [], 'no row of the removed structure');
  assert.deepEqual(all(r, `SELECT key FROM meta WHERE key LIKE 'structure_%:${SA}' OR key LIKE 'structure_%:${SA}:%'`), [], 'no structure_* meta of the removed structure');
  assert.equal(all(r, `SELECT location_id FROM station_book WHERE location_id = ${S1}`).length, 1, 'the watched station keeps its row');
});

test('marks off (idle path): the rows and structure meta of a removed place are gone after the next run', async () => {
  const S1 = 60_000_001;
  const r = await rig([{ id: A, orders: [mine(1, S1, X)] }]);
  await turnOn(r);
  await r.engine.start();
  await advance(r, 20_000); // the first run (marks on, nothing watched) is over before the leftovers are planted
  await r.store.write('t.orphan', [
    { sql: 'INSERT INTO station_book (location_id, type_id, best_sell, best_buy, sell_volume, buy_volume, as_of, fetched_at) VALUES (?1, ?2, 1, NULL, 1, 0, ?3, ?3)', params: [S1, X, NOW] },
    { sql: 'INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)', params: [`structure_status:${SA}`, 'no_access'] },
    // a 404 answered after the removal (the read was in flight) writes a 24 h wait for a structure nobody watches
    { sql: 'INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)', params: [`structure_gone:${SA}`, String(NOW + 24 * HOUR)] },
  ]);
  assert.equal(all(r, 'SELECT location_id FROM station_book').length, 1, 'the row is there before the run');
  await r.store.write('t.off', setOutbidBatch(false).statements);
  await r.engine.nudge('station_book', A, 0);
  await advance(r, 20_000);
  assert.deepEqual(all(r, 'SELECT location_id FROM station_book'), [], 'no row of an unwatched place');
  assert.equal(meta(r, `structure_status:${SA}`), undefined, 'no structure meta of an unwatched place');
  assert.equal(meta(r, `structure_gone:${SA}`), undefined, 'no 24 h wait of an unwatched place');
  assert.equal(marketCalls(r).length, 0, 'marks off: no request');
});
