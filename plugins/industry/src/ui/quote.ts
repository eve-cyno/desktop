// What a quantity of one item costs at the hub, through the price reader every bought item of Build or buy already uses
// (the Jita sell or buy basis of `live` and the Home path, hauling included: `pricedOf`; a formula is quoted under `formulaLive`, always at sell), and the reason when it has no price. Nothing is stored.
import { pricedOf } from '../plan/snapshots.js';
import type { Live } from '../plan/snapshots.js';
import { lineCost } from '../prices/linecost.js';
import { noEntryWhy } from '../prices/entry.js';
import type { NoEntryWhy } from '../prices/entry.js';
import type { PriceCell } from '../prices/cache.js';

export interface Quote { cost: bigint | null; why: NoEntryWhy | null }

/** The cost of `qty` of the cell's item (hundredths of ISK), or null with why: `no_sell_orders`, `stale` (an expired read) or `unread` (no cell, or none read yet). */
export function quote(cell: PriceCell | undefined, live: Live, qty: bigint): Quote {
  if (cell === undefined) return { cost: null, why: 'unread' };
  const { price } = pricedOf(cell, live);
  if (price === null) return { cost: null, why: noEntryWhy(cell, live.now) ?? 'unread' };
  const c = lineCost(price, qty).cost;
  return c === null ? { cost: null, why: 'unread' } : { cost: c, why: null };
}
