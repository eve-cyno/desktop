// Export, backup, restore, the backup reminder and the delete confirmation.
// Not state of the app: one dialog at a time and one toast, kept here. The shell and the tree call the returned methods from their click handlers; copyFit
// must be called inside the click (the page copy runs there: app.copyEft -> deps.copy, the hidden textarea and execCommand('copy') pattern of AI Chat).
import type { App } from '../app/app.js';
import type { CopyOutcome, ExportItem, ExportSession } from '../logic/export.js';
import type { BackupSession } from '../store/types.js';
import { plural } from '../logic/format.js';
import { t } from '../logic/strings.js';
import { button, openDialog, pt, type Dialog } from './dialog.js';
import { el, replace, setStyle } from './dom.js';

export const CLASSES: readonly string[] = ['fm-banner', 'fm-acts', 'fm-toast', 'fm-hint', 'fm-prog', 'fm-meter'];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['status', 'alertdialog', 'dialog'], 'data-tone': ['ok', 'warn', 'own'], 'aria-hidden': [],
};

export interface ExportView {
  destroy(): void;
  /** Copy one fit. Call inside the click; resolves with the outcome (a failed copy shows nothing: there is no text for it). */
  copyFit(item: ExportItem): Promise<CopyOutcome>;
  /** Several fits in one copy (the row menu with rows checked), the toast of a single copy naming them. */
  copyFits(items: readonly ExportItem[]): Promise<CopyOutcome>;
  /** One file; over 1 MiB a dialog with one click per file. */
  saveFits(items: ExportItem[], suggestedName: string): Promise<void>;
  /** Back up the library. */
  openBackup(): Promise<void>;
  /** Restore a backup. */
  openRestore(): void;
  /** The library menu (the existing ⋯ button) as a dialog of existing parts: Back up library, Restore library, Export fits (Save EFT file) for what `items` returns. */
  openLibraryMenu(items: () => Promise<ExportItem[]>): void;
  /** A line in the toast (the answer to an action that has no place of its own on the boards). */
  notify(text: string, tone?: Tone): void;
  /** The confirmation; onDelete runs after Delete. */
  confirmDelete(what: { n: number; place: string }, onDelete: () => void): void;
}

export type Tone = 'ok' | 'warn' | 'own';
interface Toast { tone: Tone; text: string; action?: { label: string; on(): void } }

export interface ExportHooks { clock?: { setTimeout(fn: () => void, ms: number): number; clearTimeout(handle: number | undefined): void } }
/** How long an ok toast stays; warn toasts stay until dismissed (Escape, or the next toast). */
export const TOAST_MS = 7000;

