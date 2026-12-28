// Value points (`value_point`): the worth of one holder, stored after each assets sync (swap or unchanged) and once per
// holder with a snapshot when the first price book arrives. The numbers are logic/worth.ts's computeWorth on the holder's rows: this file reads
// the rows, hands them over and stores the result; it holds no worth rule of its own.
//
// Rules of the stored row:
//  - No point without a price book (a point of pending rows would read as a fall to 0 on the chart) and none without an asset snapshot.
//  - A business line (wallet, sell orders, escrow, contracts) is null when its kind has never synced; computeWorth says so, the NOT NULL column
//    stores it as 0 and its bit in `null_lines` is set (NULL_LINE_BIT), so a 0 that is no value is told apart from a real 0. The Items line of a
//    holder with a snapshot is null only when every row is pending, which a point (taken only with a book) does not meet; it has its bit too.
//  - The Items counts and the sell-order counts are kept apart (schema v3): they are `counts.items` and `counts.sellOrders` of one computeWorth call.
//    The item rows of contracts valued by their items are a third set (schema v5): `counts.contracts` (`contract_items`, `contract_priced`).
//  - `too_large` (a full database): the point is skipped, the swap before it stands, the skip is counted and the database-banner input is set until a
//    later point fits. Any other store error loses the point and is not counted. Nothing here throws: a point is history, never the sync.
//  - The skip counter is the one of every history write (value points, journal, transactions: noteHistorySkip). It is held in memory per store,
//    not in `meta`: a write at the full quota would be refused as well, and the banner shows the state, not the count.
import type { SqlValue } from '../ports.js';
import type { Store } from '../store/store.js';
import {
  computeWorth, contractItemsOf, contractRowOf, orderRowOf, type AssetGroup, type ContractRow, type HolderData, type LineKey, type OrderRow, type PriceCtx,
} from '../logic/worth.js';
import {
  NULL_LINE_BIT, assetGroupsQuery, bookQuery, contractItemsQuery, contractsQuery, corpHoldersQuery, holdersQuery, ordersQuery, snapshotQuery, syncedCorpKindsQuery, syncedKindsQuery, valuePointWrite, walletQuery,
  type ValuePointRow,
} from '../store/queries-worth.js';

/** The store calls a point needs (the prices runner holds only these). */
export type PointStore = Pick<Store, 'all' | 'write'>;

/** What one call did: `written`, or why there is no point. */
export type PointResult = 'written' | 'no_book' | 'no_snapshot' | 'skipped_full' | 'failed';

/** Price staleness changes neither a value nor the priced count (prices.ts 7.2), so the stored point does not depend on this setting. */
const STALE_HOURS = 6;

/** History writes refused with `too_large`, per store: `skipped` counts them, `fullAt` (the database-banner input) is set by a refusal and cleared by a point. */
export interface HistorySkips { skipped: number; fullAt: number | null }
const skips = new WeakMap<PointStore, HistorySkips>();

/** The skip count and the database-banner input of a store (zero and null before the first refusal). */
export function historySkips(store: PointStore): HistorySkips {
  const s = skips.get(store);
  return { skipped: s?.skipped ?? 0, fullAt: s?.fullAt ?? null };
}

/** Counts one history write of `store` refused with `too_large` at `now` (a value point, a journal or a transactions write) and sets the database-banner input. */
export function noteHistorySkip(store: PointStore, now: number): void {
  const s = skips.get(store) ?? { skipped: 0, fullAt: null };
  skips.set(store, { skipped: s.skipped + 1, fullAt: s.fullAt ?? now });
}

const num = (v: SqlValue): number => Number(v);
const numOrNull = (v: SqlValue): number | null => (v === null ? null : Number(v));

/** Rows of a query as objects keyed by column. */
async function rowsOf(store: PointStore, q: Parameters<Store['all']>[0]): Promise<Record<string, SqlValue>[]> {
  const r = await store.all(q);
  return r.rows.map((row) => Object.fromEntries(r.columns.map((c, i) => [c, row[i] ?? null])));
}

/** Everything one point needs, read from the store. null = no snapshot. */
interface PointInputs { holder: HolderData; prices: PriceCtx['prices']; custom: Map<string, number> }

/** `corp` is a corporation holder (`holder` is the corporation, `owner` its reader): its snapshot, wallet and orders are the corporation's own kinds, its orders are all its own (the
 * rows come from the corporation's endpoint, their `is_corporation` flag says nothing here), and it has no contracts line: contracts count 0. */
