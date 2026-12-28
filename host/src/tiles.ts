// The tile summary of each plugin (tile API v2): validated and cut to the limits, applied at most once per 2 s per
// plugin (later updates inside the window are coalesced; the newest wins at the window's end) and persisted in
// <userData>/tiles.json. Pure Node (no Electron).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { coded } from './errors';
import { readJsonDetailed, writeFileAtomic } from './atomicfile';
import { isDisplayText } from './manifest';
import type { TileSummary } from '../shared/hostui';

export type { TileSummary };
export const SEVERITIES = ['normal', 'attention', 'alert'] as const;
export const MAX_TITLE = 40;
export const MAX_LINES = 3;
export const MAX_LINE = 60;
export const MAX_BADGE = 8;
export const APPLY_WINDOW_MS = 2000;
export const WRITE_DELAY_MS = 5000;
const MAX_ENTRIES = 512;
const RAW_MAX = 1024; // what a plugin may send before the cut; the display rule still applies to all of it

/** Cuts `s` to `max` code points: a longer text keeps `max - 1` code points and ends with U+2026. Never splits a surrogate pair. */
export function cut(s: string, max: number): string {
  const cps = Array.from(s);
  return cps.length <= max ? s : cps.slice(0, Math.max(0, max - 1)).join('') + '…';
}

export type Timers = { set(fn: () => void, ms: number): unknown; clear(h: unknown): void };
const realTimers: Timers = {
  set(fn, ms) { const t = setTimeout(fn, ms); t.unref(); return t; },
  clear(h) { clearTimeout(h as NodeJS.Timeout); },
};

type Clean = { title?: string; lines: string[]; severity: TileSummary['severity']; badge?: string };
type Slot = { lastApplied: number; pending?: Clean; timer?: unknown };

const bad = (m: string) => coded('bad_params', m);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function text(what: string, v: unknown, max: number): string {
  if (!isDisplayText(v, RAW_MAX)) throw bad(`${what} must be 1-${RAW_MAX} printable characters on one line`);
  return cut(v, max);
}

/** Validates a plugin's params and cuts the texts to their limits; throws `bad_params`. */
function clean(p: { title?: unknown; lines?: unknown; severity?: unknown; badge?: unknown }): Clean {
  const out: Clean = { lines: [], severity: 'normal' };
  if (p.title !== undefined) out.title = text('title', p.title, MAX_TITLE);
  if (p.lines !== undefined) {
    if (!Array.isArray(p.lines)) throw bad('lines must be a list of strings');
    if (p.lines.length > MAX_LINES) throw bad(`at most ${MAX_LINES} lines`);
    out.lines = p.lines.map(l => text('a line', l, MAX_LINE));
  }
  if (p.severity !== undefined) {
    if (typeof p.severity !== 'string' || !(SEVERITIES as readonly string[]).includes(p.severity)) throw bad('severity must be normal, attention or alert');
    out.severity = p.severity as Clean['severity'];
  }
  if (p.badge !== undefined) out.badge = text('badge', p.badge, MAX_BADGE);
  return out;
}

// A persisted entry is trusted for its shape only: texts are cut again, anything else makes the entry unreadable.
function readEntry(v: unknown): TileSummary | undefined {
  if (!isObj(v) || typeof v.asOf !== 'string' || v.asOf.length > 40 || !Array.isArray(v.lines) || v.lines.length > MAX_LINES) return undefined;
  if (typeof v.severity !== 'string' || !(SEVERITIES as readonly string[]).includes(v.severity)) return undefined;
  const str = (x: unknown) => typeof x === 'string' ? x : undefined;
  if (!v.lines.every(l => typeof l === 'string') || (v.title !== undefined && str(v.title) === undefined) || (v.badge !== undefined && str(v.badge) === undefined)) return undefined;
  return {
    ...(v.title !== undefined ? { title: cut(v.title as string, MAX_TITLE) } : {}),
    lines: (v.lines as string[]).map(l => cut(l, MAX_LINE)),
    severity: v.severity as TileSummary['severity'],
    ...(v.badge !== undefined ? { badge: cut(v.badge as string, MAX_BADGE) } : {}),
    asOf: v.asOf,
  };
}

export class TileStore {
  private tiles = new Map<string, TileSummary>();
  private slots = new Map<string, Slot>();
  private listeners: ((pluginId: string) => void)[] = [];
  private now: () => number;
  private timers: Timers;
  private dirty = false;
  private writeTimer: unknown;
  private readOnly = false;

