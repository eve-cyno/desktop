// Saved filters, ported from design/board-filters-2026-11-03.html (the saved filter frames 1 to 7).
//
//   Load menu      div.as-menu.as-sfm[role=menu aria-label="Saved filters" aria-describedby=as-sf-hint]
//                    .as-menu-h[aria-hidden] "Saved filters"
//                    per entry: .as-sfr[role=group aria-label=<name>] > button.as-mi[role=menuitem] > span <name> [<small> (n characters removed)</small>],
//                               button.as-btn.sm "Rename", button.as-btn.sm.danger "Delete" (both menu items, named "Rename <name>", "Delete <name>")
//                    .as-menu-sep[role=separator], p.as-menu-hint#as-sf-hint[aria-hidden]
//                  with nothing saved: .as-menu-h and one div.as-mi[role=menuitem aria-disabled=true] "No saved filters yet."
//   Save dialog    .as-scrim > .as-dlg[role=dialog aria-modal aria-labelledby=as-sv-t] > .as-dlg-h > h2#as-sv-t; .as-dlg-b > label.as-field (Name),
//                  [p.as-err#as-sv-e], p.as-help; .as-dlg-f > Cancel, Save (primary). Rename reuses it with the old name filled in (board note).
//   Confirm        .as-scrim > .as-dlg[role=alertdialog aria-modal aria-label=<question>] > .as-dlg-b > h2.as-empty-t; .as-dlg-f > Cancel, <ok> (primary);
//                  the focus starts on Cancel. Replace (from Save) and Delete (from the menu) use it.
//
// Keys (board notes): Up/Down move between entries and keep the column, Left/Right move within one entry, Home/End; a click or Enter loads, Ctrl+Enter,
// Ctrl+click (Cmd on a Mac) adds to the current filter; Esc and Tab close the menu and the focus goes back to Load. Every choice closes the menu first.
// The menu opens under Load, right edge on Load's right edge (board-ot3-2).
import { dismissOnLeave, el, type DocLike } from './dom.js';
import { S11 } from '../strings.js';

const GAP_PX = 4;
const EDGE_PX = 8;
/** The width of the menu: `.as-menu` caps it at 320 px (board-ot3-2). */
const MENU_WIDTH_PX = 320;

/**
 * Where the menu goes in the pane (board-ot3-2): under the Load button with its right edge on the button's right edge, 320 px wide, inside the content area
 * (`bounds`, beside the tab rail) with 8 px each side; in a narrower area it takes the area's width less the margins. All numbers are relative to the pane.
 */
export function menuPlace(anchorRight: number, bounds: { left: number; width: number }): { left: number; width: number } {
  const width = Math.max(0, Math.min(MENU_WIDTH_PX, bounds.width - 2 * EDGE_PX));
  const left = Math.max(bounds.left + EDGE_PX, Math.min(Math.round(anchorRight - width), bounds.left + bounds.width - width - EDGE_PX));
  return { left, width };
}

export interface SavedEntry { id: number; name: string; lost: number }

export interface SavedMenuOpts {
  /** The `.as` root: the menu becomes its child. */
  host: any;
  /** Put the menu before this child (the live region, so it stays last). */
  before?: any;
  /** The Load button. */
  anchor: any;
  entries: readonly SavedEntry[];
  onLoad(id: number, add: boolean): void;
  onRename(id: number): void;
  onDelete(id: number): void;
  /** Called after the menu left the DOM (a choice, Esc, Tab and close() all end here). */
  onClose?(): void;
}
export interface SavedMenu { root: any; isOpen: boolean; close(): void }

const rectOf = (n: any): { left: number; top: number; right: number; bottom: number; width: number } | null =>
  typeof n?.getBoundingClientRect === 'function' ? n.getBoundingClientRect() : null;