async function readInputs(store: PointStore, owner: number, holder: number, corp = false): Promise<PointInputs | null> {
  const snap = await rowsOf(store, snapshotQuery(owner, holder, corp));
  if (snap.length === 0) return null;
  const kinds = new Set((await rowsOf(store, corp ? syncedCorpKindsQuery(owner, holder) : syncedKindsQuery(owner))).map((r) => String(r.kind)));
  const synced = { has: (k: 'wallet' | 'orders' | 'contracts'): boolean => (corp ? (k === 'contracts' ? true : kinds.has(k === 'wallet' ? 'corp_wallets' : 'corp_orders')) : kinds.has(k)) };
  const prices = new Map<number, { average: number | null; adjusted: number | null }>();
  const custom = new Map<string, number>();
  const notePrice = (r: Record<string, SqlValue>, typeId: number, variant: 'item' | 'copy'): void => {
    if (r.average !== null || r.adjusted !== null) prices.set(typeId, { average: numOrNull(r.average), adjusted: numOrNull(r.adjusted) });
    if (r.custom !== null) custom.set(`${typeId}:${variant}`, num(r.custom));
  };

  const assets: AssetGroup[] = (await rowsOf(store, assetGroupsQuery(owner, holder))).map((r) => {
    const g: AssetGroup = { typeId: num(r.type_id), isCopy: num(r.is_copy) !== 0, quantity: num(r.quantity), rows: num(r.n) };
    notePrice(r, g.typeId, g.isCopy ? 'copy' : 'item');
    return g;
  });

  let wallet: number | null = null;
  if (synced.has('wallet')) {
    const w = (await rowsOf(store, walletQuery(owner, holder)))[0];
    wallet = w !== undefined ? num(w.balance) : 0;
  }

  let orders: OrderRow[] | null = null;
  if (synced.has('orders')) {
    // One mapping with the Worker (logic/worth.ts orderRowOf, contractRowOf): the null rules live there.
    orders = (await rowsOf(store, ordersQuery(owner, holder))).map((r) => {
      const o = corp ? { ...orderRowOf(r), isCorporation: false } : orderRowOf(r);
      notePrice(r, o.typeId, 'item');
      return o;
    });
  }

  let contracts: ContractRow[] | null = null;
  if (corp) contracts = [];
  else if (synced.has('contracts')) {
    const itemRows = await rowsOf(store, contractItemsQuery(owner, holder));
    for (const r of itemRows) notePrice(r, num(r.type_id), num(r.is_copy) !== 0 ? 'copy' : 'item');
    const itemsOf = contractItemsOf(itemRows);
    contracts = (await rowsOf(store, contractsQuery(owner, holder))).map((r) => contractRowOf(r, itemsOf)).filter((c): c is ContractRow => c !== null);
  }

  return { holder: { holderId: holder, dataAsOf: numOrNull(snap[0]!.data_as_of), assets, wallet, orders, contracts }, prices, custom };
}

/**
 * The stored row of one holder's point, from its inputs and the book (pure). The lines and both count sets come from one computeWorth call on all of the holder's data; the
 * Items and sell-order counts are the per-line `counts` of the same call, so no rule is copied here.
 */
export function pointRow(owner: number, inputs: PointInputs, book: { fetchedAt: number }, now: number, holderKind: 'char' | 'corp' = 'char'): ValuePointRow {
  const p: PriceCtx = {
    book, prices: inputs.prices, custom: (t, v) => inputs.custom.get(`${t}:${v}`), now, staleHours: STALE_HOURS,
  };
  const h = inputs.holder;
  const all = computeWorth(h, p);
  const l = all.lines;
  let nullLines = 0;
  for (const k of Object.keys(NULL_LINE_BIT) as LineKey[]) if (l[k] === null) nullLines |= NULL_LINE_BIT[k];
  return {
    ownerCharId: owner, holderKind, holderId: h.holderId, takenAt: now, tier: 'hour',
    itemsIsk: l.items ?? 0, walletIsk: l.wallet ?? 0, sellOrdersIsk: l.sellOrders ?? 0, escrowIsk: l.escrow ?? 0, contractsIsk: l.contracts ?? 0,
    items: all.counts.items.items, priced: all.counts.items.priced, sellItems: all.counts.sellOrders.items, sellPriced: all.counts.sellOrders.priced,
    contractItems: all.counts.contracts.items, contractPriced: all.counts.contracts.priced,
    nullLines, priceAsOf: book.fetchedAt,
  };
}

const codeOf = (e: unknown): unknown => (e !== null && typeof e === 'object' ? (e as { code?: unknown }).code : undefined);

/** Takes and stores one point of `holder` (owned by `owner`) at `now`. Never throws. */
export async function takeValuePoint(store: PointStore, owner: number, holder: number, now: number, holderKind: 'char' | 'corp' = 'char'): Promise<PointResult> {
  let row: ValuePointRow;
  try {
    const b = (await rowsOf(store, bookQuery()))[0];
    if (b === undefined || b.fetched_at === null) return 'no_book';
    const inputs = await readInputs(store, owner, holder, holderKind === 'corp');
    if (inputs === null) return 'no_snapshot';
    row = pointRow(owner, inputs, { fetchedAt: num(b.fetched_at) }, now, holderKind);
  } catch {
    return 'failed';
  }
  const w = valuePointWrite(row);
  try {
    await store.write(w.name, w.statements);
  } catch (e) {
    if (codeOf(e) !== 'too_large') return 'failed';
    noteHistorySkip(store, now);
    return 'skipped_full';
  }
  const s = skips.get(store);
  if (s !== undefined && s.fullAt !== null) skips.set(store, { skipped: s.skipped, fullAt: null });
  return 'written';
}

/** One point per holder with a snapshot (the first price book). Returns how many were written. Never throws. */
export async function takeValuePointsForAll(store: PointStore, now: number): Promise<number> {
  let holders: Record<string, SqlValue>[], corps: Record<string, SqlValue>[];
  try {
    [holders, corps] = [await rowsOf(store, holdersQuery()), await rowsOf(store, corpHoldersQuery())];
  } catch {
    return 0;
  }
  let written = 0;
  for (const h of holders) if ((await takeValuePoint(store, num(h.owner_char_id), num(h.subject_id), now)) === 'written') written++;
  for (const h of corps) if ((await takeValuePoint(store, num(h.owner_char_id), num(h.subject_id), now, 'corp')) === 'written') written++;
  return written;
}
