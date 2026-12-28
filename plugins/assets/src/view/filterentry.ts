// The filter entry dialog, ported from design/board-filters-2026-11-03.html. Opened from a chip, `+ Filter` or `+ Any of`.
//
//   .as-scrim > .as-dlg[role=dialog aria-modal aria-labelledby=as-flt-t]
//     .as-dlg-h   h2#as-flt-t "Filter"
//     .as-dlg-b   label.as-field Column (select), label.as-field Condition (select), then the Value part by the column's type:
//                   text / number / place   label.as-field > input.as-input
//                   number, between         fieldset.as-fset > legend + .as-fpair > input (From), .as-dim `and`, input (To)
//                   owner                   fieldset.as-fset > legend + .as-ownlist > label.as-check x n
//                   yes/no                  no Value field
//                 p.as-err after the field with the error (the input gets aria-invalid and aria-describedby)
//     .as-dlg-f   an entry that exists: Remove (.danger.as-f-l), Duplicate, Turn off / Turn on, Cancel, Apply; a new entry: Cancel, Apply
//
// Apply checks the entry here (a number, a place, an owner, a pattern's syntax) and then hands it to `onApply`, which answers with an error sentence (the Worker's
// `This pattern took too long ...`) or null; the dialog closes on null and shows the sentence in the same error slot otherwise. Esc cancels, Tab stays inside, Enter in an
// input applies, the focus returns to the opener on close.
// Date columns (the business tabs, board-filters date frames): conditions before, after, in the last … days, in the last … hours. `before` and `after` take
// an `input[type=date]` (YYYY-MM-DD, read in the cell basis by parseDateValue) and show `p.as-help` `In local time` or `In UTC (EVE time)` under it; the help gives
// way to the error `Enter a date.`. The other two take a positive number in a text field.
import { el, type DocLike } from './dom.js';
import { fmtNum } from './filterbar.js';
import { S06, S08, S09, S09_BIZ } from '../strings.js';
import { compilePattern, formatDateValue, parseDateRange, type FilterCond, type FilterEntry } from '../logic/filter.js';
import { fmtInt } from '../logic/format.js';
import { MAX_TEXT } from '../worker/protocol.js';

export type FieldKind = 'text' | 'number' | 'date' | 'owner' | 'place' | 'yesno';
export interface Field { id: string; label: string; kind: FieldKind }
const field = (id: keyof typeof S06.columns, kind: FieldKind): Field => ({ id, label: S06.columns[id], kind });
/** The columns of the Items list in the board's order (the Column list of every filter entry frame). */
export const ITEM_FIELDS: readonly Field[] = [
  field('name', 'text'), field('quantity', 'number'), field('value', 'number'), field('place', 'place'), field('container', 'text'), field('owner', 'owner'),
  field('volume', 'number'), field('group', 'text'), field('category', 'text'), field('system', 'text'), field('region', 'text'), field('flag', 'text'),
  field('price', 'number'), field('single', 'yesno'), field('copy', 'yesno'), field('itemId', 'number'),
];

const OPS: Record<FieldKind, readonly { id: string; label: string }[]> = {
  text: [
    { id: 'contains', label: S09.ops.contains }, { id: 'notContains', label: S09.ops.notContains }, { id: 'is', label: S09.ops.is },
    { id: 'isNot', label: S09.ops.isNot }, { id: 'matches', label: S09.ops.matches },
  ],
  number: ['=', '≠', '>', '≥', '<', '≤'].map((o) => ({ id: o, label: o })).concat([{ id: 'between', label: S09.ops.between }]),
  date: [
    { id: 'before', label: S09_BIZ.ops.before }, { id: 'after', label: S09_BIZ.ops.after },
    { id: 'lastDays', label: S09_BIZ.ops.lastDays }, { id: 'lastHours', label: S09_BIZ.ops.lastHours },
  ],
  owner: [{ id: 'oneOf', label: S09.ops.oneOf }],
  place: [{ id: 'in', label: S09.ops.placeIn }],
  yesno: [{ id: 'yes', label: S09.ops.yes }, { id: 'no', label: S09.ops.no }],
};

