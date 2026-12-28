// The per-type price cache: memory only, never written to the Store. The estimate comes first and depth fills in:
// `request` reads the hub estimates of the asked types (one `getPack`, no ESI token), emits one
// `prices:changed` event for them, and only then queues their depth on lane 3; each type emits again when its depth lands, in arrival
// order. Depth waits for the estimate at most ESTIMATE_WAIT_MS (the host may take 30 s to download the table): then depth goes and
// the late estimate still lands. Depth is fresh until `freshUntil` (the later of its `expiresAt` and `fetchedAt` + DEPTH_REUSE_MS, 15 minutes): a request inside it asks nothing, and a type already in flight is
// not asked twice. An expired type is asked again on the next request (no timer of its own); a failed type only from FAILED_RETRY_MS
// after the failure, a `depth_too_large` type only from its page 1 `expiresAt`.
// The region read behind depth is kept per (region, type) for the same times, so a station in a region already read (`requestMarket`,
// or the hub after it) costs no call. Those reads hold whole books, so they are bounded: expired ones go when another read lands, and
// MAX_HELD_ORDERS caps the rest.
// The books of a trade hub come from the public order-book file (depthpack.ts) where it has them, and cost no call. The file is waited for together with
// the estimate, ESTIMATE_WAIT_MS at most from the start of its read; then the types without a book are read from ESI. A file that lands later still fills
// the types that have no fresh book, and withdraws their calls that wait. A held book is replaced by a file only when the request asks for a newer one and
// the file came in time, and never by a file older than the book.
import type { Clock } from './bucket.js';
import type { Timer } from './gateway.js';

/** How long depth waits for the estimate read before it goes anyway. */
export const ESTIMATE_WAIT_MS = 3_000;
/** How long read depth is reused whatever its ESI `expiresAt` says (30-300 s): Review and the buy table ask again on every entry and redraw. */
export const DEPTH_REUSE_MS = 15 * 60_000;
/** How long a type whose depth call failed waits before a request asks it again. */
export const FAILED_RETRY_MS = 60_000;
/** The orders kept in region reads for reuse. A project of several hundred types at some 500 orders each fits, so another
 *  station of that region still costs no call; past it the oldest read goes and is asked again only for another station
 *  (priced rows keep their own depth in their cells). */
export const MAX_HELD_ORDERS = 200_000;
import { WITHDRAWN, fetchRegion, stationDepth } from './depth.js';
import type { Depth, DepthLane, DepthResult, Market, RegionResult } from './depth.js';
import { DepthPackReader } from './depthpack.js';
import type { DepthFile, DepthPackPort } from './depthpack.js';
import { HUBS, HubEstimates, hubOf } from './hubs.js';
import type { BuyOnly, Estimate, EstimateFailure, EstimateReason, Hub, HubKey, HubPort } from './hubs.js';

/**
 * `queued`: asked for, nothing known yet; `estimate`: the hub estimate (depth may be on its way, see `pending`); `depth`: an unexpired
 * ladder; `failed`: the last depth call failed (`error`), the estimate, if any, stays; `none`: no price (see `estimateReason`).
 */
export type PriceState = 'queued' | 'estimate' | 'depth' | 'failed' | 'none';

export interface PriceCell {
  typeId: number;
  state: PriceState;
  /** True while the estimate read or a depth fetch for this type runs. */
  pending: boolean;
  estimate?: Estimate;
  estimateReason?: EstimateReason;
  /** Set with `estimateReason: 'estimate_missing'` when the hub row has no sell: its buy and volumes. Not the type's price. */
  buyOnly?: BuyOnly;
  /** Set with `estimateReason: 'estimate_failed'`: the host's error code and, when it names one, the time it tries again. */
  estimateError?: EstimateFailure;
  depth?: Depth;
  /**
   * `depth_too_large`: past MAX_PAGES, the estimate stays; `no_sell_orders`: the unexpired depth holds no hub sell order, so
   * there is no price and the estimate, if any, is shown for reference only. Present only while the state is `depth`.
   */
  depthReason?: 'depth_too_large' | 'no_sell_orders';
  error?: { code: string; at: string };
}

