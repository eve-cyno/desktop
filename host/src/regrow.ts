// The one-shot regrow after an unmaximize or a restore: see `regrowOnce`.
import type { After } from './windowmin';

/** How long a one-shot regrow waits for the window's next resize before it gives up. */
export const REGROW_WAIT_MS = 1000;

/** The part of a window the one-shot regrow listens on. */
export interface ResizeEvents { on(event: 'resize', fn: () => void): unknown; off(event: 'resize', fn: () => void): unknown }

/**
 * On X11 an unmaximize or restore event can arrive before `getBounds()` shows the restored size, so the regrow run right then sees the old maximised bounds and grows nothing.
 * `arm()` runs `regrow` once more on the window's next resize (or after `REGROW_WAIT_MS`, whichever is first); a second `arm()` replaces the first, `clear()` drops it (window closed).
 */
export function regrowOnce(win: ResizeEvents, regrow: () => void, after: After = (fn, ms) => { const h = setTimeout(fn, ms); h.unref?.(); return () => clearTimeout(h); }): { arm(): void; clear(): void } {
  let off: (() => void) | undefined;
  const clear = (): void => { off?.(); off = undefined; };
  const arm = (): void => {
    clear();
    const fire = (): void => { clear(); regrow(); };
    const cancel = after(fire, REGROW_WAIT_MS);
    win.on('resize', fire);
    off = () => { cancel(); win.off('resize', fire); };
  };
  return { arm, clear };
}
