// The main page's logic: it owns the game-log subscription (which holds the plugin awake), one room detector per character key, the
// storage, the New room hotkey and the one overlay window. The overlay page only draws what this posts on the bus. The host and the DOM
// come in through MainDeps, so the tests run the whole page against fakes; main.ts is the thin entry that hands over the real ones.
// Privacy: events pass the edge (logic/edge.ts) and become type ids and times; no entity, weapon text or key is kept, posted,
// stored, drawn or printed here, and the page never prints.
import type { DisplayInfo, GameEventBatch, GamelogNamespace, HotkeyResult, HotkeysNamespace, OverlaysNamespace, Rect, ThemeInfo, ThemeNamespace, WindowsNamespace } from '@eve-cyno/plugin-api';
import type { Grip, Scheme, ToMain, ToOverlay } from '../logic/bus.js';
import { isToMain } from '../logic/bus.js';
import { createDetector, type Detector } from '../logic/detector.js';
import { fromBatch, newCounters } from '../logic/edge.js';
import { pickDisplay, placeOverlay, toPlace } from '../logic/geometry.js';
import { isChord, type Anchor } from '../logic/settings.js';
import { Store, type StorageLike } from '../logic/store.js';
import { themeVars } from '../logic/theme.js';
import { hudModel, pickSubject, pressNewRoom, type HudModel } from '../logic/view.js';
import { familyNotes } from '../tables/families.js';
import { npc } from '../tables/tables.js';
import { MainView, detailRows, type Actions, type HotkeyState, type NumberField } from './mainview.js';

/** The host namespaces the main page uses; `EveCyno` fits. */
export interface MainHost {
  storage: StorageLike;
  theme: Pick<ThemeNamespace, 'get' | 'onChanged'>;
  gamelog?: Pick<GamelogNamespace, 'subscribe' | 'characters' | 'onEvents'>;
  overlays?: Pick<OverlaysNamespace, 'create' | 'setBounds' | 'update' | 'onMoved' | 'onClosed'>;
  /** Only the display list is read (the work area); never a window list. */
  windows?: Pick<WindowsNamespace, 'displays'>;
  hotkeys?: Pick<HotkeysNamespace, 'register' | 'onPressed'>;
}

export interface Channel {
  postMessage(m: unknown): void;
  onmessage: ((e: MessageEvent) => void) | null;
}

