// Order history and contract items fixtures in the ESI shape for the fake ESI, a year of value points, and a stockpile world.
import type { EsiContractItem, EsiOrderHistory } from '../fakes/esi.js';
import type { ValuePointRow } from '../../src/store/queries-worth.js';
import { DAY, HOUR, JITA, NOW, THE_FORGE, iso, orderRow } from './business.js';
import { T } from './packs.js';

/**
 * Order history of character 9001: 120 closed orders (3 pages at the fake's default page size of 50), ids 7001 up. By index modulo 4:
 * 0 expired and fulfilled (volume_remain 0), 1 expired with volume left, 2 cancelled, 3 a fulfilled buy order. Every 10th is a corporation order.
 */
export function ordersHistoryFixture(): Record<number, EsiOrderHistory[]> {
  const rows: EsiOrderHistory[] = Array.from({ length: 120 }, (_, i) => {
    const kind = i % 4;
    const base = orderRow(7001 + i, {
      type_id: kind === 3 ? T.tritanium : T.shieldExtender, region_id: THE_FORGE, location_id: JITA, issued: iso(NOW - (i + 2) * DAY), duration: 90,
      price: kind === 3 ? 5 : 110 + i, volume_total: 10, volume_remain: kind === 0 || kind === 3 ? 0 : 4, is_corporation: i % 10 === 9,
      ...(kind === 3 ? { is_buy_order: true, min_volume: 1, range: 'region' } : {}),
    });
    return { ...base, state: kind === 2 ? 'cancelled' : 'expired' };
  });
  return { 9001: rows };
}

/**
 * Contract items by contract id: 601 holds a blueprint copy (`raw_quantity: -2`), an item the contract asks for (`is_included: false`) and a plain
 * included stack; 602 answers 404; 603 answers 503.
 */
export function contractItemsFixture(): Record<number, EsiContractItem[] | { status: number }> {
  return {
    601: [
      { record_id: 1, type_id: T.drakeBpc, quantity: 1, raw_quantity: -2, is_included: true, is_singleton: true },
      { record_id: 2, type_id: T.tritanium, quantity: 5000, is_included: false },
      { record_id: 3, type_id: T.shieldExtender, quantity: 3, is_included: true, is_singleton: false },
    ],
    602: { status: 404 },
    603: { status: 503 },
  };
}

/**
 * Value points for a year: per owner, one hourly point for each of the last `hourlyDays * 24` hours (now, now - 1 h, ...), and one day-tier point
 * for each of the `days - hourlyDays` UTC days before the window: the last hour (23:00 UTC) of the UTC days that end before the window's first
 * instant. `gaps` drop an owner's points with `from <= takenAt <= to`. ISK values are deterministic and rise with time.
 */
export function valuePointsYear(o: { owners: number[]; days: number; hourlyDays: number; now: number; gaps?: { owner: number; from: number; to: number }[] }): ValuePointRow[] {
  const out: ValuePointRow[] = [];
  const cutoff = o.now - o.hourlyDays * DAY;
  const lastDayEnd = Math.floor(cutoff / DAY) * DAY - HOUR; // 23:00 UTC of the UTC day before the cutoff's day
  const gapped = (owner: number, at: number): boolean => (o.gaps ?? []).some((g) => g.owner === owner && at >= g.from && at <= g.to);
  for (const owner of o.owners) {
    const point = (takenAt: number, tier: 'hour' | 'day'): void => {
      if (gapped(owner, takenAt)) return;
      const n = Math.round((takenAt - (o.now - o.days * DAY)) / HOUR);
      out.push({
        ownerCharId: owner, holderKind: 'char', holderId: owner, takenAt, tier, itemsIsk: 1_000_000 * owner + n * 1000, walletIsk: 50_000 * owner,
        sellOrdersIsk: 0, escrowIsk: 0, contractsIsk: 0, items: 100, priced: 100, sellItems: 0, sellPriced: 0, contractItems: 0, contractPriced: 0, nullLines: 0, priceAsOf: takenAt,
      });
    };
    for (let k = o.days - o.hourlyDays - 1; k >= 0; k--) point(lastDayEnd - k * DAY, 'day');
    for (let k = o.hourlyDays * 24 - 1; k >= 0; k--) point(o.now - k * HOUR, 'hour');
  }
  return out;
}

export interface StockpileFixtureItem { typeId: number; target: number }
export interface StockpileFixtureRow {
  id: number; name: string; multiplier: number; nearPct: number; places: { kind: 'place' | 'system' | 'region'; id: number }[];
  countJobs: boolean; countSellOrders: boolean; countBuyOrders: boolean; updatedAt: number; characters: number[]; items: StockpileFixtureItem[];
}
/** Two stockpiles: "Jita ammo" (one place, multiplier 1.5, jobs counted, characters 9001 only) and "Everything" (no places, no characters = every one). */
export function stockpileFixture(): StockpileFixtureRow[] {
  return [
    {
      id: 1, name: 'Jita ammo', multiplier: 1.5, nearPct: 80, places: [{ kind: 'place', id: JITA }], countJobs: true, countSellOrders: false, countBuyOrders: false,
      updatedAt: NOW, characters: [9001], items: [{ typeId: T.tritanium, target: 10_000 }, { typeId: T.pyerite, target: 3 }, { typeId: T.shieldExtender, target: 0 }],
    },
    {
      id: 2, name: 'Everything', multiplier: 1, nearPct: 80, places: [], countJobs: false, countSellOrders: true, countBuyOrders: true, updatedAt: NOW,
      characters: [], items: [{ typeId: T.drake, target: 2 }],
    },
  ];
}
