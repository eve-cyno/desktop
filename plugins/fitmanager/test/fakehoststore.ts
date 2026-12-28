// The FAKE host store for the store suites: the real HostLibraryStore (src/store/hoststore.ts) over the real engine of the store service, run in
// memory (packages/store-core `createFakeDb`: the same guard, quota, keyset, owned-shape rules and error codes as the host's database process).
// Nothing here pretends to be the host store: the only hand-made parts are fault switches at the namespace boundary (a full database, a failing open),
// the host's owner delete (`ownerDelete`, the fake's hook that follows the host's ownership rules) and a reader of the tables for the ownership scans.
// The namespace boundary also enforces the host's call limits (host/src/preload-plugin.ts and storehost.ts): 2 MiB of params per call (counted the way the
// preload counts, `too_large`), a token bucket of 100 calls a second per plugin shared with the plugin's other namespaces (`rate_limited`, injectable clock),
// at most 32 waiting calls and 8 MiB of waiting params (`rate_limited`), and the time caps (query 10 s, write 30 s, usage 5 s, migrate 120 s) through `slow(ms)`.
// db.backup / db.restore (API 1.13.0) are kept faithfully at that boundary: backup copies every table (owned rows included: it is the user's own copy) into a held
// snapshot ("the file", `backupFile`), restore replaces the whole database with it (a plugin call in flight is not simulated), then drops the rows of the owners the plugin
// may not see (`setVisibleOwners`, the grant cut by the vault: the fake's default is every owner). A closed dialog answers `false` and changes nothing (`cancelDialogs`);
// restore with no backup file is a refused file (`unavailable`, nothing changed). The engine's own `down`/`slow` faults apply to both calls, and `failNext(code)` raises any
// host code (not_permitted, too_large, timeout, unavailable) once. A snapshot of an older schema version is not simulated (the fake file always has the current schema).
// `createFakeDb` is loaded from the compiled copy of packages/store-core that build.mjs keeps in build/packages (the source path is only for the types).
import type { DbNamespace, DbValue } from '@eve-cyno/plugin-api';
import type { FakeDb } from '../../../packages/store-core/src/fake.js';
import { createHostStore } from '../src/store/hoststore.js';
import type { LibraryStore } from '../src/store/types.js';

const FAKE_MODULE: string = '../packages/store-core/src/fake.js';
const { createFakeDb } = await import(FAKE_MODULE) as typeof import('../../../packages/store-core/src/fake.js');

type Rec = Record<string, any>;
export interface FakeClock { now(): number; /** a wait that costs no real time: the clock moves on */ sleep(ms: number): Promise<void> }
/** The default clock: real time plus whatever the waits have skipped (a wait yields to the event loop, so queued calls finish meanwhile), so a long loop of calls refills the bucket as in life and a backoff costs no real time. */
export function skewClock(): FakeClock {
  let skew = 0;
  return { now: () => Date.now() + skew, sleep: async (ms) => { skew += ms; await new Promise<void>((r) => setImmediate(r)); } };
}

export const CALL_PARAM_CAP = 2 * 1024 * 1024;
export const WAITING_CALLS = 32;
export const WAITING_BYTES = 8 * 1024 * 1024;
export const RATE_PER_SECOND = 100;
export const TIME_CAP_MS = { query: 10_000, write: 30_000, usage: 5_000, migrate: 120_000 } as const;

/** The size of a call's params the way preload-plugin.ts counts it (strings by length + 2, numbers by their text, a key by 4 + its length, an array by its length + 2). */
export function paramBytes(root: unknown): number {
  let n = 0; const stack: unknown[] = [root];
  while (stack.length > 0) {
    const v = stack.pop();
    switch (typeof v) {
      case 'string': n += v.length + 2; break;
      case 'number': n += Number.isFinite(v) ? String(v).length : 4; break;
      case 'boolean': n += 5; break;
      case 'bigint': n += 8; break;
      case 'undefined': case 'function': case 'symbol': n += 1; break;
      case 'object':
        if (v === null) { n += 4; break; }
        if (Array.isArray(v)) { n += v.length + 2; for (const x of v) stack.push(x); break; }
        { const keys = Object.keys(v); n += keys.length * 4 + 2; for (const k of keys) { n += k.length; stack.push((v as Record<string, unknown>)[k]); } }
    }
  }
  return n;
}

