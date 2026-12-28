// Replay order (read from the code, 2026-10-31; no live run). Not merged by `t`: the game-log service replays folder by folder, inside a
// folder file by file, i.e. one Listener at a time, each file in line order. Its sink is one FIFO, so a folder's cut, its live events
// and the replay chunks keep their order, and the host queues replay events in arrival order.
// So events of different characters are NOT interleaved by `t` in a replay: this reducer assumes no order across keys. Within one
// key a clock step back is possible, so it assumes no strict order there either (a yield older than the latest is units only).
// Live events during a replay are held in `pending`: a folder's held events are dropped when its cut arrives, as the replay has
// them, and the rest are released after the replay queue, so live follows history.
// Whether a live event can predate a replayed one: not checked.
// Pure module: no DOM, no host calls, types only. Times are ms since epoch.

export type LedgerEvent = {
  key: string;
  t: number;
  kind: 'MiningYield' | 'MiningResidue' | 'MiningStop';
  amount?: number;
  ore?: string;
  crit?: boolean;
  stop?: 'HoldFull' | 'AsteroidDepleted' | 'TargetLost';
  characterId?: number;
};

export interface OreTally { units: number; critUnits: number; critHits: number }

export interface CharacterLedger {
  key: string;
  characterId?: number;
  ores: Map<string, OreTally>;
  /** All residue units: `sum(residueByOre) + residueUnattributed`. Never part of `unitsOf`. */
  residueUnits: number;
  /**
   * Residue units per ore. A residue log line names no ore, so each is booked to the ore of the key's latest applied MiningYield
   * (plain or crit, in apply order: a replay is per key in line order, so this is the line before it, even after a clock step back).
   */
  residueByOre: Map<string, number>;
  /** Residue units seen before any yield of the key (no ore to book them to). */
  residueUnattributed: number;
  /** Ore of the latest applied MiningYield of this key. */
  lastOre?: string;
  /** The latest plain yield (the max, so a clock step back does not move it). */
  lastYieldT: number | null;
  /** Mining intervals `[start, end]`, in order. While `open`, the last one is the current interval and its end is provisional. */
  intervals: Array<[number, number]>;
  state: 'mining' | 'stopped' | 'idle';
  stopReason?: string;
  /** Stored gaps between group starts (at most PERIOD_WINDOW): the period's evidence. */
  gaps: number[];
  /** Start (first yield) of the latest cycle group. */
  lastGroupStart: number | null;
  /** Latest yield of the latest group: a yield within STAGGER_MS of it joins the group. */
  groupLastYieldT: number | null;
  /** The last interval is still open: no stop line or bridge break has closed it. */
  open: boolean;
}

export interface Session {
  baselineT: number | null;
  firstYieldT: number | null;
  lastEventT: number | null;
  characters: Map<string, CharacterLedger>;
  /**
   * The session clock's evidence: the union of `[t, t + CLOCK_FREEZE_MS]` over every event time `t`, as sorted, disjoint spans
   * (touching ones merged). One span per stretch without a silence over 15 min, so it stays short however many events come.
   */
  clockSpans: Array<[number, number]>;
}

// Starting values: all constants below are starting values, to be tuned on real logs.
/**
 * Yields of one character with gaps of at most this (chained) form one cycle group: hand-started modules 2 to 3 s apart.
 * Tuned down from an initial 10_000 on a 2026-10 recorded log: its ~12.5 s cycle with modules staggered 2-11 s chains at 10 s into one
 * group per run (11.97 h against a reference tracker's 17.27). It must stay below a real cycle divided by its module count.
 */
export const STAGGER_MS = 3_000;
/** The period assumed until two group-start gaps are stored (a strip miner cycle). */
export const P0_MS = 180_000;
/** A new group extends the interval when its gap to the previous group start is at most `max(BRIDGE_FACTOR x P, BRIDGE_FLOOR_MS)`. */
export const BRIDGE_FLOOR_MS = 90_000;
export const BRIDGE_FACTOR = 2.5;
/** An interval ends `TAIL_FACTOR x P` after its last group start, unless a stop line ends it sooner. */
export const TAIL_FACTOR = 1.25;
/** Group-start gaps kept for the period. */
export const PERIOD_WINDOW = 12;
/** A longer group-start gap is a pause, not a cycle: it is not stored. */
export const MAX_GAP_MS = 600_000;
/** The session clock freezes this long after an event when no other event follows; the next event resumes it. */
export const CLOCK_FREEZE_MS = 900_000;
/** A rate shows only when its clock is at least this. The caller's rule: the clocks here are returned as they are. */
export const MIN_RATE_MS = 60_000;
/** TargetLost ends mining only if the character yielded within this many ms (it also fires in combat). */
export const TARGET_LOST_WINDOW_MS = 10_000;

export function createSession(): Session {
  return { baselineT: null, firstYieldT: null, lastEventT: null, characters: new Map(), clockSpans: [] };
}

