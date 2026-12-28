// The Jobs view of one project, as the board plugin-industry-jobs.html draws it: the running ESI jobs of the counted characters, folded
// into lines and matched against the plans (a job a plan links shows the project; any other job still uses a slot), the ask dialog that pairs a plan
// step with one of several ESI jobs, and the list of jobs the plan carried over when it was recomputed. The Slots tab (slots.ts) is
// selected on open; the Timeline tab (timeline.ts) is drawn on the live plan (track/live.ts). Reads come from the runner (Track answer, asks, carried) and from Assets (the jobs); nothing here marks a job started.
// Every hook, class and state is declared below; test/design.test.ts holds them against the board. No HTML strings.
import { aging, setText } from './ages.js';
import type { AssetsSource } from '../assets/client.js';
import type { JobRow, UnavailableState } from '../assets/types.js';
import type { Store } from '../store/store.js';
import { markCarried } from '../track/facts.js';
import type { TrackAsk } from '../track/facts.js';
import type { CarriedJob, Runner } from '../track/runner.js';
import { el } from './dom.js';
import { projNav } from './proj-nav.js';
import type { ProjPage } from './proj-nav.js';
import { legalFooter } from './legal.js';
import * as m7 from './m7.js';
import { agesBlock, list, num, officialNotice, pageNotice, rebaselineNotice, recomputeOffer, rec } from './m7.js';
import { dur, slotsView } from './slots.js';
import * as slots from './slots.js';
import { timelineView } from './timeline.js';
import * as assist from './assist.js';
import { assistPane, badge as assistBadge, idOf } from './assist.js';
import type { AiFlipRow } from './assist.js';
import type { Proposals, ProposalsResult } from '../track/propose.js';
import type { ReplanResult } from '../track/replan.js';
import type { LivePlanResult } from '../track/live.js';
import { ACCEPT_STALE } from '../track/accept.js';
import type { AssistPin } from '../plan/assist.js';
import * as timeline from './timeline.js';
import { btn, chip, msg, plainError, savedErrText as errText } from './wizard-steps.js';
import { IconLoader, activityVariant, bootIconPort, itemCell, kindVariant } from './item.js';
import type { ItemCellOptions } from './item.js';
import { placeOf } from './materials.js';
import { counted } from '../plural.js';

export const HOOKS = ['bar', 'back', 'job-head', 'job-count', 'view-tab', 'job-filter', 'job-row', 'job-name', 'job-char', 'job-state', 'job-ends', 'job-match', 'job-unmatched',
  'msg-loading', 'msg-empty', 'msg-error', 'msg-noshare', 'open-assets', 'open-characters', 'retry', 'job-ask', 'job-confirm', 'job-reject', 'ask-dialog', 'ask-reason', 'ask-reason-code',
  'ask-candidate', 'ask-later', 'carried-list', 'carried-row', 'carried-job-state', 'carried-missing', 'carried-delivered', 'carried-cancelled', ...m7.HOOKS, ...slots.HOOKS, ...timeline.HOOKS, ...assist.HOOKS];
export const CLASSES = ['in-bar', 'in-title', 'in-sub', 'in-tools', 'in-btn', 'in-body', 'in-jh', 'in-jh-row', 'in-tabs', 'in-tab', 'in-ctl', 'in-seg', 'in-rows', 'in-cols', 'in-jb',
  'in-head', 'in-row', 'in-row-main', 'in-name', 'in-dim', 'in-num', 'in-note', 'in-jn', 'in-chip', 'in-msg', 'in-sk', 'in-skel', 'in-ovl', 'in-ovl-under', 'in-box', 'in-why',
  'in-cands', 'in-cand', 'in-bact', 'in-carry', 'in-sec', 'in-car', 'in-mono', 'in-ms', ...m7.CLASSES, ...slots.CLASSES, ...timeline.CLASSES, ...assist.CLASSES];
export const STATES = ['running', 'paused', 'ready', 'delivered', 'cancelled', 'esi', 'manual', 'warn', ...m7.STATES, ...timeline.STATES, ...assist.STATES];

type Runs = Pick<Runner, 'latest' | 'asks' | 'answer' | 'runOnce' | 'noticeSeen'> & Partial<Pick<Runner, 'context'>>;
export interface JobsDeps {
  /** The clipboard write of the copy-name buttons; the default is `ui/item.ts`'s own. */
  copy?: (text: string) => boolean;
  runner: Runs;
  store: Pick<Store, 'getProjectIndex' | 'getRev' | 'appendFact'>;
  projectId: string;
  nowMs: () => number;
  characters?: ReadonlyArray<{ id: number; name: string }>;
  typeName?: (typeId: number) => string | undefined;
  /** The name of a type `typeName` does not know (a job of no plan), from the game data; undefined when it cannot be read. */
  readName?: (typeId: number) => Promise<string | undefined>;
  /** Reads the running jobs (`activeOnly`); a "not-official" answer shows the official-install notice. */
  assets: Pick<AssetsSource, 'jobs'>;
  /** Set when a newer engine or SDE is available: the offer shows both versions; `run` writes the new revision. */
  recompute?: { versions: string; places?: ReadonlyArray<{ placeId: number; name: string }>; run(placeIds?: readonly number[]): Promise<void> };
  onBack?: () => void;
  /** The project sub-nav: open another page of the same project. */
  onNav?: (to: ProjPage) => void;
  onOpenAssets?: () => void;
  onOpenCharacters?: () => void;
  onHelp?: () => void;
  /**
   * The live plan of the project (track/live.ts), asked for when the Timeline opens: its bars. Undefined when the
   * runner has no live sources yet. Without this dep the Timeline draws no bars.
   */
  livePlan?: () => Promise<LivePlanResult | undefined>;
  /**
   * Assist: the tab exists only with this. `proposals` is asked for only while Assist is on; `accept` writes the new revision (a click
   * is the only caller); `onProposals` hears a new answer (the page offers Re-propose, it never swaps the list by itself).
   */
  assist?: {
    on(): boolean;
    setOn(on: boolean): Promise<unknown>;
    proposals(): Promise<ProposalsResult | null | undefined>;
    /** `key`: the key of the proposals the pins come from; proposals made before a later change are refused (ACCEPT_STALE). */
    accept(key: string, pins: readonly AssistPin[]): Promise<ReplanResult>;
    onProposals(fn: (p: ProposalsResult) => void): () => void;
    /**
     * AI Chat's part. `flips` are the open build-or-buy flips on the head revision `rev`; `requested` whether AI Chat asked for
     * the proposals under that cache key; `askedWhileOff` whether it asked while Assist was off. `accept` writes one flip as a new revision
     * (a click is the only caller; Accept all never reaches it); `dismiss` drops one; `onChange` hears a flip posted or removed.
     */
    ai?: {
      flips(): { rev: number | null; flips: readonly { stepKey: string; choice: 'build' | 'buy'; reason: string }[] };
      requested(key: string): boolean;
      askedWhileOff(): boolean;
      /** The quantity the head revision buys of this step by a split, when it has one: accepting a flip clears it. */
      splitOf?(stepKey: string): number | undefined;
      accept(stepKey: string): Promise<ReplanResult>;
      dismiss(stepKey: string): void;
      onChange(fn: () => void): () => void;
    };
  };
}
/** `unmount` stops listening to the session's proposals; the page that replaces this one calls it. */
export interface JobsView { ready: Promise<void>; refresh(): Promise<void>; unmount(): void }