export function openSavedMenu<D extends DocLike>(doc: D, o: SavedMenuOpts): SavedMenu {
  const items: any[] = [];
  const cols = 3;
  let api!: SavedMenu;

  /** Closes the menu (the focus goes back to Load), then runs the choice, then onClose. */
  const choose = (f: () => void): void => { if (!api.isOpen) return; remove(); f(); o.onClose?.(); };
  const rows = o.entries.map((e) => {
    const name = el(doc, 'button', {
      type: 'button', class: 'as-mi', role: 'menuitem', tabindex: '-1',
      onclick: (ev: any) => choose(() => o.onLoad(e.id, ev?.ctrlKey === true || ev?.metaKey === true)),
    }, [el(doc, 'span', {}, [e.name, e.lost > 0 ? el(doc, 'small', {}, [S11.removed(e.lost)]) : null])]);
    const rename = el(doc, 'button', { type: 'button', class: 'as-btn sm', role: 'menuitem', tabindex: '-1', 'aria-label': S11.renameOf(e.name), onclick: () => choose(() => o.onRename(e.id)) }, [S11.rename]);
    const del = el(doc, 'button', { type: 'button', class: 'as-btn sm danger', role: 'menuitem', tabindex: '-1', 'aria-label': S11.deleteOf(e.name), onclick: () => choose(() => o.onDelete(e.id)) }, [S11.delete]);
    items.push(name, rename, del);
    return el(doc, 'div', { class: 'as-sfr', role: 'group', 'aria-label': e.name }, [name, rename, del]);
  });
  const head = el(doc, 'div', { class: 'as-menu-h', 'aria-hidden': 'true' }, [S11.menu]);
  const empty = o.entries.length === 0;
  const kids = empty
    ? [head, el(doc, 'div', { class: 'as-mi', role: 'menuitem', 'aria-disabled': 'true', tabindex: '-1' }, [S11.empty])]
    : [head, ...rows, el(doc, 'div', { class: 'as-menu-sep', role: 'separator' }), el(doc, 'p', { class: 'as-menu-hint', 'aria-hidden': 'true', id: 'as-sf-hint' }, [S11.hint])];
  if (empty) items.push(kids[1]);
  const menu = el(doc, 'div', { class: 'as-menu as-sfm', role: 'menu', 'aria-label': S11.menu, ...(empty ? {} : { 'aria-describedby': 'as-sf-hint' }) }, kids);

  // Under Load, right edges together, inside the content area beside the tab rail. Without layout (a test DOM) there is no rectangle and no style.
  const pane = rectOf(o.host), at = rectOf(o.anchor), area = rectOf(o.anchor?.closest?.('.as-main')) ?? pane;
  if (pane && at && area) {
    const top = Math.round(at.bottom - pane.top + GAP_PX);
    const p = menuPlace(at.right - pane.left, { left: area.left - pane.left, width: area.width });
    menu.setAttribute('style', `top:${top}px;left:${p.left}px;width:${p.width}px`);
  }

  const move = (i: number): void => { items.forEach((b, j) => b.setAttribute('tabindex', j === i ? '0' : '-1')); items[i].focus(); };
  function next(key: string, i: number): number | null {
    if (empty) return key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End' ? 0 : null;
    const n = items.length / cols, row = Math.floor(i / cols), col = i % cols;
    switch (key) {
      case 'ArrowRight': return row * cols + ((col + 1) % cols);
      case 'ArrowLeft': return row * cols + ((col + cols - 1) % cols);
      case 'ArrowDown': return ((row + 1) % n) * cols + col;
      case 'ArrowUp': return ((row + n - 1) % n) * cols + col;
      case 'Home': return 0;
      case 'End': return (n - 1) * cols;
      default: return null;
    }
  }
  // On each item (where the focus is), not on the menu: a menu listener would see each key once more on its way up.
  function onKey(e: any, i: number): void {
    if (e.key === 'Escape') { e.preventDefault?.(); e.stopPropagation?.(); api.close(); return; }
    if (e.key === 'Tab') { api.close(); return; } // the focus is back on Load: Tab goes on from there
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault?.();
      if (empty) return;
      if (i % cols === 0) { const id = o.entries[i / cols]!.id; const add = e.key === 'Enter' && (e.ctrlKey === true || e.metaKey === true); choose(() => o.onLoad(id, add)); }
      else items[i].click();
      return;
    }
    const to = next(e.key, i);
    if (to === null) return;
    e.preventDefault?.();
    move(to);
  }
  items.forEach((it, i) => it.addEventListener('keydown', (e: any) => onKey(e, i)));

  o.host.insertBefore(menu, o.before ?? null);
  move(0);
  // Leaving the menu without a pick closes it, like the other menus: a press outside it and outside Load, the focus moving away, Tab; and Esc
  // wherever the focus is (the item listeners only see it while the focus is on an item, and "No saved filters yet." has none to keep it there).
  const stopDismiss = dismissOnLeave(doc, menu, [o.anchor], () => api.isOpen, (focusOpener) => { if (api.isOpen) { remove(focusOpener); o.onClose?.(); } });
  const onDocKey = (e: any): void => { if (e.key === 'Escape' && api.isOpen) { e.preventDefault?.(); e.stopPropagation?.(); api.close(); } };
  (doc as any).addEventListener?.('keydown', onDocKey, true);
  const stopLeave = (): void => { stopDismiss(); (doc as any).removeEventListener?.('keydown', onDocKey, true); };

  function remove(focusAnchor = true): void {
    api.isOpen = false;
    stopLeave();
    menu.remove();
    if (focusAnchor) o.anchor?.focus?.();
  }
  api = {
    root: menu, isOpen: true,
    close() { if (!api.isOpen) return; remove(); o.onClose?.(); },
  };
  return api;
}