/** The timeouts of the number fields' debounce and of the log retry; the plugin has no interval (no tick). */
export interface AppTimers {
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

/** While the game log lists no character, it is asked again this often for the first LOG_RETRY_FAST_TRIES tries, then every LOG_RETRY_SLOW_MS (EVE closed for hours); one timeout at a time, never an interval; it stops at the first character. */
export const LOG_RETRY_MS = 5000;
export const LOG_RETRY_FAST_TRIES = 6;
export const LOG_RETRY_SLOW_MS = 60_000;

export interface MainDeps {
  host: MainHost;
  doc: Document;
  /** The `.ab-pg` element. */
  root: HTMLElement;
  channel: Channel;
  timers: AppTimers;
  /** The clock of the drag's rate cap (ms). */
  now: () => number;
}

/** During a drag, setBounds goes out at most once per this many ms (about 30 per second), and never while one is in flight. */
export const DRAG_RATE_MS = 33;
/** A drag with no message for this long ends as if its end came (the overlay lost the pointer). */
export const DRAG_STALE_MS = 10_000;
/** Move mode with no drag message for this long ends by itself, so the overlay never stays clickable by mistake. */
export const MOVE_IDLE_MS = 60_000;
/** The longest endDrag and endMove wait for a setBounds call that has not settled. */
export const SETTLE_MS = 2_000;
/** The waits before each retry of the click-through restore (the host rate-limits a plugin's overlay calls). */
export const RESTORE_BACKOFF_MS: readonly number[] = [250, 750, 2_000];
/** The width range of the Size field (logic/settings.ts). */
const WIDTH_MIN = 340, WIDTH_MAX = 560;
/** A number field waits this long after the last key before it is applied. */
export const DEBOUNCE_MS = 400;
/** The first guess of the overlay's content height, until the overlay page reports its own. */
const FIRST_HEIGHT = 120;
/** At most this many detectors (a key is an HMAC per character: far fewer exist). */
const MAX_KEYS = 64;
const HOTKEY_ID = 'new-room';
const HOTKEY_LABEL = 'Abyss Overlay: New room';

/** The edge the width grip sits on: the one away from the anchored corner. */
const gripOf = (a: Anchor): Grip => (a === 'tr' || a === 'br' ? 'left' : 'right');
const clampN = (n: number, lo: number, hi: number): number => Math.min(Math.max(n, lo), Math.max(lo, hi));
const contains = (r: Rect, x: number, y: number): boolean => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
const overlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

/** One drag of the edit frame: where it started, the rect then, and the newest rect wanted. */
interface Drag {
  what: 'move' | 'width';
  p0: { x: number; y: number };
  r0: Rect;
  /** The width grip's edge at the start. */
  grip: Grip;
  /** The newest pointer position, null until the first move. */
  ptr: { x: number; y: number } | null;
  /** The displays, read once at the start (and again on an onMoved); null until that read answers. */
  list: DisplayInfo[] | null;
  ready: Promise<void>;
  /** The display the newest want lies on. */
  target: DisplayInfo | undefined;
  /** The newest rect not yet sent. */
  want: Rect | null;
  /** A setBounds went out during this drag. */
  moved: boolean;
  ending: boolean;
}

const sameRect = (a: Rect | null, b: Rect): boolean => a !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** The room a "the batch dropped lines" mark belongs to: the mark ends with the room (a new room is not marked). */
interface PartialMark { key: string; runIndex: number; roomN: number; openedT: number }

export class MainApp {
  readonly store: Store;
  readonly view: MainView;
  private readonly detectors = new Map<string, Detector>();
  private readonly counters = newCounters();
  private logFound = false;
  private scheme: Scheme = 'dark';
  private overlayId: number | null = null;
  private overlayState: 'on' | 'off' | 'unavailable' = 'on';
  private contentH = FIRST_HEIGHT;
  private placed: Rect | null = null;
  private placing = 0;
  private partial: PartialMark | null = null;
  private hotkey: HotkeyState | null = null;
  private regSeq = 0;
  /** True while the registered binding is released for a recording: the next chord action or the end of the recording registers the set again. */
  private released = false;
  /** The last hud message posted, as text: a state that did not change posts nothing. */
  private lastHud = '';
  /** Move mode: the overlay is not click-through and shows its edit frame. */
  private moving = false;
  private moveBusy = false;
  /** The click-through restore is running, or failed and waits for a retry: the button still reads Done moving. */
  private ctPending = false;
  /** The last click-through change failed: the Move field shows the error line. */
  private ctError = false;
  private restoring = false;
  /** endMove is running (the drag end, the restore): a second press neither ends nor starts move mode. */
  private ending = false;
  private drag: Drag | null = null;
  /** The setBounds call of the drag in flight. */
  private sending: Promise<void> | null = null;
  private lastSend = -Infinity;
  private pumpT: number | null = null;
  private staleT: number | null = null;
  private idleT: number | null = null;
  private readonly debounce = new Map<NumberField, number>();

  constructor(private readonly d: MainDeps, store: Store) {
    this.store = store;
    this.view = new MainView(d.doc, d.root, this.actions());
  }

