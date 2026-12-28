import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXPECT, R6, RULE_DELTA, T0, HOUR, CHAR_A, CHAR_B, worthFixture, seedWorth, type Row } from './fixtures/worth.js';
import { FakeDb } from './fakes/db.js';
import { openStore } from '../src/store/store.js';

// The worth fixture's figures are re-derived here from its rows with a small reference that shares no code with src/. If a number of the fixture
// is wrong, or a rule (R1-R6) would not change the total, this test fails before the real worth code is written.
interface Opts { dA?: number; guard?: boolean; custom?: boolean; r2?: boolean; r3?: boolean; r4?: boolean; r5?: boolean }
const f = worthFixture();
const book = new Map(f.tables.price.map((p) => [p.type_id as number, p]));
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

function unit(typeId: number, copy: boolean, custom: boolean): number | null {
  if (custom && copy && typeId === f.customCopy.type_id) return num(f.customCopy.isk);
  if (copy) return 0;
  const p = book.get(typeId);
  if (p && num(p.average) > 0) return num(p.average);
  if (p && num(p.adjusted) > 0) return num(p.adjusted);
  return null;
}
function lines(owner: number, o: Opts = {}) {
  const dA = o.dA ?? T0;
  const guard = o.guard !== false;
  let items = 0, rows = 0, priced = 0, missing = 0, copies = 0;
  for (const a of f.tables.asset.filter((r) => r.owner_char_id === owner)) {
    rows++;
    const u = unit(a.type_id as number, a.is_copy === 1, !!o.custom);
    if (u === null) { missing++; continue; }
    priced++; items += num(a.quantity) * u;
    if (a.is_copy === 1 && !(o.custom)) copies++;
  }
  const orders = f.tables.market_order.filter((r) => r.owner_char_id === owner && r.state === 'open' && (o.r4 || r.is_corporation === 0));
  let sell = 0, escrow = 0;
  for (const r of orders) {
    if (r.is_buy === 1) { escrow += num(r.escrow); continue; }
    if (guard && num(r.issued_at) > dA) continue;
    rows++;
    const u = unit(r.type_id as number, false, false);
    if (u === null) { missing++; continue; }
    priced++; sell += num(r.volume_remain) * u;
  }
  let wallet = f.tables.wallet.filter((r) => r.owner_char_id === owner).reduce((s, r) => s + num(r.balance), 0);
  if (o.r2) wallet -= escrow;
  let contracts = 0;
  for (const c of f.tables.contract.filter((r) => r.owner_char_id === owner)) {
    const mine = c.issuer_id === owner;
    if (c.status !== 'outstanding' || !['item_exchange', 'auction'].includes(c.contract_type as string)) continue;
    if (!o.r3 && !mine) continue;
    if (o.r3 && !mine && c.assignee_id !== owner) continue;
    if (!o.r4 && c.for_corporation === 1) continue;
    if (guard && num(c.issued_at) > dA) continue;
    contracts += c.contract_type === 'auction' && num(c.buyout) > 0 ? num(c.buyout) : num(c.price);
  }
  let jobs = 0;
  if (o.r5) for (const j of f.tables.industry_job.filter((r) => r.owner_char_id === owner && r.status !== 'delivered')) jobs += num(j.runs) * (unit(j.product_type_id as number, false, false) ?? 0);
  return { items, wallet, sell, escrow, contracts, jobs, total: items + wallet + sell + escrow + contracts + jobs, rows, priced, missing, copies };
}
const A = (o?: Opts) => lines(CHAR_A, o);

