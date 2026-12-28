// Query execution of the list Worker: filter the column set by conditions and search text, then sort. Pure; no I/O.
// `runQuery` is a generator that yields every `yieldEvery` rows (default 4 096), so the page fallback can run it in slices;
// the Worker drives it to the end with `runQuerySync`. The sort itself is one native typed-array sort and does not yield inside.
import { compileFilter, PATTERN_TIMEOUT_TEXT, type FilterSpec, type FilterValue } from '../logic/filter.js';
import { BIT_COPY, BIT_SINGLETON, type ColumnSet, type RootEntry } from './columns.js';
import type { Cond, SortKey } from './protocol.js';
import type { EngineEnv } from './engine.js';
import { containerPath } from './format-rows.js';
import { buildMatchTables, canNarrow, condKey, parseSearch, RowMatcher } from '../logic/search.js';
import type { GeoNames } from '../logic/search.js';

/** Rows between two yields. */
export const YIELD_EVERY = 4096;

/** Column ids the sort understands. An id outside this list sorts as the item id. The grid maps its columns onto these. */
export const SORT_COLS = [
  'name', 'group', 'category', 'quantity', 'price', 'value', 'volume', 'place', 'system', 'region', 'owner', 'flag', 'container', 'single', 'copy', 'itemId',
] as const;

export interface Query { search?: string; conds?: Cond[]; sort: SortKey[] }

/** Text ranks of the side tables, computed once per load. Equal texts share a rank. They go stale when a label changes: rebuild then. */
export interface Ranks {
  /** By type id; a type not in the table ranks after all others. */
  type: Int32Array;
  group: Int32Array;
  category: Int32Array;
  /** By index into `roots`. */
  root: Int32Array;
  /** By index into `flags`. */
  flag: Int32Array;
  /** By holder idx. */
  holder: Int32Array;
  /** Sizes the ranks were built for. */
  sig: string;
}

export interface QueryResult {
  /** Row indices in the sort order. */
  rows: Int32Array;
  count: number;
  total: number;
  /** The normalized search text and the condition key, for the next narrowing. */
  needle: string;
  condKey: string;
  ranks: Ranks;
  /** Rows the filter looked at: the whole set, or only the previous result when the query narrowed it. */
  scanned: number;
}

export interface QueryOptions {
  /** The previous result of this column set. Used when the search text extends its text and the conditions are equal. */
  previous?: QueryResult;
  ranks?: Ranks;
  geo?: GeoNames;
  yieldEvery?: number;
  /** The clock of `date` conditions (epoch ms) and the pattern cap of `filter` conditions (see logic/filter.ts compileFilter). */
  now?: number;
  clock?: () => number;
  capMs?: number;
  /** The engine's environment, for the text of the Container column (worker/format-rows.ts containerPath). Without it that column reads empty. */
  env?: EngineEnv;
}

/** A `filter` condition holds a refused pattern (`pattern_invalid`) or ran over the pattern cap (`pattern_timeout`). `text` is the sentence shown to the user. */
export class FilterError extends Error {
  constructor(readonly code: 'pattern_invalid' | 'pattern_timeout', readonly text: string) { super(text); }
}

