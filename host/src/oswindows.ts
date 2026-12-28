// The window service: the EVE windows as plugins see them, who is watching them, the three actions that move focus and the window moves of API 1.29.0. Pure
// (no Electron): the sidecar, the screen and the native calls are injected. Logs carry window ids and counts only, never titles.
import type { DisplayInfo, Rect, WindowBoundsItem, WindowBoundsResult, WindowInfo, WindowMoveSupport } from '@eve-cyno/plugin-api';
import { fail } from './hostapi/registry';
import type { Granted } from './grants';
import type { OsSettingsData } from './ossettings';
import { pollIntervalMs, toWindowInfo } from './windowsview';
import type { PxRect, Snapshot } from './windowsview';

/**
 * Whether a Linux Wayland session moves EVE windows (API 1.29.0, `windows.setBounds`). EVE runs there as an XWayland window, and KWin, the X11 window
 * manager of XWayland, honours the `_NET_MOVERESIZE_WINDOW` request cynod sends: measured in the nested KWin of scripts/kwin-wayland.sh (frame 0x0,
 * Static gravity exact at scale 1 and 1.25; cynod TestSetBounds_X11 with CYNOD_MOVE_NESTED=1). This one
 * constant decides it: false makes a Wayland session answer `{ supported: false, why: 'wayland' }` and `setBounds` `unavailable`.
 */
export const WAYLAND_XWAYLAND_MOVE = true;

/** The Linux session as the window moves see it: `wayland` when WAYLAND_DISPLAY is set, and whether there is an X display (cynod's X connection). */
export type WindowSession = { type: 'x11' | 'wayland'; xDisplay: boolean };

/**
 * The session rule, pinned by a test: `WAYLAND_DISPLAY` set and not empty is a Wayland session; XDG_SESSION_TYPE is ignored, because the headless
 * runner (scripts/headless.sh) unsets WAYLAND_DISPLAY but keeps an inherited XDG_SESSION_TYPE=wayland while the product runs on Xvfb. main.ts reads it once.
 */
export const windowSession = (env: Record<string, string | undefined>): WindowSession =>
  ({ type: env.WAYLAND_DISPLAY ? 'wayland' : 'x11', xDisplay: Boolean(env.DISPLAY) });

/**
 * `windows.moveSupport()`: Windows moves (SetWindowPos); Linux moves through cynod's X connection, on a Wayland session only while `xwaylandMove`
 * (WAYLAND_XWAYLAND_MOVE) is on; without an X display nothing moves; any other system says `platform`.
 */
export function moveSupportFor(platform: NodeJS.Platform, session: WindowSession, xwaylandMove: boolean = WAYLAND_XWAYLAND_MOVE): WindowMoveSupport {
  if (platform === 'win32') return { supported: true };
  if (platform !== 'linux') return { supported: false, why: 'platform' };
  if (session.type === 'wayland' && (!xwaylandMove || !session.xDisplay)) return { supported: false, why: 'wayland' };
  if (!session.xDisplay) return { supported: false, why: 'platform' };
  return { supported: true };
}

// The read-back of windows.setBounds: fresh snapshots READBACK_MS apart, at most READBACK_READS, compared in DIP. Within READBACK_NEAR of the
// target is `ok` (it covers the ±1 DIP of the DIP-px rounding and a window already in place).
export const READBACK_MS = 150;
export const READBACK_READS = 3;
export const READBACK_NEAR = 2;
// cynod's limits of one item (x11.CheckBoundsItems): x and y in the 16-bit X11 range, a size of 1 to 32767 px.
const PX_MIN = -32768, PX_MAX = 32767;

type MoveAnswer = { id: number; moved: boolean; reason?: string };
const sameRect = (a: Rect, b: Rect, tol = 0): boolean =>
  Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol && Math.abs(a.width - b.width) <= tol && Math.abs(a.height - b.height) <= tol;
const overlaps = (r: Rect, d: Rect): boolean => r.x < d.x + d.width && d.x < r.x + r.width && r.y < d.y + d.height && d.y < r.y + r.height;

export type Emit = (event: string, data: unknown) => void;

