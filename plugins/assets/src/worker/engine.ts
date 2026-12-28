// The list engine: owns the column set and answers the messages of the list Worker. Pure: no Worker globals, so the Worker
// shell (worker.ts) and the page fallback (pages/worker-client.ts) run the same code.
// `handle` is a generator that yields every YIELD_ROWS rows of bulk work and returns the replies. The Worker drains it at once; the page runs it
// in slices of about 8 ms. Search, sort and grid cells (QueryRunner) and the tree (TreeRunner) plug in through two small interfaces;
// the stubs below keep the engine usable without them.
import { unitPrice, type HubPriceCtx, type UnitPrice } from '../logic/prices.js';
import { hubCtxOf } from '../store/hub-basis.js';
import { hubReason } from '../logic/hubtext.js';
import { decodeTypes, type TypesPack } from '../logic/typespack.js';
import { decodeUniverse, type Universe } from '../logic/universepack.js';
import { BIT_COPY, ColumnSet, type TypeEntry } from './columns.js';
import { FilterError } from './query.js';
import { createQueryRunner, createTreeRunner, type DetailFields } from './runners.js';
import { worthReply } from './worth.js';
import { itemsCsvRow } from './export-rows.js';
import type {
  Msg, QueryMsg, ResultMsg, RowOut, TimeBasis, TotalsNode, TreeExpandMsg, TreeModeMsg, TreeRowsMsg, TreeToggleMsg, TreeWindowMsg, WindowMsg, WorkerMsg,
} from './protocol.js';
import { PRICE_STATES } from './protocol.js';

/** Bulk loops yield to the caller this often. */
export const YIELD_ROWS = 4096;

/** Codes of the `error` answers the engine adds to `bad_message`. */
export const ERR_BAD_CHUNK = 'bad_chunk';
export const ERR_BAD_PACK = 'pack_format';
export const ERR_BAD_ROW = 'bad_row';
export const ERR_INTERNAL = 'internal';

/** What the runners may read; the engine updates it in place. */
export interface EngineEnv {
  now: number;
  timeBasis: TimeBasis;
  timeZone: string;
  staleHours: number;
  types: TypesPack | null;
  universe: Universe | null;
  /** True after a `prices` message that carried no book (so no value can exist yet). */
  pricesFailed: boolean;
  /** While a hub table is held, the reason of the price of one (type, copy, quantity) as the cell tooltip; null = the ESI texts apply. */
  hubTip?: (typeId: number, isCopy: boolean, quantity: number) => string | null;
}

/** Search, sort and cells. Generators yield about every YIELD_ROWS rows. */
export interface QueryRunner {
  /** The row indices that match, in the requested order. */
  run(cols: ColumnSet, q: QueryMsg, env: EngineEnv): Generator<void, Int32Array, void>;
  /** The grid rows for `order[start .. start + count)`. */
  render(cols: ColumnSet, order: Int32Array, w: WindowMsg, env: EngineEnv): RowOut[];
  /** Fields of the detail view for one row. */
  detail(cols: ColumnSet, row: number, env: EngineEnv): unknown;
  /** Rows, labels or packs changed: drop what the runner kept from earlier queries (narrowing, ranks, geography names). */
  invalidate?(): void;
}

/** The tree. `invalidate` is called whenever rows, prices, places or settings change. */
export interface TreeRunner {
  run(cols: ColumnSet, m: TreeModeMsg | TreeToggleMsg | TreeExpandMsg | TreeWindowMsg, env: EngineEnv): Generator<void, TreeRowsMsg, void>;
  totals(cols: ColumnSet, holder: number, env: EngineEnv): TotalsNode[];
  /** The type and quantity of everything inside the folder `key`; null for a key that names no folder. Optional: a runner without it answers a node that is not found. */
  contents?(cols: ColumnSet, key: string, env: EngineEnv): Generator<void, { items: number; stacks: Array<[number, number]> } | null, void>;
  invalidate(): void;
  /** The holders whose rows the top level shows (a lookup by holder index, 1 = in), or null for every holder. */
  setScope?(scope: Uint8Array | null): void;
  /** The search text of the Tree tab; '' shows the whole tree. The next window is built from the matching rows and the containers above them. */
  setSearch?(text: string): void;
}

