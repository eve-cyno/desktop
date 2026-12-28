// The outbid mark of one order. Pure: no store, no host, no clock. The view words the tooltip from `tip`.
//
// Station books (watched NPC stations and structures) hold the best sell and buy among orders that are NOT the user's own, so the mark is exact:
// `best`, `tied`, `outbid`. The hub table cannot exclude the user's own orders, so a hub mark is only `bestOrTied` or `outbid`, or a dash (`newerThanBook`, `hubNoTable`, `hubNoRow`, `hubNoSide`); for now hub orders
// get no mark at all (`hubMarks` false).
//
// Range math and own-order exclusion are NOT here. A buy order elsewhere in the region whose range covers the station is not counted: station books and the hub
// table are station-only. The range rule and the exclusion of the user's own orders from a station book belong to the book build, not to this file.
//
// One newer-than-book rule for station and hub: when the book or table was built before the order was issued (`asOf` x 1000 below `issuedAtMs`) the mark is a
// dash `newerThanBook`, before any price comparison. Only then the prices decide.

// Prices: ESI prices carry two decimals. Both sides are rounded to cents before comparing, so float noise (100.0000001) neither ties nor splits; there is
// no other tolerance.

import { HUB_STATION_IDS } from './hubtable.js';
import { A10, OUTBID_TEXT } from '../strings.js';

export type Mark = 'none' | 'best' | 'tied' | 'outbid' | 'bestOrTied' | 'pending' | 'dash';

export interface OrderInput {
  isBuy: boolean; price: number; locationId: number;
  /** `market_order.issued_at`, unix milliseconds. */
  issuedAtMs: number;
  /** A corporation order; it marks exactly like a personal one. */
  corporation: boolean;
}
/** The `station_book` row for (location, type); `asOf` in unix seconds. */
export interface StationBookRow { bestSell: number | null; bestBuy: number | null; asOf: number }
/** The hub table row for (hub station, type), reduced to the order's side: `best` is the table's sell for a sell order, its buy for a buy order. `asOf` in unix seconds. */
export interface HubSideRow { best: number | null; asOf: number }
export interface MarkCtx {
  marksOn: boolean;
  /** False while the host has no hub table. */
  hubMarks: boolean;
  watched: ReadonlySet<number>;
  stationBook?: StationBookRow | null;
  hubRow?: HubSideRow | null;
  /** Dormant while `hubMarks` is false: a hub table is held. Without it a hub order is a dash `hubNoTable`; held with no `hubRow` is `hubNoRow`. */
  hubHeld?: boolean;
  /** The hub's name for the dash texts (`Jita`). */
  hubName?: string;
  /** A reason the caller gives for a watched place (a structure blocked after a 403, a stopped cycle). It wins over a held book. */
  failure?: { reason: string; text?: string } | null;
}
export interface MarkTip {
  place: number; side: 'sell' | 'buy'; bestOther: number | null; yours: number;
  /** Unix seconds of the book or table. */
  asOf: number; source: 'station' | 'hub';
}
export interface MarkResult { mark: Mark; reason?: string; text?: string; tip?: MarkTip }

const cents = (n: number): number => Math.round(n * 100);
export const centsEqual = (a: number, b: number): boolean => cents(a) === cents(b);

const NONE: MarkResult = { mark: 'none' };

export function markOrder(o: OrderInput, c: MarkCtx): MarkResult {
  if (!c.marksOn) return NONE;
  const side = o.isBuy ? 'buy' : 'sell';
  if (HUB_STATION_IDS.has(o.locationId)) {
    if (!c.hubMarks) return NONE;
    const hub = c.hubName ?? 'the hub';
    if (!c.hubRow) return c.hubHeld === true ? { mark: 'dash', reason: 'hubNoRow', text: A10.hubNoRow(hub) } : { mark: 'dash', reason: 'hubNoTable', text: A10.hubNoTable };
    const tip: MarkTip = { place: o.locationId, side, bestOther: c.hubRow.best, yours: o.price, asOf: c.hubRow.asOf, source: 'hub' };
    if (c.hubRow.asOf * 1000 < o.issuedAtMs) return { mark: 'dash', reason: 'newerThanBook', text: OUTBID_TEXT.newerThanBook, tip };
    const best = c.hubRow.best;
    // A row with no order on this side is a dash, not Best or tied.
    if (best === null) return { mark: 'dash', reason: 'hubNoSide', text: A10.hubNoSide(hub, side), tip };
    // Equal or worse: yours is the best (or tied with the table's, which may be your own order). Only a better price is an outbid.
    if (!centsEqual(best, o.price) && (o.isBuy ? cents(best) > cents(o.price) : cents(best) < cents(o.price))) return { mark: 'outbid', tip };
    return { mark: 'bestOrTied', tip };
  }
  if (!c.watched.has(o.locationId)) return NONE;
  if (c.failure) return { mark: 'dash', reason: c.failure.reason, ...(c.failure.text !== undefined ? { text: c.failure.text } : {}) };
  const b = c.stationBook;
  if (!b) return { mark: 'pending', text: OUTBID_TEXT.pending };
  const other = o.isBuy ? b.bestBuy : b.bestSell;
  const tip: MarkTip = { place: o.locationId, side, bestOther: other, yours: o.price, asOf: b.asOf, source: 'station' };
  if (o.issuedAtMs > b.asOf * 1000) return { mark: 'dash', reason: 'newerThanBook', text: OUTBID_TEXT.newerThanBook, tip };
  if (other === null) return { mark: 'best', tip };
  if (centsEqual(other, o.price)) return { mark: 'tied', tip };
  const better = o.isBuy ? cents(other) > cents(o.price) : cents(other) < cents(o.price);
  return { mark: better ? 'outbid' : 'best', tip };
}

/** A batch: `ctxFor` builds the context of one order (its book and hub row by location and type). */
export function markOrders<T extends OrderInput>(orders: readonly T[], ctxFor: (o: T) => MarkCtx): MarkResult[] {
  return orders.map((o) => markOrder(o, ctxFor(o)));
}
