// Place names in the UI: the "(your name)" suffix of a label, and the "Name this place" dialog. Ported from design/board-tree-2026-11-03.html (the naming frames).
//
//   .as-scrim > .as-dlg[role=dialog aria-modal aria-labelledby]
//     .as-dlg-h   h2 "Name this place", Close (.as-ib)
//     .as-dlg-b   p.as-help (the node label), Name field, "System (optional)" combobox with its listbox (.as-sugg > .as-opt), p.as-help (privacy note)
//     .as-dlg-f   [Remove name (.as-btn.danger.as-push, only on a named place)], Cancel, Save (.as-btn.primary)
//
// The name is a local `place_name` row; the host writes it in `onSave` / `onRemove`. System suggestions come from `sde.universe` through `suggest`;
// `resolve` maps the typed text to a system id (exact name) or null. Errors sit under their field (aria-invalid, aria-describedby); the focus goes to the first
// field in error. Esc closes the suggestions first, then the dialog (the shell key map also reports Esc as `dialog`); a Tab keeps the focus inside; the focus
// returns to the opener on close. The Name field is a wrapping `label.as-field` until it is in error and `div.as-field > label[for]` then (both are in the board).
import { el, icon, type DocLike } from './dom.js';
import { PLACENAME_TEXT, YOUR_NAME_SUFFIX } from '../strings.js';
import { clip } from '../logic/format.js';
import { MAX_TEXT } from '../worker/protocol.js';

const MAX_SUGGESTIONS = 8;
/**
 * Longest name (and system text) the dialog keeps: a label is limited to MAX_TEXT units by the protocol (`places` is refused above it) and a named place's label is
 * `<name> (your name)`. The board's fields have no `maxlength`, so the limit is enforced here, on input and on save, not by an attribute.
 */
export const MAX_PLACE_NAME = MAX_TEXT - YOUR_NAME_SUFFIX.length;

/** A label built by `classifyRoot`: `<name> (your name)` for a place the user named. */
export function splitPlaceLabel(label: string): { name: string; mine: boolean } {
  return label.endsWith(YOUR_NAME_SUFFIX) ? { name: label.slice(0, -YOUR_NAME_SUFFIX.length), mine: true } : { name: label, mine: false };
}

/** The children of a node-name element: the label, with `(your name)` in the dim colour (`<name> <span class="as-dim">(your name)</span>`). */
export function placeLabelNodes<D extends DocLike>(doc: D, label: string): any[] {
  const { name, mine } = splitPlaceLabel(label);
  if (!mine) return [doc.createTextNode(label)];
  return [doc.createTextNode(`${name} `), el(doc, 'span', { class: 'as-dim' }, [PLACENAME_TEXT.yourName])];
}

export interface SystemOption { id: number; name: string; region: string }
export interface PlaceNameOpts {
  /** The `.as` root: the scrim becomes its child. */
  host: any;
  /** Put the scrim before this child (the live region, so it stays last). */
  before?: any;
  /** Prefix of the element ids (`np` gives `np-t`, `np-sys`, `np-list`, `np-o1`, `np-e1`, `np-e2`). */
  idPrefix?: string;
  /** The node label, repeated as the first line. */
  label: string;
  name?: string;
  systemText?: string;
  /** True on a place that already has a name: shows Remove name. */
  removable?: boolean;
  suggest(query: string): readonly SystemOption[];
  resolve(text: string): number | null;
  onSave(v: { name: string; systemId: number | null }): void;
  onRemove?(): void;
  /** Called after the dialog left the DOM (Save, Remove, Cancel, Close and Esc all end here). */
  onClose?(): void;
}
export interface PlaceNameDialog {
  root: any; nameInput: any; systemInput: any; isOpen: boolean;
  close(): void;
}

