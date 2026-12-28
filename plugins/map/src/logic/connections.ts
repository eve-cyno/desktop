// The map's connection store (contract 1.3.0): wormhole connections to Thera and Turnur that first-party consumers push, in memory only.
// One set per consumer; each set replaces that consumer's previous one. Staleness is decided by the map's own clock.
import { indexOf, type Universe } from '../data/universe.js';

export type ShipSize = 'small' | 'medium' | 'large' | 'xlarge' | 'capital';
export type Hub = 'thera' | 'turnur';
export interface Connection { id: string; hub: Hub; system: number; sigHub?: string; sigExit?: string; maxShip: ShipSize; eol: boolean; expiresAt: number }
export interface Policy { propose?: boolean; maxShip?: ShipSize; allowEol?: boolean; minSaving?: number; penalty?: number; minutesPerJump?: number; bufferMin?: number }
export interface SetConnectionsParams { asOf: number; credit: string; policy?: Policy; connections: Connection[] }
export type ConnSkipCode = 'unknown_system' | 'wspace' | 'limit' | 'expired';
export interface SetResult { stored: number; skipped: { id: string; code: ConnSkipCode }[]; stale: boolean }
export interface SourceView { consumer: string; credit: string; asOf: number; count: number; stale: boolean }
/** A policy with every default filled in. `propose` is false for a consumer that sent no policy. */
export interface ResolvedPolicy { propose: boolean; maxShip: ShipSize | undefined; allowEol: boolean | undefined; minSaving: number; penalty: number; minutesPerJump: number; bufferMin: number }

export const CONN_LIMITS = { perConsumer: 200, total: 400, staleMs: 30 * 60_000, creditMax: 80 } as const;
export const THERA_ID = 31000005;
export const TURNUR_ID = 30002086;
export const SHIP_SIZES: readonly ShipSize[] = ['small', 'medium', 'large', 'xlarge', 'capital'];
const SIZE_RANK: Record<ShipSize, number> = { small: 0, medium: 1, large: 2, xlarge: 3, capital: 4 };
const DEFAULTS = { minSaving: 5, penalty: 1, minutesPerJump: 1, bufferMin: 30 } as const;
const DEFAULT_SHIP: ShipSize = 'large';

/** One directed wormhole hop. `to` is a system index; Thera is the virtual index `u.count`. `sig` is the signature in the system the pilot leaves. */
export interface WormEdge {
  id: string; consumer: string; hub: Hub; to: number; sig?: string; maxShip: ShipSize; eol: boolean; expiresAt: number;
  penalty: number; minutesPerJump: number; bufferMin: number;
}
/** The edges a route search may use now, by the index of the system they leave. */
export interface ConnectionGraph { theraIdx: number; edges: ReadonlyMap<number, readonly WormEdge[]>; count: number }
export interface UsableOpts { maxShip?: ShipSize; allowEol?: boolean; hidden: ReadonlySet<string> }

interface StoredSet { credit: string; asOf: number; policy: Policy; conns: Connection[] }
const badParams = (message: string): never => { throw { code: 'bad_params', message }; };

function checkPolicy(p: Policy): void {
  const int = (v: number | undefined, lo: number, hi: number, name: string): void => {
    if (v !== undefined && !(Number.isInteger(v) && v >= lo && v <= hi)) badParams(`policy.${name} must be an integer ${lo}-${hi}`);
  };
  int(p.minSaving, 1, 50, 'minSaving'); int(p.penalty, 0, 10, 'penalty'); int(p.bufferMin, 0, 240, 'bufferMin');
  if (p.minutesPerJump !== undefined && !(Number.isFinite(p.minutesPerJump) && p.minutesPerJump >= 0.5 && p.minutesPerJump <= 5)) badParams('policy.minutesPerJump must be 0.5-5');
  if (p.maxShip !== undefined && !SHIP_SIZES.includes(p.maxShip)) badParams('policy.maxShip is not a ship size');
}

export class ConnectionStore {
  private readonly sets = new Map<string, StoredSet>();
  private readonly listeners: (() => void)[] = [];
  constructor(private readonly u: Universe, private readonly now: () => number) {}

  /** The map's own clock, the one that decides staleness; a route search checks expiry against it. */
  time(): number { return this.now(); }
  onChange(fn: () => void): void { this.listeners.push(fn); }
  private changed(): void { for (const fn of this.listeners) fn(); }
  private isStale(s: StoredSet): boolean { return this.now() - s.asOf > CONN_LIMITS.staleMs; }

  /** Replaces the consumer's set. Bad connections are skipped and reported; a bad policy, credit or duplicate id fails the call. */
  set(consumer: string, p: SetConnectionsParams): SetResult {
    if (typeof p.credit !== 'string' || p.credit.length < 1 || p.credit.length > CONN_LIMITS.creditMax) badParams('credit must be 1-80 characters');
    const policy = p.policy ?? {};
    checkPolicy(policy);
    const seen = new Set<string>();
    for (const c of p.connections) { if (seen.has(c.id)) badParams('duplicate connection id'); seen.add(c.id); }
    let others = 0; for (const [k, s] of this.sets) if (k !== consumer) others += s.conns.length;
    const room = Math.min(CONN_LIMITS.perConsumer, CONN_LIMITS.total - others);
    const now = this.now(); const conns: Connection[] = []; const skipped: SetResult['skipped'] = [];
    for (const c of p.connections) {
      if (indexOf(this.u, c.system) < 0) { skipped.push({ id: c.id, code: c.system >= 31_000_000 ? 'wspace' : 'unknown_system' }); continue; }
      if (c.expiresAt <= now) { skipped.push({ id: c.id, code: 'expired' }); continue; }
      if (conns.length >= room) { skipped.push({ id: c.id, code: 'limit' }); continue; }
      conns.push({ ...c });
    }
    const stored: StoredSet = { credit: p.credit, asOf: p.asOf, policy: { ...policy }, conns };
    this.sets.set(consumer, stored);
    this.changed();
    return { stored: conns.length, skipped, stale: this.isStale(stored) };
  }

