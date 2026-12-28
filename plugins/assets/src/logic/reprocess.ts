// Reprocessing of a list of (type, quantity): the materials, their value and the comparison with the items' value. Pure: no store, no host.
//
// The arithmetic is the data repo's `sde.GetReprocessingYield`, in the same rounding order: batches = floor(quantity / portion), leftover units are not reprocessed, and each
// material is floor(quantity per batch x batches x yield) with yield = clamp(percent / 100, 0, 1). test/reprocess.test.ts with fixtures/reprocess-golden.json holds the two together.
//
// Station tax: the data repo has no tax. The rule is "material units x (1 - tax)": it is applied to each material's units of one input type after the yield,
// floor(units x (1 000 000 - tax in millionths) / 1 000 000) in integers (a float 0.4 x 5250 is 5228.999..., exact 5229), and the per-type results are summed. A material whose quantity is 0 after the yield or the tax has no line.
import type { TypesPack } from './typespack.js';
import type { UnitPrice } from './prices.js';
import { priceOf, type PriceCtx } from './worth.js';
import type { Yields } from './reprocess-presets.js';

export type { Yields } from './reprocess-presets.js';

/** Category 25 (Asteroid): ore, ice and moon ore use the ore yield. */
export const ORE_CATEGORY = 25;
/** Group 4168 `Compressed Gas` uses the gas yield. */
export const GAS_GROUP = 4168;

export type YieldKind = 'ore' | 'gas' | 'other';
/** Ore (category 25), gas (group 4168) or other. A type in no pack is `other`. */
export function yieldKindOf(pack: TypesPack, typeId: number): YieldKind {
  const t = pack.type(typeId);
  if (t === undefined) return 'other';
  if (t.category === ORE_CATEGORY) return 'ore';
  if (t.group === GAS_GROUP) return 'gas';
  return 'other';
}

export interface ReprocessInput { typeId: number; quantity: number }

/** One output line. `name` is the pack name, or `Unknown type <id>` when `known` is false (a material the pack does not carry: an unpublished type). */
export interface MaterialLine {
  typeId: number; name: string; known: boolean; quantity: number;
  /** priceOf() of the material at the basis in force; unit and value are NaN when it has no price (pending, missing). */
  price: UnitPrice; value: number;
}

export interface ReprocessResult {
  /** Ascending by material type id; the view sorts. */
  materials: MaterialLine[];
  /** Sum of the priced lines; unpriced lines (NaN) are left out of it and counted in `materialsUnpriced`. */
  materialsValue: number;
  materialsUnpriced: number;
  /**
   * The value of the items that were reprocessed, at the same basis: only the whole batches count (`reprocessedUnits`, not the leftover units, not the types that cannot be
   * reprocessed or are below one batch), so it compares with `materialsValue` like for like. Unpriced types are left out and counted in `itemsUnpriced`.
   */
  itemsValue: number;
  itemsUnpriced: number;
  /** Units that went into a batch. */
  reprocessedUnits: number;
  /** Units of a reprocessed type left over after the whole batches (always below one portion). */
  leftovers: { typeId: number; units: number }[];
  /** Types with no materials row (or in no pack). */
  notReprocessable: { typeId: number; quantity: number }[];
  /** Types with a quantity below one portion. */
  belowOneBatch: { typeId: number; quantity: number; portion: number }[];
  /** The yields and tax the result was computed with (a copy). */
  yields: Yields;
}

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

export function reprocess(inputs: readonly ReprocessInput[], yields: Yields, pack: TypesPack, price: PriceCtx): ReprocessResult {
  // The same type twice is one stack: its batches are taken from the sum.
  const stacks = new Map<number, number>();
  for (const i of inputs) if (Number.isFinite(i.quantity) && Math.floor(i.quantity) > 0) stacks.set(i.typeId, (stacks.get(i.typeId) ?? 0) + Math.floor(i.quantity));

  const leftovers: ReprocessResult['leftovers'] = [];
  const notReprocessable: ReprocessResult['notReprocessable'] = [];
  const belowOneBatch: ReprocessResult['belowOneBatch'] = [];
  const totals = new Map<number, number>();
  // Tax in millionths of the whole (0.0001 % steps: tax % x 10_000), so the step below is integer arithmetic: 1_000_000 minus that is the kept share in millionths.
  const keptMillionths = 1_000_000 - Math.round(Math.max(0, Math.min(100, yields.tax)) * 10_000);
  let reprocessedUnits = 0;
  let itemsValue = 0;
  let itemsUnpriced = 0;

  for (const [typeId, quantity] of stacks) {
    const materials = pack.materialsOf(typeId);
    if (materials === undefined) { notReprocessable.push({ typeId, quantity }); continue; }
    const portion = pack.portionOf(typeId);
    const batches = Math.floor(quantity / portion);
    if (batches === 0) { belowOneBatch.push({ typeId, quantity, portion }); continue; }
    const left = quantity - batches * portion;
    if (left > 0) leftovers.push({ typeId, units: left });
    const units = batches * portion;
    reprocessedUnits += units;
    const item = priceOf(price, typeId, false, units);
    if (Number.isNaN(item.value)) itemsUnpriced++; else itemsValue += item.value;

    const eff = clamp01(yields[yieldKindOf(pack, typeId)] / 100);
    for (const m of materials) {
      const afterYield = Math.floor(m.quantity * batches * eff);
      // Split form: afterYield * keptMillionths passes 2^53 above afterYield ~9.0e9 and would round. Both terms stay below 2^53.
      const afterTax = Math.floor(afterYield / 1_000_000) * keptMillionths + Math.floor((afterYield % 1_000_000) * keptMillionths / 1_000_000);
      if (afterTax > 0) totals.set(m.materialTypeId, (totals.get(m.materialTypeId) ?? 0) + afterTax);
    }
  }

  const lines: MaterialLine[] = [];
  let materialsValue = 0;
  let materialsUnpriced = 0;
  for (const typeId of [...totals.keys()].sort((a, b) => a - b)) {
    const quantity = totals.get(typeId)!;
    const p = priceOf(price, typeId, false, quantity);
    lines.push({ typeId, name: pack.typeName(typeId), known: pack.type(typeId) !== undefined, quantity, price: p, value: p.value });
    if (Number.isNaN(p.value)) materialsUnpriced++; else materialsValue += p.value;
  }
  return { materials: lines, materialsValue, materialsUnpriced, itemsValue, itemsUnpriced, reprocessedUnits, leftovers, notReprocessable, belowOneBatch, yields: { ...yields } };
}
