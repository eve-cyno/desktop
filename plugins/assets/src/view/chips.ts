// Chips and marks the tree boards show: the filter chip that "Show in list" leaves in the Items view, and the owner `!` mark.
// Markup is ported from board-tree: `button.as-chip` in `.as-filters`; `span.as-attn[aria-hidden][title]` before the name and `span.as-sr` after the totals.
// Data goes in as text nodes only.
import { el, type DocLike } from './dom.js';
import { CHIP_TEXT, S38 } from '../strings.js';

/** `button.as-chip`: a filter in the filter bar. */
export function chipEl<D extends DocLike>(doc: D, text: string, onclick?: () => void): ReturnType<D['createElement']> {
  return el(doc, 'button', { type: 'button', class: 'as-chip', onclick }, [text]);
}

/** The chip "Show in list" sets on a ship or container: `Container is <label>`. */
export function containerChip<D extends DocLike>(doc: D, containerLabel: string, onclick?: () => void): ReturnType<D['createElement']> {
  return chipEl(doc, CHIP_TEXT.container(containerLabel), onclick);
}

/**
 * The `!` of an owner whose data is old and needs re-authorising: the visible mark with the tooltip, and the visually hidden text for
 * screen readers, so it is not colour alone. `since` is the formatted time of the data (logic/format.ts, the user's basis).
 */
export function attnMark<D extends DocLike>(doc: D, since: string): { mark: ReturnType<D['createElement']>; hidden: ReturnType<D['createElement']> } {
  return {
    mark: el(doc, 'span', { class: 'as-attn', 'aria-hidden': 'true', title: S38.ownerNote(since) }, [S38.ownerMark]),
    hidden: el(doc, 'span', { class: 'as-sr' }, [S38.ownerHidden(since)]),
  };
}
