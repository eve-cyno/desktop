// Worth lines of one holder and of a set of holders. Pure: no store, no host, no Worker.
import { unitPrice, type HubPriceCtx, type UnitPrice } from './prices.js';

export type LineKey = 'items' | 'wallet' | 'sellOrders' | 'escrow' | 'contracts';

/** The bit of each line in `value_point.null_lines` (schema v3). A set bit: the line had no data, its stored ISK 0 is not a value. */
export const NULL_LINE_BIT: Readonly<Record<LineKey, number>> = { items: 1, wallet: 2, sellOrders: 4, escrow: 8, contracts: 16 };

/** Everything the price rule needs besides the row (the only price rule is `unitPrice()` of prices.ts). */
export interface PriceCtx {
  /** null = no price book yet (every uncustomised, non-copy row is `pending`). */
  book: { fetchedAt: number } | null;
  prices: ReadonlyMap<number, { average: number | null; adjusted: number | null }>;
  custom: (typeId: number, variant: 'item' | 'copy') => number | undefined;
  now: number;
  staleHours: number;
  /** A hub price basis in force. Absent = the ESI average, which is what value points and the `assets.owned` worth always use. */
  hub?: HubPriceCtx | null;
}

/**
 * Asset rows of one holder grouped by (typeId, isCopy), as the page's grouped query returns them.
 * `quantity` is the SUM over the group and `rows` the COUNT(*). Each group is priced once: value = quantity x unit.
 * `rows` is what the Items counts and the coverage count (a row, not a unit).
 */
export interface AssetGroup { typeId: number; isCopy: boolean; quantity: number; rows: number }

/** A character order of `market_order` (v2). Times are epoch ms. */
export interface OrderRow {
  typeId: number; isBuy: boolean; volumeRemain: number; escrow: number | null; issuedAt: number;
  state: string; isCorporation: boolean;
}

/** An included item of a contract (`contract_item.is_included = 1`). `isCopy` is `raw_quantity = -2`. */
export interface ContractItemRow { typeId: number; isCopy: boolean; quantity: number }

/** A row of `contract`. Prices in ISK. `buyout` is 0 or null for an auction without a buyout. */
export interface ContractRow {
  contractId: number; contractType: string; status: string; issuerId: number; assigneeId: number | null; acceptorId: number | null;
  forCorporation: boolean; price: number; buyout: number | null; issuedAt: number;
  /** `expires_at`; null = unknown. Not used for the value: an outstanding contract past it keeps its items until the issuer deletes it in the game, and ESI keeps it outstanding. */
  expiresAt: number | null;
  /**
   * The included items when they are known (`items_state = 'ok'`; an empty list is a real, known list), else null: not read yet, failed, or no longer
   * listed by the game (`none`, `error`, `gone`). Known items give the value of the contract; null falls back to the asking price.
   */
  items: readonly ContractItemRow[] | null;
}

/** A cell of a store row (the store's SqlValue; not imported, logic stays free of ports). */
export type DbCell = number | string | null;
/** A store row keyed by column name. */
export type DbRow = Readonly<Record<string, DbCell>>;

/**
 * The issue time of an order whose `issued_at` is NULL: later than any D_h, so the order is never placed against a snapshot, while a buy
 * order's escrow still counts (escrow has no issue-time guard). Finite, so the Worker protocol carries it.
 */
export const ISSUED_UNKNOWN = Number.MAX_SAFE_INTEGER;

const isNull = (v: DbCell | undefined): boolean => v === null || v === undefined;
const cellNum = (v: DbCell | undefined): number => Number(v);
const cellNumOrNull = (v: DbCell | undefined): number | null => (isNull(v) ? null : Number(v));

/**
 * A `market_order` row (columns of `worth.orders`) as an OrderRow. The one mapping of the value point (sync/valuepoint.ts) and the Worker
 * (worker/worth.ts), so the two cannot drift. A NULL `issued_at` is ISSUED_UNKNOWN.
 */
export function orderRowOf(r: DbRow): OrderRow {
  return {
    typeId: cellNum(r.type_id), isBuy: cellNum(r.is_buy) !== 0, volumeRemain: cellNum(r.volume_remain), escrow: cellNumOrNull(r.escrow),
    issuedAt: isNull(r.issued_at) ? ISSUED_UNKNOWN : cellNum(r.issued_at),
    state: String(r.state) as OrderRow['state'], isCorporation: cellNum(r.is_corporation) !== 0,
  };
}

