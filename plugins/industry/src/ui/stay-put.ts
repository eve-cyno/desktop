// Build or buy: the change line above the table grows and shrinks, and a redraw replaces rows. The control the player pressed (Build/Buy, Pace,
// Longest job, Undo, Reset) is held at its place on screen, so that a second press cannot hit another row: after every change of the page the scroll takes up the
// move, until the player presses or types again, or the page is scrolled by anything else. The Undo of the last change and a Reset take their button away: then the bottom of the line is held.
// Near the top of the page there may be nothing left to scroll; that move stays.

const HELD = '[data-t="decision-toggle"] button, [data-t="maxjob-pick"], [data-t="maxjob-custom"], [data-t="pace-pick"], [data-t="change-undo"], [data-t="change-reset"]';
const LINE = '[data-t="change-line"]';
const OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

/** What names a control across a redraw: its hook, value, group or item id and label. */
const nameOf = (e: Element): string => JSON.stringify([e.getAttribute('data-t'), e.getAttribute('data-v'), e.closest('[data-id]:not([data-t="step-body"])')?.getAttribute('data-id') ?? null, e.getAttribute('data-v') === null ? e.textContent : null]);

const scrollerOf = (e: HTMLElement): HTMLElement | null => {
  for (let a = e.parentElement; a !== null; a = a.parentElement) if (['auto', 'scroll'].includes(getComputedStyle(a).overflowY)) return a;
  return null;
};

/** Watches the presses under `root`; the returned call stops it. */
export function stayPut(root: HTMLElement): () => void {
  // No layout to hold in the tests' DOM.
  if (typeof MutationObserver === 'undefined') return () => undefined;
  const doc = root.ownerDocument;
  let release = (): void => undefined;
  const press = (ev: Event): void => {
    release();
    const b = (ev.target as Element).closest<HTMLElement>(HELD);
    const scroller = b === null ? null : scrollerOf(b);
    if (b === null || scroller === null) return;
    const name = nameOf(b);
    const same = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(HELD)].filter((e) => nameOf(e) === name);
    const nth = same().indexOf(b);
    const top = b.getBoundingClientRect().top;
    const lineBottom = ['change-undo', 'change-reset'].includes(b.getAttribute('data-t') ?? '') ? root.querySelector(LINE)?.getBoundingClientRect().bottom : undefined;
    /** The scroll position the hold left: any other one at a scroll was not its own. */
    let left = scroller.scrollTop;
    const hold = (): void => {
      const now = same()[nth];
      const bottom = lineBottom === undefined ? undefined : root.querySelector(LINE)?.getBoundingClientRect().bottom;
      const move = now !== undefined ? now.getBoundingClientRect().top - top : bottom !== undefined ? bottom - lineBottom! : 0;
      if (Math.abs(move) >= 0.5) scroller.scrollTop += move;
      left = scroller.scrollTop;
    };
    // The browser's own scroll anchoring would move the page a second time.
    const anchoring = scroller.style.overflowAnchor;
    scroller.style.overflowAnchor = 'none';
    const seen = new MutationObserver(hold);
    seen.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
    release = (): void => {
      seen.disconnect();
      scroller.removeEventListener('scroll', scrolled);
      scroller.style.overflowAnchor = anchoring;
      for (const t of OVER) doc.removeEventListener(t, over, true);
      release = () => undefined;
    };
    const over = (): void => release();
    const scrolled = (): void => { if (Math.abs(scroller.scrollTop - left) > 1) release(); };
    for (const t of OVER) doc.addEventListener(t, over, { capture: true, passive: true });
    scroller.addEventListener('scroll', scrolled, { passive: true });
  };
  root.addEventListener('click', press, true);
  return () => { release(); root.removeEventListener('click', press, true); };
}
