// The view filters and the sort. A filter change never calls anything: it re-cuts the copy that is already loaded.
import type { Connection } from './connections.js';
import { fits, isEol, spaceOf, type ShipSize, type Space } from './format.js';

export interface Filters {
  hub: 'all' | 'thera' | 'turnur';
  space: 'all' | Space;
  fits: boolean;
  ship: ShipSize;
  hideEol: boolean;
  sort: 'jumps' | 'lifetime' | 'system';
}
export interface Row { c: Connection; jumps: number | null }

const pick = <T extends string>(v: unknown, ok: readonly T[], d: T): T => (typeof v === 'string' && (ok as readonly string[]).includes(v) ? (v as T) : d);

/** The filters from the settings (the defaults of the view); a value outside the contributed enums reads as its default. */
export function filtersFrom(s: Record<string, unknown>): Filters {
  return {
    hub: pick(s.hub, ['all', 'thera', 'turnur'], 'all'),
    space: pick(s.space, ['all', 'high', 'low', 'null', 'wh'], 'all'),
    fits: s.fitsMyShip === true,
    ship: pick(s.shipSize, ['small', 'medium', 'large', 'xlarge', 'capital'], 'large'),
    hideEol: s.hideEndOfLife === true,
    sort: pick(s.sort, ['jumps', 'lifetime', 'system'], 'jumps'),
  };
}

/** An exit past its end is dropped: the copy is cut at the clock, not only at the fetch. */
export const isLive = (c: Connection, now: number): boolean => c.expiresAt > now;

export function applyFilters(rows: readonly Row[], f: Filters, now: number): Row[] {
  const out = rows.filter(({ c }) =>
    isLive(c, now)
    && (f.hub === 'all' || c.hub.toLowerCase() === f.hub)
    && (f.space === 'all' || spaceOf(c) === f.space)
    && (!f.fits || fits(c.maxShipSize, f.ship))
    && (!f.hideEol || !isEol(c, now)));
  const byName = (a: Row, b: Row): number => a.c.system.localeCompare(b.c.system) || a.c.hub.localeCompare(b.c.hub) || a.c.hubSignature.localeCompare(b.c.hubSignature);
  const cmp: Record<Filters['sort'], (a: Row, b: Row) => number> = {
    // Unknown jumps (wormhole exits, no location) sort last.
    jumps: (a, b) => (a.jumps ?? Infinity) - (b.jumps ?? Infinity) || byName(a, b),
    lifetime: (a, b) => a.c.expiresAt - b.c.expiresAt || byName(a, b),
    system: byName,
  };
  return out.sort((a, b) => { const x = cmp[f.sort](a, b); return Number.isNaN(x) ? 0 : x; });
}

export function countByHub(rows: readonly Connection[]): { thera: number; turnur: number } {
  let thera = 0, turnur = 0;
  for (const c of rows) { if (c.hub.toLowerCase() === 'thera') thera++; else if (c.hub.toLowerCase() === 'turnur') turnur++; }
  return { thera, turnur };
}
