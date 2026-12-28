// Motion (board-motion-2026-11-18): the overlay pages keep their chip, segment and badge nodes across renders, so the 120 ms fade plays once, when the node arrives.
// A node that goes takes .mo-leave (the board's mc-out fade) and is removed --mc-dur-1 + 30 ms later; at Off (--mc-dur-1 0) it is removed in the same turn.
import type { Motion } from '../logic/overlayview.js';

/** --mc-dur-1 of the board (120 ms at Full, Reduced and with no level) plus 30 ms; 0 at Off. */
export const LEAVE_MS = 150;
export const leaveMs = (m: Motion | null): number => (m === 'off' ? 0 : LEAVE_MS);

/** The nodes that are fading out. They stay in their parent until the timer takes them. */
export class Leavers {
  readonly nodes = new Set<HTMLElement>();

  /** Starts the leave of `el`; `done` runs after the node is gone (a parent that waited for its last child). */
  start(el: HTMLElement, ms: number, done?: () => void): void {
    if (this.nodes.has(el)) return;
    if (ms <= 0) { el.remove(); done?.(); return; }
    el.className = `${el.className} mo-leave`;
    el.setAttribute('aria-hidden', 'true');
    this.nodes.add(el);
    setTimeout(() => { this.nodes.delete(el); el.remove(); done?.(); }, ms);
  }
  clear(): void { this.nodes.clear(); }
}

/** Copies what a later render says onto the node that stays: the accessible name, the tooltip and the content. The node itself is not touched (it is not re-inserted), so its animation keeps its clock. */
export function refresh(old: HTMLElement, fresh: HTMLElement): void {
  for (const a of ['aria-label', 'title']) {
    const v = fresh.getAttribute(a);
    if (v === null) old.removeAttribute(a);
    else if (old.getAttribute(a) !== v) old.setAttribute(a, v);
  }
  for (const c of Array.from(old.children)) c.remove();
  for (const c of Array.from(fresh.children)) old.appendChild(c);
}

/** Puts `wanted` in order inside `parent` with the fewest moves: a node that is already in its place is never touched (a moved node would restart its animation).
 *  Children that are neither wanted nor in `keep` (the fading-out nodes) are removed. */
export function reconcile(parent: HTMLElement, wanted: readonly HTMLElement[], keep: ReadonlySet<HTMLElement>): void {
  const want = new Set<Element>(wanted);
  for (const c of Array.from(parent.children)) if (!want.has(c) && !keep.has(c as HTMLElement)) c.remove();
  let at = parent.firstElementChild;
  for (const w of wanted) {
    while (at !== null && at !== w && keep.has(at as HTMLElement)) at = at.nextElementSibling;
    if (at === w) at = at.nextElementSibling;
    else parent.insertBefore(w, at);
  }
}
