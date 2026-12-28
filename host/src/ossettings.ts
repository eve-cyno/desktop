// Host-level OS settings (not a plugin's): what the window features need from the user. Persisted as <userData>/os-settings.json.
// Pure (no Electron). An invalid patch is `bad_params`; a corrupt file is quarantined and the defaults are used.
import { coded } from './errors';
import { MAX_EXTRA_CLASSES, classRefusal } from './windowclasses.gen';
import { readJsonDetailed, writeFileAtomic, type ReadIO } from './atomicfile';

/** The monitor the user chose for toasts: remembered by id, and by name and size for when the id changes. `label` is the name the Notifications page showed. */
/** The chosen monitor: `n` is the number it had when it was chosen (the page names an unplugged monitor by it); absent in files from before. */
export type ToastMonitor = { id: number; label: string; width: number; height: number; n?: number };
export const TOAST_SCREENS = ['game', 'main', 'monitor'] as const;
export const TOAST_CORNERS = ['tl', 'tr', 'bl', 'br'] as const;
export type OsSettingsData = {
  closeToTray: boolean; startHidden: boolean; hotkeyPath: 'auto' | 'x11' | 'portal'; extraWindowClasses: string[];
  /** Where toasts show: the game's display, the main window's, or a chosen monitor; and the corner of it. */
  toastScreen: typeof TOAST_SCREENS[number]; toastMonitor: ToastMonitor | null; toastCorner: typeof TOAST_CORNERS[number];
  /** "Item images" (API 1.34.0 `images.typeIcon`): the host may fetch item pictures from images.evetech.net. Off: no request; saved pictures still show. */
  itemImages: boolean;
};
export const OS_DEFAULTS: OsSettingsData = {
  closeToTray: true, startHidden: false, hotkeyPath: 'auto', extraWindowClasses: [], toastScreen: 'game', toastMonitor: null, toastCorner: 'br', itemImages: true,
};
const MAX_LABEL = 200;
const MAX_PX = 100_000;

const HOTKEY_PATHS = ['auto', 'x11', 'portal'];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (m: string) => coded('bad_params', m);

/** Checks the fields present in `p` (a patch or a whole file) and returns them in a fresh object; throws `bad_params`. */
export function cleanPatch(p: unknown): Partial<OsSettingsData> {
  if (!isObj(p)) throw bad('settings must be an object');
  const out: Partial<OsSettingsData> = {};
  for (const k of ['closeToTray', 'startHidden', 'itemImages'] as const) {
    if (p[k] === undefined) continue;
    if (typeof p[k] !== 'boolean') throw bad(`${k} must be a boolean`);
    out[k] = p[k];
  }
  if (p.hotkeyPath !== undefined) {
    if (typeof p.hotkeyPath !== 'string' || !HOTKEY_PATHS.includes(p.hotkeyPath)) throw bad('hotkeyPath must be auto, x11 or portal');
    out.hotkeyPath = p.hotkeyPath as OsSettingsData['hotkeyPath'];
  }
  if (p.extraWindowClasses !== undefined) {
    const l = p.extraWindowClasses;
    if (!Array.isArray(l) || !l.every(x => typeof x === 'string')) throw bad('extraWindowClasses must be a list of strings');
    if (l.length > MAX_EXTRA_CLASSES) throw bad(`at most ${MAX_EXTRA_CLASSES} extra window classes`);
    for (const c of l as string[]) {
      const why = classRefusal([], c);
      if (why === 'pattern') throw bad('invalid extra window class');
      if (why === 'eve') throw bad('extra window class is an EVE class');
    }
    out.extraWindowClasses = [...l as string[]];
  }
  if (p.toastScreen !== undefined) {
    if (typeof p.toastScreen !== 'string' || !(TOAST_SCREENS as readonly string[]).includes(p.toastScreen)) throw bad('toastScreen must be game, main or monitor');
    out.toastScreen = p.toastScreen as OsSettingsData['toastScreen'];
  }
  if (p.toastCorner !== undefined) {
    if (typeof p.toastCorner !== 'string' || !(TOAST_CORNERS as readonly string[]).includes(p.toastCorner)) throw bad('toastCorner must be tl, tr, bl or br');
    out.toastCorner = p.toastCorner as OsSettingsData['toastCorner'];
  }
  if (p.toastMonitor !== undefined) {
    const m = p.toastMonitor;
    if (m === null) out.toastMonitor = null;
    else {
      const px = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= MAX_PX;
      if (!isObj(m) || typeof m.id !== 'number' || !Number.isInteger(m.id) || m.id < 0 || typeof m.label !== 'string' || m.label.length > MAX_LABEL || !px(m.width) || !px(m.height)) {
        throw bad('toastMonitor must be null or {id, label, width, height}');
      }
      if (m.n !== undefined && !(typeof m.n === 'number' && Number.isInteger(m.n) && m.n >= 1 && m.n <= 1000)) throw bad('toastMonitor.n must be a whole number from 1');
      out.toastMonitor = { id: m.id, label: m.label, width: m.width, height: m.height, ...(m.n !== undefined ? { n: m.n } : {}) };
    }
  }
  return out;
}

