// GENERATED from host/../packages/store-core/src/guard.ts by scripts/sync-shared.mjs: do not edit.
// The SQL guard: an authorizer policy by SQLite action code and mode (default deny), the mode holder `runAs`
// (the mode belongs to each execution), the function allow-list and the pinned inventories, the FTS5 option tokenizer and
// the small SQL lexers the engine needs (one statement per entry, trailing comments). No Electron or node:sqlite import: the engine passes
// the connection in, so this file runs in the app's utility process and under the system Node (the fake).
export type Mode = 'query' | 'write' | 'migrate' | 'host';

/** The pinned inventories of the shipped runtime (G21): `sqlite_version()`, `pragma_compile_options`, `pragma_module_list`, `pragma_function_list`. */
export interface Inventories { sqliteVersion: string; compileOptions: string[]; modules: string[]; functions: string[] }
/** The rows of each pragma, sorted, duplicates kept (a function is listed once per arity). The module list is read first on a fresh connection: SQLite registers `json_each`, `pragma_compile_options` and others on first use. Taken from Electron 45.8.2 run as Node (SQLite 3.54.1; before: Electron 44.8.0, SQLite 3.53.4, the same functions and modules). An Electron update that changes SQLite fails G21 until someone reviews the diff and re-pins it here. */
export const PINNED: Inventories = {
  sqliteVersion: '3.54.1',
  compileOptions: [
    'ATOMIC_INTRINSICS=1', 'COMPILER=clang-24.0.0',
    'DEFAULT_AUTOVACUUM', 'DEFAULT_CACHE_SIZE=-2000',
    'DEFAULT_FILE_FORMAT=4', 'DEFAULT_JOURNAL_SIZE_LIMIT=-1',
    'DEFAULT_MMAP_SIZE=0', 'DEFAULT_PAGE_SIZE=4096',
    'DEFAULT_PCACHE_INITSZ=20', 'DEFAULT_RECURSIVE_TRIGGERS',
    'DEFAULT_SECTOR_SIZE=4096', 'DEFAULT_SYNCHRONOUS=2',
    'DEFAULT_WAL_AUTOCHECKPOINT=1000', 'DEFAULT_WAL_SYNCHRONOUS=2',
    'DEFAULT_WORKER_THREADS=0', 'DIRECT_OVERFLOW_READ',
    'ENABLE_COLUMN_METADATA', 'ENABLE_DBSTAT_VTAB',
    'ENABLE_FTS3', 'ENABLE_FTS3_PARENTHESIS',
    'ENABLE_FTS5', 'ENABLE_GEOPOLY',
    'ENABLE_MATH_FUNCTIONS', 'ENABLE_PERCENTILE',
    'ENABLE_PREUPDATE_HOOK', 'ENABLE_RBU',
    'ENABLE_RTREE', 'ENABLE_SESSION',
    'MALLOC_SOFT_LIMIT=1024', 'MAX_ATTACHED=10',
    'MAX_COLUMN=2000', 'MAX_COMPOUND_SELECT=500',
    'MAX_DEFAULT_PAGE_SIZE=8192', 'MAX_EXPR_DEPTH=1000',
    'MAX_FUNCTION_ARG=1000', 'MAX_LENGTH=1000000000',
    'MAX_LIKE_PATTERN_LENGTH=50000', 'MAX_MMAP_SIZE=0x7fff0000',
    'MAX_PAGE_COUNT=0xfffffffe', 'MAX_PAGE_SIZE=65536', 'MAX_SCHEMA=10000000',
    'MAX_SQL_LENGTH=1000000000', 'MAX_TRIGGER_DEPTH=1000',
    'MAX_VARIABLE_NUMBER=32766', 'MAX_VDBE_OP=250000000',
    'MAX_WORKER_THREADS=8', 'MUTEX_PTHREADS',
    'SYSTEM_MALLOC', 'TEMP_STORE=1',
    'THREADSAFE=1',
  ],
  modules: [
    'dbstat', 'fts3', 'fts3tokenize', 'fts4', 'fts4aux', 'fts5',
    'fts5vocab', 'geopoly', 'pragma_module_list', 'rtree', 'rtree_i32',
  ],
  functions: [
    '->', '->>', 'abs', 'acos', 'acosh', 'asin', 'asinh', 'atan',
    'atan2', 'atanh', 'avg', 'bm25', 'ceil', 'ceiling', 'changes', 'char',
    'coalesce', 'concat', 'concat_ws', 'cos', 'cosh', 'count', 'count', 'cume_dist',
    'current_date', 'current_time', 'current_timestamp', 'date', 'datetime', 'degrees', 'dense_rank', 'exp',
    'first_value', 'floor', 'format', 'fts3_tokenizer', 'fts3_tokenizer', 'fts5', 'fts5_get_locale', 'fts5_insttoken',
    'fts5_locale', 'fts5_source_id', 'geopoly_area', 'geopoly_bbox', 'geopoly_blob', 'geopoly_ccw', 'geopoly_contains_point', 'geopoly_debug',
    'geopoly_group_bbox', 'geopoly_json', 'geopoly_overlap', 'geopoly_regular', 'geopoly_svg', 'geopoly_within', 'geopoly_xform', 'glob',
    'group_concat', 'group_concat', 'hex', 'highlight', 'if', 'ifnull', 'iif', 'instr',
    'json', 'json_array', 'json_array_insert', 'json_array_length', 'json_array_length', 'json_error_position', 'json_extract', 'json_group_array',
    'json_group_object', 'json_insert', 'json_object', 'json_patch', 'json_pretty', 'json_pretty', 'json_quote', 'json_remove',
    'json_replace', 'json_set', 'json_type', 'json_type', 'json_valid', 'json_valid', 'jsonb', 'jsonb_array',
    'jsonb_array_insert', 'jsonb_extract', 'jsonb_group_array', 'jsonb_group_object', 'jsonb_insert', 'jsonb_object', 'jsonb_patch', 'jsonb_remove',
    'jsonb_replace', 'jsonb_set', 'julianday', 'lag', 'lag', 'lag', 'last_insert_rowid', 'last_value',
    'lead', 'lead', 'lead', 'length', 'like', 'like', 'likelihood', 'likely',
    'ln', 'load_extension', 'load_extension', 'log', 'log', 'log10', 'log2', 'lower',
    'ltrim', 'ltrim', 'match', 'matchinfo', 'matchinfo', 'max', 'max', 'median',
    'min', 'min', 'mod', 'nth_value', 'ntile', 'nullif', 'octet_length', 'offsets',
    'optimize', 'percent_rank', 'percentile', 'percentile_cont', 'percentile_disc', 'pi', 'pow', 'power',
    'printf', 'quote', 'radians', 'random', 'randomblob', 'rank', 'replace', 'round',
    'round', 'row_number', 'rtreecheck', 'rtreedepth', 'rtreenode', 'rtrim', 'rtrim', 'sign',
    'sin', 'sinh', 'snippet', 'sqlite_compileoption_get', 'sqlite_compileoption_used', 'sqlite_log', 'sqlite_source_id', 'sqlite_version',
    'sqrt', 'strftime', 'string_agg', 'substr', 'substr', 'substring', 'substring', 'subtype',
    'sum', 'tan', 'tanh', 'time', 'timediff', 'total', 'total_changes', 'trim',
    'trim', 'trunc', 'typeof', 'unhex', 'unhex', 'unicode', 'unistr', 'unistr_quote',
    'unixepoch', 'unlikely', 'upper', 'zeroblob',
  ],
};

