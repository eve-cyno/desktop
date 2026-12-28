// The pin layer: under KWin a pinned host window carries the on-screen-display window type, which keeps it above an active
// fullscreen client (EVE in "Fixed window" mode). cynod sets the type (`windows.setPinLayer`); this class asks for it and remembers which
// windows have it. Anywhere else (Windows, another window manager) it does nothing and `active` stays false.
//
// KWin lays a window out when its own activation or keep-above changes, not when its type changes, so the owner of a window re-asserts
// keep-above after the type landed (see `LayerSync`). KWin also puts a window of this layer back at the lower centre of
// the active output whenever its size changes: `settle` notices a size change and moves the window back to where it was.
import type { Point } from './windowdrag';

export type LayerWindow = { getNativeWindowHandle(): Buffer; isDestroyed(): boolean; getSize?(): number[] };
export type LayerCall = (id: number, on: boolean) => Promise<boolean>;
/** The host's own windows' X positions (physical pixels, root coordinates), through cynod. */
/** An X origin and, when cynod reports it, the window's size in physical pixels. */
export type Placed = Point & { w?: number; h?: number };
export type LayerMove = { position(id: number): Promise<Placed>; moveTo(id: number, p: Point): Promise<unknown> };

export const SETTLE_MS = 150;

type Anchor = { pos: Point; size: string; timer?: NodeJS.Timeout };

export class PinLayer {
  private readonly on = new WeakSet<object>();
  private readonly chain = new WeakMap<object, Promise<unknown>>();
  private readonly anchors = new WeakMap<object, Anchor>();
  /** Windows whose next size change is the host's own re-layout (see `expectResize`), not a re-placement by KWin. */
  private readonly flux = new WeakSet<object>();
  private readonly moving = new WeakMap<object, { next?: Point }>();
  /** cynod said the window manager is not KWin: nothing to do for the rest of the run. */
  private unsupported: boolean;

  constructor(private readonly call: LayerCall, platform: string = process.platform, private readonly move?: LayerMove, private readonly settleMs = SETTLE_MS,
    /** The displays' work areas in the same physical pixels as the X positions; without it a re-placed window always goes back. */
    private readonly workAreas?: () => { x: number; y: number; width: number; height: number }[]) {
    this.unsupported = platform !== 'linux';
  }

  /** Whether the window carries the layer type right now. */
  active(w: object): boolean { return this.on.has(w); }
  /** False where the layer cannot exist (not Linux, not KWin): callers do not retry. */
  supported(): boolean { return !this.unsupported; }

  /** Puts the window on the layer (`on`) or back to the normal type; resolves to whether the window has the layer afterwards. Never throws. */
  set(w: LayerWindow, on: boolean): Promise<boolean> {
    // One call at a time per window, so the last request is the one that stays.
    const run = (this.chain.get(w) ?? Promise.resolve()).then(() => this.apply(w, on));
    this.chain.set(w, run.catch(() => {}));
    return run;
  }

  private async apply(w: LayerWindow, on: boolean): Promise<boolean> {
    if (this.unsupported || w.isDestroyed() || this.on.has(w) === on) return this.on.has(w);
    try {
      const id = w.getNativeWindowHandle().readUInt32LE(0);
      const applied = await this.call(id, on);
      if (!applied) { this.unsupported = true; this.on.delete(w); return false; } // cynod: the window manager is not KWin
      if (on) { this.on.add(w); await this.anchorNow(w); } else { this.on.delete(w); this.dropAnchor(w); }
    } catch (e) {
      // A failed call (sidecar down, a read error in cynod) is not "not KWin": the owner asks again.
      console.warn('PIN_LAYER_FAILED', String((e as { code?: unknown } | null)?.code ?? 'error')); // the code only: never a title or a name
    }
    return this.on.has(w);
  }

  // ---- position: moves by the host, and putting a window back after KWin re-placed it -------------------------------------------

  private idOf(w: LayerWindow): number { return w.getNativeWindowHandle().readUInt32LE(0); }
  /** The size key of a window: the X size in physical pixels (a scale-factor change that keeps the DIP size still shows), else Electron's DIP size. */
  private sizeOf(w: LayerWindow, p?: Placed): string { return p?.w !== undefined && p.h !== undefined ? `${p.w}x${p.h}` : JSON.stringify(w.getSize?.() ?? []); }

  /** The window's X origin now; undefined when it cannot be read. */
  async position(w: LayerWindow): Promise<Placed | undefined> {
    if (!this.move || w.isDestroyed()) return undefined;
    try { return await this.move.position(this.idOf(w)); } catch { return undefined; }
  }

  /** Moves the window to this X origin, without touching its size. Calls are coalesced: only the newest target waits behind a call in flight. */
  moveTo(w: LayerWindow, p: Point): void {
    if (!this.move || w.isDestroyed()) return;
    const st = this.moving.get(w);
    if (st) { st.next = p; return; }
    const mine: { next?: Point } = {};
    this.moving.set(w, mine);
    const step = (q: Point): void => {
      void this.move!.moveTo(this.idOf(w), q).catch(() => {}).then(() => {
        const n = mine.next;
        mine.next = undefined;
        if (n && !w.isDestroyed()) step(n); else this.moving.delete(w);
      });
    };
    step(p);
  }

  private async anchorNow(w: LayerWindow): Promise<void> {
    const pos = await this.position(w);
    if (pos) this.anchors.set(w, { pos: { x: pos.x, y: pos.y }, size: this.sizeOf(w, pos) });
  }

