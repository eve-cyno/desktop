// A system-name dropdown on a text box (the Find a system box, the route's From, To and Avoid): it opens after the first character, lists at most 8 drawn systems
// (logic/search.ts searchRows) with security and region, and follows the combobox pattern (role listbox/option, aria-activedescendant). Glue only; names are SDE text and
// go in through textContent. Keys: ArrowDown/ArrowUp move (wrapping), Enter picks the highlighted row, Escape closes, blur closes, a click picks.
// Enter with no row highlighted is left to the page (it reads the exact name itself) and closes the list; `autoFirst` highlights the first row as the list opens, so Enter picks it.
import type { MapApp } from '../app/app.js';
import { searchRows } from '../logic/search.js';
import type { SystemRow } from '../logic/search.js';

/** A key the page must leave alone: an IME is composing (Enter commits a character, the arrows pick a candidate). */
export const isImeKey = (e: KeyboardEvent): boolean => e.isComposing || e.keyCode === 229;

export interface Typeahead { close(): void; isOpen(): boolean; dispose(): void; /** The next focus (the route menu giving it back) does not reopen the list; typing or a later focus does. */ skipNextFocus(): void }
export interface TypeaheadOptions {
  /** A row was chosen: the input already holds its name and the list is closed. */
  onPick(row: SystemRow): void;
  /** Highlight the first row when the list opens (the Find a system box). */
  autoFirst?: boolean;
  /** An existing `<ul role="listbox">` to fill; else one is created right after the input. */
  list?: HTMLUListElement;
  /** The `data-t` of each option row. */
  optionHook?: string;
}

export function attachTypeahead(app: MapApp, input: HTMLInputElement, opts: TypeaheadOptions): Typeahead {
  const hook = opts.optionHook ?? 'typeahead-option';
  let list = opts.list;
  if (!list) {
    list = document.createElement('ul'); list.className = 'map-opts'; list.hidden = true; list.setAttribute('role', 'listbox');
    list.id = `${input.id || 'ta'}-list`; list.setAttribute('data-t', `${hook}s`);
    list.setAttribute('aria-label', input.getAttribute('aria-label') ?? 'Systems');
    input.insertAdjacentElement('afterend', list);
  }
  list.setAttribute('data-for', input.getAttribute('data-t') ?? '');
  const ul = list;
  input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-controls', ul.id); input.setAttribute('aria-expanded', 'false');
  let rows: SystemRow[] = [], active = -1, skipFocus = false;

  function close(): void { ul.hidden = true; ul.replaceChildren(); input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); rows = []; active = -1; }
  function mark(): void {
    [...ul.querySelectorAll<HTMLElement>(`[data-t="${hook}"]`)].forEach((li, k) => li.setAttribute('aria-selected', String(k === active)));
    if (active >= 0 && rows.length) input.setAttribute('aria-activedescendant', `${ul.id}-o${active}`); else input.removeAttribute('aria-activedescendant');
  }
  function render(): void {
    const u = app.universe, q = input.value;
    if (!u || q.trim() === '') return close();
    rows = searchRows(u, q);
    active = opts.autoFirst && rows.length ? 0 : -1;
    if (rows.length === 0) {
      const none = document.createElement('li'); none.className = 'map-opt-none'; none.setAttribute('role', 'option'); none.setAttribute('aria-disabled', 'true');   // a row the listbox owns that cannot be picked
      none.setAttribute('data-t', `${hook}-none`); none.textContent = `No system named "${q.trim()}"`;
      ul.replaceChildren(none);
    } else {
      ul.replaceChildren(...rows.map((r, k) => {
        const li = document.createElement('li'), b = document.createElement('b'), sec = document.createElement('span'), reg = document.createElement('span');
        li.className = 'map-opt'; li.id = `${ul.id}-o${k}`; li.setAttribute('role', 'option'); li.setAttribute('data-t', hook);
        b.textContent = r.name;
        sec.className = 'map-sec'; sec.setAttribute('data-s', r.secKey); sec.textContent = r.security;
        reg.className = 'map-reg'; reg.textContent = r.region;
        li.append(b, sec, reg);
        li.addEventListener('mousedown', e => { if (e.button !== 0) return; e.preventDefault(); pick(k); });   // before the input loses focus
        return li;
      }));
    }
    ul.hidden = false; input.setAttribute('aria-expanded', 'true');
    mark();
  }
  function pick(k: number): void {
    const row = rows[k];
    if (!row) return;
    input.value = row.name;
    close();
    opts.onPick(row);
  }

  input.addEventListener('input', () => { skipFocus = false; render(); });
  input.addEventListener('focus', () => { if (skipFocus) { skipFocus = false; return; } if (input.value.trim() !== '' && ul.hidden && document.activeElement === input) render(); });
  input.addEventListener('blur', close);
  input.addEventListener('keydown', e => {
    if (isImeKey(e)) return;   // an IME is choosing a character: Enter and the arrows belong to it
    const open = !ul.hidden && rows.length > 0;
    // Enter on a highlighted row picks it; any other Enter is left to the page (it reads the exact name) and the list closes, so it never stays open over the form.
    if (e.key === 'Enter') { if (open && active >= 0) { e.preventDefault(); e.stopImmediatePropagation(); pick(active); } else close(); }
    else if (e.key === 'ArrowDown' && open) { e.preventDefault(); active = active < 0 ? 0 : (active + 1) % rows.length; mark(); }
    else if (e.key === 'ArrowUp' && open) { e.preventDefault(); active = active <= 0 ? rows.length - 1 : active - 1; mark(); }
    else if (e.key === 'Escape' && !ul.hidden) { e.stopPropagation(); close(); }
  });
  return { close, isOpen: () => !ul.hidden, dispose: close, skipNextFocus: () => { skipFocus = true; } };
}
