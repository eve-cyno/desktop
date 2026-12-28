// The route panel's "Send to EVE": which systems become autopilot waypoints. Pure; the host call is in the panel glue.
import type { Universe } from '../data/universe.js';

/** The host takes at most this many destinations per character (esi.setWaypoints). */
export const MAX_WAYPOINTS = 50;
/** And at most this many characters x waypoints in one call. */
export const MAX_CALLS = 200;
export type WaypointHops = 'destination' | 'every';
export type WaypointPlan = { ok: true; ids: number[] } | { ok: false; reason: 'no_route' | 'too_long' };

/** A route with wormhole jumps goes in legs: `wormholeHops[k]` says hop k (path[k] -> path[k+1]) is a wormhole jump. Leg 0 runs from the start to the first wormhole entry,
 *  leg 1 from that jump's exit to the next entry or the destination, and so on. A leg is the run of nodes between two wormhole hops (a node past the universe, Thera, is a leg of one). */
export function routeLegs(path: readonly number[], wormholeHops?: readonly boolean[]): number[][] {
  const legs: number[][] = [[]];
  path.forEach((node, k) => {
    legs[legs.length - 1].push(node);
    if (wormholeHops?.[k]) legs.push([]);
  });
  return legs;
}
/** The leg to send next once the pilot is in system `at` (an index): the leg that holds it, so after a jump the leg that starts at the exit. Legs index all of routeLegs, the one-node Thera leg included
 *  (the exit leg of a Thera route is leg 2). A system the route does not hold keeps `current`. */
export function legAfterJump(path: readonly number[], wormholeHops: readonly boolean[] | undefined, at: number, current = 0): number {
  const legs = routeLegs(path, wormholeHops);
  for (let k = legs.length - 1; k >= 0; k--) if (legs[k].includes(at)) return k;
  return current;
}
export interface WaypointLegOpts { wormholeHops?: readonly boolean[]; leg?: number }

/** `path`: system indices from..to as the route finder returns them. `destination`: the last system only (the game picks its own path). `every`: each system after the start,
 *  in order, so the game follows this path; more than MAX_WAYPOINTS of them is refused, never cut (half a route is worse than none).
 *  With wormhole hops only one leg (`opts.leg`, default the first) is planned: it stops at the wormhole entry, and a system outside the universe (Thera) is never sent. */
export function waypointPlan(u: Universe, path: readonly number[], hops: WaypointHops, opts: WaypointLegOpts = {}): WaypointPlan {
  const nodes = opts.wormholeHops?.some(Boolean) ? routeLegs(path, opts.wormholeHops)[opts.leg ?? 0] ?? [] : path;
  if (nodes.length < 2 || nodes.some(i => i >= u.count)) return { ok: false, reason: 'no_route' };
  if (hops === 'destination') return { ok: true, ids: [u.ids[nodes[nodes.length - 1]]] };
  if (nodes.length - 1 > MAX_WAYPOINTS) return { ok: false, reason: 'too_long' };
  return { ok: true, ids: nodes.slice(1).map(i => u.ids[i]) };
}

/** Why every jump cannot apply to a route of `jumps` jumps sent to `targets` characters, in the panel's words (the one source of these strings); null: it can. */
export function everyLimitNote(jumps: number, targets: number): string | null {
  if (jumps > MAX_WAYPOINTS) return `${jumps} jumps, ${MAX_WAYPOINTS} at most`;
  if (Math.max(1, targets) * jumps > MAX_CALLS) return `${jumps} jumps for ${targets} characters, ${MAX_CALLS} waypoints at most`;
  return null;
}
