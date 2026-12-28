// Stockpile counts. Pure: no store. A stockpile says how many of each item to keep in some places; this file
// turns a target and a count into a need, a shortfall and a state, and a places list into the set of location roots to count in.

export interface PlaceRef { kind: 'place' | 'system' | 'region'; id: number }

export interface StockpileDef {
  id: number;
  name: string;
  multiplier: number;
  nearPct: number;
  places: PlaceRef[];
  countJobs: boolean;
  countSell: boolean;
  countBuy: boolean;
}

export interface PlaceWorld {
  stationsBySystem: ReadonlyMap<number, readonly number[]>;
  structuresBySystem: ReadonlyMap<number, readonly number[]>;
  systemsByRegion: ReadonlyMap<number, readonly number[]>;
}

export interface StockRow {
  typeId: number;
  target: number;
  need: number;
  have: number;
  missing: number;
  state: 'below' | 'near' | 'at';
}

/** Location flags of fitted modules. They never count toward Have. */
export const FITTED_FLAG = /^(HiSlot|MedSlot|LoSlot|RigSlot|SubSystemSlot)\d+$/;

function systemRoots(system: number, w: PlaceWorld, out: Set<number>): void {
  for (const s of w.stationsBySystem.get(system) ?? []) out.add(s);
  for (const s of w.structuresBySystem.get(system) ?? []) out.add(s);
  out.add(system); // items in space are located by the system id
}

/**
 * The location ids a stockpile counts in. A place gives its id; a system gives its stations, its known structures and the system id itself;
 * a region gives its systems' sets. `null` means every place (an empty list).
 */
export function rootSet(places: readonly PlaceRef[], w: PlaceWorld): number[] | null {
  if (places.length === 0) return null;
  const out = new Set<number>();
  for (const p of places) {
    if (p.kind === 'place') out.add(p.id);
    else if (p.kind === 'system') systemRoots(p.id, w, out);
    else for (const s of w.systemsByRegion.get(p.id) ?? []) systemRoots(s, w, out);
  }
  return [...out];
}

/** What the stockpile wants: the target times the multiplier, rounded up. */
export function needOf(target: number, multiplier: number): number {
  // 100 * 1.1 is 110.00000000000001 in floats: round to 6 decimals first so a whole product is not pushed up by one
  return Math.ceil(Math.round(target * multiplier * 1e6) / 1e6);
}

/** The quantities found for one type: in holdings, in industry jobs, in the user's sell orders and on the user's buy orders. */
export interface Quantities { base: number; jobs: number; sell: number; buy: number }

/** Have: holdings plus exactly the Also count choices the stockpile has on, each adding its own quantity only. */
export function countedHave(d: StockpileDef, q: Quantities): number {
  return q.base + (d.countJobs ? q.jobs : 0) + (d.countSell ? q.sell : 0) + (d.countBuy ? q.buy : 0);
}

/** One table row. `at` when have reaches need (so target 0 is `at`); `near` from `nearPct` percent of need; else `below`. */
export function stockRow(target: number, have: number, d: StockpileDef, typeId: number): StockRow {
  const need = needOf(target, d.multiplier);
  const missing = Math.max(0, need - have);
  const state = have >= need ? 'at' : have >= Math.ceil((need * d.nearPct) / 100) ? 'near' : 'below';
  return { typeId, target, need, have, missing, state };
}