  /** `file` is `<userData>/tiles.json`; an empty path keeps everything in memory. */
  constructor(private readonly file: string, opts: { now?: () => number; timers?: Timers } = {}) {
    this.now = opts.now ?? Date.now;
    this.timers = opts.timers ?? realTimers;
    if (!file) return;
    const r = readJsonDetailed(file, v => isObj(v) && v.version === 1 && isObj(v.tiles)); // a corrupt file is moved aside
    if (r.status === 'busy') { this.readOnly = true; return; } // a locked file is left alone: nothing is written this session
    if (r.status !== 'ok') return;
    for (const [id, v] of Object.entries((r.value as { tiles: Record<string, unknown> }).tiles).slice(0, MAX_ENTRIES)) {
      const t = readEntry(v);
      if (t && id !== '__proto__') this.tiles.set(id, t);
    }
  }

  /**
   * A plugin's update. Validates and cuts (`bad_params` on bad input), then applies it at once when the plugin's last
   * applied update is at least 2 s old, else keeps it as the pending value: the newest pending value is applied when the window ends.
   */
  set(pluginId: string, p: { title?: string; lines?: string[]; severity?: string; badge?: string }): void {
    const c = clean(p);
    const slot = this.slots.get(pluginId) ?? { lastApplied: -Infinity };
    this.slots.set(pluginId, slot);
    const wait = slot.lastApplied + APPLY_WINDOW_MS - this.now();
    if (wait <= 0 && slot.timer === undefined) { this.apply(pluginId, slot, c); return; }
    slot.pending = c;
    if (slot.timer === undefined) slot.timer = this.timers.set(() => this.release(pluginId), Math.max(0, wait));
  }

  get(pluginId: string): TileSummary | undefined {
    const t = this.tiles.get(pluginId);
    return t ? structuredClone(t) : undefined;
  }

  /** Removes the plugin's summary (and its pending update) from memory and from the file. */
  forget(pluginId: string): void {
    const slot = this.slots.get(pluginId);
    if (slot?.timer !== undefined) this.timers.clear(slot.timer);
    this.slots.delete(pluginId);
    if (!this.tiles.delete(pluginId)) return;
    this.touch();
    this.notify(pluginId);
  }

  /** `fn` runs once per applied value and once when a summary is forgotten, with the plugin id. */
  onChange(fn: (pluginId: string) => void): void { this.listeners.push(fn); }

  /** Applies every pending update and writes the file now (app quit). Never throws. */
  flush(): boolean {
    for (const id of [...this.slots.keys()]) this.release(id);
    return this.write();
  }

  // Writes the file when something changed. Never applies a pending update: that happens at the end of its own window.
  private write(): boolean {
    if (this.writeTimer !== undefined) { this.timers.clear(this.writeTimer); this.writeTimer = undefined; }
    if (!this.dirty || !this.file) return true;
    if (this.readOnly) return false;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileAtomic(this.file, JSON.stringify({ version: 1, tiles: Object.fromEntries(this.tiles) }));
      this.dirty = false;
      return true;
    } catch (e) { console.warn(`tiles: write failed (${(e as NodeJS.ErrnoException)?.code ?? 'error'})`); return false; }
  }

  private release(pluginId: string): void {
    const slot = this.slots.get(pluginId);
    if (!slot) return;
    if (slot.timer !== undefined) { this.timers.clear(slot.timer); slot.timer = undefined; }
    const c = slot.pending;
    slot.pending = undefined;
    if (c) this.apply(pluginId, slot, c);
  }

  private apply(pluginId: string, slot: Slot, c: Clean): void {
    const now = this.now();
    slot.lastApplied = now;
    this.tiles.set(pluginId, {
      ...(c.title !== undefined ? { title: c.title } : {}), lines: c.lines, severity: c.severity,
      ...(c.badge !== undefined ? { badge: c.badge } : {}), asOf: new Date(now).toISOString(),
    });
    this.touch();
    this.notify(pluginId);
  }

  private notify(pluginId: string): void {
    for (const fn of [...this.listeners]) { try { fn(pluginId); } catch { /* a listener must not stop the others */ } }
  }

  private touch(): void {
    this.dirty = true;
    if (this.writeTimer !== undefined || !this.file) return;
    this.writeTimer = this.timers.set(() => { this.writeTimer = undefined; this.write(); }, WRITE_DELAY_MS);
  }
}
