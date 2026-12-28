// The status engine of the main page: one CharacterState per client window, fed by the host's game events, turned into one `status` bus message per
// thumbnail and into notifications for the transitions that matter. It is the only subscriber (one `subscribe` from the main page, no replay); the
// overlay pages never talk to the host about game events.
//
// Time. A `Chip`'s `since`, `until` and `lastVolley` are LOG time. `toBusChip` converts them with `CharacterState.toPc`, one place, and only the fields
// that are present (a naive spread turns a missing field into NaN or undefined and the bus guard refuses the whole message). The bus carries PC time.
// The stalled clock and the stalled notification count from `toPc(lastVolley)` (the chip's `since` is the stall deadline, so counting from it reads 0:00).
//
// Cadence. A state is viewed at least once a second (the mining tracker needs `at()` that often): a 1 Hz tick over all states, separate from the
// 250 ms post throttle. A key posts at most once per 250 ms and only when its `BusStatus` JSON changed. `characters()` every 5 s gives each state its LogMeta.
//
// Notifications come from `take()` only (`frame` is a drawing hint, not an alert source), plus the rising edge of the `repaired` chip, which is info level
// and so never in `take()`. Never for the client that is the active window, a muted key, a key without a window, or when the master or chip switch is off.
// A local bucket (3, then 1 per 10 s) stays under the host's cap. Fleet rule: if 3 or more keys make a rising edge to `miningStalled`
// in a chain with gaps of at most 10 s, none of them is notified (a deliberate fleet stop looks the same); a stalled notification therefore waits 10 s
// for company. Text: the character's own name (names()) and numbers; another party's name never reaches a text (events' `entity` is not read).
import type { GamelogCharacter, GamelogNamespace, GameEvent, GameEventBatch, GameEventFamily, NotificationsNamespace } from '@eve-cyno/plugin-api';
import type { BusStatus, ToOverlay } from '../bus.js';
import { isCharKey } from '../logic/ids.js';
import { notifyText } from '../logic/statustext.js';
import type { StatusSettings } from '../logic/statussettings.js';
import type { CharKey } from '../logic/types.js';
import { CHIP_LEVEL, CharacterState, HOLD_IDS, urgency } from '../vendor/gamelog-state/index.js';
import type { Chip, ChipId, HoldId, LogMeta, StateOptions, StatusView } from '../vendor/gamelog-state/index.js';
import { askAgain } from './retry.js';
import { realTimers, type Timers } from './visibility.js';

export const STATUS_POST_MS = 250;
export const META_POLL_MS = 5000;
export const FAMILIES: readonly GameEventFamily[] = ['combat', 'ewar', 'mining', 'notice'];
const TICK_MS = 1000;
/** The local bucket: a burst of 3, one more every 10 s (the host's own cap, so its `rate_limited` stays rare). */
const BUCKET = { burst: 3, refillMs: 10_000 } as const;
/** Fleet rule: this many keys stalling in a chain with gaps of at most this long are a deliberate stop. */
const FLEET = { keys: 3, gapMs: 10_000 } as const;
const RATE_MAX = 1e7, EXPECTED_MAX = 3_600_000;

const EMPTY: BusStatus = { level: 'none', frame: 'none', chip: null, more: [], late: false };
const EMPTY_JSON = JSON.stringify(EMPTY);

const clampRate = (n: number): number => Math.min(Math.max(Math.round(n), 0), RATE_MAX);

/**
 * A chip for the bus: log times turned into PC times with `toPc`, and only the fields the chip has. Rates are rounded (fewer posts) and held in the
 * guard's range; the learned cycle is held in its range.
 */
export function toBusChip(c: Chip, toPc: (logMs: number) => number): Chip {
  const o: Chip = { id: c.id, level: c.level, since: toPc(c.since) };
  if (c.until !== undefined) o.until = toPc(c.until);
  if (c.lastVolley !== undefined) o.lastVolley = toPc(c.lastVolley);
  if (c.dpsIn !== undefined) o.dpsIn = clampRate(c.dpsIn);
  if (c.repIn !== undefined) o.repIn = clampRate(c.repIn);
  if (c.expectedMs !== undefined) o.expectedMs = Math.min(Math.max(c.expectedMs, 0), EXPECTED_MAX);
  if (c.reason !== undefined) o.reason = c.reason;
  if (c.tackle !== undefined) o.tackle = c.tackle;
  return o;
}

