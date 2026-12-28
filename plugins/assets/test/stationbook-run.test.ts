// The station-book runner for watched NPC stations, end to end through the engine on the fake ESI (the public region-book query) and the real
// store engine. Virtual time only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiPort } from '../src/ports.js';
import { openStore, type Store } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { builtinRunners, type Runner } from '../src/sync/runners.js';
import { ordersRunner } from '../src/sync/market-run.js';
import { stationBookRunner } from '../src/sync/stationbook-run.js';
import { addWatchStation, removeWatchStation, setOutbidBatch } from '../src/store/stations.js';
import { HUB_STATION_IDS } from '../src/logic/hubtable.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_CORP_ORDERS, SCOPE_CORP_ROLES, SCOPE_ORDERS, type AccountSpec, type BusinessData, type EsiBookOrder } from './fakes/esi.js';
import { corpRunners } from '../src/sync/corp-run.js';
import { HOUR, NOW, iso, orderRow, buyOrderRow } from './fixtures/business.js';
import { pressStart } from './helpers/rig.js';
import { statusFeed } from '../src/pages/status-feed.js';
import { statusModel } from '../src/logic/statusline.js';
import type { HostPort } from '../src/ports.js';

const A = 9001;
const B = 9002;
const R1 = 10000002;
const R2 = 10000043;
const S1 = 60000001; // R1
const S2 = 60000002; // R1
const S3 = 60000003; // R2
const X = 34;
const Y = 35;
const BOOK = /^\/markets\/\d+\/orders$/;

interface Call { at: number; characterId: number; path: string; query: Record<string, string | number | boolean> | undefined }
interface Rig { h: FakeHost; engine: Engine; store: Store; calls: Call[]; maxBookInFlight: () => number }
async function rig(o: {
  chars?: { id: number; orders: BusinessData['orders'] }[]; regionBooks?: boolean; bookPageSize?: number; runners?: Runner[]; pageSize?: number;
  /** Extra account fields (the corporation and its roles) and scopes. */
  account?: Partial<AccountSpec>; corporations?: boolean; wrapStore?: (s: Store) => Store;
  /** Makes every region-book call fail with this ESI reject (code, message). */
  bookReject?: [string, string];
} = {}): Promise<Rig> {
  const chars = o.chars ?? [{ id: A, orders: [] }];
  const h = fakeHost({
    start: NOW, characters: chars.map((c, i) => ({ id: c.id, name: ['Alpha', 'Beta'][i]! })),
    esi: { regionBooks: o.regionBooks ?? true, ...(o.bookPageSize !== undefined ? { bookPageSize: o.bookPageSize } : {}), ...(o.pageSize !== undefined ? { pageSize: o.pageSize } : {}) },
  });
  for (const c of chars) h.esi.account(c.id, { scopes: [SCOPE_ORDERS], ...o.account, business: { orders: c.orders, wallet: 0, journal: [], transactions: [], jobs: [], contracts: [] } });
  const store = await openStore(h.db);
  await pressStart(h);
  const calls: Call[] = [];
  let inFlight = 0, max = 0;
  const esi: EsiPort = {
    get: async p => {
      calls.push({ at: h.clock.now(), characterId: p.characterId, path: p.path, query: p.query });
      const book = BOOK.test(p.path);
      if (book && o.bookReject) throw Object.assign(new Error(o.bookReject[1]), { code: o.bookReject[0] });
      if (book) { inFlight++; max = Math.max(max, inFlight); }
      try { return await h.esi.get(p); } finally { if (book) inFlight--; }
    },
    lookup: p => h.esi.lookup(p),
  };
  const engine = new Engine({
    store: o.wrapStore ? o.wrapStore(store) : store, esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand,
    runners: o.runners ?? [ordersRunner, stationBookRunner], ...(o.corporations ? { corporations: async () => true } : {}),
  });
  return { h, engine, store, calls, maxBookInFlight: () => max };
}
async function advance(r: Rig, ms: number): Promise<void> { for (let t = 0; t < ms; t += 1000) await r.h.clock.advance(1000); }
const all = (r: Rig, sql: string): Record<string, unknown>[] => (r.h.db.raw.prepare(sql).all() as Record<string, unknown>[]).map(x => ({ ...x }));
const books = (r: Rig, from = 0): Call[] => r.calls.filter(c => c.at >= from && BOOK.test(c.path));
const bookRows = (r: Rig) => all(r, 'SELECT location_id, type_id, best_sell, best_buy, sell_volume, buy_volume, as_of, fetched_at FROM station_book ORDER BY location_id, type_id');
const meta = (r: Rig, key: string): unknown => all(r, `SELECT value FROM meta WHERE key = '${key}'`)[0]?.value;
const turnOn = (r: Rig) => r.store.write('t.on', setOutbidBatch(true).statements);
const watch = async (r: Rig, id: number, region: number): Promise<void> => { assert.deepEqual(await addWatchStation(r.store, { locationId: id, kind: 'station', regionId: region, now: r.h.clock.now() }), { ok: true }); };

