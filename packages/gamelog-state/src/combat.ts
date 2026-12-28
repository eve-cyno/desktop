import type { GameEvent } from './types.js';

/** v1 values for the combat window (tune on real data). Times are log time in ms. */
export const COMBAT = {
  /** EWMA weight of the newest counted second: 2 / (5 + 1). */
  alpha: 2 / 6,
  /** `dpsIn >= tHot` must hold this long before the window turns `hot`. */
  hotHoldMs: 2000,
  /** `hot` is left only below `hysteresis x tHot`. */
  hysteresis: 0.7,
  /** A player's damage keeps the window `hot` (and `playerAttack` true) for this long. */
  playerHotMs: 10_000,
  /** `cooling` starts this long after the last hostile event. */
  coolAfterMs: 10_000,
  /** `idle` starts this long after `cooling` did. */
  idleAfterMs: 30_000,
  /** Window of `netLoss`, `attackers` and `logi`. */
  windowMs: 10_000,
  /** A second counts once `logNow` is this far past its end, so a late line of that second still lands in it. */
  graceMs: 1000,
  /** Flag lifetimes from the last line, renewed by each line. Jam lines are VERIFIED (real logs 2026-10-29); the 20 s jam TTL is a v1 value. */
  ttl: { scramble: 12_000, disruption: 12_000, jam: 20_000, neut: 10_000 },
} as const;

export type CombatState = 'idle' | 'engaged' | 'hot' | 'cooling';

export interface CombatSnapshot {
  state: CombatState;
  /** Log time the state began (exact for engaged, cooling and idle; the counted second or the player hit for hot). */
  since: number;
  /** HP/s, EWMA over counted seconds. */
  dpsIn: number;
  dpsOut: number;
  /** HP/s of remote reps. Capacitor transfers are not reps. Hull reps are included but their phrase is UNVERIFIED. */
  repIn: number;
  repOut: number;
  /** Worst 3 s mean of (damage in - reps in) over the last 10 s, never below 0. */
  netLoss: number;
  /** Distinct hostile sources (`entityRef ?? entity`) in the last 10 s. */
  attackers: number;
  /** A player's damage landed within `playerHotMs`. */
  playerAttack: boolean;
  /** Distinct sources of non-capacitor reps in the last 10 s. */
  logi: number;
  /** Until when the character counts as tackled (the later of the active scramble and disruption), else null. */
  tackledUntil: number | null;
  /** First line of the unbroken run of scramble and disruption lines that `tackledUntil` ends, else null. */
  tackledSince: number | null;
  /** The scramble while one is active, else the disruption. */
  tackle: 'scramble' | 'disruption' | null;
  /** Jam lines are VERIFIED; the 20 s lifetime is a v1 value. */
  jammedSince: number | null;
  jammedUntil: number | null;
  neutUntil: number | null;
  /** Log time of the latest damage line seen while the state was `hot` (the base of the Under attack hold), else null. */
  lastDamageIn: number | null;
  /** Log time of the latest non-capacitor remote rep line received (the base of the Being repaired hold), else null. */
  lastRepIn: number | null;
}

/** Tackle and jam lifetimes in ms from the last line (`StateOptions.holdMs` feeds them). */
export interface CombatTtl { tackled: number; jammed: number }

interface Sec { dmgIn: number; dmgOut: number; repIn: number; repOut: number }
interface Src { t: number; id: string | number }

const KEEP_S = 30;   // seconds of buckets kept
const MAX_CATCHUP_S = 120;   // a longer silence is not walked second by second

/**
 * The combat state of one character. Feed it every `combat` and `ewar` event of that character, in any order within a second,
 * and ask `at(logNow)` for the snapshot (`logNow` from `LagTracker.logNow`). Calls to `at` must not go back in time.
 *
 * Damage and reps are summed into per-second buckets. A second counts once `logNow >= end + graceMs`; the EWMAs run over counted
 * seconds, an empty second being 0. The first counted second with data seeds them, so a fight does not start from a cold 0.
 */
export class CombatWindow {
  private tHot: number;
  private secs = new Map<number, Sec>();
  private next: number | null = null;   // the next second to count
  private seeded = false;
  private ew = { dpsIn: 0, dpsOut: 0, repIn: 0, repOut: 0 };
  private holdSince: number | null = null;
  private tickHot = false;
  private hotAt: number | null = null;

  private lastHostile: number | null = null;
  private runStart: number | null = null;
  private lastPlayer: number | null = null;
  private attackSrc: Src[] = [];
  private logiSrc: Src[] = [];

