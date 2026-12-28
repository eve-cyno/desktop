// The scope menu and the character chooser, ported from design/board-scope-2026-11-03.html (menu frames 1 to 4, chooser frames 1 to 7).
//
//   Menu      div.as-menu#sc-menu[role=menu aria-label="Show items of"] > .as-menu-h[aria-hidden] "Show items of",
//               button.as-mi[role=menuitemradio aria-checked] "All characters",
//               per section (Groups, Characters, Saved; Groups and Saved only when they have entries): .as-menu-sep[role=separator],
//                 div[role=group aria-label=<section>] > .as-menu-h[aria-hidden] <section>, button.as-mi[role=menuitemradio] per entry
//                 (a character's state and a saved scope's lost members in a <small>),
//               .as-menu-sep, button.as-mi[role=menuitem] "Choose…"
//             The scope button gets aria-expanded=true and aria-controls=sc-menu while the menu is open.
//   Chooser   .as-scrim > .as-dlg[role=dialog aria-modal aria-labelledby=ch-t] > .as-dlg-h (h2#ch-t, Close); .as-dlg-b > [p.as-help <saved name>],
//               .as-inl (Select all, Select none), .as-clist[role=group aria-label="Choose characters"] > label.as-check per character,
//               [p.as-err#ch-e], [label.as-field Name this scope, p.as-err] ; .as-dlg-f > [Delete scope] Save as…, Cancel, Show
//             Save as… swaps the footer for Cancel and Save and adds the name field under the list; Cancel goes back. Replace and Delete ask first (openConfirm).
//
// Keys (board notes): the focus starts on the checked item (else All); Up/Down move and wrap, Home/End; Enter, Space or a click picks; Esc and Tab close
// and the focus goes back to the scope button. Every pick closes the menu first. The menu opens under the button; in a pane under 480 px it spans the pane.
import { el, icon, type DocLike } from './dom.js';
import { NARROW_PX } from './layout.js';
import { openConfirm, MAX_FILTER_NAME, type Dialog } from './savedfilters.js';
import { S20, S21, S22 } from '../strings.js';

const GAP_PX = 4;
const EDGE_PX = 8;
/** Longest scope name kept (a line of the menu), as for saved filters. */
export const MAX_SCOPE_NAME = MAX_FILTER_NAME;

export type ScopePick =
  | { kind: 'all' } | { kind: 'group'; id: string } | { kind: 'char'; id: number } | { kind: 'saved'; id: number } | { kind: 'choose' }
  /** A corporation as the scope, a reader chosen in `Read with`, the confirm of `Clear its data`, and the `Allow corporation data` request. */
  | { kind: 'corp'; id: number } | { kind: 'reader'; corp: number; id: number } | { kind: 'clear'; corp: number } | { kind: 'allow' };

/** One entry of the Corporations section. `dataAt` is the time text of `no longer readable, data from <time>`. */
export interface CorpMenuEntry {
  id: number; name: string;
  state: 'read' | 'needs_director' | 'off' | 'gone';
  reader: string | null;
  enabled: readonly { id: number; name: string; reader: boolean }[];
  dataAt: string | null;
}

export interface ScopeMenuOpts {
  /** The `.as` root: the menu becomes its child. */
  host: any;
  /** Put the menu before this child (the live region, so it stays last). */
  before?: any;
  /** The scope button. */
  anchor: any;
  groups: readonly { id: string; name: string; count: number }[];
  /** In the host's order. `note`: needs re-authorising, or not synced yet. */
  characters: readonly { id: number; name: string; note: 'reauth' | 'unsynced' | null }[];
  saved: readonly { id: number; name: string; lost: number }[];
  /** The corporations in the host's order; none draws no section and the first item reads `All characters`. */
  corporations?: readonly CorpMenuEntry[];
  /** The plugin does not hold the corporation scopes: each corporation reads as off without its help, and the section ends with `Allow corporation data`. */
  declined?: boolean;
  /** The item of the scope: `all`, `group:<id>`, `char:<id>`, `corp:<id>`, `saved:<id>`, or null (a custom scope of several characters). */
  checked: string | null;
  onPick(p: ScopePick): void;
  /** Called after the menu left the DOM (a pick, Esc, Tab and close() all end here). */
  onClose?(): void;
}
export interface ScopeMenu { root: any; isOpen: boolean; close(): void }

const rectOf = (n: any): { left: number; top: number; right: number; bottom: number; width: number } | null =>
  typeof n?.getBoundingClientRect === 'function' ? n.getBoundingClientRect() : null;

