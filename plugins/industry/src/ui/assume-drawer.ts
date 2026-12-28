// The setup line, the Prices row and the Assumptions drawer of the board (data-t setup-line, setup-change, basis-pick, assume-open,
// assume-drawer, drawer-close, haul-set, slots-set, home-use, home-structure). Views only: the wizard holds what was typed and applies a change through
// its one apply path, so a change shows in the change line with its Undo like every other change.
import { el, iskShort } from './dom.js';
import { FIELDS, invalid, slotBad } from './defaults-panel.js';
import type { FieldSpec } from './defaults-panel.js';
import { INV_KEYS, invBad } from './assume-rows.js';
import type { InvT } from './assume-rows.js';
import { fixedText } from '../prices/haul.js';
import { counted } from '../plural.js';
import type { Haul } from '../prices/basis.js';
import type { SlotLimits } from '../store/schema.js';
import type { FormulaPricing } from './formulas.js';

export const HOOKS = ['setup-line', 'setup-change', 'basis-pick', 'assume-open', 'assume-drawer', 'drawer-close', 'haul-set', 'slots-set', 'home-use', 'home-structure', 'inv-set'];
export const CLASSES = ['in-m1', 'in-remember', 'in-lab', 'in-link', 'in-seg', 'in-sp', 'in-btn', 'in-drawer', 'in-dh', 'in-title', 'in-db', 'in-sec', 'in-sh', 'in-tag', 'in-flds', 'in-fld', 'in-me', 'in-wide', 'in-pick', 'in-aline', 'in-tl'];
export const STATES: string[] = [];

/** The board's width variants: `s` when the page is 420 px wide or narrower, else `m`. 0 (not laid out) counts as `m`. */
export const widthOf = (px: number): 's' | 'm' => (px > 0 && px <= 420 ? 's' : 'm');

const btn = (t: string, cls: string, text: string, on: () => void, v?: string): HTMLButtonElement => {
  const b = el('button', { cls, t, text });
  b.type = 'button';
  if (v !== undefined) b.setAttribute('data-v', v);
  b.addEventListener('click', on);
  return b;
};

export interface SetupOpts {
  pilots: readonly string[];
  facilities: readonly string[];
  side: 'sell' | 'buy';
  hub: string;
  /** The project's Home market name, null when none is used. */
  home: string | null;
  onChange: () => void;
}

/** "Setup  Pilot A, Pilot B · Home Azbel · Jita sell · Home market: Home Azbel" with its Change button. */
export function setupLine(o: SetupOpts): HTMLElement {
  const root = el('div', { cls: 'in-remember', t: 'setup-line' });
  const parts = [
    o.pilots.length === 0 ? 'No pilots' : o.pilots.join(', '),
    o.facilities.length === 0 ? 'No facilities' : o.facilities.join(', '),
    `${o.hub} ${o.side}`,
    `Home market: ${o.home ?? 'not used'}`,
  ];
  root.append(el('span', { cls: 'in-lab', text: 'Setup' }), el('span', { text: parts.join(' · ') }), btn('setup-change', 'in-link', 'Change', o.onChange));
  return root;
}

/** `onHeld`: the side already pressed was pressed again (a side on its way, or one that failed, may be another). */
export interface PricesOpts { side: 'sell' | 'buy'; hub: string; onSide: (side: 'sell' | 'buy') => void; onHeld?: (side: 'sell' | 'buy') => void; onOpen: () => void; open: boolean }

/** "Prices  [Jita sell | Jita buy]  ...  [Assumptions]". */
export function pricesRow(o: PricesOpts): HTMLElement {
  const root = el('div', { cls: 'in-remember' });
  const seg = el('span', { cls: 'in-seg' });
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', 'Prices');
  for (const v of ['sell', 'buy'] as const) {
    const b = btn('basis-pick', '', `${o.hub} ${v}`, () => { if (o.side !== v) o.onSide(v); else o.onHeld?.(v); }, v);
    b.removeAttribute('class');
    b.setAttribute('aria-pressed', String(o.side === v));
    seg.append(b);
  }
  const open = btn('assume-open', 'in-btn', 'Assumptions', o.onOpen, 'assume');
  open.setAttribute('aria-expanded', String(o.open));
  root.append(el('span', { cls: 'in-lab', text: 'Prices' }), seg, el('span', { cls: 'in-sp' }), open);
  return root;
}

