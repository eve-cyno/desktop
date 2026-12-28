// Search of the list: the text is lower-cased once, match tables are built per type, root, holder and flag, and a row
// matches by its own type, root, holder or custom name, or by the type, custom name or flag of any ancestor (the container path). Pure.
import type { ColumnSet } from '../worker/columns.js';
import type { Cond } from '../worker/protocol.js';

/** Longest parent chain one row walks; a cycle (the sync makes none, but a bad page might) ends here with no match. */
const MAX_CHAIN = 300;

/** Optional names for the geography of a root: its system and region labels also match. */
export interface GeoNames { systems?: ReadonlyMap<number, string>; regions?: ReadonlyMap<number, string> }

/** The search text as matched: trimmed, inner white space folded, lower-cased. Empty = no text search. */
export function parseSearch(text: string | undefined): string {
  return (text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** A new text may be answered from the previous result when it extends the previous one (so it matches a subset). */
export function canNarrow(previous: string, next: string): boolean {
  return previous !== '' && next.startsWith(previous);
}

/** A stable key of a condition list; equal keys mean equal filters. */
export function condKey(conds: readonly Cond[] | undefined): string {
  return conds && conds.length ? JSON.stringify(conds) : '';
}

export interface MatchTables {
  needle: string;
  /** By type id. */
  typeMatch: Uint8Array;
  /** By index into `roots`. */
  rootMatch: Uint8Array;
  /** By holder idx. */
  holderMatch: Uint8Array;
  /** By index into `flags`. */
  flagMatch: Uint8Array;
  /** Rows whose custom name matches (sparse). */
  nameRows: Set<number>;
}

const has = (s: string | null | undefined, needle: string): boolean => s != null && s.toLowerCase().includes(needle);

export function buildMatchTables(cols: ColumnSet, needle: string, geo: GeoNames = {}): MatchTables {
  let maxType = -1;
  for (const id of cols.types.keys()) if (id > maxType) maxType = id;
  const typeMatch = new Uint8Array(maxType + 1);
  for (const [id, t] of cols.types) if (has(t.name, needle) || has(t.group, needle) || has(t.category, needle)) typeMatch[id] = 1;

  const rootMatch = new Uint8Array(cols.roots.length);
  cols.roots.forEach((r, i) => {
    const sys = r.systemId === null ? undefined : geo.systems?.get(r.systemId);
    const reg = r.regionId === null ? undefined : geo.regions?.get(r.regionId);
    if (has(r.label, needle) || has(sys, needle) || has(reg, needle)) rootMatch[i] = 1;
  });

  let maxHolder = -1;
  for (const idx of cols.holders.keys()) if (idx > maxHolder) maxHolder = idx;
  const holderMatch = new Uint8Array(maxHolder + 1);
  for (const [idx, h] of cols.holders) if (has(h.name, needle)) holderMatch[idx] = 1;

  const flagMatch = new Uint8Array(cols.flags.length);
  cols.flags.forEach((f, i) => { if (has(f.label, needle)) flagMatch[i] = 1; });

  const nameRows = new Set<number>();
  for (const [row, name] of cols.names) if (has(name, needle)) nameRows.add(row);
  return { needle, typeMatch, rootMatch, holderMatch, flagMatch, nameRows };
}

/** Answers `matches(row)` over one column set and one table set; the memo of the container path lives as long as the matcher. */
export class RowMatcher {
  private readonly memo: Uint8Array; // 0 unknown, 1 no ancestor matches, 2 an ancestor matches
  private readonly stack: number[] = [];
  constructor(private readonly cols: ColumnSet, private readonly t: MatchTables) { this.memo = new Uint8Array(cols.length); }

  matches(row: number): boolean {
    const { cols, t } = this;
    const type = cols.typeId[row];
    if (type < t.typeMatch.length && t.typeMatch[type]) return true;
    if (t.rootMatch[cols.root[row]] || t.holderMatch[cols.holder[row]] || t.nameRows.has(row)) return true;
    return this.ancestorHit(row);
  }

  /** The type, custom name or flag of the row itself (what an ancestor contributes). */
  private self(row: number): boolean {
    const { cols, t } = this;
    const type = cols.typeId[row];
    return (type < t.typeMatch.length && t.typeMatch[type] === 1) || t.flagMatch[cols.flag[row]] === 1 || t.nameRows.has(row);
  }

  private ancestorHit(row: number): boolean {
    const { memo, stack } = this;
    const parent = this.cols.parent;
    stack.length = 0;
    let cur = row, result = false;
    for (;;) {
      if (memo[cur] !== 0) { result = memo[cur] === 2; break; }
      const q = parent[cur];
      if (q < 0) { memo[cur] = 1; break; }
      if (stack.length >= MAX_CHAIN) break;
      stack.push(cur);
      cur = q;
    }
    for (let i = stack.length - 1; i >= 0; i--) {
      const n = stack[i];
      result = result || this.self(parent[n]);
      memo[n] = result ? 2 : 1;
    }
    return result;
  }
}
