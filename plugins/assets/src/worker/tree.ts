// The tree of the list Worker: builds the visible window of tree rows from a column set, for the place and owner modes.
// Place mode: region > system > place > flag folder > container or ship > flag folder > ... > items. Owner mode puts an owner above the region.
// Places without a region or system sit at level 1 after the regions. Children are built when a node opens. A flag folder keeps only the member rows
// (an Int32Array, sorted the first time the folder is open) and builds nodes for the requested window and for its open container children, so a folder
// of 800 000 items costs 3.2 MB, not a node per item.
// Every long method is a generator that yields every YIELD_EVERY rows, so the page fallback can run it in slices; the Worker runs it to the end.
import { variantOf } from './format-rows.js';
import { BIT_SINGLETON, type ColumnSet } from './columns.js';
import { MAX_TREE_WINDOW, type TotalsNode, type TreeMode, type TreeRowOut } from './protocol.js';
import { fmtInt, fmtIsk, fmtTime, type TimeOpts } from '../logic/format.js';
import { NODE_TEXT, TREE_TEXT } from '../strings.js';
import {
  ExpandState, addTotals, buildKey, childKey, describeTotals, emptyTotals, parseKey, placeChain, rowVolume, type Totals,
} from '../logic/tree.js';

/** Rows between two yields. */
export const YIELD_EVERY = 4096;
const OLD_DATA_MS = 2 * 3600_000;
/** Longest parent chain walked for totals: rows are at most 18 deep, so more means a loop in the data. */
const MAX_CHAIN = 256;

/** What the tree cannot read from the column set: names of regions and systems (from `sde.universe`) and the clock for `data from <time>`. */
export interface TreeContext { regionName(id: number): string; systemName(id: number): string; time: TimeOpts }
export interface TreeWindow { total: number; rows: TreeRowOut[] }

type Kind = 'top' | 'owner' | 'region' | 'system' | 'place' | 'flag' | 'row';
interface TNode {
  kind: Kind; key: string; level: number; label: string;
  /** owner: holder index; region, system, place: their id; flag: flag index; row: row index. */
  id: number;
  /** place: the span [lo, hi) of its root-level rows in `rootRows`. */
  lo: number; hi: number;
  /** flag: the member rows; in display order once `sorted` (see `sortedRows`). */
  rows: Int32Array | null;
  /** flag: `rows` is sorted, and the first `folders` rows are containers or ships. */
  sorted: boolean; folders: number;
  /** flag: the nodes of the container children built so far, by position in `rows` (only containers are kept; leaf nodes are built per window). */
  cache: Map<number, TNode> | null;
  /** flag: the open container children in position order, valid for the epoch `openEpoch`. */
  open: { pos: number; node: TNode }[]; openEpoch: number;
  children: TNode[] | null; parent: TNode | null;
  /** Position among the siblings (1-based) and their count. */
  pos: number; size: number;
  vcount: number; vepoch: number;
  totals: Totals;
  /** Extra tooltip text (no access to a structure). */
  note: string;
  /** The title of the name when it is not the label (`Office of Corp: <name>`), and the text that starts the totals (`Corp: <name> · `) of a corporation folder at the flag level. */
  tip: string; prefix: string;
}

interface PlaceRun { root: number; lo: number; hi: number; holder: number }

function node(kind: Kind, key: string, level: number, label: string, id: number, parent: TNode | null): TNode {
  return {
    kind, key, level, label, id, lo: 0, hi: 0, rows: null, sorted: false, folders: 0, cache: null, open: [], openEpoch: -1, children: null, parent,
    pos: 0, size: 0, vcount: 0, vepoch: -1, totals: emptyTotals(), note: '', tip: '', prefix: '',
  };
}
const byLabel = (a: TNode, b: TNode): number => (a.label < b.label ? -1 : a.label > b.label ? 1 : a.id - b.id);