let nextId = 5000;
const bo = (o: Partial<EsiBookOrder> & { location_id: number; price: number; is_buy_order: boolean }): EsiBookOrder => ({
  order_id: nextId++, type_id: X, volume_remain: 10, volume_total: 10, range: 'station', issued: iso(NOW - 2 * HOUR), duration: 90, min_volume: 1, ...o,
});
const mine = (id: number, loc: number, type: number, o: Parameters<typeof orderRow>[1] = {}) => orderRow(id, { location_id: loc, type_id: type, region_id: loc === S3 ? R2 : R1, ...o });

// ---- registry
test('registry: station_book is a character-scope kind with no fixed timer', () => {
  const r = builtinRunners().find(x => x.kind === 'station_book');
  assert.ok(r);
  assert.equal(r.timerS, null);
  assert.equal(r.scope, 'character');
  assert.equal(r.subjectOf(77), 0);
});

// ---- cadence, dedupe, request count
test('cadence: the books are read right after each orders sync, not on a timer of their own', async () => {
  const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X)] }] });
  r.h.esi.regionBook(R1, X, [bo({ location_id: S1, price: 120, is_buy_order: false })]);
  await r.engine.start();
  await turnOn(r); await watch(r, S1, R1);
  await advance(r, 5000);
  const first = books(r);
  assert.ok(first.length >= 1, 'a cycle after the first orders sync / the add');
  const ordersCalls = r.calls.filter(c => c.path === `/characters/${A}/orders`);
  assert.equal(ordersCalls.length, 1);
  // Nothing in the quiet stretch between two orders syncs.
  await advance(r, 1_100_000);
  assert.equal(books(r).length, first.length, 'no read between orders syncs');
  await advance(r, 200_000);
  const second = r.calls.filter(c => c.path === `/characters/${A}/orders`);
  assert.equal(second.length, 2);
  const after = books(r, second[1]!.at);
  assert.equal(after.length, 1, 'one cycle right after the second orders sync');
  assert.ok(after[0]!.at - second[1]!.at < 60_000);
});

test('dedupe per region and type across characters and stations; the first enabled character asks; request count per cycle', async () => {
  const r = await rig({ chars: [
    { id: A, orders: [mine(1, S1, X), mine(2, S2, X), mine(3, S1, Y), mine(4, S3, X, { region_id: R2 })] },
    { id: B, orders: [mine(5, S1, X), mine(6, S2, Y)] },
  ] });
  for (const [reg, t] of [[R1, X], [R1, Y], [R2, X]] as const) r.h.esi.regionBook(reg, t, [bo({ location_id: S1, price: 100, is_buy_order: false, type_id: t })]);
  await turnOn(r);
  await r.engine.start();
  await watch(r, S1, R1); await watch(r, S2, R1); await watch(r, S3, R2);
  await advance(r, 20_000);
  const first = books(r);
  const keys = first.map(c => `${c.path}?${c.query?.type_id}`);
  const pairs = [`/markets/${R1}/orders?${X}`, `/markets/${R1}/orders?${Y}`, `/markets/${R2}/orders?${X}`];
  // B's orders sync lands while the cycle that A's started reads (same tick): the engine runs the cycle once more, so whole cycles.
  for (let i = 0; i < keys.length; i += pairs.length) assert.deepEqual(keys.slice(i, i + pairs.length).sort(), [...pairs].sort(), 'one read per (region, type) per cycle');
  assert.ok(keys.length > 0 && keys.length % pairs.length === 0, `whole cycles, got ${keys.length}`);
  assert.ok(first.every(c => c.characterId === A), 'the first enabled character');
  assert.ok(first.every(c => c.query !== undefined && !('page' in c.query) && !('order_type' in c.query)), 'a one-page book: no page, never order_type');
  assert.equal(r.maxBookInFlight(), 1, 'sequential: never two in flight');
  // Every later cycle costs the same count again (one cycle per orders sync: both characters' syncs queue one), never more.
  const n = pairs.length;
  await advance(r, 1_300_000);
  assert.ok(books(r).length > n && books(r).length % n === 0, `whole cycles of ${n} reads, got ${books(r).length}`);
  assert.equal(all(r, 'SELECT count(*) AS n FROM station_book')[0]!.n, 5); // S1: X,Y; S2: X,Y; S3: X
});

