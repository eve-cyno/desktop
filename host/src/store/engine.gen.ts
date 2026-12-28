// GENERATED from host/../packages/store-core/src/engine.ts by scripts/sync-shared.mjs: do not edit.
// The store engine: open (host tables, pragmas, limits, quarantine check), migrate, query (read-only reader,
// keyset cursor, 1 MiB pages), write (one transaction), usage. It runs in the plugin's database process (the same source runs under system
// Node as the fake of fake.ts, over `:memory:`). Every plugin prepare and step runs inside `runAs(mode)`; the host's own statements run in
// host mode. Errors are `StoreError`s with a closed reason code; SQLite's text goes only into `detail`, never values or paths.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { GuardState, cteNames, endsWithComment, fts5Problem, guardText, isBlankSql, hasUpsertClause, isHostName, isReservedTableName, lexicalDeny, makePolicy, runAs, tailIsBlank } from './guard.gen';
import type { Mode } from './guard.gen';
import type { DbErrorCode, DbNamespace, DbOwned, DbParams, DbStatement, DbValue, MigrateParams, MigrateResult, QueryParams, QueryResult, UsageResult, WriteParams, WriteResult } from './types.gen';

/** The closed process reason codes. */
export type Reason =
  'guard' | 'sql' | 'statement' | 'owned' | 'cursor' | 'unsafe_int' | 'bad_params' | 'full_quota' | 'toobig' | 'nomem' | 'stopped' | 'gave_up' | 'open_failed' |
  'full_disk' | 'busy' | 'damaged' | 'damaged_again' | 'newer_file' | 'page_gone' | 'unsupported' | 'host_schema' | 'internal' | 'bad_backup';

const DEFINITIONS_OK_MAX_ENTRIES = 4096;
const DEFINITIONS_OK_MAX_BYTES = 1024 * 1024;   // total digest characters the verdict cache may hold
/** The cache key of a table definition and its index definitions: a sha256 over the length-prefixed texts, so two different lists never collide on a joined string. */
function definitionKey(sqls: string[]): string {
  const h = createHash('sha256');
  for (const sql of sqls) h.update(`${Buffer.byteLength(sql)}:`).update(sql);
  return h.digest('hex');
}

/** What the engine throws: a reason code, plus a detail for guard, sql, statement, owned and cursor (names only, never values or paths). */
export class StoreError extends Error {
  constructor(readonly reason: Reason, readonly detail?: string) { super(detail ?? reason); this.name = 'StoreError'; }
}

/** The API error code a reason maps to. */
export function reasonCode(r: Reason): DbErrorCode {
  switch (r) {
    case 'guard': case 'sql': case 'statement': case 'owned': case 'cursor': case 'unsafe_int': case 'bad_params': return 'bad_params';
    case 'full_quota': case 'toobig': case 'nomem': return 'too_large';
    case 'stopped': case 'gave_up': case 'open_failed': case 'full_disk': case 'busy': case 'damaged': case 'damaged_again': case 'newer_file': case 'page_gone': case 'unsupported': case 'bad_backup': return 'unavailable';
    case 'host_schema': case 'internal': return 'internal';
  }
}

/** The `DatabaseSync` class, passed in so the same source runs under Electron as Node (the gate) and system Node (the fake). */
export type DatabaseSyncClass = typeof import('node:sqlite').DatabaseSync;
export interface EngineOptions {
  DatabaseSync: DatabaseSyncClass;
  /** The database file; its directory is the engine's working directory. `:memory:` runs the fake's single-connection variant. */
  file: string;
  pluginId: string;
  /** `quotaMB * 256` (4 KiB pages). */
  quotaPages: number;
  /** True at the first open of this app session: `quick_check` runs. */
  firstInSession: boolean;
  /** When a file of this plugin was set aside earlier in this app session (main keeps it across process restarts): seeds the once-per-session limit and `usage().quarantinedAt`. */
  quarantinedAt?: number | null;
  now?: () => number;
  /** Called after a file was set aside (the process turns it into the `quarantined` message, 8). */
  onQuarantine?: (at: number, cause: DamageCause) => void;
  /** Restore: open a backup file for checking only (nothing is set aside, nothing is created); see `verifyBackup`. */
  verify?: true;
}
export interface Engine extends DbNamespace {
  /** Changes the page limit (a `quota` message). */
  setQuota(quotaPages: number): void;
  /** Idle-close maintenance, then close both connections. */
  close(): void;
  /** Host-mode owner delete for the fake: foreign keys off before `BEGIN`, the FTS5 predicate included. */
  ownerDelete(ids: number[]): void;
  /** Host-mode delete of every owned row whose owner is NOT in `keep` (a non-integer, non-NULL owner value goes too; a NULL owner stays). `keep` must not be empty (that is `ownedWipe`). For a selection that shrinks. */
  ownerKeep(keep: number[]): void;
  /** Host-mode delete of every owned row of every owned table: any non-NULL owner value (a NULL owner is a local row and stays). */
  ownedWipe(): void;
  /** Host-mode delete of every row of every user table (owned or not); the schema stays. */
  wipeAll(): void;
  /** `PRAGMA wal_checkpoint(TRUNCATE)`; returns the `busy` flag (0: the log is empty, so no deleted row is left in the -wal). */
  checkpoint(): number;
  /** Backup: a consistent copy of the database into the plain file name `name` beside it (`VACUUM INTO` on a throwaway connection; the engine's own connections keep `attach` at 0). Owned rows are in it: it is the user's own copy. */
  backup(name: string): void;
}

/**
 * Restore, the check before anything is replaced: `file` must be a database of this plugin (`evecyno_meta.plugin_id`), pass `quick_check` and the schema check (no trigger, no
 * foreign virtual table, the definition allow-list), not be newer than this host, and fit `quotaPages`. A file that fails is `bad_backup` (`newer_file` and `full_quota` keep their own
 * reasons). A good file is also put into the form the engine expects: `auto_vacuum=INCREMENTAL`, WAL. It never quarantines, creates or deletes anything.
 */
export function verifyBackup(o: Pick<EngineOptions, 'DatabaseSync' | 'file' | 'pluginId' | 'quotaPages'>): void {
  let e: StoreEngine | undefined;
  try {
    if (!fs.existsSync(o.file) || fs.statSync(o.file).size === 0) throw new StoreError('bad_backup');
    e = new StoreEngine({ ...o, firstInSession: true, verify: true });
    e.finishVerify();
  } catch (x) {
    if (x instanceof StoreError && (x.reason === 'newer_file' || x.reason === 'full_quota' || x.reason === 'full_disk' || x.reason === 'busy')) throw x;
    throw new StoreError('bad_backup');
  } finally { try { e?.close(); } catch { /* the check is over */ } }
}

/** The closed set of quarantine causes main logs: never an identifier or a text read from the file. */
export type DamageCause = 'notadb' | 'corrupt' | 'check_failed' | 'foreign_id' | 'trigger' | 'fts5_option' | 'reserved_name' | 'host_view' | 'default_fn';
/** Thrown inside the open for what only damage explains (a failed check, another plugin's id, a schema a plugin cannot create). */
class Damage extends Error { constructor(readonly why: DamageCause) { super(why); } }

const MiB = 1024 * 1024;
const PAGE_BYTES = 4096;
// Stamped into evecyno_meta.host_api; must equal HOST_API.version of host/src/manifest.ts (store-core cannot import host code): selftest-store PA-version-store-stamp compares them.
const HOST_API = '1.37.0';
const HOST_SCHEMA = 1;
const RESULT_CAP = MiB;
const DEFAULT_LIMIT = 10_000;
const MAX_LIMIT = 100_000;
const MAX_SQL = 100_000;
const CACHE_MAX = 128;
const WAL_TRUNCATE_ABOVE = 4 * MiB;
// Compaction after a delete (carry_plugin_db_compact): free pages count in neither `bytes` nor the quota, but they keep the file (and the WAL that
// wrote them) at its peak size. A commit that leaves at least COMPACT_MIN_FREE_PAGES free and a tenth of the file free runs `incremental_vacuum`
// (the file is auto_vacuum=INCREMENTAL from its first page) in steps of COMPACT_STEP_PAGES (one step frees that many pages but can write
// about 2-3 times as many to the WAL: the parent, overflow and pointer-map pages it touches; that is bounded, and the WAL is truncated after every
// step) while COMPACT_BUDGET_MS lasts. A file made by an older build with another auto_vacuum mode is never compacted (`autoVacuum`). Measured on a 70 MiB file
// with 90 % deleted (SQLite 3.51, Linux, NVMe): 16 steps, at most 8 ms each. What the budget leaves is taken by the next commit or by close.
const COMPACT_MIN_FREE_PAGES = 256;
const COMPACT_STEP_PAGES = 1024;
const COMPACT_BUDGET_MS = 50;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
// column 64 (SQLite's default is 2000): one result row holds at most 64 values of 1 MiB each, so its peak before the 1 MiB page cap is bounded
const LIMITS = { attach: 0, length: MiB, column: 64, sqlLength: MAX_SQL, vdbeOp: 500_000, exprDepth: 200, compoundSelect: 50, functionArg: 64, likePatternLength: 1000 };
const HOST_META_COLS = ['key', 'value'];
const HOST_OWNED_COLS = ['tbl', 'col', 'kind', 'cid'];
const TEXT = {
  stopped: 'the database process stopped', damaged: 'the database was damaged and was replaced', damagedAgain: 'the database is damaged again; restart EVE-Cyno',
  newer: 'the database was written by a newer EVE-Cyno', unsafe: 'a value is outside the safe integer range', big: 'a value is larger than 1 MiB',
  quota: 'the database is full', disk: 'the disk is full', nomem: 'the statement needs more memory than the store allows',
};

