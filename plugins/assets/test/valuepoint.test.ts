// Value points. A point is the worth of one holder with all five lines on, as logic/worth.ts
// computes it, stored in one write `value.point`: after a swap, after an unchanged run, and for every holder with a snapshot when the first
// price book arrives. No point while there is no price book. The Items rows and the sell-order rows are counted
// apart (`items`/`priced` and `sell_items`/`sell_priced`); a business line is null while its kind has no successful sync, stored as 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, type Store } from '../src/store/store.js';
import { runPrices } from '../src/sync/prices-run.js';
import { takeValuePoint, takeValuePointsForAll } from '../src/sync/valuepoint.js';
import { NULL_LINE_BIT } from '../src/store/queries-worth.js';
import { computeWorth, type AssetGroup, type ContractRow, type HolderData, type OrderRow, type PriceCtx } from '../src/logic/worth.js';
import { fakeHost } from './fakes/host.js';
import { FakeDb } from './fakes/db.js';
import { runAssetsOnce, runRig, valuePoints as points } from './helpers/value-rig.js';
import { CHAR_A, CHAR_B, EXPECT, JITA, T0, TYPE, worthFixture, seedWorth, type Row } from './fixtures/worth.js';

type Point = Record<string, number | string | null>;
async function worthStore(o: { business?: boolean; customCopy?: boolean } = {}): Promise<{ db: FakeDb; store: Store }> {
  const db = new FakeDb({ now: () => T0 });
  const store = await openStore(db);
  seedWorth(db, worthFixture(), { customCopy: o.customCopy });
  if (o.business === false) db.raw.prepare("DELETE FROM sync_state WHERE kind IN ('wallet', 'orders', 'contracts')").run();
  return { db, store };
}

/** The holder's inputs straight from the fixture's rows (independent of the SQL in queries-worth.ts), for computeWorth. */
function holderFromFixture(holder: number, customCopy = false): { h: HolderData; p: PriceCtx } {
  const f = worthFixture();
  const t = f.tables;
  const groups = new Map<string, AssetGroup>();
  for (const a of t.asset.filter((r) => r.holder_id === holder)) {
    const k = `${a.type_id}/${a.is_copy}`;
    const g = groups.get(k) ?? { typeId: Number(a.type_id), isCopy: a.is_copy === 1, quantity: 0, rows: 0 };
    g.quantity += Number(a.quantity); g.rows += 1;
    groups.set(k, g);
  }
  const orders: OrderRow[] = t.market_order.filter((r) => r.holder_id === holder).map((r: Row) => ({
    typeId: Number(r.type_id), isBuy: r.is_buy === 1, volumeRemain: Number(r.volume_remain), escrow: r.escrow === null ? null : Number(r.escrow),
    issuedAt: Number(r.issued_at), state: r.state as OrderRow['state'], isCorporation: r.is_corporation === 1,
  }));
  const contracts: ContractRow[] = t.contract.filter((r) => r.holder_id === holder).map((r: Row) => ({
    contractId: Number(r.contract_id), contractType: String(r.contract_type), status: String(r.status), issuerId: Number(r.issuer_id),
    assigneeId: r.assignee_id === null ? null : Number(r.assignee_id), acceptorId: r.acceptor_id === null ? null : Number(r.acceptor_id),
    forCorporation: r.for_corporation === 1, price: Number(r.price ?? 0), buyout: r.buyout === null ? null : Number(r.buyout), issuedAt: Number(r.issued_at), expiresAt: r.expires_at == null ? null : Number(r.expires_at), items: null,
  }));
  const wallet = t.wallet.filter((r) => r.holder_id === holder).reduce((s, r) => s + Number(r.balance), 0);
  const prices = new Map(t.price.map((r) => [Number(r.type_id), { average: r.average === null ? null : Number(r.average), adjusted: r.adjusted === null ? null : Number(r.adjusted) }]));
  const book = Number(t.price_book[0]!.fetched_at);
  const custom = (typeId: number, variant: 'item' | 'copy'): number | undefined =>
    customCopy && typeId === f.customCopy.type_id && variant === f.customCopy.variant ? Number(f.customCopy.isk) : undefined;
  return {
    h: { holderId: holder, dataAsOf: T0, assets: [...groups.values()], wallet, orders, contracts },
    p: { book: { fetchedAt: book }, prices, custom, now: T0, staleHours: 6 },
  };
}

