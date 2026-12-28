// The main page's logic: it owns the game-log subscription, one Driver per character key, the storage, the ESI ship type and the one
// overlay window. The overlay page only draws what this posts on the bus. The host and the DOM come in through MainDeps, so the tests
// run the whole page against fakes; main.ts is the thin entry that hands over the real ones.
import type { CharactersNamespace, DisplayInfo, HotkeyBinding, HotkeyResult, EsiNamespace, GameEvent, GameEventBatch, GamelogNamespace, HotkeysNamespace, OverlaysNamespace, PermissionsNamespace, Rect, ThemeInfo, ThemeNamespace, WindowsNamespace } from '@eve-cyno/plugin-api';
import { isToMain, toBusRow, type Grip, type Scheme, type ToMain, type ToOverlay } from '../logic/bus.js';
import { Driver } from '../logic/driver.js';
import { pickDisplay, placeOverlay, toPlace } from '../logic/geometry.js';
import { Labels } from '../logic/labels.js';
import { rowView, type RowView } from '../logic/rows.js';
import { SHIP_SCOPE, ShipTypes, type ShipOptions } from '../logic/ship.js';
import { isChord, type Anchor } from '../logic/settings.js';
import { Store, isCharKey, MAX_RECORDS, type StorageLike } from '../logic/store.js';
import { Feed, Tick, wantsTick, type Timers } from '../logic/tick.js';
import { themeVars } from '../logic/theme.js';
import { hull } from '../tables/tables.js';
import { MainView, type Actions, type CharView, type HotkeyId, type HotkeyState, type NumberField } from './mainview.js';

/** The host namespaces the main page uses; `EveCyno` fits. */
export interface MainHost {
  storage: StorageLike;
  theme: Pick<ThemeNamespace, 'get' | 'onChanged'>;
  gamelog?: Pick<GamelogNamespace, 'subscribe' | 'characters' | 'onEvents'>;
  overlays?: Pick<OverlaysNamespace, 'create' | 'setBounds' | 'update' | 'onMoved' | 'onClosed'>;
  windows?: Pick<WindowsNamespace, 'list' | 'displays'>;
  characters?: Pick<CharactersNamespace, 'list' | 'open'>;
  esi?: Pick<EsiNamespace, 'get'>;
  hotkeys?: Pick<HotkeysNamespace, 'register' | 'onPressed'>;
  permissions?: Pick<PermissionsNamespace, 'get' | 'request'>;
}

export interface Channel {
  postMessage(m: unknown): void;
  onmessage: ((e: MessageEvent) => void) | null;
}

/** The tick's interval timers plus the timeouts of the debounce. */
export interface AppTimers extends Timers {
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

export interface MainDeps {
  host: MainHost;
  doc: Document;
  /** The `.mo-pg` element. */
  root: HTMLElement;
  channel: Channel;
  timers: AppTimers;
  /** This PC's clock, ms. */
  now: () => number;
  /** The timers of the ESI ship type module (its own default is setTimeout). */
  shipTimers?: ShipOptions['timers'];
}

/** The two hotkeys: show or hide the overlay (the plugin page's switch), and the bulk reset (its Reset all but Hauler/Command button). */
export const HOTKEY_TOGGLE = 'toggle-overlay';
export const HOTKEY_RESET = 'reset-all-but-hauler';
/** The chord of each hotkey is the player's: both start empty, and only a stored chord is registered (the host has no rebinding of its own). */
export const HOTKEYS: ReadonlyArray<{ key: HotkeyId; id: string; label: string; field: 'chordToggle' | 'chordReset' }> = [
  { key: 'toggle', id: HOTKEY_TOGGLE, label: 'Mining: Show or hide overlay', field: 'chordToggle' },
  { key: 'reset', id: HOTKEY_RESET, label: 'Mining: Reset all but Hauler/Command', field: 'chordReset' },
];

/** A number field waits this long after the last key before it is applied. */
export const DEBOUNCE_MS = 400;
/** The list of characters the game log has is read this often (and on the end of a replay). */
export const LOG_POLL_MS = 60_000;
/** The first guess of the overlay's content height, until the overlay page reports its own. */
const FIRST_HEIGHT = 120;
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
/** The width range of the Width field (logic/settings.ts). */
const WIDTH_MIN = 340, WIDTH_MAX = 560;
/** At most this many drivers (a key is an HMAC per character: far fewer exist). */
const MAX_DRIVERS = 256;

const isId = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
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

export class MainApp {
  readonly store: Store;
  readonly view: MainView;
  private readonly ship: ShipTypes;
  private readonly labels: Labels;
  private readonly feed: Feed;
  private readonly tick: Tick;
  private readonly drivers = new Map<string, Driver>();
  /** Row keys in the order their first yield came (the display order sorts them by the vault). */
  private seen: string[] = [];
  private readonly ids = new Map<string, number>();
  private vaultIdx = new Map<number, number>();
  private logKeys: string[] = [];
  private logFound = false;
  /** A batch with `replayEnd` came: from then on a key with no live line is read at the page clock (pageLag). */
  private replayOver = false;
  private scheme: Scheme = 'dark';
  private overlayId: number | null = null;
  private overlayState: 'on' | 'off' | 'unavailable' = 'on';
  private contentH = FIRST_HEIGHT;
  private placed: Rect | null = null;
  private placing = 0;
  private inBatch = false;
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
  private readonly msg = new Map<string, string>();
  /** The host's answer per hotkey, the hotkeys whose recorded chord the page refused (the state to show), and the newest register call. */
  private readonly hkState = new Map<HotkeyId, HotkeyState>();
  private readonly refused = new Map<HotkeyId, HotkeyState>();
  private regSeq = 0;
  /** True while the registered bindings are released for a recording (a global grab would swallow the key before the page sees it). */
  private released = false;

