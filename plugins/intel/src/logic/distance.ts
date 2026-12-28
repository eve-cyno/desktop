// Gate distance in the universe table. Jumps count gates only: nothing here knows of bridges, wormholes or avoidance.
import type { Universe } from '../data/universe.js';

const ALL_THE_WAY = 1 << 16;

/** The item closest to `target` by gates, the first of equals. Nothing reachable: the first item, and the route says so. */
export function nearestTo<T extends { system: number }>(u: Universe, target: number, items: T[]): T | null {
  const jumps = within(u, [target], ALL_THE_WAY);
  let best: T | null = items[0] ?? null, bestJumps = Infinity;
  for (const i of items) {
    const n = jumps.get(i.system) ?? Infinity;
    if (n < bestJumps) { best = i; bestJumps = n; }
  }
  return best;
}

/** Every system at most `maxJumps` gates from the nearest source, with its jumps. A source outside the table is ignored. */
export function within(u: Universe, sources: number[], maxJumps: number): Map<number, number> {
  const out = new Map<number, number>();
  let wave: number[] = [];
  for (const s of sources) {
    if (s < 0 || s >= u.ids.length || out.has(s)) continue;
    out.set(s, 0);
    wave.push(s);
  }
  for (let jumps = 1; jumps <= maxJumps && wave.length > 0; jumps++) {
    const next: number[] = [];
    for (const i of wave) {
      for (let k = u.adjStart[i]; k < u.adjStart[i + 1]; k++) {
        const w = u.adj[k];
        if (out.has(w)) continue;
        out.set(w, jumps);
        next.push(w);
      }
    }
    wave = next;
  }
  return out;
}
