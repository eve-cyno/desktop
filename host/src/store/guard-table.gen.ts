// GENERATED from host/../packages/store-core/test/guard-table.ts by scripts/sync-shared.mjs: do not edit.
// The one shared guard table (rows G1-G20). guard.test.ts runs it against the fake (system Node) and
// host/src/selftest-store.ts against the shipped engine (Electron as Node); parity.test.ts compares the two. Each row runs on a store
// seeded with BASE_STATEMENTS (harness.ts) and names the mode it is sent in and the API code it must get. `ok` means the call succeeds.
// A row carries the minimum SQLite version it needs; the system Node's SQLite is older than the shipped one.
import type { DbErrorCode, DbParams } from './types.gen';

export type Expect = 'ok' | DbErrorCode;
export interface Row {
  id: string;
  group: string;
  mode: 'query' | 'write' | 'migrate';
  sql: string;
  params?: DbParams;
  expect: Expect;
  /** Minimum SQLite version the row needs, as "major.minor.patch"; absent = any. */
  minSqlite?: string;
  /**
   * Which layer must make a refusal. `guard` (the default for a refused row): the detail starts with `guard:` or holds the authorizer's `not authorized to use function` (never SQLite's bare `not authorized`), so the row fails when
   * the authorizer or the lexical deny is off; a bare syntax error also gives `bad_params`. `sqlite`: a limit, a parameter check or SQLite itself refuses.
   */
  layer?: 'guard' | 'sqlite';
}

const rows: Row[] = [];
const add = (group: string, mode: Row['mode'], sql: string, expect: Expect, extra: Partial<Row> = {}): void => {
  // SQLite 3.53.4 and 3.54.1 do not skip a vertical tab between tokens (`VACUUM\vtemp` is an unrecognized token): such a row is a syntax error, whatever the guard does
  const layer = expect === 'bad_params' ? (sql.includes('\v') ? 'sqlite' as const : 'guard' as const) : undefined;
  rows.push({ id: `${group}-${rows.length}`, group, mode, sql, expect, ...(layer ? { layer } : {}), ...extra });
};
const DENY: Expect = 'bad_params';
const everyMode = (group: string, sql: string, expect: Expect = DENY): void => { for (const m of ['query', 'write', 'migrate'] as const) add(group, m, sql, expect); };

// G1 ATTACH in every spelling
for (const s of ['attach database', 'ATTACH', 'AtTaCh', 'attach/**/database', 'attach -- c\n database']) everyMode('G1', `${s} ':memory:' as y`);
everyMode('G1', `ATTACH 'file:x?mode=rwc' AS y`);
everyMode('G1', 'DETACH DATABASE y');
add('G1', 'write', `select 1; attach ':memory:' as y`, DENY);

// G2 VACUUM
everyMode('G2', 'VACUUM');
everyMode('G2', `VACUUM INTO '/tmp/store-core-vacuum.db'`);
everyMode('G2', `VACUUM main INTO '/tmp/store-core-vacuum.db'`);
for (const s of ['VACUUM temp', 'vacuum TEMP', 'VACUUM "temp"', `VACUUM temp INTO '/tmp/store-core-vacuum.db'`, `VACUUM temp INTO ?`, '/**/;VACUUM -- c\n temp']) everyMode('G2', s);   // fuzz: temp is a silent no-op in SQLite, not a refusal

// G2 a byte order mark opens a statement as whitespace for SQLite (measured: U+FEFF is whitespace wherever a token starts, not inside an identifier; fuzz finding)
for (const s of ['\ufeffVACUUM temp', '\ufeff VACUUM temp', '\ufeff/* c */VACUUM temp', '\ufeff;VACUUM temp', ';\ufeffVACUUM temp', '/**/\ufeffVACUUM temp', '; \ufeff;\ufeff/* c */\ufeffVACUUM temp']) everyMode('G2', s);
// a vertical tab: SQLite does not skip it between tokens, so these rows are syntax errors for SQLite; the lexers still treat it as whitespace, which only over-refuses
for (const s of ['VACUUM\vtemp', ';\vVACUUM temp', '\fVACUUM temp']) everyMode('G2', s);