  constructor(private readonly d: MainDeps, store: Store) {
    this.store = store;
    const h = d.host;
    this.labels = new Labels({
      characters: h.characters === undefined ? undefined : {
        list: async () => { const l = await h.characters!.list(); this.setVault(l); return l; },
      },
      windows: h.windows,
    });
    this.ship = new ShipTypes({ esi: h.esi, permissions: h.permissions, characters: h.characters }, store, {
      now: d.now, timers: d.shipTimers,
      onChange: (key) => { this.drivers.get(key)?.setHull(this.ship.hullFor(key)); if (!this.inBatch) this.update(); },
    });
    this.feed = new Feed((m) => { d.channel.postMessage(m); });
    this.tick = new Tick(d.timers, () => { this.update(); });
    this.view = new MainView(d.doc, d.root, this.actions());
  }

  /** The state the app starts in: everything wired, nothing read yet. Never rejects. */
  async start(): Promise<void> {
    const d = this.d, h = d.host;
    d.channel.onmessage = (e) => { this.onBus(e.data); };
    this.feed.setVisible(this.store.settings().visible);
    this.renderView();
    void this.ship.start().then(() => { this.update(); });
    void this.labels.refresh().then(() => { this.update(); });
    try {
      const t = await h.theme.get();
      this.applyTheme(t);
      h.theme.onChanged((x) => { this.applyTheme(x); });
    } catch { /* no theme: the stylesheet's own fallbacks stay */ }
    if (h.gamelog !== undefined) {
      h.gamelog.onEvents((b) => { this.onBatch(b); });
      try { await h.gamelog.subscribe({ families: ['mining', 'notice'], replay: 'session' }); } catch { /* no game log: the overlay says so */ }
      await this.readLog();
    }
    if (h.hotkeys !== undefined) {
      h.hotkeys.onPressed((e) => {
        if (this.view.recording) return; // the recording owns the keys
        if (e?.id === HOTKEY_TOGGLE) this.apply({ visible: !this.store.settings().visible });
        else if (e?.id === HOTKEY_RESET) this.resetAllButHauler();
      });
    }
    // A refused chord only means no hotkey; the page's switch and button stay. Not awaited: the portal path can wait for a dialog.
    // With no stored chord nothing is registered at all.
    if (HOTKEYS.some((x) => this.store.settings()[x.field] !== '')) void this.registerHotkeys();
    await this.createOverlay();
    d.timers.setInterval(() => { void this.pollLog(); }, LOG_POLL_MS);
    this.update();
  }

  // ---- bus ------------------------------------------------------------------------------------------------------------------

  private config(): ToOverlay {
    const s = this.store.settings();
    return { t: 'config', density: s.density, unit: s.unit, scheme: this.scheme, opacity: s.opacity };
  }

