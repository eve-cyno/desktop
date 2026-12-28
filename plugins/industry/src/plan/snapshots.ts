// The engine's Snapshots from the plugin's live sources.
//
// The shapes and limits are the engine's (eve-cyno-data industry/plan_stock.go): stock is place to type to quantity, blueprints a list,
// prices type to PriceEntry, adjustedPrices type to hundredths, indices system to activity to ten-thousandths, slots character to SlotCount (the
// totals), busyUntil character to SlotBusy and skills character to Skills (engine 2.2.0). ISK
// above MAX_HUNDREDTHS (1e15 hundredths, the engine's maxISK) and quantities above 1e15 (maxDemand) are refused by name here, so the
// engine never sees them. Stock rows in a ship (fitted or cargo) are left out; owners at one place are summed. Blueprint rows without
// ME or TE (Assets has not read them) are left out. A user's own price replaces the market price with source "own". Skills go to the
// engine and are never stored: the pool's best levels as PlanInput.skills (run.ts), each character's own as snapshots.skills, which
// only a node with a character reads (run.ts sends them only then; otherwise the engine warns input_not_used).
import type { BlueprintRow, StockRowResult } from '../assets/types.js';
import type { PriceCell } from '../prices/cache.js';
import { basisOf, entryOf, formulaStored, homeEntry, homeIsHub } from '../prices/basis.js';
import { landed } from '../prices/haul.js';
import type { PriceEntry } from '../prices/entry.js';
import type { MarketCell } from '../prices/cache.js';
import type { AdjustedPrices } from '../prices/fees.js';
import { MAX_HUNDREDTHS } from '../prices/hubs.js';
import { isIsk, parseIsk } from '../store/isk.js';
import type { IskString } from '../store/isk.js';
import { PlanRefusal } from './input.js';
import type { Skills } from './skills.js';
import type { SlotLimits } from '../store/schema.js';
import type { BusyLists, SlotCount } from './slots.js';

/** The engine's maxDemand: the largest quantity it takes. */
export const MAX_QUANTITY = 1_000_000_000_000_000;
export const MAX_LADDER_STEPS = 100_000;
export const MAX_BLUEPRINTS = 1_000_000;

export interface Live {
  readonly now: number;
  readonly stock?: readonly StockRowResult[];
  readonly blueprints?: readonly BlueprintRow[];
  readonly prices?: readonly PriceCell[];
  /** The plan input's `priceBasis` as stored (prices/basis.ts); absent is hub sell. */
  readonly priceBasis?: unknown;
  /** The chosen market's cells by type, for the `market` basis. */
  readonly market?: ReadonlyMap<number, MarketCell>;
  /** The user's own prices: type id to an IskString. */
  readonly ownPrices?: Readonly<Record<string, IskString>>;
  readonly adjustedPrices?: AdjustedPrices;
  readonly indices?: Readonly<Record<number, Readonly<Record<number, number>>>>;
  /** Each character's slot totals (slots.ts slotTotals). */
  readonly slots?: ReadonlyMap<number, SlotCount>;
  /** When each character's running jobs free their slots (slots.ts busyUntil). */
  readonly busy?: ReadonlyMap<number, BusyLists>;
  /** Each character's own skills. */
  readonly charSkills?: ReadonlyMap<number, Skills>;
  /** Each character's level of every skill, for the check of who can run an item (spread-pass.ts). The snapshots do not carry it. */
  readonly levels?: ReadonlyMap<number, ReadonlyMap<number, number>>;
  readonly skills: Skills;
  /** The packaged volume of each priced type, m3 x 10^4 (prices/haul.ts volumeE4Of); a type without one is not landed. */
  readonly volumes?: ReadonlyMap<number, bigint>;
  /** Home's cells by type, apart from `market` (the v1 market side). Used only with a Home in the basis that is not the hub. */
  readonly home?: ReadonlyMap<number, MarketCell>;
  /** Home is a structure the player cannot read (no access): the plan prices without it, and the mark of the total does not wait for its books. */
  readonly homeOff?: boolean;
  /** The types whose hub book is past its age and still prices them: the mark of the total counts them as not read. */
  readonly hubOld?: ReadonlySet<number>;
  /** The types whose old Home orders, or old orders of my market, price a project (also when their new read failed): the mark of the total counts them. */
  readonly homeOld?: ReadonlySet<number>;
  /** The types whose volume answer was "none" (no usable volume): they are never hauled, so the mark of the total does not wait for them. Present, even when empty, only while volumes are read. */
  readonly volumeNone?: ReadonlySet<number>;
}