type JobState = 'running' | 'paused' | 'ready' | 'delivered' | 'cancelled';
const STATE_TEXT: Record<JobState, string> = { running: 'Running', paused: 'Paused', ready: 'Ready to deliver', delivered: 'Delivered', cancelled: 'Cancelled' };
type Filter = 'all' | 'matched' | 'unmatched';
type View = 'slots' | 'jobs' | 'timeline' | 'assist';
const VIEWS: ReadonlyArray<readonly [View, string]> = [['jobs', 'Jobs'], ['slots', 'Slots'], ['timeline', 'Timeline'], ['assist', 'Assist']];
const FILTERS: ReadonlyArray<readonly [Filter, string]> = [['all', 'All'], ['matched', 'Matched'], ['unmatched', 'Not in a plan']];

const REASONS: Record<string, readonly [string, (a: TrackAsk) => string]> = {
  several: ['Several ESI jobs fit', () => 'Two or more ESI jobs match the step on product, runs and facility. Pick the one that is yours.'],
  other_runs: ['Run count differs', () => 'The ESI job makes the right product at the right place, but with a different number of runs than the plan says.'],
  facility_unknown: ['Facility has no profile', () => 'The ESI job runs in a structure that has no facility profile, so the plan cannot tell if it is the planned place.'],
};
/** The short words beside the reason above. */
const REASON_CHIP: Readonly<Record<string, string>> = { several: 'Several fit', other_runs: 'Other run count', facility_unknown: 'No profile' };

interface Line { id: number; rows: JobRow[]; product: number | null; owner: string; state: JobState; project: string | null }


const runsText = (rows: JobRow[]): string => {
  const rs = rows.map((r) => r.runs ?? 0);
  if (rs.length === 1) return `1 job, ${counted(rs[0]!, 'run')}`;
  if (rs.every((x) => x === rs[0])) return `${counted(rs.length, 'job')}, ${counted(rs[0]!, 'run')} each`;
  // A list of different values is not one count: it reads "2 jobs, 10 and 1 runs", so only the jobs are counted.
  const list = `${rs.slice(0, -1).join(', ')} and ${rs[rs.length - 1]}`;
  return `${counted(rs.length, 'job')}, ${list} runs`;
};

