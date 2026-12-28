// The Pace and Longest job selector of Build or buy, as the board draws it (hooks pace-pick, maxjob-pick, maxjob-custom,
// custom-value, custom-unit). Fewest jobs is the 30-day cap; Fastest is the choice whose plan ends first, which only the plans tell (
// with full slots a day is not always it), so m1.ts works it out on a press; the longest-job presets are the five caps of the old
// Assumptions row (LJ) and Custom takes whole hours from 1 h to 30 d. Each button says how many jobs the plan would then have, counted from
// the plan's own job rows (jobsAtCap); the pressed ones say how many the drawn plan has. The days are the engine's and show once a plan is worked out for that cap. A cap of null is the 30 days.
import { el } from './dom.js';
import { LJ, hoursOf } from './assume-rows.js';
import { THIRTY_DAYS_S, jobsAtCap } from '../plan/longest.js';
import type { JobRow } from '../plan/longest.js';
import { counted } from '../plural.js';
import { lengthText } from './lane.js';

export const HOOKS = ['pace', 'pace-pick', 'maxjob-pick', 'maxjob-custom', 'custom-value', 'custom-unit'];
export const CLASSES = ['in-pace', 'in-pgrp', 'in-lab', 'in-seg', 'in-sj', 'in-cust', 'in-cust-row', 'in-pacehelp'];
export const STATES: string[] = [];

const DAY = 86_400;
export const PACE_HELP = 'Fewest jobs keeps every job as long as the game allows; Fastest tries each Longest job choice and takes the one that ends first.';
export interface PaceOpts {
  rows: readonly JobRow[] | null; cap: number | null; onCap: (cap: number | null) => void;
  /** Fastest was pressed: the caller works out which Longest job ends first. */
  onFastest: () => void;
  /** The drawn plan is the one Fastest found: its button says which Longest job that is. */
  fastest?: boolean;
  /** What the search for Fastest is doing or why it found nothing, in place of the help text. */
  status?: string;
  /** The end of the plan worked out at the current cap, in seconds: the days the pressed Pace button shows (the other cap's days are not known without planning it). */
  endS?: number;
  /** The jobs of that plan, for the buttons of the current cap; without it they are counted like the others. */
  jobs?: number;
  /** The counts worked out from `rows` are estimates: the pilots have different skills. */
  about?: boolean;
}

export function paceView(o: PaceOpts): HTMLElement {
  const cap = o.cap ?? THIRTY_DAYS_S;
  const isPreset = LJ.some((p) => p.cap === cap);
  const jobsText = (c: number): string => (o.rows === null ? '' : c === cap && o.jobs !== undefined ? counted(o.jobs, 'job')
    : `${o.about === true ? 'about ' : ''}${counted(jobsAtCap(o.rows, c).jobs, 'job')}`);
  // The days only for the cap the plan was worked out at.
  const paceText = (c: number): string => { const j = jobsText(c); return c === cap && o.endS !== undefined && o.endS > 0 ? (j === '' ? lengthText(o.endS) : `${j} · ${lengthText(o.endS)}`) : j; };
  const seg = (cls: string): HTMLElement => { const s = el('div', { cls }); return s; };
  const btn = (t: string, v: string | null, name: string, small: string | HTMLElement, pressed: boolean, on: () => void): HTMLElement => {
    const b = el('button', { t });
    b.type = 'button';
    if (v !== null) b.setAttribute('data-v', v);
    b.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    const sm = el('small');
    if (typeof small === 'string') sm.textContent = small; else sm.append(small);
    b.append(document.createTextNode(name), sm);
    b.addEventListener('click', on);
    return b;
  };
  const root = el('div', { cls: 'in-pace', t: 'pace' });

  const g1 = el('span', { cls: 'in-pgrp' });
  const s1 = seg('in-seg');
  s1.append(
    btn('pace-pick', 'few', 'Fewest jobs', paceText(THIRTY_DAYS_S), cap === THIRTY_DAYS_S, () => { o.onCap(THIRTY_DAYS_S); }),
    btn('pace-pick', 'fast', 'Fastest', o.fastest === true ? `Longest job ${cap % DAY === 0 ? `${cap / DAY} d` : lengthText(cap)} · ${paceText(cap)}` : 'ends first', o.fastest === true, o.onFastest));
  g1.append(el('span', { cls: 'in-lab', text: 'Pace' }), s1);

  let customOpen = !isPreset;
  const cust = el('span', { cls: 'in-cust' });
  const g2 = el('span', { cls: 'in-pgrp' });
  const s2 = el('span', { cls: 'in-seg' });
  const presets = LJ.map((p) => {
    const small = el('span', { cls: 'in-sj', text: jobsText(p.cap) === '' ? '' : ` · ${jobsText(p.cap)}` });
    return btn('maxjob-pick', String(p.cap / DAY), `${p.cap / DAY} d`, small, p.cap === cap, () => { o.onCap(p.cap); });
  });
  const customBtn = btn('maxjob-custom', null, 'Custom', '1 h to 30 d', customOpen, () => {
    customOpen = true;
    cust.hidden = false;
    customBtn.setAttribute('aria-pressed', 'true');
    for (const b of presets) b.setAttribute('aria-pressed', 'false');
  });
  s2.append(...presets, customBtn);
  g2.append(el('span', { cls: 'in-lab', text: 'Longest job' }), s2);

  const row = el('span', { cls: 'in-cust-row' });
  const val = el('input', { t: 'custom-value' });
  val.setAttribute('aria-label', 'Longest job');
  val.setAttribute('inputmode', 'decimal');
  const wholeDays = cap % DAY === 0;
  val.value = String(wholeDays ? cap / DAY : Math.round((cap / 3600) * 10) / 10);
  const unit = el('select', { t: 'custom-unit' });
  unit.setAttribute('aria-label', 'Unit');
  for (const u of ['d', 'h']) { const op = el('option', { text: u }); op.setAttribute('value', u); unit.append(op); }
  unit.value = wholeDays ? 'd' : 'h';
  const commit = (): void => {
    const n = Number(val.value.replace(',', '.'));
    if (!Number.isFinite(n)) return;
    const hours = unit.value === 'd' ? n * 24 : n;
    const h = Number.isInteger(hours) ? hoursOf(String(hours)) : null;
    if (h !== null) o.onCap(h * 3600);
  };
  val.addEventListener('change', commit);
  unit.addEventListener('change', commit);
  row.append(val, unit);
  cust.append(row);
  cust.hidden = !customOpen;

  root.append(g1, g2, cust, el('span', { cls: 'in-pacehelp', text: o.status ?? PACE_HELP }));
  return root;
}
