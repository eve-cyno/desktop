// The hub price basis: the rule order of unitPrice, the meta choices, the table parse and load, the Worker (Items, Worth, CSV), and the places the
// basis must NOT reach (value points, `assets.owned` worth). Prices in the fixture are invented; the type ids are real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hubBasisWithoutTable, parseBasis, parseHub, unitPrice, type HubPriceCtx } from '../src/logic/prices.js';
import { parseHubTable } from '../src/logic/hubtable.js';
import { basisOf, basisQuery, hubCtxOf, readHubFeed, setBasisBatch, type HubFeed } from '../src/store/hub-basis.js';
import { createHubLoader } from '../src/sync/hub-load.js';
import { unavailableHubTablePort } from '../src/ports.js';
import { parseMessage, type HolderChunkMsg, type WorthMsg, type WorthResultMsg, type ExportRowsReply, type Msg } from '../src/worker/protocol.js';
import { ListEngine, stubQueryRunner, stubTreeRunner } from '../src/worker/engine.js';
import { BIT_SINGLETON } from '../src/worker/columns.js';
import { ITEMS_CSV_HEADER } from '../src/logic/csv.js';
import { fixtureHubTable, fixtureHubTablePort } from './fakes/hub-port.js';
import { openFresh } from './store-util.js';
import { T, typesPackBytes, universePackBytes } from './fixtures/packs.js';
import { call, world } from './helpers/owned.js';
import { createBusinessPage, ordersFoot } from '../src/pages/business-page.js';
import { EventBus } from '../src/sync/events.js';
import { openStore } from '../src/store/store.js';
import { fakeHost } from './fakes/host.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { textsOf } from './helpers/boards.js';
import { takeValuePoint } from '../src/sync/valuepoint.js';
import { CHAR_A, CHAR_B, T0, seedWorth, worthFixture } from './fixtures/worth.js';

const H = 3_600_000;
const NOW = 1_800_000_000_000;
const custom = (): number | undefined => undefined;
const book = { fetchedAt: NOW - H };
const hubCtx = (side: 'sell' | 'buy', price: number | null, ageH = 1, key: HubPriceCtx['key'] = 'jita'): HubPriceCtx =>
  ({ key, side, table: { asOf: NOW - ageH * H, price: () => price } });
type P = Parameters<typeof unitPrice>[0];
const price = (o: Partial<P>) => unitPrice({ typeId: T.tritanium, isCopy: false, quantity: 10, custom, book, price: { average: 5, adjusted: 4 }, now: NOW, staleHours: 6, ...o });

// ---- the rule order ----
for (const side of ['sell', 'buy'] as const) {
  test(`hub ${side}: a hub price is fresh, and its value is quantity x hub price`, () => {
    const r = price({ hub: hubCtx(side, 6) });
    assert.deepEqual([r.state, r.reason, r.unit, r.value, r.via], ['fresh', null, 6, 60, { hub: 'jita', side, from: 'hub' }]);
  });
  test(`hub ${side}: stale by the hub's own asOf, not by the ESI book`, () => {
    const r = price({ hub: hubCtx(side, 6, 7), book: { fetchedAt: NOW } });
    assert.deepEqual([r.state, r.unit], ['stale', 6]);
    assert.equal(price({ hub: hubCtx(side, 6, 5.9), book: { fetchedAt: NOW - 30 * H } }).state, 'fresh', 'an old ESI book does not make a young hub price stale');
  });
  test(`hub ${side}: no hub price falls back to the ESI average as estimated, the reason names hub, side and the price used`, () => {
    for (const none of [null, undefined, 0]) {
      const r = price({ hub: hubCtx(side, none as number | null, 1, 'amarr') });
      assert.deepEqual([r.state, r.reason, r.unit, r.value], ['estimated', 'hub_fallback', 5, 50]);
      assert.deepEqual(r.via, { hub: 'amarr', side, from: 'average' });
    }
  });
  test(`hub ${side}: no hub price and no average falls back to the adjusted price`, () => {
    const r = price({ hub: hubCtx(side, null), price: { average: 0, adjusted: 4 } });
    assert.deepEqual([r.state, r.reason, r.unit, r.via?.from], ['estimated', 'hub_fallback', 4, 'adjusted']);
  });
  test(`hub ${side}: pending and missing stay as the ESI rules give them; a hub price needs no ESI book`, () => {
    assert.equal(price({ hub: hubCtx(side, null), book: null }).state, 'pending');
    assert.equal(price({ hub: hubCtx(side, null), price: undefined }).state, 'missing');
    assert.equal(price({ hub: hubCtx(side, null), price: { average: null, adjusted: 0 } }).state, 'missing');
    const noBook = price({ hub: hubCtx(side, 6), book: null, price: undefined });
    assert.deepEqual([noBook.state, noBook.unit], ['fresh', 6]);
    assert.ok(Number.isNaN(price({ hub: hubCtx(side, null), price: undefined }).value));
  });
  test(`hub ${side}: custom wins, a copy is 0 ISK estimated, neither carries a hub mark`, () => {
    const c = price({ hub: hubCtx(side, 6), custom: () => 9 });
    assert.deepEqual([c.state, c.unit, c.via], ['custom', 9, undefined]);
    const copy = price({ hub: hubCtx(side, 6), isCopy: true });
    assert.deepEqual([copy.state, copy.reason, copy.unit, copy.via], ['estimated', 'copy', 0, undefined]);
  });
}