/**
 * One type at a market other than through the hub estimate (`requestMarket`). `depth` may be past its `expiresAt` (its age is
 * `fetchedAt`); an empty side of it means no order there now. `depth_too_large` and `error` are as on `PriceCell`.
 */
export interface MarketCell {
  typeId: number;
  pending: boolean;
  depth?: Depth;
  depthReason?: 'depth_too_large';
  error?: { code: string; at: string };
}

/** `holdUntil`: epoch ms before which a request does not ask the type's depth again (failure and depth_too_large backoff). `filing`: how many requests wait for the order-book file for it. */
type Held = Omit<PriceCell, 'state' | 'pending'> & { reading: boolean; fetching: boolean; filing: number; holdUntil?: number };
type HeldMarket = Omit<MarketCell, 'pending'> & { fetching: boolean; filing: number; holdUntil?: number };
type Asked = readonly (readonly [number, Held | HeldMarket])[];

/** A region read as it came: `at` when it landed, `until` the epoch ms it is reused to (its expiry, or the retry time of a failure). */
interface RegionRead { result: RegionResult; at: number; until: number }
/** A region read that is out. `waiting`: the cells that want it, each with what ends its wait when the file has served it; with none left the read is withdrawn. */
interface RegionFlight { read: Promise<RegionRead>; waiting: Map<Held | HeldMarket, () => void>; ctrl: AbortController }
/** The order-book file of one hub: `since` is when the read of it that is out now began, `out` how many requests wait for it. */
interface FileSource { reader: DepthPackReader; since: number; out: number }

export type PricesChanged = (typeIds: readonly number[]) => void;

/** `newer`: take a newer order-book file, when there is one. Only entering Review, Re-price and the Refresh buttons ask for it: the books a view shows stay else. */
export interface RequestOptions { newer?: boolean }

export interface PriceCacheDeps {
  gateway: DepthLane;
  /** The host's `data` namespace; absent in a developer-folder install. */
  data?: HubPort & DepthPackPort;
  clock: Clock;
  timer: Timer;
  characterId: number;
  hub?: HubKey;
}

/** The epoch ms until which a depth read is fresh: its `expiresAt`, or DEPTH_REUSE_MS after it was read, whichever is later. */
export const freshUntil = (d: Pick<Depth, 'fetchedAt' | 'expiresAt'>): number => {
  const read = Date.parse(d.fetchedAt);
  return Number.isNaN(read) ? Date.parse(d.expiresAt) : Math.max(Date.parse(d.expiresAt), read + DEPTH_REUSE_MS);
};
const expired = (d: Depth, now: number): boolean => now >= freshUntil(d);
const fresh = (h: Held | HeldMarket, now: number): boolean => h.depth !== undefined && !expired(h.depth, now);
const due = (h: Held | HeldMarket, now: number): boolean =>
  !h.fetching && !fresh(h, now) && !(h.holdUntil !== undefined && now < h.holdUntil);
const marketKey = (m: Market, typeId: number): string => `${m.region}:${m.station}:${typeId}`;

function stateOf(h: Held, now: number): PriceState {
  if (h.depth && !expired(h.depth, now)) return 'depth';
  if (h.error) return 'failed';
  if (h.estimate) return 'estimate';
  if (h.reading) return 'queued';
  return 'none';
}

/** How old the shown price is: from the depth's `fetchedAt` when depth is shown, else from the estimate's `asOf`; null with no price. */
export function ageMs(cell: PriceCell, now: number): number | null {
  if (cell.state === 'depth' && cell.depth) return now - Date.parse(cell.depth.fetchedAt);
  if (cell.estimate) return now - Date.parse(cell.estimate.asOf);
  return null;
}