  /** The state the app starts in: everything wired, nothing read yet. Never rejects. */
  async start(): Promise<void> {
    const d = this.d, h = d.host;
    d.channel.onmessage = (e) => { this.onBus(e.data); };
    this.renderView();
    try {
      const t = await h.theme.get();
      this.applyTheme(t);
      h.theme.onChanged((x) => { this.applyTheme(x); });
    } catch { /* no theme: the stylesheet's own fallbacks stay */ }
    if (h.hotkeys !== undefined) h.hotkeys.onPressed((e) => { if (this.view.recording) return; /* the recording owns the keys */ if (e?.id === HOTKEY_ID) this.pressNew(); });
    if (h.gamelog !== undefined) {
      h.gamelog.onEvents((b) => { this.onBatch(b); });
      try { await h.gamelog.subscribe({ families: ['combat', 'ewar', 'notice'], replay: 'session' }); } catch { /* no game log: the overlay says so */ }
      await this.readLog();
      this.scheduleLogRetry();
    }
    await this.createOverlay();
    if (this.store.settings().chord !== '') void this.registerChord(); // no chord: nothing is bound (no default chords)
    this.update();
  }

  // ---- bus ------------------------------------------------------------------------------------------------------------------

  private config(): ToOverlay {
    return { t: 'config', density: this.store.settings().density, scheme: this.scheme, opacity: this.store.settings().opacity };
  }

  private post(m: ToOverlay): void { this.d.channel.postMessage(m); }

  /** The hud model, posted when it differs from the last one and the overlay is shown (a hidden overlay gets nothing). */
  private postHud(model: HudModel, force = false): void {
    if (!this.store.settings().visible) return;
    const json = JSON.stringify(model);
    if (!force && json === this.lastHud) return;
    this.lastHud = json;
    this.post({ t: 'hud', model });
  }

  private onBus(data: unknown): void {
    if (!isToMain(data)) return;
    if (data.t === 'hello') {
      const visible = this.store.settings().visible;
      this.post(this.config());
      if (this.moving) this.postMove();
      if (visible) this.postHud(this.model(), true);
      this.post({ t: 'state', hidden: !visible });
      return;
    }
    if (data.t === 'done') { void this.endMove(false); return; }
    if (data.t === 'drag') { this.onDrag(data); return; }
    this.contentH = data.height;
    // During a drag place() waits: the drag uses the newest height, and the end places the overlay with it.
    void this.place(false);
  }

  // ---- rooms ----------------------------------------------------------------------------------------------------------------

  /**
   * The key the HUD shows and the New room press acts on: among keys with a run, the one whose current room opened last (a tie goes to
   * the newest line); a live run beats an ended run, so a Jump on one client hands the HUD back to a client still in its run. The rule
   * itself is `pickSubject` (logic/view.ts).
   */
  private subject(): string | null { return pickSubject(this.detectors); }

  private model(): HudModel {
    const s = this.store.settings(), key = this.subject();
    const run = key === null ? null : this.detectors.get(key)!.run;
    return hudModel({ logFound: this.logFound, tier: s.tier, weather: s.weather, partial: this.isPartial(key), run });
  }

  private isPartial(key: string | null): boolean {
    const m = this.partial;
    if (m === null || key === null || m.key !== key) return false;
    const run = this.detectors.get(key)?.run;
    const room = run === null || run === undefined || run.ended ? undefined : run.rooms[run.rooms.length - 1];
    return room !== undefined && run!.index === m.runIndex && room.n === m.roomN && room.openedT === m.openedT;
  }

  /** A batch lost lines: the subject's current room may have low counts. With no room nothing is marked. */
  private markPartial(): void {
    const key = this.subject();
    const run = key === null ? null : this.detectors.get(key)!.run;
    const room = run === null || run.ended ? undefined : run.rooms[run.rooms.length - 1];
    this.partial = room === undefined || key === null ? null : { key, runIndex: run!.index, roomN: room.n, openedT: room.openedT };
  }

  private detector(key: string): Detector | undefined {
    let det = this.detectors.get(key);
    if (det === undefined && this.detectors.size < MAX_KEYS) {
      const s = this.store.settings();
      det = createDetector({ gapS: s.gapS, autoRooms: s.autoRooms });
      this.detectors.set(key, det);
    }
    return det;
  }