/** The Win32 calls the Windows focus path needs (win32.ts; injected so the path runs under test on any OS). */
export type NativeWindows = {
  isIconic(hwnd: bigint): boolean;
  isWindow(hwnd: bigint): boolean;
  showWindow(hwnd: bigint, cmd: number): void;
  focusWindow(hwnd: bigint): boolean;
  hwndFromId(id: number): bigint;
};
export const SW_RESTORE = 9;

export type WindowDeps = {
  cynod: { call<T>(method: string, params?: unknown): Promise<T>; on(event: string, fn: (data: unknown) => void): unknown };
  screen: { displays(): DisplayInfo[]; toDip(r: PxRect, displays?: DisplayInfo[]): Rect; fromDip(r: Rect, displays?: DisplayInfo[]): PxRect; onChange(f: () => void): void };
  /** The Linux session (main.ts, `windowSession(process.env)` read once); default: this process's environment. */
  session?: WindowSession;
  /** Test seam: what a Wayland session does; default WAYLAND_XWAYLAND_MOVE. The product never sets it. */
  waylandMoves?: boolean;
  /** The read-back's wait (default: a timer). */
  sleep?: (ms: number) => Promise<void>;
  settings: () => OsSettingsData;
  hostKey: Buffer;
  platform: NodeJS.Platform;
  /** The vault names (vaultcache.ts); without it no window carries a `characterId`. */
  vault?: { idByName(): ReadonlyMap<string, number> | null; settled(): Promise<void>; ensure(): void };
  /** Windows only. */
  native?: () => NativeWindows;
  /** Told of every character key handed to a plugin (the data reset keeps overlay positions saved under these). */
  onKey?: (pluginId: string, key: string) => void;
};

type Sub = { pageId: string; pluginId: string; granted: Granted; provides: boolean; emit: Emit; lastList?: string; lastActive?: number | null };

const MAX_MINIMIZE = 64;

// A cynod failure as a plugin may see it. Its `bad_params` means the host built a bad request (a host bug, never the plugin's
// doing); its `not_permitted` ("not a listed window") means the id vanished between the host's check and the call.
function fromSidecar(e: unknown): Error {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === 'bad_params') return fail('internal', 'window request refused');
  if (code === 'not_permitted') return fail('not_found', 'window');
  return e as Error; // other codes (sidecar_down, unsupported, timeout) are mapped by the dispatcher
}

export class WindowService {
  private subs = new Map<string, Sub>();
  private internal = new Set<(s: Snapshot) => void>();
  private last: Snapshot | null = null;
  private lastOther: number | null = null;
  private wanted = 0;                                   // the interval the subscribers call for now
  private sent: { ms: number; extra: string } | null = null; // what the sidecar was last told
  private displaysSubs = new Set<string>();

  constructor(private deps: WindowDeps) {
    deps.cynod.on('windows.snapshot', data => this.onSnapshot(data));
    deps.cynod.on('cynod.started', () => { // a restarted sidecar has no poller; subscribers get the list as it is now
      this.sent = null; this.plan();
      if (this.subs.size > 0) void this.snapshot().then(() => this.deps.vault?.settled()).then(() => this.pump(), () => undefined); // after the vault, so characterId is kept
    });
    deps.cynod.on('vault.changed', () => { void this.deps.vault?.settled().then(() => this.pump()); });
    deps.screen.onChange(() => this.displaysChanged());
  }

  private extra = (): string[] => this.deps.settings().extraWindowClasses;

  // ---- fresh data ------------------------------------------------------------------------------------------------------

  async snapshot(): Promise<Snapshot> {
    let s: Snapshot;
    try { s = await this.deps.cynod.call<Snapshot>('windows.snapshot', { extra: this.extra() }); } catch (e) { throw fromSidecar(e); }
    this.observe(s);
    return s;
  }

  async listFor(pluginId: string, g: Granted, provides: boolean): Promise<WindowInfo[]> {
    const s = await this.snapshot();
    if (g.characters !== 'none') await this.deps.vault?.settled();
    return this.view(s, pluginId, g, provides);
  }

