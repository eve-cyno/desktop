import type { GameEvent, Level } from './types.js';
import { LagTracker } from './time.js';
import { CombatWindow, COMBAT } from './combat.js';
import { MiningTracker } from './mining.js';

export type ChipId =
  'tackled' | 'attack' | 'jammed' | 'miningStopped' | 'miningStalled' | 'repaired' | 'miningActive' | 'quiet' | 'unsupported';

/** Chips from most to least urgent. A view lists its chips in this order. */
export const CHIP_ORDER: readonly ChipId[] =
  ['tackled', 'attack', 'jammed', 'miningStopped', 'miningStalled', 'repaired', 'miningActive', 'quiet', 'unsupported'];

/** The statuses with a hold: how long the chip stays after its trigger last held. */
export type HoldId = 'tackled' | 'attack' | 'jammed' | 'miningStopped' | 'miningStalled' | 'repaired';
export const HOLD_IDS: readonly HoldId[] = ['tackled', 'attack', 'jammed', 'miningStopped', 'miningStalled', 'repaired'];

export const CHIP_LEVEL: Readonly<Record<ChipId, Level>> = {
  tackled: 'alert', attack: 'alert',
  jammed: 'attention', miningStopped: 'attention', miningStalled: 'attention',
  repaired: 'info', quiet: 'info', unsupported: 'info',
  miningActive: 'ok',
};

/**
 * Whether the log phrases a chip depends on have been seen in a real log. An unverified chip is off unless `StateOptions.unverified`
 * (decided 2026-10-29). In v1 every chip is verified: jam lines, shield and armor reps and the mining, tackle and combat lines
 * were seen in the real logs of 2026-10-29. Not verified, and rare, are the hull-rep phrases: they still count into `repIn` (a missed
 * hull rep only understates it, and a wrong one needs a phrase that matched nothing real); Dock, MissOut and the `by` neut form are
 * unverified too, but no chip depends on them. The seam is `CharacterState`'s second constructor parameter.
 */
export const VERIFIED: Readonly<Record<ChipId, boolean>> = {
  tackled: true, attack: true, jammed: true, miningStopped: true, miningStalled: true,
  repaired: true, miningActive: true, quiet: true, unsupported: true,
};

/**
 * One chip. All times are log time (ms), not this PC's clock: they do not depend on the clock skew. `until` is when a timed chip
 * lapses if nothing renews it.
 */
export interface Chip {
  id: ChipId;
  level: Level;
  since: number;
  until?: number;
  /** `attack` only: HP/s incoming. */
  dpsIn?: number;
  /** `attack` (only when reps arrive) and `repaired`: HP/s of remote reps incoming. */
  repIn?: number;
  /** Mining chips: the learned cycle. */
  expectedMs?: number;
  /** Mining chips: log time of the latest volley. */
  lastVolley?: number;
  /** `miningStopped` only. */
  reason?: 'HoldFull' | 'AsteroidDepleted' | 'TargetLost';
  /** `tackled` only. */
  tackle?: 'scramble' | 'disruption';
}

/**
 * What a thumbnail shows. `chips` follow `CHIP_ORDER`. `frame` is the border: `alert` with a tackled or attack chip, else `attention`
 * with combat `engaged` or a jammed, stopped or stalled chip, else `none`; it follows the chips that are shown, so a switched-off or
 * unverified chip raises no frame. `level` is the highest of the chip levels and the frame (order none, info, ok, attention, alert).
 * `late` is the mining tracker's `late` state: a tooltip hint only.
 */
export interface StatusView { level: Level; frame: 'none' | 'attention' | 'alert'; chips: Chip[]; late: boolean }

export interface StateOptions {
  /** HP/s of incoming damage that makes the combat window `hot`. */
  tHot: number;
  /** Mining stall tolerance, percent of the cycle. */
  tolerancePct: number;
  /** Extra wait in ms added to the mining stall deadline (the user's setting; 0 = none). */
  stallExtraWaitMs: number;
  /**
   * Hold per status in ms (log time). Without options the engine keeps its v1 behaviour: tackled 12 s from the last scramble or
   * disruptor line, jammed 20 s, attack and repaired 0 (they end with the state), mining stopped and stalled 10 min.
   * tackled and jammed: lifetime from the last line (applies to a flag already running). attack: how long Under attack stays after the
   * last damage line seen while the window was hot. repaired: how long after the last remote rep line. mining: how long the chip stays
   * after it was raised.
   */
  holdMs: Readonly<Record<HoldId, number>>;
  /** Which chips are on. */
  chips: Readonly<Record<ChipId, boolean>>;
  /** Show the chips that `VERIFIED` marks false. */
  unverified: boolean;
}

