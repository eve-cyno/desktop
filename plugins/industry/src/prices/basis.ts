// The price basis of a plan. The stored value is `input.priceBasis`, a carried field the
// engine never sees (plan/input.ts CARRIED_KEYS). Absent, a legacy string ('depth', 'estimate') or an unknown version all read as hub
// sell, today's behaviour. Version 2 (store schema 3, so an older build refuses the store rather than misreading it as hub
// sell) adds the project's own copy of Home, hauling and which of them still follow the defaults. Three sides: `sell` (the hub's lowest sell, walked as a ladder), `buy` (the hub's best
// bid as a top-of-book price) and `market` (the chosen market's sell ladder; what it cannot fill is the shortfall, priced from the hub).
// A type with no bid under `buy` falls back to its sell entry and says so. Everything is whole hundredths of ISK as bigint.
import type { MyMarket } from '../store/schema.js';
import { validateMarket } from '../store/validate.js';
import { freshUntil } from './cache.js';
import type { MarketCell, PriceCell } from './cache.js';
import { toPriceEntry } from './entry.js';
import type { PriceEntry } from './entry.js';
import { HUBS, hubOf } from './hubs.js';
import type { HubKey } from './hubs.js';
import { counted } from '../plural.js';

export type BasisSide = 'sell' | 'buy' | 'market';
/** Hauling from the hub, as the fixed-point integers of the hauling form: hundredths of ISK per m³, ten-thousandths of the price, m³ x 10^4, hundredths of ISK. */
export interface Haul { rateH: number; feeE4: number; maxM3E4: number; minRewardH: number }
/** Per part, true while the project's copy is still the copied default. */
export interface BasisFrom { side: boolean; home: boolean; haul: boolean }
/** Version 1: `market` is present only with side `market`. */
export interface StoredBasisV1 { v: 1; side: BasisSide; hub: HubKey; market?: MyMarket }
/** Version 2: hub sell or buy, with the project's own Home and hauling (each optional) and the default markers (required). */
export interface StoredBasisV2 { v: 2; side: 'sell' | 'buy'; hub: HubKey; home?: MyMarket; haul?: Haul; from: BasisFrom }
export type StoredBasis = StoredBasisV1 | StoredBasisV2;
/** `market` comes from a v1 market basis only; `home`, `haul` and `from` from a v2 one only. */
export interface Basis { side: BasisSide; hub: HubKey; market?: MyMarket; home?: MyMarket; haul?: Haul; from?: BasisFrom }

export const FALLBACK_NOTE = 'no buy orders, priced at sell';
export const DEFAULT_HUB: HubKey = 'jita';

const isHub = (h: unknown): h is HubKey => HUBS.some((x) => x.key === h);
const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

const nonNeg = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
const isMarket = (m: unknown): m is MyMarket => isRec(m) && validateMarket(m).length === 0;

/** A stored haul with all four values as non-negative safe integers, a fee of at most 100 % and a max volume above 0; anything else is no haul. */
function storedHaulOf(h: unknown): Haul | undefined {
  if (!isRec(h)) return undefined;
  const { rateH, feeE4, maxM3E4, minRewardH } = h;
  if (!nonNeg(rateH) || !nonNeg(feeE4) || feeE4 > 10_000 || !nonNeg(maxM3E4) || maxM3E4 === 0 || !nonNeg(minRewardH)) return undefined;
  return { rateH, feeE4, maxM3E4, minRewardH };
}

function fromOf(f: unknown): BasisFrom | undefined {
  if (!isRec(f) || typeof f.side !== 'boolean' || typeof f.home !== 'boolean' || typeof f.haul !== 'boolean') return undefined;
  return { side: f.side, home: f.home, haul: f.haul };
}

/** A basis's Home: the v2 copy, else the v1 market of side `market`; null when it has none (every other v1 side). */
export const homeOf = (b: Basis): MyMarket | null => b.home ?? (b.side === 'market' ? b.market ?? null : null);

/**
 * The basis a plan input names; anything unknown is hub sell. A v2 without a valid `from` is not a v2 basis and reads as hub sell; a
 * damaged `home` or `haul` is dropped on its own and the rest still reads.
 */