/** Stub: every row in load order, cells are the item id and type name. */
export const stubQueryRunner: QueryRunner = {
  *run(cols) {
    const out = new Int32Array(cols.length);
    for (let i = 0; i < out.length; i++) {
      out[i] = i;
      if ((i + 1) % YIELD_ROWS === 0) yield;
    }
    return out;
  },
  render(cols, order, w, env) {
    const out: RowOut[] = [];
    const end = Math.min(order.length, w.start + w.count);
    for (let i = w.start; i < end; i++) {
      const row = order[i];
      out.push({
        row, itemId: cols.itemId[row], cells: w.cols.map(c => (c === 'name' ? (env.types?.typeName(cols.typeId[row]) ?? '') : String(cols.itemId[row]))),
        labels: w.cols.map(() => null), titles: w.cols.map(() => null), state: PRICE_STATES[cols.priceState[row]] ?? '',
      });
    }
    return out;
  },
  detail(cols, row) { return { row, itemId: cols.itemId[row] }; },
};

/** Stub: an empty tree; totals count items per root. */
export const stubTreeRunner: TreeRunner = {
  *run(_cols, m) { return { type: 'tree-rows', gen: m.gen, start: 0, total: 0, rows: [] }; },
  totals(cols, holder) {
    const byRoot = new Map<number, TotalsNode>();
    const seg = cols.segment(holder);
    for (let r = seg?.start ?? 0; r < (seg?.end ?? 0); r++) {
      const id = cols.roots[cols.root[r]].id;
      let n = byRoot.get(id);
      if (!n) byRoot.set(id, n = { kind: 'root', id, items: 0, value: 0, unpriced: 0, volume: 0 });
      n.items++;
      if (Number.isNaN(cols.value[r])) n.unpriced++; else n.value += cols.value[r];
    }
    return [...byRoot.values()];
  },
  invalidate() {},
};

export { PRICE_STATES };

export class ListEngine {
  readonly cols = new ColumnSet();
  readonly env: EngineEnv = { now: 0, timeBasis: 'local', timeZone: 'UTC', staleHours: 24, types: null, universe: null, pricesFailed: false };

  private readonly typeMap = new Map<number, TypeEntry>();
  private book: { fetchedAt: number } | null = null;
  private bookIndex = new Map<number, number>();
  private average: Float64Array = new Float64Array(0);
  private adjusted: Float64Array = new Float64Array(0);
  private custom = new Map<string, number>();
  /** The hub price basis in force, or null for the ESI average. */
  private hub: HubPriceCtx | null = null;
  /** When each custom price was set (`typeId:variant`), for the CSV's price_as_of. */
  private customAt = new Map<string, number>();
  /** The matching rows in order of the last `query`, or null when none is valid. */
  private order: Int32Array | null = null;
  /** Counts the replacements of `order`; an export checks that its windows read one list (ExportRowsReply.version). */
  private orderVersion = 0;
  private lastQuery: QueryMsg | null = null;
  private loadTotal = 0;
  private loading: number | null = null;
  /** The Items scope as a lookup by holder index (1 = shown), or null for every holder. */
  private itemsScope: Uint8Array | null = null;

  constructor(private readonly query: QueryRunner = createQueryRunner(), private readonly tree: TreeRunner = createTreeRunner()) {
    this.cols.setTypes(this.typeMap);
  }

  /** Runs a message to the end and returns the replies (the Worker's way). */
  run(m: Msg): WorkerMsg[] {
    const g = this.handle(m);
    for (;;) { const r = g.next(); if (r.done) return r.value; }
  }

