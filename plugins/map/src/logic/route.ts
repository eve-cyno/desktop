import type { RouteMode } from '../contract/types.js';
import { band, neighbours, type Universe } from '../data/universe.js';
import { THERA_ID, type ConnectionGraph, type WormEdge } from './connections.js';

export { THERA_ID };
/** Entering Zarzakh by gate locks the pilot there for six hours. Unless `through` is set, a search leaves it only when it started there. */
export const ZARZAKH_ID = 30100000;
/** Thera's true security: null-sec, so safest charges entering it like any system below high-sec. */
export const THERA_SECURITY = -0.99;

const STEP = 1_000_000;   // one entered system below high-sec outweighs any path length
const MIN_MS = 60_000;
const BRIDGE_EPS = 1 / 16384;   // a bridge hop costs a hair more than a gate hop: of two routes of the same length the gate one wins (a route uses each bridge at most once and there are at most 2000, so the hairs add up to under 1/8 of a jump)

/** A found route: the system indices from..to, and for each hop (`path.length - 1` of them) whether it is a jump bridge.
 *  With connections (`cx`) also, per hop, whether it is a wormhole jump and the edge it used (null for a gate or bridge hop;
 *  `wormholeEdges[k].sig` is the signature in the system the pilot leaves), and `plain`, the jump count without penalties.
 *  In a route with connections the index `u.count` is Thera. */
export interface DetailedRoute { path: number[]; bridgeHops: boolean[]; wormholeHops?: boolean[]; wormholeEdges?: (WormEdge | null)[]; plain?: number }
/** The undirected adjacency of the user's jump bridges (system index -> bridged systems). */
export type BridgeMap = ReadonlyMap<number, readonly number[]>;

/** Indices from..to inclusive, or null. fastest: fewest jumps. safest: fewest entered systems below high-sec, then fewest jumps.
 *  Ties go to the lower neighbour index. Avoided systems are never entered; from and to are never avoided.
 *  `jb`: jump bridges, usable both ways; a bridge hop costs what a gate jump into that system costs plus a hair, so of two routes of the same length the one with fewer bridges wins. */
export function findRoute(u: Universe, from: number, to: number, mode: RouteMode, avoid: ReadonlySet<number>, jb?: BridgeMap, through = false): number[] | null {
  return findRouteDetailed(u, from, to, mode, avoid, jb, undefined, undefined, through)?.path ?? null;
}

/** findRoute that also says which hops are bridge hops.
 *  `cx` (contract 1.3.0): wormhole edges the search may use, checked against the clock `now` (required with `cx`).
 *  Without `cx` the search and its arrays are exactly the 1.2 ones. With it the arrays hold one more entry, Thera at `u.count`,
 *  which is never a start or an end (null); avoiding `u.count` leaves out every Thera edge. A wormhole jump costs what a gate
 *  jump into its far end costs plus the pushing consumer's penalty, in both modes. An edge leaving v is used only if
 *  `expiresAt - now > plain(v) x minutesPerJump + bufferMin` (minutes), where plain(v) is the jump count of the cheapest path
 *  to v: a costlier path with fewer jumps is not tried (a known approximation, the buffer covers it). */