export class TreeRunner {
  /** The open nodes. `expand.persistent()` is the part a page may save (o, r, s and p keys); nothing saves it yet. */
  readonly expand = new ExpandState();
  private mode: TreeMode = 'place';
  private built = false;
  /** The holders the top level shows (1 = shown, by holder index), or null for every holder. Rows of other holders are left out of the top level. */
  private scope: Uint8Array | null = null;
  private keep: Uint8Array | null = null;
  private top: TNode | null = null;
  private epoch = 0;
  private ticks = 0;
  // CSR indexes and subtree sums, built by `prepare`.
  private childOffs = new Int32Array(0);
  private childRows = new Int32Array(0);
  private rootOffs = new Int32Array(0);
  private rootRows = new Int32Array(0);
  private subItems = new Uint32Array(0);
  private subUnpriced = new Uint32Array(0);
  private subValue = new Float64Array(0);
  private subVolume = new Float64Array(0);

  constructor(private readonly cols: ColumnSet, private readonly ctx: TreeContext) {}

  setScope(scope: Uint8Array | null): void { this.scope = scope; this.invalidate(); }
  /** Search view only: the folders the user opened (true) or closed (false) since the search text changed; they win over the default below. */
  private readonly override = new Map<string, boolean>();
  /** Search view only: everything below a key the user opened or closed with Ctrl+click (true = open); the longest matching key wins, then `override`. */
  private readonly under = new Map<string, boolean>();
  /** Search view only: 'auto' = the path to the matches is open; 'open' = Expand all; 'closed' = Collapse all. Saved open keys count in 'auto' only. */
  private searchMode: 'auto' | 'open' | 'closed' = 'auto';
  /**
   * Tree search: the rows the tree shows, by row index (0 = left out, 1 = a match, 2 = a container above a match that does not match itself), or null for all.
   * The path to a match is in the tree: the places and a container of kind 2 show open by default, a match that is a container stays closed (without this
   * a search for "indy" opened every ship). The user's toggles, Expand all and Collapse all work in the search view and are forgotten with `fresh` (the text changed).
   */
  setKeep(keep: Uint8Array | null, fresh = true): void {
    this.keep = keep;
    if (fresh || keep === null) { this.override.clear(); this.under.clear(); this.searchMode = 'auto'; }
    this.invalidate();
  }
  /** Is the folder `key` open? `row` is its row index when it is a container of items. */
  private isKeyOpen(key: string, row?: number): boolean {
    if (this.keep === null) return this.expand.isOpen(key);
    const o = this.override.get(key);
    if (o !== undefined) return o;
    let best = -1, state = false;
    for (const [k, v] of this.under) if (key.startsWith(`${k}/`) && k.length > best) { best = k.length; state = v; }
    if (best >= 0) return state;
    if (this.searchMode !== 'auto') return this.searchMode === 'open';
    return this.expand.isOpen(key) || row === undefined || this.keep[row] === 2;
  }
  setMode(mode: TreeMode): void { if (mode !== this.mode) { this.mode = mode; this.top = null; this.epoch++; } }
  getMode(): TreeMode { return this.mode; }

  /** Rows or prices changed: indexes and totals are rebuilt on the next call. Open keys are kept. */
  invalidate(): void { this.built = false; this.top = null; this.epoch++; }

  /** Opens or closes the node `key`; with `all` also everything below it. False for a key that names no folder. */
  *toggle(key: string, open: boolean, all = false): Generator<void, boolean> {
    yield* this.prepare();
    const n = this.find(key);
    if (!n || !this.isFolder(n)) return false;
    if (this.keep !== null) { // the search view: the user's choice is kept apart from the saved open keys
      if (all) { this.dropOverrides(key); this.under.set(key, open); }
      this.override.set(key, open);
      this.epoch++;
      return true;
    }
    if (all && open) yield* this.openSubtree(n);
    else {
      if (all) this.expand.closeUnder(key);
      this.expand.set(key, open);
    }
    this.epoch++;
    return true;
  }