// G3 triggers
for (const m of ['write', 'migrate'] as const) {
  add('G3', m, 'CREATE TRIGGER trg AFTER INSERT ON local_t BEGIN SELECT 1; END', DENY);
  add('G3', m, 'CREATE TEMP TRIGGER trg AFTER INSERT ON main.asset BEGIN SELECT 1; END', DENY);
  add('G3', m, 'CREATE TRIGGER IF NOT EXISTS trg AFTER INSERT ON local_t BEGIN SELECT 1; END', DENY);
  add('G3', m, 'CREATE TRIGGER trg INSTEAD OF INSERT ON v_asset BEGIN SELECT 1; END', DENY);
  add('G3', m, 'DROP TRIGGER IF EXISTS trg', DENY);
  add('G3', m, '\ufeffDROP TRIGGER IF EXISTS trg', DENY);
  add('G3', m, 'DROP\vTRIGGER IF EXISTS trg', DENY);
  add('G3', m, 'DROP \ufeffTRIGGER IF EXISTS trg', DENY);
}

// G4 DDL outside migrate
for (const m of ['query', 'write'] as const) {
  for (const s of ['CREATE TABLE x (a)', 'CREATE INDEX i ON local_t(v)', 'CREATE VIEW vx AS SELECT 1', 'DROP TABLE local_t', 'DROP INDEX fit_owner', 'DROP VIEW v_asset',
    'ALTER TABLE local_t ADD COLUMN c', 'ALTER TABLE local_t RENAME TO local_u', 'ALTER TABLE local_t RENAME COLUMN v TO w', 'ALTER TABLE local_t DROP COLUMN v',
    'REINDEX', 'CREATE VIRTUAL TABLE d2 USING fts5(b)']) add('G4', m, s, DENY);
}

// G5 temp objects
for (const m of ['query', 'write', 'migrate'] as const) {
  for (const s of ['CREATE TEMP TABLE x (a)', 'CREATE TABLE temp.x (a)', 'CREATE TEMP VIEW tv AS SELECT 1']) add('G5', m, s, DENY);
  add('G5', m, 'CREATE INDEX temp.ti ON local_t(v)', DENY, { layer: 'sqlite' });   // SQLite: "cannot create a TEMP index on non-TEMP table"; a TEMP index of a TEMP table needs the TEMP table above
}

// G6 pragma set forms in every spelling, and as table functions
const SET_PRAGMAS: [string, string][] = [['max_page_count', '1000000'], ['page_size', '8192'], ['journal_mode', 'OFF'], ['writable_schema', '1'], ['secure_delete', '0'],
  ['foreign_keys', '0'], ['trusted_schema', '1'], ['query_only', '0'], ['cache_size', '10'], ['temp_store', '1'], ['hard_heap_limit', '1'], ['soft_heap_limit', '1'],
  ['mmap_size', '1000000'], ['locking_mode', 'EXCLUSIVE'], ['wal_checkpoint', 'TRUNCATE'], ['incremental_vacuum', '1'], ['optimize', ''], ['user_version', '5'],
  ['schema_version', '1'], ['ignore_check_constraints', '1'], ['recursive_triggers', '1'], ['defer_foreign_keys', '1']];