  private onBatch(batch: GameEventBatch): void {
    const { inputs, partial } = fromBatch(batch, this.counters);
    if (inputs.length > 0) this.logFound = true;
    else if (!this.logFound) void this.readLog().then(() => { this.update(); });
    // An unknown-NPC line only counts inside a run that exists: it never makes a detector.
    for (const i of inputs) (i.kind === 'unknown' ? this.detectors.get(i.key) : this.detector(i.key))?.push(i);
    if (partial) this.markPartial();
    this.update();
  }

  /** The New room button and the hotkey: the next room on the subject only; nothing happens when no key has a room. */
  private pressNew(): void {
    // The press is stamped with the subject's newest log time, never the PC clock: it lands after the lines it follows, and a PC clock far
    // from the log's (a replay, a skew) cannot make it look like a break of more than 20 minutes that starts a new run (DR8).
    const key = this.subject();
    const t = key === null ? 0 : this.detectors.get(key)!.run!.lastT;
    if (pressNewRoom(this.detectors, t) !== null) this.update();
  }

  /** Reads whether the game log has a character (the empty state). Never rejects. */
  private async readLog(): Promise<void> {
    const g = this.d.host.gamelog;
    if (g === undefined) return;
    try {
      const list = await g.characters();
      if (Array.isArray(list) && list.length > 0) this.logFound = true;
    } catch { /* the last answer stays */ }
  }

  /** The host can list its characters late (a fresh start): until one is listed, ask again after a pause. Only the count is read. */
  private scheduleLogRetry(tries = 0): void {
    if (this.logFound) return;
    this.d.timers.setTimeout(() => {
      void this.readLog().then(() => { this.update(); this.scheduleLogRetry(tries + 1); });
    }, tries < LOG_RETRY_FAST_TRIES ? LOG_RETRY_MS : LOG_RETRY_SLOW_MS);
  }

  // ---- drawing --------------------------------------------------------------------------------------------------------------

  /** Posts the hud (when it changed) and draws the page. */
  private update(): void {
    this.postHud(this.model());
    this.renderView();
  }

  private renderView(): void {
    const s = this.store.settings(), key = this.subject();
    const run = key === null ? null : this.detectors.get(key)!.run;
    const room = run === null || run.ended ? undefined : run.rooms[run.rooms.length - 1];
    const detail = room === undefined ? null : detailRows(room, s.tier);
    const families: string[] = [];
    for (const r of detail ?? []) { const f = npc(r.typeId)?.family; if (f !== undefined) families.push(f); }
    this.view.render({
      settings: s, overlay: this.overlayState === 'on' && !s.visible ? 'off' : this.overlayState, logFound: this.logFound, hotkey: this.hotkey,
      canNewRoom: key !== null, moving: this.moving || this.ctPending, moveError: this.ctError, detail, unknownNpc: run === null || run.ended ? 0 : run.unknown, notes: familyNotes(families),
    });
  }

  private applyTheme(t: ThemeInfo): void {
    for (const [k, v] of Object.entries(themeVars(t))) this.d.doc.documentElement.style.setProperty(k, v);
    this.scheme = t.scheme === 'light' ? 'light' : 'dark';
    this.view.setScheme(this.scheme);
    if (this.store.settings().visible) this.post(this.config());
  }

  // ---- the overlay window ---------------------------------------------------------------------------------------------------

  private async displays(): Promise<DisplayInfo[]> {
    try { return (await this.d.host.windows?.displays()) ?? []; } catch { return []; }
  }

  /** The work area of the display the saved spot belongs to (`list`, else a fresh read). */
  private async workArea(list?: DisplayInfo[]): Promise<Rect | null> {
    return pickDisplay(this.store.settings().display, list ?? await this.displays())?.workArea ?? null;
  }

  private async createOverlay(): Promise<void> {
    const o = this.d.host.overlays;
    if (o === undefined) { this.overlayState = 'unavailable'; return; }
    try {
      const wa = await this.workArea();
      const s = this.store.settings();
      const bounds = wa === null ? null : placeOverlay(s, this.contentH, wa);
      const info = await o.create({ type: 'hud', clickThrough: true, ...(bounds === null ? {} : { bounds }) });
      this.overlayId = info.id;
      this.placed = bounds;
      if (!s.visible) await o.update({ id: info.id, visible: false });
      o.onMoved((e) => { if (e.id === this.overlayId) this.onMoved(); });
      o.onClosed((e) => {
        if (e.id !== this.overlayId) return;
        this.overlayId = null; this.overlayState = 'unavailable'; this.ctPending = false; this.ctError = false;
        void this.endMove(true);
        this.update();
      });
    } catch { this.overlayState = 'unavailable'; }
  }

