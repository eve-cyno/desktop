// Owner references in the store: the rows behind the owner conditions of saved filters, the live filter of a tab and
// the scopes. A saved filter's `spec` and `ui_state` never hold a character id; the owners are `owner_ref` rows whose owner_char_id is the character,
// so the host's per-character delete and the removal guard (`owner.delete`) take them with it.
//
// `owner_ref` is shared: the sync report's index map keeps its `q20:c<n>` rows there (pages/q20-page.ts). Every read, replace and delete here names one ref of the
// filter or scope kinds and its `#k` refs (`ref = ? OR ref LIKE ? || '#%'`), or reads the `filter:saved:` or the `scope:saved:` kind as a whole; a base
// that is not of those kinds, or that holds a LIKE wildcard, is refused before any SQL, so nothing here can reach a `q20:` row.
import type { SqlValue } from '../ports.js';
import type { OwnerRefRow } from '../logic/ownerref.js';
import type { Statement } from './queries.js';
import type { Store } from './store.js';

/** The refs this module may touch: `filter:saved:<id>`, `filter:live:<view>`, `scope:saved:<id>`, `scope:tab:<view>`. No `_` or `%`: they are LIKE wildcards. */
const BASE_RE = /^(?:filter|scope):(?:saved:[1-9]\d{0,15}|live:[a-z]+|tab:[a-z]+)$/;
/** A base ref and its `#k` refs (k >= 1), as the SQL below matches them. */
const MATCH_SQL = '(ref = ?1 OR ref LIKE ?1 || \'#%\')';
const KEYSET = ['owner_char_id', 'ref', 'holder_kind', 'holder_id'];

export const liveFilterRef = (view: string): string => `filter:live:${view}`;
/** The `ui_state` key of a view's live filter (`filter:items`, `filter:orders`, ...). */
export const filterKey = (view: string): string => `filter:${view}`;
export const savedFilterRef = (id: number): string => `filter:saved:${id}`;

function checkBase(base: string): void {
  if (!BASE_RE.test(base)) throw new Error(`owner_ref: ${JSON.stringify(base)} is not a filter or scope ref`);
}
const ownsRef = (base: string, ref: string): boolean => ref === base || (ref.startsWith(`${base}#`) && /^[1-9]\d{0,3}$/.test(ref.slice(base.length + 1)));

function rowsOf(rows: SqlValue[][]): OwnerRefRow[] {
  return rows.map(([owner, ref, kind, holder]) => ({ ownerCharId: Number(owner), ref: String(ref), holderKind: kind === 'corp' ? 'corp' as const : 'char' as const, holderId: Number(holder) }));
}

/** The rows of `base` and its `#k` refs (holder kind 'char', or 'corp' for a corporation scope), ordered by ref then holder. */
export async function refsOf(store: Store, base: string): Promise<OwnerRefRow[]> {
  checkBase(base);
  const r = await store.all({
    name: 'ownerref.of', keyset: KEYSET, params: [base],
    sql: `SELECT owner_char_id, ref, holder_kind, holder_id FROM owner_ref WHERE ${MATCH_SQL} AND holder_kind IN ('char', 'corp')`,
  });
  return rowsOf(r.rows).sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : a.holderId - b.holderId));
}

/** Every row of the saved filters (`filter:saved:` kind), for the Load menu's lost counts. */
export async function savedFilterRefs(store: Store): Promise<OwnerRefRow[]> {
  const r = await store.all({
    name: 'ownerref.saved_filters', keyset: KEYSET, params: [],
    sql: "SELECT owner_char_id, ref, holder_kind, holder_id FROM owner_ref WHERE ref LIKE 'filter:saved:%' AND holder_kind = 'char'",
  });
  return rowsOf(r.rows);
}