export class PriceCache {
  private readonly cells = new Map<number, Held>();
  private readonly listeners = new Set<PricesChanged>();
  /** The estimate reads in flight, per type. */
  private readonly reads = new Map<number, Promise<void>>();
  private estimates: HubEstimates;
  /** The last region read, or the one in flight, per `region:type`. */
  private readonly regions = new Map<string, RegionRead | RegionFlight>();
  /** The order-book file per hub: a hub left and taken again keeps its own. */
  private readonly files = new Map<HubKey, FileSource>();
  private readonly markets = new Map<string, HeldMarket>();
  private hub;

  constructor(private readonly deps: PriceCacheDeps) {
    this.hub = hubOf(deps.hub ?? 'jita');
    this.estimates = new HubEstimates(deps.data, this.hub);
  }

  /**
   * The Settings hub, known once the store opens (boot builds the cache before that). Another hub drops the hub cells and the estimate
   * reads, which belong to the old one; region and station reads are keyed by market and stay.
   */
  useHub(key: HubKey): void {
    if (key === this.hub.key) return;
    this.hub = hubOf(key);
    this.estimates = new HubEstimates(this.deps.data, this.hub);
    const dropped = [...this.cells.keys()];
    this.cells.clear();
    this.reads.clear();
    // The dropped types are unsettled again: tell the listeners, so a progress line counts n of M afresh instead of showing the old hub's numbers.
    if (dropped.length > 0) this.emit(dropped);
  }

  /** Listens to `prices:changed`; returns the function that stops listening. */
  on(fn: PricesChanged): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  /** A snapshot of one type's cell with its state now, or undefined when the type was never asked for. */
  cell(typeId: number): PriceCell | undefined {
    const h = this.cells.get(typeId);
    if (!h) return undefined;
    const { reading, fetching, filing, holdUntil: _hold, ...rest } = h;
    const state = stateOf(h, this.deps.clock.now());
    if (rest.depthReason === 'no_sell_orders' && state !== 'depth') delete rest.depthReason;
    return { ...rest, state, pending: reading || fetching || filing > 0 };
  }

  /** Prices the types: the estimate first, then depth. Resolves when every fetch this call started has landed. Never rejects. */
  async request(typeIds: readonly number[], o: RequestOptions = {}): Promise<void> {
    await Promise.all((await this.start(typeIds, o)).map((t) => this.fill(t)));
  }

  /**
   * Like `request`, but resolves once the estimates are in (at most ESTIMATE_WAIT_MS) and has only started depth: each type's depth
   * lands later and emits `prices:changed` as usual. Never rejects.
   */
  async requestQuick(typeIds: readonly number[], o: RequestOptions = {}): Promise<void> {
    for (const t of await this.start(typeIds, o)) void this.fill(t).catch(() => { /* a failed fill stays in its cell */ });
  }

  /**
   * How many of the types are settled, of how many asked: a type is settled when nothing is pending for it and its state is `depth`,
   * `failed` or `none`, or its depth is too large (the estimate stays). A type never asked for is not settled.
   */
  settledCount(typeIds: readonly number[]): { n: number; m: number } {
    const ids = [...new Set(typeIds)];
    let n = 0;
    for (const t of ids) {
      const c = this.cell(t);
      if (c && !c.pending && (c.state === 'depth' || c.state === 'failed' || c.state === 'none' || c.depthReason === 'depth_too_large')) n++;
    }
    return { n, m: ids.length };
  }

