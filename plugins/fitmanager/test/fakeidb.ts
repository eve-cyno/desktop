// A TEST DOUBLE of the part of IndexedDB that the Fit manager stand-in store (src/store/idb.ts) uses. Modelled on plugins/aichat/test/fakeidb.ts, grown to
// several object stores (keyPath, dotted and array key paths), indexes (unique, multiEntry, compound), count/get/getAll/getAllKeys/add/put/delete/clear,
// key and value cursors on stores and indexes (continue, advance, update, delete), key ranges and transactions over several stores.
//
// Behaviour kept from the real thing, because the store code depends on it:
//   - a request answers later (setImmediate); a transaction commits when no request is pending (microtasks between requests are fine);
//   - a record whose index key is not a valid key (null, undefined, a boolean, an object) is NOT in that index: a NULL owner is never found by an owner index;
//   - a unique index refuses a second record with the same index key: the request fails with ConstraintError and the whole transaction aborts;
//   - an aborted transaction restores every store to its state at the start of the transaction; its pending requests deliver an error, never onsuccess.
// Switchable failures (for a full and an unopenable store):
//   setQuota('commit')  every readwrite transaction that wrote something fails at commit with QuotaExceededError (rolled back); the usual way a real disk fills.
//   setQuota('request') the first write request of a transaction throws QuotaExceededError (rolled back).
//   setQuota(false)     off. `failOpen(err)` makes the next open() fail with that error.
// Inspection for the contract and ownership tests (a view of the whole database, no transaction):
//   tables()            a deep copy of every store as { name: record[] }
//   deleteWhere(f, v)   removes, in every store, the records whose field f equals v: the host's `DELETE ... WHERE owner = ?` on every owned table
type Err = { name: string; message?: string };
type Listener = () => void;
type Key = number | string | Key[];

export interface FakeKeyRange { lower?: Key; upper?: Key; lowerOpen?: boolean; upperOpen?: boolean }
/** Install a minimal IDBKeyRange on globalThis (Node has none). The store may also pass a plain key for equality. */
export function installIdbGlobals(): void {
  const g = globalThis as Record<string, unknown>;
  if (g.IDBKeyRange) return;
  g.IDBKeyRange = {
    only: (v: Key): FakeKeyRange => ({ lower: v, upper: v }),
    lowerBound: (v: Key, open = false): FakeKeyRange => ({ lower: v, lowerOpen: open }),
    upperBound: (v: Key, open = false): FakeKeyRange => ({ upper: v, upperOpen: open }),
    bound: (lo: Key, up: Key, lo_ = false, up_ = false): FakeKeyRange => ({ lower: lo, upper: up, lowerOpen: lo_, upperOpen: up_ }),
  };
}

const rank = (k: Key): number => (typeof k === 'number' ? 1 : typeof k === 'string' ? 3 : 4);
function cmp(a: Key, b: Key): number {
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = cmp(a[i]!, b[i]!); if (c) return c; }
    return a.length - b.length;
  }
  return (a as number | string) < (b as number | string) ? -1 : (a as number | string) > (b as number | string) ? 1 : 0;
}
const validKey = (k: unknown): k is Key =>
  (typeof k === 'number' && !Number.isNaN(k)) || typeof k === 'string' || (Array.isArray(k) && k.length > 0 && k.every(validKey));
const dig = (v: any, path: string): unknown => path.split('.').reduce((o, p) => (o == null ? undefined : o[p]), v);
function keyOf(v: unknown, path: string | string[]): Key | undefined {
  if (Array.isArray(path)) { const ks = path.map((p) => dig(v, p)); return ks.every(validKey) ? (ks as Key[]) : undefined; }
  const k = dig(v, path);
  return validKey(k) ? k : undefined;
}
function inRange(k: Key, q: unknown): boolean {
  if (q === undefined || q === null) return true;
  const r = (typeof q === 'object' && !Array.isArray(q) ? q : { lower: q, upper: q }) as FakeKeyRange;
  if (r.lower !== undefined) { const c = cmp(k, r.lower); if (c < 0 || (c === 0 && r.lowerOpen)) return false; }
  if (r.upper !== undefined) { const c = cmp(k, r.upper); if (c > 0 || (c === 0 && r.upperOpen)) return false; }
  return true;
}

