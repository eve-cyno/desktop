// What the plugin keeps in `eveCyno.storage` (plan "Storage keys"): the settings under `settings`, and one record per character under
// `char:<key>`, where `<key>` is GameEvent.key (32 hex: a per-plugin HMAC of the character, never a name or an id). A record is
// `{ v: 1, hull?, esi?, resetT?, orca? }`: the hull pick (a type id of the hull table), the ESI ship type switch, the Reset hold log
// time, the Hauler/Command marker, stored as `orca` (left alone by "Reset all but Hauler/Command").
// Never stored: names, character ids, ship names, ship item ids, log lines, units, fill, rates (the session replay rebuilds those).
//
// Storage is read once (load); after that the store serves from memory and writes back one key at a time, in order, each write
// carrying the key's state when it runs (so writes queued for one key coalesce and the last state wins). Readers fail closed: an
// unknown `v` or a wrong shape reads as the default, and only the record's own fields are ever read or written. At most 64
// records: a new one drops the record seen longest ago. No method rejects or throws; a failure keeps only the host's error code.
import type { StorageNamespace } from '@eve-cyno/plugin-api';
import { hull } from '../tables/tables.js';
import { SETTINGS_DEFAULTS, patchSettings, readSettings, type Settings } from './settings.js';

export type StorageLike = Pick<StorageNamespace, 'get' | 'set' | 'delete' | 'keys'>;

export const SETTINGS_KEY = 'settings';
/** At most this many character records (the overlay shows at most 64 rows). */
export const MAX_RECORDS = 64;
/** The waits before each new try while the host answers `rate_limited` (its cap of 100 calls a second per plugin, shared by its pages). */
export const RATE_BACKOFF_MS: readonly number[] = Object.freeze([150, 300, 600, 1200, 2400]);
/** A reset time later than this past the PC clock is not one this plugin wrote (log time is UTC; a PC clock is minutes off, not days). */
const FUTURE_SLACK_MS = 86_400_000;

const KEY_RE = /^[0-9a-f]{32}$/;
const CHAR_RE = /^char:([0-9a-f]{32})$/;
const CODE_RE = /^[a-z_]{1,32}$/;

/** A character key as GameEvent.key gives it: 32 lower-case hex characters. */
export const isCharKey = (k: unknown): k is string => typeof k === 'string' && KEY_RE.test(k);
/** The storage key of a character's record; null for anything that is not a character key (a name, an id, any other string). */
export const charStorageKey = (key: unknown): string | null => (isCharKey(key) ? `char:${key}` : null);
/** The character key of a record's storage key; null for any other key. */
export function parseCharStorageKey(k: unknown): string | null {
  if (typeof k !== 'string') return null;
  const m = CHAR_RE.exec(k);
  return m === null ? null : m[1]!;
}

export interface CharRecord {
  readonly v: 1;
  /** The hull pick: a type id of hulls.generated.ts. */
  readonly hull?: number;
  /** The ESI ship type is on for this character. */
  readonly esi?: true;
  /** The Reset hold time (log ms): hold events at or before it are ignored. */
  readonly resetT?: number;
  /** The Hauler/Command marker (stored key `orca`): "Reset all but Hauler/Command" leaves this character's hold alone. Independent of the hull pick. */
  readonly orca?: true;
}

const EMPTY: CharRecord = Object.freeze({ v: 1 });