  /** Opens every folder of the tree. */
  *expandAll(): Generator<void, void> {
    yield* this.prepare();
    if (this.keep !== null) { this.override.clear(); this.under.clear(); this.searchMode = 'open'; this.epoch++; return; } // the saved open keys stay as they were
    for (const c of this.topNode().children!) yield* this.openSubtree(c);
    this.epoch++;
  }
  collapseAll(): void {
    if (this.keep !== null) { this.override.clear(); this.under.clear(); this.searchMode = 'closed'; this.epoch++; return; }
    this.expand.clear();
    this.epoch++;
  }
  private dropOverrides(key: string): void {
    const prefix = `${key}/`;
    for (const m of [this.override, this.under]) for (const k of [...m.keys()]) if (k.startsWith(prefix)) m.delete(k);
  }

  /** The visible rows `[start, start + count)` (count at most MAX_TREE_WINDOW, 200) and the number of visible rows. */
  *window(start: number, count: number): Generator<void, TreeWindow> {
    yield* this.prepare();
    const top = this.topNode();
    const total = this.visible(top) - 1;
    const out: TreeRowOut[] = [];
    yield* this.collect(top, start, out, Math.min(count, MAX_TREE_WINDOW));
    return { total, rows: out };
  }

  /** The `node_total` rows of one holder: its places (`root`, root id) and its containers (`item`, item id), each with the totals of its rows (a container: its contents). */
  *holderTotals(holder: number): Generator<void, TotalsNode[]> {
    yield* this.prepare();
    const seg = this.cols.segment(holder);
    if (!seg) return [];
    const cols = this.cols;
    const roots = new Map<number, Totals>();
    const nodes: TotalsNode[] = [];
    for (let r = seg.start; r < seg.end; r++) {
      if (cols.parent[r]! < 0) {
        let t = roots.get(cols.root[r]!);
        if (!t) roots.set(cols.root[r]!, t = emptyTotals());
        this.addSub(t, r);
      }
      if (this.hasKids(r)) {
        const t = this.contents(r);
        nodes.push({ kind: 'item', id: cols.itemId[r]!, items: t.items, value: t.value, unpriced: t.unpriced, volume: t.volume });
      }
      if ((r + 1) % YIELD_EVERY === 0) yield;
    }
    const out: TotalsNode[] = [];
    for (const [ri, t] of roots) out.push({ kind: 'root', id: cols.roots[ri]!.id, items: t.items, value: t.value, unpriced: t.unpriced, volume: t.volume });
    return out.concat(nodes);
  }

  /**
   * Everything inside the folder `key` as stacks of [type id, quantity], one per type, with the number of rows (what the node's totals count; a container's own row is
   * not inside it). A search counts its matches only, as the totals do. `null` for a key that names no folder.
   */
  *stacksInside(key: string): Generator<void, { items: number; stacks: Array<[number, number]> } | null> {
    yield* this.prepare();
    const n = this.find(key);
    if (!n || !this.isFolder(n)) return null;
    const cols = this.cols, keep = this.keep;
    const byType = new Map<number, number>();
    let items = 0, k = 0;
    const stack: number[] = [];
    const seed = (rows: ArrayLike<number>): void => { for (let i = 0; i < rows.length; i++) stack.push(rows[i]!); };
    const nodes = [n];
    while (nodes.length) { // the nodes above the rows: owner, region, system, place, flag folder, container row
      const m = nodes.pop()!;
      if (m.kind === 'flag') seed(m.rows!);
      else if (m.kind === 'place') seed(this.rootRows.subarray(m.lo, m.hi));
      else if (m.kind === 'row') seed(this.childRows.subarray(this.childOffs[m.id]!, this.childOffs[m.id + 1]!));
      else for (const c of this.ensure(m)) nodes.push(c);
    }
    while (stack.length) { // every row and what it holds
      const r = stack.pop()!;
      if (keep === null || keep[r] === 1) {
        items++;
        byType.set(cols.typeId[r]!, (byType.get(cols.typeId[r]!) ?? 0) + cols.quantity[r]!);
      }
      for (let i = this.childOffs[r]!; i < this.childOffs[r + 1]!; i++) stack.push(this.childRows[i]!);
      if (++k % YIELD_EVERY === 0) yield;
    }
    return { items, stacks: [...byType] };
  }

  // ---- index and totals ----

