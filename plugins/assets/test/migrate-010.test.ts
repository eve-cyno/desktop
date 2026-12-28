import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeDb } from './fakes/db.js';
import { LOCAL_TABLES, OWNED_TABLES, migrations, type Migration } from '../src/store/schema.js';
import { openStore } from '../src/store/store.js';
import { OWNER, seedOldAssets } from './store-util.js';
import { normalizeWorthPrefs } from '../src/pages/worth-page.js';
import { fillOwned } from './helpers/removal-world.js';

// The 0.1.0 migration rule: the store at git tag desktop-v0.1.0 is v5. The fixture holds its v1-v5 statements and owned lists
// as that tag ships them (extracted once with `git show`); the stores below are built from it, never from the current schema code.
// build/test/ -> the plugin root; the fixture stays in test/fixtures (a JSON file is not compiled).
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fixture = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'schema-0.1.0.json'), 'utf8')) as { _header: string; migrations: Migration[] };
const released = fixture.migrations;
const userVersion = (db: FakeDb) => (db.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
const tableNames = (db: FakeDb) => (db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'evecyno_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
const NEW_V7 = ['blueprint', 'hub_book', 'hub_price', 'hub_stage', 'station_book', 'watch_station'];
const count = (db: FakeDb, t: string) => (db.raw.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
/** One checksum per table: the rows as JSON, sorted, hashed. */
function digest(db: FakeDb, t: string): string {
  const rows = db.raw.prepare(`SELECT * FROM ${t}`).all().map((r) => JSON.stringify(r)).sort();
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}
const snapshot = (db: FakeDb, names: string[]) => Object.fromEntries(names.map((t) => [t, { n: count(db, t), sum: digest(db, t) }]));

/** The 0.1.0 store with rows in every owned and local table (two synthetic characters). */
async function v5Store(): Promise<FakeDb> {
  const db = new FakeDb();
  for (const m of released) await db.migrate(m);
  assert.equal(userVersion(db), 5);
  for (const id of [OWNER, OWNER + 1]) fillOwned({ db }, id, released[4]!.owned.map((o) => o.table));
  const sql = (s: string) => db.raw.prepare(s).run();
  sql("INSERT OR IGNORE INTO meta VALUES ('first_run_done_at', '1')");
  sql("INSERT OR IGNORE INTO price_book (id, source, next_due_at) VALUES (1, 'esi_average', 0)");
  sql('INSERT OR IGNORE INTO price VALUES (34, 1, 2)');
  sql('INSERT OR IGNORE INTO price_stage VALUES (34, 1, 2)');
  sql("INSERT OR IGNORE INTO custom_price VALUES (34, 'item', 9.5, 1)");
  sql("INSERT OR IGNORE INTO place_name VALUES (60003760, 'Home', NULL, 1)");
  sql("INSERT OR IGNORE INTO saved_filter VALUES (1, 'items', 'Pair', '{}', 1)");
  sql("INSERT OR IGNORE INTO saved_scope VALUES (1, 'Mine', 1)");
  sql("INSERT OR IGNORE INTO ui_state VALUES ('k', 'v')");
  sql("INSERT INTO stockpile (id, name, places, updated_at) VALUES (1, 'Ammo', '[]', 1)");
  sql('INSERT INTO stockpile_item VALUES (1, 34, 100)');
  return db;
}

test('FT migrate-010 guard: v1 to v5 are the released text and owned lists, byte for byte; the fixture names its tag', () => {
  assert.match(fixture._header, /desktop-v0\.1\.0/);
  assert.deepEqual(released.map((m) => m.version), [1, 2, 3, 4, 5]);
  assert.deepEqual(migrations().slice(0, 5), released);
});

test('FT migrate-010 guard: v6 is appended, additive and STRICT; corp_link and corp_division are owned, owner first, in the owned list of v6 (not blueprint, which is v7)', () => {
  const m = migrations();
  assert.deepEqual(m.map((x) => x.version), [1, 2, 3, 4, 5, 6, 7]);
  const v6 = m[5]!;
  assert.deepEqual(v6.owned, OWNED_TABLES.filter((t) => t !== 'blueprint').map((table) => ({ table, column: 'owner_char_id' })));
  assert.deepEqual(m[6]!.owned, OWNED_TABLES.map((table) => ({ table, column: 'owner_char_id' })));
  assert.ok(OWNED_TABLES.includes('corp_link' as never) && OWNED_TABLES.includes('corp_division' as never));
  assert.ok(!LOCAL_TABLES.includes('corp_link' as never));
  assert.equal(v6.statements.filter((s) => /^CREATE TABLE/.test(s)).length, 2);
  assert.ok(v6.statements.every((s) => /^(CREATE TABLE|CREATE INDEX)/.test(s)), 'no ALTER, DROP or UPDATE: nothing existing changes');
  for (const s of v6.statements.filter((x) => /^CREATE TABLE/.test(x))) assert.match(s, /\) STRICT$/);
  assert.match(v6.statements[0]!, /^CREATE TABLE corp_link \(owner_char_id INTEGER NOT NULL, corporation_id INTEGER NOT NULL, is_reader INTEGER NOT NULL DEFAULT 0,/);
  assert.match(v6.statements[0]!, /PRIMARY KEY \(owner_char_id, corporation_id\)\) STRICT$/);
  assert.match(v6.statements[1]!, /^CREATE TABLE corp_division \(owner_char_id INTEGER NOT NULL, corporation_id INTEGER NOT NULL, kind TEXT NOT NULL CHECK \(kind IN \('hangar','wallet'\)\),/);
  assert.match(v6.statements[1]!, /PRIMARY KEY \(owner_char_id, corporation_id, kind, division\)\) STRICT$/);
});

test('MIG-010-a: a 0.1.0 store (v5) with M1 and M2 rows in every table migrates to v7, keeps every row, and the new tables are empty', async () => {
  const db = await v5Store();
  const old = tableNames(db);
  assert.equal(old.length, 27);
  for (const t of old) assert.ok(count(db, t) > 0, `precondition: ${t} holds a row`);
  const before = snapshot(db, old);
  await openStore(db); // the plugin's own path: every pending entry of migrations(), then the start-up statements
  assert.equal(userVersion(db), 7);
  // the start-up statements clear the stage and seed the price book; those are the only rows allowed to differ, and they are checked on their own
  const after = snapshot(db, old);
  for (const t of old.filter((x) => x !== 'asset_stage' && x !== 'price_stage')) assert.deepEqual(after[t], before[t], t);
  assert.equal(count(db, 'asset_stage'), 0, 'the stages are cleared by the start-up, as on any open');
  assert.equal(count(db, 'price_stage'), 0);
  assert.equal(count(db, 'corp_link'), 0);
  assert.equal(count(db, 'corp_division'), 0);
  for (const t of NEW_V7) assert.equal(count(db, t), 0, t);
  assert.deepEqual(tableNames(db), [...old, 'corp_division', 'corp_link', ...NEW_V7].sort());
  // A 0.1.0 store has no `worth:of` row, and Worth reads that as Both
  assert.equal(count(db, 'ui_state') >= 0 && (db.raw.prepare("SELECT count(*) AS n FROM ui_state WHERE key = 'worth:of'").get() as { n: number }).n, 0);
  assert.equal(normalizeWorthPrefs(null, null, undefined).of, 'both');
  db.raw.prepare("INSERT INTO corp_link (owner_char_id, corporation_id) VALUES (1, 2)").run();
  assert.throws(() => db.raw.prepare("INSERT INTO corp_division VALUES (1, 2, 'bogus', 1, NULL)").run(), /CHECK/);
});

test('MIG-010-a (direct): migrate(v6) on the v5 file runs once, from 5 to 6, and keeps every row without the start-up statements', async () => {
  const db = await v5Store();
  const old = tableNames(db);
  const before = snapshot(db, old);
  assert.deepEqual(await db.migrate(migrations()[5]!), { ran: true, from: 5, to: 6 });
  assert.deepEqual(snapshot(db, old), before);
  assert.deepEqual(await db.migrate(migrations()[5]!), { ran: false, from: 6, to: 6 });
  assert.deepEqual(await db.migrate(migrations()[6]!), { ran: true, from: 6, to: 7 });
  assert.deepEqual(snapshot(db, old), before);
  const strict = new Map((db.raw.prepare('PRAGMA table_list').all() as { name: string; strict: number }[]).map((r) => [r.name, r.strict]));
  assert.equal(strict.get('corp_link'), 1);
  assert.equal(strict.get('corp_division'), 1);
  assert.equal(strict.get('blueprint'), 1);
});

test('MIG-010-d: a v6 store with corporation rows migrates to v7 and keeps every row, corp_link and corp_division included', async () => {
  const db = await v5Store();
  await db.migrate(migrations()[5]!);
  db.raw.prepare('INSERT INTO corp_link (owner_char_id, corporation_id, is_reader, roles) VALUES (?, 77, 1, ?)').run(OWNER, '["Director"]');
  db.raw.prepare("INSERT INTO corp_division (owner_char_id, corporation_id, kind, division, name) VALUES (?, 77, 'hangar', 1, 'Division A')").run(OWNER);
  const names = tableNames(db);
  assert.equal(userVersion(db), 6);
  const before = snapshot(db, names);
  await openStore(db);
  assert.equal(userVersion(db), 7);
  const after = snapshot(db, names);
  for (const t of names.filter((x) => x !== 'asset_stage' && x !== 'price_stage')) assert.deepEqual(after[t], before[t], t);
  assert.equal(count(db, 'corp_link'), 1);
  assert.equal(count(db, 'corp_division'), 1);
  for (const t of NEW_V7) assert.equal(count(db, t), 0, t);
  // an owner wipe empties blueprint with the other owned rows and leaves the hub and station tables alone
  db.raw.prepare("INSERT INTO blueprint VALUES (?, 'char', ?, 5, 1000, 60000001, 'Hangar', 1, 10, 20, -1)").run(OWNER, OWNER);
  db.raw.prepare("INSERT INTO hub_price VALUES ('jita', 34, 5.5, NULL, 10, 0, 1)").run();
  db.raw.prepare("INSERT INTO watch_station VALUES (60000001, 'station', 10000001, 1)").run();
  db.deleteOwner(OWNER);
  assert.equal(count(db, 'blueprint'), 0);
  assert.equal(count(db, 'hub_price'), 1);
  assert.equal(count(db, 'watch_station'), 1);
});

test('MIG-010-a: a Privacy revoke of Characters (the host owner wipe) still empties the corporation rows; local rows stay', async () => {
  const db = await v5Store();
  await openStore(db);
  db.raw.prepare('INSERT INTO corp_link (owner_char_id, corporation_id, is_reader) VALUES (?, 77, 1)').run(OWNER);
  db.raw.prepare("INSERT INTO corp_division (owner_char_id, corporation_id, kind, division, name) VALUES (?, 77, 'hangar', 1, 'Division A')").run(OWNER);
  const local = snapshot(db, [...LOCAL_TABLES]);
  db.deleteOwner(OWNER);
  assert.equal((db.raw.prepare('SELECT count(*) AS n FROM corp_link WHERE owner_char_id = ?').get(OWNER) as { n: number }).n, 0);
  assert.equal((db.raw.prepare('SELECT count(*) AS n FROM corp_division WHERE owner_char_id = ?').get(OWNER) as { n: number }).n, 0);
  assert.deepEqual(snapshot(db, [...LOCAL_TABLES]), local);
});

test('MIG-010-b: a v1 store with rows runs v2 to v7 and keeps them', async () => {
  const db = new FakeDb();
  await db.migrate(released[0]!);
  seedOldAssets(db, OWNER, OWNER, [1, 2, 3]);
  db.raw.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, price, is_buy, volume_remain, volume_total, state,
    first_seen_at, last_seen_at) VALUES (?, ?, 11, 34, 60003760, 5.5, 0, 10, 10, 'active', 1, 2)`).run(OWNER, OWNER);
  db.raw.prepare("INSERT INTO meta VALUES ('first_run_done_at', '123')").run();
  const names = ['asset', 'market_order', 'meta'];
  const before = snapshot(db, names);
  await openStore(db);
  assert.equal(userVersion(db), 7);
  assert.equal(count(db, 'asset'), 3);
  assert.equal(count(db, 'corp_link'), 0);
  assert.equal(count(db, 'corp_division'), 0);
  // market_order gained is_corporation in v2, so its rows differ by that column only
  assert.deepEqual(snapshot(db, ['asset', 'meta']), { asset: before.asset, meta: before.meta });
  assert.deepEqual({ ...db.raw.prepare('SELECT order_id, price, is_corporation FROM market_order').get() }, { order_id: 11, price: 5.5, is_corporation: 0 });
});

test('MIG-010-c: no file (a fresh profile, or one that never opened the plugin) goes to v7 with all 35 tables', async () => {
  const db = new FakeDb();
  await openStore(db);
  assert.equal(userVersion(db), 7);
  assert.deepEqual(tableNames(db), [...LOCAL_TABLES, ...OWNED_TABLES].sort());
  assert.equal(tableNames(db).length, 35);
});

test('a failed v6 on a v5 file: openStore rejects, user_version stays 5, every row stays; the next open reaches v7', async () => {
  const db = await v5Store();
  const old = tableNames(db);
  const before = snapshot(db, old);
  db.failNext({ match: 'CREATE TABLE corp_division', code: 'internal' });
  await assert.rejects(openStore(db), { code: 'internal' });
  assert.equal(userVersion(db), 5);
  assert.deepEqual(tableNames(db), old, 'nothing of v6 applied');
  assert.deepEqual(snapshot(db, old), before);
  await openStore(db);
  assert.equal(userVersion(db), 7);
});

test('a failed v7 on a v6 file: openStore rejects, user_version stays 6, every row stays; the next open reaches v7', async () => {
  const db = await v5Store();
  await db.migrate(migrations()[5]!);
  const old = tableNames(db);
  const before = snapshot(db, old);
  db.failNext({ match: 'CREATE TABLE blueprint', code: 'internal' });
  await assert.rejects(openStore(db), { code: 'internal' });
  assert.equal(userVersion(db), 6);
  assert.deepEqual(tableNames(db), old, 'nothing of v7 applied');
  assert.deepEqual(snapshot(db, old), before);
  await openStore(db);
  assert.equal(userVersion(db), 7);
});
