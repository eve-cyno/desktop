// The real runners of the list engine: adapters from the engine interfaces (QueryRunner, TreeRunner) to query.ts, format-rows.ts and tree.ts.
// They keep what the parts leave to the caller: the previous result for narrowing, the rank cache, the geography names for search and sort,
// and the context of the tree (region and system names, the clock). The engine calls `invalidate` whenever rows, labels or prices change.
import type { HubKey, HubSide, HubVia } from '../logic/prices.js';
import { buildMatchTables, parseSearch, RowMatcher, type GeoNames } from '../logic/search.js';
import { BIT_ATTENTION, BIT_COPY, BIT_SINGLETON, type ColumnSet } from './columns.js';
import type { EngineEnv, QueryRunner, TreeRunner } from './engine.js';
import { renderRows, variantOf } from './format-rows.js';
import { MAX_TREE_WINDOW, type TotalsNode, type TreeModeMsg, type TreeRowsMsg, type TreeExpandMsg, type TreeToggleMsg, type TreeWindowMsg } from './protocol.js';
import { buildRanks, runQuery, type QueryResult, type Ranks } from './query.js';
import { TreeRunner as TreeBuilder } from './tree.js';

/** The columns of the grid, all of them: the cells the detail view shows (`detail`). */
const DETAIL_COLS = ['name', 'quantity', 'price', 'value', 'volume', 'group', 'category', 'owner', 'place', 'system', 'region', 'container', 'flag', 'single', 'copy', 'itemId'] as const;

/** System and region names of the places in the column set, read from the universe pack. */
function geoNames(cols: ColumnSet, env: EngineEnv): GeoNames {
  const systems = new Map<number, string>(), regions = new Map<number, string>();
  for (const r of cols.roots) {
    if (r.systemId !== null && !systems.has(r.systemId)) { const s = env.universe?.system(r.systemId); if (s) systems.set(r.systemId, s.name); }
    if (r.regionId !== null && !regions.has(r.regionId)) { const n = env.universe?.regionName(r.regionId); if (n !== undefined) regions.set(r.regionId, n); }
  }
  return { systems, regions };
}

export interface DetailFields {
  row: number; itemId: number; typeId: number; /** the kind of picture for the title */ variant: import('../logic/pictures.js').PicVariant; state: string;
  /** By column id (the grid's ids): the text, the accessible name and the tooltip of each cell. */
  cells: Record<string, string>; labels: Record<string, string | null>; titles: Record<string, string | null>;
  quantity: number; single: boolean; copy: boolean;
  /** Item name given by the owner, if any. */
  customName: string | null;
  /** The holder (owner) of the row: its name and the time its data is from; `attention` = the row or its holder needs a look. */
  owner: { holder: number; ownerId: number; name: string; dataAsOf: number | null } | null;
  attention: boolean;
  /** The volume of one unit (m³; the packaged volume of a stack), null when the type pack does not know the type. */
  unitVolume: number | null;
  /** Where a hub-basis price came from (null = an ESI price, a custom price or a copy); `hub` is the chosen hub, its side and its table time (ms) while a table is held, else null. Set by the engine. */
  via?: HubVia | null; hub?: { key: HubKey; side: HubSide; asOf: number } | null;
  /** The place (root) of the row. */
  place: { id: number; kind: string; label: string; systemId: number | null; regionId: number | null } | null;
}

export function createQueryRunner(): QueryRunner & { invalidate(): void } {
  let previous: QueryResult | undefined;
  let ranks: Ranks | undefined;
  let geo: GeoNames | undefined;
  return {
    *run(cols, q, env) {
      geo ??= geoNames(cols, env);
      const res = yield* runQuery(cols, q, { previous, ranks, geo, now: env.now, env });
      previous = res; ranks = res.ranks;
      return res.rows;
    },
    render: (cols, order, w, env) => renderRows(cols, order, w, env),
    detail(cols, row, env): DetailFields {
      const r = renderRows(cols, Int32Array.of(row), { type: 'window', gen: 0, start: 0, count: 1, cols: [...DETAIL_COLS] }, env)[0]!;
      const cells: Record<string, string> = {}, labels: Record<string, string | null> = {}, titles: Record<string, string | null> = {};
      DETAIL_COLS.forEach((id, i) => { cells[id] = r.cells[i]!; labels[id] = r.labels[i]!; titles[id] = r.titles[i]!; });
      const h = cols.holders.get(cols.holder[row]!);
      const root = cols.roots[cols.root[row]!];
      return {
        row, itemId: cols.itemId[row]!, typeId: cols.typeId[row]!, variant: variantOf(cols, row), state: r.state, cells, labels, titles,
        quantity: cols.quantity[row]!, single: (cols.bits[row]! & BIT_SINGLETON) !== 0, copy: (cols.bits[row]! & BIT_COPY) !== 0,
        customName: cols.names.get(row) ?? null,
        owner: h ? { holder: h.idx, ownerId: h.ownerId, name: h.name, dataAsOf: h.dataAsOf } : null,
        attention: (cols.bits[row]! & BIT_ATTENTION) !== 0 || (h?.attention ?? false),
        unitVolume: env.types?.unitVolume(cols.typeId[row]!, (cols.bits[row]! & BIT_SINGLETON) !== 0) ?? null,
        place: root ? { id: root.id, kind: root.kind, label: root.label, systemId: root.systemId, regionId: root.regionId } : null,
      };
    },
    /** Rows, labels or the packs changed: the previous result, the ranks and the geography names are rebuilt on the next query. */
    invalidate() { previous = undefined; ranks = undefined; geo = undefined; },
  };
}

