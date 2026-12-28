import { displaySecurity } from '../data/universe.js';
import type { Universe } from '../data/universe.js';
import { secKey } from '../render/style.js';

const MAX_QUERY = 64;

/** System indices for a name query: exact, then prefix, then substring; then shorter name, then a-z. Blank or over-long input finds nothing. */
export function searchSystems(u: Universe, query: string, limit = 8): number[] {
  const q = query.trim().toLowerCase();
  if (q === '' || query.length > MAX_QUERY || q.length > MAX_QUERY) return [];
  const hits: { i: number; rank: number; lower: string }[] = [];
  for (let i = 0; i < u.count; i++) {
    const lower = u.names[i].toLowerCase();
    const at = lower.indexOf(q);
    if (at < 0) continue;
    hits.push({ i, rank: lower === q ? 0 : at === 0 ? 1 : 2, lower });
  }
  hits.sort((a, b) => a.rank - b.rank || a.lower.length - b.lower.length || (a.lower < b.lower ? -1 : a.lower > b.lower ? 1 : 0));
  return hits.slice(0, Math.max(0, limit)).map(h => h.i);
}

export const TYPEAHEAD_MAX = 8;
const POOL = 64;   // matches fetched before the undrawn ones are dropped

/** One dropdown row: a drawn system with what the list shows beside its name. `secKey` colours the security (the map's `data-s`). */
export interface SystemRow { index: number; id: number; name: string; security: string; secKey: string; region: string }

/** The typeahead rows for a query: drawn systems only, best match first (see searchSystems), at most `limit` (default 8). */
export function searchRows(u: Universe, query: string, limit = TYPEAHEAD_MAX): SystemRow[] {
  return searchSystems(u, query, POOL).filter(i => u.drawn[i]).slice(0, Math.max(0, limit)).map(i => ({
    index: i, id: u.ids[i], name: u.names[i], security: displaySecurity(u.security[i]).toFixed(1), secKey: secKey(u.security[i]), region: u.regions.get(u.region[i])?.name ?? '',
  }));
}
