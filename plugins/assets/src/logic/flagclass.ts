// The coarse class of an `assets.stock` row. Pure. A consumer sees where a quantity sits only as one of these classes, never as
// the ESI location flag itself. The rules run in this order; the first that matches decides:
//   0. a fitted slot (FITTED_FLAG)                                                      -> null: the row is not stock and is left out
//   1. `Deliveries` or `CorpDeliveries`                                                 -> deliveries
//   2. a corporation row whose flag or parent's flag is `CorpSAG1` to `CorpSAG7`        -> corp-division-N
//   3. `Locked`, `Unlocked` or `AutoFit` (inside a container)                           -> container
//   4. any other row with a parent (cargo, drone bay, any hold: inside a ship)      -> ship
//   5. otherwise                                                                         -> hangar
import { FITTED_FLAG } from './stockpile.js';

export type FlagClass = 'hangar' | 'container' | 'ship' | 'deliveries' | `corp-division-${number}`;

export interface FlagRow {
  /** The row's own `location_flag`. */
  flag: string;
  /** The `location_flag` of the item the row sits in; null at the top level. */
  parentFlag: string | null;
  /** Whether the row sits in another item. */
  hasParent: boolean;
  holderKind: 'char' | 'corp';
}

const DELIVERIES = new Set(['Deliveries', 'CorpDeliveries']);
const CONTAINER = new Set(['Locked', 'Unlocked', 'AutoFit']);
const DIVISION = /^CorpSAG([1-7])$/;

export function flagClass(r: FlagRow): FlagClass | null {
  if (FITTED_FLAG.test(r.flag)) return null;
  if (DELIVERIES.has(r.flag)) return 'deliveries';
  if (r.holderKind === 'corp') {
    const d = DIVISION.exec(r.flag) ?? (r.parentFlag === null ? null : DIVISION.exec(r.parentFlag));
    if (d) return `corp-division-${Number(d[1])}`;
  }
  if (CONTAINER.has(r.flag)) return 'container';
  return r.hasParent ? 'ship' : 'hangar';
}
