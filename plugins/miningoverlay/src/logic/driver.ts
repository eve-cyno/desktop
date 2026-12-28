// One driver per character key: the vendored mining and lag trackers, the hold estimate and the rate run, fed with the key's
// `mining` and `notice` events (MiningCompress only lowers the hold). Pure: no DOM, no host. It reads kind, t, rx, replay, amount, ore, crit, stop and notice only.
import type { GameEvent } from '../vendor/gamelog-state/types.js';
import { MINING, MiningTracker, type MiningSnapshot } from '../vendor/gamelog-state/mining.js';
import { LagTracker } from '../vendor/gamelog-state/time.js';
import { compressedVolume, hull, oreVolume } from '../tables/tables.js';
import { Hold, type HoldView } from './hold.js';
import { Run, type Volley } from './rate.js';

/**
 * This plugin's defaults: the gamelog-state tolerance, and an extra wait of 150 s (decided 2026-11-20;
 * Multi-client keeps 0). Real fleets retarget and unload silent for up to 161-169 s; with 0 the 2026-10 timings flip rows from Stalled
 * back to Mining 37 times in 17.3 mining hours, with 150 s never (test/flicker.test.ts). A real stall shows 150 s later.
 */
export const DRIVER_DEFAULTS: Readonly<{ tolerancePct: number; extraWaitS: number }> = Object.freeze({ tolerancePct: 25, extraWaitS: 150 });

export interface DriverOptions {
  tolerancePct?: number;
  extraWaitS?: number;
  /** The stored Reset hold time (log ms): hold events at or before it are ignored. */
  resetT?: number | null;
  /** The hull pick (a type id of the hull table); null or an unknown id: no hull. */
  hullTypeId?: number | null;
}

/** What a driver knows at one moment, in log time. */
export interface DriverView {
  logNow: number;
  snap: MiningSnapshot;
  /** The volleys of the current run (at most 12). */
  volleys: Volley[];
  hold: HoldView;
  /** The hull's general mining hold in m3, null with no hull. */
  capacity: number | null;
}

const KINDS: ReadonlySet<GameEvent['kind']> = new Set<GameEvent['kind']>(['MiningYield', 'MiningResidue', 'MiningCompress', 'MiningStop', 'Notice']);

export class Driver {
  readonly key: string;
  private readonly tracker: MiningTracker;
  private readonly lag = new LagTracker();
  private readonly hold: Hold;
  private readonly run = new Run();
  private capacity: number | null = null;
  private clock = -Infinity;      // log time of the latest tracker.at call; never goes back
  private replayT = -Infinity;    // the newest replayed log time
  private observed = false;       // a live event has fed the lag estimate
  private judged = false;         // a replayed full hold has been judged at the page clock (judgeReplay)
  private lagFloor = Infinity;    // the lowest lag estimate seen: the clock offset plus the least write delay
  private yielded = false;

  constructor(key: string, o: DriverOptions = {}) {
    this.key = key;
    this.tracker = new MiningTracker({
      tolerancePct: o.tolerancePct ?? DRIVER_DEFAULTS.tolerancePct,
      extraWaitMs: (o.extraWaitS ?? DRIVER_DEFAULTS.extraWaitS) * 1000,
    });
    this.hold = new Hold(o.resetT ?? null);
    this.setHull(o.hullTypeId ?? null);
  }

  /** True once the key has had a MiningYield (replay included): the key has a row. */
  get mined(): boolean { return this.yielded; }

  setTolerance(pct: number): void { this.tracker.setTolerance(pct); }
  setExtraWait(seconds: number): void { this.tracker.setExtraWait(seconds * 1000); }
  setHull(typeId: number | null): void { this.capacity = typeId === null ? null : hull(typeId)?.capacity ?? null; }

  /** The user's Reset hold: empties the hold at the driver's log "now" and returns that time (null before any event or tick). */
  resetHold(): number | null {
    if (!Number.isFinite(this.clock)) return null;
    this.hold.reset(this.clock);
    return this.clock;
  }

  /** The offset (ms) of this PC's clock from log time: the lag estimate, 0 before the first live event. */
  lagMs(): number { return this.observed ? this.lag.lag() : 0; }

  /** One batch of this key's events. Handled in log-time order; the tracker is stepped to each event that is later than its clock. */
  feed(events: readonly GameEvent[]): void {
    const mine = events.filter((e) => e.key === this.key && KINDS.has(e.kind)).sort((a, b) => a.t - b.t);
    for (const e of mine) this.one(e);
  }

  /** True once a live (not replayed) event of the key has fed the lag. */
  get live(): boolean { return this.observed; }

