// The Worker's worth. The same figures as the logic tests: line totals equal logic/worth, the three breakdowns place
// every line as the Worth view does, the mask narrows, and a bad message answers bad_message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ISSUED_UNKNOWN, combineWorth, computeWorth, contractRowOf, orderRowOf, type AssetGroup, type LineKey, type PriceCtx } from '../src/logic/worth.js';
import { worthContractOf, worthOrderOf } from '../src/worker/worth.js';
import { BIT_COPY, BIT_SINGLETON, BYTES_PER_ROW } from '../src/worker/columns.js';
import { ListEngine, stubQueryRunner, stubTreeRunner } from '../src/worker/engine.js';
import type { HolderChunkMsg, Msg, WorthMsg, WorthOrder, WorthContract, WorthResultMsg, WorkerMsg } from '../src/worker/protocol.js';
import { parseMessage } from '../src/worker/protocol.js';
import { runData } from '../src/worker/shell.js';
import { T, typesPackBytes, universePackBytes } from './fixtures/packs.js';

const H = 3_600_000, MIN = 60_000;
const T0 = 1_800_000_000_000;
const NOW = T0 + 30 * MIN;
const JITA = 60003760, DODIXIE = 60011866;
const A = 9001, B = 9002;
const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const ALL_ON: Record<LineKey, boolean> = { items: true, wallet: true, sellOrders: true, escrow: true, contracts: true };

interface Row { id: number; type: number; qty: number; root: number; bits?: number }
function chunk(holder: number, rows: Row[]): HolderChunkMsg {
  const n = rows.length;
  return {
    type: 'holder-chunk', gen: 1, holder,
    itemId: Float64Array.from(rows, r => r.id), typeId: Int32Array.from(rows, r => r.type), quantity: Float64Array.from(rows, r => r.qty),
    locationId: Float64Array.from(rows, r => r.root), rootId: Float64Array.from(rows, r => r.root), rootType: new Uint8Array(n),
    flag: new Uint16Array(n), flagNames: holder === 0 ? ['Hangar'] : [], bits: Uint8Array.from(rows, r => r.bits ?? 0), depth: new Uint8Array(n), names: [],
  };
}

// Items A: Tritanium 1 000 (Jita), Large Shield Extender II 2 (Dodixie), Drake 1 singleton (Jita), Medium Pulse Laser II 10, adjusted 40 only (Jita). Items B: Tritanium 200 (Jita).
const ROWS_A: Row[] = [
  { id: 1, type: T.tritanium, qty: 1000, root: JITA }, { id: 2, type: T.shieldExtender, qty: 2, root: DODIXIE },
  { id: 3, type: T.drake, qty: 1, root: JITA, bits: BIT_SINGLETON }, { id: 4, type: T.laser, qty: 10, root: JITA },
];
const ROWS_B: Row[] = [{ id: 1, type: T.tritanium, qty: 200, root: JITA }];

function engine(roots = [{ id: JITA, kind: 'station' as const, label: 'Jita IV', systemId: 30000142 }, { id: DODIXIE, kind: 'station' as const, label: 'Dodixie IX', systemId: 30002659 }]): ListEngine {
  const e = new ListEngine(stubQueryRunner, stubTreeRunner);
  e.run({ type: 'init', types: buf(typesPackBytes()), universe: buf(universePackBytes()), timeZone: 'UTC', timeBasis: 'utc', now: NOW });
  e.run({ type: 'places', roots });
  e.run({ type: 'holders', holders: [{ idx: 0, ownerId: A, name: 'Alpha', attention: false, dataAsOf: T0 }, { idx: 1, ownerId: B, name: 'Beta', attention: false, dataAsOf: T0 }] });
  e.run({
    type: 'prices', typeIds: Int32Array.from([T.tritanium, T.shieldExtender, T.drake, T.laser]), average: Float64Array.from([5, 100, 1_000_000, 0]),
    adjusted: Float64Array.from([4, 90, 900_000, 40]), fetchedAt: NOW - H, staleHours: 6, failed: false, custom: [],
  });
  e.run({ type: 'settings', timeBasis: 'utc', staleHours: 6, now: NOW });
  e.run({ type: 'load-begin', gen: 1, total: 5 });
  e.run(chunk(0, ROWS_A)); e.run(chunk(1, ROWS_B));
  e.run({ type: 'load-end', gen: 1 });
  return e;
}