/** The top chip (converted) and the ids of the rest, in the order of the view. */
export function toBusStatus(v: StatusView, toPc: (logMs: number) => number, frame = true, forThumb = false): BusStatus {
  // A thumbnail never shows "Log not readable" (it says nothing the user can act on; reported 2026-11-29). `view()` (the Characters table) keeps it with its explanation.
  const chips = forThumb ? v.chips.filter((c) => c.id !== 'unsupported') : v.chips;
  const top = chips[0];
  return { level: top === undefined ? 'none' : v.level, frame: frame ? v.frame : 'none', chip: top === undefined ? null : toBusChip(top, toPc), more: chips.slice(1, 9).map((c) => c.id), late: v.late };
}

export interface StatusDeps {
  post(m: ToOverlay): void;
  /** The characters that have an overlay (a client window) now. */
  overlayKeys(): CharKey[];
  /** The character of the foreground window, or null. */
  activeKey(): CharKey | null;
  settings(): StatusSettings;
  names(): Record<CharKey, string>;
  timers?: Timers<unknown>;
  now?: () => number;
}

interface Entry {
  key: CharKey;
  st: CharacterState;
  json: string;           // the last status posted
  postedAt: number;
  addedAt: number;        // PC time the entry was created: the floor of 'last line' for a log that has no line yet
  wait: unknown | null;   // the timer of a post that is held back by the throttle
  repaired: boolean;      // the repaired chip was up at the last step
}

const stateOptions = (s: StatusSettings): Partial<StateOptions> => ({ tHot: s.tHot, tolerancePct: s.tolerancePct, stallExtraWaitMs: s.stallExtraWaitS * 1000, holdMs: Object.fromEntries(HOLD_IDS.map((id) => [id, s.holdS[id] * 1000])) as Record<HoldId, number>, chips: { ...s.chips }, unverified: s.unverified });
const severityOf = (id: ChipId): 'alert' | 'attention' | 'normal' => (CHIP_LEVEL[id] === 'alert' ? 'alert' : CHIP_LEVEL[id] === 'attention' ? 'attention' : 'normal');

export class StatusEngine {
  private readonly timers: Timers<unknown>;
  private readonly now: () => number;
  private on = false;
  private wanted = false;   // start() was called and stop() was not: the master switch (settings().show) decides whether the engine runs
  private registered = false;
  private gen = 0;   // bumped by every start() and stop(): a start() or poll() that finds it changed is out of date
  private entries = new Map<CharKey, Entry>();
  private rows = new Map<string, GamelogCharacter>();
  private tickT: unknown | null = null;
  private pollT: unknown | null = null;
  private credit: number = BUCKET.burst * BUCKET.refillMs;   // ms of notification budget; one notification costs refillMs
  private creditAt = 0;
  private held = new Set<CharKey>();   // keys that made a rising edge to miningStalled, waiting for company
  private holdT: unknown | null = null;

  constructor(private eve: { gamelog: GamelogNamespace; notifications?: NotificationsNamespace }, private d: StatusDeps) {
    this.timers = d.timers ?? (realTimers as unknown as Timers<unknown>);
    this.now = d.now ?? Date.now;
  }

  /** Subscribes once (the four families, no replay) and starts the tick and the poll. A host refusal leaves the engine off; this never rejects. */
  async start(): Promise<void> {
    this.wanted = true;
    const g = this.eve.gamelog;
    if (!this.registered) { this.registered = true; g.onEvents((b) => { this.onBatch(b); }); }   // batches are ignored while the engine is off
    if (this.on || !this.d.settings().show) return;   // Show statuses off: nothing is subscribed or ticking until the switch comes on
    this.on = true;
    const mine = ++this.gen;
    try {
      await askAgain(() => g.subscribe({ families: [...FAMILIES], replay: 'none' }), { sleep: (ms) => new Promise<void>((r) => { this.timers.set(r, ms); }), alive: () => this.on && this.gen === mine });
    } catch { if (this.gen === mine) this.on = false; return; }
    if (!this.on || this.gen !== mine) return;   // stopped (and maybe started again) while the host was answering
    this.creditAt = this.now();
    this.sync();
    this.armTick();
    void this.poll(mine);
  }

  stop(): void {
    this.wanted = false;
    this.halt();
  }

  /** Show statuses went off: every status already posted is cleared, then the state, the tick and the poll are dropped. The host keeps the subscription
   *  (the API has no unsubscribe); the batches are ignored, and turning the switch on subscribes again with no replay. */
  private halt(): void {
    for (const e of this.entries.values()) if (e.json !== EMPTY_JSON) this.d.post({ t: 'status', overlayKey: e.key, view: EMPTY });
    this.on = false;
    this.gen++;
    if (this.tickT !== null) this.timers.clear(this.tickT);
    if (this.pollT !== null) this.timers.clear(this.pollT);
    if (this.holdT !== null) this.timers.clear(this.holdT);
    this.tickT = this.pollT = this.holdT = null;
    for (const e of this.entries.values()) if (e.wait !== null) this.timers.clear(e.wait);
    this.entries.clear();
    this.held.clear();
  }

