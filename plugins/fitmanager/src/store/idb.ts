// The stand-in LibraryStore over the plugin page's IndexedDB. Development builds only: a release build has no host store yet and
// ships without this file. Tables are named like the host tables; every record has a top-level `owner` (a character id or null), and a
// derived row (body, index row) is written in the same transaction as its list row with the same owner.
import type { FilesNamespace } from '@eve-cyno/plugin-api';
import type { EngineClient } from '../engine/types.js';
import { restoreSets, sanitizeSet, type ImplantSet } from '../logic/implantsets.js';
import { ownerOf as proposalOwner, tiedToAbsent, type Proposal } from '../logic/proposals.js';
import { detachedFromCollection, movedOutOfCollection, type Collection, type CountMap, type Draft, type EsiOverlay, type FitBody, type Folder, type LibraryRow, type Origin, type Root, type Run, type SearchHit, type SourceRef } from '../logic/model.js';
import type { BackupSession, Crud, LibraryStore, Owner, StoreError } from './types.js';
import { candidateIds, indexRecord, queryTokens, score, type IndexRecord } from './localindex.js';

export interface IdbDeps {
  idb: IDBFactory;
  files: Pick<FilesNamespace, 'saveText' | 'openText'>;
  engine: Pick<EngineClient, 'render' | 'parse'>;
  now?: () => string;
}

export const DB_NAME = 'fitmanager';
export const DRAFTS_ID = '@drafts';                          // virtual folder ids the tree asks for (tree.ts)
export const UNFILED_ID = '@unfiled';
const PUT_CHUNK = 2000;                                      // one transaction per chunk of a bulk put

type Entry = { row: LibraryRow; body: FitBody | Draft; owner: Owner; names?: string[] };
type Rec = Record<string, any>;
const ROOTS: Root[] = ['characters', 'corporation', 'alliance', 'community', 'local'];
const OWNED = ['fits', 'bodies', 'fits_index', 'esi_overlay', 'origins', 'proposals', 'runs', 'meta'] as const;
// `implant_sets` (version 2 of the stand-in database) has no owner field and no owner index: a set is tied to no character.
const STORES: Array<{ name: string; keyPath: string }> = [
  { name: 'fits', keyPath: 'id' }, { name: 'bodies', keyPath: 'id' }, { name: 'fits_index', keyPath: 'id' }, { name: 'collections', keyPath: 'id' },
  { name: 'folders', keyPath: 'id' }, { name: 'esi_overlay', keyPath: 'key' }, { name: 'origins', keyPath: 'id' }, { name: 'proposals', keyPath: 'id' },
  { name: 'runs', keyPath: 'id' }, { name: 'meta', keyPath: 'key' }, { name: 'implant_sets', keyPath: 'id' },
];
const DB_VERSION = 2;

export function refKey(ref: SourceRef): string {            // the string form of a source ref: the second half of the unique import key
  switch (ref.kind) {
    case 'esi': return `esi/${ref.characterId}/${ref.fittingId}`;
    case 'dataapi': return `dataapi/${ref.fitId}`;
    case 'file': return `file/${ref.collectionId}/${ref.block}`;
    case 'paste': return `paste/${ref.hash}`;
    case 'local': return `local/${ref.id}`;
    default: return `${ref.kind}/${ref.runId}`;
  }
}

const unavailable = (): StoreError => ({ code: 'unavailable' });
function mapError(e: unknown): unknown {
  const x = e as { name?: string; code?: string } | null;
  if (x && (x.code === 'full' || x.code === 'unavailable')) return e;
  return x && x.name === 'QuotaExceededError' ? ({ code: 'full' } satisfies StoreError) : e;
}
const req = <T,>(r: IDBRequest<T>): Promise<T> => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
function cursorKeys(r: IDBRequest<IDBCursor | null>): Promise<unknown[]> {
  return new Promise((res, rej) => {
    const out: unknown[] = [];
    r.onsuccess = () => { const c = r.result; if (c) { out.push(c.key); c.continue(); } else res(out); };
    r.onerror = () => rej(r.error);
  });
}
const chunks = <T,>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