const sell = (typeId: number, volumeRemain: number, locationId: number, issuedAt = T0 - H): WorthOrder =>
  ({ typeId, isBuy: false, volumeRemain, escrow: null, issuedAt, state: 'open', isCorporation: false, locationId });
const buyOrder = (escrow: number, locationId: number): WorthOrder =>
  ({ typeId: T.shieldExtender, isBuy: true, volumeRemain: 1, escrow, issuedAt: T0 - H, state: 'open', isCorporation: false, locationId });
const contract = (contractId: number, o: Partial<WorthContract>): WorthContract => ({
  contractId, contractType: 'item_exchange', status: 'outstanding', issuerId: A, assigneeId: null, acceptorId: null, forCorporation: false, price: 0, buyout: null,
  issuedAt: T0 - H, expiresAt: null, items: null, startLocationId: JITA, ...o,
});

function msg(over: Partial<WorthMsg> = {}): WorthMsg {
  return {
    type: 'worth', gen: 7, lines: ALL_ON, by: 'owner', mask: [0, 1],
    orders: [{ holder: 0, rows: [sell(T.shieldExtender, 10, DODIXIE), buyOrder(50_000, JITA), sell(T.missing, 3, JITA)] }, { holder: 1, rows: [] }],
    contracts: [{ holder: 0, rows: [contract(501, { price: 2_000_000 }), contract(503, { contractType: 'auction', price: 300_000, buyout: 0, startLocationId: DODIXIE })] }, { holder: 1, rows: [] }],
    wallets: [{ holder: 0, balance: 250_000 }, { holder: 1, balance: 30_000 }],
    ...over,
  };
}
function ask(e: ListEngine, m: WorthMsg): WorthResultMsg {
  const out = e.run(m as Msg);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.type, 'worth-result');
  return out[0] as WorthResultMsg;
}

/** The reference: logic/worth on the same data, grouped by hand. */
function reference(on: Record<LineKey, boolean> = ALL_ON) {
  const prices = new Map([[T.tritanium, { average: 5, adjusted: 4 }], [T.shieldExtender, { average: 100, adjusted: 90 }], [T.drake, { average: 1_000_000, adjusted: 900_000 }], [T.laser, { average: 0, adjusted: 40 }]]);
  const ctx: PriceCtx = { book: { fetchedAt: NOW - H }, prices, custom: () => undefined, now: NOW, staleHours: 6 };
  const g = (typeId: number, quantity: number): AssetGroup => ({ typeId, isCopy: false, quantity, rows: 1 });
  const m = msg();
  const a = computeWorth({
    holderId: A, dataAsOf: T0, assets: [g(T.tritanium, 1000), g(T.shieldExtender, 2), g(T.drake, 1), g(T.laser, 10)], wallet: 250_000,
    orders: m.orders[0]!.rows, contracts: m.contracts[0]!.rows.map(c => c),
  }, ctx, on);
  const b = computeWorth({ holderId: B, dataAsOf: T0, assets: [g(T.tritanium, 200)], wallet: 30_000, orders: [], contracts: [] }, ctx, on);
  return { a, b, all: combineWorth([a, b], on) };
}

