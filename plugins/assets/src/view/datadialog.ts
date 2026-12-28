// The Data and backup dialog. Ported from design/board-data-2026-11-03.html (frames 2.1 to 2.7);
// test/design-data-dialog.test.ts compares them.
//
//   .as-scrim > .as-dlg[data-w=wide][role=dialog aria-modal aria-labelledby]
//     .as-dlg-h   h2 "Data and backup", Close (.as-ib)
//     .as-dlg-b   .as-usage (p, .as-share[aria-hidden] > i[style=width:N%]); one section.as-sec per action (h3, p, button.as-btn[.danger]);
//                 section "Other plugins" (p.as-res lines, one per sharing switch; board-m3-sharing); p.as-note (the credits line)
//   A result line sits after the button of its section: p.as-res[role=status] > span.as-st[data-tone=ok] (icon check, text) when done,
//   p.as-res.as-err[role=alert] when it failed. One result line at a time.
//   A confirm is a second scrim stacked right after the dialog: .as-scrim > .as-dlg[role=alertdialog aria-modal aria-labelledby]
//     .as-dlg-b > h2.as-empty-t; .as-dlg-f > Cancel (focused), button.as-btn.primary.
//
// There is no footer button: the Close icon and Esc close the dialog; Esc on a confirm is Cancel. Tab keeps the focus inside the dialog or the confirm.
// The focus starts on Back up… and returns to the opener (More, or the storage banner button) on close; after a confirm it returns to the button that asked.
// What the actions do is the page's (pages/data-page.ts): the dialog only reports `onAction` and draws what the page tells it.
import { el, icon, clear, type DocLike } from './dom.js';
import { fmtInt } from '../logic/format.js';
import { S44 } from '../strings.js';

export type DataAction = 'backup' | 'restore' | 'deleteOwn' | 'deleteAll';
export type DataConfirm = 'deleteOwn' | 'deleteAll';
export interface DataUsage { bytes: number; quotaBytes: number }
export interface DataResult { tone: 'ok' | 'err'; text: string }
/** The four sharing switches (Settings > Plugins > Assets). */
export interface ShareState { owned: boolean; stock: boolean; industry: boolean; corp: boolean }
export interface DataDialogOpts {
  /** The `.as` root: the scrim becomes its child. */
  host: any;
  /** Put the scrim before this child (the live region, so it stays last). */
  before?: any;
  /** db.usage(); null when it could not be read (the numbers show as a dash). */
  usage: DataUsage | null;
  /** The four sharing settings (shareOwned, shareStock, shareIndustry, shareCorp): on only for the boolean true; absent counts as off. */
  share: ShareState;
  onAction(a: DataAction): void;
  onClose?(): void;
}
export interface DataDialog {
  root: any;
  isOpen: boolean;
  setShare(s: ShareState): void;
  /** Disables the four action buttons (not Close) while an action runs. */
  setBusy(on: boolean): void;
  /** Shows the result line of an action after its button (and removes any other); null removes it. */
  showResult(a: DataAction, r: DataResult | null): void;
  /** Stacks the confirm of a delete over the dialog; true on its OK button, false on Cancel, Esc or close. */
  confirm(kind: DataConfirm): Promise<boolean>;
  /** Esc from the shell's key map: cancels the confirm when one is open, else closes the dialog. */
  escape(): void;
  close(): void;
}

const MB = 1_048_576;
const TITLE_ID = 'as-dt-data';
const CONFIRM_ID = 'as-dt-confirm';

/** Every enabled button inside `n`, in tree order (the Tab cycle). */
function buttons(n: any): any[] {
  const out: any[] = [];
  const walk = (x: any): void => { for (const c of x.childNodes) { if (c.nodeType !== 1) continue; if (String(c.tagName).toLowerCase() === 'button' && !c.hasAttribute('disabled')) out.push(c); walk(c); } };
  walk(n);
  return out;
}
/** Tab and Shift+Tab cycle the enabled buttons of `box`; Esc runs `onEsc`. The event stops here (the shell's key map does not see it). */
function trap(d: any, scrim: any, box: any, onEsc: () => void): void {
  scrim.addEventListener('keydown', (e: any) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation?.(); onEsc(); return; }
    if (e.key !== 'Tab') return;
    const list = buttons(box);
    if (list.length === 0) return;
    const at = list.indexOf(d.activeElement);
    const next = e.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at < 0 || at === list.length - 1 ? 0 : at + 1);
    e.preventDefault();
    list[next].focus();
  });
}