// ---- input checks (the `pick` rules of 3.4, kept here so the fake and the engine refuse the same things) -----------------------------------
const bad = (what: string): StoreError => new StoreError('bad_params', what);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array);
function onlyKeys(o: Record<string, unknown>, allowed: string[], what: string): void {
  for (const k of Object.keys(o)) if (o[k] !== undefined && !allowed.includes(k)) throw bad(`${what}: unknown field ${k}`);
}
function checkValue(v: unknown): DbValue {
  if (v === null || typeof v === 'string' || v instanceof Uint8Array) return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw bad('params: a number is not finite');
    if (Number.isInteger(v) && !Number.isSafeInteger(v)) throw new StoreError('unsafe_int', TEXT.unsafe);
    return v;
  }
  throw bad('params: a value is not null, a number, a string or a Uint8Array');
}
function checkParams(p: unknown): DbParams | undefined {
  if (p === undefined) return undefined;
  if (Array.isArray(p)) { if (p.length > 32_766) throw bad('params: too many'); return p.map(checkValue); }
  if (isObj(p)) {
    // Null prototype: a plugin-chosen key never reaches Object.prototype.
    const out: Record<string, DbValue> = Object.create(null);
    for (const k of Object.keys(p)) {
      if (['__proto__', 'constructor', 'prototype'].includes(k.replace(/^[:@$]/, ''))) throw bad('params: this name is reserved');
      if (k.replace(/^[:@$]/, '').toLowerCase().startsWith('evecyno_')) throw bad('params: names beginning with evecyno_ are reserved');
      out[k] = checkValue(p[k]);
    }
    return out;
  }
  throw bad('params: an array or an object is expected');
}
function checkSql(s: unknown, what: string): string {
  if (typeof s !== 'string' || s.length < 1 || s.length > MAX_SQL) throw bad(`${what}: sql must be 1-${MAX_SQL} characters`);
  if (s.includes('\u0000')) throw bad(`${what}: sql must not hold a NUL`);
  return s;
}
function checkStatement(s: unknown, what: string): { sql: string; params?: DbParams } {
  if (!isObj(s)) throw bad(`${what}: an object is expected`);
  onlyKeys(s, ['sql', 'params'], what);
  const params = checkParams(s.params);
  return { sql: checkSql(s.sql, what), ...(params ? { params } : {}) };
}
const checkName = (v: unknown, what: string): string => { if (typeof v !== 'string' || !NAME_RE.test(v)) throw bad(`${what}: not a valid name`); return v; };
function checkQuery(p: unknown): QueryParams & { limit: number } {
  if (!isObj(p)) throw bad('query: an object is expected');
  onlyKeys(p, ['sql', 'params', 'limit', 'keyset', 'cursor'], 'query');
  const sql = checkSql(p.sql, 'query');
  const params = checkParams(p.params);
  let limit = DEFAULT_LIMIT;
  if (p.limit !== undefined) {
    if (typeof p.limit !== 'number' || !Number.isInteger(p.limit) || p.limit < 1 || p.limit > MAX_LIMIT) throw bad(`query: limit must be an integer from 1 to ${MAX_LIMIT}`);
    limit = p.limit;
  }
  let keyset: string[] | undefined;
  if (p.keyset !== undefined) {
    if (!Array.isArray(p.keyset) || p.keyset.length < 1 || p.keyset.length > 4) throw bad('query: keyset needs 1-4 column names');
    keyset = p.keyset.map(k => checkName(k, 'query: keyset'));
  }
  let cursor: string | undefined;
  if (p.cursor !== undefined) {
    if (typeof p.cursor !== 'string' || p.cursor.length > 4096) throw bad('query: cursor must be a string of at most 4096 characters');
    if (!keyset) throw bad('query: cursor needs keyset');
    cursor = p.cursor;
  }
  return { sql, limit, ...(params ? { params } : {}), ...(keyset ? { keyset } : {}), ...(cursor ? { cursor } : {}) };
}
function checkWrite(p: unknown): { statements: { sql: string; params?: DbParams }[] } {
  if (!isObj(p)) throw bad('write: an object is expected');
  onlyKeys(p, ['statements'], 'write');
  if (!Array.isArray(p.statements) || p.statements.length < 1 || p.statements.length > 10_000) throw bad('write: 1-10000 statements are expected');
  return { statements: p.statements.map((s, i) => checkStatement(s, `statement ${i}`)) };
}
function checkMigrate(p: unknown): { version: number; statements: { sql: string; params?: DbParams }[]; owned: DbOwned[] } {
  if (!isObj(p)) throw bad('migrate: an object is expected');
  onlyKeys(p, ['version', 'statements', 'owned'], 'migrate');
  if (typeof p.version !== 'number' || !Number.isInteger(p.version) || p.version < 1 || p.version > 2 ** 31 - 1) throw bad('migrate: version must be an integer from 1 to 2147483647');
  if (!Array.isArray(p.statements) || p.statements.length > 1000) throw bad('migrate: at most 1000 statements');
  if (!Array.isArray(p.owned) || p.owned.length > 64) throw bad('migrate: owned lists at most 64 tables');
  const seen = new Set<string>();
  const owned = p.owned.map((o): DbOwned => {
    if (!isObj(o)) throw bad('migrate: owned entries are objects');
    onlyKeys(o, ['table', 'column'], 'migrate: owned');
    const e = { table: checkName(o.table, 'migrate: owned table'), column: checkName(o.column, 'migrate: owned column') };
    if (seen.has(e.table.toLowerCase())) throw bad('migrate: a table is listed twice in owned');
    seen.add(e.table.toLowerCase());
    return e;
  });
  const statements = p.statements.map((s, i) => typeof s === 'string' ? { sql: checkSql(s, `statement ${i}`) } : checkStatement(s, `statement ${i}`));
  return { version: p.version, statements, owned };
}

// ---- results ----------------------------------------------------------------------------------------------------------------------------
const valueBytes = (v: DbValue): number => v === null ? 4 : typeof v === 'number' ? String(v).length : typeof v === 'string' ? v.length + 2 : v.byteLength;
const q = (name: string): string => `"${name.replace(/"/g, '""')}"`;
const errOf = (e: unknown): { code?: string; errcode?: number; message: string } => (typeof e === 'object' && e !== null ? e as { code?: string; errcode?: number; message: string } : { message: String(e) });
const primaryCode = (e: unknown): number => { const c = errOf(e).errcode; return typeof c === 'number' ? c & 0xff : 0; };
const trim = (s: string): string => s.replace(/\s+/g, ' ').slice(0, 150);

/** A prepared plugin statement and whether compiling it reached an `INSERT` on a user table (the cache keeps the flag: a cached statement is not authorized again). */
interface Prepared { stmt: StatementSync; inserts: boolean; upsert: boolean; ctes: ReadonlySet<string> }
let heapLimitsSet = false;