  /**
   * The state at `nowMs` (this PC's clock). Call it at least once a second while the row is drawn: the tracker needs that.
   * `pageLagMs` is null during the replay; after it, the main page passes the lowest lag of the keys with a live line (0 when none has
   * one), and a key with no live line of its own is read at `nowMs - pageLagMs`.
   */
  view(nowMs: number, pageLagMs: number | null = null): DriverView {
    // Copied from CharacterState.view (packages/gamelog-state/src/status.ts): before the first live line the offset of this PC's clock
    // is unknown, so during the replay "now" is the newest replayed line; with none, `nowMs` is taken as log time. cynod replays the
    // newest Gamelog of every character at any age, so once the replay is over that newest line is no "now": a week-old session would
    // read as Mining for ever, and a miner stalled before a page restart would never show Stalled. The page clock replaces it.
    const logNow = this.observed ? nowMs - this.lag.lag()
      : pageLagMs !== null ? nowMs - pageLagMs
        : this.replayT === -Infinity ? nowMs : this.replayT;
    const snap = this.step(Math.max(logNow, this.clock));
    if (!this.observed && pageLagMs !== null && !this.judged) this.judgeReplay();
    return { logNow: this.clock, snap, volleys: this.run.volleys(), hold: this.hold.view(), capacity: this.capacity };
  }

  /**
   * The first read at the page clock of a key with no live line. A full hold stays until an Undock, a Reset hold or the next cycle
   * for a character that mined in the last 10 minutes; a replayed one whose filling line is 10 minutes old or more
   * is no such character, so it is forgotten (the row shows No data, and mining again starts from empty). Judged once: after it the key
   * follows the live rule, so a fresh replayed full hold stays.
   */
  private judgeReplay(): void {
    this.judged = true;
    const h = this.hold.view();
    if (h.full && h.fullT !== null && this.clock - h.fullT >= MINING.abandonMs) this.hold.forget();
  }

  private one(e: GameEvent): void {
    // The lag first, from live events only (a replayed event's rx is when the replay started).
    if (e.replay) { if (e.t > this.replayT) this.replayT = e.t; }
    else { this.lag.observe(e.t, e.rx); this.observed = true; }
    // Step the tracker to the event, so `since` and the volley judgement stay exact inside a batch.
    if (e.t > this.clock) this.step(e.t);
    switch (e.kind) {
      case 'MiningYield': {
        this.yielded = true;
        const v = e.ore === undefined ? undefined : oreVolume(e.ore);
        const m3 = v === undefined ? null : (e.amount ?? 0) * v;
        this.hold.yield(e.t, m3);
        this.run.add(e.t, m3 ?? 0, e.crit === true);
        break;
      }
      case 'MiningCompress': {
        // One compressed unit per raw unit (SDE compressibleTypes); an ore without both volumes is skipped, the estimate stays as it was.
        const raw = e.ore === undefined ? undefined : oreVolume(e.ore);
        const packed = e.ore === undefined ? undefined : compressedVolume(e.ore);
        if (raw !== undefined && packed !== undefined) this.hold.compress(e.t, (e.amount ?? 0) * (raw - packed));
        break;
      }
      case 'MiningStop': {
        // The tracker's own filter (mining.ts): a stop line counts only for a character that mined in the last 10 minutes.
        const last = this.step(this.clock).lastVolley;
        if (e.stop !== undefined && last !== null && e.t >= last && e.t - last <= MINING.recentYieldMs) {
          this.run.clear();
          if (e.stop === 'HoldFull') this.hold.holdFull(e.t);
        }
        break;
      }
      case 'Notice':
        this.run.clear();
        if (e.notice === 'Undock') this.hold.undock(e.t);
        break;
      default: break;
    }
    this.tracker.feed(e);
  }

  /** `tracker.at` at log time `t` (not before the clock), with only the lag above the lowest seen (the copy of status.ts). */
  private step(t: number): MiningSnapshot {
    const lag = this.lag.lag();
    // The mining deadline allows for the delay of the lines (`2 x lag`). The lag estimate also holds the offset between the clocks, which
    // is no delay (this PC's clock may be minutes off EVE's), so the tracker gets only what the lag exceeds the lowest estimate seen.
    if (this.observed && lag < this.lagFloor) this.lagFloor = lag;
    if (t > this.clock) this.clock = t;
    const snap = this.tracker.at(this.clock, this.observed ? Math.max(0, lag - this.lagFloor) : 0);
    // The tracker forgot its cycle (a notice, a stop, a changed cycle): the run starts again with its learning start.
    if (snap.state === 'learning') this.run.keepFrom(snap.since);
    return snap;
  }
}
