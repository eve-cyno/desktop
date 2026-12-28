// The host store backend of the LibraryStore seam: the library in the plugin's own SQLite database through the host's `db`
// namespace (plugin API 1.12.0: migrate, query, write, usage; 1.13.0: backup, restore). It is the only store of a release build; the stand-in (idb.ts) is development only.
// The host owns everything about the file: quota, damage, owner deletes. This file builds none of that.
//   - Owner rule: the owner column of fits, bodies, fits_fts, esi_overlay, origins, proposals, runs, meta and fits_pending holds the character id of
//     in-game data and NULL for the rest. A derived row (body, index row) is written in the same `write` as its list row with the same owner.
//   - Owner deletes: the host deletes by owner when a character goes (API 1.13.0: removal, a narrowed selection, a Characters revoke, the start sweep, a
//     restore), with the plugin stopped or its calls held. `purgeAbsentOwners` still deletes every owned row of the characters that are not present, as a backstop: it
//     finds nothing once the host's delete ran. NULL-owner rows are never touched.
//   - Writes are one `write` call (one transaction) per chunk of a bulk put. A chunk keeps within the call caps: at most 1.5 MiB of counted params (the host refuses a
//     call over 2 MiB, `too_large`), 400 entries and far below 10 000 statements. A refreshed in-game list is staged in `fits_pending` over several writes and
//     swapped in by one small final write, so a failure leaves the old list whole and never shows a half list.
//   - Reads page with `keyset` (a result page is at most 1 MiB), so a big `rows` or an index scan loops.
//   - Errors: too_large with the host's quota text ("the database is full") -> StoreError `full` (the library-full notice); any other too_large stays too_large (a big value is not a
//     full database); unavailable, timeout, not_permitted, internal -> `unavailable` (the store-closed notice); rate_limited (the plugin's 100 calls a second, 32 waiting calls) is
//     retried with a short bounded backoff and, if it lasts, surfaces as `unavailable` without a new migrate; anything else (a refused statement is a bug) stays
//     the engine's error. After an `unavailable` the schema is checked again on the next call, because a damaged file is
//     replaced by an empty one and the library then starts from the beginning.
//   - backup() and restore() are db.backup / db.restore (API 1.13.0): host dialogs, main page, one user gesture, no path. Backup is one session of one file (`kind 'one'`);
//     `next()` is the click, so it calls the host at once (no schema check or other call in between: the gesture must still be fresh) and answers 'done', or 'cancelled' when
//     the user closed the dialog. Restore answers 'done' or 'cancelled'; the host asked "Replace the database with this backup?" itself, checked the file and dropped the rows
//     of owners the plugin may not see. The file may be another schema version and calls in flight fail, so the next call checks the schema again (migrate) first. Errors map as
//     above (unavailable, not_permitted, timeout -> `unavailable`); a refused file or a backup over the quota (`unavailable`, `too_large`) changed nothing.
import type { DbNamespace, DbParams, DbStatement, DbValue } from '@eve-cyno/plugin-api';
import { detachedFromCollection, type Collection, type CountMap, type Draft, type EsiOverlay, type FitBody, type Folder, type LibraryRow, type Origin, type ParsedQuery, type Root, type Run, type SearchHit, type SourceRef } from '../logic/model.js';
import { sanitizeSet, type ImplantSet } from '../logic/implantsets.js';
import { ownerOf as proposalOwner, tiedToAbsent, type Proposal } from '../logic/proposals.js';
import { DRAFTS_ID, UNFILED_ID } from '../logic/tree.js';
import { pack, paramBytes } from './callbytes.js';
import { indexRecord, queryTokens, score, tokenize } from './localindex.js';
import { MIGRATIONS, OWNED_TABLES, type Migration } from './schema.js';
import type { BackupSession, Crud, LibraryStore, Owner, StoreError } from './types.js';

export interface HostDeps {
  db: DbNamespace;
  /** the migrations to apply, in order (tests add a later one); default: the shipped list */
  migrations?: readonly Migration[];
  /** waits before a retry of a rate-limited call (default: a timer) */
  sleep?: (ms: number) => Promise<void>;
  /** Called before every read (`db.query`): resolves when the host's all-methods bucket (logic/budget.ts) still has room, so a burst of reads at the start cannot starve a click. Absent: no wait. */
  pace?: () => Promise<void>;
}

