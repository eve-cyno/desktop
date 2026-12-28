// Backend choice at start: the host store when the host has one (the `db` namespace, plugin API 1.12.0), else the stand-in in development builds, else none (the UI shows that the library could not be opened).
import type { DbNamespace, FilesNamespace } from '@eve-cyno/plugin-api';
import type { EngineClient } from '../engine/types.js';
import { createHostStore } from './hoststore.js';
import type { LibraryStore } from './types.js';

export interface SelectDeps {
  hostDb: DbNamespace | undefined;                          // the host's `db` namespace (granted `permissions.database`, built-in plugins only), undefined when absent
  standin: boolean;                                         // buildflags.standin
  idb: IDBFactory;
  files: Pick<FilesNamespace, 'saveText' | 'openText'>;
  engine: Pick<EngineClient, 'render' | 'parse'>;
  /** waits for room in the host's bucket before a store read (see HostDeps.pace) */
  pace?: () => Promise<void>;
}

/** An opened store, or null when there is none. Rejects with StoreError `unavailable` when the chosen backend cannot be opened (a host store that fails is not replaced by the stand-in). */
export async function selectStore(d: SelectDeps): Promise<LibraryStore | null> {
  if (d.hostDb) {
    const store = createHostStore({ db: d.hostDb, ...(d.pace ? { pace: d.pace } : {}) });
    await store.open();
    return store;
  }
  if (!d.standin) return null;
  // The stand-in lives in store/idb.js, which a shipped build does not contain: load it only behind the flag, and answer "no store" when it is absent.
  let mod: typeof import('./idb.js');
  try { mod = await import('./idb.js'); } catch { return null; }
  const store = mod.createIdbStore({ idb: d.idb, files: d.files, engine: d.engine });
  await store.open();
  return store;
}
