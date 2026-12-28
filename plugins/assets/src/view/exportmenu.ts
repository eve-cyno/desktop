// The Export menu and the export lines of the status line (board-data 1.1-1.4, ported verbatim: classes, roles, aria and texts).
//
//   .as-menu[role=menu][aria-label=Export]   under the Export button (style `top:42px;right:93px` as on the board), three .as-mi entries:
//       This view as CSV…   Selected rows as CSV…   Copy selected rows <kbd Ctrl+C>
//     an entry that cannot run carries aria-disabled="true" and does nothing; the selection entries are disabled with no selection (1.2)
//     focus goes to Selected rows when rows are selected (1.1), else to the first enabled entry (1.2); Up, Down, Home, End rove among the enabled entries; Esc reaches the page through the shell (main.ts closes the
//     menu and focus returns to Export); the Export button carries aria-expanded while the menu is open
//   progressLine   p.as-sline `Saving n of m rows…` + button.as-btn.sm `Cancel` (1.3)
//   resultLine     p.as-sline: saved, cancelled and `Copied n rows.` plain, failures `data-tone=bad` with the alert icon, the copy limit `data-tone=warn`
//                  with it (1.4); Copy selected rows hands its line here (ExportView.copy), Ctrl+C announces the same words
import { dismissOnLeave, el, icon, type DocLike } from './dom.js';
import { rovingIndex } from './keys.js';
import { LIST_TEXT, S43 } from '../strings.js';
import type { CopyLine, ExportResult } from '../pages/export.js';

export type ExportPick = 'view' | 'selected' | 'copy';
const PICKS: readonly ExportPick[] = ['view', 'selected', 'copy'];
/** The board's place of the menu, under Export. */
export const EXPORT_MENU_STYLE = 'top:42px;right:93px';

export interface ExportMenuOptions {
  /** The shell's root and the node the menu goes before (the live region), as the More menu. */
  host: any;
  before: any;
  /** The Export button: aria-expanded follows the menu; focus returns here on close. */
  button: any;
  /** This view can be written (false on a tab without rows to export). */
  canView: boolean;
  /** Rows selected in the view. */
  selected: number;
  onPick(p: ExportPick): void;
  onClose?(): void;
}
export interface ExportMenu<N = any> {
  readonly node: N;
  readonly isOpen: boolean;
  /** Closes the menu; `focusButton` (default true) returns focus to Export. */
  close(focusButton?: boolean): void;
}

export function openExportMenu<D extends DocLike>(doc: D, o: ExportMenuOptions): ExportMenu<ReturnType<D['createElement']>> {
  let open = true;
  const enabled = (p: ExportPick): boolean => (p === 'view' ? o.canView : o.selected > 0);
  const items = PICKS.map((p) => {
    const label = p === 'view' ? [S43.thisView] : p === 'selected' ? [S43.selectedRows] : [S43.copyRows, el(doc, 'kbd', { class: 'as-kbd', 'aria-hidden': 'true' }, [S43.copyKey])];
    const attrs: Record<string, any> = { type: 'button', class: 'as-mi', role: 'menuitem', tabindex: '-1', onclick: () => { if (!enabled(p)) return; close(false); o.onPick(p); } };
    if (!enabled(p)) attrs['aria-disabled'] = 'true';
    return el(doc, 'button', attrs, label);
  });
  const live = (): any[] => items.filter((_, i) => enabled(PICKS[i]!));
  const focusAt = (n: any): void => { items.forEach((b) => b.setAttribute('tabindex', b === n ? '0' : '-1')); n.focus(); };
  const node = el(doc, 'div', { class: 'as-menu', role: 'menu', 'aria-label': S43.menuLabel, style: EXPORT_MENU_STYLE }, items);
  node.addEventListener('keydown', (e: any) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const list = live();
    const next = rovingIndex(e.key, Math.max(0, list.indexOf(e.target)), list.length);
    if (next === null) return;
    e.preventDefault();
    focusAt(list[next]);
  });
  o.host.insertBefore(node, o.before);
  o.button.setAttribute('aria-expanded', 'true');
  // with a selection the selection's entry takes the focus (1.1), else the first entry that can run (1.2)
  focusAt(o.selected > 0 ? items[1] : (live()[0] ?? items[0]));

  const stop = dismissOnLeave(doc, node, [o.button], () => open, (focusOpener) => close(focusOpener));

  function close(focusButton = true): void {
    if (!open) return;
    open = false;
    stop();
    node.remove();
    o.button.setAttribute('aria-expanded', 'false');
    if (focusButton) o.button.focus();
    o.onClose?.();
  }
  return { node, get isOpen() { return open; }, close };
}

/** `Saving n of m rows…` with Cancel (1.3). `update` rewrites the count in place, so Cancel keeps its focus. */
export function progressLine<D extends DocLike>(doc: D, n: number, m: number, onCancel: () => void): {
  line: ReturnType<D['createElement']>; cancel: ReturnType<D['createElement']>; update(n: number, m: number): void;
} {
  const cancel = el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: onCancel }, [S43.cancel]);
  const text = doc.createTextNode(S43.saving(n, m));
  const line = el(doc, 'p', { class: 'as-sline' }, [text, cancel]);
  return { line, cancel, update(a, b) { text.data = S43.saving(a, b); } };
}

export type ExportLine = ExportResult | CopyLine;

/** The result line of an export or of Copy selected rows (1.4). */
export function resultLine<D extends DocLike>(doc: D, r: ExportLine): ReturnType<D['createElement']> {
  switch (r.kind) {
    case 'saved': return el(doc, 'p', { class: 'as-sline' }, [S43.saved(r.rows)]);
    case 'cancelled': return el(doc, 'p', { class: 'as-sline' }, [S43.cancelled]);
    case 'failed': return el(doc, 'p', { class: 'as-sline', 'data-tone': 'bad' }, [icon(doc, 'alert'), S43.failed(r.reason)]);
    case 'copied': return el(doc, 'p', { class: 'as-sline' }, [LIST_TEXT.copied(r.rows)]);
    case 'too-many': return el(doc, 'p', { class: 'as-sline', 'data-tone': 'warn' }, [icon(doc, 'alert'), LIST_TEXT.tooManyToCopy]);
  }
}