/**
 * A `contract` row (columns of `worth.contracts`) as a ContractRow, or null when it is left out of every line: no issue time (it cannot be placed
 * against D_h), no issuer (it matches no holder) or no price where the value is the price (its value is unknown, not 0): an item exchange or
 * an auction without a buyout above 0. An auction with a buyout above 0 is worth its buyout, so a NULL price is kept there as 0, which no
 * line reads. A NULL `for_corporation` is false. Shared as orderRowOf is.
 */
export function contractRowOf(r: DbRow, itemsOf?: ReadonlyMap<number, readonly ContractItemRow[]>): ContractRow | null {
  if (isNull(r.issued_at) || isNull(r.issuer_id)) return null;
  const buyout = cellNumOrNull(r.buyout);
  const byBuyout = String(r.contract_type) === 'auction' && buyout !== null && buyout > 0;
  // Known items (state ok and the rows were read with the contract) value the contract: a NULL price does not matter then. Without them it is the price.
  const items = String(r.items_state) === 'ok' && itemsOf !== undefined ? (itemsOf.get(cellNum(r.contract_id)) ?? []) : null;
  if (isNull(r.price) && !byBuyout && items === null) return null;
  return {
    contractId: cellNum(r.contract_id), contractType: String(r.contract_type), status: String(r.status), issuerId: cellNum(r.issuer_id),
    assigneeId: cellNumOrNull(r.assignee_id), acceptorId: cellNumOrNull(r.acceptor_id),
    forCorporation: !isNull(r.for_corporation) && cellNum(r.for_corporation) !== 0,
    price: isNull(r.price) ? 0 : cellNum(r.price), buyout, issuedAt: cellNum(r.issued_at), expiresAt: cellNumOrNull(r.expires_at), items,
  };
}

/**
 * The included items of the `worth.contract_items` rows (columns `contract_id`, `type_id`, `quantity`, `is_copy`; a row with `is_included` 0 is skipped) by contract.
 * One mapping for the value point and the Worth page, as contractRowOf is.
 */
export function contractItemsOf(rows: readonly DbRow[]): Map<number, ContractItemRow[]> {
  const out = new Map<number, ContractItemRow[]>();
  for (const r of rows) {
    if (!isNull(r.is_included) && cellNum(r.is_included) === 0) continue;
    const id = cellNum(r.contract_id);
    const list = out.get(id) ?? [];
    list.push({ typeId: cellNum(r.type_id), isCopy: !isNull(r.is_copy) && cellNum(r.is_copy) !== 0, quantity: cellNum(r.quantity) });
    out.set(id, list);
  }
  return out;
}

/**
 * Inputs of one holder (holder = owner = character). `null` for assets / wallet / orders / contracts = that endpoint has no data yet
 * (the line is `null`, not 0). `dataAsOf` is `D_h`, the Last-Modified of the asset snapshot (the issue-time guard); `null` = no snapshot.
 * `jobs` is accepted and never read: a run with any jobs equals the run with none.
 */
export interface HolderData {
  holderId: number; dataAsOf: number | null;
  assets: readonly AssetGroup[] | null; wallet: number | null;
  orders: readonly OrderRow[] | null; contracts: readonly ContractRow[] | null;
  jobs?: readonly unknown[];
}

/** Row counts of one line behind the coverage (the Items count): the Items rows, or the counted open personal sell-order rows. */
export interface WorthCounts {
  items: number;
  /** custom, estimated (copy or adjusted), fresh or stale. */
  priced: number;
  /** state `missing`. */
  missing: number;
  /** state `stale` (they are also priced). */
  stale: number;
  /** state `pending`. */
  pending: number;
  /** rows that are blueprint copies valued at the 0 ISK estimate (a custom `copy` price removes them from this count). */
  copies: number;
}

export interface WorthResult {
  /** All five lines, whatever the toggles. `null` = no data for that line. NaN never appears (a missing price adds nothing). */
  lines: Record<LineKey, number | null>;
  /** Sum of the lines that are on and non-null; `null` when none of the lines that are on has data. */
  total: number | null;
  /** Row counts per line, so that coverage can follow the line toggles; merge them with `countsFor`. */
  counts: { items: WorthCounts; sellOrders: WorthCounts; contracts: WorthCounts };
  /** contract ids counted in `lines.contracts`, ascending. */
  contractIds: number[];
}