  displays(): DisplayInfo[] { return this.deps.screen.displays(); }

  private view(s: Snapshot, pluginId: string, g: Granted, provides: boolean): WindowInfo[] {
    const displays = this.deps.screen.displays(); // once per view, not once per window
    return s.windows.map(w => {
      const info = toWindowInfo(w, {
        pluginId, granted: g, providesServices: provides, hostKey: this.deps.hostKey, vault: this.deps.vault?.idByName() ?? null, active: s.active, toDip: r => this.deps.screen.toDip(r, displays),
      });
      if (info.key !== null) this.deps.onKey?.(pluginId, info.key);
      return info;
    });
  }

  // ---- subscriptions -----------------------------------------------------------------------------------------------------

  subscribe(pageId: string, pluginId: string, g: Granted, emit: Emit, provides: boolean): void {
    const sub: Sub = { pageId, pluginId, granted: g, provides, emit };
    if (g.characters !== 'none') this.deps.vault?.ensure(); // the names for characterId
    if (this.last) { // the page asks for changes from now on; it reads the current state with list()
      const l = this.view(this.last, pluginId, g, provides);
      sub.lastList = JSON.stringify(l);
      sub.lastActive = l.find(w => w.active)?.id ?? null;
    }
    this.subs.set(pageId, sub);
    this.displaysSubs.add(pageId);
    this.plan();
  }

  unsubscribe(pageId: string): void {
    this.displaysSubs.delete(pageId);
    if (this.subs.delete(pageId)) this.plan();
  }

  forgetPlugin(pluginId: string): void {
    let any = false;
    for (const [id, s] of this.subs) if (s.pluginId === pluginId) { this.subs.delete(id); this.displaysSubs.delete(id); any = true; }
    if (any) this.plan();
  }

  /** True when this plugin has a page subscribed (it is then not idle). */
  holds(pluginId: string): boolean { for (const s of this.subs.values()) if (s.pluginId === pluginId) return true; return false; }

  /** The host's own consumers (thumbnails, the hotkey router) take every snapshot like a subscriber does. */
  addInternal(fn: (s: Snapshot) => void): () => void {
    this.internal.add(fn);
    this.plan();
    return () => { if (this.internal.delete(fn)) this.plan(); };
  }

  /** The settings changed: the sidecar gets the new classes (and the current list is stale for subscribers). */
  settingsChanged(): void { this.plan(); }

  // ---- state --------------------------------------------------------------------------------------------------------------

  latest(): Snapshot | null { return this.last; }
  isActive(id: number): boolean { return id !== 0 && this.last?.active === id; }
  interval(): number { return this.wanted; }

  // ---- polling --------------------------------------------------------------------------------------------------------

  // The sidecar is told only when the interval or the classes change. Re-sent after a restart (`sent = null`).
  private plan(): void {
    const clients = this.last?.windows.filter(w => w.kind === 'client').length ?? 0;
    this.wanted = pollIntervalMs(this.subs.size + this.internal.size, clients);
    const want = { ms: this.wanted, extra: JSON.stringify(this.extra()) };
    if (this.sent?.ms === want.ms && this.sent.extra === want.extra) return;
    if (want.ms === 0 && (this.sent?.ms ?? 0) === 0) return; // nothing is running, nothing to stop
    this.sent = want;
    void this.deps.cynod.call('windows.watch', { intervalMs: want.ms, extra: this.extra() }).catch(e => {
      this.sent = null; // try again on the next change
      console.warn(`windows.watch failed (${String((e as { code?: unknown } | null)?.code ?? 'error')})`);
    });
  }

  private onSnapshot(data: unknown): void {
    const s = data as Snapshot | null;
    if (!s || !Array.isArray(s.windows) || typeof s.active !== 'number') return;
    this.observe(s);
    this.pump();
  }

  private observe(s: Snapshot): void {
    this.last = s;
    if (s.active !== 0 && !s.windows.some(w => w.id === s.active)) this.lastOther = s.active;
  }