/** Replaces the rows of `base` and its `#k` refs with `rows` (each of them under `base` or a `#k` of it). Statements for one write. */
export function putRefs(base: string, rows: readonly OwnerRefRow[]): Statement[] {
  checkBase(base);
  for (const r of rows) if (!ownsRef(base, r.ref)) throw new Error(`owner_ref: a row of ${JSON.stringify(r.ref)} is not under ${JSON.stringify(base)}`);
  return [
    { sql: `DELETE FROM owner_ref WHERE ${MATCH_SQL}`, params: [base] },
    ...rows.map((r): Statement => ({
      sql: 'INSERT OR IGNORE INTO owner_ref (owner_char_id, ref, holder_kind, holder_id) VALUES (?1, ?2, ?3, ?4)', params: [r.ownerCharId, r.ref, r.holderKind, r.holderId],
    })),
  ];
}

export interface SavedFilter { id: number; name: string; spec: string; updatedAt: number }

/** The saved filters of a view, the last saved first. */
export async function listSavedFilters(store: Store, view: string): Promise<SavedFilter[]> {
  const r = await store.all({
    name: 'saved_filter.list', keyset: ['id'], params: [view],
    sql: 'SELECT id, name, spec, updated_at FROM saved_filter WHERE view = ?1',
  });
  return r.rows.map(([id, name, spec, at]) => ({ id: Number(id), name: String(name), spec: String(spec), updatedAt: Number(at) }))
    .sort((a, b) => b.updatedAt - a.updatedAt || b.id - a.id);
}

/** The id a new saved filter gets. */
export async function nextSavedFilterId(store: Store): Promise<number> {
  const r = await store.all({ name: 'saved_filter.next_id', sql: 'SELECT coalesce(max(id), 0) + 1 FROM saved_filter', params: [] });
  return Number(r.rows[0]?.[0] ?? 1);
}

/** Saves (or saves over) the filter `id`: its row and its owner refs, in one write. `json` and `refs` come from serializeFilter under savedFilterRef(id). */
export function saveFilterStatements(view: string, id: number, name: string, json: string, refs: readonly OwnerRefRow[], at: number): Statement[] {
  return [
    {
      sql: 'INSERT INTO saved_filter (id, view, name, spec, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (id) DO UPDATE SET view = excluded.view, name = excluded.name, spec = excluded.spec, updated_at = excluded.updated_at',
      params: [id, view, name, json, at],
    },
    ...putRefs(savedFilterRef(id), refs),
  ];
}

/** Renames the filter `id`; `replacing`: the id of the filter that had the name, deleted first with its refs. */
export function renameFilterStatements(id: number, name: string, at: number, replacing?: number): Statement[] {
  return [
    ...(replacing !== undefined && replacing !== id ? deleteFilterStatements(replacing) : []),
    { sql: 'UPDATE saved_filter SET name = ?2, updated_at = ?3 WHERE id = ?1', params: [id, name, at] },
  ];
}

/** Deletes the filter `id` and its owner refs. */
export function deleteFilterStatements(id: number): Statement[] {
  return [{ sql: 'DELETE FROM saved_filter WHERE id = ?1', params: [id] }, ...putRefs(savedFilterRef(id), [])];
}

/** `ui_state` `filter:<view>` and the live filter's owner refs, in one write. */
export function liveFilterStatements(key: string, view: string, json: string, refs: readonly OwnerRefRow[]): Statement[] {
  return [
    { sql: 'INSERT INTO ui_state (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value', params: [key, json] },
    ...putRefs(liveFilterRef(view), refs),
  ];
}

// ---- scopes ------------------------------------------------------------------------------------------------
// A tab's scope is `ui_state` `scope:<view>` (`all`, `group:<host group id>`, `saved:<id>` or `custom`, never a character id); the members of a custom
// scope are `owner_ref` `scope:tab:<view>` rows, those of a saved scope `scope:saved:<id>` rows. How many members a scope had when written is
// `ui_state` `scope-n:tab:<view>` or `scope-n:saved:<id>` (a count, for "(n removed)" and the fallback name of a custom scope).

const UPSERT_UI = 'INSERT INTO ui_state (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value';
export const scopeTabRef = (view: string): string => `scope:tab:${view}`;
export const savedScopeRef = (id: number): string => `scope:saved:${id}`;
/** The `ui_state` key of a tab's scope. */
export const scopeKey = (view: string): string => `scope:${view}`;
/** The `ui_state` key of the member count of a scope ref. */
export const scopeCountKey = (ref: string): string => `scope-n:${ref.slice('scope:'.length)}`;

