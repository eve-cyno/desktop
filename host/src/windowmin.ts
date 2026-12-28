// Window minimum sizes under the text size: a host window's minimum is its base minimum times the step, rounded up and
// never above the work area of the display it is on. `setMinimumSize` alone does not grow a smaller window under every window manager (openbox: measured),
// so a window below the new minimum is resized here. No Electron import: the window is a small interface, the selftests use fakes.
import type { DisplayInfo, Rect } from '@eve-cyno/plugin-api';
import { scaledMin } from './textsize';
import type { TextSize } from './textsize';
import { displayOf } from './windowstate';

type Size = { width: number; height: number };

/** The part of `BaseWindow` that `applyWindowMin` uses. */
export interface MinWindow {
  setMinimumSize(width: number, height: number): void;
  getBounds(): Rect;
  setSize(width: number, height: number): void;
  setBounds(bounds: Rect): void;
  isMaximized(): boolean;
  isFullScreen(): boolean;
  isMinimized(): boolean;
  isDestroyed(): boolean;
}

/** The work area of the display most of `bounds` is on; the primary display (else the first) when it is on none or unknown. */
export function workAreaOf(bounds: Rect | undefined, displays: DisplayInfo[]): Rect | undefined {
  const d = (bounds ? displayOf(bounds, displays) : undefined) ?? displays.find(x => x.primary) ?? displays[0];
  return d?.workArea;
}

/** The bounds a window below `min` grows to: the larger of each side, its top-left kept unless that would leave the work area. Undefined when it is big enough. */
export function growTarget(cur: Rect, min: Size, work: Rect | undefined): Rect | undefined {
  const width = Math.max(cur.width, min.width), height = Math.max(cur.height, min.height);
  if (width === cur.width && height === cur.height) return undefined;
  if (!work) return { x: cur.x, y: cur.y, width, height };
  const x = Math.max(work.x, Math.min(cur.x, work.x + work.width - width));
  const y = Math.max(work.y, Math.min(cur.y, work.y + work.height - height));
  return { x, y, width, height };
}

/**
 * Sets the window's minimum for a step and grows a window that is now smaller. A maximised, full-screen or minimised window only gets the new minimum.
 * A window of the pin layer grows by size alone, after `expectResize` (KWin's re-placement is then adopted, as for maximise and restore); any other
 * window is also moved back inside the work area when the growth would leave it. Returns the minimum that was set.
 */
export function applyWindowMin<W extends MinWindow>(win: W, base: Size, size: TextSize, displays: DisplayInfo[], pin?: { active(w: W): boolean; expectResize(w: W): void }): Size {
  if (win.isDestroyed()) return scaledMin(base, size);
  const work = workAreaOf(win.getBounds(), displays);
  const capped = scaledMin(base, size, work);
  win.setMinimumSize(capped.width, capped.height);
  if (win.isMaximized() || win.isFullScreen() || win.isMinimized()) return capped;
  const cur = win.getBounds();
  const target = growTarget(cur, capped, work);
  if (!target) return capped;
  if (pin?.active(win)) { pin.expectResize(win); win.setSize(target.width, target.height); }
  else if (target.x !== cur.x || target.y !== cur.y) win.setBounds(target);
  else win.setSize(target.width, target.height);
  return capped;
}

/** How long a window's moves must rest before its display is read again (a drag sends a move per frame). */
export const MOVE_SETTLE_MS = 250;

/** Runs `fn` once after `ms`; returns the cancel. The selftests pass their own. */
export type After = (fn: () => void, ms: number) => () => void;
const realAfter: After = (fn, ms) => { const h = setTimeout(fn, ms); h.unref?.(); return () => clearTimeout(h); };

export interface MinFollowDeps<W extends MinWindow> {
  /** The window's minimum at 100 %. */
  base: Size;
  /** The current text size. */
  size: () => TextSize;
  displays: () => DisplayInfo[];
  pin?: { active(w: W): boolean; expectResize(w: W): void };
  /** A host drag runs: the check after a move waits until it has ended. */
  busy?: () => boolean;
  /** The work area the window is on changed and the minimum followed (the main window: the steps that fit may have moved). */
  onDisplay?: () => void;
  after?: After;
}

/**
 * Keeps a host window's minimum on the display it is on. The minimum is capped at that display's work area, so it is set again
 * when the text size changes (`apply`), when the window's moves have rested on another work area (`moved`), and when the displays change (`displaysChanged`):
 * 150 % on a large display, dragged onto a 1366x768 one, caps the minimum at that screen so the window can shrink to fit; back on the large display it grows again.
 */
export class MinFollower<W extends MinWindow> {
  private work: string;
  private cancel: (() => void) | undefined;

  constructor(private readonly win: W, private readonly d: MinFollowDeps<W>) { this.work = this.workKey(); }

  /** Sets the minimum for the current size and display now, and grows a window that is smaller (`applyWindowMin`). */
  apply(): void {
    this.stop();
    if (this.win.isDestroyed()) return;
    const before = this.work;
    applyWindowMin<W>(this.win, this.d.base, this.d.size(), this.d.displays(), this.d.pin);
    this.work = this.workKey();
    if (this.work !== before) this.d.onDisplay?.();   // the steps that fit may have moved (also when a size change or a restore is the first to see the new display)
  }

  /** The window moved: once its moves have rested, the minimum follows when the work area it is on changed. */
  moved(): void {
    this.stop();
    this.cancel = (this.d.after ?? realAfter)(() => { this.cancel = undefined; this.check(); }, MOVE_SETTLE_MS);
  }

  /** A display was added or removed, or its metrics changed: the minimum follows at once when the window's work area changed. */
  displaysChanged(): void { this.stop(); this.check(); }

  /** The window is gone: a pending check is dropped. */
  dispose(): void { this.stop(); }

  private stop(): void { this.cancel?.(); this.cancel = undefined; }

  private check(): void {
    if (this.win.isDestroyed()) return;
    if (this.d.busy?.()) { this.moved(); return; } // a host drag: look again once it has rested
    if (this.win.isMinimized() || this.workKey() === this.work) return;   // a minimised window reports bounds near -32000 on Windows: look again once it is restored
    this.apply();
  }

  private workKey(): string {
    if (this.win.isDestroyed()) return '';
    if (this.win.isMinimized()) return this.work ?? '';   // no display to read from: keep the last one
    const w = workAreaOf(this.win.getBounds(), this.d.displays());
    return w ? `${w.x},${w.y},${w.width},${w.height}` : '';
  }
}