  /** The window rectangle from the settings and the measured height; `force` sets it even when it equals the last one (the host moved it). */
  private async place(force: boolean, list?: DisplayInfo[]): Promise<void> {
    const o = this.d.host.overlays, id = this.overlayId;
    if (o === undefined || id === null || this.drag !== null) return;
    const run = ++this.placing;
    const wa = await this.workArea(list);
    if (wa === null || run !== this.placing || this.overlayId !== id || this.drag !== null) return;
    const rect = placeOverlay(this.store.settings(), this.contentH, wa);
    if (!force && sameRect(this.placed, rect)) return;
    this.placed = rect;
    try { await o.setBounds({ items: [{ id, bounds: rect }] }); } catch { /* the host refused: the next change tries again */ }
  }

  /** The host moved the window. During a drag only the displays are read again (a display may have come or gone). */
  private onMoved(): void {
    const dr = this.drag;
    if (dr === null) { void this.place(true); return; }
    void this.displays().then((l) => { if (this.drag === dr && l.length > 0) dr.list = l; });
  }

  // ---- move mode and the drag (the main page owns the bounds) -----------------------------------------------------

  private async startMove(): Promise<void> {
    const o = this.d.host.overlays, id = this.overlayId;
    if (this.moving || this.moveBusy || this.ctPending || this.ending || o === undefined || id === null || this.overlayState !== 'on' || !this.store.settings().visible) return;
    this.moveBusy = true;
    try { await o.update({ id, clickThrough: false }); } catch { this.ctError = true; this.renderView(); return; } finally { this.moveBusy = false; }
    this.ctError = false;
    if (this.overlayId !== id || !this.store.settings().visible) { await this.restoreClickThrough(id); this.renderView(); return; }
    this.moving = true;
    this.postMove();
    this.armIdle();
    this.renderView();
  }

  /** Ends move mode: a drag in progress ends (and is saved) first; `closed`: the window is gone, nothing is sent to it. */
  private async endMove(closed: boolean): Promise<void> {
    if ((!this.moving && !this.ctPending) || this.restoring || this.ending) return;
    this.ending = true;
    try { await this.finishMove(closed); } finally { this.ending = false; }
  }

  private async finishMove(closed: boolean): Promise<void> {
    this.moving = false;
    this.clearT('idleT');
    if (closed) { this.ctPending = false; this.ctError = false; }
    // The drag ends first, but never blocks the exit: a setBounds that does not settle must not keep the window clickable.
    if (this.drag !== null) await this.settled(this.endDrag(this.drag), SETTLE_MS + SETTLE_MS / 4);
    this.postMove();
    const id = this.overlayId;
    if (!closed && this.d.host.overlays !== undefined && id !== null) { this.ctPending = true; this.renderView(); await this.restoreClickThrough(id); }
    this.renderView();
  }

  /** Sets click-through on again: tries, then retries after each RESTORE_BACKOFF_MS wait. On failure the error line shows and the button keeps Done moving. */
  private async restoreClickThrough(id: number): Promise<void> {
    const o = this.d.host.overlays;
    if (o === undefined) return;
    this.restoring = true; this.ctPending = true;
    try {
      for (let i = 0; ; i++) {
        if (this.overlayId !== id) { this.ctPending = false; this.ctError = false; return; }
        try { await o.update({ id, clickThrough: true }); this.ctPending = false; this.ctError = false; return; } catch { /* retry */ }
        if (i >= RESTORE_BACKOFF_MS.length) { this.ctError = true; return; }
        await this.sleep(RESTORE_BACKOFF_MS[i]!);
      }
    } finally { this.restoring = false; }
  }