// ---- pages
test('every page is read: a 3-page type, the first page sent without `page`', async () => {
  const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X)] }], bookPageSize: 2 });
  r.h.esi.regionBook(R1, X, [
    bo({ location_id: S1, price: 150, is_buy_order: false }), bo({ location_id: S1, price: 140, is_buy_order: false }),
    bo({ location_id: S1, price: 130, is_buy_order: false }), bo({ location_id: S1, price: 90, is_buy_order: true }),
    bo({ location_id: S1, price: 125, is_buy_order: false }), // page 3: the best sell
  ]);
  await turnOn(r); await r.engine.start(); await watch(r, S1, R1);
  await advance(r, 20_000);
  const q = books(r).map(c => c.query);
  assert.deepEqual(q.slice(0, 3), [{ type_id: X }, { type_id: X, page: 2 }, { type_id: X, page: 3 }]);
  const row = bookRows(r)[0]!;
  assert.equal(row.best_sell, 125);
  assert.equal(row.best_buy, 90);
  assert.equal(row.sell_volume, 40);
});

// ---- error stop
test('error stop: a 5xx mid-cycle ends the cycle; a per-type 404 does not', async () => {
  const mk = async () => {
    const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X), mine(2, S1, Y), mine(3, S1, 36)] }] });
    return r;
  };
  // 404 on type Y (no book set): the other two are still read.
  const a = await mk();
  a.h.esi.regionBook(R1, X, [bo({ location_id: S1, price: 100, is_buy_order: false })]);
  a.h.esi.regionBook(R1, 36, [bo({ location_id: S1, price: 100, is_buy_order: false, type_id: 36 })]);
  await turnOn(a); await a.engine.start(); await watch(a, S1, R1);
  await advance(a, 20_000);
  assert.equal(books(a).length, 3, 'all three types asked, the 404 one included');
  assert.equal(bookRows(a).length, 2, 'the 404 type has no row');
  assert.equal(meta(a, 'station_book_stop'), undefined);
  // A 5xx on the second read: the cycle stops there.
  const b = await mk();
  for (const t of [X, Y, 36]) b.h.esi.regionBook(R1, t, [bo({ location_id: S1, price: 100, is_buy_order: false, type_id: t })]);
  b.h.esi.fault({ path: BOOK, nth: 2, times: 1 }, { status: 503 });
  await turnOn(b); await b.engine.start(); await watch(b, S1, R1);
  await advance(b, 20_000);
  assert.equal(books(b).length, 2, 'the third read is never sent');
  assert.equal(bookRows(b).length, 1, 'only the book that finished is written');
  assert.equal(meta(b, 'station_book_stop'), 'http_503');
});

// ---- marks off, no stations
test('no request while marks are off, none without a watched station', async () => {
  const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X)] }] });
  r.h.esi.regionBook(R1, X, [bo({ location_id: S1, price: 100, is_buy_order: false })]);
  await r.engine.start();
  await watch(r, S1, R1);
  await advance(r, 1_500_000); // two orders syncs, marks off by default
  assert.equal(books(r).length, 0);
  await r.store.write('t.off', setOutbidBatch(false).statements);
  await advance(r, 1_300_000);
  assert.equal(books(r).length, 0, 'an explicit 0 is off too');
  await removeWatchStation(r.store, S1);
  await turnOn(r);
  await advance(r, 1_300_000);
  assert.equal(books(r).length, 0, 'marks on, nothing watched');
});

// ---- book pricing
test('M4.2: bad_params from a host without the broker change stops the cycle and the session; no further request', async () => {
  const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X), mine(2, S1, Y), mine(3, S1, 36)] }], regionBooks: false });
  await turnOn(r); await r.engine.start(); await watch(r, S1, R1);
  await advance(r, 20_000);
  assert.equal(books(r).length, 1, 'the first read is the only one');
  assert.equal(meta(r, 'station_book_stop'), 'bad_params', 'the view shows the marks as a dash');
  assert.equal(bookRows(r).length, 0);
  await advance(r, 3 * HOUR); // several orders syncs
  assert.equal(books(r).length, 1, 'no further request');
});

