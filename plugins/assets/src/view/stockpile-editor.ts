// The stockpile editor and the add-item dialog, ported from design/board-business-2026-11-03.html: frame 5.3 and the frames `Edit stockpile`,
// `Places picker`, `Empty Places`, `Editor errors` and `Name taken`. The add-item dialog has no frame (it was added for the entry points; the dialog reuses the editor's
// fields and the picker's listbox; its texts are copy proposals, see S34_ED).
//
//   Editor    .as-scrim > .as-dlg[data-w=wide role=dialog aria-modal aria-labelledby] > .as-dlg-h (h2, Close .as-ib) ; .as-dlg-b ; .as-dlg-f (Cancel, Save primary)
//     Name        label.as-field > span.as-lab, input.as-input [aria-invalid aria-describedby] [span.as-err]
//     Places      div.as-field[role=group aria-label=Places] > span.as-lab[aria-hidden], .as-tokens (span.as-chip: name <small>kind</small> + remove .as-ib ; input[role=combobox]),
//                 the listbox .as-menu[role=listbox] > button.as-mi[role=option] (name, small kind word) while results show, span.as-help `Leave empty to count every place.`
//     Characters  div.as-field[role=group aria-label=Characters] > .as-checks-b (Select all, Select none), .as-checks > label.as-check > input[checkbox]
//     Multiplier, Near target from (%)  .as-row2 > label.as-field ; Also count  fieldset.as-field.as-fs > legend.as-lab + three label.as-check
//   The editor holds no rule beyond the five texts of the board: the name and the numbers are checked here, the name's clash with another stockpile too (`takenNames`).
//   Ticking every character gives `members: null` (no refs: a new character counts too); no tick is refused with S21.errPick (an empty list would read as no characters).
//   Keys: Enter in a text field saves (in the Places field it picks the highlighted result); Up and Down move through the results; Esc closes the results first, then the dialog.
import { picFor } from './icons.js';
import { dismissOnLeave, el, icon, type DocLike } from './dom.js';
import { trap, type Dialog } from './savedfilters.js';
import { parseTarget } from './stockpiles.js';
import { MAX_HITS, type PlaceHit, type TypeHit } from '../logic/placesearch.js';
import type { PlaceRef } from '../logic/stockpile.js';
import { S21, S34, S34_ED } from '../strings.js';

/** Longest name kept (one line of the list). */
export const MAX_STOCKPILE_NAME = 100;
let seq = 0;

export interface EditorPlace extends PlaceRef { name: string }
export interface EditorValue {
  name: string;
  places: PlaceRef[];
  /** The ticked characters, or null when every listed character is ticked. */
  members: number[] | null;
  multiplier: number;
  nearPct: number;
  countJobs: boolean;
  countSell: boolean;
  countBuy: boolean;
}
export interface EditorOpts {
  host: any;
  before?: any;
  /** The title is `New stockpile` (default: when `initial` is null). A copy of a stockpile's values may start a new one. */
  isNew?: boolean;
  /** The stockpile being edited, or null for a new one. */
  initial: (Omit<EditorValue, 'places' | 'members'> & { places: EditorPlace[]; members: readonly number[] | null }) | null;
  characters: ReadonlyArray<{ id: number; name: string }>;
  /** The names of the other stockpiles (not the one being edited). */
  takenNames(): readonly string[];
  searchPlaces(text: string): PlaceHit[];
  /** The value passed every check. Resolves when the write is done (the dialog closes); a rejection keeps it open with `saveFailed`. */
  onSave(v: EditorValue): Promise<void>;
  /** After the dialog left the DOM (Save, Cancel, Close and Esc). */
  onClose?(): void;
  returnFocus?: any;
}

const num = (s: string): number => (s.trim() === '' ? NaN : Number(s.trim().replace(',', '.')));

/**
 * A listbox under an input (board "Places picker": the options are buttons the focus moves to; the first is aria-selected while the text is typed). The input keeps the
 * focus while typing; Down moves it to the first enabled option, Up and Down move among them (Up on the first goes back to the input), Enter or a click picks, Esc closes the
 * list and gives the focus back to the input.
 */