  /** Drops the consumer's set; returns how many connections it held. */
  clear(consumer: string): number {
    const s = this.sets.get(consumer);
    if (!s) return 0;
    this.sets.delete(consumer); this.changed();
    return s.conns.length;
  }

  /** The consumer's policy with the defaults filled in. */
  policy(consumer: string): ResolvedPolicy {
    const p = this.sets.get(consumer)?.policy ?? {};
    return { propose: p.propose ?? false, maxShip: p.maxShip, allowEol: p.allowEol,
      minSaving: p.minSaving ?? DEFAULTS.minSaving, penalty: p.penalty ?? DEFAULTS.penalty,
      minutesPerJump: p.minutesPerJump ?? DEFAULTS.minutesPerJump, bufferMin: p.bufferMin ?? DEFAULTS.bufferMin };
  }

  sources(): SourceView[] {
    return [...this.sets].map(([consumer, s]) => ({ consumer, credit: s.credit, asOf: s.asOf, count: s.conns.length, stale: this.isStale(s) }))
      .sort((a, b) => a.consumer < b.consumer ? -1 : a.consumer > b.consumer ? 1 : 0);
  }

  /** The edges a search may use now: fresh sets of sources not hidden, connections not expired, hole big enough, EOL only if allowed, both ends drawn.
   *  The call's `maxShip` and `allowEol` win over the pushing consumer's policy, which wins over `large` and `false`. */
  usable(opts: UsableOpts): ConnectionGraph {
    const now = this.now(); const theraIdx = this.u.count; const edges = new Map<number, WormEdge[]>(); let count = 0;
    const add = (from: number, e: WormEdge): void => { const l = edges.get(from); if (l) l.push(e); else edges.set(from, [e]); };
    const turnur = indexOf(this.u, TURNUR_ID);
    for (const [consumer, s] of [...this.sets].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)) {
      if (opts.hidden.has(consumer) || this.isStale(s)) continue;
      const ship = opts.maxShip ?? s.policy.maxShip ?? DEFAULT_SHIP;
      const allowEol = opts.allowEol ?? s.policy.allowEol ?? false;
      const pol = this.policy(consumer);
      for (const c of s.conns) {
        if (c.expiresAt <= now || SIZE_RANK[c.maxShip] < SIZE_RANK[ship] || (c.eol && !allowEol)) continue;
        const exit = indexOf(this.u, c.system);
        const hub = c.hub === 'thera' ? theraIdx : turnur;
        if (exit < 0 || hub < 0 || !this.u.drawn[exit] || (c.hub === 'turnur' && !this.u.drawn[hub])) continue;
        const base = { id: c.id, consumer, hub: c.hub, maxShip: c.maxShip, eol: c.eol, expiresAt: c.expiresAt, penalty: pol.penalty, minutesPerJump: pol.minutesPerJump, bufferMin: pol.bufferMin };
        add(exit, { ...base, to: hub, ...(c.sigExit === undefined ? {} : { sig: c.sigExit }) });
        add(hub, { ...base, to: exit, ...(c.sigHub === undefined ? {} : { sig: c.sigHub }) });
        count++;
      }
    }
    return { theraIdx, edges, count };
  }

  /** A route hop `a` to `b` (indices) one usable connection (or two, through Thera) can make: exit to its hub, hub to its exit, or Thera exit to Thera exit. */
  hopUsable(a: number, b: number, hidden: ReadonlySet<string> = new Set()): boolean {
    if (a === b) return false;
    const g = this.usable({ hidden });
    if (g.edges.get(a)?.some(e => e.to === b && e.to !== g.theraIdx)) return true;
    return !!g.edges.get(a)?.some(e => e.to === g.theraIdx) && !!g.edges.get(g.theraIdx)?.some(e => e.to === b);
  }

  /** What the map draws of the live connections: every fresh, unexpired, drawn exit of the sources not hidden (any size, end of life too), with a line to the Turnur hub for a Turnur exit. */
  drawn(hidden: ReadonlySet<string>): DrawnConnections {
    const g = this.usable({ hidden, maxShip: 'small', allowEol: true });
    const exits: DrawnConnections['exits'] = []; const lines: DrawnConnections['lines'] = [];
    const turnurIdx = indexOf(this.u, TURNUR_ID);
    for (const [from, list] of g.edges) {
      if (from === g.theraIdx || from === turnurIdx) continue;
      for (const e of list) {
        exits.push({ idx: from, hub: e.hub, size: SIZE_LABEL[e.maxShip], eol: e.eol });
        if (e.hub === 'turnur') lines.push({ a: from, b: e.to, eol: e.eol });
      }
    }
    return { exits, lines, turnur: lines.length ? turnurIdx : null, vias: [] };
  }
}

export interface DrawnConnections {
  exits: { idx: number; hub: Hub; size: string; eol: boolean }[];
  lines: { a: number; b: number; eol: boolean }[];
  turnur: number | null;
  vias: [number, number][];
}
export const SIZE_LABEL: Record<ShipSize, string> = { small: 'S', medium: 'M', large: 'L', xlarge: 'XL', capital: 'Cap' };