/** `1,000`, `1 000`, `2.5`: a finite number, or null. */
export function parseNumber(s: string): number | null {
  const t = s.replace(/[\s,]/g, '');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export interface EntryOpts {
  /** The `.as` root: the scrim becomes its child. */
  host: any;
  /** Put the scrim before this child (the live region, so it stays last). */
  before?: any;
  /** The columns the Column list offers after `Any column`. */
  fields: readonly Field[];
  /** The owners the Owner list shows, in order. */
  owners: readonly { id: number; name: string }[];
  /** Place text -> ids (the place and its parents it stands for), or null for a text that names no place; ids -> the text the field shows. */
  resolvePlace(text: string): number[] | null;
  placeText(ids: readonly number[]): string;
  /** The cell basis and zone the date fields are read and written in (the business tabs); default: local time in the browser's zone. */
  date?: { basis: 'local' | 'utc'; timeZone: string };
  /** The dialog is for the any-of group: it says the conditions of the group are OR. */
  anyOf?: boolean;
  /** The entry that is edited; null for a new one (Cancel and Apply only). */
  entry: FilterEntry | null;
  /** The entry to apply. The answer is an error sentence to show, or null (the dialog closes). */
  onApply(entry: FilterEntry): Promise<string | null> | string | null;
  onRemove?(): void;
  onDuplicate?(): void;
  onToggle?(): void;
  /** Called after the dialog left the DOM. */
  onClose?(): void;
}
export interface EntryDialog { root: any; isOpen: boolean; close(): void }

interface St { col: string | null; op: string; text: string; lo: string; hi: string; owners: Set<number> }

export function openFilterEntry<D extends DocLike>(doc: D, o: EntryOpts): EntryDialog {
  const d = doc as any;
  const opener = d.activeElement ?? null;
  const kindOf = (col: string | null): FieldKind => (col === null ? 'text' : (o.fields.find((f) => f.id === col)?.kind ?? 'text'));
  const dateBasis = o.date ?? { basis: 'local' as const, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  const st: St = { col: null, op: 'contains', text: '', lo: '', hi: '', owners: new Set() };
  const e = o.entry;
  if (e) {
    st.col = e.col;
    const c = e.cond;
    if (c.type === 'text') { st.op = c.op; st.text = c.value; }
    else if (c.type === 'number') { st.op = c.op; if (c.op === 'between') { st.lo = fmtNum(c.lo); st.hi = fmtNum(c.hi); } else st.text = fmtNum(c.value); }
    else if (c.type === 'date') {
      st.op = c.op;
      st.text = 'value' in c ? formatDateValue(c.value, dateBasis.basis, dateBasis.timeZone).slice(0, 10) : String(c.n);
    } else if (c.type === 'owner') { st.op = 'oneOf'; c.ownerIds.forEach((i) => st.owners.add(i)); }
    else if (c.type === 'place') { st.op = 'in'; st.text = o.placeText(c.placeIds); }
    else if (c.type === 'yesno') st.op = c.op;
  }

  // ---- controls
  const select = (options: readonly { id: string; label: string }[], current: string, onchange: (v: string) => void): any => {
    const s: any = el(doc, 'select', { class: 'as-input', onchange: () => onchange(s.value) }, options.map((x) => el(doc, 'option', { value: x.id, selected: x.id === current }, [x.label])));
    s.value = current;
    return s;
  };
  const colOptions = [{ id: '', label: S08.anyColumn }, ...o.fields.map((f) => ({ id: f.id, label: f.label }))];
  const colSel = select(colOptions, st.col ?? '', (v) => { collect(); const was = kindOf(st.col); st.col = v === '' ? null : v; if (kindOf(st.col) !== was) { st.op = OPS[kindOf(st.col)][0]!.id; st.text = st.lo = st.hi = ''; st.owners.clear(); } fillOps(); paintValue(); });
  const opSel = select(OPS[kindOf(st.col)], st.op, (v) => {
    collect();
    const dateField = (op: string): boolean => op === 'before' || op === 'after';
    if (kindOf(st.col) === 'date' && dateField(st.op) !== dateField(v)) st.text = ''; // a date and a number of days do not read as each other
    st.op = v;
    paintValue();
  });
  const fillOps = (): void => {
    while (opSel.childNodes.length > 0) opSel.removeChild(opSel.childNodes[opSel.childNodes.length - 1]);
    for (const x of OPS[kindOf(st.col)]) opSel.appendChild(el(doc, 'option', { value: x.id, selected: x.id === st.op }, [x.label]));
    opSel.value = st.op;
  };

  const body = el(doc, 'div', { class: 'as-dlg-b' }, [
    o.anyOf === true ? el(doc, 'p', { class: 'as-help' }, [S09.anyHelp]) : null,
    el(doc, 'label', { class: 'as-field' }, [el(doc, 'span', { class: 'as-lab' }, [S09.column]), colSel]),
    el(doc, 'label', { class: 'as-field' }, [el(doc, 'span', { class: 'as-lab' }, [S09.condition]), opSel]),
  ]);
  let valueNodes: any[] = [];
  let inputs: { main: any; lo?: any; hi?: any; boxes?: { id: number; box: any }[] } = { main: null };
  let errNode: any = null;
  /** The date help under the Value field (before and after); null otherwise, and while the error stands in its place. */
  let helpNode: any = null;

  const input = (value: string, extra: Record<string, string> = {}): any => { const i: any = el(doc, 'input', { class: 'as-input', ...extra }); i.value = value; return i; };
  function paintValue(): void {
    for (const n of valueNodes) if (n.parentNode === body) body.removeChild(n);
    if (helpNode?.parentNode === body) body.removeChild(helpNode);
    valueNodes = []; errNode = null; helpNode = null;
    const kind = kindOf(st.col);
    if (kind === 'yesno') { inputs = { main: null }; return; }
    if (kind === 'owner') {
      const boxes = o.owners.map((w) => { const box: any = el(doc, 'input', { type: 'checkbox' }); box.checked = st.owners.has(w.id); return { id: w.id, box, name: w.name }; });
      inputs = { main: null, boxes };
      valueNodes = [el(doc, 'fieldset', { class: 'as-fset' }, [
        el(doc, 'legend', { class: 'as-lab' }, [S09.value]),
        el(doc, 'div', { class: 'as-ownlist' }, boxes.map((b) => el(doc, 'label', { class: 'as-check' }, [b.box, b.name]))),
      ])];
    } else if (kind === 'number' && st.op === 'between') {
      const lo = input(st.lo, { 'aria-label': S09.from }), hi = input(st.hi, { 'aria-label': S09.to });
      inputs = { main: lo, lo, hi };
      valueNodes = [el(doc, 'fieldset', { class: 'as-fset' }, [
        el(doc, 'legend', { class: 'as-lab' }, [S09.value]),
        el(doc, 'div', { class: 'as-fpair' }, [lo, el(doc, 'span', { class: 'as-dim' }, [S09.and]), hi]),
      ])];
    } else if (kind === 'date' && (st.op === 'before' || st.op === 'after')) {
      const i = input(st.text, { type: 'date', 'aria-describedby': 'as-flt-h1' });
      inputs = { main: i };
      helpNode = el(doc, 'p', { class: 'as-help', id: 'as-flt-h1' }, [dateBasis.basis === 'utc' ? S09_BIZ.helpUtc : S09_BIZ.helpLocal]);
      valueNodes = [el(doc, 'label', { class: 'as-field' }, [el(doc, 'span', { class: 'as-lab' }, [S09.value]), i]), helpNode];
    } else {
      const pattern = kind === 'text' && st.op === 'matches'; // the help says what a pattern is tested on; an error takes its place, as for the dates
      const i = input(st.text, pattern ? { type: 'text', 'aria-describedby': 'as-flt-h1' } : { type: 'text' });
      inputs = { main: i };
      if (pattern) helpNode = el(doc, 'p', { class: 'as-help', id: 'as-flt-h1' }, [S09.patternHint]);
      valueNodes = [el(doc, 'label', { class: 'as-field' }, [el(doc, 'span', { class: 'as-lab' }, [S09.value]), i]), ...(helpNode ? [helpNode] : [])];
    }
    for (const n of valueNodes) body.appendChild(n);
  }
  /** Reads the controls into `st`. */
  function collect(): void {
    if (inputs.boxes) { st.owners = new Set(inputs.boxes.filter((b) => b.box.checked === true).map((b) => b.id)); return; }
    if (inputs.lo) { st.lo = String(inputs.lo.value ?? ''); st.hi = String(inputs.hi.value ?? ''); return; }
    if (inputs.main) st.text = String(inputs.main.value ?? '');
  }

  // ---- errors
  function clearError(): void {
    errNode?.remove();
    errNode = null;
    for (const i of [inputs.main, inputs.lo, inputs.hi]) { i?.removeAttribute?.('aria-invalid'); i?.removeAttribute?.('aria-describedby'); }
    if (helpNode && helpNode.parentNode !== body) { body.appendChild(helpNode); inputs.main?.setAttribute?.('aria-describedby', 'as-flt-h1'); }
  }
  /** Shows `text` under the field; `at` is the input that is wrong (none for the owner list). */
  function showError(text: string, at?: any): void {
    clearError();
    const id = at ? 'as-flt-e1' : undefined;
    if (helpNode && helpNode.parentNode === body) body.removeChild(helpNode); // the error stands in the place of the help (board frame date, no date)
    errNode = el(doc, 'p', { class: 'as-err', id }, [text]);
    const group = valueNodes[0];
    // a pair and the owner list keep their error inside the fieldset; a single field has it after the label
    if (group && String(group.tagName).toLowerCase() === 'fieldset') group.appendChild(errNode); else body.appendChild(errNode);
    if (at) { at.setAttribute('aria-invalid', 'true'); at.setAttribute('aria-describedby', id!); at.focus?.(); }
    else inputs.boxes?.[0]?.box.focus?.();
  }

  /** The entry the controls describe, or the error to show. */
  function build(): { entry: FilterEntry } | { error: string; at?: any } {
    collect();
    const kind = kindOf(st.col);
    const base = { col: st.col, ...(e?.off === true ? { off: true as const } : {}) };
    let cond: FilterCond;
    if (kind === 'text') {
      if (st.text.trim() === '') return { error: S09.errValue, at: inputs.main };
      if (st.op === 'matches') { const c = compilePattern(st.text); if (!c.ok) return { error: c.text, at: inputs.main }; }
      if (st.text.length > MAX_TEXT) return { error: S09.errValueLong(fmtInt(MAX_TEXT)), at: inputs.main };
      cond = { type: 'text', op: st.op as Extract<FilterCond, { type: 'text' }>['op'], value: st.text };
    } else if (kind === 'number') {
      if (st.op === 'between') {
        const lo = parseNumber(st.lo), hi = parseNumber(st.hi);
        if (lo === null) return { error: S09.errNumber, at: inputs.lo };
        if (hi === null) return { error: S09.errNumber, at: inputs.hi };
        cond = { type: 'number', op: 'between', lo: Math.min(lo, hi), hi: Math.max(lo, hi) };
      } else {
        const v = parseNumber(st.text);
        if (v === null) return { error: S09.errNumber, at: inputs.main };
        cond = { type: 'number', op: st.op as Exclude<Extract<FilterCond, { type: 'number' }>['op'], 'between'>, value: v };
      }
    } else if (kind === 'date') {
      if (st.op === 'before' || st.op === 'after') {
        const at = parseDateRange(st.text, dateBasis.basis, dateBasis.timeZone);
        if (at === null) return { error: S09_BIZ.errDate, at: inputs.main };
        cond = { type: 'date', op: st.op, value: at.value, to: at.to };
      } else {
        const v = parseNumber(st.text);
        if (v === null || v <= 0) return { error: S09.errNumber, at: inputs.main };
        cond = { type: 'date', op: st.op === 'lastHours' ? 'lastHours' : 'lastDays', n: v };
      }
    } else if (kind === 'owner') {
      if (st.owners.size === 0) return { error: S09.errOwner };
      cond = { type: 'owner', op: 'oneOf', ownerIds: o.owners.filter((w) => st.owners.has(w.id)).map((w) => w.id) };
    } else if (kind === 'place') {
      const ids = o.resolvePlace(st.text.trim());
      if (ids === null) return { error: S09.errPlace, at: inputs.main };
      cond = { type: 'place', op: 'in', placeIds: ids };
    } else cond = { type: 'yesno', op: st.op === 'no' ? 'no' : 'yes' };
    return { entry: { ...base, cond } };
  }

  let busy = false;
  async function apply(): Promise<void> {
    if (busy) return;
    clearError();
    const r = build();
    if ('error' in r) { showError(r.error, r.at); return; }
    busy = true;
    let answer: string | null;
    try { answer = await o.onApply(r.entry); } finally { busy = false; }
    if (!api.isOpen) return;
    if (answer === null) api.close(); else showError(answer, inputs.main ?? undefined);
  }

  // ---- shell
  const btn = (label: string, cls: string, onclick: () => void): any => el(doc, 'button', { type: 'button', class: cls, onclick }, [label]);
  const applyBtn = btn(S09.apply, 'as-btn primary', () => { void apply(); });
  const toggleBtn = e ? btn(e.off === true ? S09.turnOn : S09.turnOff, 'as-btn', () => { api.close(); o.onToggle?.(); }) : null;
  const footer = el(doc, 'div', { class: 'as-dlg-f' }, [
    e ? btn(S09.remove, 'as-btn danger as-f-l', () => { api.close(); o.onRemove?.(); }) : null,
    e ? btn(S09.duplicate, 'as-btn', () => { api.close(); o.onDuplicate?.(); }) : null,
    toggleBtn,
    btn(S09.cancel, 'as-btn', () => api.close()),
    applyBtn,
  ]);
  const dlg = el(doc, 'div', { class: 'as-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'as-flt-t' }, [
    el(doc, 'div', { class: 'as-dlg-h' }, [el(doc, 'h2', { id: 'as-flt-t' }, [S09.title])]),
    body,
    footer,
  ]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);

  const focusables = (): any[] => {
    const out: any[] = [];
    const walk = (n: any): void => {
      for (const c of n.childNodes) {
        if (c.nodeType !== 1) continue;
        const tag = String(c.tagName).toLowerCase();
        if ((tag === 'button' || tag === 'input' || tag === 'select') && !c.hasAttribute('disabled')) out.push(c);
        walk(c);
      }
    };
    walk(dlg);
    return out;
  };
  scrim.addEventListener('keydown', (ev: any) => {
    if (ev.isComposing) return;
    if (ev.key === 'Escape') { ev.preventDefault?.(); ev.stopPropagation?.(); api.close(); return; }
    if (ev.key === 'Enter' && String(ev.target?.tagName).toLowerCase() === 'input' && ev.target?.getAttribute?.('type') !== 'checkbox') { ev.preventDefault?.(); void apply(); return; }
    if (ev.key !== 'Tab') return;
    const items = focusables();
    if (items.length === 0) return;
    const at = items.indexOf(d.activeElement);
    const next = ev.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at < 0 || at === items.length - 1 ? 0 : at + 1);
    ev.preventDefault?.();
    items[next].focus();
  });

  paintValue();
  o.host.insertBefore(scrim, o.before ?? null);
  (inputs.main ?? inputs.boxes?.[0]?.box ?? applyBtn).focus();

  const api: EntryDialog = {
    root: scrim, isOpen: true,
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