  // Delivers the latest snapshot: to the host's own consumers, and to each subscriber what changed for it.
  private pump(): void {
    const s = this.last;
    if (!s) return;
    for (const fn of [...this.internal]) { try { fn(s); } catch (e) { console.warn(`windows consumer failed (${(e as Error)?.name ?? 'error'})`); } }
    for (const sub of this.subs.values()) {
      const l = this.view(s, sub.pluginId, sub.granted, sub.provides);
      const json = JSON.stringify(l);
      const active = l.find(w => w.active)?.id ?? null;
      try {
        if (json !== sub.lastList) sub.emit('windows.changed', l);
        if (active !== sub.lastActive) sub.emit('windows.activeChanged', { id: active });
      } catch { /* a closed port is dropped */ }
      sub.lastList = json; sub.lastActive = active;
    }
    this.plan(); // the number of clients may have moved the interval
  }

  private displaysChanged(): void {
    const d = this.displays();
    for (const id of this.displaysSubs) {
      try { this.subs.get(id)?.emit('windows.displaysChanged', d); } catch { /* a closed port is dropped */ }
    }
  }

  // ---- actions -------------------------------------------------------------------------------------------------------------

  private async cynodCall(method: string, params: Record<string, unknown>): Promise<void> {
    try { await this.deps.cynod.call(method, { ...params, extra: this.extra() }); } catch (e) { throw fromSidecar(e); }
  }

  private native(): NativeWindows {
    if (!this.deps.native) throw fail('unavailable', 'window focus is not available');
    return this.deps.native();
  }

  /** The caller has checked that `id` is listed and spent the credit. */
  async focus(id: number): Promise<void> {
    if (this.deps.platform !== 'win32') return this.cynodCall('windows.focus', { id });
    const n = this.native();
    const h = n.hwndFromId(id);
    if (n.isIconic(h)) n.showWindow(h, SW_RESTORE);
    if (!n.focusWindow(h)) throw fail('unavailable', 'refused by the OS');
  }

  async minimize(ids: number[]): Promise<void> {
    if (ids.length > MAX_MINIMIZE) throw fail('too_large', `at most ${MAX_MINIMIZE} ids`);
    await this.cynodCall('windows.minimize', { ids });
  }

  /** False when there is no such window any more (Windows can tell; on Linux the sidecar answers when it is asked). */
  lastOtherAlive(): boolean {
    if (this.lastOther === null) return false;
    if (this.deps.platform !== 'win32') return true;
    const n = this.native();
    return n.isWindow(n.hwndFromId(this.lastOther));
  }

  /** The user's extra window classes, in their order (a copy). The caller applies the class-name rule. */
  extraClasses(): string[] { return [...this.extra()]; }

  moveSupport(): WindowMoveSupport {
    return moveSupportFor(this.deps.platform, this.deps.session ?? windowSession(process.env), this.deps.waylandMoves ?? WAYLAND_XWAYLAND_MOVE);
  }

