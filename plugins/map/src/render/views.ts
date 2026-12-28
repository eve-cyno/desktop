import type { Universe } from '../data/universe.js';
import { within } from '../logic/graph.js';
import type { Bounds } from './camera.js';

export type ViewKind = 'universe' | 'region' | 'distance';
export interface Scene {
  kind: ViewKind; nodes: Int32Array; edges: Int32Array /* index pairs */; stubs: Int32Array /* (inside, outside) pairs */;
  jumps: Map<number, number> | null; bounds: Bounds; medianNN: number; regionId: number | null; center: number | null;
}

function boundsOf(u: Universe, nodes: ArrayLike<number>): Bounds {
  if (nodes.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let k = 0; k < nodes.length; k++) {
    const x = u.x2[nodes[k]], y = u.y2[nodes[k]];
    if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}
function median(v: number[]): number {
  if (!v.length) return 0;
  v.sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Scene over the drawn systems for which `keep` holds; gates to a drawn system outside it become stubs when `stubs`. */
function build(u: Universe, kind: ViewKind, nodeList: number[], inScene: (i: number) => boolean, withStubs: boolean,
  extra: { jumps: Map<number, number> | null; regionId: number | null; center: number | null }, medianOverride?: number): Scene {
  const edges: number[] = [], stubs: number[] = [], lens: number[] = [];
  for (const a of nodeList) {
    for (let k = u.adjStart[a]; k < u.adjStart[a + 1]; k++) {
      const b = u.adj[k];
      if (!u.drawn[b]) continue;
      if (inScene(b)) {
        if (a < b) { edges.push(a, b); lens.push(Math.hypot(u.x2[a] - u.x2[b], u.y2[a] - u.y2[b])); }
      } else if (withStubs) stubs.push(a, b);
    }
  }
  return { kind, nodes: Int32Array.from(nodeList), edges: Int32Array.from(edges), stubs: Int32Array.from(stubs),
    jumps: extra.jumps, bounds: boundsOf(u, nodeList), medianNN: medianOverride ?? median(lens), regionId: extra.regionId, center: extra.center };
}

const members = new WeakMap<Scene, Set<number>>();
/** Whether system index `i` is a node of the scene (a pinned card only shows for such a system). */
export function sceneHas(s: Scene, i: number): boolean {
  let m = members.get(s);
  if (!m) { m = new Set(s.nodes); members.set(s, m); }
  return m.has(i);
}

export function universeScene(u: Universe): Scene {
  const nodes: number[] = [];
  for (let i = 0; i < u.count; i++) if (u.drawn[i]) nodes.push(i);
  return build(u, 'universe', nodes, i => u.drawn[i] === 1, false, { jumps: null, regionId: null, center: null }, u.medianNN);
}
export function regionScene(u: Universe, regionId: number): Scene {
  const nodes = (u.regions.get(regionId)?.systems ?? []).filter(i => u.drawn[i]).sort((a, b) => a - b);
  return build(u, 'region', nodes, i => u.region[i] === regionId, true, { jumps: null, regionId, center: null });
}
/** Drawn systems within `jumps` gate jumps of `center` (BFS over all gates), cropped from the universe layout. */
export function distanceScene(u: Universe, center: number, jumps: number): Scene {
  const all = within(u, center, jumps);
  const map = new Map<number, number>();
  for (const [i, d] of all) if (u.drawn[i]) map.set(i, d);
  const nodes = [...map.keys()].sort((a, b) => a - b);
  return build(u, 'distance', nodes, i => map.has(i), false, { jumps: map, regionId: null, center });
}
