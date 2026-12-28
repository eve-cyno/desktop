// When a report deserves the user's attention. Pure, no timers: the page feeds it changes and moves and shows what it answers. Strings carry a system, a ship type, a count and the user's own
// reference, never a pilot from a report.
import type { Universe } from '../data/universe.js';
import { within } from './distance.js';
import type { Reference } from './location.js';
import { countOf, type StateChange, type SystemEntry } from './state.js';

export interface AlarmConfig { loudJumps: number; quietJumps: number; sound: boolean }
export type AlarmSeverity = 'alert' | 'attention';
export interface Alarm { system: number; severity: AlarmSeverity; title: string; body: string; sound: boolean; held: number }

interface Fired { at: number; severity: AlarmSeverity; before?: Fired; refused?: boolean }
interface Near { ref: Reference; jumps: number }
interface Pending { alarm: Alarm; near: Near; record: Fired; carried: number }

const RETRY_MS = 10_000;   // the host takes one notification every 10 s
const WALKS_MAX = 64;      // a long trip does not keep a walk for every system on it

const jumpsText = (n: number): string => `${n} ${n === 1 ? 'jump' : 'jumps'}`;

const worse = (a: Pending, b: Pending): boolean => (a.alarm.severity === b.alarm.severity ? a.near.jumps < b.near.jumps : a.alarm.severity === 'alert');

export class AlarmEngine {
  private config: AlarmConfig = { loudJumps: 2, quietJumps: 5, sound: true };
  private refs: Reference[] = [];
  private maps = new Map<number, Map<number, number>>();   // one breadth-first walk per reference system
  private fired = new Map<number, Fired>();                // per system: the limit
  private checked = new Map<number, number>();             // per system: the jumps at the last check; absent: out of range
  private pending: Pending[] = [];                         // shown, waiting for `sent`, oldest first
  private held = 0;
  private best: Pending | null = null;                     // the worst alarm the host refused: it is shown when the host lets it
  private refusedAt = -Infinity;

  constructor(private o: { u: Universe; now: () => number; limitMs: number }) {}

  setConfig(c: AlarmConfig): void {
    this.config = { ...c, quietJumps: Math.max(c.quietJumps, c.loudJumps) };   // a loud threshold above the quiet one: both are that value
    this.maps.clear();
  }

  setReferences(r: Reference[]): void {
    this.refs = [...r];
    // A reference that left, or moved away, no longer holds a system's last check: coming back counts as closer. A closer check is left to onMoved.
    for (const [system, jumps] of this.checked) {
      const near = this.nearest(system, this.refs);
      if (near === null) this.checked.delete(system);
      else if (near.jumps > jumps) this.checked.set(system, near.jumps);
    }
  }

  /** A report on one system. Only one that opens it or makes it grow can alarm. */
  onChange(c: StateChange): Alarm | null {
    if ((c.type !== 'opened' && c.type !== 'grew') || !this.alarms(c.entry)) return null;
    const near = this.nearest(c.entry.system, this.refs);
    this.remember(c.entry.system, near);
    return near === null ? null : this.fire(c.entry, near);
  }

  /** References moved or logged in: every open entry they brought into range, or closer than at the last check. `setReferences` first: it sees where everyone is now. */
  onMoved(moved: Reference[], open: SystemEntry[]): Alarm[] {
    const due: { e: SystemEntry; near: Near }[] = [];
    for (const e of open) {
      if (!this.alarms(e)) continue;
      const before = this.checked.get(e.system) ?? Infinity;
      const near = this.nearest(e.system, moved);
      this.remember(e.system, this.nearest(e.system, this.refs));
      if (near !== null && near.jumps < before) due.push({ e, near });
    }
    // The host takes 3 at once: the nearest go first.
    return due.sort((a, b) => a.near.jumps - b.near.jumps).flatMap(({ e, near }) => this.fire(e, near) ?? []);
  }

