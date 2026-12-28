// The Stations dialog of the outbid marks, ported from design/board-m4-orders-2026-11-14.html, the dialog frames (with the structure rows and the ask);
// test/design-m4-orders.test.ts compares them.
//
//   .as-scrim > .as-dlg[data-w=wide][role=dialog aria-modal aria-labelledby]
//     .as-dlg-h   h2 "Stations", Close (.as-ib)
//     .as-dlg-b   p.as-help; one `div.as-banner[data-tone=warn][role=alert]` per structure no character can read yet (the structure ask: lock icon, p with the bold `structure markets`,
//                 span.as-btns with `Turn on for <name>…` per character that has orders there, the first primary, and `Not now`); the list `div.as-field[role=group aria-label="Your stations"]` (span.as-lab[aria-hidden] "Your stations · n", .as-colist[role=list] >
//                 .as-colrow[role=listitem] > span.as-stn (name[title], .as-dim "system · region", .as-st[data-tone] state) + Remove) or, with none,
//                 p.as-help[role=status]; the field "Add station" (label[for=ad-s], input#ad-s, and while typing ul.as-sugg#ad-l > li.as-opt#ad-oN);
//                 the group "Where your orders are" (the places of open orders not added yet, each with Add)
//     .as-dlg-f   Done (.as-btn.primary)
//
// Keys: Down and Up move the active suggestion (the focus stays in the input, aria-activedescendant names it), Enter adds it, Esc closes the suggestions first and then the
// dialog, Tab stays inside the dialog. The focus starts on the search field and returns to the opener on close; after an add or a remove it is on the search field.
// The dialog holds no data: the page answers `suggest`, and `onAdd` / `onRemove` answer the model to draw again.
import { el, icon, clear, type DocLike } from './dom.js';
import { S52 } from '../strings.js';

export interface StationState { tone: 'ok' | 'own' | 'warn'; icon: string; text: string }
export interface StationLine { id: number; name: string; sub: string; state: StationState }
export interface WhereLine { id: number; name: string; sub: string }
export interface StationOption { id: number; name: string; sub: string }
/** A structure no character can read yet, and the characters that have orders there. */
export interface StructureAsk { id: number; name: string; characters: readonly { id: number; name: string }[] }
export interface StationsModel { watched: readonly StationLine[]; where: readonly WhereLine[]; asks?: readonly StructureAsk[] }
export interface StationsOpts {
  /** The `.as` root: the scrim becomes its child. */
  host: any;
  /** Put the scrim before this child (the live region, so it stays last). */
  before?: any;
  model: StationsModel;
  /** Stations whose name matches the text, hubs and watched stations left out. */
  suggest(query: string): readonly StationOption[];
  onAdd(id: number): Promise<StationsModel>;
  onRemove(id: number): Promise<StationsModel>;
  /** `Turn on for <name>…`: the page asks the host (permissions.request when declined, then characters.open for that character). */
  onTurnOn?(structureId: number, characterId: number): void;
  /** Called after the dialog left the DOM. */
  onClose?(): void;
}
/** `update` draws a model the page read again (a station-book run ended); the asks `Not now` dismissed stay dismissed. */
export interface StationsDialog { root: any; input: any; isOpen: boolean; close(): void; update(m: StationsModel): void }

const MAX_SUGGESTIONS = 8;
const D = S52.dialog;

