// The value with its price state: `.as-v[data-ps]` and, for stale, custom and estimated values, the mark `.as-pm` (icon + word). Shared by the grid cells and the
// leaf rows of the tree. `state` is a name of `PRICE_STATES`; `text` is the formatted value (ignored while the price is pending: the board shows `.as-pend` then).
import { el, icon, type DocLike } from './dom.js';
import { S06 } from '../strings.js';

export function priceValue(doc: DocLike, state: string, text: string): any {
  const v = el(doc, 'span', { class: 'as-v', 'data-ps': state === 'estimated' ? 'est' : state });
  if (state === 'pending') v.appendChild(el(doc, 'span', { class: 'as-pend' }));
  else {
    v.appendChild(doc.createTextNode(text));
    const mark = state === 'stale' ? [icon(doc, 'clock'), S06.marks.stale] : state === 'custom' ? [icon(doc, 'pencil'), S06.marks.custom] : state === 'estimated' ? [S06.marks.est] : null;
    if (mark) v.appendChild(el(doc, 'span', { class: 'as-pm' }, mark));
  }
  return v;
}
