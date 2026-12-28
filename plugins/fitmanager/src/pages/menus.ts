// The slot menu of the editor board: charges the engine allows, state (online, offline, overheat), remove.
// Pure view: the caller gives the model and the actions; keyboard inside the menu is here (arrows, Home, End, Enter, Space, Escape, Tab closes).
// entryMenu is the row, folder and root menu of the library: every entry shows in the same order, one that does not apply is aria-disabled
// (never hidden), stays focusable, and its reason is the tooltip of the active entry.
import type { ModuleState } from '../engine/types.js';
import { t } from '../logic/strings.js';
import { el } from './dom.js';

export const CLASSES: readonly string[] = ['fm-menu', 'fm-menu-h', 'fm-mi', 'fm-k', 'fm-menu-note', 'is-active', 'fm-float', 'fm-tip', 'fm-nm'];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['menu', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'tooltip'],
  'type': ['button'],
  'aria-label': [],
  'aria-checked': [],
  'aria-disabled': [],
  'tabindex': [],
};

/** Board wording that has no spec text id; the texts are in strings.ts. */
export const MENU_LABELS = {
  charges: t('fm.menu.charges'),
  noCharge: t('fm.menu.noCharge'),
  online: t('fm.menu.online'),
  offline: t('fm.menu.offline'),
  overheat: t('fm.menu.overheat'),
  remove: t('fm.menu.remove'),
  keyRemove: t('fm.menu.keyRemove'),
  keyOverheat: t('fm.menu.keyOverheat'),
} as const;

export interface SlotMenuInput {
  /** The module's name: the menu title and its accessible name. */
  name: string;
  /** Legal charges from the engine, or none. `checked` marks the one loaded. */
  /** `none`: the "No charge" item that starts the Charges section; checked when the slot holds no charge. */
  charges: { ok: true; items: Array<{ typeId: number; name: string; checked: boolean }>; none: { checked: boolean } } | { ok: false };
  state: ModuleState;
  canOverheat: boolean;
  /** A rig is passive: its menu has no Online and Offline. */
  rig?: boolean;
  on: { charge(typeId: number | null): void; state(s: ModuleState): void; remove(): void };
}
export interface SlotMenu { el: HTMLElement; focusFirst(): void }

/** `close` is called when the menu should go away without an action (Escape, Tab); an action closes the menu through the caller itself. */
export function slotMenu(doc: Document, input: SlotMenuInput, close: (why: 'escape' | 'tab') => void): SlotMenu {
  const items: HTMLElement[] = [];
  const kids: Array<HTMLElement | null> = [];
  const item = (label: string, role: 'menuitem' | 'menuitemradio', o: { checked?: boolean; disabled?: boolean; hint?: string; run: () => void }): void => {
    const b = el(doc, 'button', {
      cls: 'fm-mi',
      attrs: { role, tabindex: -1, 'aria-checked': role === 'menuitemradio' ? o.checked === true : undefined, 'aria-disabled': o.disabled === true ? true : undefined },
    }, el(doc, 'span', { text: label }), o.hint === undefined ? null : el(doc, 'span', { cls: 'fm-k', text: o.hint }));
    b.addEventListener('click', () => { if (o.disabled !== true) o.run(); });
    if (o.disabled !== true) items.push(b);
    kids.push(b);
  };
  const note = (text: string): void => { kids.push(el(doc, 'div', { cls: 'fm-menu-note', text })); };

  kids.push(el(doc, 'div', { cls: 'fm-menu-h' }, el(doc, 'span', { cls: 'fm-nm', text: input.name })));          // a module name is data: its case stays as it is
  if (input.charges.ok) {
    kids.push(el(doc, 'div', { cls: 'fm-menu-h', text: MENU_LABELS.charges }));
    item(MENU_LABELS.noCharge, 'menuitemradio', { checked: input.charges.none.checked, run: () => input.on.charge(null) });
    for (const c of input.charges.items) item(c.name, 'menuitemradio', { checked: c.checked, run: () => input.on.charge(c.typeId) });
  } else {
    item(MENU_LABELS.charges, 'menuitem', { disabled: true, run: () => undefined });
    note(t('fm.ed.14'));
  }
  kids.push(el(doc, 'hr'));
  if (input.rig !== true) {
    item(MENU_LABELS.online, 'menuitemradio', { checked: input.state === 'online', run: () => input.on.state('online') });
    item(MENU_LABELS.offline, 'menuitemradio', { checked: input.state === 'offline', run: () => input.on.state('offline') });
  }
  item(MENU_LABELS.overheat, 'menuitemradio', {
    checked: input.state === 'overheat', disabled: !input.canOverheat, ...(input.canOverheat ? { hint: MENU_LABELS.keyOverheat } : {}), run: () => input.on.state('overheat'),
  });
  if (!input.canOverheat) note(t('fm.ed.15'));
  kids.push(el(doc, 'hr'));
  item(MENU_LABELS.remove, 'menuitem', { hint: MENU_LABELS.keyRemove, run: () => input.on.remove() });

  const root = el(doc, 'div', { cls: 'fm-menu', attrs: { role: 'menu', 'aria-label': input.name } }, ...kids);

  const mark = (target: HTMLElement | null): void => {
    for (const b of items) { b.setAttribute('tabindex', b === target ? '0' : '-1'); b.classList.toggle('is-active', b === target); }
  };
  const move = (to: number): void => {
    if (items.length === 0) return;
    const i = (to + items.length) % items.length;
    mark(items[i] ?? null);
    items[i]?.focus();
  };
  root.addEventListener('keydown', (e) => {
    const at = items.indexOf(doc.activeElement as HTMLElement);
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); move(at + 1); break;
      case 'ArrowUp': e.preventDefault(); move(at < 0 ? items.length - 1 : at - 1); break;
      case 'Home': e.preventDefault(); move(0); break;
      case 'End': e.preventDefault(); move(items.length - 1); break;
      case 'Enter': case ' ': e.preventDefault(); if (at >= 0) items[at]?.click(); break;
      case 'Escape': e.preventDefault(); e.stopPropagation(); close('escape'); break;
      case 'Tab': close('tab'); break;
      default: break;
    }
  });
  const checkedFirst = (): number => Math.max(0, items.findIndex((b) => b.getAttribute('aria-checked') === 'true' && b.getAttribute('role') === 'menuitemradio'));
  return { el: root, focusFirst: () => { move(checkedFirst()); } };
}

