// The Timeline view of the Jobs page, as the board plugin-industry-jobs.html draws it (states "Timeline, critical path, slack,
// finish", "Ishtar T2 timeline", "Narrow pane (420 px)"): the plan's nodes grouped by stage (Invention, PI, Reactions, Components,
// Capital components, Hull assembly, then Delivered; a stage with no node is not shown), one row per node with a job still open.
//
// The groups, the job states, the critical path and the slack come from the runner's Track answer; its slack counts each character's job slots,
// a busy one from the time it frees, and a job with no character or unknown slots as having a free one (engine 2.5.0; the slack note says so).
// The bars, the finish estimate and the critical path's remaining time come from the live plan (track/live.ts): the Plan call
// on the Track answer's replanBase that a re-plan and Assist make too, so they are the schedule as it would be re-planned now, and the
// project card and Assist name the same finish (result.ts shownFinish). The slack and the
// critical flags stay Track's and may not add up to that finish; the slack note says so. Track's own plan is the basis plan and is never drawn. The live plan's jobs' start and end are slot-aware and
// in seconds after its `at`. A node's bar runs from the earliest start to the latest end of its live-plan jobs, and a running or ready job
// holds its bar from now to its ESI end; with no live plan the rows have no bars. The axis spans the later of the finish and the bar
// ends, so no bar is cut. When Track's schedule names jobs whose finish it cannot know (finishUnknownBy), the finish and the critical path
// are lower bounds and read "at least". Only nodes with jobs are drawn: a
// buy node (kind "leaf") or a node with no jobIds forms no group. A job node without a stage (other manufacturing) is drawn with
// Components. Dates are EVE time (UTC). Pins come with Assist.
// Every hook, class and state is declared below; test/design.test.ts holds them against the board. No HTML strings.
import { atLeastText, shownFinish } from '../track/result.js';
import { el } from './dom.js';
import { list, num, rec, span, str } from './m7.js';
import { dur } from './slots.js';
import { kindVariant } from './item.js';
import type { ItemCellOptions } from './item.js';
import { counted } from '../plural.js';
import { axis, hoursTick } from './axis.js';

export const HOOKS = ['timeline', 'tl-axis', 'tl-group', 'tl-row', 'tl-bar', 'tl-critical', 'tl-text', 'slack', 'finish-estimate', 'critical-path', 'slack-note', 'job-state'];
export const CLASSES = ['in-tl', 'in-tl-row', 'in-tl-ax', 'in-ticks', 'in-tlg', 'in-tl-l', 'in-name', 'in-dim', 'in-chip', 'in-track', 'in-tb', 'in-tl-txt', 'in-tl-line',
  'in-leg', 'in-fin', 'in-note', 'in-jn'];
export const STATES = ['blocked'];

export interface TimelineDeps {
  /** The runner's Track answer of the project. */
  result: Record<string, unknown>;
  /** The live plan (track/live.ts) and the time it was computed at (ms; its times are seconds after it); null draws no bars. */
  live: { plan: Record<string, unknown>; at: number } | null;
  nowMs: number;
  /** The run's own `now` (ms): without a live plan the finish is Track's schedule, which counts from it. Defaults to `nowMs`. */
  asOf?: number;
  /** The Jobs page's item cell: its icon loader and clipboard. */
  item?: (o: ItemCellOptions) => HTMLElement;
}

const STAGES: ReadonlyArray<readonly [string, string]> = [['invention', 'Invention'], ['pi', 'PI'], ['reactions', 'Reactions'], ['components', 'Components'],
  ['capital-components', 'Capital components'], ['hull-assembly', 'Hull assembly']];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const OPEN = (s: string): boolean => s !== 'delivered' && s !== 'cancelled';

interface Node { key: string; name: string; stage: string; typeId: number | null; kind: string }
interface TJob { id: string; state: string; slack: number | null; critical: boolean; endAt: number | null }

const jobs = (n: number): string => counted(n, 'job');
const nodeOf = (jobId: string): string => jobId.split(':').slice(0, 2).join(':');

