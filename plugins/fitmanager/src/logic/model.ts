// Plugin-side entities plus the plugin's additions: designKey on the list row, Origin, CountMap.
import type { EngineFit } from '../engine/types.js';

export type Root = 'characters' | 'corporation' | 'alliance' | 'community' | 'local';
export type SourceKind = 'esi' | 'dataapi' | 'file' | 'paste' | 'local' | 'solver' | 'batch' | 'assistant';
export type SourceRef =                                            // a string form is used as a key: "esi/<characterId>/<fittingId>", ...
  | { kind: 'esi'; characterId: number; fittingId: number }
  | { kind: 'dataapi'; fitId: string }
  | { kind: 'file'; collectionId: string; block: number }
  | { kind: 'paste'; hash: string }
  | { kind: 'local'; id: string }
  | { kind: 'solver' | 'batch' | 'assistant'; runId: string };

export interface Provenance {
  source: SourceKind; ref: SourceRef;
  author?: string; sourceName?: string; sourceUrl?: string; license?: string;     // community: from the dataapi attribution object, never stripped
  attribution?: Array<{ name: string; url: string; license: string }>;
  fetchedAt?: string; importedAt?: string; doctrine?: string; role?: string;       // doctrine and role from // comments
}

/** A badge or chip on a row (18.0). `text` is already the final string from strings.ts (at most 18 characters, chips 24). */
export type BadgeKind = 'draft' | 'doesNotFit' | 'cannotFly' | 'canFly' | 'baseChanged' | 'noLongerListed' | 'alsoIn' | 'imported' | 'notLive' | 'mutated' | 'source';
export interface Badge { kind: BadgeKind; text: string; tooltip?: string }

export interface LibraryRow {                                      // list row: small, always loaded for the tree and search
  id: string; root: Root; ownerKey: string;                       // ownerKey: "char:<id>", "coll:<id>", "src:<name>", "local"
  folderId: string | null; name: string; hullTypeId: number; hullName: string; hullClass: string;
  tags: string[];
  hash: string; hashVersion: number;                              // exact identity (engine hash); with the source ref the unique import key
  designKey: string;                                              // HashESI for text and community fits, the hash of the mapped fit for ESI rows: "Also in N", "N copies"
  kind: 'fit' | 'draft'; badges: Badge[];
  provenance: Provenance; createdAt: string; updatedAt: string;
}

export interface FitBody {                                         // loaded lazily: when opened, compared or exported
  id: string; name: string; description: string;
  fit: EngineFit;                                                  // positions kept when the source had them; else index null ("compacted")
  unresolved: Array<{ line: string }>;                             // kept verbatim, never dropped
  comments: string[];
}

export interface Draft extends FitBody {
  derivedFrom: { ref: SourceRef; baseHash: string } | null;       // an 'esi' ref is never in the local row: it lives in the owned table `origins` (9.4)
  reason: 'edit' | 'solver' | 'batch' | 'assistant' | 'new';
  baseChanged: boolean;
}

export interface Collection {                                      // corporation and alliance imports; also named Local imports
  id: string; root: 'corporation' | 'alliance' | 'local'; label: string;   // the user's label; the file name is never known (files API)
  importedAt: string; lastReimport?: { added: number; removed: number; changed: number; unchanged: number };
  doctrines: string[];
}

export interface Folder { id: string; parentId: string | null; name: string }          // Local only, at most 4 levels
export interface EsiOverlay { key: string; tags: string[]; folderId: string | null }   // key: "esi/<characterId>/<hash>/<name>" (ids change on every in-game edit)

/** Owned table `origins` (9.4): the link from a local draft to the in-game fitting it came from. Names a character, so it is owned by it. */
export interface Origin { id: string; characterId: number; fittingId: number; baseHash: string }   // id: the draft's id

/**
 * Owned table `runs`: one batch Convert, owned by the character it ran for. It holds the ids and the request, never an outcome: `id` (the first job
 * id; stays when a Resume starts a new job), `jobId` (the engine's current job), `characterId`, `folderId` (the NULL-owner results folder, so the character's name can be joined at
 * display time), `refs` x `hulls` (the pairs; refs are library fit ids), `policy` (the request, so a Resume repeats it), `endedAt` (Unix ms, once seen) and `read`: the key
 * `[ref, hullTypeId]` of every pair the page has read, written before the page is acknowledged. No status, number or count of any pair is ever stored here (privacy).
 */
export interface Run {
  id: string; jobId: string; characterId: number; folderId: string; refs: string[]; hulls: number[];
  /** The request's rule (not an outcome). `gates` and `from` are present when a service call set them; a `from` of fallback is what the "rule came from the fallback" line reads. */
  policy: { baseline: 'flown' | 'designed'; allowT2toT1: boolean; allowRigChanges: boolean; gates?: Array<{ stat: 'dps' | 'ehp'; atLeast: number }>; from?: 'request' | 'fallback' };
  endedAt?: number; read: Array<[string, number]>;
  /** The user is done with this run (closed a cancelled, expired or finished run, cancelled it, or its source fits are gone): a page that comes back does not offer it again. A request-state flag like `policy`, not an outcome. */
  closed?: true;
}

/** Row counts for the tree, without loading rows. Keys of the maps are ownerKey, collection id, doctrine name, folder id. */
export interface CountMap {
  root: Record<Root, number>;
  owner: Record<string, number>;
  collection: Record<string, number>;
  doctrine: Record<string, number>;
  folder: Record<string, number>;
}

/** Search: free words plus the filters; `fits` is parsed and ignored for now. */
export interface ParsedQuery { words: string[]; ship?: string; tag?: string; source?: string; owner?: string; fits?: string }
export interface SearchHit { id: string; score: number; row: LibraryRow }

/** designKey, from what one `hash` call answers: HashESI (the answer's designKey) for text and community fits, the hash of the mapped fit for ESI rows. */
export function designKeyFrom(row: { provenance: Pick<Provenance, 'source'> }, h: { hash: string; designKey: string }): string {
  return row.provenance.source === 'esi' ? h.hash : h.designKey;
}
/** The one rule for importer, IndexedDB store and host store: a Local row the player moved into a folder (a non-empty folder id) leaves its collection
 *  on a re-import or a removeCollection instead of being deleted. A Local row whose folderId is '' or missing (an old record) is in no folder. */
export function movedOutOfCollection(r: { root: string; folderId?: string | null }): boolean {
  return r.root === 'local' && typeof r.folderId === 'string' && r.folderId !== '';
}
/** A Local collection fit the player moved into a folder, cut loose from its collection when the collection is removed: the folder, body, tags, source and attribution stay; the link (ref, owner key) goes. */
export function detachedFromCollection(row: LibraryRow): LibraryRow {
  return { ...row, ownerKey: 'local', provenance: { ...row.provenance, ref: { kind: 'local', id: row.id } } };
}
/** designKeyFrom after one engine call. */
export async function designKey(
  row: { provenance: Pick<Provenance, 'source'> },
  fit: EngineFit,
  engine: { hash(fit: EngineFit): Promise<{ hash: string; designKey: string }> },
): Promise<string> {
  return designKeyFrom(row, await engine.hash(fit));
}
