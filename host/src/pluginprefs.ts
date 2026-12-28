// Host-level plugin preferences: which plugins the user switched off, the order of the home tiles, which plugins' notifications
// are muted, and whether the plugin rail is open (wide, with names). Persisted as <userData>/plugin-prefs.json ({version: 1, disabled,
// order, muted, railOpen}; `railOpen` is optional, anything but a boolean reads as false). Pure (no Electron). Never logs an id.
// A corrupt file is quarantined and the defaults are used. A busy file (Windows lock) is never overwritten: the changes of the
// session stay in memory (`readOnly`) and are replayed on top of the file once it can be read (`save`, called by `flush` on quit).
import { readJsonDetailed, writeFileAtomic } from './atomicfile';
import type { ReadIO } from './atomicfile';

export type PluginPrefsData = { version: 1; disabled: string[]; order: string[]; muted: string[]; railOpen: boolean };

const MAX_ITEMS = 512;
const MAX_ID = 256;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
// Strings of a sane length, no duplicates, in order; anything else is dropped.
const clean = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= MAX_ID))].slice(0, MAX_ITEMS) : [];
const accept = (v: unknown): boolean => isObj(v) && v.version === 1 && ['disabled', 'order', 'muted'].every(k => Array.isArray(v[k]));

type Op = (d: PluginPrefsData) => void;

export class PluginPrefs {
  private data: PluginPrefsData = { version: 1, disabled: [], order: [], muted: [], railOpen: false };
  /** True when the file was busy for the whole retry: it is left alone, and this session's changes wait in memory. */
  readOnly = false;
  private pending: Op[] = [];
  private dirty = false;
  private fns: (() => void)[] = [];

  constructor(private readonly file: string, private readonly io?: ReadIO) {
    const r = readJsonDetailed(file, accept, io);
    if (r.status === 'busy') { this.readOnly = true; console.warn('plugin prefs: file busy, changes stay in memory this session'); }
    else if (r.status === 'ok') this.data = PluginPrefs.parse(r.value);
  }

  private static parse(v: unknown): PluginPrefsData {
    const o = v as Record<string, unknown>;
    return { version: 1, disabled: clean(o.disabled), order: clean(o.order), muted: clean(o.muted), railOpen: o.railOpen === true };
  }

  isDisabled(id: string): boolean { return this.data.disabled.includes(id); }
  isMuted(id: string): boolean { return this.data.muted.includes(id); }
  /** The saved tile order; registered-or-not does not matter here, the grid shows the registered ids in this order and appends the rest. */
  order(): string[] { return [...this.data.order]; }
  disabled(): string[] { return [...this.data.disabled]; }
  /** The plugin rail of the main window is open (wide, with names). */
  railOpen(): boolean { return this.data.railOpen; }

  setDisabled(id: string, on: boolean): void { this.apply(d => { d.disabled = toggle(d.disabled, id, on); }); }
  setMuted(id: string, on: boolean): void { this.apply(d => { d.muted = toggle(d.muted, id, on); }); }
  /** Keeps the strings of `ids` in their order without duplicates. */
  setOrder(ids: string[]): void { const next = clean(ids); this.apply(d => { d.order = next; }); }
  setRailOpen(on: boolean): void { this.apply(d => { d.railOpen = on; }); }
  /** Drops every trace of a plugin (an uninstall). */
  forget(id: string): void {
    this.apply(d => { d.disabled = toggle(d.disabled, id, false); d.muted = toggle(d.muted, id, false); d.order = d.order.filter(x => x !== id); });
  }

  onChange(fn: () => void): void { this.fns.push(fn); }

  /** Writes anything not yet on disk (the quit hook). */
  flush(): void { if (this.dirty) this.save(); }

  /** true when persisted. A read-only store reads the file again first: if it is readable now, this session's changes are replayed on it. */
  save(): boolean {
    if (this.readOnly) {
      const r = readJsonDetailed(this.file, accept, this.io);
      if (r.status === 'busy') return false;
      this.data = r.status === 'ok' ? PluginPrefs.parse(r.value) : { version: 1, disabled: [], order: [], muted: [], railOpen: false };
      for (const op of this.pending) op(this.data);
      this.pending = [];
      this.readOnly = false;
      for (const fn of this.fns) try { fn(); } catch { /* a listener must not stop the store */ }
    }
    try {
      writeFileAtomic(this.file, JSON.stringify(this.data, null, 2) + '\n');
      this.dirty = false;
      return true;
    } catch (e) {
      console.warn(`plugin prefs: saving failed (${(e as { code?: string })?.code ?? 'error'})`);
      this.dirty = true;
      return false;
    }
  }

  private apply(op: Op): void {
    const before = JSON.stringify(this.data);
    op(this.data);
    if (JSON.stringify(this.data) === before) return;
    if (this.readOnly) { this.pending.push(op); this.dirty = true; }
    else this.save();
    for (const fn of this.fns) try { fn(); } catch { /* a listener must not stop the store */ }
  }
}

function toggle(list: string[], id: string, on: boolean): string[] {
  const has = list.includes(id);
  if (on) return has ? list : [...list, id].slice(0, MAX_ITEMS);
  return has ? list.filter(x => x !== id) : list;
}