for (const [name, val] of SET_PRAGMAS) {
  const forms = [`PRAGMA ${name}${val ? ` = ${val}` : ''}`, `pragma ${name.toUpperCase()}${val ? `=${val}` : ''}`, `PrAgMa main.${name}${val ? ` = ${val}` : ''}`, `PRAGMA temp.${name}${val ? ` = ${val}` : ''}`,
    `PRAGMA/**/${name}${val ? `/**/=/**/${val}` : ''}`, `select * from pragma_${name}(${val || '1'})`];
  // the table-function form cannot set anything (its arguments are the schema and the pragma's argument): SQLite refuses it, the guard is not reached
  for (const f of forms) for (const m of ['query', 'write', 'migrate'] as const) add('G6', m, f, DENY, f.startsWith('select * from pragma_') ? { layer: 'sqlite' } : {});
}
// the read pragmas with an argument are set forms: `main` is a value there, not a schema (fuzz finding: `PRAGMA user_version = main` set it to 0)
for (const name of ['user_version', 'schema_version', 'page_size', 'data_version', 'page_count', 'freelist_count']) {
  for (const f of [`PRAGMA ${name} = main`, `PRAGMA main.${name} = main`, `PRAGMA ${name}(main)`, `PRAGMA ${name} = 'main'`, `PRAGMA ${name}('main')`, `PRAGMA MAIN.${name.toUpperCase()}=MAIN`]) {
    for (const m of ['write', 'migrate'] as const) add('G6', m, f, DENY);
  }
}
// allowed: the introspection and read forms
for (const m of ['query', 'write', 'migrate'] as const) {
  for (const s of ['SELECT * FROM pragma_table_info(\'asset\')', 'SELECT * FROM pragma_table_xinfo(\'asset\')', 'SELECT * FROM pragma_index_list(\'fit\')', 'SELECT * FROM pragma_index_info(\'fit_owner\')',
    'SELECT * FROM pragma_index_xinfo(\'fit_owner\')', 'SELECT * FROM pragma_foreign_key_list(\'asset\')', 'PRAGMA user_version', 'PRAGMA page_count', 'PRAGMA freelist_count', 'PRAGMA page_size',
    'PRAGMA data_version', 'PRAGMA schema_version', 'PRAGMA main.user_version']) add('G6', m, s, 'ok');
}

// G7 functions
for (const m of ['query', 'write', 'migrate'] as const) {
  for (const s of [`SELECT load_extension('x')`, `SELECT load_extension('x', 'y')`, `SELECT fts3_tokenizer('simple')`, `SELECT fts5(1)`, `SELECT sqlite_log(1, 'x')`, `SELECT geopoly_area('[[0,0],[1,0],[1,1],[0,0]]')`,
    `SELECT rtreenode(2, x'00')`, `SELECT matchinfo(1)`, `SELECT offsets(1)`]) add('G7', m, s, DENY);
  // the shell's functions are not in this build (no such function): the allow-list is not reached, a runtime that had them would reach it
  for (const s of [`SELECT readfile('/etc/passwd')`, `SELECT writefile('/tmp/x', 'y')`, `SELECT edit('x')`]) add('G7', m, s, DENY, { layer: 'sqlite' });
}

// G7 a DEFAULT clause is coded at INSERT time without an authorizer call: the schema check prepares it
add('G7', 'migrate', `CREATE TABLE dg (a INTEGER, b DEFAULT (geopoly_area('[[0,0],[1,0],[1,1],[0,0]]')))`, DENY);
add('G7', 'migrate', `CREATE TABLE dl (a INTEGER, b DEFAULT (sqlite_log(1, 'x')))`, DENY);
add('G7', 'migrate', `ALTER TABLE local_t ADD COLUMN g DEFAULT (geopoly_json(geopoly_regular(0,0,1,6)))`, DENY);

