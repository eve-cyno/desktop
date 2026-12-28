// Host-driven window move: under KWin a window of the pin layer type is not moved by the window manager, so the title bar's drag
// is done here. The page tells the host when the pointer goes down on the drag area and when it goes up; in between the window follows the
// cursor. Pure of Electron: the cursor, the window and the timer are injected.
export type Point = { x: number; y: number };

export const DRAG_TICK_MS = 16; // about 60 Hz
/** A drag whose end never arrives (the page died) stops after this long. */
export const DRAG_MAX_MS = 20_000;

/** The window's new top-left: where it started plus the cursor's travel. `minY` keeps the title bar from leaving the top of the screen. */
export function dragPosition(startWin: Point, startCursor: Point, cursor: Point, minY?: number): Point {
  const y = startWin.y + (cursor.y - startCursor.y);
  return { x: startWin.x + (cursor.x - startCursor.x), y: minY === undefined ? y : Math.max(y, minY) };
}

/** The slice of Electron's `screen` that `topOfDisplayAt` needs. */
export type TopScreen = {
  screenToDipPoint(p: Point): Point;
  dipToScreenPoint(p: Point): Point;
  getDisplayNearestPoint(p: Point): { workArea: { x: number; y: number } };
};

/** The top edge, in physical pixels, of the work area of the display the cursor (physical pixels) is on. */
export function topOfDisplayAt(c: Point, s: TopScreen): number {
  // The point is converted with that display's own origin: x = 0 may lie on another display, with another scale factor.
  const wa = s.getDisplayNearestPoint(s.screenToDipPoint(c)).workArea;
  return s.dipToScreenPoint({ x: wa.x, y: wa.y }).y;
}

export type DragDeps = {
  cursor(): Point;
  /** Moves the window to this origin (the same coordinate space as `cursor`). */
  moveTo(p: Point): void;
  minY?(cursor: Point): number | undefined;
  /** Runs `fn` every `ms` until the returned function is called. */
  every(fn: () => void, ms: number): () => void;
  now(): number;
};

export class WindowDrag {
  private stop: (() => void) | undefined;
  private origin: Point = { x: 0, y: 0 };
  constructor(private readonly d: DragDeps) {}
  get active(): boolean { return this.stop !== undefined; }

  /** Where the cursor is now (the caller takes it when the pointer goes down, before it waits for the window's position). */
  sample(): Point { return this.d.cursor(); }

  /** The pointer went down on the drag area: the window, now at `startWin`, follows the cursor from where it is. */
  start(startWin: Point, startCursor: Point = this.d.cursor()): void {
    this.end();
    this.origin = startWin;
    const began = this.d.now();
    let last = startCursor;
    this.stop = this.d.every(() => {
      if (this.d.now() - began > DRAG_MAX_MS) { this.end(); return; }
      const c = this.d.cursor();
      if (c.x === last.x && c.y === last.y) return;
      last = c;
      this.d.moveTo(dragPosition(startWin, startCursor, c, this.d.minY?.(c)));
    }, DRAG_TICK_MS);
  }

  /** Escape: the drag ends and the window goes back to where it started. */
  cancel(): void {
    if (!this.active) return;
    this.end();
    this.d.moveTo(this.origin);
  }

  /** The pointer went up (or the window lost it, or closed). */
  end(): void {
    const stop = this.stop;
    this.stop = undefined;
    stop?.();
  }
}
