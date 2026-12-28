import type { GameEvent } from './types.js';

/**
 * v1 values for the mining tracker (tuned on the 2026-10 timings, see `test/mining.test.ts`). Times are log time in ms. The tracker
 * is built so that a wrong guess errs towards `learning` or `active`, never towards `stalled`: a false "mining stalled" alarm while
 * the miner is fine is the one failure this tracker must not have.
 */
export const MINING = {
  /** Yields within this of a volley's first yield belong to that volley (synchronised modules print in one second). */
  volleyMs: 1000,
  /** Gaps kept for the period. */
  gaps: 12,
  /** A longer gap is a pause, not a cycle: it is not kept. */
  maxGapMs: 300_000,
  /** `learning` until this many volleys (this many minus one gaps). */
  learnVolleys: 3,
  /** Floor of the tolerance part of the deadline. */
  minGraceMs: 5000,
  /**
   * Added to every deadline by the tracker itself. 0: Mining stalled shows as soon as the learned cycle plus the tolerance has passed (owner, 2026-10-30).
   * The 2026-10 timings (a 10-client fleet mining in parallel, about 6150-6300 s sessions) show miners that retarget or unload silent for up to 161-169 s
   * without a stop line: with 0 they stall-then-resume; the user sets `setExtraWait` (Statuses, "Extra wait") to cover that.
   */
  pauseGraceMs: 0,
  /** Floor of the lag part of the deadline (the lag part is `max(this, 2 x lag)`). */
  lagGraceMinMs: 3000,
  /** `stalled` and `stopped` become `abandoned` after this. */
  abandonMs: 600_000,
  /** A stop line counts only when a volley was seen this recently. */
  recentYieldMs: 600_000,
  /** A gap under this share of `P` is a short gap. */
  shortGap: 0.6,
  /** This many short gaps in a row clear the gaps (boosts switched on). */
  shortRuns: 3,
  /** This many lates in a row clear the gaps (boosts switched off, a new ship). */
  lateRuns: 2,
} as const;

export type MiningState = 'unknown' | 'learning' | 'active' | 'late' | 'stalled' | 'stopped' | 'abandoned';

export interface MiningSnapshot {
  state: MiningState;
  /** Log time the state began. */
  since: number;
  /** Only in `stopped`. */
  reason?: 'HoldFull' | 'AsteroidDepleted' | 'TargetLost';
  /** The ore of the latest yield. */
  ore?: string;
  /** Log time of the latest volley, null before the first. */
  lastVolley: number | null;
  /** The learned cycle (p90 of the gaps); null while learning or unknown. */
  periodMs: number | null;
  /** `lastVolley + P` in `active`, `late` and `stalled`, else null. */
  nextDue: number | null;
  /** After this the miner counts as stalled; same states as `nextDue`. */
  deadline: number | null;
  /** Units of yields, crits and residue since the last jump, dock or undock. */
  unitsSession: number;
}

/** The 90th percentile by nearest rank, so the largest regular gap of a set of at most ten wins; 0 for no values. */
export function p90(xs: readonly number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(0.9 * s.length) - 1)]!;
}

type Stop = NonNullable<GameEvent['stop']>;

/**
 * The mining state of one character. Feed it every `mining` and `notice` event of that character and ask `at(logNow, lagMs)` for the
 * snapshot (`logNow` and the lag from `LagTracker`). Calls to `at` should not go back in time, and must come at least once a second:
 * `feed` judges whether a volley is on time with the lag of the latest `at`, and `since` is stamped when `at` sees a change.
 *
 * Yields of one second (or within `volleyMs` of the first) form a volley; the gaps between volleys give the cycle `P = p90(gaps)`.
 * After `learnVolleys` volleys the miner is `active` until `nextDue + tol x P`, then `late` (a hint only) until the deadline
 * `nextDue + max(tol x P, 5 s) + pauseGraceMs + extra wait + max(3 s, 2 x lag)`, then `stalled`. Anything the tracker cannot explain (a pause over 5 min, a jump,
 * a stop, a changed cycle) clears what it learned and goes back to `learning`, which never alarms.
 */