  private sleep(ms: number): Promise<void> { return new Promise((r) => { this.d.timers.setTimeout(() => { r(); }, ms); }); }

  /** Waits for `p` at most `ms`: true when it settled (resolved or not) in time. */
  private settled(p: Promise<unknown>, ms: number): Promise<boolean> {
    return new Promise((res) => {
      const t = this.d.timers.setTimeout(() => { res(false); }, ms);
      const done = (): void => { this.d.timers.clearTimeout(t); res(true); };
      p.then(done, done);
    });
  }

  private postMove(): void {
    this.post({ t: 'move', on: this.moving, grip: gripOf(this.store.settings().anchor) });
  }

  private clearT(k: 'pumpT' | 'staleT' | 'idleT'): void {
    const t = this[k];
    if (t !== null) { this.d.timers.clearTimeout(t); this[k] = null; }
  }

  private armIdle(): void {
    this.clearT('idleT');
    this.idleT = this.d.timers.setTimeout(() => { this.idleT = null; void this.endMove(false); }, MOVE_IDLE_MS);
  }

  private onDrag(m: Extract<ToMain, { t: 'drag' }>): void {
    if (!this.moving || this.overlayId === null || this.placed === null) return;
    this.armIdle();
    let dr = this.drag;
    if (dr?.ending === true) return;
    if (dr === null) {
      // A move with no start (the start was lost) starts the drag at that point.
      if (m.phase === 'end') return;
      dr = this.beginDrag(m.what, m.sx, m.sy);
    } else if (m.phase === 'start') {
      dr.what = m.what; dr.p0 = { x: m.sx, y: m.sy }; dr.r0 = this.placed; dr.grip = gripOf(this.store.settings().anchor); dr.ptr = null;
    }
    this.clearT('staleT');
    if (m.phase !== 'start') { dr.ptr = { x: m.sx, y: m.sy }; this.want(dr); }
    if (m.phase === 'end') { void this.endDrag(dr); return; }
    const d = dr;
    this.staleT = this.d.timers.setTimeout(() => { this.staleT = null; if (this.drag === d) void this.endDrag(d); }, DRAG_STALE_MS);
  }

  private beginDrag(what: Drag['what'], x: number, y: number): Drag {
    const dr: Drag = {
      what, p0: { x, y }, r0: this.placed!, grip: gripOf(this.store.settings().anchor), ptr: null,
      list: null, ready: Promise.resolve(), target: undefined, want: null, moved: false, ending: false,
    };
    dr.ready = this.displays().then((l) => { if (dr.list === null) dr.list = l; this.want(dr); });
    this.drag = dr;
    return dr;
  }

  /** The rect the pointer asks for, clamped into the work area of the display under the pointer. */
  private want(dr: Drag): void {
    if (dr.list === null || dr.ptr === null || this.drag !== dr) return;
    const { x: px, y: py } = dr.ptr, dx = px - dr.p0.x, dy = py - dr.p0.y, r0 = dr.r0;
    let r: Rect;
    if (dr.what === 'move') r = { x: r0.x + dx, y: r0.y + dy, width: r0.width, height: this.contentH };
    else {
      const w = clampN(r0.width + (dr.grip === 'right' ? dx : -dx), WIDTH_MIN, WIDTH_MAX);
      r = { x: dr.grip === 'right' ? r0.x : r0.x + r0.width - w, y: r0.y, width: w, height: this.contentH };
    }
    const l = dr.list;
    const t = l.find((d) => contains(d.bounds, px, py))
      ?? l.reduce<DisplayInfo | undefined>((b, d) => (b === undefined || overlap(r, d.bounds) > overlap(r, b.bounds) ? d : b), undefined);
    const best = t !== undefined && (contains(t.bounds, px, py) || overlap(r, t.bounds) > 0) ? t : l.find((d) => d.primary) ?? l[0];
    dr.target = best;
    if (best !== undefined) {
      const wa = best.workArea, width = Math.min(r.width, wa.width), height = Math.min(r.height, wa.height);
      r = { x: clampN(r.x, wa.x, wa.x + wa.width - width), y: clampN(r.y, wa.y, wa.y + wa.height - height), width, height };
    }
    dr.want = r;
    this.pump();
  }