interface Combo {
  show(items: ReadonlyArray<{ label: string; small: string; disabled?: boolean; typeId?: number; variant?: import('../logic/pictures.js').PicVariant }>, q: string): void;
  hide(): void;
  readonly isOpen: boolean;
  /** The input's key; true when the combo used it. */
  key(e: any): boolean;
}
function combo<D extends DocLike>(doc: D, input: any, listLabel: (q: string) => string, onPick: (i: number) => void): { combo: Combo; list: any } {
  const id = `as-lb-${++seq}`;
  let open = false, active = 0, opts: any[] = [], disabled: boolean[] = [];
  const list = el(doc, 'div', { class: 'as-menu', id, role: 'listbox', style: 'position:static;margin-top:4px;max-width:none' });
  // a combobox from construction (board "Places picker" and the closed frames): the list is named by aria-controls whether it shows or not
  input.setAttribute('role', 'combobox'); input.setAttribute('aria-expanded', 'false'); input.setAttribute('aria-controls', id); input.setAttribute('aria-autocomplete', 'list');
  // aria-activedescendant names the option Enter would pick; it is there while the list shows
  const paint = (): void => {
    opts.forEach((o, i) => { if (i === active) o.setAttribute('aria-selected', 'true'); else o.removeAttribute('aria-selected'); });
    if (opts[active]) input.setAttribute('aria-activedescendant', `${id}-${active}`); else input.removeAttribute('aria-activedescendant');
  };
  const step = (from: number, dir: 1 | -1): number | null => {
    for (let j = from + dir; j >= 0 && j < opts.length; j += dir) if (!disabled[j]) return j;
    return null;
  };
  const api: Combo = {
    get isOpen() { return open; },
    show(items, q) {
      while (list.firstChild) list.removeChild(list.firstChild);
      opts = []; disabled = items.map((i) => i.disabled === true); active = Math.max(0, disabled.findIndex((x) => !x));
      if (items.length === 0) { api.hide(); return; }
      items.forEach((it, i) => {
        const o = el(doc, 'button', {
          type: 'button', class: 'as-mi', id: `${id}-${i}`, role: 'option', tabindex: '-1', 'aria-disabled': it.disabled === true ? 'true' : null,
          onclick: () => { if (!disabled[i]) onPick(i); },
        }, [el(doc, 'span', {}, [picFor(doc, it.typeId, it.variant), it.label]), el(doc, 'small', {}, [it.small])]);
        o.addEventListener('keydown', (e: any) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault?.(); e.stopPropagation?.();
            const to = step(i, e.key === 'ArrowDown' ? 1 : -1);
            if (to !== null) { active = to; paint(); opts[to].focus(); } else if (e.key === 'ArrowUp') { active = Math.max(0, disabled.findIndex((x) => !x)); paint(); input.focus(); }
          } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault?.(); e.stopPropagation?.(); if (!disabled[i]) onPick(i); }
          else if (e.key === 'Escape') { e.preventDefault?.(); e.stopPropagation?.(); api.hide(); input.focus(); }
          else if (e.key === 'Tab') { input.focus(); api.hide(); } // the focus goes back to the field first: the next control is found from there, not from a removed option
        });
        opts.push(o); list.appendChild(o);
      });
      list.setAttribute('aria-label', listLabel(q));
      input.setAttribute('aria-expanded', 'true');
      open = true; paint();
      if (!list.parentNode) input.parentNode.parentNode.insertBefore(list, input.parentNode.nextSibling ?? null);
    },
    hide() {
      if (!open) return;
      open = false; opts = [];
      list.remove();
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    },
    key(e) {
      if (!open) return false;
      if (e.key === 'ArrowDown') { e.preventDefault?.(); if (opts[active] && !disabled[active]) opts[active].focus(); return true; }
      if (e.key === 'Enter') { e.preventDefault?.(); if (!disabled[active]) onPick(active); return true; }
      if (e.key === 'Escape') { e.preventDefault?.(); e.stopPropagation?.(); api.hide(); return true; }
      if (e.key === 'Tab') { api.hide(); return false; }
      return false;
    },
  };
  return { combo: api, list };
}