/** only in-game fits are owned (by their character); an in-game ref never sits in a stored draft */
function check(e: Entry): void {
  const ref = e.row.provenance.ref;
  if (ref.kind === 'esi') {
    if (e.owner === null) throw new Error('an in-game fit needs its character as owner (spec 9.4)');
    if (e.owner !== ref.characterId) throw new Error('owner differs from the character of the in-game fit');
  } else if (e.owner !== null) throw new Error('only in-game fits are owned (spec 9.4)');
  if ((e.body as Draft).derivedFrom?.ref.kind === 'esi') throw new Error('an in-game ref never sits in a stored draft (spec 9.1)');
}

const fitRecord = (e: Pick<Entry, 'row' | 'owner'>): Rec => {
  const { row } = e; const ref = row.provenance.ref;
  return { id: row.id, owner: e.owner, hash: row.hash, refKey: refKey(ref), designKey: row.designKey, root: row.root, ownerKey: row.ownerKey, folderId: row.folderId,
    collectionId: ref.kind === 'file' ? ref.collectionId : null, kind: row.kind, name: row.name, row };
};

/** Folder only: a Local collection fit the player moved into a folder outlives its collection. */
const movedOut = (r: Rec): boolean => movedOutOfCollection(r as { root: string; folderId?: string | null });
const cmpRows = (a: LibraryRow, b: LibraryRow): number => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The store seam plus the as-of time of an owned list (read by the ESI adapter after a restart). */
export type IdbStore = LibraryStore & { asOf(characterId: number): Promise<string | null> };
export function createIdbStore(deps: IdbDeps): IdbStore {
  const now = deps.now ?? ((): string => new Date().toISOString());
  let db: IDBDatabase | null = null;
  // read caches, dropped by every committed write
  let rowsCache = new Map<string, LibraryRow[]>(); let countsCache: CountMap | null = null;

  async function run<T>(names: string[], mode: IDBTransactionMode, fn: (tx: IDBTransaction) => Promise<T>): Promise<T> {
    if (!db) throw unavailable();
    let tx: IDBTransaction;
    try { tx = db.transaction(names, mode); } catch (e) { throw mapError(e); }
    const done = new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onabort = () => rej(tx.error ?? { name: 'AbortError' }); });
    done.catch(() => undefined);
    let out: T;
    try { out = await fn(tx); } catch (e) { try { tx.abort(); } catch { /* already finished */ } throw mapError(e); }
    try { await done; } catch (e) { throw mapError(e); }
    if (mode === 'readwrite') { rowsCache = new Map(); countsCache = null; }
    return out;
  }

  async function getMeta<T>(key: string): Promise<T | null> {
    const r = await run(['meta'], 'readonly', (tx) => req(tx.objectStore('meta').get(key))) as Rec | undefined;
    return r ? (r.value as T) : null;
  }

  function crud<T extends object, K>(table: string, ownerOf: (v: T, o: K) => number | null): Crud<T, K> {
    const strip = (r: Rec): T => { const { owner: _o, ...v } = r; return v as T; };
    return {
      list: () => run([table], 'readonly', async (tx) => ((await req(tx.objectStore(table).getAll())) as Rec[]).map(strip)),
      get: (id) => run([table], 'readonly', async (tx) => { const r = await req(tx.objectStore(table).get(id)) as Rec | undefined; return r ? strip(r) : null; }),
      put: async (v, o) => { const owner = ownerOf(v, o); await run([table], 'readwrite', (tx) => req(tx.objectStore(table).put({ ...v, owner })).then(() => undefined)); },
      remove: (id) => run([table], 'readwrite', (tx) => req(tx.objectStore(table).delete(id)).then(() => undefined)),
    };
  }
  const nullOwner = (): null => null;
  const overlays = crud<EsiOverlay, number>('esi_overlay', (v, o) => {
    if (!v.key.startsWith(`esi/${o}/`)) throw new Error('overlay owner must be the character of its key');
    return o;
  });
  const origins = crud<Origin, number>('origins', (v, o) => { if (o !== v.characterId) throw new Error('origin owner must be its character'); return o; });

  async function putChunk(list: Entry[]): Promise<{ added: number; linked: number }> {
    return run(['fits', 'bodies', 'fits_index'], 'readwrite', async (tx) => {
      const fits = tx.objectStore('fits'); const byHashRef = fits.index('by_hash_ref');
      const lookups = await Promise.all(list.map(async (e) => ({
        byRef: (await req(byHashRef.getKey([e.row.hash, refKey(e.row.provenance.ref)]))) as string | undefined,
        byId: (await req(fits.getKey(e.row.id))) as string | undefined,
      })));
      const claimed = new Map<string, string>();               // (hash, ref) -> id, for duplicates inside this chunk
      let added = 0; let linked = 0; const writes: Array<Promise<unknown>> = [];
      list.forEach((e, i) => {
        const hr = `${e.row.hash}\n${refKey(e.row.provenance.ref)}`;
        const other = lookups[i]!.byRef ?? claimed.get(hr);
        if (other !== undefined && other !== e.row.id) { linked++; return; }   // same content from the same source under another id: link, never copy
        claimed.set(hr, e.row.id);
        if (lookups[i]!.byId !== undefined) linked++; else added++;
        writes.push(
          req(fits.put(fitRecord(e))), req(tx.objectStore('bodies').put({ id: e.row.id, owner: e.owner, body: e.body })),
          req(tx.objectStore('fits_index').put(indexRecord(e.row, e.body, e.owner, e.names))),
        );
      });
      await Promise.all(writes);
      return { added, linked };
    });
  }

  /** Cuts these fit records loose from their collection (detachedFromCollection); the body stays, the index row follows the new owner key. */
  async function cutLoose(tx: IDBTransaction, recs: Rec[]): Promise<void> {
    await Promise.all(recs.map(async (r) => {
      const row = detachedFromCollection(r.row as LibraryRow);
      const idx = (await req(tx.objectStore('fits_index').get(row.id))) as IndexRecord | undefined;
      await Promise.all([req(tx.objectStore('fits').put(fitRecord({ row, owner: r.owner as Owner }))),
        ...(idx ? [req(tx.objectStore('fits_index').put({ ...idx, ownerKey: row.ownerKey.toLowerCase() }))] : [])]);
    }));
  }
  async function dropFitIds(tx: IDBTransaction, ids: string[], withOrigins: boolean): Promise<void> {
    const writes: Array<Promise<unknown>> = [];
    for (const id of ids) {
      for (const t of ['fits', 'bodies', 'fits_index']) writes.push(req(tx.objectStore(t).delete(id)));
      if (withOrigins) writes.push(req(tx.objectStore('origins').delete(id)));
    }
    await Promise.all(writes);
  }

  async function scanFits(): Promise<Rec[]> {
    return run(['fits'], 'readonly', async (tx) => (await req(tx.objectStore('fits').getAll())) as Rec[]);
  }

  async function filtered(q: Parameters<LibraryStore['rows']>[0]): Promise<LibraryRow[]> {
    const k = [q.root ?? '~', q.ownerKey ?? '~', q.folderId === undefined ? '~u' : q.folderId === null ? '~n' : q.folderId, q.collectionId ?? '~', q.designKey ?? '~'].join('\n');
    const hit = rowsCache.get(k); if (hit) return hit;
    const recs = await run(['fits'], 'readonly', async (tx) => {
      const s = tx.objectStore('fits');
      if (q.designKey !== undefined) return (await req(s.index('by_design').getAll(q.designKey))) as Rec[];
      if (q.collectionId !== undefined) return (await req(s.index('by_collection').getAll(q.collectionId))) as Rec[];
      if (q.ownerKey !== undefined) return (await req(s.index('by_ownerKey').getAll(q.ownerKey))) as Rec[];
      if (typeof q.folderId === 'string' && q.folderId !== DRAFTS_ID && q.folderId !== UNFILED_ID) return (await req(s.index('by_folder').getAll(q.folderId))) as Rec[];
      if (q.root !== undefined) return (await req(s.index('by_root').getAll(q.root))) as Rec[];
      return (await req(s.getAll())) as Rec[];
    });
    const rows = recs.filter((r) => {
      if (q.root !== undefined && r.root !== q.root) return false;
      if (q.ownerKey !== undefined && r.ownerKey !== q.ownerKey) return false;
      if (q.collectionId !== undefined && r.collectionId !== q.collectionId) return false;
      if (q.designKey !== undefined && r.designKey !== q.designKey) return false;
      if (q.folderId === DRAFTS_ID) return r.kind === 'draft' && !r.folderId;
      if (q.folderId === UNFILED_ID) return r.root === 'local' && r.kind === 'fit' && r.folderId === null && (r.row as LibraryRow).provenance.ref.kind !== 'file';   // a Local collection fit is listed by its collection (counts() keys collections on the same ref)
      return q.folderId === undefined || r.folderId === q.folderId;
    }).map((r) => r.row as LibraryRow).sort(cmpRows);
    rowsCache.set(k, rows);                                    // cleared by the next committed write
    return rows;
  }

  const store: IdbStore = {
    asOf: (characterId) => getMeta<string>(`esi_asof/${characterId}`),
    backend: 'standin',
    async open() {
      try {
        db = await new Promise<IDBDatabase>((res, rej) => {
          const r = deps.idb.open(DB_NAME, DB_VERSION);
          r.onupgradeneeded = () => {
            const d = r.result;
            for (const s of STORES) {
              if (d.objectStoreNames.contains(s.name)) continue;      // a database of an older version keeps its stores; only the new ones are made
              const os = d.createObjectStore(s.name, { keyPath: s.keyPath });
              if (s.name === 'implant_sets') continue;
              os.createIndex('by_owner', 'owner');
              if (s.name === 'fits') {
                os.createIndex('by_hash_ref', ['hash', 'refKey'], { unique: true }); os.createIndex('by_design', 'designKey');
                os.createIndex('by_root', 'root'); os.createIndex('by_ownerKey', 'ownerKey'); os.createIndex('by_collection', 'collectionId'); os.createIndex('by_folder', 'folderId');
              }
              if (s.name === 'fits_index') os.createIndex('by_token', 'tokens', { multiEntry: true });
            }
          };
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
      } catch { throw unavailable(); }
      rowsCache = new Map(); countsCache = null;
    },

    async rows(q) {
      const all = await filtered(q);
      const from = q.cursor ? Number(q.cursor) : 0; const page = all.slice(from, from + q.limit);
      return { rows: structuredClone(page), ...(from + q.limit < all.length ? { cursor: String(from + q.limit) } : {}), total: all.length };
    },

    rowsByIds: (ids) => run(['fits'], 'readonly', async (tx) => {
      const recs = (await Promise.all([...new Set(ids)].map((id) => req(tx.objectStore('fits').get(id))))) as Array<Rec | undefined>;
      return structuredClone(recs.flatMap((r) => (r === undefined ? [] : [r.row as LibraryRow])));
    }),

    async counts() {
      if (countsCache) return structuredClone(countsCache);
      const c: CountMap = { root: Object.fromEntries(ROOTS.map((r) => [r, 0])) as Record<Root, number>, owner: {}, collection: {}, doctrine: {}, folder: {} };
      const bump = (m: Record<string, number>, k: string): void => { m[k] = (m[k] ?? 0) + 1; };
      for (const rec of await scanFits()) {
        const r = rec.row as LibraryRow;
        c.root[r.root]++; bump(c.owner, r.ownerKey);
        if (r.provenance.ref.kind === 'file' && !movedOutOfCollection(r)) bump(c.collection, r.provenance.ref.collectionId);   // folder only: a Local fit moved into a folder counts there, not in its collection
        if (r.provenance.doctrine) bump(c.doctrine, r.provenance.doctrine);
        if (r.root === 'local') {
          const k = r.folderId ?? (r.kind === 'draft' ? DRAFTS_ID : r.provenance.ref.kind === 'file' ? null : UNFILED_ID);   // a Local collection fit counts in its collection, not Unfiled
          if (k !== null) bump(c.folder, k);   // the tree reads these virtual keys; a draft in a real folder (a batch results folder) counts there only, as rows() lists it
        } else if (r.folderId) bump(c.folder, r.folderId);
      }
      countsCache = c; return structuredClone(c);
    },

    body: (id) => run(['bodies'], 'readonly', async (tx) => { const r = await req(tx.objectStore('bodies').get(id)) as Rec | undefined; return r ? (r.body as FitBody | Draft) : null; }),

    async put(entries) {
      entries.forEach(check);
      let added = 0; let linked = 0;
      for (const c of chunks(entries, PUT_CHUNK)) { const r = await putChunk(c); added += r.added; linked += r.linked; }
      return { added, linked };
    },

    async replaceCharacterList(characterId, entries, asOf) {
      const list: Entry[] = entries.map((e) => ({ ...e, owner: characterId }));
      list.forEach(check);
      await run(['fits', 'bodies', 'fits_index', 'meta'], 'readwrite', async (tx) => {
        const old = (await req(tx.objectStore('fits').index('by_owner').getAllKeys(characterId))) as string[];
        await dropFitIds(tx, old, false);                      // deletes are queued before the puts, so a re-listed fit never meets its old self
        await Promise.all([
          ...list.flatMap((e) => [
            req(tx.objectStore('fits').put(fitRecord(e))), req(tx.objectStore('bodies').put({ id: e.row.id, owner: characterId, body: e.body })),
            req(tx.objectStore('fits_index').put(indexRecord(e.row, e.body, characterId, e.names))),
          ]),
          req(tx.objectStore('meta').put({ key: `esi_asof/${characterId}`, owner: characterId, value: asOf })),
        ]);
      });
    },

    designCounts: (keys) => run(['fits'], 'readonly', async (tx) => {
      const idx = tx.objectStore('fits').index('by_design');
      return new Map(await Promise.all(keys.map(async (k) => [k, (await req(idx.count(k))) as number] as [string, number])));
    }),

    remove: (ids) => run(['fits', 'bodies', 'fits_index', 'origins'], 'readwrite', (tx) => dropFitIds(tx, ids, true)),

    // Only a Local collection fit the player moved into a folder is cut loose; any other id is left as it is.
    detach: (ids) => run(['fits', 'fits_index'], 'readwrite', async (tx) => {
      const recs = (await Promise.all([...new Set(ids)].map((id) => req(tx.objectStore('fits').get(id))))) as Array<Rec | undefined>;
      const moved = recs.filter((r): r is Rec => r !== undefined && r.collectionId !== null && movedOut(r));
      await cutLoose(tx, moved);
      return moved.length;
    }),

    // A Local fit the player moved into a folder stays there, cut loose from the collection (body and index row kept); only the rest is deleted and counted.
    removeCollection: (collectionId) => run(['fits', 'bodies', 'fits_index', 'origins'], 'readwrite', async (tx) => {
      const recs = (await req(tx.objectStore('fits').index('by_collection').getAll(collectionId))) as Rec[];
      const ids = recs.filter((r) => !movedOut(r)).map((r) => r.id as string);
      await cutLoose(tx, recs.filter(movedOut));
      await dropFitIds(tx, ids, true);
      return ids.length;
    }),

    index: {
      async query(q, limit) {
        const picked = await run(['fits_index'], 'readonly', async (tx) => {
          const s = tx.objectStore('fits_index');
          const ids = await candidateIds(s.index('by_token'), queryTokens(q), req);
          const recs = ids === null ? ((await req(s.getAll())) as IndexRecord[]) : ((await Promise.all([...ids].map((id) => req(s.get(id))))) as IndexRecord[]);
          return recs.map((r) => ({ id: r.id, name: r.name, score: score(q, r) })).filter((h) => h.score > 0)
            .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1)).slice(0, limit);
        });
        return run(['fits'], 'readonly', async (tx) => {
          const rows = await Promise.all(picked.map(async (h) => ({ h, rec: (await req(tx.objectStore('fits').get(h.id))) as Rec | undefined })));
          return rows.flatMap(({ h, rec }): SearchHit[] => (rec ? [{ id: h.id, score: h.score, row: rec.row as LibraryRow }] : []));
        });
      },
      async rebuild(onProgress) {
        const ids = await run(['fits'], 'readonly', async (tx) => (await req(tx.objectStore('fits').getAllKeys())) as string[]);
        if (!ids.length) { await run(['fits_index'], 'readwrite', (tx) => req(tx.objectStore('fits_index').clear())); onProgress?.(0, 0); return; }
        const kept = new Map((await run(['fits_index'], 'readonly', async (tx) => (await req(tx.objectStore('fits_index').getAll())) as IndexRecord[])).map((r) => [r.id, r.names ?? []]));
        let done = 0;
        for (const [n, part] of chunks(ids, PUT_CHUNK).entries()) {
          await run(['fits', 'bodies', 'fits_index'], 'readwrite', async (tx) => {
            const recs = await Promise.all(part.map(async (id) => ({
              fit: (await req(tx.objectStore('fits').get(id))) as Rec, body: (await req(tx.objectStore('bodies').get(id))) as Rec | undefined,
            })));
            if (n === 0) await req(tx.objectStore('fits_index').clear());
            await Promise.all(recs.map(({ fit, body }) => req(tx.objectStore('fits_index').put(indexRecord(fit.row, body?.body ?? { unresolved: [] }, fit.owner, kept.get(fit.id as string))))));
          });
          done += part.length; onProgress?.(done, ids.length);
        }
      },
    },

    collections: crud<Collection, null>('collections', nullOwner),
    folders: crud<Folder, null>('folders', nullOwner),
    implantSets: {
      list: () => run(['implant_sets'], 'readonly', async (tx) => (await req(tx.objectStore('implant_sets').getAll())) as ImplantSet[]),
      get: (id) => run(['implant_sets'], 'readonly', async (tx) => ((await req(tx.objectStore('implant_sets').get(id))) as ImplantSet | undefined) ?? null),
      put: (v) => {
        const row = sanitizeSet(v);                              // only the known fields are ever stored; a value that is not a set is refused
        if (!row) return Promise.reject(new Error('not an implant set'));
        return run(['implant_sets'], 'readwrite', (tx) => req(tx.objectStore('implant_sets').put(row)).then(() => undefined));
      },
      remove: (id) => run(['implant_sets'], 'readwrite', (tx) => req(tx.objectStore('implant_sets').delete(id)).then(() => undefined)),
    },
    overlays, origins,
    proposals: crud<Proposal, Owner>('proposals', (v, o) => { if (o !== proposalOwner(v)) throw new Error('proposal owner must be its character (R24)'); return o; }),
    runs: crud<Run, number>('runs', (_v, o) => o),

    async purgeAbsentOwners(present) {
      return run([...OWNED], 'readwrite', async (tx) => {
        const absent = new Set<number>();
        for (const t of OWNED) for (const o of await cursorKeys(tx.objectStore(t).index('by_owner').openKeyCursor())) if (!present.includes(o as number)) absent.add(o as number);
        let fitsGone = 0;
        for (const owner of absent) {
          const ids = (await req(tx.objectStore('fits').index('by_owner').getAllKeys(owner))) as string[];
          await dropFitIds(tx, ids, false); fitsGone += ids.length;
          for (const t of ['esi_overlay', 'origins', 'proposals', 'runs', 'meta'] as const) {      // fits, bodies and index rows went with their ids; the rest by owner
            const keys = (await req(tx.objectStore(t).index('by_owner').getAllKeys(owner))) as IDBValidKey[];
            await Promise.all(keys.map((key) => req(tx.objectStore(t).delete(key))));
          }
        }
        // a proposal tied to several pilots has one owner column: the rows left tied to an absent pilot go too
        const props = (await req(tx.objectStore('proposals').getAll())) as Proposal[];
        for (const id of tiedToAbsent(props, present)) await req(tx.objectStore('proposals').delete(id));
        return fitsGone;
      });
    },

    async backup(): Promise<BackupSession> {
      const logic = await loadBackupLogic();
      const data = await run(['fits', 'bodies', 'collections', 'folders', 'implant_sets'], 'readonly', async (tx) => {
        const [fits, bodies, collections, folders, implantSets] = await Promise.all(['fits', 'bodies', 'collections', 'folders', 'implant_sets'].map((t) => req(tx.objectStore(t).getAll()))) as Rec[][];
        const byId = new Map(bodies!.map((b) => [b.id as string, b.body as FitBody | Draft]));
        const items = fits!.filter((f) => f.owner === null && byId.has(f.id)).map((f) => ({ row: f.row as LibraryRow, body: byId.get(f.id)! }));   // owned lists are never saved
        const strip = (r: Rec): Rec => { const { owner: _o, ...v } = r; return v; };
        return { items, collections: collections!.map(strip) as unknown as Collection[], folders: folders!.map(strip) as unknown as Folder[], implantSets: implantSets!.flatMap((r) => sanitizeSet(r) ?? []) };   // rows written before the put cleaned them go out clean
      });
      const built = await logic.buildBackup(data.items, { engine: deps.engine, collections: data.collections, folders: data.folders, implantSets: data.implantSets, createdAt: now() });
      const files = [...built.chunks, built.index];           // the index is last: a backup is complete when it is saved
      const session: BackupSession = {
        kind: 'chunked', total: files.length, done: 0,
        async next() {
          if (session.done >= session.total) return 'done';
          const f = files[session.done]!;
          const saved = await deps.files.saveText({ suggestedName: f.name, text: f.text, extensions: [f.name.endsWith('.json') ? 'json' : 'txt'] });
          if (!saved) return 'cancelled';
          session.done++;
          if (session.done < session.total) return 'saved';
          await run(['meta'], 'readwrite', (tx) => req(tx.objectStore('meta').put({ key: 'lastBackup', owner: null, value: now() })));
          return 'done';
        },
      };
      return session;
    },

    async restore() {
      const logic = await loadBackupLogic();
      const indexText = await deps.files.openText({ extensions: ['json'] });
      if (indexText === null) return 'cancelled';
      const index = logic.parseBackupIndex(indexText);
      const texts: string[] = [];
      for (let i = 0; i < logic.chunkCount(index); i++) {
        const t = await deps.files.openText({ extensions: ['txt'] });
        if (t === null) return 'cancelled';                     // nothing is written until every file is read
        texts.push(t);
      }
      const back = await logic.restoreEntries(index, texts, deps.engine);
      await store.put(back.entries);                           // a linked import: what is already there is linked, never copied twice
      for (const c of back.collections) if (!(await store.collections.get(c.id))) await store.collections.put(c, null);
      for (const f of back.folders) if (!(await store.folders.get(f.id))) await store.folders.put(f, null);
      for (const set of restoreSets((await store.implantSets.list()).flatMap((r) => sanitizeSet(r) ?? []), back.implantSets)) await store.implantSets.put(set, null);   // an older backup has none
      return 'done';
    },

    async stats() {
      const fits = await run(['fits'], 'readonly', (tx) => req(tx.objectStore('fits').count()));
      const est = await (globalThis as { navigator?: { storage?: { estimate?: () => Promise<{ usage?: number; quota?: number }> } } }).navigator?.storage?.estimate?.().catch(() => undefined);
      return { fits, bytes: est?.usage || null, quotaBytes: est?.quota || null, lastBackup: await getMeta<string>('lastBackup') };
    },
  };
  return store;
}