const HAUL_V: Record<string, string> = { rate: 'rate', fee: 'coll', maxvol: 'max', minreward: 'min' };
const HAUL_UNIT: Record<string, string> = { rate: 'ISK per m³', fee: '% of collateral', maxvol: 'm³ per contract', minreward: 'M ISK per contract' };
/** The drawer's four hauling fields: as the Defaults panel's, except the minimum reward, which the board takes in M ISK (the stored hundredths of ISK are x 10^8 of it). */
export const DRAWER_FIELDS: readonly FieldSpec[] = FIELDS.map((f) => (f.id === 'minreward' ? { ...f, unit: 'M ISK', scale: 100_000_000 } : f));
const SLOT_KINDS = [['r', 'reactions', 'Reactions'], ['m', 'manufacturing', 'Manufacturing'], ['s', 'science', 'Science']] as const;

export interface SlotPilotOpts { id: number; name: string; max: { reactions: number; manufacturing: number; science: number } | null }

export interface DrawerOpts {
  haul: Haul | undefined;
  /** What was typed in the four hauling fields (by FIELDS id); filled from `haul` where missing. */
  haulTyped: Map<string, string>;
  /** Called on a change event of a hauling field; the wizard decides whether the four fields make a haul and applies it. */
  onHaul: () => void;
  pilots: readonly SlotPilotOpts[];
  limits: SlotLimits;
  slotTyped: Map<string, string>;
  onSlot: (id: number, kind: 'reactions' | 'manufacturing' | 'science', text: string, cell: HTMLInputElement) => void;
  /** The Home name the checkbox offers; null when the user has none to use yet (the box then opens the structure field). */
  homeName: string | null;
  homeUsed: boolean;
  onHomeUse: (use: boolean) => void;
  /** The Home structure input's text; a change of it goes to `onHomeStructure`. `homeHalf` holds the text typed since, under `home`. */
  homeStructure: string; homeHalf?: Map<string, string>;
  onHomeStructure: (text: string) => void;
  /** The picker the wizard draws for a structure choice, appended under the Home section while it is open. */
  homePicker: readonly HTMLElement[];
  formulas: FormulaPricing | undefined;
  /** Per part, true while the project's value is still the copied default (the tag of each section). */
  fromDefaults: { haul: boolean; slots: boolean; home: boolean };
  /** The Invention skills section: present only when the plan invents. `onCommit` gets the cell index (0 to 2) and its text on a change event. */
  inv?: { levels: InvT; typed: Map<string, string>; fromDefaults: boolean; onCommit: (i: number, text: string, cell: HTMLInputElement) => void };
  onClose: () => void;
  /** True while a change is applied: every field waits. */
  disabled: boolean;
  /** True when the draft has no stored basis (a v1 draft): hauling and Home have nothing to change yet and stay off; slots and Invention skills stay editable. */
  noBasis: boolean;
  /** When set, the Home structure field is read-only and this line tells where to change it (the Review step). */
  homeReadOnly?: string;
}

const fld = (label: string, input: HTMLInputElement, unit?: string): HTMLElement => {
  const l = el('label', { cls: 'in-fld' });
  l.append(el('span', { text: label }), input);
  if (unit !== undefined) l.append(el('span', { cls: 'in-tl', text: unit }));
  return l;
};
const num = (t: string, label: string, v: string, text: string, all: HTMLInputElement[]): HTMLInputElement => {
  const i = el('input', { cls: 'in-me in-wide', t });
  all.push(i);
  i.setAttribute('type', 'number');
  i.setAttribute('min', '0');
  i.setAttribute('step', 'any');
  i.setAttribute('placeholder', 'empty');
  i.setAttribute('aria-label', label);
  i.setAttribute('data-v', v);
  i.value = text;
  return i;
};

/** The "Formulas you don't own" line: how many reaction formulas the plan buys and what they cost. */
export function formulasLine(f: FormulaPricing | undefined): HTMLElement {
  const root = el('div', { cls: 'in-aline' });
  const body = el('div');
  body.append(el('span', { cls: 'in-lab', text: "Formulas you don't own" }));
  if (f === undefined || f.lines.length === 0) body.append(document.createTextNode('None to buy.'));
  else {
    const unpriced = f.lines.filter((l) => l.cost === null).length;
    // With none priced there is no sum to give, and You pay counts nothing for them.
    body.append(document.createTextNode(unpriced === f.lines.length ? `${f.lines.length} to buy, none priced: not counted in You pay.`
      : `${f.lines.length} to buy, about ${iskShort(Number(f.total) / 100).replace(/ ISK$/, '')} ISK${f.atSell === true ? ' at sell orders' : ''}${unpriced > 0 ? ` (${counted(unpriced, 'formula')} not priced, left out)` : ''}, counted in You pay.`));
  }
  root.append(body);
  return root;
}

