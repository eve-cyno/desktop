// The one project total. What You pay is the engine's cost of the plan, plus the contracts' top-up beyond the hauling the landed
// prices already hold (plan/haul-plan.ts), plus the reaction formulas the plan has to buy (ui/formulas.ts). The wizard's screens and every
// writer of the stored `summary.costTotal` count it here, so Build or buy, Review, the project card and the Prices tab name one number.
//
// Unknown (null, shown as a dash) is the engine's incomplete cost, and a plan that builds a reaction where nobody asked who owns its formula:
// a stored total does not leave such a formula out in silence. The exception: when Assets refuses to say who owns blueprints (sharing off), no
// formula is counted, on every screen alike. What Build or buy leaves out by name (a formula with no price, a type with no volume) is left
// out here too.
import { planHaul } from '../plan/haul-plan.js';
import type { PlanHaul } from '../plan/haul-plan.js';
import { formulaLive, pricedOf, withBasis } from '../plan/snapshots.js';
import type { Live } from '../plan/snapshots.js';
import { basisOf, homeIsHub, homeOf, homeUnread, marketReady } from '../prices/basis.js';
import { freshUntil } from '../prices/cache.js';
import { ISK_DIGITS_MAX } from '../store/isk.js';
import type { CostLacks } from '../store/schema.js';
import { priceFormulas } from '../ui/formulas.js';
import type { FormulaPricing } from '../ui/formulas.js';

const REACTION = 11;

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) ? v : typeof v === 'bigint' && Number.isSafeInteger(Number(v)) ? Number(v) : null);

/** A reaction formula and the plan's node keys it serves. */
export interface Formula { typeId: number; name?: string; nodes: readonly string[] }
/** What the total reads of a plan's node; `runs` where the engine names it. */
export interface TotalNode { key: string; activity: number; demand: number; stock: number; runs?: number }
/** The parts of the total beyond the engine's cost. */
export interface Extras { haul: PlanHaul | null; formulas?: FormulaPricing }

/** The plan runs a reaction for this node: a node nobody needs, or one the stock covers, needs no formula. */
export const reacts = (n: TotalNode): boolean => n.activity === REACTION && n.demand > 0 && (n.runs === undefined ? n.stock < n.demand : n.runs > 0);

/** The formulas that serve a reaction the plan still runs. */
export function neededFormulas<T extends Formula>(nodes: readonly TotalNode[], formulas: readonly T[]): T[] {
  const running = new Set(nodes.filter(reacts).map((n) => n.key));
  return formulas.filter((f) => f.nodes.some((k) => running.has(k)));
}

/** The hauling and the formulas of a plan; `toBuy` are the formulas no pilot owns. */
export function extrasOf(nodes: readonly TotalNode[], buyLines: readonly { typeId: number; quantity: number }[], live: Live, input: { readonly priceBasis?: unknown }, toBuy: readonly Formula[]): Extras {
  const need = neededFormulas(nodes, toBuy).map((f) => ({ typeId: f.typeId, name: f.name ?? '' }));
  return {
    haul: planHaul(buyLines, live, input),
    ...(need.length === 0 ? {} : { formulas: priceFormulas(need, (t) => live.prices?.find((x) => x.typeId === t), withBasis(live, input)) }),
  };
}

/** The project total of an engine cost and its extras; null when the plan has no cost. */
export const sumTotal = (cost: bigint | null, x: { haul?: PlanHaul | null; formulas?: FormulaPricing }): bigint | null =>
  (cost === null ? null : cost + (x.haul?.topUp ?? 0n) + (x.formulas?.total ?? 0n));

/** The engine's cost when it is complete (an incomplete sum would read low). */
function engineCost(result: unknown): bigint | null {
  const totals = rec(rec(result).totals);
  if (totals.incomplete !== false) return null;
  const t = rec(totals.cost).total;
  return typeof t === 'bigint' ? t : typeof t === 'number' && Number.isSafeInteger(t) ? BigInt(t) : null;
}