const ALL_ON: Readonly<Record<ChipId, boolean>> = Object.freeze(
  Object.fromEntries(CHIP_ORDER.map((id) => [id, true])) as Record<ChipId, boolean>,
);
export const HOLD_DEFAULT_MS: Readonly<Record<HoldId, number>> = Object.freeze({
  tackled: 12_000, attack: 0, jammed: 20_000, miningStopped: 600_000, miningStalled: 600_000, repaired: 0,
});
export const DEFAULT_OPTIONS: StateOptions = Object.freeze({ tHot: 50, tolerancePct: 25, stallExtraWaitMs: 0, holdMs: HOLD_DEFAULT_MS, chips: ALL_ON, unverified: false });

/** No line for this long, while the window exists, shows `quiet`. */
export const QUIET_MS = 600_000;
/** `unsupported` shows at `minLines` event lines or more with a parsed share below `maxShare`. */
export const UNSUPPORTED = { minLines: 20, maxShare: 0.5 } as const;
/** A jam shows as a chip once it has lasted this long (log time). */
const JAM_SHOW_MS = 2000;

/** What the host knows about the character's log (the `gamelog.characters()` row), on this PC's clock. */
export interface LogMeta { present: boolean; lastLineAt: number | null; parsedShare: number; eventLines: number }

export interface Transition { chip: ChipId; at: number }

const LEVEL_RANK: Readonly<Record<Level, number>> = { none: 0, info: 1, ok: 2, attention: 3, alert: 4 };
const worse = (a: Level, b: Level): Level => (LEVEL_RANK[b] > LEVEL_RANK[a] ? b : a);
const EDGE_LEVELS: ReadonlySet<Level> = new Set<Level>(['alert', 'attention']);

/**
 * The status of one character: the combat, mining and lag trackers behind one view and a list of alert transitions.
 *
 * Feed it every `combat`, `ewar`, `mining` and `notice` event of that character. Call `view(nowMs)` (`nowMs` on this PC's clock) to
 * draw, and `take(nowMs)` for the transitions. The engine must call `view` or `take` at least once a second: the mining tracker needs
 * a call that often to judge a volley on time and to stamp when a state began.
 *
 * `lagMs()`, `toPc` and `toLog` convert between log time (every chip time) and this PC's clock, for countdowns.
 *
 * Historical mode: an event with `replay: true` builds the state but never raises a transition, and does not feed the lag estimate
 * (its `rx` is when the replay started). The next `take` after replay events adopts the chips of that moment as already seen. A live
 * event after replay events does the same first, so the first live edge after a replay is still reported. Rising edges are not
 * reported for a chip that was already up when a replay ended. Until the first live event the clock offset is unknown, so `view` and
 * `take` ignore `nowMs` and answer as of the newest replayed event (a pure replay consumer passes log time and gets that moment).
 * Trade-off: replay events that arrive after live ones, within one `take` interval, adopt the chips raised by those live events as
 * already seen; a live edge interleaved with a late replay batch can be lost. The engine replays before it goes live, so this is rare.
 *
 * `frame` is a drawing hint (the border). It is not an alert source: notifications come from `take()` only.
 */
export class CharacterState {
  private opt: StateOptions;
  private readonly verified: Readonly<Record<ChipId, boolean>>;
  private readonly lag = new LagTracker();
  private readonly combat: CombatWindow;
  private readonly mining: MiningTracker;
  private m: LogMeta = { present: false, lastLineAt: null, parsedShare: 1, eventLines: 0 };
  private lastNow = -Infinity;
  private replayT = -Infinity;   // the newest replayed log time
  private observed = false;   // a live event has fed the lag estimate
  private lagFloor = Infinity;   // the lowest lag estimate seen: the clock offset plus the least write delay
  // Chips whose hold had run out at the last view: a raised hold must not bring them back. Mining: the episode start it ran out for;
  // repaired: the last rep line it ran out for.
  private spent: { miningStopped: number | null; miningStalled: number | null; repaired: number | null } = { miningStopped: null, miningStalled: null, repaired: null };
  private heldAttack: { since: number } | null = null;   // the spell of the Under attack chip, kept for its hold
  private seen = new Map<ChipId, number>();   // start of the current spell of a chip that has no event of its own
  private edge = new Set<ChipId>();   // alert and attention chips at the last take
  private settle = false;   // replay events came in since the last take