// ---- the mode holder ------------------------------------------------------------------------------------------------------------------
let current: Mode | null = null;
/** Runs `fn` with `mode` as the authorizer's mode and restores the previous mode in a `finally`. Only this function sets the mode. */
export function runAs<T>(mode: Mode, fn: () => T): T {
  const prev = current;
  current = mode;
  try { return fn(); } finally { current = prev; }
}
/** The mode of the execution in progress, or null outside `runAs` (the policy then denies everything). */
export function currentMode(): Mode | null { return current; }

// ---- names ----------------------------------------------------------------------------------------------------------------------------
const lc = (s: string | null | undefined): string => (s ?? '').toLowerCase();
/** A host table or any name the host reserves. */
export const isHostName = (n: string | null | undefined): boolean => lc(n).startsWith('evecyno_');
/** A name or text that holds the host prefix anywhere: the autoindexes of host tables (`sqlite_autoindex_evecyno_owned_1`), a foreign key in a plugin table's DDL. */
export const mentionsHost = (n: string | null | undefined): boolean => lc(n).includes('evecyno_');
const isSqliteName = (n: string | null | undefined): boolean => lc(n).startsWith('sqlite_');

/** Names a plugin table may not take: the compiled-in modules and the eponymous tables SQLite registers (G20). */
const RESERVED_TABLE_NAMES: ReadonlySet<string> = new Set([...PINNED.modules.map(lc), 'json_each', 'json_tree', 'dbstat', 'sqlite_dbpage', 'sqlite_stmt', 'bytecode', 'tables_used', 'generate_series', 'carray']);
export const isReservedTableName = (n: string | null | undefined): boolean => RESERVED_TABLE_NAMES.has(lc(n)) || lc(n).startsWith('pragma_');