const LINE_KEYS: readonly LineKey[] = ['items', 'wallet', 'sellOrders', 'escrow', 'contracts'];
const zeroCounts = (): WorthCounts => ({ items: 0, priced: 0, missing: 0, stale: 0, pending: 0, copies: 0 });

/** A line whose counted rows are all pending has no value yet (pending has "no value"); a mixed line stays a number (Partial). */
const pendingOnly = (c: WorthCounts): boolean => c.pending > 0 && c.priced === 0;

/**
 * The coverage counts that follow the line toggles ("the total and coverage follow"): the Items rows count while the Items line
 * is on, the sell-order rows only while the Sell orders line is on, the item rows of contracts valued by their items only while the Contracts line is on.
 * Default all on.
 */
export function countsFor(counts: WorthResult['counts'], on?: Partial<Record<LineKey, boolean>>): WorthCounts {
  const out = zeroCounts();
  const add = (c: WorthCounts): void => { for (const k of Object.keys(out) as (keyof WorthCounts)[]) out[k] += c[k]; };
  if (on?.items !== false) add(counts.items);
  if (on?.sellOrders !== false) add(counts.sellOrders);
  if (on?.contracts !== false) add(counts.contracts);
  return out;
}

/** Sum of the lines that are on and non-null; null when none of them has data. */
function totalOf(lines: Record<LineKey, number | null>, on?: Partial<Record<LineKey, boolean>>): number | null {
  let total: number | null = null;
  for (const k of LINE_KEYS) {
    const v = lines[k];
    if (v !== null && on?.[k] !== false) total = (total ?? 0) + v;
  }
  return total;
}

/**
 * The worth of one holder.
 *  items:      sum of group values with a priced state (copy = 0 ISK estimated, missing/pending add nothing).
 *  wallet:     `wallet`.
 *  sellOrders: open, not buy, not corporation orders with issuedAt <= dataAsOf (`dataAsOf` null counts none):
 *              volumeRemain x unitPrice(type, isCopy=false). Each counted row adds 1 to counts.items and, when priced, to priced;
 *              missing/pending/stale rows add to missing/pending/stale. A left-out order adds nothing anywhere.
 *  escrow:     sum of COALESCE(escrow, 0) of open, buy, not corporation orders (no issuedAt guard).
 *  contracts:  status 'outstanding', a contract past expiresAt still counts (it holds its items until the issuer deletes it), type item_exchange or auction, issuerId === holderId, not forCorporation, issuedAt <= dataAsOf;
 *              known items (`items` not null): the sum of priceOf() of the included items, each item row a counted row in `counts.contracts` (an unpriced
 *              item adds 0 and counts as without a price; a copy is 0 ISK estimated); otherwise the asking price, estimated, counting no row:
 *              auction: buyout > 0 ? buyout : price; item exchange: price. Courier, loan, unknown add 0. A list that is unknown never gives 0.
 *  A line of counted rows that are all pending (some pending, none priced) is `null`: no value yet. A wallet/orders/contracts input that is `null`
 *  (no successful sync of that kind) gives `null` lines, not 0.
 * `on` switches lines off for `total` only (default all on); `lines` still holds them. Merge `counts` with `countsFor(counts, on)`.
 */
