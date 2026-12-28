// Which regions a channel talks about. A channel has a home (Ftn lines name Fountain 1,752 times, Cloud Ring 61), so its regions settle what a bare word means.
// A region is trusted at 3% of the channel's matches once the channel has 20, or from the first line when the channel name says it. The count is rolling.
// Kept in storage under `regions`: region counts only, no line. (The page keeps three more keys, the Roam targets bands, jumps and sort; none holds a line.)
import type { Universe } from '../data/universe.js';

const MIN_MATCHES = 20;
const MIN_SHARE = 0.03;
const ROLL_AT = 5000; // at this total every count is halved, so an old region fades

type Counts = Map<number, number>;

export class ChannelRegions {
  private channels = new Map<string, Counts>();
  private named = new Map<string, number[]>();

  constructor(private u: Universe) {}

  observe(channel: string, index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.u.region.length) return;
    let c = this.channels.get(channel);
    if (c === undefined) { c = new Map(); this.channels.set(channel, c); }
    const region = this.u.region[index];
    c.set(region, (c.get(region) ?? 0) + 1);
    if (total(c) >= ROLL_AT) for (const [k, v] of c) { const half = v >> 1; if (half === 0) c.delete(k); else c.set(k, half); }
  }

  trusted(channel: string): ReadonlySet<number> {
    const out = new Set<number>(this.regionsNamedIn(channel));
    const c = this.channels.get(channel);
    if (c === undefined) return out;
    const all = total(c);
    if (all < MIN_MATCHES) return out;
    for (const [region, n] of c) if (n / all >= MIN_SHARE) out.add(region);
    return out;
  }

  toJSON(): unknown {
    const channels: Record<string, Record<string, number>> = {};
    for (const [name, c] of this.channels) channels[name] = Object.fromEntries(c);
    return { format: 1, channels };
  }

  static from(u: Universe, json: unknown): ChannelRegions {
    const r = new ChannelRegions(u);
    const j = json as { format?: unknown; channels?: unknown } | null;
    if (j === null || typeof j !== 'object' || j.format !== 1 || j.channels === null || typeof j.channels !== 'object' || Array.isArray(j.channels)) return r;
    for (const [name, raw] of Object.entries(j.channels as Record<string, unknown>)) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const c: Counts = new Map();
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        const id = Number(k);
        if (u.regionNames.has(id) && typeof v === 'number' && Number.isInteger(v) && v > 0) c.set(id, v);
      }
      if (c.size > 0) r.channels.set(name, c);
    }
    return r;
  }

  private regionsNamedIn(channel: string): number[] {
    let hit = this.named.get(channel);
    if (hit === undefined) {
      const words = ` ${channel.toLowerCase().replace(/[^a-z0-9-]+/g, ' ').trim()} `;
      hit = [...this.u.regionNames].filter(([, n]) => words.includes(` ${n.toLowerCase()} `)).map(([id]) => id);
      this.named.set(channel, hit);
    }
    return hit;
  }
}

function total(c: Counts): number { let t = 0; for (const v of c.values()) t += v; return t; }