  /**
   * How many of the types have had their depth read land in this round, of how many asked: a type counts when nothing is pending for it
   * and it holds a depth (expired or not), an error, a too-large or no-sell-orders reason, or the state `none`. Unlike `settledCount`
   * it does not drop a type whose depth has since expired: nothing asks that type again, so the "n of m" line must not fall back with it.
   * `settledCount` keeps that meaning for the waits that count re-reads of expired depth (depth older than `freshUntil`, not past its ESI `expiresAt`).
   * `current` leaves out every type a request would read now (no depth yet, or a depth, error or reason past its hold): a first plan
   * asks those, and its count must not fall when the read starts.
   */
  readCount(typeIds: readonly number[], current = false): { n: number; m: number } {
    const ids = [...new Set(typeIds)];
    let n = 0;
    for (const t of ids) {
      const c = this.cell(t);
      if (!c || c.pending || (current && due(this.cells.get(t)!, this.deps.clock.now()))) continue;
      if (c.depth !== undefined || c.error !== undefined || c.depthReason !== undefined || c.state === 'none') n++;
    }
    return { n, m: ids.length };
  }

  /** The shared first half of `request` and `requestQuick`: starts the estimate reads and takes the books of the file, waits for both, returns the types whose depth is still due. */
  private async start(typeIds: readonly number[], o: RequestOptions): Promise<number[]> {
    const ids = [...new Set(typeIds)];
    for (const t of ids) if (!this.cells.has(t)) this.cells.set(t, { typeId: t, reading: false, fetching: false, filing: 0 });
    // The cells this call asked for: another hub drops them, and what was started for them must not reach the new ones.
    const asked = ids.map((t) => [t, this.cells.get(t)!] as const);
    const toRead = ids.filter((t) => !this.reads.has(t));
    if (toRead.length > 0) {
      const read = this.readEstimates(toRead);
      for (const t of toRead) this.reads.set(t, read);
    }
    // A type whose estimate another request is reading waits for it too: depth goes after the estimate, or after ESTIMATE_WAIT_MS.
    await Promise.all([this.bounded(Promise.all(ids.map((t) => this.reads.get(t))), ESTIMATE_WAIT_MS), this.fromFile(this.hub, asked, o)]);
    const now = this.deps.clock.now();
    return asked.filter(([t, h]) => this.cells.get(t) === h && due(h, now)).map(([t]) => t);
  }

  /** Depth of the types at one station, with no estimate. Resolves when every fetch this call started has landed. Never rejects. */
  async requestMarket(market: Market, typeIds: readonly number[], o: RequestOptions = {}): Promise<void> {
    const asked = [...new Set(typeIds)].map((t) => {
      const key = marketKey(market, t);
      let h = this.markets.get(key);
      if (!h) this.markets.set(key, (h = { typeId: t, fetching: false, filing: 0 }));
      return [t, h] as const;
    });
    const hub = HUBS.find((x) => x.region === market.region && x.station === market.station);
    if (hub) await this.fromFile(hub, asked, o);
    const now = this.deps.clock.now();
    await Promise.all(asked.map(async ([t, h]) => {
      if (due(h, now) && await this.load(h, market, t)) this.emit([t]);
    }));
  }

  /**
   * Puts the books of the hub's file on the asked cells. Resolves when they are there or when the file has nothing, at most ESTIMATE_WAIT_MS after the read
   * of the file began (a request that joins a read already out waits only for the rest). A file that lands after that fills only cells without a fresh book.
   */
  private async fromFile(hub: Hub, asked: Asked, o: RequestOptions): Promise<void> {
    const now = this.deps.clock.now();
    const wanting = asked.filter(([, h]) => !fresh(h, now));
    if (this.deps.data === undefined || (wanting.length === 0 && o.newer !== true)) return;
    let src = this.files.get(hub.key);
    if (!src) this.files.set(hub.key, (src = { reader: new DepthPackReader(this.deps.data, hub, this.deps.clock), since: 0, out: 0 }));
    if (src.out++ === 0) src.since = now;
    for (const [, h] of wanting) h.filing++;
    const from = src;
    let late = false;
    const landed = from.reader.snapshot(o).then((file) => {
      from.out--;
      if (file) this.take(file, hub, asked, o.newer === true && !late);
    });
    await this.bounded(landed, Math.max(0, from.since + ESTIMATE_WAIT_MS - now));
    late = true;
    for (const [, h] of wanting) h.filing--;
  }

