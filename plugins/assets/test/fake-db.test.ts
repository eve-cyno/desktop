import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeDb } from './fakes/db.js';

// The store fake is an adapter over the REAL engine of packages/store-core (guard, caps, keyset, owned rules). The engine's own rules are tested
// there (packages/store-core/test); these tests pin what the plugin relies on (codes, message prefixes, the cursor contract) and the adapter's hooks.
const bad = { code: 'bad_params' };
const T1 = ['CREATE TABLE t (a INTEGER NOT NULL, b TEXT, PRIMARY KEY (a))'];

async function withTable(opts: ConstructorParameters<typeof FakeDb>[0] = {}, extra: string[] = []) {
  const db = new FakeDb(opts);
  await db.migrate({ version: 1, statements: [...T1, ...extra], owned: [] });
  return db;
}
const q = (db: FakeDb, sql: string, params?: (number | string | null)[], more: { limit?: number; keyset?: string[]; cursor?: string } = {}) => db.query({ sql, params, ...more });
const w = (db: FakeDb, ...sql: string[]) => db.write({ statements: sql.map((s) => ({ sql: s })) });
const userVersion = (db: FakeDb) => (db.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
const tables = (db: FakeDb) => (db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'evecyno_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);

// ---- the real guard
test('guard: a refused statement is bad_params with a guard: message, in query, write and migrate', async () => {
  const db = await withTable();
  const attach = "ATTACH DATABASE ':memory:' AS x";
  await assert.rejects(q(db, attach), { ...bad, message: /^guard:/ });
  await assert.rejects(w(db, attach), { ...bad, message: /^guard:/ });
  await assert.rejects(db.migrate({ version: 2, statements: [attach], owned: [] }), { ...bad, message: /^guard:/ });
  await assert.rejects(q(db, 'PRAGMA writable_schema = 1'), bad);
  await assert.rejects(q(db, 'CREATE TABLE n (a)'), bad);
  await assert.rejects(w(db, 'CREATE TABLE n (a)'), bad);
  await assert.rejects(w(db, 'COMMIT'), bad);
  assert.deepEqual(tables(db), ['t']);
});
test('guard: more than one statement in one entry is refused; a write that fails rolls back whole', async () => {
  const db = await withTable();
  await assert.rejects(w(db, "INSERT INTO t VALUES (1, 'a'); INSERT INTO t VALUES (2, 'b')"), { ...bad, message: /^guard:/ });
  await assert.rejects(w(db, "INSERT INTO t VALUES (1, 'a')", "INSERT INTO t VALUES (1, 'dup')"), bad);
  assert.equal((await q(db, 'SELECT count(*) FROM t')).rows[0][0], 0);
  await w(db, "INSERT INTO t VALUES (5, 'ok')"); // the connection is usable after the rollback
});
test('guard: query is read only; WITH RECURSIVE is allowed in query and write', async () => {
  const db = await withTable();
  const cte = 'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 5) ';
  assert.deepEqual((await q(db, cte + 'SELECT sum(n) FROM r')).rows, [[15]]);
  assert.deepEqual((await w(db, cte + 'INSERT INTO t (a) SELECT n FROM r')).changes, [5]);
  await assert.rejects(q(db, 'DELETE FROM t'), bad);
  assert.equal((await q(db, 'SELECT count(*) FROM t')).rows[0][0], 5);
});

// ---- migrate
test('migrate: runs when user_version < version and answers { ran, from, to }; a no-op otherwise', async () => {
  const db = new FakeDb();
  assert.deepEqual(await db.migrate({ version: 3, statements: T1, owned: [] }), { ran: true, from: 0, to: 3 });
  assert.equal(userVersion(db), 3);
  assert.deepEqual(await db.migrate({ version: 2, statements: ['CREATE TABLE never (a)'], owned: [] }), { ran: false, from: 3, to: 3 });
  assert.deepEqual(tables(db), ['t']);
});
test('migrate: one transaction; a failing statement rolls everything back and throws bad_params', async () => {
  const db = new FakeDb();
  await assert.rejects(db.migrate({ version: 1, statements: ['CREATE TABLE a (x INTEGER)', 'CREATE TABLE a (x INTEGER)'], owned: [] }), bad);
  assert.deepEqual(tables(db), []);
  assert.equal(userVersion(db), 0);
});
test('migrate: an owned table must be STRICT (owned: prefix), its owner column INTEGER and the first column of an index; a failed check rolls back', async () => {
  const run = (ddl: string[], column = 'c') => new FakeDb().migrate({ version: 1, statements: ddl, owned: [{ table: 'o', column }] });
  await run(['CREATE TABLE o (c INTEGER NOT NULL, d TEXT, PRIMARY KEY (c, d)) STRICT']);
  await run(['CREATE TABLE o (id INTEGER NOT NULL PRIMARY KEY, c INTEGER NOT NULL) STRICT', 'CREATE INDEX o_c ON o(c, id)']);
  const owned = { ...bad, message: /^owned:/ };
  await assert.rejects(run(['CREATE TABLE o (c INTEGER NOT NULL, d TEXT, PRIMARY KEY (c, d))']), { ...owned, message: /must be STRICT/ });
  await assert.rejects(run(['CREATE TABLE o (id INTEGER NOT NULL PRIMARY KEY) STRICT']), owned); // missing column
  await assert.rejects(run(['CREATE TABLE zz (c INTEGER NOT NULL PRIMARY KEY) STRICT']), owned); // missing table
  await assert.rejects(run(['CREATE TABLE o (c TEXT NOT NULL PRIMARY KEY) STRICT']), owned); // wrong type
  await assert.rejects(run(['CREATE TABLE o (id INTEGER NOT NULL PRIMARY KEY, c INTEGER NOT NULL) STRICT']), owned); // in no key
  await assert.rejects(run(['CREATE TABLE o (id INTEGER NOT NULL, c INTEGER NOT NULL, PRIMARY KEY (id, c)) STRICT']), owned); // second of the key
  const db = new FakeDb();
  await assert.rejects(db.migrate({ version: 1, statements: ['CREATE TABLE o (c INTEGER NOT NULL PRIMARY KEY)'], owned: [{ table: 'o', column: 'c' }] }), owned);
  assert.deepEqual(tables(db), []);
  assert.equal(userVersion(db), 0);
});

// ---- query: the cursor contract
async function filled(rows: number, opts: ConstructorParameters<typeof FakeDb>[0] = {}) {
  const db = await withTable(opts);
  await w(db, `WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < ${rows}) INSERT INTO t (a, b) SELECT n, 'row ' || n FROM r`);
  return db;
}
test('query: columns plus rows as arrays; positional params; more is false and cursor null when the result fits', async () => {
  const db = await withTable();
  await w(db, "INSERT INTO t VALUES (1, 'a')", 'INSERT INTO t VALUES (2, NULL)');
  assert.deepEqual(await q(db, 'SELECT a, b FROM t WHERE a >= ?1 ORDER BY a', [1]), { columns: ['a', 'b'], rows: [[1, 'a'], [2, null]], more: false, cursor: null });
});
test('query without keyset: stops at the limit and answers more: true with cursor: null (the plain read never continues)', async () => {
  const db = await filled(25);
  const r = await q(db, 'SELECT a FROM t ORDER BY a', undefined, { limit: 10 });
  assert.equal(r.rows.length, 10);
  assert.equal(r.more, true);
  assert.equal(r.cursor, null);
});
test('query without keyset: the default limit is 10 000 rows', async () => {
  const db = await filled(10_001);
  const r = await q(db, 'SELECT a FROM t');
  assert.equal(r.rows.length, 10_000);
  assert.deepEqual([r.more, r.cursor], [true, null]);
});
test('query with keyset: the cursor continues page by page to the end, no row is lost or repeated', async () => {
  const db = await filled(25);
  const seen: unknown[] = [];
  let cursor: string | undefined;
  let pages = 0;
  for (;;) {
    const r = await q(db, 'SELECT a, b FROM t', undefined, { limit: 10, keyset: ['a'], ...(cursor ? { cursor } : {}) });
    seen.push(...r.rows.map((x) => x[0]));
    pages++;
    if (!r.more) { assert.equal(r.cursor, null); break; }
    assert.equal(typeof r.cursor, 'string');
    cursor = r.cursor as string;
  }
  assert.equal(pages, 3);
  assert.deepEqual(seen, Array.from({ length: 25 }, (_, i) => i + 1));
});
test('query: a page stops at 1 MiB with more: true; one value over 1 MiB is too_large; a cursor of another query is bad_params (cursor:)', async () => {
  const db = await withTable();
  await w(db, 'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 30) INSERT INTO t (a, b) SELECT n, hex(zeroblob(50000)) FROM r');
  const page = await q(db, 'SELECT a, b FROM t', undefined, { keyset: ['a'] });
  assert.equal(page.more, true);
  assert.ok(page.rows.length >= 5 && page.rows.length < 30, `rows per 1 MiB page: ${page.rows.length}`);
  assert.ok(JSON.stringify(page.rows).length <= 1024 * 1024 + 2000);
  await assert.rejects(q(db, 'SELECT a FROM t', undefined, { keyset: ['a'], cursor: page.cursor as string }), { ...bad, message: /^cursor:/ });
  await assert.rejects(q(db, 'SELECT a FROM t', undefined, { cursor: 'nope' }), bad); // cursor needs keyset
  await assert.rejects(w(db, 'UPDATE t SET b = hex(zeroblob(600000)) WHERE a = 1'), { code: 'too_large' }); // a value is at most 1 MiB
  await w(db, 'UPDATE t SET b = hex(zeroblob(300000)) WHERE a = 1');
  await assert.rejects(q(db, 'SELECT b, b AS c FROM t WHERE a = 1'), { code: 'too_large' }); // one row over 1 MiB cannot be paged
});
test('query with keyset: a NULL key, a key that is not an output column and duplicate column names are refused (cursor:)', async () => {
  const db = await filled(3);
  await w(db, 'INSERT INTO t (a) VALUES (99)');
  await assert.rejects(q(db, 'SELECT a, b FROM t', undefined, { keyset: ['b'] }), { ...bad, message: /^cursor:/ });
  await assert.rejects(q(db, 'SELECT a FROM t', undefined, { keyset: ['nope'] }), { ...bad, message: /^cursor:/ });
  await assert.rejects(q(db, 'SELECT a, a FROM t', undefined, { keyset: ['a'] }), { ...bad, message: /^cursor:/ });
});

// ---- write
test('write: each statement in one transaction; changes per statement; params bound', async () => {
  const db = await withTable();
  const r = await db.write({ statements: [{ sql: 'INSERT INTO t VALUES (?1, ?2)', params: [1, 'a'] }, { sql: 'INSERT INTO t VALUES (?, ?)', params: [2, 'b'] }, { sql: "UPDATE t SET b = 'z'" }] });
  assert.deepEqual(r.changes, [1, 1, 2]);
  assert.deepEqual((await q(db, 'SELECT b FROM t ORDER BY a')).rows, [['z'], ['z']]);
});
test('write: params over paramsCapBytes (the host IPC cap) are bad_params and nothing runs', async () => {
  const db = await withTable({ paramsCapBytes: 100 });
  await assert.rejects(db.write({ statements: [{ sql: 'INSERT INTO t VALUES (1, ?)', params: ['x'.repeat(500)] }] }), bad);
  assert.equal((await q(db, 'SELECT count(*) FROM t')).rows[0][0], 0);
});
test('write: past the quota is too_large and rolls back; usage reports the quota in bytes', async () => {
  const db = await withTable({ quotaBytes: 64 * 1024 });
  const ins = 'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 200) INSERT INTO t (a, b) SELECT n, zeroblob(2000) FROM r';
  await assert.rejects(w(db, ins), { code: 'too_large' });
  assert.equal((await q(db, 'SELECT count(*) FROM t')).rows[0][0], 0);
  const u = await db.usage();
  assert.equal(u.quotaBytes, 64 * 1024);
  assert.ok(u.bytes <= u.quotaBytes && u.bytes > 0);
});

test('write, query, migrate: the request reaches the engine as received, so a field the host does not know is bad_params and nothing runs', async () => {
  const db = await withTable();
  const extra = { statements: [{ sql: "INSERT INTO t VALUES (1, 'a')" }], name: 'assets.swap' };
  await assert.rejects(db.write(extra as never), { ...bad, message: /unknown field name/ });
  await assert.rejects(db.write({ statements: [{ sql: "INSERT INTO t VALUES (2, 'b')", note: 'x' }] } as never), { ...bad, message: /unknown field note/ });
  await assert.rejects(db.query({ sql: 'SELECT a FROM t', name: 'q' } as never), { ...bad, message: /unknown field name/ });
  await assert.rejects(db.migrate({ version: 2, statements: [], owned: [], name: 'm' } as never), { ...bad, message: /unknown field name/ });
  assert.equal((await q(db, 'SELECT count(*) FROM t')).rows[0][0], 0);
  assert.equal(userVersion(db), 1);
});

// ---- test hooks
test('hook writes: logs the name (the second argument, never sent to the host) and the SQL of every write', async () => {
  const db = await withTable();
  await db.write({ statements: [{ sql: "INSERT INTO t VALUES (1, 'a')" }, { sql: 'DELETE FROM t' }] }, 'assets.swap');
  await db.write({ statements: [{ sql: "INSERT INTO t VALUES (2, 'b')" }] });
  assert.deepEqual(db.writes, [
    { name: 'assets.swap', sql: ["INSERT INTO t VALUES (1, 'a')", 'DELETE FROM t'] },
    { name: '', sql: ["INSERT INTO t VALUES (2, 'b')"] },
  ]);
});
test('hook failNext: faults the next matching write (by name or SQL), once, with the given code, and applies nothing', async () => {
  const db = await withTable();
  db.failNext({ match: 'assets.stage', code: 'unavailable' });
  await db.write({ statements: [{ sql: "INSERT INTO t VALUES (1, 'a')" }] }, 'other'); // no match, passes
  await assert.rejects(db.write({ statements: [{ sql: "INSERT INTO t VALUES (2, 'b')" }] }, 'assets.stage'), { code: 'unavailable' });
  await db.write({ statements: [{ sql: "INSERT INTO t VALUES (3, 'c')" }] }, 'assets.stage'); // consumed
  db.failNext({ match: /DELETE FROM t/, code: 'internal' });
  await assert.rejects(w(db, 'DELETE FROM t'), { code: 'internal' });
  assert.deepEqual((await q(db, 'SELECT a FROM t ORDER BY a')).rows, [[1], [3]]); // the faulted write left no trace
  db.failNext({ match: 'never', code: 'timeout' });
  db.clearFaults();
  await db.write({ statements: [{ sql: 'DELETE FROM t' }] }, 'never');
});
test('hook deleteOwner: every owned table loses the owner rows, shared tables stay, then a reload event', async () => {
  const db = new FakeDb();
  await db.migrate({
    version: 1,
    statements: ['CREATE TABLE a (cid INTEGER NOT NULL, x TEXT, PRIMARY KEY (cid, x)) STRICT', 'CREATE TABLE b (cid INTEGER NOT NULL PRIMARY KEY) STRICT', 'CREATE TABLE shared (k INTEGER)'],
    owned: [{ table: 'a', column: 'cid' }, { table: 'b', column: 'cid' }],
  });
  await w(db, "INSERT INTO a VALUES (1, 'p')", "INSERT INTO a VALUES (2, 'q')", 'INSERT INTO b VALUES (1)', 'INSERT INTO b VALUES (2)', 'INSERT INTO shared VALUES (1)');
  let reloads = 0;
  db.on('reload', () => reloads++);
  db.deleteOwner(1);
  assert.deepEqual((await q(db, 'SELECT cid FROM a')).rows, [[2]]);
  assert.deepEqual((await q(db, 'SELECT cid FROM b')).rows, [[2]]);
  assert.deepEqual((await q(db, 'SELECT k FROM shared')).rows, [[1]]);
  assert.equal(reloads, 1);
});
test('hook raw: reads and seeds the engine connection in host mode (pragmas, transactions); usage reports the default quota', async () => {
  const db = await withTable();
  const u = await db.usage();
  assert.equal(u.quotaBytes, 1024 * 1024 * 1024);
  assert.ok(u.bytes > 0);
  db.raw.exec('BEGIN');
  db.raw.prepare('INSERT INTO t VALUES (?, ?)').run(7, 'raw');
  db.raw.exec('COMMIT');
  assert.deepEqual((await q(db, 'SELECT a, b FROM t')).rows, [[7, 'raw']]);
  assert.equal(userVersion(db), 1);
});
test('hook down: every call rejects unavailable', async () => {
  const db = await withTable();
  db.down = true;
  await assert.rejects(db.migrate({ version: 9, statements: [], owned: [] }), { code: 'unavailable' });
  await assert.rejects(q(db, 'SELECT 1'), { code: 'unavailable' });
  await assert.rejects(w(db, 'DELETE FROM t'), { code: 'unavailable' });
  await assert.rejects(db.usage(), { code: 'unavailable' });
  db.down = false;
  assert.equal((await q(db, 'SELECT 1')).rows[0][0], 1);
});
test('failNext applies to migrate: the matching migration is refused and user_version stays; the fault is one-shot', async () => {
  const db = new FakeDb();
  db.failNext({ match: /CREATE TABLE/, code: 'internal' });
  await assert.rejects(db.migrate({ version: 1, statements: T1, owned: [] }), { code: 'internal' });
  assert.deepEqual(tables(db), []);
  assert.equal(userVersion(db), 0);
  assert.deepEqual(await db.migrate({ version: 1, statements: T1, owned: [] }), { ran: true, from: 0, to: 1 });
});
