// Solar systems by name from the bundled list, for the system field of the facility editor and of my market's other station.
import type { Security } from './model.js';
import { shareSystemName } from './share.js';
import { SYSTEMS } from './systems.data.js';

/** A typed wormhole system id, 31000000 to 31999999. */
const WORMHOLE_ID = /^31\d{6}$/;
const MAX_HITS = 20;
type System = readonly [number, string, Security];

/** The systems offered for a search text: names that start with it first, then names that hold it; a wormhole id offers itself. */
export function systemHits(query: string): ReadonlyArray<System> {
  const q = query.trim().toLowerCase();
  if (q === '') return [];
  if (WORMHOLE_ID.test(q)) return [[Number(q), shareSystemName(Number(q)), 'null']];
  const starts = SYSTEMS.filter(([, name]) => name.toLowerCase().startsWith(q));
  const holds = SYSTEMS.filter(([, name]) => name.toLowerCase().indexOf(q) > 0);
  return [...starts, ...holds].slice(0, MAX_HITS);
}

/** The one system a text stands for: the one of that name, else the only hit. `many` tells a refusal for too many hits from one for none. */
export function systemNamed(query: string): System | 'none' | 'many' {
  const q = query.trim().toLowerCase();
  const exact = SYSTEMS.find(([, name]) => name.toLowerCase() === q);
  if (exact) return exact;
  const hits = systemHits(query);
  return hits.length === 1 ? hits[0]! : hits.length === 0 ? 'none' : 'many';
}
