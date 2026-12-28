// The fitted-ship view. Pure: the direct children of an assembled ship become the sections of the details panel.
import { BLUEPRINT_CATEGORY, picVariant } from './pictures.js';
import { flagLabel } from './flags.js';
import { FITTED_FLAG } from './stockpile.js';
import { priceOf, type PriceCtx } from './worth.js';
import type { TypesPack } from './typespack.js';

/** The sections in board order. */
export const SHIP_SECTIONS = ['High slots', 'Mid slots', 'Low slots', 'Rig slots', 'Subsystems', 'Drone bay', 'Fighter bay', 'Cargo', 'Other holds'] as const;
const OTHER = SHIP_SECTIONS.length - 1;
/** The category id of charges (loaded ammunition and the like): in a slot section, but neither a module nor part of the fitted value. */
const CHARGE_CATEGORY = 8;

export interface ShipChild { typeId: number; quantity: number; flag: string; isCopy: boolean }
/** `variant`: the picture (`bpc` only when every stack of the line is a copy). */
export interface ShipLine { typeId: number; quantity: number; flagLabel?: string; variant?: import('../logic/pictures.js').PicVariant }
export interface ShipSection { title: string; lines: ShipLine[] }
export interface ShipView { sections: ShipSection[]; modules: number; isk: number; unpriced: number }

/** The index in SHIP_SECTIONS of a location flag. */
function sectionOf(flag: string): number {
  if (/^HiSlot\d+$/.test(flag)) return 0;
  if (/^MedSlot\d+$/.test(flag)) return 1;
  if (/^LoSlot\d+$/.test(flag)) return 2;
  if (/^RigSlot\d+$/.test(flag)) return 3;
  if (/^SubSystemSlot\d+$/.test(flag)) return 4;
  if (flag === 'DroneBay') return 5;
  if (flag === 'FighterBay') return 6;
  if (flag === 'Cargo') return 7;
  return OTHER;
}

/**
 * Sections, module count and fitted value of a ship's direct children. Items of one type in one section are one summed line (in `Other holds`, one per type
 * and flag label, which is shown under the name). `modules` is the quantity of slot items that are not charges; `isk` the value of the priced ones;
 * `unpriced` the quantity of the others (a price of `missing` or `pending`). Empty sections are left out.
 */
export function shipSections(children: readonly ShipChild[], pack: TypesPack, price: PriceCtx): ShipView {
  const lists: ShipLine[][] = SHIP_SECTIONS.map(() => []);
  let modules = 0, isk = 0, unpriced = 0;
  for (const c of children) {
    const at = sectionOf(c.flag);
    const label = at === OTHER ? flagLabel(c.flag) : undefined;
    const list = lists[at]!;
    const line = list.find((l) => l.typeId === c.typeId && l.flagLabel === label);
    const kind = picVariant(pack.type(c.typeId)?.category, c.isCopy);
    if (line) { line.quantity += c.quantity; if (line.variant === 'bpc' && kind !== 'bpc') line.variant = picVariant(pack.type(c.typeId)?.category); }
    else list.push(label === undefined ? { typeId: c.typeId, quantity: c.quantity, variant: kind } : { typeId: c.typeId, quantity: c.quantity, flagLabel: label, variant: kind });
    if (FITTED_FLAG.test(c.flag) && pack.type(c.typeId)?.category !== CHARGE_CATEGORY) {
      modules += c.quantity;
      const v = priceOf(price, c.typeId, c.isCopy, c.quantity).value;
      if (Number.isFinite(v)) isk += v; else unpriced += c.quantity;
    }
  }
  return { sections: SHIP_SECTIONS.flatMap((title, i) => (lists[i]!.length > 0 ? [{ title, lines: lists[i]! }] : [])), modules, isk, unpriced };
}
