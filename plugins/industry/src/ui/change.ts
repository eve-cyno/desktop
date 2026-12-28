// The change line of Build or buy, in the fixed slot the board draws (role=status, data-t=change-line). Idle it says the plan is
// Cyno's; after a change it says what changed and what the plan now is against the baseline (the plan before the first change): You pay, Done in,
// the job count and how many plan nodes the change made unnecessary, with Undo, the change count and Reset. The slot is always there; in a
// narrow window its text wraps and the line grows, and the control the player pressed is held in place (stay-put.ts). The baseline totals are kept by the caller; nothing here is stored.
import { el, iskShort } from './dom.js';
import { endOf, totalWithHaul } from './wizard-plan.js';
import type { FPlan } from './wizard-plan.js';
import { dateText, lengthText } from './lane.js';
import { counted } from '../plural.js';

export const HOOKS = ['change-line', 'change-undo', 'change-reset'];
export const CLASSES = ['in-status', 'in-st', 'in-dim', 'in-sr', 'in-n', 'in-up', 'in-btn', 'in-sm', 'in-link'];
export const STATES: string[] = [];

/** What the line compares: the plan total with the haul (null with no cost), the end of the last job in seconds, the job count. */
export interface Totals { total: bigint | null; end: number; jobs: number }

export const totalsOf = (p: FPlan): Totals => ({ total: totalWithHaul(p), end: endOf(p), jobs: p.jobs.length });

/** How many nodes of `before` are not in `after`: the nodes a change made unnecessary. */
export function goneKeys(before: FPlan, after: FPlan): number {
  const have = new Set(after.nodes.map((n) => n.key));
  return before.nodes.filter((n) => !have.has(n.key)).length;
}

export interface ChangeOpts {
  /** What changed ("Avatar: Buy"), or null when nothing did (the idle state). */
  label: string | null;
  now: Totals;
  /** The baseline: the plan before the first change; null with none. */
  was: Totals | null;
  count: number;
  /** Plan nodes the changes made unnecessary. */
  gone: number;
  /** The start of the plan in milliseconds: the dates of the finish. */
  start: number;
  onUndo: () => void;
  onReset: () => void;
  /** False when the change carries its own Undo elsewhere (an assumption row's note): the line then shows no buttons. Default true. */
  controls?: boolean;
  /** The label says how the job count moved: the line does not say it again. */
  saysJobs?: boolean;
  /** The change moved neither the finish nor the jobs: the line says so, unless it shows one of them moved since the baseline. */
  same?: boolean;
}

/** The amount without its sign: the arrow beside it says which way. */
const iskH = (h: bigint): string => iskShort(Math.abs(Number(h)) / 100);
const tx = (s: string): Text => document.createTextNode(s);
const nspan = (s: string): HTMLElement => el('span', { cls: 'in-n', text: s });
const pct = (a: bigint, b: bigint): string => {
  if (a === 0n) return '';
  const p = Math.round(Number(((b - a) * 10_000n) / a)) / 100;
  const r = Math.round(p * 10) / 10;
  return `${r > 0 ? '+' : ''}${r.toFixed(1)} %`;
};
/** "90 → 88 d" when both are whole days, else each in its own unit. */
const lenArrow = (a: number, b: number): string => {
  const x = lengthText(a), y = lengthText(b);
  return x.endsWith(' d') && y.endsWith(' d') ? `${x.slice(0, -2)} → ${y}` : `${x} → ${y}`;
};

export function changeLine(o: ChangeOpts): HTMLElement {
  const root = el('div', { cls: 'in-status', t: 'change-line' });
  root.setAttribute('role', 'status');
  root.setAttribute('aria-live', 'polite');
  const st = el('span', { cls: 'in-st' });
  const sr = el('span', { cls: 'in-sr' });
  root.append(st, sr);
  if (o.label === null) {
    st.className = 'in-st in-dim';
    st.textContent = "Cyno's plan. Change any row or group: the plan is worked out again and the change shows here.";
    return root;
  }
  st.append(el('b', { text: o.label }));
  const w = o.was;
  if (w !== null) {
    if (w.total !== null && o.now.total !== null && w.total !== o.now.total) {
      const d = o.now.total - w.total, by = d > 0n ? el('span', { cls: 'in-up', text: `▲${iskH(d)}` }) : tx(`▼${iskH(d)}`);
      if (iskH(w.total) !== iskH(o.now.total)) st.append(tx(' · You pay '), nspan(`${iskH(w.total)} → ${iskH(o.now.total)}`), tx(' '), by, tx(` (${pct(w.total, o.now.total)})`));
      // Too small to show in the total: only the difference, and nothing for less than one ISK.
      else if (iskH(d) !== iskH(0n)) st.append(tx(' · You pay '), by);
    }
    const on = (end: number): string => dateText(o.start + end * 1000, o.start);
    const longer = lengthText(w.end) !== lengthText(o.now.end), days = on(w.end) === on(o.now.end) ? '' : `${on(w.end)} → ${on(o.now.end)}`;
    if (longer) st.append(tx(' · Done in '), nspan(lenArrow(w.end, o.now.end)), tx(days === '' ? '' : ` (${days})`));
    else if (days !== '') st.append(tx(' · Done '), nspan(days));
    if (o.same === true && !longer && days === '' && w.jobs === o.now.jobs) st.append(tx(' · same finish, same jobs'));
    if (w.jobs !== o.now.jobs && o.saysJobs !== true) st.append(tx(' · '), nspan(`${w.jobs} → ${o.now.jobs}`), tx(` ${o.now.jobs === 1 ? 'job' : 'jobs'}`));
  }
  if (o.gone > 0) st.append(tx(' · '), nspan(String(o.gone)), tx(' more not needed'));
  if (o.controls === false) return root;
  const undo = el('button', { cls: 'in-btn in-sm', t: 'change-undo', text: 'Undo' });
  undo.type = 'button';
  undo.addEventListener('click', () => { o.onUndo(); });
  const reset = el('button', { cls: 'in-link', t: 'change-reset', text: 'Reset' });
  reset.type = 'button';
  reset.addEventListener('click', () => { o.onReset(); });
  sr.append(undo, el('span', { cls: 'in-dim', text: counted(o.count, 'change') }), reset);
  return root;
}