export interface SnapshotPrice { unit: bigint; ladder?: { price: bigint; qty: bigint; orderId?: bigint }[]; source: 'depth' | 'top' | 'own'; rest?: SnapshotPrice }
export interface SnapshotBlueprint { type: number; me: number; te: number; runs: number; isCopy: boolean; place: number }
export interface Snapshots {
  stock?: Record<number, Record<number, number>>;
  blueprints?: SnapshotBlueprint[];
  prices?: Record<number, SnapshotPrice>;
  adjustedPrices?: Record<number, bigint>;
  indices?: Record<number, Record<number, number>>;
  slots?: Record<number, SlotCount>;
  busyUntil?: Record<number, BusyLists>;
  skills?: Record<number, Skills>;
}

const MAX_QTY_BIG = BigInt(MAX_QUANTITY);

const OWN_PRICE = 'Your own price of';
/** The refusal of one price: which one, what is wrong with it, and what to do. */
const priceText = (what: string, wrong: string): string =>
  `${what} ${wrong}. ${what.startsWith(OWN_PRICE) ? 'Change it and try again.' : 'Refresh the prices and try again. If it stays, take the item out of the project.'}`;

function isk(v: bigint, what: string): bigint {
  if (v < 0n || v > MAX_HUNDREDTHS) throw new PlanRefusal('isk_out_of_range', priceText(what, 'is below zero or too large to count with'));
  return v;
}

/** The type's entry under the live's basis, checked, before any hauling: what the plan's buy lines are walked on. */
export function rawPriceOf(cell: PriceCell, live: Live): PriceEntry | null {
  const be = entryOf(basisOf({ priceBasis: live.priceBasis }), cell, live.market?.get(cell.typeId), live.now);
  if (be === null) return null;
  const what = `The market price of item ID ${cell.typeId}`;
  checkEntry(be.entry, what);
  if (be.entry.rest !== undefined) checkEntry(be.entry.rest, `The hub price of item ID ${cell.typeId}`);
  return be.entry;
}

function checkEntry(e: SnapshotPrice, what: string): void {
  isk(e.unit, what);
  if (e.ladder === undefined) return;
  if (e.ladder.length > MAX_LADDER_STEPS) throw new PlanRefusal('quantity_out_of_range', priceText(what, `has more than ${MAX_LADDER_STEPS.toLocaleString('en-US')} different order prices, too many to count with`));
  for (const s of e.ladder) {
    if (s.price < 1n) throw new PlanRefusal('isk_out_of_range', priceText(what, 'comes from an order with no price'));
    isk(s.price, what);
    if (s.qty < 1n || s.qty > MAX_QTY_BIG) throw new PlanRefusal('quantity_out_of_range', priceText(what, 'comes from an order with no units or too many'));
  }
}

/** The size of a ladder: the sum of its step quantities. */
const heldOf = (e: PriceEntry): bigint => (e.ladder ?? []).reduce((a, x) => a + x.qty, 0n);

/**
 * The type's snapshot price and how many units of it Home fills, from one place so they never disagree. Order: the raw entry
 * (rawPriceOf); landed when the basis has a haul and the type a volume; Home at the hub is the raw entry with no haul and no split; else
 * Home's cheaper steps in front of the landed entry (homeEntry). A type with an own price is never split. `home` is the quantity of the
 * Home ladder used (0n when none).
 * A type with a Home price and no Jita price (raw is null) is priced from Home alone: Home's steps are the whole entry, nothing is landed
 * (no landed entry to stand behind them), and `home` is the full ladder size; with no readable Home cell, a Home at the hub, or an own price it is unpriced (null).
 */