/** True while a drawer is replaced (`redrawDrawer`). */
let redrawing = false;
/**
 * Runs `draw`, which replaces the drawer under `host`. Chromium fires `change` and `blur` on a focused field that is taken out of the page:
 * half-typed text is not applied by them (`typedField`). The field that had the focus gets it back, with its text.
 */
export function redrawDrawer(host: HTMLElement, draw: () => void): void {
  if (redrawing) { draw(); return; }
  const at = (document as { activeElement?: Element | null }).activeElement ?? null;
  const field = (n: Element): string => ['data-t', 'data-v', 'data-p', 'data-id'].map((k) => n.getAttribute(k)).join();
  const held = at !== null && host.contains(at) ? field(at) : null;
  redrawing = true;
  try {
    draw();
    if (held === null) return;
    const now = host.contains(at) ? at as HTMLElement : (Array.from(host.querySelectorAll('[data-t]')) as HTMLElement[]).find((n) => field(n) === held);
    if (now?.hasAttribute('disabled') === false) now.focus();
  } finally { redrawing = false; }
}
/**
 * Keeps the text typed in `i` under `key` and commits it once, on Enter or when the field is left: by `change`, or by `blur` when a redraw put
 * the text there (no `change` then, for Enter neither). The `change` that follows an Enter commits nothing more.
 */
const typedField = (i: HTMLInputElement, typed: Map<string, string>, key: string, applied: string, commit: () => void): void => {
  let done = false, entered = false;
  const late = (): boolean => !redrawing && !done && (typed.get(key) ?? applied) !== applied;
  i.addEventListener('input', () => { done = entered = false; typed.set(key, i.value); });
  i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && late()) { done = entered = true; commit(); } });
  i.addEventListener('change', () => { if (redrawing || entered) return; done = true; commit(); });
  i.addEventListener('blur', () => { if (late()) commit(); });
};

