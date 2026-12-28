// The system search box (board: `.map-search`, `.map-opts`, `.map-opt`): type a name, pick with Enter or a click, and the canvas centres on the system and pins its card.
// Glue only: the dropdown is pages/typeahead.ts (the first row is highlighted as it opens, so Enter picks it), the matching is logic/search.ts.
import type { MapApp } from '../app/app.js';
import { TYPEAHEAD_MAX } from '../logic/search.js';
import { attachTypeahead } from './typeahead.js';
import { isMenuKey } from '../logic/menukeys.js';

export const OPTION_MAX = TYPEAHEAD_MAX;

export interface SearchView { dispose(): void }

export function mountSearch(app: MapApp, root: HTMLElement, hooks: { focus(i: number): void; /** Shift+F10 or the ContextMenu key with the list closed: open the route menu for the pinned system. */ menuKey?(): void }): SearchView {
  const input = root.querySelector<HTMLInputElement>('[data-t="search"]')!;
  const list = root.querySelector<HTMLUListElement>('ul.map-opts')!;
  const ta = attachTypeahead(app, input, { list, autoFirst: true, optionHook: 'search-option', onPick: row => hooks.focus(row.index) });
  input.addEventListener('keydown', e => { if (isMenuKey(e) && !ta.isOpen()) {
    e.preventDefault(); hooks.menuKey?.();
    if (document.activeElement !== input) ta.skipNextFocus();   // the menu took the focus: when it closes it gives it back, and that focus must not pop the list open over the map
  } });
  return { dispose(): void { ta.dispose(); } };
}