/** What the point must hold for computeWorth's answer: every line (null stored as 0) and the two count sets. */
function pointOfWorth(holder: number, customCopy = false): Point {
  const { h, p } = holderFromFixture(holder, customCopy);
  const all = computeWorth(h, p);
  const { items, sellOrders: sells } = all.counts;
  return {
    items_isk: all.lines.items ?? 0, wallet_isk: all.lines.wallet ?? 0, sell_orders_isk: all.lines.sellOrders ?? 0, escrow_isk: all.lines.escrow ?? 0,
    contracts_isk: all.lines.contracts ?? 0, items: items.items, priced: items.priced, sell_items: sells.items, sell_priced: sells.priced,
  };
}
const LINE_COLS = ['items_isk', 'wallet_isk', 'sell_orders_isk', 'escrow_isk', 'contracts_isk', 'items', 'priced', 'sell_items', 'sell_priced'] as const;
const linesOf = (pt: Point): Point => Object.fromEntries(LINE_COLS.map((k) => [k, pt[k] ?? null]));

test('a point equals logic/worth on fixtures/worth.ts (A and B, all five lines, the two count sets) and matches EXPECT', async () => {
  const { db, store } = await worthStore();
  assert.equal(await takeValuePoint(store, CHAR_A, CHAR_A, T0), 'written');
  assert.equal(await takeValuePoint(store, CHAR_B, CHAR_B, T0), 'written');
  const [a, b] = points(db);
  assert.deepEqual(linesOf(a!), pointOfWorth(CHAR_A));
  assert.deepEqual(linesOf(b!), pointOfWorth(CHAR_B));
  // the fixed figures of the fixture
  for (const [pt, e] of [[a!, EXPECT.A], [b!, EXPECT.B]] as const) {
    assert.deepEqual([pt.items_isk, pt.wallet_isk, pt.sell_orders_isk, pt.escrow_isk, pt.contracts_isk], [e.items, e.wallet, e.sellOrders, e.escrow, e.contracts]);
    const sum = Number(pt.items_isk) + Number(pt.wallet_isk) + Number(pt.sell_orders_isk) + Number(pt.escrow_isk) + Number(pt.contracts_isk);
    assert.equal(sum, e.total);
    assert.equal(Number(pt.items) + Number(pt.sell_items), e.count.items);
    assert.equal(Number(pt.priced) + Number(pt.sell_priced), e.count.priced);
  }
  assert.deepEqual([a!.items, a!.priced, a!.sell_items, a!.sell_priced], [7, 6, 2, 1], 'A: 7 Items rows (type M missing), 2 counted sell orders (o8 missing)');
  assert.deepEqual([a!.null_lines, b!.null_lines], [0, 0], 'every line has data: no null-line bit');
  assert.deepEqual([a!.owner_char_id, a!.holder_kind, a!.holder_id, a!.taken_at, a!.tier, a!.price_as_of], [CHAR_A, 'char', CHAR_A, T0, 'hour', worthFixture().tables.price_book[0]!.fetched_at]);
  const vp = db.writes.filter((w) => w.name === 'value.point');
  assert.equal(vp.length, 2, 'one write per point');
  assert.equal(vp[0]!.sql.length, 1, 'one statement: no partial point');
});

test('a custom copy price is used (W8): Items A gains 2 x 1 000, as in logic/worth', async () => {
  const { db, store } = await worthStore({ customCopy: true });
  await takeValuePoint(store, CHAR_A, CHAR_A, T0);
  const a = points(db)[0]!;
  assert.deepEqual(linesOf(a), pointOfWorth(CHAR_A, true));
  assert.equal(a.items_isk, EXPECT.customCopy.itemsA);
});