type Entry = { row: LibraryRow; body: FitBody | Draft; owner: Owner; names?: string[] };
const ROOTS: Root[] = ['characters', 'corporation', 'alliance', 'community', 'local'];
const MAX_PAGE = 100_000;                         // db.query: at most 100 000 rows per call
const PUT_ENTRIES = 400;                          // entries per write: 6 statements each, far below the 10 000-statement cap (the bytes bind first for real fits)
const REMOVE_IDS = 1000;
const DETACH_ROWS = 200;                          // detach, removeCollection: rows cut loose per write (each carries its row JSON)
/** Folder only: a Local collection fit moved into a folder is counted in that folder, not in its collection, and outlives it. */
const MOVED = "root = 'local' AND COALESCE(folder_id, '') <> ''";   // as movedOutOfCollection (logic/model.ts): an empty folder id is no folder
const MOVED_OUT = ` AND NOT (${MOVED})`;
const KEYS_PER_QUERY = 500;
const REVIVE_CODES = new Set(['unavailable', 'timeout', 'not_permitted', 'internal']);
const BACKOFF_MS = [20, 50, 120, 250, 500];       // a rate_limited call waits and tries again this many times (the bucket gives a token back every 10 ms)
const sleepFor = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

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

/** Only in-game fits are owned (by their character); an in-game ref never sits in a stored draft */
function check(e: Entry): void {
  const ref = e.row.provenance.ref;
  if (ref.kind === 'esi') {
    if (e.owner === null) throw new Error('an in-game fit needs its character as owner (spec 9.4)');
    if (e.owner !== ref.characterId) throw new Error('owner differs from the character of the in-game fit');
  } else if (e.owner !== null) throw new Error('only in-game fits are owned (spec 9.4)');
  if ((e.body as Draft).derivedFrom?.ref.kind === 'esi') throw new Error('an in-game ref never sits in a stored draft (spec 9.1)');
}

const chunks = <T,>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));
const json = (v: unknown): string => JSON.stringify(v);
const parse = <T,>(v: DbValue | undefined): T => JSON.parse(v as string) as T;
const cmpHits = (a: SearchHit & { n: string }, b: SearchHit & { n: string }): number => b.score - a.score || a.n.localeCompare(b.n) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** NOT EXISTS: another row already holds this (hash, source ref). An entry that would clash is linked to it and changes nothing. */
const CLASH = 'NOT EXISTS (SELECT 1 FROM fits o WHERE o.hash = :hash AND o.ref_key = :ref AND o.id <> :id)';
const SAME = 'EXISTS (SELECT 1 FROM fits n WHERE n.id = :id AND n.hash = :hash AND n.ref_key = :ref)';

/** The columns of a list row, its body and its index text: what both the direct insert and the staging insert store. */
function columns(e: Entry, owner: Owner) {
  const { row, body } = e;
  const idx = indexRecord(row, body, owner, e.names ?? []);
  return {
    id: row.id, owner, hash: row.hash, ref: refKey(row.provenance.ref), design: row.designKey, root: row.root, ownerKey: row.ownerKey, folder: row.folderId,
    collection: row.provenance.ref.kind === 'file' ? row.provenance.ref.collectionId : null, kind: row.kind, name: row.name, sortName: row.name.toLowerCase(),
    doctrine: row.provenance.doctrine ?? null, data: json(row), body: json(body), names: json(idx.names), text: idx.tokens.join(' '),
  };
}