// ---- carries
test('carry (a) A2.2: a region-range buy order at ANOTHER station does not change the watched station best_buy', async () => {
  const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X)] }] });
  r.h.esi.regionBook(R1, X, [
    bo({ location_id: S1, price: 90, is_buy_order: true }),
    bo({ location_id: S2, price: 200, is_buy_order: true, range: 'region' }), // covers S1 by range, but sits at S2
    bo({ location_id: S1, price: 120, is_buy_order: false }),
  ]);
  await turnOn(r); await r.engine.start(); await watch(r, S1, R1);
  await advance(r, 20_000);
  const row = bookRows(r)[0]!;
  assert.equal(row.best_buy, 90);
  assert.equal(row.buy_volume, 10);
  assert.equal(row.best_sell, 120);
});

test('carry (b): the user\'s own orders, personal and corporation, are excluded by order id', async () => {
  const r = await rig({ chars: [{ id: A, orders: [mine(701, S1, X, { price: 100 }), buyOrderRow(702, 4000, { location_id: S1, type_id: X, region_id: R1, price: 95 })] }] });
  r.h.esi.regionBook(R1, X, [
    bo({ order_id: 701, location_id: S1, price: 100, is_buy_order: false }), // own sell, best of the book
    bo({ order_id: 702, location_id: S1, price: 95, is_buy_order: true }), // own buy
    bo({ order_id: 900, location_id: S1, price: 100, is_buy_order: false }), // another seller tied with the user's price
    bo({ order_id: 901, location_id: S1, price: 80, is_buy_order: true }),
  ]);
  await turnOn(r); await r.engine.start(); await watch(r, S1, R1);
  await advance(r, 20_000);
  const row = bookRows(r)[0]!;
  assert.equal(row.best_sell, 100, 'the other seller\'s price');
  assert.equal(row.sell_volume, 10, 'own volume is not counted');
  assert.equal(row.best_buy, 80, 'own 95 buy is not the best buy');
  assert.equal(row.buy_volume, 10);
});

test('carry (b): a book with only the user\'s own orders has no best (the mark can say Best)', async () => {
  const r = await rig({ chars: [{ id: A, orders: [mine(701, S1, X, { price: 100 })] }] });
  r.h.esi.regionBook(R1, X, [bo({ order_id: 701, location_id: S1, price: 100, is_buy_order: false })]);
  await turnOn(r); await r.engine.start(); await watch(r, S1, R1);
  await advance(r, 20_000);
  const row = bookRows(r)[0]!;
  assert.equal(row.best_sell, null);
  assert.equal(row.sell_volume, 0);
});

test('carry (c): a hub station cannot be added; the refusal is typed and nothing is written', async () => {
  const r = await rig();
  for (const hub of HUB_STATION_IDS) {
    assert.deepEqual(await addWatchStation(r.store, { locationId: hub, kind: 'station', regionId: R1, now: NOW }), { ok: false, reason: 'hub' });
  }
  assert.equal(all(r, 'SELECT count(*) AS n FROM watch_station')[0]!.n, 0);
  assert.deepEqual(await addWatchStation(r.store, { locationId: 0, kind: 'station', regionId: R1, now: NOW }), { ok: false, reason: 'invalid' });
});

// ---- add and remove
test('add and remove: removing a station clears its rows and only its rows; adding makes the job due now', async () => {
  const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X), mine(2, S2, X)] }] });
  r.h.esi.regionBook(R1, X, [bo({ location_id: S1, price: 100, is_buy_order: false }), bo({ location_id: S2, price: 101, is_buy_order: false })]);
  await turnOn(r); await r.engine.start();
  await advance(r, 5000); // the job ran idle: nothing watched; next due a day away
  assert.equal(books(r).length, 0);
  await addWatchStation(r.store, { locationId: S1, kind: 'station', regionId: R1, now: r.h.clock.now() }); await r.engine.nudge('station_book', A, 0);
  await advance(r, 20_000); // far short of the next orders sync
  assert.equal(books(r).length, 1, 'an added station is read at once');
  await addWatchStation(r.store, { locationId: S2, kind: 'station', regionId: R1, now: r.h.clock.now() }); await r.engine.nudge('station_book', A, 0);
  await advance(r, 20_000);
  assert.deepEqual(bookRows(r).map(x => x.location_id), [S1, S2]);
  await removeWatchStation(r.store, S1);
  assert.deepEqual(bookRows(r).map(x => x.location_id), [S2]);
  assert.deepEqual(all(r, 'SELECT location_id FROM watch_station').map(x => x.location_id), [S2]);
});