test('ESI basis is exactly today: no hub, or a hub with no table, gives the ESI results and states with no hub mark', () => {
  const esi = price({});
  assert.deepEqual(esi, { state: 'fresh', reason: null, unit: 5, value: 50 });
  assert.deepEqual(price({ hub: null }), esi);
  const noTable: HubPriceCtx = { key: 'jita', side: 'sell', table: null };
  assert.deepEqual(price({ hub: noTable }), esi);
  assert.deepEqual(price({ hub: noTable, price: { average: 0, adjusted: 4 } }), price({ price: { average: 0, adjusted: 4 } }));
  assert.equal(price({ hub: noTable, book: null }).state, 'pending');
  assert.equal(hubBasisWithoutTable(noTable), true);
  assert.equal(hubBasisWithoutTable(hubCtx('sell', 1)), false);
  assert.equal(hubBasisWithoutTable(null), false);
});

// ---- meta choices ----
test('price_basis and price_hub: defaults, valid values, invalid stored values fall back', async () => {
  assert.equal(parseBasis(undefined), 'esi_average');
  assert.equal(parseBasis('hub_sell'), 'hub_sell');
  assert.equal(parseBasis('hub_best'), 'esi_average');
  assert.equal(parseHub('hek'), 'hek');
  assert.equal(parseHub('Jita'), 'jita');
  assert.equal(parseHub(7), 'jita');
  const { db, store } = await openFresh();
  assert.deepEqual(basisOf((await store.all(basisQuery)).rows), { basis: 'esi_average', hub: 'jita' });
  const b = setBasisBatch('hub_buy', 'dodixie');
  await store.write(b.name, b.statements);
  assert.deepEqual(basisOf((await store.all(basisQuery)).rows), { basis: 'hub_buy', hub: 'dodixie' });
  db.raw.prepare("UPDATE meta SET value = 'garbage' WHERE key IN ('price_basis', 'price_hub')").run();
  assert.deepEqual(basisOf((await store.all(basisQuery)).rows), { basis: 'esi_average', hub: 'jita' });
});

// ---- the table: parse, load ----
test('the fixture parses: five hubs, rows per hub, times in unix seconds, version is builtAt', () => {
  const p = parseHubTable(fixtureHubTable());
  assert.ok(p.ok);
  if (!p.ok) return;
  assert.equal(p.table.version, '2026-11-13T22:45:00Z');
  assert.equal(p.table.rows.length, 25);
  assert.deepEqual([...new Set(p.table.rows.map((r) => r.hub))], ['jita', 'amarr', 'dodixie', 'rens', 'hek']);
  assert.equal(p.table.builtAt, Date.parse('2026-11-13T22:45:00Z') / 1000);
  const jitaTrit = p.table.rows.find((r) => r.hub === 'jita' && r.typeId === T.tritanium)!;
  assert.deepEqual([jitaTrit.sell, jitaTrit.buy], [4.2, 3.91]);
  assert.equal(p.table.rows.find((r) => r.hub === 'jita' && r.typeId === T.isogen)!.sell, null);
});