  /** Handles one message. Yields during bulk work; returns the replies, in order. */
  *handle(m: Msg): Generator<void, WorkerMsg[], void> {
    switch (m.type) {
      case 'init': return this.init(m.types, m.universe, m.timeZone, m.timeBasis, m.now);
      case 'prices': {
        this.book = m.fetchedAt === null ? null : { fetchedAt: m.fetchedAt };
        this.env.pricesFailed = m.failed && m.fetchedAt === null;
        this.bookIndex = new Map(Array.from(m.typeIds, (t, i): [number, number] => [t, i]));
        this.average = m.average; this.adjusted = m.adjusted;
        this.hub = hubCtxOf(m.hub);
        this.env.hubTip = this.hub?.table ? (t, c, q) => hubReason(this.unitOf(t, c, q), this.hub, { basis: this.env.timeBasis, now: this.env.now, timeZone: this.env.timeZone }, this.env.staleHours) : undefined;
        this.custom = new Map(m.custom.map(c => [`${c.typeId}:${c.variant}`, c.isk]));
        this.customAt = new Map(m.custom.map(c => [`${c.typeId}:${c.variant}`, c.setAt]));
        yield* this.reprice(0, this.cols.length);
        this.query.invalidate?.(); // values moved, so an identical re-query must scan again, not narrow from the old result
        this.tree.invalidate();
        return [];
      }
      case 'places': {
        for (const r of m.roots) {
          const regionId = r.systemId === null ? null : (this.env.universe?.system(r.systemId)?.regionId ?? null);
          this.cols.setRoot({ id: r.id, kind: r.kind, label: r.label, systemId: r.systemId, regionId, rank: 0 });
        }
        this.query.invalidate?.();
        this.tree.invalidate();
        return [];
      }
      case 'holders': for (const h of m.holders) this.cols.setHolder(h); this.query.invalidate?.(); this.tree.invalidate(); return [];
      case 'settings':
        this.env.timeBasis = m.timeBasis; this.env.staleHours = m.staleHours; this.env.now = m.now;
        yield* this.reprice(0, this.cols.length);
        this.query.invalidate?.(); // the price state (and with a new basis the time cells) changed
        this.tree.invalidate();
        return [];
      case 'load-begin':
        this.endHolder();
        this.loadTotal = m.total;
        this.cols.reserveExact(this.cols.length + m.total);
        return [];
      case 'holder-chunk': {
        if (this.loading !== null && this.loading !== m.holder) this.endHolder();
        const base = this.cols.length;
        if (!this.cols.appendChunk(m)) return [{ type: 'error', gen: m.gen, code: ERR_BAD_CHUNK }];
        this.loading = m.holder;
        this.addTypes(m.typeId);
        yield* this.reprice(base, this.cols.length);
        this.order = null; // row indices of the last query no longer name the same rows
        this.orderVersion++;
        this.query.invalidate?.();
        return [];
      }
      case 'holder-drop':
        this.endHolder();
        this.cols.dropHolder(m.holder);
        this.order = null;
        this.orderVersion++;
        this.query.invalidate?.();
        this.tree.invalidate();
        return [];
      case 'load-end': {
        this.endHolder();
        if (m.anchor !== undefined && this.lastQuery) this.lastQuery = { ...this.lastQuery, anchor: m.anchor };
        this.query.invalidate?.();
        this.tree.invalidate();
        const out: WorkerMsg[] = [{ type: 'loaded', gen: m.gen, rows: this.cols.length, total: this.loadTotal }];
        if (this.lastQuery) out.push(...(yield* this.runQuery(this.lastQuery))); // the full query runs again at load-end
        return out;
      }
      case 'query': return yield* this.runQuery(m);
      case 'window': {
        if (!this.order) return [{ type: 'rows', gen: m.gen, start: m.start, rows: [] }];
        return [{ type: 'rows', gen: m.gen, start: m.start, rows: this.query.render(this.cols, this.order, m, this.env) }];
      }
      case 'export-rows': {
        const order = this.order !== null && this.lastQuery?.gen === m.gen ? this.order : null;
        const rows = [];
        if (order) {
          const prices = {
            fetchedAt: this.book?.fetchedAt ?? null, customSetAt: (t: number, v: string) => this.customAt.get(`${t}:${v}`), hub: this.hub,
            unit: (typeId: number, isCopy: boolean, quantity: number) => this.unitOf(typeId, isCopy, quantity),
          };
          const end = Math.min(order.length, m.start + m.count);
          for (let i = m.start; i < end; i++) rows.push(itemsCsvRow(this.cols, order[i]!, this.env, prices));
        }
        return [{ type: 'export-rows', gen: m.gen, start: m.start, version: this.orderVersion, count: order?.length ?? 0, rows }];
      }
      case 'detail': {
        const row = 'row' in m ? m.row : this.cols.findRow(m.holder, m.itemId);
        if (row < 0 || row >= this.cols.length) return [{ type: 'error', gen: m.gen, code: ERR_BAD_ROW }];
        const fields = this.query.detail(this.cols, row, this.env) as DetailFields;
        // where the price came from, for the reason line of the panel (null = the ESI rules, a custom price or a copy)
        const via = this.unitOf(this.cols.typeId[row]!, (this.cols.bits[row]! & BIT_COPY) !== 0, this.cols.quantity[row]!).via ?? null;
        return [{ type: 'detail', gen: m.gen, fields: { ...fields, via, hub: this.hub?.table ? { key: this.hub.key, side: this.hub.side, asOf: this.hub.table.asOf } : null } }];
      }
      case 'tree-mode': case 'tree-toggle': case 'tree-expand': case 'tree-window': return [yield* this.tree.run(this.cols, m, this.env)];
      case 'worth': return [yield* worthReply({
        cols: this.cols, env: this.env, book: this.book,
        price: t => { const at = this.bookIndex.get(t); return at === undefined ? undefined : { average: this.average[at]!, adjusted: this.adjusted[at]! }; },
        custom: (t, v) => this.custom.get(`${t}:${v}`), hub: this.hub,
      }, m)];
      case 'tree-search': this.tree.setSearch?.(m.text); return [];
      case 'tree-contents': {
        const c = this.tree.contents ? yield* this.tree.contents(this.cols, m.key, this.env) : null;
        return [{ type: 'tree-contents', gen: m.gen, key: m.key, found: c !== null, items: c?.items ?? 0, stacks: c?.stacks ?? [] }];
      }
      case 'scope': {
        const lut = m.mask === null ? null : new Uint8Array(0x10000);
        if (lut && m.mask) for (const h of m.mask) lut[h] = 1;
        if (m.view === 'items') this.itemsScope = lut; // the page sends the query again; the old order stands until then
        else this.tree.setScope?.(lut);
        return [];
      }
      case 'holder-totals':
        // A holder still in load is not finished here: its later chunks may hold the containers of rows already in. Its parents found so far count.
        if (this.loading !== null && this.loading === m.holder) { this.cols.settleHolder(m.holder); this.tree.invalidate(); }
        return [{ type: 'totals', gen: m.gen, holder: m.holder, nodes: this.tree.totals(this.cols, m.holder, this.env) }];
    }
  }