// Engine nits 5: a station added while a cycle runs. The cycle read the watch list before the add, so it does not write the new station's rows, and its own
// outcome write puts next_due_at back. The add nudges the engine (queueDueNow keeps a nudge that hits a running job), so the cycle runs again at once.
test('add during a running cycle: the engine nudge runs the cycle again and the new station is read at once', async () => {
  const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X), mine(2, S2, X)] }] });
  r.h.esi.regionBook(R1, X, [bo({ location_id: S1, price: 100, is_buy_order: false }), bo({ location_id: S2, price: 101, is_buy_order: false })]);
  let open!: () => void;
  const gate = new Promise<void>(res => { open = res; });
  let held = false;
  const inner = r.h.esi.get.bind(r.h.esi);
  r.h.esi.get = (async (p: Parameters<typeof inner>[0]) => {
    if (BOOK.test(p.path) && !held) { held = true; await gate; } // the first book read waits: the cycle is running
    return inner(p);
  }) as typeof inner;
  await turnOn(r); await watch(r, S1, R1); await r.engine.start();
  await advance(r, 5000);
  assert.ok(held, 'the cycle is reading the first book');
  assert.deepEqual(await addWatchStation(r.store, { locationId: S2, kind: 'station', regionId: R1, now: r.h.clock.now() }), { ok: true });
  await r.engine.nudge('station_book', A, 0); // what the Stations dialog does after an add (pages/stations-page.ts)
  open();
  await advance(r, 20_000); // far short of the next orders sync
  assert.deepEqual(bookRows(r).map(x => x.location_id), [S1, S2], 'the station added mid-cycle is read by the cycle the nudge ran again');
  assert.equal(books(r).length, 2, 'one more cycle, not a loop');
});

// ---- more edge cases
const syncLines = async (r: Rig) => statusModel(await statusFeed(r.h as unknown as HostPort, r.store, r.engine).input()).lines.filter(l => l.id === 'sync');

test('review 2: a station-book stop (bad_params, 503) never turns the main sync line; the row is not a status row', async () => {
  for (const mode of ['bad_params', '503'] as const) {
    const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X), mine(2, S1, Y)] }], regionBooks: mode !== 'bad_params' });
    for (const t of [X, Y]) r.h.esi.regionBook(R1, t, [bo({ location_id: S1, price: 100, is_buy_order: false, type_id: t })]);
    if (mode === '503') r.h.esi.fault({ path: BOOK, nth: 1, times: 1 }, { status: 503 });
    await turnOn(r); await r.engine.start(); await watch(r, S1, R1);
    await advance(r, 20_000);
    assert.equal(meta(r, 'station_book_stop'), mode === '503' ? 'http_503' : 'bad_params');
    const row = all(r, "SELECT state, last_ok_at FROM sync_state WHERE kind = 'station_book' AND owner_char_id = " + A)[0]!;
    assert.equal(row.state, 'error', `${mode}: the engine marks the job row failed`);
    assert.notEqual(row.last_ok_at, null, 'an idle run set last_ok_at: the case that used to turn the S40 line');
    const lines = await syncLines(r);
    assert.ok(lines.every(l => l.tone !== 'warn' && !/answering|Some data|unreachable/i.test(l.text)), `${mode}: ${JSON.stringify(lines)}`);
  }
});

// An orders sync that lands while the cycle runs makes the cycle run again. The engine keeps the nudge that hit the running job (dueAgain),
// whatever the orders row says: last_ok_at is when the orders RESPONSE came, the market_order write and the nudge come later. No row is set by hand here.
/** A store whose `market.orders` write of `holder` waits for `gate` (the write of a real orders sync that comes after its response). */
function holdOrdersWrite(holder: number, gate: Promise<void>): (s: Store) => Store {
  return s => ({
    ...s,
    write: async (name, statements) => {
      if (name === 'market.orders' && statements.some(st => st.params[0] === holder)) await gate;
      return s.write(name, statements);
    },
  });
}
/** Resolves `release` when the cycle asks for the book of `typeId` (the cycle is then past the books read before it). */
function onBook(r: Rig, typeId: number, release: () => void): void {
  const inner = r.h.esi.get.bind(r.h.esi);
  r.h.esi.get = (async (p: Parameters<typeof inner>[0]) => {
    if (BOOK.test(p.path) && p.query?.type_id === typeId) release();
    return inner(p);
  }) as typeof inner;
}

