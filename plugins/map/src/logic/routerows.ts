// The route panel's pure parts: the numbered rows of a found path and the avoid list rules.
import type { Band } from '../contract/types.js';
import { band, displaySecurity } from '../data/universe.js';
import type { Universe } from '../data/universe.js';
import type { SkippedLine, SkipReason } from './jumpbridges.js';
import { LIMITS } from './limits.js';
import { CONN_LIMITS, SIZE_LABEL } from './connections.js';
import type { WormEdge } from './connections.js';

/** One wormhole leg of a route, in the words of the row (the connections board). Mass is never known: the words stay. */
export interface WhInfo { hub: string; size: string; life: string; eol: boolean; where: string; mass: string; age: string; stale: boolean; sig: string | null; consumer: string }
/** `n` is the row's number; `pi` the index in the path of its system (the wormhole row: of the system the pilot leaves). `wh` is set on a wormhole row, which names no system (`id` 0). */
export interface RouteRow { n: number; pi: number; id: number; name: string; security: string; band: Band; bridge: boolean; wh?: WhInfo }

/** What a route with wormhole hops needs to describe them: the hops and their edges (the DetailedRoute's), the map's clock and when a consumer's data was made. */
export interface WhContext { hops: readonly boolean[]; edges: readonly (WormEdge | null)[]; now: number; asOf(consumer: string): number | undefined }

/** "18 h left", "40 min left" below an hour; end of life says so first. */
export function lifeText(expiresAt: number, now: number, eol: boolean): string {
  const min = Math.max(0, Math.ceil((expiresAt - now) / 60_000));
  const left = min >= 60 ? `${Math.floor(min / 60)} h left` : `${Math.max(1, min)} min left`;
  return eol ? `End of life, ${left}` : left;
}
/** "just now", "2 min ago", "3 h ago". */
export function ageText(asOf: number | undefined, now: number): string {
  if (asOf === undefined) return 'age not known';
  const min = Math.max(0, Math.floor((now - asOf) / 60_000));
  return min === 0 ? 'just now' : min >= 60 ? `${Math.floor(min / 60)} h ago` : `${min} min ago`;
}

/** One row per system of `path` (system indices, from..to), numbered from 0; security as EVE shows it, one decimal. `bridgeHops[k]` says hop k (into row k+1) is a bridge.
 *  With `wh`, each wormhole hop adds its own row before the system it leads to, and the virtual Thera node (an index past the universe) has no row of its own. */
export function routeRows(u: Universe, path: number[], bridgeHops: readonly boolean[] = [], wh?: WhContext): RouteRow[] {
  const rows: RouteRow[] = [];
  const nameAt = (i: number): string => i >= u.count ? 'Thera' : u.names[i];
  path.forEach((i, pi) => {
    const hop = pi > 0 ? pi - 1 : -1, e = hop >= 0 && wh?.hops[hop] ? wh.edges[hop] ?? null : null;
    if (hop >= 0 && wh?.hops[hop] && e) {
      const asOf = wh.asOf(e.consumer);
      rows.push({ n: rows.length, pi: hop, id: 0, name: e.hub === 'thera' ? 'Thera' : 'Turnur', security: '', band: 'null', bridge: false, wh: {
        hub: e.hub === 'thera' ? 'Thera' : 'Turnur', size: SIZE_LABEL[e.maxShip], life: lifeText(e.expiresAt, wh.now, e.eol), eol: e.eol, where: `Signature in ${nameAt(path[hop])}`,
        mass: 'Mass not known', age: ageText(asOf, wh.now), stale: asOf !== undefined && wh.now - asOf > CONN_LIMITS.staleMs, sig: e.sig ?? null, consumer: e.consumer } });
    }
    if (i >= u.count) return;   // Thera: a leg of its own, no system row
    rows.push({ n: rows.length, pi, id: u.ids[i], name: u.names[i], security: displaySecurity(u.security[i]).toFixed(1), band: band(u.security[i]), bridge: pi > 0 && bridgeHops[pi - 1] === true });
  });
  return rows;
}

/** The header numbers: all jumps, and how many of them are bridges. */
export function bridgeSummary(bridgeHops: readonly boolean[]): { jumps: number; bridges: number } {
  return { jumps: bridgeHops.length, bridges: bridgeHops.filter(Boolean).length };
}

const WHY: Record<SkipReason, string> = { format: 'not a bridge line', unknown_system: 'unknown system', not_drawn: 'not drawn on the map', same_system: 'both ends are the same system', too_many: 'more than 2000 bridges' };
/** What the panel says about the loaded network: the count, the hint when there is none, and the skipped lines (tooltip: the first five, line number and reason). */
export function bridgeNote(loaded: number, skipped: readonly SkippedLine[]): { loaded: string; hint: string | null; skipped: { text: string; title: string } | null } {
  const lines = skipped.slice(0, 5).map(s => `line ${s.line}: ${s.text} (${WHY[s.reason]})`);
  if (skipped.length > 5) lines.push(`and ${skipped.length - 5} more`);
  return { loaded: `${loaded} loaded`, hint: loaded === 0 ? 'Add bridges in Settings \u2192 Map' : null,
    skipped: skipped.length ? { text: `${skipped.length} ${skipped.length === 1 ? 'line' : 'lines'} skipped`, title: lines.join('\n') } : null };
}

/** The avoid list with `id` added: no duplicate, at most LIMITS.avoid entries, and never a system in `keep` (the current from and to). A refused add returns the list as it was. */
export function addAvoid(list: number[], id: number, keep: readonly number[] = []): number[] {
  if (list.includes(id) || keep.includes(id) || list.length >= LIMITS.avoid) return list;
  return [...list, id];
}

/** The route as the map draws it: Thera is no node of the universe, so the two hops through it become one hop from exit to exit ("via Thera"). `bridges` and `wormholes` run per hop of the compact path. */
export interface DrawnPath { path: number[]; bridges: boolean[]; wormholes: boolean[]; vias: [number, number][] }
export function drawnPath(path: readonly number[], bridgeHops: readonly boolean[], wormholeHops: readonly boolean[] | undefined, count: number): DrawnPath {
  const out: DrawnPath = { path: [], bridges: [], wormholes: [], vias: [] };
  let pendingFrom = -1;
  path.forEach((node, k) => {
    if (node >= count) { pendingFrom = path[k - 1]; return; }
    if (k > 0) {
      const via = path[k - 1] >= count;
      if (via) out.vias.push([pendingFrom, node]);
      out.bridges.push(!via && bridgeHops[k - 1] === true); out.wormholes.push(via || wormholeHops?.[k - 1] === true);
    }
    out.path.push(node);
  });
  return out;
}
