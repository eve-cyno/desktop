// The cost of one buy line, a TypeScript port of the engine's rule (eve-cyno-data industry/plan_cost.go `pricedCostRest`, `pricedCostOne`,
// `priceWarns`; engine 2.5.0, data d7c75a2). Track's runner sends no prices (Track is price-free by design), so the engine leaves
// `buyList[].cost` out; Materials prices its own lines from the price cache with this and shows the figure only: nothing priced is stored
// (a price-free Track). test/linecost.test.ts holds it against values the engine computed. All figures are whole hundredths of ISK as bigint.
import type { PriceEntry } from './entry.js';

/** `top`: no order depth, every unit at the best price (price_top_of_book); `short`: the depth is short, the rest at the last order's price (price_depth_short); `rest`: the rest price covered a shortfall (price_rest_used). */
export type LineWarn = 'top' | 'short' | 'rest';
export interface LineCost { cost: bigint | null; warn: LineWarn | null }

const INT64_MAX = (1n << 63n) - 1n;

/** int64 arithmetic as the engine checks it: a sum or product past int64 is a failure (null). */
const fit = (v: bigint): bigint | null => (v > INT64_MAX ? null : v);

/** The orders cheapest first: by price, then order id (an absent id is 0), whatever order they came in. */
function sorted(ladder: NonNullable<PriceEntry['ladder']>): NonNullable<PriceEntry['ladder']> {
  return [...ladder].sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : (a.orderId ?? 0n) < (b.orderId ?? 0n) ? -1 : (a.orderId ?? 0n) > (b.orderId ?? 0n) ? 1 : 0));
}

/** `pricedCostOne`: no ladder, every unit at `unit`; a ladder is walked cheapest first and a shortfall costs the dearest order's price. */
function costOne(e: PriceEntry, qty: bigint): { cost: bigint; short: boolean } | null {
  if (e.ladder === undefined || e.ladder.length === 0) {
    const v = fit(e.unit * qty);
    return v === null ? null : { cost: v, short: false };
  }
  const steps = sorted(e.ladder);
  let left = qty;
  let cost = 0n;
  for (const s of steps) {
    if (left === 0n) break;
    const n = left < s.qty ? left : s.qty;
    const c = fit(cost + n * s.price);
    if (c === null) return null;
    cost = c;
    left -= n;
  }
  let short = false;
  if (left > 0n) {
    const c = fit(cost + left * steps[steps.length - 1]!.price);
    if (c === null) return null;
    cost = c;
    short = true;
  }
  return { cost, short };
}

/** `pricedCostRest` and the warning `priceWarns` and `buyCosts` give the line; `cost` is null on int64 overflow. */
export function lineCost(e: PriceEntry, quantity: bigint): LineCost {
  const none: LineCost = { cost: null, warn: null };
  let cost: bigint;
  let short: boolean;
  let rest = 0n;
  const hasLadder = e.ladder !== undefined && e.ladder.length > 0;
  // `hasPrice`: an entry with no ladder and no unit price above zero prices nothing; the engine leaves the item out of the cost.
  if (!hasLadder && e.unit <= 0n) return none;
  let have = 0n;
  if (e.rest !== undefined && hasLadder) {
    for (const s of e.ladder!) { have += s.qty; if (have >= quantity) break; }
  }
  if (e.rest !== undefined && hasLadder && have < quantity) {
    const own = costOne({ ...e, rest: undefined }, have);
    const rst = costOne(e.rest, quantity - have);
    if (own === null || rst === null) return none;
    const c = fit(own.cost + rst.cost);
    if (c === null) return none;
    cost = c; short = rst.short; rest = quantity - have;
  } else {
    const one = costOne(e, quantity);
    if (one === null) return none;
    cost = one.cost; short = one.short;
  }
  // The engine warns top of book when the entry has no ladder, or when the rest that priced units has none; short when the last order's price filled the end.
  const top = !hasLadder || (rest > 0n && (e.rest!.ladder === undefined || e.rest!.ladder.length === 0));
  return { cost, warn: top ? 'top' : short ? 'short' : rest > 0n ? 'rest' : null };
}