/** The tl-row board markup for one node: the name and detail, the bar, the dates and slack twice (wide and narrow). */
function row(n: Node, js: TJob[], bar: { start: number; end: number }, pct: (v: number) => number, dstr: (sec: number) => string, item: TimelineDeps['item']): HTMLElement {
  const r = el('div', { cls: 'in-tl-row', t: 'tl-row' });
  r.setAttribute('data-id', n.key);
  const open = js.filter((j) => OPEN(j.state));
  const kind = open.some((j) => j.state === 'running' || j.state === 'ready') ? 'run' : open.some((j) => j.state === 'blocked') ? 'blocked' : 'plan';
  const crit = js.some((j) => j.critical);
  const counts = (['running', 'ready', 'delivered'] as const).map((s) => [s, js.filter((j) => j.state === s).length] as const).filter(([, c]) => c > 0);
  const detail = `${jobs(js.filter((j) => j.state !== 'cancelled').length)}${counts.length === 0 ? '' : `: ${counts.map(([s, c]) => `${c} ${s}`).join(', ')}`}`;
  const l = el('div', { cls: 'in-tl-l' });
  const dim = el('span', { cls: 'in-dim', text: detail });
  if (kind === 'blocked') {
    const c = el('span', { cls: 'in-chip', t: 'job-state', text: 'Blocked' });
    c.setAttribute('data-s', 'blocked');
    dim.append(document.createTextNode(' '), c);
  }
  const name = el('span', { cls: 'in-name', text: n.name });
  l.append(item === undefined || n.typeId === null ? name : item({ typeId: n.typeId, name: n.name, variant: kindVariant(n.kind), nameEl: name }), dim);
  const track = el('div', { cls: 'in-track' });
  const b = el('i', { cls: 'in-tb', t: crit ? 'tl-critical' : 'tl-bar' });
  b.setAttribute('data-id', n.key);
  if (kind === 'run') b.setAttribute('data-k', 'run');
  else if (kind === 'blocked') b.setAttribute('data-k', 'blocked');
  else b.setAttribute('data-k', 'plan');
  if (crit) b.setAttribute('data-crit', '1');
  b.setAttribute('style', `left:${pct(bar.start)}%;width:${pct(bar.end - bar.start)}%`);
  track.append(b);
  const slacks = open.map((j) => j.slack).filter((s): s is number => s !== null);
  const sl = crit ? 'critical path' : slacks.length === 0 ? '' : `slack ${dur(Math.min(...slacks))}`;
  const dates = `${dstr(bar.start)} to ${dstr(bar.end)}`;
  const txt = el('div', { cls: 'in-tl-txt', t: 'slack' });
  txt.append(el('span', { text: dates }), el('span', { text: sl }));
  const line = el('div', { cls: 'in-tl-line', t: 'tl-text' });
  line.append(el('span', { text: dates }), el('span', { text: sl }));
  r.append(l, track, txt, line);
  return r;
}

