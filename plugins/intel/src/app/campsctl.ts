// Pulls the intel datasets through dataapi.dataset, and only while a view that needs them is on.
// Schedule: one timer, one tick a minute while any view is on. Each tick asks for `intel-gates-now`; `intel-systems-hour` only
// when its own 300 s have passed and the roam view or its map switch is on. The profile is never on a timer (`loadProfile`). That is at most
// 1 + 1/5 calls a minute (plus a profile call per request), far under the host's 60 a minute; the host's own floors (60/300/3600 s)
// then keep the origin quiet whatever this loop does.
import type { DatasetName, DatasetResult } from '@eve-cyno/plugin-api';
import { readDataset, type DatasetView, type GatesNow, type GatesProfile, type SystemsHour } from '../logic/datasets.js';

export type CampView = 'camps' | 'route' | 'roam' | 'mapCamps' | 'mapRoute' | 'mapRoam';
export const TICK_MS = 60_000;
export const HOUR_EVERY_MS = 300_000;
export const PROFILE_EVERY_MS = 3_600_000;

export interface CampsDeps {
  dataset: (name: DatasetName) => Promise<DatasetResult>;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

export class CampsController {
  private on = new Set<CampView>();
  private timer: unknown = null;
  private gates: DatasetView<GatesNow> | null = null;
  private hour: DatasetView<SystemsHour> | null = null;
  private prof: DatasetView<GatesProfile> | null = null;
  private hourAt = -Infinity;
  private gatesAt = -Infinity;
  private gatesSeq = 0;
  private gatesApplied = 0;
  private hourSeq = 0;
  private hourApplied = 0;
  private profAt = -Infinity;
  private profLoad: Promise<void> | null = null;
  private gen = 0;
  private listeners: (() => void)[] = [];

  constructor(private d: CampsDeps) {}

  want(view: CampView, on: boolean): void {
    const was = this.on.size > 0;
    if (on) this.on.add(view); else this.on.delete(view);
    if (this.on.size === 0) { this.stop(); return; }
    if (!was) { this.arm(Number.isFinite(this.gatesAt) ? Math.min(TICK_MS, Math.max(1, TICK_MS - (this.d.now() - this.gatesAt))) : TICK_MS); void this.tick(); }
    else if (on && (view === 'roam' || view === 'mapRoam')) void this.fetchHour();
  }

  onChange(fn: () => void): void { this.listeners.push(fn); }
  gatesNow(): DatasetView<GatesNow> | null { return this.gates; }
  systemsHour(): DatasetView<SystemsHour> | null { return this.hour; }
  profile(): DatasetView<GatesProfile> | null { return this.prof; }

  /** The 28-day profile, on demand (the host keeps it for an hour). */
  loadProfile(): Promise<void> {
    if (this.profLoad !== null) return this.profLoad;
    if (this.prof?.kind === 'ok' && this.d.now() - this.profAt < PROFILE_EVERY_MS) return Promise.resolve();
    this.profLoad = (async () => {
      try {
        this.profAt = this.d.now();
        this.prof = this.keep(this.prof, await this.read<GatesProfile>('intel-gates-profile'));
        this.changed();
      } finally { this.profLoad = null; }
    })();
    return this.profLoad;
  }

  private stop(): void {
    if (this.timer !== null) this.d.clearTimer(this.timer);
    this.timer = null;
    this.gen++;
  }

  private arm(ms: number = TICK_MS): void {
    this.timer = this.d.setTimer(() => { this.timer = null; if (this.on.size === 0) return; this.arm(); void this.tick(); }, ms);
  }

  private async tick(): Promise<void> {
    await Promise.all([this.fetchGates(), this.fetchHour()]);
  }

  private async fetchGates(): Promise<void> {
    const t = this.d.now();
    if (t - this.gatesAt < TICK_MS) return;
    const prev = this.gatesAt;
    this.gatesAt = t;
    const gen = this.gen, seq = ++this.gatesSeq;
    const v = await this.read<GatesNow>('intel-gates-now');
    if (gen !== this.gen) {
      // The views closed while it was in flight. A view is on again: the result is fresh and the claim at `t` is right, so it is kept (no second request).
      // No view is on: the result is dropped, and so is the claim on the floor, or a reopen would find nothing to wait for and nothing coming.
      if (this.on.size === 0) { if (this.gatesAt === t) this.gatesAt = prev; return; }
    }
    if (seq < this.gatesApplied) return;   // a newer request has landed already: this older answer must not overwrite it
    this.gatesApplied = seq;
    this.gates = this.keep(this.gates, v);
    this.changed();
  }

  private async fetchHour(): Promise<void> {
    if (!this.on.has('roam') && !this.on.has('mapRoam')) return;
    const t = this.d.now();
    if (t - this.hourAt < HOUR_EVERY_MS) return;
    const prev = this.hourAt;
    this.hourAt = t;
    const gen = this.gen, seq = ++this.hourSeq;
    const v = await this.read<SystemsHour>('intel-systems-hour');
    if (gen !== this.gen) {
      if (this.on.size === 0) { if (this.hourAt === t) this.hourAt = prev; return; }
    }
    if (seq < this.hourApplied) return;
    this.hourApplied = seq;
    this.hour = this.keep(this.hour, v);
    this.changed();
  }

  /** A rejected call (rate limit, a host fault) is `null`: the previous `ok` view stays, anything else becomes `unavailable`. */
  private async read<T>(name: DatasetName): Promise<DatasetView<T> | null> {
    try { return readDataset<T>(name, await this.d.dataset(name), this.d.now()); } catch { return null; }
  }

  private keep<T>(prev: DatasetView<T> | null, next: DatasetView<T> | null): DatasetView<T> {
    if (next !== null) return next;
    return prev !== null && prev.kind === 'ok' ? prev : { kind: 'unavailable' };
  }

  private changed(): void {
    for (const f of this.listeners) { try { f(); } catch { /* a listener fault must not end the loop */ } }
  }
}