// ---- dialogs ----------------------------------------------------------------------------------------------------------------------
const focusables = (root: any): any[] => {
  const out: any[] = [];
  const walk = (n: any): void => {
    for (const c of n.childNodes) {
      if (c.nodeType !== 1) continue;
      const t = String(c.tagName).toLowerCase();
      if ((t === 'button' || t === 'input') && !c.hasAttribute('disabled')) out.push(c);
      walk(c);
    }
  };
  walk(root);
  // A native radio group is one Tab stop: the checked radio, or the first when none is checked; the arrows move inside the group.
  const stop = new Map<string, any>();
  for (const c of out) if (String(c.getAttribute?.('type')) === 'radio') { const k = String(c.getAttribute('name')); if (!stop.has(k) || c.checked === true) stop.set(k, c); }
  return out.filter((c) => String(c.getAttribute?.('type')) !== 'radio' || stop.get(String(c.getAttribute('name'))) === c);
};
/** Esc closes, Tab keeps the focus inside `dlg`. */
export function trap(d: any, scrim: any, dlg: any, close: () => void): void {
  scrim.addEventListener('keydown', (e: any) => {
    if (e.key === 'Escape') { e.preventDefault?.(); e.stopPropagation?.(); close(); return; }
    if (e.key !== 'Tab') return;
    const list = focusables(dlg);
    if (list.length === 0) return;
    const at = list.indexOf(d.activeElement);
    e.preventDefault?.();
    list[e.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at < 0 || at === list.length - 1 ? 0 : at + 1)].focus();
  });
}

export interface ConfirmOpts {
  host: any;
  before?: any;
  /** The question (the dialog's name and its heading). */
  text: string;
  /** Clear its data: a line under the question, `p.as-help`. */
  help?: string;
  /** The primary button's text (`Replace`, `Delete`). */
  ok: string;
  onOk(): void;
  /** Called after the dialog left the DOM (either button and Esc). */
  onClose?(): void;
  /** Where the focus goes on close (default: what had it when the dialog opened). */
  returnFocus?: any;
}
export interface Dialog { root: any; isOpen: boolean; close(): void }

/** A question with Cancel and `ok` (role alertdialog, focus on Cancel). */
export function openConfirm<D extends DocLike>(doc: D, o: ConfirmOpts): Dialog {
  const d = doc as any;
  const back = o.returnFocus ?? d.activeElement ?? null;
  const cancel = el(doc, 'button', { type: 'button', class: 'as-btn', onclick: () => api.close() }, [S11.cancel]);
  const ok = el(doc, 'button', { type: 'button', class: 'as-btn primary', onclick: () => { if (!api.isOpen) return; done(); o.onOk(); o.onClose?.(); } }, [o.ok]);
  const dlg = el(doc, 'div', { class: 'as-dlg', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': o.text }, [
    el(doc, 'div', { class: 'as-dlg-b' }, [el(doc, 'h2', { class: 'as-empty-t' }, [o.text]), o.help === undefined ? null : el(doc, 'p', { class: 'as-help' }, [o.help])]),
    el(doc, 'div', { class: 'as-dlg-f' }, [cancel, ok]),
  ]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);
  function done(): void { api.isOpen = false; scrim.remove(); back?.focus?.(); }
  const api: Dialog = { root: scrim, isOpen: true, close() { if (!api.isOpen) return; done(); o.onClose?.(); } };
  trap(d, scrim, dlg, () => api.close());
  o.host.insertBefore(scrim, o.before ?? null);
  cancel.focus();
  return api;
}

