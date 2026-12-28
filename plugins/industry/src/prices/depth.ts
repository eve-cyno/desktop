// Market depth: the orders of one type at one station, as a sell ladder and a buy ladder, read from public ESI
// `/markets/{region_id}/orders?type_id=&page=` through the gateway on lane 3 (one token per page). The broker asks for both order types,
// so one read of a region serves both sides and every station in it (`fetchRegion`, then `stationDepth`). Only orders placed at the
// station count: a buy order placed elsewhere whose range reaches it is not in the buy ladder. Page 1 names the page count; past
// MAX_PAGES the type keeps its estimate with `depth_too_large`, because a partial ladder would be cheaper than the market. For the
// same reason the whole read fails, with no ladder, when any page fails (`esi_<status>`), when a page body is not an array of records
// (`bad_body`), or when a later page names another page count than page 1 (`page_drift`: the book moved between pages, so an order may
// be missing or counted twice). A malformed sell order at a station fails that station (`bad_body`); a malformed buy order there only
// leaves its buy ladder unknown. An order seen on two pages is counted once (by order id).
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import type { Clock } from './bucket.js';
import type { Lane } from './gateway.js';
import { MAX_HUNDREDTHS, toHundredths } from './hubs.js';

export const MAX_PAGES = 10;
/** The expiry used when ESI names none (UNVERIFIED: the orders route's documented cache is 300 s). */
export const DEFAULT_EXPIRY_MS = 300_000;
/**
 * The shortest expiry kept: an `expiresAt` already past, or nearer than this, is moved to now + MIN_EXPIRY_MS so a type is not asked
 * again at once (UNVERIFIED choice: 30 s, a tenth of the route's cache, against a clock skew or a stale cached answer).
 */
export const MIN_EXPIRY_MS = 30_000;

/** The gateway as depth uses it (src/prices/gateway.ts `EsiGateway.get`). `signal` withdraws a call that still waits. */
export interface DepthLane { get(lane: Lane, p: EsiGetParams, o?: { signal?: AbortSignal }): Promise<EsiResult> }

/** Where depth is read: a trade hub (`Hub`) or any NPC station with its region. */
export interface Market { region: number; station: number }

export interface LadderStep { price: bigint; qty: bigint; orderId?: bigint }
/**
 * `ladder`: the sell orders, cheapest first. `buyLadder`: the buy orders, highest first; absent when it is not known (a malformed buy
 * order at the station), empty when there is none. `fetchedAt` and `expiresAt` are those of the region read.
 */
export interface Depth { ladder: LadderStep[]; buyLadder?: LadderStep[]; fetchedAt: string; expiresAt: string; pages: number }
export type DepthResult =
  | { ok: true; depth: Depth }
  /** `expiresAt`: page 1's expiry, the earliest time the type is worth asking again. */
  | { ok: false; reason: 'depth_too_large'; pages: number; expiresAt: string }
  | { ok: false; error: string };

/** One order of the type anywhere in the region, its values as ESI wrote them: `stationDepth` checks those of the station it reads. */
export interface BookOrder { location: unknown; buy: unknown; price: unknown; qty: unknown; id: unknown }
export interface RegionBook { orders: BookOrder[]; fetchedAt: string; expiresAt: string; pages: number }
export type RegionResult = { ok: true; book: RegionBook } | Exclude<DepthResult, { ok: true }>;

const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The orders at the station on one side as ladder steps, each order id once; null when one of them is malformed (a price that is not a
 * finite number above 0, a volume_remain that is not a whole number >= 0). An order with 0 units left is no step and is skipped. A well-formed price the engine does not take (under half a
 * hundredth, above MAX_HUNDREDTHS) only skips that order. An order that does not say its side is on neither.
 */