export function basisOf(input: { readonly priceBasis?: unknown }): Basis {
  const b = input.priceBasis;
  if (!isRec(b) || (b.v !== 1 && b.v !== 2)) return { side: 'sell', hub: DEFAULT_HUB };
  const hub = isHub(b.hub) ? b.hub : DEFAULT_HUB;
  if (b.v === 2) {
    const from = fromOf(b.from);
    if (from === undefined) return { side: 'sell', hub: DEFAULT_HUB };
    const out: Basis = { side: b.side === 'buy' ? 'buy' : 'sell', hub };
    if (isMarket(b.home)) out.home = b.home;
    const haul = storedHaulOf(b.haul);
    if (haul !== undefined) out.haul = haul;
    out.from = from;
    return out;
  }
  if (b.side === 'buy') return { side: 'buy', hub };
  // A stored market that is not a market (a hand-edited or damaged project) reads as hub sell, the same as no market, and never draws as a name.
  if (b.side === 'market' && isMarket(b.market)) return { side: 'market', hub, market: b.market };
  return { side: 'sell', hub };
}

/**
 * Reaction formulas are always priced at the hub's sell orders, also under side `buy`: a bid for a formula is a
 * joke. The basis a formula is priced under: `buy` becomes `sell`, same hub, Home and hauling; `sell` and `market` stay as they are.
 */
export const formulaBasis = (b: Basis): Basis => (b.side === 'buy' ? { ...b, side: 'sell' } : b);

/** `formulaBasis` of a stored value (`input.priceBasis`); the very same value when nothing changes. Nothing is stored from it. */
export function formulaStored(priceBasis: unknown): unknown {
  const b = basisOf({ priceBasis });
  if (b.side !== 'buy') return priceBasis;
  return isStoredV2(priceBasis) ? { ...priceBasis, side: 'sell' } : { v: 1, side: 'sell', hub: b.hub };
}

/**
 * The stored value of a basis. A basis with `from` (every v2 basis has one) is always v2, sell included, so a switch to hub sell never
 * drops Home or hauling; `home` and `haul` are stored only with it. Otherwise hub sell is stored as absent (undefined), so an untouched
 * project keeps today's input, and buy and market as v1. So storedBasis(basisOf(x)) returns every valid v2 `x` unchanged. A basis with `home`
 * or `haul` but no `from` drops them here; that path is unreachable through `basisOf`, which gives `home` and `haul` only with a `from`.
 */
export function storedBasis(b: Basis): StoredBasis | undefined {
  if (b.from !== undefined) {
    const v2: StoredBasisV2 = { v: 2, side: b.side === 'buy' ? 'buy' : 'sell', hub: b.hub, from: b.from };
    if (b.home !== undefined) v2.home = b.home;
    if (b.haul !== undefined) v2.haul = b.haul;
    return v2;
  }
  if (b.side === 'sell') return undefined;
  if (b.side === 'market') return b.market === undefined ? undefined : { v: 1, side: 'market', hub: b.hub, market: b.market };
  return { v: 1, side: 'buy', hub: b.hub };
}

/** Whether a stored value is a valid v2 basis: v 2 with a readable `from`. A v2 without one is not a v2 basis (basisOf reads it as hub sell). */
export function isStoredV2(b: unknown): b is StoredBasisV2 {
  return isRec(b) && b.v === 2 && fromOf(b.from) !== undefined;
}

/**
 * A side switch. On a valid v2 basis it is a copy with only `side` replaced (v2 has no market side: `market` reads as sell), never
 * undefined, so Home, hauling and the default markers survive; `hub` is ignored there (the basis keeps its own). On a v1 or absent basis
 * it is what storedBasis gave before v2: sell is absent, buy is v1, market is v1 with `market` (absent without one); its hub is `hub`
 * when given (the page's hub), else the one the held basis names (Jita with none).
 */
export function withSide(stored: StoredBasis | undefined, side: BasisSide, market?: MyMarket, hub?: HubKey): StoredBasis | undefined {
  // A v2 without a valid `from` is not a v2 basis (basisOf reads it as hub sell): it takes the v1 path, so nothing unreadable is stored back.
  if (isStoredV2(stored)) return { ...structuredClone(stored), side: side === 'buy' ? 'buy' : 'sell' };
  const was = basisOf({ priceBasis: stored });
  return storedBasis({ side, hub: hub ?? was.hub, ...(side === 'market' && market !== undefined ? { market } : {}) });
}