test('line totals equal logic/worth for the same data; the counts follow the toggles', () => {
  const r = ask(engine(), msg());
  const ref = reference();
  assert.deepEqual(r.lines, ref.all.lines);
  assert.equal(r.total, ref.all.total);
  // Hand figures: items 1 006 600, wallet 280 000, sell 1 000 (type M adds 0), escrow 50 000, contracts 2 300 000.
  assert.deepEqual(r.lines, { items: 1_006_600, wallet: 280_000, sellOrders: 1_000, escrow: 50_000, contracts: 2_300_000 });
  assert.equal(r.total, 3_637_600);
  // Items rows 5 + sell rows 2 = 7; type M is missing.
  assert.deepEqual(r.counts, { items: 6, priced: 5, missing: 1, stale: 0, pending: 0, copies: 0 });
  assert.equal(r.gen, 7);
  assert.equal(r.by, 'owner');
  const off = ask(engine(), msg({ lines: { ...ALL_ON, items: false, wallet: false } }));
  assert.equal(off.total, 1_000 + 50_000 + 2_300_000);
  assert.deepEqual(off.counts, { items: 2, priced: 1, missing: 1, stale: 0, pending: 0, copies: 0 }, 'Items off: only the sell-order rows count');
  assert.deepEqual(off.lines, r.lines, 'lines still hold every value');
});

test('by owner: every line that is on, per holder; shares of the total', () => {
  const r = ask(engine(), msg({ by: 'owner' }));
  assert.deepEqual(r.rows.map(x => [x.key, x.name, x.value, x.items]), [['h:0', 'Alpha', 3_606_600, 6], ['h:1', 'Beta', 31_000, 1]]);
  assert.equal(r.rows.reduce((s, x) => s + (x.value ?? 0), 0), r.total);
  assert.ok(Math.abs(r.rows[0]!.share - 3_606_600 / 3_637_600) < 1e-12);
  // Volume of Alpha: 1000 x 0.01 + 2 x 50 + 252 000 (singleton) + 10 x 10 + the sell order 10 x 50 = 252 710; Beta 200 x 0.01.
  assert.ok(Math.abs(r.rows[0]!.volume! - 252_710) < 1e-6);
  assert.ok(Math.abs(r.rows[1]!.volume! - 2) < 1e-9);
});

test('by place: sell orders and escrow at their order place, contracts at the start place, Wallet a row of its own', () => {
  const r = ask(engine(), msg({ by: 'place' }));
  const by = Object.fromEntries(r.rows.map(x => [x.key, x]));
  assert.deepEqual(Object.keys(by).sort(), ['p:60003760', 'p:60011866', 'wallet']);
  // Jita: items 5 000 + 1 000 000 + 400 + 1 000, escrow 50 000, contract 501 2 000 000, sell type M 0 -> 3 056 400; items 4 + 1.
  assert.equal(by['p:60003760']!.name, 'Jita IV');
  assert.equal(by['p:60003760']!.value, 3_056_400);
  assert.equal(by['p:60003760']!.items, 5);
  assert.ok(Math.abs(by['p:60003760']!.volume! - 252_112) < 1e-6);
  // Dodixie: 200 + sell 1 000 + contract 503 300 000 = 301 200; items 1 + 1; volume 2 x 50 + 10 x 50.
  assert.equal(by['p:60011866']!.value, 301_200);
  assert.equal(by['p:60011866']!.items, 2);
  assert.ok(Math.abs(by['p:60011866']!.volume! - 600) < 1e-9);
  assert.deepEqual([by['wallet']!.name, by['wallet']!.value, by['wallet']!.items, by['wallet']!.volume], ['Wallet', 280_000, null, null]);
  assert.equal(r.rows.reduce((s, x) => s + (x.value ?? 0), 0), r.total);
  assert.deepEqual(r.rows.map(x => x.key), ['p:60003760', 'p:60011866', 'wallet'], 'by value, largest first');
});

