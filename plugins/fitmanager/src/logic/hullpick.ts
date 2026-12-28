// The hull picker's list: the ships grouped by hull class, smaller to larger, the search by ship name, and the letters of a class.
import type { HullRef } from './batch.js';

/** The classes the board draws, in the order it draws them, with the letters of their icon. */
const CLASSES: ReadonlyArray<readonly [string, string]> = [['Frigate', 'F'], ['Destroyer', 'D'], ['Cruiser', 'C'], ['Battlecruiser', 'BC'], ['Battleship', 'BS']];

export interface HullGroup { hullClass: string; letters: string; hulls: HullRef[] }

/** The letters of a class icon: the board's for the five base classes, else the initials of the words (at most three). */
export function classLetters(hullClass: string): string {
  const known = CLASSES.find(([name]) => name === hullClass);
  if (known !== undefined) return known[1];
  return Array.from(hullClass.split(/\s+/).filter((w) => w !== '').map((w) => Array.from(w)[0]!.toUpperCase()).join('')).slice(0, 3).join('') || '?';
}

/** Groups whose hulls contain the query (ship name, case-insensitive); the five base classes first in their order, any other class after them by name. Each group keeps its matches only. */
export function groupHulls(hulls: readonly HullRef[], query: string): HullGroup[] {
  const q = query.trim().toLowerCase();
  const by = new Map<string, HullRef[]>();
  for (const h of hulls) {
    if (q !== '' && !h.name.toLowerCase().includes(q)) continue;
    by.set(h.hullClass, [...(by.get(h.hullClass) ?? []), h]);
  }
  const rank = (c: string): number => { const i = CLASSES.findIndex(([name]) => name === c); return i < 0 ? CLASSES.length : i; };
  return [...by.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
    .map(([hullClass, list]) => ({ hullClass, letters: classLetters(hullClass), hulls: [...list].sort((a, b) => a.name.localeCompare(b.name)) }));
}