  private *prepare(): Generator<void, void> {
    if (this.built) return;
    const cols = this.cols, n = cols.length, scope = this.scope, keep = this.keep;
    // Children of containers (CSR by parent row) and root-level rows by root (CSR by root index); rows ascend inside each list.
    const offs = new Int32Array(n + 1);
    const roffs = new Int32Array(cols.roots.length + 1);
    for (let r = 0; r < n; r++) {
      const p = cols.parent[r]!;
      if (keep && keep[r] === 0) { /* a row the search left out */ }
      else if (p >= 0) offs[p + 1]++; else if (!scope || scope[cols.holder[r]!] === 1) roffs[cols.root[r]! + 1]++;
      if ((r + 1) % YIELD_EVERY === 0) yield;
    }
    for (let i = 0; i < n; i++) offs[i + 1] += offs[i]!;
    for (let i = 0; i < cols.roots.length; i++) roffs[i + 1] += roffs[i]!;
    const kids = new Int32Array(offs[n]!), rootRows = new Int32Array(roffs[cols.roots.length]!);
    const cur = offs.slice(0, n), rcur = roffs.slice(0, cols.roots.length);
    for (let r = 0; r < n; r++) {
      const p = cols.parent[r]!;
      if (keep && keep[r] === 0) { /* a row the search left out */ }
      else if (p >= 0) kids[cur[p]!++] = r; else if (!scope || scope[cols.holder[r]!] === 1) rootRows[rcur[cols.root[r]!]!++] = r;
      if ((r + 1) % YIELD_EVERY === 0) yield;
    }
    // Subtree sums, self included: every row adds itself to its own chain of containers.
    const items = new Uint32Array(n), unpriced = new Uint32Array(n), value = new Float64Array(n), volume = new Float64Array(n);
    for (let r = 0; r < n; r++) {
      // a search counts its matches only: a row left out and a non-matching ancestor (kept for the path) add nothing, though a match adds itself to every ancestor
      if (keep && keep[r] !== 1) { if ((r + 1) % YIELD_EVERY === 0) yield; continue; }
      const v = cols.value[r]!;
      const own = rowVolume(cols.quantity[r]!, (cols.bits[r]! & BIT_SINGLETON) !== 0, cols.types.get(cols.typeId[r]!));
      const nan = Number.isNaN(v);
      for (let a = r, steps = 0; a >= 0 && steps < MAX_CHAIN; a = cols.parent[a]!, steps++) {
        items[a]++; volume[a] += own;
        if (nan) unpriced[a]++; else value[a] += v;
      }
      if ((r + 1) % YIELD_EVERY === 0) yield;
    }
    this.childOffs = offs; this.childRows = kids; this.rootOffs = roffs; this.rootRows = rootRows;
    this.subItems = items; this.subUnpriced = unpriced; this.subValue = value; this.subVolume = volume;
    this.built = true;
    this.top = null;
    this.epoch++;
  }

  private addSub(t: Totals, r: number): void {
    t.items += this.subItems[r]!; t.value += this.subValue[r]!; t.unpriced += this.subUnpriced[r]!; t.volume += this.subVolume[r]!;
  }
  /** Totals of what a container holds (itself left out). */
  private contents(r: number): Totals {
    const t = emptyTotals();
    for (let i = this.childOffs[r]!; i < this.childOffs[r + 1]!; i++) this.addSub(t, this.childRows[i]!);
    return t;
  }
  private hasKids(r: number): boolean { return this.childOffs[r + 1]! > this.childOffs[r]!; }

  // ---- nodes ----

