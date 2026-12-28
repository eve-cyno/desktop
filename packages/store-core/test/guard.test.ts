// G1-G21 against the fake (system Node) and the engine (a real file). The shipped-runtime run is host/src/selftest-store.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { GROUPS } from './guard-table.js';
import { isGuardRefusal, runGroup } from './guard-run.js';
import { makeEngine, makeFake, seedBase } from './harness.js';
import { PINNED, fts5Problem } from '../src/guard.js';

const version = (): string => (new DatabaseSync(':memory:').prepare('select sqlite_version() v').get() as { v: string }).v;

for (const group of GROUPS) {
  test(`${group} guard table: the fake`, async () => {
    const bad = await runGroup(group, async () => makeFake(), version(), seedBase);
    assert.deepEqual(bad, []);
  });
  test(`${group} guard table: the engine`, async () => {
    const bad = await runGroup(group, async () => makeEngine({ firstInSession: true }), version(), seedBase);
    assert.deepEqual(bad, []);
  });
}

test('G21 the pinned inventories equal the runtime (RB1, RB19)', () => {
  assert.ok(PINNED, 'guard.ts must export the pinned inventories');
  const db = new DatabaseSync(':memory:');
  const col = (sql: string): string[] => (db.prepare(sql).all() as { v: string }[]).map(r => r.v).sort();
  // The pins are for the shipped runtime; under another SQLite the gate (selftest-store) is the judge, so only compare the shape here.
  assert.deepEqual(Object.keys(PINNED!).sort(), ['compileOptions', 'functions', 'modules', 'sqliteVersion']);
  assert.ok(col('select name v from pragma_function_list').length > 100);
});

