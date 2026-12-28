import type { DbPort, SqlValue } from '../ports.js';
import { migrations } from './schema.js';
import { startupStatements, type NamedQuery, type Statement } from './queries.js';

// Typed wrapper over DbPort.
export type StoreCode = 'too_large' | 'unavailable' | 'bad_params' | 'timeout' | 'internal';
export interface Store {
  /** Runs a named query to the end (cursor loop). A query that can pass one page names a `keyset`; otherwise it throws instead of truncating. */
  all(q: NamedQuery): Promise<{ columns: string[]; rows: SqlValue[][] }>;
  /** Runs a named query page by page (each page is under 1 MiB and 10 000 rows). Throws when the host has more rows and no cursor to continue. */
  pages(q: NamedQuery): AsyncIterable<{ columns: string[]; rows: SqlValue[][] }>;
  /** One named write (one transaction). Throws `too_large` over 1.5 MB of SQL and params: the caller keeps its batches small, the store never splits one. */
  write(name: string, statements: Statement[]): Promise<number[]>;
}

// The host caps one write's params at 2 MiB of JSON; stay well under it. A write is one transaction: it is never split.
export const WRITE_MAX_BYTES = 1_500_000;

const storeError = (code: StoreCode, message: string): Error => Object.assign(new Error(message), { code });

/** The errors a store threw (its own and the db port's refusals), so a runner's failure on its store is told from a call answer (sync/runners.ts outcomeOfError). */
const FAULTS = new WeakSet<object>();
/** Marks `e` as thrown by a store and returns it, for `throw fault(e)`; a thrown value that is not an object cannot be marked. */
const fault = (e: unknown): unknown => {
  if (typeof e === 'object' && e !== null) FAULTS.add(e);
  return e;
};
/** True when a store threw `e`. */
export const isStoreFault = (e: unknown): boolean => typeof e === 'object' && e !== null && FAULTS.has(e);

/** Migrates every entry of `migrations()`, then runs the start-up statements. A port rejection is rethrown with its `code`. */
export async function openStore(db: DbPort): Promise<Store> {
  for (const m of migrations()) await db.migrate({ version: m.version, statements: m.statements, owned: m.owned });
  const store = makeStore(db);
  const s = startupStatements();
  await store.write(s.name, s.statements);
  return store;
}

function makeStore(db: DbPort): Store {
  async function* pages(q: NamedQuery): AsyncGenerator<{ columns: string[]; rows: SqlValue[][] }> {
    let cursor: string | undefined;
    for (;;) {
      let r: Awaited<ReturnType<DbPort['query']>>;
      try {
        r = await db.query({
          sql: q.sql, params: q.params,
          ...(q.keyset ? { keyset: q.keyset } : {}), ...(q.limit !== undefined ? { limit: q.limit } : {}), ...(cursor !== undefined ? { cursor } : {}),
        });
      } catch (e) { throw fault(e); }
      // Without a keyset the host stops at 10 000 rows or 1 MiB and says `more` with no cursor: ending here would cut the result silently.
      if (r.more && r.cursor === null) {
        throw fault(storeError('internal', `store: query ${q.name} has more rows than one page and no cursor; give it a keyset`));
      }
      yield { columns: r.columns, rows: r.rows };
      if (!r.more) return;
      cursor = r.cursor as string;
    }
  }
  return {
    pages,
    async all(q) {
      let columns: string[] = [];
      const rows: SqlValue[][] = [];
      for await (const p of pages(q)) { columns = p.columns; for (const r of p.rows) rows.push(r); }
      return { columns, rows };
    },
    async write(name, statements) {
      if (statements.length === 0) return [];
      let size = 0;
      for (const s of statements) size += s.sql.length + JSON.stringify(s.params).length;
      if (size > WRITE_MAX_BYTES) throw fault(storeError('too_large', `store: write ${name} is ${size} bytes, over ${WRITE_MAX_BYTES}; the caller must send smaller batches`));
      // The host accepts `statements` only (an unknown field is bad_params); the name travels beside the request and host.ts drops it.
      try { return (await db.write({ statements }, name)).changes; } catch (e) { throw fault(e); }
    },
  };
}