/** Functions that are never allowed, whatever a runtime lists. */
const DENIED_FUNCTIONS: ReadonlySet<string> = new Set(['load_extension', 'fts3_tokenizer', 'fts5', 'sqlite_log', 'matchinfo', 'offsets', 'optimize', 'readfile', 'writefile', 'edit', 'rtreecheck', 'rtreedepth', 'rtreenode']);
const ALLOWED_FUNCTIONS: ReadonlySet<string> = new Set(PINNED.functions.map(lc).filter(f => !DENIED_FUNCTIONS.has(f) && !f.startsWith('geopoly_') && !f.startsWith('rtree')));

/** SQLite's own functions that `ALTER TABLE` and `DROP COLUMN` call while they rewrite the schema (measured); migrate only. */
const MIGRATE_INTERNAL_FUNCTIONS: ReadonlySet<string> = new Set(['sqlite_rename_table', 'sqlite_rename_column', 'sqlite_rename_test', 'sqlite_rename_quotefix', 'sqlite_drop_column', 'sqlite_fail']);
const PRAGMA_INTROSPECTION: ReadonlySet<string> = new Set(['table_info', 'table_xinfo', 'index_list', 'index_info', 'index_xinfo', 'foreign_key_list']);
const PRAGMA_READ: ReadonlySet<string> = new Set(['data_version', 'user_version', 'schema_version', 'page_count', 'freelist_count', 'page_size']);
const READABLE_SQLITE_NAMES: ReadonlySet<string> = new Set(['sqlite_schema', 'sqlite_master', 'sqlite_temp_master', 'sqlite_temp_schema', 'sqlite_sequence', 'sqlite_stat1', 'sqlite_stat4', 'json_each', 'json_tree']);
const BUILTIN_TOKENIZERS: ReadonlySet<string> = new Set(['ascii', 'unicode61', 'porter', 'trigram']);
const FTS5_OPTIONS: ReadonlySet<string> = new Set(['prefix', 'tokenize', 'detail', 'columnsize', 'locale', 'tokendata']);

