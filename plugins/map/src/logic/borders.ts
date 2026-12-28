// Border gates: the gates of a region that lead into another region. Computed once per universe, never per frame.
import { displaySecurity } from '../data/universe.js';
import type { Universe } from '../data/universe.js';

export interface BorderGate { here: number; there: number; thereRegion: number; security: number }
export interface Borders { readonly all: readonly BorderGate[]; of(regionId: number): readonly BorderGate[] }

export const borderStats: { builds: number } = { builds: 0 };
const NONE: readonly BorderGate[] = Object.freeze([]);

export function buildBorders(u: Universe): Borders {
  borderStats.builds++;
  const byRegion = new Map<number, BorderGate[]>();
  const all: BorderGate[] = [];
  for (let a = 0; a < u.count; a++) {
    if (!u.drawn[a]) continue;
    for (let k = u.adjStart[a]; k < u.adjStart[a + 1]; k++) {
      const b = u.adj[k];
      if (!u.drawn[b] || u.region[a] === u.region[b]) continue;
      const g: BorderGate = { here: a, there: b, thereRegion: u.region[b], security: displaySecurity(u.security[b]) };
      all.push(g);
      const list = byRegion.get(u.region[a]);
      if (list) list.push(g); else byRegion.set(u.region[a], [g]);
    }
  }
  const cmp = (x: BorderGate, y: BorderGate): number => (u.names[x.here] < u.names[y.here] ? -1 : u.names[x.here] > u.names[y.here] ? 1 : u.names[x.there] < u.names[y.there] ? -1 : u.names[x.there] > u.names[y.there] ? 1 : 0);
  for (const list of byRegion.values()) list.sort(cmp);
  all.sort(cmp);
  return { all, of: (regionId) => byRegion.get(regionId) ?? NONE };
}