export interface BasisEntry { entry: PriceEntry; /** Set when `buy` had no bid and the entry is the sell one. */ fallback?: typeof FALLBACK_NOTE }
export interface EntrySource { cell(typeId: number): PriceCell | undefined; market?(typeId: number): MarketCell | undefined }

/** The best bid of a hub cell: the unexpired depth's buy ladder, else the estimate's book; null when there is none. */
export function bidOf(cell: PriceCell, now: number): bigint | null {
  const d = cell.depth;
  if (d !== undefined && now < freshUntil(d) && d.buyLadder !== undefined) return d.buyLadder[0]?.price ?? null;
  const buy = cell.estimate?.book?.buy;
  return typeof buy === 'bigint' ? buy : null;
}

/** Whether a market cell holds a usable read: settled, with an unexpired depth (an empty ladder is a usable read: nothing on that market). */
export function marketReady(m: MarketCell | undefined, now: number): boolean {
  const d = m?.depth;
  return m !== undefined && !m.pending && d !== undefined && now < freshUntil(d);
}
/** Whether a plan given this cell of its Home lacks that book: not read yet, or not readable now. A market with too many orders to read never gives one. */
export const homeUnread = (m: MarketCell | undefined, now: number): boolean => m?.depthReason !== 'depth_too_large' && !marketReady(m, now);

/**
 * The market's sell ladder with the hub's sell entry as the engine's `rest` (engine 2.4.0): what the ladder cannot fill is the shortfall,
 * priced by the engine from the hub (form A). An empty market ladder is all shortfall: the hub entry alone. Null when the market has no
 * usable read (the caller decides whether a hub price may stand in, marked; see marketGaps).
 */
function marketEntry(m: MarketCell | undefined, hub: PriceEntry | null, now: number): PriceEntry | null {
  if (!marketReady(m, now)) return null;
  const ladder = m!.depth!.ladder;
  if (ladder.length === 0) return hub;
  const e: PriceEntry = { unit: ladder[0]!.price, ladder: ladder.map((s) => ({ ...s })), source: 'depth' };
  if (hub !== null) e.rest = { unit: hub.unit, ...(hub.ladder !== undefined ? { ladder: hub.ladder } : {}), source: hub.source };
  return e;
}

/** The Jita entry as a `rest`: its unit, a copy of its ladder and its source, never its own `rest` (the engine's rest is never nested). */
const restOf = (e: PriceEntry): PriceEntry => ({ unit: e.unit, ...(e.ladder !== undefined ? { ladder: e.ladder.map((s) => ({ ...s })) } : {}), source: e.source });

/**
 * Home's sell steps cheaper than the (landed) Jita entry, then the Jita entry as the engine's `rest`. It never depends on the
 * bought quantity, so a plan's price is stable; the engine walks the cheap steps first and prices the remainder from the rest. Without a
 * usable Home read, or with no step below Jita, the Jita entry itself (never an empty ladder with a rest).
 */
export function homeEntry(home: MarketCell | undefined, jita: PriceEntry | null, now: number): PriceEntry | null {
  if (!marketReady(home, now)) return jita;
  const cut = home!.depth!.ladder.filter((s) => jita === null || s.price < jita.unit).map((s) => ({ ...s })).sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0));
  if (cut.length === 0) return jita;
  const e: PriceEntry = { unit: cut[0]!.price, ladder: cut, source: 'depth' };
  if (jita !== null) e.rest = restOf(jita);
  return e;
}

/** Whether Home is the basis hub itself: the hub (same key) or that hub's station. A structure is never the hub. */
export function homeIsHub(home: MyMarket, hub: HubKey): boolean {
  if (home.kind === 'hub') return home.hub === hub;
  return home.kind === 'station' && home.stationId === hubOf(hub).station;
}

/** One type's entry under a basis, or null when it has no price (the engine then says price_missing). */
export function entryOf(basis: Basis, cell: PriceCell | undefined, market: MarketCell | undefined, now: number): BasisEntry | null {
  const sell = cell === undefined ? null : toPriceEntry(cell, now);
  if (basis.side === 'market') {
    if (marketReady(market, now)) {
      const m = marketEntry(market, sell, now);
      return m === null ? null : { entry: m };
    }
  }
  if (basis.side === 'buy' && cell !== undefined) {
    const bid = bidOf(cell, now);
    if (bid !== null) return { entry: { unit: bid, source: 'top' } };
    return sell === null ? null : { entry: sell, fallback: FALLBACK_NOTE };
  }
  return sell === null ? null : { entry: sell };
}

