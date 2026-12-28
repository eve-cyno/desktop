// The Worth tab in the Worker: totals per line and the rows of one breakdown for the holders of a mask.
// Items come from the column set (one pass, grouped by type and copy per holder, never one object per row); wallet, orders and contracts arrive in the
// message. Every rule (price, the unit guard, owner and corporation, asking price) is `logic/worth.ts`: this file only groups, places and orders.
import {
  combineWorth, computeWorth, contractRowOf, type ContractItemRow, countsFor, orderRowOf, type AssetGroup, type DbRow, type HolderData, type LineKey, type PriceCtx, type WorthResult,
} from '../logic/worth.js';
import type { HubPriceCtx } from '../logic/prices.js';
import { S06, WORTH_NAMES } from '../strings.js';
import { BIT_COPY, BIT_SINGLETON, type ColumnSet } from './columns.js';
import type { EngineEnv } from './engine.js';
import { UNPRICED_TOP, type UnpricedItem, type WorthBy, type WorthContract, type WorthMsg, type WorthOrder, type WorthResultMsg, type WorthRow } from './protocol.js';

/** A `worth.orders` row as the message's order: logic/worth.ts's orderRowOf (the value point's mapping) plus its place. */
export function worthOrderOf(r: DbRow): WorthOrder {
  return { ...orderRowOf(r), locationId: Number(r.location_id) };
}

/** A `worth.contracts` row as the message's contract, or null when logic/worth.ts's contractRowOf leaves it out; plus its place (null = unknown). */
export function worthContractOf(r: DbRow, itemsOf?: ReadonlyMap<number, readonly ContractItemRow[]>): WorthContract | null {
  const c = contractRowOf(r, itemsOf);
  if (c === null) return null;
  const s = r.start_location_id;
  return { ...c, items: c.items === null ? null : c.items.map(i => ({ ...i })), startLocationId: s === null || s === undefined ? null : Number(s) };
}

/** Bulk loops yield this often (the engine's YIELD_ROWS; not imported to keep the module graph acyclic). */
const SLICE = 4096;

/** What the worth request reads from the engine. */
export interface WorthSource {
  cols: ColumnSet;
  env: EngineEnv;
  book: { fetchedAt: number } | null;
  /** The price book entry of a type, or undefined. */
  price(typeId: number): { average: number | null; adjusted: number | null } | undefined;
  custom(typeId: number, variant: 'item' | 'copy'): number | undefined;
  /** The hub price basis in force; absent or null = the ESI average. */
  hub?: HubPriceCtx | null;
}

interface Acc { value: number; items: number; volume: number }
interface Group extends AssetGroup { value: number; volume: number }