  /** Sends the newest want: never two calls in flight, at most one per DRAG_RATE_MS. */
  private pump(): void {
    const dr = this.drag;
    if (dr === null || dr.ending || dr.want === null || this.sending !== null) return;
    const wait = this.lastSend + DRAG_RATE_MS - this.d.now();
    if (wait > 0) {
      if (this.pumpT === null) this.pumpT = this.d.timers.setTimeout(() => { this.pumpT = null; this.pump(); }, wait);
      return;
    }
    this.send(dr);
  }

  private send(dr: Drag): void {
    const o = this.d.host.overlays, id = this.overlayId, rect = dr.want;
    dr.want = null;
    if (o === undefined || id === null || rect === null) return;
    this.placed = rect; this.lastSend = this.d.now(); dr.moved = true;
    this.sending = o.setBounds({ items: [{ id, bounds: rect }] }).then(() => undefined, () => undefined)
      .finally(() => { this.sending = null; this.pump(); });
  }

  /** Waits for the setBounds call in flight, at most SETTLE_MS; true when none is in flight. */
  private async idle(): Promise<boolean> {
    while (this.sending !== null) if (!await this.settled(this.sending, SETTLE_MS)) return false;
    return true;
  }

  /** The end: the held want goes out now, then the spot is saved as the display, the corner and the offsets, in one patch. */
  private async endDrag(dr: Drag): Promise<void> {
    if (dr.ending) return;
    dr.ending = true;
    this.clearT('pumpT'); this.clearT('staleT');
    await dr.ready;
    // A call that never settles is given up after SETTLE_MS: the end goes on without sending the held want over it.
    let free = await this.idle();
    if (free && dr.want !== null) { this.send(dr); free = await this.idle(); }
    if (this.drag === dr) this.drag = null;
    const before = this.store.settings(), t = dr.target;
    if (dr.moved && t !== undefined && this.placed !== null) {
      const b = t.bounds;
      this.store.setSettings({ display: { id: t.id, x: b.x, y: b.y, width: b.width, height: b.height }, ...toPlace(this.placed, t.workArea) });
    }
    await this.place(false, dr.list ?? undefined);
    if (this.moving && this.store.settings().anchor !== before.anchor) this.postMove();
    this.renderView();
  }

  // ---- the hotkey -----------------------------------------------------------------------------------------------------------

  private static resultState(r: HotkeyResult | undefined): HotkeyState {
    if (r === undefined || r === null) return 'os_refused';
    if (r.ok === true) return r.path === 'portal' && r.assigned === false ? 'portal' : 'ok';
    return r.reason === 'taken' || r.reason === 'invalid' || r.reason === 'unsupported' ? r.reason : 'os_refused';
  }

  /** Registers the one binding with the stored chord. A refused chord leaves the New room button; the result shows on the page. */
  private async registerChord(): Promise<void> {
    const h = this.d.host.hotkeys, run = ++this.regSeq;
    let state: HotkeyState;
    const chord = this.store.settings().chord;
    if (h === undefined) state = 'unsupported';
    else if (chord === '') {
      // The chord was removed: the whole set is replaced by none, which unbinds the old one.
      try { await h.register({ bindings: [] }); } catch { /* nothing was bound either way */ }
      if (run === this.regSeq) { this.hotkey = null; this.renderView(); }
      return;
    } else {
      try {
        const res = await h.register({ bindings: [{ id: HOTKEY_ID, chord, label: HOTKEY_LABEL }] });
        state = MainApp.resultState(Array.isArray(res) ? res[0] : undefined);
      } catch { state = 'os_refused'; } // the call failed: no chord is held, the button stays
    }
    if (run !== this.regSeq) return;
    this.hotkey = state;
    this.renderView();
  }

