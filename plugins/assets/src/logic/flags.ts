// Location flag labels. Pure.
import { divisionLabel } from './corp.js';
const FIXED: Readonly<Record<string, string>> = {
  Hangar: 'Hangar', // neutral: ships docked in a station probably carry it too
  Cargo: 'Cargo',
  DroneBay: 'Drone bay',
  FighterBay: 'Fighter bay',
  ShipHangar: 'Ship hangar',
  FleetHangar: 'Fleet hangar',
  Deliveries: 'Deliveries',
  AssetSafety: 'Asset Safety',
  Implant: 'Implant',
  OfficeFolder: 'Office',
};
const SLOTS: [RegExp, string][] = [
  [/^HiSlot([0-7])$/, 'High slot'], [/^MedSlot([0-7])$/, 'Mid slot'], [/^LoSlot([0-7])$/, 'Low slot'],
  [/^RigSlot([0-7])$/, 'Rig slot'], [/^SubSystemSlot([0-7])$/, 'Subsystem'],
];

/** `SpecializedOreHold` -> `Specialized ore hold`. ESI adds enum values without notice. */
export function splitCapitals(flag: string): string {
  const words = flag.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(' ').filter(Boolean);
  if (words.length === 0) return '';
  return words.map((w, i) => (i === 0 ? w : w.toLowerCase())).join(' ');
}

/** The label of a location flag. `divisionNames` maps a corporation hangar division (1-7) to its name. */
export function flagLabel(flag: string, divisionNames?: ReadonlyMap<number, string>): string {
  const fixed = FIXED[flag];
  if (fixed !== undefined) return fixed;
  for (const [re, base] of SLOTS) {
    const m = re.exec(flag);
    if (m) return `${base} ${Number(m[1]) + 1}`;
  }
  const d = /^CorpSAG([1-7])$/.exec(flag);
  if (d) {
    const n = Number(d[1]);
    return divisionLabel(divisionNames?.get(n), n);
  }
  return splitCapitals(flag);
}