export function* runQuery(cols: ColumnSet, q: Query, opts: QueryOptions = {}): Generator<void, QueryResult, void> {
  const every = Math.max(1, opts.yieldEvery ?? YIELD_EVERY);
  const needle = parseSearch(q.search);
  const key = condKey(q.conds);
  const prev = opts.previous;
  const narrow = prev !== undefined && prev.total === cols.length && prev.condKey === key && canNarrow(prev.needle, needle);
  const total = cols.length;

  // Filter.
  const test = needle === '' ? null : new RowMatcher(cols, buildMatchTables(cols, needle, opts.geo));
  const guards: (() => boolean)[] = [];
  // The pattern cap counts the time spent inside the slices only: the time a `yield` hands back to the page (or to a queued message) is not the filter's.
  const base = opts.clock ?? (() => performance.now());
  let away = 0;
  const own = (): number => base() - away;
  const pause = function* (): Generator<void, void, void> { const t = base(); yield; away += base() - t; };
  const preds = narrow ? [] : compileConds(cols, q.conds ?? [], { ...opts, clock: own }, guards);
  const checkGuards = (): void => { if (guards.some(g => g())) throw new FilterError('pattern_timeout', PATTERN_TIMEOUT_TEXT); };
  const source = narrow ? prev!.rows : null;
  const scanned = source ? source.length : total;
  let out = new Int32Array(Math.min(scanned, 1024));
  let n = 0, work = 0;
  scan: for (let i = 0; i < scanned; i++) {
    if (++work >= every) { work = 0; yield* pause(); checkGuards(); }
    const row = source ? source[i] : i;
    for (const p of preds) if (!p(row)) continue scan;
    if (test && !test.matches(row)) continue;
    if (n === out.length) { const bigger = new Int32Array(Math.min(scanned, out.length * 2)); bigger.set(out); out = bigger; }
    out[n++] = row;
  }
  checkGuards();
  const rows = out.slice(0, n);
  yield* pause();

  // Sort.
  const ranks = opts.ranks && opts.ranks.sig === sigOf(cols) ? opts.ranks : buildRanks(cols);
  const keys = sortKeys(cols, q.sort, ranks, opts.geo);
  const itemId = cols.itemId;
  rows.sort((x, y) => {
    for (const k of keys) {
      const a = k.v[x], b = k.v[y];
      if (a === b) continue;
      const an = a !== a, bn = b !== b; // NaN sorts last in both directions
      if (an || bn) { if (an && bn) continue; return an ? 1 : -1; }
      const d = a < b ? -1 : 1;
      return k.desc ? -d : d;
    }
    return itemId[x] - itemId[y] || x - y;
  });
  return { rows, count: n, total, needle, condKey: key, ranks, scanned };
}

/** Runs the generator to its end. */
export function runQuerySync(cols: ColumnSet, q: Query, opts?: QueryOptions): QueryResult {
  const g = runQuery(cols, q, opts);
  for (;;) { const s = g.next(); if (s.done) return s.value; }
}

type Pred = (row: number) => boolean;

function compileConds(cols: ColumnSet, conds: readonly Cond[], opts: QueryOptions, guards: (() => boolean)[]): Pred[] {
  return conds.map((c): Pred => {
    switch (c.k) {
      case 'filter': return filterPred(cols, c.spec, opts, guards);
      case 'placeIn': {
        if ('rootIds' in c) {
          const want = new Set(c.rootIds);
          const ok = Uint8Array.from(cols.roots, r => (want.has(r.id) ? 1 : 0));
          return row => ok[cols.root[row]] === 1;
        }
        if ('systemId' in c) { const ok = Uint8Array.from(cols.roots, r => (r.systemId === c.systemId ? 1 : 0)); return row => ok[cols.root[row]] === 1; }
        const ok = Uint8Array.from(cols.roots, r => (r.regionId === c.regionId ? 1 : 0));
        return row => ok[cols.root[row]] === 1;
      }
      case 'containerIs': {
        const at = cols.findRow(c.holder, c.itemId);
        return at < 0 ? () => false : row => cols.parent[row] === at;
      }
      case 'flagIs': return row => cols.flag[row] === c.flag;
      case 'ownerIn': {
        const want = new Set(c.ownerIds);
        let max = -1;
        for (const idx of cols.holders.keys()) if (idx > max) max = idx;
        const ok = new Uint8Array(max + 1);
        for (const [idx, h] of cols.holders) if (want.has(h.ownerId)) ok[idx] = 1;
        return row => ok[cols.holder[row]] === 1;
      }
      case 'itemIs': return row => cols.typeId[row] === c.typeId;
    }
  });
}

const sigOf = (cols: ColumnSet): string => `${cols.types.size}:${cols.roots.length}:${cols.flags.length}:${cols.holders.size}`;