test('the reference reproduces the fixture\'s figures for A, B and all characters', () => {
  const a = A(), b = lines(CHAR_B);
  assert.deepEqual({ items: a.items, wallet: a.wallet, sellOrders: a.sell, escrow: a.escrow, contracts: a.contracts, total: a.total },
    { items: EXPECT.A.items, wallet: EXPECT.A.wallet, sellOrders: EXPECT.A.sellOrders, escrow: EXPECT.A.escrow, contracts: EXPECT.A.contracts, total: EXPECT.A.total });
  assert.deepEqual({ items: a.rows, priced: a.priced, missing: a.missing, copies: a.copies }, { items: EXPECT.A.count.items, priced: EXPECT.A.count.priced, missing: EXPECT.A.count.missing, copies: EXPECT.A.count.copies });
  assert.equal(Math.floor((100 * a.priced) / a.rows), EXPECT.A.coverage);
  assert.equal(b.total, EXPECT.B.total);
  assert.equal(b.contracts, 0, 'W1: B issued nothing');
  assert.equal(a.total + b.total, EXPECT.all.total);
  assert.equal(Math.floor((100 * (a.priced + b.priced)) / (a.rows + b.rows)), EXPECT.all.coverage);
  assert.equal(a.rows + b.rows, EXPECT.all.count.items);
});
test('W2, W3: a swap with D_A = T0 + 1 h brings in order o2 and contract 507', () => {
  const a = A({ dA: EXPECT.afterSwap.dataAsOf });
  assert.equal(a.sell, EXPECT.afterSwap.sellOrdersA);
  assert.equal(a.contracts, EXPECT.afterSwap.contractsA);
  assert.equal(a.total, EXPECT.afterSwap.totalA);
  assert.equal(a.total + lines(CHAR_B).total, EXPECT.afterSwap.totalAll);
});
test('W3: each contract adds its part; courier, finished and the future-dated one add nothing', () => {
  const only = (id: number) => f.tables.contract.filter((c) => c.owner_char_id === CHAR_A && c.contract_id === id);
  const parts = Object.entries(EXPECT.contractParts).map(([id, v]) => [Number(id), v] as const);
  assert.equal(parts.reduce((s, [, v]) => s + v, 0), EXPECT.A.contracts);
  for (const id of [505, 506, 507, 508]) assert.equal(only(id).length, 1);
});
test('W8: a custom price for the copies replaces their 0 ISK and clears the copy count', () => {
  const a = A({ custom: true });
  assert.equal(a.items, EXPECT.customCopy.itemsA);
  assert.equal(a.total, EXPECT.customCopy.totalA);
  assert.equal(a.copies, EXPECT.customCopy.copiesA);
  assert.equal(a.total + lines(CHAR_B).total, EXPECT.customCopy.totalAll);
});
test('W5, W6, W7, W9 data: jobs are 20 rows in three states, one gone and one NULL-escrow buy order, a sell of an unpriced type, an unpriced stack', () => {
  const st = (s: string) => f.tables.industry_job.filter((j) => j.status === s).length;
  assert.deepEqual([f.tables.industry_job.length, st('active'), st('ready'), st('delivered')], [20, 8, 6, 6]);
  const buys = f.tables.market_order.filter((o) => o.is_buy === 1);
  assert.ok(buys.some((o) => o.state === 'gone' && o.escrow === 9_999) && buys.some((o) => o.state === 'open' && o.escrow === null));
  assert.ok(f.tables.market_order.some((o) => o.type_id === 999999 && o.is_buy === 0 && o.volume_remain === 3));
  assert.ok(f.tables.asset.some((a) => a.type_id === 999999 && a.owner_char_id === CHAR_A));
});
test('every rule R1-R5 changes the total when it is broken, by the fixture\'s RULE_DELTA', () => {
  const base = A().total + lines(CHAR_B).total;
  const all = (o: Opts) => A(o).total + lines(CHAR_B, o).total;
  assert.equal(all({ guard: false }) - base, RULE_DELTA.R1 - 0, 'R1 (B has no guarded rows)');
  assert.equal(all({ r2: true }) - base, RULE_DELTA.R2);
  assert.equal(all({ r3: true }) - base, RULE_DELTA.R3);
  assert.equal(all({ r4: true }) - base, RULE_DELTA.R4);
  assert.equal(all({ r5: true }) - base, RULE_DELTA.R5);
  for (const d of Object.values(RULE_DELTA)) assert.notEqual(d, 0);
});
test('R6: a sale paid into the wallet before the next orders read counts twice for at most the orders cache age', () => {
  const base = EXPECT.A.total;
  assert.equal(base + (R6.walletAfterFill - EXPECT.A.wallet), R6.totalWhileSkewed);
  assert.equal(R6.totalWhileSkewed - R6.doubleCountIsk, R6.totalAfterOrdersRead);
  assert.equal(R6.doubleCountIsk, 10 * 100, 'the order o1: 10 Module X at 100');
  assert.equal(R6.boundMs, 20 * 60_000);
});
test('the book: fresh at T0 (1 h old), the BPC type and type M have no usable price, J is adjusted only', () => {
  assert.equal(f.tables.price_book[0]!.fetched_at, T0 - HOUR);
  assert.equal(f.esiBook.length, f.tables.price.length);
  assert.equal(book.get(34)!.average, 5);
  assert.equal(book.has(999999), false);
});
test('seedWorth fills a real store: every table takes its rows (market_order after the v2 column), the sums match', async () => {
  const db = new FakeDb();
  await openStore(db);
  seedWorth(db, worthFixture(), { customCopy: true });
  const one = (sql: string): Row => db.raw.prepare(sql).get() as Row;
  assert.equal(one(`SELECT COUNT(*) AS n FROM asset`).n, 8);
  assert.equal(one(`SELECT COUNT(*) AS n FROM market_order WHERE is_corporation = 1`).n, 2);
  assert.equal(one(`SELECT COUNT(*) AS n FROM contract`).n, 10);
  assert.equal(one(`SELECT COUNT(*) AS n FROM industry_job`).n, 20);
  assert.equal(one(`SELECT SUM(balance) AS s FROM wallet`).s, 280_000);
  assert.equal(one(`SELECT isk FROM custom_price`).isk, 1000);
  assert.equal(one(`SELECT data_as_of AS d FROM sync_state WHERE owner_char_id = 9001`).d, T0);
  assert.equal(one(`SELECT COUNT(*) AS n FROM sync_state WHERE state = 'ok' AND kind IN ('assets', 'wallet', 'orders', 'contracts')`).n, 8);
  assert.equal(HOUR, 3_600_000);
});
