// Gate jumps from the pilot's system to each K-space exit, counted by the Map's `route` (never by the data service, which would need the location).
// One call per origin and exit, cached; a wormhole exit has no gate route and stays blank. The origin never leaves this machine.
import type { Connection } from './connections.js';
import { spaceOf } from './format.js';

export type RouteFn = (from: number | string, to: number) => Promise<number | null>;

export class Jumps {
  private origin: number | string | null = null;
  private readonly cache = new Map<number, number | null>();
  private epoch = 0;
  private readonly pending = new Set<number>();
  constructor(private readonly route: RouteFn) {}

  /** A new origin drops the cache; the same origin keeps it. */
  setOrigin(o: number | string | null): boolean {
    if (o === this.origin) return false;
    this.origin = o; this.cache.clear(); this.pending.clear(); this.epoch++;
    return true;
  }
  hasOrigin(): boolean { return this.origin !== null; }
  get(systemId: number): number | null | undefined { return this.cache.get(systemId); }

  /** Fills the cache for the exits that have none yet. A failed route stays unknown (blank), not zero. Resolves with true when something was added. */
  async fill(conns: readonly Connection[]): Promise<boolean> {
    const from = this.origin, epoch = this.epoch;
    if (from === null) return false;
    const todo = [...new Set(conns.filter(c => spaceOf(c) !== 'wh' && !this.cache.has(c.systemId) && !this.pending.has(c.systemId)).map(c => c.systemId))];
    let added = false;
    for (const id of todo) this.pending.add(id);
    for (const id of todo) {
      let j: number | null;
      try { j = await this.route(from, id); } catch { j = null; }
      if (epoch !== this.epoch) return added; // the origin changed meanwhile: these answers belong to the old one
      this.pending.delete(id);
      this.cache.set(id, j);
      added = true;
    }
    return added;
  }
}

/** The Map's `route` result as a jump count: the route must be found. */
export function jumpsOf(result: unknown): number | null {
  if (typeof result !== 'object' || result === null) return null;
  const r = result as { found?: unknown; jumps?: unknown };
  return r.found === true && typeof r.jumps === 'number' && Number.isInteger(r.jumps) && r.jumps >= 0 ? r.jumps : null;
}