/** Clear session: forget the view. Events up to and including `latestT` (the latest event seen) stay out from now on, also on replay. */
export function newSession(s: Session, latestT: number): void {
  // One ms past it: an event of the latest second belongs to the old session (t has 1 s resolution; applyEvent drops t < baselineT).
  s.baselineT = latestT + 1;
  s.characters.clear();
  s.firstYieldT = null;
  s.lastEventT = null;
  s.clockSpans = [];
}

function ledgerOf(s: Session, e: LedgerEvent): CharacterLedger {
  let c = s.characters.get(e.key);
  if (!c) {
    c = {
      key: e.key, ores: new Map(), residueUnits: 0, residueByOre: new Map(), residueUnattributed: 0, lastYieldT: null, intervals: [], state: 'idle',
      gaps: [], lastGroupStart: null, groupLastYieldT: null, open: false,
    };
    s.characters.set(e.key, c);
  }
  if (e.characterId !== undefined) c.characterId = e.characterId;
  return c;
}

function validAmount(a: number | undefined): a is number {
  return typeof a === 'number' && Number.isFinite(a) && a > 0;
}

export function applyEvent(s: Session, e: LedgerEvent): void {
  if (s.baselineT !== null && e.t < s.baselineT) return;
  if (e.kind === 'MiningStop') {
    const known = s.characters.get(e.key);
    // A stop line without a yield of the key (Clear session mid-cycle, a ratter's lock failure) makes no row, no state and no clock.
    if (known === undefined || known.lastYieldT === null) return;
    // A TargetLost without a recent yield is a lock failure (combat), not a mining event.
    if (e.stop === 'TargetLost' && !(e.t >= known.lastYieldT && e.t - known.lastYieldT <= TARGET_LOST_WINDOW_MS)) return;
    const c = ledgerOf(s, e);
    touch(s, e.t);
    if (e.stop === undefined) return;
    if (c.lastYieldT !== null && e.t < c.lastYieldT) return; // a stale stop line (clock step back): the miner yielded after it
    c.state = 'stopped';
    c.stopReason = e.stop;
    if (c.open) {
      const cur = c.intervals[c.intervals.length - 1]!;
      cur[1] = Math.max(cur[0], Math.min(e.t, cur[1]));
      c.open = false;
    }
    return;
  }
  if (!validAmount(e.amount)) return;
  if (e.kind === 'MiningResidue') {
    const r = ledgerOf(s, e);
    touch(s, e.t);
    r.residueUnits += e.amount;
    if (r.lastOre === undefined) r.residueUnattributed += e.amount;
    else r.residueByOre.set(r.lastOre, (r.residueByOre.get(r.lastOre) ?? 0) + e.amount);
    return;
  }
  const ore = e.ore;
  if (ore === undefined) return; // before ledgerOf and touch: an ore-less yield makes no row and moves no clock
  const c = ledgerOf(s, e);
  touch(s, e.t);
  c.lastOre = ore;
  let o = c.ores.get(ore);
  if (!o) { o = { units: 0, critUnits: 0, critHits: 0 }; c.ores.set(ore, o); }
  if (e.crit) {
    o.critUnits += e.amount;
    o.critHits += 1;
    return;
  }
  o.units += e.amount;
  if (s.firstYieldT === null || e.t < s.firstYieldT) s.firstYieldT = e.t;
  const prev = c.lastYieldT;
  c.lastYieldT = Math.max(prev ?? e.t, e.t);
  if (prev !== null && e.t < prev) return; // a clock step back: units only; state and intervals only move forward
  c.state = 'mining';
  c.stopReason = undefined;
  cycle(c, e.t);
}

function touch(s: Session, t: number): void {
  if (s.lastEventT === null || t > s.lastEventT) s.lastEventT = t;
  addSpan(s.clockSpans, t, t + CLOCK_FREEZE_MS);
}

/** Inserts `[a, b]` into sorted, disjoint spans and merges what it overlaps or touches. Any insertion order gives the same list. */
function addSpan(spans: Array<[number, number]>, a: number, b: number): void {
  // The first span that ends at or after `a` (spans are disjoint and sorted, so their ends are sorted too).
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid]![1] < a) lo = mid + 1;
    else hi = mid;
  }
  let i = lo;
  let start = a;
  let end = b;
  while (i < spans.length && spans[i]![0] <= b) {
    start = Math.min(start, spans[i]![0]);
    end = Math.max(end, spans[i]![1]);
    i++;
  }
  spans.splice(lo, i - lo, [start, end]);
}