  private scrUntil: number | null = null;
  private disUntil: number | null = null;
  private tackSince: number | null = null;
  private jamUntil: number | null = null;
  private jamSince: number | null = null;
  private neutUntil: number | null = null;
  private lastScr: number | null = null;
  private lastDis: number | null = null;
  private lastJam: number | null = null;
  // A flag whose end had passed at the last `at()`: a changed lifetime must not bring it back (only a new line renews it).
  private scrDead = false;
  private disDead = false;
  private jamDead = false;
  private ttlTackled: number = COMBAT.ttl.scramble;
  private ttlJam: number = COMBAT.ttl.jam;
  private lastDmg: number | null = null;
  private hotDmg: number | null = null;
  private lastRep: number | null = null;

  private state: CombatState = 'idle';
  private since: number | null = null;

  constructor(o: { tHot: number; ttl?: Partial<CombatTtl> }) {
    this.tHot = o.tHot;
    if (o.ttl) this.setTtl(o.ttl);
  }

  /**
   * Changes the tackle and jam lifetimes. They apply to a flag still running: its end is the last line plus the new lifetime
   * (a start already stamped stays). A flag that had already ended at the last `at()` stays ended, whatever the new lifetime.
   */
  setTtl(t: Partial<CombatTtl>): void {
    if (t.tackled !== undefined) this.ttlTackled = t.tackled;
    if (t.jammed !== undefined) this.ttlJam = t.jammed;
    if (!this.scrDead) this.scrUntil = this.lastScr === null ? null : this.lastScr + this.ttlTackled;
    if (!this.disDead) this.disUntil = this.lastDis === null ? null : this.lastDis + this.ttlTackled;
    if (!this.jamDead) this.jamUntil = this.lastJam === null ? null : this.lastJam + this.ttlJam;
  }

  /** Applies to the seconds counted from now on. */
  setTHot(v: number): void { this.tHot = v; }

  feed(e: GameEvent): void {
    switch (e.kind) {
      case 'DamageIn':
        this.add(e.t, 'dmgIn', e.amount);
        this.hostile(e);
        if (this.lastDmg === null || e.t > this.lastDmg) this.lastDmg = e.t;
        if (e.entityIsPlayer && (this.lastPlayer === null || e.t > this.lastPlayer)) this.lastPlayer = e.t;
        break;
      case 'DamageOut': this.add(e.t, 'dmgOut', e.amount); break;
      case 'MissIn': case 'NosIn': this.hostile(e); break;
      case 'NeutIn':
        this.hostile(e);
        this.neutUntil = later(this.neutUntil, e.t + COMBAT.ttl.neut);
        break;
      case 'RepIn':
        if (e.resource === 'capacitor') break;
        this.add(e.t, 'repIn', e.amount);
        if (this.lastRep === null || e.t > this.lastRep) this.lastRep = e.t;
        this.source(this.logiSrc, e);
        break;
      case 'RepOut':
        if (e.resource !== 'capacitor') this.add(e.t, 'repOut', e.amount);
        break;
      case 'Ewar':
        if (e.direction !== 'in') break;
        this.hostile(e);
        if (e.ewar === 'scramble' || e.ewar === 'disruption') {
          const until = Math.max(this.scrUntil ?? -Infinity, this.disUntil ?? -Infinity);   // the run so far, before this line renews it
          if (e.t >= until) this.tackSince = e.t;
          else if (this.tackSince !== null && e.t < this.tackSince) this.tackSince = e.t;
        }
        if (e.ewar === 'scramble') { this.lastScr = later(this.lastScr, e.t); this.scrUntil = this.lastScr + this.ttlTackled; this.scrDead = false; }
        else if (e.ewar === 'disruption') { this.lastDis = later(this.lastDis, e.t); this.disUntil = this.lastDis + this.ttlTackled; this.disDead = false; }
        else if (e.ewar === 'jam') {
          if (this.jamUntil === null || e.t >= this.jamUntil) this.jamSince = e.t;
          else if (this.jamSince !== null && e.t < this.jamSince) this.jamSince = e.t;   // an earlier line of the same run arrived late
          this.lastJam = later(this.lastJam, e.t);
          this.jamUntil = this.lastJam + this.ttlJam;
          this.jamDead = false;
        }
        break;
      default: break;
    }
  }

