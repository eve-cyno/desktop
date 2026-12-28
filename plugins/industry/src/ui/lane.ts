// The one time lane of Build or buy, as the board plugin-industry-wizard.html draws it (frames of the lane): the whole plan on one
// axis, always visible. One row for the jobs that set the date (the engine's critical path: it steps back through what a job needs and through the job before it in its slot) and one row per kind
// of work, a labelled bar per item of the plan (a kind, or the selected row, with more than 4 bars starts closed, as one line with a strip). A click on a bar selects its row of the table; the selected row lights its jobs (one bar per job
// in an extra row, one for jobs with the same start and end) and says so when it is bought. The "was N d" is the previous drawn plan's end. It replaces the per-item Time view (gantt.ts).
// The bars come from the engine's own jobs (FJob start and end); nothing is estimated here. Every hook, class and state is declared below;
// test/design.test.ts holds them against the board. No HTML strings.
import { el } from './dom.js';
import { endOf } from './wizard-plan.js';
import type { FJob, FPlan } from './wizard-plan.js';
import { dur } from './slots.js';
import { axis, daysTick, hoursTick } from './axis.js';
import { counted } from '../plural.js';

export const HOOKS = ['time-lane', 'lane-bar'];
export const CLASSES = ['in-lane', 'in-lrow', 'in-ll', 'in-track', 'in-axis', 'in-tick', 'in-l-al', 'in-r-al', 'in-end', 'in-barc', 'in-empty', 'in-was', 'in-note', 'in-btn', 'in-xp'];
export const STATES: string[] = [];

const D = 86_400;
/** A row with more bars than this starts closed. */
const FOLD = 4;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface LaneOpts {
  plan: FPlan;
  /** Type names; a type with none reads "Type <id>". */
  names: ReadonlyMap<number, string>;
  /** Now in milliseconds: the end tick carries its calendar date. */
  now: number;
  /** The node key of the selected row, or null. */
  selected: string | null;
  /** The rows the player opened: a group by its name, the selected row by its node key. The caller keeps it over a redraw; an expander click writes it. */
  open: Set<string>;
  /** The previous drawn plan's end in seconds, shown as "was N d" when it differs from this plan's; null when there is none. */
  was: number | null;
  /** A click on a bar: the node key of its row. */
  onSelect: (key: string) => void;
}

/** The node key a job belongs to: the one `read` mapped, else its type and activity. */
export const nodeKeyOf = (j: FJob): string => j.node ?? `${j.typeId}:${j.activity}`;

interface Span { key: string; typeId: number; activity: number; start: number; end: number; jobs: number }

/** One span per node key, in order of first start: the first job's start to the last job's end. */
function spansOf(js: readonly FJob[]): Span[] {
  const by = new Map<string, Span>();
  for (const j of js) {
    const k = nodeKeyOf(j);
    const s = by.get(k);
    if (s === undefined) by.set(k, { key: k, typeId: j.typeId, activity: j.activity, start: j.start, end: j.end, jobs: 1 });
    else { s.start = Math.min(s.start, j.start); s.end = Math.max(s.end, j.end); s.jobs += 1; }
  }
  return [...by.values()].sort((a, b) => a.start - b.start || a.end - b.end);
}