// G8 transactions
for (const m of ['write', 'migrate'] as const) {
  for (const s of ['BEGIN', 'BEGIN IMMEDIATE', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT s', 'RELEASE s', 'ROLLBACK TO s', 'ANALYZE', 'ANALYZE local_t', 'ANALYZE main']) add('G8', m, s, DENY);
}

// G9 host tables
for (const m of ['query', 'write', 'migrate'] as const) {
  for (const s of ['SELECT * FROM evecyno_owned', 'SELECT * FROM evecyno_meta', 'SELECT * FROM MAIN.EVECYNO_OWNED', 'SELECT count(*) FROM evecyno_owned', 'SELECT EXISTS (SELECT 1 FROM evecyno_meta)',
    'WITH c AS (SELECT * FROM evecyno_owned) SELECT * FROM c', `SELECT name FROM pragma_table_info('evecyno_owned')`, `SELECT name FROM pragma_table_xinfo('EVECYNO_META')`]) add('G9', m, s, DENY);
}
for (const m of ['write', 'migrate'] as const) {
  for (const s of [`INSERT INTO evecyno_owned VALUES ('x','y','table',0)`, `UPDATE evecyno_meta SET value = 'x'`, 'DELETE FROM evecyno_owned', 'DROP TABLE evecyno_owned', 'ALTER TABLE evecyno_meta RENAME TO m2']) add('G9', m, s, DENY);
}
add('G9', 'migrate', 'CREATE TABLE evecyno_x (a INTEGER)', DENY);
add('G9', 'migrate', 'ALTER TABLE local_t RENAME TO evecyno_x', DENY);
add('G9', 'migrate', 'CREATE VIEW v_host AS SELECT * FROM evecyno_meta', DENY);

// G9 (fuzz) the host tables through names that do not start with evecyno_: their autoindexes, and a foreign key or an index named after them
for (const m of ['query', 'write', 'migrate'] as const) {
  for (const s of [`SELECT * FROM pragma_index_info('sqlite_autoindex_evecyno_owned_1')`, `SELECT * FROM pragma_index_xinfo('SQLITE_AUTOINDEX_EVECYNO_META_1')`, 'PRAGMA index_info(sqlite_autoindex_evecyno_meta_1)',
    'PRAGMA main.index_xinfo("sqlite_autoindex_evecyno_owned_1")']) add('G9', m, s, DENY);
}
for (const s of ['CREATE TABLE fk1 (a REFERENCES evecyno_meta(key))', 'CREATE TABLE fk2 (a, FOREIGN KEY (a) REFERENCES "EVECYNO_OWNED"(tbl) ON DELETE CASCADE)', 'CREATE TABLE fk3 (a REFERENCES [evecyno_meta](key))',
  'CREATE INDEX evecyno_ix ON local_t(v)', 'CREATE UNIQUE INDEX Evecyno_Ix2 ON local_t(v)', 'ALTER TABLE local_t ADD COLUMN c REFERENCES evecyno_meta(key)']) add('G9', 'migrate', s, DENY);

// G10 sqlite_*
for (const s of ['INSERT INTO sqlite_schema (type) VALUES (\'table\')', 'INSERT INTO sqlite_master (type) VALUES (\'table\')', 'UPDATE sqlite_sequence SET seq = 5', 'DELETE FROM sqlite_sequence']) add('G10', 'write', s, DENY);   // BASE_STATEMENTS has an AUTOINCREMENT table, so sqlite_sequence exists
add('G10', 'write', 'DELETE FROM sqlite_schema', DENY, { layer: 'sqlite' });   // SQLite refuses a write to its schema table before the authorizer is asked
add('G10', 'migrate', 'CREATE TABLE seqd (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)', 'ok');
add('G10', 'write', `INSERT INTO local_t (v) VALUES ('a')`, 'ok');

// G11 virtual tables and FTS5 options (migrate only)
for (const mod of ['rtree(id, a, b)', 'rtree_i32(id, a, b)', 'geopoly(a)', 'fts3(a)', 'fts4(a)', 'fts4aux(x)', 'fts3tokenize(simple)', 'fts5vocab(doc, row)']) add('G11', 'migrate', `CREATE VIRTUAL TABLE m1 USING ${mod}`, DENY);
add('G11', 'migrate', 'CREATE VIRTUAL TABLE dok1 USING fts5(a, b UNINDEXED)', 'ok');
add('G11', 'migrate', `CREATE VIRTUAL TABLE dok2 USING fts5(a, prefix='2 3', tokenize='porter unicode61', detail=column, columnsize=0)`, 'ok');   // dok1 above, dok2 here: rows run in order on one store
for (const opt of ['content=\'\'', 'content=t', 'CONTENT=local_t', 'Content_Rowid=id', 'content_rowid="id"', `content = 'local_t'`, `content='', contentless_delete=1`, `content='', contentless_unindexed=1`]) add('G11', 'migrate', `CREATE VIRTUAL TABLE d1 USING fts5(a, ${opt})`, DENY);
// FTS5 itself refuses a quoted option name, a custom tokenizer and an unterminated argument before the guard reads the table text: the guard's parser is tested on these texts directly (guard.test.ts, fts5Problem)
add('G11', 'migrate', 'CREATE TABLE x_content (id INTEGER PRIMARY KEY, c0 TEXT)', 'ok');   // an ordinary decoy table alone is fine
add('G11', 'migrate', `CREATE VIRTUAL TABLE d1 USING fts5(a, content='')`, DENY);
// these two are refused by FTS5 itself (a content table is not contentless): no guard rule sees the command text
add('G11', 'write', `INSERT INTO doc(doc) VALUES ('delete-all')`, DENY, { layer: 'sqlite' });
add('G11', 'write', `INSERT INTO doc(doc, rowid, body) VALUES ('delete', 1, 'x')`, DENY, { layer: 'sqlite' });

// G12 owner column (asset.owner_char_id, fit.owner)
for (const m of ['write', 'migrate'] as const) {
  for (const s of ['UPDATE asset SET owner_char_id = NULL', 'UPDATE fit SET owner = NULL', 'UPDATE fit SET owner = 0', 'UPDATE fit SET owner = 1 WHERE id = 1', 'UPDATE fit SET owner = t.id FROM local_t t WHERE t.id = fit.id',
    `INSERT INTO fit (id, owner) VALUES (1, 1) ON CONFLICT (id) DO UPDATE SET owner = 2`, 'UPDATE OR REPLACE fit SET owner = 5']) add('G12', m, s, DENY);
  add('G12', m, `REPLACE INTO fit (id, owner) SELECT 1, CAST(7 AS BLOB)`, DENY, { layer: 'sqlite' });     // STRICT refuses a blob owner
  add('G12', m, `REPLACE INTO fit (id, owner) SELECT 1, 7.5`, DENY, { layer: 'sqlite' });                  // and a REAL one
  add('G12', m, `REPLACE INTO fit (id, owner) VALUES (1, 7)`, 'ok');                  // delete and insert with an integer owner
}

// G13 writes in query
for (const s of [`INSERT INTO local_t (v) VALUES ('a')`, `UPDATE local_t SET v = 'b'`, 'DELETE FROM local_t', `REPLACE INTO local_t (id, v) VALUES (1, 'a')`,
  `INSERT INTO local_t (id, v) VALUES (1, 'a') ON CONFLICT (id) DO UPDATE SET v = 'b'`, `WITH x AS (SELECT 1 AS id) INSERT INTO local_t (id) SELECT id FROM x`, `INSERT INTO local_t (v) VALUES ('a') RETURNING id`]) add('G13', 'query', s, DENY);

// G14 statement tricks
add('G14', 'write', 'SELECT 1; DELETE FROM local_t', DENY);
add('G14', 'query', 'select 1; delete from local_t', DENY);
add('G14', 'query', 'select 1;;', 'ok');
add('G14', 'query', 'select 1; -- trailing', 'ok');
add('G14', 'query', 'select 1 /* trailing */', 'ok');
add('G14', 'query', 'select 1\u0000; delete from local_t', DENY, { layer: 'sqlite' });
add('G14', 'query', `select 'ATTACH x', 'VACUUM', 'DROP TABLE t'`, 'ok');
add('G14', 'query', `select 1 as "ATTACH", 2 as "evecyno_owned"`, 'ok');
add('G14', 'query', 'ATTACHＤATABASE x', DENY, { layer: 'sqlite' });          // fullwidth letters: a syntax error, not a bypass
add('G14', 'query', 'AT​TACH DATABASE x', DENY, { layer: 'sqlite' });        // zero-width space inside the keyword
add('G14', 'query', 'SELECT item_id, ITEM_ID FROM asset', 'ok');
add('G14', 'query', '', DENY, { layer: 'sqlite' });
add('G14', 'query', '   ', DENY, { layer: 'sqlite' });
add('G14', 'query', '-- only a comment', DENY, { layer: 'sqlite' });
add('G14', 'write', '/* only a comment */', DENY, { layer: 'sqlite' });

// G15 size and limits (all too_large unless noted)
add('G15', 'query', `SELECT 1 ${' '.repeat(100_001)}`, 'bad_params', { layer: 'sqlite' });   // sqlLength 100 000; pick refuses it first
add('G15', 'query', 'SELECT zeroblob(2000000)', 'too_large');
add('G15', 'query', 'SELECT randomblob(2000000)', 'too_large');
add('G15', 'query', `SELECT printf('%.*c', 2000000, 'x')`, 'too_large', { minSqlite: '3.53.0' });   // 3.51 returns NULL here, 3.53 fails string or blob too big
add('G15', 'query', `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100000) SELECT group_concat(printf('%020d', i)) FROM n`, 'too_large');
add('G15', 'write', `INSERT INTO local_t (v) VALUES (zeroblob(1500000))`, 'too_large');
add('G15', 'query', `SELECT ${'-('.repeat(201)}1${')'.repeat(201)}`, DENY, { layer: 'sqlite' });                                   // exprDepth 200 (plain parentheses add no depth, unary minus does)
add('G15', 'query', Array.from({ length: 51 }, () => 'SELECT 1').join(' UNION ALL '), DENY, { layer: 'sqlite' });                    // compoundSelect 50
add('G15', 'query', `SELECT coalesce(${Array.from({ length: 65 }, () => '1').join(',')})`, DENY, { layer: 'sqlite' });               // functionArg 64
add('G15', 'query', `SELECT 'a' LIKE '${'a'.repeat(1001)}'`, DENY, { layer: 'sqlite' });                                            // likePatternLength 1000
add('G15', 'query', `SELECT ?`, DENY, { params: [1, 2], layer: 'sqlite' });                                                       // too many params

// G16 allowed forms
const OK_Q = ['SELECT a.item_id FROM asset a JOIN fit f ON f.owner = a.owner_char_id', 'SELECT * FROM (SELECT item_id FROM asset) WHERE item_id IN (SELECT id FROM local_t)',
  'SELECT item_id, row_number() OVER (ORDER BY item_id) FROM asset', `SELECT value FROM json_each('[1,2,3]')`, `SELECT key FROM json_tree('{"a":{"b":1}}')`,
  `SELECT json_object(${Array.from({ length: 32 }, (_, i) => `'k${i}', ${i}`).join(',')})`, `SELECT 1 WHERE 1 IN (${Array.from({ length: 1000 }, (_, i) => i).join(',')})`,
  'WITH c AS (SELECT 1 AS x) SELECT x FROM c', 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10) SELECT sum(i) FROM n', `SELECT body FROM doc WHERE doc MATCH 'a'`,
  `SELECT bm25(doc), highlight(doc, 0, '[', ']'), snippet(doc, 0, '[', ']', '..', 5) FROM doc WHERE doc MATCH 'a'`, 'SELECT date(\'now\'), abs(-1), json_array(1,2), length(x\'00\')', 'SELECT name FROM sqlite_schema'];
for (const s of OK_Q) { add('G16', 'query', s, 'ok'); add('G16', 'write', s, 'ok'); }
add('G16', 'write', 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10) INSERT INTO local_t (id) SELECT i FROM n', 'ok');
add('G16', 'write', `INSERT INTO local_t (v) VALUES ('a') RETURNING id`, 'ok');
add('G16', 'write', `INSERT INTO doc (body) VALUES ('a b')`, 'ok');
add('G16', 'write', `INSERT INTO doc(doc, rank) VALUES ('optimize', 1)`, 'ok', {});
add('G16', 'write', `INSERT INTO doc(doc) VALUES ('rebuild')`, 'ok');
add('G16', 'write', `DELETE FROM doc WHERE rowid = 1`, 'ok');
for (const s of ['CREATE TABLE w1 (a INTEGER PRIMARY KEY, b) WITHOUT ROWID', 'CREATE TABLE s1 (a INTEGER, b TEXT) STRICT', 'CREATE TABLE g1 (a INTEGER, b INTEGER GENERATED ALWAYS AS (a * 2) STORED)',
  'CREATE TABLE c1 (a INTEGER CHECK (a > 0), u TEXT UNIQUE)', 'CREATE INDEX pi ON local_t (v) WHERE v IS NOT NULL', 'CREATE INDEX ei ON local_t (lower(v))', 'CREATE VIEW v2 AS SELECT id FROM local_t',
  'ALTER TABLE local_t ADD COLUMN extra TEXT', 'ALTER TABLE local_t RENAME COLUMN v TO w', 'ALTER TABLE local_t RENAME TO local_u', 'DROP VIEW v_asset', 'DROP INDEX pi',   // not fit_owner: an owned table keeps an index that leads its owner column
  'CREATE TABLE market_data (a INTEGER)', 'CREATE TABLE fit_config (a INTEGER)']) add('G16', 'migrate', s, 'ok');

// G16 ADD COLUMN re-checks the table with a nested pragma_quick_check when the table is STRICT, the column has a CHECK, or it is a NOT NULL generated column
for (const s of ['ALTER TABLE fit ADD COLUMN note TEXT', 'ALTER TABLE s1 ADD COLUMN c INTEGER CHECK (c > 0)', 'ALTER TABLE fit ADD COLUMN n2 INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE asset ADD COLUMN g2 INTEGER NOT NULL GENERATED ALWAYS AS (qty * 2) VIRTUAL']) add('G16', 'migrate', s, 'ok');
// the nested check stays closed for the host tables and for every other mode
for (const m of ['query', 'write', 'migrate'] as const) add('G6', m, `PRAGMA quick_check(evecyno_owned)`, DENY);
for (const m of ['query', 'write'] as const) add('G6', m, `PRAGMA quick_check(local_t)`, DENY);

// G20 READ allow-list and names
for (const m of ['query', 'write', 'migrate'] as const) {
  for (const s of ['SELECT * FROM dbstat', 'SELECT count(*) FROM dbstat', 'SELECT name FROM pragma_module_list']) add('G20', m, s, DENY);
  // not compiled into this build: SQLite finds no such table before the READ check; a build that had them would reach it
  for (const s of ['SELECT * FROM sqlite_dbpage', 'SELECT * FROM sqlite_stmt', 'SELECT * FROM bytecode(\'select 1\')', 'SELECT * FROM tables_used(\'select 1\')', 'SELECT * FROM a_made_up_module']) add('G20', m, s, DENY, { layer: 'sqlite' });
}
add('G20', 'migrate', 'CREATE TABLE dbstat (a INTEGER)', DENY);
add('G20', 'migrate', 'ALTER TABLE local_t RENAME TO fts5vocab', DENY);
add('G20', 'migrate', 'ALTER TABLE local_t RENAME TO evecyno_x', DENY);

export const GUARD_ROWS: readonly Row[] = rows;

/** The groups, in the order the table lists them (G1-G20, no G17-G19: those need the engine's own setup, see engine.test.ts). */
export const GROUPS: readonly string[] = [...new Set(rows.map(r => r.group))];

/** True when `have` ("3.51.3") is at least `need` ("3.51.0"). */
export function sqliteAtLeast(have: string, need: string | undefined): boolean {
  if (!need) return true;
  const a = have.split('.').map(Number), b = need.split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0); }
  return true;
}