// ---- the policy -----------------------------------------------------------------------------------------------------------------------
/** What the authorizer reads: the stored owned set, this call's owned list, the readable table names `T`, and what a migration has done so far. */
export class GuardState {
  /** Stored owned set: lowercase table to lowercase owner column. */
  owned = new Map<string, string>();
  /** The `owned` list of the running migrate call (`UPDATE` of an owner column is denied for it too). */
  callOwned: Map<string, string> | null = null;
  /** `T`: lowercase names of tables, views and FTS5 shadow tables a plugin statement may read; never a host table. */
  tables = new Set<string>();
  /** Tables a `DROP TABLE` of the running migration named. */
  dropped = new Set<string>();
  /** True when the statement being run reached `ALTER TABLE` (code 26): only a rename moves an owned table to a new name; a DROP moves root pages without one. */
  altered = false;
  /** The table the statement being prepared names in `ALTER TABLE` (code 26, `a2`), for the engine's dry run. */
  alterTable: string | null = null;
  /** True when the statement being run reached `CREATE TABLE` (code 2) or `ALTER TABLE` (code 26): the engine then checks every DEFAULT before the next statement runs. */
  ddl = false;
  /** CTE names the statement being prepared or run declares (`cteNames`). */
  ctes: ReadonlySet<string> = new Set();
  /** The reason of the last denial, for the error detail: names only, never values or paths. */
  lastDeny: string | null = null;
  /** True when the statement being run reached an `INSERT` on a user table (the engine reads `lastInsertRowid` only then). */
  inserted = false;
  /** True when the statement being prepared reached an `UPDATE` of a user table: with `inserted` it is an upsert (`ON CONFLICT ... DO UPDATE`), whose update branch leaves `last_insert_rowid()` alone. */
  updated = false;
  clearCall(): void { this.callOwned = null; this.dropped.clear(); this.altered = false; this.alterTable = null; this.ddl = false; this.lastDeny = null; this.inserted = false; this.updated = false; }
}

export type AuthCallback = (code: number, a1: string | null, a2: string | null, a3: string | null, a4: string | null) => number;
const OK = 0, DENY = 1;

/** The authorizer callback for one connection. It reads the mode only from `currentMode()` and denies by default; a throw is a deny. */
export function makePolicy(st: GuardState): AuthCallback {
  return (code, a1, a2, a3, a4) => {
    try {
      const mode = currentMode();
      if (mode === null) { st.lastDeny = 'a statement outside a call'; return DENY; }
      if (mode === 'host') return OK;
      const why = decide(st, mode, code, a1, a2, a3, a4);
      if (why === null) return OK;
      st.lastDeny = why;
      return DENY;
    } catch { st.lastDeny = 'this statement'; return DENY; }
  };
}

