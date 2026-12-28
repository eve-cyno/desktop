// The footer of the board (plugin-thera-turnur): div.th-foot[data-t=foot] with three plain, copyable lines (the EvE-Scout credit, the donation hint, the Fenris Creations line)
// and always the last child of the view root. The addresses are text, not links: the host opens no link for this plugin.
import { el } from './dom.js';

export const CREDIT = 'Thera and Turnur data: EvE-Scout / Signal Cartel, https://www.eve-scout.com/';
export const DONATE = 'Their scouts scan these connections. To support them, send ISK in game to the corporation EvE-Scout (see https://www.eve-scout.com/#/about, Donations). EVE-Cyno takes no money for them.';
export const LEGAL = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';

/** The footer element. Textual content only: set through textContent. */
export function footer(): HTMLElement {
  const f = el('div', { cls: 'th-foot', t: 'foot' });
  f.append(el('p', { cls: 'th-credit', t: 'foot-credit', text: CREDIT }), el('p', { t: 'foot-donate', text: DONATE }), el('p', { t: 'foot-fc', text: LEGAL }));
  return f;
}

/** Puts the footer into `root` and starts the page: `start` gets `footerLast`, which moves the footer to the end again (the views append their parts after it).
 *  When the start fails, `failure` draws the message and the root becomes that message followed by the footer. */
export function withFooter(root: HTMLElement, start: (footerLast: () => void) => Promise<void>, failure: (e: unknown) => HTMLElement): Promise<void> {
  const foot = footer();
  root.append(foot);
  return start(() => { root.append(foot); }).catch((e: unknown) => { root.replaceChildren(failure(e), foot); });
}
