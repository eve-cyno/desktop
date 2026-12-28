// The conversation history in the plugin page's own IndexedDB (database 'aichat', store 'conversations', keyPath 'id', index 'header').
// Bulk data belongs here, not in the host's storage API (1 MiB a value). The page's IndexedDB lives in the plugin's isolated partition and is
// limited by the browser, not by `permissions.storage.quotaMB` (that counts only what the host keeps for the plugin through the storage API).
// A full disk is a QuotaExceededError: `put` then rejects with HistoryError('quota') and the transaction is rolled back (the data stays as it was).
// Every failure is a HistoryError with a short fixed message; the browser's own error text never leaves this file.
//
// The index 'header' has the key [updatedAt, id, title], so `list` reads the whole header from a key cursor and never deserializes a conversation
// (its `messages` reach 512 KiB). The browser keeps the index in step with every put, delete and clear of the store in the same transaction,
// rows written straight into the store included (the aichat-plugin GUI test seeds rows that way).
// Versions: 1 had the index 'updatedAt' (list read every whole row). 2 adds 'header' and drops 'updatedAt'; createIndex fills the new index from the
// rows already there, inside the upgrade's versionchange transaction, so the list after the upgrade has the same ids, titles and order. If that
// transaction fails, the browser aborts it: the database stays at version 1 with its rows and index, the call rejects, and the next call retries.
// A window that still holds version 1 open gets `versionchange` and closes (this file has done so since version 1); while one does not, the open
// is `blocked`: the call rejects and the upgrade runs once that window lets go (see `open`). Rows are never touched by the upgrade.
// An older build (version 1) that opens the version-2 database gets a VersionError, which it shows as "The history could not be read."; accepted: there are no releases yet.
import { HISTORY_LIMITS, HistoryError } from '../logic/history.js';
import type { Conversation, ConversationMeta, HistoryStore } from '../logic/history.js';

const DB = 'aichat', STORE = 'conversations', HEADER = 'header', OLD_INDEX = 'updatedAt', VERSION = 2;
/** The key of the index HEADER. Its order is the order of `newestFirst` reversed: updatedAt, then id (ids are unique, so title never decides). */
const HEADER_KEY = ['updatedAt', 'id', 'title'];
const READ = 'The history could not be read.', SAVE = 'The history could not be saved.', CHANGE = 'The history could not be changed.';
const FULL = 'The browser has no room left for the history.';

function toError(e: unknown, fallback: string): HistoryError {
  if (e instanceof HistoryError) return e;
  return (e as { name?: unknown } | null)?.name === 'QuotaExceededError' ? new HistoryError('quota', FULL) : new HistoryError('failed', fallback);
}

export class IdbHistory implements HistoryStore {
  private opened: Promise<IDBDatabase> | null = null;

  /** `factory` is the page's `indexedDB`; a test passes a double. Without one every method rejects. */
  constructor(private factory: IDBFactory | undefined = (globalThis as { indexedDB?: IDBFactory }).indexedDB) {}

  private open(): Promise<IDBDatabase> {
    if (this.opened) return this.opened;
    const p: Promise<IDBDatabase> = new Promise<IDBDatabase>((resolve, reject) => {
      if (!this.factory) return reject(new Error('no IndexedDB'));
      const r = this.factory.open(DB, VERSION);
      let abandoned = false; // blocked: the caller was told "failed"; a connection that opens after that is closed, not left open
      r.onupgradeneeded = () => { // in the versionchange transaction: everything here commits together or not at all
        const db = r.result;
        const s = db.objectStoreNames.contains(STORE) ? r.transaction!.objectStore(STORE) : db.createObjectStore(STORE, { keyPath: 'id' });
        if (!s.indexNames.contains(HEADER)) s.createIndex(HEADER, HEADER_KEY); // filled from the rows already stored
        if (s.indexNames.contains(OLD_INDEX)) s.deleteIndex(OLD_INDEX);
      };
      r.onsuccess = () => {
        const db = r.result;
        if (abandoned) return db.close();
        const drop = () => { if (this.opened === p) this.opened = null; }; // the next call reopens
        db.onversionchange = () => { db.close(); drop(); }; // another tab upgrades the database: let it
        db.onclose = drop; // the browser closed the connection (storage cleared, disk error)
        resolve(db);
      };
      r.onerror = () => reject(r.error);
      r.onblocked = () => { abandoned = true; reject(new Error('blocked')); };
    });
    this.opened = p;
    p.catch(() => { if (this.opened === p) this.opened = null; }); // a failed open is retried by the next call
    return p;
  }

  /** One transaction. `work` queues requests on the store and calls `set` with the result; the promise settles when the transaction completes or aborts. */
  private async run<T>(mode: IDBTransactionMode, fallback: string, empty: T, work: (s: IDBObjectStore, set: (v: T) => void) => void): Promise<T> {
    let db: IDBDatabase;
    try { db = await this.open(); } catch (e) { throw toError(e, fallback); }
    return new Promise<T>((resolve, reject) => {
      let result = empty, lastError: unknown = null;
      try {
        const tx = db.transaction(STORE, mode);
        tx.oncomplete = () => resolve(result);
        tx.onerror = (ev) => { lastError = (ev?.target as IDBRequest | null | undefined)?.error ?? null; };
        tx.onabort = () => reject(toError(tx.error ?? lastError, fallback));
        try { work(tx.objectStore(STORE), (v) => { result = v; }); } catch (e) { try { tx.abort(); } catch { /* already finished */ } reject(toError(e, fallback)); }
      } catch (e) { reject(toError(e, fallback)); }
    });
  }

  list(): Promise<ConversationMeta[]> {
    return this.run<ConversationMeta[]>('readonly', READ, [], (s, set) => {
      const out: ConversationMeta[] = [];
      // A key cursor: the header comes from the index key, the row (and its messages) is never read. updatedAt descending, equal ones by id
      // descending: the order of newestFirst.
      const cur = s.index(HEADER).openKeyCursor(null, 'prev');
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) return set(out);
        const [updatedAt, id, title] = c.key as [number, string, string];
        out.push({ id, title, updatedAt });
        c.continue();
      };
    });
  }

  get(id: string): Promise<Conversation | null> {
    return this.run<Conversation | null>('readonly', READ, null, (s, set) => {
      const r = s.get(id);
      r.onsuccess = () => set((r.result as Conversation | undefined) ?? null);
    });
  }

  /** Put and the drop of the oldest beyond the limit are one transaction: if either fails, neither happens. */
  put(c: Conversation): Promise<void> {
    return this.run<void>('readwrite', SAVE, undefined, (s) => {
      s.put(c);
      const n = s.count();
      n.onsuccess = () => {
        let excess = n.result - HISTORY_LIMITS.conversations;
        if (excess <= 0) return;
        const cur = s.index(HEADER).openKeyCursor(); // updatedAt ascending, equal ones by id: the oldest first, the reverse of list
        cur.onsuccess = () => {
          const k = cur.result;
          if (!k || excess <= 0) return;
          s.delete(k.primaryKey);
          excess--;
          k.continue();
        };
      };
    });
  }

  remove(id: string): Promise<void> { return this.run<void>('readwrite', CHANGE, undefined, (s) => { s.delete(id); }); }
  clear(): Promise<void> { return this.run<void>('readwrite', CHANGE, undefined, (s) => { s.clear(); }); }
}
