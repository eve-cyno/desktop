// The Assumptions rows the wizard's Assumptions step and a saved project's Prices page draw the same way: the mark, the row, the change note with Undo, the hauling text and the hauling form,
// and the Longest job control with its marker.
import { el, grp, icon, iskShort } from './dom.js';
import { FIELDS, KINDS, invalid, slotBad } from './defaults-panel.js';
import { fixedText, haulOf } from '../prices/haul.js';
import { btn, chip } from './wizard-steps.js';
import type { Haul } from '../prices/basis.js';
import type { SlotLimits } from '../store/schema.js';
import { MAX_PLAN_JOBS, THIRTY_DAYS_S, jobsAtCap, type JobRow } from '../plan/longest.js';
import { counted } from '../plural.js';

export const HOOKS = ['assume-row', 'assume-mark', 'assume-reset', 'basis-change', 'change-undo', 'haul-form', 'haul-off', 'haul-save', 'haul-cancel', 'defaults-field', 'defaults-error', 'longest-opt', 'longest-custom', 'assume-apply', 'msg-error', 'assume-slots', 'assume-slots-pilot', 'inv-level', 'inv-levels', 'slot-cell', 'slots-error', 'slots-table'];
export const CLASSES = ['ind-row', 'ind-ctl', 'ind-mark', 'ind-haulform', 'ind-hg', 'ind-pl', 'ind-unit', 'ind-err', 'in-field', 'in-lab', 'in-link', 'in-dim', 'in-notice', 'in-nact', 'in-ico', 'in-chip', 'in-btn', 'in-input', 'in-mono', 'ind-opts', 'ind-opt', 'ind-custom', 'in-err'];

/** The marker at the end of a row: "Changed for this project" with Reset, or where the value comes from. */
export const markOf = (changed: boolean, reset: () => void, pilots = false): HTMLElement => {
  const m = el('span', { cls: 'ind-mark', t: 'assume-mark' });
  if (changed) {
    m.setAttribute('data-s', 'changed');
    const rs = el('button', { cls: 'in-link', t: 'assume-reset', text: 'Reset' });
    rs.type = 'button';
    rs.addEventListener('click', reset);
    m.append(document.createTextNode('Changed for this project · '), rs);
  } else {
    m.setAttribute('data-s', 'default');
    if (pilots) m.append(document.createTextNode('From your pilots'));
    else m.append(document.createTextNode('From your defaults'), el('span', { cls: 'in-dim', text: ' · Set on Projects › Defaults' }));
  }
  return m;
};

/**
 * The change line with Undo that sits inside the row it changed. `disabled` greys Undo while a change runs.
 * Without `undo` the line stands alone (a re-plan of a head that held no summary has nothing to restore).
 */
export const noteOf = (n: { line: string; undo?: () => void; disabled?: boolean }): HTMLElement => {
  const note = el('div', { cls: 'in-notice', t: 'basis-change' });
  note.setAttribute('role', 'status'); note.setAttribute('aria-label', n.undo === undefined ? n.line : `${n.line} · Undo`);
  const inner = el('div'); inner.append(el('span', { text: n.line }));
  note.append(icon('clock', 'in-ico'), inner);
  if (n.undo !== undefined) {
    const act = el('span', { cls: 'in-nact' });
    act.append(btn('change-undo', 'Undo', { pri: true, off: n.disabled === true, on: n.undo }));
    note.append(act);
  }
  return note;
};

/** One row: label, controls, marker and, when this row changed last, its note. */
export const rowOf = (id: string, label: string, kids: HTMLElement[], mk: HTMLElement, note: HTMLElement | null): HTMLElement => {
  const r = el('div', { cls: 'ind-row', t: 'assume-row' });
  r.setAttribute('data-id', id);
  const ctl = el('div', { cls: 'ind-ctl' });
  ctl.append(...kids);
  r.append(el('span', { cls: 'in-lab', text: label }), ctl, mk);
  if (note !== null) r.append(note);
  return r;
};

export const grpDec = (t: string): string => { const [w, f] = t.split('.') as [string, string?]; return f === undefined ? grp(w) : `${grp(w)}.${f}`; };

/** The hauling values as one line; `off` is what a missing haul reads ("Not included" in the wizard, "Hauling not included" on the Prices page). */
export const haulText = (h: Haul | undefined, off: string): string => (h === undefined ? off
  : `${grpDec(fixedText(h.rateH, 100))} ISK/m³ · ${fixedText(h.feeE4, 100)} % · ${grpDec(fixedText(h.maxM3E4, 10_000))} m³ per contract · min ${iskShort(h.minRewardH / 100).replace(/ ISK$/, '')}`);

