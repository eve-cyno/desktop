// The prices a re-price plans with: the price cache's cells for the types of the project's plan, my market's cells
// when the new basis is my market, and the public fee reads. Track's own live read carries no prices, so without these a re-priced plan
// has no cost and the card would keep the old basis's sum as if current.
//
// The Home market of a basis: the structure reader for a structure Home, the market read for a station or another hub, the
// cache's own cells for a Home at the Settings hub; a Home at the basis hub is read by no one (it is the hub).
//
// Every read is bounded, all by one shared end: with a progress count (`progress`, the gateway's answered calls) the reads
// are waited on while the gateway answers, and ended when REPRICE_STALL_MS (`timeoutMs`) pass with no answer landing or REPRICE_MAX_MS
// pass in all; with no progress count, after REPRICE_STALL_MS. After a reload a plan's types are read cold at the 1/s public share and the
// gateway serves its lanes in order, so a fixed 30 s bound refused re-prices whose reads were still landing. What has not landed at the
// end is taken as it is. A market cell still reading or failed then stays so, and the re-price refuses by name (track/input.ts
// market_unavailable) instead of pricing that type at hub numbers.
//
// The Home market, the volumes for hauling and the fee reads are named in `missing` when they did not land before the bound's end
// or failed; the re-price then refuses (track/replan.ts reads_missing) and never stores a cost made without them. Lasting answers still
// price as Create would: a type whose body has no usable volume prices unhauled (plan line 397); a structure Home that cannot be read for a
// lasting reason (no_scope, no_character, no_access, gone, too_large) is Home off (plan line 475); a settled Home cell with no orders falls
// back to the hub. Only the plan's own types refuse: a formula to buy whose own read did not land is named in `formulasUnread` and stays
// unpriced, and the re-price goes on. A fee index conflict between profiles is named in `feesRefused` with the fee code's own text.
import type { Live } from '../plan/snapshots.js';
import { counted } from '../plural.js';
import { indicesFor } from '../plan/fees.js';
import type { IndexProfile } from '../plan/fees.js';
import { homeIsHub } from '../prices/basis.js';
import type { Basis } from '../prices/basis.js';
import { freshUntil } from '../prices/cache.js';
import type { MarketCell, PriceCell, RequestOptions } from '../prices/cache.js';
import type { Market } from '../prices/depth.js';
import type { AdjustedPrices, CostIndices, FeeRead } from '../prices/fees.js';
import type { Timer } from '../prices/gateway.js';
import type { StructureCell } from '../prices/structure.js';
import { volumeE4Of } from '../prices/haul.js';
import { VOLUME_FAILED } from '../prices/volume.js';
import type { VolumeAnswer } from '../prices/volume.js';
import { hubOf } from '../prices/hubs.js';
import type { HubKey } from '../prices/hubs.js';

/** What a re-price plans with besides Track's live read. */
export interface RepriceReads {
  readonly prices?: readonly PriceCell[];
  readonly market?: ReadonlyMap<number, MarketCell>;
  readonly adjustedPrices?: Live['adjustedPrices'];
  readonly indices?: Live['indices'];
  /** The packaged volume (m3 x 10^4) of the types the hauling lands; present only when the basis has a usable haul and some volume was read. */
  readonly volumes?: ReadonlyMap<number, bigint>;
  /** The types whose volume read answered "none": never hauled, so the mark of the total does not wait for them; present (even empty) whenever volumes were read. */
  readonly volumeNone?: ReadonlySet<number>;
  /** The Home market's cell of each type, present only when the basis has a Home that is not its hub and some cell was read (all or nothing for a structure). */
  readonly home?: ReadonlyMap<number, MarketCell>;
  /** The basis has a Home the player cannot read (a structure refused for a lasting reason, or no reader for it): the total does not wait for its books. */
  readonly homeOff?: true;
  /** The types whose hub book is past its age when the reads end (its new read failed or is out): the mark of the total counts them; absent when none. */
  readonly hubOld?: ReadonlySet<number>;
  /** The same for the books of Home, or of my market when the basis is priced there. */
  readonly homeOld?: ReadonlySet<number>;
  /** Which of the asked formulas no pilot owns, their prices read with the rest; absent when that could not be read in time. */
  readonly formulasToBuy?: ReadonlySet<number>;
  /** The formulas to buy, no item of the plan, whose Home or volume read did not land or failed: left unpriced, never a refusal; absent when none. */
  readonly formulasUnread?: ReadonlySet<number>;
  /** Formulas were asked about, the ownership read exists, and it did not answer in time: no total can be made, so the re-price is refused. */
  readonly assetsSilent?: true;
  /** The parts whose reads did not land in time or failed, in REPRICE_READ_PARTS order; absent when none. */
  readonly missing?: readonly RepriceReadPart[];
  /** The fee code's conflict messages (plan/fees.ts mergeIndices) when the profiles' cost indices disagree; absent when none. */
  readonly feesRefused?: readonly string[];
}

