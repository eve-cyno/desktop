// Hauling as landed prices. Pure integer arithmetic: money is bigint hundredths of ISK, a volume is bigint m3 x 10^4.
//   - `haulOf` turns the four decimal strings of the hauling form into the stored fixed-point integers (string math, never parseFloat).
//   - `landed` is the price of one unit at Home: the hub price plus the hauling of its volume plus the collateral fee.
//   - `haulLine` is the breakdown of what hauling a set of bought lines costs: the part already inside the engine total (built-in), the
//     contracts the volume needs and the top-up the contracts' minimum reward adds beyond it.
// Hauling lands the hub price only: `landed` takes the hub entry (and its `rest`, the hub's part beyond the market), and Home's own steps
// (snapshots.ts pricedOf) are put in front of the landed entry unhauled; a type priced from Home alone is never landed.
import type { Haul } from './basis.js';
import type { PriceEntry } from './entry.js';
import { lineCost } from './linecost.js';

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * A non-negative decimal string times `scale` (a power of ten), as a safe integer; the digits beyond the scale round up or down.
 * Undefined for anything but `^\d+(\.\d+)?$` (after trimming) and for a result that is not a safe integer.
 */
export function fixedOf(s: string, scale: number, round: 'up' | 'down'): number | undefined {
  const t = s.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return undefined;
  const digits = String(scale).length - 1;
  const [whole, frac = ''] = t.split('.') as [string, string?];
  const kept = frac.slice(0, digits).padEnd(digits, '0');
  const cut = frac.slice(digits);
  let v = BigInt(whole + kept);
  if (round === 'up' && /[1-9]/.test(cut)) v += 1n;
  return v > MAX_SAFE ? undefined : Number(v);
}

/** A stored fixed-point integer as its exact plain decimal: no grouping, no trailing zeros ("850", "1.5"). The inverse of `fixedOf` at the same scale. */
export function fixedText(n: number, scale: number): string {
  const digits = String(scale).length - 1;
  const s = String(n).padStart(digits + 1, '0');
  const frac = s.slice(s.length - digits).replace(/0+$/, '');
  const whole = s.slice(0, s.length - digits);
  return frac === '' ? whole : `${whole}.${frac}`;
}

/** The hauling form's four decimal strings as the stored integers; undefined when any is empty or invalid, the fee is above 100 % or the max volume floors to 0. */
export function haulOf(f: { rate: string; fee: string; maxM3: string; minReward: string }): Haul | undefined {
  const rateH = fixedOf(f.rate, 100, 'up');
  const feeE4 = fixedOf(f.fee, 100, 'up');
  const maxM3E4 = fixedOf(f.maxM3, 10_000, 'down');
  const minRewardH = fixedOf(f.minReward, 100, 'up');
  if (rateH === undefined || feeE4 === undefined || maxM3E4 === undefined || minRewardH === undefined) return undefined;
  if (feeE4 > 10_000 || maxM3E4 === 0) return undefined;
  return { rateH, feeE4, maxM3E4, minRewardH };
}

/** A packaged volume in m3 (a float from ESI) as m3 x 10^4, rounded once; undefined for a value that is not a finite number of at least 0, or whose x 10^4 is not a safe integer. */
export function volumeE4Of(v: number): bigint | undefined {
  if (!Number.isFinite(v) || v < 0) return undefined;
  const e4 = Math.round(v * 10_000);
  return Number.isSafeInteger(e4) ? BigInt(e4) : undefined;
}

const ceilDiv = (a: bigint, d: bigint): bigint => (a + d - 1n) / d;

/** One unit's landed price: `p` + ceil(rate x volume) + ceil(fee x p), hundredths of ISK. */
function landedPrice(p: bigint, haulUnit: bigint, feeE4: bigint): bigint {
  return p + haulUnit + ceilDiv(p * feeE4, 10_000n);
}

/** The entry at landed prices: `unit`, every ladder step's price and `rest` (its unit and ladder). `source`, quantities and order ids stay; the input is not changed. */
export function landed(e: PriceEntry, volumeE4: bigint, haul: Haul): PriceEntry {
  const haulUnit = ceilDiv(BigInt(haul.rateH) * volumeE4, 10_000n);
  const feeE4 = BigInt(haul.feeE4);
  const one = (x: PriceEntry): PriceEntry => {
    const out: PriceEntry = { unit: landedPrice(x.unit, haulUnit, feeE4), source: x.source };
    if (x.ladder !== undefined) out.ladder = x.ladder.map((s) => ({ ...s, price: landedPrice(s.price, haulUnit, feeE4) }));
    return out;
  };
  const out = one(e);
  if (e.rest !== undefined) out.rest = one(e.rest);
  return out;
}

export interface HaulLine { entry: PriceEntry; qty: bigint; volumeE4: bigint }
export interface HauledLines { builtIn: bigint; contracts: number; topUp: bigint; m3E4: bigint }

/**
 * The hauling of the bought lines. `builtIn` is the hauling already inside the engine's total (the cost at landed prices minus the cost at
 * raw ones, each line walked from the top, the leftover at the last step); a line either cost cannot price adds nothing to it but still
 * adds its volume. `contracts` is the volume over the largest contract; `topUp` what the contracts' minimum reward adds beyond built-in.
 */
export function haulLine(lines: readonly HaulLine[], haul: Haul): HauledLines {
  let builtIn = 0n;
  let m3E4 = 0n;
  for (const l of lines) {
    m3E4 += l.qty * l.volumeE4;
    const raw = lineCost(l.entry, l.qty).cost;
    const hauled = lineCost(landed(l.entry, l.volumeE4, haul), l.qty).cost;
    if (raw !== null && hauled !== null) builtIn += hauled - raw;
  }
  const max = BigInt(haul.maxM3E4);
  const contracts = m3E4 === 0n ? 0 : Number(ceilDiv(m3E4, max));
  const floor = BigInt(contracts) * BigInt(haul.minRewardH);
  return { builtIn, contracts, topUp: floor > builtIn ? floor - builtIn : 0n, m3E4 };
}