export function openDataDialog<D extends DocLike>(doc: D, opts: DataDialogOpts): DataDialog {
  const d = doc as any;
  const opener = d.activeElement ?? null;
  const u = opts.usage;
  const pct = u !== null && u.quotaBytes > 0 ? Math.min(100, Math.max(0, Math.round((u.bytes / u.quotaBytes) * 100))) : 0;
  const usage = el(doc, 'div', { class: 'as-usage' }, [
    el(doc, 'p', {}, [S44.usage(fmtInt(u ? Math.round(u.bytes / MB) : NaN), fmtInt(u ? Math.round(u.quotaBytes / MB) : NaN))]),
    el(doc, 'div', { class: 'as-share', 'aria-hidden': 'true' }, [el(doc, 'i', { style: `width:${pct}%` })]),
  ]);
  const act = (a: DataAction, danger: boolean, label: string): any =>
    el(doc, 'button', { type: 'button', class: ['as-btn', danger && 'danger'], onclick: () => opts.onAction(a) }, [label]);
  const btn: Record<DataAction, any> = {
    backup: act('backup', false, S44.backup.button),
    restore: act('restore', false, S44.restore.button),
    deleteOwn: act('deleteOwn', true, S44.deleteOwn.button),
    deleteAll: act('deleteAll', true, S44.deleteAll.button),
  };
  const section = (title: string, text: string, b: any): any => el(doc, 'section', { class: 'as-sec' }, [el(doc, 'h3', {}, [title]), el(doc, 'p', {}, [text]), b]);
  const sec: Record<DataAction, any> = {
    backup: section(S44.backup.title, S44.backup.text, btn.backup),
    restore: section(S44.restore.title, S44.restore.text, btn.restore),
    deleteOwn: section(S44.deleteOwn.title, S44.deleteOwn.text, btn.deleteOwn),
    deleteAll: section(S44.deleteAll.title, S44.deleteAll.text, btn.deleteAll),
  };
  /** The section's children for a state: heading, lead (all four off reads leadOff), one line per switch, the closing sentence. */
  const shareKids = (s: ShareState): any[] => [
    el(doc, 'h3', {}, [S44.share.title]),
    el(doc, 'p', { class: 'as-res' }, [s.owned || s.stock || s.industry || s.corp ? S44.share.lead : S44.share.leadOff]),
    ...(['owned', 'stock', 'industry', 'corp'] as const).map((k) =>
      el(doc, 'p', { class: 'as-res' }, [el(doc, 'b', {}, [`${S44.share.lines[k].label}: ${s[k] ? 'on' : 'off'}.`]), ` ${S44.share.lines[k].text}`])),
    el(doc, 'p', { class: 'as-res' }, [S44.share.each]),
  ];
  const share = el(doc, 'section', { class: 'as-sec' }, shareKids(opts.share));
  const close = el(doc, 'button', { type: 'button', class: 'as-ib', 'aria-label': S44.close, onclick: () => api.close() }, [icon(doc, 'close')]);
  const dlg = el(doc, 'div', { class: 'as-dlg', 'data-w': 'wide', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': TITLE_ID }, [
    el(doc, 'div', { class: 'as-dlg-h' }, [el(doc, 'h2', { id: TITLE_ID }, [S44.title]), close]),
    el(doc, 'div', { class: 'as-dlg-b' }, [usage, sec.backup, sec.restore, sec.deleteOwn, sec.deleteAll, share, el(doc, 'p', { class: 'as-note' }, [S44.credits])]),
  ]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);
  trap(d, scrim, dlg, () => api.close());

  let result: any = null;
  let pending: { scrim: any; done(ok: boolean): void } | null = null;

  opts.host.insertBefore(scrim, opts.before ?? null);
  btn.backup.focus();

  const api: DataDialog = {
    root: scrim,
    isOpen: true,
    setShare(s) {
      clear(share);
      for (const k of shareKids(s)) share.appendChild(k);
    },
    setBusy(on) {
      for (const b of Object.values(btn)) { if (on) b.setAttribute('disabled', ''); else b.removeAttribute('disabled'); }
    },
    showResult(a, r) {
      if (result) { result.remove(); result = null; }
      if (!r) return;
      result = r.tone === 'ok'
        ? el(doc, 'p', { class: 'as-res', role: 'status' }, [el(doc, 'span', { class: 'as-st', 'data-tone': 'ok' }, [icon(doc, 'check'), r.text])])
        : el(doc, 'p', { class: ['as-res', 'as-err'], role: 'alert' }, [r.text]);
      sec[a].appendChild(result);
    },
    confirm(kind) {
      pending?.done(false);
      const text = kind === 'deleteOwn' ? S44.deleteOwn : S44.deleteAll;
      return new Promise<boolean>((resolve) => {
        const cancel = el(doc, 'button', { type: 'button', class: 'as-btn', onclick: () => done(false) }, [S44.cancel]);
        const box = el(doc, 'div', { class: 'as-dlg', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': CONFIRM_ID }, [
          el(doc, 'div', { class: 'as-dlg-b' }, [el(doc, 'h2', { id: CONFIRM_ID, class: 'as-empty-t' }, [text.confirm])]),
          el(doc, 'div', { class: 'as-dlg-f' }, [cancel, el(doc, 'button', { type: 'button', class: ['as-btn', 'primary'], onclick: () => done(true) }, [text.ok])]),
        ]);
        const over = el(doc, 'div', { class: 'as-scrim' }, [box]);
        const me = { scrim: over, done };
        function done(ok: boolean): void {
          if (pending !== me) return;
          pending = null;
          over.remove();
          if (api.isOpen) btn[kind].focus();
          resolve(ok);
        }
        trap(d, over, box, () => done(false));
        pending = me;
        opts.host.insertBefore(over, opts.before ?? null);
        cancel.focus();
      });
    },
    escape() {
      if (pending) pending.done(false);
      else api.close();
    },
    close() {
      if (!api.isOpen) return;
      api.isOpen = false;
      pending?.done(false);
      scrim.remove();
      opener?.focus?.();
      opts.onClose?.();
    },
  };
  return api;
}