function stepsOf(orders: readonly BookOrder[], station: number, buy: boolean): LadderStep[] | null {
  const out: LadderStep[] = [];
  const seen = new Set<bigint>();
  for (const o of orders) {
    if (o.buy !== buy || o.location !== station) continue;
    const p = o.price;
    const q = o.qty;
    if (q === 0) continue; // an order with no units left is no step, whatever its price: it cannot be bought from or sold to
    if (typeof p !== 'number' || !Number.isFinite(p) || p <= 0) return null;
    if (typeof q !== 'number' || !Number.isSafeInteger(q) || q < 0) return null;
    const price = toHundredths(p);
    if (price === null) continue;
    const qty = BigInt(q);
    if (qty > MAX_HUNDREDTHS) continue; // the engine's maxDemand bound
    const step: LadderStep = { price, qty };
    // An order id is kept only when the double holds it exactly; the engine's orderId is optional.
    if (typeof o.id === 'number' && Number.isSafeInteger(o.id) && o.id > 0) {
      step.orderId = BigInt(o.id);
      if (seen.has(step.orderId)) continue;
      seen.add(step.orderId);
    }
    out.push(step);
  }
  return out;
}

const cmp = (a: bigint, b: bigint): number => (a < b ? -1 : a > b ? 1 : 0);
const byId = (x: LadderStep, y: LadderStep): number => cmp(x.orderId ?? 0n, y.orderId ?? 0n);

/** The depth of one station from a region read: `bad_body` when a sell order there is malformed. */
export function stationDepth(book: RegionBook, station: number): DepthResult {
  const ladder = stepsOf(book.orders, station, false);
  if (!ladder) return { ok: false, error: 'bad_body' };
  ladder.sort((x, y) => cmp(x.price, y.price) || byId(x, y));
  const buys = stepsOf(book.orders, station, true)?.sort((x, y) => cmp(y.price, x.price) || byId(x, y));
  const { fetchedAt, expiresAt, pages } = book;
  return { ok: true, depth: { ladder, ...(buys ? { buyLadder: buys } : {}), fetchedAt, expiresAt, pages } };
}

/** The error of a region read that was withdrawn before it went out: no failure. */
export const WITHDRAWN = 'withdrawn';

const codeOf = (e: unknown): string => {
  const c = isRec(e) || e instanceof Error ? (e as { code?: unknown }).code : undefined;
  return typeof c === 'string' && c !== '' ? c : 'esi_error';
};

/** The earliest `expiresAt` of the answers, DEFAULT_EXPIRY_MS when none names one, never before now + MIN_EXPIRY_MS. */
export function expiryOf(answers: readonly EsiResult[], now: number): string {
  let expires = Infinity;
  for (const a of answers) if (a.expiresAt !== null && a.expiresAt < expires) expires = a.expiresAt;
  if (expires === Infinity) expires = now + DEFAULT_EXPIRY_MS;
  return new Date(Math.max(expires, now + MIN_EXPIRY_MS)).toISOString();
}

/** Reads the orders of one type in one region, both sides. Never rejects: an error is `{ ok: false, error: code }`; `signal` withdraws the pages that still wait (WITHDRAWN). */
export async function fetchRegion(gw: DepthLane, clock: Clock, characterId: number, region: number, typeId: number, signal?: AbortSignal): Promise<RegionResult> {
  const page = (n: number): Promise<EsiResult> =>
    gw.get(3, { characterId, path: `/markets/${region}/orders`, query: { type_id: typeId, page: n } }, signal && { signal });
  try {
    const first = await page(1);
    if (first.status !== 200) return { ok: false, error: `esi_${first.status}` };
    const pages = first.pages === null ? 1 : first.pages;
    if (!Number.isSafeInteger(pages) || pages < 1) return { ok: false, error: 'bad_body' };
    if (pages > MAX_PAGES) return { ok: false, reason: 'depth_too_large', pages, expiresAt: expiryOf([first], clock.now()) };
    const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => page(i + 2)));
    const answers = [first, ...rest];
    const orders: BookOrder[] = [];
    for (const a of answers) {
      if (a.status !== 200) return { ok: false, error: `esi_${a.status}` };
      if (a !== first && a.pages !== first.pages) return { ok: false, error: 'page_drift' };
      if (!Array.isArray(a.body)) return { ok: false, error: 'bad_body' };
      for (const o of a.body as unknown[]) {
        if (!isRec(o)) return { ok: false, error: 'bad_body' };
        if (o.type_id === typeId) orders.push({ location: o.location_id, buy: o.is_buy_order, price: o.price, qty: o.volume_remain, id: o.order_id });
      }
    }
    const now = clock.now();
    return { ok: true, book: { orders, fetchedAt: new Date(now).toISOString(), expiresAt: expiryOf(answers, now), pages } };
  } catch (e) {
    return { ok: false, error: codeOf(e) };
  }
}
