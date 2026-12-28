// The skill source views (board-skills): the picker menu and its top-bar button, and the notices under the rail header. The state is
// logic/skillsource.ts; nothing here keeps skills, levels or implants (page memory lives in the source and the adapter).
import type { FlyResult, MissingList } from '../logic/skillbadges.js';
import type { SkillLevel } from '../engine/types.js';
import { levelText } from '../logic/skillbadges.js';
import type { Notice, SkillSource, WhatIfRow } from '../logic/skillsource.js';
import { plural } from '../logic/format.js';
import { t } from '../logic/strings.js';
import { button } from './dialog.js';
import { el, replace, setStyle, type Kid } from './dom.js';

export const CLASSES: readonly string[] = [
  'fm-menu', 'fm-menu-h', 'fm-mi', 'fm-mi-s', 'fm-face', 'is-active', 'fm-btn', 'fm-msg', 'fm-acts', 'fm-spin', 'fm-bdg', 'fm-pop', 'fm-small', 'fm-viol', 'fm-hint',
  'fm-banner', 'is-sm', 'is-pri', 'fm-menu-note', 'fm-tbl', 'fm-lvl', 'is-chg', 'n', 'fm-float', 'fm-impline', 'is-ghost', 'fm-sw', 'fm-swl',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['menu', 'menuitemradio', 'menuitemcheckbox', 'status', 'alert', 'dialog'], 'value': [], 'data-sev': ['soft'], 'aria-label': [], 'aria-checked': [], 'aria-disabled': [], 'aria-expanded': [], 'aria-haspopup': ['menu'], 'aria-hidden': [], 'tabindex': [],
  'data-tone': ['ok', 'own', 'warn', 'bad'], 'type': ['button'],
};

/** What the picker needs of the share gate. Absent, or `needed()` false (the share gate not met), and the picker draws nothing new. */
export interface PickerShare {
  needed(): boolean;
  isShared(characterId: number): boolean;
  /** A switch turned by the user; `trusted` is the isTrusted of the click or key event (a script cannot share a character). */
  set(characterId: number, on: boolean, trusted: boolean): void;
  onChange(fn: () => void): () => void;
}
export interface PickerMenu {
  el: HTMLElement; focusFirst(): void;
  /** The identity of the focused stop (kind and character, never a position: the share gate inserts rows while the menu is open) and a way back to it after a redraw. */
  focusKey(): string | null; focusByKey(key: string): boolean;
}
/** The Implants line of the popover (board #rail): the text "Implants: {label}" and Change…, which opens the Implants menu of the strip. */
export interface PickerImplants { line(): string; change(): void; /** False while no Implants control is on the page (Change… would do nothing): the button is not drawn. */ canChange?(): boolean }