/**
 * The hauling form: four fields with their inline error, Save (off while any field is invalid) and Cancel.
 * `typed` is the caller's map of what was typed, kept across redraws; an empty field is allowed (Save then leaves the haul out).
 * `onSave` gets the haul the fields make (undefined when any is empty); the caller closes the form and clears `typed`.
 */
export function haulForm(o: { haul: Haul | undefined; typed: Map<string, string>; busy: () => boolean; onSave: (h: Haul | undefined) => void; onCancel: () => void }): HTMLElement {
  const { typed } = o;
  const form = el('div', { cls: 'ind-haulform', t: 'haul-form' });
  if (o.haul === undefined) form.append(chip('haul-off', 'warn', 'Hauling not included'));
  const grid = el('div', { cls: 'ind-hg' });
  const save = btn('haul-save', 'Save', { pri: true, on: () => {
    if (o.busy()) return;
    const v = (id: string): string => typed.get(id) ?? '';
    const h = haulOf({ rate: v('rate'), fee: v('fee'), maxM3: v('maxvol'), minReward: v('minreward') });
    if (FIELDS.some((f) => invalid(f, v(f.id)))) return;
    o.onSave(h);
  } });
  const refresh = (): void => {
    const bad = FIELDS.some((f) => invalid(f, typed.get(f.id) ?? ''));
    if (bad) save.setAttribute('disabled', ''); else save.removeAttribute('disabled');
  };
  for (const f of FIELDS) {
    if (typed.get(f.id) === undefined) typed.set(f.id, o.haul === undefined ? '' : fixedText(o.haul[f.key], f.scale));
    const wrap = el('div', { cls: 'in-field', t: 'defaults-field' });
    wrap.setAttribute('data-id', f.id);
    const pl = el('div', { cls: 'ind-pl' });
    const input = el('input', { cls: 'in-input', t: `defaults-${f.id}` });
    input.setAttribute('inputmode', 'decimal');
    input.setAttribute('aria-label', `${f.label} (${f.unit})`);
    input.value = typed.get(f.id) ?? '';
    const err = el('span', { cls: 'ind-err', t: 'defaults-error', text: f.error });
    err.setAttribute('role', 'alert');
    let shown = false;
    const mark = (): void => {
      const bad = invalid(f, typed.get(f.id) ?? '');
      if (bad) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
      if (bad && !shown) { wrap.append(err); shown = true; }
      if (!bad && shown) { err.remove(); shown = false; }
    };
    input.addEventListener('input', () => { typed.set(f.id, input.value); mark(); refresh(); });
    pl.append(input, el('span', { cls: 'ind-unit', text: f.unit }));
    wrap.append(el('label', { cls: 'in-lab', text: f.label }), pl);
    grid.append(wrap);
    mark();
  }
  refresh();
  const acts = el('span', { cls: 'in-nact' });
  acts.append(save, btn('haul-cancel', 'Cancel', { on: o.onCancel }));
  form.append(grid, acts);
  return form;
}

/** The Longest job presets, in the order the row draws them; Custom is the sixth option. */
export const LJ: ReadonlyArray<{ name: string; cap: number }> = [
  { name: '30 days', cap: THIRTY_DAYS_S }, { name: '14 days', cap: 1_209_600 }, { name: '7 days', cap: 604_800 },
  { name: '3 days', cap: 259_200 }, { name: '1 day', cap: 86_400 }];

/** A cap as the row and its change line name it: the preset's name, else hours. */
export const capName = (cap: number): string => {
  const p = LJ.find((o) => o.cap === cap);
  if (p !== undefined) return p.name;
  const h = cap / 3600;
  return counted(Number.isInteger(h) ? h : Math.round(h * 10) / 10, 'hour');
};

/** Whole hours from 1 to 720, else null. */
export const hoursOf = (txt: string): number | null => (/^\d+$/.test(txt.trim()) && Number(txt) >= 1 && Number(txt) <= 720 ? Number(txt) : null);

/**
 * The Longest job control: the six options, then (while Custom is open) the hours input with its Apply and its error.
 * `cur` is the cap the counts measure from; `rows` the first-pass jobs the counts read (null: the counts are not known yet, so each option
 * shows its name only); `about` marks counts of pilots that run a job in different times. `pressed` is the option drawn pressed (5 is Custom), `custom` whether the hours input shows, `text` what it holds and
 * `bad` whether it holds a value that was refused. `current()` is the cap now in force: Apply is off while the input holds it or no valid value.
 * `onText` gets every keystroke; `onCommit` gets the text on Apply or Enter (the caller checks it with hoursOf).
 */