/** An amount as the Store holds it; null when it is unknown or has too many digits. */
export const storable = (v: bigint | null): string | null => (v !== null && v.toString().length <= ISK_DIGITS_MAX ? v.toString() : null);

/** The engine's cost alone, when it is complete and fits the Store: whether a plan has a cost at all. The project's total is `projectTotal`. */
export const completeCost = (result: unknown): string | null => storable(engineCost(result));

const nodesOf = (result: unknown): TotalNode[] => list(rec(result).nodes).map(rec).flatMap((n) => {
  const runs = int(n.runs);
  return typeof n.key === 'string' ? [{ key: n.key, activity: int(n.activity) ?? 0, demand: int(n.demand) ?? 0, stock: int(n.stock) ?? 0, ...(runs === null ? {} : { runs }) }] : [];
});

/**
 * The formulas of the reactions an engine answer runs, whoever owns them: from the node's blueprint, else from one of its jobs (job id
 * `<node key>:<ordinal>`). Null when a running reaction names none.
 */
export function formulasOf(result: unknown): Formula[] | null {
  const byType = new Map<number, string[]>();
  const raw = new Map(list(rec(result).nodes).map(rec).map((n) => [n.key, n]));
  const jobs = list(rec(result).jobs).map(rec);
  for (const n of nodesOf(result).filter(reacts)) {
    const type = int(rec(raw.get(n.key)?.blueprint).typeId) ?? int(jobs.find((j) => typeof j.id === 'string' && j.id.startsWith(`${n.key}:`))?.blueprintTypeId);
    if (type === null) return null;
    byType.set(type, [...(byType.get(type) ?? []), n.key]);
  }
  return [...byType].map(([typeId, nodes]) => ({ typeId, nodes }));
}

/**
 * The project total of an engine answer (hundredths of ISK), on the live reads and the input it was planned with. `toBuy` are the formulas
 * no pilot owns, null where nobody asked: a plan that runs a reaction has no known total then.
 */
export const projectTotal = (result: unknown, live: Live | null, input: { readonly priceBasis?: unknown }, toBuy: readonly Formula[] | null): bigint | null =>
  projectParts(result, live, input, toBuy)?.total ?? null;

/** What the plan buys, one line per entry of its buy list. */
const buyLinesOf = (result: unknown): Array<{ typeId: number; quantity: number }> => list(rec(result).buyList).map(rec).flatMap((b) => {
  const typeId = int(b.typeId); const quantity = int(b.quantity);
  return typeId !== null && quantity !== null && quantity > 0 ? [{ typeId, quantity }] : [];
});

/** `projectTotal` with the formulas it charges and leaves out; null where the total is. */
export function projectParts(result: unknown, live: Live | null, input: { readonly priceBasis?: unknown }, toBuy: readonly Formula[] | null): { total: bigint; formulas?: FormulaPricing } | null {
  const cost = engineCost(result);
  if (cost === null || live === null) return null;
  const nodes = nodesOf(result);
  if (toBuy === null && nodes.some(reacts)) return null;
  const x = extrasOf(nodes, buyLinesOf(result), live, input, toBuy ?? []);
  const total = sumTotal(cost, x);
  return total === null ? null : { total, ...(x.formulas === undefined ? {} : { formulas: x.formulas }) };
}

/**
 * What `projectTotal` misses on the same reads (`summary.costLacks`); undefined when nothing, or when there is no total. `books` counts each type
 * in the total, bought or a priced formula, without an own price, whose order book was not read: the hub's, which decides the price even where
 * Home fills the line, or that of a Home the player can read (old orders whose new read is out count as not read). At my market the hub fills
 * only what the orders there cannot, so its book counts only then. A book with too many orders to read never comes, so it does not count, and an
 * empty one was read. A formula without a price counts in `formulas` alone.
 */
