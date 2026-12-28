// The slot timeline of the Review page, as the board plugin-industry-wizard.html draws it (frames slotsPilot and slotsItem). One
// axis over the whole plan and a toggle: "By pilot" gives each pilot a block of slot rows with the jobs the engine placed on them (FJob start
// and end, the pilot from the assignment's characterId), "By item" gives one row per kind of work with one bar per item. Both come from the
// same plan; nothing is estimated here. Without an assignment (no pilot's skills read) the jobs sit with the one pilot there is, or under
// "Your jobs": no pilot is invented. Not in ui/slots.ts: that file is the Jobs page's slot view and its hooks are held against the Jobs board.
import { el } from './dom.js';
import { endOf } from './wizard-plan.js';
import type { FJob, FPlan } from './wizard-plan.js';
import { STAGES } from '../store/stages.js';
import { STAGE_NAME } from './wizard-steps.js';
import { axis } from './axis.js';
import { dateText, lengthText, nodeKeyOf } from './lane.js';
import { poolOfActivity } from '../plan/slots.js';
import type { SlotCount } from '../plan/slots.js';
import { counted } from '../plural.js';

export const HOOKS = ['time-lane', 'slots-by-pilot', 'slots-by-item', 'lane-bar'];
export const CLASSES = ['in-lane', 'in-lane-h', 'in-lab', 'in-seg', 'in-slots', 'in-track', 'in-axis', 'in-tick', 'in-l-al', 'in-r-al', 'in-end', 'in-slot', 'in-slotl', 'in-empty', 'in-tl'];
export const STATES: string[] = [];

export type By = 'pilot' | 'item';
/** `inGame`: all his slots, when `slots` may be cut by the project's limits. */
export interface PilotSlots { id: number; name: string; slots: SlotCount; inGame?: SlotCount }

export interface SlotLaneOpts {
  plan: FPlan;
  names: ReadonlyMap<number, string>;
  /** The pilots of the pool with their slot counts; empty when none could be read. */
  pilots: readonly PilotSlots[];
  /** Now in milliseconds: the end tick carries its calendar date. */
  now: number;
  by: By;
  /** The caller learns the grouping the user picked (to keep it over a redraw). */
  onBy?: (by: By) => void;
}

/** The slot row (0-based) each interval takes when every interval goes to the first row that is free at its start; the input is in any order, the result in the input's order. */
export function packSlots(iv: ReadonlyArray<{ start: number; end: number }>): number[] {
  const order = iv.map((_, i) => i).sort((a, b) => iv[a]!.start - iv[b]!.start || iv[a]!.end - iv[b]!.end);
  const free: number[] = [];
  const row = new Array<number>(iv.length).fill(0);
  for (const i of order) {
    let r = free.findIndex((f) => f <= iv[i]!.start);
    if (r < 0) { r = free.length; free.push(0); }
    free[r] = iv[i]!.end;
    row[i] = r;
  }
  return row;
}

/** The name of the pilot a job belongs to: the pool's name for its character, else the member the engine named, else the one pilot there is; null when none. */
export function pilotOf(j: FJob, pilots: ReadonlyArray<{ id: number; name: string }>): string | null {
  if (j.characterId !== undefined) { const p = pilots.find((x) => x.id === j.characterId); if (p !== undefined) return p.name; }
  if (j.member !== undefined) return j.member;
  return pilots.length === 1 ? pilots[0]!.name : null;
}