export interface FakeHostOptions {
  quotaMB?: number; db?: FakeDb;
  /** the 100 calls/s bucket (default on); `false` for a test that is not about it */
  rateLimit?: boolean;
  clock?: FakeClock;
}

export interface FakeHost {
  store: LibraryStore;
  /** the in-memory database under the store (its test hooks: ownerDelete, damage, down, slow) */
  fake: FakeDb;
  /** the namespace the store was given: the fake behind the fault switches and the host's call limits */
  db: DbNamespace;
  clock: FakeClock;
  /** the plugin's other namespaces spend `n` calls of the shared bucket */
  spend(n: number): void;
  /** the next call runs `ms` long: over its time cap it fails `timeout` and changes nothing, else the clock moves on and it succeeds */
  slow(ms: number): void;
  /** the largest params (counted bytes) of any call so far */
  maxCallBytes(): number;
  /** every table as record arrays; JSON columns are parsed; the FTS table is reported as `fits_index` */
  tables(): Promise<Record<string, Rec[]>>;
  /** the host's owner delete: every row of every owned table whose owner is the character */
  ownerDelete(characterId: number): Promise<void>;
  setFull(on: boolean): void;
  failNextOpen(): void;
  writeTransactions(): number;
  /** write calls made so far, with their statement counts */
  writes: number[];
  readonly hasBackup: true;
  readonly deletesAbsentOwners: boolean;
  /** the file the last backup() wrote (null before one); restore() reads it. Replace it to hand restore another file. */
  backupFile: Snapshot | null;
  /** the user closes every host dialog of backup() and restore() */
  cancelDialogs(on: boolean): void;
  /** the owners the plugin may see (the grant cut by the vault); restore drops the rows of every other owner. 'all' (default) drops none. */
  setVisibleOwners(ids: number[] | 'all'): void;
  /** the next backup() or restore() fails once with this host code */
  failNext(code: 'unavailable' | 'not_permitted' | 'too_large' | 'timeout', message?: string): void;
  /** how often the plugin asked: migrate (all versions), backup, restore; and the order of every namespace call */
  calls: { migrate: number; backup: number; restore: number; order: string[] };
}

/** Every row of every table, by table name, as the query returns it (column 0 is the key). */
export type Snapshot = Record<string, DbValue[][]>;

const SNAP_TABLES: Array<{ table: string; key: string; cols: string[] }> = [
  { table: 'fits', key: 'rid', cols: ['rid', 'id', 'owner', 'hash', 'ref_key', 'design_key', 'root', 'owner_key', 'folder_id', 'collection_id', 'kind', 'name', 'sort_name', 'doctrine', 'data'] },
  { table: 'bodies', key: 'id', cols: ['id', 'owner', 'data'] },
  { table: 'fits_fts', key: 'rowid', cols: ['rowid', 'id', 'owner', 'names', 'text'] },
  { table: 'collections', key: 'id', cols: ['id', 'data'] },
  { table: 'folders', key: 'id', cols: ['id', 'data'] },
  { table: 'implant_sets', key: 'id', cols: ['id', 'data'] },
  { table: 'esi_overlay', key: 'key', cols: ['key', 'owner', 'data'] },
  { table: 'origins', key: 'id', cols: ['id', 'owner', 'data'] },
  { table: 'proposals', key: 'id', cols: ['id', 'owner', 'data'] },
  { table: 'runs', key: 'id', cols: ['id', 'owner', 'data'] },
  { table: 'meta', key: 'key', cols: ['key', 'owner', 'value'] },
  { table: 'fits_pending', key: 'n', cols: ['n', 'owner', 'id', 'hash', 'ref_key', 'design_key', 'root', 'owner_key', 'folder_id', 'collection_id', 'kind', 'name', 'sort_name', 'doctrine', 'data', 'body', 'names', 'text'] },
];

