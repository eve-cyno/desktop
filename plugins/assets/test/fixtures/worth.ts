// The worth fixture: rows as the store holds them (v1 columns plus market_order.is_corporation of v2), a price book, and the figures the
// worth, rounding and worth-service tests expect. The numbers are chosen so that each counting rule R1-R6 changes the total when it is broken
// (`RULE_DELTA`); worth.test.ts re-derives every figure from the rows with a small independent reference, so a wrong constant here fails.
//
//   Characters   A 9001 (assets snapshot D_A = T0), B 9002 (D_B = T0), third party 777 (no rows of its own).
//   Price book   fetched T0 - 1 h: Tritanium 5, Module X (Large Shield Extender II) 100, Ship S (Drake) 1 000 000, type J (Medium Pulse Laser II) adjusted 40 only,
//                the BPC type no price at all, type M (999999) not in the book.
//   Items A      Tritanium 1 000, Module X 2, Ship S 1, type J 10, two BPC copies, type M 5 (7 rows). Items B: Tritanium 200.
//   Orders A     o1 sell 10 Module X (T0 - 1 h) | o2 sell 5 Module X (T0 + 10 min, after the snapshot) | o3 corporation sell 2 Ship S | o4 corporation buy, escrow 70 000
//                o5 buy open, escrow 50 000 | o6 buy gone, escrow 9 999 | o7 buy open, escrow NULL | o8 sell 3 type M | o9 sell gone 100 Tritanium
//   Contracts    501 item exchange A to B 2 000 000 (in A's and in B's rows) | 502 item exchange 777 to B 800 000 (B's rows) | 503 auction A, buyout 0, price 300 000
//                504 auction A, buyout 900 000, price 100 000 | 505 courier A | 506 item exchange A finished | 507 item exchange A issued T0 + 5 min, 333 333
//                508 item exchange A for the corporation, 4 000 000 | 509 item exchange A, expired, still outstanding, 77 000
//   Wallet       A 250 000, B 30 000. Jobs: 20 rows of A (8 active, 6 ready, 6 delivered), product Module X, 3 runs.
import type { FakeDb } from '../fakes/db.js';
import type { SqlValue } from '../../src/ports.js';
import { T } from './packs.js';

export const T0 = 1_700_000_000_000;
export const HOUR = 3_600_000;
export const MIN = 60_000;
export const DAY = 24 * HOUR;
export const CHAR_A = 9001;
export const CHAR_B = 9002;
export const THIRD = 777;
export const JITA = 60003760;
export const TYPE = { tritanium: T.tritanium, moduleX: T.shieldExtender, shipS: T.drake, typeJ: T.laser, bpc: T.drakeBpc, typeM: T.missing } as const;
/** The price book's tolerance for "fresh" is the default 6 h; the book is 1 h old at T0. */
export const BOOK_FETCHED_AT = T0 - HOUR;

export type Row = Record<string, SqlValue>;
export interface WorthFixture {
  /** table name -> rows, inserted in this order by seedWorth. */
  tables: Record<'price_book' | 'price' | 'sync_state' | 'asset' | 'wallet' | 'market_order' | 'contract' | 'industry_job', Row[]>;
  /** The same book as ESI answers it (`/markets/prices`). */
  esiBook: { type_id: number; average_price?: number; adjusted_price?: number }[];
  /** A custom price for the BPC type, variant copy: not seeded by default. */
  customCopy: Row;
}

const char = (owner: number): Row => ({ owner_char_id: owner, holder_kind: 'char', holder_id: owner });
const assetRow = (owner: number, item_id: number, type_id: number, quantity: number, o: { copy?: boolean; singleton?: boolean } = {}): Row => ({
  ...char(owner), item_id, type_id, quantity, location_id: JITA, location_type: 'station', location_flag: 'Hangar', is_singleton: o.singleton || o.copy ? 1 : 0,
  is_copy: o.copy ? 1 : 0, parent_item_id: null, root_id: JITA, root_type: 'station', depth: 0,
});
const orderRow = (id: number, o: Row): Row => ({
  owner_char_id: CHAR_A, holder_id: CHAR_A, order_id: id, type_id: TYPE.moduleX, location_id: JITA, region_id: 10000002, price: 110, is_buy: 0, volume_remain: 10, volume_total: 10,
  min_volume: 1, order_range: 'station', duration: 90, issued_at: T0 - HOUR, escrow: null, state: 'open', first_seen_at: T0 - HOUR, last_seen_at: T0, is_corporation: 0, ...o,
});
const contractRow = (owner: number, id: number, o: Row): Row => ({
  owner_char_id: owner, holder_id: owner, contract_id: id, contract_type: 'item_exchange', status: 'outstanding', availability: 'public', issuer_id: CHAR_A, issuer_corporation_id: 98000001,
  assignee_id: 0, acceptor_id: 0, for_corporation: 0, issued_at: T0 - 2 * HOUR, expires_at: T0 + 14 * DAY, accepted_at: null, completed_at: null, price: 0, reward: 0, collateral: null,
  buyout: null, volume: 10, title: null, start_location_id: JITA, end_location_id: null, days_to_complete: null, items_state: 'none', ...o,
});
const jobRow = (id: number, status: string): Row => ({
  owner_char_id: CHAR_A, holder_id: CHAR_A, job_id: id, activity_id: 1, status, blueprint_id: 5_000_000 + id, blueprint_type_id: TYPE.bpc, blueprint_location_id: JITA, output_location_id: JITA,
  facility_id: JITA, station_id: JITA, installer_id: CHAR_A, runs: 3, licensed_runs: 10, product_type_id: TYPE.moduleX, cost: 1500, probability: 1, start_at: T0 - HOUR,
  end_at: T0 + HOUR, pause_at: null, completed_at: status === 'delivered' ? T0 - 10 * MIN : null, successful_runs: status === 'delivered' ? 3 : null,
});
const syncAssets = (owner: number): Row => ({
  owner_char_id: owner, kind: 'assets', subject_id: owner, state: 'ok', next_due_at: T0 + HOUR, last_ok_at: T0, last_try_at: T0, data_as_of: T0, etag: null, pages: 1, cursor: null,
  error_code: null, error_note: null, fails: 0,
});

