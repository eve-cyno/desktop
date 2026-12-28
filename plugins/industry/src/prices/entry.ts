// A price cell as the engine's PriceEntry (eve-cyno-data industry/plan_stock.go): every price in whole hundredths of ISK, as bigint so
// the engine client's serializer writes integer tokens. The engine takes `source` only as "", "depth", "top" or "own"; the hub estimate
// is a top-of-book price, so it goes as "top" (the engine then warns `price_top_of_book`). No entry means `price_missing`.
import { freshUntil } from './cache.js';
import type { PriceCell } from './cache.js';

export interface PriceEntry {
  unit: bigint;
  ladder?: { price: bigint; qty: bigint; orderId?: bigint }[];
  source: 'depth' | 'top';
  /** Engine 2.4.0: what prices the part of the quantity beyond `ladder` (the hub's sell entry under a market basis). Never nested. */
  rest?: PriceEntry;
}

/** Unexpired depth with at least one sell order: the best ask and the ladder; else the estimate; else null. */
export function toPriceEntry(cell: PriceCell, now: number): PriceEntry | null {
  const d = cell.depth;
  if (d && now < freshUntil(d)) {
    if (d.ladder.length === 0) return null; // no sell order at the hub now (depthReason no_sell_orders): no price, not the estimate
    return { unit: d.ladder[0]!.price, ladder: d.ladder.map((s) => ({ ...s })), source: 'depth' };
  }
  if (cell.estimate) return { unit: cell.estimate.unit, source: 'top' };
  return null;
}

/** Why toPriceEntry has no entry for a cell; null when it has one. Only `no_sell_orders` says the hub has none. */
export type NoEntryWhy = 'no_sell_orders' | 'stale' | 'unread';

/**
 * The three null cases of toPriceEntry: an unexpired depth read with no sell order (`no_sell_orders`, the only one that says the hub has
 * none); an expired depth read and no estimate (`stale`); nothing read and no estimate: queued, pending, failed or none (`unread`).
 */
export function noEntryWhy(cell: PriceCell, now: number): NoEntryWhy | null {
  if (toPriceEntry(cell, now) !== null) return null;
  const d = cell.depth;
  if (d && now < freshUntil(d)) return 'no_sell_orders';
  return d ? 'stale' : 'unread';
}