/** The picker menu. `close` is called after a choice and on Escape or Tab. */
export function pickerMenu(doc: Document, source: SkillSource, o: { close(why: 'pick' | 'escape' | 'tab'): void; implants?: PickerImplants; share?: PickerShare }): PickerMenu {
  const items: HTMLElement[] = [];
  const keys = new Map<HTMLElement, string>();
  const sharing = o.share !== undefined && o.share.needed() ? o.share : null;
  const flying = source.shownLabel();
  const kids: Array<HTMLElement | null> = [el(doc, 'div', { cls: 'fm-menu-h', text: t('fm.sk.1.title') }),
    flying === null ? null : el(doc, 'p', { cls: 'fm-menu-note', text: t('fm.fa.19', { label: flying }) })];       // a Skills change does not end Fly as
  if (o.implants !== undefined) {
    const imp = o.implants;
    const change = imp.canChange?.() === false ? null : el(doc, 'button', { cls: ['fm-btn', 'is-ghost', 'is-sm'], attrs: { type: 'button', tabindex: -1 }, text: t('fm.imp.change') });
    change?.addEventListener('click', () => { o.close('pick'); imp.change(); });
    kids.push(el(doc, 'p', { cls: 'fm-impline' }, el(doc, 'span', { attrs: { dir: 'auto' }, text: imp.line() }), change));
    if (change !== null) { items.push(change); keys.set(change, 'change'); }
  }
  const item = (checked: boolean, body: Kid[], run: () => void, disabled = false): HTMLElement => {
    const b = el(doc, 'button', { cls: 'fm-mi', attrs: { type: 'button', role: 'menuitemradio', 'aria-checked': checked, 'aria-disabled': disabled ? true : undefined, tabindex: -1 } }, ...body);
    b.addEventListener('click', () => { if (disabled) return; run(); o.close('pick'); });
    if (!disabled) items.push(b);
    kids.push(b);
    return b;
  };
  const list = source.pickerItems();
  keys.set(item(list.allV.checked, [el(doc, 'span', { text: t('fm.ed.9.allV') })], () => source.select({ kind: 'allV' })), 'allV');
  keys.set(item(list.allZero.checked, [el(doc, 'span', { text: t('fm.ed.9.allZero') })], () => source.select({ kind: 'allZero' })), 'allZero');
  if (list.characters.length > 0) {
    kids.push(el(doc, 'hr'));
    for (const c of list.characters) {
      keys.set(item(c.checked, [el(doc, 'span', { cls: 'fm-face', attrs: { 'aria-hidden': true }, text: c.face }),
        el(doc, 'span', {}, c.name, el(doc, 'span', { cls: 'fm-mi-s', text: c.sub }))], () => source.select({ kind: 'character', characterId: c.id }), c.disabled), `c:${c.id}`);
      // No switch for a character with skills access off (disabled row); the share question may still share it, and Stop sharing covers all.
      if (sharing !== null && !c.disabled) kids.push(shareRow(doc, sharing, c.id, c.name, items, keys));
    }
    if (list.access !== 'granted') {                                                  // reading skills and implants is off
      const ask = list.access === 'declined' ? button(doc, t('fm.sk.d.act.allow'), { sm: true, pri: true, on: () => { void source.allow(); } }) : null;
      kids.push(el(doc, 'div', { cls: 'fm-menu-note' }, t(list.access === 'declined' ? 'fm.sk.d1.note' : 'fm.sk.d3'), ask === null ? null : el(doc, 'div', { cls: 'fm-acts' }, ask)));
    }
  }
  kids.push(el(doc, 'hr'));
  keys.set(item(list.whatIf.checked, [el(doc, 'span', { text: t('fm.sk.1.whatIf') })], () => source.select({ kind: 'whatIf' })), 'whatIf');

  const root = el(doc, 'div', { cls: 'fm-menu', attrs: { role: 'menu', 'aria-label': t('fm.sk.1.title') } }, ...kids);
  const mark = (target: HTMLElement | null): void => { for (const b of items) { b.setAttribute('tabindex', b === target ? '0' : '-1'); b.classList.toggle('is-active', b === target); } };
  const move = (to: number): void => { const i = (to + items.length) % items.length; mark(items[i] ?? null); items[i]?.focus(); };
  root.addEventListener('keydown', (e) => {
    const at = items.indexOf(doc.activeElement as HTMLElement);
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); move(at + 1); break;
      case 'ArrowUp': e.preventDefault(); move(at < 0 ? items.length - 1 : at - 1); break;
      case 'Home': e.preventDefault(); move(0); break;
      case 'End': e.preventDefault(); move(items.length - 1); break;
      case 'Enter': case ' ': e.preventDefault(); if (at >= 0) items[at]?.click(); break;
      case 'Escape': e.preventDefault(); e.stopPropagation(); o.close('escape'); break;
      case 'Tab': o.close('tab'); break;
      default: break;
    }
  });
  const checked = Math.max(0, items.findIndex((b) => b.getAttribute('role') === 'menuitemradio' && b.getAttribute('aria-checked') === 'true'));
  return { el: root, focusFirst: () => { move(checked); }, focusKey: () => keys.get(doc.activeElement as HTMLElement) ?? null, focusByKey: (key) => { const i = items.findIndex((b) => keys.get(b) === key); if (i < 0) return false; move(i); return true; } };
}

/** The row under a character's item: its switch (a menu item with a checkbox role, so the arrow keys reach it) and the sentence. The switch is named by the sentence;
 * the visible copy is aria-hidden, so a screen reader says it once. Space and Enter toggle it and leave the menu open (a radio item closes it). */