test('by category: sell orders in their item category; Wallet, Buy escrow and Contracts rows of their own with no items or volume', () => {
  const r = ask(engine(), msg({ by: 'category' }));
  const by = Object.fromEntries(r.rows.map(x => [x.key, x]));
  assert.equal(by['c:Material']!.value, 6_000);
  assert.equal(by['c:Material']!.items, 2);
  assert.equal(by['c:Ship']!.value, 1_000_000);
  // Module: 200 + 400 + the sell order 1 000; items 2 + 1.
  assert.equal(by['c:Module']!.value, 1_600);
  assert.equal(by['c:Module']!.items, 3);
  // Type M is in no pack: no category, value 0, one sell-order row.
  const unknown = r.rows.find(x => x.key.startsWith('c:') && !['c:Material', 'c:Ship', 'c:Module'].includes(x.key))!;
  assert.deepEqual([unknown.value, unknown.items], [0, 1]);
  for (const [key, name, value] of [['wallet', 'Wallet', 280_000], ['escrow', 'Buy escrow', 50_000], ['contracts', 'Contracts', 2_300_000]] as const) {
    assert.deepEqual([by[key]!.name, by[key]!.value, by[key]!.items, by[key]!.volume], [name, value, null, null]);
  }
  assert.equal(r.rows.reduce((s, x) => s + (x.value ?? 0), 0), r.total);
});

test('the mask narrows every line and breakdown; data of holders outside it is ignored', () => {
  const e = engine();
  const r = ask(e, msg({ mask: [1], by: 'owner' }));
  assert.deepEqual(r.lines, { items: 1_000, wallet: 30_000, sellOrders: 0, escrow: 0, contracts: 0 }, 'Beta has empty orders and contracts: data, so 0 not null');
  assert.equal(r.total, 31_000);
  assert.deepEqual(r.rows.map(x => x.key), ['h:1']);
  const place = ask(e, msg({ mask: [1], by: 'place' }));
  assert.deepEqual(place.rows.map(x => [x.key, x.value]), [['wallet', 30_000], ['p:60003760', 1_000]].sort((a, b) => (b[1] as number) - (a[1] as number)));
  const none = ask(e, msg({ mask: [] }));
  assert.equal(none.total, null);
  assert.deepEqual(none.rows, []);
});

test('R1 guard and R4 reach the Worker: a later order, a corporation order and a corporation contract add nothing', () => {
  const m = msg({
    orders: [{ holder: 0, rows: [sell(T.shieldExtender, 5, JITA, T0 + 10 * MIN), { ...sell(T.shieldExtender, 5, JITA), isCorporation: true }] }],
    contracts: [{ holder: 0, rows: [contract(508, { price: 4_000_000, forCorporation: true }), contract(507, { price: 333_333, issuedAt: T0 + 5 * MIN })] }],
  });
  const r = ask(engine(), m);
  assert.equal(r.lines.sellOrders, 0);
  assert.equal(r.lines.contracts, 0);
  const p = ask(engine(), { ...m, by: 'place' });
  assert.ok(!p.rows.some(x => x.key === 'p:60003760' && (x.value ?? 0) > 1_006_400), 'nothing placed at Jita beyond its items');
});

test('the worth request adds no per-row data: the column set keeps its size and 43 bytes per row', () => {
  const e = engine();
  const bytes = e.cols.allocatedBytes(), cap = e.cols.capacity;
  ask(e, msg({ by: 'place' }));
  assert.equal(BYTES_PER_ROW, 43);
  assert.equal(e.cols.allocatedBytes(), bytes);
  assert.equal(e.cols.capacity, cap);
});

test('a worth request before any rows or prices answers with null lines, never throws', () => {
  const e = new ListEngine(stubQueryRunner, stubTreeRunner);
  const r = ask(e, msg({ mask: [], orders: [], contracts: [], wallets: [] }));
  assert.equal(r.total, null);
});