  /** `verified` is a test seam: it replaces `VERIFIED`. */
  constructor(o?: Partial<StateOptions>, verified: Readonly<Record<ChipId, boolean>> = VERIFIED) {
    this.opt = merge(DEFAULT_OPTIONS, o);
    this.verified = verified;
    this.combat = new CombatWindow({ tHot: this.opt.tHot, ttl: { tackled: this.opt.holdMs.tackled, jammed: this.opt.holdMs.jammed } });
    this.mining = new MiningTracker({ tolerancePct: this.opt.tolerancePct, extraWaitMs: this.opt.stallExtraWaitMs });
  }

  setOptions(o: Partial<StateOptions>): void {
    this.opt = merge(this.opt, o);
    this.combat.setTHot(this.opt.tHot);
    this.combat.setTtl({ tackled: this.opt.holdMs.tackled, jammed: this.opt.holdMs.jammed });
    this.mining.setTolerance(this.opt.tolerancePct);
    this.mining.setExtraWait(this.opt.stallExtraWaitMs);
  }

  /** `e.replay === true`: state only, never a transition. */
  feed(e: GameEvent): void {
    if (e.replay) {
      this.settle = true;
      if (e.t > this.replayT) this.replayT = e.t;
    } else {
      // The lag first: the adopted view must be read in log time, whatever the offset of this PC's clock.
      this.lag.observe(e.t, e.rx);
      this.observed = true;
      if (this.settle) this.adopt(Math.max(this.lastNow, e.rx));
    }
    this.combat.feed(e);
    this.mining.feed(e);
  }

  /** A `lastLineAt` of 0 or less (a log with a header and no line yet) is no timestamp: it reads as null. */
  meta(m: LogMeta): void { this.m = m.lastLineAt !== null && !(m.lastLineAt > 0) ? { ...m, lastLineAt: null } : m; }

  /** The current offset (ms) of this PC's clock from log time: `LagTracker`'s lag, 0 before the first live event. */
  lagMs(): number { return this.observed ? this.lag.lag() : 0; }
  /** A log time (a chip's `since`, `until`, `lastVolley`) on this PC's clock, for countdowns. */
  toPc(logMs: number): number { return logMs + this.lagMs(); }
  /** A time on this PC's clock in log time. */
  toLog(pcMs: number): number { return pcMs - this.lagMs(); }