// src/logic/backup.ts owns the file layout. It is loaded on first use through a computed specifier, so this file compiles and runs before it exists.
// TODO: replace by a static import of buildBackup, parseBackupIndex, restoreEntries once it lands, and read the chunk count from its BackupIndex type.
interface BackupLogic {
  buildBackup(items: Array<{ row: LibraryRow; body: FitBody | Draft }>, ctx: { engine: IdbDeps['engine']; collections: Collection[]; folders: Folder[]; implantSets: ImplantSet[]; createdAt: string }):
    Promise<{ chunks: Array<{ name: string; text: string }>; index: { name: string; text: string } }>;
  parseBackupIndex(text: string): unknown;
  restoreEntries(index: unknown, chunkTexts: string[], engine: IdbDeps['engine']): Promise<{ entries: Array<{ row: LibraryRow; body: FitBody | Draft; owner: null }>; collections: Collection[]; folders: Folder[]; implantSets: unknown[] }>;
  chunkCount(index: unknown): number;
}
const BACKUP_MODULE: string = '../logic/backup.js';
async function loadBackupLogic(): Promise<BackupLogic> {
  const m = await import(BACKUP_MODULE) as Omit<BackupLogic, 'chunkCount'>;
  return {
    ...m,
    chunkCount(index) {
      const c = (index as { chunks?: unknown[] }).chunks;
      if (!Array.isArray(c)) throw new Error('the backup index lists no chunks');
      return c.length;
    },
  };
}