/** The reads a re-price needs besides the hub prices, in the order a message names them. */
export const REPRICE_READ_PARTS = ['home', 'volumes', 'fees'] as const;
export type RepriceReadPart = (typeof REPRICE_READ_PARTS)[number];
const PART_TEXT: Record<RepriceReadPart, string> = { home: 'Home market prices', volumes: 'item volumes for hauling', fees: 'job fees' };

/** The refusal of a re-price whose reads did not land, in the style of marketGapText: the parts in fixed order. */
export function readsMissingText(missing: readonly RepriceReadPart[]): string {
  const names = REPRICE_READ_PARTS.filter((p) => missing.includes(p)).map((p) => PART_TEXT[p]);
  const list = names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `The ${list} could not be read in time (still reading or the read failed), so nothing was re-priced. Try again in a moment.`;
}

/** The refusal of a re-price that would make the total worse: more order books are out than in the stored one (reprice.ts). */
export const booksOutText = (n: number): string => `${counted(n, 'order book')} could not be read, so nothing was re-priced. Try again in a few minutes.`;

/** The answer of a re-price that came out as the stored one, so no revision was written (reprice.ts): `books` still out, `total` known or not. */
export const sameText = (books: number, total: boolean): string => (books > 0
  ? `Nothing changed: the order ${books === 1 ? 'book' : 'books'} of ${counted(books, 'item')} could still not be read. Try again in a few minutes.`
  : `Nothing changed: the total is ${total ? 'the same' : 'still unknown'}.`);

/**
 * The reads for the types of a plan under a basis; the profiles are the facilities the plan uses (their systems' cost indices), the
 * formulas those of the reactions it runs (the ones no pilot owns are priced too, for the project total). Only Re-price
 * asks for a newer order-book file (`o.newer`): a plan that changed for another reason keeps the books that are held.
 */
export type RepricePrices = (typeIds: readonly number[], basis: Basis, profiles: readonly IndexProfile[], formulas?: readonly { typeId: number }[], o?: RequestOptions) => Promise<RepriceReads>;

/** The wizard's fixed wait for its volume and Home reads (ui/wizard-plan.ts). A re-price waits by REPRICE_STALL_MS and REPRICE_MAX_MS. */
export const REPRICE_READ_MS = 30_000;
/**
 * a re-price ends its reads when this long passes with no gateway answer landing (a stall), and goes on with what
 * landed; with no progress count, this is the fixed wait. `CachePricesDeps.timeoutMs` overrides it.
 */
export const REPRICE_STALL_MS = 30_000;
/** The most a re-price waits for its reads while they keep answering (about 170 cold types at the 1/s share). */
export const REPRICE_MAX_MS = 180_000;
/** How often the read window looks at the progress count (ms). */
const PROGRESS_POLL_MS = 1_000;

export interface CachePricesDeps {
  readonly cache: {
    request(typeIds: readonly number[], o?: RequestOptions): Promise<void>;
    cell(typeId: number): PriceCell | undefined;
    requestMarket(market: Market, typeIds: readonly number[], o?: RequestOptions): Promise<void>;
    marketCell(market: Market, typeId: number): MarketCell | undefined;
  };
  readonly fees?: { adjustedPrices(): Promise<FeeRead<AdjustedPrices>>; costIndices(): Promise<FeeRead<CostIndices>> };
  /** The structure reader (a structural subset of StructureMarkets), for a Home that is a structure; absent, such a Home is not read. */
  readonly structures?: {
    request(structureId: number, typeIds: readonly number[]): Promise<void>;
    cell(structureId: number, typeId: number): StructureCell | undefined;
  };
  /** The Settings hub: the hub the cache's cells are read at. */
  hub(): HubKey;
  /** The packaged volume (m3) of each type, null when the type has none, VOLUME_FAILED when its read failed; absent where the host cannot read it (hauling then lands nothing). */
  readonly volumes?: (typeIds: readonly number[]) => Promise<ReadonlyMap<number, VolumeAnswer>>;
  /**
   * Which of these blueprints some pilot owns, in every place (Build or buy asks the same); null when Assets cannot answer. Absent, who owns a
   * reaction formula is not known here, and a plan that builds a reaction has no known total.
   */
  readonly ownedBlueprints?: (typeIds: readonly number[]) => Promise<ReadonlySet<number> | null>;
  readonly timer: Timer;
  /** The stall window (ms), REPRICE_STALL_MS when absent; tests shorten or lengthen it. */
  readonly timeoutMs?: number;
  /**
   * a count that grows while the reads make progress (boot.ts: the gateway's answered calls). Present, the reads are
   * waited on until the count stands still for the stall window or REPRICE_MAX_MS pass; absent, for the stall window only.
   */
  readonly progress?: () => number;
  /** The time now (ms): the reads of a re-price judge by it, as they end, which books are old. */
  readonly now?: () => number;
}