/** Longest container chain walked when a match marks the containers above it (the same bound as the tree's own chains). */
const MAX_KEEP_CHAIN = 256;

export function createTreeRunner(): TreeRunner {
  let builder: TreeBuilder | undefined;
  let cols: ColumnSet | undefined;
  let env: EngineEnv | undefined;
  let mode: TreeModeMsg['mode'] = 'place';
  let scope: Uint8Array | null = null;
  let seen = -1;
  /** The parsed search text of the Tree tab ('' = none) and whether `keep` must be computed again (new text, or rows changed). */
  let needle = '';
  let keepDirty = false;
  /** The search text changed since the last keep (a reload of the rows keeps the user's toggles). */
  let keepFresh = false;
  /** The rows a search leaves in the tree: 1 = a match, 2 = a container above a match that is no match itself (tree.ts setKeep). Null = no search. */
  const keepOf = (c: ColumnSet, e: EngineEnv): Uint8Array | null => {
    if (needle === '') return null;
    const m = new RowMatcher(c, buildMatchTables(c, needle, geoNames(c, e)));
    const keep = new Uint8Array(c.length);
    for (let r = 0; r < c.length; r++) if (m.matches(r)) keep[r] = 1;
    for (let r = 0; r < c.length; r++) {
      if (keep[r] !== 1) continue;
      // Stop at a row that is already in: a 2 had its chain marked, a 1 marks its own chain in this loop.
      for (let a = c.parent[r]!, steps = 0; a >= 0 && keep[a] === 0 && steps < MAX_KEEP_CHAIN; a = c.parent[a]!, steps++) keep[a] = 2;
    }
    return keep;
  };
  /** The tree builder over the column set, created on first use. A change in the number of rows (a load in progress) drops the built indexes. */
  const get = (c: ColumnSet, e: EngineEnv): TreeBuilder => {
    env = e;
    if (!builder || cols !== c) {
      cols = c;
      builder = new TreeBuilder(c, {
        regionName: id => env!.universe?.regionName(id) ?? `Region ${id}`,
        systemName: id => env!.universe?.system(id)?.name ?? `System ${id}`,
        get time() { return { basis: env!.timeBasis, now: env!.now, timeZone: env!.timeZone }; },
      });
      builder.setMode(mode);
      builder.setScope(scope);
    }
    if (seen !== c.length) { seen = c.length; builder.invalidate(); keepDirty = true; }
    if (keepDirty) { keepDirty = false; builder.setKeep(keepOf(c, e), keepFresh); keepFresh = false; }
    return builder;
  };
  const rows = (gen: number, start: number, w: { total: number; rows: TreeRowsMsg['rows'] }): TreeRowsMsg => ({ type: 'tree-rows', gen, start, total: w.total, rows: w.rows });
  return {
    *run(c, m: TreeModeMsg | TreeToggleMsg | TreeExpandMsg | TreeWindowMsg, e) {
      const t = get(c, e);
      switch (m.type) {
        case 'tree-mode':
          mode = m.mode; t.setMode(m.mode);
          return rows(m.gen, 0, yield* t.window(0, MAX_TREE_WINDOW));
        case 'tree-toggle':
          yield* t.toggle(m.key, m.open, m.all === true);
          return rows(m.gen, 0, yield* t.window(0, MAX_TREE_WINDOW));
        case 'tree-expand':
          if (m.all) yield* t.expandAll(); else t.collapseAll();
          return rows(m.gen, 0, yield* t.window(0, MAX_TREE_WINDOW));
        case 'tree-window':
          return rows(m.gen, m.start, yield* t.window(m.start, m.count));
      }
    },
    totals(c, holder, e): TotalsNode[] {
      const g = get(c, e).holderTotals(holder);
      for (;;) { const s = g.next(); if (s.done) return s.value; }
    },
    *contents(c, key, e) { return yield* get(c, e).stacksInside(key); },
    invalidate() { seen = -1; builder?.invalidate(); keepDirty = true; },
    setSearch(text) { const next = parseSearch(text); if (next !== needle) { needle = next; keepDirty = true; keepFresh = true; } },
    setScope(m) { scope = m; builder?.setScope(m); },
  };
}