export interface SaveFilterOpts {
  host: any;
  before?: any;
  /** The tab's name for the help line (`Items`). */
  tab: string;
  /** Rename: the current name, filled in; saving under it again asks nothing. */
  name?: string;
  /** True when a filter of the view already has this name (the replace question follows). */
  taken(name: string): boolean;
  /** `replace`: the user answered Replace to the question. */
  onSave(name: string, replace: boolean): void;
  /** Called after the dialog left the DOM (Save, Cancel and Esc all end here). */
  onClose?(): void;
  /** Where the focus goes on close (default: what had it when the dialog opened). */
  returnFocus?: any;
}

/** Longest name kept: the board's field has no maxlength; a name is one line of the menu. */
export const MAX_FILTER_NAME = 100;

export function openSaveFilter<D extends DocLike>(doc: D, o: SaveFilterOpts): Dialog {
  const d = doc as any;
  const opener = o.returnFocus ?? d.activeElement ?? null;
  const input = el(doc, 'input', { class: 'as-input' });
  input.value = o.name ?? '';
  const field = el(doc, 'label', { class: 'as-field' }, [el(doc, 'span', { class: 'as-lab' }, [S11.name]), input]);
  const help = el(doc, 'p', { class: 'as-help' }, [S11.help(o.tab)]);
  const body = el(doc, 'div', { class: 'as-dlg-b' }, [field, help]);
  let err: any = null;
  let question: Dialog | null = null;
  const cancel = el(doc, 'button', { type: 'button', class: 'as-btn', onclick: () => api.close() }, [S11.cancel]);
  const saveBtn = el(doc, 'button', { type: 'button', class: 'as-btn primary', onclick: () => save() }, [S11.save]);
  const dlg = el(doc, 'div', { class: 'as-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'as-sv-t' }, [
    el(doc, 'div', { class: 'as-dlg-h' }, [el(doc, 'h2', { id: 'as-sv-t' }, [S11.saveTitle])]), body, el(doc, 'div', { class: 'as-dlg-f' }, [cancel, saveBtn]),
  ]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);

  function setError(on: boolean): void {
    if (on && !err) {
      err = el(doc, 'p', { class: 'as-err', id: 'as-sv-e' }, [S11.errName]);
      body.insertBefore(err, help);
      input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', 'as-sv-e');
    } else if (!on && err) {
      body.removeChild(err); err = null;
      input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby');
    }
  }
  function finish(name: string, replace: boolean): void {
    if (!api.isOpen) return;
    api.isOpen = false;
    scrim.remove();
    opener?.focus?.();
    o.onSave(name, replace);
    o.onClose?.();
  }
  function save(): void {
    if (question?.isOpen) return;
    const name = String(input.value).trim().slice(0, MAX_FILTER_NAME);
    setError(name === '');
    if (name === '') { input.focus(); return; }
    if (name !== o.name && o.taken(name)) {
      question = openConfirm(doc, { host: o.host, before: o.before, text: S11.exists(name), ok: S11.replace, returnFocus: input, onOk: () => finish(name, true) });
      return;
    }
    finish(name, false);
  }
  input.addEventListener('keydown', (e: any) => { if (e.key === 'Enter') { e.preventDefault?.(); save(); } });
  input.addEventListener('input', () => { if (err && String(input.value).trim() !== '') setError(false); });
  trap(d, scrim, dlg, () => api.close());

  const api: Dialog = {
    root: scrim, isOpen: true,
    close() {
      if (!api.isOpen) return;
      if (question?.isOpen) { question.close(); return; } // Esc answers the question first
      api.isOpen = false;
      scrim.remove();
      opener?.focus?.();
      o.onClose?.();
    },
  };
  o.host.insertBefore(scrim, o.before ?? null);
  input.focus();
  return api;
}