  /** The status of a key as the overlay should show it now; null when the engine has no state for it. */
  view(key: CharKey): BusStatus | null {
    const e = this.entries.get(key);
    if (e === undefined) return null;
    return toBusStatus(e.st.view(this.now()), (t) => e.st.toPc(t), this.d.settings().frame);
  }

  /** The key to bring forward: among the overlay keys, the best-ranked top chip whose level is alert or attention; the oldest wins a tie. A client whose top chip
   *  is repaired, mining, quiet or log-not-readable is never urgent; null when no client has an alert or attention chip. */
  urgent(): CharKey | null {
    const now = this.now();
    const present = new Set(this.d.overlayKeys());
    let best: { key: CharKey; rank: number; since: number } | null = null;
    for (const e of this.entries.values()) {
      if (!present.has(e.key)) continue;
      const v = e.st.view(now);
      const top = v.chips[0];
      if (top === undefined || (CHIP_LEVEL[top.id] !== 'alert' && CHIP_LEVEL[top.id] !== 'attention')) continue;
      const [rank, since] = urgency(v);
      if (best === null || rank < best.rank || (rank === best.rank && since < best.since)) best = { key: e.key, rank, since };
    }
    return best === null ? null : best.key;
  }

  /** The settings changed (chips, T_hot, tolerance, switches, mute): the states take their options and every key is looked at now. No new subscribe. */
  settingsChanged(): void {
    if (!this.wanted) return;
    if (!this.d.settings().show) { if (this.on) this.halt(); return; }
    if (!this.on) { void this.start(); return; }   // the switch came on (or a host refusal is tried again)
    const opt = stateOptions(this.d.settings());
    for (const e of this.entries.values()) e.st.setOptions(opt);
    this.run(() => { const now = this.now(); this.sync(); for (const e of [...this.entries.values()]) this.step(e, now); });
  }

  // ---- states -------------------------------------------------------------------------------------------------------------------------
  /** One state per overlay key: states are made for the keys that have a window and dropped (with a cleared status) for the keys that lost it. */
  private sync(): void {
    const want = new Set(this.d.overlayKeys().filter(isCharKey));
    for (const k of want) if (!this.entries.has(k)) this.add(k);
    for (const e of [...this.entries.values()]) if (!want.has(e.key)) this.drop(e);
  }
  private add(key: CharKey): void {
    const st = new CharacterState(stateOptions(this.d.settings()));
    const addedAt = this.now();
    st.meta(this.metaOf(key, addedAt));
    this.entries.set(key, { key, st, json: EMPTY_JSON, postedAt: -Infinity, addedAt, wait: null, repaired: false });
  }
  private drop(e: Entry): void {
    if (e.wait !== null) this.timers.clear(e.wait);
    this.entries.delete(e.key);
    this.held.delete(e.key);
    if (e.json !== EMPTY_JSON) this.d.post({ t: 'status', overlayKey: e.key, view: EMPTY });
  }
  /** A row with `lastLineAt` 0 or less is a log with a header and no line yet (cynod/host create the row at once): quiet counts from `addedAt`. */
  private metaOf(key: CharKey, addedAt: number): LogMeta {
    const r = this.rows.get(key);
    const last = r === undefined ? null : r.lastLineAt > 0 ? r.lastLineAt : addedAt;
    return { present: true, lastLineAt: last, parsedShare: r?.parsedShare ?? 1, eventLines: r?.eventLines ?? 0 };
  }

  // ---- inputs -------------------------------------------------------------------------------------------------------------------------
  private onBatch(b: GameEventBatch): void {
    if (!this.on) return;
    this.run(() => {
      const now = this.now();
      this.sync();
      const touched = new Set<Entry>();
      for (const ev of b.events as readonly GameEvent[]) {
        const e = typeof ev?.key === 'string' ? this.entries.get(ev.key) : undefined;
        if (e === undefined) continue;   // a character without a window (or an unknown key): its events are not ours to show
        e.st.feed(ev);
        touched.add(e);
      }
      for (const e of touched) this.step(e, now);
    });
  }

  private armTick(): void {
    this.tickT = this.timers.set(() => {
      this.tickT = null;
      if (!this.on) return;
      this.armTick();
      this.run(() => { const now = this.now(); this.sync(); for (const e of [...this.entries.values()]) this.step(e, now); });
    }, TICK_MS);
  }