/** Waits for `p` at most `ms`; never rejects (a rejection or the timeout is undefined). */
export function bounded<T>(p: Promise<T>, ms: number, timer: Timer): Promise<T | undefined> {
  return new Promise((resolve) => {
    const h = timer.set(() => resolve(undefined), ms);
    p.then((v) => { timer.clear(h); resolve(v); }, () => { timer.clear(h); resolve(undefined); });
  });
}

/** The shared end of one re-price's reads: `end` resolves at a stall or the cap; `stop` clears its timers. */
interface ReadWindow { readonly end: Promise<void>; stop(): void }

/**
 * With `progress`, `end` comes when `stallMs` pass with the count unchanged (looked at every PROGRESS_POLL_MS; the time is summed from
 * the polls, so a late timer only lengthens the wait) or when `maxMs` pass; without it, after `stallMs`.
 */
function readWindow(timer: Timer, stallMs: number, maxMs: number, progress?: () => number): ReadWindow {
  let poll: unknown = null, cap: unknown = null, over = false;
  let resolve!: () => void;
  const end = new Promise<void>((r) => { resolve = r; });
  const stop = (): void => {
    over = true;
    if (poll !== null) timer.clear(poll);
    if (cap !== null) timer.clear(cap);
    poll = cap = null;
  };
  const finish = (): void => { if (!over) { stop(); resolve(); } };
  if (progress === undefined) { poll = timer.set(finish, stallMs); return { end, stop }; }
  cap = timer.set(finish, maxMs);
  let elapsed = 0, changedAt = 0, last = progress();
  const arm = (): void => {
    const step = Math.min(PROGRESS_POLL_MS, changedAt + stallMs - elapsed);
    poll = timer.set(() => {
      poll = null;
      if (over) return;
      elapsed += step;
      const n = progress();
      if (n !== last) { last = n; changedAt = elapsed; }
      if (elapsed - changedAt >= stallMs) finish(); else arm();
    }, step);
  };
  arm();
  return { end, stop };
}

/** `p`'s value, or undefined when it rejects or `w` ends first. */
const within = <T>(p: Promise<T>, w: ReadWindow): Promise<T | undefined> =>
  Promise.race([p.then((v) => v, () => undefined), w.end.then(() => undefined)]);

/** Whether `p` settled (resolved) before `w` ended: a rejection or the end is false. */
const settledWithin = (p: Promise<unknown>, w: ReadWindow): Promise<boolean> => within(p.then(() => true), w).then((v) => v === true);

/** The Settings hub's own cell as a market's; the reason a book never comes is kept, so the total does not wait for it. */
const atHub = (typeId: number, x: PriceCell): MarketCell =>
  ({ typeId, pending: x.pending, ...(x.depth ? { depth: x.depth } : {}), ...(x.depthReason === 'depth_too_large' ? { depthReason: x.depthReason } : {}) });

