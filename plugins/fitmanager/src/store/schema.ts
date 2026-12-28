// The host store schema  as a list of migrations for `db.migrate` (plugin API 1.12.0). `migrate` runs the statements of a version in one
// transaction when the database is below that version and then sets it, so opening is idempotent and a later version is one more entry in MIGRATIONS.
// Owner rule: an owned table is STRICT, its `owner` column INTEGER and the first column of an index; NULL marks a plugin-local row.
// Tables: fits (list rows, unique import key), bodies, fits_fts (FTS5, text index with the owner), collections, folders (local, no owner column), esi_overlay,
// origins, proposals, runs (owned), meta (owned: it holds the as-of time of a character's list), fits_pending (owned, version 2: the staging of a refreshed list), implant_sets (local, version 3: the custom implant sets; no owner column). No triggers (the guard refuses them), no foreign keys (an owner
// delete runs no foreign-key action), no ATTACH, VACUUM or pragma. JSON columns hold the record the LibraryStore interface hands out.
import type { DbOwned, DbStatement } from '@eve-cyno/plugin-api';

export interface Migration { version: number; statements: Array<string | DbStatement>; owned: DbOwned[] }

/** The owned tables of version 1, in the order of `migrate`'s `owned` list. */
const OWNED_V1 = ['fits', 'bodies', 'fits_fts', 'esi_overlay', 'origins', 'proposals', 'runs', 'meta'] as const;
/** Every owned table as of the last version. */
export const OWNED_TABLES = [...OWNED_V1, 'fits_pending'] as const;

const V1: string[] = [
  // `rid` is the rowid the FTS5 table shares; `sort_name` is the lower-cased name the library sorts by.
  `CREATE TABLE fits (rid INTEGER PRIMARY KEY, id TEXT NOT NULL, owner INTEGER, hash TEXT NOT NULL, ref_key TEXT NOT NULL, design_key TEXT NOT NULL,
    root TEXT NOT NULL, owner_key TEXT NOT NULL, folder_id TEXT, collection_id TEXT, kind TEXT NOT NULL, name TEXT NOT NULL, sort_name TEXT NOT NULL, doctrine TEXT,
    data TEXT NOT NULL) STRICT`,
  'CREATE UNIQUE INDEX fits_id ON fits (id)',
  'CREATE UNIQUE INDEX fits_hash_ref ON fits (hash, ref_key)',
  'CREATE INDEX fits_owner ON fits (owner)',
  'CREATE INDEX fits_design ON fits (design_key)',
  'CREATE INDEX fits_root ON fits (root)',
  'CREATE INDEX fits_owner_key ON fits (owner_key)',
  'CREATE INDEX fits_collection ON fits (collection_id)',
  'CREATE INDEX fits_folder ON fits (folder_id)',
  'CREATE TABLE bodies (id TEXT PRIMARY KEY, owner INTEGER, data TEXT NOT NULL) STRICT',
  'CREATE INDEX bodies_owner ON bodies (owner)',
  // The index text is the tokens of the library's own tokenizer joined by spaces; `names` (JSON) keeps the resolved item names so a rebuild does not lose them.
  'CREATE VIRTUAL TABLE fits_fts USING fts5(id UNINDEXED, owner UNINDEXED, names UNINDEXED, text)',
  'CREATE TABLE collections (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT',
  'CREATE TABLE folders (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT',
  'CREATE TABLE esi_overlay (key TEXT PRIMARY KEY, owner INTEGER, data TEXT NOT NULL) STRICT',
  'CREATE INDEX esi_overlay_owner ON esi_overlay (owner)',
  'CREATE TABLE origins (id TEXT PRIMARY KEY, owner INTEGER, data TEXT NOT NULL) STRICT',
  'CREATE INDEX origins_owner ON origins (owner)',
  'CREATE TABLE proposals (id TEXT PRIMARY KEY, owner INTEGER, data TEXT NOT NULL) STRICT',
  'CREATE INDEX proposals_owner ON proposals (owner)',
  'CREATE TABLE runs (id TEXT PRIMARY KEY, owner INTEGER, data TEXT NOT NULL) STRICT',
  'CREATE INDEX runs_owner ON runs (owner)',
  'CREATE TABLE meta (key TEXT PRIMARY KEY, owner INTEGER, value TEXT NOT NULL) STRICT',
  'CREATE INDEX meta_owner ON meta (owner)',
];

// Version 2: the staging table of `replaceCharacterList`. A refreshed in-game list is larger than one call may carry, so its rows wait here in several writes,
// invisible to every read, and one small final write moves them into fits, bodies and fits_fts in place of the old list. It holds the columns of a list row,
// its body and its index text; it is empty between refreshes (a failed refresh leaves rows that the next one deletes first).
const V2: string[] = [
  `CREATE TABLE fits_pending (n INTEGER PRIMARY KEY, owner INTEGER, id TEXT NOT NULL, hash TEXT NOT NULL, ref_key TEXT NOT NULL, design_key TEXT NOT NULL,
    root TEXT NOT NULL, owner_key TEXT NOT NULL, folder_id TEXT, collection_id TEXT, kind TEXT NOT NULL, name TEXT NOT NULL, sort_name TEXT NOT NULL, doctrine TEXT,
    data TEXT NOT NULL, body TEXT NOT NULL, names TEXT NOT NULL, text TEXT NOT NULL) STRICT`,
  'CREATE INDEX fits_pending_owner ON fits_pending (owner)',
];

// Version 3: the custom implant sets. A local table like `folders`: no owner column, because a set holds type ids and its own name and
// is tied to no character or clone. `data` is the JSON row of src/logic/implantsets.ts. Not owned: the owned list of version 3 is the one of version 2.
const V3: string[] = [
  'CREATE TABLE implant_sets (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT',
];

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, statements: V1, owned: OWNED_V1.map((table) => ({ table, column: 'owner' })) },
  { version: 2, statements: V2, owned: OWNED_TABLES.map((table) => ({ table, column: 'owner' })) },
  { version: 3, statements: V3, owned: OWNED_TABLES.map((table) => ({ table, column: 'owner' })) },
];
export const SCHEMA_VERSION = MIGRATIONS.at(-1)!.version;