  private init(types: ArrayBuffer, universe: ArrayBuffer, timeZone: string, timeBasis: TimeBasis, now: number): WorkerMsg[] {
    let pack: TypesPack, uni: Universe;
    try { pack = decodeTypes(new Uint8Array(types)); uni = decodeUniverse(new Uint8Array(universe)); } catch { return [{ type: 'error', gen: 0, code: ERR_BAD_PACK }]; }
    this.env.types = pack; this.env.universe = uni;
    this.env.timeZone = timeZone; this.env.timeBasis = timeBasis; this.env.now = now;
    this.typeMap.clear();
    this.query.invalidate?.();
    this.addTypes(this.cols.typeId.subarray(0, this.cols.length));
    return [{
      type: 'ready', typesVersion: pack.version,
      packIndex: { stationIds: Float64Array.from(pack.stationIds()), systemIds: Int32Array.from(uni.systemIds()), shipOrContainerTypeIds: Int32Array.from(pack.shipOrContainerIds()) },
    }];
  }

  private *runQuery(q: QueryMsg): Generator<void, WorkerMsg[], void> {
    this.lastQuery = q;
    this.orderVersion++;
    try { this.order = yield* this.query.run(this.cols, q, this.env); } catch (e) {
      if (!(e instanceof FilterError)) throw e;
      this.order = new Int32Array(0);
      return [{ type: 'error', gen: q.gen, code: e.code, text: e.text }];
    }
    let total = this.cols.length;
    const lut = this.itemsScope;
    if (lut) {
      // rows of holders out of the scope are not part of the view: not in the result, not in the total.
      const holder = this.cols.holder;
      const all = this.order, kept = new Int32Array(all.length); // a new array: the runner may keep its own for narrowing
      let n = 0;
      for (let i = 0; i < all.length; i++) { const r = all[i]!; if (lut[holder[r]!] === 1) kept[n++] = r; }
      this.order = kept.slice(0, n);
      total = 0;
      for (const s of this.cols.segments) if (lut[s.holder] === 1) total += s.end - s.start;
    }
    const out: ResultMsg = { type: 'result', gen: q.gen, count: this.order.length, total };
    if (q.anchor !== undefined) out.anchor = this.indexOfItem(this.order, q.anchor);
    return [out];
  }

