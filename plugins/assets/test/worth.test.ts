// The worth rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { combineWorth, computeWorth, contractItemsOf, contractRowOf, countsFor, priceOf } from '../src/logic/worth.js';
import { coverageLine } from '../src/logic/coverage.js';
import { A, B, H, MIN, NOW, T0, THIRD, TYPE, buy, citem, contract, customs, group, holder, prices, sell } from './fixtures/worth-min.js';

const NO_LINES = { items: null, wallet: null, sellOrders: null, escrow: null, contracts: null };

test('U10 items: groups are priced once; fresh, adjusted and custom prices count; rows, not units, are counted', () => {
  customs.clear();
  // Trit 1 000 x 5 = 5 000 (4 rows); J 10 x 40 (adjusted) = 400 (1 row); Ship S 2 x 1 000 000 = 2 000 000 (2 rows). Items = 2 005 400, 7 rows, all priced.
  const r = computeWorth(holder({ assets: [group(TYPE.trit, 1000, 4), group(TYPE.j, 10), group(TYPE.shipS, 2, 2)] }), prices());
  assert.equal(r.lines.items, 2_005_400);
  assert.deepEqual(countsFor(r.counts), { items: 7, priced: 7, missing: 0, stale: 0, pending: 0, copies: 0 });
  assert.equal(r.total, 2_005_400);
});

test('U10 states: a stale book counts rows as priced and stale; no book makes them pending with no value', () => {
  customs.clear();
  // Book 7 h old, staleHours 6: Trit 100 x 5 = 500 (2 rows), stale. Items 500.
  const stale = computeWorth(holder({ assets: [group(TYPE.trit, 100, 2)] }), prices({ book: { fetchedAt: T0 + 30 * MIN - 7 * H } }));
  assert.equal(stale.lines.items, 500);
  assert.deepEqual(countsFor(stale.counts), { items: 2, priced: 2, missing: 0, stale: 2, pending: 0, copies: 0 });
  // No book: both rows pending, nothing priced: the line has no value (null), never 0 or NaN; the total is null too.
  const pending = computeWorth(holder({ assets: [group(TYPE.trit, 100, 2)] }), prices({ book: null }));
  assert.equal(pending.lines.items, null);
  assert.equal(pending.total, null);
  assert.deepEqual(countsFor(pending.counts), { items: 2, priced: 0, missing: 0, stale: 0, pending: 2, copies: 0 });
});

test('U10 lines: wallet, escrow and no-data lines; total follows the toggles; null when no line that is on has data', () => {
  customs.clear();
  // Wallet 10 000 000; items 100 x 5 = 500; escrow 50 000. Total = 10 000 000 + 500 + 50 000 = 10 050 500.
  const all = computeWorth(holder({ assets: [group(TYPE.trit, 100)], wallet: 10_000_000, orders: [buy(50_000)] }), prices());
  assert.deepEqual(all.lines, { items: 500, wallet: 10_000_000, sellOrders: 0, escrow: 50_000, contracts: null });
  assert.equal(all.total, 10_050_500);
  // Items off: total = 10 000 000 + 0 + 50 000 = 10 050 000; lines still hold items 500.
  const off = computeWorth(holder({ assets: [group(TYPE.trit, 100)], wallet: 10_000_000, orders: [buy(50_000)] }), prices(), { items: false });
  assert.equal(off.total, 10_050_000);
  assert.equal(off.lines.items, 500);
  // Only the wallet has data: total is the wallet; the other lines are null, not 0.
  const w = computeWorth(holder({ wallet: 123 }), prices());
  assert.deepEqual(w.lines, { ...NO_LINES, wallet: 123 });
  assert.equal(w.total, 123);
  // Nothing has data: total null. Wallet off with wallet the only line: total null.
  assert.equal(computeWorth(holder(), prices()).total, null);
  assert.equal(computeWorth(holder({ wallet: 123 }), prices(), { wallet: false }).total, null);
});

