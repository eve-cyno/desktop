// Live regions: a polite and an assertive `.as-sr` element for screen readers, and the 500 ms filter debounce.
// The polite region is the one `.as-sr[aria-live=polite]` of the board frame and exists from the start; the assertive one (board-sync) is created on first use.
// Writing the same text twice still changes the node (a trailing no-break space toggles), or a screen reader stays quiet the second time.
import { el, type DocLike } from './dom.js';

export const FILTER_DEBOUNCE_MS = 500;

export interface Announcer {
  /** The polite region; the shell places it as the last child of `.as`. */
  readonly region: any;
  polite(text: string): void;
  assertive(text: string): void;
  /** Search and filter result counts: waits 500 ms and speaks only the last text. */
  filter(text: string): void;
}

type Timers = { setTimeout(f: () => void, ms: number): unknown; clearTimeout(h: unknown): void };
type Host = { appendChild(n: any): any };

export function createAnnouncer(doc: DocLike, host: Host, timers: Timers, politeRegion?: any): Announcer {
  const region = politeRegion ?? host.appendChild(el(doc, 'div', { class: 'as-sr', 'aria-live': 'polite' }));
  let assertiveRegion: any = null;
  const flip = new WeakMap<object, boolean>();
  const write = (node: any, text: string): void => {
    const odd = !flip.get(node);
    flip.set(node, odd);
    node.textContent = text === '' ? '' : odd ? text : `${text} `;
  };
  let pending: unknown = null;
  return {
    region,
    polite: (text) => write(region, text),
    assertive(text) {
      if (!assertiveRegion) assertiveRegion = host.appendChild(el(doc, 'div', { class: 'as-sr', 'aria-live': 'assertive' }));
      write(assertiveRegion, text);
    },
    filter(text) {
      if (pending !== null) timers.clearTimeout(pending);
      pending = timers.setTimeout(() => { pending = null; write(region, text); }, FILTER_DEBOUNCE_MS);
    },
  };
}
