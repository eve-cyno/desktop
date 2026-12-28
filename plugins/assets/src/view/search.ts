// The search box of the bar. The shell builds `.as-search` (icon and input) and wires `/`, Ctrl+F and the Esc order; this file
// adds what board-list draws inside it: the typed text, the clear button, the `(press Enter)` placeholder of the `searchOnEnter` setting, the
// debounced query and the count announcement. The count line itself (`<b>4</b> of 1,284 items`) is the grid's (`Grid.setCount`).
//
//   const search = createSearch(doc, { box: shell.searchBox, input: shell.searchInput }, { client, announcer: shell.announcer, timers: clock, onToGrid });
//   shell options: onSearchChange: () => search.changed()      // the shell's own Esc clear reports through here
//   after each `result`:      search.setCount(rows, total)   // announces "4 of 1,284 items" 500 ms after the last call
//
// Keys inside the box: Escape clears a non-empty box and is consumed (the shell's next Esc then leaves the search); Enter sends at once (with
// `searchOnEnter` it is the only way to send); ArrowDown, and Enter without `searchOnEnter`, hand the focus to the grid through `onToGrid`.
import { el, icon, type DocLike } from './dom.js';
import { fmtInt } from '../logic/format.js';
import { S07, SHELL } from '../strings.js';
import { MAX_TEXT, clipText } from '../worker/protocol.js';
import type { Announcer } from './announce.js';

/** Quiet time after the last keystroke before the text goes to the Worker. No rule fixes a value for the query (only 500 ms for the announcement). */
export const SEARCH_DEBOUNCE_MS = 150;

/** What the search sends its text through: the Worker client (`query` with `search`) in the page, a recorder in tests. */
export interface SearchClient { search(text: string): void }

export interface SearchOpts {
  client: SearchClient;
  announcer: Announcer;
  timers: { setTimeout(f: () => void, ms: number): unknown; clearTimeout(h: unknown): void };
  /** The `searchOnEnter` setting: typing sends nothing until Enter (clearing still sends at once). */
  enterMode?: boolean;
  /** Focus goes to the grid (ArrowDown, or Enter when the text was sent by typing). */
  onToGrid?(): void;
}

export interface Search {
  /** Reads the box after a change made by someone else (the shell's Esc clear, an input event) and sends: at once when empty, else after the debounce. */
  changed(): void;
  /** Puts `text` in the box without sending (restoring a view). */
  setText(text: string): void;
  text(): string;
  /** Clears the box, cancels a pending send, sends the empty text now and keeps the focus in the box. */
  clear(): void;
  setEnterMode(on: boolean): void;
  /** Announces the result size: `n of total items`, or `n items` when there is no total (nothing narrows the list). */
  setCount(n: number, total: number | null): void;
}

export function createSearch<D extends DocLike>(doc: D, parts: { box: any; input: any }, opts: SearchOpts): Search {
  const { box, input } = parts;
  let pending: unknown = null;
  let enterMode = false;
  let clearBtn: any = null;

  const cancel = (): void => { if (pending !== null) { opts.timers.clearTimeout(pending); pending = null; } };
  const send = (): void => {
    cancel();
    // the Worker refuses a query whose text is over MAX_TEXT (bad_message, a dead list): the page cuts it, shows the cut and says so
    if (input.value.length > MAX_TEXT) { input.value = clipText(input.value); input.setAttribute('value', input.value); opts.announcer.polite(S07.tooLong(fmtInt(MAX_TEXT))); }
    opts.client.search(input.value);
  };

  const sync = (): void => {
    const has = input.value !== '';
    if (has && !clearBtn) {
      clearBtn = el(doc, 'button', { type: 'button', class: 'as-ib', 'aria-label': S07.clear, onclick: () => clear() }, [icon(doc, 'close')]);
      box.appendChild(clearBtn);
    } else if (!has && clearBtn) {
      box.removeChild(clearBtn);
      clearBtn = null;
    }
  };

  function clear(): void {
    input.value = '';
    input.removeAttribute('value');
    sync();
    send();
    input.focus();
  }

  function changed(): void {
    sync();
    if (input.value === '') { send(); return; }
    if (enterMode) return;
    cancel();
    pending = opts.timers.setTimeout(() => { pending = null; send(); }, SEARCH_DEBOUNCE_MS);
  }

  function setEnterMode(on: boolean): void {
    enterMode = on;
    const label = on ? S07.placeholderEnter : SHELL.searchPlaceholder;
    input.setAttribute('placeholder', label);
    input.setAttribute('aria-label', label);
  }

  input.addEventListener('input', (e: { isComposing?: boolean }) => { if (!e.isComposing) changed(); });
  input.addEventListener('keydown', (e: { key: string; isComposing?: boolean; preventDefault(): void; stopPropagation?(): void }) => {
    if (e.isComposing) return;
    if (e.key === 'Escape' && input.value !== '') { e.preventDefault(); e.stopPropagation?.(); clear(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (enterMode) send();
      else { if (pending !== null) send(); opts.onToGrid?.(); }
    } else if (e.key === 'ArrowDown') { e.preventDefault(); opts.onToGrid?.(); }
  });

  setEnterMode(opts.enterMode ?? false);
  sync();
  return {
    changed,
    setText(text) {
      cancel();
      input.value = text;
      if (text === '') input.removeAttribute('value'); else input.setAttribute('value', text);
      sync();
    },
    text: () => input.value,
    clear,
    setEnterMode,
    setCount(n, total) { opts.announcer.filter(total === null ? S07.announceAll(fmtInt(n)) : S07.announce(fmtInt(n), fmtInt(total))); },
  };
}