function decide(st: GuardState, mode: 'query' | 'write' | 'migrate', code: number, a1: string | null, a2: string | null, a3: string | null, _a4: string | null): string | null {
  const migrate = mode === 'migrate';
  switch (code) {
    case 21: case 33: return null;                                              // SELECT, RECURSIVE
    case 20: {                                                                  // READ
      const t = lc(a1);
      if (!t) return 'reading an unnamed table';
      if (isHostName(t)) return 'the host tables';
      if (st.tables.has(t) || READABLE_SQLITE_NAMES.has(t) || t.startsWith('pragma_')) return null;
      // A column-less read (count(*), SELECT constant FROM n) of a CTE reaches the callback like a table (measured); it is a CTE only when the
      // statement declares it and no reserved table (dbstat, a module, sqlite_*) hides behind the name.
      if (!a3 && st.ctes.has(t) && !isSqliteName(t) && !isReservedTableName(t)) return null;
      return `reading ${a1}`;
    }
    case 31: {                                                                  // FUNCTION
      const f = lc(a2);
      if (ALLOWED_FUNCTIONS.has(f)) return null;
      if (migrate && MIGRATE_INTERNAL_FUNCTIONS.has(f)) return null;
      return `the function ${a2}`;
    }
    case 19: {                                                                  // PRAGMA
      const name = lc(a1);
      if (PRAGMA_INTROSPECTION.has(name)) return mentionsHost(a2) ? 'the host tables' : null;   // an index argument too: sqlite_autoindex_evecyno_owned_1
      // ADD COLUMN on a STRICT table, with a CHECK, or a NOT NULL generated column re-checks the table with a nested `pragma_quick_check(table)`: read-only, one plugin table
      if (migrate && name === 'quick_check' && a2 !== null && st.tables.has(lc(a2))) return null;
      if (PRAGMA_READ.has(name) && a2 === null) return null;                    // a2 is the pragma's value: `PRAGMA user_version = main` is a set form (fuzz), the schema is a3
      return `PRAGMA ${name}`;
    }
    case 18: case 23: case 9: {                                                 // INSERT, UPDATE, DELETE
      if (mode === 'query') return 'a write in a query';
      const t = lc(a1);
      if (isHostName(t)) return 'the host tables';
      if (lc(a3) === 'temp') return (migrate && (t === 'sqlite_temp_master' || t === 'sqlite_temp_schema')) ? null : 'temporary objects';
      // With an AUTOINCREMENT table present, SQLite's own RENAME (UPDATE sqlite_sequence SET name) and DROP (DELETE FROM sqlite_sequence) of any table touch sqlite_sequence; only migrate may, and never its seq column
      if (migrate && t === 'sqlite_sequence' && (code === 9 || (code === 23 && lc(a2) === 'name'))) return null;
      if (isSqliteName(t)) return migrate && (t === 'sqlite_master' || t === 'sqlite_schema') ? null : `writing ${a1}`;
      if (code === 23) {
        const col = lc(a2);
        if (st.owned.get(t) === col || (migrate && st.callOwned?.get(t) === col)) return `UPDATE of the owner column ${a1}.${a2}`;
        // SET rowid, _rowid_ or oid names the column `ROWID` to the authorizer: on an INTEGER PRIMARY KEY owner that is the owner column itself
        if (col === 'rowid' && (st.owned.has(t) || (migrate && st.callOwned?.has(t)))) return `UPDATE of the rowid of the owned table ${a1}`;
      }
      if (code === 18) st.inserted = true;
      if (code === 23) st.updated = true;
      return null;
    }
    case 2: {                                                                   // CREATE_TABLE
      if (!migrate) return 'a schema change outside migrate';
      const t = lc(a1);
      if (isHostName(t) || isReservedTableName(t)) return `a table named ${a1}`;
      st.ddl = true;
      st.tables.add(t);
      return null;
    }
    case 1: case 10: case 27:                                                   // CREATE_INDEX, DROP_INDEX, REINDEX: a1 index, a2 table
      if (!migrate) return 'a schema change outside migrate';
      return isHostName(a2) || (code === 1 && isHostName(a1)) ? 'the host tables' : null;
    case 8: case 17:                                                            // CREATE_VIEW, DROP_VIEW
      if (!migrate) return 'a schema change outside migrate';
      return isHostName(a1) ? 'the host tables' : null;
    case 11: {                                                                  // DROP_TABLE
      if (!migrate) return 'a schema change outside migrate';
      if (isHostName(a1)) return 'the host tables';
      st.dropped.add(lc(a1));
      return null;
    }
    case 26: {                                                                  // ALTER_TABLE: a1 is the database, a2 the table
      if (!migrate) return 'a schema change outside migrate';
      st.altered = true;
      st.alterTable = a2;
      st.ddl = true;
      return isHostName(a2) ? 'the host tables' : null;
    }
    case 29: case 30: {                                                         // CREATE_VTABLE, DROP_VTABLE: a1 table, a2 module
      if (!migrate) return 'a schema change outside migrate';
      if (isHostName(a1)) return 'the host tables';
      if (lc(a2) !== 'fts5') return `the virtual table module ${a2}`;
      if (code === 29) st.tables.add(lc(a1));
      return null;
    }
    case 5: case 7: case 14: case 16: return 'triggers';
    case 3: case 4: case 6: case 12: case 13: case 15: return 'temporary objects';
    case 24: case 25: return 'ATTACH and DETACH';
    case 22: case 32: return 'transaction statements';
    case 28: return 'ANALYZE';
    default: return `action ${code}`;
  }
}

