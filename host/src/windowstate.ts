// Where the host's windows were last (windows.json) and where a window may open (pure placement rules, no Electron).
import * as path from 'node:path';
import * as fs from 'node:fs';
import type { DisplayInfo, Rect } from '@eve-cyno/plugin-api';
import { mostlyVisible } from './overlaygeom';
import { readJsonDetailed, writeFileAtomic, type ReadIO } from './atomicfile';
import { modeFor, type WidthMode } from './widthmode.gen';

export type WinSpot = { bounds: Rect; maximized?: boolean; pinned?: boolean; open?: boolean };
export { modeFor };
export type { WidthMode };

const MAX_COORD = 1_000_000;
const MAX_POPOUTS = 256;
const WRITE_DELAY_MS = 1000;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD;

function cleanSpot(v: unknown): WinSpot | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as Record<string, unknown>, b = o.bounds as Record<string, unknown> | undefined;
  if (typeof b !== 'object' || b === null || !num(b.x) || !num(b.y) || !num(b.width) || !num(b.height) || b.width < 1 || b.height < 1) return undefined;
  const s: WinSpot = { bounds: { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) } };
  for (const k of ['maximized', 'pinned', 'open'] as const) if (typeof o[k] === 'boolean') s[k] = o[k] as boolean;
  return s;
}

const hasShape = (v: unknown): boolean => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return o.version === 1 && (o.popouts === undefined || (typeof o.popouts === 'object' && o.popouts !== null && !Array.isArray(o.popouts)));
};

/** `<userData>/windows.json`: `{version: 1, main?, popouts}`. Writes are throttled to 1 s; `flush()` writes at once. */
export class WindowStateStore {
  private main_: WinSpot | undefined;
  private readonly popouts = new Map<string, WinSpot>();
  private timer: NodeJS.Timeout | undefined;
  private dirty = false;

  /** The file was locked when it was read (Windows): this session's spots are only the changes made since, and the file is read again before a write. */
  private unread = false;
  private mainTouched = false;
  private readonly touchedPopouts = new Set<string>();

  constructor(private readonly file: string, private readonly io?: ReadIO) {
    const r = readJsonDetailed(file, hasShape, io); // a corrupt file is moved aside and reads as empty
    if (r.status === 'busy') { this.unread = true; console.warn('windowstate: file busy, spots stay in memory until it can be read'); }
    if (r.status === 'ok') this.adopt(r.value);
  }

  private adopt(value: unknown): void {
    const o = value as { main?: unknown; popouts?: Record<string, unknown> };
    this.main_ = cleanSpot(o.main);
    for (const [id, v] of Object.entries(o.popouts ?? {}).slice(0, MAX_POPOUTS)) { const s = cleanSpot(v); if (s) this.popouts.set(id, s); }
  }

  main(): WinSpot | undefined { return this.main_; }
  setMain(s: WinSpot): void { this.main_ = s; this.mainTouched = true; this.touch(); }
  popout(id: string): WinSpot | undefined { return this.popouts.get(id); }
  /** The plugins whose pop-out was open when the spot was last saved (they reopen at start). */
  openPopouts(): string[] { return [...this.popouts].filter(([id, s]) => s.open === true && !id.startsWith('view:')).map(([id]) => id); }
  /** The host view windows (`view:<name>`, the overview's own window) that were open when the spot was last saved; they reopen at start too. */
  openViews(): string[] { return [...this.popouts].filter(([id, s]) => s.open === true && id.startsWith('view:')).map(([id]) => id); }
  setPopout(id: string, s: WinSpot | null): void {
    if (s === null) this.popouts.delete(id); else this.popouts.set(id, s);
    this.touchedPopouts.add(id);
    this.touch();
  }

  flush(): boolean {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    if (!this.dirty) return true;
    if (this.unread && !this.reread()) { console.warn('windowstate: file still busy, not written'); return false; }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileAtomic(this.file, JSON.stringify({ version: 1, ...(this.main_ ? { main: this.main_ } : {}), popouts: Object.fromEntries(this.popouts) }));
      this.dirty = false;
      return true;
    } catch (e) { console.warn(`windowstate: write failed (${(e as NodeJS.ErrnoException)?.code ?? 'error'})`); return false; }
  }

  /** Reads the locked file again: its spots first, then this session's changes over them. False while it is still locked (nothing is written). */
  private reread(): boolean {
    const r = readJsonDetailed(this.file, hasShape, this.io);
    if (r.status === 'busy') return false;
    const mine = new Map(this.popouts), main = this.main_;
    this.popouts.clear(); this.main_ = undefined;
    if (r.status === 'ok') this.adopt(r.value);
    if (this.mainTouched) this.main_ = main;
    for (const id of this.touchedPopouts) { const s = mine.get(id); if (s) this.popouts.set(id, s); else this.popouts.delete(id); }
    this.unread = false; this.mainTouched = false; this.touchedPopouts.clear();
    return true;
  }

  private touch(): void {
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; this.flush(); }, WRITE_DELAY_MS);
    this.timer.unref();
  }
}

const overlapArea = (a: Rect, b: Rect): number => {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x), h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
};

/** The display `bounds` lies on most (by work area); undefined when it touches none. */
export function displayOf(bounds: Rect, displays: DisplayInfo[]): DisplayInfo | undefined {
  let best: DisplayInfo | undefined, area = 0;
  for (const d of displays) { const a = overlapArea(bounds, d.workArea); if (a > area) { area = a; best = d; } }
  return best;
}

/**
 * Where a window opens. A saved spot is kept only when at least half of it lies on one display; its size is clamped to that
 * display's work area (and never below `min`) first, and it is then moved fully inside the work area. Otherwise the fallback size is centred on
 * the fallback display. The result is never smaller than `min`.
 */
export function placeWindow(
  saved: Rect | undefined, displays: DisplayInfo[],
  fallback: { display: DisplayInfo; size: { width: number; height: number } }, min: { width: number; height: number },
): Rect {
  const fit = (size: { width: number; height: number }, area: Rect): { width: number; height: number } =>
    ({ width: Math.max(min.width, Math.min(size.width, area.width)), height: Math.max(min.height, Math.min(size.height, area.height)) });
  const place = (size: { width: number; height: number }, area: Rect, at?: { x: number; y: number }): Rect => {
    const s = fit(size, area);
    const x = at ? Math.min(Math.max(at.x, area.x), area.x + area.width - s.width) : area.x + Math.round((area.width - s.width) / 2);
    const y = at ? Math.min(Math.max(at.y, area.y), area.y + area.height - s.height) : area.y + Math.round((area.height - s.height) / 2);
    // Last step: when `min` exceeds the area the window overhangs on the right/bottom, never above or left of it (the drag region stays reachable).
    return { x: Math.max(area.x, x), y: Math.max(area.y, y), ...s };
  };
  if (saved && saved.width > 0 && saved.height > 0) {
    // The spot is judged at the size it will get: an oversized window that fits the display once clamped is still a good spot.
    const best = [...displays].sort((x, y) => overlapArea(saved, y.workArea) - overlapArea(saved, x.workArea))[0];
    if (best && overlapArea(saved, best.workArea) > 0) {
      const size = fit(saved, best.workArea);
      if (mostlyVisible({ x: saved.x, y: saved.y, ...size }, displays)) return place(size, best.workArea, saved);
    }
  }
  return place(fallback.size, fallback.display.workArea);
}