export function openPlaceName<D extends DocLike>(doc: D, o: PlaceNameOpts): PlaceNameDialog {
  const d = doc as any;
  const T = PLACENAME_TEXT;
  const P = o.idPrefix ?? 'np';
  const id = (s: string): string => `${P}-${s}`;
  const opener = d.activeElement ?? null;

  const nameInput = el(doc, 'input', { class: 'as-input' });
  nameInput.value = o.name ?? '';
  const systemInput = el(doc, 'input', { class: 'as-input', id: id('sys'), role: 'combobox', 'aria-expanded': 'false', 'aria-autocomplete': 'list' });
  systemInput.value = o.systemText ?? '';

  // ---- Name field (two forms, see the header)
  let nameErr = false;
  const nameField = (): any => nameErr
    ? el(doc, 'div', { class: 'as-field' }, [
      el(doc, 'label', { class: 'as-lab', for: id('name') }, [T.name]), nameInput, el(doc, 'p', { class: 'as-err', id: id('e1') }, [T.errName]),
    ])
    : el(doc, 'label', { class: 'as-field' }, [el(doc, 'span', { class: 'as-lab' }, [T.name]), nameInput]);
  function paintName(): void {
    if (nameErr) { nameInput.setAttribute('id', id('name')); nameInput.setAttribute('aria-invalid', 'true'); nameInput.setAttribute('aria-describedby', id('e1')); }
    else { nameInput.removeAttribute('id'); nameInput.removeAttribute('aria-invalid'); nameInput.removeAttribute('aria-describedby'); }
  }
  let nameEl = nameField();

  // ---- System field: the input stays in place (it keeps the focus); the error line and the listbox come and go
  const sysField = el(doc, 'div', { class: 'as-field' }, [el(doc, 'label', { class: 'as-lab', for: id('sys') }, [T.system]), systemInput]);
  let sysErrEl: any = null, listEl: any = null, options: readonly SystemOption[] = [], active = 0;
  function setSysError(on: boolean): void {
    if (on && !sysErrEl) {
      sysErrEl = el(doc, 'p', { class: 'as-err', id: id('e2') }, [T.errSystem]);
      sysField.insertBefore(sysErrEl, listEl);
      systemInput.setAttribute('aria-invalid', 'true'); systemInput.setAttribute('aria-describedby', id('e2'));
    } else if (!on && sysErrEl) {
      sysField.removeChild(sysErrEl); sysErrEl = null;
      systemInput.removeAttribute('aria-invalid'); systemInput.removeAttribute('aria-describedby');
    }
  }
  function closeList(): void {
    if (listEl) { sysField.removeChild(listEl); listEl = null; }
    options = [];
    systemInput.setAttribute('aria-expanded', 'false');
    systemInput.removeAttribute('aria-controls'); systemInput.removeAttribute('aria-activedescendant');
  }
  function paintList(): void {
    const items = options.map((s, i) => el(doc, 'li', {
      class: 'as-opt', role: 'option', id: id(`o${i + 1}`), 'aria-selected': i === active ? 'true' : 'false',
      onmousedown: (e: any) => e.preventDefault?.(), onclick: () => pick(i),
    }, [s.name, el(doc, 'span', { class: 'as-dim' }, [s.region])]));
    const next = el(doc, 'ul', { class: 'as-sugg', role: 'listbox', id: id('list'), 'aria-label': T.system }, items);
    if (listEl) sysField.removeChild(listEl);
    listEl = next;
    sysField.appendChild(next);
    systemInput.setAttribute('aria-expanded', 'true');
    systemInput.setAttribute('aria-controls', id('list'));
    systemInput.setAttribute('aria-activedescendant', id(`o${active + 1}`));
  }
  function openList(): void {
    const q = systemInput.value.trim();
    options = q === '' ? [] : o.suggest(q).slice(0, MAX_SUGGESTIONS);
    if (options.length === 0) { closeList(); return; }
    active = 0;
    paintList();
  }
  function pick(i: number): void {
    const s = options[i];
    if (!s) return;
    systemInput.value = s.name;
    closeList();
    setSysError(false);
    systemInput.focus();
  }
  const limit = (input: any): void => { if (input.value.length > MAX_PLACE_NAME) input.value = clip(input.value, MAX_PLACE_NAME); };
  nameInput.addEventListener('input', () => limit(nameInput));
  systemInput.addEventListener('input', () => { limit(systemInput); setSysError(false); openList(); });
  systemInput.addEventListener('keydown', (e: any) => {
    const listOpen = listEl !== null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault?.();
      if (!listOpen) { openList(); return; }
      active = (active + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length;
      paintList();
    } else if (e.key === 'Enter') {
      e.preventDefault?.();
      if (listOpen) pick(active); else save();
    } else if (e.key === 'Escape') {
      e.preventDefault?.(); e.stopPropagation?.();
      if (listOpen) closeList(); else api.close();
    }
  });
  nameInput.addEventListener('keydown', (e: any) => { if (e.key === 'Enter') { e.preventDefault?.(); save(); } });

  // ---- frame
  const close = el(doc, 'button', { type: 'button', class: 'as-ib', 'aria-label': T.close, onclick: () => api.close() }, [icon(doc, 'close')]);
  const head = el(doc, 'div', { class: 'as-dlg-h' }, [el(doc, 'h2', { id: id('t') }, [T.title]), close]);
  const body = el(doc, 'div', { class: 'as-dlg-b' }, [el(doc, 'p', { class: 'as-help' }, [o.label]), nameEl, sysField, el(doc, 'p', { class: 'as-help' }, [T.note])]);
  const cancel = el(doc, 'button', { type: 'button', class: 'as-btn', onclick: () => api.close() }, [T.cancel]);
  const saveBtn = el(doc, 'button', { type: 'button', class: 'as-btn primary', onclick: () => save() }, [T.save]);
  const remove = o.removable ? el(doc, 'button', { type: 'button', class: 'as-btn danger as-push', onclick: () => { o.onRemove?.(); api.close(); } }, [T.remove]) : null;
  const foot = el(doc, 'div', { class: 'as-dlg-f' }, [remove, cancel, saveBtn]);
  const dlg = el(doc, 'div', { class: 'as-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': id('t') }, [head, body, foot]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);

  function setNameError(on: boolean): void {
    if (on === nameErr) return;
    nameErr = on;
    paintName();
    const next = nameField();
    body.insertBefore(next, nameEl);
    body.removeChild(nameEl);
    nameEl = next;
  }
  function save(): void {
    const name = clip(nameInput.value.trim(), MAX_PLACE_NAME);
    const text = clip(systemInput.value.trim(), MAX_PLACE_NAME);
    const systemId = text === '' ? null : o.resolve(text);
    const badName = name === '', badSystem = text !== '' && systemId === null;
    closeList();
    setNameError(badName);
    setSysError(badSystem);
    if (badName || badSystem) { (badName ? nameInput : systemInput).focus(); return; }
    o.onSave({ name, systemId });
    api.close();
  }

  const focusables = (): any[] => {
    const out: any[] = [];
    const walk = (n: any): void => { for (const c of n.childNodes) { if (c.nodeType !== 1) continue; if ((String(c.tagName).toLowerCase() === 'button' || String(c.tagName).toLowerCase() === 'input') && !c.hasAttribute('disabled')) out.push(c); walk(c); } };
    walk(dlg);
    return out;
  };
  scrim.addEventListener('keydown', (e: any) => {
    if (e.key === 'Escape') { e.preventDefault?.(); api.close(); return; }
    if (e.key !== 'Tab') return;
    const list = focusables();
    if (list.length === 0) return;
    const at = list.indexOf(d.activeElement);
    const next = e.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at < 0 || at === list.length - 1 ? 0 : at + 1);
    e.preventDefault?.();
    list[next].focus();
  });

  o.host.insertBefore(scrim, o.before ?? null);
  nameInput.focus();

  const api: PlaceNameDialog = {
    root: scrim, nameInput, systemInput, isOpen: true,
    close() {
      if (!api.isOpen) return;
      api.isOpen = false;
      scrim.remove();
      opener?.focus?.();
      o.onClose?.();
    },
  };
  return api;
}