/** The drawer: Hauling, Slots Cyno may use, Home market and (when the plan invents) Invention skills, then the formulas line. */
export function drawerView(o: DrawerOpts): HTMLElement {
  const inputs: HTMLInputElement[] = [];
  /** The fields that need a stored basis (hauling and Home). */
  const basisOnly: HTMLInputElement[] = [];
  const root = el('aside', { cls: 'in-drawer', t: 'assume-drawer' });
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', 'assume');
  const head = el('div', { cls: 'in-dh' });
  head.append(el('span', { cls: 'in-title', text: 'Assumptions' }), el('span', { cls: 'in-sp' }), btn('drawer-close', 'in-btn', 'Close', o.onClose, ''));
  const db = el('div', { cls: 'in-db' });
  const sec = (label: string, fromDefault: boolean): HTMLElement => {
    const s = el('div', { cls: 'in-sec' });
    const sh = el('div', { cls: 'in-sh' });
    sh.append(el('span', { cls: 'in-lab', text: label }), el('span', { cls: 'in-tag', text: fromDefault ? 'From your defaults' : 'Changed for this project' }));
    s.append(sh);
    return s;
  };
  // Hauling
  const haul = sec('Hauling · Jita → Home', o.fromDefaults.haul);
  const hf = el('div', { cls: 'in-flds' });
  for (const f of DRAWER_FIELDS) {
    const applied = o.haul === undefined ? '' : fixedText(o.haul[f.key], f.scale);
    if (o.haulTyped.get(f.id) === undefined) o.haulTyped.set(f.id, applied);
    const input = num('haul-set', f.label, HAUL_V[f.id]!, o.haulTyped.get(f.id) ?? '', inputs);
    basisOnly.push(input);
    if (invalid(f, input.value)) input.setAttribute('aria-invalid', 'true');
    typedField(input, o.haulTyped, f.id, applied, () => { o.haulTyped.set(f.id, input.value); o.onHaul(); });
    input.addEventListener('input', () => {
      if (invalid(f, input.value)) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
    });
    hf.append(fld(f.label, input, HAUL_UNIT[f.id]));
  }
  haul.append(hf, el('div', { cls: 'in-tl', text: 'Leave empty to leave hauling out. Every bought material and bought item is hauled from Jita to Home; built items are not.' }));
  // Slots
  const slots = sec('Slots Cyno may use', o.fromDefaults.slots);
  for (const p of o.pilots) {
    const row = el('div', { cls: 'in-flds' });
    const name = el('span', { cls: 'in-tl' });
    name.setAttribute('style', 'grid-column:1/3');
    name.append(el('b', { text: p.name }));
    row.append(name);
    for (const [v, kind, label] of SLOT_KINDS) {
      const key = `${p.id}:${kind}`;
      const cur = o.limits[String(p.id)]?.[kind];
      const typed = o.slotTyped.get(key);
      const max = p.max?.[kind];
      const applied = cur === undefined ? '' : String(cur);
      const i = num('slots-set', `${p.name} ${label} slot limit`, v, typed ?? applied, inputs);
      i.setAttribute('data-p', String(p.id));
      i.setAttribute('step', '1');
      if (max !== undefined) i.setAttribute('max', String(max));
      i.setAttribute('placeholder', max === undefined ? 'No limit' : String(max));
      if (typed !== undefined && slotBad(typed)) i.setAttribute('aria-invalid', 'true');
      typedField(i, o.slotTyped, key, applied, () => { o.onSlot(p.id, kind, i.value, i); });
      row.append(fld(max === undefined ? label : `${label}: ${cur ?? max} of ${max}`, i));
    }
    slots.append(row);
  }
  slots.append(el('div', { cls: 'in-tl', text: 'Default is what each pilot\'s skills allow. Lowering a number re-plans; the date is approximate.' }));
  // Home
  const home = sec('Home market', o.fromDefaults.home);
  const pick = el('label', { cls: 'in-pick' });
  const use = el('input', { t: 'home-use' });
  inputs.push(use as HTMLInputElement);
  basisOnly.push(use as HTMLInputElement);
  use.setAttribute('type', 'checkbox');
  (use as HTMLInputElement).checked = o.homeUsed;
  use.addEventListener('change', () => { o.onHomeUse((use as HTMLInputElement).checked); });
  const what = el('span');
  what.append(el('b', { text: 'Use the home market' }), el('span', { cls: 'in-tl', text: o.homeName === null ? 'Pick a structure below.' : `${o.homeName}: Cyno buys there what is cheaper than Jita plus hauling.` }));
  pick.append(use, what);
  const st = el('input', { cls: 'in-me in-wide', t: 'home-structure' });
  inputs.push(st);
  basisOnly.push(st);
  st.setAttribute('type', 'text');
  st.setAttribute('placeholder', 'empty = Jita only');
  st.setAttribute('aria-label', 'Home market structure');
  const half = o.homeHalf ?? new Map<string, string>();
  st.value = half.get('home') ?? o.homeStructure;
  if (o.homeReadOnly === undefined) typedField(st, half, 'home', o.homeStructure, () => { half.delete('home'); o.onHomeStructure(st.value); });
  else st.setAttribute('readonly', '');
  home.append(pick, fld('Structure', st), ...(o.homeReadOnly === undefined ? [] : [el('div', { cls: 'in-tl', text: o.homeReadOnly })]), ...o.homePicker);
  const kids = [haul, slots, home];
  if (o.inv !== undefined) {
    const iv = o.inv;
    const sect = sec('Invention skills', iv.fromDefaults);
    const f = el('div', { cls: 'in-flds' });
    ([['Science 1', 'First science skill level'], ['Science 2', 'Second science skill level'], ['Encryption', 'Encryption skill level']] as const).forEach(([label, spoken], i) => {
      const key = `inv:${i}`;
      const typed = iv.typed.get(key), applied = String(iv.levels[INV_KEYS[i]!]);
      const cell = num('inv-set', spoken, String(i), typed ?? applied, inputs);
      cell.setAttribute('max', '5');
      cell.setAttribute('step', '1');
      cell.removeAttribute('placeholder');
      if (typed !== undefined && invBad(typed)) cell.setAttribute('aria-invalid', 'true');
      typedField(cell, iv.typed, key, applied, () => { iv.onCommit(i, cell.value, cell); });
      f.append(fld(label, cell));
    });
    sect.append(f, el('div', { cls: 'in-tl', text: "Default is your pilots' lowest levels. They set the invention chance; a change re-plans. Shown only when the plan invents." }));
    kids.push(sect);
  }
  db.append(...kids, formulasLine(o.formulas));
  root.append(head, db);
  if (o.disabled) for (const n of inputs) n.setAttribute('disabled', '');
  else if (o.noBasis) for (const n of basisOnly) n.setAttribute('disabled', '');
  return root;
}