test('bad messages: error bad_message with the gen when it has one', () => {
  const e = engine();
  const good = msg();
  const bads: unknown[] = [
    { ...good, by: 'region' }, { ...good, mask: [-1] }, { ...good, mask: [1.5] }, { ...good, mask: 'all' }, { ...good, mask: [70_000] },
    { ...good, lines: { ...ALL_ON, wallet: 1 } }, { ...good, lines: { items: true } }, { ...good, gen: -1 }, { ...good, gen: undefined },
    { ...good, orders: [{ holder: 0, rows: [{ ...sell(1, 1, 1), state: 5 }] }] }, { ...good, orders: [{ holder: 0, rows: [{ ...sell(1, 1, 1), volumeRemain: NaN }] }] },
    { ...good, orders: [{ holder: 0 }] }, { ...good, orders: 'x' },
    { ...good, contracts: [{ holder: 0, rows: [{ ...contract(1, {}), price: 'free' }] }] }, { ...good, contracts: [{ holder: 99999, rows: [] }] },
    { ...good, wallets: [{ holder: 0, balance: Infinity }] }, { ...good, wallets: [{ holder: 0 }] }, { ...good, wallets: null },
  ];
  for (const b of bads) {
    assert.equal(parseMessage(b), null);
    const out: WorkerMsg[] = runData(e, b);
    const g = (b as { gen?: unknown }).gen;
    assert.deepEqual(out, [{ type: 'error', gen: typeof g === 'number' && Number.isInteger(g) && g >= 0 ? g : 0, code: 'bad_message', of: 'worth' }]);
  }
  assert.notEqual(parseMessage(good), null);
});

// The Worker's rows and the value point's rows come from one DB-row mapping in logic/worth.ts, so they cannot drift.
const dbOrder = (o: Record<string, number | string | null> = {}): Record<string, number | string | null> => ({
  order_id: 1, type_id: T.shieldExtender, is_buy: 0, volume_remain: 10, escrow: null, issued_at: T0 - H, state: 'open', is_corporation: 0, location_id: DODIXIE,
  average: 100, adjusted: 90, custom: null, ...o,
});
const dbContract = (o: Record<string, number | string | null> = {}): Record<string, number | string | null> => ({
  contract_id: 501, contract_type: 'item_exchange', status: 'outstanding', issuer_id: A, assignee_id: null, acceptor_id: null, for_corporation: 0,
  price: 2_000_000, buyout: null, issued_at: T0 - H, start_location_id: JITA, ...o,
});

test('one row mapping: the Worker rows are the logic rows plus the place', () => {
  const o = dbOrder({ escrow: 12.5, is_corporation: 1 });
  assert.deepEqual(orderRowOf(o), { typeId: T.shieldExtender, isBuy: false, volumeRemain: 10, escrow: 12.5, issuedAt: T0 - H, state: 'open', isCorporation: true });
  assert.deepEqual(worthOrderOf(o), { ...orderRowOf(o), locationId: DODIXIE });
  const c = dbContract({ buyout: 5, assignee_id: B });
  assert.deepEqual(contractRowOf(c), {
    contractId: 501, contractType: 'item_exchange', status: 'outstanding', issuerId: A, assigneeId: B, acceptorId: null, forCorporation: false,
    price: 2_000_000, buyout: 5, issuedAt: T0 - H, expiresAt: null, items: null,
  });
  assert.deepEqual(worthContractOf(c), { ...contractRowOf(c)!, startLocationId: JITA });
  assert.equal(worthContractOf(dbContract({ start_location_id: null }))!.startLocationId, null);
});

test('one row mapping, the null rules: no issue time, no issuer or no price leaves a contract out; a null for_corporation is false', () => {
  for (const k of ['issued_at', 'issuer_id', 'price'] as const) {
    assert.equal(contractRowOf(dbContract({ [k]: null })), null, k);
    assert.equal(worthContractOf(dbContract({ [k]: null })), null, k);
  }
  assert.equal(contractRowOf(dbContract({ for_corporation: null }))!.forCorporation, false);
  assert.equal(contractRowOf(dbContract({ for_corporation: 1 }))!.forCorporation, true);
  // an order without an issue time is never placed against D_h; its escrow still counts (escrow has no issue-time guard)
  assert.equal(orderRowOf(dbOrder({ issued_at: null })).issuedAt, ISSUED_UNKNOWN);
  assert.ok(Number.isFinite(ISSUED_UNKNOWN) && ISSUED_UNKNOWN > T0 * 1000);
});

