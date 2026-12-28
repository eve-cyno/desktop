// The keyboard shortcuts dialog. Ported from design/board-shell-2026-11-03.html, its two frames; the texts are in src/strings.ts.
//
//   .as-scrim > .as-dlg[data-w=wide role=dialog aria-modal aria-labelledby=as-keys-t]
//     .as-dlg-h   h2#as-keys-t "Keyboard shortcuts", Close (.as-ib)
//     .as-dlg-b   table.as-tbl (Key, Action; kbd.as-kbd per key), p.as-note "No global hotkeys."
//
// The wide frame names the dialog by its title (aria-labelledby) and the narrow frame by aria-label; one dialog serves both and keeps the first (a design gap).
// Opened by `?` or More > Keyboard shortcuts; Esc is the shell key map's (the host closes it on the 'dialog' target). Focus goes to Close and a Tab keeps it
// inside; closing returns it to the opener.
import { el, icon, type DocLike } from './dom.js';
import { S47, type KeySeg } from '../strings.js';

export interface ShortcutsOpts {
  /** The `.as` root: the scrim becomes its child. */
  host: any;
  /** Put the scrim before this child (the live region, so it stays last). */
  before?: any;
  /** Called after the dialog left the DOM. */
  onClose?(): void;
}
export interface Shortcuts { root: any; isOpen: boolean; close(): void }

export function openShortcuts<D extends DocLike>(doc: D, opts: ShortcutsOpts): Shortcuts {
  const d = doc as any;
  const opener = d.activeElement ?? null;
  const segs = (list: readonly KeySeg[]): any[] => list.map((s) => (typeof s === 'string' ? s : el(doc, 'kbd', { class: 'as-kbd' }, [s.kbd])));
  const close = el(doc, 'button', { type: 'button', class: 'as-ib', 'aria-label': S47.close, onclick: () => api.close() }, [icon(doc, 'close')]);
  const head = el(doc, 'div', { class: 'as-dlg-h' }, [el(doc, 'h2', { id: 'as-keys-t' }, [S47.title]), close]);
  const table = el(doc, 'table', { class: 'as-tbl' }, [
    el(doc, 'thead', {}, [el(doc, 'tr', {}, S47.columns.map((c) => el(doc, 'th', { scope: 'col' }, [c])))]),
    el(doc, 'tbody', {}, S47.rows.map((r) => el(doc, 'tr', {}, [el(doc, 'td', {}, segs(r.keys)), el(doc, 'td', {}, segs(r.action))]))),
  ]);
  const body = el(doc, 'div', { class: 'as-dlg-b' }, [table, el(doc, 'p', { class: 'as-note' }, [S47.note])]);
  const dlg = el(doc, 'div', { class: 'as-dlg', 'data-w': 'wide', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'as-keys-t' }, [head, body]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);
  // Close is the only control: Tab and Shift+Tab stay on it
  scrim.addEventListener('keydown', (e: any) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    close.focus();
  });
  opts.host.insertBefore(scrim, opts.before ?? null);
  close.focus();
  const api: Shortcuts = {
    root: scrim,
    isOpen: true,
    close() {
      if (!api.isOpen) return;
      api.isOpen = false;
      scrim.remove();
      opener?.focus?.();
      opts.onClose?.();
    },
  };
  return api;
}