  private onBus(data: unknown): void {
    if (!isToMain(data)) return;
    if (data.t === 'hello') {
      this.d.channel.postMessage(this.config());
      if (this.moving) this.postMove();
      if (this.store.settings().visible) this.d.channel.postMessage(this.rowsMessage());
      this.d.channel.postMessage({ t: 'state', hidden: !this.store.settings().visible } satisfies ToOverlay);
      return;
    }
    if (data.t === 'done') { void this.endMove(false); return; }
    if (data.t === 'drag') { this.onDrag(data); return; }
    this.contentH = data.height;
    // During a drag place() waits: the drag uses the newest height, and the end places the overlay with it.
    void this.place(false);
  }

  private rowsMessage(): ToOverlay {
    const rows = this.rowViews();
    return { t: 'rows', logFound: this.logFound, rows: rows.map(({ v, label }) => toBusRow(v, label)) };
  }

  // ---- rows -----------------------------------------------------------------------------------------------------------------

  /** Row keys in display order: the vault's order for characters with an id, then the others in the order of their first yield. */
  private rowKeys(): string[] {
    const idx = (k: string): number => { const id = this.ids.get(k); return id === undefined ? Infinity : this.vaultIdx.get(id) ?? Infinity; };
    return this.seen.map((k, i) => ({ k, i })).sort((a, b) => (idx(a.k) - idx(b.k) || a.i - b.i) || 0).map((x) => x.k)
      .filter((k) => this.drivers.has(k));
  }

  /**
   * The lag the drivers of keys with no live line read the PC clock with, null during the replay (they read their newest replayed line
   * then). After it: the lowest lag of the keys with a live line, which holds this PC's clock offset from EVE's (any write delay in it
   * only shows a stall later); 0 when no key has one, so the PC clock is taken as log time, as the package does with no events.
   */
  private pageLag(): number | null {
    if (!this.replayOver) return null;
    let m = Infinity;
    for (const dr of this.drivers.values()) if (dr.live) m = Math.min(m, dr.lagMs());
    return m === Infinity ? 0 : m;
  }

  private rowViews(): Array<{ v: RowView; label: string }> {
    const now = this.d.now(), unit = this.store.settings().unit, lag = this.pageLag();
    const keys = this.rowKeys();
    const labels = this.labels.labels(keys.map((key) => ({ key, characterId: this.ids.get(key) })));
    return keys.map((key, i) => ({ v: rowView(key, this.drivers.get(key)!.view(now, lag), unit), label: labels[i]! }));
  }

  /** Recomputes the rows, posts them (a hidden overlay gets nothing), sets the tick and draws the page. */
  private update(): void {
    const rows = this.rowViews();
    const visible = this.store.settings().visible;
    this.feed.post({ t: 'rows', logFound: this.logFound, rows: rows.map(({ v, label }) => toBusRow(v, label)) });
    // The tick moves the overlay's seconds counters: with no overlay window (closed, or none could be made) nothing draws them.
    this.tick.set(this.overlayId !== null && wantsTick(rows.map((r) => r.v), visible));
    this.renderView(rows);
  }

  private renderView(rows?: Array<{ v: RowView; label: string }>): void {
    const s = this.store.settings(), h = this.d.host;
    const keys = (rows ?? this.rowViews()).map((r) => r.v.key);
    const all = [...keys, ...this.logKeys.filter((k) => !keys.includes(k))].slice(0, MAX_RECORDS);
    const labels = this.labels.labels(all.map((key) => ({ key, characterId: this.ids.get(key) })));
    const chars: CharView[] = all.map((key, i) => {
      const rec = this.store.char(key), sv = this.ship.view(key), hullId = this.ship.hullFor(key);
      return {
        key, label: labels[i]!, pick: rec.hull ?? null, esiOn: rec.esi === true, esiUsable: this.ship.hasCharacter(key), esiStatus: sv.status,
        esiHull: sv.status === 'ok' && sv.hull !== null ? hull(sv.hull)?.name ?? null : null,
        capacity: hullId === null ? null : hull(hullId)?.capacity ?? null,
        canReset: this.drivers.get(key)?.mined === true, orca: rec.orca === true, msg: this.msg.get(key) ?? null,
      };
    });
    this.view.render({ settings: s, hotkeys: this.hotkeyView(), overlay: this.overlayState === 'on' && !s.visible ? 'off' : this.overlayState, chars, esi: { available: h.permissions !== undefined, granted: this.ship.granted() }, moving: this.moving || this.ctPending, moveError: this.ctError });
  }