export function openStockpileEditor<D extends DocLike>(doc: D, o: EditorOpts): Dialog {
  const d = doc as any;
  const opener = o.returnFocus ?? d.activeElement ?? null;
  const n = ++seq;
  const ini = o.initial;
  const E = S34_ED;

  // ---- Name
  const nameIn = el(doc, 'input', { class: 'as-input bd-fw' });
  nameIn.value = ini?.name ?? '';
  const nameField = el(doc, 'label', { class: 'as-field' }, [el(doc, 'span', { class: 'as-lab' }, [E.name]), nameIn]);

  // ---- Places
  const places: EditorPlace[] = [...(ini?.places ?? [])];
  const chips = el(doc, 'div', { class: 'as-tokens' });
  const placeIn = el(doc, 'input', { type: 'text', 'aria-label': E.placeInput, autocomplete: 'off' });
  let hits: PlaceHit[] = [];
  const help = el(doc, 'span', { class: 'as-help' }, [E.placesHelp]);
  const placesField = el(doc, 'div', { class: 'as-field', role: 'group', 'aria-label': E.places }, [el(doc, 'span', { class: 'as-lab', 'aria-hidden': 'true' }, [E.places]), chips]);
  const has = (h: PlaceRef): boolean => places.some((p) => p.kind === h.kind && p.id === h.id);
  const picker = combo(doc, placeIn, E.placesMatching, (i) => {
    const h = hits[i];
    if (!h || has(h)) return;
    places.push({ kind: h.kind, id: h.id, name: h.name });
    placeIn.value = ''; hits = []; picker.combo.hide();
    paintChips();
    placeIn.focus();
  });
  function paintChips(): void {
    while (chips.firstChild) chips.removeChild(chips.firstChild);
    for (const p of places) {
      const x = el(doc, 'button', {
        type: 'button', class: 'as-ib', 'aria-label': E.removePlace(p.name),
        onclick: () => { const i = places.indexOf(p); if (i >= 0) places.splice(i, 1); paintChips(); placeIn.focus(); },
      }, [icon(doc, 'close')]);
      chips.appendChild(el(doc, 'span', { class: 'as-chip' }, [`${p.name} `, el(doc, 'small', {}, [E.kind[p.kind]]), x]));
    }
    chips.appendChild(placeIn);
    if (places.length === 0) { if (!help.parentNode) placesField.appendChild(help); } else if (help.parentNode) placesField.removeChild(help);
  }
  placeIn.addEventListener('input', () => {
    const q = String(placeIn.value);
    hits = o.searchPlaces(q).slice(0, MAX_HITS);
    picker.combo.show(hits.map((h) => ({ label: h.name, small: has(h) ? E.alreadyAdded(E.kind[h.kind]) : E.kind[h.kind], disabled: has(h) })), q.trim());
  });
  placeIn.addEventListener('keydown', (e: any) => {
    if (picker.combo.key(e)) { e.stopPropagation?.(); return; }
    if (e.key === 'Enter') { e.preventDefault?.(); save(); }
  });
  paintChips();

  // ---- Characters
  const listedIds = o.characters.map((c) => c.id);
  const ticked0 = ini === null || ini.members === null ? null : new Set(ini.members);
  const boxes = o.characters.map((c) => {
    const box = el(doc, 'input', { type: 'checkbox' });
    box.checked = ticked0 === null || ticked0.has(c.id);
    if (box.checked) box.setAttribute('checked', '');
    box.addEventListener('change', () => { if (tickedIds().length > 0) setCharErr(false); });
    return box;
  });
  const tickedIds = (): number[] => listedIds.filter((_, i) => boxes[i].checked === true);
  const setAll = (on: boolean): void => { boxes.forEach((b) => { b.checked = on; if (on) b.setAttribute('checked', ''); else b.removeAttribute('checked'); }); if (on) setCharErr(false); };
  const charsField = el(doc, 'div', { class: 'as-field', role: 'group', 'aria-label': E.characters }, [
    el(doc, 'span', { class: 'as-lab', 'aria-hidden': 'true' }, [E.characters]),
    el(doc, 'div', { class: 'as-checks-b' }, [
      el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => setAll(true) }, [E.selectAll]),
      el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => setAll(false) }, [E.selectNone]),
    ]),
    el(doc, 'div', { class: 'as-checks' }, o.characters.map((c, i) => el(doc, 'label', { class: 'as-check' }, [boxes[i], c.name]))),
  ]);

  // ---- Multiplier, near target, also count
  const multIn = el(doc, 'input', { class: 'as-input', inputmode: 'decimal' });
  multIn.value = String(ini?.multiplier ?? 1);
  const nearIn = el(doc, 'input', { class: 'as-input', inputmode: 'numeric' });
  nearIn.value = String(ini?.nearPct ?? 80);
  const multField = el(doc, 'label', { class: 'as-field' }, [el(doc, 'span', { class: 'as-lab' }, [E.multiplier]), multIn]);
  const nearField = el(doc, 'label', { class: 'as-field' }, [el(doc, 'span', { class: 'as-lab' }, [E.near]), nearIn]);
  const also = [
    { on: ini?.countJobs ?? true, text: S34.sum.alsoChoices.jobs }, { on: ini?.countSell ?? false, text: S34.sum.alsoChoices.sell }, { on: ini?.countBuy ?? false, text: S34.sum.alsoChoices.buy },
  ].map((a) => { const box = el(doc, 'input', { type: 'checkbox' }); box.checked = a.on; if (a.on) box.setAttribute('checked', ''); return { box, text: a.text }; });
  const alsoField = el(doc, 'fieldset', { class: 'as-field as-fs' }, [
    el(doc, 'legend', { class: 'as-lab' }, [E.also]), ...also.map((a) => el(doc, 'label', { class: 'as-check' }, [a.box, a.text])),
  ]);

  // ---- errors: a text under its field, the field marked invalid (the board's `span.as-err` inside the label)
  const errs = new Map<string, any>();
  function setErr(key: string, input: any, host: any, text: string | null): void {
    const had = errs.get(key);
    if (text === null) {
      if (had) { host.removeChild(had); errs.delete(key); input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); }
      return;
    }
    if (had) { had.childNodes[0].data = text; return; }
    const id = `as-e-${key}-${n}`;
    const e = el(doc, 'span', { class: 'as-err', id }, [text]);
    host.appendChild(e); errs.set(key, e);
    input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', id);
  }
  const setCharErr = (on: boolean): void => {
    const had = errs.get('chars');
    if (!on) { if (had) { charsField.removeChild(had); errs.delete('chars'); charsField.removeAttribute('aria-describedby'); } return; }
    if (had) return;
    const e = el(doc, 'span', { class: 'as-err', id: `as-e-chars-${n}` }, [S21.errPick]);
    charsField.appendChild(e); errs.set('chars', e); charsField.setAttribute('aria-describedby', `as-e-chars-${n}`);
  };
  nameIn.addEventListener('input', () => { if (String(nameIn.value).trim() !== '') setErr('name', nameIn, nameField, null); });
  multIn.addEventListener('input', () => { if (num(String(multIn.value)) > 0) setErr('mult', multIn, multField, null); });
  nearIn.addEventListener('input', () => setErr('near', nearIn, nearField, null));
  for (const i of [nameIn, multIn, nearIn]) i.addEventListener('keydown', (e: any) => { if (e.key === 'Enter') { e.preventDefault?.(); save(); } });

  // ---- the dialog
  const cancel = el(doc, 'button', { type: 'button', class: 'as-btn', onclick: () => api.close() }, [E.cancel]);
  const saveBtn = el(doc, 'button', { type: 'button', class: 'as-btn primary', onclick: () => save() }, [E.save]);
  const tid = `as-dt-${n}`;
  const body = el(doc, 'div', { class: 'as-dlg-b' }, [nameField, placesField, charsField, el(doc, 'div', { class: 'as-row2' }, [multField, nearField]), alsoField]);
  const dlg = el(doc, 'div', { class: 'as-dlg', 'data-w': 'wide', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid }, [
    el(doc, 'div', { class: 'as-dlg-h' }, [
      el(doc, 'h2', { id: tid }, [(o.isNew ?? ini === null) ? E.titleNew : E.titleEdit]),
      el(doc, 'button', { type: 'button', class: 'as-ib', 'aria-label': E.close, onclick: () => api.close() }, [icon(doc, 'close')]),
    ]),
    body, el(doc, 'div', { class: 'as-dlg-f' }, [cancel, saveBtn]),
  ]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);
  let busy = false;

  function save(): void {
    if (busy || !api.isOpen) return;
    const name = String(nameIn.value).trim().slice(0, MAX_STOCKPILE_NAME);
    const mult = num(String(multIn.value));
    const nearTxt = String(nearIn.value).trim();
    const near = /^\d+$/.test(nearTxt) ? Number(nearTxt) : NaN;
    const ids = tickedIds();
    const bad: any[] = [];
    const nameErr = name === '' ? E.errName : o.takenNames().includes(name) ? E.exists(name) : null;
    setErr('name', nameIn, nameField, nameErr); if (nameErr) bad.push(nameIn);
    const multErr = Number.isFinite(mult) && mult > 0 ? null : E.errMultiplier;
    setErr('mult', multIn, multField, multErr); if (multErr) bad.push(multIn);
    const nearErr = near >= 1 && near <= 100 ? null : E.errNear;
    setErr('near', nearIn, nearField, nearErr); if (nearErr) bad.push(nearIn);
    const charErr = o.characters.length > 0 && ids.length === 0;
    setCharErr(charErr); if (charErr) bad.push(boxes[0]);
    setSaveError(null);
    if (bad.length > 0) { bad[0].focus?.(); return; }
    const v: EditorValue = {
      name, places: places.map((p) => ({ kind: p.kind, id: p.id })), members: ids.length === o.characters.length ? null : ids,
      multiplier: mult, nearPct: near, countJobs: also[0]!.box.checked === true, countSell: also[1]!.box.checked === true, countBuy: also[2]!.box.checked === true,
    };
    busy = true; saveBtn.setAttribute('disabled', '');
    o.onSave(v).then(() => { busy = false; if (api.isOpen) finish(); }, () => { busy = false; saveBtn.removeAttribute('disabled'); setSaveError(E.saveFailed); });
  }
  let saveErr: any = null;
  function setSaveError(text: string | null): void {
    if (text === null) { if (saveErr) { body.removeChild(saveErr); saveErr = null; } return; }
    if (!saveErr) { saveErr = el(doc, 'p', { class: 'as-err', role: 'alert' }, [text]); body.appendChild(saveErr); }
  }
  function finish(): void { api.isOpen = false; scrim.remove(); (typeof opener === 'function' ? opener() : opener)?.focus?.(); o.onClose?.(); }
  trap(d, scrim, dlg, () => api.close());
  const api: Dialog = { root: scrim, isOpen: true, close() { if (!api.isOpen) return; finish(); } };
  o.host.insertBefore(scrim, o.before ?? null);
  nameIn.focus();
  return api;
}