/** Cycle groups and intervals for a plain yield at `t`, no older than the character's latest yield. */
function cycle(c: CharacterLedger, t: number): void {
  if (c.open && c.groupLastYieldT !== null && t - c.groupLastYieldT <= STAGGER_MS) {
    c.groupLastYieldT = t; // same group: a module of the same volley
    return;
  }
  const prevStart = c.lastGroupStart;
  c.lastGroupStart = t;
  c.groupLastYieldT = t;
  if (c.open && prevStart !== null) {
    // No stop since the previous group start, so the gap is a cycle candidate. Judge it with the period before it is stored.
    const gap = t - prevStart;
    const split = gap > bridgeMs(c);
    if (gap <= MAX_GAP_MS) {
      c.gaps.push(gap);
      if (c.gaps.length > PERIOD_WINDOW) c.gaps.shift();
    }
    // A split leaves the old interval at its end, prevStart + tail; the unmatched stretch is not counted.
    if (split) c.intervals.push([t, t]);
  } else {
    c.intervals.push([t, t]); // the first yield, or the first after a stop line
    c.open = true;
  }
  c.intervals[c.intervals.length - 1]![1] = t + tailMs(c);
}

/** The 90th percentile by nearest rank (the largest regular gap of a dozen wins); 0 for no values. Does not sort `xs` in place. */
export function p90(xs: readonly number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.ceil(0.9 * s.length) - 1]!;
}

/** The cycle `P`: p90 of the stored group-start gaps; null until 2 are stored. */
export function periodMs(c: CharacterLedger): number | null {
  return c.gaps.length >= 2 ? p90(c.gaps) : null;
}

function tailMs(c: CharacterLedger): number {
  return TAIL_FACTOR * (periodMs(c) ?? P0_MS);
}

function bridgeMs(c: CharacterLedger): number {
  return Math.max(BRIDGE_FACTOR * (periodMs(c) ?? P0_MS), BRIDGE_FLOOR_MS);
}

/**
 * Is the character still mining at `nowMs`? A miner who stops without a stop line (lasers off, docked, client closed) prints nothing, so the
 * state alone says "mining" for ever. The simplest rule that agrees with the clock: mining while the open interval is still running, i.e. until
 * its end, last group start + 1.25 x P (the tail); the mining clock stops growing at the same moment. The bridge used for gap counting, max(2.5 x P, 90 s), is
 * not used here: it only decides, on the next yield, whether a gap counts; between the tail and the bridge the clock is frozen, so the word must say so.
 */
export function isMiningAt(c: CharacterLedger, nowMs: number): boolean {
  return c.state === 'mining' && c.open && c.intervals.length > 0 && nowMs < c.intervals[c.intervals.length - 1]![1];
}

/** The intervals as they count at `nowMs`: the open one up to `min(now, lastGroupStart + tail)`; empty ones dropped. */
function countedIntervals(c: CharacterLedger, nowMs: number, out: Array<[number, number]>): void {
  const n = c.intervals.length;
  for (let i = 0; i < n; i++) {
    const [a, b] = c.intervals[i]!;
    const end = c.open && i === n - 1 ? Math.min(b, nowMs) : b;
    if (end > a) out.push([a, end]);
  }
}

/** Length of the union of the intervals (sorts `xs`). */
function unionMs(xs: Array<[number, number]>): number {
  xs.sort((p, q) => p[0] - q[0]);
  let total = 0;
  let cur: [number, number] | null = null;
  for (const [a, b] of xs) {
    if (cur === null || a > cur[1]) {
      if (cur !== null) total += cur[1] - cur[0];
      cur = [a, b];
    } else if (b > cur[1]) {
      cur[1] = b;
    }
  }
  if (cur !== null) total += cur[1] - cur[0];
  return total;
}

/** One character's mining time at `nowMs`: the length of its own intervals. */
export function characterMiningMs(c: CharacterLedger, nowMs: number): number {
  const xs: Array<[number, number]> = [];
  countedIntervals(c, nowMs, xs);
  return unionMs(xs);
}

/** The session's mining time at `nowMs`: the length of the union over characters, so two at once count once. */
export function miningTimeMs(s: Session, nowMs: number): number {
  const xs: Array<[number, number]> = [];
  for (const c of s.characters.values()) countedIntervals(c, nowMs, xs);
  return unionMs(xs);
}

/**
 * The session clock: the length of the union of `[t, t + CLOCK_FREEZE_MS]` over every event time, from the first yield, clamped
 * at `nowMs`. Silence beyond 15 min is never counted; the next event resumes the clock from that event. 0 with no yield. Read-only.
 */
export function sessionClockMs(s: Session, nowMs: number): number {
  const from = s.firstYieldT;
  if (from === null) return 0;
  let total = 0;
  for (const [a, b] of s.clockSpans) {
    const lo = Math.max(a, from);
    const hi = Math.min(b, nowMs);
    if (hi > lo) total += hi - lo;
  }
  return total;
}

/** Plain + crit units of one ore, or of all ores; residue excluded. */
export function unitsOf(c: CharacterLedger, ore?: string): number {
  if (ore !== undefined) {
    const o = c.ores.get(ore);
    return o ? o.units + o.critUnits : 0;
  }
  let n = 0;
  for (const o of c.ores.values()) n += o.units + o.critUnits;
  return n;
}