test('parseHubTable refuses a bad table whole: wrong format, newer version, duplicate (hub, type), empty, ragged arrays', () => {
  const mut = (f: (t: any) => void): unknown => { const t = fixtureHubTable() as any; f(t); return t; };
  const bad = (t: unknown): string => { const r = parseHubTable(t); assert.equal(r.ok, false); return r.ok ? '' : r.reason; };
  assert.match(bad(mut((t) => { t.format = 'hubs'; })), /format/);
  assert.match(bad(mut((t) => { t.version = 2; })), /newer format/);
  assert.match(bad(mut((t) => { t.hubs[0].types.id[1] = t.hubs[0].types.id[0]; })), /ascending/);
  assert.match(bad(mut((t) => { t.hubs.push(t.hubs[0]); })), /five hubs/);
  assert.match(bad(mut((t) => { t.hubs = []; })), /five hubs/);
  assert.match(bad(mut((t) => { for (const h of t.hubs) { h.types = { id: [], sell: [], buy: [], sellVolume: [], buyVolume: [] }; } })), /no rows/);
  assert.match(bad(mut((t) => { t.hubs[1].types.sell.pop(); })), /length/);
  assert.match(bad(mut((t) => { t.hubs[2].types.buy[0] = -1; })), /price/);
  assert.match(bad(mut((t) => { t.hubs[0].key = 'perimeter'; })), /order/);
  assert.match(bad(mut((t) => { t.builtAt = 'yesterday'; })), /UTC time/);
  assert.match(bad('x'), /not an object/);
});

test('parseHubTable holds the server rules (ValidateJSON): five hubs in order with their ids, ascending positive type ids, prices above 0 or null', () => {
  const mut = (f: (t: any) => void): unknown => { const t = fixtureHubTable() as any; f(t); return t; };
  const bad = (t: unknown): string => { const r = parseHubTable(t); assert.equal(r.ok, false); return r.ok ? '' : r.reason; };
  assert.match(bad(mut((t) => { t.hubs = [t.hubs[0]]; })), /five hubs/, 'a body holding only jita is refused');
  assert.match(bad(mut((t) => { t.hubs.pop(); })), /five hubs/);
  assert.match(bad(mut((t) => { [t.hubs[0], t.hubs[1]] = [t.hubs[1], t.hubs[0]]; })), /order/);
  assert.match(bad(mut((t) => { t.hubs[2].region = 10000002; })), /region/);
  assert.match(bad(mut((t) => { delete t.hubs[3].region; })), /region/);
  assert.match(bad(mut((t) => { t.hubs[4].station = 60003760; })), /station/);
  assert.match(bad(mut((t) => { delete t.hubs[0].station; })), /station/);
  assert.match(bad(mut((t) => { const id = t.hubs[0].types.id; [id[1], id[2]] = [id[2], id[1]]; })), /ascending/, 'unsorted ids are refused');
  assert.match(bad(mut((t) => { t.hubs[1].types.id[0] = 0; })), /type id/);
  assert.match(bad(mut((t) => { t.hubs[0].types.sell[0] = 0; })), /price/, 'a price of 0 is refused');
  assert.match(bad(mut((t) => { t.hubs[0].types.buy[1] = 0; })), /price/);
  assert.match(bad(mut((t) => { t.hubs[0].types.sell[0] = null; t.hubs[0].types.buy[0] = Number.POSITIVE_INFINITY; })), /price/);
  assert.match(bad(mut((t) => { t.hubs[0].types.sellVolume[0] = 1.5; })), /volume/);
  assert.match(bad(mut((t) => { t.hubs[0].types.buyVolume[0] = -1; })), /volume/);
  assert.equal(parseHubTable(fixtureHubTable()).ok, true);
});

