// The Electron side of an overlay window: a frameless, transparent BaseWindow that never takes focus, is always on top and has no
// taskbar entry. overlays.ts holds the rules; this adapter only does what a window does.
import { BaseWindow, screen } from 'electron';
import type { WebContentsView } from 'electron';
import type { Rect } from '@eve-cyno/plugin-api';
import type { OverlayFactory, OverlayWindowLike } from './overlays';

export class ElectronOverlayWindow implements OverlayWindowLike {
  readonly base: BaseWindow;
  private fill: WebContentsView | null = null;
  /** The rect the host placed, in DIP. */
  private placed: Rect;

  constructor(o: { bounds: Rect; title: string; parent?: OverlayWindowLike }) {
    this.base = new BaseWindow({
      frame: false, transparent: true, focusable: false, skipTaskbar: true, hasShadow: false, resizable: false, show: false,
      title: o.title, parent: o.parent instanceof ElectronOverlayWindow ? o.parent.base : undefined,
      x: o.bounds.x, y: o.bounds.y, width: o.bounds.width, height: o.bounds.height,
    });
    this.placed = { ...o.bounds };
    // Creation at a fractional display scale leaves the window up to 5 px larger on Windows; a second placement corrects it.
    this.base.setBounds(this.placed);
    // On Linux a `focusable: false` window is not managed by the window manager (no WM_STATE), so the window manager stacks it above every
    // managed window and ignores EWMH state requests for it: nothing more is sent.
    this.base.setAlwaysOnTop(true, 'screen-saver');
    this.base.setVisibleOnAllWorkspaces(true);
  }

  /** The plugin's page fills the window; it follows the window's size. */
  setFill(v: WebContentsView): void { this.fill = v; this.resizeFill(); }
  private resizeFill(): void {
    if (!this.fill || this.base.isDestroyed()) return;
    const [width, height] = this.base.getContentSize();
    this.fill.setBounds({ x: 0, y: 0, width, height });
  }

  setBounds(r: Rect): void { this.placed = { ...r }; this.base.setBounds(r); this.resizeFill(); }
  /**
   * The rect the host placed (DIP). Electron's own report is rounded outward at a fractional display scale (up to 1 DIP larger) and is
   * not what the rules check; the overlay manager is the only thing that moves an overlay.
   */
  getBounds(): Rect { return { ...this.placed }; }
  showInactive(): void { this.base.showInactive(); } // never show() or focus(): an overlay must not take focus from the game
  hide(): void { this.base.hide(); }
  moveTop(): void { this.base.moveTop(); }
  setIgnoreMouseEvents(b: boolean): void { this.base.setIgnoreMouseEvents(b); }
  close(): void { if (!this.base.isDestroyed()) this.base.close(); }
  handle(): Buffer { return this.base.getNativeWindowHandle(); }
  /** The X11 window id (the handle is 4 bytes on Linux). Used in logs only. */
  nativeId(): number {
    if (process.platform !== 'linux') return 0;
    const h = this.handle();
    return h.length >= 4 ? h.readUInt32LE(0) : 0;
  }
  scaleFactor(): number { return screen.getDisplayMatching(this.placed).scaleFactor; }
  addView(v: unknown): void { this.base.contentView.addChildView(v as WebContentsView); }
  onClosed(f: () => void): void { this.base.once('closed', f); }
}

export const electronOverlayFactory: OverlayFactory = o => new ElectronOverlayWindow(o);