export interface CheckMenuInput {
  /** The accessible name of the menu: the chip's label ("Hull class"). */
  title: string;
  options: readonly string[];
  /** The values checked now; read again after every toggle. */
  checked(): readonly string[];
  clearLabel: string;
  toggle(value: string): void;
  clear(): void;
}
export interface CheckMenu { el: HTMLElement; focusFirst(): void; sync(): void }

/**
 * The menu of a library filter chip: Clear, a rule, then one check item per option. A toggle keeps the menu open (the caller changes the filter,
 * `sync` redraws the checks); Clear runs and the caller closes. Arrows, Home and End move over every item, Enter and Space act, Escape and Tab call `close`.
 */
export function checkMenu(doc: Document, input: CheckMenuInput, close: (why: 'escape' | 'tab' | 'clear') => void): CheckMenu {
  const item = (label: string, role: 'menuitem' | 'menuitemcheckbox'): HTMLElement => el(doc, 'button',
    { cls: 'fm-mi', attrs: { role, type: 'button', tabindex: -1, 'aria-checked': role === 'menuitemcheckbox' ? false : undefined } }, el(doc, 'span', { text: label }));
  const clear = item(input.clearLabel, 'menuitem');
  clear.addEventListener('click', () => { input.clear(); close('clear'); });
  const boxes = input.options.map((o) => {
    const b = item(o, 'menuitemcheckbox');
    b.addEventListener('click', () => { input.toggle(o); sync(); });
    return b;
  });
  const items = [clear, ...boxes];
  const menu = el(doc, 'div', { cls: 'fm-menu', attrs: { role: 'menu', 'aria-label': input.title } }, clear, el(doc, 'hr'), ...boxes);
  const float = el(doc, 'div', { cls: 'fm-float' }, menu);
  function sync(): void {
    const on = new Set(input.checked());
    boxes.forEach((b, i) => b.setAttribute('aria-checked', String(on.has(input.options[i]!))));
  }
  const mark = (target: HTMLElement | null): void => { for (const b of items) { b.setAttribute('tabindex', b === target ? '0' : '-1'); b.classList.toggle('is-active', b === target); } };
  const move = (to: number): void => {
    const i = (to + items.length) % items.length;
    mark(items[i] ?? null);
    items[i]?.focus();
  };
  items.forEach((b) => b.addEventListener('focus', () => { if (b.getAttribute('tabindex') !== '0') mark(b); }));
  menu.addEventListener('keydown', (e) => {
    const at = items.indexOf(doc.activeElement as HTMLElement);
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); move(at + 1); break;
      case 'ArrowUp': e.preventDefault(); move(at < 0 ? items.length - 1 : at - 1); break;
      case 'Home': e.preventDefault(); move(0); break;
      case 'End': e.preventDefault(); move(items.length - 1); break;
      case 'Enter': case ' ': e.preventDefault(); if (at >= 0) items[at]?.click(); break;
      case 'Escape': e.preventDefault(); e.stopPropagation(); close('escape'); break;
      case 'Tab': close('tab'); break;
      default: break;
    }
  });
  sync();
  // the first checked option when there is one (its place in a long list), else Clear
  return { el: float, sync, focusFirst: () => { const k = boxes.findIndex((b) => b.getAttribute('aria-checked') === 'true'); move(k < 0 ? 0 : k + 1); } };
}

