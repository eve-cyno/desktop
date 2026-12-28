// The Fenris Creations disclaimer (board-legal-footers-2026-11-10, frame L-IN): footer.in-legal, the last child of #in-root in every state the page shows
// (loading, the feed, the could-not-start message). The text is the same in every plugin and the host.
import { el } from './dom.js';

export const LEGAL = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';

/** The footer element. Textual content only: set through textContent. */
export function legalFooter(): HTMLElement {
  const f = el('footer', { cls: 'in-legal', text: LEGAL });
  f.setAttribute('role', 'contentinfo');
  return f;
}

/** Puts the footer into `root` and starts the page: `start` gets `legalLast`, which moves the footer to the end again (the views append their
 *  parts after it). When the start fails, `failure` draws the message and the root becomes that message followed by the footer. */
export function withLegal(root: HTMLElement, start: (legalLast: () => void) => Promise<void>, failure: (e: unknown) => HTMLElement): Promise<void> {
  const legal = legalFooter();
  root.append(legal);
  return start(() => { root.append(legal); }).catch((e: unknown) => { root.replaceChildren(failure(e), legal); });
}