  private topNode(): TNode {
    if (this.top) return this.top;
    const top = node('top', '', 0, '', 0, null);
    const runs: PlaceRun[] = [];
    const cols = this.cols;
    for (let ri = 0; ri < cols.roots.length; ri++) {
      const lo = this.rootOffs[ri]!, hi = this.rootOffs[ri + 1]!;
      if (this.mode === 'place') { if (lo < hi) runs.push({ root: ri, lo, hi, holder: -1 }); continue; }
      let s = lo; // rows of a root are in row order, so the rows of one holder form one run
      for (let i = lo + 1; i <= hi; i++) {
        if (i === hi || cols.holder[this.rootRows[i]!] !== cols.holder[this.rootRows[s]!]) {
          runs.push({ root: ri, lo: s, hi: i, holder: cols.holder[this.rootRows[s]!]! });
          s = i;
        }
      }
    }
    if (this.mode === 'place') this.groupPlaces(top, runs);
    else {
      const byHolder = new Map<number, PlaceRun[]>();
      for (const run of runs) { const l = byHolder.get(run.holder); if (l) l.push(run); else byHolder.set(run.holder, [run]); }
      const owners: TNode[] = [];
      for (const [holder, list] of byHolder) {
        const h = cols.holders.get(holder);
        const o = node('owner', childKey('', 'o', h?.ownerId ?? holder), 1, h?.name ?? NODE_TEXT.owner(holder), holder, top);
        this.groupPlaces(o, list);
        owners.push(o);
      }
      // the characters first, by name; the corporations after them in the order of the scope menu
      const rank = (o: TNode): number => cols.holders.get(o.id)?.corpRank ?? -1;
      owners.sort((a, b) => rank(a) - rank(b) || byLabel(a, b));
      this.setSet(top, owners);
    }
    this.top = top;
    return top;
  }

  /** Region > system > place under `parent` (places that lack a region or system directly under it, after the regions). */
  private groupPlaces(parent: TNode, runs: PlaceRun[]): void {
    const regions = new Map<number, TNode>(), systems = new Map<string, TNode>();
    const loose: TNode[] = [];
    for (const run of runs) {
      const root = this.cols.roots[run.root]!;
      const chain = placeChain(root);
      const place = (p: TNode): TNode => { // the place node under `p`
        const n = node('place', childKey(p.key, 'p', root.id), p.level + 1, root.label, root.id, p);
        n.lo = run.lo; n.hi = run.hi;
        if (root.kind === 'no_access') n.note = TREE_TEXT.noAccessTitle;
        for (let i = run.lo; i < run.hi; i++) this.addSub(n.totals, this.rootRows[i]!);
        return n;
      };
      if (chain.length === 1) { const n = place(parent); loose.push(n); addTotals(parent.totals, n.totals); continue; }
      const rp = chain[0]!, sp = chain[1]!;
      let region = regions.get(rp.n);
      if (!region) {
        region = node('region', childKey(parent.key, 'r', rp.n), parent.level + 1, this.ctx.regionName(rp.n), rp.n, parent);
        region.children = [];
        regions.set(rp.n, region);
      }
      const sk = `${rp.n}/${sp.n}`;
      let system = systems.get(sk);
      if (!system) {
        system = node('system', childKey(region.key, 's', sp.n), region.level + 1, this.ctx.systemName(sp.n), sp.n, region);
        system.children = [];
        systems.set(sk, system);
        region.children!.push(system);
      }
      const n = place(system);
      system.children!.push(n);
      for (const t of [system, region, parent]) addTotals(t.totals, n.totals);
    }
    const sorted = [...regions.values()].sort(byLabel);
    for (const r of sorted) {
      r.children!.sort(byLabel);
      this.setSet(r, r.children!);
      for (const s of r.children!) { s.children!.sort(byLabel); this.setSet(s, s.children!); }
    }
    loose.sort(byLabel);
    this.setSet(parent, [...sorted, ...loose]);
  }

  private setSet(parent: TNode, kids: TNode[]): void {
    parent.children = kids;
    kids.forEach((k, i) => { k.pos = i + 1; k.size = kids.length; });
  }

  /** Children of an open node, built once. */
  private ensure(n: TNode): TNode[] {
    if (n.children) return n.children;
    if (n.kind === 'place') this.setSet(n, this.flagFolders(n, this.rootRows.subarray(n.lo, n.hi)));
    else if (n.kind === 'row') this.setSet(n, this.flagFolders(n, this.childRows.subarray(this.childOffs[n.id]!, this.childOffs[n.id + 1]!)));
    else n.children = []; // a flag folder has no node list: see `childNode`
    return n.children!;
  }

