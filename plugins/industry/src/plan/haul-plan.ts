// The hauling breakdown of a plan's buy lines. The engine's buy cost already holds the hauling, because the snapshot
// prices were landed (plan/snapshots.ts); this gives the same hauling as a line to show (`builtIn`) and the contracts' top-up beyond it.
import { basisOf, homeIsHub } from '../prices/basis.js';
import { haulLine } from '../prices/haul.js';
import type { HaulLine } from '../prices/haul.js';
import { pricedOf, rawPriceOf, withBasis } from './snapshots.js';
import type { Live } from './snapshots.js';

export interface PlanHaul {
  builtIn: bigint; contracts: number; topUp: bigint; m3E4: bigint;
  /** Types whose one unit is larger than one contract ("Larger than one contract"); they still count. */
  big: Set<number>;
  /** Types with no packaged volume: not landed, not counted. */
  unknown: Set<number>;
}

/**
 * The hauling of the plan's buy lines, one engine buy line per haul line (the engine walks each from the top). Null when the plan's basis has
 * no usable haul (hauling is off). A line with an own price, no price cell or no entry is skipped; one with no volume is `unknown`.
 */
export function planHaul(buyLines: readonly { typeId: number; quantity: number }[], live: Live, input: { readonly priceBasis?: unknown }): PlanHaul | null {
  const haul = basisOf(input).haul;
  if (haul === undefined) return null;
  const under = withBasis(live, input);
  const basis = basisOf(input);
  // Home at the hub: nothing is hauled (the prices are the hub's own, unlanded).
  if (basis.home !== undefined && homeIsHub(basis.home, basis.hub)) return { builtIn: 0n, contracts: 0, topUp: 0n, m3E4: 0n, big: new Set(), unknown: new Set() };
  const lines: HaulLine[] = [];
  const big = new Set<number>();
  const unknown = new Set<number>();
  for (const b of buyLines) {
    if (Object.hasOwn(live.ownPrices ?? {}, String(b.typeId))) continue;
    const cell = live.prices?.find((x) => x.typeId === b.typeId);
    if (cell === undefined) continue;
    const entry = rawPriceOf(cell, under);
    if (entry === null) continue;
    // Only the part Jita fills is hauled. The engine walks each buy line from the top, so Home's fill is capped per line, not per type.
    const homeQty = pricedOf(cell, under).home;
    const qty = BigInt(b.quantity);
    const jitaQty = qty - (homeQty < qty ? homeQty : qty);
    if (jitaQty === 0n) continue;
    const volumeE4 = live.volumes?.get(b.typeId);
    if (volumeE4 === undefined) { unknown.add(b.typeId); continue; }
    if (volumeE4 > BigInt(haul.maxM3E4)) big.add(b.typeId);
    lines.push({ entry, qty: jitaQty, volumeE4 });
  }
  return { ...haulLine(lines, haul), big, unknown };
}