test('a business kind with no successful sync is a null line, stored as 0 with its null_lines bit; the Items line and its counts stand', async () => {
  const { db, store } = await worthStore({ business: false });
  db.raw.prepare(`INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, fails) VALUES (?, 'wallet', ?, 'ok', 0, ?, 0)`).run(CHAR_A, CHAR_A, T0);
  db.raw.prepare(`INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, fails) VALUES (?, 'orders', ?, 'error', 0, NULL, 1)`).run(CHAR_A, CHAR_A);
  await takeValuePoint(store, CHAR_A, CHAR_A, T0);
  const a = points(db)[0]!;
  assert.deepEqual([a.items_isk, a.wallet_isk, a.sell_orders_isk, a.escrow_isk, a.contracts_isk], [EXPECT.A.items, EXPECT.A.wallet, 0, 0, 0]);
  assert.deepEqual([a.items, a.priced, a.sell_items, a.sell_priced], [7, 6, 0, 0], 'orders never synced: no sell-order rows counted');
  // bits: items 1, wallet 2, sellOrders 4, escrow 8, contracts 16 (schema.ts v3)
  assert.equal(a.null_lines, NULL_LINE_BIT.sellOrders | NULL_LINE_BIT.escrow | NULL_LINE_BIT.contracts);
  assert.equal(a.null_lines, 4 + 8 + 16);
  // the wallet rows are still there; without the wallet's sync row the line is null again, stored as 0 and flagged
  db.raw.prepare("DELETE FROM sync_state WHERE kind = 'wallet'").run();
  await takeValuePoint(store, CHAR_A, CHAR_A, T0 + 1);
  assert.deepEqual([points(db)[1]!.wallet_isk, points(db)[1]!.null_lines], [0, 2 + 4 + 8 + 16]);
});