interface IndexDef { keyPath: string | string[]; unique: boolean; multiEntry: boolean }
interface StoreData { keyPath: string; rows: Map<Key, any>; indexes: Map<string, IndexDef> }
type Req = { result?: unknown; error?: Err | null; onsuccess?: Listener; onerror?: Listener; addEventListener?: (t: string, f: Listener) => void; transaction?: unknown };

export interface FakeIdb {
  factory: IDBFactory;
  setQuota(mode: 'commit' | 'request' | false): void;
  failOpen(err: Err | null): void;
  tables(): Record<string, any[]>;
  deleteWhere(field: string, value: unknown): number;
  /** the index names of every store (for "this store has no owner index") */
  indexes(): Record<string, string[]>;
  /** a record written behind the store code's back (an old or hand-made row), no transaction */
  rawPut(store: string, value: unknown): void;
  /** how many transactions committed and how many aborted so far (for "one transaction" assertions) */
  counts(): { committed: number; aborted: number; writeTransactions: number };
}

export function fakeIdb(): FakeIdb {
  const dbs = new Map<string, { version: number; stores: Map<string, StoreData> }>();
  let quota: 'commit' | 'request' | false = false; let openError: Err | null = null;
  const stat = { committed: 0, aborted: 0, writeTransactions: 0 };
  const current = (): Map<string, StoreData> => [...dbs.values()][0]?.stores ?? new Map();
  const snapshot = (stores: Map<string, StoreData>): Map<string, StoreData> =>
    new Map([...stores].map(([n, s]) => [n, { keyPath: s.keyPath, indexes: s.indexes, rows: new Map([...s.rows].map(([k, v]) => [k, structuredClone(v)])) }]));

  class Tx {
    pending = 0; done = false; error: Err | null = null; wrote = false; started = false;
    oncomplete?: Listener; onabort?: Listener; onerror?: Listener; private ls = new Map<string, Listener[]>();
    private snap: Map<string, StoreData>;
    constructor(readonly db: { stores: Map<string, StoreData> }, readonly names: string[], readonly mode: string) {
      this.snap = snapshot(db.stores);
      if (mode === 'versionchange') this.started = true;
      setImmediate(() => this.settle());
    }
    addEventListener(t: string, f: Listener) { this.ls.set(t, [...(this.ls.get(t) ?? []), f]); }
    private fire(t: string, h?: Listener) { h?.(); (this.ls.get(t) ?? []).forEach((f) => f()); }
    abort(e: Err = { name: 'AbortError' }) {
      if (this.done) return;
      this.done = true; this.error = e; stat.aborted++;
      for (const [n, s] of this.snap) this.db.stores.set(n, s);
      this.fire('abort', this.onabort);
    }
    commit() { this.settle(); }
    private settle() {
      if (this.pending || this.done) return;
      if (this.wrote && quota === 'commit') { this.abort({ name: 'QuotaExceededError', message: 'fake: quota exceeded' }); return; }
      this.done = true; stat.committed++; if (this.wrote) stat.writeTransactions++;
      this.fire('complete', this.oncomplete);
    }
    request(r: Req, f: () => unknown, write = false): Req {
      if (this.done) throw { name: 'TransactionInactiveError', message: 'the transaction has finished' };   // as the real call does
      this.pending++;
      const fire = (t: string, h?: Listener) => { h?.(); };
      setImmediate(() => {
        this.pending--;
        if (this.done) { r.error = { name: 'AbortError' }; fire('error', r.onerror); return; }
        try {
          if (write) { if (this.mode === 'readonly') throw { name: 'ReadOnlyError' }; if (quota === 'request') throw { name: 'QuotaExceededError', message: 'fake: quota exceeded' }; this.wrote = true; }
          r.result = f(); r.onsuccess?.();
        } catch (e) {
          r.error = e as Err; this.error = r.error; this.fire('error', this.onerror);
          if (r.onerror) { r.onerror(); }
          this.abort(r.error);
          return;
        }
        setImmediate(() => this.settle());       // after the awaiting code had its microtasks: it may issue the next request first
      });
      return r;
    }
    store(name: string) {
      const t = this; const s = this.db.stores.get(name);
      if (!s) throw { name: 'NotFoundError', message: `no object store ${name}` };
      const rows = () => t.db.stores.get(name)!;                                       // re-read: an abort swaps the data in
      const indexKeys = (v: any, d: IndexDef): Key[] => {
        if (d.multiEntry && !Array.isArray(d.keyPath)) { const a = dig(v, d.keyPath); return Array.isArray(a) ? [...new Set(a.filter(validKey))] as Key[] : validKey(a) ? [a] : []; }
        const k = keyOf(v, d.keyPath); return k === undefined ? [] : [k];
      };
      const entriesOf = (indexName: string | null) => {
        const st = rows(); const out: Array<{ key: Key; pk: Key; value: any }> = [];
        for (const [pk, v] of st.rows) {
          if (indexName === null) out.push({ key: pk, pk, value: v });
          else for (const k of indexKeys(v, st.indexes.get(indexName)!)) out.push({ key: k, pk, value: v });
        }
        return out.sort((a, b) => cmp(a.key, b.key) || cmp(a.pk, b.pk));
      };
      const put = (v: any, noOverwrite: boolean): Key => {
        const st = rows(); const pk = keyOf(v, st.keyPath); if (pk === undefined) throw { name: 'DataError', message: 'no key' };
        if (noOverwrite && st.rows.has(pk)) throw { name: 'ConstraintError', message: 'key exists' };
        for (const [iname, d] of st.indexes) {
          if (!d.unique) continue;
          for (const k of indexKeys(v, d)) for (const [opk, ov] of st.rows) if (cmp(opk, pk) !== 0 && indexKeys(ov, d).some((x) => cmp(x, k) === 0)) throw { name: 'ConstraintError', message: `unique index ${iname}` };
        }
        st.rows.set(pk, structuredClone(v)); return pk;
      };
      const cursor = (indexName: string | null, range: unknown, dir: string | undefined, keyOnly: boolean): Req => {
        let list = entriesOf(indexName).filter((e) => inRange(e.key, range));
        if (dir === 'prev') list = list.reverse();
        let i = 0; const r: Req = {};
        const at = (): unknown => {
          if (i >= list.length) return null;
          const e = list[i]!;
          const c: Record<string, unknown> = {
            key: e.key, primaryKey: e.pk,
            continue: () => { i++; t.request(r, at); },
            advance: (n: number) => { i += n; t.request(r, at); },
          };
          if (!keyOnly) {
            c.value = structuredClone(e.value);
            c.update = (nv: any) => t.request({}, () => put(nv, false), true);
            c.delete = () => t.request({}, () => rows().rows.delete(e.pk), true);
          }
          return c;
        };
        return t.request(r, at);
      };
      const reads = (indexName: string | null) => ({
        get: (q: unknown) => t.request({}, () => { const e = entriesOf(indexName).find((x) => inRange(x.key, q)); return e ? structuredClone(e.value) : undefined; }),
        getKey: (q: unknown) => t.request({}, () => entriesOf(indexName).find((x) => inRange(x.key, q))?.pk),
        getAll: (q?: unknown, n?: number) => t.request({}, () => entriesOf(indexName).filter((x) => inRange(x.key, q)).slice(0, n ?? Infinity).map((x) => structuredClone(x.value))),
        getAllKeys: (q?: unknown, n?: number) => t.request({}, () => entriesOf(indexName).filter((x) => inRange(x.key, q)).slice(0, n ?? Infinity).map((x) => x.pk)),
        count: (q?: unknown) => t.request({}, () => entriesOf(indexName).filter((x) => inRange(x.key, q)).length),
        openCursor: (q?: unknown, dir?: string) => cursor(indexName, q, dir, false),
        openKeyCursor: (q?: unknown, dir?: string) => cursor(indexName, q, dir, true),
      });
      return {
        name, keyPath: s.keyPath, ...reads(null),
        add: (v: any) => t.request({}, () => put(v, true), true),
        put: (v: any) => t.request({}, () => put(v, false), true),
        delete: (q: unknown) => t.request({}, () => { for (const k of [...rows().rows.keys()]) if (inRange(k, q)) rows().rows.delete(k); }, true),
        clear: () => t.request({}, () => rows().rows.clear(), true),
        index: (iname: string) => { if (!rows().indexes.has(iname)) throw { name: 'NotFoundError', message: `no index ${iname}` }; return { name: iname, ...reads(iname) }; },
        indexNames: { contains: (n: string) => rows().indexes.has(n) },
        createIndex: (iname: string, keyPath: string | string[], o: { unique?: boolean; multiEntry?: boolean } = {}) => {
          if (rows().indexes.has(iname)) throw { name: 'ConstraintError', message: `index ${iname} exists` };   // as the real call does
          rows().indexes.set(iname, { keyPath, unique: !!o.unique, multiEntry: !!o.multiEntry });
        },
      };
    }
    objectStore(name: string) { if (!this.names.includes(name)) throw { name: 'NotFoundError', message: `store ${name} not in transaction` }; return this.store(name); }
  }

  const factory = {
    open: (name: string, version = 1) => {
      const r: Req & { onupgradeneeded?: (ev: unknown) => void } = {};
      setImmediate(() => {
        if (openError) { const e = openError; openError = null; r.error = e; r.onerror?.(); return; }
        let rec = dbs.get(name); const old = rec?.version ?? 0;
        if (!rec) { rec = { version, stores: new Map() }; dbs.set(name, rec); }
        const stores = rec.stores;
        const db = {
          name, version: rec.version,
          get objectStoreNames() { return { contains: (n: string) => stores.has(n), length: stores.size, item: (i: number) => [...stores.keys()][i] ?? null }; },
          createObjectStore: (n: string, o: { keyPath: string }) => {
            if (stores.has(n)) throw { name: 'ConstraintError', message: `object store ${n} exists` };   // as the real call does
            stores.set(n, { keyPath: o.keyPath, rows: new Map(), indexes: new Map() });
            return new Tx(rec!, [n], 'versionchange').store(n);
          },
          transaction: (names: string | string[], mode = 'readonly') => {
            const list = typeof names === 'string' ? [names] : names;
            const tx = new Tx(rec!, list, mode);
            if (mode === 'readwrite') tx.started = true;
            return tx;
          },
          close: () => undefined,
        };
        r.result = db;
        if (old < version) {
          rec.version = version; db.version = version;
          const up = new Tx(rec, [...stores.keys()], 'versionchange');
          r.transaction = { objectStore: (n: string) => up.store(n), abort: () => up.abort() };
          r.onupgradeneeded?.({ oldVersion: old, newVersion: version, target: r });
        }
        r.onsuccess?.();
      });
      return r;
    },
    deleteDatabase: (name: string) => { const r: Req = {}; setImmediate(() => { dbs.delete(name); r.result = undefined; r.onsuccess?.(); }); return r; },
  } as unknown as IDBFactory;

  return {
    factory,
    setQuota: (m) => { quota = m; },
    failOpen: (e) => { openError = e; },
    indexes: () => Object.fromEntries([...current()].map(([n, s]) => [n, [...s.indexes.keys()]])),
    rawPut: (store, value) => { const st = current().get(store)!; st.rows.set((value as Record<string, Key>)[st.keyPath]!, structuredClone(value)); },
    tables: () => Object.fromEntries([...current()].map(([n, s]) => [n, [...s.rows.values()].map((v) => structuredClone(v))])),
    deleteWhere: (field, value) => {
      let n = 0;
      for (const s of current().values()) for (const [k, v] of [...s.rows]) if (dig(v, field) === value) { s.rows.delete(k); n++; }
      return n;
    },
    counts: () => ({ ...stat }),
  };
}