  /** Groups rows by flag into folders. Only the member rows are kept; their order (folders first, then by value) is made when the folder is open. */
  private flagFolders(parent: TNode, rows: Int32Array): TNode[] {
    const cols = this.cols;
    const groups = new Map<number, { rows: Int32Array; at: number }>();
    const counts = new Map<number, number>();
    for (const r of rows) { const f = cols.flag[r]!; counts.set(f, (counts.get(f) ?? 0) + 1); }
    for (const [f, c] of counts) groups.set(f, { rows: new Int32Array(c), at: 0 });
    for (const r of rows) { const g = groups.get(cols.flag[r]!)!; g.rows[g.at++] = r; }
    const out: TNode[] = [];
    for (const [f, g] of groups) {
      let rest = g.rows;
      // a corporation's office: the office item is the folder `Office` itself and its divisions are its flag folders (no flag folder `Office` around an `Office` row)
      if (parent.kind === 'place' && cols.flags[f]?.office === true) {
        const offices = g.rows.filter((r) => this.hasKids(r));
        if (offices.length > 0) {
          for (const r of offices) out.push(this.officeNode(parent, r));
          rest = g.rows.filter((r) => !this.hasKids(r));
          if (rest.length === 0) continue;
        }
      }
      const n = node('flag', childKey(parent.key, 'f', f), parent.level + 1, cols.flags[f]?.label ?? NODE_TEXT.flag(f), f, parent);
      n.rows = rest;
      n.prefix = this.corpPrefix(parent, rest[0]!);
      for (const r of rest) this.addSub(n.totals, r);
      out.push(n);
    }
    return out.sort(byLabel);
  }

  /** `Corp: <name> · ` for a corporation's folder at the flag level in the tree by place, so two corporations' folders in one place can be told apart; else ''. */
  private corpPrefix(parent: TNode, row: number): string {
    if (this.mode !== 'place' || parent.kind !== 'place') return '';
    const h = this.cols.holders.get(this.cols.holder[row]!);
    return h?.corpRank === undefined ? '' : `${h.name} · `;
  }
  /** The node of a corporation's office item: the folder `Office`, its divisions below it. */
  private officeNode(parent: TNode, r: number): TNode {
    const n = this.rowNode(parent, r);
    n.label = this.cols.flags[this.cols.flag[r]!]?.label ?? n.label;
    n.prefix = this.corpPrefix(parent, r);
    if (n.prefix !== '') n.tip = NODE_TEXT.officeOf(this.cols.holders.get(this.cols.holder[r]!)!.name);
    return n;
  }

  /** The member rows of a flag folder in display order: containers and ships first, then by value, highest first, a missing value last, ties by row. */
  private sortedRows(n: TNode): Int32Array {
    const rows = n.rows!;
    if (n.sorted) return rows;
    const cols = this.cols, offs = this.childOffs, sub = this.subValue;
    const cmp = (a: number, b: number): number => {
      const fa = offs[a + 1]! > offs[a]!, fb = offs[b + 1]! > offs[b]!;
      if (fa !== fb) return fa ? -1 : 1;
      let av = fa ? sub[a]! : cols.value[a]!, bv = fb ? sub[b]! : cols.value[b]!;
      if (av !== av) av = -Infinity;
      if (bv !== bv) bv = -Infinity;
      if (av !== bv) return av > bv ? -1 : 1;
      return a - b;
    };
    rows.sort(cmp); // one native sort, no object per row; it cannot yield
    let folders = 0;
    while (folders < rows.length && this.hasKids(rows[folders]!)) folders++;
    n.folders = folders;
    n.sorted = true;
    return rows;
  }

  /** A node for the child at `pos` of a flag folder. Containers are kept (their children and counts live on the node); leaf nodes are built per call. */
  private childNode(n: TNode, pos: number): TNode {
    const r = this.sortedRows(n)[pos]!;
    const make = (): TNode => { const c = this.rowNode(n, r); c.pos = pos + 1; c.size = n.rows!.length; return c; };
    if (!this.hasKids(r)) return make();
    const cache = n.cache ??= new Map();
    let c = cache.get(pos);
    if (!c) cache.set(pos, c = make());
    return c;
  }