/**
 * The types a market basis cannot price from the market: each priced type whose market cell is absent, still reading, failed or expired.
 * Empty for a hub basis. A caller that writes or plans a project refuses on a gap, so a hub number never stands in under a market label.
 */
export function marketGaps(
  live: { readonly now: number; readonly prices?: readonly PriceCell[]; readonly market?: ReadonlyMap<number, MarketCell> },
  basis: Basis,
): number[] {
  if (basis.side !== 'market') return [];
  return (live.prices ?? []).filter((p) => !marketReady(live.market?.get(p.typeId), live.now)).map((p) => p.typeId);
}

/** The short name of a trade hub, for copy and column heads. */
export const HUB_LABEL: Record<HubKey, string> = { jita: 'Jita', amarr: 'Amarr', dodixie: 'Dodixie', rens: 'Rens', hek: 'Hek' };

/** The text of a market-basis gap: how many types, and that nothing was priced at hub numbers in their place. */
export function marketGapText(n: number, what: string, hub: HubKey = DEFAULT_HUB): string {
  return `The prices at my market could not be read for ${counted(n, 'item')} (still reading or the read failed), so ${what} at hub numbers. Try again in a moment, or choose a hub price basis such as ${HUB_LABEL[hub]} sell.`;
}

export function priceEntries(basis: Basis, ids: readonly number[], src: EntrySource, now: number): Map<number, BasisEntry> {
  const out = new Map<number, BasisEntry>();
  for (const id of ids) {
    const e = entryOf(basis, src.cell(id), src.market?.(id), now);
    if (e !== null) out.set(id, e);
  }
  return out;
}

export interface Shortfall {
  /** What the market cannot fill: qty minus the market's ladder quantity (never negative). */
  short: bigint;
  /** The shortfall at the hub's sell ladder, cheapest first, past its end at the last price (the engine's pricedCost); null without a price. */
  sell: bigint | null;
  /** The shortfall at the hub's best bid; the sell sum when there is no bid (`buyFallback`). */
  buy: bigint | null;
  buyFallback: boolean;
}

/** The cost of `qty` from a sell entry: its ladder walked cheapest first, the last level carrying what the book cannot fill; an estimate is unit x qty. */
export function walk(e: PriceEntry, qty: bigint): bigint {
  if (e.ladder === undefined || e.ladder.length === 0) return e.unit * qty;
  let left = qty;
  let cost = 0n;
  const steps = [...e.ladder].sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0));
  for (const s of steps) {
    if (left === 0n) break;
    const n = left < s.qty ? left : s.qty;
    cost += n * s.price;
    left -= n;
  }
  return left > 0n ? cost + left * steps[steps.length - 1]!.price : cost;
}

/** Form A: the part of a line the chosen market cannot fill, priced from the hub at sell and at buy. */
export function shortfallOf(line: { typeId: number; qty: number }, cells: { hub: PriceCell | undefined; market: MarketCell | undefined }, now: number): Shortfall {
  const want = BigInt(line.qty);
  const held = (cells.market?.depth?.ladder ?? []).reduce((a, s) => a + s.qty, 0n);
  const short = want > held ? want - held : 0n;
  if (short === 0n) return { short, sell: 0n, buy: 0n, buyFallback: false };
  const sellEntry = cells.hub === undefined ? null : toPriceEntry(cells.hub, now);
  const sell = sellEntry === null ? null : walk(sellEntry, short);
  const bid = cells.hub === undefined ? null : bidOf(cells.hub, now);
  return bid === null ? { short, sell, buy: sell, buyFallback: true } : { short, sell, buy: bid * short, buyFallback: false };
}

/** The part of a line the chosen market fills: its sell ladder walked cheapest first for min(qty, held). Zero without a market depth. */
export function heldCost(line: { qty: number }, market: MarketCell | undefined): bigint {
  const ladder = market?.depth?.ladder ?? [];
  const steps = [...ladder].sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0));
  let left = BigInt(line.qty);
  let cost = 0n;
  for (const s of steps) {
    if (left === 0n) break;
    const n = left < s.qty ? left : s.qty;
    cost += n * s.price;
    left -= n;
  }
  return cost;
}