export function createFakeHostStore(o: FakeHostOptions = {}): FakeHost {
  const fake = o.db ?? createFakeDb({ quotaMB: o.quotaMB ?? 256 });
  const clock = o.clock ?? skewClock();
  let full = false; let openFails = false; const writes: number[] = [];
  let tokens = RATE_PER_SECOND; let at = clock.now(); let maxBytes = 0;
  let waiting = 0; let waitingBytes = 0; let tail: Promise<unknown> = Promise.resolve(); let active = 0;
  let runMs: number | null = null;
  let dialogsClosed = false; let visible: number[] | 'all' = 'all'; let failure: { code: string; message: string } | null = null;
  let backupFile: Snapshot | null = null;
  const calls = { migrate: 0, backup: 0, restore: 0, order: [] as string[] };
  const limited = (m: string): Error => Object.assign(new Error(m), { code: 'rate_limited' });
  const take = (): boolean => {
    const t = clock.now(); tokens = Math.min(RATE_PER_SECOND, tokens + Math.max(0, t - at) * RATE_PER_SECOND / 1000); at = t;
    if (tokens < 1) return false;
    tokens -= 1; return true;
  };
  /** preload size check, then the plugin's bucket, then the waiting cap, then one call at a time (the store process is serial) */
  const gate = <T>(kind: keyof typeof TIME_CAP_MS, params: unknown, run: () => Promise<T>): Promise<T> => {
    const bytes = paramBytes(params); maxBytes = Math.max(maxBytes, bytes);
    if (bytes > CALL_PARAM_CAP) return Promise.reject(Object.assign(new Error('params larger than 2 MiB'), { code: 'too_large' }));
    if (o.rateLimit !== false && !take()) return Promise.reject(limited('too many calls'));
    const waits = active > 0;
    if (waits && (waiting >= WAITING_CALLS || waitingBytes + bytes > WAITING_BYTES)) return Promise.reject(limited('too many database calls'));
    active++;
    if (waits) { waiting++; waitingBytes += bytes; }
    const go = async (): Promise<T> => {
      if (waits) { waiting--; waitingBytes -= bytes; }
      try {
        if (runMs !== null) {
          const ms = runMs; runMs = null;
          if (ms > TIME_CAP_MS[kind]) throw Object.assign(new Error('the statement ran longer than the time cap'), { code: 'timeout' });
          await clock.sleep(ms);
        }
        return await run();
      } finally { active--; }
    };
    const r = tail.then(go, go); tail = r.catch(() => undefined);
    return r;
  };
  const all = async (sql: string): Promise<DbValue[][]> => {
    const out: DbValue[][] = []; let cursor: string | null = null;
    for (;;) {
      const r = await fake.query({ sql, keyset: ['k'], limit: 1000, ...(cursor ? { cursor } : {}) });
      out.push(...r.rows); if (!r.more) return out; cursor = r.cursor;
    }
  };
  const dump = async (): Promise<Snapshot> => {
    const snap: Snapshot = {};
    for (const t of SNAP_TABLES) snap[t.table] = await all(`SELECT ${t.key} AS k, ${t.cols.filter((c) => c !== t.key).join(', ')} FROM ${t.table}`);
    return snap;
  };
  /** The swap: the schema stays (the fake file always has the current one), every row is replaced by the file's, all in one transaction. */
  const load = async (snap: Snapshot): Promise<void> => {
    const statements: Array<{ sql: string; params?: Record<string, DbValue> }> = [];
    for (const t of SNAP_TABLES) statements.push({ sql: `DELETE FROM ${t.table}` });
    for (const t of SNAP_TABLES) {
      const cols = [t.key, ...t.cols.filter((c) => c !== t.key)];   // the dump selected the key first
      for (const row of snap[t.table] ?? []) {
        statements.push({ sql: `INSERT INTO ${t.table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `:c${i}`).join(', ')})`, params: Object.fromEntries(row.map((v, i) => [`c${i}`, v])) });
      }
    }
    for (let i = 0; i < statements.length; i += 5000) await fake.write({ statements: statements.slice(i, i + 5000) });
    if (visible !== 'all') { if (visible.length === 0) await fake.ownedWipe(); else await fake.ownerKeep(visible); }
  };
  const raise = (): void => {
    if (!failure) return;
    const f = failure; failure = null;
    throw Object.assign(new Error(f.message), { code: f.code });
  };
  const db: DbNamespace = {
    backup: () => { calls.order.push('backup'); calls.backup++; return gate('write', undefined, async () => {
      raise(); await fake.backup();                      // the engine's down/slow faults and its count
      if (dialogsClosed) return false;
      backupFile = await dump(); return true;
    }); },
    restore: () => { calls.order.push('restore'); calls.restore++; return gate('write', undefined, async () => {
      raise(); await fake.restore();
      if (dialogsClosed) return false;
      if (!backupFile) throw Object.assign(new Error('this file is not a backup of this plugin'), { code: 'unavailable' });
      await load(backupFile); return true;
    }); },
    migrate: (p) => gate('migrate', p, async () => { calls.order.push('migrate'); calls.migrate++; if (openFails) { openFails = false; throw Object.assign(new Error('the database is not available'), { code: 'unavailable' }); } return fake.migrate(p); }),
    query: (p) => { calls.order.push('query'); return gate('query', p, () => fake.query(p)); },
    write: (p) => gate('write', p, async () => {
      calls.order.push('write');
      if (full) throw Object.assign(new Error('the database is full'), { code: 'too_large' });
      writes.push(p.statements.length); return fake.write(p);
    }),
    usage: () => gate('usage', undefined, () => fake.usage()),
  };
  const store = createHostStore({ db, sleep: (ms) => clock.sleep(ms) });
  const json = (v: DbValue): unknown => JSON.parse(v as string);
  return {
    store, fake, db, writes, clock, hasBackup: true, deletesAbsentOwners: true, calls,
    get backupFile() { return backupFile; }, set backupFile(v) { backupFile = v; },
    cancelDialogs: (on) => { dialogsClosed = on; }, setVisibleOwners: (ids) => { visible = ids; },
    failNext: (code, message) => { failure = { code, message: message ?? `host error ${code}` }; },
    spend: (n) => { for (let i = 0; i < n; i++) take(); }, slow: (ms) => { runMs = ms; }, maxCallBytes: () => maxBytes,
    async tables() {
      const t: Record<string, Rec[]> = {};
      // column 0 is the sort key `k` (unique, non-NULL) the paging needs
      t.fits = (await all('SELECT id AS k, id, owner, hash, ref_key, design_key, data FROM fits')).map((r) => ({ id: r[1], owner: r[2], hash: r[3], refKey: r[4], designKey: r[5], row: json(r[6]!) }));
      t.bodies = (await all('SELECT id AS k, id, owner, data FROM bodies')).map((r) => ({ id: r[1], owner: r[2], body: json(r[3]!) }));
      t.fits_index = (await all('SELECT id AS k, id, owner, names, text FROM fits_fts')).map((r) => ({ id: r[1], owner: r[2], names: json(r[3]!), text: r[4] }));
      t.collections = (await all('SELECT id AS k, id, data FROM collections')).map((r) => ({ id: r[1], owner: null, value: json(r[2]!) }));
      t.folders = (await all('SELECT id AS k, id, data FROM folders')).map((r) => ({ id: r[1], owner: null, value: json(r[2]!) }));
      t.implant_sets = (await all('SELECT id AS k, id, data FROM implant_sets')).map((r) => ({ id: r[1], value: json(r[2]!) }));
      t.esi_overlay = (await all('SELECT key AS k, key, owner, data FROM esi_overlay')).map((r) => ({ key: r[1], owner: r[2], value: json(r[3]!) }));
      t.origins = (await all('SELECT id AS k, id, owner, data FROM origins')).map((r) => ({ id: r[1], owner: r[2], value: json(r[3]!) }));
      t.proposals = (await all('SELECT id AS k, id, owner, data FROM proposals')).map((r) => ({ id: r[1], owner: r[2], value: json(r[3]!) }));
      t.runs = (await all('SELECT id AS k, id, owner, data FROM runs')).map((r) => ({ id: r[1], owner: r[2], value: json(r[3]!) }));
      t.fits_pending = (await all('SELECT id AS k, id, owner FROM fits_pending')).map((r) => ({ id: r[1], owner: r[2] }));
      t.meta = (await all('SELECT key AS k, key, owner, value FROM meta')).map((r) => ({ key: r[1], owner: r[2], value: r[3] }));
      return t;
    },
    ownerDelete: (id) => fake.ownerDelete([id]),
    setFull: (on) => { full = on; }, failNextOpen: () => { openFails = true; }, writeTransactions: () => writes.length,
  };
}