export interface MenuEntry {
  label: string; /** The shortcut shown at the right (F2, Del). */ key?: string; disabled?: boolean; /** The tooltip of a disabled entry. */ reason?: string;
  /**
   * Delete from game: the entry runs only on the user's own act. A click counts when the browser marks it trusted; Enter or Space counts when the key press is
   * trusted (the menu's own keyboard path then runs the entry itself instead of a synthetic click, which a browser never marks trusted). Anything else does nothing.
   */
  gesture?: boolean;
  /** `ev`: the trusted event that ran a `gesture` entry (absent for the other entries). */
  run(ev?: { readonly isTrusted: boolean }): void;
}
export type MenuItem = MenuEntry | 'sep';
export interface EntryMenuInput { title: string; items: readonly MenuItem[] }
/** `el` is the .fm-float to place (its --x and --y are the caller's); the menu inside it. */
export interface EntryMenu { el: HTMLElement; focusFirst(): void }

/** Arrows move over every entry, disabled ones included (their tooltip must be reachable); Enter runs an entry that applies; Escape and Tab call `close`. */
export function entryMenu(doc: Document, input: EntryMenuInput, close: (why: 'escape' | 'tab') => void): EntryMenu {
  const buttons: Array<{ b: HTMLElement; e: MenuEntry }> = [];
  const kids: HTMLElement[] = [el(doc, 'div', { cls: 'fm-menu-h' }, el(doc, 'span', { cls: 'fm-nm', text: input.title }))];          // the title is a fit, folder or collection name: its case stays as typed
  for (const it of input.items) {
    if (it === 'sep') { kids.push(el(doc, 'hr')); continue; }
    const b = el(doc, 'button', { cls: 'fm-mi', attrs: { role: 'menuitem', type: 'button', tabindex: -1, 'aria-disabled': it.disabled === true ? true : undefined } },
      el(doc, 'span', { text: it.label }), it.key === undefined ? null : el(doc, 'span', { cls: 'fm-k', text: it.key }));
    b.addEventListener('click', (ev) => { if (it.disabled !== true && (it.gesture !== true || ev.isTrusted === true)) it.run(it.gesture === true ? ev : undefined); });
    buttons.push({ b, e: it });
    kids.push(b);
  }
  const menu = el(doc, 'div', { cls: 'fm-menu', attrs: { role: 'menu', 'aria-label': input.title } }, ...kids);
  const float = el(doc, 'div', { cls: 'fm-float' }, menu);
  let tip: HTMLElement | null = null;
  let at = -1;
  const mark = (i: number): void => {
    at = i;
    buttons.forEach((x, k) => { x.b.setAttribute('tabindex', k === i ? '0' : '-1'); x.b.classList.toggle('is-active', k === i); });
    tip?.remove(); tip = null;
    const reason = i >= 0 ? buttons[i]!.e.reason : undefined;
    if (reason !== undefined && buttons[i]!.e.disabled === true) { tip = el(doc, 'div', { cls: 'fm-tip', attrs: { role: 'tooltip' }, text: reason }); float.appendChild(tip); }
  };
  const move = (to: number): void => {
    if (buttons.length === 0) return;
    const i = (to + buttons.length) % buttons.length;
    mark(i);
    buttons[i]!.b.focus();
  };
  buttons.forEach((x, k) => {
    x.b.addEventListener('focus', () => { if (at !== k) mark(k); });
    x.b.addEventListener('mouseenter', () => { if (at !== k) mark(k); });
  });
  menu.addEventListener('keydown', (ev) => {
    const key = (ev as KeyboardEvent).key;
    const here = buttons.findIndex((x) => x.b === doc.activeElement);
    switch (key) {
      case 'ArrowDown': ev.preventDefault(); move(here + 1); break;
      case 'ArrowUp': ev.preventDefault(); move(here < 0 ? buttons.length - 1 : here - 1); break;
      case 'Home': ev.preventDefault(); move(0); break;
      case 'End': ev.preventDefault(); move(buttons.length - 1); break;
      case 'Enter': case ' ': {
        ev.preventDefault();
        if (here < 0) break;
        const x = buttons[here]!;
        if (x.e.gesture === true) { if (x.e.disabled !== true && ev.isTrusted === true) x.e.run(ev); } else x.b.click();
        break;
      }
      case 'Escape': ev.preventDefault(); ev.stopPropagation(); close('escape'); break;
      case 'Tab': close('tab'); break;
      default: break;
    }
  });
  return { el: float, focusFirst: () => { move(Math.max(0, buttons.findIndex((x) => x.e.disabled !== true))); } };
}
