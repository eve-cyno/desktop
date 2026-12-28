// A TEST DOUBLE of the part of IndexedDB that IdbHistory uses: versioned open with onupgradeneeded (oldVersion, the versionchange transaction,
// createObjectStore, createIndex/deleteIndex/indexNames on an existing store), one store, named indexes on a key path or an array of key paths
// (IndexedDB key order: number < string < array; a row whose index key is not a valid key is left out of that index), count/get/put/delete/clear,
// and key and value cursors in both directions (a cursor walks the index as it was when the cursor opened).
// Requests answer later (setImmediate); a transaction completes when its requests are done. A transaction snapshots the rows when it starts and
// restores them when it aborts; after an abort its pending requests deliver an error and never call onsuccess.
//   failPut:     the put request fails (a write refused at once).
//   failCommit:  every request succeeds, then the commit fails and the transaction aborts (a disk that fills up at commit time).
//   failUpgrade: the versionchange transaction aborts after onupgradeneeded ran: the schema and the version stay as they were, the open request fails.
//   onRead:      called with the stored row each time a whole record is read out (get, or a step of a value cursor): what the browser deserializes,
//                `messages` included. A key cursor reads no record.
type Err = { name: string };
type Req = { result?: unknown; error?: Err | null; onsuccess?: () => void; onerror?: () => void };
type Key = number | string | Key[];
type KeyPath = string | string[];
type Schema = { keyPath: string; indexes: Map<string, KeyPath> } | null;
export type FakeIdbOptions = { failPut?: () => Err | null; failCommit?: () => Err | null; failUpgrade?: () => Err | null; onRead?: (row: any) => void };

const valid = (k: unknown): k is Key => (typeof k === 'number' && !Number.isNaN(k)) || typeof k === 'string' || (Array.isArray(k) && k.every(valid));
const rank = (k: Key) => (typeof k === 'number' ? 0 : typeof k === 'string' ? 1 : 2);
function cmp(a: Key, b: Key): number {
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = cmp(a[i], b[i]); if (c) return c; }
    return a.length - b.length;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}
const fail = (name: string): never => { throw { name }; };

export function fakeIdb(o: FakeIdbOptions = {}): IDBFactory {
  let rows = new Map<string, any>(); let version = 0; let schema: Schema = null;
  const read = (row: any) => { o.onRead?.(row); return structuredClone(row); };
  const keyOf = (row: any, kp: KeyPath): unknown => (Array.isArray(kp) ? kp.map((p) => row[p]) : row[kp]);
  /** The rows of one index in key order (equal keys by primary key), each with its index key. */
  const order = (kp: KeyPath) => [...rows.values()].map((row) => ({ key: keyOf(row, kp), row })).filter((e): e is { key: Key; row: any } => valid(e.key))
    .sort((a, b) => cmp(a.key, b.key) || cmp(a.row.id, b.row.id));
  class Tx {
    pending = 0; done = false; error: Err | null = null; oncomplete?: () => void; onabort?: () => void; onerror?: (ev?: unknown) => void;
    private snap = new Map([...rows].map(([k, v]) => [k, structuredClone(v)]));
    constructor(readonly upgrade = false) { if (!upgrade) setImmediate(() => this.settle()); }
    abort(e: Err = { name: 'AbortError' }) { if (this.done) return; this.done = true; this.error = e; rows = this.snap; this.onabort?.(); }
    private settle() {
      if (this.pending || this.done) return;
      const e = o.failCommit?.();
      if (e) this.abort(e); else { this.done = true; this.oncomplete?.(); }
    }
    request(r: Req, f: () => unknown): Req {
      this.pending++;
      setImmediate(() => {
        this.pending--;
        if (this.done) { r.error = { name: 'AbortError' }; r.onerror?.(); return; } // aborted: an error, never onsuccess
        try { r.result = f(); r.onsuccess?.(); } catch (e) { r.error = e as Err; this.onerror?.({ target: r }); this.abort(r.error); return; }
        this.settle();
      });
      return r;
    }
    cursor(kp: KeyPath, dir: string | undefined, values: boolean): Req {
      const list = dir === 'prev' ? order(kp).reverse() : order(kp);
      let i = 0; const r: Req = {};
      const at = () => {
        if (i >= list.length) return null;
        const { key, row } = list[i];
        const c: Record<string, unknown> = { primaryKey: row.id, key: structuredClone(key), continue: () => { i++; this.request(r, at); } };
        if (values) c.value = read(row);
        return c;
      };
      return this.request(r, at);
    }
    objectStore() {
      const t = this;
      const s = schema ?? fail('NotFoundError');
      const schemaChange = () => { if (!t.upgrade) fail('InvalidStateError'); }; // only inside onupgradeneeded
      return {
        put: (v: any) => t.request({}, () => { const e = o.failPut?.(); if (e) throw e; rows.set(v.id, structuredClone(v)); }),
        get: (k: string) => t.request({}, () => (rows.has(k) ? read(rows.get(k)) : undefined)),
        delete: (k: string) => t.request({}, () => rows.delete(k)), clear: () => t.request({}, () => rows.clear()), count: () => t.request({}, () => rows.size),
        indexNames: { contains: (n: string) => s.indexes.has(n) },
        createIndex: (n: string, kp: KeyPath) => { schemaChange(); if (s.indexes.has(n)) fail('ConstraintError'); s.indexes.set(n, kp); return {}; },
        deleteIndex: (n: string) => { schemaChange(); if (!s.indexes.delete(n)) fail('NotFoundError'); },
        index: (n: string) => {
          const kp = s.indexes.get(n) ?? fail('NotFoundError');
          return { openCursor: (_r: unknown, dir?: string) => t.cursor(kp, dir, true), openKeyCursor: (_r: unknown, dir?: string) => t.cursor(kp, dir, false) };
        },
      };
    }
  }
  return { open: (_name: string, want?: number) => {
    const r: Req & { onupgradeneeded?: (ev: { oldVersion: number; newVersion: number }) => void; transaction?: Tx | null } = {};
    setImmediate(() => {
      const v = want ?? (version || 1);
      if (v < version) { r.error = { name: 'VersionError' }; r.onerror?.(); return; }
      const db = {
        get version() { return version; },
        objectStoreNames: { contains: () => schema !== null },
        createObjectStore: (_n: string, opt: { keyPath: string }) => {
          if (!r.transaction) fail('InvalidStateError');
          schema = { keyPath: opt.keyPath, indexes: new Map() };
          return r.transaction!.objectStore();
        },
        transaction: () => { if (!schema) fail('NotFoundError'); return new Tx(); },
        close: () => undefined,
      };
      r.result = db;
      if (v > version) {
        const old = { version, schema: schema && { keyPath: schema.keyPath, indexes: new Map(schema.indexes) } };
        r.transaction = new Tx(true);
        version = v;
        let e: Err | null = null;
        try { r.onupgradeneeded?.({ oldVersion: old.version, newVersion: v }); } catch (x) { e = x as Err; }
        e = e ?? o.failUpgrade?.() ?? null;
        r.transaction = null;
        if (e) { version = old.version; schema = old.schema; r.result = undefined; r.error = e; r.onerror?.(); return; } // the versionchange transaction aborted
      }
      r.onsuccess?.();
    });
    return r;
  } } as unknown as IDBFactory;
}