export class MiningTracker {
  private tol: number;
  private extraMs = 0;   // the user's extra wait, added to every deadline
  private gaps: number[] = [];
  private last: number | null = null;   // start of the latest volley
  private learnSince: number | null = null;   // first volley since the gaps were last cleared
  private lateRun = 0;
  private shortRun = 0;
  private stopT: number | null = null;   // latest accepted stop line
  private stopReason: Stop | null = null;
  private breakT: number | null = null;   // latest Jump, Dock or Undock
  private ore: string | undefined;
  private units = 0;
  private lagMs = 0;   // the lag of the latest `at`, used to judge a volley on arrival

  private state: MiningState = 'unknown';
  private since: number | null = null;
  private episode: number | null = null;   // what started the current `stopped` or `stalled`: the stop line or the volley

  constructor(o?: { tolerancePct?: number; extraWaitMs?: number }) {
    this.tol = tolOf(o?.tolerancePct ?? 25);
    this.extraMs = extraOf(o?.extraWaitMs);
  }

  /** Applies to the next `at` and to the volleys that arrive after. */
  setTolerance(pct: number): void { this.tol = tolOf(pct); }
  setExtraWait(ms: number): void { this.extraMs = extraOf(ms); }

  feed(e: GameEvent): void {
    switch (e.kind) {
      case 'MiningYield':
        this.units += e.amount ?? 0;
        if (e.crit) break;   // a crit adds units; it is not a cycle
        if (e.ore !== undefined) this.ore = e.ore;
        this.yield(e.t);
        break;
      case 'MiningResidue': this.units += e.amount ?? 0; break;
      case 'MiningStop':
        // A stop line means something only for a character that mined a moment ago (a ratter's lock failure is not a mining stop).
        if (e.stop === undefined || this.last === null || e.t < this.last || e.t - this.last > MINING.recentYieldMs) break;
        // The first stop line since the latest volley sets the reason and the clock; repeats (a full hold prints one per module) change nothing.
        if (this.stopT === null || this.stopT < this.last) { this.stopT = e.t; this.stopReason = e.stop; }
        break;
      case 'Notice':
        this.units = 0;
        if (this.breakT === null || e.t > this.breakT) this.breakT = e.t;
        break;
      default: break;
    }
  }

  at(logNow: number, lagMs: number): MiningSnapshot {
    this.lagMs = lagMs;
    const a = this.assess(logNow, lagMs);
    // A new stop line or volley inside `stopped` or `stalled` (stopped, volley, stopped between two calls) is a new episode of the same state.
    if (a.state !== this.state || this.since === null || a.episode !== this.episode) {
      this.state = a.state;
      this.episode = a.episode;
      this.since = Math.min(logNow, a.since);
    }
    const p = this.period();
    const snap: MiningSnapshot = {
      state: a.state,
      since: this.since!,
      lastVolley: this.last,
      periodMs: p,
      nextDue: a.timed ? this.last! + p! : null,
      deadline: a.timed ? this.deadline(p!, lagMs) : null,
      unitsSession: this.units,
    };
    if (a.state === 'stopped') snap.reason = this.stopReason!;
    if (this.ore !== undefined) snap.ore = this.ore;
    return snap;
  }

