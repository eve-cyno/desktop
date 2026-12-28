// One entry per system, in memory only: what the channels say stands there now. No timers: the app calls tick().
import type { Flag, ParsedLine, ShipCount } from './parse.js';

export interface SystemEntry {
  system: number;
  pilots: Set<string>;
  plus: number;                    // the last +N
  ships: Map<number, ShipCount>;
  flags: Set<Flag>;
  firstAt: number; lastAt: number; expiresAt: number;
  closed: boolean;
  localCount: number | null;       // a pasted Local list: it counts friends too
  reports: number;                 // reports applied; 0: the entry holds only a Local count
  silent: boolean;                 // only paste, a Local list or a clicked candidate opened it: it never alarms
}
export type StateChangeType = 'opened' | 'grew' | 'updated' | 'closed' | 'expired';
export interface StateChange { type: StateChangeType; entry: SystemEntry; before: number }

const SKEW_MS = 60_000;   // a log time further than this from the PC clock is not used for expiry

/** The time to go by for a line that arrives now. */
export const trustedTime = (at: number, now: number): number => (Math.abs(now - at) > SKEW_MS ? now : at);

/** The larger of the named pilots plus the last +N and the ships total, at least 1. A closed entry counts 0. A Local list alone gives its number. */
export function countOf(e: SystemEntry): number {
  if (e.closed) return 0;
  if (e.reports === 0) return e.localCount ?? 1;
  let ships = 0;
  for (const s of e.ships.values()) ships += s.count;
  return Math.max(e.pilots.size + e.plus, ships, 1);
}

export class SystemState {
  private entries = new Map<number, SystemEntry>();
  private expiryMs: number;
  private clearMs: number;
  private now: () => number;

  constructor(o: { expiryMs: number; clearMs: number; now: () => number }) { this.expiryMs = o.expiryMs; this.clearMs = o.clearMs; this.now = o.now; }

  setExpiry(ms: number): void { this.expiryMs = ms; }

  /** The change a line makes, or null when it makes none. `silent`: the line came from paste or a clicked candidate. */
  apply(p: ParsedLine, at: number, silent = false): StateChange | null {
    if (p.system < 0 || (p.confidence !== 'exact' && p.confidence !== 'region')) return null;
    if (p.kind === 'clear') return p.fromLast === true && !this.isOpen(p.system) ? null : this.close(p.system, at, silent);
    if (p.kind === 'follow-up') return this.followUp(p, at, silent);
    if (p.kind === 'report') return this.report(p, at, silent);
    return null;
  }

  /** A pasted Local list. It never changes the kind or the count of a reported entry. */
  applyLocal(system: number, count: number, at: number): StateChange {
    const e = this.entries.get(system);
    if (e !== undefined && !e.closed) {
      const before = countOf(e);
      e.localCount = count;
      if (e.reports === 0) this.refresh(e, at, true);
      return { type: 'updated', entry: e, before };
    }
    const fresh = this.fresh(system, at, true);
    fresh.localCount = count;
    this.entries.set(system, fresh);
    return { type: 'opened', entry: fresh, before: 0 };
  }

  /** What expired by now; those entries are gone. */
  tick(): StateChange[] {
    const now = this.now(); const out: StateChange[] = [];
    for (const [k, e] of this.entries) {
      if (e.expiresAt > now) continue;
      this.entries.delete(k);
      out.push({ type: 'expired', entry: e, before: countOf(e) });
    }
    return out;
  }

  /** A line this old has already expired: a paste of old lines or a late click writes nothing. */
  stale(at: number): boolean { return this.now() - at >= this.expiryMs; }
  /** The system has newer news than this: an old line pasted now neither closes it nor reopens it. */
  outdated(at: number, system: number): boolean { const e = this.entries.get(system); return e !== undefined && at < e.lastAt; }

  /** A `clr` came after this line: two channels can deliver out of order, and a late report must not put the marker back. */
  cleared(at: number, system: number): boolean { const e = this.entries.get(system); return e?.closed === true && at < e.lastAt; }

  /** The entries still open. */
  open(): SystemEntry[] { return [...this.entries.values()].filter(e => !e.closed); }
  /** Every entry, those closed by a `clr` included: they have no marker, and they stay for the follow-ups that come after a `clr`. */
  all(): SystemEntry[] { return [...this.entries.values()]; }

  private isOpen(system: number): boolean { const e = this.entries.get(system); return e !== undefined && !e.closed; }

  private report(p: ParsedLine, at: number, silent: boolean): StateChange {
    const e = this.entries.get(p.system);
    if (e === undefined || e.closed) {
      const fresh = this.fresh(p.system, at, silent);
      fresh.reports = 1;
      merge(fresh, p);
      this.entries.set(p.system, fresh);
      return { type: 'opened', entry: fresh, before: 0 };
    }
    const before = countOf(e);
    const wasQuiet = e.silent && !silent;
    if (wasQuiet) e.silent = false;
    e.reports++;
    merge(e, p);
    this.refresh(e, at, silent);
    if (wasQuiet) return { type: 'opened', entry: e, before }; // the first channel report on a pasted entry: it can alarm now
    return { type: !silent && countOf(e) > before ? 'grew' : 'updated', entry: e, before }; // a paste or a click never alarms
  }

  private followUp(p: ParsedLine, at: number, silent: boolean): StateChange | null {
    const e = this.entries.get(p.system);
    if (e === undefined || e.closed) return null; // a follow-up never opens an entry
    const before = countOf(e);
    e.reports++;
    merge(e, p);
    this.refresh(e, at, silent);
    return { type: 'updated', entry: e, before }; // never `grew`: a follow-up never alarms
  }

  private close(system: number, at: number, silent: boolean): StateChange {
    const e = this.entries.get(system);
    const before = e === undefined ? 0 : countOf(e);
    const closed = this.fresh(system, at, silent);
    closed.closed = true;
    closed.expiresAt = this.base(at, silent) + this.clearMs;
    this.entries.set(system, closed);
    return { type: 'closed', entry: closed, before };
  }

  private fresh(system: number, at: number, silent: boolean): SystemEntry {
    const when = Math.min(at, this.now());
    return { system, pilots: new Set(), plus: 0, ships: new Map(), flags: new Set(), firstAt: when, lastAt: when, expiresAt: this.base(at, silent) + this.expiryMs, closed: false, localCount: null, reports: 0, silent };
  }

  private refresh(e: SystemEntry, at: number, silent: boolean): void {
    e.lastAt = Math.max(e.lastAt, Math.min(at, this.now()));
    e.expiresAt = this.base(at, silent) + this.expiryMs;
  }

  /** Expiry runs from the log time unless the PC clock disagrees with it. That is for a line arriving now: a paste of an old line is old, not skewed, so it keeps its time. */
  private base(at: number, silent: boolean): number {
    const now = this.now();
    return silent ? Math.min(at, now) : trustedTime(at, now);
  }
}

function merge(e: SystemEntry, p: ParsedLine): void {
  for (const n of p.pilots) e.pilots.add(n);
  if (p.plus !== null) e.plus = p.plus;
  for (const s of p.ships) { const had = e.ships.get(s.typeId); if (had === undefined || had.count < s.count) e.ships.set(s.typeId, s); } // reports repeat each other: the larger number stands
  for (const f of p.flags) e.flags.add(f);
}