/**
 * The null rule for business lines: wallet, sell orders, buy escrow and contracts of a holder are `null` (not 0) until that kind has a successful sync
 * for the holder. Both characters therefore have `ok` sync_state rows for assets, wallet, orders and contracts; B's three zero lines are real zeros.
 */
const syncOk = (owner: number, kind: string): Row => ({ ...syncAssets(owner), kind });

export function worthFixture(): WorthFixture {
  const jobs: Row[] = [];
  for (let i = 1; i <= 20; i++) jobs.push(jobRow(i, i <= 8 ? 'active' : i <= 14 ? 'ready' : 'delivered'));
  return {
    tables: {
      price_book: [{ id: 1, source: 'esi', fetched_at: BOOK_FETCHED_AT, data_as_of: BOOK_FETCHED_AT, etag: null, entries: 5, next_due_at: T0 + 2 * HOUR, last_try_at: BOOK_FETCHED_AT, error_code: null, fails: 0 }],
      price: [
        { type_id: TYPE.tritanium, average: 5, adjusted: 4.9 }, { type_id: TYPE.moduleX, average: 100, adjusted: 99 }, { type_id: TYPE.shipS, average: 1_000_000, adjusted: 990_000 },
        { type_id: TYPE.typeJ, average: null, adjusted: 40 }, { type_id: TYPE.bpc, average: null, adjusted: null },
      ],
      sync_state: [CHAR_A, CHAR_B].flatMap((c) => [syncAssets(c), syncOk(c, 'wallet'), syncOk(c, 'orders'), syncOk(c, 'contracts')]),
      asset: [
        assetRow(CHAR_A, 1, TYPE.tritanium, 1000), assetRow(CHAR_A, 2, TYPE.moduleX, 2), assetRow(CHAR_A, 3, TYPE.shipS, 1, { singleton: true }),
        assetRow(CHAR_A, 4, TYPE.typeJ, 10), assetRow(CHAR_A, 5, TYPE.bpc, 1, { copy: true }), assetRow(CHAR_A, 6, TYPE.bpc, 1, { copy: true }), assetRow(CHAR_A, 7, TYPE.typeM, 5),
        assetRow(CHAR_B, 101, TYPE.tritanium, 200),
      ],
      wallet: [
        { owner_char_id: CHAR_A, holder_id: CHAR_A, division: 1, balance: 250_000, as_of: T0 },
        { owner_char_id: CHAR_B, holder_id: CHAR_B, division: 1, balance: 30_000, as_of: T0 },
      ],
      market_order: [
        orderRow(1, {}),
        orderRow(2, { volume_remain: 5, volume_total: 5, issued_at: T0 + 10 * MIN }),
        orderRow(3, { type_id: TYPE.shipS, price: 1_100_000, volume_remain: 2, volume_total: 2, is_corporation: 1 }),
        orderRow(4, { type_id: TYPE.tritanium, price: 4, is_buy: 1, volume_remain: 1000, volume_total: 1000, escrow: 70_000, is_corporation: 1 }),
        orderRow(5, { type_id: TYPE.tritanium, price: 4, is_buy: 1, volume_remain: 800, volume_total: 1000, escrow: 50_000 }),
        orderRow(6, { type_id: TYPE.tritanium, price: 4, is_buy: 1, volume_remain: 100, volume_total: 100, escrow: 9_999, state: 'gone' }),
        orderRow(7, { type_id: TYPE.tritanium, price: 4, is_buy: 1, volume_remain: 100, volume_total: 100, escrow: null }),
        orderRow(8, { type_id: TYPE.typeM, price: 50, volume_remain: 3, volume_total: 3 }),
        orderRow(9, { type_id: TYPE.tritanium, price: 6, volume_remain: 100, volume_total: 100, state: 'gone' }),
      ],
      contract: [
        contractRow(CHAR_A, 501, { assignee_id: CHAR_B, price: 2_000_000 }),
        contractRow(CHAR_B, 501, { assignee_id: CHAR_B, price: 2_000_000 }),
        contractRow(CHAR_B, 502, { issuer_id: THIRD, assignee_id: CHAR_B, price: 800_000 }),
        contractRow(CHAR_A, 503, { contract_type: 'auction', price: 300_000, buyout: 0 }),
        contractRow(CHAR_A, 504, { contract_type: 'auction', price: 100_000, buyout: 900_000 }),
        contractRow(CHAR_A, 505, { contract_type: 'courier', reward: 5000, collateral: 1_000_000, days_to_complete: 3 }),
        contractRow(CHAR_A, 506, { status: 'finished', price: 111_111, acceptor_id: THIRD, completed_at: T0 - HOUR }),
        contractRow(CHAR_A, 507, { price: 333_333, issued_at: T0 + 5 * MIN }),
        contractRow(CHAR_A, 508, { price: 4_000_000, for_corporation: 1 }),
        contractRow(CHAR_A, 509, { price: 77_000, issued_at: T0 - 3 * DAY, expires_at: T0 - DAY }),
      ],
      industry_job: jobs,
    },
    esiBook: [
      { type_id: TYPE.tritanium, average_price: 5, adjusted_price: 4.9 }, { type_id: TYPE.moduleX, average_price: 100, adjusted_price: 99 },
      { type_id: TYPE.shipS, average_price: 1_000_000, adjusted_price: 990_000 }, { type_id: TYPE.typeJ, adjusted_price: 40 }, { type_id: TYPE.bpc },
    ],
    customCopy: { type_id: TYPE.bpc, variant: 'copy', isk: 1000, set_at: T0 - DAY },
  };
}

