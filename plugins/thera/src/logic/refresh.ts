// When the page asks the data service: on open, every 5 minutes while it is visible, never more often than every 5 minutes (the manual button included),
// and on becoming visible again when the copy is older than that. A hidden page keeps no timer. After 30 minutes without a good answer the copy is stale.
import type { Outcome, Snapshot } from './connections.js';
import { MIN } from './format.js';

export const REFRESH_MS = 5 * MIN;
export const STALE_MS = 30 * MIN;

export interface Clock { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void }
export type Status = 'loading' | 'ok' | 'stale' | 'unavailable' | 'quota' | 'key';
export interface DataState {
  status: Status;
  snap: Snapshot | null;
  /** The time of the last attempt (good or not); the floor and the next refresh count from it. */
  lastTry: number | null;
  retryAfterSec: number | null;
  /** When the floor ends and the next ask may go out (5 minutes, or the longer wait a quota answer named); null before the first try. */
  nextAt: number | null;
  busy: boolean;
}

export interface RefresherOpts {
  clock: Clock;
  load(): Promise<Outcome>;
  visible(): boolean;
  /** The data state changed (a refresh started or ended). */
  onChange(s: DataState): void;
  /** A good answer arrived. */
  onSnapshot?(s: Snapshot): void;
}

export class Refresher {
  private snap: Snapshot | null = null;
  private lastTry: number | null = null;
  private kind: 'none' | Outcome['kind'] = 'none';
  private retryAfterSec: number | null = null;
  private busy = false;
  private timer: unknown = null;
  private stopped = false;
  constructor(private readonly o: RefresherOpts) {}

  state(): DataState {
    const now = this.o.clock.now();
    let status: Status;
    // A copy older than 30 minutes is stale whatever the last answer was; without a copy the quota and key states stand.
    const old = this.snap !== null && now - this.snap.fetchedAt >= STALE_MS;
    if (this.kind === 'none') status = 'loading';
    else if (this.kind === 'quota') status = old ? 'stale' : 'quota';
    else if (this.kind === 'key') status = old ? 'stale' : 'key';
    else status = this.kind === 'ok' ? (old ? 'stale' : 'ok') : (old ? 'stale' : 'unavailable');
    return { status, snap: this.snap, lastTry: this.lastTry, retryAfterSec: this.retryAfterSec, nextAt: this.lastTry === null ? null : this.floorEnd(this.lastTry), busy: this.busy };
  }

  /** True while the 5-minute floor blocks another ask. */
  floorActive(): boolean {
    return this.lastTry !== null && this.o.clock.now() < this.floorEnd(this.lastTry);
  }

  /** The 5-minute rule; after a quota answer the wait it named when that is longer ("Refresh works again after it"). */
  private floorEnd(lastTry: number): number {
    const wait = this.kind === 'quota' && this.retryAfterSec !== null ? Math.max(REFRESH_MS, this.retryAfterSec * 1000) : REFRESH_MS;
    return lastTry + wait;
  }

  start(): void {
    this.stopped = false;
    void this.ask();
  }

  stop(): void { this.stopped = true; this.clear(); }

  /** The manual button: it asks again only when the floor is over. Returns whether a call was made. */
  manual(): Promise<boolean> { return this.ask(); }

  /** The page became visible or hidden. */
  visibility(visible: boolean): void {
    if (this.stopped) return;
    if (!visible) { this.clear(); return; }
    if (this.lastTry === null || !this.floorActive()) void this.ask(); else this.arm();
  }

  private clear(): void {
    if (this.timer !== null) { this.o.clock.clearTimeout(this.timer); this.timer = null; }
  }

  private arm(): void {
    this.clear();
    if (this.stopped || !this.o.visible() || this.lastTry === null) return;
    const wait = Math.max(0, this.floorEnd(this.lastTry) - this.o.clock.now());
    this.timer = this.o.clock.setTimeout(() => { this.timer = null; void this.ask(); }, wait);
  }

  private async ask(): Promise<boolean> {
    if (this.stopped || this.busy || this.floorActive()) return false;
    this.busy = true;
    this.lastTry = this.o.clock.now();
    this.o.onChange(this.state());
    let out: Outcome;
    try { out = await this.o.load(); } catch { out = { kind: 'unavailable' }; }
    this.busy = false;
    this.kind = out.kind;
    this.retryAfterSec = out.kind === 'quota' ? out.retryAfterSec : null;
    if (out.kind === 'ok') { this.snap = out.snap; this.o.onSnapshot?.(out.snap); }
    this.o.onChange(this.state());
    this.arm();
    return true;
  }
}