  /** A recording starts: the registered binding is released, so the chord that is held globally reaches the page's keydown. */
  private recordingStarted(): void {
    const h = this.d.host.hotkeys;
    if (h === undefined || this.store.settings().chord === '' || this.released) return;
    this.released = true; this.regSeq++;
    try { void Promise.resolve(h.register({ bindings: [] })).catch(() => undefined); } catch { /* nothing was held either way */ }
  }

  /** A recording ended without a chord (Esc, blur, a click elsewhere): the stored chord is registered again. */
  private recordingCancelled(): void {
    if (!this.released) return;
    this.released = false;
    void this.registerChord();
  }

  // ---- settings and actions -------------------------------------------------------------------------------------------------

  private apply(patch: Record<string, unknown>): void {
    const before = this.store.settings();
    const next = this.store.setSettings(patch);
    if (next === before) { this.renderView(); return; }
    if (next.gapS !== before.gapS || next.autoRooms !== before.autoRooms) for (const det of this.detectors.values()) det.setConfig({ gapS: next.gapS, autoRooms: next.autoRooms });
    if (next.visible !== before.visible) {
      const o = this.d.host.overlays;
      if (o !== undefined && this.overlayId !== null) void o.update({ id: this.overlayId, visible: next.visible }).catch(() => undefined);
      if (!next.visible) void this.endMove(false);
      if (next.visible) { this.post(this.config()); this.postHud(this.model(), true); }
      this.post({ t: 'state', hidden: !next.visible });
    } else if ((next.density !== before.density || next.opacity !== before.opacity) && next.visible) this.post(this.config());
    if (this.moving && next.anchor !== before.anchor) this.postMove();
    if (next.anchor !== before.anchor || next.offsetX !== before.offsetX || next.offsetY !== before.offsetY || next.widthPx !== before.widthPx) void this.place(false);
    this.update();
  }

  private actions(): Actions {
    const d = this.d;
    return {
      tier: (n) => { this.apply({ tier: n }); },
      weather: (w) => { this.apply({ weather: w }); },
      newRoom: () => { this.pressNew(); },
      recording: (on) => { if (on) this.recordingStarted(); else this.recordingCancelled(); },
      chord: (text) => {
        const t = text.trim(), released = this.released;
        this.released = false;
        if (t !== '' && !isChord(t)) { this.regSeq++; this.hotkey = 'invalid'; this.renderView(); if (released) void this.registerChord(); return; }
        // The same chord that is registered and answered ok changes nothing: no write, no register call. A refused one is tried again, and a
        // chord released for the recording is registered again.
        if (t === this.store.settings().chord && this.hotkey === 'ok' && !released) { this.renderView(); return; }
        if (t !== this.store.settings().chord) this.apply({ chord: t });
        else this.renderView();
        void this.registerChord();
      },
      number: (field, value, final) => {
        const t = this.debounce.get(field);
        if (t !== undefined) { d.timers.clearTimeout(t); this.debounce.delete(field); }
        if (final) { this.apply({ [field]: value }); this.view.restoreNumbers(); return; }
        this.debounce.set(field, d.timers.setTimeout(() => { this.debounce.delete(field); this.apply({ [field]: value }); }, DEBOUNCE_MS));
      },
      numberBad: () => { this.view.restoreNumbers(); },
      autoRooms: (on) => { this.apply({ autoRooms: on }); },
      visible: (on) => { this.apply({ visible: on }); },
      anchor: (a) => { this.apply({ anchor: a }); },
      density: (v) => { this.apply({ density: v }); },
      opacity: (v) => { this.apply({ opacity: v }); },
      move: () => { if (this.moving || this.ctPending) void this.endMove(false); else void this.startMove(); },
    };
  }
}

/** Starts the main page: loads the storage first, then wires the controls and the events. */
export async function startMain(d: MainDeps): Promise<MainApp> {
  const store = new Store(d.host.storage);
  await store.load();
  const app = new MainApp(d, store);
  await app.start();
  return app;
}