test('W1 a contract counts once, at its issuer: the assignee and a third party count 0; the all-character total has it once', () => {
  customs.clear();
  const rows = [
    contract(501, { issuerId: A, assigneeId: B, price: 2_000_000 }),
    contract(502, { issuerId: THIRD, assigneeId: B, price: 7_000_000 }),
  ];
  const a = computeWorth(holder({ holderId: A, contracts: rows }), prices());
  const b = computeWorth(holder({ holderId: B, contracts: rows, dataAsOf: T0 }), prices());
  // A: 501 only = 2 000 000. B: 501 is issued by A, 502 by 777 -> 0.
  assert.equal(a.lines.contracts, 2_000_000);
  assert.deepEqual(a.contractIds, [501]);
  assert.equal(b.lines.contracts, 0);
  assert.deepEqual(b.contractIds, []);
  // All characters = 2 000 000 + 0 = 2 000 000 (501 once, not twice).
  const all = combineWorth([a, b]);
  assert.equal(all.lines.contracts, 2_000_000);
  assert.deepEqual(all.contractIds, [501]);
  assert.equal(all.total, 2_000_000);
});

test('W2 R1 guard: a sell order issued after the asset snapshot is left out until a swap with D >= issuedAt', () => {
  customs.clear();
  const orders = [sell(TYPE.modX, 10, T0 - H), sell(TYPE.modX, 5, T0 + 10 * MIN)];
  // D = T0: only the first order: 10 x 100 = 1 000, items +1.
  const before = computeWorth(holder({ dataAsOf: T0, orders }), prices());
  assert.equal(before.lines.sellOrders, 1_000);
  assert.equal(countsFor(before.counts).items, 1);
  assert.equal(countsFor(before.counts).priced, 1);
  // After a swap with D = T0 + 1 h: 10 x 100 + 5 x 100 = 1 500, items 2.
  const after = computeWorth(holder({ dataAsOf: T0 + H, orders }), prices());
  assert.equal(after.lines.sellOrders, 1_500);
  assert.equal(countsFor(after.counts).items, 2);
  // The guard is `issuedAt <= D`: equal counts.
  assert.equal(computeWorth(holder({ dataAsOf: T0 + 10 * MIN, orders }), prices()).lines.sellOrders, 1_500);
});

test('W3 contracts: auction buyout beats price, buyout 0 uses price; courier, finished and post-snapshot contracts add 0', () => {
  customs.clear();
  const rows = [
    contract(503, { contractType: 'auction', buyout: 0, price: 300_000 }),
    contract(504, { contractType: 'auction', buyout: 900_000, price: 100_000 }),
    contract(505, { contractType: 'courier', price: 50_000 }),
    contract(506, { status: 'finished', price: 400_000 }),
    contract(507, { price: 600_000, issuedAt: T0 + 5 * MIN }),
  ];
  // 300 000 (503, price) + 900 000 (504, buyout) = 1 200 000; 505 courier, 506 finished, 507 issued after D add 0.
  const r = computeWorth(holder({ contracts: rows }), prices());
  assert.equal(r.lines.contracts, 1_200_000);
  assert.deepEqual(r.contractIds, [503, 504]);
  assert.deepEqual(countsFor(r.counts), { items: 0, priced: 0, missing: 0, stale: 0, pending: 0, copies: 0 });
  // A swap with D = T0 + 5 min lets 507 in: 1 200 000 + 600 000 = 1 800 000.
  assert.equal(computeWorth(holder({ dataAsOf: T0 + 5 * MIN, contracts: rows }), prices()).lines.contracts, 1_800_000);
});

test('W4 corporation business is in no line: corp sell and buy orders and for_corporation contracts add 0 everywhere', () => {
  customs.clear();
  const base = holder({ assets: [group(TYPE.trit, 100)], wallet: 1_000, orders: [], contracts: [] });
  const corp = holder({
    assets: [group(TYPE.trit, 100)], wallet: 1_000,
    orders: [sell(TYPE.modX, 10, T0 - H, { isCorporation: true }), buy(70_000, { isCorporation: true })],
    contracts: [contract(508, { forCorporation: true, price: 5_000_000 })],
  });
  // Baseline: items 500 + wallet 1 000 = 1 500; the corp rows change nothing, counts included.
  const r = computeWorth(corp, prices());
  assert.deepEqual(r, computeWorth(base, prices()));
  assert.equal(r.total, 1_500);
  assert.deepEqual(r.lines, { items: 500, wallet: 1_000, sellOrders: 0, escrow: 0, contracts: 0 });
});