export function openStations<D2 extends DocLike>(doc: D2, o: StationsOpts): StationsDialog {
  const d = doc as any;
  const opener = d.activeElement ?? null;
  let model = o.model;
  let options: readonly StationOption[] = [], active = 0, listEl: any = null, busy = false, body: any;

  const input = el(doc, 'input', { class: 'as-input', id: 'ad-s', placeholder: D.placeholder, autocomplete: 'off' });
  const field = el(doc, 'div', { class: 'as-field' }, [el(doc, 'label', { class: 'as-lab', for: 'ad-s' }, [D.add]), input]);
  const listBox = el(doc, 'div', {});
  const whereBox = el(doc, 'div', {});
  const dismissed = new Set<number>();
  let banners: any[] = [];

  function closeList(): void {
    if (listEl) { field.removeChild(listEl); listEl = null; }
    options = [];
    for (const a of ['role', 'aria-expanded', 'aria-controls', 'aria-autocomplete', 'aria-activedescendant']) input.removeAttribute(a);
  }
  function paintList(): void {
    const items = options.map((s, i) => el(doc, 'li', {
      class: 'as-opt', role: 'option', id: `ad-o${i + 1}`, 'aria-selected': i === active ? 'true' : 'false',
      onmousedown: (e: any) => e.preventDefault?.(), onclick: () => { void add(s.id); },
    }, [s.name, el(doc, 'span', { class: 'as-dim' }, [s.sub])]));
    const next = el(doc, 'ul', { class: 'as-sugg', role: 'listbox', id: 'ad-l', 'aria-label': D.add }, items);
    if (listEl) field.removeChild(listEl);
    listEl = next;
    field.appendChild(next);
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'ad-l');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-activedescendant', `ad-o${active + 1}`);
  }
  function openList(): void {
    const q = input.value.trim();
    options = q === '' ? [] : o.suggest(q).slice(0, MAX_SUGGESTIONS);
    if (options.length === 0) { closeList(); return; }
    active = 0;
    paintList();
  }
  async function change(run: () => Promise<StationsModel>): Promise<void> {
    if (busy) return;
    busy = true;
    try { model = await run(); } catch { /* the page keeps the model it had */ } finally { busy = false; }
    input.value = '';
    closeList();
    paintBody();
    input.focus();
  }
  const add = (id: number): Promise<void> => change(() => o.onAdd(id));

  const row = (name: string, sub: string, extra: any[], button: any): any => el(doc, 'div', { class: 'as-colrow', role: 'listitem' }, [
    el(doc, 'span', { class: 'as-stn' }, [el(doc, 'span', { title: name }, [name]), el(doc, 'span', { class: 'as-dim' }, [sub]), ...extra]), button,
  ]);
  const who = (names: readonly string[]): string => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
  function paintAsks(): void {
    for (const b of banners) body.removeChild(b);
    banners = (model.asks ?? []).filter((a) => !dismissed.has(a.id)).map((a) => el(doc, 'div', { class: 'as-banner', 'data-tone': 'warn', role: 'alert' }, [
      icon(doc, 'lock'),
      el(doc, 'p', {}, [a.name, D.askLead, el(doc, 'b', {}, [D.askBold]), D.askTail(who(a.characters.map((c) => c.name)), a.characters.length)]),
      el(doc, 'span', { class: 'as-btns' }, [
        ...a.characters.map((c, i) => el(doc, 'button', { type: 'button', class: i === 0 ? 'as-btn sm primary' : 'as-btn sm', onclick: () => o.onTurnOn?.(a.id, c.id) }, [D.turnOnFor(c.name)])),
        el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => { dismissed.add(a.id); paintAsks(); input.focus(); } }, [D.notNow]),
      ]),
    ]));
    for (const b of banners) body.insertBefore(b, listBox);
  }
  function paintBody(): void {
    paintAsks();
    clear(listBox); clear(whereBox);
    if (model.watched.length === 0) listBox.appendChild(el(doc, 'p', { class: 'as-help', role: 'status' }, [D.empty]));
    else {
      const rows = model.watched.map((w) => row(w.name, w.sub, [el(doc, 'span', { class: 'as-st', 'data-tone': w.state.tone }, [icon(doc, w.state.icon), el(doc, 'span', {}, [w.state.text])])],
        el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => { void change(() => o.onRemove(w.id)); } }, [D.remove])));
      listBox.appendChild(el(doc, 'div', { class: 'as-field', role: 'group', 'aria-label': D.yours }, [
        el(doc, 'span', { class: 'as-lab', 'aria-hidden': 'true' }, [D.yoursCount(model.watched.length)]), el(doc, 'div', { class: 'as-colist', role: 'list' }, rows),
      ]));
    }
    if (model.where.length > 0) {
      const rows = model.where.map((w) => row(w.name, w.sub, [], el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => { void add(w.id); } }, [D.addButton])));
      whereBox.appendChild(el(doc, 'div', { class: 'as-field', role: 'group', 'aria-label': D.where }, [
        el(doc, 'span', { class: 'as-lab', 'aria-hidden': 'true' }, [D.where]), el(doc, 'div', { class: 'as-colist', role: 'list' }, rows),
      ]));
    }
  }

  input.addEventListener('input', () => openList());
  input.addEventListener('keydown', (e: any) => {
    const listOpen = listEl !== null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault?.();
      if (!listOpen) { openList(); return; }
      active = (active + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length;
      paintList();
    } else if (e.key === 'Enter') {
      e.preventDefault?.();
      if (listOpen) { const s = options[active]; if (s) void add(s.id); }
    } else if (e.key === 'Escape') {
      e.preventDefault?.(); e.stopPropagation?.();
      if (listOpen) closeList(); else api.close();
    }
  });

  const closeBtn = el(doc, 'button', { type: 'button', class: 'as-ib', 'aria-label': D.close, onclick: () => api.close() }, [icon(doc, 'close')]);
  const head = el(doc, 'div', { class: 'as-dlg-h' }, [el(doc, 'h2', { id: 'as-dt-stations' }, [D.title]), closeBtn]);
  body = el(doc, 'div', { class: 'as-dlg-b' }, [el(doc, 'p', { class: 'as-help' }, [D.help]), listBox, field, whereBox]);
  const done = el(doc, 'button', { type: 'button', class: 'as-btn primary', onclick: () => api.close() }, [D.done]);
  const dlg = el(doc, 'div', { class: 'as-dlg', 'data-w': 'wide', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'as-dt-stations' }, [head, body, el(doc, 'div', { class: 'as-dlg-f' }, [done])]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);

  const focusables = (): any[] => {
    const out: any[] = [];
    const walk = (n: any): void => { for (const c of n.childNodes) { if (c.nodeType !== 1) continue; const t = String(c.tagName).toLowerCase(); if ((t === 'button' || t === 'input') && !c.hasAttribute('disabled')) out.push(c); walk(c); } };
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

  paintBody();
  o.host.insertBefore(scrim, o.before ?? null);
  input.focus();

  const api: StationsDialog = {
    root: scrim, input, isOpen: true,
    update(m) { if (!api.isOpen || busy) return; model = m; paintBody(); },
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