  private async poll(mine: number): Promise<void> {
    try {
      const rows = await this.eve.gamelog.characters();
      if (!this.on || this.gen !== mine) return;
      this.rows = new Map();
      for (const r of rows) {
        if (typeof r?.key !== 'string' || !Number.isFinite(r.lastLineAt) || !Number.isFinite(r.parsedShare) || !Number.isFinite(r.eventLines)) continue;
        this.rows.set(r.key, r);
      }
      for (const e of this.entries.values()) e.st.meta(this.metaOf(e.key, e.addedAt));
    } catch { /* rate_limited or any other error: the next poll asks again */ } finally {
      if (this.on && this.gen === mine) this.pollT = this.timers.set(() => { this.pollT = null; void this.poll(mine); }, META_POLL_MS);
    }
  }

  /** A failure in one step must not stop the loop. */
  private run(f: () => void): void {
    try { f(); } catch { /* the next tick looks again */ }
  }

  // ---- one look at one state ----------------------------------------------------------------------------------------------------------
  private step(e: Entry, now: number): void {
    const transitions = e.st.take(now);
    const v = e.st.view(now);
    for (const t of transitions) {
      const chip = v.chips.find((c) => c.id === t.chip);
      if (chip === undefined) continue;
      if (chip.id === 'miningStalled') this.holdStalled(e.key);
      else this.notify(e, chip, now);
    }
    // `repaired` is an info chip: take() never reports it, so its rising edge is read from consecutive views
    const rep = v.chips.find((c) => c.id === 'repaired');
    if (rep !== undefined && !e.repaired) this.notify(e, rep, now);
    e.repaired = rep !== undefined;
    this.post(e, toBusStatus(v, (t) => e.st.toPc(t), this.d.settings().frame, true), now);
  }

  // ---- status posts -------------------------------------------------------------------------------------------------------------------
  private post(e: Entry, bus: BusStatus, now: number): void {
    const json = JSON.stringify(bus);
    if (json === e.json) return;
    const age = now - e.postedAt;
    if (age >= STATUS_POST_MS) { this.emit(e, bus, json, now); return; }
    if (e.wait !== null) return;   // the held-back post will read the view again when its time comes
    e.wait = this.timers.set(() => {
      e.wait = null;
      if (!this.on || this.entries.get(e.key) !== e) return;
      this.run(() => {
        const n = this.now();
        const b = toBusStatus(e.st.view(n), (t) => e.st.toPc(t), this.d.settings().frame, true);
        const j = JSON.stringify(b);
        if (j !== e.json) this.emit(e, b, j, n);
      });
    }, STATUS_POST_MS - age);
  }
  private emit(e: Entry, bus: BusStatus, json: string, now: number): void {
    e.json = json;
    e.postedAt = now;
    this.d.post({ t: 'status', overlayKey: e.key, view: bus });
  }

  // ---- notifications ------------------------------------------------------------------------------------------------------------------
  /** A rising edge to miningStalled waits 10 s after the last such edge: three keys in one chain are a fleet stop and send nothing. */
  private holdStalled(key: CharKey): void {
    const s = this.d.settings();
    if (!s.notify.on || !s.notify.per.miningStalled) return;
    this.held.add(key);
    if (this.holdT !== null) this.timers.clear(this.holdT);
    this.holdT = this.timers.set(() => {
      this.holdT = null;
      if (!this.on) return;
      const keys = [...this.held];
      this.held.clear();
      if (keys.length >= FLEET.keys) return;
      this.run(() => {
        const n = this.now();
        for (const k of keys) {
          const e = this.entries.get(k);
          const chip = e?.st.view(n).chips.find((c) => c.id === 'miningStalled');
          if (e !== undefined && chip !== undefined) this.notify(e, chip, n);   // a miner that resumed meanwhile is no longer stalled: nothing to say
        }
      });
    }, FLEET.gapMs);
  }

  /** `chip` is in log time. The gates are read now (at send time). */
  private notify(e: Entry, chip: Chip, now: number): void {
    const n = this.eve.notifications;
    const s = this.d.settings();
    if (n === undefined || !s.notify.on || s.notify.per[chip.id] !== true || s.muted.includes(e.key)) return;
    if (e.key === this.d.activeKey() || !this.d.overlayKeys().includes(e.key)) return;
    const name = this.d.names()[e.key];
    const text = typeof name === 'string' ? notifyText(name, toBusChip(chip, (t) => e.st.toPc(t)), now) : null;
    if (text === null || !this.spend(now)) return;
    // rate_limited and any other error end here, and no name is logged
    try { n.show({ title: text.title, body: text.body, severity: severityOf(chip.id) }).catch(() => undefined); } catch { /* the same */ }
  }

  /** One notification from the budget: 3 at once, then one back every 10 s. */
  private spend(now: number): boolean {
    const cap = BUCKET.burst * BUCKET.refillMs;
    this.credit = Math.min(cap, this.credit + Math.max(0, now - this.creditAt));
    this.creditAt = now;
    if (this.credit < BUCKET.refillMs) return false;
    this.credit -= BUCKET.refillMs;
    return true;
  }
}