export interface SavedScope { id: number; name: string; updatedAt: number }

/** The saved scopes, the last saved first. */
export async function listSavedScopes(store: Store): Promise<SavedScope[]> {
  const r = await store.all({ name: 'saved_scope.list', keyset: ['id'], params: [], sql: 'SELECT id, name, updated_at FROM saved_scope' });
  return r.rows.map(([id, name, at]) => ({ id: Number(id), name: String(name), updatedAt: Number(at) })).sort((a, b) => b.updatedAt - a.updatedAt || b.id - a.id);
}

/** The id a new saved scope gets. */
export async function nextSavedScopeId(store: Store): Promise<number> {
  const r = await store.all({ name: 'saved_scope.next_id', sql: 'SELECT coalesce(max(id), 0) + 1 FROM saved_scope', params: [] });
  return Number(r.rows[0]?.[0] ?? 1);
}

/** Every row of the saved scopes (`scope:saved:` kind). */
export async function savedScopeRefs(store: Store): Promise<OwnerRefRow[]> {
  const r = await store.all({
    name: 'ownerref.saved_scopes', keyset: KEYSET, params: [],
    sql: "SELECT owner_char_id, ref, holder_kind, holder_id FROM owner_ref WHERE ref LIKE 'scope:saved:%' AND holder_kind = 'char'",
  });
  return rowsOf(r.rows).filter((x) => /^scope:saved:[1-9]\d{0,15}$/.test(x.ref));
}

/** The `ui_state` values of `keys` (missing keys left out). */
export async function uiValues(store: Store, keys: readonly string[]): Promise<Map<string, string>> {
  if (keys.length === 0) return new Map();
  const r = await store.all({
    name: 'ui_state.values', keyset: ['key'], params: [...keys],
    sql: `SELECT key, value FROM ui_state WHERE key IN (${keys.map((_, i) => `?${i + 1}`).join(', ')})`,
  });
  return new Map(r.rows.map(([k, v]) => [String(k), String(v)]));
}

const countStatement = (ref: string, n: number | null): Statement => (n === null
  ? { sql: 'DELETE FROM ui_state WHERE key = ?1', params: [scopeCountKey(ref)] }
  : { sql: UPSERT_UI, params: [scopeCountKey(ref), String(n)] });

/** Saves (or saves over) the scope `id`: its row, its member refs (under savedScopeRef(id)) and their count. Replace keeps the id of the scope that has the name. */
export function saveScopeStatements(id: number, name: string, refs: readonly OwnerRefRow[], at: number): Statement[] {
  const ref = savedScopeRef(id);
  return [
    { sql: 'INSERT INTO saved_scope (id, name, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT (id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at', params: [id, name, at] },
    ...putRefs(ref, refs),
    countStatement(ref, new Set(refs.map((r) => r.holderId)).size),
  ];
}

/** Deletes the scope `id`, its member refs and their count. */
export function deleteScopeStatements(id: number): Statement[] {
  const ref = savedScopeRef(id);
  return [{ sql: 'DELETE FROM saved_scope WHERE id = ?1', params: [id] }, ...putRefs(ref, []), countStatement(ref, null)];
}

/** A tab's scope: `ui_state` `scope:<view>` = `value`; for `custom` (or `corp`, whose one ref is the corporation) the member refs (under scopeTabRef(view)) and their count, otherwise none. */
export function tabScopeStatements(view: string, value: string, refs: readonly OwnerRefRow[]): Statement[] {
  const ref = scopeTabRef(view);
  const custom = value === 'custom';
  return [
    { sql: UPSERT_UI, params: [scopeKey(view), value] },
    ...putRefs(ref, custom || value === 'corp' ? refs : []),
    countStatement(ref, custom ? new Set(refs.map((r) => r.holderId)).size : null),
  ];
}