  at(logNow: number): CombatSnapshot {
    this.advance(logNow);
    const recentPlayer = this.playerRecent(logNow);
    const st = this.stateAt(logNow, recentPlayer);
    if (st !== this.state || this.since === null) {
      const prev = this.state;
      this.state = st;
      this.since = Math.min(logNow, this.sinceOf(st, prev, logNow, recentPlayer));
    }
    if (st === 'hot' && this.lastDmg !== null) this.hotDmg = this.lastDmg;
    // An ended flag stays ended (only a new line renews it), even if logNow steps back when the lag minimum drops out of its window.
    const scrOn = active(this.scrUntil, logNow), disOn = active(this.disUntil, logNow), jamOn = active(this.jamUntil, logNow);
    this.scrDead ||= this.scrUntil !== null && !scrOn;
    this.disDead ||= this.disUntil !== null && !disOn;
    this.jamDead ||= this.jamUntil !== null && !jamOn;
    const scr = scrOn && !this.scrDead, dis = disOn && !this.disDead, jam = jamOn && !this.jamDead;
    return {
      state: st,
      since: this.since!,
      dpsIn: this.ew.dpsIn, dpsOut: this.ew.dpsOut, repIn: this.ew.repIn, repOut: this.ew.repOut,
      netLoss: this.netLoss(logNow),
      attackers: distinct(this.attackSrc, logNow),
      playerAttack: recentPlayer,
      logi: distinct(this.logiSrc, logNow),
      tackledUntil: scr || dis ? Math.max(scr ? this.scrUntil! : -Infinity, dis ? this.disUntil! : -Infinity) : null,
      tackledSince: scr || dis ? this.tackSince : null,
      tackle: scr ? 'scramble' : dis ? 'disruption' : null,
      jammedSince: jam ? this.jamSince : null,
      jammedUntil: jam ? this.jamUntil : null,
      neutUntil: active(this.neutUntil, logNow) ? this.neutUntil : null,
      lastDamageIn: this.hotDmg,
      lastRepIn: this.lastRep,
    };
  }

  private add(t: number, f: keyof Sec, amount: number | undefined): void {
    const s = Math.floor(t / 1000);
    if (this.next === null) this.next = s;
    if (s < this.next - KEEP_S) return;   // older than anything kept
    let b = this.secs.get(s);
    if (!b) { b = { dmgIn: 0, dmgOut: 0, repIn: 0, repOut: 0 }; this.secs.set(s, b); }
    b[f] += amount ?? 0;
  }

  /** A hostile event: engages, starts the cooling clock and counts an attacker. */
  private hostile(e: GameEvent): void {
    if (this.lastHostile === null || e.t - this.lastHostile >= COMBAT.coolAfterMs) this.runStart = e.t;
    if (this.lastHostile === null || e.t > this.lastHostile) this.lastHostile = e.t;
    this.source(this.attackSrc, e);
  }

  private source(list: Src[], e: GameEvent): void {
    const id = e.entityRef ?? e.entity;
    if (id === undefined) return;
    list.push({ t: e.t, id });
    if (list.length > 4096) list.splice(0, list.length - 2048);   // at() prunes by time; this only bounds a feed that is never read
  }

  private playerRecent(x: number): boolean { return this.lastPlayer !== null && x - this.lastPlayer < COMBAT.playerHotMs; }

  private stateAt(logNow: number, recentPlayer: boolean): CombatState {
    if (this.lastHostile === null) return 'idle';
    const d = logNow - this.lastHostile;
    if (d >= COMBAT.coolAfterMs + COMBAT.idleAfterMs) return 'idle';
    if (d >= COMBAT.coolAfterMs) return 'cooling';
    return this.tickHot || recentPlayer ? 'hot' : 'engaged';
  }

  private sinceOf(st: CombatState, prev: CombatState, logNow: number, recentPlayer: boolean): number {
    const last = this.lastHostile;
    switch (st) {
      case 'idle': return last === null ? logNow : last + COMBAT.coolAfterMs + COMBAT.idleAfterMs;
      case 'cooling': return last! + COMBAT.coolAfterMs;
      case 'engaged': return prev === 'hot' || this.runStart === null ? logNow : this.runStart;
      case 'hot': {
        const c: number[] = [];
        if (this.tickHot && this.hotAt !== null) c.push(this.hotAt);
        if (recentPlayer && this.lastPlayer !== null) c.push(this.lastPlayer);
        return c.length ? Math.min(...c) : logNow;
      }
    }
  }