  // ---- events ---------------------------------------------------------------------------------------------------------------

  private onBatch(batch: GameEventBatch): void {
    this.inBatch = true;
    if (batch.replayEnd === true) this.replayOver = true;
    try {
      const byKey = new Map<string, GameEvent[]>();
      let fresh = false;
      for (const e of batch.events) {
        if (!isCharKey(e.key)) continue;
        this.ship.event(e);
        this.store.seen(e.key);
        if (isId(e.characterId) && this.ids.get(e.key) !== e.characterId) { this.ids.set(e.key, e.characterId); fresh = true; }
        const l = byKey.get(e.key);
        if (l === undefined) byKey.set(e.key, [e]); else l.push(e);
      }
      for (const [key, events] of byKey) {
        let dr = this.drivers.get(key);
        if (dr === undefined) {
          if (this.drivers.size >= MAX_DRIVERS) continue;
          const s = this.store.settings(), rec = this.store.char(key);
          dr = new Driver(key, { tolerancePct: s.tolerancePct, extraWaitS: s.extraWaitS, resetT: rec.resetT ?? null, hullTypeId: this.ship.hullFor(key) });
          this.drivers.set(key, dr);
          fresh = true;
        }
        dr.feed(events);
        dr.setHull(this.ship.hullFor(key));
        if (dr.mined && !this.seen.includes(key) && this.seen.length < MAX_RECORDS) this.seen.push(key);
      }
      if (fresh) void this.labels.refresh().then(() => { this.update(); });
      if (batch.replayEnd === true) void this.pollLog();
    } finally { this.inBatch = false; }
    this.update();
  }

  private setVault(list: unknown): void {
    if (!Array.isArray(list)) return;
    const m = new Map<number, number>();
    list.forEach((c: unknown, i) => { const id = (c as { id?: unknown } | null)?.id; if (isId(id) && !m.has(id)) m.set(id, i); });
    this.vaultIdx = m;
  }

  /** Reads the characters the game log has (the empty state, the table, the lifetime of a "No data" row). Never rejects. */
  private async readLog(): Promise<void> {
    const g = this.d.host.gamelog;
    if (g === undefined) return;
    try {
      const list = await g.characters();
      this.logFound = list.length > 0;
      this.logKeys = list.map((c) => c.key).filter(isCharKey);
      for (const c of list) if (isCharKey(c.key) && isId(c.characterId)) this.ids.set(c.key, c.characterId);
    } catch { /* the last list stays */ }
  }

  /** A row with no data (and no full hold) whose key the game log no longer lists is dropped. */
  private async pollLog(): Promise<void> {
    await this.readLog();
    const now = this.d.now(), unit = this.store.settings().unit, listed = new Set(this.logKeys), lag = this.pageLag();
    for (const key of [...this.seen]) {
      const dr = this.drivers.get(key);
      if (dr === undefined) { this.seen = this.seen.filter((k) => k !== key); continue; }
      if (listed.has(key)) continue;
      if (rowView(key, dr.view(now, lag), unit).state === 'nodata') { this.seen = this.seen.filter((k) => k !== key); this.drivers.delete(key); }
    }
    this.update();
  }

  // ---- theme ----------------------------------------------------------------------------------------------------------------

