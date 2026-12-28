// Per-plugin key/value storage with a quota. Pure Node (no Electron). One JSON object per plugin at
// <userData>/plugins/<pluginId>/storage.json, written atomically (atomicfile.ts); a corrupt file is quarantined and the
// store starts empty.
//
// Host storage is for small, config-like data: a value is at most 1 MiB and a quota at most 20 MiB (manifest schema).
//
// Two key spaces share the file. Plugin-facing keys match KEY_RE and do not start with `__`. Host-internal keys start with
// `__` (the plugin's settings are kept under `__settings`) and are reachable only through getInternal/setInternal;
// keys() and usage() hide them. The quota covers the WHOLE file, internal keys included, so host data cannot be used to
// starve a plugin without that being visible, and a plugin cannot grow the file past its quota by any route.
//
// Cost model. Values are held as their JSON text with their byte size, and a running total is kept, so a set or delete
// is O(size of that value): no re-serialising of the store, no fsync on the call. A change marks the store dirty and a
// trailing timer writes the file at most once per WRITE_DELAY_MS. It is flushed at once by flush()/flushAll() (plugin
// unload, app quit). A crash loses at most the last WRITE_DELAY_MS of changes.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { coded } from './errors';
import { readJsonDetailed, writeFileAtomic } from './atomicfile';
import type { ReadIO } from './atomicfile';
import type { Granted } from './grants';
import { checkJson } from './jsonvalue';
import { DEFAULT_STORAGE_MB, isPluginId } from './manifest';
import type { ManifestV1 } from './manifest';

export const KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const INTERNAL_RE = /^__[A-Za-z0-9._:-]{1,126}$/;
// The regex allows `_`, so the reserved `__` prefix is refused separately: a plugin key never starts with it.
const isPluginKey = (k: string): boolean => KEY_RE.test(k) && !k.startsWith('__');
const isInternalKey = (k: string): boolean => INTERNAL_RE.test(k);
const MiB = 1024 * 1024;
export const MAX_VALUE_BYTES = MiB;
export const WRITE_DELAY_MS = 250;
const RETRY_AFTER_FAILURE_MS = 5000;
const BUSY_CACHE_MS = 1000;

const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');

/** Seams for tests: the file write, the clock, the timers and the file read. */
export type StorageIO = {
  write?(file: string, data: string): void;
  now?(): number;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(t: unknown): void;
  read?: ReadIO;
};

type Entry = { text: string; size: number; own: boolean }; // size: bytes of "key":value

export class PluginStorage {
  private entries: Map<string, Entry> | null = null;
  private sum = 0;       // sum of entry sizes, all keys
  private ownSum = 0;    // the same for plugin keys only
  private ownN = 0;
  private dirty = false;
  private timer: unknown = null;
  private busyUntil = 0;
  private disposed = false; // the plugin was removed: nothing is ever written again
  private failing = false; // the last write failed: changes are refused (unavailable) until a retry succeeds
  private quarantined = false; // the last load found a corrupt file and moved it aside; takeQuarantined() reports it once
  private io: Required<Omit<StorageIO, 'read'>> & { read?: ReadIO };