test('one row mapping through the Worker: mapped rows pass the protocol and count as the value point counts them', () => {
  const e = engine();
  const orders = [dbOrder({ issued_at: null }), dbOrder({ order_id: 2, is_buy: 1, escrow: 40_000, issued_at: null, location_id: JITA }), dbOrder({ order_id: 3 })].map(worthOrderOf);
  const contracts = [dbContract(), dbContract({ contract_id: 502, price: null, contract_type: 'auction', buyout: 777 }), dbContract({ contract_id: 503, issuer_id: null })]
    .map((r) => worthContractOf(r)).filter((c): c is WorthContract => c !== null);
  const m = msg({ orders: [{ holder: 0, rows: orders }], contracts: [{ holder: 0, rows: contracts }], mask: [0] });
  assert.ok(parseMessage(m) !== null && (parseMessage(m) as { type: string }).type === 'worth', 'the protocol takes every mapped row');
  const r = ask(e, m);
  assert.equal(r.lines.sellOrders, 10 * 100, 'only the order with an issue time is placed');
  assert.equal(r.lines.escrow, 40_000);
  assert.equal(r.lines.contracts, 2_000_777, 'an auction without a price counts its buyout (review F); the one without an issuer is left out');
});

test('by owner (review): a holder with no value at all has a null value, not 0; the others keep theirs and the share is 0', () => {
  const r = ask(engine(), msg({ lines: { ...ALL_ON, items: false }, orders: [], contracts: [], wallets: [{ holder: 0, balance: 250_000 }] }));
  const beta = r.rows.find(x => x.key === 'h:1')!;
  assert.equal(beta.value, null);
  assert.equal(beta.share, 0);
  assert.equal(r.rows.find(x => x.key === 'h:0')!.value, 250_000);
  assert.equal(r.rows.at(-1)!.key, 'h:1', 'a row without value sorts last');
});

test('by owner (review): a row without value sorts after a negative total', () => {
  const r = ask(engine(), msg({ lines: { ...ALL_ON, items: false }, orders: [], contracts: [], wallets: [{ holder: 0, balance: -300_000 }] }));
  assert.deepEqual(r.rows.map((x) => x.key), ['h:0', 'h:1']);
});

test('I6 by place: items floating in two systems are two rows with the system in the name, not two rows called In space', () => {
  const SYS_JITA = 30000142, SYS_DOD = 30002659;
  const roots = [{ id: SYS_JITA, kind: 'system' as const, label: 'In space', systemId: SYS_JITA }, { id: SYS_DOD, kind: 'system' as const, label: 'In space', systemId: SYS_DOD }];
  const e = new ListEngine(stubQueryRunner, stubTreeRunner);
  e.run({ type: 'init', types: buf(typesPackBytes()), universe: buf(universePackBytes()), timeZone: 'UTC', timeBasis: 'utc', now: NOW });
  e.run({ type: 'places', roots });
  e.run({ type: 'holders', holders: [{ idx: 0, ownerId: A, name: 'Alpha', attention: false, dataAsOf: T0 }] });
  e.run({ type: 'prices', typeIds: Int32Array.from([T.tritanium]), average: Float64Array.from([5]), adjusted: Float64Array.from([4]), fetchedAt: NOW - H, staleHours: 6, failed: false, custom: [] });
  e.run({ type: 'settings', timeBasis: 'utc', staleHours: 6, now: NOW });
  e.run({ type: 'load-begin', gen: 1, total: 2 });
  e.run(chunk(0, [{ id: 1, type: T.tritanium, qty: 10, root: SYS_JITA }, { id: 2, type: T.tritanium, qty: 20, root: SYS_DOD }]));
  e.run({ type: 'load-end', gen: 1 });
  const r = ask(e, msg({ by: 'place', mask: [0], orders: [], contracts: [], wallets: [] }));
  const names = r.rows.map(x => x.name).sort();
  assert.equal(new Set(names).size, 2, JSON.stringify(names));
  assert.ok(names.every(n => n.startsWith('In space') && n.length > 'In space'.length), JSON.stringify(names));
});