  private dropAnchor(w: object): void {
    this.flux.delete(w);
    const a = this.anchors.get(w);
    if (a?.timer) clearTimeout(a.timer);
    this.anchors.delete(w);
  }

  /**
   * The window leaves a maximised or minimised state: Electron puts the window's frame inset (the shadow margin: the X window is larger than
   * its bounds by 16/10 px and its origin moves out by as much) back a moment AFTER KWin restored the geometry, so the anchor taken at the layer
   * call holds the geometry from before the inset. The next size change seen by `settle` is that inset, not KWin's re-placement: the new place
   * is adopted instead of putting the window back to the stale anchor (measured on KWin: the window came back 16/10 px off).
   */
  expectResize(w: LayerWindow): void { this.flux.add(w); }

  /**
   * The window moved or was resized (not by a host drag). Once it has been quiet for a moment: if its size is the one it had, the new position
   * is where it belongs now; if the size changed, KWin has re-placed it, so it goes back to where it was.
   */
  settle(w: LayerWindow): void {
    const a = this.anchors.get(w);
    if (!a || !this.on.has(w)) return;
    if (a.timer) clearTimeout(a.timer);
    a.timer = setTimeout(() => { void this.settleNow(w); }, this.settleMs);
    a.timer.unref?.();
  }

  private async settleNow(w: LayerWindow): Promise<void> {
    const a = this.anchors.get(w);
    if (!a || w.isDestroyed() || !this.on.has(w)) return;
    const pos = await this.position(w);
    if (!pos || this.anchors.get(w) !== a) return;
    const size = this.sizeOf(w, pos);
    const inFlux = this.flux.delete(w);
    if (size !== a.size && inFlux) { a.size = size; a.pos = { x: pos.x, y: pos.y }; return; }
    if (size !== a.size) {
      // KWin re-placed the window after a size change. Back to where it was, unless that place is gone (an output was removed): then the
      // new place is the right one.
      const back = this.onDisplay(a);
      a.size = size;
      if (back) this.moveTo(w, a.pos); else a.pos = { x: pos.x, y: pos.y };
      return;
    }
    a.pos = { x: pos.x, y: pos.y };
  }

  /** Whether the anchored window's centre is on some display's work area (true when the work areas are unknown). */
  private onDisplay(a: Anchor): boolean {
    const areas = this.workAreas?.();
    if (!areas || areas.length === 0) return true;
    const m = /^(\d+)x(\d+)$/.exec(a.size);
    const cx = a.pos.x + (m ? Number(m[1]) / 2 : 0), cy = a.pos.y + (m ? Number(m[2]) / 2 : 0);
    return areas.some(r => cx >= r.x && cx < r.x + r.width && cy >= r.y && cy < r.y + r.height);
  }

  /** A host drag ended: the window is where the user left it. */
  async rest(w: LayerWindow): Promise<void> { if (this.on.has(w)) await this.anchorNow(w); }
}

/**
 * Keeps one window's layer as its owner wants it. `wanted` says whether the window should be on the layer now (pinned, not shielded, not
 * minimised, not maximised); `reassert` toggles keep-above off and on again, which makes KWin lay the window out with the type it has now
 * (it does not on a type change alone). `changed` tells the page. A failed call is tried again a few times, and by `sync()` on a restart of cynod.
 */
export class LayerSync {
  /** The layer state KWin was last made to lay the window out with (keep-above re-asserted after it). */
  private asserted: boolean;

  constructor(
    private readonly pl: PinLayer, private readonly w: LayerWindow,
    private readonly o: { wanted(): boolean; reassert(): void; changed(): void },
    private readonly retryMs = 2_000,
  ) { this.asserted = pl.active(w); }

  /** A `leave` is waiting for its layer call. */
  private leaving = false;

  /**
   * A minimise or maximise of a window on the layer: `flag(true)` marks the owner's "leaving" state (its `wanted()` reads it), the window
   * goes off the layer, then `act` runs. A second call inside the same cynod round trip is ignored (it would act on a window already acted
   * on). If the drop failed (the sidecar is down) the window is still on the layer, which KWin will not minimise or maximise: the flag is
   * cleared again and `act` does not run, so the window is not left in a state that only a manual minimise and restore would clear.
   */
  leave(flag: (on: boolean) => void, act: () => void): void {
    if (this.leaving) return;
    this.leaving = true;
    flag(true);
    this.sync(0, () => {
      this.leaving = false;
      if (this.w.isDestroyed()) return;
      if (this.pl.active(this.w)) { flag(false); return; } // the drop failed: still pinned on the layer, as before
      act();
    });
  }

  /** `after` runs once the layer is as wanted and keep-above was re-asserted (the minimise and maximise paths act then). */
  sync(attempt = 0, after?: () => void): void {
    const { pl, w } = this;
    if (w.isDestroyed()) return; // closed to the tray, then a cynod restart: `wanted()` would throw on a destroyed window
    void pl.set(w, this.o.wanted()).then(() => {
      if (w.isDestroyed()) return;
      // Decided when this call is applied, against the state at the last re-assert: two opposite changes inside one round trip (a prompt
      // answered while the next one waits, a double click on the pin button) still end with a re-assert after the last type change.
      try {
        if (pl.active(w) !== this.asserted) { this.asserted = pl.active(w); this.o.reassert(); }
        this.o.changed();
      } finally { after?.(); } // `after` always runs: a throwing owner callback must not leave a `leave` pending for good
      if (pl.active(w) !== this.o.wanted() && pl.supported() && attempt < 3) {
        setTimeout(() => { if (!w.isDestroyed()) this.sync(attempt + 1); }, this.retryMs).unref();
      }
    });
  }
}