export function longestCtl(o: {
  cur: number; rows: readonly JobRow[] | null; about: boolean; pressed: number; custom: boolean; text: string; bad: boolean; current: () => number;
  onPreset: (cap: number) => void; onCustom: () => void; onText: (text: string) => void; onCommit: (text: string) => void;
}): HTMLElement[] {
  const opts = el('div', { cls: 'ind-opts' });
  opts.setAttribute('role', 'group'); opts.setAttribute('aria-label', 'Longest job');
  const optBtn = (i: number, name: string, small: string, off: boolean, on: () => void): HTMLButtonElement => {
    const b = el('button', { cls: 'ind-opt', t: 'longest-opt' });
    b.type = 'button';
    b.setAttribute('data-id', String(i));
    b.setAttribute('aria-pressed', String(i === o.pressed));
    if (off) b.setAttribute('disabled', '');
    const label = small === '' ? name : `${name} · ${small}`;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(el('b', { text: name }), el('small', { text: small }));
    b.addEventListener('click', on);
    return b;
  };
  const now = o.rows === null ? 0 : jobsAtCap(o.rows, o.cur).jobs;
  LJ.forEach((p, i) => {
    let cons = '', capped = false;
    if (o.rows !== null) {
      const at = jobsAtCap(o.rows, p.cap);
      const d = at.jobs - now;
      // A preset that would split the plan (more jobs than the rows themselves) past the 5,000 a saved plan holds is off too,
      // the same rule laterPasses refuses by. The engine's per-node limit is named first when both bind.
      const perNode = at.over.length > 0, total = at.jobs > MAX_PLAN_JOBS && at.jobs > o.rows.length;
      capped = (perNode || total) && p.cap !== o.cur;
      cons = capped ? (perNode ? 'more than 100,000 jobs' : 'more than 5,000 jobs')
        : d === 0 ? (o.about && p.cap !== o.cur ? 'about as many jobs' : 'no change') : `${o.about ? 'about ' : ''}${Math.abs(d)} ${d > 0 ? 'more' : 'fewer'} ${Math.abs(d) === 1 ? 'job' : 'jobs'}`;
    }
    opts.append(optBtn(i, p.name, cons, capped, () => { o.onPreset(p.cap); }));
  });
  opts.append(optBtn(5, 'Custom', '1 to 720 hours', false, o.onCustom));
  const out: HTMLElement[] = [opts];
  if (!o.custom) return out;
  const lbl = el('label', { cls: 'ind-custom' });
  const inp = el('input', { cls: 'in-input', t: 'longest-custom' });
  inp.setAttribute('inputmode', 'numeric'); inp.value = o.text;
  inp.setAttribute('aria-label', 'Custom longest job in hours');
  if (o.bad) inp.setAttribute('aria-invalid', 'true');
  lbl.append(inp, el('span', { text: 'hours (1 to 720)' }));
  const doneNow = (): boolean => { const h = hoursOf(inp.value); return h === null || h * 3600 === o.current(); };
  const apply = btn('assume-apply', 'Apply', { pri: !doneNow(), on: () => { if (!doneNow()) o.onCommit(inp.value); } });
  if (doneNow()) apply.setAttribute('disabled', '');
  let err: HTMLElement | null = null;
  inp.addEventListener('input', () => {
    o.onText(inp.value);
    if (doneNow()) { apply.setAttribute('disabled', ''); apply.removeAttribute('data-pri'); } else { apply.removeAttribute('disabled'); apply.setAttribute('data-pri', '1'); }
    err?.remove();
    inp.removeAttribute('aria-invalid');
  });
  inp.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') { e.preventDefault(); o.onCommit(inp.value); } });
  out.push(lbl, apply);
  if (o.bad) { err = el('span', { cls: 'in-err', t: 'msg-error', text: 'Enter whole hours from 1 to 720.' }); err.setAttribute('role', 'alert'); out.push(err); }
  return out;
}

/** The Longest job marker: empty at 30 days, else "Changed for this project · Reset". */
export const longestMark = (cur: number, reset: () => void): HTMLElement => {
  const mark = el('span', { cls: 'ind-mark' });
  if (cur !== THIRTY_DAYS_S) {
    mark.setAttribute('data-t', 'assume-mark'); mark.setAttribute('data-s', 'changed');
    const rs = el('button', { cls: 'in-link', t: 'assume-reset', text: 'Reset' });
    rs.type = 'button';
    rs.addEventListener('click', reset);
    mark.append(document.createTextNode('Changed for this project · '), rs);
  }
  return mark;
};