// ---- add item -------------------------------------------------------------------------------------------------------------------
export interface AddItemOpts {
  host: any;
  before?: any;
  /** The stockpiles by name. Empty: the dialog says so and only closes. */
  stockpiles: ReadonlyArray<{ id: number; name: string }>;
  /** The stockpile fixed by the caller (the stockpile pane's `+ Add item`), or null to choose. */
  stockpileId: number | null;
  /** The item fixed by the caller (item details, the Items row menu), or null to search. */
  type: { id: number; name: string } | null;
  searchTypes(text: string): TypeHit[];
  /** Adding an item that is in the stockpile already sets its target. Resolves when written; a rejection keeps the dialog open with `add.failed`. */
  onAdd(stockpileId: number, typeId: number, target: number): Promise<void>;
  onClose?(): void;
  returnFocus?: any;
}

export function openAddItem<D extends DocLike>(doc: D, o: AddItemOpts): Dialog {
  const d = doc as any;
  const opener = o.returnFocus ?? d.activeElement ?? null;
  const n = ++seq;
  const A = S34_ED.add;
  let chosen: { id: number; name: string } | null = o.type;
  let hits: TypeHit[] = [];

  // Item: fixed text, or a search with a listbox
  const itemIn = el(doc, 'input', { type: 'text', class: 'as-input', 'aria-label': A.itemInput, autocomplete: 'off' });
  const itemErr = { node: null as any };
  const picker = combo(doc, itemIn, A.itemsMatching, (i) => {
    const h = hits[i];
    if (!h) return;
    chosen = { id: h.id, name: h.name };
    itemIn.value = h.name; hits = []; picker.combo.hide(); setErr(itemField, itemIn, itemErr, null);
  });
  itemIn.addEventListener('input', () => {
    chosen = null;
    const q = String(itemIn.value);
    hits = o.searchTypes(q).slice(0, MAX_HITS);
    picker.combo.show(hits.map((h) => ({ label: h.name, small: h.group ?? '', typeId: h.id, variant: h.variant })), q.trim());
  });
  itemIn.addEventListener('keydown', (e: any) => {
    if (picker.combo.key(e)) { e.stopPropagation?.(); return; }
    if (e.key === 'Enter') { e.preventDefault?.(); submit(); }
  });
  const itemField = o.type !== null
    ? el(doc, 'div', { class: 'as-field' }, [el(doc, 'span', { class: 'as-lab' }, [A.item]), el(doc, 'p', {}, [o.type.name])])
    : el(doc, 'div', { class: 'as-field', role: 'group', 'aria-label': A.item }, [el(doc, 'span', { class: 'as-lab', 'aria-hidden': 'true' }, [A.item]), el(doc, 'div', { class: 'as-tokens' }, [itemIn])]);

  // Stockpile: fixed text, or radios
  const fixed = o.stockpileId !== null ? o.stockpiles.find((s) => s.id === o.stockpileId) ?? null : null;
  const radios = o.stockpiles.map((s, i) => { const r = el(doc, 'input', { type: 'radio', name: `as-sp-${n}` }); r.checked = i === 0; if (i === 0) r.setAttribute('checked', ''); return r; });
  const pickedStockpile = (): number | null => {
    if (fixed) return fixed.id;
    const i = radios.findIndex((r) => r.checked === true);
    return i < 0 ? null : o.stockpiles[i]!.id;
  };
  radios.forEach((r, i) => r.addEventListener('change', () => { radios.forEach((x, j) => { x.checked = j === i; if (j === i) x.setAttribute('checked', ''); else x.removeAttribute('checked'); }); }));
  const spField = fixed
    ? el(doc, 'div', { class: 'as-field' }, [el(doc, 'span', { class: 'as-lab' }, [A.stockpile]), el(doc, 'p', {}, [fixed.name])])
    : el(doc, 'div', { class: 'as-field', role: 'radiogroup', 'aria-label': A.stockpile }, [
      el(doc, 'span', { class: 'as-lab', 'aria-hidden': 'true' }, [A.stockpile]),
      o.stockpiles.length === 0 ? el(doc, 'p', { class: 'as-help' }, [A.noStockpiles])
        : el(doc, 'div', { class: 'as-checks' }, o.stockpiles.map((s, i) => el(doc, 'label', { class: 'as-check' }, [radios[i], s.name]))),
    ]);

  // Target
  const targetIn = el(doc, 'input', { class: 'as-input', inputmode: 'numeric' });
  const targetErr = { node: null as any };
  const targetField = el(doc, 'label', { class: 'as-field' }, [el(doc, 'span', { class: 'as-lab' }, [A.target]), targetIn]);
  targetIn.addEventListener('input', () => { if (parseTarget(String(targetIn.value)) !== null) setErr(targetField, targetIn, targetErr, null); });
  targetIn.addEventListener('keydown', (e: any) => { if (e.key === 'Enter') { e.preventDefault?.(); submit(); } });

  function setErr(host: any, input: any, slot: { node: any }, text: string | null): void {
    if (text === null) { if (slot.node) { host.removeChild(slot.node); slot.node = null; input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); } return; }
    if (slot.node) return;
    const id = `as-e-add-${n}-${host === itemField ? 'item' : 'target'}`;
    slot.node = el(doc, 'span', { class: 'as-err', id }, [text]);
    host.appendChild(slot.node);
    input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', id);
  }

  const cancel = el(doc, 'button', { type: 'button', class: 'as-btn', onclick: () => api.close() }, [S34_ED.cancel]);
  const addBtn = el(doc, 'button', { type: 'button', class: 'as-btn primary', onclick: () => submit() }, [A.submit]);
  if (o.stockpiles.length === 0) addBtn.setAttribute('disabled', '');
  const tid = `as-dt-add-${n}`;
  const body = el(doc, 'div', { class: 'as-dlg-b' }, [itemField, spField, targetField]);
  const dlg = el(doc, 'div', { class: 'as-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid }, [
    el(doc, 'div', { class: 'as-dlg-h' }, [
      el(doc, 'h2', { id: tid }, [o.type !== null ? A.titleFor : A.title]),
      el(doc, 'button', { type: 'button', class: 'as-ib', 'aria-label': S34_ED.close, onclick: () => api.close() }, [icon(doc, 'close')]),
    ]),
    body, el(doc, 'div', { class: 'as-dlg-f' }, [cancel, addBtn]),
  ]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);
  let busy = false, failure: any = null;

  function submit(): void {
    if (busy || !api.isOpen || o.stockpiles.length === 0) return;
    const sid = pickedStockpile();
    const target = parseTarget(String(targetIn.value));
    const first: any[] = [];
    if (chosen === null) { setErr(itemField, itemIn, itemErr, A.errItem); first.push(itemIn); } else setErr(itemField, itemIn, itemErr, null);
    if (target === null) { setErr(targetField, targetIn, targetErr, S34.targetError); first.push(targetIn); } else setErr(targetField, targetIn, targetErr, null);
    if (failure) { body.removeChild(failure); failure = null; }
    if (first.length > 0 || sid === null || chosen === null || target === null) { first[0]?.focus?.(); return; }
    busy = true; addBtn.setAttribute('disabled', '');
    o.onAdd(sid, chosen.id, target).then(() => { busy = false; if (api.isOpen) finish(); }, () => {
      busy = false; addBtn.removeAttribute('disabled');
      failure = el(doc, 'p', { class: 'as-err', role: 'alert' }, [A.failed]); body.appendChild(failure);
    });
  }
  function finish(): void { api.isOpen = false; scrim.remove(); (typeof opener === 'function' ? opener() : opener)?.focus?.(); o.onClose?.(); }
  trap(d, scrim, dlg, () => api.close());
  const api: Dialog = { root: scrim, isOpen: true, close() { if (!api.isOpen) return; finish(); } };
  o.host.insertBefore(scrim, o.before ?? null);
  (o.type !== null ? (fixed ? targetIn : radios[0] ?? cancel) : itemIn).focus();
  return api;
}