  private applyTheme(t: ThemeInfo): void {
    for (const [k, v] of Object.entries(themeVars(t))) this.d.doc.documentElement.style.setProperty(k, v);
    this.scheme = t.scheme === 'light' ? 'light' : 'dark';
    this.view.setScheme(this.scheme);
    this.feed.post(this.config());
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
      const info = await o.create({ type: 'list', clickThrough: true, ...(bounds === null ? {} : { bounds }) });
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
    this.d.channel.postMessage({ t: 'move', on: this.moving, grip: gripOf(this.store.settings().anchor) } satisfies ToOverlay);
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

  // ---- the hotkeys ----------------------------------------------------------------------------------------------------------

  private static resultState(r: HotkeyResult | undefined): HotkeyState {
    if (r === undefined || r === null) return 'os_refused';
    if (r.ok === true) return r.path === 'portal' && r.assigned === false ? 'portal' : 'ok';
    return r.reason === 'taken' || r.reason === 'invalid' || r.reason === 'unsupported' ? r.reason : 'os_refused';
  }

  /** The chip of one hotkey: a recorded chord the page refused, Off for an empty chord, else the host's answer (null until it came). */
  private hotkeyView(): Record<HotkeyId, HotkeyState | null> {
    const s = this.store.settings();
    const one = (x: (typeof HOTKEYS)[number]): HotkeyState | null => (this.refused.get(x.key) ?? (s[x.field] === '' ? 'off' : this.hkState.get(x.key) ?? null));
    return { toggle: one(HOTKEYS[0]!), reset: one(HOTKEYS[1]!) };
  }

  /** Replaces the whole set of bindings with the stored chords (an empty one is not bound); the answer drives the chips. */
  private async registerHotkeys(): Promise<void> {
    const h = this.d.host.hotkeys, run = ++this.regSeq, s = this.store.settings();
    const list = HOTKEYS.filter((x) => s[x.field] !== '');
    this.hkState.clear();
    if (h === undefined) { for (const x of list) this.hkState.set(x.key, 'unsupported'); this.renderView(); return; }
    const bindings: HotkeyBinding[] = list.map((x) => ({ id: x.id, chord: s[x.field], label: x.label }));
    let res: HotkeyResult[] | undefined;
    try { res = await h.register({ bindings }); } catch { res = undefined; } // the call failed: no chord is held, the switch and button stay
    if (run !== this.regSeq) return;
    list.forEach((x, i) => { this.hkState.set(x.key, MainApp.resultState(Array.isArray(res) ? res[i] : undefined)); });
    this.renderView();
  }

  /** A recording starts: the grab is released, so the host does not consume the keys the player presses. */
  private recordingStarted(): void {
    const h = this.d.host.hotkeys;
    if (h === undefined || this.released || HOTKEYS.every((x) => this.store.settings()[x.field] === '')) return;
    this.released = true; this.regSeq++;
    try { void Promise.resolve(h.register({ bindings: [] })).catch(() => undefined); } catch { /* nothing to release */ }
  }

  /** A recording ended without a chord (Esc, blur, a click elsewhere): the stored set is registered again. */
  private recordingCancelled(): void {
    if (!this.released) return;
    this.released = false;
    void this.registerHotkeys();
  }

  private setChord(key: HotkeyId, text: string): void {
    const x = HOTKEYS.find((y) => y.key === key)!, t = text.trim(), released = this.released;
    this.released = false;
    const done = (): void => { if (released) void this.registerHotkeys(); else this.renderView(); }; // a release is always followed by one register call
    if (t !== '' && !isChord(t)) { this.refused.set(key, 'invalid'); done(); return; } // the old binding, if any, stays
    // The same chord on the other hotkey: the host would refuse the second registration, so it is never sent.
    if (t !== '' && HOTKEYS.some((y) => y.key !== key && this.store.settings()[y.field] === t)) { this.refused.set(key, 'duplicate'); done(); return; }
    this.refused.delete(key);
    if (t === '' && this.store.settings()[x.field] === '') { done(); return; } // nothing was bound and nothing changes: no register call
    // The other hotkey's duplicate refusal named this chord: once it changes or goes, that refusal is over.
    if (t !== this.store.settings()[x.field]) for (const y of HOTKEYS) if (y.key !== key && this.refused.get(y.key) === 'duplicate') this.refused.delete(y.key);
    this.apply({ [x.field]: t });
    void this.registerHotkeys();
  }

  // ---- settings and actions -------------------------------------------------------------------------------------------------

  private apply(patch: Record<string, unknown>): void {
    const before = this.store.settings();
    const next = this.store.setSettings(patch);
    if (next === before) { this.renderView(); return; }
    if (next.tolerancePct !== before.tolerancePct) for (const dr of this.drivers.values()) dr.setTolerance(next.tolerancePct);
    if (next.extraWaitS !== before.extraWaitS) for (const dr of this.drivers.values()) dr.setExtraWait(next.extraWaitS);
    if (next.visible !== before.visible) {
      this.feed.setVisible(next.visible);
      if (!next.visible) void this.endMove(false);
      const o = this.d.host.overlays;
      if (o !== undefined && this.overlayId !== null) void o.update({ id: this.overlayId, visible: next.visible }).catch(() => undefined);
    }
    if (next.density !== before.density || next.unit !== before.unit || next.opacity !== before.opacity || (next.visible && !before.visible)) this.feed.post(this.config());
    if (this.moving && next.anchor !== before.anchor) this.postMove();
    if (next.anchor !== before.anchor || next.offsetX !== before.offsetX || next.offsetY !== before.offsetY || next.widthPx !== before.widthPx) void this.place(false);
    this.update();
  }

  private actions(): Actions {
    const d = this.d;
    return {
      number: (field, value, final) => {
        const t = this.debounce.get(field);
        if (t !== undefined) { d.timers.clearTimeout(t); this.debounce.delete(field); }
        if (final) { this.apply({ [field]: value }); this.view.restoreNumbers(); return; }
        this.debounce.set(field, d.timers.setTimeout(() => { this.debounce.delete(field); this.apply({ [field]: value }); }, DEBOUNCE_MS));
      },
      numberBad: () => { this.view.restoreNumbers(); },
      visible: (on) => { this.apply({ visible: on }); },
      anchor: (a) => { this.apply({ anchor: a }); },
      density: (v) => { this.apply({ density: v }); },
      unit: (u) => { this.apply({ unit: u }); },
      hull: (key, typeId) => {
        this.msg.delete(key);
        this.store.setHull(key, typeId);
        this.drivers.get(key)?.setHull(this.ship.hullFor(key));
        this.update();
      },
      esiUse: (key, on) => { void this.esiUse(key, on); },
      reauth: (key) => {
        // The call starts inside the click's own turn (a gesture); only its answer is awaited.
        void this.ship.reauthorise(key).then((code) => { if (code !== null) this.msg.set(key, 'The sign-in dialog could not be opened.'); this.view.invalidate(); this.update(); });
      },
      reset: (key) => {
        const t = this.drivers.get(key)?.resetHold() ?? null;
        if (t !== null) this.store.setResetT(key, t);
        this.update();
      },
      orca: (key, on) => { this.store.setOrca(key, on); this.update(); },
      resetAllButOrca: () => { this.resetAllButHauler(); },
      move: () => { if (this.moving || this.ctPending) void this.endMove(false); else void this.startMove(); },
      opacity: (v) => { this.apply({ opacity: v }); },
      chord: (id, text) => { this.setChord(id, text); },
      recording: (on) => { if (on) this.recordingStarted(); else this.recordingCancelled(); },
      allow: () => {
        const p = d.host.permissions;
        if (p === undefined) return;
        void p.request({ esi: [SHIP_SCOPE] }).then(() => { this.update(); }, () => { this.update(); });
      },
    };
  }

  /** The Reset all but Hauler/Command button and its hotkey: every row that has mined, except those marked (stored as `orca`); with none marked, every row (the button's title says so). */
  private resetAllButHauler(): void {
    for (const [key, drv] of this.drivers) {
      if (!drv.mined || this.store.char(key).orca === true) continue;
      const t = drv.resetHold();
      if (t !== null) this.store.setResetT(key, t);
    }
    this.update();
  }

  private async esiUse(key: string, on: boolean): Promise<void> {
    this.msg.delete(key);
    if (on) {
      // turnOn starts its permission request in this click's own turn; only the answer is awaited here.
      const r = await this.ship.turnOn(key);
      if (r === 'declined') this.msg.set(key, 'ESI was not allowed: your pick is used.');
      else if (r === 'no_character') this.msg.set(key, 'ESI needs a character signed in to EVE-Cyno.');
      else if (r !== 'on') this.msg.set(key, 'The ESI ship type could not be turned on.');
    } else this.ship.turnOff(key);
    this.drivers.get(key)?.setHull(this.ship.hullFor(key));
    this.view.invalidate();
    this.update();
  }
}

/** Starts the main page: loads the storage first, then wires the controls and the events. */
export async function startMain(d: MainDeps): Promise<MainApp> {
  const store = new Store(d.host.storage, { now: d.now });
  await store.load();
  const app = new MainApp(d, store);
  await app.start();
  return app;
}