  /** Counts every second that has become old enough. */
  private advance(logNow: number): void {
    if (this.next === null) return;
    const last = this.lastCounted(logNow);
    if (last - this.next > MAX_CATCHUP_S) {
      this.ew = { dpsIn: 0, dpsOut: 0, repIn: 0, repOut: 0 };
      this.seeded = false; this.holdSince = null; this.tickHot = false; this.hotAt = null;
      this.next = last - MAX_CATCHUP_S + 1;
    }
    for (; this.next <= last; this.next++) this.count(this.next);
    for (const k of this.secs.keys()) if (k < last - KEEP_S + 1) this.secs.delete(k);
    for (const l of [this.attackSrc, this.logiSrc]) {
      const cut = logNow - KEEP_S * 1000;
      let i = 0;
      while (i < l.length && l[i]!.t < cut) i++;   // lists are nearly time-ordered; drop the stale head in place
      if (i > 0) l.splice(0, i);
    }
  }

  private lastCounted(logNow: number): number { return Math.floor((logNow - COMBAT.graceMs) / 1000) - 1; }

  /** One counted second `s`: update the EWMAs, then the hot machine at the time the second became countable. */
  private count(s: number): void {
    const b = this.secs.get(s);
    const empty = !b || (b.dmgIn === 0 && b.dmgOut === 0 && b.repIn === 0 && b.repOut === 0);
    const a = COMBAT.alpha;
    // An unseeded empty second leaves the averages at 0 but still runs the hot machine below (it must clear a latched hot).
    if (!this.seeded) {
      if (!empty) {
        this.seeded = true;
        this.ew = { dpsIn: b!.dmgIn, dpsOut: b!.dmgOut, repIn: b!.repIn, repOut: b!.repOut };
      }
    } else {
      const e = this.ew;
      e.dpsIn += a * ((b?.dmgIn ?? 0) - e.dpsIn);
      e.dpsOut += a * ((b?.dmgOut ?? 0) - e.dpsOut);
      e.repIn += a * ((b?.repIn ?? 0) - e.repIn);
      e.repOut += a * ((b?.repOut ?? 0) - e.repOut);
    }
    const c = (s + 1) * 1000 + COMBAT.graceMs;
    const dps = this.ew.dpsIn;
    if (dps >= this.tHot) {
      if (this.holdSince === null) this.holdSince = c;
      if (!this.tickHot && c - this.holdSince >= COMBAT.hotHoldMs && this.sustained(s)) { this.tickHot = true; this.hotAt = c; }
    } else {
      this.holdSince = null;
    }
    if (this.playerRecent(c)) {
      if (!this.tickHot) { this.tickHot = true; this.hotAt = c; }
    } else if (this.tickHot && dps < COMBAT.hysteresis * this.tHot) {
      this.tickHot = false; this.hotAt = null;
    }
    // A fight that has died away: the next one seeds the averages afresh.
    if (empty && this.ew.dpsIn < 0.5 && this.ew.dpsOut < 0.5 && this.ew.repIn < 0.5 && this.ew.repOut < 0.5) {
      this.ew = { dpsIn: 0, dpsOut: 0, repIn: 0, repOut: 0 };
      this.seeded = false;
    }
  }

  /**
   * The raw damage of the last 3 counted seconds up to `s` backs the averaged `dpsIn`: their mean is at least tHot and at least 2 of them
   * had damage. The first counted second seeds the average at its full damage, so without this check a single volley (or a rare one)
   * would hold the average above tHot for the 2 s hold while it decays.
   */
  private sustained(s: number): boolean {
    let sum = 0, hit = 0;
    for (let k = s - 2; k <= s; k++) { const d = this.secs.get(k)?.dmgIn ?? 0; sum += d; if (d > 0) hit++; }
    return hit >= 2 && sum / 3 >= this.tHot;
  }

  /** The highest mean over 3 consecutive counted seconds of (damage in - reps in) within the last 10 s; not below 0. */
  private netLoss(logNow: number): number {
    if (this.next === null) return 0;
    const last = this.lastCounted(logNow);
    const win = Math.round(COMBAT.windowMs / 1000);
    const net = (s: number): number => { const b = this.secs.get(s); return b ? b.dmgIn - b.repIn : 0; };
    let worst = 0;
    for (let s = last - win + 1; s + 2 <= last; s++) worst = Math.max(worst, (net(s) + net(s + 1) + net(s + 2)) / 3);
    return worst;
  }
}

const later = (cur: number | null, v: number): number => (cur === null || v > cur ? v : cur);
const active = (until: number | null, logNow: number): boolean => until !== null && logNow < until;
function distinct(list: Src[], logNow: number): number {
  const cut = logNow - COMBAT.windowMs;
  const ids = new Set<string | number>();
  for (const s of list) if (s.t > cut) ids.add(s.id);
  return ids.size;
}