test('I1 (a): B\'s real orders sync lands mid-cycle (its write after the book X write): the cycle runs again and the own order 777 is excluded from X', async () => {
  let open!: () => void;
  const gate = new Promise<void>(res => { open = res; });
  const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X), mine(2, S1, Y)] }, { id: B, orders: [mine(777, S1, X, { price: 90 })] }], wrapStore: holdOrdersWrite(B, gate) });
  r.h.esi.regionBook(R1, X, [bo({ order_id: 900, location_id: S1, price: 100, is_buy_order: false }), bo({ order_id: 777, location_id: S1, price: 90, is_buy_order: false })]);
  r.h.esi.regionBook(R1, Y, [bo({ order_id: 901, location_id: S1, price: 100, is_buy_order: false, type_id: Y })]);
  r.h.esi.fault({ path: new RegExp(`^/characters/${A}/orders$`), times: 1 }, { delayMs: 2000 }); // B's response comes before A's sync starts the cycle
  let released = false;
  onBook(r, Y, () => { if (!released) { released = true; open(); } });
  await turnOn(r); await watch(r, S1, R1); await r.engine.start();
  await advance(r, 30_000);
  assert.ok(released, 'B\'s write landed while the cycle read the book Y');
  const bOk = Number(all(r, `SELECT last_ok_at FROM sync_state WHERE owner_char_id = ${B} AND kind = 'orders'`)[0]!.last_ok_at);
  const firstX = books(r).find(c => c.query?.type_id === X)!;
  assert.ok(bOk < firstX.at, 'B\'s last_ok_at (its response time) is before the cycle began: no row time can tell the landing');
  assert.ok(books(r).filter(c => c.query?.type_id === X).length >= 2, 'the cycle ran again at once');
  assert.equal(bookRows(r).find(b => b.type_id === X)!.best_sell, 100, 'the own order 777 (90) is not a competitor');
});

test('I1 (a): a real corp_orders sync lands mid-cycle (its page 2 after the book X write): the cycle runs again and the corporation order is excluded', async () => {
  const CORP = 98000001;
  const r = await rig({
    chars: [{ id: A, orders: [mine(1, S1, X), mine(2, S1, Y)] }], pageSize: 2, corporations: true,
    account: { scopes: [SCOPE_ORDERS, SCOPE_CORP_ROLES, SCOPE_CORP_ORDERS], corporationId: CORP, roles: ['Director', 'Accountant'] },
    runners: [ordersRunner, stationBookRunner, ...corpRunners().filter(x => x.kind === 'char_public' || x.kind === 'roles' || x.kind === 'corp_orders')],
  });
  r.h.esi.corporation(CORP, { orders: [
    mine(5555, S1, X, { price: 80, is_corporation: true, wallet_division: 1, issued_by: A }),
    mine(5556, S2, Y, { price: 80, is_corporation: true, wallet_division: 1, issued_by: A }),
    mine(5557, S2, Y, { price: 81, is_corporation: true, wallet_division: 1, issued_by: A }),
  ] });
  r.h.esi.regionBook(R1, X, [bo({ order_id: 900, location_id: S1, price: 100, is_buy_order: false }), bo({ order_id: 5555, location_id: S1, price: 80, is_buy_order: false })]);
  r.h.esi.regionBook(R1, Y, [bo({ order_id: 901, location_id: S1, price: 100, is_buy_order: false, type_id: Y })]);
  r.h.esi.fault({ path: new RegExp(`^/characters/${A}/orders$`), times: 1 }, { delayMs: 5000 }); // the corporation's page 1 comes before the cycle
  let open!: () => void;
  const gate = new Promise<void>(res => { open = res; });
  const inner = r.h.esi.get.bind(r.h.esi);
  let released = false;
  r.h.esi.get = (async (p: Parameters<typeof inner>[0]) => {
    if (BOOK.test(p.path) && p.query?.type_id === Y && !released) { released = true; open(); }
    const res = await inner(p);
    if (p.path === `/corporations/${CORP}/orders` && p.query?.page === 2) await gate; // page 2 answers once the cycle reads the book Y
    return res;
  }) as typeof inner;
  await turnOn(r); await watch(r, S1, R1); await r.engine.start();
  await advance(r, 40_000);
  assert.ok(released, 'the corporation orders landed while the cycle read the book Y');
  const corpOk = Number(all(r, `SELECT last_ok_at FROM sync_state WHERE owner_char_id = ${A} AND kind = 'corp_orders'`)[0]!.last_ok_at);
  const firstX = books(r).find(c => c.query?.type_id === X)!;
  assert.ok(corpOk < firstX.at, 'corp_orders last_ok_at (page 1 time) is before the cycle began');
  assert.ok(books(r).filter(c => c.query?.type_id === X).length >= 2, 'the cycle ran again at once');
  assert.equal(bookRows(r).find(b => b.type_id === X)!.best_sell, 100, 'the corporation order 5555 (80) is not a competitor');
});