/** Inserts (or replaces: openStore seeds the price_book row) the fixture rows with the keys of each row as columns (the table must have them; market_order needs the v2 column `is_corporation`). */
export function seedWorth(db: FakeDb, f: WorthFixture = worthFixture(), o: { customCopy?: boolean } = {}): void {
  const insert = (table: string, rows: Row[]): void => {
    for (const r of rows) {
      const cols = Object.keys(r);
      db.raw.prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => r[c] as SqlValue));
    }
  };
  for (const [table, rows] of Object.entries(f.tables)) insert(table, rows);
  if (o.customCopy) insert('custom_price', [f.customCopy]);
}

/** Figures at the snapshot D_A = D_B = T0, every line on, no custom price. `items`/`priced`/`missing` count asset rows plus the open personal sell-order rows. */
export const EXPECT = {
  A: {
    items: 1_005_600, wallet: 250_000, sellOrders: 1_000, escrow: 50_000, contracts: 3_277_000, total: 4_583_600,
    count: { items: 9, priced: 7, missing: 2, stale: 0, pending: 0, copies: 2 }, coverage: 77,
  },
  B: { items: 1_000, wallet: 30_000, sellOrders: 0, escrow: 0, contracts: 0, total: 31_000, count: { items: 1, priced: 1, missing: 0, stale: 0, pending: 0, copies: 0 }, coverage: 100 },
  all: { total: 4_614_600, count: { items: 10, priced: 8, missing: 2, stale: 0, pending: 0, copies: 2 }, coverage: 80 },
  /** A custom price of 1 000 for the BPC type (variant copy) on A's two copies. */
  customCopy: { itemsA: 1_007_600, totalA: 4_585_600, copiesA: 0, totalAll: 4_616_600 },
  /** After a swap with D_A = T0 + 1 h, o2 (500) and contract 507 (333 333) count. */
  afterSwap: { dataAsOf: T0 + HOUR, sellOrdersA: 1_500, contractsA: 3_610_333, totalA: 4_917_433, totalAll: 4_948_433 },
  /** The lines of contracts by the single contract. */
  contractParts: { 501: 2_000_000, 503: 300_000, 504: 900_000, 509: 77_000 },
} as const;

/** How far the total moves when a rule is broken (the "naive" reading); each is non-zero. Derived in worth.test.ts from the rows. */
export const RULE_DELTA = {
  /** R1, no guard: o2 (5 x 100) and contract 507 count before the snapshot has caught up with them. */
  R1: 333_833,
  /** R2, treat the wallet as holding the escrow and subtract it. */
  R2: -50_000,
  /** R3, count a contract for every party: 501 again at B (2 000 000) and 502 at its assignee B (800 000). */
  R3: 2_800_000,
  /** R4, count corporation business: o3 2 x 1 000 000, o4 escrow 70 000, contract 508 4 000 000. */
  R4: 6_070_000,
  /** R5, count the products of unfinished jobs: (8 active + 6 ready) x 3 runs x Module X 100. */
  R5: 4_200,
} as const;

/** R6/W10 (documented, not removable): o1 sold out in full for 1 100 ISK after the last orders read and before the next. */
export const R6 = {
  orderId: 1,
  walletAfterFill: 251_100,
  /** the order is still counted at its item value until the next orders read */
  doubleCountIsk: 1_000,
  totalWhileSkewed: 4_584_700,
  totalAfterOrdersRead: 4_583_700,
  /** the longest the double count lasts: the orders cache age (plus the poll jitter) */
  boundMs: 20 * MIN,
} as const;
