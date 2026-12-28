// Message blocks: nothing owned and no match here (the grid's own block lives in grid.ts with its grid). Markup is ported from the `.as-empty` block of the boards
// (board-first-run frames): svg icon, h2 title, one paragraph. Data goes in as text nodes only.
import { el, icon, type DocLike } from './dom.js';
import { fmtInt } from '../logic/format.js';
import { S05, S10 } from '../strings.js';

/** `.as-empty`: icon, title, body. */
export function emptyBlock<D extends DocLike>(doc: D, iconName: string, title: string, body: string): ReturnType<D['createElement']> {
  return el(doc, 'div', { class: 'as-empty' }, [icon(doc, iconName), el(doc, 'h2', { class: 'as-empty-t' }, [title]), el(doc, 'p', {}, [body])]);
}

/**
 * Nothing owned. One character: `due` is the formatted time of that character's assets `next_due_at` (the caller formats it with
 * logic/format.ts, so the UTC basis is applied). Several characters: the group text.
 */
export function emptyNothing<D extends DocLike>(doc: D, p: { who: string; due: string } | { group: true }): ReturnType<D['createElement']> {
  return emptyBlock(doc, 'box', S05.title, 'group' in p ? S05.group : S05.one(p.who, p.due));
}

/**
 * No match (board-list). Each cause shows its body line and its button: `filters` > 0 gives `<n> filters are on.` and `Clear filters`, `search`
 * gives `The search finds nothing.` and `Clear search`. The icon is a funnel when filters are on, else a magnifier. The callbacks undo the cause; the
 * caller then moves the focus to the grid (board note). `focus()` puts the focus on the first button, as the board frames show.
 */
export function createNoMatch<D extends DocLike>(doc: D, p: { filters: number; search: boolean; onClearFilters?(): void; onClearSearch?(): void }) {
  const clearFiltersBtn = p.filters > 0 ? el(doc, 'button', { type: 'button', class: 'as-btn', onclick: () => p.onClearFilters?.() }, [S10.clearFilters]) : null;
  const clearSearchBtn = p.search ? el(doc, 'button', { type: 'button', class: 'as-btn', onclick: () => p.onClearSearch?.() }, [S10.clearSearch]) : null;
  const root = el(doc, 'div', { class: 'as-empty' }, [
    icon(doc, p.filters > 0 ? 'funnel' : 'search'),
    el(doc, 'h2', { class: 'as-empty-t' }, [S10.title]),
    p.filters > 0 ? el(doc, 'p', {}, [S10.filters(p.filters, fmtInt(p.filters))]) : null,
    p.search ? el(doc, 'p', {}, [S10.search]) : null,
    el(doc, 'div', { class: 'as-btns' }, [clearFiltersBtn, clearSearchBtn]),
  ]);
  return { root, clearFiltersBtn, clearSearchBtn, focus(): void { (clearFiltersBtn ?? clearSearchBtn)?.focus(); } };
}