// The Slots per pilot row: the closed text per pilot, the open table of cells and its error line. The caller wires each cell (its typed
// text, the Tab order and the focus after a redraw) through `wire`, and commits a cell's value on `change`.
export type SlotKind = (typeof KINDS)[number];
export interface SlotPilot { id: number; name: string }
export const slotText = (v: number | undefined): string => (v === undefined ? 'No limit' : String(v));
export const SLOTS_ERROR = 'A slot limit is a whole number from 0 to 500; leave it empty for no limit.';

/** The closed view: one "Name m · s · r" (or "Name No limit") per pilot. */
export function slotsView(pilots: readonly SlotPilot[], limits: SlotLimits): HTMLElement {
  const view = el('span', { cls: 'ind-slotv', t: 'assume-slots' });
  for (const p of pilots) {
    const l = limits[String(p.id)];
    const vals = l === undefined || KINDS.every((k) => l[k[0]] === undefined) ? 'No limit' : KINDS.map((k) => slotText(l[k[0]])).join(' · ');
    view.append(el('span', { t: 'assume-slots-pilot', text: `${p.name} ${vals}` }));
  }
  return view;
}

/** The open table: the headers, then per pilot its name and one cell per kind (key `${id}:${kind}`); `bad` when a typed text is invalid. */
export function slotsTable(
  pilots: readonly SlotPilot[], limits: SlotLimits, typed: ReadonlyMap<string, string>,
  wire: (cell: HTMLInputElement, key: string) => void, commit: (id: number, kind: SlotKind, cell: HTMLInputElement) => void,
): { table: HTMLElement; bad: boolean } {
  const table = el('div', { cls: 'ind-slots', t: 'slots-table' });
  for (const h of ['Pilot', ...KINDS.map((k) => k[1])]) table.append(el('span', { cls: 'ind-th', text: h }));
  let bad = false;
  for (const p of pilots) {
    table.append(el('span', { text: p.name }));
    for (const kd of KINDS) {
      const [kind, label] = kd;
      const key = `${p.id}:${kind}`;
      const t = typed.get(key);
      const cell = el('input', { cls: 'in-input', t: 'slot-cell' });
      cell.setAttribute('placeholder', 'No limit');
      cell.setAttribute('aria-label', `${p.name} ${label}`);
      const v = limits[String(p.id)]?.[kind];
      cell.value = t ?? (v === undefined ? '' : String(v));
      if (t !== undefined && slotBad(t)) { cell.setAttribute('aria-invalid', 'true'); bad = true; }
      wire(cell, key);
      cell.addEventListener('change', () => { commit(p.id, kd, cell); });
      table.append(cell);
    }
  }
  return { table, bad };
}

/** The slots error line. */
export const slotsError = (): HTMLElement => {
  const e = el('span', { cls: 'ind-err', t: 'slots-error', text: SLOTS_ERROR });
  e.setAttribute('role', 'alert');
  return e;
};

// The Invention skills row: the plan-wide triple (two Science levels, one Encryption level).
export interface InvT { science1: number; science2: number; encryption: number }
export const INV_KEYS = ['science1', 'science2', 'encryption'] as const;
export const INV_HINT = 'Lowest level among the ticked pilots. Set your own for this project.';
export const invText = (t: InvT): string => `Science ${t.science1} · Science ${t.science2} · Encryption ${t.encryption}`;
export const invBad = (text: string): boolean => !/^[0-5]$/.test(text.trim());

/** The three level cells (key `inv:${i}`), each in its label; wired and committed as the slot cells are. */
export function invLevels(
  shown: InvT, typed: ReadonlyMap<string, string>, wire: (cell: HTMLInputElement, key: string) => void, commit: (i: number, cell: HTMLInputElement) => void,
): HTMLElement {
  const lv = el('span', { cls: 'ind-lvls', t: 'inv-levels' });
  // The visible names stay as drawn; the two Science cells are named apart for screen readers (aria-label).
  ([['Science', 'First science'], ['Science', 'Second science'], ['Encryption', 'Encryption']] as const).forEach(([name, spoken], i) => {
    const key = `inv:${i}`;
    const t = typed.get(key);
    const cell = el('input', { cls: 'in-input', t: 'inv-level' });
    cell.setAttribute('data-id', String(i));
    cell.setAttribute('inputmode', 'numeric');
    cell.setAttribute('aria-label', `${spoken} level (0 to 5)`);
    cell.value = t ?? String(shown[INV_KEYS[i]!]);
    if (t !== undefined && invBad(t)) cell.setAttribute('aria-invalid', 'true');
    wire(cell, key);
    cell.addEventListener('change', () => { commit(i, cell); });
    const lab = el('label', { text: `${name} ` });
    lab.append(cell);
    lv.append(lab);
  });
  return lv;
}