export function mountJobs(root: HTMLElement, d: JobsDeps): JobsView {
  const foot = legalFooter(root);
  const st = {
    error: null as string | null, loaded: false, dismissed: false, notice: undefined as string | undefined, offerLater: false, filter: 'all' as Filter, view: 'slots' as View, picked: false,
    rows: [] as JobRow[], state: 'ok' as 'ok' | UnavailableState, readMsg: '', jobsAsOf: 0,
    dialog: null as { jobKey: string; opener: string } | null, restore: null as string | null,
    /** Assist: the proposals shown (undefined until asked), what was pinned or dismissed, the refusal, the re-propose offer. */
    aRes: undefined as ProposalsResult | null | undefined, aAsk: null as Promise<unknown> | null, aKey: null as string | null, pinned: new Map<string, number>(), dismissedP: new Set<string>(),
    refused: null as string | null, repropose: false, busy: false,
    /** AI flips this page has seen, by step key: one the session no longer lists (a new head dropped it) stays, greyed, until dismissed. */
    seenFlips: new Map<string, { stepKey: string; choice: 'build' | 'buy'; reason: string }>(),
    /** Timeline: the live plan (undefined until it answers, null when there is none) and the pending ask; refresh asks again. */
    live: undefined as LivePlanResult | null | undefined, liveAsk: null as Promise<unknown> | null,
  };
  /** The names read here, by type: undefined while a read runs or after it failed, so each type is asked for once. */
  const readNames = new Map<number, string | undefined>();
  const nameOf = (id: number): string | undefined => {
    const known = d.typeName?.(id) ?? readNames.get(id);
    if (known === undefined && d.readName !== undefined && !readNames.has(id)) {
      readNames.set(id, undefined);
      void d.readName(id).then((name) => { if (name === undefined) return; readNames.set(id, name); if (!disposed) draw(); }, () => undefined);
    }
    return known;
  };
  const tn = (id: number | null): string => (id === null ? undefined : nameOf(id)) ?? 'Unknown product';
  const charName = (key: string): string => {
    const id = Number(/(\d+)/.exec(key)?.[1]);
    return d.characters?.find((c) => c.id === id)?.name ?? 'Unknown character';
  };

  // ---- the data ------------------------------------------------------------------------------------------------------------------------
  /** The ESI job ids that any plan links (a plan job's `esiJobId` or a carried job's), with the name of the project. */
  function matchedIds(): Map<number, string> {
    const out = new Map<number, string>();
    for (const e of d.store.getProjectIndex()) {
      const run = d.runner.latest(e.id);
      if (run === undefined || !run.ok) continue;
      for (const j of list(rec(run.result).jobs).map(rec)) { const id = num(j.esiJobId); if (id !== null) out.set(id, e.name); }
      for (const c of run.carried) if (c.esiJobId !== undefined && !c.missing) out.set(c.esiJobId, e.name);
    }
    return out;
  }
  function stateOf(r: JobRow): JobState {
    if (r.status === 'paused') return 'paused';
    if (r.status === 'delivered') return 'delivered';
    if (r.status === 'cancelled') return 'cancelled';
    if (r.status === 'ready' || (r.endAt !== null && r.endAt <= d.nowMs())) return 'ready';
    return 'running';
  }
  function lines(): Line[] {
    const m = matchedIds();
    const by = new Map<string, Line>();
    for (const r of [...st.rows].sort((a, b) => a.jobId - b.jobId)) {
      const project = m.get(r.jobId) ?? null;
      const state = stateOf(r);
      const key = `${r.productTypeId}|${r.activity}|${r.ownerKey}|${state}|${project ?? ''}`;
      const l = by.get(key);
      if (l) l.rows.push(r); else by.set(key, { id: r.jobId, rows: [r], product: r.productTypeId, owner: r.ownerKey, state, project });
    }
    return [...by.values()].sort((a, b) => a.id - b.id);
  }

  // ---- the page ------------------------------------------------------------------------------------------------------------------------
  const bar = (): HTMLElement => {
    const b = el('div', { cls: 'in-bar', t: 'bar' });
    const tools = el('div', { cls: 'in-tools' });
    tools.append(btn('back', 'Projects', { ico: 'back', on: () => d.onBack?.() }));
    b.append(el('span', { cls: 'in-title', text: 'Industry' }), el('span', { cls: 'in-sub', text: 'Jobs and Timeline' }), tools);
    return b;
  };
  const loading = (): HTMLElement[] => {
    const sk = el('div', { cls: 'in-sk', t: 'msg-loading' });
    sk.setAttribute('aria-busy', 'true');
    for (let i = 0; i < 4; i++) sk.append(el('div', { cls: 'in-skel' }));
    return [sk];
  };

  async function answer(jobKey: string, id: number | null): Promise<void> {
    shut();
    let failed: string | null = null;
    try { await d.runner.answer(d.projectId, jobKey, id); } catch (e) { failed = errText(e); }
    await refresh(failed);
  }
  async function mark(jobKey: string, how: 'delivered' | 'cancelled'): Promise<void> {
    try { await markCarried(d.store as Store, d.projectId, jobKey, how, d.nowMs()); st.error = null; } catch (e) { st.error = errText(e); draw(); return; }
    await refresh();
  }

  const icons = new IconLoader(bootIconPort());
  let disposed = false;
  const item = (o: ItemCellOptions): HTMLSpanElement => itemCell(icons, d.copy === undefined ? o : { ...o, copy: d.copy });

  function head(res: Record<string, unknown>, ls: Line[], notRead = false): HTMLElement {
    const entry = d.store.getProjectIndex().find((e) => e.id === d.projectId);
    const h = el('div', { cls: 'in-jh', t: 'job-head' });
    const title = el('h3', { text: `${entry?.name ?? 'Project'}${entry?.summary.qty === undefined ? '' : ` × ${entry.summary.qty}`} · revision ${entry?.headRev ?? num(res.rev) ?? 0}` });
    const goal = list(rec(res.plan).nodes).map(rec).find((n) => n.depth === 0);
    const goalType = num(goal?.typeId);
    h.append(goalType === null ? title : item({ typeId: goalType, name: typeof goal?.name === 'string' ? goal.name : tn(goalType), variant: kindVariant(goal?.kind), nameEl: title }));
    const row = el('div', { cls: 'in-jh-row' });
    const counts = new Map<string, number>();
    let free = 0;
    for (const l of ls) { if (l.project === null) free += l.rows.length; else counts.set(l.project, (counts.get(l.project) ?? 0) + l.rows.length); }
    const parts = [...counts].map(([k, v]) => `${v} ${k}`);
    if (free > 0) parts.push(`${free} not in a plan`);
    // the board's failed-read frame draws no count at all: the message below says the jobs were not read
    if (!notRead) row.append(el('span', { cls: 'in-sub', t: 'job-count', text: [`${st.rows.length} running or ready`, ...parts].join(' · ') }));
    row.append(agesBlock(st.jobsAsOf, st.state === 'not-official' ? 0 : num(res.stockAsOf) ?? 0, d.nowMs()));
    h.append(row);
    return h;
  }
  function tabs(notRead = false): HTMLElement {
    const t = el('div', { cls: 'in-tabs' });
    t.setAttribute('role', 'tablist');
    for (const [id, label] of VIEWS) {
      if (id === 'assist' && d.assist === undefined) continue;
      const b = el('button', { cls: 'in-tab', t: 'view-tab' });
      b.setAttribute('role', 'tab');
      b.setAttribute('data-id', id);
      b.setAttribute('aria-selected', String(st.view === id));
      if (id === 'jobs') { if (notRead) b.append(document.createTextNode(`${label} `)); else b.append(document.createTextNode(`${label} `), el('small', { text: String(st.rows.length) })); }
      else if (id === 'timeline') b.append(document.createTextNode(`${label} `), el('small', { text: counted(planJobs(), 'job') }));
      else if (id === 'assist') { const n = assistBadge({ on: d.assist!.on(), flips: flipRows().filter((f) => !f.stale).length, result: st.aRes === null || st.aRes === undefined || 'error' in st.aRes ? undefined : st.aRes }); b.append(document.createTextNode(`${label} `), ...(n === '' ? [] : [el('small', { text: n })])); }
      else b.append(document.createTextNode(label));
      b.addEventListener('click', () => { st.view = id; st.picked = true; draw(); });
      t.append(b);
    }
    return t;
  }

  function lineRow(l: Line, ask: TrackAsk | undefined): HTMLElement {
    const r = el('div', { cls: 'in-row', t: 'job-row' });
    r.setAttribute('data-id', String(l.id));
    const main = el('div', { cls: 'in-cols in-jb in-row-main' });
    const name = el('span');
    name.append(el('span', { cls: 'in-name', t: 'job-name', text: tn(l.product) }), document.createTextNode(' '), el('span', { cls: 'in-dim', text: runsText(l.rows) }));
    const who = el('span', { t: 'job-char', text: charName(l.owner) });
    who.setAttribute('data-l', 'Character');
    const state = el('span');
    state.setAttribute('data-l', 'State');
    const sc = chip('job-state', l.state, STATE_TEXT[l.state]);
    state.append(sc);
    const ends = el('span', { cls: 'in-num', t: 'job-ends' });
    ends.setAttribute('data-l', 'Ends');
    const end = Math.min(...l.rows.map((x) => x.endAt ?? Infinity));
    if (!Number.isFinite(end)) ends.textContent = '—';
    else aging(ends, d.nowMs(), (at) => {
      const left = Math.round((end - at) / 1000);
      setText(ends, left > 0 ? `in ${dur(left)}` : `done ${dur(-left)} ago`);
      if (l.state === 'running' && end <= at) { sc.setAttribute('data-s', 'ready'); setText(sc, STATE_TEXT.ready); }
    });
    const match = el('span');
    match.setAttribute('data-l', 'Match');
    const mc = chip('job-match', l.project === null ? 'manual' : 'esi', l.project ?? 'Not in a plan');
    mc.setAttribute('title', l.project === null ? 'No plan step or pin links this job' : 'Linked to a plan step');
    match.append(mc);
    if (l.project === null && ask !== undefined) match.append(document.createTextNode(' '), btn('job-ask', 'Link to a step', { id: String(l.id), on: () => { st.dialog = { jobKey: ask.jobKey, opener: String(l.id) }; draw(); } }));
    main.append(l.product === null ? name : item({ typeId: l.product, name: tn(l.product), variant: activityVariant(l.rows[0]!.activity), nameEl: name }), who, state, ends, match);
    r.append(main);
    if (l.project === null) {
      const est = list(rec(lastResult()).insideJobs).map(rec).some((x) => x.estimate === true && l.rows.some((j) => j.jobId === num(x.esiJobId)));
      r.append(el('p', { cls: 'in-note in-jn', t: 'job-unmatched', text: est ? 'Still uses a slot. Its inputs are an estimate in Materials (est.).' : 'Still uses a slot.' }));
    }
    return r;
  }
  const lastResult = (): unknown => { const r = d.runner.latest(d.projectId); return r !== undefined && r.ok ? r.result : {}; };

  function carried(items: CarriedJob[], res: Record<string, unknown>): HTMLElement {
    const entry = d.store.getProjectIndex().find((e) => e.id === d.projectId);
    const sec = el('section', { cls: 'in-carry', t: 'carried-list' });
    const title = `Carried from revision ${Math.max(1, (entry?.headRev ?? 2) - 1)}`;
    sec.setAttribute('aria-label', title);
    const h = el('div', { cls: 'in-sec' });
    h.append(el('h3', { text: title }), el('span', { cls: 'in-sub', text: `${items.length} in progress when the plan was recomputed; they count once delivered` }));
    const rows = el('div', { cls: 'in-rows' });
    const hd = el('div', { cls: 'in-cols in-car in-head' });
    hd.append(el('span', { text: 'Item' }), el('span', { cls: 'in-num', text: 'Units' }), el('span', { text: 'Linked job' }), el('span', { text: 'Ends' }), el('span'));
    rows.append(hd);
    const planJobs = list(res.jobs).map(rec);
    for (const c of items) {
      const ends = el('span', { cls: 'in-mono' });
      let turnReady: (() => void) | undefined;
      const r = el('div', { cls: 'in-cols in-car in-row', t: 'carried-row' });
      r.setAttribute('data-id', String(c.esiJobId ?? c.jobKey));
      // A carried key is `typeId:activity:ordinal` (the engine's wipKey); the head plan's jobs need not hold it.
      const kt = /^(\d+):\d+:\d+$/.exec(c.jobKey);
      const tid = num(planJobs.find((j) => j.id === c.jobKey)?.typeId) ?? (kt === null ? null : num(Number(kt[1])));
      const link = el('span');
      if (c.missing) {
        const note = el('span', { cls: 'in-ms' });
        note.append(document.createTextNode(`EVE no longer lists ${c.esiJobId === undefined ? 'this job' : `job ${c.esiJobId}`}. Mark it delivered or cancelled.`));
        link.replaceChildren(chip('carried-missing', 'warn', 'Job row missing'), note);
      } else {
        const s: JobState = c.status === 'paused' ? 'paused' : c.status === 'delivered' ? 'delivered' : c.status === 'cancelled' ? 'cancelled'
          : c.endAt !== undefined && c.endAt <= d.nowMs() ? 'ready' : 'running';
        const sc = chip('carried-job-state', s, STATE_TEXT[s]);
        if (s === 'running') turnReady = () => { sc.setAttribute('data-s', 'ready'); setText(sc, STATE_TEXT.ready); };
        link.append(el('span', { cls: 'in-mono', text: String(c.esiJobId ?? '') }), document.createTextNode(' '), sc);
      }
      const acts = el('span', { cls: 'in-bact' });
      acts.append(btn('carried-delivered', 'Mark delivered', { id: String(c.esiJobId ?? c.jobKey), on: () => { void mark(c.jobKey, 'delivered'); } }),
        btn('carried-cancelled', 'Mark cancelled', { id: String(c.esiJobId ?? c.jobKey), on: () => { void mark(c.jobKey, 'cancelled'); } }));
      const label = el('span', { cls: 'in-name', text: tid === null ? c.jobKey : tn(tid) });
      // The activity is the middle of the key, or of the head plan's job when the key is not in that form.
      const activity = num(planJobs.find((j) => j.id === c.jobKey)?.activity) ?? Number(c.jobKey.split(':')[1] ?? 0);
      r.append(tid === null ? label : item({ typeId: tid, name: tn(tid), variant: activityVariant(activity), nameEl: label }), el('span', { cls: 'in-num in-mono', text: String(c.units) }), link,
        aging(ends, d.nowMs(), (at) => {
          setText(ends, c.endAt !== undefined && c.endAt > at ? `in ${dur(Math.round((c.endAt - at) / 1000))}` : '—');
          if (c.endAt !== undefined && c.endAt <= at) turnReady?.();
        }), acts);
      rows.append(r);
    }
    sec.append(h, rows);
    return sec;
  }

  function dialog(a: TrackAsk, res: Record<string, unknown>): HTMLElement {
    const [title, why] = REASONS[a.reason] ?? ['This step needs a decision', () => 'Industry could not match a job to this step by itself.'];
    const box = el('div', { cls: 'in-box', t: 'ask-dialog' });
    box.setAttribute('data-reason', a.reason);
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'Which ESI job is this step?');
    const pj = list(res.jobs).map(rec).find((j) => j.id === a.jobKey);
    const pt = num(pj?.typeId);
    box.append(el('h3', { text: 'Which ESI job is this step?' }), el('span', { text: `${pt === null ? 'A job of the plan' : tn(pt)} · Start` }));
    const reason = el('p', { cls: 'in-why', t: 'ask-reason' });
    const wt = el('span');
    wt.append(el('b', { text: `${title}.` }), document.createTextNode(` ${why(a)}`));
    reason.append(chip('ask-reason-code', 'warn', REASON_CHIP[a.reason] ?? 'Needs a decision'), wt);
    box.append(reason);
    const cands = el('div', { cls: 'in-cands' });
    cands.setAttribute('role', 'list');
    for (const id of [...a.candidates].sort((x, y) => x - y)) {
      const j = st.rows.find((r) => r.jobId === id);
      const c = el('div', { cls: 'in-cand', t: 'ask-candidate' });
      c.setAttribute('role', 'listitem');
      c.setAttribute('data-id', String(id));
      const sp = el('span'), about = el('span', { cls: 'in-ms' });
      sp.append(el('span', { cls: 'in-name', text: `Job ${id} · ${tn(j?.productTypeId ?? null)}${j?.runs == null ? '' : ` × ${counted(j.runs, 'run')}`}` }),
        aging(about, d.nowMs(), (at) => setText(about, j === undefined ? 'Not in the running jobs.' : `${charName(j.ownerKey)}${j.endAt === null ? '' : ` · ends ${j.endAt > at ? `in ${dur(Math.round((j.endAt - at) / 1000))}` : 'now'}`}`)));
      const b = btn('job-confirm', 'This one', { pri: true, id: String(id), on: () => { void answer(a.jobKey, id); } });
      b.setAttribute('aria-label', `Link job ${id}`);
      c.append(sp, b);
      cands.append(c);
    }
    const none = el('div', { cls: 'in-cand', t: 'ask-candidate' });
    none.setAttribute('role', 'listitem');
    none.setAttribute('data-none', '1');
    const ns = el('span');
    ns.append(el('span', { cls: 'in-name', text: 'None of these' }), el('span', { cls: 'in-ms', text: 'The step stays unpaired and nothing is written.' }));
    none.append(ns, btn('job-reject', 'None of these', { on: () => { void answer(a.jobKey, null); } }));
    cands.append(none);
    box.append(cands);
    box.append(el('p', { cls: 'in-note', text: 'Sorted by ESI job id. This one links the job (job_linked); None of these writes nothing.' }));
    const acts = el('div', { cls: 'in-bact' });
    acts.append(btn('ask-later', 'Ask later', { on: () => { shut(); draw(); } }));
    box.append(acts);
    return box;
  }
  /**
   * The Slots view. With the jobs read but no runner context (the run failed before it read the slot totals) no character's totals are
   * known for a reason other than skills: the view does not call them "Slots unknown"; it shows the run's error, or nothing when the page
   * shows one already.
   */
  function slotView(rows: readonly JobRow[] | null): HTMLElement[] {
    const c = d.runner.context?.(d.projectId);
    if (c === undefined && rows !== null) {
      return st.error !== null ? [] : [msg('error', 'msg-error', 'Slots could not be read', 'The tracker has not read the slot totals yet. Refresh to try again.')];
    }
    return slotsView({ characters: d.characters ?? [], slots: c?.live.slots, rows, nowMs: d.nowMs() });
  }
  const planJobs = (): number => { const run = d.runner.latest(d.projectId); return run?.ok === true ? list(rec(run.result).jobs).length : 0; };
  /** The Timeline: Track's answer for the groups and states, the live plan (asked for once per refresh) for the bars and the finish. */
  function timelineKids(res: Record<string, unknown>): HTMLElement[] {
    const now = d.nowMs();
    const run = d.runner.latest(d.projectId);
    const asOf = run?.ok === true ? run.asOf : undefined;
    if (d.livePlan === undefined) return timelineView({ result: res, live: null, nowMs: now, ...(asOf === undefined ? {} : { asOf }), item });
    if (st.liveAsk === null) {
      const ask: Promise<unknown> = d.livePlan().then(
        (r) => { if (st.liveAsk === ask) { st.live = r ?? null; draw(); } },
        (e: unknown) => { if (st.liveAsk === ask) { st.live = { error: errText(e) }; draw(); } });
      st.liveAsk = ask;
    }
    const lp = st.live;
    if (lp === undefined) return loading();
    if (lp !== null && 'error' in lp) return [msg('error', 'msg-error', 'The timeline could not be drawn', plainError(lp.error))];
    return timelineView({ result: res, live: lp === null ? null : { plan: lp.plan, at: lp.at }, nowMs: now, ...(asOf === undefined ? {} : { asOf }), item });
  }
  /** Asks for the proposals once per open (and again on Re-propose); only while Assist is on. */
  function askProposals(): void {
    const a = d.assist;
    if (a === undefined || !a.on() || st.aAsk !== null) return;
    const ask = a.proposals();
    st.aAsk = ask;
    // What was pinned or dismissed belongs to the rows of one answer (the rows are keyed by index): an answer with another key starts clean.
    void ask.then((r) => {
      if (st.aAsk !== ask) return;
      const key = r === null || r === undefined || 'error' in r ? null : r.key;
      if (key !== st.aKey) { st.pinned = new Map(); st.dismissedP = new Set(); }
      st.aKey = key; st.aRes = r ?? null; st.repropose = false; st.busy = false; draw();
    }, (e: unknown) => {
      if (st.aAsk !== ask) return;
      if (st.aKey !== null) { st.pinned = new Map(); st.dismissedP = new Set(); }
      st.aKey = null; st.aRes = { error: errText(e) }; st.busy = false; draw();
    });
  }
  const FLIP = 'f-';
  /** The flips to draw: every one seen, the ones the session still lists open, the rest stale. */
  function flipRows(): AiFlipRow[] {
    const ai = d.assist?.ai;
    if (ai === undefined) return [];
    const open = new Set<string>();
    for (const f of ai.flips().flips) { open.add(f.stepKey); st.seenFlips.set(f.stepKey, f); }
    const label = (k: string): string => { const t = Number(/^(\d+)/.exec(k)?.[1]); return (Number.isInteger(t) ? nameOf(t) : undefined) ?? k; };
    return [...st.seenFlips.values()].map((f) => ({ id: `${FLIP}${f.stepKey}`, label: label(f.stepKey), choice: f.choice, reason: f.reason, stale: !open.has(f.stepKey), ...(ai.splitOf?.(f.stepKey) !== undefined ? { split: ai.splitOf(f.stepKey)! } : {}) }));
  }
  async function acceptFlipId(id: string): Promise<void> {
    const ai = d.assist?.ai, key = id.slice(FLIP.length);
    const row = flipRows().find((f) => f.id === id);
    if (ai === undefined || row === undefined || row.stale || st.busy) return;
    st.busy = true; st.refused = null; draw();
    try {
      const res = await ai.accept(key);
      if (res.ok) {
        st.seenFlips.delete(key);
        // The revision moved the head: read the plan again and propose again, as after an accepted engine proposal.
        await refresh();
        st.repropose = false; st.aAsk = null; st.busy = true; draw();
        return;
      }
      st.refused = res.message;
    } catch (e) { st.refused = errText(e); }
    st.busy = false; draw();
  }
  const shownProposals = (): Proposals | null => (st.aRes === undefined || st.aRes === null || 'error' in st.aRes ? null : st.aRes);
  async function acceptIds(ids: readonly string[]): Promise<void> {
    const r = shownProposals(), a = d.assist;
    if (r === null || a === undefined || st.busy || ids.length === 0) return;
    const pins = ids.map((id) => r.proposals[Number(id.slice(1))]?.pin).filter((p): p is AssistPin => p !== undefined);
    st.busy = true; st.refused = null; draw();
    try {
      const res = await a.accept(r.key, pins);
      if (res.ok) {
        for (const id of ids) st.pinned.set(id, res.rev.rev);
        // The revision moved the head, so the other rows' key is stale: read the plan again and propose again (the rows shown stay until the
        // fresh ones land; busy holds the buttons meanwhile), so the next row accepts.
        await refresh();
        st.repropose = false; st.aAsk = null; st.busy = true; draw();
        return;
      }
      st.refused = res.message;
      // These proposals are older than the live plan or slots: the session proposed again, so the pane offers to show them.
      if (res.message === ACCEPT_STALE) st.repropose = true;
    } catch (e) { st.refused = errText(e); }
    st.busy = false; draw();
  }
  function assistKids(): HTMLElement[] {
    const a = d.assist!;
    const on = a.on();
    if (on) askProposals();
    const r = st.aRes;
    const kids: HTMLElement[] = [];
    if (on && r === undefined) kids.push(...loading());
    if (on && r !== undefined && r !== null && 'error' in r) kids.push(msg('error', 'msg-error', 'Proposals could not be made', plainError(r.error)));
    const ai = d.assist!.ai;
    const aiState = ai === undefined ? {} : {
      ai: { flips: on ? flipRows() : [], assist: on && st.aKey !== null && ai.requested(st.aKey), off: !on && ai.askedWhileOff() },
    };
    kids.push(...assistPane({ on, result: r, pinned: st.pinned, dismissed: st.dismissedP, refused: st.refused, repropose: st.repropose, busy: st.busy, ...aiState }, {
      acceptFlip: (id) => { void acceptFlipId(id); },
      dismissFlip: (id) => { const k = id.slice(FLIP.length); st.seenFlips.delete(k); d.assist?.ai?.dismiss(k); draw(); },
      toggle: () => {
        const next = !a.on();
        void a.setOn(next).then(() => { st.aAsk = null; st.aRes = undefined; st.aKey = null; st.pinned = new Map(); st.dismissedP = new Set(); st.refused = null; st.repropose = false; st.busy = false; draw(); },
          (e: unknown) => { st.error = errText(e); draw(); });
      },
      accept: (id) => { void acceptIds([id]); },
      acceptAll: () => {
        const r2 = shownProposals();
        if (r2 !== null) void acceptIds(r2.proposals.map((_, i) => idOf(i)).filter((id) => !st.pinned.has(id) && !st.dismissedP.has(id)));
      },
      dismiss: (id) => { st.dismissedP = new Set([...st.dismissedP, id]); draw(); },
      replan: () => d.onNav?.('build'),
      keep: () => { st.refused = null; draw(); },
      repropose: () => { st.aAsk = null; st.aRes = undefined; st.repropose = false; draw(); },
      later: () => { st.repropose = false; draw(); },
    }, { typeName: nameOf, character: (id) => d.characters?.find((c) => c.id === id)?.name, item }));
    return kids;
  }
  const view = (res: Record<string, unknown>, rows: readonly JobRow[] | null): HTMLElement[] =>
    (st.view === 'timeline' ? timelineKids(res) : st.view === 'assist' && d.assist !== undefined ? assistKids() : slotView(rows));
  const shut = (): void => { if (st.dialog !== null) st.restore = st.dialog.opener; st.dialog = null; };

  /** A redraw replaces every node: the focus goes back to the same control of the same row. The ask dialog's own focus moves come after. */
  function draw(): void {
    if (disposed) return;
    const held = document.activeElement as HTMLElement | null;
    const at = held !== null && root.contains(held) ? placeOf(root, held) : null;
    paint(() => {
      if (at === null || root.contains(held)) return;
      (Array.from(root.querySelectorAll('[data-t]')) as HTMLElement[]).find((n) => placeOf(root, n) === at)?.focus();
    });
  }

  function paint(refocus: () => void): void {
    const run = d.runner.latest(d.projectId);
    // Slots is the opening tab, but a pending ask (the rebaseline notice points at it) is answered from the Jobs list: until the user
    // picks a tab, the page shows Jobs while an ask waits.
    if (!st.picked && st.loaded && d.runner.asks(d.projectId).length > 0) st.view = 'jobs';
    const body = el('div', { cls: 'in-body' });
    const kids: HTMLElement[] = [];
    const res = run !== undefined && run.ok ? rec(run.result) : {};
    let ls: Line[] = [];
    const a = st.dialog === null ? undefined : d.runner.asks(d.projectId).find((x) => x.jobKey === st.dialog!.jobKey);
    if (!st.loaded) kids.push(...loading());
    else if (run !== undefined && !run.ok) {
      // The board's "Error: jobs could not be read": the head says Jobs not read, the tabs stay, Try again reads the plan and the jobs again.
      kids.push(head({}, [], true), tabs(true));
      if (st.view !== 'jobs') kids.push(...view(res, null));
      else kids.push(msg('error', 'msg-error', 'Jobs could not be read', plainError(run.error), btn('retry', 'Try again', { on: () => { if (retrying) return; retrying = true; void refresh().finally(() => { retrying = false; }); } })));
    }
    else if (st.state === 'sharing-off') {
      kids.push(msg('warn', 'msg-noshare', 'Sharing is off in Assets', 'Industry sees quantities only at the places you tick. Nothing is ticked, so Stock reads 0 everywhere and the Timeline cannot tell which jobs have their materials. Running jobs and slots are read as usual.',
        btn('open-assets', 'Open Assets', { on: () => d.onOpenAssets?.() })));
    } else if (st.state === 'no-data' || st.state === 'failed') {
      kids.push(msg('error', 'msg-error', 'Jobs could not be read', st.readMsg === '' ? 'The Assets read failed.' : plainError(st.readMsg), btn('open-characters', 'Open Characters', { on: () => d.onOpenCharacters?.() })));
      // The board's "Error: jobs scope missing": the tabs stay, and the Slots view names every character as jobs not read.
      kids.push(tabs());
      if (st.view !== 'jobs') kids.push(...view(res, null));
    } else {
      ls = lines();
      if (st.error !== null) kids.push(msg('error', 'msg-error', 'That did not work', plainError(st.error)));
      if (st.state === 'not-official') kids.push(officialNotice('Jobs: jobs and slots are read as usual; stock is not.', () => d.onHelp?.()));
      { const rn = run?.ok === true ? pageNotice(st, run, d.runner, d.projectId) : undefined; if (rn !== undefined) kids.push(rebaselineNotice(rn, () => { st.dismissed = true; draw(); })); }
      if (d.recompute !== undefined && !st.offerLater) {
        const rc = d.recompute;
        kids.push(recomputeOffer(rc.versions, (ticked) => { void rc.run(ticked).then(() => refresh(), (e: unknown) => { st.error = errText(e); draw(); }); }, () => { st.offerLater = true; draw(); }, rc.places));
      }
      kids.push(head(res, ls), tabs());
      if (st.view !== 'jobs') kids.push(...view(res, st.rows));
      else if (st.rows.length === 0) {
        kids.push(msg('empty', 'msg-empty', 'No running jobs', 'None of your characters runs an industry job. Start one in the game, or accept a proposal in Assist. The plan still shows what is next.'));
      } else {
        const ctl = el('div', { cls: 'in-ctl' });
        const seg = el('span', { cls: 'in-seg', t: 'job-filter' });
        for (const [id, label] of FILTERS) {
          const b = el('button', { text: label });
          b.setAttribute('data-id', id);
          b.setAttribute('aria-pressed', String(st.filter === id));
          b.addEventListener('click', () => { st.filter = id; draw(); });
          seg.append(b);
        }
        const chars = new Set(st.rows.map((r) => r.ownerKey)).size;
        ctl.append(seg, el('span', { cls: 'in-sub', text: `All ${counted(st.rows.length, 'running job')} of ${counted(chars, 'character')}, in ${counted(ls.length, 'line')}` }));
        kids.push(ctl);
        const rows = el('div', { cls: 'in-rows' });
        const hd = el('div', { cls: 'in-cols in-jb in-head' });
        hd.append(el('span', { text: 'Job' }), el('span', { text: 'Character' }), el('span', { text: 'State' }), el('span', { cls: 'in-num', text: 'Ends' }), el('span', { text: 'Match' }));
        rows.append(hd);
        const asks = d.runner.asks(d.projectId);
        for (const l of ls.filter((x) => st.filter === 'all' || (st.filter === 'matched') === (x.project !== null))) {
          rows.append(lineRow(l, asks.find((x) => x.candidates.some((c) => l.rows.some((j) => j.jobId === c)))));
        }
        kids.push(rows);
      }
      if (st.view === 'jobs' && run?.ok && run.carried.length > 0) kids.push(carried(run.carried, res));
    }
    body.append(...kids);
    const page = [bar(), projNav('jobs', d.onNav), body];
    if (a !== undefined) {
      const ovl = el('div', { cls: 'in-ovl' });
      const under = el('div', { cls: 'in-ovl-under' });
      under.setAttribute('aria-hidden', 'true');
      under.setAttribute('inert', '');
      under.append(...page);
      ovl.append(under, dialog(a, res));
      root.replaceChildren(ovl, foot);
      refocus();
      const first = root.querySelector('[data-t="ask-later"]') as HTMLElement | null;
      first?.focus();
    } else {
      if (st.dialog !== null) { st.restore = st.dialog.opener; st.dialog = null; }
      root.replaceChildren(...page, foot);
      refocus();
      if (st.restore !== null) {
        const o = Array.from(root.querySelectorAll('[data-t="job-ask"]')).find((n) => n.getAttribute('data-id') === st.restore) as HTMLElement | undefined;
        st.restore = null;
        // The opener is gone once the ask is answered; the tab is the nearest stable stop.
        (o ?? root.querySelector('[data-t="view-tab"]') as HTMLElement | null)?.focus();
      }
    }
  }

  /** Tab and Shift+Tab stay inside the open dialog: they wrap between its first and last buttons, and focus that got out goes back in. */
  function trapTab(e: KeyboardEvent): void {
    const dlg = root.querySelector('[data-t="ask-dialog"]') as HTMLElement | null;
    if (dlg === null) return;
    const tagOf = (n: Node): string => ((n as Element).tagName ?? (n as unknown as { tag?: string }).tag ?? '').toLowerCase();
    const descend = (n: Node): Element[] => Array.from(n.childNodes).flatMap((c) => [c as Element, ...descend(c)]);
    const bs = descend(dlg).filter((b) => tagOf(b) === 'button' && !b.hasAttribute('disabled')) as HTMLElement[];
    if (bs.length === 0) return;
    const at = document.activeElement, first = bs[0]!, last = bs[bs.length - 1]!;
    const to = !dlg.contains(at) ? first : e.shiftKey && at === first ? last : !e.shiftKey && at === last ? first : null;
    if (to !== null) { e.preventDefault(); to.focus(); }
  }
  root.addEventListener('keydown', (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key === 'Tab') { trapTab(ke); return; }
    if (ke.key === 'Escape' && st.dialog !== null) { shut(); draw(); }
  });

  // ---- reads ---------------------------------------------------------------------------------------------------------------------------
  async function readJobs(): Promise<void> {
    try {
      const a = await d.assets.jobs({ activeOnly: true });
      if (a.ok) { st.state = 'ok'; st.rows = [...a.value.rows]; st.jobsAsOf = a.value.asOf ?? 0; st.readMsg = ''; } else { st.state = a.state; st.rows = []; st.readMsg = a.message; }
    } catch (e) { st.state = 'failed'; st.rows = []; st.readMsg = errText(e); }
  }
  /** A Try again read is running: a second click waits for it. */
  let retrying = false;
  /** Reads the plan and the jobs again; `keep` is an earlier error (a refused answer) that the read must not wipe. */
  async function refresh(keep: string | null = null): Promise<void> {
    try { await d.runner.runOnce({ also: [d.projectId] }); st.error = keep; } catch (e) { st.error = errText(e); }
    st.liveAsk = null;
    await readJobs();
    st.loaded = true;
    draw();
  }

  // A new answer is offered, never swapped in: the list stays until the user asks again. The same answer (same key) is not news.
  const unsubscribe = d.assist?.onProposals((p) => {
    const cur = shownProposals();
    if (!d.assist!.on() || cur === null || 'error' in p || p.key === cur.key || st.busy) return;
    st.repropose = true;
    draw();
  });
  const unsubscribeAi = d.assist?.ai?.onChange(() => { draw(); });
  draw();
  const ready = (async (): Promise<void> => {
    await readJobs();
    st.loaded = true;
    if (d.runner.latest(d.projectId) === undefined) await refresh(); else draw();
  })();
  return { ready, refresh, unmount: () => { disposed = true; icons.dispose(); unsubscribe?.(); unsubscribeAi?.(); } };
}