export function openScopeMenu<D extends DocLike>(doc: D, o: ScopeMenuOpts): ScopeMenu {
  const items: any[] = [];
  const picks: ScopePick[] = [];
  let api!: ScopeMenu;
  let start = 0;

  const choose = (p: ScopePick): void => { if (!api.isOpen) return; remove(); o.onPick(p); o.onClose?.(); };
  const disabledAt = (i: number): boolean => items[i]?.getAttribute?.('aria-disabled') === 'true';
  type Extra = { disabled?: boolean; describedby?: string | null; popup?: boolean; cls?: string };
  const item = (p: ScopePick, key: string | null, kids: unknown[], x: Extra = {}): any => {
    const radio = key !== null;
    const b = el(doc, 'button', {
      type: 'button', class: x.cls ?? 'as-mi', role: radio ? 'menuitemradio' : 'menuitem', ...(radio ? { 'aria-checked': String(key === o.checked) } : {}),
      ...(x.disabled ? { 'aria-disabled': 'true' } : {}), tabindex: '-1',
      ...(x.popup ? { 'aria-haspopup': 'menu', 'aria-expanded': 'false' } : {}), ...(x.describedby ? { 'aria-describedby': x.describedby } : {}),
      onclick: () => { if (x.disabled) return; choose(p); },
    }, kids as never);
    if (radio && key === o.checked) start = items.length;
    items.push(b); picks.push(p);
    return b;
  };
  /** An action indented under its entry or section (`Clear its data`, `Allow corporation data`): a menuitem, not a radio. */
  const action = (p: ScopePick, text: string): any => item(p, null, [text], { cls: 'as-mi as-mi-act' });
  const head = (text: string): any => el(doc, 'div', { class: 'as-menu-h', 'aria-hidden': 'true' }, [text]);
  const sep = (): any => el(doc, 'div', { class: 'as-menu-sep', role: 'separator' });
  const section = (label: string, list: any[]): any[] => (list.length === 0 ? [] : [sep(), el(doc, 'div', { role: 'group', 'aria-label': label }, [head(label), ...list])]);

  const corps = o.corporations ?? [];
  const all = item({ kind: 'all' }, 'all', [corps.length > 0 ? S22.all : S20.all]);
  const groups = o.groups.map((g) => item({ kind: 'group', id: g.id }, `group:${g.id}`, [S20.groupItem(g.name, g.count)]));
  const chars = o.characters.map((c) => item({ kind: 'char', id: c.id }, `char:${c.id}`, [
    c.name, c.note === null ? null : el(doc, 'small', {}, [c.note === 'reauth' ? S20.reauth : S20.unsynced]),
  ]));

  // The Corporations section. A disabled entry (aria-disabled) stays in the arrow order so its state is read out; picking it does nothing.
  let sub: { root: any; entry: any; items: any[]; close(): void } | null = null;
  const entryOf = new Map<any, CorpMenuEntry>();
  const corpKids: any[] = [];
  const state = (c: CorpMenuEntry): string => {
    switch (c.state) {
      case 'read': return S22.readBy(c.reader ?? '');
      case 'needs_director': return S22.needsDirector;
      case 'off': return S22.off;
      case 'gone': return S22.gone(c.dataAt ?? '');
    }
  };
  // one help line (one id) after the last off entry, which every off entry is described by; a single off corporation draws exactly the board's
  const lastOff = o.declined === true ? undefined : [...corps].reverse().find((x) => x.state === 'off');
  for (const c of corps) {
    const disabled = c.state === 'needs_director' || c.state === 'off';
    const popup = c.state === 'read' && c.enabled.length > 0;
    const help = c.state === 'off' && o.declined !== true;
    const kids: unknown[] = [S22.corp(c.name)];
    if (popup) kids.push(el(doc, 'span', { class: 'as-misub', onclick: (e: any) => { e.stopPropagation?.(); openSub(b, c); } }, [icon(doc, 'chev')]));
    kids.push(el(doc, 'small', {}, [state(c)]));
    const b = item({ kind: 'corp', id: c.id }, `corp:${c.id}`, kids, { cls: 'as-mi as-mi-2l', disabled, describedby: help ? 'cp-help' : null, popup });
    entryOf.set(b, c);
    corpKids.push(b);
    if (c === lastOff) corpKids.push(el(doc, 'p', { class: 'as-mhelp', id: 'cp-help' }, [S22.help]));
    if (c.state === 'gone') corpKids.push(action({ kind: 'clear', corp: c.id }, S22.clear));
  }
  if (corps.length > 0 && o.declined === true) corpKids.push(action({ kind: 'allow' }, S22.allow));

  const saved = o.saved.map((s) => item({ kind: 'saved', id: s.id }, `saved:${s.id}`, [s.name, s.lost > 0 ? el(doc, 'small', {}, [S20.removed(s.lost)]) : null]));
  const more = item({ kind: 'choose' }, null, [S20.choose]);
  const menu = el(doc, 'div', { class: 'as-menu', role: 'menu', 'aria-label': S20.menu, id: 'sc-menu' }, [
    head(S20.menu), all, ...section(S20.groups, groups), ...section(S20.characters, chars), ...section(S22.corporations, corpKids), ...section(S20.saved, saved), sep(), more,
  ]);

  // Under the button; as wide as the pane when the pane is narrow. Without layout (a test DOM) there is no rectangle and no style.
  const pane = rectOf(o.host), at = rectOf(o.anchor);
  if (pane && at) {
    const top = Math.round(at.bottom - pane.top + GAP_PX);
    menu.setAttribute('style', pane.width < NARROW_PX ? `top:${top}px;left:${EDGE_PX}px;right:${EDGE_PX}px` : `top:${top}px;left:${Math.round(at.left - pane.left)}px`);
  }

  const move = (i: number): void => { items.forEach((b, j) => b.setAttribute('tabindex', j === i ? '0' : '-1')); items[i].focus(); };
  function next(key: string, i: number): number | null {
    const n = items.length;
    switch (key) {
      case 'ArrowDown': return (i + 1) % n;
      case 'ArrowUp': return (i + n - 1) % n;
      case 'Home': return 0;
      case 'End': return n - 1;
      default: return null;
    }
  }
  /**
   * The submenu `Read with` of an entry: the enabled characters of the corporation, the reader checked, opened with Right or the chevron, closed with Left or Esc
   * (the focus goes back to the entry). Under the entry's row; without layout (a test DOM) there is no style.
   */
  function openSub(entry: any, c: CorpMenuEntry): void {
    if (sub) { const same = sub.entry === entry; closeSub(false); if (same) return; }
    const list: any[] = [];
    const rows = c.enabled.map((m) => el(doc, 'button', {
      type: 'button', class: 'as-mi', role: 'menuitemradio', 'aria-checked': String(m.reader), tabindex: '-1',
      onclick: () => choose({ kind: 'reader', corp: c.id, id: m.id }),
    }, [m.name]));
    list.push(...rows);
    const root = el(doc, 'div', { class: 'as-menu', role: 'menu', 'aria-label': S22.readWith, id: 'cp-read' }, [head(S22.readWith), ...rows]);
    const pane2 = rectOf(o.host), at2 = rectOf(entry);
    if (pane2 && at2) root.setAttribute('style', `top:${Math.round(at2.top - pane2.top)}px;left:${Math.round(at2.right - pane2.left + GAP_PX)}px`);
    const go = (i: number): void => { list.forEach((b, j) => b.setAttribute('tabindex', j === i ? '0' : '-1')); list[i].focus(); };
    list.forEach((b, i) => b.addEventListener('keydown', (e: any) => {
      const n = list.length;
      if (e.key === 'Escape' || e.key === 'ArrowLeft') { e.preventDefault?.(); e.stopPropagation?.(); closeSub(true); return; }
      if (e.key === 'Tab') { api.close(); return; }
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault?.(); b.click?.(); return; }
      const to = e.key === 'ArrowDown' ? (i + 1) % n : e.key === 'ArrowUp' ? (i + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
      if (to === null) return;
      e.preventDefault?.();
      go(to);
    }));
    items.forEach((b) => b.setAttribute('tabindex', '-1'));
    entry.setAttribute('aria-expanded', 'true');
    entry.setAttribute('aria-controls', 'cp-read');
    o.host.insertBefore(root, o.before ?? null);
    sub = { root, entry, items: list, close: () => closeSub(false) };
    go(Math.max(0, c.enabled.findIndex((m) => m.reader)));
  }
  function closeSub(focusEntry: boolean): void {
    const x = sub;
    if (!x) return;
    sub = null;
    x.root.remove();
    x.entry.setAttribute('aria-expanded', 'false');
    x.entry.removeAttribute('aria-controls');
    if (focusEntry) { items.forEach((b) => b.setAttribute('tabindex', b === x.entry ? '0' : '-1')); x.entry.focus?.(); }
  }
  // On each item (where the focus is), not on the menu: a menu listener would see each key once more on its way up.
  function onKey(e: any, i: number): void {
    if (e.key === 'Escape') { e.preventDefault?.(); e.stopPropagation?.(); api.close(); return; }
    if (e.key === 'Tab') { api.close(); return; } // the focus is back on the scope button: Tab goes on from there
    if (e.key === 'ArrowRight' && entryOf.has(items[i]) && items[i].getAttribute('aria-haspopup') === 'menu') { e.preventDefault?.(); openSub(items[i], entryOf.get(items[i])!); return; }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault?.(); if (!disabledAt(i)) choose(picks[i]!); return; }
    const to = next(e.key, i);
    if (to === null) return;
    e.preventDefault?.();
    move(to);
  }
  items.forEach((it, i) => it.addEventListener('keydown', (e: any) => onKey(e, i)));

  o.host.insertBefore(menu, o.before ?? null);
  o.anchor.setAttribute('aria-expanded', 'true');
  o.anchor.setAttribute('aria-controls', 'sc-menu');
  move(start);

  function remove(): void {
    api.isOpen = false;
    closeSub(false);
    menu.remove();
    o.anchor.setAttribute('aria-expanded', 'false');
    o.anchor.removeAttribute('aria-controls');
    o.anchor.focus?.();
  }
  api = { root: menu, isOpen: true, close() { if (!api.isOpen) return; remove(); o.onClose?.(); } };
  return api;
}