test('W5 industry jobs add nothing: 20 jobs in any state give the run with no jobs', () => {
  customs.clear();
  const jobs = Array.from({ length: 20 }, (_, i) => ({ jobId: i, status: ['active', 'ready', 'delivered'][i % 3], runs: 3 }));
  const base = holder({ assets: [group(TYPE.trit, 100)], wallet: 1_000, orders: [buy(10)], contracts: [] });
  assert.deepEqual(computeWorth({ ...base, jobs }, prices()), computeWorth(base, prices()));
});

test('W6 buy escrow: only open buy orders count, NULL escrow is 0, gone orders add 0', () => {
  customs.clear();
  const r = computeWorth(holder({ orders: [buy(50_000), buy(9_999, { state: 'gone' }), buy(null)] }), prices());
  // 50 000 + 0 (gone) + 0 (NULL) = 50 000. Buy orders are not Items rows.
  assert.equal(r.lines.escrow, 50_000);
  assert.equal(countsFor(r.counts).items, 0);
});

test('W6 R2: the wallet and the escrow are separate lines and the total adds both (the wallet is already after escrow)', () => {
  customs.clear();
  // Wallet 1 000 000 + escrow 50 000 = 1 050 000.
  const r = computeWorth(holder({ wallet: 1_000_000, orders: [buy(50_000)] }), prices());
  assert.equal(r.total, 1_050_000);
});

test('W7 a sell order of an unpriced type adds 0 ISK but counts as an item without a price', () => {
  customs.clear();
  // Trit 100 x 5 = 500 (1 row). Sell order of 3 M (no price): value none, items 2, priced 1, missing 1.
  const r = computeWorth(holder({ assets: [group(TYPE.trit, 100)], orders: [sell(TYPE.m, 3, T0 - H)] }), prices());
  assert.equal(r.lines.sellOrders, 0);
  assert.equal(r.lines.items, 500);
  assert.deepEqual(countsFor(r.counts), { items: 2, priced: 1, missing: 1, stale: 0, pending: 0, copies: 0 });
  assert.equal(coverageLine(countsFor(r.counts)), 'Pricing done: 50 % of items have a price · 1 without a price');
});

test('W7 a sell order follows the book state: stale and pending rows are counted like Items rows', () => {
  customs.clear();
  // Book 7 h old: 4 x 100 = 400, one stale row.
  const stale = computeWorth(holder({ orders: [sell(TYPE.modX, 4, T0 - H)] }), prices({ book: { fetchedAt: T0 + 30 * MIN - 7 * H } }));
  assert.equal(stale.lines.sellOrders, 400);
  assert.deepEqual(countsFor(stale.counts), { items: 1, priced: 1, missing: 0, stale: 1, pending: 0, copies: 0 });
  const pending = computeWorth(holder({ orders: [sell(TYPE.modX, 4, T0 - H)] }), prices({ book: null }));
  assert.equal(pending.lines.sellOrders, null);
  assert.deepEqual(countsFor(pending.counts), { items: 1, priced: 0, missing: 0, stale: 0, pending: 1, copies: 0 });
});

test('W8 blueprint copies are 0 ISK and counted until a custom copy price is set', () => {
  customs.clear();
  const h = holder({ assets: [group(TYPE.bpc, 2, 2, true)] });
  // Two copy rows, quantity 1 each (sum 2): 0 ISK, priced (estimated), copies 2.
  const before = computeWorth(h, prices());
  assert.equal(before.lines.items, 0);
  assert.deepEqual(countsFor(before.counts), { items: 2, priced: 2, missing: 0, stale: 0, pending: 0, copies: 2 });
  // Custom copy price 1 000: 2 x 1 000 = 2 000; copies 0.
  customs.set(`${TYPE.bpc}:copy`, 1_000);
  const after = computeWorth(h, prices());
  assert.equal(after.lines.items, 2_000);
  assert.deepEqual(countsFor(after.counts), { items: 2, priced: 2, missing: 0, stale: 0, pending: 0, copies: 0 });
  customs.clear();
});

