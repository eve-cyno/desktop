// The page writers' gate (a delete leaves nothing behind). The pages of the shell (list, worth, business and what
// they open: filters, scopes, columns, place names, custom prices) write the user's own rows through the store and the database port this gate wraps;
// so do the writers of the four meta choices Delete my own data resets: the price basis and hub (`setBasisBatch`, pages/price-basis.ts), the
// outbid marks switch (`setOutbidBatch`, the business page) and the reprocessing yield (`setYieldBatch`, pages/reprocess-page.ts); main.ts gives each the gated store.
// Delete my own data and Delete everything close it before their write: the writes already sent are awaited, so the delete runs after them and takes
// their rows; a write that starts later waits. When the delete is done the gate drops every waiting and later write (the page starts again), so a
// filter persist, a column save, a Worth line or by choice or an owner ref set after the delete cannot write its row back. When the delete fails the
// gate opens again and the waiting writes go on in order.
// Sync is not behind this gate: the engine, retention and the sync summary save write through the store itself (Delete everything stops them first). Delete my own
// data does delete rows that sync writes: `watch_station`, `station_book` and the `structure_block:`, `structure_status:` and `structure_gone:` meta
// keys (`deleteOwnStatements` in data-page.ts);
// the station-book run drops what it writes after such a delete (`tidyUnwatched`, `stationbook.done`).
import type { DbPort, HostPort } from '../ports.js';
import type { Store } from '../store/store.js';

export interface WriteGate {
  /** A store whose `write` goes through the gate; reads go straight on. */
  store(s: Store): Store;
  /** The host with a database port whose `write` goes through the gate; every other port and method is the host's own. */
  host<H extends Pick<HostPort, 'db'>>(h: H): H;
  /** Holds the writes that start from now on; resolves when the writes already sent have settled. */
  close(): Promise<void>;
  /** The delete failed: the held writes go on, in the order they came. */
  open(): void;
  /** The delete is done: the held writes and every later one resolve without writing. */
  drop(): void;
}

export function createWriteGate(): WriteGate {
  const inFlight = new Set<Promise<unknown>>();
  // null: open. Otherwise the decision the held writes wait for: true goes on, false drops.
  let held: { decided: Promise<boolean>; decide(go: boolean): void } | null = null;
  let dropped = false;

  async function through<T>(f: () => Promise<T>, none: T): Promise<T> {
    while (held !== null && !dropped) if (!(await held.decided)) break;
    if (dropped) return none;
    const p = f();
    inFlight.add(p);
    try { return await p; } finally { inFlight.delete(p); }
  }

  const gatedDb = (db: DbPort): DbPort => {
    const out: DbPort = {
      migrate: (p) => db.migrate(p),
      query: (p) => db.query(p),
      write: (p, name) => through(() => db.write(p, name), { changes: [] }),
      usage: () => db.usage(),
    };
    if (db.backup) out.backup = () => db.backup!();
    if (db.restore) out.restore = () => db.restore!();
    return out;
  };

  return {
    store: (s) => Object.assign(Object.create(s) as Store, { write: (name: string, statements: Parameters<Store['write']>[1]) => through(() => s.write(name, statements), [] as number[]) }),
    host: (h) => Object.assign(Object.create(h) as typeof h, { db: gatedDb(h.db) }),
    async close() {
      if (held === null) {
        let decide: (go: boolean) => void = () => {};
        const decided = new Promise<boolean>((r) => { decide = r; });
        held = { decided, decide };
      }
      await Promise.allSettled([...inFlight]);
    },
    open() {
      const h = held;
      held = null;
      h?.decide(true);
    },
    drop() {
      dropped = true;
      const h = held;
      held = null;
      h?.decide(false);
    },
  };
}