  /** The open container children of a flag folder, in position order. Only the first `folders` rows can be containers. */
  private openChildren(n: TNode): { pos: number; node: TNode }[] {
    if (n.openEpoch === this.epoch) return n.open;
    const rows = this.sortedRows(n), out: { pos: number; node: TNode }[] = [];
    for (let pos = 0; pos < n.folders; pos++) {
      if (this.isKeyOpen(childKey(n.key, 'i', this.cols.itemId[rows[pos]!]!, this.cols.holder[rows[pos]!]!), rows[pos]!)) out.push({ pos, node: this.childNode(n, pos) });
    }
    n.open = out; n.openEpoch = this.epoch;
    return out;
  }

  private rowNode(parent: TNode, r: number): TNode {
    const n = node('row', childKey(parent.key, 'i', this.cols.itemId[r]!, this.cols.holder[r]!), parent.level + 1, this.rowLabel(r), r, parent);
    if (this.hasKids(r)) n.totals = this.contents(r);
    return n;
  }
  private rowLabel(r: number): string {
    const t = this.cols.types.get(this.cols.typeId[r]!);
    const type = t ? t.name : NODE_TEXT.unknownType(this.cols.typeId[r]!);
    const custom = this.cols.names.get(r);
    return custom ? `${type} "${custom}"` : type;
  }

  private isFolder(n: TNode): boolean { return n.kind === 'row' ? this.hasKids(n.id) : n.kind !== 'top'; }
  private isOpen(n: TNode): boolean { return this.isFolder(n) && this.isKeyOpen(n.key, n.kind === 'row' ? n.id : undefined); }

  /** Number of visible rows in the subtree of `n`, `n` included. Cached per node until the next toggle. */
  private visible(n: TNode): number {
    if (n.vepoch === this.epoch) return n.vcount;
    let c = 1;
    if (n.kind === 'flag') {
      if (this.isOpen(n)) { c += this.sortedRows(n).length; for (const k of this.openChildren(n)) c += this.visible(k.node) - 1; } // a child counts itself, its open subtree is extra
    } else if (n.kind === 'top' || this.isOpen(n)) for (const k of this.ensure(n)) c += this.visible(k);
    n.vcount = c; n.vepoch = this.epoch;
    return c;
  }

  /** The rows of an open flag folder: its children by position, an open container followed by its own visible rows. Nodes are built for the window only. */
  private *collectFlag(n: TNode, skip: number, out: TreeRowOut[], limit: number): Generator<void, void> {
    const length = this.sortedRows(n).length;
    let p = 0;
    /** The children `[p, to)` that are not open containers. */
    const run = (to: number): void => {
      const len = to - p;
      if (skip >= len) skip -= len;
      else {
        for (let i = p + skip; i < to && out.length < limit; i++) out.push(this.rowOut(this.childNode(n, i)));
        skip = 0;
      }
      p = to;
    };
    for (const k of this.openChildren(n)) {
      run(k.pos);
      if (out.length >= limit) return;
      const cv = this.visible(k.node);
      if (skip >= cv) skip -= cv;
      else {
        if (skip === 0) out.push(this.rowOut(k.node)); else skip--;
        yield* this.collect(k.node, skip, out, limit);
        skip = 0;
      }
      p = k.pos + 1;
      if (out.length >= limit) return;
    }
    run(length);
  }

  /** Appends up to `limit` rows of the visible subtree of `n` (n itself left out) after skipping `skip`. */
  private *collect(n: TNode, skip: number, out: TreeRowOut[], limit: number): Generator<void, void> {
    if (n.kind === 'flag') return yield* this.collectFlag(n, skip, out, limit);
    for (const c of this.ensure(n)) {
      if (out.length >= limit) return;
      const cv = this.visible(c);
      if (skip >= cv) {
        skip -= cv;
        if (++this.ticks % YIELD_EVERY === 0) yield;
        continue;
      }
      if (skip === 0) out.push(this.rowOut(c)); else skip--;
      if (this.isOpen(c)) yield* this.collect(c, skip, out, limit);
      skip = 0;
    }
  }