test('I1 (b): with no re-run, an own order that lands before its book is written is excluded by the per-book own-id read alone', async () => {
  let open!: () => void;
  const gate = new Promise<void>(res => { open = res; });
  // B's sync nudges nothing here: the re-run is off, only the read of the own ids just before the book Y write can exclude 777.
  const quietOrders: Runner = { ...ordersRunner, run: ctx => ordersRunner.run(ctx.job.ownerCharId === B ? { ...ctx, queueDueNow: async () => {} } : ctx) };
  const r = await rig({
    chars: [{ id: A, orders: [mine(1, S1, X), mine(2, S1, Y)] }, { id: B, orders: [mine(777, S1, Y, { price: 90 })] }],
    wrapStore: holdOrdersWrite(B, gate), runners: [quietOrders, stationBookRunner],
  });
  r.h.esi.regionBook(R1, X, [bo({ order_id: 900, location_id: S1, price: 100, is_buy_order: false })]);
  r.h.esi.regionBook(R1, Y, [bo({ order_id: 901, location_id: S1, price: 100, is_buy_order: false, type_id: Y }), bo({ order_id: 777, location_id: S1, price: 90, is_buy_order: false, type_id: Y })]);
  r.h.esi.fault({ path: new RegExp(`^/characters/${A}/orders$`), times: 1 }, { delayMs: 2000 });
  let released = false;
  onBook(r, Y, () => { if (!released) { released = true; open(); } });
  await turnOn(r); await watch(r, S1, R1); await r.engine.start();
  await advance(r, 30_000);
  assert.ok(released);
  assert.equal(books(r).filter(c => c.query?.type_id === Y).length, 1, 'no second cycle');
  const y = bookRows(r).find(b => b.type_id === Y)!;
  assert.equal(y.best_sell, 100, 'the own order 777 (90), written while the book Y was read, is not a competitor');
  assert.equal(y.sell_volume, 10);
});

test('review: an unfinished book (a page lost after page 1) keeps its old row and as_of, nothing partial is written', async () => {
  const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X)] }], bookPageSize: 2 });
  r.h.esi.regionBook(R1, X, [bo({ location_id: S1, price: 150, is_buy_order: false }), bo({ location_id: S1, price: 140, is_buy_order: false }), bo({ location_id: S1, price: 130, is_buy_order: false })]);
  await turnOn(r); await r.engine.start(); await watch(r, S1, R1);
  await advance(r, 20_000);
  const old = bookRows(r)[0]!;
  assert.equal(old.best_sell, 130);
  r.h.esi.regionBook(R1, X, [bo({ location_id: S1, price: 50, is_buy_order: false }), bo({ location_id: S1, price: 60, is_buy_order: false }), bo({ location_id: S1, price: 70, is_buy_order: false })]);
  r.h.esi.fault({ path: BOOK, page: 2, times: 50 }, { status: 404 });
  await advance(r, 1_300_000); // the next orders sync nudges a new cycle
  assert.ok(books(r).filter(c => c.query?.page === 2).length >= 1, 'page 2 was asked');
  assert.deepEqual(bookRows(r)[0], old, 'the row and its as_of are as they were');
  assert.equal(meta(r, 'station_book_stop'), undefined, 'a lost page is not a stop');
});

test('review: the end-of-cycle cleanup deletes the rows of a type the user has no open order for any more, and only those', async () => {
  const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X), mine(2, S1, Y)] }] });
  for (const t of [X, Y]) r.h.esi.regionBook(R1, t, [bo({ location_id: S1, price: 100, is_buy_order: false, type_id: t })]);
  await turnOn(r); await r.engine.start(); await watch(r, S1, R1);
  await advance(r, 20_000);
  assert.deepEqual(bookRows(r).map(x => x.type_id), [X, Y]);
  r.h.esi.account(A, { scopes: [SCOPE_ORDERS], business: { orders: [mine(1, S1, X)], wallet: 0, journal: [], transactions: [], jobs: [], contracts: [] } });
  await advance(r, 1_300_000);
  assert.deepEqual(bookRows(r).map(x => x.type_id), [X], 'Y is closed: its row goes at the end of the next complete cycle');
});

test('review: when the first character is removed the next one reads the books', async () => {
  const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X)] }, { id: B, orders: [mine(2, S1, X)] }] });
  r.h.esi.regionBook(R1, X, [bo({ location_id: S1, price: 100, is_buy_order: false })]);
  await turnOn(r); await r.engine.start(); await watch(r, S1, R1);
  await advance(r, 20_000);
  assert.ok(books(r).length >= 1 && books(r).every(c => c.characterId === A));
  const n = books(r).length;
  r.h.characters.set([{ id: B, name: 'Beta' }]);
  await advance(r, 1_300_000);
  const later = books(r).slice(n);
  assert.ok(later.length >= 1, 'a cycle after the removal');
  assert.ok(later.every(c => c.characterId === B), 'the books are read by the remaining character');
});