type Rec = Record<string, unknown>;
const isRec = (x: unknown): x is Rec => typeof x === 'object' && x !== null && !Array.isArray(x);
const own = (o: Rec, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
const validHull = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && hull(x) !== undefined;
const validResetT = (x: unknown, nowMs: number): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0 && x <= nowMs + FUTURE_SLACK_MS;

type Fields = { hull?: number | undefined; esi?: boolean | undefined; resetT?: number | undefined; orca?: boolean | undefined };
/** A record built field by field (the written order: v, hull, esi, resetT, orca). */
function record(f: Fields): CharRecord {
  const r: { v: 1; hull?: number; esi?: true; resetT?: number; orca?: true } = { v: 1 };
  if (f.hull !== undefined) r.hull = f.hull;
  if (f.esi === true) r.esi = true;
  if (f.resetT !== undefined) r.resetT = f.resetT;
  if (f.orca === true) r.orca = true;
  return Object.freeze(r);
}
const isEmpty = (r: CharRecord): boolean => r.hull === undefined && r.esi === undefined && r.resetT === undefined && r.orca === undefined;
const same = (a: CharRecord, b: CharRecord): boolean => a.hull === b.hull && a.esi === b.esi && a.resetT === b.resetT && a.orca === b.orca;

/** A stored record. Fails closed: anything but a v 1 object reads as the empty record; a bad field is left out. */
export function readCharRecord(raw: unknown, nowMs: number): CharRecord {
  try {
    if (!isRec(raw) || own(raw, 'v') !== 1) return EMPTY;
    const h = own(raw, 'hull'), t = own(raw, 'resetT');
    return record({ hull: validHull(h) ? h : undefined, esi: own(raw, 'esi') === true, resetT: validResetT(t, nowMs) ? t : undefined, orca: own(raw, 'orca') === true });
  } catch {
    return EMPTY; // a member that throws on read
  }
}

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
  /** This PC's clock (ms); the bound for a stored reset time. */
  now?: () => number;
  /** The wait before asking again after `rate_limited`. */
  sleep?: (ms: number) => Promise<void>;
}

