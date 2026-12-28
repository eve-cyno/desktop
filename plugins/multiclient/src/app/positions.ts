// Row 53: save and restore the positions of the EVE client windows, on a user act only (a click in the main page, or the Restore hotkey).
// The one call to windows.setBounds is in restore(), which has no await before it; nothing else in the plugin calls it (test/positions.test.ts pins that).
// The saved rectangles are per install (storage key K.positions), never part of a profile: switching profiles, loading a profile file or a backup neither carries nor uses them.
import type { StorageNamespace, WindowBoundsItem, WindowBoundsResult, WindowInfo, WindowMoveSupport, WindowsNamespace } from '@eve-cyno/plugin-api';
import { isCharKey } from '../logic/ids.js';
import { POSITIONS_COPY, positionsLines, type PositionsLine } from '../logic/settingstext.js';
import { K } from '../logic/storekeys.js';
import type { CharKey, Rect } from '../logic/types.js';

export interface SavedPositions { v: 1; savedAt: number; rects: Record<CharKey, Rect> }
export type Support = 'unknown' | 'yes' | 'wayland' | 'platform';

export interface PositionsDeps {
  eve: { windows: Pick<WindowsNamespace, 'setBounds' | 'moveSupport'>; storage: Pick<StorageNamespace, 'get' | 'set'> };
  /** The window list the app last heard of (memory: a click never waits for the host). */
  list(): readonly WindowInfo[];
  now(): number;
  /** A monotonic clock in ms (default `performance.now`) for the repeat guard: a wall-clock step (NTP, a manual change) must not open or shut it. */
  mono?(): number;
  /** The shown state changed. */
  changed(): void;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const validRect = (r: unknown): r is Rect => typeof r === 'object' && r !== null && finite((r as Rect).x) && finite((r as Rect).y) && finite((r as Rect).width) && finite((r as Rect).height) && (r as Rect).width > 0 && (r as Rect).height > 0;
function parseSaved(raw: unknown): SavedPositions | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as { v?: unknown; savedAt?: unknown; rects?: unknown };
  if (o.v !== 1 || !finite(o.savedAt) || typeof o.rects !== 'object' || o.rects === null) return null;
  const rects: Record<CharKey, Rect> = {};
  for (const [k, r] of Object.entries(o.rects)) {
    if (!isCharKey(k) || !validRect(r)) return null;
    rects[k] = { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  return Object.keys(rects).length === 0 ? null : { v: 1, savedAt: o.savedAt, rects };
}

export class Positions {
  private data: SavedPositions | null = null;
  private sup: Support = 'unknown';
  private supFailed = false; // the support answer came from a catch (a transient error), not from the host
  private res: PositionsLine[] = [];
  private busyNow = false;
  private lastAct = -Infinity;
  constructor(private d: PositionsDeps) {}

  /** Reads the saved key and asks `moveSupport()` once; both answers are kept. Moves nothing. */
  async load(): Promise<void> {
    try { this.data = parseSaved(await this.d.eve.storage.get({ key: K.positions })); } catch { this.data = null; }
    await this.askSupport();
    this.d.changed();
  }
  private async askSupport(): Promise<void> {
    try {
      const s: WindowMoveSupport = await this.d.eve.windows.moveSupport();
      this.sup = s.supported ? 'yes' : s.why === 'wayland' ? 'wayland' : 'platform';
      this.supFailed = false;
    } catch { this.sup = 'platform'; this.supFailed = true; }
  }
  /** When the view opens: a support answer that came from a failed call is asked again (one transient error must not disable Restore for the session). A real answer is kept. */
  async recheckSupport(): Promise<void> {
    if (!this.supFailed) return;
    await this.askSupport();
    if (!this.supFailed) this.d.changed();
  }

  saved(): { count: number; at: number } | null { return this.data === null ? null : { count: Object.keys(this.data.rects).length, at: this.data.savedAt }; }
  support(): Support { return this.sup; }
  /** Restore needs something saved and a host that says it moves windows. */
  canRestore(): boolean { return this.data !== null && this.sup === 'yes'; }
  /** The lines of the last Restore, or the unavailable line (shown from the start, not after a press). */
  lines(): readonly PositionsLine[] { return this.res; }
  signature(): string { return JSON.stringify([this.data, this.sup, this.res]); }

  /** Saves the outer rectangles of the listed client windows that have a key and are not minimized. Reads the list only: no gesture, no window moves.
   *  Nothing to save keeps the old save. The memory copy is replaced at once; the write follows. */
  async save(): Promise<boolean> {
    const rects: Record<CharKey, Rect> = {};
    for (const w of this.d.list()) if (w.kind === 'client' && w.key !== null && isCharKey(w.key) && !w.minimized && validRect(w.bounds)) rects[w.key] = { x: w.bounds.x, y: w.bounds.y, width: w.bounds.width, height: w.bounds.height };
    if (Object.keys(rects).length === 0) return false;
    const data: SavedPositions = { v: 1, savedAt: this.d.now(), rects };
    this.data = data;
    this.res = [];
    this.d.changed();
    try { await this.d.eve.storage.set({ key: K.positions, value: data }); } catch { return false; }
    return true;
  }

  /** The one call. Runs in the click or hotkey handler with no await before `setBounds`: the host's gesture credit is at most 1 s old and a call after an await could outlast it.
   *  An activation less than 1000 ms after the previous activation (a call or an ignored one) is ignored; exactly 1000 ms later is allowed. An ignored one restarts the wait,
   *  so a held Enter (a repeat every few hundred ms, no credit) never ends in a second call: the guard opens after 1 s of quiet. Uses the saved rectangles of the clients that are listed now (by key); a saved client that is not listed counts as closed. Returns whether a call was made. */
  restore(): boolean {
    const data = this.data;
    if (data === null || this.sup !== 'yes') return false;
    const t = (this.d.mono ?? (() => performance.now()))();
    const ignored = this.busyNow || t - this.lastAct < 1000;
    this.lastAct = t;
    if (ignored) return false;
    const items: WindowBoundsItem[] = [];
    const seen = new Set<CharKey>();
    for (const w of this.d.list()) {
      if (w.kind !== 'client' || w.key === null || seen.has(w.key)) continue;
      const r = data.rects[w.key];
      if (r === undefined) continue;
      seen.add(w.key);
      items.push({ id: w.id, bounds: { ...r } });
    }
    const total = Object.keys(data.rects).length;
    const missing = total - items.length;
    if (items.length === 0) { this.res = positionsLines(total, missing, []); this.d.changed(); return false; }
    this.busyNow = true;
    let call: Promise<WindowBoundsResult[]>;
    try { call = this.d.eve.windows.setBounds({ items }); } catch (e) { call = Promise.reject(e); }
    void call.then((r) => { this.res = positionsLines(total, missing, r); }, () => { this.res = [{ state: 'partial', text: POSITIONS_COPY.failed }]; })
      .finally(() => { this.busyNow = false; this.d.changed(); });
    return true;
  }
}