/** The six statements that store one entry in place of any row with its id (owner changes by delete and insert: the guard refuses an UPDATE of the owner column). */
function entryStatements(e: Entry, owner: Owner): DbStatement[] {
  const c = columns(e, owner);
  const p = { id: c.id, hash: c.hash, ref: c.ref };
  return [
    { sql: `DELETE FROM fits_fts WHERE rowid IN (SELECT rid FROM fits WHERE id = :id) AND ${CLASH}`, params: p },
    { sql: `DELETE FROM bodies WHERE id = :id AND ${CLASH}`, params: p },
    { sql: `DELETE FROM fits WHERE id = :id AND ${CLASH}`, params: p },
    {
      sql: `INSERT INTO fits (id, owner, hash, ref_key, design_key, root, owner_key, folder_id, collection_id, kind, name, sort_name, doctrine, data)
        VALUES (:id, :owner, :hash, :ref, :design, :root, :ownerKey, :folder, :collection, :kind, :name, :sortName, :doctrine, :data) ON CONFLICT DO NOTHING`,
      params: { ...p, owner, design: c.design, root: c.root, ownerKey: c.ownerKey, folder: c.folder, collection: c.collection, kind: c.kind, name: c.name, sortName: c.sortName, doctrine: c.doctrine, data: c.data },
    },
    { sql: `INSERT INTO bodies (id, owner, data) SELECT :id, :owner, :body WHERE ${SAME}`, params: { ...p, owner, body: c.body } },
    {
      sql: `INSERT INTO fits_fts (rowid, id, owner, names, text) SELECT n.rid, :id, CAST(:owner AS INTEGER), :names, :text FROM fits n WHERE n.id = :id AND n.hash = :hash AND n.ref_key = :ref`,
      params: { ...p, owner, names: c.names, text: c.text },
    },
  ];
}

/** One staging row of a refreshed list (see the swap in `replaceCharacterList`). */
function stagingStatement(e: Entry, owner: number): DbStatement {
  const c = columns(e, owner);
  return {
    sql: `INSERT INTO fits_pending (owner, id, hash, ref_key, design_key, root, owner_key, folder_id, collection_id, kind, name, sort_name, doctrine, data, body, names, text)
      VALUES (:owner, :id, :hash, :ref, :design, :root, :ownerKey, :folder, :collection, :kind, :name, :sortName, :doctrine, :data, :body, :names, :text)`,
    params: c,
  };
}

const PENDING_COLS = 'id, owner, hash, ref_key, design_key, root, owner_key, folder_id, collection_id, kind, name, sort_name, doctrine, data';
/** The final write of a refresh: the old list goes, the staged one takes its place, the as-of time moves on. One transaction, a few statements, a few hundred bytes. */
function swapStatements(characterId: number, asOf: string, cleanFirst: boolean): DbStatement[] {
  const o = { o: characterId };
  const same = 'f.id = p.id AND f.hash = p.hash AND f.ref_key = p.ref_key';
  // An empty list stages nothing, so the stale staging rows of an earlier failed refresh must go before the copy (a non-empty list cleans in its first staging write).
  const clean: DbStatement[] = cleanFirst ? [{ sql: 'DELETE FROM fits_pending WHERE owner = :o', params: o }] : [];
  return [
    ...clean,
    { sql: 'DELETE FROM fits_fts WHERE rowid IN (SELECT rid FROM fits WHERE owner = :o)', params: o },
    { sql: 'DELETE FROM bodies WHERE owner = :o', params: o },
    { sql: 'DELETE FROM fits WHERE owner = :o', params: o },
    { sql: `INSERT INTO fits (${PENDING_COLS}) SELECT ${PENDING_COLS} FROM fits_pending WHERE owner = :o ORDER BY n ON CONFLICT DO NOTHING`, params: o },
    { sql: `INSERT INTO bodies (id, owner, data) SELECT p.id, p.owner, p.body FROM fits_pending p JOIN fits f ON ${same} WHERE p.owner = :o ON CONFLICT DO NOTHING`, params: o },
    { sql: `INSERT INTO fits_fts (rowid, id, owner, names, text) SELECT f.rid, p.id, CAST(p.owner AS INTEGER), p.names, p.text FROM fits_pending p JOIN fits f ON ${same} WHERE p.owner = :o ORDER BY p.n`, params: o },
    { sql: 'DELETE FROM fits_pending WHERE owner = :o', params: o },
    { sql: 'INSERT OR REPLACE INTO meta (key, owner, value) VALUES (:k, :o, :v)', params: { k: `esi_asof/${characterId}`, o: characterId, v: asOf } },
  ];
}