  /** The position of the row of `itemId` in `order` (the first holder that has it), or -1 when it is not in the result. */
  private indexOfItem(order: Int32Array, itemId: number): number {
    const rows = new Set<number>();
    for (const s of this.cols.segments) { const r = this.cols.findRow(s.holder, itemId); if (r >= 0) rows.add(r); }
    if (rows.size === 0) return -1;
    for (let i = 0; i < order.length; i++) if (rows.has(order[i])) return i;
    return -1;
  }

  /** The holder in load is complete: parents that sorted after their children are resolved (columns.ts finishHolder). */
  private endHolder(): void {
    if (this.loading === null) return;
    this.cols.finishHolder(this.loading);
    this.loading = null;
  }

  private addTypes(ids: Int32Array): void {
    const pack = this.env.types;
    for (const id of ids) {
      if (this.typeMap.has(id)) continue;
      const t = pack?.type(id);
      this.typeMap.set(id, {
        name: pack ? pack.typeName(id) : `Unknown type ${id}`, group: t?.groupName ?? null, category: t?.categoryName ?? null, categoryId: t?.category ?? null,
        volume: t?.volume ?? null, packaged: t?.packaged ?? null, rank: 0,
      });
    }
  }

  /** The basis-aware unit price of one (type, copy, quantity): the one place the engine calls `unitPrice`. */
  private unitOf(typeId: number, isCopy: boolean, quantity: number): UnitPrice {
    const at = this.bookIndex.get(typeId);
    return unitPrice({
      typeId, isCopy, quantity,
      custom: (t, v) => this.custom.get(`${t}:${v}`), book: this.book,
      price: at === undefined ? undefined : { average: this.average[at]!, adjusted: this.adjusted[at]! },
      now: this.env.now, staleHours: this.env.staleHours, hub: this.hub,
    });
  }

  /** Values and price states for rows [from, to) (the rules of logic/prices.ts). */
  private *reprice(from: number, to: number): Generator<void, void, void> {
    const c = this.cols;
    for (let r = from; r < to; r++) {
      const copy = (c.bits[r] & BIT_COPY) !== 0;
      const p = this.unitOf(c.typeId[r], copy, c.quantity[r]);
      c.value[r] = p.value;
      c.priceState[r] = PRICE_STATES.indexOf(p.state);
      if ((r + 1) % YIELD_ROWS === 0) yield;
    }
  }
}