/** How often a locked file (Windows) is read again until it can be. */
export const OS_RECHECK_MS = 5_000;
export type Later = (fn: () => void, ms: number) => () => void;
const realLater: Later = (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); };

export class OsSettings {
  private data: OsSettingsData = { ...OS_DEFAULTS, extraWindowClasses: [] };
  private listeners: ((s: OsSettingsData) => void)[] = [];
  /** The last read found the file locked (Windows): `data` holds the defaults, not the user's values, and the file is not ours to overwrite. */
  private unread = false;
  /** Changes made and not yet in the file (the file was locked, or the write failed): written over the file's own values, cleared only after a write succeeded. */
  private pending: Partial<OsSettingsData> = {};
  private cancel: (() => void) | null = null;

  constructor(private file: string, private readonly io?: ReadIO, private readonly later: Later = realLater) {}

  /** Reads the file. Missing: the defaults. Busy: the defaults in memory, and the file is read again on a timer. Unparseable or invalid: moved aside (`.corrupt-<time>`) and the defaults. */
  load(): void {
    this.data = { ...OS_DEFAULTS, extraWindowClasses: [] };
    this.pending = {};
    const r = this.read();
    this.unread = r.status === 'busy';
    if (r.status === 'ok') this.data = { ...this.data, ...cleanPatch(r.value) };
    if (this.unread) this.arm();
  }

  private read() { return readJsonDetailed(this.file, v => { try { cleanPatch(v); return true; } catch { return false; } }, this.io); }

  private arm(): void {
    if (this.cancel) return;
    this.cancel = this.later(() => { this.cancel = null; this.tick(); }, OS_RECHECK_MS);
  }

  /** Stops the timer (and tries once more to write what waits). */
  dispose(): void { this.flush(); this.cancel?.(); this.cancel = null; }

  /** The quit: one more try to read a locked file and to write what waits. Never throws. */
  flush(): void { try { if (this.unread && !this.recover()) return; this.persist(); } catch (e) { console.warn(`os settings: not saved at quit (${(e as { code?: string } | null)?.code ?? 'error'})`); } }

  /** Locked, then readable: the file's values with the changes made meanwhile on top; the listeners hear it. False while still locked (a new timer is set). */
  private recover(): boolean {
    const r = this.read();
    if (r.status === 'busy') { console.warn('os settings: file busy, changes stay in memory until it can be read'); this.arm(); return false; }
    const before = JSON.stringify(this.data);
    this.data = { ...OS_DEFAULTS, extraWindowClasses: [], ...(r.status === 'ok' ? cleanPatch(r.value) : {}), ...this.pending };
    this.unread = false;
    if (JSON.stringify(this.data) !== before) for (const fn of this.listeners) fn(this.get());
    return true;
  }

  private persist(): void {
    if (Object.keys(this.pending).length === 0) return;
    try { writeFileAtomic(this.file, JSON.stringify(this.data, null, 2) + '\n'); } catch (e) { this.arm(); throw e; }
    this.pending = {}; // only now: a failed write keeps them for the next try
  }

  private tick(): void {
    try { if (this.unread && !this.recover()) return; this.persist(); } catch (e) { console.warn(`os settings: not saved (${(e as { code?: string } | null)?.code ?? 'error'}), tried again later`); }
  }

  get(): OsSettingsData { return { ...this.data, extraWindowClasses: [...this.data.extraWindowClasses], toastMonitor: this.data.toastMonitor ? { ...this.data.toastMonitor } : null }; }

  /** Applies the fields of `patch` (all or nothing), writes the file and calls the listeners when something changed. While the file is locked
   *  the change lives in memory and is saved when it can be read; a whole list (`extraWindowClasses`) is refused then, since the saved one is unknown. */
  set(patch: Partial<OsSettingsData>): void {
    const clean = cleanPatch(patch);
    // A whole list is built from the defaults while the file is unread; the lock may have ended before the timer fired, so recover() inside set()
    // would let the list replace the saved one. Refuse first; tick() reads and writes what waits (otherwise the other pending changes lose their timer).
    if (this.unread && clean.extraWindowClasses !== undefined) { this.tick(); throw coded('unavailable', 'the saved window classes cannot be read yet'); }
    if (this.unread && !this.recover()) {
      this.pending = { ...this.pending, ...clean };
      this.data = { ...this.data, ...clean };
      for (const fn of this.listeners) fn(this.get());
      return;
    }
    const next: OsSettingsData = { ...this.data, ...clean };
    const waits = Object.keys(this.pending).length > 0;
    if (!waits && JSON.stringify(next) === JSON.stringify(this.data)) return;
    const had = this.pending, prev = this.data;
    this.pending = { ...this.pending, ...clean };
    this.data = next;
    try { this.persist(); } catch (e) { this.pending = had; this.data = prev; throw e; } // all or nothing: what waited before still waits
    for (const fn of this.listeners) fn(this.get());
  }

  onChange(fn: (s: OsSettingsData) => void): void { this.listeners.push(fn); }
}