  /** The worst refused alarm once the host can take it, if its system is still open and in range. The page asks every second; a burst must not end in silence. */
  retry(open: SystemEntry[]): Alarm | null {
    const b = this.best;
    if (b === null || this.pending.length > 0 || this.o.now() - this.refusedAt < RETRY_MS) return null;
    this.best = null;
    const e = open.find(x => x.system === b.alarm.system);
    const near = e === undefined || !this.alarms(e) ? null : this.nearest(e.system, this.refs);
    if (e === undefined || near === null) return null;
    this.held = Math.max(0, this.held - 1);   // it says so itself now
    return this.fire(e, near);
  }

  /** What the host answered for the oldest alarm not answered yet. A refused alarm spends no limit, and the next one that goes out says how many were held back. */
  sent(ok: boolean): void {
    const p = this.pending.shift();
    if (p === undefined) return;
    const system = p.alarm.system;
    if (ok) {
      p.record.before = undefined;
      if (this.best?.alarm.system === system) this.best = null;
      return;
    }
    this.held += p.carried + 1;
    p.record.refused = true;
    this.refusedAt = this.o.now();
    if (this.best === null || worse(p, this.best)) this.best = p;
    if (this.fired.get(system) !== p.record) return;   // a later alarm on the system stands
    let b = p.record.before;
    while (b?.refused === true) b = b.before;
    if (b === undefined) this.fired.delete(system);
    else this.fired.set(system, b);
  }

  /** The nearest entry that could alarm, for the tile. Pure: it spends no limit. */
  closest(open: SystemEntry[]): { title: string; body: string; severity: AlarmSeverity } | null {
    let best: { e: SystemEntry; near: Near } | null = null;
    for (const e of open) {
      if (!this.alarms(e)) continue;
      const near = this.nearest(e.system, this.refs);
      if (near !== null && (best === null || near.jumps < best.near.jumps)) best = { e, near };
    }
    return best === null ? null : { title: this.title(best.e), body: this.body(best.near, 0), severity: this.severityOf(best.near.jumps) };
  }

  private alarms(e: SystemEntry): boolean { return !e.silent && !e.closed && e.reports > 0; }

  private remember(system: number, near: Near | null): void {
    if (near === null) this.checked.delete(system);
    else this.checked.set(system, near.jumps);
  }

  private walk(system: number): Map<number, number> {
    let m = this.maps.get(system);
    if (m === undefined) {
      if (this.maps.size >= WALKS_MAX) this.maps.clear();
      m = within(this.o.u, [system], this.config.quietJumps);
      this.maps.set(system, m);
    }
    return m;
  }

  /** The nearest of `refs` within the quiet range; on a tie the first, and characters come first. */
  private nearest(system: number, refs: Reference[]): Near | null {
    let best: Near | null = null;
    for (const ref of refs) {
      const jumps = this.walk(ref.system).get(system);
      if (jumps !== undefined && (best === null || jumps < best.jumps)) best = { ref, jumps };
    }
    return best;
  }

  /** One alarm per system per limit, shared by both cases; only a move from quiet to loud passes it. */
  private fire(e: SystemEntry, near: Near): Alarm | null {
    const severity = this.severityOf(near.jumps);
    const before = this.fired.get(e.system);
    const limited = before !== undefined && this.o.now() - before.at < this.o.limitMs;
    if (limited && !(before.severity === 'attention' && severity === 'alert')) return null;
    const record: Fired = { at: this.o.now(), severity, ...(before === undefined ? {} : { before }) };
    this.fired.set(e.system, record);
    const carried = this.held;
    this.held = 0;
    const alarm: Alarm = { system: e.system, severity, title: this.title(e), body: this.body(near, carried), sound: this.config.sound, held: carried };
    this.pending.push({ alarm, near, record, carried });
    return alarm;
  }

  private severityOf(jumps: number): AlarmSeverity { return jumps <= this.config.loudJumps ? 'alert' : 'attention'; }

  private title(e: SystemEntry): string {
    const ships = [...e.ships.values()];
    return `${ships.length === 1 ? ships[0].name : 'Hostile'} x${countOf(e)} in ${this.o.u.names[e.system]}`;
  }

  private body(near: Near, held: number): string {
    const from = near.ref.kind === 'home' ? `from home: ${near.ref.label}` : `from ${near.ref.label}`;
    return `${jumpsText(near.jumps)} ${from}${held > 0 ? ` +${held} more` : ''}`;
  }
}