  /** `onQuarantined`: told once per load that set a corrupt file aside, with the file name it was kept as (undefined: it could not be moved). */
  constructor(private file: string, private quotaBytes: number, io: StorageIO = {}, private onQuarantined?: (kept: string | undefined) => void) {
    this.io = {
      write: io.write ?? ((f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); writeFileAtomic(f, d); }),
      now: io.now ?? Date.now,
      setTimer: io.setTimer ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return t; }),
      clearTimer: io.clearTimer ?? (t => clearTimeout(t as NodeJS.Timeout)),
      read: io.read,
    };
  }

  setQuota(quotaBytes: number): void { this.quotaBytes = quotaBytes; }

  // Bytes of the serialised object for `n` entries whose sizes add up to `sum`: braces, plus a comma between entries.
  private static total(sum: number, n: number): number { return 2 + sum + Math.max(n - 1, 0); }

  // Lazy: a file that is only locked for a moment (Windows) must not be mistaken for an empty store and overwritten.
  // A busy result is remembered for a second so repeated calls do not each wait out the read retry on the main thread.
  private load(): Map<string, Entry> {
    if (this.entries) return this.entries;
    if (this.io.now() < this.busyUntil) throw coded('unavailable', 'storage is busy');
    const r = readJsonDetailed(this.file, v => typeof v === 'object' && v !== null && !Array.isArray(v), this.io.read);
    if (r.status === 'busy') { this.busyUntil = this.io.now() + BUSY_CACHE_MS; throw coded('unavailable', 'storage is busy'); }
    this.entries = new Map();
    if (r.status === 'quarantined') {
      this.quarantined = true;
      try { this.onQuarantined?.(r.kept); } catch { /* a listener must not stop the store from loading */ }
    }
    let dropped = 0;
    if (r.status === 'ok') {
      for (const [k, v] of Object.entries(r.value as Record<string, unknown>)) {
        const text = JSON.stringify(v);
        if (text === undefined || !(isPluginKey(k) || isInternalKey(k))) { dropped++; continue; }
        this.add(k, text);
      }
    }
    if (dropped > 0) { console.warn(`storage: dropped ${dropped} invalid key(s) on load`); this.markDirty(); } // count only: never a key or a value
    return this.entries;
  }

  private add(key: string, text: string): void {
    const own = isPluginKey(key);
    const e: Entry = { text, size: bytes(JSON.stringify(key)) + 1 + bytes(text), own };
    this.entries!.set(key, e);
    this.sum += e.size;
    if (own) { this.ownSum += e.size; this.ownN++; }
  }

  private remove(key: string): void {
    const e = this.entries!.get(key)!;
    this.entries!.delete(key);
    this.sum -= e.size;
    if (e.own) { this.ownSum -= e.size; this.ownN--; }
  }

  private markDirty(): void {
    this.dirty = true;
    if (this.timer === null) this.timer = this.io.setTimer(() => { this.timer = null; this.flush(); }, WRITE_DELAY_MS);
  }

  /**
   * The plugin was removed (uninstalled): cancels the pending and the retry timer WITHOUT writing, so its directory is never
   * recreated, and refuses every later change. Call flush() first when the last changes must reach the disk.
   */
  dispose(): void {
    if (this.timer !== null) { this.io.clearTimer(this.timer); this.timer = null; }
    this.disposed = true;
    this.dirty = false;
  }

  /** Writes the file now if there is anything unwritten. Never throws; false when the write failed (it is retried later). */
  flush(): boolean {
    if (this.disposed) return true;
    if (this.timer !== null) { this.io.clearTimer(this.timer); this.timer = null; }
    if (!this.dirty || !this.entries) return true;
    const out = '{' + [...this.entries].map(([k, e]) => `${JSON.stringify(k)}:${e.text}`).join(',') + '}';
    try { this.io.write(this.file, out); this.dirty = false; this.failing = false; return true; }
    catch (e) {
      this.failing = true;
      console.warn(`storage: write failed (${(e as NodeJS.ErrnoException)?.code ?? 'error'})`); // the code only: messages carry paths
      this.timer = this.io.setTimer(() => { this.timer = null; this.flush(); }, RETRY_AFTER_FAILURE_MS);
      return false;
    }
  }

  private put(key: string, value: unknown): void {
    this.writable();
    // The shared JSON rules (jsonvalue.ts): size before any walk, then plain JSON only.
    const c = checkJson(value, MAX_VALUE_BYTES);
    if (!c.ok) {
      if (c.reason === 'too_large') throw coded('too_large', 'value is larger than 1 MiB');
      throw coded('bad_params', c.reason === 'too_deep' ? 'value is nested too deeply' : 'value must be JSON');
    }
    const text = c.text, vb = c.bytes;
    const cur = this.load();
    const old = cur.get(key);
    const size = bytes(JSON.stringify(key)) + 1 + vb;
    const n = cur.size + (old ? 0 : 1);
    if (PluginStorage.total(this.sum - (old?.size ?? 0) + size, n) > this.quotaBytes) throw coded('too_large', 'storage quota exceeded');
    if (old) this.remove(key);
    this.add(key, text);
    this.markDirty();
  }

  // A store that cannot reach the disk must not keep acknowledging writes that will never be there.
  private writable(): void {
    if (this.disposed) throw coded('unavailable', 'plugin was removed');
    if (this.failing) throw coded('unavailable', 'storage is not writable');
  }

  private read(key: string): unknown {
    const e = this.load().get(key);
    return e ? JSON.parse(e.text) : null; // a fresh copy every time
  }

  /** null for a missing key. */
  get(key: string): unknown {
    if (!isPluginKey(key)) throw coded('bad_params', 'invalid key');
    return this.read(key);
  }

  set(key: string, value: unknown): void {
    if (!isPluginKey(key)) throw coded('bad_params', 'invalid key');
    this.put(key, value);
  }

  delete(key: string): boolean {
    if (!isPluginKey(key)) throw coded('bad_params', 'invalid key');
    this.writable();
    if (!this.load().has(key)) return false;
    this.remove(key);
    this.markDirty();
    return true;
  }

  /** The plugin's own keys only. */
  keys(): string[] { return [...this.load()].filter(([, e]) => e.own).map(([k]) => k); }

  /** Bytes (UTF-8, JSON) of the plugin's own keys; host-internal keys are not shown but do count toward the quota. */
  usage(): number { this.load(); return PluginStorage.total(this.ownSum, this.ownN); }

  /** Every key and value, host-internal keys included (the data wipe reads the whole store). */
  snapshot(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, e] of this.load()) out[k] = JSON.parse(e.text);
    return out;
  }

  /** Replaces the whole store with `data` (a subset of what `snapshot` gave: the data wipe) and writes it now. Throws when it cannot be written. */
  replaceAll(data: Record<string, unknown>): void {
    this.writable();
    this.load();
    this.entries = new Map();
    this.sum = 0; this.ownSum = 0; this.ownN = 0;
    for (const [k, v] of Object.entries(data)) {
      if (!(isPluginKey(k) || isInternalKey(k))) continue;
      const text = JSON.stringify(v);
      if (text !== undefined) this.add(k, text);
    }
    this.markDirty();
    if (!this.flush()) throw coded('unavailable', 'storage is not writable');
  }

  // Host-internal `__` keys. Never reachable from a plugin message: the registered methods call get/set only.
  getInternal(key: string): unknown {
    if (!isInternalKey(key)) throw coded('bad_params', 'invalid internal key');
    return this.read(key);
  }

  setInternal(key: string, value: unknown): void {
    if (!isInternalKey(key)) throw coded('bad_params', 'invalid internal key');
    this.put(key, value);
  }

  /** Removes a host-internal key; false when it was not there. */
  deleteInternal(key: string): boolean {
    if (!isInternalKey(key)) throw coded('bad_params', 'invalid internal key');
    this.writable();
    if (!this.load().has(key)) return false;
    this.remove(key);
    this.markDirty();
    return true;
  }

  /**
   * True exactly once after a load that found a corrupt file (quarantined: the store started empty), so the host can mark
   * what it lost (contributions.ts marks the settings unknown). A missing file (a fresh install) is not a quarantine.
   */
  takeQuarantined(): boolean {
    const q = this.quarantined;
    this.quarantined = false;
    return q;
  }
}