export function findRouteDetailed(u: Universe, from: number, to: number, mode: RouteMode, avoid: ReadonlySet<number>, jb?: BridgeMap, cx?: ConnectionGraph, now?: number, through = false): DetailedRoute | null {
  if (cx) {
    if (now === undefined) throw new Error('findRouteDetailed: connections need the clock');
    if (cx.theraIdx !== u.count) throw new Error('findRouteDetailed: the connection graph is for another universe');
    if (from === cx.theraIdx || to === cx.theraIdx) return null;
  }
  if (from === to) return cx ? { path: [from], bridgeHops: [], wormholeHops: [], wormholeEdges: [], plain: 0 } : { path: [from], bridgeHops: [] };
  const n = cx ? u.count + 1 : u.count;
  const thera = cx ? cx.theraIdx : -1;
  const cost = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const viaBridge = new Uint8Array(n);   // the hop that entered this system was a bridge (1) or a wormhole (2)
  const viaEdge: (WormEdge | undefined)[] = cx ? new Array<WormEdge | undefined>(n) : [];   // the wormhole edge of a 2
  const enter = (i: number) => 1 + (mode === 'safest' && band(i === thera ? THERA_SECURITY : u.security[i]) !== 'high' ? STEP : 0);
  // binary heap ordered by (cost, index)
  const hc: number[] = []; const hi: number[] = [];
  const less = (a: number, b: number) => hc[a] < hc[b] || (hc[a] === hc[b] && hi[a] < hi[b]);
  const swap = (a: number, b: number) => { [hc[a], hc[b]] = [hc[b], hc[a]]; [hi[a], hi[b]] = [hi[b], hi[a]]; };
  const push = (c: number, i: number) => {
    hc.push(c); hi.push(i);
    for (let k = hc.length - 1; k > 0;) { const p = (k - 1) >> 1; if (!less(k, p)) break; swap(k, p); k = p; }
  };
  const pop = (): [number, number] => {
    const top: [number, number] = [hc[0], hi[0]];
    const lc = hc.pop()!, li = hi.pop()!;
    if (hc.length) {
      hc[0] = lc; hi[0] = li;
      for (let k = 0; ;) {
        const l = 2 * k + 1, r = l + 1; let m = k;
        if (l < hc.length && less(l, m)) m = l;
        if (r < hc.length && less(r, m)) m = r;
        if (m === k) break; swap(k, m); k = m;
      }
    }
    return top;
  };
  const locked = through ? undefined : u.byId.get(ZARZAKH_ID);
  cost[from] = 0; push(0, from);
  while (hc.length) {
    const [c, v] = pop();
    if (c > cost[v]) continue;
    if (v === to) break;
    if (v === locked && v !== from) continue;   // no exit by gate, bridge or wormhole
    if (v !== thera) for (const w of neighbours(u, v)) {
      if (avoid.has(w) && w !== to) continue;
      const nc = c + enter(w);
      if (nc < cost[w]) { cost[w] = nc; prev[w] = v; viaBridge[w] = 0; push(nc, w); }
    }
    const bridged = jb?.get(v);
    if (bridged) for (const w of bridged) {
      if (avoid.has(w) && w !== to) continue;
      const nc = c + enter(w) + BRIDGE_EPS;
      if (nc < cost[w]) { cost[w] = nc; prev[w] = v; viaBridge[w] = 1; push(nc, w); }
    }
    const holes = cx?.edges.get(v);
    if (holes) {
      let plain = 0; for (let x = v; x !== from; x = prev[x]) plain++;   // v is settled, so its path is final
      for (const e of holes) {
        const w = e.to;
        if (avoid.has(w) && w !== to) continue;
        if (!(e.expiresAt - now! > (plain * e.minutesPerJump + e.bufferMin) * MIN_MS)) continue;
        const nc = c + enter(w) + e.penalty;
        if (nc < cost[w]) { cost[w] = nc; prev[w] = v; viaBridge[w] = 2; viaEdge[w] = e; push(nc, w); }
      }
    }
  }
  if (prev[to] === -1) return null;
  const path = [to], hops: boolean[] = [];
  if (!cx) {
    for (let v = to; v !== from;) { hops.push(viaBridge[v] === 1); v = prev[v]; path.push(v); }
    return { path: path.reverse(), bridgeHops: hops.reverse() };
  }
  const worm: boolean[] = [], edges: (WormEdge | null)[] = [];
  for (let v = to; v !== from;) {
    hops.push(viaBridge[v] === 1); worm.push(viaBridge[v] === 2); edges.push(viaBridge[v] === 2 ? viaEdge[v]! : null);
    v = prev[v]; path.push(v);
  }
  return { path: path.reverse(), bridgeHops: hops.reverse(), wormholeHops: worm.reverse(), wormholeEdges: edges.reverse(), plain: path.length - 1 };
}

/** Gate jump counts from one system to every system it reaches (contract 1.3.0 `distances`): -1 for a system it cannot reach.
 *  The same search as `findRoute` without jump bridges or connections, so for every target the count equals
 *  `findRoute(u, from, to, mode, avoid, undefined, through).length - 1` (ties go to the lower index in both), except that an
 *  avoided target is -1 (findRoute lets the end be avoided) and an avoided start reaches nothing. */