test('the SQL neither merges a copy into its type nor places a row without an issue time against D_h (R1)', async () => {
  const { db, store } = await worthStore();
  // a copy of a priced type: its own group (copy = 0 ISK, estimated), never priced as the original
  db.raw.prepare(`INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag, is_singleton,
    is_copy, parent_item_id, root_id, root_type, depth) VALUES (?, 'char', ?, 99, ?, 1, ?, 'station', 'Hangar', 1, 1, NULL, ?, 'station', 0)`).run(CHAR_A, CHAR_A, TYPE.tritanium, JITA, JITA);
  // an open personal sell order and an outstanding item exchange with no issue time: left out, not counted
  db.raw.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, price, is_buy, volume_remain, volume_total, issued_at, state,
    first_seen_at, last_seen_at, is_corporation) VALUES (?, ?, 99, ?, ?, 6, 0, 10, 10, NULL, 'open', ?, ?, 0)`).run(CHAR_A, CHAR_A, TYPE.tritanium, JITA, T0, T0);
  db.raw.prepare(`INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, for_corporation, issued_at, price)
    VALUES (?, ?, 599, 'item_exchange', 'outstanding', ?, 0, NULL, 12345)`).run(CHAR_A, CHAR_A, CHAR_A);
  await takeValuePoint(store, CHAR_A, CHAR_A, T0);
  const a = points(db)[0]!;
  assert.deepEqual([a.items_isk, a.sell_orders_isk, a.contracts_isk], [EXPECT.A.items, EXPECT.A.sellOrders, EXPECT.A.contracts]);
  assert.deepEqual([a.items, a.priced, a.sell_items, a.sell_priced], [8, 7, 2, 1], 'the copy is one more priced Items row; the order is not counted');
});

test('a contract without a price is left out of the contracts line when its value is the price; an auction with a buyout counts the buyout (review F)', async () => {
  const { db, store } = await worthStore();
  const ins = db.raw.prepare(`INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, for_corporation, issued_at, price, buyout)
    VALUES (?, ?, ?, ?, 'outstanding', ?, 0, ?, NULL, ?)`);
  ins.run(CHAR_A, CHAR_A, 596, 'item_exchange', CHAR_A, T0 - 1000, null);
  ins.run(CHAR_A, CHAR_A, 597, 'auction', CHAR_A, T0 - 1000, 0);
  await takeValuePoint(store, CHAR_A, CHAR_A, T0);
  assert.equal(points(db)[0]!.contracts_isk, EXPECT.A.contracts, 'no price, value by price: left out, not 0');
  ins.run(CHAR_A, CHAR_A, 598, 'auction', CHAR_A, T0 - 1000, 777);
  await takeValuePoint(store, CHAR_A, CHAR_A, T0 + 1);
  const a = points(db).find((p) => p.taken_at === T0 + 1)!;
  assert.equal(a.contracts_isk, EXPECT.A.contracts + 777, 'an auction with buyout > 0 is worth its buyout, its price unread');
  assert.equal(a.null_lines, 0);
});

test('no point without a price book; none for a holder without an asset snapshot', async () => {
  const { db, store } = await worthStore();
  db.raw.prepare('UPDATE price_book SET fetched_at = NULL WHERE id = 1').run();
  assert.equal(await takeValuePoint(store, CHAR_A, CHAR_A, T0), 'no_book');
  assert.equal(await takeValuePointsForAll(store, T0), 0);
  db.raw.prepare(`UPDATE price_book SET fetched_at = ${T0 - 1000} WHERE id = 1`).run();
  db.raw.prepare("UPDATE sync_state SET last_ok_at = NULL WHERE kind = 'assets' AND owner_char_id = ?").run(CHAR_B);
  assert.equal(await takeValuePoint(store, CHAR_B, CHAR_B, T0), 'no_snapshot');
  assert.deepEqual(points(db), []);
  assert.equal(db.writes.filter((w) => w.name === 'value.point').length, 0);
});

test('the first price book writes one point per holder with a snapshot, one write each; a later book writes none', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: CHAR_A, name: 'A' }, { id: CHAR_B, name: 'B' }], esi: { latencyMs: 0 } });
  const store = await openStore(h.db);
  const f = worthFixture();
  f.tables.price_book = [];
  f.tables.price = [];
  seedWorth(h.db, f);
  h.db.raw.prepare("INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, fails) VALUES (4242, 'assets', 4242, 'never', 0, NULL, 0)").run();
  h.esi.prices(f.esiBook);
  const deps = (now: number) => ({ esi: h.esi, store, characterId: CHAR_A, now, fails: 0, nextDueOk: () => now + 3_600_000, nextDueFail: () => now + 60_000 });
  assert.equal((await runPrices(deps(T0))).kind, 'replaced');
  const got = points(h.db);
  assert.deepEqual(got.map((p) => [p.owner_char_id, p.holder_id, p.taken_at, p.price_as_of]), [[CHAR_A, CHAR_A, T0, T0], [CHAR_B, CHAR_B, T0, T0]], 'not the holder that never synced');
  assert.equal(got[0]!.items_isk, EXPECT.A.items);
  assert.equal(h.db.writes.filter((w) => w.name === 'value.point').length, 2);
  // a second book (the cache expired, a new answer) is not the first: no point
  h.esi.prices(f.esiBook.map((e) => (e.average_price === undefined ? { ...e } : { ...e, average_price: e.average_price + 1 })));
  await h.clock.advance(2 * 3_600_000);
  assert.equal((await runPrices(deps(T0 + 2 * 3_600_000))).kind, 'replaced');
  assert.equal(points(h.db).length, 2);
});

// ---- through the assets runner: after a swap and after an unchanged run


test('a swap writes one point after it (the swap first), with the snapshot just stored', async () => {
  const r = await runRig({ book: true });
  const res = await runAssetsOnce(r);
  assert.equal(res.status, 'ok');
  const names = r.h.db.writes.map((w) => w.name);
  assert.ok(names.indexOf('assets.swap') >= 0 && names.indexOf('assets.swap') < names.indexOf('value.point'), 'the swap goes before history');
  const p = points(r.h.db);
  assert.equal(p.length, 1);
  assert.deepEqual([p[0]!.items_isk, p[0]!.items, p[0]!.priced, p[0]!.wallet_isk, p[0]!.sell_items], [100 * 5 + 10 * 9, 3, 2, 0, 0]);
  const ok = r.h.db.raw.prepare("SELECT last_ok_at FROM sync_state WHERE kind = 'assets'").get() as { last_ok_at: number };
  assert.ok(Number(p[0]!.taken_at) >= ok.last_ok_at, 'taken after the swap');
});

test('an unchanged run writes one point; without a price book neither path writes one', async () => {
  const r = await runRig({ book: true });
  await runAssetsOnce(r);
  r.h.clock.jump(2 * 3_600_000); // the cache expires: every page is asked again, ESI answers the same list
  const w0 = r.h.db.writes.length;
  assert.equal((await runAssetsOnce(r)).status, 'ok');
  const names = r.h.db.writes.slice(w0).map((w) => w.name);
  assert.ok(names.includes('assets.unchanged'), names.join(','));
  assert.ok(!names.includes('assets.swap'));
  assert.equal(names.at(-1), 'value.point', 'the point follows the unchanged write');
  const p = points(r.h.db);
  assert.equal(p.length, 2);
  assert.ok(Number(p[1]!.taken_at) > Number(p[0]!.taken_at));

  const n = await runRig({ book: false });
  await runAssetsOnce(n);
  n.h.clock.jump(2 * 3_600_000);
  await runAssetsOnce(n);
  assert.deepEqual(points(n.h.db), []);
  assert.equal(n.h.db.writes.filter((w) => w.name === 'value.point').length, 0);
});

// A contract whose items are known is valued by them; the point stores the included item rows and how many are priced (v5).
test('a contract with known items is valued by them; contract_items and contract_priced are written; unknown lists keep the asking price (RF3b)', async () => {
  const { db, store } = await worthStore();
  const ins = db.raw.prepare(`INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, for_corporation, issued_at, price, buyout, items_state)
    VALUES (?, ?, ?, 'item_exchange', 'outstanding', ?, 0, ?, ?, NULL, ?)`);
  const item = db.raw.prepare(`INSERT INTO contract_item (owner_char_id, holder_id, contract_id, record_id, type_id, quantity, raw_quantity, is_included, is_singleton)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`);
  ins.run(CHAR_A, CHAR_A, 810, CHAR_A, T0 - 1000, 9_000_000, 'ok');      // asking price 9 M, items 1 000 Tritanium (5 each) + one copy + one unpriced
  item.run(CHAR_A, CHAR_A, 810, 1, TYPE.tritanium, 1000, null, 1);
  item.run(CHAR_A, CHAR_A, 810, 2, TYPE.bpc, 1, -2, 1);
  item.run(CHAR_A, CHAR_A, 810, 3, TYPE.typeM, 2, null, 1);
  item.run(CHAR_A, CHAR_A, 810, 4, TYPE.shipS, 5, null, 0);               // requested, not included: ignored
  ins.run(CHAR_A, CHAR_A, 811, CHAR_A, T0 - 1000, 40_000, 'error');       // unknown list: the asking price
  ins.run(CHAR_A, CHAR_A, 812, CHAR_A, T0 - 1000, 30_000, 'gone');
  ins.run(CHAR_A, CHAR_A, 813, CHAR_A, T0 - 1000, 20_000, 'none');
  item.run(CHAR_A, CHAR_A, 811, 1, TYPE.shipS, 1, null, 1);               // stale rows of a contract no longer 'ok' are not read
  await takeValuePoint(store, CHAR_A, CHAR_A, T0);
  const a = points(db)[0]!;
  assert.equal(a.contracts_isk, EXPECT.A.contracts + 5_000 + 40_000 + 30_000 + 20_000, 'items of 810 (5 000), asking prices of 811-813');
  assert.deepEqual([a.contract_items, a.contract_priced], [3, 2], 'three included rows; the copy and Tritanium are priced, type M is not');
  assert.equal(a.null_lines, 0);
  // a known empty list is a real 0, not the asking price
  ins.run(CHAR_A, CHAR_A, 814, CHAR_A, T0 - 1000, 70_000, 'ok');
  await takeValuePoint(store, CHAR_A, CHAR_A, T0 + 1);
  const b = points(db).find((p) => p.taken_at === T0 + 1)!;
  assert.equal(b.contracts_isk, a.contracts_isk);
  assert.deepEqual([b.contract_items, b.contract_priced], [3, 2]);
});

test('a point without any items-valued contract writes 0 and 0 in the v5 counts', async () => {
  const { db, store } = await worthStore();
  await takeValuePoint(store, CHAR_A, CHAR_A, T0);
  const a = points(db)[0]!;
  assert.deepEqual([a.contract_items, a.contract_priced], [0, 0]);
});

// A custom price of the variant `copy` is used for a contract item whose raw_quantity is -2; a custom `item` price does not apply to it.
test('a custom copy price values a copy inside a contract (raw_quantity -2); the item variant price does not', async () => {
  const run = async (customCopy: boolean): Promise<number> => {
    const { db, store } = await worthStore({ customCopy });
    db.raw.prepare(`INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, for_corporation, issued_at, price, buyout, items_state)
      VALUES (?, ?, 820, 'item_exchange', 'outstanding', ?, 0, ?, 9000000, NULL, 'ok')`).run(CHAR_A, CHAR_A, CHAR_A, T0 - 1000);
    db.raw.prepare(`INSERT INTO contract_item (owner_char_id, holder_id, contract_id, record_id, type_id, quantity, raw_quantity, is_included, is_singleton)
      VALUES (?, ?, 820, 1, ?, 2, -2, 1, 0)`).run(CHAR_A, CHAR_A, TYPE.bpc);
    if (!customCopy) db.raw.prepare("INSERT INTO custom_price (type_id, variant, isk, set_at) VALUES (?, 'item', 777, ?)").run(TYPE.bpc, T0);
    await takeValuePoint(store, CHAR_A, CHAR_A, T0);
    return Number(points(db)[0]!.contracts_isk) - EXPECT.A.contracts;
  };
  assert.equal(await run(true), 2 * 1000, 'two copies at the custom copy price of 1 000');
  assert.equal(await run(false), 0, 'only an item-variant price exists: the copy counts 0');
});

// Corporation contracts are listed on their own tab; they stay out of Worth, even with known items.
test('a for_corporation outstanding contract with known items adds 0 to the point (R4)', async () => {
  const { db, store } = await worthStore();
  await takeValuePoint(store, CHAR_A, CHAR_A, T0);
  const before = points(db)[0]!;
  db.raw.prepare(`INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, for_corporation, issued_at, price, buyout, items_state)
    VALUES (?, ?, 830, 'item_exchange', 'outstanding', ?, 1, ?, 9000000, NULL, 'ok')`).run(CHAR_A, CHAR_A, CHAR_A, T0 - 1000);
  db.raw.prepare(`INSERT INTO contract_item (owner_char_id, holder_id, contract_id, record_id, type_id, quantity, raw_quantity, is_included, is_singleton)
    VALUES (?, ?, 830, 1, ?, 1000, NULL, 1, 0)`).run(CHAR_A, CHAR_A, TYPE.tritanium);
  await takeValuePoint(store, CHAR_A, CHAR_A, T0 + 1);
  const after = points(db).find((p) => p.taken_at === T0 + 1)!;
  assert.deepEqual([after.contracts_isk, after.contract_items, after.contract_priced], [before.contracts_isk, before.contract_items, before.contract_priced]);
});