// A contract with known items is valued by them in the Worker; the item types are priced from the same book; the counts carry the item rows.
test('a contract with known items: the lines and counts equal logic/worth, the types of the items are priced, the by-place row sits at the start place', () => {
  const items = [{ typeId: T.tritanium, isCopy: false, quantity: 1000 }, { typeId: T.missing, isCopy: false, quantity: 2 }];
  const m = msg({ contracts: [{ holder: 0, rows: [contract(520, { price: 9_000_000, items, startLocationId: DODIXIE }), contract(521, { price: 1_000, items: null })] }, { holder: 1, rows: [] }] });
  assert.ok(parseMessage(m) !== null, 'the protocol takes a list of items');
  const r = ask(engine(), m);
  assert.equal(r.lines.contracts, 5_000 + 1_000, 'items of 520 (type M adds 0), the asking price of 521');
  assert.deepEqual(r.counts, { items: 6, priced: 5, missing: 1, stale: 0, pending: 0, copies: 0 }, 'one entry per type and holder: the contract items merge with the Items and sell entries');
  const off = ask(engine(), { ...m, lines: { ...ALL_ON, contracts: false } });
  assert.deepEqual(off.counts, { items: 6, priced: 5, missing: 1, stale: 0, pending: 0, copies: 0 });
  const place = ask(engine(), { ...m, by: 'place' });
  assert.equal(place.rows.find(x => x.key === `p:${DODIXIE}`)!.value, 2 * 100 + 100 * 10 + 5_000, 'the 2 extenders held at Dodixie, the sell order there and contract 520');
  assert.equal(ask(engine(), { ...m, by: 'category' }).rows.find(x => x.key === 'contracts')!.value, 6_000);
  assert.equal(parseMessage({ ...m, contracts: [{ holder: 0, rows: [{ ...contract(522, {}), items: [{ typeId: 1, isCopy: 'no', quantity: 1 }] }] }] }), null, 'a bad item row is refused');
});

// An engine fault while a Worth request runs answers `internal` marked `of: 'worth'`, so the Worth page shows its note and the
// list page does not take the error as its own. Any other request gets no `of`.
test('an engine fault answers internal; of: worth only for a worth request', () => {
  const boom = { *handle(): Generator<void, WorkerMsg[], void> { throw new Error('boom'); } };
  const good = msg();
  assert.deepEqual(runData(boom, good), [{ type: 'error', gen: good.gen, code: 'internal', of: 'worth' }]);
  const other = runData(boom, { type: 'settings', timeBasis: 'utc', staleHours: 6, now: T0 });
  assert.equal(other.length, 1);
  assert.equal(other[0]!.type, 'error');
  assert.equal('of' in other[0]!, false, 'a request that is not Worth carries no `of`');
});

