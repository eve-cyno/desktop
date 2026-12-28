// The character keys the host handed to each plugin (windowsview.characterKey): a layout a plugin saved under such a key holds no name,
// so the reset keeps it. Pure Node; <userData>/issued-keys.json is {version: 1, plugins: {id: [key, ...]}}. At most 1024 keys per
// plugin (the oldest go first); writes are throttled to one per 2 s and flushed on quit.
import { readJsonDetailed, writeFileAtomic, type ReadIO } from './atomicfile';

export const MAX_KEYS = 1024;
export const WRITE_MS = 2000;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export type IssuedKeysIO = {
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(t: unknown): void;
  write?(file: string, data: string): void;
  /** Test seam for the read (a Windows lock). */
  read?: ReadIO;
};

export class IssuedKeys {
  private plugins = new Map<string, Set<string>>();
  private dirty = false;
  private timer: unknown = null;
  private readonly io: Required<Omit<IssuedKeysIO, 'read'>> & { read?: ReadIO };
  // A locked file (Windows) was not read: `plugins` holds only this session's keys. A lost key is the safe side: the reset then drops
  // a layout it would have kept, never keeps one that holds a name. The file is read again before a write; these are the changes since.
  private unread = false;
  private added = new Map<string, Set<string>>();
  private forgotten = new Set<string>();

  constructor(private readonly file: string, io: IssuedKeysIO = {}) {
    this.io = {
      setTimer: io.setTimer ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return t; }),
      clearTimer: io.clearTimer ?? (t => clearTimeout(t as NodeJS.Timeout)),
      write: io.write ?? writeFileAtomic,
      read: io.read,
    };
    const r = this.readFile();
    if (r.status === 'busy') { this.unread = true; console.warn('issued keys: file busy, keys stay in memory until it can be read'); }
    if (r.status === 'ok') this.adopt(r.value);
  }

  private readFile() { return readJsonDetailed(this.file, v => isObj(v) && v.version === 1 && isObj(v.plugins), this.io.read); }
  private adopt(value: unknown): void {
    for (const [id, keys] of Object.entries((value as { plugins: Record<string, unknown> }).plugins)) {
      if (!Array.isArray(keys)) continue;
      const set = new Set(keys.filter((k): k is string => typeof k === 'string').slice(-MAX_KEYS));
      if (set.size > 0) this.plugins.set(id, set);
    }
  }

  record(pluginId: string, key: string): void {
    let set = this.plugins.get(pluginId);
    if (!set) { set = new Set(); this.plugins.set(pluginId, set); }
    if (set.has(key)) return;
    set.add(key);
    if (this.unread) { let a = this.added.get(pluginId); if (!a) this.added.set(pluginId, a = new Set()); a.add(key); }
    while (set.size > MAX_KEYS) set.delete(set.values().next().value as string);
    this.markDirty();
  }

  of(pluginId: string): ReadonlySet<string> { return this.plugins.get(pluginId) ?? new Set(); }

  forget(pluginId: string): void {
    if (this.unread) { this.forgotten.add(pluginId); this.added.delete(pluginId); }
    if (this.plugins.delete(pluginId) || this.unread) this.markDirty();
  }

  /** Reads the locked file again and lays this session's changes over it. False while it is still locked. */
  private reread(): boolean {
    const r = this.readFile();
    if (r.status === 'busy') return false;
    this.plugins.clear();
    if (r.status === 'ok') this.adopt(r.value);
    for (const id of this.forgotten) this.plugins.delete(id);
    for (const [id, keys] of this.added) {
      const set = this.plugins.get(id) ?? new Set<string>();
      for (const k of keys) set.add(k);
      while (set.size > MAX_KEYS) set.delete(set.values().next().value as string);
      this.plugins.set(id, set);
    }
    this.unread = false; this.added.clear(); this.forgotten.clear();
    return true;
  }

  private markDirty(): void {
    this.dirty = true;
    if (this.timer === null) this.timer = this.io.setTimer(() => { this.timer = null; this.flush(); }, WRITE_MS);
  }

  /** Writes now if anything changed (quit). Never throws; false when the write failed. */
  flush(): boolean {
    if (this.timer !== null) { this.io.clearTimer(this.timer); this.timer = null; }
    if (!this.dirty) return true;
    if (this.unread && !this.reread()) { console.warn('issued keys: file still busy, not written'); return false; }
    try {
      this.io.write(this.file, JSON.stringify({ version: 1, plugins: Object.fromEntries([...this.plugins].map(([id, s]) => [id, [...s]])) }));
      this.dirty = false;
      return true;
    } catch (e) { console.warn(`issued keys: saving failed (${(e as { code?: string })?.code ?? 'error'})`); return false; }
  }
}
