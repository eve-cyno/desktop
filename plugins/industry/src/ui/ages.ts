// Every "N min ago" of a page moves on by itself: the element that shows an age knows how to draw it for a given time, and one timer per page
// draws them again. Only the text, the title or the old mark of those elements changes: no redraw of the page, no plan, no read.
import type { Timer } from '../prices/gateway.js';

/** How often the ages of a page are drawn again. */
export const AGES_MS = 30_000;

// Held by the element itself, so an element a redraw drops takes its age with it and nothing has to be taken off a list.
const draws = new WeakMap<Element, (now: number) => void>();
// The elements whose draw failed once: each is told once, not on every tick.
const told = new WeakSet<Element>();

/** Draws `e` for `now` and again on each tick of its page; `e` carries a class (tickAges finds it by that). */
export function aging<E extends Element>(e: E, now: number, draw: (now: number) => void): E {
  draws.set(e, draw);
  draw(now);
  return e;
}
/** `e` shows no age now. */
export function ageless(e: Element): void { draws.delete(e); }

/** Writes a text only when it is another one, so a selection inside it and a watcher on it are left alone. */
export function setText(e: Node, text: string): void { if (e.textContent !== text) e.textContent = text; }
/** Sets or drops the mark of an old age. */
export function setOld(e: Element, old: boolean): void { if (old) e.setAttribute('data-old', '1'); else e.removeAttribute('data-old'); }

/** A check whose text holds an age keeps the time in it (`agedAt`), so the plan it belongs to is not made again to tell the age. */
export const agedAt = (at: number): string => `{age:${at}}`;
/** The text of such a check for a reader, with `words` for the milliseconds gone by. */
export const agedText = (text: string, now: number, words: (ms: number) => string): string => text.replace(/\{age:(\d+)\}/g, (_, at: string) => words(Math.max(0, now - Number(at))));

const pageTimer: Timer = {
  set: (fn, ms) => { const h = setTimeout(fn, ms); (h as { unref?(): void }).unref?.(); return h; },
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** Draws every age under `root` again each AGES_MS until the returned stop is called: the page's way out calls it. */
export function tickAges(root: Element, nowMs: () => number, timer: Timer = pageTimer): () => void {
  let handle: unknown = null;
  const arm = (): void => {
    handle = timer.set(() => {
      // First, so nothing that goes wrong in a draw ends the tick.
      arm();
      const now = nowMs();
      for (const e of Array.from(root.querySelectorAll('[class]'))) {
        try { draws.get(e)?.(now); } catch (err) { if (!told.has(e)) { told.add(e); console.error('industry: an age could not be drawn', err); } }
      }
    }, AGES_MS);
  };
  arm();
  return () => { if (handle !== null) timer.clear(handle); handle = null; };
}