export function totalLacks(result: unknown, live: Live | null, input: { readonly priceBasis?: unknown }, toBuy: readonly Formula[] | null): CostLacks | undefined {
  const parts = projectParts(result, live, input, toBuy);
  if (parts === null || live === null) return undefined;
  const lines = parts.formulas?.lines ?? [];
  const books = booksOut([...buyLinesOf(result), ...lines.filter((l) => l.cost !== null)], live, input).size;
  const formulas = new Set(lines.filter((l) => l.cost === null).map((l) => l.typeId)).size;
  return books + formulas === 0 ? undefined : { ...(books > 0 ? { books } : {}), ...(formulas > 0 ? { formulas } : {}) };
}

/** The order books of what the plan buys that were not read, by the rule of `totalLacks`; also for a plan without a total. */
export const booksUnread = (result: unknown, live: Live, input: { readonly priceBasis?: unknown }): number => booksOut(buyLinesOf(result), live, input).size;

type Bought = readonly { typeId: number; quantity?: number }[];

/** The units bought of each type; a formula line has no quantity: it is one of its kind. */
const unitsOf = (bought: Bought): Map<number, bigint> => {
  const wanted = new Map<number, bigint>();
  for (const { typeId, quantity } of bought) wanted.set(typeId, (wanted.get(typeId) ?? 0n) + BigInt(quantity ?? 1));
  return wanted;
};

/**
 * The types the hub fills a line of, whose volume for hauling was not read yet: a read the total waits for, counted as a book. A type that has no
 * volume at all never will be hauled, and one with an own price is not.
 */
export function volumesOut(bought: Bought, live: Live, input: { readonly priceBasis?: unknown }): ReadonlySet<number> {
  const at = withBasis(live, input), basis = basisOf({ priceBasis: at.priceBasis });
  if (live.volumeNone === undefined || basis.haul === undefined || (basis.home !== undefined && homeIsHub(basis.home, basis.hub))) return new Set();
  const hubCells = new Map((live.prices ?? []).map((x) => [x.typeId, x]));
  // A formula line (no quantity) is priced at sell whatever the side (formulaLive), so Home fills it at sell; an item line at the project's basis.
  const out = new Set<number>();
  for (const [lines, under] of [[bought.filter((b) => b.quantity !== undefined), at], [bought.filter((b) => b.quantity === undefined), formulaLive(at)]] as const) {
    for (const [t, n] of unitsOf(lines)) {
      if (Object.hasOwn(live.ownPrices ?? {}, String(t)) || live.volumes?.has(t) === true || live.volumeNone!.has(t)) continue;
      const hub = hubCells.get(t);
      if (hub === undefined || pricedOf(hub, under).home < n) out.add(t);
    }
  }
  return out;
}

/** The types among these with an order book, or a volume, the total waits for (`totalLacks`). */
export function booksOut(bought: Bought, live: Live, input: { readonly priceBasis?: unknown }): ReadonlySet<number> {
  const basis = basisOf({ priceBasis: withBasis(live, input).priceBasis });
  const home = homeOf(basis);
  const homeCells = basis.side === 'market' ? live.market : live.home;
  const waitsForHome = home !== null && live.homeOff !== true && !homeIsHub(home, basis.hub);
  const hubCells = new Map((live.prices ?? []).map((x) => [x.typeId, x]));
  const wanted = unitsOf(bought);
  const volumes = volumesOut(bought, live, input);
  const unread = (t: number): boolean => {
    if (Object.hasOwn(live.ownPrices ?? {}, String(t))) return false;
    if (volumes.has(t)) return true;
    const hub = hubCells.get(t), atHome = homeCells?.get(t);
    if (basis.side === 'market' && live.homeOld?.has(t) !== true && marketReady(atHome, live.now) && atHome!.depth!.ladder.reduce((n, s) => n + s.qty, 0n) >= wanted.get(t)!) return false;
    if (hub?.depthReason !== 'depth_too_large' && (hub?.depth === undefined || live.now >= freshUntil(hub.depth) || live.hubOld?.has(t) === true)) return true;
    return waitsForHome && (homeUnread(atHome, live.now) || live.homeOld?.has(t) === true);
  };
  return new Set([...wanted.keys()].filter(unread));
}
