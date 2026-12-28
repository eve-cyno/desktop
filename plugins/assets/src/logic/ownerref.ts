// Owner references of user data (the `owner_ref` rows). Pure: no store.
// test/ownerref.test.ts is the contract. The store side (which rows to read, replace and delete) is store/ownerref.ts.
//
// A saved filter or scope never holds a character id in its JSON. An "Owner is one of" condition keeps `{ ref, n }` instead:
// the ref key and how many owners it had when saved. The owners themselves are `owner_ref` rows, one per character, whose
// owner_char_id is that character, so the host's per-character delete removes them with the character.
// A local row never holds an item id either: container conditions and Item ID conditions are memory only.
import type { FilterEntry, FilterSpec } from './filter.js';

/** `holderKind` 'corp': the scope of a tab on one corporation; `ownerCharId` is a character linked to it, `holderId` the corporation. */
export interface OwnerRefRow { ownerCharId: number; ref: string; holderKind: 'char' | 'corp'; holderId: number }

/** The owner condition as it is stored: the ref of its owner_ref rows and how many owners it had. */
export interface StoredOwnerCond { type: 'owner'; op: 'oneOf'; ref: string; n: number }

const distinct = (ids: readonly number[]): number[] => [...new Set(ids)].sort((a, b) => a - b);

/** One row per distinct id, holderKind 'char', ownerCharId = holderId = the id; sorted by id ascending. */
export function refRows(ref: string, ownerIds: readonly number[]): OwnerRefRow[] {
  return distinct(ownerIds).map((id) => ({ ownerCharId: id, ref, holderKind: 'char', holderId: id }));
}

/** The rows of a corporation scope: one per listed character linked to `corporationId` (each owns its row, so the host's per-character delete takes it), holderKind 'corp'. */
export function corpRefRows(ref: string, corporationId: number, ownerIds: readonly number[]): OwnerRefRow[] {
  return distinct(ownerIds).map((id) => ({ ownerCharId: id, ref, holderKind: 'corp', holderId: corporationId }));
}

/** The ids behind `ref` among `rows` (rows of other refs and of other holder kinds ignored), ascending, and how many of `savedCount` are gone. */
export function resolveRefs(ref: string, savedCount: number, rows: readonly OwnerRefRow[]): { ownerIds: number[]; lost: number } {
  const ownerIds = distinct(rows.filter((r) => r.ref === ref && r.holderKind === 'char').map((r) => r.holderId));
  return { ownerIds, lost: Math.max(0, savedCount - ownerIds.length) };
}

/** The column whose conditions name an item id: memory only, like a container condition. */
export const ITEM_ID_COL = 'itemId';

/** The ref of the k-th owner condition of a filter stored under `baseRef`. */
export const nthRef = (baseRef: string, k: number): string => (k === 0 ? baseRef : `${baseRef}#${k}`);

/**
 * Serialises a filter for `saved_filter.spec` / `ui_state filter:<view>`.
 *  - every owner condition `{type:'owner', ownerIds}` becomes `{type:'owner', op:'oneOf', ref, n}` in the JSON, `n` = the number of distinct ids.
 *    The k-th owner condition of the filter (k = 0, 1, ... in order of `all` then `anyOf`) uses ref `baseRef` for k = 0 and `${baseRef}#${k}` for k >= 1;
 *  - every container condition and every condition on the Item ID column (any type, on or off) is dropped (an entry that holds one is removed,
 *    an any-of group left empty is removed) and counted in `droppedContainers`;
 *  - the JSON holds no owner id and no item id anywhere.
 * `refs` are the owner_ref rows to store (union over the owner conditions).
 */
export function serializeFilter(spec: FilterSpec, baseRef: string): { json: string; refs: OwnerRefRow[]; droppedContainers: number } {
  let k = 0, droppedContainers = 0;
  const refs: OwnerRefRow[] = [];
  const out = (list: readonly FilterEntry[]): unknown[] => {
    const kept: unknown[] = [];
    for (const e of list) {
      if (e.cond.type === 'container' || e.col === ITEM_ID_COL) { droppedContainers++; continue; }
      if (e.cond.type === 'owner') {
        const ref = nthRef(baseRef, k++);
        const rows = refRows(ref, e.cond.ownerIds);
        refs.push(...rows);
        const cond: StoredOwnerCond = { type: 'owner', op: 'oneOf', ref, n: rows.length };
        kept.push(e.off ? { col: e.col, cond, off: true } : { col: e.col, cond });
      } else kept.push(e.off ? { col: e.col, cond: e.cond, off: true } : { col: e.col, cond: e.cond });
    }
    return kept;
  };
  const all = out(spec.all);
  const anyOf = out(spec.anyOf ?? []);
  return { json: JSON.stringify(anyOf.length > 0 ? { all, anyOf } : { all }), refs, droppedContainers };
}

/**
 * Rebuilds the filter from its JSON and the owner_ref rows that are still there.
 * Each owner condition gets its ids back; `lost` = sum over its owner conditions of (n - ids found). A condition whose ids are all gone
 * is removed from the restored filter (an any-of group left empty is removed) and its n counts as lost.
 * The shape of the other entries is not checked here: the caller hands the result to the Worker's message check (view/filterbar.ts parseStored).
 */
export function deserializeFilter(json: string, rows: readonly OwnerRefRow[]): { spec: FilterSpec; lost: number } {
  const x = JSON.parse(json) as { all?: unknown; anyOf?: unknown };
  let lost = 0;
  const back = (v: unknown): FilterEntry[] => {
    if (!Array.isArray(v)) return [];
    const kept: FilterEntry[] = [];
    for (const e of v as FilterEntry[]) {
      const c = e?.cond as unknown as Partial<StoredOwnerCond> | undefined;
      if (c?.type === 'owner' && typeof c.ref === 'string') {
        const r = resolveRefs(c.ref, Number(c.n), rows);
        lost += r.lost;
        if (r.ownerIds.length === 0) continue;
        const cond = { type: 'owner' as const, op: 'oneOf' as const, ownerIds: r.ownerIds };
        kept.push(e.off ? { col: e.col, cond, off: true } : { col: e.col, cond });
      } else kept.push(e);
    }
    return kept;
  };
  const all = back(x?.all);
  const anyOf = back(x?.anyOf);
  return { spec: anyOf.length > 0 ? { all, anyOf } : { all }, lost };
}

/** `ui_state scope:<view>` for a custom scope: value 'custom' (never an id) and the member rows under `ref` (`scope:tab:<view>` or `scope:saved:<id>`). */
export function serializeScope(ref: string, ownerIds: readonly number[]): { value: 'custom'; refs: OwnerRefRow[] } {
  return { value: 'custom', refs: refRows(ref, ownerIds) };
}