/** The text of a guard refusal for the error detail. */
export const guardText = (st: GuardState): string => `guard: ${st.lastDeny ?? 'this statement'} is not allowed`;

// ---- lexers ---------------------------------------------------------------------------------------------------------------------------
/** What the lexers skip between tokens: space, tab, newline, form feed, carriage return and a byte order mark (U+FEFF) wherever a token would start are what SQLite skips (measured); a vertical tab is not (SQLite 3.53.4 and 3.54.1: `SELECT\v1` is an unrecognized token), but the lexers treat it as whitespace too, which can only refuse a statement SQLite would refuse anyway. */
const isWs = (c: string): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v' || c === '\ufeff';
/** Skips a quoted run starting at `i` (`'`, `"`, backtick, or `[`); returns the index after it, or -1 when it is unterminated. */
function skipQuoted(s: string, i: number): number {
  const q = s[i]!;
  if (q === '[') { const e = s.indexOf(']', i + 1); return e < 0 ? -1 : e + 1; }
  let j = i + 1;
  for (;;) {
    const e = s.indexOf(q, j);
    if (e < 0) return -1;
    if (s[e + 1] === q) { j = e + 2; continue; }
    return e + 1;
  }
}

/** What follows a statement's `sourceSQL`: true when it is only whitespace, `;` and comments (an unterminated `/*` runs to the end, as SQLite reads it). */
export function tailIsBlank(rest: string): boolean {
  let i = 0;
  while (i < rest.length) {
    const c = rest[i]!;
    if (isWs(c) || c === ';') { i++; continue; }
    if (c === '-' && rest[i + 1] === '-') { const e = rest.indexOf('\n', i); if (e < 0) return true; i = e + 1; continue; }
    if (c === '/' && rest[i + 1] === '*') { const e = rest.indexOf('*/', i + 2); if (e < 0) return true; i = e + 2; continue; }
    return false;
  }
  return true;
}

/** True when `sql` holds no token at all: only whitespace, `;` and comments. */
export const isBlankSql = (sql: string): boolean => tailIsBlank(sql);

/** True when a comment follows the last real token of `sql` (keyset paging refuses it). Quotes and brackets are skipped as a lexer does. */
export function endsWithComment(sql: string): boolean {
  let i = 0, comment = false;
  while (i < sql.length) {
    const c = sql[i]!;
    if (isWs(c) || c === ';') { i++; continue; }
    if (c === '-' && sql[i + 1] === '-') { comment = true; const e = sql.indexOf('\n', i); if (e < 0) return true; i = e + 1; continue; }
    if (c === '/' && sql[i + 1] === '*') { comment = true; const e = sql.indexOf('*/', i + 2); if (e < 0) return true; i = e + 2; continue; }
    comment = false;
    if (c === "'" || c === '"' || c === '`' || c === '[') { const e = skipQuoted(sql, i); if (e < 0) return false; i = e; continue; }
    i++;
  }
  return comment;
}

/** The first `n` words of `sql` (upper case), after whitespace, `;` and comments. */
export function leadingWords(sql: string, n: number): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < sql.length && out.length < n) {
    const c = sql[i]!;
    if (isWs(c) || c === ';') { i++; continue; }
    if (c === '-' && sql[i + 1] === '-') { const e = sql.indexOf('\n', i); if (e < 0) break; i = e + 1; continue; }
    if (c === '/' && sql[i + 1] === '*') { const e = sql.indexOf('*/', i + 2); if (e < 0) break; i = e + 2; continue; }
    const m = /^[A-Za-z_]+/.exec(sql.slice(i, i + 40));
    if (!m) break;
    out.push(m[0].toUpperCase());
    i += m[0].length;
  }
  return out;
}