/** Answers one `worth` message. Generator: yields every SLICE rows so the page fallback can run it in slices. */
export function* worthReply(src: WorthSource, m: WorthMsg): Generator<void, WorthResultMsg, void> {
  const { cols, env } = src;
  const on = m.lines;
  const orders = new Map(m.orders.map(e => [e.holder, e.rows] as const));
  const contracts = new Map(m.contracts.map(e => [e.holder, e.rows] as const));
  const wallets = new Map(m.wallets.map(e => [e.holder, e.balance] as const));

  const unitVolume = (typeId: number, single: boolean): number => {
    const v = env.types?.unitVolume(typeId, single);
    if (v !== undefined && v !== null) return v;
    const t = cols.types.get(typeId);
    return t ? (single ? t.volume : (t.packaged ?? t.volume)) ?? 0 : 0;
  };
  const categoryOf = (typeId: number): string => env.types?.type(typeId)?.categoryName ?? cols.types.get(typeId)?.category ?? WORTH_NAMES.noCategory;
  const placeName = (id: number | null): string => {
    const root = id === null ? undefined : cols.roots[cols.rootIndex(id)];
    // by place the rows have no system above them: say which system the floating items are in
    if (root && root.kind === 'system' && id !== null) { const sys = env.universe?.system(id)?.name; if (sys) return `${root.label} · ${sys}`; }
    return root && root.label !== '' ? root.label : id === null ? WORTH_NAMES.noPlace : S06.cell.unknownPlace(id);
  };

  // Pass 1: the rows in scope, grouped per holder; per-root sums only when the breakdown asks for them.
  const byPlace = m.by === 'place';
  const rootAcc = byPlace ? Array.from({ length: cols.roots.length }, (): Acc => ({ value: 0, items: 0, volume: 0 })) : [];
  const holders: { idx: number; data: HolderData; groups: Map<number, Group>; itemsVolume: number }[] = [];
  let sinceYield = 0;
  for (const idx of m.mask) {
    const entry = cols.holders.get(idx);
    if (!entry) continue;
    const seg = cols.segment(idx);
    const groups = new Map<number, Group>();
    let itemsVolume = 0;
    if (seg) {
      for (let r = seg.start; r < seg.end; r++) {
        const copy = (cols.bits[r]! & BIT_COPY) !== 0;
        const key = cols.typeId[r]! * 2 + (copy ? 1 : 0);
        let g = groups.get(key);
        if (!g) groups.set(key, g = { typeId: cols.typeId[r]!, isCopy: copy, quantity: 0, rows: 0, value: 0, volume: 0 });
        const v = cols.value[r]!;
        const vol = unitVolume(cols.typeId[r]!, (cols.bits[r]! & BIT_SINGLETON) !== 0) * cols.quantity[r]!;
        g.quantity += cols.quantity[r]!; g.rows++; g.volume += vol;
        if (!Number.isNaN(v)) g.value += v;
        itemsVolume += vol;
        if (byPlace) { const a = rootAcc[cols.root[r]!]!; a.items++; a.volume += vol; if (!Number.isNaN(v)) a.value += v; }
        if (++sinceYield === SLICE) { sinceYield = 0; yield; }
      }
    }
    const wallet = wallets.get(idx);
    holders.push({
      idx, groups, itemsVolume,
      data: {
        holderId: entry.ownerId, dataAsOf: entry.dataAsOf, assets: seg ? [...groups.values()] : null, wallet: wallet === undefined ? null : wallet,
        orders: orders.get(idx) ?? null, contracts: contracts.get(idx) ?? null,
      },
    });
  }

  // Prices for the types in scope (a small map: one entry per distinct type, not per row).
  const prices = new Map<number, { average: number | null; adjusted: number | null }>();
  const want = (typeId: number): void => { if (!prices.has(typeId)) { const p = src.price(typeId); if (p) prices.set(typeId, p); } };
  for (const h of holders) { for (const g of h.groups.values()) want(g.typeId); for (const o of orders.get(h.idx) ?? []) want(o.typeId); for (const c of contracts.get(h.idx) ?? []) for (const i of c.items ?? []) want(i.typeId); }
  const ctx: PriceCtx = { book: src.book, prices, custom: src.custom, now: env.now, staleHours: env.staleHours, hub: src.hub };

  // One entry per item type and holder over the lines that are on (assets, counted sell orders, contract items): the unit of the coverage line and of the
  // Items without a price list.
  const entries = new Map<string, { typeId: number; isCopy: boolean; quantity: number; holder: string; state: string }>();
  const results: WorthResult[] = holders.map(h => {
    const holder = cols.holders.get(h.idx)!.name;
    return computeWorth(h.data, ctx, on, (e) => {
      if (!on[e.line]) return;
      const key = `${h.idx}:${e.typeId}:${e.isCopy ? 1 : 0}`;
      const have = entries.get(key);
      if (have) have.quantity += e.quantity;
      else entries.set(key, { typeId: e.typeId, isCopy: e.isCopy, quantity: e.quantity, holder, state: e.u.state });
    });
  });
  const all = combineWorth(results, on);

  // Pass 2: orders and contracts one by one through the same rules, to place them (few rows: open orders, outstanding contracts).
  const place = new Map<number, Acc>(), category = new Map<string, Acc>();
  const add = <K>(map: Map<K, Acc>, key: K, value: number, items: number, volume: number): void => {
    let a = map.get(key);
    if (!a) map.set(key, a = { value: 0, items: 0, volume: 0 });
    a.value += value; a.items += items; a.volume += volume;
  };
  const ownerRows: WorthRow[] = [];
  holders.forEach((h, i) => {
    const solo = (over: Partial<HolderData>): WorthResult => computeWorth({ holderId: h.data.holderId, dataAsOf: h.data.dataAsOf, assets: null, wallet: null, orders: null, contracts: null, ...over }, ctx, undefined);
    let orderVolume = 0;
    for (const o of orders.get(h.idx) ?? []) {
      const r = solo({ orders: [o] });
      const sellValue = on.sellOrders ? r.lines.sellOrders ?? 0 : 0;
      const counted = on.sellOrders ? r.counts.sellOrders.items : 0;
      const vol = counted ? o.volumeRemain * unitVolume(o.typeId, false) : 0;
      const escrow = on.escrow ? r.lines.escrow ?? 0 : 0;
      orderVolume += vol;
      if (byPlace) add(place, o.locationId, sellValue + escrow, counted, vol);
      else if (m.by === 'category') { add(category, categoryOf(o.typeId), sellValue, counted, vol); if (escrow) add(category, '\0escrow', escrow, 0, 0); }
    }
    if (on.contracts) {
      for (const c of contracts.get(h.idx) ?? []) {
        const r = solo({ contracts: [c] });
        if (r.contractIds.length === 0) continue;
        if (byPlace) add(place, c.startLocationId ?? 0, r.lines.contracts ?? 0, 0, 0);
      }
    }
    if (m.by === 'owner') {
      const entry = cols.holders.get(h.idx)!;
      ownerRows.push({
        key: `h:${h.idx}`, name: entry.name, value: results[i]!.total, share: 0, items: countsFor(results[i]!.counts, on).items,
        volume: (on.items ? h.itemsVolume : 0) + orderVolume,
      });
    }
  });

  // Rows.
  const rows: WorthRow[] = [];
  const row = (key: string, name: string, a: Acc | null, value = a?.value ?? 0): void => { rows.push({ key, name, value, share: 0, items: a ? a.items : null, volume: a ? a.volume : null }); };
  if (all.total !== null) {
    if (m.by === 'owner') rows.push(...ownerRows);
    else {
      const own = (key: 'wallet' | 'escrow' | 'contracts'): void => {
        const line = key === 'wallet' ? all.lines.wallet : key === 'escrow' ? all.lines.escrow : all.lines.contracts;
        if (on[key] && line !== null) row(key, WORTH_NAMES[key], null, line);
      };
      own('wallet');
      if (byPlace) {
        // Items per root, then the orders and contracts placed at their place.
        const items = new Map<number, Acc>();
        if (on.items && all.lines.items !== null) cols.roots.forEach((r, i) => { if (rootAcc[i]!.items > 0) add(items, r.id, rootAcc[i]!.value, rootAcc[i]!.items, rootAcc[i]!.volume); });
        for (const [id, a] of place) add(items, id, a.value, a.items, a.volume);
        for (const [id, a] of items) row(`p:${id}`, placeName(id === 0 ? null : id), a);
      } else if (m.by === 'category') {
        if (on.items && all.lines.items !== null) {
          for (const h of holders) for (const g of h.groups.values()) add(category, categoryOf(g.typeId), g.value, g.rows, g.volume);
        }
        own('escrow'); own('contracts');
        for (const [name, a] of category) if (name !== '\0escrow') row(`c:${name}`, name, a);
      }
    }
  }
  const total = all.total;
  for (const r of rows) r.share = total !== null && total > 0 && r.value !== null ? r.value / total : 0;
  // A row without a value sorts last, below a negative total; -Infinity minus -Infinity is NaN, so the two are compared, not subtracted.
  const rank = (v: number | null): number => v ?? -Infinity;
  rows.sort((a, b) => (rank(a.value) === rank(b.value) ? 0 : rank(b.value) > rank(a.value) ? 1 : -1) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const unpricedAll: UnpricedItem[] = [];
  const ec = { items: 0, priced: 0, missing: 0, stale: 0, pending: 0 };
  for (const e of entries.values()) {
    ec.items++;
    if (e.state === 'missing') { ec.missing++; unpricedAll.push({ typeId: e.typeId, name: cols.types.get(e.typeId)?.name ?? env.types?.typeName(e.typeId) ?? S06.cell.unknownType(e.typeId), quantity: e.quantity, holder: e.holder }); }
    else if (e.state === 'pending') ec.pending++;
    else { ec.priced++; if (e.state === 'stale') ec.stale++; }
  }
  unpricedAll.sort((a, b) => b.quantity - a.quantity || (a.name < b.name ? -1 : a.name > b.name ? 1 : a.typeId - b.typeId) || (a.holder < b.holder ? -1 : a.holder > b.holder ? 1 : 0));
  return { type: 'worth-result', gen: m.gen, by: m.by satisfies WorthBy, lines: all.lines, total, counts: { ...ec, copies: countsFor(all.counts, on).copies }, rows, unpriced: { total: unpricedAll.length, top: unpricedAll.slice(0, UNPRICED_TOP) } };
}
