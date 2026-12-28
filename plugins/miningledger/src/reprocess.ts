// Pure reprocessing math over the generated table: whole portions, floor over the whole stack, exact integers (BigInt).
import { oreInfo } from './ores.js';
import { REPROCESS, MATERIALS } from './reprocess.generated.js';
import type { Basis, Prices } from './prices.js';

export interface Reprocessed { portions: number; remainder: number; out: Array<[number, number]> }

export interface ReprocessedValue {
  /** Σ(out × material price) + remainder × ore price; null when not reprocessable or a mineral price is missing. */
  isk: number | null;
  /** The ore has no price, units are left over after whole portions and every mineral is priced: `isk` is the minerals only, a lower bound. */
  lowerBound: boolean;
  remainderUnits: number;
  reprocessable: boolean;
  /** A component price is the average on the Jita basis (its Jita call failed or came back empty), not counting pending ones. */
  fallback: boolean;
  /** A mineral price is the average only until its Jita call has had its turn (the ore's own remainder price never counts here: it is `fallback`). */
  pending: boolean;
  /** `fallback || pending`: the value mixes two kinds of price. */
  basisMix: boolean;
  /** Every priced component is on the average basis (fallback or pending), none on the real Jita sell. */
  allAverage: boolean;
}

const PPB = 1_000_000_000n;

function entryOf(name: string) {
  const info = oreInfo(name);
  return info === null ? undefined : REPROCESS[info.typeId];
}

/** Minerals from `units` of ore `name`; null when the ore is unknown or not reprocessable. */
export function reprocess(name: string, units: number): Reprocessed | null {
  const e = entryOf(name);
  if (e === undefined) return null;
  const n = Number.isFinite(units) && units > 0 ? Math.floor(units) : 0;
  const portions = Math.floor(n / e.portion);
  const remainder = n - portions * e.portion;
  const out: Array<[number, number]> = e.materials.map(([id, q]) =>
    [id, Number((BigInt(q) * BigInt(portions) * BigInt(e.yieldPpb)) / PPB)]);
  return { portions, remainder, out };
}

/** The material type ids of the reprocessable ore types among `typeIds`, sorted, without duplicates or the ids passed in. */
export function materialIds(typeIds: readonly number[]): number[] {
  const have = new Set(typeIds);
  const m = new Set<number>();
  for (const t of typeIds) for (const [id] of REPROCESS[t]?.materials ?? []) if (!have.has(id)) m.add(id);
  return [...m].sort((a, b) => a - b);
}

/** Per-mineral yield list for a title: id, name, quantity (minerals with 0 quantity left out). */
export function yieldList(name: string, units: number): Array<{ id: number; name: string; qty: number }> {
  const r = reprocess(name, units);
  return r === null ? [] : r.out.filter(([, q]) => q > 0).map(([id, qty]) => ({ id, name: MATERIALS[id] ?? String(id), qty }));
}

/** The ore's own price as the caller chose it (the view model guards outliers); absent: the price book's. */
export interface OrePriceIn { price: number | null; fallback: boolean; pending: boolean }

/**
 * Value of the minerals of one unit of ore at 100 % yield (quantities over the portion), each priced on `basis`.
 * Null when the ore is not reprocessable or any mineral has no price.
 */
export function mineralValuePerUnit(typeId: number, p: Prices, basis: Basis): number | null {
  const e = REPROCESS[typeId];
  if (e === undefined) return null;
  let sum = 0;
  for (const [id, q] of e.materials) {
    const m = p.price(id, basis).isk;
    if (m === null || !Number.isFinite(m) || !(m > 0)) return null;
    sum += q * m;
  }
  return sum / e.portion;
}

export function reprocessedValue(name: string, units: number, p: Prices, basis: Basis, orePrice?: OrePriceIn): ReprocessedValue {
  const info = oreInfo(name);
  const r = reprocess(name, units);
  if (info === null || r === null) return { isk: null, remainderUnits: 0, reprocessable: false, fallback: false, pending: false, basisMix: false, allAverage: false, lowerBound: false };
  let isk: number | null = 0;
  let fallback = false;
  let pending = false;
  let parts = 0;
  let onAvg = 0;
  let lowerBound = false;
  const add = (id: number, qty: number, mineral: boolean, given?: OrePriceIn): void => {
    if (qty <= 0) return;
    const q = given === undefined ? p.price(id, basis) : { isk: given.price, fallback: given.fallback };
    if (q.isk === null || !Number.isFinite(q.isk) || !(q.isk > 0)) { if (mineral) isk = null; else lowerBound = true; return; }
    parts++;
    if (q.fallback) { onAvg++; if (mineral && p.jitaPending(id)) pending = true; else fallback = true; }
    if (isk !== null) isk += qty * q.isk;
  };
  for (const [id, qty] of r.out) add(id, qty, true);
  add(info.typeId, r.remainder, false, orePrice);
  return { isk, lowerBound: lowerBound && isk !== null, remainderUnits: r.remainder, reprocessable: true, fallback, pending, basisMix: fallback || pending, allAverage: parts > 0 && onAvg === parts };
}