test('the loader stores a good table, refuses a duplicate or empty one before any write, and runs single-flight', async () => {
  const { db, store } = await openFresh();
  let writes = 0;
  const orig = store.write.bind(store);
  store.write = async (n, s) => { writes++; return orig(n, s); };
  const loader = createHubLoader(store, { now: () => NOW });
  const dup = fixtureHubTable() as any; dup.hubs[0].types.id[1] = dup.hubs[0].types.id[0];
  const empty = fixtureHubTable() as any; empty.hubs = [];
  assert.equal((await loader.load(dup)).ok, false);
  assert.equal((await loader.load(empty)).ok, false);
  assert.equal(writes, 0, 'no write before the table parsed in full');
  const [a, b] = await Promise.all([loader.load(fixtureHubTable()), loader.load(fixtureHubTable())]);
  assert.deepEqual(a, { ok: true, version: '2026-11-13T22:45:00Z', rows: 25, builtAt: Date.parse('2026-11-13T22:45:00Z'), nextBuildAt: Date.parse('2026-11-13T23:00:00Z') });
  assert.equal(b, a, 'the second call joined the first');
  assert.equal(writes, 2, 'one stage write and one swap, not two runs');
  assert.equal((db.raw.prepare('SELECT count(*) AS n FROM hub_price').get() as { n: number }).n, 25);
  assert.equal((db.raw.prepare('SELECT fetched_at FROM hub_book').get() as { fetched_at: number }).fetched_at, NOW / 1000);
  assert.equal((await loader.load(dup)).ok, false);
  assert.equal((db.raw.prepare('SELECT count(*) AS n FROM hub_price').get() as { n: number }).n, 25, 'a refused table leaves the held one');
});

test('readHubFeed: null on the ESI basis, no table when none is held, the chosen hub and side once one is', async () => {
  const { store } = await openFresh();
  assert.equal(await readHubFeed(store), null);
  const set = (b: 'hub_sell' | 'hub_buy', h: 'jita' | 'hek') => { const w = setBasisBatch(b, h); return store.write(w.name, w.statements); };
  await set('hub_sell', 'jita');
  const none = await readHubFeed(store);
  assert.deepEqual([none?.basis, none?.hub, none?.table], ['hub_sell', 'jita', null]);
  assert.equal(hubBasisWithoutTable(hubCtxOf(none)), true);
  await createHubLoader(store, { now: () => NOW }).load(fixtureHubTable());
  const sell = hubCtxOf(await readHubFeed(store))!;
  assert.deepEqual([sell.key, sell.side, sell.table!.price(T.tritanium), sell.table!.price(T.isogen), sell.table!.price(999)], ['jita', 'sell', 4.2, null, null]);
  assert.equal(sell.table!.asOf, Date.parse('2026-11-13T22:37:11Z'));
  await set('hub_buy', 'hek');
  const buy = hubCtxOf(await readHubFeed(store))!;
  assert.deepEqual([buy.key, buy.side, buy.table!.price(T.tritanium), buy.table!.price(T.nocxium)], ['hek', 'buy', 5.47, null]);
});

// ---- the ports ----
test('the production port answers unavailable and the fixture port is only a test fake', async () => {
  assert.deepEqual(await unavailableHubTablePort.get(), { ok: false, reason: 'unavailable' });
  assert.equal((await fixtureHubTablePort.get()).ok, true);
});

