// The Fenris Creations disclaimer: `footer.as-legal`, the last child of every `.as` root, so the
// shell, the first-run intro, the empty page, the cannot-open page and the missing-feature page all end with it. Same text as the host About page.
import { el, type DocLike } from './dom.js';
import { LEGAL } from '../strings.js';

/** Appends the footer to `root` (a `.as` root) and returns the root. Call it once per root, after the root's own children are in. */
export function withLegal<N extends { appendChild(n: any): any }>(doc: DocLike, root: N): N {
  root.appendChild(el(doc, 'footer', { class: 'as-legal', role: 'contentinfo' }, [LEGAL.fenris]));
  return root;
}