function shareRow(doc: Document, share: PickerShare, id: number, name: string, items: HTMLElement[], keys: Map<HTMLElement, string>): HTMLElement {
  const text = t('fm.sk.11', { name });
  const on = share.isShared(id);
  const sw = el(doc, 'button', { cls: 'fm-sw', attrs: { type: 'button', role: 'menuitemcheckbox', 'aria-checked': on, tabindex: -1, 'aria-label': text } });
  sw.addEventListener('click', (e) => { share.set(id, !on, e.isTrusted === true); });
  sw.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault(); e.stopPropagation();                                          // the menu would click() it, and a script click is not trusted
    share.set(id, !on, e.isTrusted === true);
  });
  items.push(sw); keys.set(sw, `sw:${id}`);
  return el(doc, 'div', { cls: ['fm-menu-note', 'fm-swl'] }, sw, el(doc, 'span', { attrs: { 'aria-hidden': true }, text }));
}

/** The notices under the rail header: one `fm-msg` each, with its action button when it has one. */
export function noticeEls(doc: Document, notices: readonly Notice[]): HTMLElement[] {
  return notices.map((n) => el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': n.tone, role: n.role } },
    el(doc, 'p', {}, n.spin ? el(doc, 'span', { cls: 'fm-spin', attrs: { 'aria-hidden': true } }) : null, n.spin ? ` ${n.text}` : n.text),
    n.action === null ? null : el(doc, 'div', { cls: 'fm-acts' }, button(doc, n.action.label, { sm: true, pri: n.action.primary, on: n.action.run }))));
}

/** The badge of one hull or module for the shown pilot. */
export function flyBadgeEl(doc: Document, r: FlyResult): HTMLElement {
  return el(doc, 'span', { cls: 'fm-bdg', attrs: { 'data-tone': r.badge.tone } }, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: r.badge.icon }), r.badge.text);
}

/** The list of missing skills behind "Cannot fly" (null when nothing is missing). `subject`: the small line next to the badge ("{hull} · {fit} for {name}"), when the caller has one. */
export function missingListEl(doc: Document, r: FlyResult, subject: string | null): HTMLElement | null {
  const list: MissingList | null = r.list;
  if (list === null) return null;
  return el(doc, 'div', { cls: 'fm-pop', attrs: { role: 'dialog', 'aria-label': t('fm.sk.7.list') } },
    el(doc, 'div', { cls: 'fm-acts' }, flyBadgeEl(doc, r), subject === null ? null : el(doc, 'span', { cls: 'fm-small', text: subject })),
    el(doc, 'p', { cls: 'fm-small' }, el(doc, 'b', { text: list.header })),
    el(doc, 'ul', { cls: 'fm-viol' }, ...list.lines.map((l) => el(doc, 'li', { attrs: { 'data-sev': 'soft' } }, el(doc, 'span', { text: l })))),
    el(doc, 'p', { cls: 'fm-hint', text: list.note }));
}

/** The banner of an edited what-if with Reset. */
export function banner(doc: Document, source: SkillSource): HTMLElement | null {
  const w = source.whatIf();
  if (w === null) return null;
  const n = w.changed();
  const text = t(plural(n, { one: 'fm.sk.9.one', other: 'fm.sk.9.other' }) as 'fm.sk.9.one', { n, name: w.baseName() });
  return el(doc, 'div', { cls: 'fm-banner', attrs: { role: 'status' } }, el(doc, 'p', { text }), button(doc, t('fm.sk.9.act.reset'), { sm: true, on: () => w.reset() }));
}

/** A level typed in a what-if field: 0 to 5 or I to V (any case); null for anything else. */
export function parseLevel(text: string): SkillLevel | null {
  const v = text.trim().toUpperCase();
  for (let l = 0; l <= 5; l++) if (v === String(l) || (l > 0 && v === levelText(l as SkillLevel))) return l as SkillLevel;
  return null;
}