const cache = new Map<string, PluginStorage>();
const fileFor = (userData: string, id: string): string => {
  if (!isPluginId(id)) throw coded('bad_params', 'invalid plugin id'); // the manifest parser checked it; checked again before a path is built
  return path.join(userData, 'plugins', id, 'storage.json');
};

/** One PluginStorage per plugin (and userData); the quota follows the grant. */
export function storageFor(userData: string, m: ManifestV1, g: Granted): PluginStorage {
  const file = fileFor(userData, m.id);
  const quota = (g.storageMB > 0 ? g.storageMB : DEFAULT_STORAGE_MB) * MiB; // an unset quota is the default one, which needs no consent (grants.ts)
  let s = cache.get(file);
  if (!s) { const id = m.id; s = new PluginStorage(file, quota, {}, kept => tellQuarantined(id, kept)); cache.set(file, s); } else s.setQuota(quota);
  return s;
}

const quarantineHooks: ((pluginId: string, kept: string | undefined) => void)[] = [];
/**
 * Registers a listener for a plugin store whose storage.json was corrupt and was set aside (the host tells the player). `kept` is the
 * file name it was kept as (never a path), undefined when it could not be moved. Called on every such load; the listener dedupes.
 */
export function onStorageQuarantined(fn: (pluginId: string, kept: string | undefined) => void): void { quarantineHooks.push(fn); }
function tellQuarantined(pluginId: string, kept: string | undefined): void {
  for (const f of quarantineHooks) { try { f(pluginId, kept); } catch { /* one listener must not stop the others or the load */ } }
}

const beforeFlushAll: (() => void)[] = [];
/** Registers work that must run before the stores are written on quit (a host service that buffers a change for a store). */
export function onFlushAll(fn: () => void): void { beforeFlushAll.push(fn); }

/** Writes every unwritten change now (app quit). Never throws. */
export function flushAll(): void {
  for (const f of beforeFlushAll) { try { f(); } catch { /* a hook must not stop the stores being written */ } }
  for (const s of cache.values()) s.flush();
}

/** Flushes one plugin's store and drops the cached instance once it is on disk (the plugin was unloaded or uninstalled). Never throws. */
export function forgetStorage(userData: string, id: string): void {
  let file: string;
  try { file = fileFor(userData, id); } catch { return; }
  const s = cache.get(file);
  // A store whose flush failed stays cached: its retry timer is still pending and a second instance would race it with an old snapshot.
  if (!s || s.flush()) cache.delete(file);
}

/** The plugin was uninstalled: its store (already flushed by the caller) stops writing for good and leaves the cache. Never throws. */
export function disposeStorage(userData: string, id: string): void {
  let file: string;
  try { file = fileFor(userData, id); } catch { return; }
  cache.get(file)?.dispose();
  cache.delete(file);
}
