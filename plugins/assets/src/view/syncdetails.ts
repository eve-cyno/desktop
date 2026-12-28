// The sync details dialog: per character the data rows (Assets, Names, Places) and the Prices row, with state, last update, next time,
// a note and Try again; Sync now in the footer. Ported from design/board-sync-2026-11-03.html frames 2.1 and 2.2; the business kinds are rows of the same shape.
//
//   .as-scrim > .as-dlg.as-dlg-xl[role=dialog aria-modal aria-labelledby]
//     .as-dlg-h   h2 "Sync", Close (.as-ib)
//     .as-dlg-b   .as-tscroll > table.as-tbl  thead; one tbody per character (th.as-rh rowspan = its rows), then one for Prices
//     .as-dlg-f   p.as-note.as-fnote, button.as-btn.primary "Sync now"
//
// Hooks: onTryAgain(job) for one job (Prices has job null: the host calls its own retry), onSyncNow(), onClose() after the dialog left the DOM.
// There is no Pause control in the frames (the pause is the `syncPaused` setting, the status line says so); none is drawn. Esc is handled by the shell key map
// (dialogOpen); focus goes to the first Try again of an incomplete row, else the first Try again, else Sync now, and returns to the opener on close.
// A Tab keeps focus inside the dialog.
import { el, icon, clear, type DocLike } from './dom.js';
import { detailRows, type DetailRow, type Details, type StatusInput } from '../logic/statusline.js';
import { S37 } from '../strings.js';
import type { JobKind } from '../logic/scheduler.js';

export interface JobRef { ownerCharId: number; kind: JobKind; subjectId: number }
export interface SyncDetailsOpts {
  /** The `.as` root: the scrim becomes its child. */
  host: any;
  /** Put the scrim before this child (the live region, so it stays last). */
  before?: any;
  input: StatusInput;
  onTryAgain(job: JobRef | null): void;
  onSyncNow(): void;
  onClose?(): void;
}
export interface SyncDetails {
  root: any;
  isOpen: boolean;
  /** Redraws the rows (a state changed). Keeps the scroll position and the focus when the focused button is still there. */
  update(input: StatusInput): void;
  close(): void;
}

export function openSyncDetails<D extends DocLike>(doc: D, opts: SyncDetailsOpts): SyncDetails {
  const d = doc as any;
  const opener = d.activeElement ?? null;
  const titleId = 'as-dt-sync';
  const close = el(doc, 'button', { type: 'button', class: 'as-ib', 'aria-label': S37.close, onclick: () => api.close() }, [icon(doc, 'close')]);
  const head = el(doc, 'div', { class: 'as-dlg-h' }, [el(doc, 'h2', { id: titleId }, [S37.title]), close]);
  const table = el(doc, 'table', { class: 'as-tbl' });
  const body = el(doc, 'div', { class: 'as-dlg-b' }, [el(doc, 'div', { class: 'as-tscroll' }, [table])]);
  const syncNow = el(doc, 'button', { type: 'button', class: 'as-btn primary', onclick: () => opts.onSyncNow() }, [icon(doc, 'sync'), S37.syncNow]);
  const foot = el(doc, 'div', { class: 'as-dlg-f' }, [el(doc, 'p', { class: 'as-note as-fnote' }, [S37.footer]), syncNow]);
  const dlg = el(doc, 'div', { class: 'as-dlg as-dlg-xl', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId }, [head, body, foot]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);

  const tryAgainLabel = (r: DetailRow): string => (r.job ? `${S37.tryAgain}: ${r.who}, ${r.data}` : `${S37.tryAgain}: ${r.data}`);
  const tds = (r: DetailRow): any[] => [
    el(doc, 'td', {}, [r.data]),
    el(doc, 'td', {}, [el(doc, 'span', { class: 'as-st', 'data-tone': r.tone }, [icon(doc, r.icon), r.state])]),
    el(doc, 'td', { title: r.lastTitle }, [r.last]),
    el(doc, 'td', { title: r.nextTitle }, [r.next]),
    el(doc, 'td', { title: r.noteTitle }, [r.note]),
    el(doc, 'td', {}, [r.tryAgain ? el(doc, 'button', { type: 'button', class: 'as-btn sm', 'aria-label': tryAgainLabel(r), onclick: () => opts.onTryAgain(r.job) }, [S37.tryAgain]) : null]),
  ];
  const group = (who: string, rows: DetailRow[]): any => {
    const [first, ...rest] = rows;
    return el(doc, 'tbody', {}, [
      el(doc, 'tr', {}, [el(doc, 'th', { scope: 'rowgroup', rowspan: rows.length, class: 'as-rh' }, [who]), ...tds(first!)]),
      ...rest.map((r) => el(doc, 'tr', {}, tds(r))),
    ]);
  };
  const draw = (m: Details): void => {
    clear(table);
    const cols = S37.columns.map((c, i) => (i === 3 ? m.lastHeader : i === 4 ? m.nextHeader : c));
    table.appendChild(el(doc, 'thead', {}, [el(doc, 'tr', {}, cols.map((c, i) => el(doc, 'th', { scope: 'col' }, [i === 6 ? el(doc, 'span', { class: 'as-sr' }, ['Action']) : c])))]));
    for (const g of m.groups) if (g.rows.length > 0) table.appendChild(group(g.who, g.rows));
    if (m.prices) table.appendChild(group(m.prices.who, [m.prices]));
  };
  draw(detailRows(opts.input));

  const focusables = (): any[] => {
    const out: any[] = [];
    const walk = (n: any): void => { for (const c of n.childNodes) { if (c.nodeType !== 1) continue; if (String(c.tagName).toLowerCase() === 'button' && !c.hasAttribute('disabled')) out.push(c); walk(c); } };
    walk(dlg);
    return out;
  };
  scrim.addEventListener('keydown', (e: any) => {
    if (e.key !== 'Tab') return;
    const list = focusables();
    if (list.length === 0) return;
    const at = list.indexOf(d.activeElement);
    const next = e.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at < 0 || at === list.length - 1 ? 0 : at + 1);
    e.preventDefault();
    list[next].focus();
  });

  opts.host.insertBefore(scrim, opts.before ?? null);
  const firstFocus = (): any => {
    const inc = detailRows(opts.input).groups.flatMap((g) => g.rows).find((r) => r.tryAgain && r.state === S37.state.incomplete);
    const label = inc ? tryAgainLabel(inc) : null;
    const list = focusables();
    return (label && list.find((b) => b.getAttribute('aria-label') === label)) ?? list.find((b) => (b.getAttribute('aria-label') ?? '').startsWith(S37.tryAgain)) ?? syncNow;
  };
  firstFocus().focus();

  const api: SyncDetails = {
    root: scrim,
    isOpen: true,
    update(input) {
      const had = d.activeElement?.getAttribute?.('aria-label') ?? null;
      draw(detailRows(input));
      if (had && had.startsWith(S37.tryAgain)) focusables().find((b) => b.getAttribute('aria-label') === had)?.focus();
    },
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