/** One row per skill the open fit needs, with the base level and a field for the what-if level. `track` lets the caller keep focus across a redraw. */
export function whatIfTable(doc: Document, source: SkillSource, rows: readonly WhatIfRow[], track: <E extends HTMLElement>(key: string, e: E) => E = (_k, e) => e): HTMLElement | null {
  const w = source.whatIf();
  if (w === null) return null;
  const body = rows.map((r) => {
    const field = track(`lvl:${r.id}`, el(doc, 'input', { cls: 'fm-lvl', attrs: { type: 'text', 'aria-label': t('fm.sk.9.level', { skill: r.name }), value: levelText(w.level(r.id)) } }));
    field.value = levelText(w.level(r.id));
    field.addEventListener('change', () => {
      const l = parseLevel(field.value);
      if (l === null) field.value = levelText(w.level(r.id)); else w.set(r.id, l);
    });
    return el(doc, 'tr', { cls: w.level(r.id) !== w.baseLevel(r.id) ? 'is-chg' : undefined },
      el(doc, 'td', { text: r.name }), el(doc, 'td', { cls: 'n', text: levelText(w.baseLevel(r.id)) }), el(doc, 'td', { cls: 'n' }, field));
  });
  return el(doc, 'table', { cls: 'fm-tbl' },
    el(doc, 'thead', {}, el(doc, 'tr', {}, el(doc, 'th', { text: t('fm.sk.9.col.skill') }), el(doc, 'th', { cls: 'n', text: w.baseName() }), el(doc, 'th', { cls: 'n', text: t('fm.sk.9.col.whatIf') }))),
    el(doc, 'tbody', {}, ...body));
}

export interface SkillsPicker {
  /** The top-bar button "Skills: {label} ▾". */
  button: HTMLElement;
  /** The place the open menu stands in (under the top bar). */
  host: HTMLElement;
  open(): void;
  close(): void;
  destroy(): void;
}

/** The top-bar button and the menu it opens; the rail's Skills button opens the same menu. */
export function mountPicker(doc: Document, source: SkillSource, implants?: PickerImplants, share?: PickerShare): SkillsPicker {
  const btn = el(doc, 'button', { cls: 'fm-btn', attrs: { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': false } });
  const host = el(doc, 'div');
  let menu: PickerMenu | null = null;
  let opener: HTMLElement | null = null;
  /** The picker is a 300 px popover under the top-bar chip, its right edge on the chip's: a float on the window root, so it never pushes the panes down. */
  const popover = (m: PickerMenu): HTMLElement => {
    setStyle(m.el, { width: '300px' });
    const float = el(doc, 'div', { cls: 'fm-float' }, m.el);
    const rootEl = host.parentElement; const b = btn.getBoundingClientRect(); const r = rootEl?.getBoundingClientRect();
    const left = r?.left ?? 0; const top = r?.top ?? 0; const width = r?.width ?? 0;
    const x = Math.max(4, Math.min(Math.round(b.right - left) - 300, (width > 0 ? width : Infinity) - 304));
    setStyle(float, { '--x': String(x), '--y': String(Math.max(0, Math.round(b.bottom - top) + 4)) });
    return float;
  };
  const draw = (): void => {
    btn.textContent = t('fm.sk.1.bar', { label: source.skillsLabel().text });
    btn.setAttribute('aria-expanded', String(menu !== null));
  };
  function close(why: 'pick' | 'escape' | 'tab' | 'api' = 'api'): void {
    if (menu === null) return;
    menu = null; replace(host, []); draw();
    if (why !== 'tab') (opener ?? btn).focus();
    opener = null;
  }
  function open(): void {
    if (menu !== null) { close(); return; }
    opener = doc.activeElement as HTMLElement | null;
    menu = pickerMenu(doc, source, { close: (why) => close(why), ...(implants === undefined ? {} : { implants }), ...(share === undefined ? {} : { share }) });
    replace(host, [popover(menu)]); draw(); menu.focusFirst();
  }
  btn.addEventListener('click', () => open());
  /** A change of the source or of the shares redraws an open menu; focus stays on the same stop (a switch keeps it when it is turned). */
  const redraw = (): void => {
    draw();
    if (menu === null) return;
    const focused = host.contains(doc.activeElement as Node | null);
    const at = menu.focusKey();
    menu = pickerMenu(doc, source, { close: (why) => close(why), ...(implants === undefined ? {} : { implants }), ...(share === undefined ? {} : { share }) }); replace(host, [popover(menu)]);
    if (focused && !(at !== null && menu.focusByKey(at))) menu.focusFirst();                   // by identity: a row the share gate inserted never takes the focus
  };
  const off1 = source.onChange(redraw);
  const off2 = share?.onChange(redraw);
  const off = (): void => { off1(); off2?.(); };
  draw();
  return { button: btn, host, open, close: () => close(), destroy() { off(); menu = null; replace(host, []); btn.remove(); host.remove(); } };
}