/**
 * Statements the authorizer cannot see because SQLite compiles them to nothing (`DROP TRIGGER IF EXISTS` of an absent trigger raises no
 * authorizer call, measured) and for VACUUM. A plugin has no use for them, so they are refused by their first words (G2, G3).
 */
export function lexicalDeny(sql: string): string | null {
  const w = leadingWords(sql, 2);
  if (w[0] === 'DROP' && w[1] === 'TRIGGER') return 'triggers';
  if (w[0] === 'EXPLAIN') return 'EXPLAIN';   // it prepares the statement under the authorizer without running it, so the guard's notes (a table named as dropped, an ALTER seen) would describe something that never happened
  if (w[0] === 'VACUUM') return 'VACUUM';   // the authorizer has no VACUUM code; `VACUUM temp [INTO ...]` runs as a no-op today, `VACUUM [main] INTO` is stopped by its internal ATTACH only
  return null;
}

/** True when `sql` holds `ON CONFLICT ... DO UPDATE` as words outside strings, quoted identifiers and comments (an upsert clause). Words are read as the lexers above read them. */
export function hasUpsertClause(sql: string): boolean {
  const words: string[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    if (c === '-' && sql[i + 1] === '-') { const e = sql.indexOf('\n', i); if (e < 0) break; i = e + 1; continue; }
    if (c === '/' && sql[i + 1] === '*') { const e = sql.indexOf('*/', i + 2); if (e < 0) break; i = e + 2; continue; }
    if (c === "'" || c === '"' || c === '`' || c === '[') { const e = skipQuoted(sql, i); if (e < 0) break; words.push('"'); i = e; continue; }
    const m = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(i, i + 64));
    if (m) { words.push(m[0].toUpperCase()); i += m[0].length; continue; }
    i++;
  }
  let conflict = false;
  for (let k = 0; k < words.length; k++) {
    if (words[k] === 'ON' && words[k + 1] === 'CONFLICT') conflict = true;
    else if (conflict && words[k] === 'DO' && words[k + 1] === 'UPDATE') return true;
  }
  return false;
}

/** The CTE names a statement declares (`name [(cols)] AS [NOT] [MATERIALIZED] (`), read lexically after strings and comments are blanked. */
export function cteNames(sql: string): Set<string> {
  let masked = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    if (c === '-' && sql[i + 1] === '-') { const e = sql.indexOf('\n', i); if (e < 0) break; masked += ' '; i = e + 1; continue; }
    if (c === '/' && sql[i + 1] === '*') { const e = sql.indexOf('*/', i + 2); if (e < 0) break; masked += ' '; i = e + 2; continue; }
    if (c === "'") { const e = skipQuoted(sql, i); if (e < 0) break; masked += "''"; i = e; continue; }
    masked += c; i++;
  }
  const out = new Set<string>();
  const re = /([A-Za-z_][A-Za-z0-9_$]*|"(?:[^"]|"")+"|`[^`]+`|\[[^\]]+\])\s*(?:\([^()]*\))?\s*AS\s*(?:NOT\s+MATERIALIZED\s*|MATERIALIZED\s*)?\(/gi;
  for (const m of masked.matchAll(re)) {
    let n = m[1]!;
    if (n[0] === '"' || n[0] === '`' || n[0] === '[') n = n.slice(1, -1).split(n[0] + n[0]).join(n[0]);
    out.add(n.toLowerCase());
  }
  return out;
}