test('a production build never yields fixture data: no src file reads the fixture, the fakes, or asks the host for the hub pack', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'src'); // build/test -> build/src
  const files: string[] = [];
  const walk = (d: string): void => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|ts)$/.test(e.name)) files.push(p); } };
  walk(root);
  assert.ok(files.length > 20);
  for (const f of files) {
    const s = readFileSync(f, 'utf8');
    // host.js is the one place that asks the host for the hub pack (the port over `data.getPack` and the rest, API >= 1.27)
    const isHost = /[\\/]host\.js$/.test(f);
    assert.ok(!/market-hubs\.json|fixtures\/|hub-port|fakes\//.test(s), `${f} names test data`);
    assert.ok(isHost || !/market\.hubs/.test(s.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')), `${f} asks for the hub pack (only host.ts may)`);
  }
});

// ---- the Worker ----
const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const JITA = 60003760;
const WNOW = NOW + 30 * 60_000;
const feed = (side: 'hub_sell' | 'hub_buy', asOfAgeH = 1): HubFeed => ({ basis: side, hub: 'jita', table: { asOf: WNOW - asOfAgeH * H, typeIds: Int32Array.of(T.tritanium), price: Float64Array.of(side === 'hub_sell' ? 6 : 5.5) } });

function engine(hub: HubFeed | null | undefined): ListEngine {
  const e = new ListEngine(stubQueryRunner, stubTreeRunner);
  e.run({ type: 'init', types: buf(typesPackBytes()), universe: buf(universePackBytes()), timeZone: 'UTC', timeBasis: 'utc', now: WNOW });
  e.run({ type: 'places', roots: [{ id: JITA, kind: 'station', label: 'Jita IV', systemId: 30000142 }] });
  e.run({ type: 'holders', holders: [{ idx: 0, ownerId: 9001, name: 'Alpha', attention: false, dataAsOf: NOW }] });
  const prices: Msg = {
    type: 'prices', typeIds: Int32Array.of(T.tritanium, T.shieldExtender, T.drake, T.laser), average: Float64Array.of(5, 100, 1_000_000, 0), adjusted: Float64Array.of(4, 90, 900_000, 40),
    fetchedAt: WNOW - H, staleHours: 6, failed: false, custom: [], ...(hub ? { hub } : {}),
  };
  e.run(prices);
  e.run({ type: 'settings', timeBasis: 'utc', staleHours: 6, now: WNOW });
  const rows = [{ id: 1, type: T.tritanium, qty: 1000 }, { id: 2, type: T.shieldExtender, qty: 2 }, { id: 3, type: T.drake, qty: 1 }, { id: 4, type: T.laser, qty: 10 }, { id: 5, type: T.missing, qty: 3 }];
  const n = rows.length;
  const chunk: HolderChunkMsg = {
    type: 'holder-chunk', gen: 1, holder: 0, itemId: Float64Array.from(rows, r => r.id), typeId: Int32Array.from(rows, r => r.type), quantity: Float64Array.from(rows, r => r.qty),
    locationId: new Float64Array(n).fill(JITA), rootId: new Float64Array(n).fill(JITA), rootType: new Uint8Array(n), flag: new Uint16Array(n), flagNames: ['Hangar'],
    bits: Uint8Array.from(rows, r => (r.id === 3 ? BIT_SINGLETON : 0)), depth: new Uint8Array(n), names: [],
  };
  e.run({ type: 'load-begin', gen: 1, total: n });
  e.run(chunk);
  e.run({ type: 'load-end', gen: 1 });
  return e;
}
const worth = (e: ListEngine, sellType = T.tritanium): WorthResultMsg => {
  const m: WorthMsg = {
    type: 'worth', gen: 3, by: 'owner', mask: [0],
    lines: { items: true, wallet: false, sellOrders: true, escrow: false, contracts: true },
    orders: [{ holder: 0, rows: [{ typeId: sellType, isBuy: false, volumeRemain: 100, escrow: null, issuedAt: NOW - H, state: 'open', isCorporation: false, locationId: JITA }] }],
    contracts: [{ holder: 0, rows: [{ contractId: 1, contractType: 'item_exchange', status: 'outstanding', issuerId: 9001, assigneeId: null, acceptorId: null, forCorporation: false, price: 1, buyout: null, issuedAt: NOW - H, expiresAt: null, items: [{ typeId: T.tritanium, isCopy: false, quantity: 10 }], startLocationId: JITA }] }],
    wallets: [],
  };
  return e.run(m as Msg)[0] as WorthResultMsg;
};

test('Worker: Items, Worth Items, Sell orders and contract items follow the hub basis; fallbacks keep the ESI price', () => {
  const esi = worth(engine(undefined));
  assert.deepEqual([esi.lines.items, esi.lines.sellOrders, esi.lines.contracts], [1_000_000 + 5000 + 200 + 400, 500, 50]);
  const hub = worth(engine(feed('hub_sell')));
  assert.deepEqual([hub.lines.items, hub.lines.sellOrders, hub.lines.contracts], [1_000_000 + 6000 + 200 + 400, 600, 60]);
  assert.deepEqual(worth(engine(feed('hub_buy'))).lines.items, 1_000_000 + 5500 + 200 + 400);
  assert.deepEqual(hub.counts, esi.counts, 'coverage (7.4) is unchanged: a fallback is still priced');
});

test('Worker: a stale hub table counts as stale; a hub basis without a table gives the ESI results', () => {
  const stale = worth(engine(feed('hub_sell', 7)));
  assert.equal(stale.counts.stale, 1, 'one entry per type and holder (Tritanium: assets and the sell order); the fallbacks are estimated, not stale');
  assert.equal(stale.lines.items, 1_000_000 + 6000 + 200 + 400, 'a stale hub price still values the item');
  const none = worth(engine({ basis: 'hub_sell', hub: 'jita', table: null }));
  assert.deepEqual(none, worth(engine(undefined)));
});

test('Worker: the Items CSV price_basis names the hub and side, the ESI price that stood in, and the as-of is the hub time', () => {
  const run = (hub: HubFeed | undefined) => {
    const e = engine(hub);
    assert.equal(e.run({ type: 'query', gen: 2, sort: [{ col: 'itemId', dir: 'asc' }] })[0]!.type, 'result');
    return (e.run({ type: 'export-rows', gen: 2, start: 0, count: 10 })[0] as ExportRowsReply).rows;
  };
  const col = (name: string) => ITEMS_CSV_HEADER.indexOf(name);
  const esi = run(undefined);
  assert.deepEqual(esi.map((r) => r[col('price_basis')]), ['esi_average', 'esi_average', 'esi_average', 'esi_adjusted', null]);
  const hub = run(feed('hub_sell'));
  assert.deepEqual(hub.map((r) => r[col('price_basis')]), ['jita_sell', 'esi_average', 'esi_average', 'esi_adjusted', null]);
  assert.deepEqual(hub.map((r) => r[col('price_state')]), ['fresh', 'estimated', 'estimated', 'estimated', 'missing']);
  assert.deepEqual(hub[0]![col('price_as_of')], { utcMs: WNOW - H });
  assert.deepEqual(run(feed('hub_buy'))[0]![col('price_basis')], 'jita_buy');
  assert.deepEqual(run({ basis: 'hub_sell', hub: 'jita', table: null }), esi, 'no table: the ESI rows, whole');
});

test('Worker: the prices message validates its hub field', () => {
  const base = { type: 'prices', typeIds: new Int32Array(0), average: new Float64Array(0), adjusted: new Float64Array(0), fetchedAt: null, staleHours: 6, failed: false, custom: [] };
  assert.ok(parseMessage(base));
  assert.ok(parseMessage({ ...base, hub: feed('hub_sell') }));
  assert.ok(parseMessage({ ...base, hub: { basis: 'hub_buy', hub: 'hek', table: null } }));
  assert.equal(parseMessage({ ...base, hub: { basis: 'esi_average', hub: 'jita', table: null } }), null);
  assert.equal(parseMessage({ ...base, hub: { basis: 'hub_sell', hub: 'perimeter', table: null } }), null);
  assert.equal(parseMessage({ ...base, hub: { basis: 'hub_sell', hub: 'jita', table: { asOf: 1, typeIds: Int32Array.of(1, 2), price: Float64Array.of(1) } } }), null);
});

// ---- where the basis must not reach ----
test('SV: a value point is identical whatever basis and table are stored (points stay on the ESI average)', async () => {
  const pointOf = async (hub: boolean): Promise<unknown[]> => {
    const w = await world();
    if (hub) {
      const b = setBasisBatch('hub_sell', 'jita');
      await w.store.write(b.name, b.statements);
      assert.equal((await createHubLoader(w.store, { now: () => NOW }).load(fixtureHubTable())).ok, true);
      assert.equal((await readHubFeed(w.store))?.table?.price[0], 4.2, 'the stored table prices Tritanium below the ESI book');
    }
    assert.equal(await takeValuePoint(w.store, CHAR_A, CHAR_A, T0), 'written');
    return (await w.store.all({ name: 'sv.points', sql: 'SELECT * FROM value_point ORDER BY owner_char_id', params: [], keyset: ['owner_char_id'] })).rows as unknown[];
  };
  const esi = await pointOf(false);
  assert.equal(esi.length, 1);
  assert.deepEqual(await pointOf(true), esi);
});

test('SV: assets.owned worth is identical whatever basis and table are stored (it reads value points)', async () => {
  const w = await world();
  const before = await call(w, 'worth');
  const b = setBasisBatch('hub_sell', 'jita');
  await w.store.write(b.name, b.statements);
  assert.equal((await createHubLoader(w.store, { now: () => NOW }).load(fixtureHubTable())).ok, true);
  assert.deepEqual(await call(w, 'worth'), before);
  const b2 = setBasisBatch('hub_buy', 'amarr');
  await w.store.write(b2.name, b2.statements);
  assert.deepEqual(await call(w, 'worth'), before);
});

// ---- the Orders footer ----
test('Orders footer: the sell-orders total follows the hub basis and equals the Worker Worth line; on the ESI basis it is unchanged', () => {
  const row = { owner_char_id: 1, holder_id: 1, order_id: 1, type_id: T.tritanium, is_buy: 0, price: 5, volume_remain: 100, volume_total: 100, location_id: JITA, region_id: null, issued_at: NOW - H, duration: 90, escrow: null, state: 'open', is_corporation: 0, average: 5, adjusted: 4, custom: null } as never;
  const o = { snapshots: new Map([['1:1', NOW] as [string, number | null]]), bookFetchedAt: WNOW - H, staleHours: 6, now: WNOW };
  const esi = ordersFoot([row], o);
  assert.equal(esi?.sell, worth(engine(undefined)).lines.sellOrders);
  assert.equal(esi?.sell, 500);
  for (const side of ['hub_sell', 'hub_buy'] as const) {
    const f = feed(side);
    const foot = ordersFoot([row], { ...o, hub: hubCtxOf(f) });
    assert.equal(foot?.sell, worth(engine(f)).lines.sellOrders);
  }
  assert.equal(ordersFoot([row], { ...o, hub: hubCtxOf(feed('hub_sell')) })?.sell, 600);
  assert.equal(ordersFoot([row], { ...o, hub: null })?.sell, 500);
});

// The Orders tab's read() hands the stored basis to the footer (business-page.ts: `hub: hubCtxOf(await readHubFeed(e.store))`).
test('Orders tab: with the hub basis stored the footer sums the sell orders at the hub price; on the ESI basis at the ESI average', async () => {
  const footOf = async (hub: boolean): Promise<string> => {
    const h = fakeHost({ start: T0, characters: [{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }] });
    const store = await openStore(h.db);
    seedWorth(h.db, worthFixture());
    h.db.raw.prepare('DELETE FROM market_order').run();
    h.db.raw.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, region_id, price, is_buy, volume_remain, volume_total, min_volume, order_range, duration, issued_at, escrow, state, first_seen_at, last_seen_at, is_corporation)
      VALUES (?, ?, 1, ?, 60003760, 10000002, 9, 0, 100, 100, 1, 'station', 90, ?, NULL, 'open', ?, ?, 0)`).run(CHAR_A, CHAR_A, T.tritanium, T0 - H, T0 - H, T0);
    h.db.raw.prepare('UPDATE price_book SET fetched_at = ?, data_as_of = ? WHERE id = 1').run(T0, T0);
    h.db.raw.prepare('INSERT OR REPLACE INTO price (type_id, average, adjusted) VALUES (?, 10, 10)').run(T.tritanium);
    if (hub) {
      const b = setBasisBatch('hub_sell', 'jita');
      await store.write(b.name, b.statements);
      assert.equal((await createHubLoader(store, { now: () => T0 }).load(fixtureHubTable())).ok, true);
    }
    const dom = makeDom();
    const main = dom.doc.createElement('div') as unknown as FakeNode;
    dom.root.appendChild(main);
    const page = createBusinessPage({ host: h, store, doc: dom.doc, shell: { main, announcer: { polite: () => {} } } as never, events: new EventBus() });
    page.show('orders');
    await h.clock.advance(200);
    for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
    const foot = textsOf(byClass(main, 'as-foot')[0]!).join(' ');
    page.stop();
    return foot;
  };
  const esi = await footOf(false), hub = await footOf(true);
  assert.match(esi, /Sell orders: 1\.0 k ISK/, esi);
  assert.match(hub, /Sell orders: 420 ISK/, hub);
});

// ---- hubCtxOf ----
test('hubCtxOf builds the type index once per feed', () => {
  const f = feed('hub_sell');
  let reads = 0;
  const ids = Int32Array.from(f.table!.typeIds);
  Object.defineProperty(ids, 'forEach', { value(...a: Parameters<Int32Array['forEach']>) { reads++; return Int32Array.prototype.forEach.apply(this as Int32Array, a); } });
  const g: HubFeed = { ...f, table: { ...f.table!, typeIds: ids } };
  const a = hubCtxOf(g)!, b = hubCtxOf(g)!;
  assert.equal(reads, 1, 'the second call reuses the index');
  assert.equal(a.table!.price(T.tritanium), 6);
  assert.equal(b.table!.price(T.tritanium), 6);
  assert.equal(b.table!.price(999), null);
  assert.equal(hubCtxOf({ ...g, table: { ...g.table! } })!.table!.price(T.tritanium), 6);
  assert.equal(reads, 2, 'a new table object is a new feed');
});