test('W9 a stack without a price is left out of the total and shows in the coverage line', () => {
  customs.clear();
  // Trit 100 x 5 = 500; M 7 x NaN -> none. Items 500, 2 rows, 1 priced, 1 missing.
  const r = computeWorth(holder({ assets: [group(TYPE.trit, 100), group(TYPE.m, 7)] }), prices());
  assert.equal(r.lines.items, 500);
  assert.ok(!Number.isNaN(r.total));
  assert.equal(r.total, 500);
  assert.deepEqual(countsFor(r.counts), { items: 2, priced: 1, missing: 1, stale: 0, pending: 0, copies: 0 });
  assert.equal(coverageLine(countsFor(r.counts)), 'Pricing done: 50 % of items have a price · 1 without a price');
});

test('W10 R6: a fill between an orders read and a wallet read counts twice until the next orders read (documented bound)', () => {
  customs.clear();
  // Before: wallet 1 000 000, sell order of 10 X (10 x 100 = 1 000). True worth 1 001 000.
  const order = sell(TYPE.modX, 10, T0 - H);
  const before = computeWorth(holder({ wallet: 1_000_000, orders: [order] }), prices());
  assert.equal(before.total, 1_001_000);
  // The order fills: the wallet read sees +1 000 (1 001 000) while the orders cache (20 min) still lists the order.
  // Total = 1 001 000 + 1 000 = 1 002 000: the double count is exactly the order's value (bound, not a guard).
  const skew = computeWorth(holder({ wallet: 1_001_000, orders: [order] }), prices());
  assert.equal(skew.total, 1_002_000);
  assert.equal(skew.total! - 1_001_000, before.lines.sellOrders);
  // Next orders read: the order is gone; the double count disappears: 1 001 000.
  const next = computeWorth(holder({ wallet: 1_001_000, orders: [{ ...order, state: 'gone' }] }), prices());
  assert.equal(next.total, 1_001_000);
});

test('combine: lines are summed, null only when every holder is null, counts add, toggles apply to the total', () => {
  customs.clear();
  // A: items 500 + wallet 100 ; B: wallet 50 only. Items 500 (B null), wallet 150, total 650; items off: 150.
  const a = computeWorth(holder({ holderId: A, assets: [group(TYPE.trit, 100)], wallet: 100 }), prices());
  const b = computeWorth(holder({ holderId: B, wallet: 50 }), prices());
  const all = combineWorth([a, b]);
  assert.deepEqual(all.lines, { items: 500, wallet: 150, sellOrders: null, escrow: null, contracts: null });
  assert.equal(all.total, 650);
  assert.equal(countsFor(all.counts).items, 1);
  assert.equal(combineWorth([a, b], { items: false }).total, 150);
  assert.equal(combineWorth([]).total, null);
});

test('U10 pending: a pending-only line is null and the total uses the other lines; a custom plus pending line is a number (Partial)', () => {
  customs.clear();
  // No book, wallet 100: items pending-only -> null; total = 100.
  const r = computeWorth(holder({ assets: [group(TYPE.trit, 10)], wallet: 100 }), prices({ book: null }));
  assert.equal(r.lines.items, null);
  assert.equal(r.total, 100);
  // A custom price on one of two rows: priced 1 + pending 1 -> a number (the custom one), coverage Partial.
  customs.set(`${TYPE.modX}:item`, 7);
  const mixed = computeWorth(holder({ assets: [group(TYPE.trit, 10), group(TYPE.modX, 3)] }), prices({ book: null }));
  assert.equal(mixed.lines.items, 21);
  assert.equal(coverageLine(countsFor(mixed.counts)), 'Partial: prices are still loading');
  // A missing-only line stays 0 (it adds 0 ISK).
  customs.clear();
  assert.equal(computeWorth(holder({ assets: [group(TYPE.m, 7)] }), prices()).lines.items, 0);
});

test('U10 custom item price: priced (not pending) even with no price book; a sell order at a custom price is valued and counted priced', () => {
  customs.clear();
  customs.set(`${TYPE.m}:item`, 50);
  // Type M has no ESI price: custom 50 x 7 = 350, priced, with the book present and with none.
  for (const book of [prices().book, null]) {
    const r = computeWorth(holder({ assets: [group(TYPE.m, 7)] }), prices({ book }));
    assert.equal(r.lines.items, 350);
    assert.deepEqual(countsFor(r.counts), { items: 1, priced: 1, missing: 0, stale: 0, pending: 0, copies: 0 });
  }
  const o = computeWorth(holder({ orders: [sell(TYPE.m, 3, T0 - H)] }), prices({ book: null }));
  assert.equal(o.lines.sellOrders, 150);
  assert.deepEqual(o.counts.sellOrders, { items: 1, priced: 1, missing: 0, stale: 0, pending: 0, copies: 0 });
  customs.clear();
});