/** Renames over an existing file; a Windows scanner may hold either for a moment, so a short retry. */
function renameOver(from: string, to: string): void {
  for (let i = 0; ; i++) {
    try { fs.renameSync(from, to); return; } catch (e) {
      const c = (e as NodeJS.ErrnoException).code;
      if (i >= 5 || (c !== 'EPERM' && c !== 'EBUSY' && c !== 'EACCES')) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

/** Opens the engine on `o.file` (host mode); throws a `StoreError` when it cannot. */
export function openEngine(o: EngineOptions): Engine { return new StoreEngine(o); }

class StoreEngine implements Engine {
  private w!: DatabaseSync;
  private r: DatabaseSync | null = null;
  private readonly st = new GuardState();
  private readonly caches = { w: new Map<string, Prepared>(), r: new Map<string, Prepared>() };
  private readonly hostStmts = new Map<string, StatementSync>();
  private closed = false;
  private dead: StoreError | null = null;
  private quarantinedAt: number | null = null;
  private quarantineUsed = false;
  private opened = false;
  private autoVacuum = 0;
  private quotaPages: number;
  private readonly memory: boolean;
  private readonly now: () => number;

  constructor(private readonly o: EngineOptions) {
    this.quotaPages = o.quotaPages;
    this.memory = o.file === ':memory:';
    this.now = o.now ?? Date.now;
    if (typeof o.quarantinedAt === 'number') { this.quarantinedAt = o.quarantinedAt; this.quarantineUsed = true; }
    // The first open of a session opens at once (it runs quick_check and may set a damaged file aside); a later open waits for the first call, so a
    // store that is not in use leaves no -wal or -shm behind.
    // A refused file throws out of the constructor, so `verifyBackup` never gets an engine to close: the writer is closed here (an open file cannot be deleted on Windows).
    if (o.verify) { try { this.openFiles(true); } catch (e) { this.closeConnections(); throw e; } this.opened = true; return; }
    if (this.memory || o.firstInSession) this.tryOpen(o.firstInSession, true);
  }

  /** `verifyBackup`: the size against the quota, then the form of a database this engine made. */
  finishVerify(): void {
    if (this.pragmaInt('page_count') > this.quotaPages) throw new StoreError('full_quota');
    this.closeConnections();
    // `VACUUM INTO` a sibling file makes the auto_vacuum setting real without a temp database: a plain VACUUM builds one that spills to a temp file past the page cache
    // (the shipped SQLite is TEMP_STORE=1), and the store process on Windows has no temp directory (so no temp files). The connection is short-lived:
    // the engine's own connections allow no attached database.
    const vac = `${this.o.file}.vac`;
    fs.rmSync(vac, { force: true });
    let done = false;
    try {
      const db = new this.o.DatabaseSync(this.o.file, { timeout: 2000, limits: { ...LIMITS, attach: 1 } });
      try {
        db.enableDefensive(true);
        db.exec('PRAGMA temp_store = MEMORY');
        db.exec('PRAGMA auto_vacuum = INCREMENTAL');
        db.prepare('VACUUM INTO ?').run(vac);
      } finally { try { db.close(); } catch { /* already closed */ } }
      renameOver(vac, this.o.file);
      done = true;
    } finally { if (!done) try { fs.rmSync(vac, { force: true }); fs.rmSync(`${vac}-journal`, { force: true }); } catch { /* a later check removes it */ } }
    const db = new this.o.DatabaseSync(this.o.file, { timeout: 2000, limits: LIMITS });
    try {
      db.enableDefensive(true);
      db.exec('PRAGMA temp_store = MEMORY');
      if (String((db.prepare('PRAGMA journal_mode = WAL').get() as { journal_mode: string }).journal_mode).toLowerCase() !== 'wal') throw new StoreError('bad_backup');
      if (Number((db.prepare('PRAGMA page_count').get() as { page_count: number }).page_count) > this.quotaPages) throw new StoreError('full_quota');
    } finally { try { db.close(); } catch { /* already closed */ } }
  }

  /**
   * Opens the files. Damage found here (NOTADB, a failed check, a refused schema) is set aside once: at the first open of a session the open then
   * repeats on a fresh file (`silent`); at a later open the call that triggered it fails `damaged` (8).
   */
  private tryOpen(firstInSession: boolean, silent: boolean): void {
    let first = firstInSession;
    for (;;) {
      try { this.openFiles(first); this.opened = true; return; } catch (e) {
        const why = this.memory ? null : this.damage(e);
        this.closeConnections();
        if (why === 'unknown') throw new StoreError('busy');
        if (why === null) throw this.toStoreError(e);
        if (this.quarantineUsed) { this.dead = new StoreError('damaged_again', TEXT.damagedAgain); throw this.dead; }
        if (!silent) throw this.onDamage(why);
        this.quarantine(why);
        first = false;   // a fresh empty file has nothing to check
      }
    }
  }

  // ---- host statements ----------------------------------------------------------------------------------------------------------------
  private host<T>(fn: (db: DatabaseSync) => T): T { return runAs('host', () => fn(this.w)); }
  private hostAll(sql: string, ...args: (DbValue)[]): Record<string, unknown>[] {
    return runAs('host', () => this.w.prepare(sql).all(...args)) as Record<string, unknown>[];
  }
  private hostGet(sql: string, ...args: DbValue[]): Record<string, unknown> | undefined {
    return runAs('host', () => this.w.prepare(sql).get(...args)) as Record<string, unknown> | undefined;
  }
  private hostCached(sql: string): StatementSync {
    let s = this.hostStmts.get(sql);
    if (!s) { s = runAs('host', () => this.w.prepare(sql)); this.hostStmts.set(sql, s); }
    return s;
  }
  private hostExec(sql: string): void { runAs('host', () => this.w.exec(sql)); }
  private pragmaInt(name: string): number { return Number((this.hostGet(`PRAGMA ${name}`) ?? {})[name] ?? 0); }

  // ---- open ---------------------------------------------------------------------------------------------------------------------------
  private checkLinks(): void {
    if (this.memory) return;
    for (const suffix of ['', '-wal', '-shm']) {
      const f = this.o.file + suffix;
      try { if (fs.lstatSync(f).isSymbolicLink()) throw new StoreError('open_failed'); } catch (e) { if (e instanceof StoreError) throw e; }
    }
  }

  /** A configured connection: defensive mode, the connection pragmas, the authorizer. The writer carries the quota and the log limits. */
  private connect(readOnly: boolean): DatabaseSync {
    const db = new this.o.DatabaseSync(this.o.file, { timeout: 2000, readOnly, limits: LIMITS });
    try { this.configure(db, readOnly); } catch (e) { try { db.close(); } catch { /* already unusable */ } throw e; }
    return db;
  }

  private configure(db: DatabaseSync, readOnly: boolean): void {
    db.enableDefensive(true);
    runAs('host', () => {
      if (!readOnly) db.exec(`PRAGMA max_page_count = ${this.quotaPages}`);
      const pragmas = ['foreign_keys=ON', 'trusted_schema=OFF', 'temp_store=MEMORY', 'cache_size=-8192', 'mmap_size=0'];
      if (!readOnly) pragmas.push('synchronous=NORMAL', 'secure_delete=ON', 'journal_size_limit=4194304');
      for (const p of pragmas) db.exec(`PRAGMA ${p}`);
      if (!heapLimitsSet) { db.exec('PRAGMA hard_heap_limit=268435456'); db.exec('PRAGMA soft_heap_limit=134217728'); heapLimitsSet = true; }
    });
    db.setAuthorizer(makePolicy(this.st));
  }

  private openFiles(firstInSession: boolean): void {
    this.checkLinks();
    const isNew = this.memory || !fs.existsSync(this.o.file) || fs.statSync(this.o.file).size === 0;
    const first = new this.o.DatabaseSync(this.o.file, { timeout: 2000, limits: LIMITS });
    try {
      // in this order on a new file: auto_vacuum set after WAL has no effect
      if (isNew) {
        runAs('host', () => {
          first.enableDefensive(true);
          first.exec('PRAGMA page_size=4096');
          first.exec('PRAGMA auto_vacuum=INCREMENTAL');
          if (!this.memory) first.exec('PRAGMA journal_mode=WAL');
        });
      }
      if (this.memory) { this.w = first; this.configure(first, false); } else { first.close(); this.w = this.connect(false); }
    } catch (e) { try { first.close(); } catch { /* closed above, or unusable */ } throw e; }
    this.st.clearCall();
    if (isNew) this.createHostSchema();
    this.loadHostMeta();
    if (firstInSession && !this.memory) this.quickCheck();
    const problem = this.checkSchema();
    if (problem) throw problem.host ? new StoreError('host_schema') : new Damage(problem.cause!);
    this.loadOwned();
    this.loadTables();
    this.autoVacuum = this.pragmaInt('auto_vacuum');   // 2 = INCREMENTAL; read once at open, compact() skips any other mode
    this.keepSecureDelete();
  }

  /** FTS5 `secure-delete` stays on for every owned FTS5 table: a plugin can switch it off with a write, so it is set again at open and after every write. Best effort. */
  private keepSecureDelete(): void {
    try {
      for (const r of this.hostAll(`SELECT tbl FROM evecyno_owned WHERE kind = 'fts5'`)) {
        const t = String(r.tbl);
        const v = this.hostGet(`SELECT v FROM ${q(`${t}_config`)} WHERE k = 'secure-delete'`);
        if (!v || Number(v.v) !== 1) this.hostExec(`INSERT INTO ${q(t)} (${q(t)}, rank) VALUES ('secure-delete', 1)`);
      }
    } catch { /* the next write or open tries again */ }
  }

  private createHostSchema(): void {
    this.hostExec('BEGIN IMMEDIATE');
    try {
      this.hostExec('CREATE TABLE evecyno_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT');
      this.hostExec('CREATE TABLE evecyno_owned (tbl TEXT PRIMARY KEY, col TEXT NOT NULL, kind TEXT NOT NULL, cid INTEGER NOT NULL) STRICT');
      const ins = this.hostCached('INSERT INTO evecyno_meta (key, value) VALUES (?, ?)');
      for (const [k, v] of [['host_schema', String(HOST_SCHEMA)], ['plugin_id', this.o.pluginId], ['created', String(this.now())], ['host_api', HOST_API]] as [string, string][]) runAs('host', () => ins.run(k, v));
      this.hostExec('COMMIT');
    } catch (e) { try { this.hostExec('ROLLBACK'); } catch { /* nothing open */ } throw e; }
  }

  /** The host tables' version and owner: a newer file is `unavailable`, other host columns are `internal`; neither quarantines. */
  private loadHostMeta(): void {
    let meta: Map<string, string>;
    try { meta = new Map(this.hostAll('SELECT key, value FROM evecyno_meta').map(r => [String(r.key), String(r.value)])); } catch (e) {
      if (primaryCode(e) === 1) throw new StoreError('host_schema');   // no such table
      throw e;
    }
    const hs = Number(meta.get('host_schema'));
    if (!Number.isInteger(hs) || hs < 1) throw new StoreError('host_schema');
    if (hs > HOST_SCHEMA) throw new StoreError('newer_file', TEXT.newer);
    if (meta.get('plugin_id') !== this.o.pluginId) throw new Damage('foreign_id');
  }

  private quickCheck(): void {
    const rows = this.hostAll('PRAGMA quick_check(1)');
    const first = rows[0] ? String(Object.values(rows[0])[0]) : 'ok';
    if (first !== 'ok') throw new Damage('check_failed');
  }


  private loadOwned(): void {
    this.st.owned = new Map(this.hostAll('SELECT lower(tbl) AS t, lower(col) AS c FROM evecyno_owned').map(r => [String(r.t), String(r.c)]));
  }
  private loadTables(): void {
    this.st.tables = new Set(this.hostAll(`SELECT lower(name) AS n FROM sqlite_schema WHERE type IN ('table', 'view')`).map(r => String(r.n)).filter(n => !isHostName(n)));
  }

  /** The schema check: what a plugin cannot create is `host: false` (quarantines at open, refuses a migrate); host-table problems are `host: true`. */
  private checkSchema(): { host: boolean; text: string; cause?: DamageCause } | null {
    const rows = this.hostAll('SELECT type, name, sql FROM sqlite_schema');
    const names = new Set(rows.filter(r => r.type === 'table').map(r => String(r.name).toLowerCase()));
    for (const r of rows) {
      const name = String(r.name), type = String(r.type), sql = typeof r.sql === 'string' ? r.sql : '';
      if (type === 'trigger') return { host: false, text: 'a trigger', cause: 'trigger' };
      if (type === 'table' && /^\s*create\s+virtual\s+table/i.test(sql)) {
        const p = fts5Problem(sql);
        if (p) return { host: false, text: p, cause: 'fts5_option' };
        if (!names.has(`${name.toLowerCase()}_content`)) return { host: false, text: 'an fts5 table without its own content', cause: 'fts5_option' };
      }
      if ((type === 'table' || type === 'view') && !name.toLowerCase().startsWith('sqlite_')) {
        const host = name.toLowerCase() === 'evecyno_meta' || name.toLowerCase() === 'evecyno_owned';
        if (!host && (isHostName(name) || isReservedTableName(name))) return { host: false, text: `a table named ${name}`, cause: 'reserved_name' };
        if (type === 'view' && /evecyno_/i.test(sql)) return { host: false, text: 'a view over the host tables', cause: 'host_view' };
        if (type === 'table' && !host && /evecyno_/i.test(sql)) return { host: false, text: 'a table that names the host tables', cause: 'host_view' };   // a foreign key into them (fuzz)
      }
    }
    const dp = this.definitionProblem();
    if (dp) return dp;
    const cols = (t: string): string[] => this.hostAll('SELECT name FROM pragma_table_info(?)', t).map(r => String(r.name));
    if (cols('evecyno_meta').join() !== HOST_META_COLS.join() || cols('evecyno_owned').join() !== HOST_OWNED_COLS.join()) return { host: true, text: 'host tables' };
    return null;
  }

  /**
   * Every expression of a stored table definition is held to the function allow-list that CREATE TABLE enforces. SQLite resolves a
   * generated column, a CHECK and an index expression with the authorizer at CREATE time only: ALTER TABLE ... ADD COLUMN and a schema reload skip it, so
   * the denied function would run later (from a query, an INSERT, or the nested quick_check of the ALTER itself). A DEFAULT is not resolved at CREATE at
   * all. So the stored text of each table and its indexes is created again on a throwaway in-memory connection under the migrate policy, and each stored
   * DEFAULT is prepared there. A text that cannot be created or prepared is refused too (fail closed). The verdict depends on the text alone and is cached.
   */
  private definitionProblem(rows: { type: string; name: string; tbl: string; sql: string }[] = this.storedDefinitions()): { host: boolean; text: string; cause: DamageCause } | null {
    const tables = rows.filter(r => r.type === 'table' && /^\s*create\s+table/i.test(r.sql) && !r.name.toLowerCase().startsWith('sqlite_') && !isHostName(r.name));
    const groups = tables.map(t => ({ t, ix: rows.filter(r => r.type === 'index' && r.tbl.toLowerCase() === t.name.toLowerCase()) }))
      .map(g => ({ ...g, key: definitionKey([g.t.sql, ...g.ix.map(i => i.sql)]) }))
      .filter(g => !this.definitionsOk.has(g.key));
    if (groups.length === 0) return null;
    for (const g of groups) {
      const why = this.scratch((db, st) => {
        const name = g.t.name;
        const fail = (): string => st.lastDeny !== null ? `${st.lastDeny} in the definition of ${name}` : `the definition of ${name} that cannot be read`;
        for (const sql of [g.t.sql, ...g.ix.map(i => i.sql)]) {
          st.lastDeny = null;
          try { runAs('migrate', () => db.exec(sql)); } catch { return fail(); }
        }
        for (const c of runAs('host', () => db.prepare('SELECT dflt_value AS d FROM pragma_table_xinfo(?) WHERE dflt_value IS NOT NULL').all(name)) as { d: string }[]) {
          st.lastDeny = null;
          try { runAs('migrate', () => db.prepare(`SELECT (${String(c.d)}\n)`)); } catch { return fail(); }   // closed on a new line: a trailing -- comment would swallow the parenthesis
        }
        return null;
      });
      if (why !== null) return { host: false, text: why, cause: 'default_fn' };
      if (this.definitionsOk.size >= DEFINITIONS_OK_MAX_ENTRIES || (this.definitionsOk.size + 1) * g.key.length > DEFINITIONS_OK_MAX_BYTES) this.definitionsOk.clear();
      this.definitionsOk.add(g.key);
    }
    return null;
  }
  /** Verdict cache of definitionProblem: sha256 digests of the approved definition texts, never the texts (a 90 KB definition per RENAME COLUMN filled the 256 MB heap). */
  private readonly definitionsOk = new Set<string>();

  private storedDefinitions(): { type: string; name: string; tbl: string; sql: string }[] {
    return this.hostAll(`SELECT type, name, tbl_name AS tbl, sql FROM sqlite_schema WHERE type IN ('table', 'index') AND sql IS NOT NULL`)
      .map(r => ({ type: String(r.type), name: String(r.name), tbl: String(r.tbl), sql: String(r.sql) }));
  }

  /** A throwaway in-memory connection under the same policy and limits as the plugin connection, with a guard state of its own (nothing it does is noted on the real one). */
  private scratch<T>(fn: (db: DatabaseSync, st: GuardState) => T): T {
    const db = new this.o.DatabaseSync(':memory:', { limits: LIMITS });
    try {
      db.enableDefensive(true);
      const st = new GuardState();
      st.tables = new Set(this.st.tables);
      db.setAuthorizer(makePolicy(st));
      return fn(db, st);
    } finally { try { db.close(); } catch { /* already closed */ } }
  }

  /**
   * ALTER TABLE ... ADD COLUMN with a generated column or a CHECK runs its expression over every existing row inside the ALTER itself (a nested quick_check), and
   * a function in a DEFAULT can run there too. So the ALTER is first run on an empty copy of the table's stored definition, and the table it leaves is
   * checked with `definitionProblem` before the real ALTER touches a row.
   */
  private alterDryRun(sql: string, table: string): void {
    const rows = this.storedDefinitions().filter(r => r.tbl.toLowerCase() === table.toLowerCase());
    const main = rows.find(r => r.type === 'table');
    if (!main || !/^\s*create\s+table/i.test(main.sql)) return;   // no such table (the real statement says so), or a virtual table: no column to add
    const after = this.scratch((db, st) => {
      runAs('host', () => { for (const r of [main, ...rows.filter(x => x.type === 'index')]) db.exec(r.sql); });
      st.tables.add(table.toLowerCase());
      st.lastDeny = null;
      try { runAs('migrate', () => { db.prepare(sql).run(); }); } catch (e) {
        if (st.lastDeny !== null) throw new StoreError('guard', `guard: ${st.lastDeny} is not allowed`);
        throw e;
      }
      return runAs('host', () => db.prepare(`SELECT type, name, tbl_name AS tbl, sql FROM sqlite_schema WHERE type IN ('table', 'index') AND sql IS NOT NULL`).all()) as { type: string; name: string; tbl: string; sql: string }[];
    });
    const dp = this.definitionProblem(after);
    if (dp) throw new StoreError('guard', `guard: ${dp.text} is not allowed`);
  }

  // ---- damage and quarantine (8) -------------------------------------------------------------------------------------------------------
  /** Why `e` means a damaged file (NOTADB, a failed check, a refused schema, a CORRUPT that `quick_check` confirms), null when it does not, 'unknown' when the check itself failed. */
  private damage(e: unknown): DamageCause | 'unknown' | null {
    if (e instanceof Damage) return e.why;
    const pc = primaryCode(e);
    if (pc === 26) return 'notadb';
    if (pc !== 11) return null;
    // A CORRUPT is only a suspicion: a plugin can provoke one. The check runs on its own read-only connection: a schema that does not parse
    // makes the connection that met it unusable (it never got assigned, or it is closed by now), so `this.w` cannot confirm it.
    let probe: DatabaseSync | null = null;
    try {
      let r: Record<string, unknown>[];
      if (this.memory) r = this.hostAll('PRAGMA quick_check(1)');
      else { probe = new this.o.DatabaseSync(this.o.file, { timeout: 2000, readOnly: true }); r = probe.prepare('PRAGMA quick_check(1)').all() as Record<string, unknown>[]; }
      return (r[0] ? String(Object.values(r[0])[0]) : 'ok') !== 'ok' ? 'corrupt' : null;
    } catch (x) {
      const pcx = primaryCode(x);
      return pcx === 11 || pcx === 26 ? 'corrupt' : 'unknown';
    } finally { try { probe?.close(); } catch { /* already closed */ } }
  }

  private closeConnections(): void {
    this.hostStmts.clear(); this.caches.w.clear(); this.caches.r.clear();
    for (const db of [this.r, this.w]) { try { db?.close(); } catch { /* closed or never opened */ } }
    this.r = null;
  }

  /** Sets the damaged file aside (8, steps): both connections closed first, links checked, one kept copy, a fresh file made by the caller's open. */
  private quarantine(cause: DamageCause): void {
    this.closeConnections();
    if (this.memory) { this.quarantineUsed = true; this.quarantinedAt = this.now(); this.o.onQuarantine?.(this.quarantinedAt, cause); return; }
    this.checkLinks();
    const file = this.o.file, dir = path.dirname(file), base = path.basename(file);
    let stamp = this.now();
    while (fs.existsSync(`${file}.corrupt-${stamp}`)) stamp++;
    const target = `${file}.corrupt-${stamp}`;
    try {
      fs.renameSync(file, target);
      if (fs.existsSync(`${file}-wal`)) fs.renameSync(`${file}-wal`, `${target}-wal`);
      fs.rmSync(`${file}-shm`, { force: true });
    } catch { throw new StoreError('busy'); }
    for (const f of fs.readdirSync(dir)) {   // only the newest copy is kept: it may hold owned rows
      if (f.startsWith(`${base}.corrupt-`) && f !== `${base}.corrupt-${stamp}` && f !== `${base}.corrupt-${stamp}-wal`) fs.rmSync(path.join(dir, f), { force: true });
    }
    this.quarantineUsed = true;
    this.quarantinedAt = this.now();
    this.o.onQuarantine?.(this.quarantinedAt, cause);
  }

  /** Called with a damage cause during a call: quarantines (once per session) and returns the error the call fails with. */
  private onDamage(cause: DamageCause): StoreError {
    if (this.quarantineUsed) {
      this.closeConnections();
      this.dead = new StoreError('damaged_again', TEXT.damagedAgain);
      return this.dead;
    }
    this.opened = false;
    try { this.quarantine(cause); this.openFiles(false); this.opened = true; } catch (e) { this.closeConnections(); this.opened = false; return e instanceof StoreError ? e : this.toStoreError(e); }   // a failed rename or open is retried by the next call
    return new StoreError('damaged', TEXT.damaged);
  }

  // ---- errors -------------------------------------------------------------------------------------------------------------------------
  /** Maps an error from SQLite or Node to a reason (never quarantines; `idx` is the statement index of a write or migrate). */
  private toStoreError(e: unknown, idx?: number): StoreError {
    if (e instanceof StoreError) return e;
    const x = errOf(e);
    const pc = primaryCode(e);
    const text = trim(x.message);
    switch (pc) {
      case 23: return new StoreError('guard', guardText(this.st));
      case 13: {
        // SQLite rolls a whole transaction back on FULL, so the page count may already be low: a quota hit shows as a full page limit, or as room left on the disk
        let quota = false;
        try { quota = this.pragmaInt('page_count') >= this.pragmaInt('max_page_count') - 8; } catch { /* keep the disk reading */ }
        if (!quota) {
          if (this.memory) quota = true;
          else { try { const s = fs.statfsSync(path.dirname(this.o.file)); quota = Number(s.bavail) * Number(s.bsize) > 16 * MiB; } catch { /* unknown: report the disk */ } }
        }
        return quota ? new StoreError('full_quota', TEXT.quota) : new StoreError('full_disk', TEXT.disk);
      }
      case 18: return new StoreError('toobig', TEXT.big);
      case 7: return new StoreError('nomem', TEXT.nomem);
      case 5: case 6: return new StoreError('busy');
      case 10: case 14: return new StoreError('open_failed');
      case 26: case 11: return new StoreError('internal');
      case 0: break;
      default: return idx === undefined ? new StoreError('sql', `sql: ${text}`) : new StoreError('statement', `statement ${idx}: ${text}`);
    }
    if (x.code === 'ERR_OUT_OF_RANGE') return new StoreError('unsafe_int', TEXT.unsafe);
    if (typeof x.code === 'string' && x.code.startsWith('ERR_INVALID')) return idx === undefined ? new StoreError('sql', `sql: ${text}`) : new StoreError('statement', `statement ${idx}: ${text}`);
    return new StoreError('internal');
  }

  /** SQLITE_FULL is told apart (quota or disk) while the failed transaction is still open, before a rollback frees its pages. */
  private mapFull(e: unknown): unknown { return primaryCode(e) === 13 ? this.toStoreError(e, (e as { stmtIndex?: number }).stmtIndex) : e; }

  /** Runs one API call: the checks of `enter`, then `fn`; SQLite damage quarantines, anything else is mapped. */
  private run<T>(fn: () => T): T {
    try { this.enter(); return fn(); } catch (e) {
      if (e instanceof StoreError) throw e;
      const why = this.damage(e);
      if (why === 'unknown') throw new StoreError('busy');
      if (why) throw this.onDamage(why);
      throw this.toStoreError(e, (e as { stmtIndex?: number }).stmtIndex);
    }
  }

  private enter(): void {
    if (this.closed) throw new StoreError('stopped', TEXT.stopped);
    if (this.dead) throw this.dead;
    if (!this.opened) this.tryOpen(false, false);
  }

  // ---- plugin statements ----------------------------------------------------------------------------------------------------------------
  private reader(): DatabaseSync {
    if (this.memory) return this.w;
    if (!this.r) this.r = this.connect(true);
    return this.r;
  }

  /** Prepares one plugin statement in `mode` (never in host mode) and checks that `sql` holds nothing after it. */
  private prepare(which: 'w' | 'r', mode: Exclude<Mode, 'host'>, sql: string, cache: boolean): Prepared {
    const key = `${mode}\u0000${sql}`;
    const hit = cache ? this.caches[which].get(key) : undefined;
    if (hit) return hit;
    if (isBlankSql(sql)) throw new StoreError('sql', 'sql: the statement is empty');
    const lex = lexicalDeny(sql);
    if (lex) throw new StoreError('guard', `guard: ${lex} is not allowed`);
    this.st.lastDeny = null;
    this.st.inserted = false; this.st.updated = false;
    const ctes = cteNames(sql);
    this.st.ctes = ctes;
    const db = which === 'w' ? this.w : this.reader();
    const stmt = runAs(mode, () => db.prepare(sql));
    const src = stmt.sourceSQL;
    if (!sql.startsWith(src) || !tailIsBlank(sql.slice(src.length))) throw new StoreError('guard', 'guard: more than one statement is not allowed');
    stmt.setReturnArrays(true);
    const prepared = { stmt, inserts: this.st.inserted, upsert: this.st.inserted && this.st.updated && hasUpsertClause(sql), ctes };
    if (cache) {
      const c = this.caches[which];
      if (c.size >= CACHE_MAX) c.delete(c.keys().next().value as string);
      c.set(key, prepared);
    }
    return prepared;
  }
  private clearCaches(): void { this.caches.w.clear(); this.caches.r.clear(); }

  private static args(params: DbParams | undefined, extra?: Record<string, DbValue>): unknown[] {
    if (!params) return extra ? [extra] : [];
    if (Array.isArray(params)) return extra ? [extra, ...params] : params;
    return [extra ? { ...params, ...extra } : params];
  }

  // ---- migrate -----------------------------------------------------------------------------------------------------------------------------
  async migrate(p: MigrateParams): Promise<MigrateResult> {
    const c = checkMigrate(p);
    return this.run(() => this.doMigrate(c));
  }

  private doMigrate(p: { version: number; statements: { sql: string; params?: DbParams }[]; owned: DbOwned[] }): MigrateResult {
    const from = this.pragmaInt('user_version');
    if (p.version <= from) return { ran: false, from, to: from };
    const st = this.st;
    const stored = this.hostAll('SELECT tbl, col, kind, cid FROM evecyno_owned').map(r => ({ tbl: String(r.tbl), col: String(r.col), kind: String(r.kind), cid: Number(r.cid) }));
    const snapshot = (): Map<string, string> => new Map(stored.map(s => [s.tbl.toLowerCase(), this.rootKey(s.tbl.toLowerCase(), s.kind)]));
    let rootBefore = snapshot();
    const frozen = new Set<string>();   // an owned table an ALTER TABLE renamed away: its snapshot stays, so a new table of the old name is not taken for it
    st.dropped.clear();
    st.callOwned = new Map(p.owned.map(o => [o.table.toLowerCase(), o.column.toLowerCase()]));
    let newOwned: Map<string, string> | null = null;
    this.hostExec('BEGIN IMMEDIATE');
    try {
      p.statements.forEach((s, i) => {
        try {
          st.altered = false; st.alterTable = null; st.ddl = false;
          const droppedBefore = new Set(st.dropped);
          const stmt = this.prepare('w', 'migrate', s.sql, false).stmt;
          if (st.altered && st.alterTable !== null) this.alterDryRun(s.sql, st.alterTable);   // before the ALTER can run on a row
          const args = StoreEngine.args(s.params);
          runAs('migrate', () => { if (stmt.columns().length > 0) this.drain(stmt, args, 'migrate'); else stmt.run(...args as never[]); });
          // The authorizer names a table at prepare time; it counts as dropped only when this statement really removed it (DROP TABLE IF EXISTS temp.o names o, drops nothing of main)
          for (const d of [...st.dropped]) {
            if (!droppedBefore.has(d) && this.hostGet(`SELECT 1 AS x FROM sqlite_schema WHERE type = 'table' AND lower(name) = ?`, d)) st.dropped.delete(d);
          }
        } catch (e) { if (e instanceof Error) (e as { stmtIndex?: number }).stmtIndex = i; throw e; }
        // A DEFAULT, CHECK or generated column that names a denied function runs at the next INSERT or read of this same call, so the stored definitions are checked as soon as a CREATE or ALTER made one
        if (st.ddl) {
          const dp = this.definitionProblem();
          if (dp) throw Object.assign(new StoreError('guard', `guard: ${dp.text} is not allowed`), { stmtIndex: i });
        }
        // An ALTER that takes a stored owned name away is a rename (a DROP names the table in st.dropped). Refuse it here: a later DROP of a lower table
        // can hand the old root page to a new table of that name, and the root page alone cannot tell the two apart
        if (st.altered) {
          for (const o of stored) {
            if (!st.dropped.has(o.tbl.toLowerCase()) && !this.hostGet(`SELECT 1 AS x FROM sqlite_schema WHERE type = 'table' AND lower(name) = ?`, o.tbl.toLowerCase())) {
              throw new StoreError('owned', `owned: ${o.tbl} was renamed; drop it or keep it owned (rebuild by create, copy, drop, rename)`);
            }
          }
        }
        // A DROP can move the largest root page into the freed slot (auto_vacuum) and rewrite sqlite_schema.rootpage; only ALTER TABLE renames
        if (stored.length > 0) {
          const fresh = snapshot();
          if (st.altered) { for (const [k, r] of fresh) if (r === '') frozen.add(k); } else for (const [k, r] of fresh) if (!frozen.has(k)) rootBefore.set(k, r);
        }
        this.loadTables();
      });
      const entries = this.checkOwned(p.owned, stored, rootBefore);
      const problem = this.checkSchema();
      if (problem) throw problem.host ? new StoreError('host_schema') : new StoreError('guard', `guard: ${problem.text} is not allowed`);
      this.hostExec('DELETE FROM evecyno_owned');
      const ins = this.hostCached('INSERT INTO evecyno_owned (tbl, col, kind, cid) VALUES (?, ?, ?, ?)');
      for (const en of entries) runAs('host', () => ins.run(en.table, en.column, en.kind, en.cid));
      for (const en of entries) if (en.kind === 'fts5') this.hostExec(`INSERT INTO ${q(en.table)} (${q(en.table)}, rank) VALUES ('secure-delete', 1)`);
      this.hostExec(`PRAGMA user_version = ${p.version}`);
      this.hostExec('COMMIT');
      newOwned = new Map(entries.map(en => [en.table.toLowerCase(), en.column.toLowerCase()]));
    } catch (e) {
      const mapped = this.mapFull(e);
      try { this.hostExec('ROLLBACK'); } catch { /* the failed COMMIT already ended it */ }
      st.callOwned = null; st.dropped.clear();
      try { this.loadOwned(); this.loadTables(); } catch { /* the next call reloads */ }
      this.clearCaches();
      throw mapped;
    }
    st.callOwned = null; st.dropped.clear();
    st.owned = newOwned;   // only after COMMIT returned
    this.clearCaches();    // cached verdicts and statements go stale with the schema
    this.loadTables();
    if (!this.compact()) this.truncateWal(0);
    return { ran: true, from, to: p.version };
  }

  /** What identifies an owned table across a rename: its root page (an FTS5 table: the root page of its `_data` shadow). */
  private rootKey(table: string, kind: string): string {
    const r = this.hostGet(`SELECT rootpage FROM sqlite_schema WHERE type = 'table' AND lower(name) = ?`, kind === 'fts5' ? `${table}_data` : table);
    return r ? String(r.rootpage) : '';
  }

  /** The declared tables exist and are shaped so that an owner delete is exact; a stored owned table never becomes local. */
  private checkOwned(list: DbOwned[], stored: { tbl: string; col: string; kind: string; cid: number }[], rootBefore: Map<string, string>): { table: string; column: string; kind: string; cid: number }[] {
    const out: { table: string; column: string; kind: string; cid: number }[] = [];
    const fail = (m: string): never => { throw new StoreError('owned', `owned: ${m}`); };
    const listed = new Set(list.map(o => o.table.toLowerCase()));
    for (const o of list) {
      const t = o.table.toLowerCase(), col = o.column.toLowerCase();
      const info = this.hostGet(`SELECT type, strict FROM pragma_table_list WHERE schema = 'main' AND lower(name) = ?`, t);
      if (!info) fail(`${o.table} is not a table`);
      const type = String(info!.type);
      const cols = this.hostAll('SELECT cid, name, type, hidden, pk FROM pragma_table_xinfo(?)', t);
      const c = cols.find(x => String(x.name).toLowerCase() === col);
      if (!c) fail(`${o.table} has no column ${o.column}`);
      let kind = 'table';
      if (type === 'virtual') {
        kind = 'fts5';
        if (Number(c!.hidden) !== 0) fail(`${o.table}.${o.column} is not a column`);
      } else if (type === 'table') {
        if (Number(info!.strict) !== 1) fail(`${o.table} must be STRICT`);
        if (String(c!.type).trim().toUpperCase() !== 'INTEGER') fail(`${o.table}.${o.column} must be INTEGER`);
        if (Number(c!.hidden) !== 0) fail(`${o.table}.${o.column} must not be generated`);
        const pks = cols.filter(x => Number(x.pk) > 0);
        let indexed = pks.length === 1 && Number(pks[0]!.cid) === Number(c!.cid) && String(c!.type).trim().toUpperCase() === 'INTEGER';
        if (!indexed) {
          for (const ix of this.hostAll('SELECT name, partial FROM pragma_index_list(?)', t)) {
            if (Number(ix.partial) !== 0) continue;
            const lead = this.hostGet('SELECT name FROM pragma_index_xinfo(?) WHERE seqno = 0 AND key = 1', String(ix.name));
            if (lead && String(lead.name).toLowerCase() === col) { indexed = true; break; }
          }
        }
        if (!indexed) fail(`${o.table}.${o.column} must be the first column of a non-partial index`);
      } else fail(`${o.table} is not a table`);
      out.push({ table: o.table, column: o.column, kind, cid: Number(c!.cid) });
    }
    for (const s of stored) {
      const t = s.tbl.toLowerCase();
      const now = this.hostGet(`SELECT 1 AS x FROM sqlite_schema WHERE type = 'table' AND lower(name) = ?`, t);
      if (!now) { if (!this.st.dropped.has(t)) fail(`${s.tbl} was renamed; drop it or keep it owned`); continue; }
      if (!listed.has(t)) fail(`${s.tbl} is owned and must stay in the list`);
      if (this.st.dropped.has(t)) continue;   // dropped and created again: a new table
      const entry = out.find(x => x.table.toLowerCase() === t)!;
      if (entry.cid !== s.cid || entry.column.toLowerCase() !== s.col.toLowerCase()) fail(`${s.tbl}.${s.col} moved; rebuild the table instead`);
      if (this.rootKey(t, entry.kind) !== rootBefore.get(t)) fail(`${s.tbl} was renamed; drop it or keep it owned`);
    }
    return out;
  }

  // ---- query -------------------------------------------------------------------------------------------------------------------------------
  async query(p: QueryParams): Promise<QueryResult> {
    const c = checkQuery(p);
    return this.run(() => this.doQuery(c));
  }

  private doQuery(p: QueryParams & { limit: number }): QueryResult {
    if (this.memory) this.hostExec('PRAGMA query_only = 1');
    try {
      const plain = this.prepare('r', 'query', p.sql, true);
      if (!p.keyset) return this.collect(plain, StoreEngine.args(p.params), p.limit, null, null);
      this.st.ctes = plain.ctes;
      const columns = runAs('query', () => plain.stmt.columns()).map(c => c.name);
      if (new Set(columns).size !== columns.length) throw new StoreError('cursor', 'cursor: output column names are not unique');
      const idx = p.keyset.map(k => columns.indexOf(k));
      if (idx.some(i => i < 0)) throw new StoreError('cursor', 'cursor: unknown keyset column');
      if (endsWithComment(p.sql)) throw new StoreError('cursor', 'cursor: remove the trailing comment');
      const h = createHash('sha256').update(JSON.stringify([p.sql, canon(p.params), p.keyset])).digest('hex').slice(0, 16);
      const extra: Record<string, DbValue> = { evecyno_lim: p.limit + 1 };
      const keyList = p.keyset.map(q).join(', ');
      let where = '';
      if (p.cursor) {
        const k = decodeCursor(p.cursor, h, p.keyset.length);
        where = ` WHERE (${keyList}) > (${k.map((_, i) => `:evecyno_k${i}`).join(', ')})`;
        k.forEach((v, i) => { extra[`evecyno_k${i}`] = v; });
      }
      const body = p.sql.replace(/[\s;]+$/, '');
      const wrapped = this.prepare('r', 'query', `SELECT * FROM (\n${body}\n)${where} ORDER BY ${keyList} LIMIT :evecyno_lim`, true);
      const res = this.collect(wrapped, StoreEngine.args(p.params, extra), p.limit, idx, columns);
      if (res.more && res.rows.length > 0) {
        const last = res.rows[res.rows.length - 1]!;
        res.cursor = encodeCursor(h, idx.map(i => last[i]!));
      }
      return res;
    } finally { if (this.memory) this.hostExec('PRAGMA query_only = 0'); }
  }

  /** Runs a statement that returns rows (a SELECT, a RETURNING) to its end and drops each row as it comes: a write's result is `changes`, so no row is kept (a `stmt.all` held every row; fuzz). */
  private drain(stmt: StatementSync, args: unknown[], mode: 'write' | 'migrate'): void {
    const it = runAs(mode, () => stmt.iterate(...args as never[]));
    try { while (!runAs(mode, () => it.next()).done) { /* the row is dropped */ } } finally { runAs(mode, () => { try { it.return?.(); } catch { /* already finished */ } }); }
  }

  /** Reads up to `limit` rows and 1 MiB from `stmt` inside `runAs('query')`; the iterator is always closed there (no snapshot outlives the call). */
  private collect(prep: Prepared, args: unknown[], limit: number, keyIdx: number[] | null, columns: string[] | null): QueryResult {
    const stmt = prep.stmt;
    this.st.ctes = prep.ctes;
    const cols = columns ?? runAs('query', () => stmt.columns()).map(c => c.name);
    const rows: DbValue[][] = [];
    let bytes = 0, more = false;
    const it = runAs('query', () => stmt.iterate(...args as never[]));
    try {
      for (;;) {
        const n = runAs('query', () => it.next());
        if (n.done) break;
        const raw = n.value as unknown as DbValue[];
        // The size comes first: a blob is copied (it is a view of SQLite's buffer) only once the row is known to fit, so a refused row costs no copy
        const size = raw.reduce<number>((a, v) => a + valueBytes(v), 0);
        if (keyIdx) for (const i of keyIdx) {
          const v = raw[i];
          if (v === null) throw new StoreError('cursor', 'cursor: a key value is NULL');
          if (typeof v === 'number' && !Number.isFinite(v)) throw new StoreError('cursor', 'cursor: a key value is not finite');
        }
        if (rows.length >= limit) { more = true; break; }
        if (size > RESULT_CAP && rows.length === 0) throw new StoreError('toobig', TEXT.big);
        if (bytes + size > RESULT_CAP) { more = true; break; }
        rows.push(raw.map(v => v instanceof Uint8Array ? new Uint8Array(v) : v)); bytes += size;
      }
    } finally { runAs('query', () => { try { it.return?.(); } catch { /* already finished */ } }); }
    return { columns: cols, rows, more, cursor: null };
  }

  // ---- write ------------------------------------------------------------------------------------------------------------------------------
  async write(p: WriteParams): Promise<WriteResult> {
    const c = checkWrite(p);
    return this.run(() => this.doWrite(c.statements));
  }

  private doWrite(statements: { sql: string; params?: DbParams }[]): WriteResult {
    const changes: number[] = [];
    let last: number | null = null;
    this.hostExec('BEGIN IMMEDIATE');
    try {
      const tc = this.hostCached('SELECT total_changes() AS n');
      statements.forEach((s, i) => {
        try {
          const { stmt, inserts, upsert, ctes } = this.prepare('w', 'write', s.sql, true);
          this.st.ctes = ctes;
          const args = StoreEngine.args(s.params);
          let n: number, rowid: number | null = null;
          // lastInsertRowid rule: an upsert (the authorizer saw an UPDATE AND the lexer found ON CONFLICT ... DO UPDATE; the authorizer alone also fires for a REPLACE into a parent with an ON DELETE SET NULL child) always reports null, whether it inserted or updated, because last_insert_rowid() stays at an earlier insert when it updated; the plugin reads the row with RETURNING rowid. Every other insert reports its rowid when it changed a row, else null.
          if (runAs('write', () => stmt.columns()).length > 0) {
            const before = Number((runAs('host', () => tc.get()) as { n: number }).n);
            this.drain(stmt, args, 'write');
            const after = Number((runAs('host', () => tc.get()) as { n: number }).n);
            n = after > before ? Number((this.hostGet('SELECT changes() AS n') as { n: number }).n) : 0;
            if (inserts) rowid = Number((this.hostGet('SELECT last_insert_rowid() AS n') as { n: number }).n);
          } else {
            const r = runAs('write', () => stmt.run(...args as never[]));
            n = Number(r.changes);
            if (inserts) rowid = Number(r.lastInsertRowid);
          }
          changes.push(n);
          // SQLite keeps last_insert_rowid() across a statement that inserted nothing: null then, as the API promises
          if (inserts) last = n > 0 && rowid !== null && Number.isSafeInteger(rowid) && !upsert ? rowid : null;
        } catch (e) { if (e instanceof Error) (e as { stmtIndex?: number }).stmtIndex = i; throw e; }
      });
      this.hostExec('COMMIT');
    } catch (e) {
      const mapped = this.mapFull(e);
      try { this.hostExec('ROLLBACK'); } catch { /* the failed COMMIT already ended it */ }
      throw mapped;
    }
    this.keepSecureDelete();
    if (!this.compact()) this.truncateWal(WAL_TRUNCATE_ABOVE);
    return { changes, lastInsertRowid: last };
  }

  /** A WAL above `above` bytes is checkpointed and truncated after a commit (6): the quota counts pages, not the log. */
  private truncateWal(above: number): void {
    if (this.memory) return;
    try {
      if (fs.statSync(`${this.o.file}-wal`).size > above) this.hostExec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch { /* no WAL yet, or busy: the next commit tries again */ }
  }

  /**
   * After a commit, on the writer (the one connection that writes, inside the same call, so no plugin statement runs between): when the free pages
   * reach the threshold, `incremental_vacuum` moves the last pages into the free slots and cuts the file, in bounded steps, then the WAL is
   * checkpointed and truncated. Every step is its own transaction: a crash keeps the file as the last finished step left it. It never grows the
   * file (no temp database, unlike VACUUM). Root pages never move (auto_vacuum keeps them in front), so owned-table identity holds. Returns
   * whether it ran. Best effort: a failure leaves a consistent file with free pages, which the next commit or close takes again.
   */
  private compact(): boolean {
    if (this.memory || this.autoVacuum !== 2) return false;
    try {
      let free = this.pragmaInt('freelist_count');
      if (free < COMPACT_MIN_FREE_PAGES || free * 10 < this.pragmaInt('page_count')) return false;
      const until = this.now() + COMPACT_BUDGET_MS;
      while (free > 0) {
        this.hostExec(`PRAGMA incremental_vacuum(${COMPACT_STEP_PAGES})`);
        this.hostExec('PRAGMA wal_checkpoint(TRUNCATE)');   // after every step: the WAL never holds more than one step
        const left = this.pragmaInt('freelist_count');
        if (left >= free || this.now() >= until) break;   // no progress (auto_vacuum is not INCREMENTAL), or the budget is spent
        free = left;
      }
      return true;
    } catch { return false; }   // best effort: the commit is already done, so it is reported as done even on CORRUPT or IOERR here; the next statement or open meets the same damage and takes the damage path
  }

  // ---- usage, quota, close ----------------------------------------------------------------------------------------------------------------
  async usage(): Promise<UsageResult> {
    return this.run(() => {
      const pages = this.pragmaInt('page_count') - this.pragmaInt('freelist_count');
      return { bytes: pages * PAGE_BYTES, quotaBytes: this.quotaPages * PAGE_BYTES, fileBytes: this.fileBytes(), quarantinedAt: this.quarantinedAt };
    });
  }

  private fileBytes(): number {
    if (this.memory) return 0;
    const dir = path.dirname(this.o.file), base = path.basename(this.o.file);
    let total = 0;
    for (const f of fs.readdirSync(dir)) {
      if (f === base || f === `${base}-wal` || f.startsWith(`${base}.corrupt-`)) { try { total += fs.statSync(path.join(dir, f)).size; } catch { /* gone */ } }
    }
    return total;
  }

  setQuota(quotaPages: number): void {
    if (this.closed || this.dead) return;
    this.quotaPages = quotaPages;
    if (this.opened) this.hostExec(`PRAGMA max_page_count = ${quotaPages}`);
  }

  ownerDelete(ids: number[]): void {
    this.run(() => this.ownedRun(`IN (${ids.map(() => '?').join(', ')})`, ids, true));
  }
  ownerKeep(keep: number[]): void {
    this.run(() => {
      if (keep.length === 0) throw new StoreError('bad_params', 'ownerKeep: a keep list is not empty (use ownedWipe)');
      this.ownedRun(`NOT IN (${keep.map(() => '?').join(', ')})`, keep, true);
    });
  }
  ownedWipe(): void { this.run(() => this.ownedRun('', [], false)); }

  wipeAll(): void {
    this.run(() => {
      const rows = this.hostAll("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 8) <> 'evecyno_'");
      const virtual = rows.filter(r => /^\s*CREATE\s+VIRTUAL/i.test(String(r.sql ?? ''))).map(r => String(r.name));
      // the rows of a virtual table live in its shadow tables: deleting from it empties them. Only FTS5's five shadow names are skipped, so a plugin table such as `notes_tags` next to `notes` is still emptied.
      const shadowNames = new Set(virtual.flatMap(v => ['_data', '_idx', '_content', '_docsize', '_config'].map(x => `${v}${x}`)));
      const shadow = (n: string): boolean => shadowNames.has(n);
      this.hostExec('PRAGMA foreign_keys = OFF');
      try {
        this.hostExec('BEGIN IMMEDIATE');
        try {
          for (const r of rows) { const n = String(r.name); if (!shadow(n)) this.hostExec(`DELETE FROM ${q(n)}`); }
          this.hostExec('COMMIT');
        } catch (e) { try { this.hostExec('ROLLBACK'); } catch { /* nothing open */ } throw e; }
      } finally { this.hostExec('PRAGMA foreign_keys = ON'); }
      this.compact();
    });
  }

  backup(name: string): void {
    this.run(() => {
      if (this.memory) throw new StoreError('unsupported');
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) || name.includes('..')) throw new StoreError('bad_params', 'backup: not a plain file name');
      const target = path.join(path.dirname(this.o.file), name);
      fs.rmSync(target, { force: true });
      // `VACUUM INTO` attaches the new file; the engine's connections allow no attached database, so it runs on its own, short-lived, read-only one.
      const db = new this.o.DatabaseSync(this.o.file, { timeout: 2000, readOnly: true, limits: { ...LIMITS, attach: 1 } });
      let done = false;
      try {
        db.enableDefensive(true);
        db.exec('PRAGMA trusted_schema = OFF');
        db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
        done = true;
      } finally {
        try { db.close(); } catch { /* already closed */ }
        // After the close: Windows cannot delete a file a connection still holds. A remove that fails (EBUSY, an antivirus) keeps the first error.
        if (!done) try { fs.rmSync(target, { force: true }); } catch { /* keep the first error */ }
      }
    });
  }

  checkpoint(): number {
    return this.run(() => Number((this.hostGet('PRAGMA wal_checkpoint(TRUNCATE)') ?? {}).busy ?? 1));
  }

  private ownedRun(inList: string, ids: number[], byOwner: boolean): void {
    if (byOwner && ids.length === 0) return;
    const rows = this.hostAll('SELECT tbl, col, kind FROM evecyno_owned');
    this.hostExec('PRAGMA foreign_keys = OFF');   // before BEGIN: inside a transaction the pragma does nothing
    try {
      this.hostExec('BEGIN IMMEDIATE');
      try {
        for (const r of rows) {
          const t = q(String(r.tbl)), c = q(String(r.col));
          if (!byOwner) { this.hostExec(`DELETE FROM ${t} WHERE ${c} IS NOT NULL`); continue; }   // a NULL owner is the plugin's own (local) row and stays
          // An FTS5 column has no type affinity, so a JS number is stored as REAL: a whole REAL is an id like any other. Text, blobs and fractions are no id and go with the owner delete.
          const pred = r.kind === 'fts5' ? `${c} ${inList} OR (${c} IS NOT NULL AND typeof(${c}) <> 'integer' AND NOT (typeof(${c}) = 'real' AND ${c} = CAST(${c} AS INTEGER)))` : `${c} ${inList}`;
          runAs('host', () => this.w.prepare(`DELETE FROM ${t} WHERE ${pred}`).run(...ids));
        }
        this.hostExec('COMMIT');
      } catch (e) { try { this.hostExec('ROLLBACK'); } catch { /* nothing open */ } throw e; }
    } finally { this.hostExec('PRAGMA foreign_keys = ON'); }
    this.compact();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (!this.dead && !this.memory && this.opened) {
      try {
        const pages = this.pragmaInt('page_count');
        if (pages > 0 && this.pragmaInt('freelist_count') > pages / 10) this.hostExec('PRAGMA incremental_vacuum');
        this.hostExec('PRAGMA optimize');
        this.hostExec('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch { /* maintenance is best effort; the file is consistent either way */ }
    }
    this.closeConnections();
  }
}

// ---- cursor -----------------------------------------------------------------------------------------------------------------------------
const toB64 = (u: Uint8Array): string => Buffer.from(u).toString('base64');
function canon(p: DbParams | undefined): unknown {
  if (p === undefined) return null;
  const c = (v: DbValue): unknown => v instanceof Uint8Array ? { b: toB64(v) } : v;
  return Array.isArray(p) ? p.map(c) : Object.keys(p).sort().map(k => [k, c(p[k]!)]);
}
function encodeCursor(h: string, key: DbValue[]): string {
  const k = key.map(v => v instanceof Uint8Array ? { b: toB64(v) } : v);
  return Buffer.from(JSON.stringify({ v: 1, h, k }), 'utf8').toString('base64url');
}
function decodeCursor(cursor: string, h: string, n: number): DbValue[] {
  const fail = (): never => { throw new StoreError('cursor', 'cursor: not valid for this query'); };
  let o: unknown;
  try { o = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { return fail(); }
  if (!isObj(o) || o.v !== 1 || o.h !== h || !Array.isArray(o.k) || o.k.length !== n) return fail();
  return o.k.map((v): DbValue => {
    if (typeof v === 'string') return v;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (isObj(v) && typeof v.b === 'string') return new Uint8Array(Buffer.from(v.b, 'base64'));
    return fail();
  });
}
