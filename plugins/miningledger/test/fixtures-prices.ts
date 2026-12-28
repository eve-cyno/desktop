// The pinned dataapi tool shapes the plugin depends on.
//
// SOURCE: these shapes come from the data API's OpenAPI (eve-cyno-data/api/openapi.yaml, read 2026-10-31).
// They are NOT a live sample: no real call was made. The numbers and names below are invented; only the field
// names and types are pinned. If a real call shows a different shape, change this file and the two function pairs
// in src/prices.ts (averageArgs/parseAverage, marketArgs/parseMarket), nothing else.

/** `get_average_prices` arguments: `{ type_ids?: integer[], names?: string[] }`, up to 200 together. */
export const AVERAGE_ARGS_SHAPE = { type_ids: [1230, 1228] };

/** `get_market_price` arguments: `{ type_id: integer (required), hub?: 'jita'|'amarr'|'dodixie'|'rens'|'hek', type_name?: string }`. */
export const MARKET_ARGS_SHAPE = { type_id: 1230, hub: 'jita' };

/** `data` of `get_average_prices`. `average_isk: null` = no price; `unresolved` holds names and "type_id N" strings. */
export const AVERAGE_DATA_SHAPE = {
  as_of: '2026-10-31',
  source: 'ESI /markets/prices',
  prices: [
    { type_id: 1230, name: 'Veldspar', average_isk: 12.5 },
    { type_id: 1228, name: 'Scordite', average_isk: null },
  ],
  unresolved: ['type_id 999999'],
};

/** `data` of `get_market_price`: `best_sell_isk: null` = no sell order. `data` itself is null for an unknown id. */
export const MARKET_DATA_SHAPE = {
  type_id: 1230,
  region_id: 10000002,
  market: 'The Forge',
  hub: 'jita',
  best_sell_isk: 13.1,
  sell_orders: 40,
  best_buy_isk: 12.0,
  buy_orders: 30,
};

/** An `ok: true` result around `data`. */
export function okResult(tool: string, data: unknown): { ok: true; tool: string; text: string; data: unknown; attribution: [] } {
  return { ok: true, tool, text: '', data, attribution: [] };
}

/** An `ok: false` result. The reason for a busy upstream is probably 'quota' or 'unavailable' (unconfirmed). */
export function refusal(reason: 'quota' | 'unavailable' = 'quota', retryAfterSec?: number): { ok: false; reason: string; message: string; retryAfterSec?: number } {
  return retryAfterSec === undefined ? { ok: false, reason, message: 'busy' } : { ok: false, reason, message: 'busy', retryAfterSec };
}

/** `data` of `get_average_prices` for the given rows. */
export function averageData(rows: Array<[typeId: number, average: number | null]>, unresolved: string[] = [], asOf: string | null = '2026-10-31'): unknown {
  return { as_of: asOf, source: 'ESI /markets/prices', prices: rows.map(([type_id, average_isk]) => ({ type_id, name: `Ore ${type_id}`, average_isk })), unresolved };
}

/** `data` of `get_market_price`. */
export function marketData(typeId: number, bestSell: number | null): unknown {
  return { type_id: typeId, region_id: 10000002, market: 'The Forge', hub: 'jita', best_sell_isk: bestSell, sell_orders: bestSell === null ? 0 : 10, best_buy_isk: null, buy_orders: 0 };
}