export function pricedOf(cell: PriceCell, live: Live): { price: PriceEntry | null; home: bigint } {
  const raw = rawPriceOf(cell, live);
  const basis = basisOf({ priceBasis: live.priceBasis });
  if (raw === null) {
    if (basis.home === undefined || homeIsHub(basis.home, basis.hub) || Object.hasOwn(live.ownPrices ?? {}, String(cell.typeId))) return { price: null, home: 0n };
    const only = homeEntry(live.home?.get(cell.typeId), null, live.now);
    if (only === null) return { price: null, home: 0n };
    checkEntry(only, `The Home price of item ID ${cell.typeId}`);
    return { price: only, home: heldOf(only) };
  }
  if (basis.home !== undefined && homeIsHub(basis.home, basis.hub)) return { price: raw, home: 0n };
  let p: PriceEntry = raw;
  const volumeE4 = live.volumes?.get(cell.typeId);
  if (basis.haul !== undefined && volumeE4 !== undefined) {
    // Hauling: the engine prices the plan on landed prices; a landed price out of range refuses like any other.
    p = landed(raw, volumeE4, basis.haul);
    checkEntry(p, `The price with hauling of item ID ${cell.typeId}`);
    if (p.rest !== undefined) checkEntry(p.rest, `The hub price with hauling of item ID ${cell.typeId}`);
  }
  if (basis.home === undefined || Object.hasOwn(live.ownPrices ?? {}, String(cell.typeId))) return { price: p, home: 0n };
  const h = homeEntry(live.home?.get(cell.typeId), p, live.now);
  if (h === p || h === null) return { price: p, home: 0n };
  checkEntry(h, `The Home price of item ID ${cell.typeId}`);
  if (h.rest !== undefined) checkEntry(h.rest, `The hub price of item ID ${cell.typeId}`);
  return { price: h, home: heldOf(h) };
}

/** `live` with the stored input's price basis, unless the caller already set one (a what-if picker): every snapshot of a stored plan prices under the plan's basis. */
export function withBasis(live: Live, input: { readonly priceBasis?: unknown }): Live {
  return live.priceBasis === undefined && input.priceBasis !== undefined ? { ...live, priceBasis: input.priceBasis } : live;
}

/** `live` as a reaction formula is priced under it: a `buy` basis becomes `sell` (basis.ts formulaBasis); the same object otherwise. */
export function formulaLive(live: Live): Live {
  const p = formulaStored(live.priceBasis);
  return p === live.priceBasis ? live : { ...live, priceBasis: p };
}

/**
 * `live` with each pilot's slot counts capped by the stored limits (min of the live count and the limit, per kind), and its busy lists
 * trimmed to match. A limit C is the most slots THIS PROJECT may hold on the pilot: with T the live total, `own` the busy entries of the
 * project's own running jobs (Track only), other = busy minus the own entries found in it (by value). The capped pool (min(T, C)) keeps every
 * own entry plus the earliest-freeing max(0, |other| - (T - C)) of the other work; a list longer than C keeps its C latest-freeing entries.
 * Known approximation: an own running job no fact links yet counts as other work. A limit of 0 passes through as 0 (Assist never uses that
 * pilot for the kind; a hand-assigned job raises assignment_no_slots); a pilot with no live entry stays without one (1 slot with
 * slots_unknown in Plan, unlimited in Track), since a cap cannot see it. Returns `live` itself when there is nothing to cap; never raises a
 * count, never mutates its inputs; idempotent.
 */
export function withSlotLimits(live: Live, limits: SlotLimits | undefined, own?: ReadonlyMap<number, BusyLists>): Live {
  if (limits === undefined || Object.keys(limits).length === 0 || live.slots === undefined) return live;
  const slots = new Map<number, SlotCount>();
  for (const [id, n] of live.slots) {
    const l = limits[String(id)];
    const cap = (kind: keyof SlotCount): number => (typeof l?.[kind] === 'number' ? Math.min(n[kind], l[kind]) : n[kind]);
    slots.set(id, { manufacturing: cap('manufacturing'), science: cap('science'), reactions: cap('reactions') });
  }
  if (live.busy === undefined) return { ...live, slots };
  const busy = new Map<number, BusyLists>();
  for (const [id, lists] of live.busy) {
    const total = live.slots.get(id);
    const l = limits[String(id)];
    if (total === undefined || l === undefined) { busy.set(id, lists); continue; }
    const out: BusyLists = {};
    for (const kind of ['manufacturing', 'science', 'reactions'] as const) {
      const list = lists[kind];
      if (list === undefined) continue;
      const c = l[kind];
      const t = total[kind];
      const kept = typeof c === 'number' && c < t ? trimBusy(list, t, c, own?.get(id)?.[kind] ?? []) : list;
      if (kept.length > 0) out[kind] = kept;
    }
    busy.set(id, out);
  }
  return { ...live, slots, busy };
}