/** Ranks of strings, compared lower-cased; equal strings get one rank, `missing` entries the highest. */
function rankOf(texts: readonly (string | undefined)[], size: number, at: (i: number) => number): Int32Array {
  const lower = texts.map(t => (t === undefined ? undefined : t.toLowerCase()));
  const distinct = [...new Set(lower.filter((t): t is string => t !== undefined))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const rank = new Map(distinct.map((t, i) => [t, i]));
  const out = new Int32Array(size).fill(distinct.length);
  lower.forEach((t, i) => { if (t !== undefined) out[at(i)] = rank.get(t)!; });
  return out;
}

export function buildRanks(cols: ColumnSet): Ranks {
  const typeIds = [...cols.types.keys()];
  const maxType = typeIds.reduce((m, id) => Math.max(m, id), -1);
  const entries = typeIds.map(id => cols.types.get(id)!);
  const holderIdx = [...cols.holders.keys()];
  const maxHolder = holderIdx.reduce((m, id) => Math.max(m, id), -1);
  return {
    type: rankOf(entries.map(t => t.name), maxType + 1, i => typeIds[i]),
    group: rankOf(entries.map(t => t.group ?? undefined), maxType + 1, i => typeIds[i]),
    category: rankOf(entries.map(t => t.category ?? undefined), maxType + 1, i => typeIds[i]),
    root: rankOf(cols.roots.map(r => r.label), cols.roots.length, i => i),
    flag: rankOf(cols.flags.map(f => f.label), cols.flags.length, i => i),
    holder: rankOf(holderIdx.map(i => cols.holders.get(i)!.name), maxHolder + 1, i => holderIdx[i]),
    sig: sigOf(cols),
  };
}

interface Key { v: ArrayLike<number>; desc: boolean }

/** One numeric key array per sort key; text columns go through their precomputed ranks. */
function sortKeys(cols: ColumnSet, sort: readonly SortKey[], ranks: Ranks, geo: GeoNames = {}): Key[] {
  const n = cols.length;
  /** The rank of a place's system or region name (from `geo`), per row; NaN (last in both directions) where the place has none or the name is unknown. */
  const geoRank = (idOf: (r: RootEntry) => number | null, names: ReadonlyMap<number, string> | undefined): Float64Array => {
    const lower = (id: number | null): string | undefined => (id === null ? undefined : names?.get(id)?.toLowerCase());
    const distinct = [...new Set(cols.roots.map(r => lower(idOf(r))).filter((t): t is string => t !== undefined))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const at = new Map(distinct.map((t, i) => [t, i]));
    const perRoot = Float64Array.from(cols.roots, r => { const t = lower(idOf(r)); return t === undefined ? NaN : at.get(t)!; });
    const v = new Float64Array(n);
    for (let r = 0; r < n; r++) v[r] = perRoot[cols.root[r]!] ?? NaN;
    return v;
  };
  /** Value of one unit: NaN where the row has no value. */
  const price = (): Float64Array => {
    const v = new Float64Array(n);
    for (let r = 0; r < n; r++) v[r] = cols.quantity[r]! > 0 ? cols.value[r]! / cols.quantity[r]! : NaN;
    return v;
  };
  const bit = (mask: number): Float64Array => {
    const v = new Float64Array(n);
    for (let r = 0; r < n; r++) v[r] = (cols.bits[r]! & mask) !== 0 ? 1 : 0;
    return v;
  };
  const mapped = (rank: Int32Array, of: ArrayLike<number>): Float64Array => {
    const v = new Float64Array(n);
    for (let r = 0; r < n; r++) { const i = of[r]; v[r] = i < rank.length ? rank[i] : rank.length; }
    return v;
  };
  /** The volume of the row as the Volume cell shows it (format-rows.ts): a stack counts its packaged volume, a single item its assembled volume; NaN when the type has none. */
  const volume = (): Float64Array => {
    const v = new Float64Array(n);
    for (let r = 0; r < n; r++) {
      const t = cols.types.get(cols.typeId[r]);
      const unit = t ? ((cols.bits[r]! & BIT_SINGLETON) !== 0 ? t.volume : (t.packaged ?? t.volume)) : null;
      v[r] = unit === null ? NaN : unit * cols.quantity[r];
    }
    return v;
  };
  /** The container path: 0 at the top, else 1 + the type-name rank of the direct container. */
  const container = (): Float64Array => {
    const v = new Float64Array(n);
    for (let r = 0; r < n; r++) { const p = cols.parent[r]; v[r] = p < 0 ? 0 : 1 + (cols.typeId[p] < ranks.type.length ? ranks.type[cols.typeId[p]] : ranks.type.length); }
    return v;
  };
  const keys: Key[] = [];
  for (const s of sort) {
    let v: ArrayLike<number> | null;
    switch (s.col) {
      case 'name': v = mapped(ranks.type, cols.typeId); break;
      case 'group': v = mapped(ranks.group, cols.typeId); break;
      case 'category': v = mapped(ranks.category, cols.typeId); break;
      case 'quantity': v = cols.quantity; break;
      case 'price': v = price(); break;
      case 'value': v = cols.value; break;
      case 'system': v = geoRank(r => r.systemId, geo.systems); break;
      case 'region': v = geoRank(r => r.regionId, geo.regions); break;
      case 'single': v = bit(BIT_SINGLETON); break;
      case 'copy': v = bit(BIT_COPY); break;
      case 'volume': v = volume(); break;
      case 'place': v = mapped(ranks.root, cols.root); break;
      case 'owner': v = mapped(ranks.holder, cols.holder); break;
      case 'flag': v = mapped(ranks.flag, cols.flag); break;
      case 'container': v = container(); break;
      default: v = cols.itemId; // 'itemId' and any id the sort does not know
    }
    keys.push({ v, desc: s.dir === 'desc' });
  }
  return keys;
}

// ---- the filter: the entries name grid columns; each is read from the column set by the type of its condition ----
const orNull = (s: string | null | undefined): string | null => (s === undefined || s === null || s === '' ? null : s);
const MAX_CHAIN = 32;

type Getter = (row: number) => FilterValue;

/** Text of a column, as the cell shows it (format-rows.ts), `null` for an empty cell. */
function textGetter(cols: ColumnSet, col: string, geo: GeoNames, env: EngineEnv | undefined): Getter {
  const root = (row: number): RootEntry | undefined => cols.roots[cols.root[row]!];
  switch (col) {
    case 'name': return row => {
      const base = cols.types.get(cols.typeId[row]!)?.name ?? `Unknown type ${cols.typeId[row]}`;
      const custom = cols.names.get(row);
      return custom ? `${base} "${custom}"` : base;
    };
    case 'group': return row => orNull(cols.types.get(cols.typeId[row]!)?.group);
    case 'category': return row => orNull(cols.types.get(cols.typeId[row]!)?.category);
    case 'flag': return row => orNull(cols.flags[cols.flag[row]!]?.label);
    case 'place': return row => orNull(root(row)?.label);
    case 'owner': return row => orNull(cols.holders.get(cols.holder[row]!)?.name);
    case 'system': return row => { const s = root(row)?.systemId; return s === null || s === undefined ? null : orNull(geo.systems?.get(s)); };
    case 'region': return row => { const r = root(row)?.regionId; return r === null || r === undefined ? null : orNull(geo.regions?.get(r)); };
    case 'itemId': return row => String(cols.itemId[row]);
    case 'container': return env ? row => orNull(containerPath(cols, row, env)) : () => null;
    default: return () => null;
  }
}
const TEXT_COLS = ['name', 'group', 'category', 'flag', 'place', 'owner', 'system', 'region'] as const;

function numberGetter(cols: ColumnSet, col: string): Getter {
  const fin = (v: number): number | null => (Number.isFinite(v) ? v : null);
  switch (col) {
    case 'quantity': return row => cols.quantity[row]!;
    case 'value': return row => fin(cols.value[row]!);
    case 'price': return row => (cols.quantity[row]! > 0 ? fin(cols.value[row]! / cols.quantity[row]!) : null);
    case 'itemId': return row => cols.itemId[row]!;
    case 'volume': return row => {
      const t = cols.types.get(cols.typeId[row]!);
      const unit = t ? ((cols.bits[row]! & BIT_SINGLETON) !== 0 ? t.volume : (t.packaged ?? t.volume)) : null;
      return unit === null || unit === undefined ? null : unit * cols.quantity[row]!;
    };
    default: return () => null;
  }
}

function idsGetter(cols: ColumnSet, cond: { type: 'owner' | 'place' | 'container'; holder?: number }): Getter {
  if (cond.type === 'owner') return row => cols.holders.get(cols.holder[row]!)?.ownerId ?? null;
  if (cond.type === 'place') {
    const chains = cols.roots.map((r): readonly number[] => [r.id, ...(r.systemId === null ? [] : [r.systemId]), ...(r.regionId === null ? [] : [r.regionId])]);
    return row => chains[cols.root[row]!] ?? null;
  }
  const holder = cond.holder;
  return row => {
    if (cols.holder[row] !== holder) return null;
    const chain: number[] = [];
    for (let p = cols.parent[row]!, n = 0; p >= 0 && n < MAX_CHAIN; p = cols.parent[p]!, n++) chain.push(cols.itemId[p]!);
    return chain;
  };
}

function filterPred(cols: ColumnSet, spec: FilterSpec, opts: QueryOptions, guards: (() => boolean)[]): Pred {
  const geo = opts.geo ?? {};
  const getters = new Map<string, Getter>();
  const anyColumn = [...spec.all, ...(spec.anyOf ?? [])].some(e => e.off !== true && e.col === null);
  if (anyColumn) for (const c of TEXT_COLS) getters.set(c, textGetter(cols, c, geo, opts.env));
  // Each entry reads the key of its condition type, so one column can serve a text and an id entry in the same filter.
  const key = (e: FilterSpec['all'][number]): string | null => {
    if (e.col === null) return null;
    const c = e.cond;
    let k: string, g: Getter;
    switch (c.type) {
      case 'text': k = e.col; g = textGetter(cols, e.col, geo, opts.env); break;
      case 'number': k = `${e.col}:n`; g = numberGetter(cols, e.col); break;
      case 'date': k = `${e.col}:d`; g = () => null; break;
      case 'owner': case 'place': k = `${e.col}:${c.type}`; g = idsGetter(cols, { type: c.type }); break;
      case 'container': k = `${e.col}:c${c.holder}`; g = idsGetter(cols, { type: 'container', holder: c.holder }); break;
      case 'yesno': {
        const mask = e.col === 'copy' ? BIT_COPY : BIT_SINGLETON;
        k = `${e.col}:b`; g = row => (e.col === 'single' || e.col === 'copy' ? (cols.bits[row]! & mask) !== 0 : null); break;
      }
    }
    if (!getters.has(k)) getters.set(k, g);
    return k;
  };
  const run = (list: FilterSpec['all']): FilterSpec['all'] => list.map(e => (e.off === true ? e : { ...e, col: key(e) }));
  const mapped: FilterSpec = spec.anyOf ? { all: run(spec.all), anyOf: run(spec.anyOf) } : { all: run(spec.all) };
  const c = compileFilter(mapped, { now: opts.now ?? 0, ...(opts.clock ? { clock: opts.clock } : {}), ...(opts.capMs !== undefined ? { capMs: opts.capMs } : {}) });
  if (!c.ok) throw new FilterError(c.code, c.text);
  guards.push(c.filter.timedOut);
  let cur = 0;
  const obj: Record<string, FilterValue> = {};
  for (const [k, g] of getters) Object.defineProperty(obj, k, { enumerable: true, get: () => g(cur) });
  return row => { cur = row; return c.filter.test(obj); };
}