export function slotLaneView(o: SlotLaneOpts): HTMLElement {
  const { plan } = o;
  let by = o.by;
  const root = el('section', { cls: 'in-lane', t: 'time-lane' });
  root.setAttribute('aria-label', 'Slot timeline');
  const name = (t: number): string => o.names.get(t) ?? `Type ${t}`;
  const end = endOf(plan);
  const ax = axis(end);
  const pct = (sec: number): number => Math.round((sec / ax.scale) * 10000) / 100;
  const place = (start: number, stop: number): string => `left:${pct(start).toFixed(2)}%;width:${Math.max(0, pct(stop) - pct(start)).toFixed(2)}%`;

  const head = el('div', { cls: 'in-lane-h' });
  const filler = el('span');
  filler.setAttribute('style', 'flex:1');
  const seg = el('span', { cls: 'in-seg' });
  const pick = (t: string, v: By, label: string): HTMLButtonElement => {
    const b = el('button', { t, text: label });
    b.type = 'button';
    b.setAttribute('data-v', v);
    b.addEventListener('click', () => { if (by === v) return; by = v; o.onBy?.(v); draw(); });
    return b;
  };
  const bPilot = pick('slots-by-pilot', 'pilot', 'By pilot');
  const bItem = pick('slots-by-item', 'item', 'By item');
  seg.append(bPilot, bItem);
  head.append(el('span', { cls: 'in-lab', text: 'Slots' }), filler, seg);
  root.append(head);
  let body: HTMLElement | null = null;

  const bar = (stage: string, k: string, start: number, stop: number, title: string): HTMLElement => {
    const b = el('i', { t: 'lane-bar' });
    b.setAttribute('data-k', k);
    b.setAttribute('data-v', stage);
    b.setAttribute('style', place(start, stop));
    b.setAttribute('title', title);
    return b;
  };
  const jobBar = (j: FJob): HTMLElement => bar(j.stage, j.stage === 'hull-assembly' ? 'fuel' : 'rcf', j.start, j.end, `${name(j.typeId)} · ${lengthText(Math.max(0, j.end - j.start))}`);

  function axisRow(g: HTMLElement): void {
    const t = el('div', { cls: 'in-track in-axis' });
    const tick = (cls: string, sec: number, text: string): void => {
      const s = el('span', { cls, text });
      s.setAttribute('style', `left:${pct(sec).toFixed(2)}%`);
      t.append(s);
    };
    tick('in-tick in-l-al', 0, 'day 1');
    tick('in-tick in-end in-r-al', end, `${lengthText(end)} · ${dateText(o.now + end * 1000, o.now)}`);
    g.append(el('span'), t);
  }

  function byPilot(g: HTMLElement): void {
    const known = new Map<string, { name: string; slots: SlotCount | null; all: number; jobs: FJob[] }>();
    for (const p of o.pilots) known.set(`c${p.id}`, { name: p.name, slots: p.slots, all: p.inGame === undefined ? 0 : p.inGame.manufacturing + p.inGame.science + p.inGame.reactions, jobs: [] });
    for (const j of plan.jobs) {
      const nm = pilotOf(j, o.pilots);
      const own = j.characterId !== undefined && known.has(`c${j.characterId}`) ? j.characterId : j.characterId === undefined && j.member === undefined && o.pilots.length === 1 ? o.pilots[0]!.id : null;
      const key = own !== null ? `c${own}` : `n${nm ?? ''}`;
      let g2 = known.get(key);
      if (g2 === undefined) { g2 = { name: nm ?? 'Your jobs', slots: null, all: 0, jobs: [] }; known.set(key, g2); }
      g2.jobs.push(j);
    }
    for (const p of known.values()) {
      const rows: HTMLElement[] = [];
      for (const pool of ['manufacturing', 'science', 'reactions'] as const) {
        const js = p.jobs.filter((j) => poolOfActivity(j.activity) === pool);
        const at = packSlots(js);
        const n = Math.max(p.slots?.[pool] ?? 0, at.length === 0 ? 0 : Math.max(...at) + 1);
        for (let r = 0; r < n; r++) {
          const row = el('div', { cls: 'in-slot' });
          row.append(...js.filter((_, i) => at[i] === r).map(jobBar));
          rows.push(row);
        }
      }
      // Jobs of no pool (an unknown activity) get one row of their own, so none is dropped.
      const other = p.jobs.filter((j) => poolOfActivity(j.activity) === null);
      if (other.length > 0) { const at = packSlots(other); for (let r = 0; r <= Math.max(...at); r++) { const row = el('div', { cls: 'in-slot' }); row.append(...other.filter((_, i) => at[i] === r).map(jobBar)); rows.push(row); } }
      if (rows.length === 0) continue;
      const lab = el('span', { cls: 'in-slotl', text: `${p.name} · ${rows.length < p.all ? `${rows.length}/` : ''}${counted(Math.max(rows.length, p.all), 'slot')}` });
      if (rows.length < p.all) lab.setAttribute('title', `Project limit: ${rows.length} of ${counted(p.all, 'slot')}`);
      lab.setAttribute('style', `grid-row:span ${rows.length}`);
      g.append(lab, ...rows.flatMap((r) => [r]));
    }
  }

  function byItem(g: HTMLElement): void {
    for (const st of STAGES) {
      const js = plan.jobs.filter((j) => j.stage === st);
      if (js.length === 0 && st !== 'reactions') continue;
      const spans = new Map<string, { typeId: number; start: number; end: number; jobs: number }>();
      for (const j of js) {
        const k = nodeKeyOf(j);
        const s = spans.get(k);
        if (s === undefined) spans.set(k, { typeId: j.typeId, start: j.start, end: j.end, jobs: 1 });
        else { s.start = Math.min(s.start, j.start); s.end = Math.max(s.end, j.end); s.jobs += 1; }
      }
      const label = st === 'hull-assembly' ? [...new Set(js.map((j) => name(j.typeId)))].join(', ') : STAGE_NAME[st];
      const row = el('div', { cls: 'in-slot' });
      row.setAttribute('style', 'height:10px');
      if (js.length === 0) {
        const e = el('span', { cls: 'in-empty', text: 'Bought, no reaction jobs' });
        e.setAttribute('style', 'line-height:10px');
        row.append(e);
      }
      for (const s of spans.values()) row.append(bar(st, st === 'hull-assembly' ? 'fuel' : 'rcf', s.start, s.end, `${name(s.typeId)} · ${counted(s.jobs, 'job')} · ${lengthText(Math.max(0, s.end - s.start))}`));
      g.append(el('span', { cls: 'in-slotl', text: label }), row);
    }
  }

  function draw(): void {
    bPilot.setAttribute('aria-pressed', by === 'pilot' ? 'true' : 'false');
    bItem.setAttribute('aria-pressed', by === 'item' ? 'true' : 'false');
    if (body !== null) body.remove();
    body = el('div');
    if (plan.jobs.length === 0) {
      body.append(el('p', { cls: 'in-tl', text: 'No jobs in this plan: everything is bought or in stock.' }));
    } else {
      body.className = 'in-slots';
      axisRow(body);
      if (by === 'pilot') byPilot(body); else byItem(body);
    }
    root.append(body);
  }
  draw();
  return root;
}