/** One kind's busy list under a limit `c` below the total `t` (withSlotLimits' rule); ascending. */
function trimBusy(list: readonly number[], t: number, c: number, own: readonly number[]): number[] {
  const rest = [...list].sort((a, b) => a - b);
  const hit: number[] = [];
  for (const v of own) {
    const i = rest.indexOf(v);
    if (i >= 0) { hit.push(v); rest.splice(i, 1); }
  }
  const other = rest.slice(0, Math.max(0, rest.length - (t - c)));
  const all = [...hit, ...other].sort((a, b) => a - b);
  return all.length > c ? all.slice(all.length - c) : all;
}

export function buildSnapshots(live: Live): Snapshots {
  const out: Snapshots = {};

  const stock: Record<number, Record<number, number>> = {};
  for (const r of live.stock ?? []) {
    if (r.flagClass === 'ship') continue;
    const at = (stock[r.placeId] ??= {});
    const sum = (at[r.typeId] ?? 0) + r.quantity;
    if (!Number.isSafeInteger(sum) || sum < 0 || sum > MAX_QUANTITY) {
      throw new PlanRefusal('quantity_out_of_range', `You hold more units of one item in one place than Industry can count (item ID ${r.typeId}). Plan without the stock of that place.`);
    }
    at[r.typeId] = sum;
  }
  if (Object.keys(stock).length > 0) out.stock = stock;

  const bps: SnapshotBlueprint[] = [];
  for (const r of live.blueprints ?? []) {
    const { me, te } = r;
    if (me === null || te === null || !Number.isInteger(me) || !Number.isInteger(te) || me < 0 || me > 10 || te < 0 || te > 20) continue;
    bps.push({ type: r.typeId, me, te, runs: Math.max(0, r.runs ?? 0), isCopy: r.kind === 'copy', place: r.placeId });
  }
  if (bps.length > MAX_BLUEPRINTS) throw new PlanRefusal('too_many_blueprints', `You have ${bps.length.toLocaleString('en-US')} blueprints, and Industry can plan with at most ${MAX_BLUEPRINTS.toLocaleString('en-US')}. In Assets, share the blueprints of fewer characters.`);
  if (bps.length > 0) out.blueprints = bps;

  const prices: Record<number, SnapshotPrice> = {};
  for (const cell of live.prices ?? []) {
    const p = pricedOf(cell, live).price;
    if (p !== null) prices[cell.typeId] = p;
  }
  for (const [k, v] of Object.entries(live.ownPrices ?? {})) {
    const what = `${OWN_PRICE} item ID ${k}`;
    if (!isIsk(v)) throw new PlanRefusal('isk_out_of_range', priceText(what, 'is not an amount in ISK'));
    prices[Number(k)] = { unit: isk(parseIsk(v), what), source: 'own' };
  }
  if (Object.keys(prices).length > 0) out.prices = prices;

  if (live.adjustedPrices !== undefined && live.adjustedPrices.size > 0) {
    const adj: Record<number, bigint> = {};
    for (const [t, v] of live.adjustedPrices) adj[t] = isk(v, `The adjusted price of item ID ${t}`);
    out.adjustedPrices = adj;
  }

  if (live.indices !== undefined && Object.keys(live.indices).length > 0) out.indices = structuredClone(live.indices) as Record<number, Record<number, number>>;
  if (live.slots !== undefined && live.slots.size > 0) out.slots = Object.fromEntries([...live.slots].map(([c, s]) => [c, { ...s }]));
  const busy = [...(live.busy ?? [])].filter(([, b]) => Object.values(b).some((l) => l !== undefined && l.length > 0));
  if (busy.length > 0) out.busyUntil = Object.fromEntries(busy.map(([c, b]) => [c, structuredClone(b)]));
  if (live.charSkills !== undefined && live.charSkills.size > 0) out.skills = Object.fromEntries([...live.charSkills].map(([c, k]) => [c, structuredClone(k)]));
  return out;
}
