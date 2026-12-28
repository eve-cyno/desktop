// Backends for the store suites: the stand-in over the fake IndexedDB and the real HostLibraryStore over the in-memory store service, behind one probe interface.
// ASSUMED shape of the code under test: src/store/idb.ts exports
//   createIdbStore(deps: { idb: IDBFactory; files: { saveText; openText }; engine: { render; parse }; now?: () => string }): LibraryStore
// whose records carry a top-level `owner` field in every store and are keyed by `id` (esi_overlay: `key`), see fakehoststore.ts.
import type { LibraryStore } from '../src/store/types.js';
import { createFakeHostStore } from './fakehoststore.js';
import { fakeIdb, installIdbGlobals } from './fakeidb.js';
import { fakeFiles, stubEngine } from './storefixtures.js';
import { createIdbStore } from '../src/store/idb.js';

export interface Probe {
  name: 'standin' | 'host';
  tables(): Record<string, Array<Record<string, any>>> | Promise<Record<string, Array<Record<string, any>>>>;
  ownerDelete(characterId: number): void | Promise<void>;
  setFull(on: boolean): void;
  failNextOpen(): void;
  writeTransactions(): number;
  /** an implant set row written behind the store code's back, as an older version or a hand edit would have left it */
  rawSet(row: Record<string, unknown>): void | Promise<void>;
  /** make the next restore() dialogs offer what backup() saved (stand-in: queue the saved files, index first); host: nothing to do */
  prepareRestore(): void;
  cancelDialogs(on: boolean): void;
  /** both stores delete the owned rows of absent characters in purgeAbsentOwners (the host store as a backstop: the host's own owner delete runs first) */
  deletesAbsentOwners: boolean;
  /** backup()/restore() work: the stand-in saves files, the host store calls db.backup/db.restore (API 1.13.0) */
  hasBackup: boolean;
  /** the host store only: the fake database under it and the fault switches */
  host?: ReturnType<typeof createFakeHostStore>;
  files?: ReturnType<typeof fakeFiles>;
}
const probes = new WeakMap<LibraryStore, Probe>();
export const probe = (s: LibraryStore): Probe => { const p = probes.get(s); if (!p) throw new Error('store was not made by the harness'); return p; };

export async function makeIdbStore(): Promise<LibraryStore> {
  installIdbGlobals();
  const fake = fakeIdb(); const cancelSaveAt = new Set<number>(); const files = fakeFiles({ cancelSaveAt }); const engine = stubEngine();
  const store = createIdbStore({ idb: fake.factory, files, engine, now: () => '2026-11-04T12:00:00.000Z' });
  await store.open();
  probes.set(store, {
    name: 'standin', tables: () => fake.tables(), rawSet: (row) => fake.rawPut('implant_sets', row), ownerDelete: (id) => { fake.deleteWhere('owner', id); },
    setFull: (on) => fake.setQuota(on ? 'commit' : false),
    failNextOpen: () => fake.failOpen({ name: 'UnknownError' }),
    writeTransactions: () => fake.counts().writeTransactions,
    prepareRestore: () => {
      const idx = files.saved.filter((f) => f.suggestedName === 'fitmanager-index.json').at(-1);
      const chunks = files.saved.filter((f) => f.suggestedName !== 'fitmanager-index.json');
      files.opens.splice(0, files.opens.length, ...(idx ? [idx.text, ...chunks.map((c) => c.text)] : []));
    },
    cancelDialogs: (on) => { for (let i = 0; i < 100; i++) (on ? cancelSaveAt.add(i) : cancelSaveAt.delete(i)); if (on) files.opens.length = 0; },
    deletesAbsentOwners: true, hasBackup: true, files,
  });
  return store;
}

export async function makeHostStore(): Promise<LibraryStore> {
  const h = createFakeHostStore();
  probes.set(h.store, {
    name: 'host', tables: () => h.tables(),
    rawSet: async (row) => { await h.db.write({ statements: [{ sql: 'INSERT OR REPLACE INTO implant_sets (id, data) VALUES (:id, :data)', params: { id: row.id as string, data: JSON.stringify(row) } }] }); }, ownerDelete: (id) => h.ownerDelete(id), setFull: h.setFull, failNextOpen: h.failNextOpen,
    writeTransactions: h.writeTransactions, prepareRestore: () => undefined, cancelDialogs: (on) => h.cancelDialogs(on), deletesAbsentOwners: true, hasBackup: true, host: h,
  });
  await h.store.open();
  return h.store;
}

export const backends: Array<[string, () => Promise<LibraryStore>]> = [['stand-in over fake IndexedDB', makeIdbStore], ['host store over the store-service fake', makeHostStore]];