/** The timeline, its legend, the finish line and the slack note, board order. */
export function timelineView(d: TimelineDeps): HTMLElement[] {
  const plan = rec(d.result.plan);
  const nodes: Node[] = list(plan.nodes).map(rec)
    .filter((n) => n.kind !== 'leaf' && n.kind !== 'buy' && list(n.jobIds).length > 0)
    .map((n) => ({ key: str(n.key) ?? '', name: str(n.name) ?? '', stage: str(n.stage) ?? '', typeId: num(n.typeId), kind: str(n.kind) ?? '' })).filter((n) => n.key !== '');
  const tjobs: TJob[] = list(d.result.jobs).map(rec).map((j) => ({
    id: str(j.id) ?? '', state: str(j.state) ?? 'planned', slack: num(j.slack), critical: j.critical === true, endAt: num(j.endAt),
  })).filter((j) => j.id !== '');
  const byNode = new Map<string, TJob[]>();
  for (const j of tjobs) { const k = nodeOf(j.id); byNode.set(k, [...(byNode.get(k) ?? []), j]); }

  // Seconds from now: the live plan's times are seconds after its `at`.
  const live = rec(d.live?.plan);
  const shift = d.live === null ? 0 : (d.live.at - d.nowMs) / 1000;
  const slotBy = new Map<string, Array<{ start: number; end: number }>>();
  for (const j of list(live.jobs).map(rec)) {
    const id = str(j.id), s = num(j.start), e = num(j.end);
    if (id === null || s === null || e === null) continue;
    const k = nodeOf(id);
    slotBy.set(k, [...(slotBy.get(k) ?? []), { start: Math.max(0, s + shift), end: Math.max(0, e + shift) }]);
  }
  const bars = new Map<string, { start: number; end: number }>();
  for (const n of nodes) {
    const parts = [...(slotBy.get(n.key) ?? [])];
    for (const j of byNode.get(n.key) ?? []) {
      if (j.state === 'running' || j.state === 'ready') parts.push({ start: 0, end: Math.max(0, ((j.endAt ?? d.nowMs) - d.nowMs) / 1000) });
    }
    bars.set(n.key, parts.length === 0 ? { start: 0, end: 0 } : { start: Math.min(...parts.map((p) => p.start)), end: Math.max(...parts.map((p) => p.end)) });
  }
  // The finish in seconds from now, the critical path's, the card's and Assist's; it shrinks as the live plan (or a stale run) ages.
  const shown = shownFinish(d.result, d.live, d.nowMs, d.asOf);
  const finish = shown?.seconds ?? null;
  // Whole-minute, whole-hour or whole-day ticks with the scale rounded up to six of them (ui/axis.ts), so no date repeats under six days.
  const ta = axis(Math.max(1, finish ?? 0, ...[...bars.values()].map((b) => b.end)));
  const total = ta.scale;
  const pct = (v: number): number => Math.round(v / total * 1000) / 10;
  const date = (sec: number): Date => new Date(d.nowMs + sec * 1000);
  // A date in another UTC year than Day 0's names its year.
  const dstr = (sec: number): string => { const t = date(sec); return `${MONTHS[t.getUTCMonth()]} ${t.getUTCDate()}${t.getUTCFullYear() === new Date(d.nowMs).getUTCFullYear() ? '' : `, ${t.getUTCFullYear()}`}`; };
  const pad = (v: number): string => String(v).padStart(2, '0');

  const tl = el('div', { cls: 'in-tl', t: 'timeline' });
  const ax = el('div', { cls: 'in-tl-row in-tl-ax', t: 'tl-axis' });
  const ticks = el('div', { cls: 'in-ticks' });
  // A day axis names the dates (the board); an hour axis counts from Day 0, which the first cell dates.
  for (const t of ta.ticks) ticks.append(el('span', { text: ta.hours ? hoursTick(t, ta) : dstr(t) }));
  const now = date(0);
  ax.append(el('span', { text: `Day 0 = ${dstr(0)} ${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}` }), ticks, el('span', { text: 'slack' }));
  tl.append(ax);
  const stageOf = (n: Node): string => (STAGES.some(([id]) => id === n.stage) ? n.stage : 'components');
  const counted = (js: TJob[]): [number, number] => { const c = js.filter((j) => j.state !== 'cancelled'); return [c.filter((j) => j.state === 'delivered').length, c.length]; };
  for (const [id, label] of STAGES) {
    const ns = nodes.filter((n) => stageOf(n) === id);
    if (ns.length === 0) continue;
    const [done, all] = counted(ns.flatMap((n) => byNode.get(n.key) ?? []));
    const g = el('div', { cls: 'in-tlg', t: 'tl-group' });
    g.setAttribute('data-id', id);
    g.append(el('b', { text: label }), el('span', { text: `${done} of ${jobs(all)} delivered` }));
    tl.append(g);
    const open = ns.filter((n) => (byNode.get(n.key) ?? []).some((j) => OPEN(j.state)));
    for (const n of open) tl.append(row(n, byNode.get(n.key) ?? [], bars.get(n.key)!, pct, dstr, d.item));
    if (open.length === 0) {
      const r = el('div', { cls: 'in-tl-row' });
      r.append(el('span', { cls: 'in-dim', text: 'All delivered; nothing left to schedule' }));
      tl.append(r);
    }
  }
  const [done, all] = counted(tjobs);
  const g = el('div', { cls: 'in-tlg', t: 'tl-group' });
  g.setAttribute('data-id', 'delivered');
  g.append(el('b', { text: 'Delivered' }), el('span', { text: `${done} of ${jobs(all)}` }));
  tl.append(g);

  const leg = el('div', { cls: 'in-leg' });
  for (const [k, text] of [['run', 'Running or ready'], ['blocked', 'Blocked'], ['plan', 'Planned'], ['pin', 'Pinned']] as const) {
    const i = el('i');
    if (k === 'run') i.setAttribute('data-k', 'run');
    else if (k === 'blocked') i.setAttribute('data-k', 'blocked');
    else if (k === 'plan') i.setAttribute('data-k', 'plan');
    else i.setAttribute('data-k', 'pin');
    const s = el('span');
    s.append(i, document.createTextNode(text));
    leg.append(s);
  }
  const ci = el('i');
  ci.setAttribute('data-k', 'run');
  ci.setAttribute('data-crit', '1');
  const cs = el('span');
  cs.append(ci, document.createTextNode('Critical path'));
  leg.append(cs);

  const fin = el('div', { cls: 'in-fin' });
  const fe = el('span', { t: 'finish-estimate' });
  const atLeast = atLeastText(shown?.atLeast);
  fe.append(document.createTextNode(`Finish estimate ${finish === null ? '' : atLeast}`), el('b', { text: finish === null ? 'unknown' : dstr(finish) }));
  const cp = finish === null ? 'Critical path unknown' : finish <= 0 ? 'Critical path overdue' : `Critical path ${atLeast}${span(finish)} remaining`;
  fin.append(fe, el('span', { t: 'critical-path', text: cp }));
  return [tl, leg, fin,
    el('p', { cls: 'in-note in-jn', t: 'slack-note', text: "Slack counts each character's job slots, and a busy slot from the time it frees. A job with no character, or whose character's slots are unknown, is counted as if it had a free slot. The bars and the finish are the schedule as it would be re-planned now. Slack and the critical path marks are the tracker's own and may not add up to that finish." })];
}