export function mount(doc: Document, host: HTMLElement, app: App, hooks: ExportHooks = {}): ExportView {
  const banner = el(doc, 'div');
  const toastBox = el(doc, 'div');
  host.append(banner, toastBox);
  let dlg: Dialog | null = null;
  let toast: Toast | null = null;
  let bannerSig = '';

  let toastTimer: number | undefined;
  const showToast = (next: Toast | null): void => {
    toast = next;
    hooks.clock?.clearTimeout(toastTimer); toastTimer = undefined;
    if (next !== null && next.tone === 'ok' && hooks.clock) toastTimer = hooks.clock.setTimeout(() => { toastTimer = undefined; if (toast === next) showToast(null); }, TOAST_MS);
    replace(toastBox, next === null ? [] : [el(doc, 'div', { cls: 'fm-toast', attrs: { 'data-tone': next.tone, role: 'status' } },
      el(doc, 'p', { text: next.text }), next.action ? button(doc, next.action.label, { sm: true, on: next.action.on }) : null)]);
  };
  const closeDialog = (): void => { dlg?.close(); dlg = null; };
  const modal = (title: string, role: 'dialog' | 'alertdialog'): Dialog => {
    closeDialog();
    dlg = openDialog(doc, host, { title, label: title, role, over: true, onClose: closeDialog });
    return dlg;
  };
  const meter = (pct: number): HTMLElement => {
    const i = el(doc, 'i'); setStyle(i, { '--v-x': String(pct / 100) });
    return el(doc, 'span', { cls: 'fm-meter', attrs: { 'aria-hidden': true } }, i);
  };

  // ---- backup reminder ---------------------------------------------------------------------------------------------------------------------------------------
  function renderBanner(): void {
    const r = app.state().reminder;
    const sig = r === null ? '' : `${r.text}|${r.backup}|${r.later}`;
    if (sig === bannerSig) return;
    bannerSig = sig;
    replace(banner, r === null ? [] : [el(doc, 'div', { cls: 'fm-banner', attrs: { 'data-tone': 'warn', role: 'status' } }, el(doc, 'p', { text: r.text }),
      el(doc, 'div', { cls: 'fm-acts' }, button(doc, r.backup, { sm: true, pri: true, on: () => { void view.openBackup(); } }), button(doc, r.later, { sm: true, on: () => app.reminderLater() })))]);
  }

  // ---- copy ----------------------------------------------------------------------------------------------------------------------------------
  function copyFit(item: ExportItem): Promise<CopyOutcome> {
    const p = app.copyEft(item);                                           // synchronous start: still inside the click
    return p.then((out) => {
      if (!out.copied) { showToast({ tone: 'warn', text: t('fm.ex.fail.copy') }); return out; }
      showToast({
        tone: 'ok', text: out.message,
        ...(out.action ? { action: { label: t(out.action), on: () => { void app.copyAttribution(item).then((a) => { if (a.copied) showToast({ tone: 'ok', text: a.message }); }); } } } : {}),
      });
      return out;
    });
  }

  function copyFits(items: readonly ExportItem[]): Promise<CopyOutcome> {
    return app.copyEfts(items).then((out) => {
      showToast(out.copied ? { tone: 'ok', text: out.message } : { tone: 'warn', text: t('fm.ex.fail.copy') });
      return out;
    });
  }

  // ---- export to file ----------------------------------------------------------------------------------------------------------------------------------
  async function saveFits(items: ExportItem[], suggestedName: string): Promise<void> {
    let session: ExportSession;
    try { session = await app.exportFits(items, suggestedName); } catch { showToast({ tone: 'warn', text: t('fm.ex.fail.export') }); return; }   // too large for one fit / no files namespace: no text in 18.7
    if (session.total <= 1) {
      try {
        const step = await session.next();
        if (step.status === 'saved' && step.done && step.message) showToast({ tone: 'ok', text: step.message });
      } catch { showToast({ tone: 'warn', text: t('fm.ex.fail.export') }); }
      return;
    }
    let saved = 0; let label = session.label ?? ''; let busy = false;
    const d = modal(pt('fm.ex.3.title'), 'dialog');
    const draw = (): void => {
      replace(d.body, [el(doc, 'p', { text: session.notice ?? '' }), meter(Math.round((100 * saved) / session.total))]);
      replace(d.foot, [
        button(doc, t('fm.im.1.act.cancel'), { on: closeDialog }),
        button(doc, label, { pri: true, on: () => { void step(); } }),
      ]);
      d.settle();
    };
    const step = async (): Promise<void> => {
      if (busy) return;
      busy = true;
      try {
        const r = await session.next();
        if (r.status === 'saved') saved++;
        if (r.label) label = r.label;
        if (r.status === 'saved' && r.done) { closeDialog(); if (r.message) showToast({ tone: 'ok', text: r.message }); return; }
      } catch { closeDialog(); showToast({ tone: 'warn', text: t('fm.ex.fail.export') }); return; } finally { busy = false; }
      if (dlg === d) draw();
    };
    draw();
  }

  // ---- backup ----------------------------------------------------------------------------------------------------------------------------------
  async function openBackup(): Promise<void> {
    let session: BackupSession;
    try { session = await app.backup(); } catch { showToast({ tone: 'warn', text: t('fm.ex.fail.backup') }); return; }
    showBackup(session);
  }
  function showBackup(session: BackupSession): void {
    let busy = false;
    const d = modal(t('fm.lb.19.act.backup'), 'dialog');
    const chunked = session.kind === 'chunked';
    const stop = (): void => {
      closeDialog();
      if (chunked && session.done > 0 && session.done < session.total) {
        showToast({ tone: 'warn', text: t('fm.ex.5', { i: session.done, k: session.total }), action: { label: t('fm.ex.5.act.continue'), on: () => showBackup(session) } });
      }
    };
    const draw = (): void => {
      replace(d.body, chunked ? [
        el(doc, 'p', { cls: 'fm-hint', text: t('fm.st.3') }),
        el(doc, 'p', { text: `${t('fm.ex.4.standin', { k: session.total })} ${t('fm.ex.4.note')}` }),
        el(doc, 'div', { cls: 'fm-prog' }, el(doc, 'span', { text: pt('fm.ex.4.progress', { i: session.done, k: session.total }) }), meter(Math.round((100 * session.done) / session.total))),
      ] : [el(doc, 'p', { text: `${t('fm.ex.4.host')} ${t('fm.ex.4.note')}` })]);
      replace(d.foot, [
        button(doc, t('fm.ex.6.act.cancel'), { on: stop }),
        button(doc, chunked ? t('fm.ex.4.act.save', { i: session.done + 1, k: session.total }) : t('fm.ex.4.act.backup'), { pri: true, on: () => { void go(); } }),
      ]);
      d.settle();
    };
    const go = async (): Promise<void> => {
      if (busy) return;
      busy = true;
      let r: 'saved' | 'cancelled' | 'done';
      try { r = await session.next(); } catch { busy = false; closeDialog(); showToast({ tone: 'warn', text: t('fm.ex.fail.backup') }); return; }
      busy = false;
      if (dlg !== d) return;
      if (r === 'done') { closeDialog(); showToast({ tone: 'ok', text: t('fm.ex.4.done') }); }
      else if (r === 'cancelled' && chunked && session.done > 0) stop();
      else draw();
    };
    draw();
  }

  // ---- restore ----------------------------------------------------------------------------------------------------------------------------------------
  function openRestore(): void {
    let busy = false;
    const d = modal(pt('fm.ex.6.title'), 'alertdialog');
    replace(d.body, [el(doc, 'p', { text: t('fm.ex.6') })]);
    replace(d.foot, [
      button(doc, t('fm.ex.6.act.cancel'), { on: closeDialog }),
      button(doc, t('fm.ex.6.act.restore'), { pri: true, on: () => { void run(); } }),
    ]);
    d.settle();
    const run = async (): Promise<void> => {
      if (busy) return;
      busy = true;
      let r: 'done' | 'cancelled' | 'failed' = 'cancelled';
      try { r = await app.restore(); } catch { r = 'failed'; }
      busy = false;
      if (dlg !== d) return;
      closeDialog();
      if (r === 'failed') showToast({ tone: 'warn', text: t('fm.ex.fail.restore') });
      else if (r === 'done') showToast({ tone: 'ok', text: t('fm.ex.6.done', { n: app.state().fits }) });
    };
  }

  // ---- the library menu (the ⋯ button of the library pane) ------------------------------------------------------------------------------------------
  function openLibraryMenu(items: () => Promise<ExportItem[]>): void {
    const d = modal(t('fm.lb.menu'), 'dialog');
    replace(d.body, [el(doc, 'p', { text: t(app.state().backend === 'standin' ? 'fm.lb.menu.standin' : 'fm.ex.4.host') })]);
    const later = (run: () => void | Promise<void>) => (): void => { closeDialog(); void run(); };
    replace(d.foot, [
      button(doc, t('fm.ex.6.act.cancel'), { on: closeDialog }),
      button(doc, t('fm.ex.6.title'), { on: later(() => openRestore()) }),
      button(doc, t('fm.ex.3.title'), { on: later(async () => { const list = await items(); if (list.length > 0) await saveFits(list, list.length === 1 ? list[0]!.name : 'fits'); }) }),
      button(doc, t('fm.lb.19.act.backup'), { pri: true, on: later(() => openBackup()) }),
    ]);
    d.settle();
  }

  // ---- delete confirmation ---------------------------------------------------------------------------------------------------------------------------------------
  function confirmDelete(what: { n: number; place: string }, onDelete: () => void): void {
    const d = modal(pt('fm.lb.23.title'), 'alertdialog');
    replace(d.body, [el(doc, 'p', { text: t(plural(what.n, { one: 'fm.lb.23.one', other: 'fm.lb.23' }) as 'fm.lb.23', what) })]);
    replace(d.foot, [
      button(doc, t('fm.lb.23.act.cancel'), { on: closeDialog }),
      button(doc, t('fm.lb.23.act.delete'), { bad: true, on: () => { closeDialog(); onDelete(); } }),
    ]);
    d.settle();
  }

  const view: ExportView = { copyFit, copyFits, saveFits, openBackup, openRestore, openLibraryMenu, notify: (text, tone = 'own') => showToast({ tone, text }), confirmDelete, destroy() { unsub(); hooks.clock?.clearTimeout(toastTimer); closeDialog(); banner.remove(); toastBox.remove(); } };
  host.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Escape' && toast !== null && dlg === null) { showToast(null); } });
  const unsub = app.subscribe(renderBanner);
  renderBanner();
  return view;
}
