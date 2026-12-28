// The map's ship classes (service evecyno.map 1.1.0) by SDE group. The map draws a class as a symbol traced from the game's ship tree.
// Taken from screenshots of that tree, except the groups below marked `by role`: they are not on the screenshots, so they stay unverified. A capsule has no icon: a dot.
import type { ShipCount } from '../logic/parse.js';

export type ShipClass = 'dreadnought' | 'carrier' | 'battleship' | 'battlecruiser' | 'cruiser' | 'destroyer' | 'frigate' | 'corvette' | 'shuttle' | 'freighter' | 'industrialcommand' | 'hauler' | 'mining';
export interface ClassCount { class: ShipClass; count: number }

const COUNT_MAX = 9999;

const GROUPS: Readonly<Record<ShipClass, readonly string[]>> = {
  dreadnought: ['Dreadnought', 'Lancer Dreadnought', 'Titan' /* by role */],
  carrier: ['Carrier', 'Command Carrier', 'Force Auxiliary' /* by role */, 'Supercarrier' /* by role */],
  battleship: ['Battleship', 'Black Ops', 'Marauder'],
  battlecruiser: ['Attack Battlecruiser', 'Combat Battlecruiser', 'Command Ship'],
  cruiser: ['Combat Recon Ship', 'Cruiser', 'Flag Cruiser', 'Force Recon Ship', 'Heavy Assault Cruiser', 'Heavy Interdiction Cruiser', 'Logistics', 'Strategic Cruiser'],
  destroyer: ['Command Destroyer', 'Destroyer', 'Interdictor', 'Tactical Destroyer'],
  frigate: ['Assault Frigate', 'Covert Ops', 'Electronic Attack Ship', 'Frigate', 'Interceptor', 'Logistics Frigate', 'Prototype Exploration Ship', 'Special Edition Yachts' /* by role */, 'Stealth Bomber'],
  corvette: ['Corvette'],
  shuttle: ['Shuttle'],
  freighter: ['Capital Industrial Ship', 'Freighter', 'Jump Freighter'],
  industrialcommand: ['Expedition Command Ship' /* by role */, 'Industrial Command Ship'],
  hauler: ['Blockade Runner' /* by role */, 'Deep Space Transport' /* by role */, 'Hauler'],
  mining: ['Exhumer', 'Expedition Frigate', 'Mining Barge'],
};

const BY_GROUP: ReadonlyMap<string, ShipClass> = new Map(Object.entries(GROUPS).flatMap(([c, gs]) => gs.map(g => [g, c as ShipClass] as const)));

export const shipClass = (group: string): ShipClass | null => BY_GROUP.get(group) ?? null;

/** What the map gets of a report's ships: table values only, a count per class. */
export function classCounts(ships: Iterable<ShipCount>): ClassCount[] {
  const by = new Map<ShipClass, number>();
  for (const s of ships) {
    const c = shipClass(s.group);
    if (c !== null && s.count > 0) by.set(c, Math.min((by.get(c) ?? 0) + s.count, COUNT_MAX));
  }
  return [...by].map(([c, count]) => ({ class: c, count }));
}