test('U10 dataAsOf null: no sell order and no contract is counted; escrow, wallet and items still are', () => {
  customs.clear();
  const r = computeWorth(holder({
    dataAsOf: null, assets: [group(TYPE.trit, 100)], wallet: 10, orders: [sell(TYPE.modX, 10, T0 - H), buy(40)], contracts: [contract(600, { price: 999 })],
  }), prices());
  assert.deepEqual(r.lines, { items: 500, wallet: 10, sellOrders: null, escrow: 40, contracts: 0 });
  assert.deepEqual(r.contractIds, []);
  assert.deepEqual(r.counts.sellOrders, { items: 0, priced: 0, missing: 0, stale: 0, pending: 0, copies: 0 });
  assert.equal(r.total, 550);
});

test('priceOf: the shared unit price with the context filled in', () => {
  customs.clear();
  const p = prices();
  const v = (typeId: number, isCopy: boolean, q: number) => { const u = priceOf(p, typeId, isCopy, q); return [u.state, u.value] as const; };
  assert.deepEqual(v(TYPE.trit, false, 100), ['fresh', 500]);
  assert.deepEqual(v(TYPE.j, false, 10), ['estimated', 400]);
  assert.deepEqual(v(TYPE.bpc, true, 2), ['estimated', 0]);
  assert.equal(priceOf(p, TYPE.m, false, 1).state, 'missing');
  assert.equal(priceOf(prices({ book: null }), TYPE.trit, false, 1).state, 'pending');
  assert.equal(priceOf(prices({ book: { fetchedAt: NOW - 7 * H } }), TYPE.trit, false, 1).state, 'stale');
  customs.set(`${TYPE.trit}:item`, 9);
  assert.deepEqual(v(TYPE.trit, false, 100), ['custom', 900]);
  customs.clear();
});

test('coverage follows the line toggles: sell-order rows count only while the Sell orders line is on', () => {
  customs.clear();
  // Case: Trit 100 x 5 (priced) + a sell order of the unpriced type M (missing).
  const r = computeWorth(holder({ assets: [group(TYPE.trit, 100)], orders: [sell(TYPE.m, 3, T0 - H)] }), prices());
  assert.equal(coverageLine(countsFor(r.counts)), 'Pricing done: 50 % of items have a price · 1 without a price');
  assert.equal(coverageLine(countsFor(r.counts, { sellOrders: false })), 'Pricing done: 100 % of items have a price');
  assert.equal(coverageLine(countsFor(r.counts, { items: false })), 'Pricing done: 0 % of items have a price · 1 without a price');
  assert.equal(coverageLine(countsFor(r.counts, { items: false, sellOrders: false })), null);
  // combineWorth sums per line, so the toggle still works on the combined result.
  const all = combineWorth([r, r]);
  assert.deepEqual(all.counts.sellOrders, { items: 2, priced: 0, missing: 2, stale: 0, pending: 0, copies: 0 });
  assert.equal(coverageLine(countsFor(all.counts, { sellOrders: false })), 'Pricing done: 100 % of items have a price');
});

// (Auction `buyout > 0 ? buyout : price`, item exchange `price`): a NULL price leaves a contract out only when its value
// depends on the price. An auction with a buyout above 0 is worth its buyout, whatever its price.
test('W3 contracts: a NULL price leaves out an item exchange and an auction without a buyout; an auction with buyout > 0 counts the buyout', () => {
  customs.clear();
  const row = (id: number, o: Record<string, number | string | null>): Record<string, number | string | null> => ({
    contract_id: id, contract_type: 'item_exchange', status: 'outstanding', issuer_id: A, assignee_id: null, acceptor_id: null, for_corporation: 0,
    price: null, buyout: null, issued_at: T0 - H, ...o,
  });
  assert.equal(contractRowOf(row(601, {})), null, 'item exchange, no price');
  assert.equal(contractRowOf(row(602, { contract_type: 'auction' })), null, 'auction, no price, no buyout');
  assert.equal(contractRowOf(row(603, { contract_type: 'auction', buyout: 0 })), null, 'auction, no price, buyout 0');
  const withBuyout = contractRowOf(row(604, { contract_type: 'auction', buyout: 777_000 }));
  assert.ok(withBuyout !== null, 'auction, no price, buyout above 0');
  assert.equal(withBuyout.buyout, 777_000);
  const r = computeWorth(holder({ contracts: [withBuyout, contract(605, { price: 1_000 })] }), prices());
  assert.equal(r.lines.contracts, 778_000);
  assert.deepEqual(r.contractIds, [604, 605]);
});