// G17 needs a SQLite that counts its heap: the system Node builds SQLite with DEFAULT_MEMSTATUS=0, where hard_heap_limit does nothing (measured), so the
// check runs on the shipped runtime (selftest-store runs this suite under Electron as Node) and is skipped here. The note's 3 000 000-value
// count(distinct) and a sort of 8 000 000 narrow rows fit under 256 MiB (measured: the sorter spills to bounded memory files), so the check sorts 2 000 000 random 400-byte values without an index.
const heapCounted = !(new DatabaseSync(':memory:').prepare("select count(*) c from pragma_compile_options where compile_options = 'DEFAULT_MEMSTATUS=0'").get() as { c: number }).c;
test('G17 heap: an unindexed sort past the heap limit fails too_large and the store stays up', { skip: heapCounted ? false : 'this SQLite is built without memory accounting (DEFAULT_MEMSTATUS=0)' }, async () => {
  const t = makeEngine();
  try {
    await seedBase(t);
    const r = await t.call('query', { sql: 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000000) SELECT randomblob(400) AS b FROM n ORDER BY b' });
    assert.ok(!r.ok && r.code === 'too_large', JSON.stringify(r));
    const again = await t.call('query', { sql: 'SELECT 1 AS one' });
    assert.ok(again.ok);
  } finally { await t.close(); }
});

test('G18 step-time mode (RB4): host tables stay unreachable at step, inside write, and from a cache', async () => {
  const t = makeEngine();
  try {
    await seedBase(t);
    const viaPragma = `SELECT name FROM pragma_table_info WHERE arg = ?`;
    const q = await t.call('query', { sql: viaPragma, params: ['evecyno_owned'] });
    assert.ok(!q.ok && q.code === 'bad_params', 'pragma_table_info over a host table, as a query');
    const w = await t.call('write', { statements: [{ sql: `INSERT INTO local_t (v) SELECT name FROM pragma_table_info WHERE arg = ?`, params: ['evecyno_owned'] }] });
    assert.ok(!w.ok && w.code === 'bad_params', 'the same inside a write (prepare, host BEGIN, then step)');
    // a view is resolved at use, so a view over a denied function passes migrate and is refused at step: a statement prepared before a redefinition must not outlive it
    const owned = [{ table: 'asset', column: 'owner_char_id' }, { table: 'fit', column: 'owner' }];
    const geo = `geopoly_area('[[0,0],[1,0],[1,1],[0,0]]')`;
    const m1 = await t.call('migrate', { version: 2, statements: ['CREATE VIEW gv AS SELECT 1 AS x'], owned });
    assert.ok(m1.ok, 'the view is created');
    assert.ok((await t.call('query', { sql: 'SELECT x FROM gv' })).ok, 'and read (the statement is now cached)');
    const m2 = await t.call('migrate', { version: 3, statements: ['DROP VIEW gv', `CREATE VIEW gv AS SELECT ${geo} AS x`], owned });
    assert.ok(m2.ok, 'a view over a denied function passes migrate: nothing resolves it yet');
    const again = await t.call('query', { sql: 'SELECT x FROM gv' });
    assert.ok(!again.ok && again.code === 'bad_params' && /not authorized/.test(again.message), `the redefined view is refused at step, not served from the cache: ${again.ok ? 'ok' : again.message}`);
    const viaWrite = await t.call('write', { statements: [{ sql: 'INSERT INTO local_t (v) SELECT x FROM gv' }] });
    assert.ok(!viaWrite.ok && viaWrite.code === 'bad_params' && /not authorized/.test(viaWrite.message), 'and inside a write');
    // a view over a host table is refused at create (the schema check), and the old view keeps working
    const host = await t.call('migrate', { version: 4, statements: ['DROP VIEW v_asset', 'CREATE VIEW v_asset AS SELECT key AS item_id, value AS qty FROM evecyno_meta'], owned });
    assert.ok(!host.ok && host.code === 'bad_params' && /^guard:/.test(host.message), 'a view over a host table is refused at create');
    assert.ok((await t.call('query', { sql: 'SELECT * FROM v_asset' })).ok, 'the cached statement still works on the old view');
  } finally { await t.close(); }
});

test('G19 caches (RB10): a cached UPDATE of a column a later migrate declares owned is refused', async () => {
  const t = makeEngine();
  try {
    const base = ['CREATE TABLE t (id INTEGER PRIMARY KEY, owner INTEGER, v TEXT) STRICT', 'CREATE INDEX t_owner ON t(owner)'];
    assert.ok((await t.call('migrate', { version: 1, statements: base, owned: [] })).ok);
    assert.ok((await t.call('write', { statements: [{ sql: 'INSERT INTO t (id, owner) VALUES (1, 5)' }] })).ok);
    assert.ok((await t.call('write', { statements: [{ sql: 'UPDATE t SET owner = 0' }] })).ok, 'allowed while t is local');
    assert.ok((await t.call('migrate', { version: 2, statements: [], owned: [{ table: 't', column: 'owner' }] })).ok);
    const r = await t.call('write', { statements: [{ sql: 'UPDATE t SET owner = 0' }] });
    assert.ok(!r.ok && r.code === 'bad_params', 'the cached statement must not survive the migrate');
  } finally { await t.close(); }
});

test('G2 the VACUUM INTO target never exists afterwards', async () => {
  const fs = await import('node:fs');
  const t = makeEngine();
  try {
    await seedBase(t);
    const target = `${t.dir}/x.db`;
    await t.call('write', { statements: [{ sql: `VACUUM INTO '${target}'` }] });
    assert.equal(fs.existsSync(target), false);
  } finally { await t.close(); }
});

// The FTS5 argument parser on table texts that FTS5 itself would refuse first, so no guard-table row can reach it.
test('G11 fts5Problem: option names, tokenizers and unreadable text', () => {
  const sql = (args: string): string => `CREATE VIRTUAL TABLE d USING fts5(${args})`;
  const bad: [string, RegExp][] = [
    ["a, contentless_delete=1", /option contentless_delete/], ["a, contentless_unindexed=1", /option contentless_unindexed/], ["a, content=''", /option content/],
    ["a, content_rowid=id", /option content_rowid/], ["a, [content]=''", /option content/], ['a, "content"=\'\'', /option content/], ["a, `content`=''", /option content/],
    ["a, tokenize = 'custom_tok'", /tokenizer custom_tok/], ["a, tokenize = 'porter custom_tok'", /tokenizer/], ["a, tokenize = ''", /tokenizer/],
    ["a, 'unterminated)", /unreadable/], ["a, -- c\n b", /unreadable/], ["a, /* c */ b", /unreadable/], ["a, b c d", /unreadable/], ["a,, b", /unreadable/], ['a, b UNINDEXED UNINDEXED', /unreadable/],
  ];
  for (const [args, want] of bad) { const p = fts5Problem(sql(args)); assert.ok(p !== null && want.test(p), `${args}: ${String(p)}`); }
  assert.match(fts5Problem('CREATE VIRTUAL TABLE d USING fts3(a)') ?? '', /not fts5/);
  for (const ok of ['a', 'a, b UNINDEXED', "a, prefix='2 3', tokenize='porter unicode61', detail=column, columnsize=0", "a, tokenize = 'trigram case_sensitive 1'"]) assert.equal(fts5Problem(sql(ok)), null, ok);
});

test('RR4 the layer check does not take SQLite\'s own bare `not authorized` for the guard', () => {
  assert.equal(isGuardRefusal('sql: not authorized'), false, 'a disabled load_extension');
  assert.equal(isGuardRefusal('statement 0: not authorized'), false);
  assert.equal(isGuardRefusal('guard: the function x is not allowed'), true);
  assert.equal(isGuardRefusal('statement 2: guard: more than one statement is not allowed'), true);
  assert.equal(isGuardRefusal('sql: not authorized to use function: load_extension'), true);
  assert.equal(isGuardRefusal('statement 0: not authorized to use function: geopoly_svg'), true);
});