// ---- FTS5 -----------------------------------------------------------------------------------------------------------------------------
interface Tok { t: 'w' | 'q' | '(' | ')' | ',' | '='; v: string }
/** Tokenizes `s` the way FTS5 reads its arguments. Returns null for anything it cannot read (a comment, an unterminated quote): fail closed. */
function tokenize(s: string): Tok[] | null {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f') { i++; continue; }
    if (c === '-' && s[i + 1] === '-') return null;
    if (c === '/' && s[i + 1] === '*') return null;
    if (c === '(' || c === ')' || c === ',' || c === '=') { out.push({ t: c, v: c }); i++; continue; }
    if (c === "'" || c === '"' || c === '`' || c === '[') {
      const e = skipQuoted(s, i);
      if (e < 0) return null;
      const body = s.slice(i + 1, e - 1);
      out.push({ t: 'q', v: c === '[' ? body : body.split(c + c).join(c) });
      i = e; continue;
    }
    let j = i;
    while (j < s.length && !/[\s(),='"`[\];]/.test(s[j]!)) j++;
    if (j === i) return null;
    out.push({ t: 'w', v: s.slice(i, j) });
    i = j;
  }
  return out;
}

/**
 * Checks the text of a `CREATE VIRTUAL TABLE` row of `sqlite_schema`: the module must be fts5 and every argument must be a column (optionally
 * UNINDEXED) or an allowed option. Refuses `content`, `content_rowid`, `contentless_delete`, `contentless_unindexed`, custom tokenizers and any
 * text it cannot read. Returns the reason, or null when the table is acceptable.
 */
export function fts5Problem(createSql: string): string | null {
  const tk = tokenize(createSql);
  if (!tk) return 'fts5: unreadable table definition';
  let i = 0;
  const word = (w: string): boolean => { if (tk[i]?.t === 'w' && tk[i]!.v.toUpperCase() === w) { i++; return true; } return false; };
  if (!word('CREATE') || !word('VIRTUAL') || !word('TABLE')) return 'fts5: unreadable table definition';
  if (word('IF')) { if (!word('NOT') || !word('EXISTS')) return 'fts5: unreadable table definition'; }
  if (!tk[i] || (tk[i]!.t !== 'w' && tk[i]!.t !== 'q')) return 'fts5: unreadable table definition';
  i++;
  if (tk[i]?.t === 'w' && tk[i]!.v === '.') i += 2;
  if (!word('USING')) return 'fts5: unreadable table definition';
  const mod = tk[i];
  if (!mod || (mod.t !== 'w' && mod.t !== 'q') || mod.v.toLowerCase() !== 'fts5') return 'a virtual table that is not fts5';
  i++;
  if (i === tk.length) return null;
  if (tk[i]!.t !== '(') return 'fts5: unreadable table definition';
  i++;
  const segs: Tok[][] = [[]];
  for (; i < tk.length; i++) {
    const t = tk[i]!;
    if (t.t === ')') break;
    if (t.t === '(') return 'fts5: unreadable table definition';
    if (t.t === ',') segs.push([]); else segs[segs.length - 1]!.push(t);
  }
  if (tk[i]?.t !== ')' || i !== tk.length - 1) return 'fts5: unreadable table definition';
  for (const seg of segs) {
    if (seg.length === 0) return 'fts5: unreadable table definition';
    const eq = seg.findIndex(t => t.t === '=');
    if (eq >= 0) {
      if (eq !== 1 || seg.length !== 3 || seg[0]!.t === '=' || seg[2]!.t === '=') return 'fts5: unreadable table definition';
      const name = seg[0]!.v.toLowerCase();
      if (!FTS5_OPTIONS.has(name)) return `fts5 option ${name}`;
      if (name === 'tokenize') {
        const w = seg[2]!.v.trim().split(/\s+/);
        const first = (w[0] ?? '').toLowerCase();
        if (!BUILTIN_TOKENIZERS.has(first) || (first === 'porter' && w[1] !== undefined && !BUILTIN_TOKENIZERS.has(w[1].toLowerCase()))) return `fts5 tokenizer ${w[0] ?? ''}`;
      }
    } else {
      if (seg.length > 2 || (seg.length === 2 && seg[1]!.v.toUpperCase() !== 'UNINDEXED')) return 'fts5: unreadable table definition';
      if (seg.some(t => t.t === ',' || t.t === ')')) return 'fts5: unreadable table definition';
    }
  }
  return null;
}
