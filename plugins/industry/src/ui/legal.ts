// The Fenris Creations disclaimer, as the Facilities board draws it: footer.in-fc[data-t=fc-disclaimer], the last child of #in-root in every state.
// The page ships the footer inside #in-root; a view adopts it, or builds the same element when the page has none.
import { el } from './dom.js';

export const CLASSES = ['in-fc'];
export const HOOKS = ['fc-disclaimer'];

export const LEGAL = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';

/** The footer of `root`, or a new one with the same text and attributes. */
export function legalFooter(root: HTMLElement): HTMLElement {
  const have = root.querySelector('[data-t="fc-disclaimer"]');
  if (have) return have as HTMLElement;
  const f = el('footer', { cls: 'in-fc', t: 'fc-disclaimer', text: LEGAL });
  f.setAttribute('role', 'contentinfo');
  return f;
}
