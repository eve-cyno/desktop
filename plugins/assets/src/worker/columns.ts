// The column set of the list Worker: one typed array per column, 43 bytes per row, plus the side tables.
// Rows of a holder are one contiguous segment sorted by item id. Pure; no I/O. Methods that take page data never throw: they return false.
import { flagLabel } from '../logic/flags.js';
import type { PlaceKind } from '../logic/places.js';
import type { HolderChunkMsg, HolderMsg } from './protocol.js';

/** itemId 8 + typeId 4 + quantity 8 + holder 2 + root 4 + flag 2 + parent 4 + value 8 + priceState 1 + bits 1 + depth 1. */
export const BYTES_PER_ROW = 43;
/** Bits of the `bits` column. */
export const BIT_SINGLETON = 1;
export const BIT_COPY = 2;
export const BIT_ATTENTION = 4;
export const BIT_HIDDEN = 8;

export interface RootEntry { id: number; kind: PlaceKind; label: string; systemId: number | null; regionId: number | null; rank: number }
/** `label` is the display text (`Ship hangar`), made from the ESI flag name when the chunk arrives; grid, tree and search all read it. */
export interface FlagEntry {
  label: string; rank: number;
  /** The ESI flag is `OfficeFolder`: a corporation's office (the tree shows the office item as the folder). */
  office?: true;
}
export type HolderEntry = HolderMsg;
export interface TypeEntry { name: string; group: string | null; category: string | null; /** the SDE category id, when the pack has it (the kind of picture) */ categoryId?: number | null; volume: number | null; packaged: number | null; rank: number }
export interface Segment { holder: number; start: number; end: number }

export class ColumnSet {
  itemId: Float64Array;
  typeId: Int32Array;
  quantity: Float64Array;
  holder: Uint16Array;
  /** Index into `roots`. */
  root: Int32Array;
  /** Index into `flags`. */
  flag: Uint16Array;
  /** Row index of the container, or -1. */
  parent: Int32Array;
  /** NaN = no value. */
  value: Float64Array;
  priceState: Uint8Array;
  bits: Uint8Array;
  depth: Uint8Array;
  length = 0;
  capacity = 0;

  readonly roots: RootEntry[] = [];
  readonly flags: FlagEntry[] = [];
  readonly holders = new Map<number, HolderEntry>();
  /** Custom names by row; sparse. */
  names = new Map<number, string>();
  types: ReadonlyMap<number, TypeEntry> = new Map();
  /** In row order; the rows of one holder are `[start, end)`. */
  segments: Segment[] = [];

  private readonly rootByRef = new Map<number, number>();
  /** Per holder in load: rows whose container was not loaded yet, as [row, locationId] pairs. */
  private pending = new Map<number, [number, number][]>();

  /** `capacity` is allocated exactly. The engine reserves the announced row count the same way (`reserveExact`), so a load that keeps to its announcement never doubles. */
  constructor(capacity = 0) {
    this.itemId = new Float64Array(capacity); this.typeId = new Int32Array(capacity); this.quantity = new Float64Array(capacity);
    this.holder = new Uint16Array(capacity); this.root = new Int32Array(capacity); this.flag = new Uint16Array(capacity);
    this.parent = new Int32Array(capacity); this.value = new Float64Array(capacity); this.priceState = new Uint8Array(capacity);
    this.bits = new Uint8Array(capacity); this.depth = new Uint8Array(capacity);
    this.capacity = capacity;
  }

  /** Bytes of the column arrays at the current capacity. */
  allocatedBytes(): number { return this.capacity * BYTES_PER_ROW; }

  /** Makes room for at least `n` rows. Growth that nobody announced doubles (from 16 rows up), so a stream of chunks costs a few copies. */
  reserve(n: number): void {
    if (n <= this.capacity) return;
    let cap = Math.max(this.capacity, 16);
    while (cap < n) cap *= 2;
    this.resize(cap);
  }

  /** Makes room for exactly `n` rows when the set is smaller: the row count is known, so 43 bytes per row is all that is allocated. */
  reserveExact(n: number): void {
    if (n > this.capacity) this.resize(n);
  }

  private resize(cap: number): void {
    this.itemId = grow(this.itemId, cap); this.typeId = grow(this.typeId, cap); this.quantity = grow(this.quantity, cap);
    this.holder = grow(this.holder, cap); this.root = grow(this.root, cap); this.flag = grow(this.flag, cap);
    this.parent = grow(this.parent, cap); this.value = grow(this.value, cap); this.priceState = grow(this.priceState, cap);
    this.bits = grow(this.bits, cap); this.depth = grow(this.depth, cap);
    this.capacity = cap;
  }

  setHolder(h: HolderEntry): void { this.holders.set(h.idx, h); }
  setTypes(types: ReadonlyMap<number, TypeEntry>): void { this.types = types; }

  /** Adds or replaces a root by id; its index in `roots` (and so the `root` column) does not change. */
  setRoot(r: RootEntry): number {
    const at = this.rootByRef.get(r.id);
    if (at !== undefined) { this.roots[at] = r; return at; }
    return this.addRoot(r);
  }
  rootIndex(id: number): number { return this.rootByRef.get(id) ?? -1; }

