// The LibraryStore seam. The UI receives a LibraryStore and never asks which backend it is.
import type { ImplantSet } from '../logic/implantsets.js';
import type { Proposal } from '../logic/proposals.js';
import type { Collection, CountMap, EsiOverlay, FitBody, Draft, Folder, LibraryRow, Origin, ParsedQuery, Root, Run, SearchHit } from '../logic/model.js';

export type Owner = number | null;                         // 9.4: the character id for owned rows, else null (holds no character id or name)
export interface StoreError { code: 'full' | 'unavailable'; used?: number; quota?: number }   // library full, store closed
export interface Crud<T, K> { list(): Promise<T[]>; get(id: string): Promise<T | null>; put(v: T, owner: K): Promise<void>; remove(id: string): Promise<void> }
export interface BackupSession { kind: 'one' | 'chunked'; total: number; done: number; next(): Promise<'saved' | 'cancelled' | 'done'> }   // each next() is one gesture

/** `names` on a put entry: resolved module, charge and drone names for the local search index only (a body holds type ids); never stored in the body. */
export interface LibraryStore {
  readonly backend: 'host' | 'standin';
  open(): Promise<void>;                                                                 // rejects StoreError unavailable -> the store-closed notice
  rows(q: { root?: Root; ownerKey?: string; folderId?: string | null; collectionId?: string; designKey?: string; cursor?: string; limit: number }): Promise<{ rows: LibraryRow[]; cursor?: string; total: number }>;
  rowsByIds(ids: string[]): Promise<LibraryRow[]>;                                      // the list rows of these ids, in one read (chunked at 500 ids); ids that are gone are left out, the order is not promised
  counts(): Promise<CountMap>;                                                          // per root, owner, collection, doctrine, folder, without loading rows
  body(id: string): Promise<FitBody | Draft | null>;
  put(entries: Array<{ row: LibraryRow; body: FitBody | Draft; owner: Owner; names?: string[] }>): Promise<{ added: number; linked: number }>;   // one transaction; (hash, sourceRef) unique
  replaceCharacterList(characterId: number, entries: Array<{ row: LibraryRow; body: FitBody; names?: string[] }>, asOf: string): Promise<void>;     // an ESI refresh swaps the owned list in one transaction
  asOf?(characterId: number): Promise<string | null>;                                  // when the stored list of a character was read (ISO), or null; the stand-in has it
  designCounts(keys: string[]): Promise<Map<string, number>>;                           // "Also in N" and "N copies"
  remove(ids: string[]): Promise<void>;
  removeCollection(collectionId: string): Promise<number>;                              // explicit deletes over fits, bodies, index rows
  detach(ids: string[]): Promise<number>;                                               // cuts the Local collection fits in a folder among ids loose from their collection; returns how many
  index: { query(q: ParsedQuery, limit: number): Promise<SearchHit[]>; rebuild(onProgress?: (done: number, total: number) => void): Promise<void> };
  collections: Crud<Collection, null>; folders: Crud<Folder, null>; overlays: Crud<EsiOverlay, number>; origins: Crud<Origin, number>;
  implantSets: Crud<ImplantSet, null>;                                                  // custom implant sets: type ids and a name, no owner
  proposals: Crud<Proposal, Owner>; runs: Crud<Run, number>;                              // runs: the batch results; proposals
  purgeAbsentOwners(present: number[]): Promise<number>;                                // both stores delete the owned rows of characters gone; on the host store it is a backstop (the host deletes on removal and revoke)
  backup(): Promise<BackupSession>; restore(): Promise<'done' | 'cancelled'>;
  stats(): Promise<{ fits: number; bytes: number | null; quotaBytes: number | null; lastBackup: string | null }>;
}
