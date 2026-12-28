// Schema v1 to v7 and the migration list (v2: the corporation flag of orders and the value point counts; v3: the same; v4: price_stage; v5: contract items and stockpiles;
// v6: the corporation link; v7: the market hub, watched stations and blueprints).
export interface Migration { version: number; statements: string[]; owned: { table: string; column: string }[] }

export const LOCAL_TABLES = ['meta', 'price_book', 'price', 'price_stage', 'custom_price', 'place_name', 'saved_filter', 'saved_scope', 'ui_state',
  'stockpile', 'stockpile_item', 'hub_book', 'hub_price', 'hub_stage', 'watch_station', 'station_book'] as const;
export const OWNED_TABLES = ['sync_state', 'asset', 'asset_stage', 'item_name', 'structure', 'entity_name', 'node_total', 'wallet', 'journal',
  'txn', 'market_order', 'industry_job', 'contract', 'contract_item', 'value_point', 'owner_ref', 'corp_link', 'corp_division', 'blueprint'] as const;

// The host's migrate (store-core) refuses an owned table that is not STRICT, so every owned CREATE TABLE ends in STRICT: column types are then
// INTEGER, REAL, TEXT (the host also takes INT, BLOB, ANY), at most 64 columns, and the owner column leads the primary key. No trigger, view,
// pragma or function outside the guard's allow-list appears in a DEFAULT or CHECK. v1 is frozen: a profile may already hold a v1 file (a
// test profile), so a change is a new appended version and nothing edits an earlier one (schema.test.ts pins the v1 text).
const V1: string[] = [
  // local tables (no owner_char_id). meta keys: first_run_done_at, hourly_days_applied, thin_asked_at.
  `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE price_book (id INTEGER PRIMARY KEY CHECK (id = 1), source TEXT NOT NULL, fetched_at INTEGER, data_as_of INTEGER,
  etag TEXT, entries INTEGER NOT NULL DEFAULT 0, next_due_at INTEGER NOT NULL, last_try_at INTEGER, error_code TEXT, fails INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE price (type_id INTEGER PRIMARY KEY, average REAL, adjusted REAL)`,
  `CREATE TABLE custom_price (type_id INTEGER NOT NULL, variant TEXT NOT NULL CHECK (variant IN ('item','copy')),
  isk REAL NOT NULL CHECK (isk >= 0), set_at INTEGER NOT NULL, PRIMARY KEY (type_id, variant))`,
  `CREATE TABLE place_name (location_id INTEGER PRIMARY KEY, name TEXT NOT NULL, system_id INTEGER, set_at INTEGER NOT NULL)`,
  `CREATE TABLE saved_filter (id INTEGER PRIMARY KEY, view TEXT NOT NULL, name TEXT NOT NULL, spec TEXT NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (view, name))`,
  `CREATE TABLE saved_scope (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE ui_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,

  // owned tables (owner_char_id first in the primary key)
  // sync_state.state: never|ok|syncing|incomplete|error|scope_missing|reauth|no_role|paused ('syncing' is never persisted)
  `CREATE TABLE sync_state (owner_char_id INTEGER NOT NULL, kind TEXT NOT NULL, subject_id INTEGER NOT NULL,
  state TEXT NOT NULL,
  next_due_at INTEGER NOT NULL, last_ok_at INTEGER, last_try_at INTEGER, data_as_of INTEGER, etag TEXT, pages INTEGER,
  cursor INTEGER, error_code TEXT, error_note TEXT, fails INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_char_id, kind, subject_id)) STRICT`,
  `CREATE TABLE asset (owner_char_id INTEGER NOT NULL, holder_kind TEXT NOT NULL, holder_id INTEGER NOT NULL, item_id INTEGER NOT NULL,
  type_id INTEGER NOT NULL, quantity INTEGER NOT NULL, location_id INTEGER NOT NULL, location_type TEXT NOT NULL, location_flag TEXT NOT NULL,
  is_singleton INTEGER NOT NULL, is_copy INTEGER NOT NULL DEFAULT 0,
  parent_item_id INTEGER, root_id INTEGER NOT NULL, root_type TEXT NOT NULL, depth INTEGER NOT NULL,
  PRIMARY KEY (owner_char_id, holder_id, item_id)) STRICT`,
  `CREATE INDEX asset_type ON asset (type_id)`,
  `CREATE INDEX asset_root ON asset (root_id)`,
  `CREATE INDEX asset_parent ON asset (holder_id, parent_item_id)`,
  `CREATE TABLE asset_stage (owner_char_id INTEGER NOT NULL, run_id INTEGER NOT NULL, holder_kind TEXT NOT NULL, holder_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL, type_id INTEGER NOT NULL, quantity INTEGER NOT NULL, location_id INTEGER NOT NULL, location_type TEXT NOT NULL,
  location_flag TEXT NOT NULL, is_singleton INTEGER NOT NULL, is_copy INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_char_id, run_id, holder_id, item_id)) STRICT`,
  // Without it the recursive step of the swap scans the stage per tree level (O(n^2)).
  `CREATE INDEX asset_stage_loc ON asset_stage (owner_char_id, run_id, holder_id, location_id)`,
  `CREATE TABLE item_name (owner_char_id INTEGER NOT NULL, holder_id INTEGER NOT NULL, item_id INTEGER NOT NULL, name TEXT,
  fetched_at INTEGER NOT NULL, PRIMARY KEY (owner_char_id, holder_id, item_id)) STRICT`,
  `CREATE TABLE structure (owner_char_id INTEGER NOT NULL, structure_id INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('ok','forbidden','gone','error')), name TEXT, system_id INTEGER, type_id INTEGER,
  fetched_at INTEGER NOT NULL, retry_at INTEGER NOT NULL, PRIMARY KEY (owner_char_id, structure_id)) STRICT`,
  `CREATE INDEX structure_sid ON structure (structure_id)`,
  `CREATE TABLE entity_name (owner_char_id INTEGER NOT NULL, entity_id INTEGER NOT NULL, category TEXT NOT NULL, name TEXT NOT NULL,
  fetched_at INTEGER NOT NULL, PRIMARY KEY (owner_char_id, entity_id)) STRICT`,
  `CREATE TABLE node_total (owner_char_id INTEGER NOT NULL, holder_id INTEGER NOT NULL, node_kind TEXT NOT NULL CHECK (node_kind IN ('root','item')),
  node_id INTEGER NOT NULL, items INTEGER NOT NULL, value_isk REAL NOT NULL, unpriced INTEGER NOT NULL, volume_m3 REAL NOT NULL,
  price_as_of INTEGER, PRIMARY KEY (owner_char_id, holder_id, node_kind, node_id)) STRICT`,
  `CREATE TABLE wallet (owner_char_id INTEGER NOT NULL, holder_id INTEGER NOT NULL, division INTEGER NOT NULL, balance REAL NOT NULL,
  as_of INTEGER NOT NULL, PRIMARY KEY (owner_char_id, holder_id, division)) STRICT`,
  `CREATE TABLE journal (owner_char_id INTEGER NOT NULL, holder_id INTEGER NOT NULL, division INTEGER NOT NULL, id INTEGER NOT NULL,
  at INTEGER NOT NULL, ref_type TEXT NOT NULL, amount REAL, balance REAL, description TEXT, reason TEXT, context_id INTEGER,
  context_type TEXT, first_party_id INTEGER, second_party_id INTEGER, tax REAL, tax_receiver_id INTEGER,
  PRIMARY KEY (owner_char_id, holder_id, division, id)) STRICT`,
  `CREATE INDEX journal_at ON journal (at)`,
  `CREATE TABLE txn (owner_char_id INTEGER NOT NULL, holder_id INTEGER NOT NULL, division INTEGER NOT NULL, id INTEGER NOT NULL,
  at INTEGER NOT NULL, type_id INTEGER NOT NULL, quantity INTEGER NOT NULL, unit_price REAL NOT NULL, client_id INTEGER,
  location_id INTEGER, is_buy INTEGER NOT NULL, is_personal INTEGER, journal_ref_id INTEGER,
  PRIMARY KEY (owner_char_id, holder_id, division, id)) STRICT`,
  `CREATE INDEX txn_at ON txn (at)`,
  `CREATE TABLE market_order (owner_char_id INTEGER NOT NULL, holder_id INTEGER NOT NULL, order_id INTEGER NOT NULL, type_id INTEGER NOT NULL,
  location_id INTEGER NOT NULL, region_id INTEGER, price REAL NOT NULL, is_buy INTEGER NOT NULL, volume_remain INTEGER NOT NULL,
  volume_total INTEGER NOT NULL, min_volume INTEGER, order_range TEXT, duration INTEGER, issued_at INTEGER, escrow REAL,
  state TEXT NOT NULL, first_seen_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, PRIMARY KEY (owner_char_id, holder_id, order_id)) STRICT`,
  `CREATE INDEX market_order_state ON market_order (state)`,
  `CREATE TABLE industry_job (owner_char_id INTEGER NOT NULL, holder_id INTEGER NOT NULL, job_id INTEGER NOT NULL, activity_id INTEGER NOT NULL,
  status TEXT NOT NULL, blueprint_id INTEGER, blueprint_type_id INTEGER, blueprint_location_id INTEGER, output_location_id INTEGER,
  facility_id INTEGER, station_id INTEGER, installer_id INTEGER, runs INTEGER, licensed_runs INTEGER, product_type_id INTEGER,
  cost REAL, probability REAL, start_at INTEGER, end_at INTEGER, pause_at INTEGER, completed_at INTEGER, successful_runs INTEGER,
  PRIMARY KEY (owner_char_id, holder_id, job_id)) STRICT`,
  `CREATE INDEX industry_job_status ON industry_job (status)`,
  `CREATE TABLE contract (owner_char_id INTEGER NOT NULL, holder_id INTEGER NOT NULL, contract_id INTEGER NOT NULL, contract_type TEXT NOT NULL,
  status TEXT NOT NULL, availability TEXT, issuer_id INTEGER, issuer_corporation_id INTEGER, assignee_id INTEGER, acceptor_id INTEGER,
  for_corporation INTEGER, issued_at INTEGER, expires_at INTEGER, accepted_at INTEGER, completed_at INTEGER, price REAL, reward REAL,
  collateral REAL, buyout REAL, volume REAL, title TEXT, start_location_id INTEGER, end_location_id INTEGER, days_to_complete INTEGER,
  items_state TEXT NOT NULL DEFAULT 'none', PRIMARY KEY (owner_char_id, holder_id, contract_id)) STRICT`,
  `CREATE INDEX contract_status ON contract (status)`,
  `CREATE TABLE value_point (owner_char_id INTEGER NOT NULL, holder_kind TEXT NOT NULL, holder_id INTEGER NOT NULL, taken_at INTEGER NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('hour','day')), items_isk REAL NOT NULL, wallet_isk REAL NOT NULL, sell_orders_isk REAL NOT NULL,
  escrow_isk REAL NOT NULL, contracts_isk REAL NOT NULL, items INTEGER NOT NULL, priced INTEGER NOT NULL, price_as_of INTEGER,
  PRIMARY KEY (owner_char_id, holder_id, taken_at)) STRICT`,
  `CREATE INDEX value_point_at ON value_point (taken_at)`,
  `CREATE TABLE owner_ref (owner_char_id INTEGER NOT NULL, ref TEXT NOT NULL, holder_kind TEXT NOT NULL, holder_id INTEGER NOT NULL,
  PRIMARY KEY (owner_char_id, ref, holder_kind, holder_id)) STRICT`,
];

// v2: ESI's character orders carry is_corporation; a corporation order must stay out of personal worth. Existing rows read 0.
const V2: string[] = [
  `ALTER TABLE market_order ADD COLUMN is_corporation INTEGER NOT NULL DEFAULT 0`,
];

// v3: a value point keeps the Items rows (`items`, `priced`) and the counted open personal sell-order
// rows (`sell_items`, `sell_priced`) apart, so the coverage of either line can be rebuilt by the line toggles. Points of v1/v2 read 0 sell-order rows.
// `null_lines` is a bitmask of the lines that were null (never synced) when the point was taken; the ISK column of such a line holds 0.
// Bit order (NULL_LINE_BIT in queries-worth.ts): items 1, wallet 2, sellOrders 4, escrow 8, contracts 16. Points of v1/v2 read 0 (no line flagged).
const V3: string[] = [
  `ALTER TABLE value_point ADD COLUMN sell_items INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE value_point ADD COLUMN sell_priced INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE value_point ADD COLUMN null_lines INTEGER NOT NULL DEFAULT 0`,
];

// v4: the price book is staged here across several writes (each under the store's write cap), then one small write swaps it into `price`.
// Local like `price`; a run clears it first, and the start-up statements clear it too.
const V4: string[] = [
  `CREATE TABLE price_stage (type_id INTEGER PRIMARY KEY, average REAL, adjusted REAL)`,
];

// v5: contract items (owned), the restart-safe contract item pacer and error columns, value point contract
// counts (the v3 pattern: points of v1 to v4 read 0), and the local stockpile tables. `contract.items_state` is none|ok|error|gone (no CHECK).
// A stockpile's characters are owner_ref rows 'stockpile:<id>'; none means every character. `places` is a JSON array of {kind, id}; [] means every place.
const V5: string[] = [
  `CREATE TABLE contract_item (owner_char_id INTEGER NOT NULL, holder_id INTEGER NOT NULL, contract_id INTEGER NOT NULL, record_id INTEGER NOT NULL,
  type_id INTEGER NOT NULL, quantity INTEGER NOT NULL, raw_quantity INTEGER, is_included INTEGER NOT NULL, is_singleton INTEGER,
  PRIMARY KEY (owner_char_id, holder_id, contract_id, record_id)) STRICT`,
  `CREATE INDEX contract_item_cid ON contract_item (contract_id)`,
  `ALTER TABLE contract ADD COLUMN items_tried_at INTEGER`,
  `ALTER TABLE contract ADD COLUMN items_retry_at INTEGER`,
  `ALTER TABLE contract ADD COLUMN items_note TEXT`,
  `ALTER TABLE value_point ADD COLUMN contract_items INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE value_point ADD COLUMN contract_priced INTEGER NOT NULL DEFAULT 0`,
  `CREATE TABLE stockpile (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, multiplier REAL NOT NULL DEFAULT 1, near_pct INTEGER NOT NULL DEFAULT 80,
  places TEXT NOT NULL, count_jobs INTEGER NOT NULL DEFAULT 1, count_sell_orders INTEGER NOT NULL DEFAULT 0, count_buy_orders INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL)`,
  `CREATE TABLE stockpile_item (stockpile_id INTEGER NOT NULL, type_id INTEGER NOT NULL, target INTEGER NOT NULL CHECK (target >= 0),
  PRIMARY KEY (stockpile_id, type_id))`,
];

// v6: the corporation link and the division names. Additive only: no existing table or column changes, so a 0.1.0 store (v5) keeps
// every row (migrate-010.test.ts). Both are owned by the reader character: a Privacy revoke of Characters wipes them with the other owned rows. Corporation assets,
// orders, jobs and wallets reuse the v1 tables with `holder_kind = 'corp'`. `corp_link.roles` is the reader's roles as JSON; `is_reader` marks the stored reader.
const V6: string[] = [
  `CREATE TABLE corp_link (owner_char_id INTEGER NOT NULL, corporation_id INTEGER NOT NULL, is_reader INTEGER NOT NULL DEFAULT 0,
  roles TEXT, roles_checked_at INTEGER, PRIMARY KEY (owner_char_id, corporation_id)) STRICT`,
  `CREATE TABLE corp_division (owner_char_id INTEGER NOT NULL, corporation_id INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('hangar','wallet')),
  division INTEGER NOT NULL, name TEXT, PRIMARY KEY (owner_char_id, corporation_id, kind, division)) STRICT`,
  `CREATE INDEX corp_link_corporation ON corp_link (corporation_id)`,
];

// v7: the market-hub table, the watched stations and their order book, and the blueprint list. Additive only: nothing existing changes (migrate-010.test.ts).
// `hub_book` and `hub_price` are local and public (the published hub table, not a character's data): they stay until the next table replaces them, in one write
// (queries.ts). `hub_stage` is the staging copy of `hub_price` (the price_stage pattern): a 100 000-row table does not fit one write under the store cap.
// `station_book` rows go with their `watch_station` row by the helper that removes the station (like stockpile_item: local tables declare no foreign key), and are
// rebuilt each cycle. `blueprint` is owned like every character table; holder_kind is 'char' or 'corp'. Times are unix seconds in hub_book, as the hub table gives them.
const V7: string[] = [
  `CREATE TABLE hub_book (id INTEGER PRIMARY KEY CHECK (id = 1), version TEXT NOT NULL, built_at INTEGER NOT NULL, next_build_at INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL)`,
  `CREATE TABLE hub_price (hub TEXT NOT NULL, type_id INTEGER NOT NULL, sell REAL, buy REAL, sell_volume INTEGER NOT NULL, buy_volume INTEGER NOT NULL,
  as_of INTEGER NOT NULL, PRIMARY KEY (hub, type_id))`,
  `CREATE TABLE hub_stage (hub TEXT NOT NULL, type_id INTEGER NOT NULL, sell REAL, buy REAL, sell_volume INTEGER NOT NULL, buy_volume INTEGER NOT NULL,
  as_of INTEGER NOT NULL, PRIMARY KEY (hub, type_id))`,
  `CREATE TABLE watch_station (location_id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('station','structure')), region_id INTEGER NOT NULL,
  added_at INTEGER NOT NULL)`,
  `CREATE TABLE station_book (location_id INTEGER NOT NULL, type_id INTEGER NOT NULL, best_sell REAL, best_buy REAL, sell_volume INTEGER NOT NULL,
  buy_volume INTEGER NOT NULL, as_of INTEGER NOT NULL, fetched_at INTEGER NOT NULL, PRIMARY KEY (location_id, type_id))`,
  `CREATE TABLE blueprint (owner_char_id INTEGER NOT NULL, holder_kind TEXT NOT NULL, holder_id INTEGER NOT NULL, item_id INTEGER NOT NULL,
  type_id INTEGER NOT NULL, location_id INTEGER NOT NULL, location_flag TEXT NOT NULL, quantity INTEGER NOT NULL, me INTEGER NOT NULL, te INTEGER NOT NULL,
  runs INTEGER NOT NULL, PRIMARY KEY (owner_char_id, holder_kind, holder_id, item_id)) STRICT`,
  `CREATE INDEX blueprint_type ON blueprint (type_id)`,
];

// The tests call this as a function. A new version appends an entry; nothing edits an earlier one.
// Every entry's owned list names every owned table that exists after that version (the host's migrate requires it; contract_item exists from v5, corp_link and corp_division from v6, blueprint from v7).
const SINCE: Record<string, number> = { contract_item: 5, corp_link: 6, corp_division: 6, blueprint: 7 };
export function migrations(): Migration[] {
  const owned = (version: number) => OWNED_TABLES.filter((t) => version >= (SINCE[t] ?? 1)).map((table) => ({ table, column: 'owner_char_id' }));
  return [
    { version: 1, statements: V1.slice(), owned: owned(1) },
    { version: 2, statements: V2.slice(), owned: owned(2) },
    { version: 3, statements: V3.slice(), owned: owned(3) },
    { version: 4, statements: V4.slice(), owned: owned(4) },
    { version: 5, statements: V5.slice(), owned: owned(5) },
    { version: 6, statements: V6.slice(), owned: owned(6) },
    { version: 7, statements: V7.slice(), owned: owned(7) },
  ];
}