// The Items without a price. Types ESI has no price for (Pyerite, Mexallon, the missing type) are listed, most units first.
function unpricedEngine(custom: { typeId: number; variant: string; isk: number; setAt: number }[] = []): ListEngine {
  const e = new ListEngine(stubQueryRunner, stubTreeRunner);
  e.run({ type: 'init', types: buf(typesPackBytes()), universe: buf(universePackBytes()), timeZone: 'UTC', timeBasis: 'utc', now: NOW });
  e.run({ type: 'places', roots: [{ id: JITA, kind: 'station', label: 'Jita IV', systemId: 30000142 }] });
  e.run({ type: 'holders', holders: [{ idx: 0, ownerId: A, name: 'Alpha', attention: false, dataAsOf: T0 }, { idx: 1, ownerId: B, name: 'Beta', attention: false, dataAsOf: T0 }] });
  e.run({ type: 'prices', typeIds: Int32Array.from([T.tritanium]), average: Float64Array.from([5]), adjusted: Float64Array.from([4]), fetchedAt: NOW - H, staleHours: 6, failed: false, custom });
  e.run({ type: 'settings', timeBasis: 'utc', staleHours: 6, now: NOW });
  e.run({ type: 'load-begin', gen: 1, total: 6 });
  e.run(chunk(0, [
    { id: 1, type: T.tritanium, qty: 1000, root: JITA }, { id: 2, type: T.pyerite, qty: 50, root: JITA }, { id: 3, type: T.mexallon, qty: 50, root: JITA },
    { id: 4, type: T.missing, qty: 7, root: JITA }, { id: 5, type: T.drakeBpc, qty: 1, root: JITA, bits: BIT_COPY },
  ]));
  e.run(chunk(1, [{ id: 1, type: T.pyerite, qty: 900, root: JITA }]));
  e.run({ type: 'load-end', gen: 1 });
  return e;
}

test('A1 unpriced list: missing-price types, most units first, copies out, a custom price removes an entry, the items line off empties it', () => {
  const r = ask(unpricedEngine(), msg({ orders: [], contracts: [], wallets: [] }));
  assert.equal(r.unpriced.total, 4);
  assert.deepEqual(r.unpriced.top.map(i => [i.typeId, i.quantity, i.holder]), [[T.pyerite, 900, 'Beta'], [T.mexallon, 50, 'Alpha'], [T.pyerite, 50, 'Alpha'], [T.missing, 7, 'Alpha']]);
  const priced = ask(unpricedEngine([{ typeId: T.pyerite, variant: 'item', isk: 10, setAt: T0 }]), msg({ orders: [], contracts: [], wallets: [] }));
  assert.deepEqual(priced.unpriced.top.map(i => i.typeId), [T.mexallon, T.missing]);
  assert.equal(priced.unpriced.total, 2);
  const off = ask(unpricedEngine(), msg({ lines: { ...ALL_ON, items: false }, orders: [], contracts: [], wallets: [] }));
  assert.deepEqual(off.unpriced, { total: 0, top: [] });
});

test('A1 one unit: an unpriced asset, an unpriced sell-order item and an unpriced contract item are entries; the percent, N and the dialog rows agree', () => {
  const items = [{ typeId: T.isogen, isCopy: false, quantity: 4 }, { typeId: T.tritanium, isCopy: false, quantity: 9 }];
  const m = msg({
    orders: [{ holder: 0, rows: [sell(T.mexallon, 6, JITA)] }, { holder: 1, rows: [] }],
    contracts: [{ holder: 0, rows: [contract(540, { price: 1, items })] }, { holder: 1, rows: [] }], wallets: [],
  });
  const r = ask(unpricedEngine(), m);
  // entries: Alpha tritanium (asset + contract item), pyerite, mexallon (asset + order), missing type, Alpha isogen (contract), the copy; Beta pyerite
  assert.deepEqual(r.unpriced.top.map(i => [i.typeId, i.quantity, i.holder]), [
    [T.pyerite, 900, 'Beta'], [T.mexallon, 56, 'Alpha'], [T.pyerite, 50, 'Alpha'], [T.missing, 7, 'Alpha'], [T.isogen, 4, 'Alpha'],
  ]);
  assert.equal(r.counts.missing, r.unpriced.total, 'the line count is the dialog count');
  assert.deepEqual([r.counts.items, r.counts.priced, r.counts.missing], [7, 2, 5], 'tritanium and the blueprint copy are priced; the percent is over these 7 entries');
  const off = ask(unpricedEngine(), { ...m, lines: { ...ALL_ON, contracts: false, sellOrders: false } });
  assert.equal(off.unpriced.top.some(i => i.typeId === T.isogen), false, 'a line that is off adds no entries');
  assert.equal(off.counts.missing, off.unpriced.total);
});