  private yield(t: number): void {
    const prev = this.last;
    if (prev === null) { this.start(t); return; }
    if (Math.abs(t - prev) <= MINING.volleyMs) {
      // Same volley. A line of the same second that arrives late must not move the clock back.
      return;
    }
    if (t < prev) return;   // an old yield: units only
    const dt = t - prev;
    const p = this.period();
    const broke = this.breakT !== null && this.breakT >= prev;
    const stopped = this.stopT !== null && this.stopT >= prev;
    if (broke) {
      this.clear(t);
    } else if (p === null) {
      // Learning. A gap over the pause limit is not a cycle; a gap that spans a stop line is not one either.
      if (dt > MINING.abandonMs || stopped) this.clear(t);
      else if (dt <= MINING.maxGapMs) this.addGap(dt);
    } else {
      const deadline = this.deadline(p, this.lagMs);
      if (t <= deadline) {
        // On time (for a stopped miner this is another module going on).
        this.lateRun = 0;
        this.shortRun = dt < MINING.shortGap * p ? this.shortRun + 1 : 0;
        // Only a gap within the tolerance is a cycle. One that ended inside the grace (after `nextDue + tol x P`) is a pause that
        // the grace forgave, like a late one: it is not stored.
        if (dt <= MINING.maxGapMs && dt <= p * (1 + this.tol)) this.addGap(dt);
        if (this.shortRun >= MINING.shortRuns) this.clear(t);
      } else if (stopped || t > deadline + MINING.abandonMs) {
        // After a stop or an abandoned stall the miner may be in a new ship or on new boosts: start again.
        this.clear(t);
      } else {
        // A stall that ended by itself: back to `active`, and a late. The gap is a pause, not a cycle.
        this.lateRun++;
        if (this.lateRun >= MINING.lateRuns) this.clear(t);
      }
    }
    this.last = t;
    if (this.stopT !== null && t > this.stopT) this.stopT = null;
    if (this.breakT !== null && t > this.breakT) this.breakT = null;
  }

  private start(t: number): void {
    this.last = t;
    this.learnSince = t;
  }

  /** Forget the cycle; the volley at `t` is the first of the next one. */
  private clear(t: number): void {
    this.gaps = [];
    this.lateRun = 0;
    this.shortRun = 0;
    this.learnSince = t;
  }

  private addGap(dt: number): void {
    this.gaps.push(dt);
    if (this.gaps.length > MINING.gaps) this.gaps.shift();
  }

  /** `P`, or null while there are fewer gaps than `learnVolleys - 1`. */
  private period(): number | null {
    return this.gaps.length >= MINING.learnVolleys - 1 ? p90(this.gaps) : null;
  }

  private deadline(p: number, lagMs: number): number {
    return this.last! + p + Math.max(this.tol * p, MINING.minGraceMs) + MINING.pauseGraceMs + this.extraMs + Math.max(MINING.lagGraceMinMs, 2 * lagMs);
  }

  private assess(logNow: number, lagMs: number): { state: MiningState; since: number; timed: boolean; episode: number | null } {
    const last = this.last;
    if (last === null) return { state: 'unknown', since: logNow, timed: false, episode: null };
    if (this.breakT !== null && this.breakT >= last) return { state: 'abandoned', since: this.breakT, timed: false, episode: null };
    if (this.stopT !== null && this.stopT >= last) {
      if (logNow - this.stopT >= MINING.abandonMs) return { state: 'abandoned', since: this.stopT + MINING.abandonMs, timed: false, episode: null };
      return { state: 'stopped', since: this.stopT, timed: false, episode: this.stopT };
    }
    const p = this.period();
    if (p === null) {
      // Learning never alarms; a long silence ends it quietly.
      if (logNow - last >= MINING.abandonMs) return { state: 'abandoned', since: last + MINING.abandonMs, timed: false, episode: null };
      return { state: 'learning', since: this.learnSince ?? last, timed: false, episode: null };
    }
    const nextDue = last + p;
    const deadline = this.deadline(p, lagMs);
    if (logNow > deadline) {
      if (logNow >= deadline + MINING.abandonMs) return { state: 'abandoned', since: deadline + MINING.abandonMs, timed: false, episode: null };
      return { state: 'stalled', since: deadline, timed: true, episode: last };
    }
    if (logNow > nextDue + this.tol * p) return { state: 'late', since: nextDue + this.tol * p, timed: true, episode: null };
    return { state: 'active', since: last, timed: true, episode: null };
  }
}

function extraOf(ms: number | undefined): number {
  return ms !== undefined && Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function tolOf(pct: number): number {
  return Number.isFinite(pct) && pct > 0 ? pct / 100 : 0;
}
