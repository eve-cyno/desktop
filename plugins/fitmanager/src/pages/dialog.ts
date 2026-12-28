// The modal dialog shell of the import, export, backup, restore and delete dialogs: board markup fm-scrim > fm-dlg (header, body, footer), focus
// trapped inside while open, Escape closes, and closing returns focus to the opener. The views fill the body and footer.
import { el, replace, setAttrs } from './dom.js';
import { t, type StringId } from '../logic/strings.js';

export const CLASSES: readonly string[] = ['fm-scrim', 'fm-dlg', 'fm-dlg-h', 'fm-dlg-b', 'fm-dlg-f', 'fm-ib', 'is-sheet', 'is-wide', 'fm-btn', 'is-pri', 'is-sm'];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['dialog', 'alertdialog'], 'aria-modal': [], 'aria-label': [], 'aria-hidden': [], 'type': ['button'], 'disabled': [],
};

/** Board wording without a state number (dialog titles, field and column names, status words) lives in strings.ts under its proposed id. */
export type PendingId = StringId;
export function pt(id: PendingId, params: Readonly<Record<string, string | number>> = {}): string {
  return t(id, params);
}

export interface ButtonOpts { pri?: boolean; bad?: boolean; sm?: boolean; disabled?: boolean; on(): void }
/** A board button (fm-btn, optionally is-pri, is-bad and is-sm); the handler runs inside the click. */
export function button(doc: Document, text: string, o: ButtonOpts): HTMLButtonElement {
  const b = el(doc, 'button', { cls: ['fm-btn', o.pri && 'is-pri', o.bad && 'is-bad', o.sm && 'is-sm'], attrs: { type: 'button', disabled: o.disabled === true ? true : undefined }, text });
  b.addEventListener('click', () => o.on());
  return b;
}

export interface DialogOpts {
  title: string;
  /** The accessible name (the boards: the title, or "Re-import"). */
  label: string;
  role?: 'dialog' | 'alertdialog';
  /** Stands at a fixed top instead of the centre, for a dialog whose height changes with its phase (the solver and batch dialogs). */
  top?: boolean;
  /** Narrow window (under 560 px): the dialog stands as a bottom sheet (`fm-scrim is-sheet`). */
  sheet?: boolean;
  /** A wide dialog (`fm-dlg is-wide`, 860 px at most): a list with a detail pane beside it (the implant set search). Ignored by a bottom sheet, which is full width. */
  wide?: boolean;
  /** Stands last in the window root, so it paints above any other dialog of equal z-index (a dialog opened from a dialog: the backup from the set builder). */
  over?: boolean;
  onClose(): void;
}
export interface Dialog {
  readonly body: HTMLElement;
  readonly foot: HTMLElement;
  /** Name changes while the dialog stays (Import fits to Re-import). */
  rename(title: string): void;
  /** After the body or footer was rebuilt: puts focus back inside when the focused element is gone. */
  settle(): void;
  close(): void;
}

const FOCUSABLE = 'button, input, textarea, select, [tabindex]';

export function focusablesIn(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((e) => !e.hasAttribute('disabled') && e.getAttribute('tabindex') !== '-1');
}

export function openDialog(doc: Document, host: HTMLElement, opts: DialogOpts): Dialog {
  const opener = doc.activeElement as HTMLElement | null;
  const h2 = el(doc, 'h2', { text: opts.title });
  const closeBtn = el(doc, 'button', { cls: 'fm-ib', attrs: { type: 'button', 'aria-label': t('fm.ed.21.act.close') } },
    el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '×' }));
  const body = el(doc, 'div', { cls: 'fm-dlg-b' });
  const foot = el(doc, 'footer', { cls: 'fm-dlg-f' });
  const box = el(doc, 'div', { cls: ['fm-dlg', opts.wide === true && 'is-wide'], attrs: { role: opts.role ?? 'dialog', 'aria-modal': true, 'aria-label': opts.label } },
    el(doc, 'header', { cls: 'fm-dlg-h' }, h2, closeBtn), body, foot);
  const scrim = el(doc, 'div', { cls: ['fm-scrim', opts.top === true && 'is-top', opts.sheet === true && 'is-sheet'] }, box);
  let open = true;

  const close = (): void => {
    if (!open) return;
    open = false;
    scrim.remove();
    if (opener !== null && typeof opener.focus === 'function') opener.focus();
  };
  closeBtn.addEventListener('click', () => opts.onClose());
  scrim.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); opts.onClose(); return; }
    if (e.key !== 'Tab') return;
    const list = focusablesIn(box);
    if (list.length === 0) { e.preventDefault(); return; }
    const at = list.indexOf(doc.activeElement as HTMLElement);
    const first = list[0]!; const last = list[list.length - 1]!;
    if (at < 0) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && at === 0) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === list.length - 1) { e.preventDefault(); first.focus(); }
  });
  (opts.over === true ? host.closest('.fm') ?? host : host).appendChild(scrim);

  const settle = (): void => {
    if (!open) return;
    const active = doc.activeElement as HTMLElement | null;
    if (active !== null && box.contains(active)) return;
    const list = focusablesIn(body);
    (list[0] ?? focusablesIn(box)[0])?.focus();
  };
  return {
    body, foot, settle, close,
    rename(title) { replace(h2, [title]); setAttrs(box, { 'aria-label': title }); },
  };
}