export function createHostStore(deps: HostDeps): LibraryStore {
  const sleep = deps.sleep ?? sleepFor;
  /** A rate_limited call never ran: try it again after a short, growing wait; bounded, then the error goes on. */
  const again = async <T,>(fn: () => Promise<T>): Promise<T> => {
    for (let i = 0; ; i++) {
      try { return await fn(); } catch (e) {
        if ((e as { code?: string } | null)?.code !== 'rate_limited' || i >= BACKOFF_MS.length) throw e;
        await sleep(BACKOFF_MS[i]!);
      }
    }
  };
  const db: DbNamespace = {
    migrate: (p) => again(() => deps.db.migrate(p)), query: async (p) => { await deps.pace?.(); return again(() => deps.db.query(p)); },
    write: (p) => again(() => deps.db.write(p)), usage: () => again(() => deps.db.usage()),
    backup: () => again(() => deps.db.backup()), restore: () => again(() => deps.db.restore()),
  };
  const migrations = deps.migrations ?? MIGRATIONS;
  let ready: Promise<void> | null = null;
  let lastBackup: string | null = null;                       // this session only: the host keeps no backup time for the plugin

  async function migrateAll(): Promise<void> {
    for (const m of migrations) await db.migrate({ version: m.version, statements: m.statements, owned: m.owned });
  }
  const unavailable = (): Error => Object.assign(new Error('the library database is not available'), { code: 'unavailable' } satisfies StoreError);

  /** Maps an engine error to the store's two codes, or lets it through. */
  async function mapError(e: unknown): Promise<unknown> {
    const x = e as { code?: string; message?: string } | null;
    if (!x || typeof x.code !== 'string') return e;
    if (x.code === 'too_large') {                                // the host's quota text says full; any other too_large (a value over 1 MiB, memory) is not a full database
      if (!/database is full/.test(x.message ?? '')) return e;
      let used: number | undefined; let quota: number | undefined;
      try { const u = await db.usage(); used = u.bytes; quota = u.quotaBytes; } catch { /* the figures are optional */ }
      return Object.assign(new Error('the library database is full'), { code: 'full', ...(used === undefined ? {} : { used, quota }) } satisfies StoreError);
    }
    if (x.code === 'rate_limited') return unavailable();         // the limit outlasted the retries; the schema is fine, so no new migrate
    if (REVIVE_CODES.has(x.code)) { ready = null; return unavailable(); }
    return e;
  }
  /** Every call goes through here: the schema is in place, errors are mapped. */
  async function call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      if (!ready) ready = migrateAll().catch((e) => { ready = null; throw e; });
      await ready;
      return await fn();
    } catch (e) { throw await mapError(e); }
  }

  const write = async (statements: DbStatement[]): Promise<number[]> => (await db.write({ statements })).changes;
  const get = async (sql: string, params?: DbParams): Promise<DbValue[][]> => (await db.query({ sql, ...(params ? { params } : {}) })).rows;

  /** Reads up to `want` rows in keyset order, continuing past the 1 MiB page cap. `cursor` is null when nothing is left. */
  async function readPage(sql: string, params: DbParams | undefined, keyset: string[], want: number, from?: string): Promise<{ rows: DbValue[][]; cursor: string | null }> {
    const rows: DbValue[][] = []; let cursor: string | null = from ?? null; let more = false;
    while (rows.length < want) {
      const r = await db.query({ sql, ...(params ? { params } : {}), keyset, limit: Math.min(MAX_PAGE, want - rows.length), ...(cursor ? { cursor } : {}) });
      rows.push(...r.rows); cursor = r.cursor; more = r.more;
      if (!r.more || r.rows.length === 0) break;
    }
    return { rows, cursor: more ? cursor : null };
  }
  const every = async (sql: string, params: DbParams | undefined, keyset: string[]): Promise<DbValue[][]> => (await readPage(sql, params, keyset, Number.POSITIVE_INFINITY)).rows;

  /** Cuts the found rows ([id, data]) loose from their collection (detachedFromCollection), DETACH_ROWS per write; `guard` (with `params`) is checked again on each row. Returns the rows changed. */
  async function cutLoose(found: DbValue[][], guard: string, params: Record<string, DbValue>): Promise<number> {
    let n = 0;
    for (const part of chunks(found, DETACH_ROWS)) {
      const changes = await write(part.map(([id, data]) => {
        const row = detachedFromCollection(parse<LibraryRow>(data));
        return { sql: `UPDATE fits SET ref_key = :ref, owner_key = :ownerKey, collection_id = NULL, data = :data WHERE id = :id AND ${guard}`,
          params: { ...params, id: id as string, ref: refKey(row.provenance.ref), ownerKey: row.ownerKey, data: json(row) } };
      }));
      for (const c of changes) n += c;
    }
    return n;
  }

  function filter(q: Parameters<LibraryStore['rows']>[0]): { where: string; params: Record<string, DbValue> } {
    const w: string[] = []; const params: Record<string, DbValue> = {};
    if (q.root !== undefined) { w.push('root = :root'); params.root = q.root; }
    if (q.ownerKey !== undefined) { w.push('owner_key = :ownerKey'); params.ownerKey = q.ownerKey; }
    if (q.collectionId !== undefined) { w.push('collection_id = :collection'); params.collection = q.collectionId; }
    if (q.designKey !== undefined) { w.push('design_key = :design'); params.design = q.designKey; }
    if (q.folderId === DRAFTS_ID) w.push(`kind = 'draft' AND folder_id IS NULL`);   // a draft in a real folder (a batch results folder) is listed there only
    else if (q.folderId === UNFILED_ID) w.push(`root = 'local' AND kind = 'fit' AND folder_id IS NULL AND collection_id IS NULL`);   // a Local collection fit is listed by its collection
    else if (q.folderId === null) w.push('folder_id IS NULL');
    else if (q.folderId !== undefined) { w.push('folder_id = :folder'); params.folder = q.folderId; }
    return { where: w.length ? ` WHERE ${w.join(' AND ')}` : '', params };
  }

  type Staged = { statements: DbStatement[]; bytes: number };
  const staged = (statements: DbStatement[]): Staged => ({ statements, bytes: paramBytes(statements) });
  /** Writes groups of statements, each group one transaction, each under the call cap by counted bytes. */
  async function writeGroups(items: Staged[], maxItems: number): Promise<number[][]> {
    const out: number[][] = [];
    for (const g of pack(items, (x) => x.bytes, maxItems)) out.push(await write(g.flatMap((x) => x.statements)));
    return out;
  }

  function crud<T extends object, K>(table: string, idCol: 'id' | 'key', idOf: (v: T) => string, ownerOf: (v: T, o: K) => number | null): Crud<T, K> {
    return {
      list: () => call(async () => (await every(`SELECT ${idCol} AS k, data FROM ${table}`, undefined, ['k'])).map((r) => parse<T>(r[1]))),
      get: (id) => call(async () => { const r = await get(`SELECT data FROM ${table} WHERE ${idCol} = ?`, [id]); return r[0] ? parse<T>(r[0][0]) : null; }),
      put: async (v, o) => {
        const owner = ownerOf(v, o);
        await call(() => write([table === 'collections' || table === 'folders' || table === 'implant_sets'
          ? { sql: `INSERT OR REPLACE INTO ${table} (id, data) VALUES (:id, :data)`, params: { id: idOf(v), data: json(v) } }
          : { sql: `INSERT OR REPLACE INTO ${table} (${idCol}, owner, data) VALUES (:id, :owner, :data)`, params: { id: idOf(v), owner, data: json(v) } }]));
      },
      remove: (id) => call(async () => { await write([{ sql: `DELETE FROM ${table} WHERE ${idCol} = :id`, params: { id } }]); }),
    };
  }
  const local = <T extends { id: string }>(table: string): Crud<T, null> => crud<T, null>(table, 'id', (v) => v.id, () => null);
  const overlays = crud<EsiOverlay, number>('esi_overlay', 'key', (v) => v.key, (v, o) => {
    if (!v.key.startsWith(`esi/${o}/`)) throw new Error('overlay owner must be the character of its key');
    return o;
  });
  const origins = crud<Origin, number>('origins', 'id', (v) => v.id, (v, o) => { if (o !== v.characterId) throw new Error('origin owner must be its character'); return o; });
  const proposals = crud<Proposal, Owner>('proposals', 'id', (v) => v.id, (v, o) => { if (o !== proposalOwner(v)) throw new Error('proposal owner must be its character (R24)'); return o; });
  const runs = crud<Run, number>('runs', 'id', (v) => v.id, (_v, o) => { if (typeof o !== 'number') throw new Error('a run belongs to a character'); return o; });

  const matchOf = (q: ParsedQuery): string => queryTokens(q).map((w) => `"${w}"*`).join(' ');

  const store: LibraryStore = {
    backend: 'host',
    async open() {
      ready = null;
      try { await call(async () => undefined); } catch { throw unavailable(); }
    },

    async rows(q) {
      const { where, params } = filter(q);
      return call(async () => {
        const total = Number((await get(`SELECT count(*) FROM fits${where}`, params))[0]![0]);
        const page = await readPage(`SELECT sort_name AS sortname, id, data FROM fits${where}`, params, ['sortname', 'id'], q.limit, q.cursor);
        return { rows: page.rows.map((r) => parse<LibraryRow>(r[2])), ...(page.cursor ? { cursor: page.cursor } : {}), total };
      });
    },

    rowsByIds: (ids) => call(async () => {
      const out: LibraryRow[] = [];
      for (const part of chunks([...new Set(ids)], KEYS_PER_QUERY)) {
        const rows = await every(`SELECT id AS k, data FROM fits WHERE id IN (${part.map(() => '?').join(',')})`, part, ['k']);
        for (const r of rows) out.push(parse<LibraryRow>(r[1]));
      }
      return out;
    }),

    counts: () => call(async () => {
      const c: CountMap = { root: Object.fromEntries(ROOTS.map((r) => [r, 0])) as Record<Root, number>, owner: {}, collection: {}, doctrine: {}, folder: {} };
      // the tree reads the virtual keys: drafts and unfiled fits of Local, and the real folder ids of the other roots
      const folder = `CASE WHEN root = 'local' AND kind = 'draft' THEN coalesce(folder_id, '${DRAFTS_ID}') WHEN root = 'local' AND collection_id IS NULL THEN coalesce(folder_id, '${UNFILED_ID}') ELSE folder_id END`;
      const grouped = (t: string, col: string, src: string, where: string): string => `SELECT '${t}' AS t, ${col} AS k, count(*) AS n FROM ${src}${where} GROUP BY ${col}`;
      // one statement, one host call (a startup used to spend five on the same table)
      const sql = [
        grouped('root', 'root', 'fits', ''),
        ...(['owner_key', 'collection_id', 'doctrine'] as const).map((col) => grouped(col, col, 'fits', ` WHERE ${col} IS NOT NULL${col === 'collection_id' ? MOVED_OUT : ''}`)),
        grouped('folder', 'k', `(SELECT ${folder} AS k FROM fits)`, ' WHERE k IS NOT NULL'),   // a draft in a real folder (a batch results folder) counts there only, as rows() lists it
      ].join(' UNION ALL ');
      const into = { root: c.root as Record<string, number>, owner_key: c.owner, collection_id: c.collection, doctrine: c.doctrine, folder: c.folder } as Record<string, Record<string, number>>;
      for (const r of await every(sql, undefined, ['t', 'k'])) { const dst = into[r[0] as string]; if (dst) dst[r[1] as string] = Number(r[2]); }
      return c;
    }),

    body: (id) => call(async () => { const r = await get('SELECT data FROM bodies WHERE id = ?', [id]); return r[0] ? parse<FitBody | Draft>(r[0][0]) : null; }),

    async put(entries) {
      entries.forEach(check);
      return call(async () => {
        let added = 0; let linked = 0;
        const items = entries.map((e) => staged(entryStatements(e, e.owner)));
        for (const changes of await writeGroups(items, PUT_ENTRIES)) {
          for (let i = 0; i < changes.length; i += 6) { (changes[i + 2] === 0 && changes[i + 3] === 1 ? added++ : linked++); }
        }
        return { added, linked };
      });
    },

    async replaceCharacterList(characterId, entries, asOf) {
      const list: Entry[] = entries.map((e) => ({ ...e, owner: characterId }));
      list.forEach(check);
      await call(async () => {
        // 1. stale staging rows of an earlier failed refresh go; 2. the new rows wait in fits_pending (invisible to every read), several writes under the cap;
        // 3. one small write swaps them in place of the old list and sets the as-of time. A failure before step 3 leaves the old list as it was.
        const rows = list.map((e) => staged([stagingStatement(e, characterId)]));
        const clean = staged([{ sql: 'DELETE FROM fits_pending WHERE owner = :o', params: { o: characterId } }]);
        if (rows.length > 0) rows[0] = { statements: [...clean.statements, ...rows[0]!.statements], bytes: clean.bytes + rows[0]!.bytes };
        await writeGroups(rows, PUT_ENTRIES);
        await write(swapStatements(characterId, asOf, rows.length === 0));
      });
    },

    asOf: (characterId) => call(async () => { const r = await get('SELECT value FROM meta WHERE key = ?', [`esi_asof/${characterId}`]); return r[0] ? (r[0][0] as string) : null; }),

    designCounts: (keys) => call(async () => {
      const m = new Map<string, number>(keys.map((k) => [k, 0]));
      for (const part of chunks([...new Set(keys)], KEYS_PER_QUERY)) {
        const rows = await every(`SELECT design_key AS k, count(*) AS n FROM fits WHERE design_key IN (${part.map(() => '?').join(',')}) GROUP BY design_key`, part, ['k']);
        for (const r of rows) m.set(r[0] as string, Number(r[1]));
      }
      return m;
    }),

    // Idempotent: a delete of an id that is gone changes nothing, so a retry after a failed call finishes the job. Index row, body and origin go before the list row.
    remove: (ids) => call(async () => {
      await writeGroups(ids.map((id) => staged([
        { sql: 'DELETE FROM fits_fts WHERE rowid IN (SELECT rid FROM fits WHERE id = :id)', params: { id } },
        { sql: 'DELETE FROM bodies WHERE id = :id', params: { id } },
        { sql: 'DELETE FROM origins WHERE id = :id', params: { id } },
        { sql: 'DELETE FROM fits WHERE id = :id', params: { id } },
      ])), REMOVE_IDS);
    }),

    // only a Local collection fit the player moved into a folder is cut loose; any other id is left as it is.
    detach: (ids) => call(async () => {
      let n = 0;
      for (const part of chunks([...new Set(ids)], KEYS_PER_QUERY)) {
        const found = await every(`SELECT id AS k, data FROM fits WHERE id IN (${part.map(() => '?').join(',')}) AND collection_id IS NOT NULL AND ${MOVED}`, part, ['k']);
        n += await cutLoose(found, `collection_id IS NOT NULL AND ${MOVED}`, {});
      }
      return n;
    }),

    // a Local fit the player moved into a folder stays there, cut loose from the collection (same rid, so its index row and body stay); only the rest is deleted and counted.
    removeCollection: (collectionId) => call(async () => {
      const p = { c: collectionId };
      const moved = `collection_id = :c AND ${MOVED}`;
      await cutLoose(await every(`SELECT id AS k, data FROM fits WHERE ${moved}`, p, ['k']), moved, p);
      const left = `collection_id = :c AND NOT (${MOVED})`;
      const changes = await write([
        { sql: `DELETE FROM fits_fts WHERE rowid IN (SELECT rid FROM fits WHERE ${left})`, params: p },
        { sql: `DELETE FROM origins WHERE id IN (SELECT id FROM fits WHERE ${left})`, params: p },
        { sql: `DELETE FROM bodies WHERE id IN (SELECT id FROM fits WHERE ${left})`, params: p },
        { sql: `DELETE FROM fits WHERE ${left}`, params: p },
      ]);
      return changes[3]!;
    }),

    index: {
      query: (q, limit) => call(async () => {
        const words = matchOf(q);
        const sql = words
          ? `SELECT fits_fts.rowid AS k, f.id AS id, f.data AS data, fits_fts.text AS text FROM fits_fts JOIN fits f ON f.rid = fits_fts.rowid WHERE fits_fts MATCH :m`
          : `SELECT rid AS k, id, data, '' AS text FROM fits`;
        const params = words ? { m: `text : (${words})` } : undefined;
        let best: Array<SearchHit & { n: string }> = []; let cursor: string | null = null;
        for (;;) {                                           // a page at a time: only the best `limit` hits are kept
          const page: { rows: DbValue[][]; cursor: string | null } = await readPage(sql, params, ['k'], 5000, cursor ?? undefined);
          for (const r of page.rows) {
            const row = parse<LibraryRow>(r[2]);
            const rec = { ...indexRecord(row, { unresolved: [] }, null), tokens: tokenize(r[3] as string) };
            const s = score(q, rec);
            if (s > 0) best.push({ id: r[1] as string, score: s, row, n: rec.name });
          }
          best = best.sort(cmpHits).slice(0, limit);
          if (!page.cursor) break;
          cursor = page.cursor;
        }
        return best.map(({ n: _n, ...hit }) => hit);
      }),

      async rebuild(onProgress) {
        await call(async () => {
          const total = Number((await get('SELECT count(*) FROM fits'))[0]![0]);
          if (total === 0) { onProgress?.(0, 0); return; }
          let done = 0; let cursor: string | null = null;
          for (;;) {
            const page: { rows: DbValue[][]; cursor: string | null } = await readPage(
              `SELECT f.rid AS k, f.id AS id, f.owner AS owner, f.data AS data, b.data AS body, (SELECT x.names FROM fits_fts x WHERE x.rowid = f.rid) AS names FROM fits f JOIN bodies b ON b.id = f.id`,
              undefined, ['k'], 200, cursor ?? undefined);
            const statements = page.rows.flatMap((r): DbStatement[] => {
              const idx = indexRecord(parse<LibraryRow>(r[3]), parse<FitBody>(r[4]), r[2] as number | null, r[5] === null ? [] : parse<string[]>(r[5]));
              return [
                { sql: 'DELETE FROM fits_fts WHERE rowid = :rid', params: { rid: r[0] as number } },
                { sql: 'INSERT INTO fits_fts (rowid, id, owner, names, text) VALUES (:rid, :id, CAST(:owner AS INTEGER), :names, :text)', params: { rid: r[0] as number, id: r[1] as string, owner: r[2], names: json(idx.names), text: idx.tokens.join(' ') } },
              ];
            });
            for (const g of pack(chunks(statements, 2), (x) => paramBytes(x), Number.POSITIVE_INFINITY)) await write(g.flat());
            done += page.rows.length; onProgress?.(done, total);
            if (!page.cursor) break;
            cursor = page.cursor;
          }
        });
      },
    },

    collections: local<Collection>('collections'),
    folders: local<Folder>('folders'),
    implantSets: ((raw) => ({ ...raw, put: async (v: ImplantSet, o: null) => {
      const row = sanitizeSet(v);                                // only the known fields are ever stored; a value that is not a set is refused
      if (!row) throw new Error('not an implant set');
      await raw.put(row, o);
    } }))(local<ImplantSet>('implant_sets')),
    overlays, origins, proposals, runs,

    // A backstop: the host deletes the owned rows of a removed or revoked character itself; this deletes those of every character that is not
    // present. One transaction over all owned tables; `owner IS NOT NULL` keeps the NULL-owner library out of reach. Finds nothing once the host's delete ran.
    async purgeAbsentOwners(present) {
      const params: Record<string, DbValue> = {};
      present.forEach((id, i) => { params[`p${i}`] = id; });
      const gone = present.length ? `owner IS NOT NULL AND owner NOT IN (${present.map((_, i) => `:p${i}`).join(', ')})` : 'owner IS NOT NULL';
      const tables = [...OWNED_TABLES].filter((t) => t !== 'fits_fts' && t !== 'fits');
      const statements: DbStatement[] = [
        { sql: `DELETE FROM fits_fts WHERE rowid IN (SELECT rid FROM fits WHERE ${gone})`, params },
        { sql: `DELETE FROM fits_fts WHERE ${gone}`, params },
        ...tables.map((t) => ({ sql: `DELETE FROM ${t} WHERE ${gone}`, params })),
        { sql: `DELETE FROM fits WHERE ${gone}`, params },
      ];
      return call(async () => {
        const n = (await write(statements)).reduce((a, b) => a + b, 0);
        // a proposal tied to several pilots has one owner column: the rows left tied to an absent pilot go too
        const tied = tiedToAbsent(await proposals.list(), present);
        for (const id of tied) await proposals.remove(id);
        return n + tied.length;
      });
    },

    async backup(): Promise<BackupSession> {
      const session: BackupSession = {
        kind: 'one', total: 1, done: 0,
        async next() {
          // no `call` here: the host dialog needs the click's user gesture, and a schema check first would be a wait that may outlast it
          let saved: boolean;
          try { saved = await db.backup(); } catch (e) { throw await mapError(e); }
          if (!saved) return 'cancelled';
          session.done = 1; lastBackup = new Date().toISOString();
          return 'done';
        },
      };
      return session;
    },
    async restore() {
      let replaced: boolean;
      try { replaced = await db.restore(); } catch (e) { throw await mapError(e); }
      if (replaced) ready = null;                                  // the file may be another schema version; calls in flight failed: check the schema again
      return replaced ? 'done' : 'cancelled';
    },

    stats: () => call(async () => {
      const fits = Number((await get('SELECT count(*) FROM fits'))[0]![0]);
      const u = await db.usage();
      return { fits, bytes: u.bytes, quotaBytes: u.quotaBytes, lastBackup };
    }),
  };
  return store;
}