export function distancesFrom(u: Universe, from: number, mode: RouteMode, avoid: ReadonlySet<number> = new Set(), through = false): Int32Array {
  const cost = new Float64Array(u.count).fill(Infinity);
  const jumps = new Int32Array(u.count).fill(-1);
  const enter = (i: number) => 1 + (mode === 'safest' && band(u.security[i]) !== 'high' ? STEP : 0);
  const hc: number[] = []; const hi: number[] = [];
  const less = (a: number, b: number) => hc[a] < hc[b] || (hc[a] === hc[b] && hi[a] < hi[b]);
  const swap = (a: number, b: number) => { [hc[a], hc[b]] = [hc[b], hc[a]]; [hi[a], hi[b]] = [hi[b], hi[a]]; };
  const push = (c: number, i: number) => {
    hc.push(c); hi.push(i);
    for (let k = hc.length - 1; k > 0;) { const p = (k - 1) >> 1; if (!less(k, p)) break; swap(k, p); k = p; }
  };
  const pop = (): [number, number] => {
    const top: [number, number] = [hc[0], hi[0]];
    const lc = hc.pop()!, li = hi.pop()!;
    if (hc.length) {
      hc[0] = lc; hi[0] = li;
      for (let k = 0; ;) {
        const l = 2 * k + 1, r = l + 1; let m = k;
        if (l < hc.length && less(l, m)) m = l;
        if (r < hc.length && less(r, m)) m = r;
        if (m === k) break; swap(k, m); k = m;
      }
    }
    return top;
  };
  const locked = through ? undefined : u.byId.get(ZARZAKH_ID);
  if (avoid.has(from)) return jumps;
  cost[from] = 0; jumps[from] = 0; push(0, from);
  while (hc.length) {
    const [c, v] = pop();
    if (c > cost[v] || (v === locked && v !== from)) continue;
    for (const w of neighbours(u, v)) {
      if (avoid.has(w)) continue;
      const nc = c + enter(w);
      if (nc < cost[w]) { cost[w] = nc; jumps[w] = jumps[v] + 1; push(nc, w); }
    }
  }
  return jumps;
}

/** The route panel's rule: a route the map can draw. From or to on the avoid list, or a system the map does not draw (Pochven, the Jove regions), is no route. */
export function findDrawnRoute(u: Universe, from: number, to: number, mode: RouteMode, avoid: ReadonlySet<number>, jb?: BridgeMap, through = false): number[] | null {
  return findDrawnRouteDetailed(u, from, to, mode, avoid, jb, undefined, undefined, through)?.path ?? null;
}

/** True when the avoid list or the Zarzakh switch makes the drawn route differ from the plain shortest one (no avoid list, Zarzakh open):
 * the game would take the plain one, so every jump has to be sent. */
export function rulesChangeRoute(u: Universe, from: number, to: number, mode: RouteMode, avoid: ReadonlySet<number>, jb?: BridgeMap, through = false): boolean {
  if (through && avoid.size === 0) return false;
  const ruled = findDrawnRoute(u, from, to, mode, avoid, jb, through);
  return ruled !== null && (findDrawnRoute(u, from, to, mode, new Set(), jb, true)?.join() !== ruled.join() || gatesMayCross(u, from, to, avoid, through));
}

/** True when some shortest gate path (the game's own: no mode, no bridges, no rules) runs through an avoided system, or through Zarzakh while it is closed. Ties count: the game may take any of them. */
function gatesMayCross(u: Universe, from: number, to: number, avoid: ReadonlySet<number>, through: boolean): boolean {
  const out = distancesFrom(u, from, 'fastest', new Set(), true), back = distancesFrom(u, to, 'fastest', new Set(), true);
  const barred = [...avoid], locked = through ? undefined : u.byId.get(ZARZAKH_ID);
  if (locked !== undefined) barred.push(locked);
  return out[to] >= 0 && barred.some(x => x !== from && x !== to && out[x] >= 0 && out[x] + back[x] === out[to]);
}

/** findDrawnRoute with the bridge hops (and, with `cx` and `now`, the wormhole hops of `findRouteDetailed`). Bridges with an end the map does not draw are left out before the search, so the route never enters one. */
export function findDrawnRouteDetailed(u: Universe, from: number, to: number, mode: RouteMode, avoid: ReadonlySet<number>, jb?: BridgeMap, cx?: ConnectionGraph, now?: number, through = false): DetailedRoute | null {
  if (avoid.has(from) || avoid.has(to) || !u.drawn[from] || !u.drawn[to]) return null;
  const r = findRouteDetailed(u, from, to, mode, avoid, jb && drawnOnly(u, jb), cx, now, through);
  // Thera (index u.count) is not on the map and is exempt from the drawn check; every other system must be drawn.
  return r && r.path.every(i => (cx !== undefined && i === cx.theraIdx) || u.drawn[i] === 1) ? r : null;
}

function drawnOnly(u: Universe, jb: BridgeMap): BridgeMap {
  const out = new Map<number, number[]>();
  for (const [a, list] of jb) if (u.drawn[a]) { const keep = list.filter(b => u.drawn[b]); if (keep.length) out.set(a, keep); }
  return out;
}
