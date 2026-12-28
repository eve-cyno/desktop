// Page zoom of the host views: every view that shows host UI (main window, pop-outs, overview window) is created
// with an isolated zoom mode and the current factor, and follows each change of the text size. Isolated mode keeps the factor per webContents, so an
// overlay, a toast or a thumbnail (never tracked here) stays at 100 %. No Electron import: the views are passed in, the selftests use fakes.
import { DEFAULT_TEXT_SIZE, factorOf, normalizeTextSize, swallowsZoomKey, textSizeKeyAction } from './textsize';
import type { TextSize, ZoomAction } from './textsize';

/** The part of `WebContents` the tracker uses. */
export interface ZoomView {
  setZoomMode(mode: 'isolated'): void;
  setZoomFactor(factor: number): void;
  isDestroyed(): boolean;
  on(event: 'did-navigate' | 'destroyed', fn: () => void): unknown;
}

export class TextZoom {
  private size: TextSize = DEFAULT_TEXT_SIZE;
  private readonly views = new Set<ZoomView>();
  private readonly subs = new Set<() => void>();
  private stepper?: (a: ZoomAction) => void;
  private readonly mac = process.platform === 'darwin';

  get(): TextSize { return this.size; }
  factor(): number { return factorOf(this.size); }
  /** A host page's CSS width for a width in DIP (the layout width the page sees). */
  cssWidth(dip: number): number { return dip / this.factor(); }
  cssSize(s: { width: number; height: number }): { width: number; height: number } { return { width: s.width / this.factor(), height: s.height / this.factor() }; }

  /** `webPreferences` of a new host view: the first paint is already at the factor. */
  webPreferences(): { zoomMode: 'isolated'; zoomFactor: number } { return { zoomMode: 'isolated', zoomFactor: this.factor() }; }

  /**
   * Starts following a host view: applies the factor now and again after each committed navigation (idempotent; the factor survives a reload and a
   * crash restart by itself, as measured), and forgets the view when it is destroyed.
   */
  track(wc: ZoomView): void {
    if (this.views.has(wc)) return;
    this.views.add(wc);
    this.apply(wc);
    wc.on('did-navigate', () => this.apply(wc));
    wc.on('destroyed', () => { this.views.delete(wc); });
  }

  /** Sets the size (a lenient read); every tracked view follows and the listeners run. False when nothing changed. */
  set(size: unknown): boolean {
    const next = normalizeTextSize(size);
    if (next === this.size) return false;
    this.size = next;
    for (const wc of this.views) this.apply(wc);
    for (const fn of [...this.subs]) { try { fn(); } catch { /* a listener must not stop the others */ } }
    return true;
  }

  /** Where a zoom key goes: the appearance wiring sets one function that writes `textSize` through the appearance service (the Settings page's path). */
  setKeyStepper(fn: ((a: ZoomAction) => void) | undefined): void { this.stepper = fn; }

  /**
   * The `before-input-event` rule of every host page and plugin main page: a zoom chord (Ctrl or Cmd with + - = 0 _) is swallowed so the page never zooms
   * by itself, and, when it maps to an action (not an auto-repeat, no Alt), steps the size once. Returns whether the event was a zoom chord.
   */
  handleKey(ev: { preventDefault(): void }, input: Parameters<typeof swallowsZoomKey>[0] & { shift?: boolean; alt?: boolean; isAutoRepeat?: boolean; code?: string }): boolean {
    if (!swallowsZoomKey(input)) return false;
    ev.preventDefault();
    const a = textSizeKeyAction(input, this.mac);
    if (a && this.stepper) { try { this.stepper(a); } catch { /* a failed write never breaks input */ } }
    return true;
  }

  /** Runs `fn` after each change of the size; returns the unsubscribe. */
  onChange(fn: () => void): () => void { this.subs.add(fn); return () => { this.subs.delete(fn); }; }

  private apply(wc: ZoomView): void {
    if (wc.isDestroyed()) { this.views.delete(wc); return; }
    try { wc.setZoomMode('isolated'); wc.setZoomFactor(this.factor()); } catch { /* a view that is going away */ }
  }
}

/** The one tracker of the app: the host windows read it, the appearance wiring sets it. */
export const textZoom = new TextZoom();