test('W8 (review) a sell order with no asset snapshot (dataAsOf null) has no value: the line is null, a dash, not 0', () => {
  customs.clear();
  const r = computeWorth(holder({ dataAsOf: null, orders: [sell(TYPE.modX, 10, T0 - H)] }), prices());
  assert.equal(r.lines.sellOrders, null);
});

// ---- a contract counts the value of its included items where they are known ------------------------
test('W11 known items give the sum of the item values (not the asking price); every item row is a counted row', () => {
  customs.clear();
  // 1 000 Trit x 5 = 5 000, 2 Ship S x 1 000 000 = 2 000 000: 2 005 000 whatever the asking price says.
  const c = contract(701, { price: 9_999_999, items: [citem(TYPE.trit, 1000), citem(TYPE.shipS, 2)] });
  const r = computeWorth(holder({ contracts: [c, contract(702, { price: 1_000 })] }), prices());
  assert.equal(r.lines.contracts, 2_006_000, 'items of 701 plus the asking price of 702 (items unknown)');
  assert.deepEqual(r.contractIds, [701, 702]);
  assert.deepEqual(r.counts.contracts, { items: 2, priced: 2, missing: 0, stale: 0, pending: 0, copies: 0 }, 'the asking-price contract counts no row');
  assert.deepEqual(countsFor(r.counts), { items: 2, priced: 2, missing: 0, stale: 0, pending: 0, copies: 0 });
  assert.deepEqual(countsFor(r.counts, { contracts: false }), { items: 0, priced: 0, missing: 0, stale: 0, pending: 0, copies: 0 }, 'coverage follows the Contracts toggle');
});

test('W12 an unpriced item adds 0 ISK and one to missing; the coverage counts it', () => {
  customs.clear();
  const c = contract(703, { price: 5_000_000, items: [citem(TYPE.trit, 100), citem(TYPE.m, 3)] });
  const r = computeWorth(holder({ contracts: [c] }), prices());
  assert.equal(r.lines.contracts, 500, 'the item without a price adds nothing; the asking price is not used for a known list');
  assert.deepEqual(r.counts.contracts, { items: 2, priced: 1, missing: 1, stale: 0, pending: 0, copies: 0 });
  assert.equal(coverageLine(countsFor(r.counts)), 'Pricing done: 50 % of items have a price · 1 without a price');
});

test('W13 a copy item is 0 ISK, estimated and counted as a copy', () => {
  customs.clear();
  const r = computeWorth(holder({ contracts: [contract(704, { price: 8_000, items: [citem(TYPE.bpc, 1, true), citem(TYPE.trit, 10)] })] }), prices());
  assert.equal(r.lines.contracts, 50);
  assert.deepEqual(r.counts.contracts, { items: 2, priced: 2, missing: 0, stale: 0, pending: 0, copies: 1 });
});

test('W14 is_included = 0 rows are not in the list (contractItemsOf drops them); an empty known list is a real 0', () => {
  customs.clear();
  const rows = contractItemsOf([
    { contract_id: 705, type_id: TYPE.trit, quantity: 10, is_copy: 0, is_included: 1 },
    { contract_id: 705, type_id: TYPE.shipS, quantity: 1, is_copy: 0, is_included: 0 },
    { contract_id: 705, type_id: TYPE.bpc, quantity: 1, is_copy: 1, is_included: 1 },
  ]);
  assert.deepEqual(rows.get(705), [citem(TYPE.trit, 10), citem(TYPE.bpc, 1, true)]);
  const r = computeWorth(holder({ contracts: [contract(706, { price: 4_000, items: [] })] }), prices());
  assert.equal(r.lines.contracts, 0, 'a known list without an included item');
  assert.deepEqual(r.contractIds, [706]);
});