// ---- the Items row menu -----------------------------------------------------------------------------------------------------------
export interface RowMenuOpts {
  /** The shell's `.as` root: the menu becomes its child, before `before` (the live region). */
  host: any;
  before?: any;
  /** Where the pointer was (relative to the root, in px), or null: under the top left of the list. */
  at: { x: number; y: number } | null;
  /** `back` is what had the focus when the menu opened (the dialog that follows returns the focus there). */
  onPick(back: any): void;
  /** After the menu left the DOM (a pick, Esc, Tab, a click outside). */
  onClose?(): void;
  returnFocus?: any;
}
/** The least distance of the menu from the edge of the page, as for the scope menu. */
const MENU_EDGE_PX = 8;
/** The menu of an Items row (right button, ContextMenu or Shift+F10): one entry, `Add to stockpile…`. No board frame: the markup is the Export menu's. */
export function openRowMenu<D extends DocLike>(doc: D, o: RowMenuOpts): Dialog {
  const d = doc as any;
  const back = o.returnFocus ?? d.activeElement ?? null;
  let open = true;
  const item = el(doc, 'button', { type: 'button', class: 'as-mi', role: 'menuitem', tabindex: '0', onclick: () => { if (!open) return; close(false); o.onPick(back); } }, [S34_ED.menuAdd]);
  const menu = el(doc, 'div', { class: 'as-menu', role: 'menu', 'aria-label': S34_ED.menuLabel, style: o.at ? `left:${Math.round(o.at.x)}px;top:${Math.round(o.at.y)}px` : 'left:48px;top:96px' }, [item]);
  const stop = dismissOnLeave(doc, menu, [], () => open, (focusOpener) => close(focusOpener));
  menu.addEventListener('keydown', (e: any) => { if (e.key === 'Escape') { e.preventDefault?.(); e.stopPropagation?.(); close(true); } });
  function close(focus: boolean): void {
    if (!open) return;
    open = false; stop(); menu.remove();
    if (focus) back?.focus?.();
    o.onClose?.();
  }
  o.host.insertBefore(menu, o.before ?? null);
  // Moved inside the page before it takes the focus: the browser scrolls the page to a focused element outside it. Without layout (a test DOM) there is no rectangle.
  const pane = o.host.getBoundingClientRect?.(), box = menu.getBoundingClientRect?.();
  if (o.at && pane && box) {
    const inside = (at: number, size: number, room: number): number => Math.round(Math.max(MENU_EDGE_PX, Math.min(at, room - size - MENU_EDGE_PX)));
    menu.setAttribute('style', `left:${inside(o.at.x, box.width, pane.width)}px;top:${inside(o.at.y, box.height, pane.height)}px`);
  }
  item.focus();
  return { root: menu, get isOpen() { return open; }, close() { close(true); } } as Dialog;
}