  /**
   * windows.setBounds (API 1.29.0). The caller has checked the shape, the page, the plugin and that it holds a move credit; `pay` spends that credit and
   * throws when it is gone. Every refusal of the whole call (unavailable, a listed `other` window, a rectangle out of the system's range) comes before
   * `pay`, so it keeps the act. One snapshot decides `gone` and `off_display`; the rest go to cynod in one call, which answers per item and never changes
   * a window's state; each item cynod moved is read back. Logs nothing (ids and rectangles are the plugin's).
   */
  async setBounds(items: WindowBoundsItem[], pay: () => void): Promise<WindowBoundsResult[]> {
    if (!this.moveSupport().supported) throw fail('unavailable', 'this host does not move windows here');
    const before = await this.snapshot();
    const byId = new Map(before.windows.map(w => [w.id, w]));
    if (items.some(it => byId.get(it.id)?.kind === 'other')) throw fail('not_permitted', 'only EVE windows can be moved');
    const displays = this.deps.screen.displays();
    const out: (WindowBoundsResult | undefined)[] = items.map(it =>
      !byId.has(it.id) ? { id: it.id, ok: false, reason: 'gone' }
        : !displays.some(d => overlaps(it.bounds, d.bounds)) ? { id: it.id, ok: false, reason: 'off_display' }
          : undefined);
    const send = items.flatMap((it, i) => out[i] ? [] : [{ i, id: it.id, target: it.bounds, px: this.deps.screen.fromDip(it.bounds, displays) }]);
    for (const s of send) {
      const p = s.px;
      if (![p.x, p.y].every(v => Number.isInteger(v) && v >= PX_MIN && v <= PX_MAX) || ![p.width, p.height].every(v => Number.isInteger(v) && v >= 1 && v <= PX_MAX)) {
        throw fail('bad_params', `the bounds of window ${s.id} are out of this desktop's range`);
      }
    }
    pay(); // one act, one call, whatever the number of items
    if (send.length === 0) return out as WindowBoundsResult[];
    let answer: MoveAnswer[];
    try {
      answer = await this.deps.cynod.call<MoveAnswer[]>('windows.setBounds', { items: send.map(s => ({ id: s.id, x: s.px.x, y: s.px.y, w: s.px.width, h: s.px.height })), extra: this.extra() });
    } catch (e) {
      // its not_permitted is a listed `other` window (one that changed kind since the host's snapshot)
      // The credit is already spent here (`pay()` ran above): a window that changes kind between the host's check and this call still costs the act.
      if ((e as { code?: unknown } | null)?.code === 'not_permitted') throw fail('not_permitted', 'only EVE windows can be moved');
      throw fromSidecar(e);
    }
    const said = new Map(Array.isArray(answer) ? answer.map(a => [a?.id, a]) : []);
    const toDip = (id: number, s: Snapshot, ds: DisplayInfo[]): Rect | undefined => {
      const w = s.windows.find(x => x.id === id);
      return w ? this.deps.screen.toDip({ x: w.x, y: w.y, width: w.w, height: w.h }, ds) : undefined;
    };
    const pending = new Map<number, { i: number; target: Rect; before: Rect; last?: Rect }>();
    for (const s of send) {
      const a = said.get(s.id);
      if (a?.moved === true) pending.set(s.id, { i: s.i, target: s.target, before: toDip(s.id, before, displays) ?? s.target });
      else out[s.i] = { id: s.id, ok: false, reason: a?.reason === 'minimized' || a?.reason === 'maximized' || a?.reason === 'gone' ? a.reason : 'refused' };
    }
    // The read-back: a window at its target is done; one moved elsewhere is done once two reads agree; one still where it was is read again.
    for (let read = 0; read < READBACK_READS && pending.size > 0; read++) {
      await (this.deps.sleep ?? (ms => new Promise<void>(r => setTimeout(r, ms))))(READBACK_MS);
      let snap: Snapshot;
      try { snap = await this.snapshot(); } catch { continue; }
      const ds = this.deps.screen.displays();
      for (const [id, p] of pending) {
        const now = toDip(id, snap, ds);
        if (!now) { out[p.i] = { id, ok: false, reason: 'gone' }; pending.delete(id); continue; }
        if (sameRect(now, p.target, READBACK_NEAR) || (!sameRect(now, p.before) && p.last !== undefined && sameRect(now, p.last))) {
          out[p.i] = { id, ok: true, bounds: now }; pending.delete(id); continue;
        }
        p.last = now;
      }
    }
    // Still open after the last read: moved (elsewhere) is ok with where it is; never seen to move is refused.
    for (const [id, p] of pending) out[p.i] = p.last !== undefined && !sameRect(p.last, p.before) ? { id, ok: true, bounds: p.last } : { id, ok: false, reason: 'refused' };
    return out as WindowBoundsResult[];
  }

  async focusLastOther(): Promise<void> {
    const id = this.lastOther;
    if (id === null) throw fail('not_found', 'no other window');
    if (this.deps.platform !== 'win32') return this.cynodCall('windows.focusOther', { id });
    const n = this.native();
    const h = n.hwndFromId(id);
    if (!n.isWindow(h)) throw fail('not_found', 'no other window');
    if (!n.focusWindow(h)) throw fail('unavailable', 'refused by the OS');
  }
}