  /** The books of the file for the cells that may have them (`replace`: also those with an older book); a call that waits for such a cell is withdrawn. */
  private take(file: DepthFile, hub: Hub, asked: Asked, replace: boolean): void {
    const now = this.deps.clock.now(), asOf = Date.parse(file.asOf);
    const changed: number[] = [];
    for (const [t, h] of asked) {
      const own = this.cells.get(t) === h;
      if (!own && this.markets.get(marketKey(hub, t)) !== h) continue; // the hub changed meanwhile: the cell is dropped
      if (h.depth !== undefined && (Date.parse(h.depth.fetchedAt) >= asOf || (!replace && fresh(h, now)))) continue;
      // A region read held from later than the file has this station too: the cell takes it, without a call.
      const read = this.regions.get(`${hub.region}:${t}`);
      if (!fresh(h, now) && read !== undefined && 'result' in read && read.result.ok && now < read.until && Date.parse(read.result.book.fetchedAt) > asOf) continue;
      const depth = file.take(hub, t);
      if (depth === undefined) continue;
      h.depth = depth;
      delete h.error;
      delete h.holdUntil;
      if (own && depth.ladder.length === 0) h.depthReason = 'no_sell_orders'; else delete h.depthReason;
      this.leave(h, `${hub.region}:${t}`);
      changed.push(t);
    }
    if (changed.length > 0) this.emit(changed);
  }

  /** The cell has its book: it waits no longer for the region read, which is withdrawn when no other cell wants it (a call already out ends on its own). */
  private leave(h: Held | HeldMarket, key: string): void {
    const flight = this.regions.get(key);
    if (flight === undefined || !('read' in flight)) return;
    const end = flight.waiting.get(h);
    if (end === undefined) return;
    flight.waiting.delete(h);
    h.fetching = false;
    end();
    if (flight.waiting.size > 0) return;
    this.regions.delete(key); // a later request reads anew
    flight.ctrl.abort();
  }

  /** A snapshot of one type at one market, or undefined when it was never asked for there. */
  marketCell(market: Market, typeId: number): MarketCell | undefined {
    const h = this.markets.get(marketKey(market, typeId));
    if (!h) return undefined;
    const { fetching, filing, holdUntil: _hold, ...rest } = h;
    return { ...rest, pending: fetching || filing > 0 };
  }

  /** Waits for `p` at most `ms`; the limit's timer is cleared when `p` wins. */
  private async bounded(p: Promise<unknown>, ms: number): Promise<void> {
    let handle: unknown;
    const limit = new Promise<void>((resolve) => { handle = this.deps.timer.set(resolve, ms); });
    try { await Promise.race([p, limit]); } finally { this.deps.timer.clear(handle); }
  }

  private async readEstimates(typeIds: readonly number[]): Promise<void> {
    const asked = typeIds.map((t) => [t, this.cells.get(t)!] as const);
    for (const [, h] of asked) h.reading = true;
    const got = await this.estimates.read(typeIds);
    for (const [t, h] of asked) {
      // The hub changed while this read was out: the cell, and the entry in `reads`, are no longer its own.
      if (this.cells.get(t) !== h) continue;
      h.reading = false;
      this.reads.delete(t);
      const e = got.prices.get(t)!;
      if (typeof e === 'string') { delete h.estimate; h.estimateReason = e; } else { h.estimate = e; delete h.estimateReason; }
      const buyOnly = got.buyOnly?.get(t);
      if (buyOnly) h.buyOnly = buyOnly; else delete h.buyOnly;
      if (e === 'estimate_failed' && got.failure) h.estimateError = { ...got.failure }; else delete h.estimateError;
    }
    this.emit(typeIds);
  }

  private async fill(typeId: number): Promise<void> {
    const h = this.cells.get(typeId)!;
    if (!await this.load(h, this.hub, typeId)) return;
    if (h.depth && h.depth.ladder.length === 0) h.depthReason = 'no_sell_orders';
    this.emit([typeId]);
  }

