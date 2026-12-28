// The import dialog over the app's import machine: edit -> reading -> preview -> importing -> done |
// cancelled, and diff for a re-import. Toasts for the clipboard chip, the too-large text, the done and the cancelled run. Text only from strings.ts (pt() for the board texts that
// have no id yet, see dialog.ts). Hooks (the view never navigates): onOpen(collectionId) for the Open action of the done toast.
import type { App, AppState } from '../app/app.js';
import { BOX_LIMIT } from '../adapters/paste.js';
import { linkedFor, type ImportPlan, type PlannedFit, type Target } from '../logic/importer.js';
import { t } from '../logic/strings.js';
import { button as dlgButton, openDialog, pt, type ButtonOpts, type Dialog } from './dialog.js';
import { el, replace, setAttrs, setStyle } from './dom.js';
import { setUntrusted } from './sanitize.js';

export const CLASSES: readonly string[] = [
  'fm-btn', 'is-pri', 'is-sm', 'is-bad', 'is-grp', 'fm-hint', 'fm-field', 'fm-lbl', 'fm-count', 'fm-err', 'fm-msg', 'fm-toast', 'fm-prog', 'fm-meter',
  'fm-tbl', 'fm-shipn', 'fm-bdg', 'fm-seg', 'n', 'is-warns', 'fm-lines', 'fm-warns',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['alert', 'status', 'radiogroup'], 'type': ['button', 'radio'], 'data-tone': ['ok', 'warn', 'bad', 'own'], 'aria-label': [], 'aria-hidden': [],
  'aria-busy': [], 'aria-required': [], 'disabled': [], 'checked': [], 'name': [], 'value': [], 'maxlength': [], 'placeholder': [], 'spellcheck': [], 'colspan': [],
  'dir': ['auto'],
};

/** The page clock: a done or cancelled toast closes itself after TOAST_MS. Without one the toast stays until dismissed. */
export interface ToastClock { setTimeout(fn: () => void, ms: number): number; clearTimeout(handle: number | undefined): void }
export interface ImportHooks { onOpen?(collectionId: string | null): void; clock?: ToastClock }
/** How long an ok or own toast stays; warn and bad toasts stay until dismissed. */
export const TOAST_MS = 7000;
export interface ImportView {
  destroy(): void;
  /** Ctrl+V outside a text field (the shell listens): opens Import with the text in the box. */
  pasteText(text: string): Promise<void>;
  /** The clipboard text was over 16 KiB (the host never sends one; a paste event can show it). */
  notifyClipboardTooLarge(): void;
}

const MAX_LABEL = 60;
const MIB = 1048576;
const utf8 = (s: string): number => new TextEncoder().encode(s).length;
const KINDS: ReadonlyArray<Target['kind']> = ['corporation', 'alliance', 'local'];
const KIND_TEXT = { corporation: 'fm.im.9.corporation', alliance: 'fm.im.9.alliance', local: 'fm.im.9.local' } as const;

