// What the plugin keeps in `eveCyno.storage`: one key, `settings` (logic/settings.ts: tier, weather, layout, gap, chord). Never stored:
// names, character ids, keys, entities, type lists, counts, rooms (privacy); the run is rebuilt from the log each session.
//
// Storage is read once (load); after that the store serves from memory and writes the one key back in order, each write carrying the
// state when it runs (queued writes coalesce, the last state wins). Readers fail closed. No method rejects or throws; a failure keeps
// only the host's error code.
import type { StorageNamespace } from '@eve-cyno/plugin-api';
import { SETTINGS_DEFAULTS, patchSettings, readSettings, type Settings } from './settings.js';

export type StorageLike = Pick<StorageNamespace, 'get' | 'set' | 'delete' | 'keys'>;

export const SETTINGS_KEY = 'settings';
/** The waits before each new try while the host answers `rate_limited` (its cap of 100 calls a second per plugin, shared by its pages). */
export const RATE_BACKOFF_MS: readonly number[] = Object.freeze([150, 300, 600, 1200, 2400]);

const CODE_RE = /^[a-z_]{1,32}$/;

/** The host's error code when it is a plain word, else 'error' (a message is never kept: it may carry anything). */
export function codeOf(e: unknown): string {
  try {
    const c = (e as { code?: unknown } | null)?.code;
    return typeof c === 'string' && CODE_RE.test(c) ? c : 'error';
  } catch {
    return 'error';
  }
}

export interface StoreOptions {
  /** The wait before asking again after `rate_limited`. */
  sleep?: (ms: number) => Promise<void>;
}

export class Store {
  private s: Settings = SETTINGS_DEFAULTS;
  private queued = false;
  /** Settings changed in memory while the load runs: the load keeps the memory state. */
  private touched = false;
  private loading = false;
  private loadRun: Promise<void> | null = null;
  private tail: Promise<void> = Promise.resolve();
  private err: string | null = null;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly storage: StorageLike, o: StoreOptions = {}) {
    this.sleep = o.sleep ?? ((ms) => new Promise<void>((r) => { setTimeout(r, ms); }));
  }

  /** Reads the settings once: a later call gets the same promise. Never rejects; a failure leaves the defaults and keeps the code. */
  load(): Promise<void> {
    if (this.loadRun !== null) return this.loadRun;
    this.loading = true;
    const run = this.tail.then(() => this.read()).finally(() => { this.loading = false; this.touched = false; });
    this.tail = run;
    this.loadRun = run;
    return run;
  }

  /** The settings in force. */
  settings(): Settings { return this.s; }

  /** The settings with the valid fields of `patch`, clamped; written when they changed. */
  setSettings(patch: unknown): Settings {
    const next = patchSettings(this.s, patch);
    if (JSON.stringify(next) === JSON.stringify(this.s)) return this.s;
    this.s = next;
    if (this.loading) this.touched = true;
    if (!this.queued) {
      this.queued = true;
      this.tail = this.tail.then(() => this.write());
    }
    return next;
  }

  /** Resolves when every write queued so far has been tried. Never rejects. */
  flush(): Promise<void> { return this.tail; }

  /** The code of the last storage call that failed; a write that works sets it back to null. */
  error(): string | null { return this.err; }

  private async write(): Promise<void> {
    this.queued = false;
    const s = this.s;
    try {
      // Field by field: nothing but the setting fields ever reaches storage.
      await this.again(() => this.storage.set({ key: SETTINGS_KEY, value: {
        v: 2, tier: s.tier, weather: s.weather, visible: s.visible, anchor: s.anchor, offsetX: s.offsetX, offsetY: s.offsetY,
        widthPx: s.widthPx, density: s.density, gapS: s.gapS, autoRooms: s.autoRooms, chord: s.chord,
        display: s.display === null ? null : { id: s.display.id, x: s.display.x, y: s.display.y, width: s.display.width, height: s.display.height },
        opacity: s.opacity,
      } }));
      this.err = null;
    } catch (e) {
      this.err = codeOf(e);
    }
  }

  private async read(): Promise<void> {
    try {
      const raw = await this.again(() => this.storage.get({ key: SETTINGS_KEY }));
      if (!this.touched) this.s = readSettings(raw); // a change made during the read is newer
    } catch (e) {
      this.err = codeOf(e);
    }
  }

  /** One storage call, asked again while the host answers `rate_limited`; any other error, or the last refusal, goes to the caller. */
  private async again<T>(op: () => Promise<T>): Promise<T> {
    for (let n = 0; ; n++) {
      try {
        return await op();
      } catch (e) {
        if (codeOf(e) !== 'rate_limited' || n >= RATE_BACKOFF_MS.length) throw e;
        await this.sleep(RATE_BACKOFF_MS[n]!);
      }
    }
  }
}