export class Store {
  private s: Settings = SETTINGS_DEFAULTS;
  /** Character key -> record, in the order seen: the first entry is the one seen longest ago. */
  private records = new Map<string, CharRecord>();
  /** Storage keys with a write waiting in the queue. */
  private readonly queued = new Set<string>();
  /** Storage keys changed in memory while the load runs: the load keeps the memory state for them. */
  private readonly touched = new Set<string>();
  private loading = false;
  private tail: Promise<void> = Promise.resolve();
  private err: string | null = null;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly storage: StorageLike, o: StoreOptions = {}) {
    this.now = o.now ?? Date.now;
    this.sleep = o.sleep ?? ((ms) => new Promise<void>((r) => { setTimeout(r, ms); }));
  }

  /** Reads the settings and the records, once: a later call gets the same promise. Never rejects; a failure leaves the defaults and
   *  keeps the code (error()). */
  load(): Promise<void> {
    if (this.loadRun !== null) return this.loadRun;
    this.loading = true;
    const run = this.tail.then(() => this.read()).finally(() => { this.loading = false; this.touched.clear(); });
    this.tail = run;
    this.loadRun = run;
    return run;
  }
  private loadRun: Promise<void> | null = null;

  /** The settings in force. */
  settings(): Settings { return this.s; }

  /** The settings with the valid fields of `patch`, clamped; written when they changed. */
  setSettings(patch: unknown): Settings {
    const next = patchSettings(this.s, patch);
    if (JSON.stringify(next) === JSON.stringify(this.s)) return this.s;
    this.s = next;
    this.queue(SETTINGS_KEY);
    return next;
  }

  /** The record of a character key (the empty record when there is none). */
  char(key: string): CharRecord { return this.records.get(key) ?? EMPTY; }

  /** The character keys that have a record, the one seen longest ago first. */
  keys(): string[] { return [...this.records.keys()]; }

  /** The key had an event: its record (if any) becomes the newest seen. Memory only, nothing is written. */
  seen(key: string): void {
    const r = this.records.get(key);
    if (r === undefined) return;
    this.records.delete(key);
    this.records.set(key, r);
  }

  /** The hull pick (null: none). null and nothing written for a bad key or a type id outside the hull table. */
  setHull(key: string, typeId: number | null): CharRecord | null {
    if (typeId !== null && !validHull(typeId)) return null;
    return this.update(key, (r) => record({ ...r, hull: typeId ?? undefined }));
  }

  /** The ESI ship type switch. Off deletes the switch and keeps the pick. null and nothing written for a bad key or a non-boolean. */
  setEsi(key: string, on: boolean): CharRecord | null {
    if (typeof on !== 'boolean') return null;
    return this.update(key, (r) => record({ ...r, esi: on }));
  }

  /** The Hauler/Command marker (stored key `orca`). Off deletes the marker and keeps the rest. null and nothing written for a bad key or a non-boolean. */
  setOrca(key: string, on: boolean): CharRecord | null {
    if (typeof on !== 'boolean') return null;
    return this.update(key, (r) => record({ ...r, orca: on }));
  }

  /** The Reset hold time (the driver's log "now"). null and nothing written for a bad key or a value that is no past log time. */
  setResetT(key: string, t: number): CharRecord | null {
    if (!validResetT(t, this.now())) return null;
    return this.update(key, (r) => record({ ...r, resetT: t }));
  }

  /** Resolves when every write queued so far has been tried. Never rejects. */
  flush(): Promise<void> { return this.tail; }

  /** The code of the last storage call that failed (a read or a write); a write that works sets it back to null. */
  error(): string | null { return this.err; }

  private update(key: string, change: (r: CharRecord) => CharRecord): CharRecord | null {
    const sk = charStorageKey(key);
    if (sk === null) return null;
    const cur = this.char(key);
    const next = change(cur);
    if (same(cur, next)) return cur;
    if (isEmpty(next)) {
      this.records.delete(key);
    } else {
      if (!this.records.has(key)) {
        // The cap: the record seen longest ago goes first.
        while (this.records.size >= MAX_RECORDS) {
          const oldest = this.records.keys().next().value as string;
          this.records.delete(oldest);
          this.queue(`char:${oldest}`);
        }
      }
      this.records.delete(key);
      this.records.set(key, next);
    }
    this.queue(sk);
    return next;
  }

  private queue(sk: string): void {
    if (this.loading) this.touched.add(sk);
    if (this.queued.has(sk)) return;
    this.queued.add(sk);
    this.tail = this.tail.then(() => this.write(sk));
  }

  /** Writes the state of one storage key as it is now: the settings, a record, or a delete when the key has no record. */
  private async write(sk: string): Promise<void> {
    this.queued.delete(sk);
    try {
      if (sk === SETTINGS_KEY) {
        const s = this.s;
        await this.again(() => this.storage.set({ key: sk, value: {
          v: 2, visible: s.visible, anchor: s.anchor, offsetX: s.offsetX, offsetY: s.offsetY, widthPx: s.widthPx,
          density: s.density, unit: s.unit, tolerancePct: s.tolerancePct, extraWaitS: s.extraWaitS,
          display: s.display === null ? null : { id: s.display.id, x: s.display.x, y: s.display.y, width: s.display.width, height: s.display.height },
          opacity: s.opacity, chordToggle: s.chordToggle, chordReset: s.chordReset,
        } }));
      } else {
        const key = parseCharStorageKey(sk);
        const r = key === null ? undefined : this.records.get(key);
        if (r === undefined) await this.again(() => this.storage.delete({ key: sk }));
        else await this.again(() => this.storage.set({ key: sk, value: { ...r } }));
      }
      this.err = null;
    } catch (e) {
      this.err = codeOf(e);
    }
  }

  private async read(): Promise<void> {
    try {
      const all = await this.again(() => this.storage.keys());
      try {
        const raw = await this.again(() => this.storage.get({ key: SETTINGS_KEY }));
        if (!this.touched.has(SETTINGS_KEY)) this.s = readSettings(raw); // a change made during the read is newer
      } catch (e) {
        this.err = codeOf(e);
      }
      // The host lists a key that was written again at the end, so the last ones are the newest written: the first of them is the
      // oldest seen. Of more than 64 (never written by this plugin) only the newest 64 are read; the others are left alone.
      const seen = new Set<string>();
      const keys: string[] = [];
      const list: unknown[] = Array.isArray(all) ? all : [];
      for (let i = list.length - 1; i >= 0 && keys.length < MAX_RECORDS; i--) {
        const key = parseCharStorageKey(list[i]);
        if (key !== null && !seen.has(key)) { seen.add(key); keys.push(key); }
      }
      keys.reverse();
      const loaded = new Map<string, CharRecord>();
      for (const key of keys) {
        let raw: unknown = null;
        try { raw = await this.again(() => this.storage.get({ key: `char:${key}` })); } catch (e) { this.err = codeOf(e); continue; }
        const r = readCharRecord(raw, this.now());
        if (!isEmpty(r)) loaded.set(key, r);
      }
      // What changed in memory meanwhile is newer than what was stored.
      for (const sk of this.touched) { const key = parseCharStorageKey(sk); if (key !== null) loaded.delete(key); }
      for (const [key, r] of this.records) loaded.set(key, r);
      this.records = loaded;
      for (const key of [...this.records.keys()].slice(0, Math.max(0, this.records.size - MAX_RECORDS))) {
        this.records.delete(key);
        this.queue(`char:${key}`);
      }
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