/** The re-price reads from the price cache (boot.ts). */
export function cachePrices(d: CachePricesDeps): RepricePrices {
  const ms = d.timeoutMs ?? REPRICE_STALL_MS;
  return async (typeIds, basis, profiles, formulas = [], o = {}) => {
    const asked = formulas.map((f) => f.typeId);
    // Assets that cannot answer (null) name no formula to buy, as in Build or buy; a read that did not land leaves the question open.
    const owned = asked.length === 0 || d.ownedBlueprints === undefined ? undefined : await bounded(d.ownedBlueprints(asked), ms, d.timer);
    // Assets silent about the formulas: no total can be made, so nothing else is read (pricedPlans refuses at once).
    if (asked.length > 0 && d.ownedBlueprints !== undefined && owned === undefined) return { prices: [], assetsSilent: true };
    const toBuy = asked.length === 0 || owned === null ? new Set<number>() : owned === undefined ? undefined : new Set(asked.filter((t) => !owned.has(t)));
    const own = [...new Set(typeIds)];
    // Read apart from the plan's own types where one read answers for a whole list, so a formula alone never refuses the plan.
    const extra = [...(toBuy ?? [])].filter((t) => !own.includes(t));
    const ids = [...own, ...extra];
    const m = basis.side === 'market' ? basis.market : undefined;
    const sameHub = m?.kind === 'hub' && m.hub === d.hub();
    const ref: Market | undefined = m === undefined || sameHub || m.kind === 'structure' ? undefined : (m.kind === 'hub' ? hubOf(m.hub) : { region: m.regionId, station: m.stationId });
    const fees = d.fees;
    // The Home market the basis names, read where the wizard reads it (wizard-plan homeCells / ensureHome).
    const h = basis.home;
    const homeLive = h !== undefined && !homeIsHub(h, basis.hub);
    const homeAtHub = homeLive && h.kind === 'hub' && h.hub === d.hub();
    const homeRef: Market | undefined = !homeLive || homeAtHub || h.kind === 'structure' ? undefined : (h.kind === 'hub' ? hubOf(h.hub) : { region: h.regionId, station: h.stationId });
    const homeStructure = homeLive && h.kind === 'structure' && d.structures !== undefined ? { id: h.structureId, reader: d.structures } : undefined;
    const haulRead = d.volumes !== undefined && basis.haul !== undefined;
    // One window for all the reads: they share the gateway, so one stands still only when all do.
    const w = readWindow(d.timer, ms, REPRICE_MAX_MS, d.progress);
    const [, homeRefSettled, homeStructureSettled, , adj, ix, ownVols, extraVols] = await Promise.all([
      within(d.cache.request(ids, o), w),
      homeRef === undefined ? Promise.resolve(true) : settledWithin(d.cache.requestMarket(homeRef, own, o), w),
      homeStructure === undefined ? Promise.resolve(true) : settledWithin(homeStructure.reader.request(homeStructure.id, ids), w),
      ref === undefined ? Promise.resolve() : within(d.cache.requestMarket(ref, ids, o), w),
      fees === undefined ? Promise.resolve(undefined) : within(fees.adjustedPrices(), w),
      fees === undefined || profiles.length === 0 ? Promise.resolve(undefined) : within(indicesFor(profiles, fees), w),
      // Volumes only matter when the basis lands a haul on the prices.
      haulRead ? within(d.volumes!(own), w) : Promise.resolve(undefined),
      haulRead && extra.length > 0 ? within(d.volumes!(extra), w) : Promise.resolve(undefined),
      // What landed is read from the cells below, one by one.
      homeRef === undefined || extra.length === 0 ? Promise.resolve() : within(d.cache.requestMarket(homeRef, extra, o), w),
    ]).finally(() => w.stop());
    const missing = new Set<RepriceReadPart>();
    // A read that did not land, or a type whose read failed, is missing; a type that answered with no usable volume prices unhauled.
    if (haulRead && (ownVols === undefined || [...ownVols.values()].some((v) => v === VOLUME_FAILED))) missing.add('volumes');
    const formulasUnread = new Set<number>(haulRead ? extra.filter((t) => extraVols === undefined || extraVols.get(t) === VOLUME_FAILED) : []);
    const volumes = new Map<number, bigint>();
    const volumeNone = new Set<number>();
    for (const [t, v] of [...(ownVols ?? []), ...(extraVols ?? [])]) { const e4 = typeof v === 'number' ? volumeE4Of(v) : undefined; if (e4 !== undefined) volumes.set(t, e4); else if (v === null) volumeNone.add(t); }
    if (fees !== undefined && adj?.ok !== true) missing.add('fees');
    if (fees !== undefined && profiles.length > 0 && (ix === undefined || ix.error !== undefined)) missing.add('fees');
    const prices = ids.map((t) => d.cache.cell(t)).filter((c): c is PriceCell => c !== undefined);
    let market: Map<number, MarketCell> | undefined;
    if (m !== undefined) {
      // My market at the Settings hub is the hub's own cells; a structure market is not read here, so its types stay unread (refused by name).
      market = new Map(ids.flatMap((t): Array<[number, MarketCell]> => {
        if (sameHub) {
          const x = d.cache.cell(t);
          return x === undefined ? [] : [[t, atHub(t, x)]];
        }
        const x = ref === undefined ? undefined : d.cache.marketCell(ref, t);
        return x === undefined ? [] : [[t, x]];
      }));
    }
    let home: Map<number, MarketCell> | undefined;
    let homeOff = homeLive && h.kind === 'structure' && d.structures === undefined;
    // A needed Home cell that is missing, still reading, or failed without a book and without a lasting reason is a Home read that did not land.
    const unlanded = (x: Pick<MarketCell | PriceCell, 'pending' | 'depth' | 'depthReason' | 'error'> | undefined): boolean =>
      x === undefined || x.pending || (x.error !== undefined && x.depth === undefined && x.depthReason === undefined);
    if (homeAtHub) {
      home = new Map(ids.flatMap((t): Array<[number, MarketCell]> => {
        const x = d.cache.cell(t);
        return x === undefined ? [] : [[t, atHub(t, x)]];
      }));
      // decided on the cache's own cells, since the mapped Home cell above drops `error`.
      if (own.some((t) => unlanded(d.cache.cell(t)))) missing.add('home');
      for (const t of extra) if (unlanded(d.cache.cell(t))) formulasUnread.add(t);
    } else if (homeRef !== undefined) {
      home = new Map(ids.flatMap((t): Array<[number, MarketCell]> => { const x = d.cache.marketCell(homeRef, t); return x === undefined ? [] : [[t, x]]; }));
      if (!homeRefSettled || own.some((t) => unlanded(home!.get(t)))) missing.add('home');
      for (const t of extra) if (unlanded(home.get(t))) formulasUnread.add(t);
    } else if (homeStructure !== undefined) {
      // A structure Home is all or nothing: a cell refused for a lasting reason and no Home cell is used (as homeCells), not a missing read.
      // A read that did not settle, or (with no lasting refusal) a cell absent, still reading or failed, is a missing read.
      const cells = new Map<number, MarketCell>();
      let lasting = false, unread = false;
      const formulaOnly = new Set(extra), unreadHere: number[] = [];
      for (const t of ids) {
        const x = homeStructure.reader.cell(homeStructure.id, t);
        if (x === undefined || x.pending || x.state === 'failed') { if (formulaOnly.has(t)) unreadHere.push(t); else unread = true; continue; }
        if (x.state !== undefined && x.state !== 'ok') { lasting = true; continue; }
        cells.set(t, { typeId: t, pending: x.pending, ...(x.depth ? { depth: x.depth } : {}) });
      }
      if (!homeStructureSettled || (unread && !lasting)) missing.add('home');
      else if (lasting) homeOff = true;
      else { home = cells; for (const t of unreadHere) formulasUnread.add(t); }
    }
    // Track's live read, whose time prices the plan, is from before these reads: a book that went old since is told by name.
    const at = d.now?.() ?? -Infinity;
    const hubOld = new Set(prices.filter((x) => x.depth !== undefined && (x.state !== 'depth' || at >= freshUntil(x.depth))).map((x) => x.typeId));
    const homeOld = new Set([...(market ?? home ?? [])].filter(([, x]) => x.depth !== undefined && at >= freshUntil(x.depth)).map(([t]) => t));
    return {
      prices,
      ...(hubOld.size > 0 ? { hubOld } : {}),
      ...(homeOld.size > 0 ? { homeOld } : {}),
      ...(toBuy !== undefined ? { formulasToBuy: toBuy } : {}),
      ...(formulasUnread.size > 0 ? { formulasUnread } : {}),
      ...(home !== undefined && home.size > 0 ? { home } : {}),
      ...(homeOff ? { homeOff: true as const } : {}),
      ...(market !== undefined ? { market } : {}),
      ...(adj?.ok === true ? { adjustedPrices: adj.data } : {}),
      ...(ix !== undefined && ix.refused.length === 0 ? { indices: ix.indices } : {}),
      ...(volumes.size > 0 ? { volumes } : {}),
      ...(haulRead ? { volumeNone } : {}),
      ...(missing.size > 0 ? { missing: REPRICE_READ_PARTS.filter((p) => missing.has(p)) } : {}),
      ...(ix !== undefined && ix.refused.length > 0 ? { feesRefused: ix.refused } : {}),
    };
  };
}