test('W15 a for_corporation contract stays out (R4) even with known items; R1 and R3 are unchanged', () => {
  customs.clear();
  const items = [citem(TYPE.trit, 100)];
  const r = computeWorth(holder({ holderId: A, contracts: [
    contract(707, { forCorporation: true, items }), contract(708, { issuerId: THIRD, items }), contract(709, { issuedAt: T0 + 5 * MIN, items }),
    contract(710, { status: 'finished', items }), contract(711, { contractType: 'courier', items }),
  ] }), prices());
  assert.equal(r.lines.contracts, 0);
  assert.deepEqual(r.contractIds, []);
  assert.deepEqual(r.counts.contracts, { items: 0, priced: 0, missing: 0, stale: 0, pending: 0, copies: 0 });
});

test('RF3b items null (none, error, gone) give the asking price, never 0 ISK; a NULL price is kept only when the items are known', () => {
  customs.clear();
  for (const state of ['none', 'error', 'gone', 'ok-but-not-passed']) {
    const row = { contract_id: 720, contract_type: 'item_exchange', status: 'outstanding', issuer_id: A, assignee_id: null, acceptor_id: null, for_corporation: 0,
      price: 3_000_000, buyout: null, issued_at: T0 - H, items_state: state === 'ok-but-not-passed' ? 'ok' : state };
    const c = contractRowOf(row);
    assert.ok(c !== null && c.items === null, `${state}: items not known`);
    const r = computeWorth(holder({ contracts: [c] }), prices());
    assert.equal(r.lines.contracts, 3_000_000, `${state}: the asking price`);
    assert.deepEqual(r.counts.contracts, { items: 0, priced: 0, missing: 0, stale: 0, pending: 0, copies: 0 });
  }
  // auction with a buyout: still the buyout while the items are unknown
  const auc = contractRowOf({ contract_id: 721, contract_type: 'auction', status: 'outstanding', issuer_id: A, assignee_id: null, acceptor_id: null, for_corporation: 0,
    price: 100, buyout: 900, issued_at: T0 - H, items_state: 'error' })!;
  assert.equal(computeWorth(holder({ contracts: [auc] }), prices()).lines.contracts, 900);
  // NULL price + unknown items: left out (no value); NULL price + known items: kept and valued by its items
  const base = { contract_id: 722, contract_type: 'item_exchange', status: 'outstanding', issuer_id: A, assignee_id: null, acceptor_id: null, for_corporation: 0,
    price: null, buyout: null, issued_at: T0 - H };
  assert.equal(contractRowOf({ ...base, items_state: 'none' }), null);
  const known = contractRowOf({ ...base, items_state: 'ok' }, new Map([[722, [citem(TYPE.trit, 10)]]]))!;
  assert.deepEqual(known.items, [citem(TYPE.trit, 10)]);
  assert.equal(computeWorth(holder({ contracts: [known] }), prices()).lines.contracts, 50);
  // state ok with a contract the map does not list: an empty known list
  assert.deepEqual(contractRowOf({ ...base, price: 5, items_state: 'ok' }, new Map())!.items, []);
});

test('W11 no price book: item values are pending, so a contract line of pending items only has no value; combine adds the contract counts', () => {
  customs.clear();
  const c = contract(730, { price: 1_000, items: [citem(TYPE.trit, 10)] });
  const pending = computeWorth(holder({ contracts: [c] }), prices({ book: null }));
  assert.equal(pending.lines.contracts, null);
  assert.deepEqual(pending.counts.contracts, { items: 1, priced: 0, missing: 0, stale: 0, pending: 1, copies: 0 });
  const a = computeWorth(holder({ contracts: [contract(731, { items: [citem(TYPE.trit, 10), citem(TYPE.m, 1)] })] }), prices());
  const both = combineWorth([a, a]);
  assert.equal(both.lines.contracts, 100);
  assert.deepEqual(both.counts.contracts, { items: 4, priced: 2, missing: 2, stale: 0, pending: 0, copies: 0 });
});