export interface PricedEntry { line: 'items' | 'sellOrders' | 'contracts'; typeId: number; isCopy: boolean; quantity: number; u: UnitPrice }
/** `sink` (optional) is called for every priced row with the item behind it, so the caller can count one entry per type and holder. */
export function computeWorth(h: HolderData, p: PriceCtx, on?: Partial<Record<LineKey, boolean>>, sink?: (e: PricedEntry) => void): WorthResult {
  const counts = { items: zeroCounts(), sellOrders: zeroCounts(), contracts: zeroCounts() };
  /** One priced row (group or order): updates the counts of its line and returns its value, 0 when it has none (NaN never leaks). */
  const take = (counts: WorthCounts, u: UnitPrice, rows: number, entry?: Omit<PricedEntry, 'u'>): number => {
    if (entry) sink!({ ...entry, u });
    counts.items += rows;
    switch (u.state) {
      case 'missing': counts.missing += rows; break;
      case 'pending': counts.pending += rows; break;
      default:
        counts.priced += rows;
        if (u.state === 'stale') counts.stale += rows;
        if (u.state === 'estimated' && u.reason === 'copy') counts.copies += rows;
    }
    return Number.isNaN(u.value) ? 0 : u.value;
  };
  const lines: Record<LineKey, number | null> = { items: null, wallet: h.wallet, sellOrders: null, escrow: null, contracts: null };
  const contractIds: number[] = [];

  if (h.assets !== null) {
    let sum = 0;
    for (const g of h.assets) sum += take(counts.items, priceOf(p, g.typeId, g.isCopy, g.quantity), g.rows, sink && { line: 'items', typeId: g.typeId, isCopy: g.isCopy, quantity: g.quantity });
    lines.items = pendingOnly(counts.items) ? null : sum;
  }
  if (h.orders !== null) {
    let sells = 0, escrow = 0;
    for (const o of h.orders) {
      if (o.state !== 'open' || o.isCorporation) continue;
      if (o.isBuy) escrow += o.escrow ?? 0;
      else if (h.dataAsOf !== null && o.issuedAt <= h.dataAsOf) sells += take(counts.sellOrders, priceOf(p, o.typeId, false, o.volumeRemain), 1, sink && { line: 'sellOrders', typeId: o.typeId, isCopy: false, quantity: o.volumeRemain });
    }
    lines.sellOrders = h.dataAsOf === null || pendingOnly(counts.sellOrders) ? null : sells;
    lines.escrow = escrow;
  }
  if (h.contracts !== null) {
    let sum = 0, byPrice = 0;
    for (const c of h.contracts) {
      if (c.status !== 'outstanding' || c.issuerId !== h.holderId || c.forCorporation) continue;
      if (h.dataAsOf === null || c.issuedAt > h.dataAsOf) continue;
      if (c.contractType !== 'auction' && c.contractType !== 'item_exchange') continue;
      let v = 0;
      if (c.items !== null) for (const i of c.items) v += take(counts.contracts, priceOf(p, i.typeId, i.isCopy, i.quantity), 1, sink && { line: 'contracts', typeId: i.typeId, isCopy: i.isCopy, quantity: i.quantity });
      else {
        v = c.contractType === 'auction' ? (c.buyout !== null && c.buyout > 0 ? c.buyout : c.price) : c.price;
        byPrice++;
      }
      sum += v;
      contractIds.push(c.contractId);
    }
    // Items only, none priced yet (no book): no value, as the Items line.
    lines.contracts = byPrice === 0 && pendingOnly(counts.contracts) ? null : sum;
  }
  contractIds.sort((a, b) => a - b);
  return { lines, total: totalOf(lines, on), counts, contractIds };
}

/**
 * Several holders as one scope: lines are summed (a line is null only when every holder has null there), counts are summed per line,
 * contractIds are merged and ascending, total follows `on` as in computeWorth.
 */
export function combineWorth(rs: readonly WorthResult[], on?: Partial<Record<LineKey, boolean>>): WorthResult {
  const lines: Record<LineKey, number | null> = { items: null, wallet: null, sellOrders: null, escrow: null, contracts: null };
  const counts = { items: zeroCounts(), sellOrders: zeroCounts(), contracts: zeroCounts() };
  const ids: number[] = [];
  for (const r of rs) {
    for (const k of LINE_KEYS) if (r.lines[k] !== null) lines[k] = (lines[k] ?? 0) + r.lines[k]!;
    for (const line of ['items', 'sellOrders', 'contracts'] as const) for (const k of Object.keys(counts[line]) as (keyof WorthCounts)[]) counts[line][k] += r.counts[line][k];
    ids.push(...r.contractIds);
  }
  ids.sort((a, b) => a - b);
  return { lines, total: totalOf(lines, on), counts, contractIds: ids };
}

/** The unit price of one asset group or order row; exposed so views and the Worker share it. Same as `unitPrice()` with the PriceCtx filled in. */
export function priceOf(p: PriceCtx, typeId: number, isCopy: boolean, quantity: number): UnitPrice {
  return unitPrice({ typeId, isCopy, quantity, custom: p.custom, book: p.book, price: p.prices.get(typeId), now: p.now, staleHours: p.staleHours, hub: p.hub });
}