export function mount(doc: Document, host: HTMLElement, app: App, hooks: ImportHooks = {}): ImportView {
  const toasts = el(doc, 'div');
  host.appendChild(toasts);
  let dlg: Dialog | null = null;
  let sig = '';
  let toastSig = '';
  let toastTimer: number | undefined;
  let tooLarge = false;
  let lastPlan: ImportPlan | undefined;
  let planNo = 0;

  // The paste box and the target controls live across renders so typing keeps its focus and text.
  const box = el(doc, 'textarea', { attrs: { placeholder: t('fm.im.1.hint'), spellcheck: 'false' } });
  let kind: Target['kind'] = 'local';
  const nameInput = el(doc, 'input', { attrs: { maxlength: MAX_LABEL, value: '' } });

  const button = (text: string, o: ButtonOpts): HTMLButtonElement => dlgButton(doc, text, o);
  const msg = (tone: 'bad' | 'warn', text: string): HTMLElement => el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': tone, role: 'alert' } }, el(doc, 'p', { text }));
  const cancel = (): void => app.importCancel();

  // ---- edit --------------------------------------------------------------------------------------------------------
  const countSpan = el(doc, 'span', { cls: 'fm-count' });
  const labelRow = el(doc, 'span', { cls: 'fm-lbl' }, el(doc, 'span', { text: pt('fm.im.1.field') }));
  const errSpan = el(doc, 'span', { cls: 'fm-err', attrs: { role: 'alert' }, text: t('fm.im.4') });
  const field = el(doc, 'label', { cls: 'fm-field' }, labelRow, box);
  let readBtn: HTMLButtonElement | null = null;
  let editError: string | undefined;
  let reading = false;

  function updateEdit(): void {
    const size = utf8(box.value);
    const over = size > BOX_LIMIT || editError === t('fm.im.4');
    field.classList.toggle('is-bad', over);
    if (over) {
      if (size > BOX_LIMIT) countSpan.textContent = `${(Math.ceil((size / MIB) * 10) / 10).toFixed(1)} MiB / 1 MiB`;
      if (countSpan.parentNode === null) labelRow.appendChild(countSpan);
      if (errSpan.parentNode === null) field.appendChild(errSpan);
    } else { countSpan.remove(); errSpan.remove(); }
    if (readBtn) {
      const off = reading || over || box.value.trim() === '';
      setAttrs(readBtn, { disabled: off ? true : undefined });
    }
  }
    /** The banner of the last failed read or file open: it describes the text that was read, so a change of the text clears it. */
  let banner: HTMLElement | null = null;
  box.addEventListener('input', () => { editError = undefined; banner?.remove(); banner = null; updateEdit(); });

  function renderEdit(d: AppState['importDialog']): void {
    editError = d.error;
    reading = d.kind === 'reading';
    const tone = d.error === t('fm.im.7') ? 'warn' : 'bad';
    const boxError = d.error === t('fm.im.4');
    readBtn = button(t('fm.im.1.act.read'), { pri: true, on: () => { void app.importRead(box.value); } });
    dlg!.rename(t('fm.im.1.title'));
    banner = d.error !== undefined && !boxError ? msg(tone, d.error) : null;
    replace(dlg!.body, [
      el(doc, 'p', { cls: 'fm-hint', text: t('fm.im.1.hint') }),
      banner,
      field,
    ]);
    replace(dlg!.foot, [
      button(t('fm.im.1.act.openFile'), { on: () => { void app.importFile(); } }),
      button(t('fm.im.1.act.cancel'), { on: cancel }),
      readBtn,
    ]);
    setAttrs(box, { 'aria-busy': reading ? true : undefined });
    updateEdit();
  }

  // ---- preview and target ------------------------------------------------------------------------------------------------------
  const radios = new Map<Target['kind'], HTMLInputElement>();
  const nameCount = el(doc, 'span', { cls: 'fm-count' });
  const nameStar = el(doc, 'span', { attrs: { 'aria-hidden': true }, text: ' *' });
  const nameLabel = el(doc, 'span', {}, t('fm.im.9.collection'));
  const nameHint = el(doc, 'span', { cls: 'fm-hint', attrs: { role: 'status' }, text: pt('fm.im.9.hint') });
  const nameField = el(doc, 'label', { cls: 'fm-field' }, el(doc, 'span', { cls: 'fm-lbl' }, nameLabel, nameCount), nameInput);
  let nameTouched = false;
  let importBtn: HTMLButtonElement | null = null;
  let statusLine: HTMLElement | null = null; let shownPlan: ImportPlan | null = null;
  /** The summary, and the linked note only when the selected target links (the same count the run reports). */
  const statusText = (plan: ImportPlan): string =>
    [app.state().importDialog.summary ?? plan.summary, linkedFor(plan, { kind, label: nameInput.value }).note].filter((x): x is string => !!x).join(' ');

  function updateTarget(): void {
    for (const [k, r] of radios) setAttrs(r, { checked: k === kind ? true : undefined });
    const n = nameInput.value.length;
    const required = kind !== 'local';
    const empty = nameInput.value.trim() === '';
    nameCount.textContent = `${n}/${MAX_LABEL}`;
    nameField.classList.toggle('is-bad', (required && empty && nameTouched) || n > MAX_LABEL);          // an empty required name is not red before the user has been in the field (blur) or tried to import
    if (required) nameLabel.appendChild(nameStar); else if (nameStar.parentNode === nameLabel) nameLabel.removeChild(nameStar);
    if (required && empty) { if (nameHint.parentNode !== nameField) nameField.appendChild(nameHint); } else if (nameHint.parentNode === nameField) nameField.removeChild(nameHint);
    setAttrs(nameInput, { 'aria-required': required ? true : undefined });
    if (statusLine && shownPlan) statusLine.textContent = statusText(shownPlan);
    if (importBtn) setAttrs(importBtn, { disabled: (required && empty) || n > MAX_LABEL ? true : undefined });
  }
  nameInput.addEventListener('input', () => { nameTouched = true; updateTarget(); });
  nameInput.addEventListener('blur', () => { nameTouched = true; updateTarget(); });

  function planTable(plan: ImportPlan): HTMLElement {
    const withRole = plan.fits.some((f) => f.role !== undefined && f.role !== '');          // the Role column only when some fit has a role (a doctrine file); never a column of blanks
    const row = (f: PlannedFit): HTMLElement[] => {
      const ship = el(doc, 'span', { cls: 'fm-shipn' }); setUntrusted(ship, f.hullName);
      const fit = el(doc, 'td'); setUntrusted(fit, f.name);
      const role = el(doc, 'td'); if (f.role !== undefined) setUntrusted(role, f.role);
      const n = f.unresolved.length;
      const status = el(doc, 'td', {}, n > 0 ? el(doc, 'span', { cls: 'fm-bdg', attrs: { 'data-tone': 'warn' } },
        el(doc, 'i', { attrs: { 'aria-hidden': true }, text: '!' }), pt(n === 1 ? 'fm.im.8.unread.one' : 'fm.im.8.unread.other', { n })) : null);
      const main = el(doc, 'tr', {}, el(doc, 'td', {}, ship), fit, ...(withRole ? [role] : []), status);
      if (f.warnings.length === 0) return [main];
      // the engine's sentences under the fit's own row, one per line; untrusted text, drawn like an unresolved line.
      const items = f.warnings.map((w) => { const span = el(doc, 'span'); setUntrusted(span, w); return el(doc, 'li', {}, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: '!' }), span); });
      return [main, el(doc, 'tr', { cls: 'is-warns' }, el(doc, 'td', { attrs: { colspan: withRole ? 4 : 3 } }, el(doc, 'ul', { cls: ['fm-lines', 'fm-warns'] }, ...items)))];
    };
    const rows: HTMLElement[] = [];
    for (const f of plan.fits.filter((x) => x.doctrine === null)) rows.push(...row(f));
    for (const name of plan.doctrines) {
      const head = el(doc, 'td', { attrs: { colspan: withRole ? 3 : 2 } }); setUntrusted(head, pt('fm.im.8.doctrine', { name }));
      const count = el(doc, 'td', { cls: 'n', text: String(plan.byDoctrine[name] ?? 0) });
      rows.push(el(doc, 'tr', { cls: 'is-grp' }, head, count));
      for (const f of plan.fits.filter((x) => x.doctrine === name)) rows.push(...row(f));
    }
    return el(doc, 'table', { cls: 'fm-tbl' },
      el(doc, 'thead', {}, el(doc, 'tr', {}, ...(withRole ? ['fm.im.8.col.ship', 'fm.im.8.col.fit', 'fm.im.8.col.role', 'fm.im.8.col.status'] as const : ['fm.im.8.col.ship', 'fm.im.8.col.fit', 'fm.im.8.col.status'] as const).map((id) => el(doc, 'th', { text: pt(id) })))),
      el(doc, 'tbody', {}, ...rows));
  }

  function renderPreview(d: AppState['importDialog']): void {
    const plan = d.plan!;
    nameTouched = false;
    const seg = el(doc, 'div', { cls: 'fm-seg', attrs: { role: 'radiogroup', 'aria-label': pt('fm.im.9.group') } });
    radios.clear();
    for (const k of KINDS) {
      const r = el(doc, 'input', { attrs: { type: 'radio', name: 'target' } });
      r.addEventListener('change', () => { kind = k; updateTarget(); });
      radios.set(k, r);
      seg.appendChild(el(doc, 'label', {}, r, t(KIND_TEXT[k])));
    }
    shownPlan = plan;
    statusLine = el(doc, 'p', { attrs: { role: 'status' } });
    importBtn = button(t('fm.im.9.act.import'), { pri: true, on: () => { void app.importRun(kind === 'local' && nameInput.value.trim() === '' ? { kind } : { kind, label: nameInput.value.trim() }); } });
    dlg!.rename(t('fm.im.1.title'));
    replace(dlg!.body, [
      d.error !== undefined ? msg('bad', d.error) : null,
      statusLine,
      planTable(plan),
      el(doc, 'div', { cls: 'fm-field' }, el(doc, 'span', { text: t('fm.im.9.label') }), seg),
      nameField,
    ]);
    replace(dlg!.foot, [
      button(pt('fm.im.9.act.back'), { on: () => { void app.importOpen(); } }),
      button(t('fm.im.9.act.cancel'), { on: cancel }),
      importBtn,
    ]);
    updateTarget();
  }

  // ---- importing, diff -------------------------------------------------------------------------------------------------------------
  function renderProgress(d: AppState['importDialog']): void {
    const total = d.plan?.fits.length ?? 0;
    const p = d.progress ?? { done: 0, total, text: t('fm.im.10', { done: 0, total }) };
    const meter = el(doc, 'i', { style: { '--v-x': String((p.total > 0 ? Math.round((100 * p.done) / p.total) : 0) / 100) } });
    dlg!.rename(t('fm.im.1.title'));
    replace(dlg!.body, [el(doc, 'div', { cls: 'fm-prog', attrs: { role: 'status' } }, el(doc, 'span', { text: p.text }), el(doc, 'span', { cls: 'fm-meter', attrs: { 'aria-hidden': true } }, meter))]);
    replace(dlg!.foot, [button(t('fm.im.10.act.cancel'), { on: cancel })]);
  }
  function setMeter(d: AppState['importDialog']): void {
    const p = d.progress;
    if (!p || !dlg) return;
    const span = dlg.body.querySelector<HTMLElement>('.fm-prog > span');
    if (span) span.textContent = p.text;
    const meter = dlg.body.querySelector<HTMLElement>('.fm-meter > i');
    if (meter) setStyle(meter, { '--v-x': String((p.total > 0 ? Math.round((100 * p.done) / p.total) : 0) / 100) });
  }

  function renderDiff(d: AppState['importDialog']): void {
    const x = d.diff!;
    const line = (id: 'fm.im.11.added' | 'fm.im.11.removed' | 'fm.im.11.changed' | 'fm.im.11.unchanged', n: number): HTMLElement => {
      const c = el(doc, 'td', { cls: 'n', text: String(n) });
      return el(doc, 'tr', {}, el(doc, 'td', { text: pt(id) }), c);
    };
    dlg!.rename(t('fm.lb.11.act.reimport'));
    replace(dlg!.body, [
      d.error !== undefined ? msg('bad', d.error) : null,
      el(doc, 'p', { text: x.message }),
      el(doc, 'table', { cls: 'fm-tbl' }, el(doc, 'tbody', {},
        line('fm.im.11.added', x.added), line('fm.im.11.removed', x.removed), line('fm.im.11.changed', x.changed), line('fm.im.11.unchanged', x.unchanged))),
    ]);
    replace(dlg!.foot, [
      button(t('fm.im.11.act.cancel'), { on: cancel }),
      button(t('fm.im.11.act.apply'), { pri: true, on: () => { void app.importApply(); } }),
    ]);
  }

  // ---- toasts -----------------------------------------------------------------------------------------------------------
  function renderToasts(s: AppState): void {
    const d = s.importDialog;
    const kids: HTMLElement[] = [];
    const toast = (tone: 'ok' | 'warn' | 'own', text: string, action?: HTMLElement): HTMLElement =>
      el(doc, 'div', { cls: 'fm-toast', attrs: { 'data-tone': tone, role: 'status' } }, el(doc, 'p', { text }), action);
    let key = '';
    if (d.kind === 'done' && d.result) {
      const r = d.result;
      if (r.status === 'done') {
        key += `done:${r.message}`;
        kids.push(toast('ok', r.message, button(t(r.action), { sm: true, on: () => { hooks.onOpen?.(r.collectionId); app.importClose(); } })));
      }
    }
    if (d.kind === 'cancelled') { key += 'cancelled'; kids.push(toast('own', t('fm.im.13'))); }
    if (d.kind === 'closed' && s.chip) {
      const c = s.chip; key += `chip:${c.message}`;
      kids.push(toast('own', c.message, button(t(c.action), { sm: true, pri: true, on: () => { void app.importChip(); } })));
    }
    if (tooLarge) { key += 'large'; kids.push(toast('warn', t('fm.im.3'))); }
    if (key === toastSig) return;
    toastSig = key;
    replace(toasts, kids);
    // done and cancelled are ok/own toasts: they close themselves (importClose), unless the user moved on to another dialog in the meantime
    hooks.clock?.clearTimeout(toastTimer); toastTimer = undefined;
    const auto = d.kind === 'cancelled' || (d.kind === 'done' && d.result?.status === 'done');
    if (auto && hooks.clock) {
      const kindAtShow = d.kind;
      toastTimer = hooks.clock.setTimeout(() => { toastTimer = undefined; if (app.state().importDialog.kind === kindAtShow) app.importClose(); }, TOAST_MS);
    }
  }

  // ---- render --------------------------------------------------------------------------------------------------------------------------------------
  function render(): void {
    const s = app.state();
    const d = s.importDialog;
    renderToasts(s);
    const modal = d.kind === 'edit' || d.kind === 'reading' || d.kind === 'preview' || d.kind === 'importing' || d.kind === 'diff';
    if (!modal) { if (dlg) { dlg.close(); dlg = null; sig = ''; } return; }
    if (d.plan !== lastPlan) { lastPlan = d.plan; planNo++; }
    if (!dlg) dlg = openDialog(doc, host, { title: t('fm.im.1.title'), label: t('fm.im.1.title'), onClose: cancel });
    const shape = d.kind === 'reading' ? 'edit' : d.kind;
    const next = `${shape}|${d.kind === 'preview' || d.kind === 'importing' || d.kind === 'diff' ? planNo : ''}|${d.error ?? ''}|${d.diff?.message ?? ''}`;
    if (next !== sig) {
      sig = next;
      if (shape === 'edit') renderEdit(d);
      else { if (d.kind === 'preview') renderPreview(d); else if (d.kind === 'importing') renderProgress(d); else renderDiff(d); }
      dlg.settle();
    } else if (d.kind === 'importing') setMeter(d);
    else if (shape === 'edit') { reading = d.kind === 'reading'; setAttrs(box, { 'aria-busy': reading ? true : undefined }); updateEdit(); }
  }

  const unsub = app.subscribe(render);
  render();
  return {
    destroy() { unsub(); hooks.clock?.clearTimeout(toastTimer); dlg?.close(); dlg = null; toasts.remove(); },
    async pasteText(text) {
      await app.importOpen();
      box.value = text;
      updateEdit();
    },
    notifyClipboardTooLarge() { tooLarge = true; render(); },
  };
}