  view(nowMs: number): StatusView {
    if (nowMs > this.lastNow) this.lastNow = nowMs;
    const lag = this.lag.lag();
    // Before the first live line the offset of this PC's clock is unknown, so `nowMs` cannot be turned into log time. With replayed
    // events the view is as of the newest of them (reading the trackers at a PC time ahead of log time would age out the live lines
    // that follow); with none, `nowMs` is taken as log time.
    const logNow = this.observed || this.replayT === -Infinity ? nowMs - lag : this.replayT;
    const cs = this.combat.at(logNow);
    // The mining deadline allows for the delay of the lines (`2 x lag`). The lag estimate also holds the offset between the clocks, which
    // is no delay (this PC's clock may be minutes off EVE's), so the tracker gets only what the lag exceeds the lowest estimate seen.
    if (this.observed && lag < this.lagFloor) this.lagFloor = lag;
    const ms = this.mining.at(logNow, this.observed ? Math.max(0, lag - this.lagFloor) : 0);
    const m = this.m;

    const found: Partial<Record<ChipId, Chip>> = {};
    const add = (id: ChipId, since: number, extra?: Partial<Chip>): void => {
      if (!this.opt.chips[id] || (!this.verified[id] && !this.opt.unverified)) return;
      found[id] = { id, level: CHIP_LEVEL[id], since, ...extra };
    };

    if (cs.tackle !== null) add('tackled', cs.tackledSince ?? logNow, { until: cs.tackledUntil!, tackle: cs.tackle });
    const hold = this.opt.holdMs;
    let attackSince: number | null = null;
    if (cs.state === 'hot') { this.heldAttack ??= { since: cs.since }; attackSince = this.heldAttack.since; }   // a second hot spell inside the hold keeps the start
    else if (this.heldAttack !== null) {
      if (hold.attack > 0 && cs.lastDamageIn !== null && logNow < cs.lastDamageIn + hold.attack) attackSince = this.heldAttack.since;
      else this.heldAttack = null;
    }
    if (attackSince !== null) add('attack', attackSince, cs.repIn > 0 ? { dpsIn: cs.dpsIn, repIn: cs.repIn } : { dpsIn: cs.dpsIn });
    if (cs.jammedSince !== null && logNow - cs.jammedSince >= JAM_SHOW_MS) add('jammed', cs.jammedSince, { until: cs.jammedUntil! });
    for (const id of ['miningStopped', 'miningStalled'] as const) {
      if (ms.state !== (id === 'miningStopped' ? 'stopped' : 'stalled')) { this.spent[id] = null; continue; }
      if (this.spent[id] === ms.since) continue;
      if (logNow >= ms.since + hold[id]) { this.spent[id] = ms.since; continue; }
      add(id, ms.since, id === 'miningStopped' ? { reason: ms.reason!, ...volley(ms.lastVolley) } : { ...cycle(ms.periodMs), ...volley(ms.lastVolley) });
    }
    // Reps without an attack chip: logi work, or an attack chip that is switched off. Hull-rep phrases are unverified and rare (see VERIFIED).
    const holdRep = hold.repaired > 0 && cs.lastRepIn !== null && this.spent.repaired !== cs.lastRepIn && logNow < cs.lastRepIn + hold.repaired;
    if (cs.lastRepIn !== null && logNow >= Math.floor(cs.lastRepIn / 1000) * 1000 + 1000 + COMBAT.graceMs && cs.repIn <= 0 && !holdRep) this.spent.repaired = cs.lastRepIn;
    const repaired = (cs.repIn > 0 || holdRep) && found.attack === undefined;
    if (this.spell('repaired', repaired, logNow)) add('repaired', this.seen.get('repaired')!, { repIn: cs.repIn });
    if (ms.state === 'learning' || ms.state === 'active' || ms.state === 'late') {
      add('miningActive', ms.since, { ...cycle(ms.periodMs), ...volley(ms.lastVolley) });
    }
    if (m.present && m.lastLineAt !== null && nowMs - m.lastLineAt >= QUIET_MS) add('quiet', m.lastLineAt + QUIET_MS - lag);
    const unsupported = m.eventLines >= UNSUPPORTED.minLines && m.parsedShare < UNSUPPORTED.maxShare;
    if (this.spell('unsupported', unsupported, logNow)) add('unsupported', this.seen.get('unsupported')!);

    const chips: Chip[] = [];
    for (const id of CHIP_ORDER) if (found[id]) chips.push(found[id]!);
    const frame: StatusView['frame'] =
      found.tackled || found.attack ? 'alert'
      : cs.state === 'engaged' || found.jammed || found.miningStopped || found.miningStalled ? 'attention'
      : 'none';
    let level: Level = frame;
    for (const c of chips) level = worse(level, c.level);
    return { level, frame, chips, late: ms.state === 'late' };
  }

  /** The rising edges of alert and attention chips since the last `take`. */
  take(nowMs: number): Transition[] {
    const v = this.view(nowMs);
    const now = edgeChips(v);
    const out: Transition[] = [];
    if (!this.settle) {
      for (const c of v.chips) if (EDGE_LEVELS.has(c.level) && !this.edge.has(c.id)) out.push({ chip: c.id, at: c.since });
    }
    this.edge = now;
    this.settle = false;
    return out;
  }

  /** Takes the chips of `nowMs` as already seen. */
  private adopt(nowMs: number): void {
    this.edge = edgeChips(this.view(nowMs));
    this.settle = false;
  }

  /** The start (log time) of the current spell of a state read at view time; a spell ends when `on` turns false. */
  private spell(id: ChipId, on: boolean, logNow: number): boolean {
    if (!on) { this.seen.delete(id); return false; }
    if (!this.seen.has(id)) this.seen.set(id, logNow);
    return true;
  }
}

/** Most urgent first: the rank of the top chip in `CHIP_ORDER` (no chip ranks last) and since when it holds. Lower sorts first; the oldest wins a tie. */
export function urgency(v: StatusView): [rank: number, since: number] {
  const top = v.chips[0];
  return top ? [CHIP_ORDER.indexOf(top.id), top.since] : [CHIP_ORDER.length, 0];
}

function edgeChips(v: StatusView): Set<ChipId> {
  return new Set(v.chips.filter((c) => EDGE_LEVELS.has(c.level)).map((c) => c.id));
}
const cycle = (p: number | null): { expectedMs?: number } => (p === null ? {} : { expectedMs: p });
const volley = (t: number | null): { lastVolley?: number } => (t === null ? {} : { lastVolley: t });
function merge(base: StateOptions, o?: Partial<StateOptions>): StateOptions {
  return { ...base, ...o, holdMs: { ...base.holdMs, ...o?.holdMs }, chips: { ...base.chips, ...o?.chips } };
}