// ---- only the orders of the characters the host lists drive the region reads (the `listed` rule of store/queries-business.ts)
test('A-5: an open order of a character the host no longer lists drives no region-book read; the listed character\'s orders still do', async () => {
  const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X)] }, { id: B, orders: [mine(2, S1, Y)] }] });
  for (const t of [X, Y]) r.h.esi.regionBook(R1, t, [bo({ location_id: S1, price: 100, is_buy_order: false, type_id: t })]);
  await turnOn(r); await r.engine.start(); await watch(r, S1, R1);
  await advance(r, 20_000);
  assert.deepEqual([...new Set(books(r).map(c => c.query?.type_id))].sort(), [X, Y], 'both characters listed: both books are read');
  r.h.characters.set([{ id: A, name: 'Alpha' }]); // B turned off for the plugin: hidden at once, its rows stay until the removal guard (this rig runs none)
  const mark = r.h.clock.now();
  await r.engine.nudge('station_book', A, 0);
  await advance(r, 20_000);
  assert.equal(all(r, `SELECT count(*) AS n FROM market_order WHERE owner_char_id = ${B} AND state = 'open' AND type_id = ${Y}`)[0]!.n, 1, 'B\'s open order of Y is still stored (the case under test)');
  const later = books(r, mark);
  assert.ok(later.length >= 1, 'a cycle ran after B was turned off');
  assert.deepEqual([...new Set(later.map(c => c.query?.type_id))], [X], 'no read of (R1, Y): only B, turned off, holds an order of Y');
});

test('review: a malformed body stops the cycle only: `malformed` is recorded, the job is not stopped for the session, the next nudge reads again', async () => {
  const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X), mine(2, S1, Y)] }] });
  r.h.esi.regionBook(R1, X, [{ ...bo({ location_id: S1, price: 100, is_buy_order: false }), price: 'cheap' } as unknown as EsiBookOrder]);
  r.h.esi.regionBook(R1, Y, [bo({ location_id: S1, price: 100, is_buy_order: false, type_id: Y })]);
  await turnOn(r); await r.engine.start(); await watch(r, S1, R1);
  await advance(r, 20_000);
  assert.equal(meta(r, 'station_book_stop'), 'malformed');
  assert.equal(books(r).length, 1, 'the second book is never asked in the stopped cycle');
  r.h.esi.regionBook(R1, X, [bo({ location_id: S1, price: 100, is_buy_order: false })]);
  await advance(r, 1_300_000);
  assert.equal(meta(r, 'station_book_stop'), undefined, 'the next cycle finished and cleared the stop');
  assert.equal(bookRows(r).length, 2);
});

test('review: corporation orders (holder is a corporation) are excluded by id like personal ones', async () => {
  const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X)] }] });
  const CORP = 98000001;
  r.h.esi.regionBook(R1, X, [
    bo({ order_id: 5555, location_id: S1, price: 80, is_buy_order: false }), // the corporation's own sell, the best of the book
    bo({ order_id: 900, location_id: S1, price: 100, is_buy_order: false }),
  ]);
  await turnOn(r); await r.engine.start();
  r.h.db.raw.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, region_id, price, is_buy, volume_remain, volume_total, state, first_seen_at, last_seen_at, is_corporation)
    VALUES (${A}, ${CORP}, 5555, ${X}, ${S1}, ${R1}, 80, 0, 10, 10, 'open', ${NOW}, ${NOW}, 1)`).run();
  await watch(r, S1, R1);
  await advance(r, 20_000);
  const row = bookRows(r)[0]!;
  assert.equal(row.best_sell, 100, 'the corporation order 5555 is not a competitor');
  assert.equal(row.sell_volume, 10);
});

test('not_permitted "has not granted" on an NPC book is scope_missing (retried), not a stop: no station_book_stop, so no dash; another not_permitted still stops', async () => {
  for (const [msg, want] of [['character 1 has not granted esi-markets.x.v1; re-authorise it', undefined], ['the plugin\'s manifest does not list esi-markets.x.v1', 'not_permitted']] as const) {
    const r = await rig({ chars: [{ id: A, orders: [mine(1, S1, X)] }], bookReject: ['not_permitted', msg] });
    await turnOn(r); await r.engine.start(); await watch(r, S1, R1);
    await advance(r, 20_000);
    assert.equal(meta(r, 'station_book_stop'), want, msg);
  }
});