  /** Appends the rows of a chunk to the segment of its holder. False, with no change, if the chunk does not fit (see below). */
  appendChunk(c: HolderChunkMsg): boolean {
    const n = c.itemId.length;
    const seg = this.segment(c.holder);
    if (seg && seg !== this.segments[this.segments.length - 1]) return false; // a holder loads in one run, at the tail
    if (n === 0) return true;
    const flagCount = this.flags.length + c.flagNames.length;
    let prev = seg ? this.itemId[seg.end - 1] : -Infinity;
    for (let i = 0; i < n; i++) {
      if (!(c.itemId[i] > prev)) return false; // sorted by item id, no duplicates
      prev = c.itemId[i];
      if (c.flag[i] >= flagCount) return false;
    }
    // The page sends ESI names (`ShipHangar`); the table keeps the display label. A name with a space is a label already and stays.
    c.flagNames.forEach((name, i) => {
      const given = c.flagLabels?.[i];
      this.flags.push({ label: given ? given : name.includes(' ') ? name : flagLabel(name), rank: 0, ...(name === 'OfficeFolder' ? { office: true as const } : {}) });
    });

    const base = this.length;
    this.reserve(base + n);
    const lost: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      const r = base + i;
      this.itemId[r] = c.itemId[i]; this.typeId[r] = c.typeId[i]; this.quantity[r] = c.quantity[i];
      this.holder[r] = c.holder; this.flag[r] = c.flag[i]; this.value[r] = NaN; this.priceState[r] = 0;
      this.bits[r] = c.bits[i]; this.depth[r] = c.depth[i];
      this.root[r] = this.rootFor(c.rootId[i]);
    }
    this.length = base + n;
    if (seg) seg.end = base + n; else this.segments.push({ holder: c.holder, start: base, end: base + n });
    const start = (seg ?? this.segments[this.segments.length - 1]).start;
    for (let i = 0; i < n; i++) {
      const r = base + i, loc = c.locationId[i];
      if (loc === c.rootId[i]) { this.parent[r] = -1; continue; }
      const p = this.search(start, base + n, loc);
      this.parent[r] = p;
      if (p < 0) lost.push([r, loc]);
    }
    if (lost.length) { const old = this.pending.get(c.holder); if (old) old.push(...lost); else this.pending.set(c.holder, lost); }
    for (const [i, name] of c.names) this.names.set(base + i, name);
    return true;
  }

  /** Ends the load of a holder: resolves the parents that sorted after their children. Rows with no container among the loaded rows keep -1. */
  finishHolder(holder: number): void {
    this.settleHolder(holder);
    this.pending.delete(holder);
  }

  /** Resolves the parents found so far for a holder that is still loading, and keeps the rest pending for the chunks to come. */
  settleHolder(holder: number): void {
    const lost = this.pending.get(holder);
    const seg = this.segment(holder);
    if (!lost || !seg) return;
    for (const [r, loc] of lost) this.parent[r] = this.search(seg.start, seg.end, loc);
  }

  segment(holder: number): Segment | undefined { return this.segments.find(s => s.holder === holder); }

  /** Row of `itemId` inside the segment of `holder` (binary search), or -1. */
  findRow(holder: number, itemId: number): number {
    const seg = this.segment(holder);
    return seg ? this.search(seg.start, seg.end, itemId) : -1;
  }

  parentOf(row: number): number { return this.parent[row]; }

  /** Removes the rows of a holder; later rows move up. The holder table entry stays. False for a holder with no rows. */
  dropHolder(holder: number): boolean {
    const at = this.segments.findIndex(s => s.holder === holder);
    this.pending.delete(holder);
    if (at < 0) return false;
    const { start, end } = this.segments[at];
    const cut = end - start, len = this.length;
    for (const a of [this.itemId, this.typeId, this.quantity, this.holder, this.root, this.flag, this.parent, this.value, this.priceState, this.bits, this.depth]) {
      a.copyWithin(start, end, len);
    }
    this.length = len - cut;
    for (let r = start; r < this.length; r++) if (this.parent[r] >= 0) this.parent[r] -= cut; // a parent is in the same holder, so it moved too
    this.segments.splice(at, 1);
    for (let i = at; i < this.segments.length; i++) { this.segments[i].start -= cut; this.segments[i].end -= cut; }
    const names = new Map<number, string>();
    for (const [r, name] of this.names) {
      if (r < start) names.set(r, name); else if (r >= end) names.set(r - cut, name);
    }
    this.names = names;
    for (const lost of this.pending.values()) for (const p of lost) if (p[0] >= end) p[0] -= cut;
    return true;
  }

  private addRoot(r: RootEntry): number {
    this.roots.push(r);
    this.rootByRef.set(r.id, this.roots.length - 1);
    return this.roots.length - 1;
  }
  private rootFor(id: number): number {
    return this.rootByRef.get(id) ?? this.addRoot({ id, kind: 'unknown', label: '', systemId: null, regionId: null, rank: 0 });
  }
  /** Binary search of an item id in rows [lo, hi), which are sorted ascending. */
  private search(lo: number, hi: number, itemId: number): number {
    hi--;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1, v = this.itemId[mid];
      if (v === itemId) return mid;
      if (v < itemId) lo = mid + 1; else hi = mid - 1;
    }
    return -1;
  }
}

function grow<T extends Float64Array | Int32Array | Uint16Array | Uint8Array>(a: T, cap: number): T {
  const b = new (a.constructor as new (n: number) => T)(cap);
  b.set(a);
  return b;
}