  private rowOut(n: TNode): TreeRowOut {
    const folder = this.isFolder(n);
    const base = {
      key: n.key, level: n.level, setSize: n.size, posInSet: n.pos, folder, open: folder && this.isKeyOpen(n.key, n.kind === 'row' ? n.id : undefined), label: n.label,
      ...(n.tip === '' ? {} : { tip: n.tip }),
    };
    if (n.kind === 'row' && !folder) {
      const r = n.id, v = this.cols.value[r]!;
      return { ...base, meta: `${fmtInt(this.cols.quantity[r]!)} · ${Number.isNaN(v) ? fmtIsk(NaN) : `${fmtIsk(v)} ISK`}`, title: '', ps: this.cols.priceState[r]!, typeId: this.cols.typeId[r]!, variant: variantOf(this.cols, r) };
    }
    if (n.kind === 'row') { // a ship or a container: a folder that is an item shows its type's picture
      const d = describeTotals(n.totals, true);
      return { ...base, meta: n.prefix + d.meta, title: [n.note, d.title].filter(Boolean).join(' '), typeId: this.cols.typeId[n.id]!, variant: variantOf(this.cols, n.id) };
    }
    if (n.kind === 'owner') {
      const h = this.cols.holders.get(n.id);
      const d = describeTotals(n.totals, false);
      const old = h && h.dataAsOf !== null && this.ctx.time.now - h.dataAsOf > OLD_DATA_MS;
      return { ...base, meta: old ? `${d.meta} · ${NODE_TEXT.dataFrom(fmtTime(h.dataAsOf!, this.ctx.time))}` : d.meta, title: d.title };
    }
    const d = describeTotals(n.totals, true);
    return { ...base, meta: n.prefix + d.meta, title: [n.note, d.title].filter(Boolean).join(' ') };
  }

  /** The node with this key, found by walking the key path from the top. */
  private find(key: string): TNode | undefined {
    const parts = parseKey(key);
    if (!parts) return undefined;
    let cur = this.topNode();
    for (let i = 1; i <= parts.length; i++) {
      let next: TNode | undefined;
      if (cur.kind === 'flag') { // an item of a flag folder is looked up by (holder, item id), not by scanning the folder
        const p = parts[i - 1]!;
        next = p.kind === 'i' ? this.itemChild(cur, p.holder!, p.n) : undefined;
      } else {
        const want = buildKey(parts.slice(0, i));
        next = this.ensure(cur).find(c => c.key === want);
      }
      if (!next) return undefined;
      cur = next;
    }
    return cur;
  }

  /** The child of a flag folder that is the item `itemId` of `holder`, if the folder holds it. */
  private itemChild(fn: TNode, holder: number, itemId: number): TNode | undefined {
    const row = this.cols.findRow(holder, itemId);
    if (row < 0 || !this.holds(fn, row)) return undefined;
    const pos = this.sortedRows(fn).indexOf(row);
    return pos < 0 ? undefined : this.childNode(fn, pos);
  }

  /** True if `row` belongs in the flag folder `fn`: same flag, and the same container, or the same place (and owner) for a row at the top. */
  private holds(fn: TNode, row: number): boolean {
    const cols = this.cols, up = fn.parent!;
    if (cols.flag[row] !== fn.id) return false;
    if (up.kind === 'row') return cols.parent[row] === up.id;
    if (cols.parent[row]! >= 0 || cols.roots[cols.root[row]!]!.id !== up.id) return false;
    for (let a = up.parent; a; a = a.parent) if (a.kind === 'owner') return cols.holder[row] === a.id;
    return true;
  }

  private *openSubtree(from: TNode): Generator<void, void> {
    const stack = [from];
    let k = 0;
    while (stack.length) {
      const n = stack.pop()!;
      if (!this.isFolder(n)) continue;
      this.expand.set(n.key, true);
      if (n.kind === 'flag') { // only the containers below a flag folder are folders: no node for the other children
        this.sortedRows(n);
        for (let pos = 0; pos < n.folders; pos++) { stack.push(this.childNode(n, pos)); if (++k % YIELD_EVERY === 0) yield; }
      } else for (const c of this.ensure(n)) stack.push(c);
      if (++k % YIELD_EVERY === 0) yield;
    }
  }
}