/** "88 d" for two days and more, else the hour or minute form. */
export const lengthText = (sec: number): string => (sec >= 2 * D ? `${Math.round(sec / D)} d` : dur(sec));
/** "2 Apr"; with the year ("2 Apr 2028") when `nowMs` is given and the date's UTC year is another. */
export const dateText = (ms: number, nowMs?: number): string => {
  const d = new Date(ms);
  const other = nowMs !== undefined && d.getUTCFullYear() !== new Date(nowMs).getUTCFullYear();
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]!}${other ? ` ${d.getUTCFullYear()}` : ''}`;
};

export function laneView(o: LaneOpts): HTMLElement {
  const { plan } = o;
  const root = el('section', { cls: 'in-lane', t: 'time-lane' });
  root.setAttribute('aria-label', 'Time lane');
  const name = (t: number): string => o.names.get(t) ?? `Type ${t}`;
  const end = endOf(plan);
  if (plan.jobs.length === 0) {
    const r = el('div', { cls: 'in-lrow' });
    const tr = el('div', { cls: 'in-track' });
    tr.append(el('span', { cls: 'in-empty', text: 'No jobs in this plan: everything is bought or in stock.' }));
    r.append(el('span', { cls: 'in-ll', text: 'Time' }), tr);
    root.append(r);
    return root;
  }
  const ax = axis(end);
  const pct = (sec: number): number => Math.round((sec / ax.scale) * 10000) / 100;
  const chain = new Set(plan.criticalPath);
  const critNodes = new Set(plan.jobs.filter((j) => j.id !== undefined && chain.has(j.id)).map(nodeKeyOf));

  // Axis row: today, two inner ticks, the end with its date; the label carries "was N d" when the previous drawn plan ended elsewhere.
  const axRow = el('div', { cls: 'in-lrow' });
  const lab = el('span', { cls: 'in-ll', text: 'Time' });
  if (o.was !== null && lengthText(o.was) !== lengthText(end)) lab.append(document.createTextNode(' '), el('span', { cls: 'in-was', text: `was ${lengthText(o.was)}` }));
  const axT = el('div', { cls: 'in-track in-axis' });
  const tick = (cls: string, sec: number, text: string): void => {
    const t = el('span', { cls, text });
    t.setAttribute('style', `left:${pct(sec).toFixed(2)}%`);
    axT.append(t);
  };
  tick('in-tick in-l-al', 0, 'today');
  for (const i of [2, 4]) {
    const t = ax.ticks[i]!;
    if (pct(end) - pct(t) >= 14) tick('in-tick', t, ax.hours ? hoursTick(t, ax) : `${daysTick(t)} d`);
  }
  // The end label grows from its time to the left; near the start of the axis it has no room there, so it grows to the right.
  tick(`in-tick in-end ${pct(end) < 50 ? 'in-l-al' : 'in-r-al'}`, end, `${lengthText(end)} · ${dateText(o.now + end * 1000, o.now)}`);
  axRow.append(lab, axT);
  root.append(axRow);

  const place = (s: { start: number; end: number }): string => `--l:${pct(s.start).toFixed(2)};--w:${Math.max(0, pct(s.end) - pct(s.start)).toFixed(2)}`;
  const bar = (s: { key: string; typeId: number; start: number; end: number }, k: string, label: string, title: string, crit: boolean, lit: boolean): HTMLElement => {
    const b = el('button', { cls: 'in-barc', t: 'lane-bar', text: label });
    b.setAttribute('type', 'button');
    b.setAttribute('data-k', k);
    b.setAttribute('data-v', s.key);
    // Where the bar is on the axis (percent) and how many letters its label has: main.css places it and keeps two bars off each other.
    b.setAttribute('style', `${place(s)};--n:${label.length}`);
    b.setAttribute('title', title);
    b.setAttribute('aria-label', title);
    b.setAttribute('aria-pressed', lit ? 'true' : 'false');
    if (crit) b.setAttribute('data-crit', '1');
    b.addEventListener('click', () => o.onSelect(s.key));
    return b;
  };
  const depth = new Map(plan.nodes.map((n) => [n.key, n.depth]));
  const kindOf = (s: { key: string; activity: number }): string => (s.activity === 11 ? 'rx' : depth.get(s.key) === 0 ? 'hull' : 'cap');
  const dayRange = (s: { start: number; end: number }): string => `day ${Math.round(s.start / D)} to ${Math.round(s.end / D)}`;
  const itemBar = (s: Span, crit: boolean): HTMLElement => {
    const nm = name(s.typeId);
    const len = s.end - s.start;
    return bar(s, kindOf(s), len > 0 ? `${nm} · ${lengthText(len)}` : nm, `${nm} · ${counted(s.jobs, 'job')} · ${dayRange(s)}`, crit, o.selected === s.key);
  };
  /** `full`: the label goes into its title as well, for a label that can be longer than its column. */
  const row = (label: string, bars: HTMLElement[], full = false): void => {
    if (bars.length === 0) return;
    const r = el('div', { cls: 'in-lrow' });
    const t = el('div', { cls: 'in-track' });
    t.append(...bars);
    const l = el('span', { cls: 'in-ll', text: label });
    if (full) l.setAttribute('title', label);
    r.append(l, t);
    root.append(r);
  };

  // Where the jobs of a group run: one piece per time span and kind, jobs that touch or overlap joined. The hull comes last, so it stays on top.
  const strip = (js: readonly FJob[]): HTMLElement[] => ['rx', 'cap', 'hull'].flatMap((k) => {
    const spans: Array<{ start: number; end: number }> = [];
    for (const j of js.filter((x) => kindOf({ key: nodeKeyOf(x), activity: x.activity }) === k).sort((a, b) => a.start - b.start)) {
      const last = spans[spans.length - 1];
      if (last !== undefined && j.start <= last.end) last.end = Math.max(last.end, j.end);
      else spans.push({ start: j.start, end: j.end });
    }
    return spans.map((s) => {
      const i = el('i');
      i.setAttribute('data-k', k);
      i.setAttribute('aria-hidden', 'true');
      i.setAttribute('style', place(s));
      return i;
    });
  });
  // A row of bars that can fold: its bars, or past FOLD bars an expander and, while closed, the strip of its jobs. `id` names it in the open set. A click
  // redraws this row only, so the button keeps the focus. `full`: as in `row`.
  const fold = (id: string, name: string, label: string, count: number, bars: () => HTMLElement[], js: readonly FJob[], full = false): void => {
    if (count <= FOLD) return row(label, bars(), full);
    const r = el('div', { cls: 'in-lrow' });
    const t = el('div', { cls: 'in-track' });
    const x = el('button', { cls: 'in-btn in-xp' });
    x.setAttribute('type', 'button');
    x.setAttribute('data-id', id);
    const draw = (): void => {
      const isOpen = o.open.has(id);
      x.textContent = isOpen ? '▾' : '▸';
      x.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      x.setAttribute('aria-label', `${isOpen ? 'Hide' : 'Show'} items of ${name}`);
      t.replaceChildren(...(isOpen ? bars() : strip(js)));
    };
    x.addEventListener('click', () => {
      if (!o.open.delete(id)) o.open.add(id);
      draw();
    });
    const l = el('span', { cls: 'in-ll' });
    l.append(x, document.createTextNode(label));
    if (full) l.setAttribute('title', label);
    r.append(l, t);
    root.append(r);
    draw();
  };
  // A kind of work.
  const group = (name: string, js: readonly FJob[]): void => {
    const spans = spansOf(js);
    fold(name, name, `${name} · ${counted(js.length, 'job')}`, spans.length, () => spans.map((s) => itemBar(s, critNodes.has(s.key))), js);
  };

  // The critical path's nodes, each bar spanning its critical jobs.
  const onChain = plan.jobs.filter((j) => j.id !== undefined && chain.has(j.id));
  row('Sets the date', spansOf(onChain).map((s) => itemBar(s, true)));
  const kinds: Array<[string, (j: FJob) => boolean]> = [['Reactions', (j) => j.activity === 11], ['Invention', (j) => j.activity === 8], ['Manufacturing', (j) => j.activity !== 11 && j.activity !== 8]];
  for (const [name, test] of kinds) group(name, plan.jobs.filter(test));

  // The selected row: its jobs one by one, and a note when it has none on the lane.
  if (o.selected !== null) {
    const node = plan.nodes.find((n) => n.key === o.selected);
    const mine = plan.jobs.filter((j) => nodeKeyOf(j) === o.selected);
    const nm = mine[0] !== undefined ? name(mine[0].typeId) : node !== undefined ? name(node.typeId) : null;
    if (mine.length > 0) {
      // Jobs of one kind with the same start and end are one bar; its title says how many, so no job drops out of sight.
      const same = new Map<string, FJob[]>();
      for (const j of mine) {
        const k = `${j.activity}:${j.start}:${j.end}`;
        same.set(k, [...(same.get(k) ?? []), j]);
      }
      const bars = (): HTMLElement[] => [...same.values()].map((js) => {
        const j = js[0]!;
        const many = js.length > 1 ? `${counted(js.length, 'job')} · ` : '';
        return bar({ key: o.selected!, typeId: j.typeId, start: j.start, end: j.end }, kindOf({ key: o.selected!, activity: j.activity }),
          '', `${name(j.typeId)} · ${many}${lengthText(Math.max(0, j.end - j.start))} · ${dayRange(j)}`, js.some((x) => x.id !== undefined && chain.has(x.id)), true);
      });
      const who = nm ?? 'Selected';
      // Its open state is kept by the node key, which no group name can be.
      fold(o.selected, who, `${who} · ${counted(mine.length, 'job')}`, same.size, bars, mine, true);
    } else if (nm !== null) {
      root.append(el('p', { cls: 'in-note', text: `${nm} is bought, so it has no jobs on the lane.` }));
    }
  }
  return root;
}
