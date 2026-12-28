// The Items without a price dialog (board-ot3-2026-11-11.html). Opened by the `<n> without a price` button of the Worth coverage line.
//   .as-scrim > .as-dlg[data-w=wide][role=dialog aria-modal aria-label] > .as-dlg-h h2 · .as-dlg-b (p.as-help lead, table.as-tbl Item | Quantity | Holder, p.as-help `and N more`) · .as-dlg-f Close
// One row per item type and holder (the Worker sends the UNPRICED_TOP with the most units first and the count of all). Esc and Close end it; the focus goes back to where it was.
import { el, type DocLike } from './dom.js';
import { trap, type Dialog } from './savedfilters.js';
import { S23UP } from '../strings.js';
import { fmtInt } from '../logic/format.js';
import type { UnpricedList } from '../worker/protocol.js';

export interface UnpricedOpts {
  host: any;
  /** Put the dialog before this child (the live region, so it stays last). */
  before?: any;
  list: UnpricedList;
  /** Called after the dialog left the DOM (Close and Esc). */
  onClose?(): void;
  /** Where the focus goes on close (default: what had it when the dialog opened). */
  returnFocus?: any;
}

export function openUnpriced<D extends DocLike>(doc: D, o: UnpricedOpts): Dialog {
  const d = doc as any;
  const back = o.returnFocus ?? d.activeElement ?? null;
  const close = el(doc, 'button', { type: 'button', class: 'as-btn primary', onclick: () => api.close() }, [S23UP.close]);
  const th = (text: string, attrs: Record<string, string | true> = {}): any => el(doc, 'th', { scope: 'col', ...attrs }, [text]);
  const rows = o.list.top.map((r) => el(doc, 'tr', {}, [el(doc, 'td', {}, [r.name]), el(doc, 'td', { 'data-num': true }, [fmtInt(r.quantity)]), el(doc, 'td', {}, [r.holder])]));
  const more = o.list.total - o.list.top.length;
  const dlg = el(doc, 'div', { class: 'as-dlg', 'data-w': 'wide', role: 'dialog', 'aria-modal': 'true', 'aria-label': S23UP.title }, [
    el(doc, 'div', { class: 'as-dlg-h' }, [el(doc, 'h2', {}, [S23UP.title])]),
    el(doc, 'div', { class: 'as-dlg-b' }, [
      el(doc, 'p', { class: 'as-help' }, [S23UP.lead]),
      el(doc, 'table', { class: 'as-tbl' }, [
        el(doc, 'thead', {}, [el(doc, 'tr', {}, [th(S23UP.columns.item), th(S23UP.columns.quantity, { 'data-num': true }), th(S23UP.columns.holder)])]),
        el(doc, 'tbody', {}, rows),
      ]),
      more > 0 ? el(doc, 'p', { class: 'as-help' }, [S23UP.more(fmtInt(more))]) : null,
    ]),
    el(doc, 'div', { class: 'as-dlg-f' }, [close]),
  ]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);
  function done(): void { api.isOpen = false; scrim.remove(); back?.focus?.(); }
  const api: Dialog = { root: scrim, isOpen: true, close() { if (!api.isOpen) return; done(); o.onClose?.(); } };
  trap(d, scrim, dlg, () => api.close());
  o.host.insertBefore(scrim, o.before ?? null);
  close.focus();
  return api;
}