  /** Reads the region (or reuses its read) and puts the station's outcome on `h`; false when the file served the cell meanwhile. */
  private async load(h: Held | HeldMarket, market: Market, typeId: number): Promise<boolean> {
    h.fetching = true;
    const read = await this.region(market.region, typeId, h);
    if (read === null) return false;
    h.fetching = false;
    // Only a due cell is read, so a fresh book here is the file's, landed in the same step: it stays.
    if (fresh(h, this.deps.clock.now())) return true;
    let { at, until } = read;
    const r: DepthResult = read.result.ok ? stationDepth(read.result.book, market.station) : read.result;
    if (read.result.ok && !r.ok) {
      // A bad order at this station: the read is not reused past the retry time.
      at = this.deps.clock.now();
      until = at + FAILED_RETRY_MS;
      read.until = Math.min(read.until, until);
    }
    if (r.ok) {
      h.depth = r.depth;
      delete h.depthReason;
      delete h.error;
      delete h.holdUntil;
    } else if ('reason' in r) {
      delete h.depth;
      h.depthReason = r.reason;
      delete h.error;
      h.holdUntil = until;
    } else {
      // The depth held before stays (with its age); `error` says the last read failed.
      h.error = { code: r.error, at: new Date(at).toISOString() };
      h.holdUntil = until;
    }
    return true;
  }

  /** The region read for the cell `h`: the held one, the one that is out, or a new one; null when the file served the cell first. */
  private async region(region: number, typeId: number, h: Held | HeldMarket): Promise<RegionRead | null> {
    const key = `${region}:${typeId}`;
    const held = this.regions.get(key);
    if (held !== undefined && 'result' in held && this.deps.clock.now() < held.until) return held;
    const flight = held !== undefined && 'read' in held ? held : this.fly(region, typeId, key);
    const served = new Promise<null>((resolve) => { flight.waiting.set(h, () => { resolve(null); }); });
    return Promise.race([flight.read, served]);
  }

  private fly(region: number, typeId: number, key: string): RegionFlight {
    const ctrl = new AbortController();
    const read = fetchRegion(this.deps.gateway, this.deps.clock, this.deps.characterId, region, typeId, ctrl.signal).then((result) => {
      const at = this.deps.clock.now();
      const until = result.ok ? freshUntil(result.book) : 'reason' in result ? Date.parse(result.expiresAt) : at + FAILED_RETRY_MS;
      const landed: RegionRead = { result, at, until };
      // A read nobody waited for any more is kept when it came all the same, unless a later one has its place.
      const place = this.regions.get(key);
      if (place === flight || (place === undefined && !('error' in result && result.error === WITHDRAWN))) this.keep(key, landed);
      return landed;
    });
    const flight: RegionFlight = { read, waiting: new Map(), ctrl };
    this.regions.set(key, flight);
    return flight;
  }

  /** Stores a landed read, drops the expired ones, then the oldest landed past MAX_HELD_ORDERS (a failure counts as one). */
  private keep(key: string, read: RegionRead): void {
    this.regions.delete(key);
    this.regions.set(key, read);
    const weight = (r: RegionRead): number => (r.result.ok ? Math.max(1, r.result.book.orders.length) : 1);
    const now = this.deps.clock.now();
    let held = 0;
    for (const [k, v] of this.regions) {
      if ('read' in v) continue;
      if (k !== key && now >= v.until) this.regions.delete(k);
      else held += weight(v);
    }
    for (const [k, v] of this.regions) {
      if (held <= MAX_HELD_ORDERS) break;
      if ('read' in v || k === key) continue;
      this.regions.delete(k);
      held -= weight(v);
    }
  }

  private emit(typeIds: readonly number[]): void {
    for (const fn of this.listeners) {
      try { fn(typeIds); } catch { /* a listener's fault stays with the listener */ }
    }
  }
}