// ---- the chooser ------------------------------------------------------------------------------------------------------------------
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
  return out;
};

export interface ChooseOpts {
  host: any;
  before?: any;
  /** Where the focus goes on close (default: what had it when the dialog opened). */
  returnFocus?: any;
  /** The characters the host lists, in its order. */
  characters: readonly { id: number; name: string }[];
  /** The ticked ones (the scope's members); null ticks every character (the scope is All). */
  ticked: ReadonlySet<number> | null;
  /** The saved scope the tab shows (its name heads the body, Delete scope is offered), or null. */
  saved: { id: number; name: string } | null;
  /** True when another saved scope has this name (the replace question follows). */
  taken(name: string): boolean;
  onShow(ids: number[]): void;
  /** Save as…: the name and the ticked ids (the replace question, if any, was answered Replace). */
  onSave(name: string, ids: number[]): void;
  onDelete?(): void;
  /** Called after the dialog left the DOM (every way out ends here). */
  onClose?(): void;
}

export function openChooseCharacters<D extends DocLike>(doc: D, o: ChooseOpts): Dialog {
  const d = doc as any;
  const opener = o.returnFocus ?? d.activeElement ?? null;
  let question: Dialog | null = null;
  let naming = false;

  const boxes = o.characters.map((c) => {
    const on = o.ticked === null || o.ticked.has(c.id);
    const box = el(doc, 'input', { type: 'checkbox', checked: on, onchange: () => { if (ticked().length > 0) setPickError(false); } });
    box.checked = on;
    return box;
  });
  const ticked = (): number[] => o.characters.filter((_, i) => boxes[i].checked === true).map((c) => c.id);
  const setAll = (on: boolean): void => { boxes.forEach((b) => { b.checked = on; if (on) b.setAttribute('checked', ''); else b.removeAttribute('checked'); }); if (on) setPickError(false); };
  const list = el(doc, 'div', { class: 'as-clist', role: 'group', 'aria-label': S21.title }, o.characters.map((c, i) => el(doc, 'label', { class: 'as-check' }, [boxes[i], c.name])));
  const tools = el(doc, 'div', { class: 'as-inl' }, [
    el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => setAll(true) }, [S21.selectAll]),
    el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => setAll(false) }, [S21.selectNone]),
  ]);
  const body = el(doc, 'div', { class: 'as-dlg-b' }, [o.saved ? el(doc, 'p', { class: 'as-help' }, [o.saved.name]) : null, tools, list]);

  const input = el(doc, 'input', { class: 'as-input' });
  const field = el(doc, 'label', { class: 'as-field' }, [el(doc, 'span', { class: 'as-lab' }, [S21.name]), input]);
  let pickErr: any = null, nameErr: any = null;

  const btn = (text: string, cls: string, f: () => void): any => el(doc, 'button', { type: 'button', class: cls, onclick: f }, [text]);
  const chooseFoot = [
    o.saved ? btn(S21.deleteScope, 'as-btn danger as-push', () => askDelete()) : null,
    btn(S21.saveAs, o.saved ? 'as-btn' : 'as-btn as-push', () => setNaming(true)),
    btn(S21.cancel, 'as-btn', () => api.close()),
    btn(S21.show, 'as-btn primary', () => show()),
  ].filter(Boolean);
  const nameFoot = [btn(S21.cancel, 'as-btn', () => setNaming(false)), btn(S21.save, 'as-btn primary', () => save())];
  const foot = el(doc, 'div', { class: 'as-dlg-f' }, chooseFoot);
  const closeBtn = el(doc, 'button', { type: 'button', class: 'as-ib', 'aria-label': S21.close, onclick: () => api.close() }, [icon(doc, 'close')]);
  const dlg = el(doc, 'div', { class: 'as-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ch-t' }, [
    el(doc, 'div', { class: 'as-dlg-h' }, [el(doc, 'h2', { id: 'ch-t' }, [S21.title]), closeBtn]), body, foot,
  ]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);

  function setPickError(on: boolean): void {
    if (on && !pickErr) {
      pickErr = el(doc, 'p', { class: 'as-err', id: 'ch-e' }, [S21.errPick]);
      body.insertBefore(pickErr, list.nextSibling ?? null);
      list.setAttribute('aria-describedby', 'ch-e');
    } else if (!on && pickErr) {
      body.removeChild(pickErr); pickErr = null;
      list.removeAttribute('aria-describedby');
    }
  }
  function setNameError(on: boolean): void {
    if (on && !nameErr) {
      nameErr = el(doc, 'p', { class: 'as-err', id: 'ch-ne' }, [S21.errName]);
      body.insertBefore(nameErr, field.nextSibling ?? null);
      input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', 'ch-ne');
    } else if (!on && nameErr) {
      body.removeChild(nameErr); nameErr = null;
      input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby');
    }
  }
  function setNaming(on: boolean): void {
    if (on === naming) return;
    naming = on;
    while (foot.firstChild) foot.removeChild(foot.firstChild);
    for (const b of on ? nameFoot : chooseFoot) foot.appendChild(b);
    if (on) { body.appendChild(field); input.focus(); }
    else { setNameError(false); body.removeChild(field); boxes[0]?.focus?.(); }
  }
  /** Leaves the DOM, gives the focus back, then runs `f` and onClose. */
  function finish(f: () => void): void {
    if (!api.isOpen) return;
    api.isOpen = false;
    scrim.remove();
    opener?.focus?.();
    f();
    o.onClose?.();
  }
  function show(): void {
    const ids = ticked();
    setPickError(ids.length === 0);
    if (ids.length === 0) { boxes[0]?.focus?.(); return; }
    finish(() => o.onShow(ids));
  }
  function save(): void {
    if (question?.isOpen) return;
    const ids = ticked();
    setPickError(ids.length === 0);
    if (ids.length === 0) { boxes[0]?.focus?.(); return; }
    const name = String(input.value).trim().slice(0, MAX_SCOPE_NAME);
    setNameError(name === '');
    if (name === '') { input.focus(); return; }
    if (o.taken(name)) {
      question = openConfirm(doc, { host: o.host, before: o.before, text: S21.exists(name), ok: S21.replace, returnFocus: input, onOk: () => finish(() => o.onSave(name, ids)) });
      return;
    }
    finish(() => o.onSave(name, ids));
  }
  function askDelete(): void {
    if (question?.isOpen || !o.saved) return;
    question = openConfirm(doc, { host: o.host, before: o.before, text: S21.confirmDelete(o.saved.name), ok: S21.delete, onOk: () => finish(() => o.onDelete?.()) });
  }

  input.addEventListener('keydown', (e: any) => { if (e.key === 'Enter') { e.preventDefault?.(); save(); } });
  input.addEventListener('input', () => { if (nameErr && String(input.value).trim() !== '') setNameError(false); });
  // Esc closes (an open question first), Tab keeps the focus inside the dialog.
  scrim.addEventListener('keydown', (e: any) => {
    if (e.key === 'Escape') { e.preventDefault?.(); e.stopPropagation?.(); api.close(); return; }
    if (e.key !== 'Tab') return;
    const all = focusables(dlg);
    if (all.length === 0) return;
    const at = all.indexOf(d.activeElement);
    e.preventDefault?.();
    all[e.shiftKey ? (at <= 0 ? all.length - 1 : at - 1) : (at < 0 || at === all.length - 1 ? 0 : at + 1)].focus();
  });

  const api: Dialog = {
    root: scrim, isOpen: true,
    close() {
      if (!api.isOpen) return;
      if (question?.isOpen) { question.close(); return; } // Esc answers the question first
      finish(() => undefined);
    },
  };
  o.host.insertBefore(scrim, o.before ?? null);
  boxes[0]?.focus?.();
  return api;
}
