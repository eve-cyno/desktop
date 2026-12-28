import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { FakeDb } from './fakes/db.js';
import { LOCAL_TABLES, OWNED_TABLES, migrations, type Migration } from '../src/store/schema.js';
import { openStore } from '../src/store/store.js';
import { OWNER, openFresh, seedOldAssets } from './store-util.js';
import { fillOwned } from './helpers/removal-world.js';

// The v1 schema, open() and migrations. v2 is appended; v1 is never edited.
// v3 (value points count the Items rows and the sell-order rows apart, and record which lines were null) is appended; v1 and v2 are never edited.
const userVersion = (db: FakeDb) => (db.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
// The engine keeps its own tables (evecyno_*) in the same file; they are not the plugin's.
const tables = (db: FakeDb) => (db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'evecyno_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
const cols = (db: FakeDb, t: string) => db.raw.prepare(`PRAGMA table_info(${t})`).all() as { name: string; type: string; notnull: number; pk: number }[];

const LATEST = 7;
// The owned tables that exist at a version: contract_item from v5, corp_link and corp_division from v6, blueprint from v7.
const LATE: Record<string, number> = { contract_item: 5, corp_link: 6, corp_division: 6, blueprint: 7 };
const ownedAt = (v: number) => OWNED_TABLES.filter((t) => v >= (LATE[t] ?? 1));
const v1Only = (): Migration => migrations()[0]!;
const count = (db: FakeDb, t: string) => (db.raw.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
const insertOrder = (db: FakeDb, owner: number, order: number) => db.raw.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id,
  price, is_buy, volume_remain, volume_total, state, first_seen_at, last_seen_at) VALUES (?, ?, ?, 34, 60003760, 5.5, 0, 10, 10, 'active', 1, 2)`).run(owner, owner, order);

test('migrations(): versions 1 to 7, each owned list = the owned tables that exist at that version (v5 adds contract_item, v6 the corporation tables, v7 blueprint) on owner_char_id', () => {
  const m = migrations();
  assert.deepEqual(m.map((x) => x.version), [1, 2, 3, 4, 5, 6, LATEST]);
  for (const x of m) assert.deepEqual(x.owned, ownedAt(x.version).map((table) => ({ table, column: 'owner_char_id' })), `v${x.version}`);
  assert.deepEqual(m[6]!.owned, OWNED_TABLES.map((table) => ({ table, column: 'owner_char_id' })));
  assert.ok(OWNED_TABLES.includes('contract_item') && LOCAL_TABLES.includes('stockpile') && LOCAL_TABLES.includes('stockpile_item'));
  assert.ok(m[0]!.statements.length >= 23);
});

test('v1 is never edited: its statements are byte-identical to the released v1 (P2-D6; the Q20 profile may hold a v1 file)', () => {
  assert.equal(createHash('sha256').update(JSON.stringify(v1Only().statements)).digest('hex'), '7edea292b05a017eeb81ac8113c0ecdeceb9563744b69215e6ba3751da0f906a');
  assert.equal(v1Only().statements.length, 34);
});

test('v5 is never edited once shipped: its statements are byte-identical to the pinned v5 (frozen like v1)', () => {
  const v5 = migrations()[4]!;
  assert.equal(createHash('sha256').update(JSON.stringify(v5.statements)).digest('hex'), 'f788d702aef41ece93b579916518d522d183ad74d6ac19c0ee5fb69b9cf94a1d');
  assert.equal(v5.statements.length, 9);
});

test('v4 (AC-M2) is one statement: the local price_stage table, laid out like price', async () => {
  assert.deepEqual(migrations()[3]!.statements, ['CREATE TABLE price_stage (type_id INTEGER PRIMARY KEY, average REAL, adjusted REAL)']);
  const { db } = await openFresh();
  assert.deepEqual(cols(db, 'price_stage').map((c) => c.name), cols(db, 'price').map((c) => c.name));
});

test('v2 (P2-D6) is one statement: market_order gains is_corporation INTEGER NOT NULL DEFAULT 0', () => {
  assert.deepEqual(migrations()[1]!.statements, ['ALTER TABLE market_order ADD COLUMN is_corporation INTEGER NOT NULL DEFAULT 0']);
});

test('v3 (T4.2) is three statements: value_point gains sell_items, sell_priced and null_lines, INTEGER NOT NULL DEFAULT 0, as its last columns', async () => {
  assert.deepEqual(migrations()[2]!.statements, [
    'ALTER TABLE value_point ADD COLUMN sell_items INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE value_point ADD COLUMN sell_priced INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE value_point ADD COLUMN null_lines INTEGER NOT NULL DEFAULT 0',
  ]);
  const db = new FakeDb();
  const m = migrations();
  await db.migrate(m[0]!); await db.migrate(m[1]!);
  db.raw.prepare(`INSERT INTO value_point (owner_char_id, holder_kind, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk, escrow_isk,
    contracts_isk, items, priced, price_as_of) VALUES (?, 'char', ?, 1, 'hour', 1, 2, 3, 4, 5, 6, 7, NULL)`).run(OWNER, OWNER);
  assert.deepEqual(await db.migrate(m[2]!), { ran: true, from: 2, to: 3 });
  const c = (cols(db, 'value_point') as unknown as { name: string; type: string; notnull: number; dflt_value: string | null }[]).slice(-3).map((x) => [x.name, x.type, x.notnull, x.dflt_value]);
  assert.deepEqual(c, [['sell_items', 'INTEGER', 1, '0'], ['sell_priced', 'INTEGER', 1, '0'], ['null_lines', 'INTEGER', 1, '0']]);
  assert.deepEqual({ ...(db.raw.prepare('SELECT items, priced, sell_items, sell_priced, null_lines FROM value_point').get() as object) },
    { items: 6, priced: 7, sell_items: 0, sell_priced: 0, null_lines: 0 }, 'an old point keeps its counts, reads no sell-order rows and no null line');
  const strict = new Map((db.raw.prepare('PRAGMA table_list').all() as { name: string; strict: number }[]).map((r) => [r.name, r.strict]));
  assert.equal(strict.get('value_point'), 1, 'still STRICT');
});

test('a failed v2 on a v1 file with rows: openStore rejects, user_version stays 1, the rows stay; a second openStore reaches the latest version', async () => {
  const db = new FakeDb();
  await db.migrate(v1Only());
  insertOrder(db, OWNER, 11);
  db.failNext({ match: 'ADD COLUMN is_corporation', code: 'internal' });
  await assert.rejects(openStore(db), { code: 'internal' });
  assert.equal(userVersion(db), 1);
  assert.equal(cols(db, 'market_order').some((c) => c.name === 'is_corporation'), false, 'no part of v2 applied');
  assert.equal(count(db, 'market_order'), 1);
  await openStore(db);
  assert.equal(userVersion(db), LATEST);
  assert.equal(cols(db, 'market_order').some((c) => c.name === 'is_corporation'), true);
  assert.deepEqual({ ...(db.raw.prepare('SELECT order_id, is_corporation FROM market_order').get() as object) }, { order_id: 11, is_corporation: 0 });
});

test('a failed v3 on a v2 file with rows: openStore rejects, user_version stays 2, the rows stay; a second openStore reaches the latest version', async () => {
  const db = new FakeDb();
  const m = migrations();
  await db.migrate(m[0]!); await db.migrate(m[1]!);
  insertOrder(db, OWNER, 11);
  db.raw.prepare(`INSERT INTO value_point (owner_char_id, holder_kind, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk, escrow_isk,
    contracts_isk, items, priced, price_as_of) VALUES (?, 'char', ?, 1, 'hour', 1, 2, 3, 4, 5, 6, 7, NULL)`).run(OWNER, OWNER);
  db.failNext({ match: 'ADD COLUMN null_lines', code: 'internal' });
  await assert.rejects(openStore(db), { code: 'internal' });
  assert.equal(userVersion(db), 2);
  assert.equal(cols(db, 'value_point').some((x) => x.name === 'sell_items' || x.name === 'null_lines'), false, 'no part of v3 applied');
  assert.equal(count(db, 'market_order'), 1);
  assert.deepEqual({ ...(db.raw.prepare('SELECT items_isk, items, priced FROM value_point').get() as object) }, { items_isk: 1, items: 6, priced: 7 });
  await openStore(db);
  assert.equal(userVersion(db), LATEST);
  assert.deepEqual({ ...(db.raw.prepare('SELECT items, sell_items, null_lines FROM value_point').get() as object) }, { items: 6, sell_items: 0, null_lines: 0 });
  assert.equal(count(db, 'market_order'), 1);
});

test('v1 then v2 on one file: v1 has no is_corporation, v2 adds it as the last column, INTEGER NOT NULL DEFAULT 0', async () => {
  const db = new FakeDb();
  const m = migrations();
  assert.deepEqual(await db.migrate(m[0]!), { ran: true, from: 0, to: 1 });
  assert.equal(cols(db, 'market_order').some((c) => c.name === 'is_corporation'), false);
  assert.deepEqual(await db.migrate(m[1]!), { ran: true, from: 1, to: 2 });
  assert.equal(userVersion(db), 2);
  const c = cols(db, 'market_order').at(-1)! as { name: string; type: string; notnull: number; dflt_value: string | null; pk: number };
  assert.deepEqual([c.name, c.type, c.notnull, c.dflt_value, c.pk], ['is_corporation', 'INTEGER', 1, '0', 0]);
  const strict = new Map((db.raw.prepare('PRAGMA table_list').all() as { name: string; strict: number }[]).map((r) => [r.name, r.strict]));
  assert.equal(strict.get('market_order'), 1, 'still STRICT');
  assert.deepEqual(tables(db), [...LOCAL_TABLES.filter((t) => !['price_stage', 'stockpile', 'stockpile_item', 'hub_book', 'hub_price', 'hub_stage', 'watch_station', 'station_book'].includes(t)), ...ownedAt(2)].sort(), 'no table added or lost (price_stage comes with v4, the v5 tables with v5, the v6 tables with v6, the v7 tables with v7)');
});

test('v2 on a v1 file with rows keeps every row; old orders read is_corporation 0', async () => {
  const db = new FakeDb();
  await db.migrate(v1Only());
  seedOldAssets(db, OWNER, OWNER, [1, 2, 3]);
  insertOrder(db, OWNER, 11); insertOrder(db, OWNER, 12);
  db.raw.prepare("INSERT INTO meta VALUES ('first_run_done_at', '123')").run();
  await openStore(db); // the plugin's own path: every entry of migrations(), then the start-up statements
  assert.equal(userVersion(db), LATEST);
  assert.equal(count(db, 'asset'), 3);
  assert.deepEqual(db.raw.prepare('SELECT order_id, is_corporation, price FROM market_order ORDER BY order_id').all().map((r) => ({ ...r })),
    [{ order_id: 11, is_corporation: 0, price: 5.5 }, { order_id: 12, is_corporation: 0, price: 5.5 }]);
  assert.equal((db.raw.prepare("SELECT value FROM meta WHERE key = 'first_run_done_at'").get() as { value: string }).value, '123');
  db.deleteOwner(OWNER); // the host still knows market_order as owned after v2: an owner delete clears it
  assert.equal(count(db, 'market_order'), 0);
});

test('migrate twice is a no-op: every entry answers ran false at the latest version and the rows stay', async () => {
  const { db } = await openFresh();
  insertOrder(db, OWNER, 7);
  db.raw.prepare('UPDATE market_order SET is_corporation = 1').run();
  for (const m of migrations()) assert.deepEqual(await db.migrate(m), { ran: false, from: LATEST, to: LATEST }, `v${m.version}`);
  await openStore(db);
  assert.equal(userVersion(db), LATEST);
  assert.deepEqual({ ...db.raw.prepare('SELECT order_id, is_corporation FROM market_order').get() }, { order_id: 7, is_corporation: 1 });
});

test('open() creates the schema and sets user_version to the last migration', async () => {
  const { db } = await openFresh();
  assert.equal(userVersion(db), LATEST);
  assert.equal(userVersion(db), migrations().at(-1)!.version);
});

test('every table is in OWNED_TABLES or LOCAL_TABLES, and each list entry exists', async () => {
  const { db } = await openFresh();
  const expected = [...LOCAL_TABLES, ...OWNED_TABLES].sort();
  assert.deepEqual(tables(db), expected);
  assert.equal(new Set(expected).size, 35);
  assert.equal(LOCAL_TABLES.length, 16);
  assert.equal(OWNED_TABLES.length, 19);
});

test('every owned table: owner_char_id is INTEGER NOT NULL and the first column of the primary key', async () => {
  const { db } = await openFresh();
  for (const t of OWNED_TABLES) {
    const c = cols(db, t);
    const o = c.find((x) => x.name === 'owner_char_id');
    assert.ok(o, `${t} has owner_char_id`);
    assert.equal(o.type, 'INTEGER', t);
    assert.equal(o.notnull, 1, t);
    assert.equal(o.pk, 1, `${t}: owner_char_id is pk position 1`);
  }
});

test('C2: every owned table is STRICT with host-valid column types and at most 64 columns; no trigger, view or temp object exists', async () => {
  const { db } = await openFresh();
  const strict = new Map((db.raw.prepare('PRAGMA table_list').all() as { name: string; strict: number }[]).map((r) => [r.name, r.strict]));
  for (const t of OWNED_TABLES) {
    assert.equal(strict.get(t), 1, `${t} is STRICT`);
    const c = cols(db, t);
    assert.ok(c.length <= 64, `${t} has ${c.length} columns`);
    for (const x of c) assert.ok(['INT', 'INTEGER', 'REAL', 'TEXT', 'BLOB', 'ANY'].includes(x.type), `${t}.${x.name} has type ${x.type}`);
  }
  const other = db.raw.prepare("SELECT type, name FROM sqlite_master WHERE type IN ('trigger', 'view')").all();
  assert.deepEqual(other, []);
  // the DDL text itself: every owned CREATE TABLE ends in STRICT (a later version adds its owned tables the same way)
  const ddl = migrations().flatMap((m) => m.statements);
  for (const t of OWNED_TABLES) assert.match(ddl.find((s) => s.startsWith(`CREATE TABLE ${t} `))!, /\) STRICT$/, t);
});

test('no local table has an owner_char_id column', async () => {
  const { db } = await openFresh();
  for (const t of LOCAL_TABLES) assert.ok(!cols(db, t).some((c) => c.name === 'owner_char_id'), t);
});

test('asset keeps its three indexes and asset_stage the extra asset_stage_loc (P1-D5)', async () => {
  const { db } = await openFresh();
  const idx = (t: string, n: string) => (db.raw.prepare(`PRAGMA index_info(${n})`).all() as { name: string }[]).map((r) => r.name);
  const list = (t: string) => (db.raw.prepare(`PRAGMA index_list(${t})`).all() as { name: string }[]).map((r) => r.name);
  assert.ok(list('asset_stage').includes('asset_stage_loc'));
  assert.deepEqual(idx('asset_stage', 'asset_stage_loc'), ['owner_char_id', 'run_id', 'holder_id', 'location_id']);
  assert.deepEqual(idx('asset', 'asset_type'), ['type_id']);
  assert.deepEqual(idx('asset', 'asset_root'), ['root_id']);
  assert.deepEqual(idx('asset', 'asset_parent'), ['holder_id', 'parent_item_id']);
  assert.deepEqual(idx('structure', 'structure_sid'), ['structure_id']);
});

test('asset and asset_stage have the spec columns in order, asset_stage carries run_id and no tree columns', async () => {
  const { db } = await openFresh();
  assert.deepEqual(cols(db, 'asset').map((c) => c.name), ['owner_char_id', 'holder_kind', 'holder_id', 'item_id', 'type_id', 'quantity', 'location_id', 'location_type',
    'location_flag', 'is_singleton', 'is_copy', 'parent_item_id', 'root_id', 'root_type', 'depth']);
  assert.deepEqual(cols(db, 'asset_stage').map((c) => c.name), ['owner_char_id', 'run_id', 'holder_kind', 'holder_id', 'item_id', 'type_id', 'quantity',
    'location_id', 'location_type', 'location_flag', 'is_singleton', 'is_copy']);
  assert.deepEqual(cols(db, 'asset').filter((c) => c.pk).map((c) => c.name), ['owner_char_id', 'holder_id', 'item_id']);
  assert.deepEqual(cols(db, 'asset_stage').filter((c) => c.pk).map((c) => c.name), ['owner_char_id', 'run_id', 'holder_id', 'item_id']);
});

test('CHECK constraints of the spec hold: price_book id = 1, custom_price variant, structure state, value_point tier', async () => {
  const { db } = await openFresh();
  const bad = (sql: string) => assert.throws(() => db.raw.exec(sql), /CHECK/);
  bad("INSERT INTO price_book (id, source, next_due_at) VALUES (2, 'x', 0)");
  bad("INSERT INTO custom_price VALUES (34, 'weird', 1, 0)");
  bad('INSERT INTO custom_price VALUES (34, \'item\', -1, 0)');
  bad("INSERT INTO structure VALUES (1, 2, 'maybe', NULL, NULL, NULL, 0, 0)");
  bad("INSERT INTO value_point VALUES (1, 'char', 1, 0, 'week', 0, 0, 0, 0, 0, 0, 0, NULL, 0, 0, 0, 0, 0)");
});

test('open() twice on one database is a no-op: version stays the latest, no row is lost, no migrate re-runs', async () => {
  const { db } = await openFresh();
  seedOldAssets(db, OWNER, OWNER, [1, 2, 3]);
  db.raw.prepare("INSERT INTO meta VALUES ('first_run_done_at', '123')").run();
  const before = tables(db);
  await openStore(db);
  assert.equal(userVersion(db), LATEST);
  assert.deepEqual(tables(db), before);
  assert.equal((db.raw.prepare('SELECT count(*) AS n FROM asset').get() as { n: number }).n, 3);
  assert.equal((db.raw.prepare("SELECT value FROM meta WHERE key = 'first_run_done_at'").get() as { value: string }).value, '123');
});

test('a database already at the latest version is accepted by migrate without running the DDL again', async () => {
  const { db } = await openFresh();
  const m = v1Only();
  assert.deepEqual(await db.migrate({ version: m.version, statements: m.statements, owned: m.owned }), { ran: false, from: LATEST, to: LATEST });
  assert.equal(userVersion(db), LATEST);
});

test('a future migration appends an entry and leaves v1 to v6 alone: version 7 on top of 6', async () => {
  const { db } = await openFresh();
  seedOldAssets(db, OWNER, OWNER, [9]);
  // the owned list of a later version holds every owned table, the earlier ones included
  await db.migrate({ version: 7, statements: ['CREATE TABLE future_owned (owner_char_id INTEGER NOT NULL, x INTEGER, PRIMARY KEY (owner_char_id, x)) STRICT'],
    owned: [...migrations().at(-1)!.owned, { table: 'future_owned', column: 'owner_char_id' }] });
  assert.equal(userVersion(db), 7);
  assert.equal((db.raw.prepare('SELECT count(*) AS n FROM asset').get() as { n: number }).n, 1);
  await openStore(db); // an older plugin build opening a newer database must not downgrade or throw away data
  assert.equal(userVersion(db), 7);
});

test('v5 (T2.1): contract_item, three contract columns, two value_point columns, stockpile and stockpile_item, in that statement order', () => {
  const st = migrations()[4]!.statements;
  assert.equal(st.length, 9);
  assert.match(st[0]!, /^CREATE TABLE contract_item \(owner_char_id INTEGER NOT NULL, holder_id INTEGER NOT NULL, contract_id INTEGER NOT NULL, record_id INTEGER NOT NULL,/);
  assert.match(st[0]!, /PRIMARY KEY \(owner_char_id, holder_id, contract_id, record_id\)\) STRICT$/);
  assert.deepEqual(st.slice(1, 7), [
    'CREATE INDEX contract_item_cid ON contract_item (contract_id)',
    'ALTER TABLE contract ADD COLUMN items_tried_at INTEGER',
    'ALTER TABLE contract ADD COLUMN items_retry_at INTEGER',
    'ALTER TABLE contract ADD COLUMN items_note TEXT',
    'ALTER TABLE value_point ADD COLUMN contract_items INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE value_point ADD COLUMN contract_priced INTEGER NOT NULL DEFAULT 0',
  ]);
  assert.match(st[7]!, /^CREATE TABLE stockpile \(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, multiplier REAL NOT NULL DEFAULT 1, near_pct INTEGER NOT NULL DEFAULT 80,/);
  assert.match(st[8]!, /^CREATE TABLE stockpile_item \(stockpile_id INTEGER NOT NULL, type_id INTEGER NOT NULL, target INTEGER NOT NULL CHECK \(target >= 0\),/);
});

test('v5 on an empty file: v1 to v5 gives the new tables and columns; stockpile_item refuses target -1; stockpile name is unique', async () => {
  const { db } = await openFresh();
  assert.equal(userVersion(db), LATEST);
  assert.deepEqual(cols(db, 'contract_item').map((c) => c.name), ['owner_char_id', 'holder_id', 'contract_id', 'record_id', 'type_id', 'quantity', 'raw_quantity', 'is_included', 'is_singleton']);
  assert.deepEqual(cols(db, 'contract_item').filter((c) => c.pk).map((c) => c.name), ['owner_char_id', 'holder_id', 'contract_id', 'record_id']);
  assert.deepEqual(cols(db, 'contract').slice(-4).map((c) => c.name), ['items_state', 'items_tried_at', 'items_retry_at', 'items_note']);
  assert.deepEqual(cols(db, 'value_point').slice(-2).map((c) => c.name), ['contract_items', 'contract_priced']);
  const list = (db.raw.prepare('PRAGMA index_info(contract_item_cid)').all() as { name: string }[]).map((r) => r.name);
  assert.deepEqual(list, ['contract_id']);
  assert.deepEqual(cols(db, 'stockpile').map((c) => c.name), ['id', 'name', 'multiplier', 'near_pct', 'places', 'count_jobs', 'count_sell_orders', 'count_buy_orders', 'updated_at']);
  assert.deepEqual(cols(db, 'stockpile_item').map((c) => c.name), ['stockpile_id', 'type_id', 'target']);
  db.raw.prepare("INSERT INTO stockpile (id, name, places, updated_at) VALUES (1, 'Ammo', '[]', 1)").run();
  assert.deepEqual({ ...db.raw.prepare('SELECT multiplier, near_pct, count_jobs, count_sell_orders, count_buy_orders FROM stockpile').get() as object },
    { multiplier: 1, near_pct: 80, count_jobs: 1, count_sell_orders: 0, count_buy_orders: 0 });
  assert.throws(() => db.raw.prepare("INSERT INTO stockpile (id, name, places, updated_at) VALUES (2, 'Ammo', '[]', 1)").run(), /UNIQUE/);
  assert.throws(() => db.raw.prepare('INSERT INTO stockpile_item VALUES (1, 34, -1)').run(), /CHECK/);
  db.raw.prepare('INSERT INTO stockpile_item VALUES (1, 34, 0)').run();
});

test('RF2: a v4 file with rows in every table migrates to v5 with equal row counts; old points read contract counts 0; old contracts read none and NULL', async () => {
  const db = new FakeDb();
  const m = migrations();
  for (const x of m.slice(0, 4)) await db.migrate(x);
  assert.equal(userVersion(db), 4);
  const v4Tables = tables(db);
  assert.ok(!v4Tables.includes('contract_item') && !v4Tables.includes('stockpile'));
  const h = { db };
  for (const id of [OWNER, OWNER + 1]) fillOwned(h, id, ownedAt(4));
  db.raw.prepare("INSERT OR IGNORE INTO meta VALUES ('first_run_done_at', '1')").run();
  db.raw.prepare("INSERT OR IGNORE INTO price_book (id, source, next_due_at) VALUES (1, 'esi_average', 0)").run();
  db.raw.prepare('INSERT OR IGNORE INTO price VALUES (34, 1, 2)').run();
  db.raw.prepare('INSERT OR IGNORE INTO price_stage VALUES (34, 1, 2)').run();
  db.raw.prepare("INSERT OR IGNORE INTO custom_price VALUES (34, 'item', 9.5, 1)").run();
  db.raw.prepare("INSERT OR IGNORE INTO place_name VALUES (60003760, 'Home', NULL, 1)").run();
  db.raw.prepare("INSERT OR IGNORE INTO saved_filter VALUES (1, 'items', 'Pair', '{}', 1)").run();
  db.raw.prepare("INSERT OR IGNORE INTO saved_scope VALUES (1, 'Mine', 1)").run();
  db.raw.prepare("INSERT OR IGNORE INTO ui_state VALUES ('k', 'v')").run();
  db.raw.prepare("UPDATE value_point SET contracts_isk = 5").run();
  db.raw.prepare("UPDATE contract SET items_state = 'none'").run();
  const before = Object.fromEntries(v4Tables.map((t) => [t, count(db, t)]));
  for (const t of v4Tables) assert.ok(before[t]! > 0, `precondition: ${t} holds a row`);
  assert.deepEqual(await db.migrate(m[4]!), { ran: true, from: 4, to: 5 });
  assert.equal(userVersion(db), 5);
  for (const t of v4Tables) assert.equal(count(db, t), before[t], t);
  assert.equal(count(db, 'contract_item'), 0);
  assert.equal(count(db, 'stockpile'), 0);
  const pts = db.raw.prepare('SELECT contract_items, contract_priced, contracts_isk FROM value_point').all().map((r) => ({ ...r }));
  assert.equal(pts.length, 2);
  for (const p of pts) assert.deepEqual(p, { contract_items: 0, contract_priced: 0, contracts_isk: 5 });
  const cs = db.raw.prepare('SELECT items_state, items_tried_at, items_retry_at, items_note FROM contract').all();
  assert.equal(cs.length, 2);
  for (const c of cs) assert.deepEqual({ ...c }, { items_state: 'none', items_tried_at: null, items_retry_at: null, items_note: null });
  await openStore(db); // the plugin's own path afterwards: only v6 is pending (the v5 entry answers ran false); the start-up statements run
  assert.equal(userVersion(db), LATEST);
  assert.equal(count(db, 'contract'), before.contract);
});

test('open() start-up: every owner\'s stage is cleared, the price book row is seeded once', async () => {
  const { db } = await openFresh();
  const ins = db.raw.prepare("INSERT INTO asset_stage VALUES (?, 5, 'char', ?, ?, 34, 1, 1, 'station', 'Hangar', 0, 0)");
  ins.run(OWNER, OWNER, 1); ins.run(OWNER + 1, OWNER + 1, 2);
  db.raw.prepare("UPDATE price_book SET next_due_at = 777, fails = 3 WHERE id = 1").run();
  db.raw.prepare('INSERT INTO price_stage VALUES (34, 1, 2)').run();
  await openStore(db);
  assert.equal((db.raw.prepare('SELECT count(*) AS n FROM asset_stage').get() as { n: number }).n, 0);
  assert.equal((db.raw.prepare('SELECT count(*) AS n FROM price_stage').get() as { n: number }).n, 0, 'a price stage left by a failed run goes too');
  const pb = db.raw.prepare('SELECT * FROM price_book').all() as Record<string, unknown>[];
  assert.equal(pb.length, 1);
  assert.equal(pb[0]!.id, 1);
  assert.equal(pb[0]!.next_due_at, 777, 'INSERT OR IGNORE keeps the existing row');
  assert.equal(pb[0]!.fails, 3);
});

test('open() on a new database seeds price_book (1, esi_average, next_due_at 0)', async () => {
  const { db } = await openFresh();
  const pb = db.raw.prepare('SELECT * FROM price_book').get() as Record<string, unknown>;
  assert.equal(pb.id, 1);
  assert.equal(pb.source, 'esi_average');
  assert.equal(pb.next_due_at, 0);
  assert.equal(pb.fails, 0);
  assert.equal(pb.entries, 0);
});

test('open() on a database that is down rejects with the port code (S41 "cannot open")', async () => {
  const db = new FakeDb();
  db.down = true;
  await assert.rejects(openStore(db), { code: 'unavailable' });
});

test('open() leaves the schema untouched when a migration is rejected: nothing half-made', async () => {
  const db = new FakeDb();
  db.failNext({ match: /CREATE TABLE/, code: 'internal' });
  await assert.rejects(openStore(db), { code: 'internal' });
  assert.deepEqual(tables(db), []);
  assert.equal(userVersion(db), 0);
});

test('v6 is never edited once shipped: its statements are byte-identical to the pinned v6 (frozen like v1 and v5)', () => {
  const v6 = migrations()[5]!;
  assert.equal(v6.statements.length, 3);
  assert.equal(createHash('sha256').update(JSON.stringify(v6.statements)).digest('hex'), '580e531f7df403fd8799045ee7394069c7a1e66ad9a32d3e2293f570d248e65f');
});

test('v7 (M4 P0-D10): hub tables, watched stations and station book are local, blueprint is owned STRICT with the owner column leading the key', async () => {
  const v7 = migrations()[6]!;
  assert.ok(v7.statements.every((x) => /^(CREATE TABLE|CREATE INDEX)/.test(x)), 'additive: no ALTER, DROP or UPDATE');
  for (const t of ['hub_book', 'hub_price', 'hub_stage', 'watch_station', 'station_book']) assert.ok(LOCAL_TABLES.includes(t as never), t);
  assert.ok(OWNED_TABLES.includes('blueprint'));
  const { db } = await openFresh();
  assert.deepEqual(cols(db, 'blueprint').map((c) => c.name), ['owner_char_id', 'holder_kind', 'holder_id', 'item_id', 'type_id', 'location_id', 'location_flag', 'quantity', 'me', 'te', 'runs']);
  assert.deepEqual(cols(db, 'blueprint').filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name), ['owner_char_id', 'holder_kind', 'holder_id', 'item_id']);
  assert.deepEqual(cols(db, 'hub_price').filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name), ['hub', 'type_id']);
  assert.deepEqual(cols(db, 'station_book').filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name), ['location_id', 'type_id']);
  const nullable = (t: string) => cols(db, t).filter((c) => c.notnull === 0 && c.pk === 0).map((c) => c.name);
  assert.deepEqual(nullable('hub_price'), ['sell', 'buy']);
  assert.deepEqual(nullable('station_book'), ['best_sell', 'best_buy']);
  db.raw.prepare('INSERT INTO hub_book (id, version, built_at, next_build_at, fetched_at) VALUES (1, ?, 1, 2, 3)').run('v1');
  assert.throws(() => db.raw.prepare("INSERT INTO hub_book (id, version, built_at, next_build_at, fetched_at) VALUES (2, 'v', 1, 2, 3)").run(), /CHECK/);
  assert.throws(() => db.raw.prepare("INSERT INTO watch_station VALUES (60000001, 'bogus', 10000001, 1)").run(), /CHECK/);
  db.raw.prepare("INSERT INTO watch_station VALUES (60000001, 'station', 10000001, 1)").run();
  db.raw.prepare("INSERT INTO blueprint VALUES (?, 'char', ?, 5, 1000, 60000001, 'Hangar', 1, 10, 20, -1)").run(OWNER, OWNER);
  assert.throws(() => db.raw.prepare("INSERT INTO blueprint VALUES (?, 'char', ?, 5, 1000, 60000001, 'Hangar', 1, 10, 20, -1)").run(OWNER, OWNER), /UNIQUE|PRIMARY/);
});
