// The raw rows of the Items CSV: one array of cells per row, in the order of ITEMS_CSV_HEADER. Pure: no I/O, no DOM.
// Raw means what the CSV writes: numbers unformatted, times as CsvTime (ISO UTC in the file whatever the basis), a missing value null (an empty cell).
// The grid's texts (format-rows.ts) are not used: a CSV cell never carries a grouping, a unit, a `~` or a dash.
//
// Choices made here (only the header is fixed):
//   owner_kind     `character` (there are no corporation holders)
//   container      the containers above the item, outermost first, each `<type> "<name>"`, joined by ` › `; empty at the top of a place
//   price_state    the state name of the grid (`fresh`, `stale`, `estimated`, `custom`, `missing`, `pending`)
//   price_basis    `esi_average` (fresh, stale, or the average standing in for a hub with no orders), `esi_adjusted` (an estimate from the adjusted price), `blueprint_copy` (a copy is 0),
//                  `custom`, `jita_sell` / `jita_buy` / `amarr_sell` ... (a price of the chosen hub), empty without a price
//   price_as_of    the price book's fetch time for an ESI price, the hub's own time for a hub price, the time the custom price was set for a custom one, empty otherwise
import type { CsvCell } from '../logic/csv.js';
import { hubBasisName, type HubPriceCtx, type UnitPrice } from '../logic/prices.js';
import { BIT_COPY, BIT_SINGLETON, type ColumnSet } from './columns.js';
import type { EngineEnv } from './engine.js';
import { PRICE_STATES } from './protocol.js';

const PATH_SEP = ' › ';
const MAX_CHAIN = 32;

/** What the rows need from the engine's price book. */
export interface ExportPrices {
  /** The price book's fetch time, or null when there is none. */
  fetchedAt: number | null;
  /** When the custom price of (type, variant) was set, or undefined. */
  customSetAt(typeId: number, variant: 'item' | 'copy'): number | undefined;
  /** The hub basis in force (null = ESI); with `unit` the basis column names the hub and side of a hub price. */
  hub?: HubPriceCtx | null;
  /** The price rule of the engine for one row; absent = the ESI naming from the state alone. */
  unit?: (typeId: number, isCopy: boolean, quantity: number) => UnitPrice;
}

const nameOf = (cols: ColumnSet, row: number, env: EngineEnv): string => {
  const id = cols.typeId[row]!;
  const base = cols.types.get(id)?.name ?? env.types?.typeName(id) ?? `Unknown type ${id}`;
  const custom = cols.names.get(row);
  return custom ? `${base} "${custom}"` : base;
};

function containerOf(cols: ColumnSet, row: number, env: EngineEnv): string | null {
  const chain: string[] = [];
  for (let p = cols.parent[row]!, n = 0; p >= 0 && n < MAX_CHAIN; p = cols.parent[p]!, n++) chain.push(nameOf(cols, p, env));
  return chain.length === 0 ? null : chain.reverse().join(PATH_SEP);
}

function unitVolume(cols: ColumnSet, row: number, env: EngineEnv): number | null {
  const t = cols.types.get(cols.typeId[row]!);
  const single = (cols.bits[row]! & BIT_SINGLETON) !== 0;
  const unit = env.types?.unitVolume(cols.typeId[row]!, single) ?? (t ? (single ? t.volume : (t.packaged ?? t.volume)) : null);
  return unit === null || unit === undefined ? null : unit;
}

/** One Items CSV row for column-set row `row`. */
export function itemsCsvRow(cols: ColumnSet, row: number, env: EngineEnv, prices: ExportPrices): CsvCell[] {
  const typeId = cols.typeId[row]!;
  const t = cols.types.get(typeId);
  const h = cols.holders.get(cols.holder[row]!);
  const root = cols.roots[cols.root[row]!];
  const q = cols.quantity[row]!;
  const copy = (cols.bits[row]! & BIT_COPY) !== 0;
  const single = (cols.bits[row]! & BIT_SINGLETON) !== 0;
  const state = PRICE_STATES[cols.priceState[row]!] || 'pending';
  const value = cols.value[row]!;
  const priced = state !== 'pending' && state !== 'missing' && Number.isFinite(value);
  const via = priced && prices.unit && prices.hub ? prices.unit(typeId, copy, q).via : undefined;
  const basis = !priced ? null
    : state === 'custom' ? 'custom'
      : via?.from === 'hub' ? hubBasisName(via.hub, via.side)
        : state === 'estimated' ? (copy ? 'blueprint_copy' : via ? (via.from === 'average' ? 'esi_average' : 'esi_adjusted') : 'esi_adjusted')
          : 'esi_average';
  const asOf = basis === 'custom' ? (prices.customSetAt(typeId, copy ? 'copy' : 'item') ?? null)
    : via?.from === 'hub' ? (prices.hub?.table?.asOf ?? null)
      : basis === 'esi_average' || basis === 'esi_adjusted' ? prices.fetchedAt : null;
  const unit = unitVolume(cols, row, env);
  const flag = cols.flags[cols.flag[row]!]?.label ?? '';
  return [
    h?.name ?? null, 'character', t?.name ?? env.types?.typeName(typeId) ?? `Unknown type ${typeId}`, cols.names.get(row) ?? null, typeId,
    t?.group ?? null, t?.category ?? null, q, unit === null ? null : unit * q,
    root ? (root.label !== '' ? root.label : null) : null, root ? root.id : null,
    root && root.systemId !== null ? (env.universe?.system(root.systemId)?.name ?? null) : null,
    root && root.regionId !== null ? (env.universe?.regionName(root.regionId) ?? null) : null,
    containerOf(cols, row, env), flag === '' ? null : flag, single ? 'true' : 'false', copy ? 'true' : 'false',
    priced && q > 0 ? value / q : null, priced ? value : null, state, basis,
    asOf === null ? null : { utcMs: asOf }, h?.dataAsOf === null || h?.dataAsOf === undefined ? null : { utcMs: h.dataAsOf }, cols.itemId[row]!,
  ];
}
