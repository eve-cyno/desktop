// Where the map opens: the saved view resolved against the universe it opens on. Pure.
// The map cannot see the character's location (no permission asks for it), so "where you are" is the last region the user viewed; the first run (nothing saved) opens New Eden.
import { indexOf } from '../data/universe.js';
import type { Universe } from '../data/universe.js';
import type { ViewKind } from '../app/prefs.js';

export interface SavedView { view: ViewKind; regionId: number | null; distance: { center: number | null; jumps: number } }
/** `regionId`: the region to remember (the fourth tab); `centre`: the distance centre as a system index, -1 for none. */
export interface Start { view: ViewKind; regionId: number | null; centre: number }

export function startView(saved: SavedView, u: Universe): Start {
  const info = saved.regionId === null ? undefined : u.regions.get(saved.regionId);
  const regionId = info && info.systems.some(i => u.drawn[i]) ? saved.regionId : null;   // an id the pack no longer has, or a region with nothing drawn, is forgotten
  const ci = saved.distance.center === null ? -1 : indexOf(u, saved.distance.center);
  const centre = ci >= 0 && u.drawn[ci] ? ci : -1;
  if (saved.view === 'regions') return { view: 'regions', regionId, centre: -1 };
  if (saved.view === 'distance') return { view: 'distance', regionId, centre };
  // New Eden or Region: a remembered region wins, so the map opens on the last region viewed.
  if (regionId !== null) return { view: 'region', regionId, centre: -1 };
  return { view: 'universe', regionId: null, centre: -1 };
}

/** What the view holds about the remembered region while prefs may still be arriving. `restore`: the saved state that has not been applied yet (the universe is not there), or null. */
export interface RegionHold<R extends { regionId: number | null }> { restore: R | null; regionId: number | null }

/** Prefs arrived late (after the page started on the defaults). The remembered region `id` (already checked against the universe when there is one) is adopted without moving the view:
 *  - universe not there yet: it goes into the pending saved state, so the first view opens on it and the first write keeps it;
 *  - universe there: the region tab comes back and the caller reports the state (`report`), so the stored record keeps `regionId` at the next write.
 *  Nothing changes when a region is already held or `id` is null. */
export function adoptLateRegion<R extends { regionId: number | null }>(hold: RegionHold<R>, id: number | null, valid: boolean): { hold: RegionHold<R>; report: boolean } {
  if (id === null || hold.regionId !== null) return { hold, report: false };
  if (hold.restore) return { hold: { restore: { ...hold.restore, regionId: id }, regionId: null }, report: false };
  if (!valid) return { hold, report: false };
  return { hold: { restore: null, regionId: id }, report: true };
}
