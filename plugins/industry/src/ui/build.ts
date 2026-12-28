// The Build view of one project, as the board plugin-industry-build.html draws it. It reads the runner's Track answer (what to do
// next, in the engine's order), draws the three counters and the ages of both sources, and lists the steps in five groups: Deliver, Start,
// Haul, Buy, Blocked. A Start step opens a drawer with the fields the job needs (character, facility, runs and jobs, time and fee per job,
// where the materials are) and a Copy job details button; nothing here marks a job started, ESI does. Haul and Buy are marked by the user.
// Drift or a replan_suggested warning shows the Re-plan prompt; Re-plan computes revision n+1 first and, when recorded facts would
// stop fitting, lists them before anything is saved (Keep revision n writes nothing). Buy instead and I have a copy now record a
// blocked_choice fact and re-plan. All of it needs the `replan` dependency; without it the prompt is not drawn and both buttons stay off.
// The stage chips (delivered jobs of each stage of the plan, plus Delivered for all) and the table of one stage's parts.
// Items carry their icon and a copy-name button. With a price cache the Buy rows show hub sell, hub buy and my market, read when the page
// is shown or read again, never from a price event; my market is the project's Home (read-only here, changed in Assumptions). dispose() stops the listeners and the icon reads.
// Not drawn in this view yet: the sync-gap note and the manual match (Track reports neither gap nor unmatched job).
// Every hook, class and state is declared below; test/design.test.ts holds them against the board. No HTML strings.
import type { AssetsSource } from '../assets/client.js';
import type { PriceCache } from '../prices/cache.js';
import type { HubKey } from '../prices/hubs.js';
import type { StructureMarkets } from '../prices/structure.js';
import type { Store } from '../store/store.js';
import { markBlocked, markStep } from '../track/facts.js';
import type { DriftLine, ReplanDraft, ReplanOpts, ReplanPlan, ReplanSaved } from '../track/replan.js';
import type { Runner } from '../track/runner.js';
import { carriedCounts } from '../track/summary.js';
import { engineStage } from '../plan/labels.js';
import type { Stage } from '../plan/labels.js';
import { el, iskShort } from './dom.js';
import { IconLoader, bootIconPort, focusField, hubPrices, itemCell, priceCell, wholeSums } from './item.js';
import { MyMarketControl } from './market.js';
import type { MarketDeps, Roster } from './market.js';
import { placeOf } from './materials.js';
import { HUB_NAMES } from './prices.js';
import { projNav } from './proj-nav.js';
import type { ProjPage } from './proj-nav.js';
import { legalFooter } from './legal.js';
import * as m7 from './m7.js';
import { agesBlock, copyInGesture, fmtInt, list, num, officialNotice, pageNotice, rebaselineNotice, recomputeOffer, rec, span, str } from './m7.js';
import { btn, chip, msg, plainError, savedErrText as errText } from './wizard-steps.js';
import { counted } from '../plural.js';
import { blockReason, factKind, factLine, keyType } from './codes.js';

export const HOOKS = ['bar', 'back', 'build-head', 'counter-todo', 'counter-wait', 'counter-done', 'steps-list', 'step-group', 'step-row', 'step-verb', 'step-job-state', 'step-detail',
  'step-copy', 'step-done', 'step-skip', 'step-looks-done', 'step-buy-instead', 'step-have-copy', 'job-ask', 'job-confirm', 'job-reject', 'msg-error', 'msg-empty', 'msg-loading',
  'copy-fallback', 'copy-field', 'copy-close', 'replan-prompt', 'replan', 'replan-facts', 'replan-fact', 'replan-later', 'step-open-materials', 'step-priority', 'stage-chips',
  'stage-chip', 'stage-table', 'stage-row', 'stage-types', 'px-head', ...m7.HOOKS];
export const CLASSES = ['in-bar', 'in-title', 'in-sub', 'in-tools', 'in-btn', 'in-ico', 'in-body', 'in-head2', 'in-meter', 'in-prog', 'in-mono', 'in-tiles', 'in-tile', 'in-lab',
  'in-big', 'in-rows', 'in-flush', 'in-group', 'in-step2', 'in-verb2', 'in-name', 'in-sub2', 'in-act', 'in-ask', 'in-drawer', 'in-note', 'in-copy', 'in-copyf', 'in-bact', 'in-msg',
  'in-skel', 'in-skel-a', 'in-skel-b', 'in-facts', 'in-stages', 'in-stage', 'in-stt', 'in-stg', 'in-cols', 'in-head', 'in-row', 'in-num', 'in-px-head',
  ...m7.CLASSES];
export const STATES = ['planned', 'blocked', 'ready-to-start', 'ready', 'running', 'delivered', ...m7.STATES];

// The board draws this message through its msg('loading', ...) helper at run time, so the literal kind is not in its markup the design gate scans.
const LOADING = 'loading';
const OK = 'ok'; // likewise, written by the board at run time

type Runs = Pick<Runner, 'latest' | 'asks' | 'answer' | 'runOnce' | 'noticeSeen'>;
export interface BuildDeps {
  runner: Runs;
  store: Pick<Store, 'getProjectIndex' | 'listFacilities' | 'appendFact'>;
  projectId: string;
  nowMs: () => number;
  characters?: ReadonlyArray<{ id: number; name: string }>;
  typeName?: (typeId: number) => string | undefined;
  placeName?: (placeId: number) => string | undefined;
  /** Probed once: a "not-official" answer shows the official-install notice and counts the stock as not read. */
  assets?: Pick<AssetsSource, 'jobs'>;
  /** Copies `text` inside the click; false when the page refused. Default: a hidden textarea and `execCommand('copy')`. */
  copy?: (text: string) => boolean;
  /** Set when a newer engine or SDE is available: the offer shows both versions; `run` writes the new revision. */
  recompute?: { versions: string; places?: ReadonlyArray<{ placeId: number; name: string }>; run(placeIds?: readonly number[]): Promise<void> };
  /** Re-plan: `plan` computes revision n+1 and writes nothing (track/replan.ts planReplan); `save` writes that draft (saveReplan). */
  replan?: { plan(o?: ReplanOpts): Promise<ReplanPlan>; save(draft: ReplanDraft): Promise<ReplanSaved> };
  /** Why a re-plan is due though Track shows no drift (a facility profile edit); null when none. Drift, when present, is named first. */
  replanReason?: () => string | null;
  onBack?: () => void;
  /** The project sub-nav: open another page of the same project. */
  onNav?: (to: ProjPage) => void;
  /** Opens the install help. The board draws the How to install button only, with no help section behind it, so nothing opens until the host sets this. */
  onHelp?: () => void;
  /** The price reads of the Buy group. Absent: the page shows no prices. */
  cache?: Pick<PriceCache, 'request' | 'cell' | 'on' | 'requestMarket' | 'marketCell'>;
  /** The Settings hub; Jita when not given. */
  hub?: HubKey;
  /** The project's Home, read only: the page reads M from it and never touches the stored default Home. */
  readOnly?: MarketDeps['readOnly'];
  structures?: Pick<StructureMarkets, 'on' | 'request' | 'cell'>;
  roster?: Roster;
}
export interface BuildView { ready: Promise<void>; refresh(): Promise<void>; dispose(): void }

/** The groups in the order the list shows them: the verb, and the board's heading note. */
const GROUPS: ReadonlyArray<readonly [string, string, string]> = [['deliver', 'Deliver', 'ready to hand in'], ['start', 'Start', 'materials are in place'], ['haul', 'Haul', 'move to the build site'],
  ['buy', 'Buy', 'on the market'], ['blocked', 'Blocked', 'needs a decision']];
const CHIP: Record<string, string> = { planned: 'Planned', blocked: 'Blocked', 'ready-to-start': 'Materials ready', ready: 'Ready to deliver', running: 'Running', delivered: 'Delivered' };
// The board's stage chips, in plan order; the id is the board's data-id, the name its label.
const STAGE_CHIPS: ReadonlyArray<readonly [Stage, string, string]> = [['invention', 'invention', 'Invention'], ['pi', 'pi', 'PI'], ['reactions', 'reactions', 'Reactions'],
  ['components', 'components', 'Components'], ['capital-components', 'capital', 'Capital components'], ['hull-assembly', 'hull', 'Hull assembly']];
/** One state for a set of Track job states: delivered when every job is, else the most pressing open one. */
function stageState(states: readonly string[]): string {
  const open = states.filter((s) => s !== 'delivered' && s !== 'cancelled' && s !== 'done' && s !== 'skipped').map((s) => (s === 'materials_ready' ? 'ready-to-start' : s));
  if (open.length === 0) return 'delivered';
  return ['running', 'paused', 'ready', 'ready-to-start', 'blocked'].find((s) => open.includes(s)) ?? 'planned';
}
const CHIP_OF: Record<string, string> = { deliver: 'ready', start: 'ready-to-start', haul: 'planned', buy: 'planned', blocked: 'blocked' };

interface Mat { typeId: number; place: number; quantity: number }
interface Next {
  kind: string; jobIds: string[]; typeId: number; quantity: number | null; runs: number | null; seconds: number | null; fee: number | null; facility: string | null;
  characterId: number | null; member: string | null; /** The number of pilots, when several run the jobs (runner.ts withWho). */ pilots: number | null; from: number | null; to: number | null; materials: Mat[]; esiJobIds: number[]; reason: string | null;
  node: string | null; action: string | null;
  /** A row blocked by a cancelled producer: the cancelled producers' plan jobs, which Restart copies (the row itself has no runs). */
  restart: Next[];
}

/** A next[] entry, or a plan job: a plan job's fee is PlanJobFee, whose total is the fee (hundredths of ISK, as next[]'s per-job fee). */
function nextOf(v: unknown): Next {
  const r = rec(v);
  return {
    kind: str(r.kind) ?? '', jobIds: list(r.jobIds).filter((x): x is string => typeof x === 'string'), typeId: num(r.typeId) ?? 0, quantity: num(r.quantity), runs: num(r.runs),
    seconds: num(r.seconds), fee: num(r.fee) ?? num(rec(r.fee).total), facility: str(r.facility), characterId: num(r.characterId), member: str(r.member), pilots: num(r.pilots), from: num(r.from), to: num(r.to),
    materials: list(r.materialsAt).map(rec).map((m) => ({ typeId: num(m.typeId) ?? 0, place: num(m.place) ?? 0, quantity: num(m.quantity) ?? 0 })),
    esiJobIds: list(r.esiJobIds).map(num).filter((x): x is number => x !== null), reason: str(r.reason), node: str(r.node), action: str(r.action), restart: [],
  };
}

/** A job key's node: the key less its ordinal (engine nodeOfJob). */
const nodeOf = (id: string): string => (id.includes(':') ? id.slice(0, id.lastIndexOf(':')) : id);
const PRODUCER_REASONS = new Set(['producer_cancelled', 'producer_skipped']);

/** The plan's jobs by id and each node's jobs in list order (engine producerJobs); and jobs[] by id. */
interface PlanIndex { jobs: Map<string, Record<string, unknown>>; nodes: Map<string, string[]>; states: Map<string, Record<string, unknown>> }
function planIndex(res: Record<string, unknown>, jobs: Record<string, unknown>[]): PlanIndex {
  const ix: PlanIndex = { jobs: new Map(), nodes: new Map(), states: new Map(jobs.map((j) => [str(j.id) ?? '', j] as const)) };
  for (const j of list(rec(res.plan).jobs).map(rec)) {
    const id = str(j.id);
    if (id === null) continue;
    ix.jobs.set(id, j);
    ix.nodes.set(nodeOf(id), [...(ix.nodes.get(nodeOf(id)) ?? []), id]);
  }
  return ix;
}

/** The producer jobs a job waits for: per need, jobs 0..through of its node (engine needProducers); a need the plan does not carry reaches none. */
function producers(ix: PlanIndex, id: string): string[] {
  return list(ix.jobs.get(id)?.needs).map(rec).flatMap((nd) => {
    const l = ix.nodes.get(str(nd.node) ?? '') ?? [];
    const t = num(nd.through);
    return t === null || t < 0 || t >= l.length ? [] : l.slice(0, t + 1);
  });
}

/** A plan job as a Blocked row of its own: its runs, time, fee, facility and character, with jobs[].action. */
const planRow = (ix: PlanIndex, id: string): Next => ({ ...nextOf({ ...ix.jobs.get(id), kind: 'blocked', jobIds: [id], node: nodeOf(id) }), reason: null, action: str(ix.states.get(id)?.action) });

/**
 * The cancelled producers a blocked job waits on, through blocked producers, the way the engine walks them (track_state.go
 * blockByProducers): what Restart on its row starts again. Only the ones whose action is restart: a node-skipped one re-plans.
 */
function cancelledProducers(ix: PlanIndex, id: string): Next[] {
  const out: Next[] = [];
  const seen = new Set<string>([id]);
  const walk = (at: string): void => {
    for (const p of producers(ix, at)) {
      if (seen.has(p)) continue;
      seen.add(p);
      const s = ix.states.get(p);
      if (s?.state === 'cancelled') { if (s.action === 'restart') out.push(planRow(ix, p)); } else if (s?.state === 'blocked' && PRODUCER_REASONS.has(str(s.reason) ?? '')) walk(p);
    }
  };
  walk(id);
  return out;
}

/**
 * The Blocked rows Build shows: next[] with each producer-blocked row's cancelled producers (Restart copies them; the engine's blocked
 * entry has no runs, time, facility or character), then a row for each cancelled job no next[] entry surfaces. The engine's
 * next[] lists blocked jobs only (eve-cyno-data track_steps.go nextSteps); a cancelled job reaches it through a consumer blocked by
 * producer_cancelled or producer_skipped, whose needs reach it, and whose row carries the action. A cancelled job no such consumer
 * reaches (the final product, or one past every blocked consumer's through) would show nowhere, a dead end; it gets its own row. A
 * cancelled job the plan has no job for draws none: in the basis_missing fallback jobs[] is the pass-1 list and plan.jobs the re-plan,
 * and a pass-1 job the re-plan no longer needs stays unmapped (track_facts.go trackPlans, track_basis.go passKeys), so nothing restarts it.
 */
function blockedNext(res: Record<string, unknown>, jobs: Record<string, unknown>[], listed: readonly Next[]): Next[] {
  const ix = planIndex(res, jobs);
  const next = listed.map((n) => (n.kind === 'blocked' && PRODUCER_REASONS.has(n.reason ?? '') && n.jobIds.length > 0
    ? { ...n, restart: n.jobIds.flatMap((id) => cancelledProducers(ix, id)) } : n));
  const shown = new Set(next.flatMap((n) => n.jobIds));
  const held = new Set<string>();
  for (const j of jobs) {
    if (j.state === 'blocked' && PRODUCER_REASONS.has(str(j.reason) ?? '')) for (const p of producers(ix, str(j.id) ?? '')) held.add(p);
  }
  for (const j of jobs) {
    const id = str(j.id);
    if (j.state !== 'cancelled' || id === null || shown.has(id) || held.has(id) || !ix.jobs.has(id)) continue;
    next.push(planRow(ix, id));
  }
  return next;
}

/** The step key a Haul or Buy entry marks. */
const stepKey = (n: Next): string => (n.kind === 'buy' ? `buy:${n.typeId}` : `haul:${n.typeId}:${n.from ?? 0}:${n.to ?? 0}`);

export function mountBuild(root: HTMLElement, d: BuildDeps): BuildView {
  const foot = legalFooter(root);
  const copy = d.copy ?? copyInGesture;
  const open = new Set<string>();
  const st = { error: null as string | null, official: false, loaded: false, dismissed: false, notice: undefined as string | undefined, offerLater: false, fallback: null as { key: string; text: string; selected?: boolean } | null,
    draft: null as { draft: ReplanDraft; why: string } | null, busy: false, stage: null as string | null };
  const tn = (id: number): string => d.typeName?.(id) ?? `Type ${id}`;
  const pn = (id: number | null): string => (id === null ? '—' : d.placeName?.(id) ?? `Place ${id}`);

  // ---- items and prices --------- ---------------------------------------------------------------------------------------------------------
  let disposed = false;
  const icons = new IconLoader(bootIconPort());
  const hub: HubKey = d.hub ?? 'jita';
  const hubName = HUB_NAMES[hub].split(' ')[0]!;
  /** The types of the Buy rows on screen: what a price read asks for. */
  let shown: number[] = [];
  // The units each priced type needs over all the buy rows that show it.
  let needs = new Map<number, bigint>();
  const market = d.cache === undefined ? null : new MyMarketControl({ cache: d.cache, hub, ...(d.readOnly === undefined ? {} : { readOnly: d.readOnly }),
    ...(d.structures === undefined ? {} : { structures: d.structures }), ...(d.roster === undefined ? {} : { characters: d.roster }) }, () => shown, () => draw());
  const offs = [d.cache?.on(() => draw()), d.structures?.on(() => draw())];
  function ask(): void {
    if (disposed || d.cache === undefined || shown.length === 0) return;
    void d.cache.request(shown).then(() => draw(), () => draw());
    void market?.demand().catch(() => undefined);
  }
  const item = (typeId: number, name: string, o: { nameEl?: Node; sub?: Node } = {}): HTMLSpanElement =>
    itemCell(icons, { typeId, name, ...o, ...(d.copy === undefined ? {} : { copy: d.copy }) });
  function price(typeId: number, quantity: number | null): HTMLElement | null {
    if (d.cache === undefined || market === null || quantity === null || !Number.isInteger(quantity)) return null;
    const c = d.cache.cell(typeId);
    const mine = market.view(typeId);
    if (!(c?.estimate || c?.buyOnly || c?.depth || mine.mine?.depth)) return null;
    const px = priceCell({ hubName, need: needs.get(typeId)!, now: d.nowMs(), hub: hubPrices(c), ...mine });
    // It sits inside the clickable row: a click on the price must not toggle the drawer.
    px.addEventListener('click', (e: Event) => e.stopPropagation());
    return px;
  }

  const bar = (): HTMLElement => {
    const b = el('div', { cls: 'in-bar', t: 'bar' });
    const tools = el('div', { cls: 'in-tools' });
    tools.append(btn('back', 'Projects', { ico: 'back', on: () => d.onBack?.() }));
    b.append(el('span', { cls: 'in-title', text: 'Industry' }), el('span', { cls: 'in-sub', text: 'Build' }), tools);
    return b;
  };
  const body = el('div', { cls: 'in-body' });
  const page = (...kids: HTMLElement[]): void => { body.replaceChildren(...kids); };
  root.replaceChildren(bar(), projNav('build', d.onNav), body, foot);

  const loading = (): HTMLElement[] => {
    const p = el('div', { cls: 'in-prog' });
    const i = el('i');
    i.setAttribute('style', 'width:40%');
    p.append(i);
    return [msg(LOADING, 'msg-loading', 'Reading jobs', 'Pairing ESI jobs with the plan…', p), el('div', { cls: 'in-skel in-skel-a' }), el('div', { cls: 'in-skel in-skel-b' })];
  };

  async function write(kind: 'step_done_manual' | 'step_skipped', step: string): Promise<void> {
    const run = d.runner.latest(d.projectId);
    const known = run !== undefined && run.ok ? list(rec(run.result).steps).map((s) => str(rec(s).step)).filter((s): s is string => s !== null) : [];
    try { await markStep(d.store, d.projectId, known, kind, step, d.nowMs()); st.error = null; } catch (e) { st.error = errText(e); draw(); return; }
    await refresh();
  }
  async function answer(jobKey: string, id: number | null): Promise<void> {
    let failed: string | null = null;
    try { await d.runner.answer(d.projectId, jobKey, id); } catch (e) { failed = errText(e); }
    await refresh(failed);
  }

  // ---- re-plan --------------------------------------------------------------------------------------------------------------------------
  /** What changed, from the drift lines: the first node by name, and how many more. */
  function driftText(drift: readonly DriftLine[], rev: number): string {
    const f = drift[0];
    if (f === undefined) return `Today's stock or jobs no longer match revision ${rev}.`;
    const t = keyType(f.node);
    const more = drift.length > 1 ? ` (and ${drift.length - 1} more step${drift.length === 2 ? '' : 's'})` : '';
    return `${t === null ? f.node : tn(t)}: revision ${rev} plans ${counted(f.basisRuns, 'run', undefined, fmtInt(f.basisRuns))}, today's stock and jobs need ${fmtInt(f.liveRuns)}${more}.`;
  }
  async function startReplan(o: ReplanOpts, why: string): Promise<void> {
    const rp = d.replan;
    if (rp === undefined || st.busy) return;
    st.busy = true;
    try {
      const p = await rp.plan(o);
      if (!p.ok) { st.error = p.message; draw(); return; }
      if (p.draft.ignoredFacts.length > 0) { st.draft = { draft: p.draft, why }; st.error = null; draw(); return; }
      await saveDraft(p.draft);
    } catch (e) { st.error = errText(e); draw(); } finally { st.busy = false; }
  }
  async function saveDraft(dr: ReplanDraft): Promise<void> {
    const rp = d.replan;
    if (rp === undefined) return;
    st.draft = null;
    let s: ReplanSaved;
    try { s = await rp.save(dr); } catch (e) { st.error = errText(e); draw(); return; }
    if (!s.ok) { st.error = s.message; draw(); return; }
    if (dr.spreadNote !== undefined) { st.notice = `${dr.spreadNote}.`; st.dismissed = false; }
    await refresh();
  }
  async function choose(n: Next, choice: 'buy_instead' | 'have_copy'): Promise<void> {
    const jobKey = n.jobIds[0];
    if (jobKey === undefined || st.busy) return;
    const node = n.node ?? jobKey.split(':').slice(0, 2).join(':');
    try { await markBlocked(d.store, d.projectId, jobKey, node, choice, d.nowMs()); } catch (e) { st.error = errText(e); draw(); return; }
    const why = choice === 'buy_instead' ? `You chose to buy ${tn(n.typeId)} instead of building it.` : `You have a copy of the ${tn(n.typeId)} blueprint now.`;
    await startReplan(choice === 'buy_instead' ? { buyInstead: jobKey } : {}, why);
  }
  function replanFacts(dr: ReplanDraft, why: string): HTMLElement {
    const n = dr.ignoredFacts.length;
    const ul = el('ul', { cls: 'in-facts' });
    for (const f of dr.ignoredFacts) {
      const li = el('li', { t: 'replan-fact' });
      li.setAttribute('data-k', f.kind);
      li.append(el('span', { cls: 'in-mono', text: factKind(f.kind) }), document.createTextNode(` · ${factLine(f, tn)}`));
      ul.append(li);
    }
    const next = dr.rev.rev;
    return m7.note('warn', 'replan-facts', `Re-plan? ${n} recorded fact${n === 1 ? '' : 's'} no longer fit${n === 1 ? 's' : ''}`,
      `${why} Revision ${next} would change these steps; the facts stay in the log and are marked as left out on revision ${next}.`,
      [btn('replan', 'Re-plan', { pri: true, on: () => { void saveDraft(dr); } }), btn('replan-later', `Keep revision ${dr.rev.baseRev}`, { on: () => { st.draft = null; draw(); } })], ul);
  }

  // ---- one step row and its drawer -----------------------------------------------------------------------------------------------------
  const charName = (n: Next): string => n.pilots !== null && n.pilots > 1 ? `${n.pilots} pilots` : d.characters?.find((c) => c.id === n.characterId)?.name ?? n.member ?? 'Unknown character';
  const facName = (n: Next): string => (n.facility === null ? '—' : d.store.listFacilities().find((f) => f.id === n.facility)?.label ?? n.facility);
  const matText = (n: Next): string => n.materials.map((m) => `${tn(m.typeId)} ${fmtInt(m.quantity)} in ${pn(m.place)}`).join('; ');

  function startFields(n: Next): { jobs: number; runs: string; per: string; copy: string } {
    const jobs = Math.max(1, n.jobIds.length);
    const per = n.runs ?? 0;
    const fee = n.fee === null ? null : (n.fee / 100);
    const feeAll = fee === null ? null : fee * jobs;
    const perText = [n.seconds === null ? null : span(n.seconds), fee === null ? null : `${iskShort(fee)}${jobs > 1 ? ` each (${iskShort(feeAll)} for ${jobs === 2 ? 'both' : `all ${jobs}`})` : ''}`].filter((x): x is string => x !== null).join(' · ');
    const lines = [`${tn(n.typeId)} × ${counted(per * jobs, 'run', undefined, fmtInt(per * jobs))} (${Array.from({ length: jobs }, () => per).join(' + ')})`, `Character: ${charName(n)}`, `Facility: ${facName(n)}`];
    if (feeAll !== null) lines.push(`Fee: ${iskShort(feeAll)}`);
    return { jobs, runs: `${counted(jobs, 'job')} × ${counted(per, 'run')}`, per: perText, copy: lines.join('\n') };
  }

  const dl = (rows: ReadonlyArray<readonly [string, string]>): HTMLElement => {
    const l = el('dl');
    for (const [k, v] of rows) l.append(el('dt', { text: k }), el('dd', { text: v }));
    return l;
  };

  function drawer(n: Next, key: string): HTMLElement {
    const dr = el('div', { cls: 'in-drawer', t: 'step-detail' });
    if (n.kind === 'start') {
      const f = startFields(n);
      dr.append(dl([['Character', charName(n)], ['Facility', facName(n)], ['Jobs', f.runs], ['Per job', f.per], ['Materials', matText(n) || '—']]));
      const act = el('span', { cls: 'in-act' });
      act.append(btn('step-copy', 'Copy job details', { ico: 'copy', on: () => { st.fallback = copy(f.copy) ? null : { key, text: f.copy }; draw(); } }));
      dr.append(act);
      if (st.fallback?.key === key) dr.append(fallback(st.fallback.text));
      dr.append(el('span', { cls: 'in-note', text: 'We tick this when ESI shows the jobs. Nothing here marks a job started.' }));
    } else if (n.kind === 'deliver') {
      dr.append(dl([['ESI jobs', n.esiJobIds.length > 0 ? n.esiJobIds.join(', ') : counted(n.jobIds.length, 'job')], ['Facility', facName(n)], ['State', 'Ready to deliver']]),
        el('span', { cls: 'in-note', text: 'Deliver the jobs in the game. We tick this when ESI shows them delivered.' }));
    } else if (n.kind === 'blocked') {
      dr.append(dl([['Waiting for', blockReason(n.reason)], ['Affects', n.esiJobIds.length > 0 ? n.esiJobIds.join(', ') : counted(n.jobIds.length, 'job')]]));
      if (st.fallback?.key === key) dr.append(fallback(st.fallback.text));
    } else {
      dr.append(dl([['Where', n.kind === 'haul' ? `${pn(n.from)} → ${pn(n.to)}` : pn(n.from)], ['State', 'Planned']]),
        el('span', { cls: 'in-note', text: 'Haul and Buy are not jobs. You mark them done; we mark one done ourselves only after you confirm "looks done".' }));
    }
    return dr;
  }

  function fallback(text: string): HTMLElement {
    const box = el('div', { cls: 'in-copy', t: 'copy-fallback' });
    box.setAttribute('role', 'status');
    const ta = el('textarea', { cls: 'in-copyf', t: 'copy-field' });
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.setAttribute('rows', '4');
    ta.setAttribute('aria-label', 'Job details, selected for copying');
    const acts = el('span', { cls: 'in-bact' });
    acts.append(btn('copy-close', 'Close', { on: () => { st.fallback = null; draw(); } }));
    box.append(el('b', { text: 'Copy did not go through.' }), el('span', { text: 'The text below is selected. Press Ctrl+C to copy it.' }), ta, acts);
    // Focus moves to the field when it first appears only: a later redraw (a price landing) must not pull the focus back.
    if (st.fallback !== null && st.fallback.selected !== true) {
      st.fallback.selected = true;
      queueMicrotask(() => { try { focusField(ta); } catch { /* the field is still selectable by hand */ } });
    }
    return box;
  }

  function jobAsk(n: Next): HTMLElement | null {
    const a = d.runner.asks(d.projectId).find((x) => n.jobIds.includes(x.jobKey));
    if (a === undefined) return null;
    const box = el('span', { cls: 'in-ask', t: 'job-ask' });
    if (n.kind !== 'start') box.setAttribute('data-kind', n.kind);
    const one = a.candidates.length === 1;
    const t = el('span');
    t.append(el('b', { text: one ? 'Is this your job?' : 'Which of these is your job?' }), document.createTextNode(` ${one ? `ESI job ${a.candidates[0]} looks like this step.` : 'Several ESI jobs fit this step.'}`));
    box.append(t);
    // The ask sits inside the clickable row: its buttons must not toggle the drawer.
    const stop = (b: HTMLElement): HTMLElement => { b.addEventListener('click', (e: Event) => e.stopPropagation()); return b; };
    for (const c of a.candidates) box.append(stop(btn('job-confirm', one ? 'Yes, this one' : `Job ${c}`, { pri: one, id: String(c), on: () => { void answer(a.jobKey, c); } })));
    box.append(stop(btn('job-reject', one ? 'No' : 'None of these', { on: () => { void answer(a.jobKey, null); } })));
    return box;
  }

  /**
   * The control of a blocked row follows the engine's action (engine track_state.go): restart copies the job details to
   * start it again (the cancelled producers' on a producer-blocked row; with none in the plan it re-plans), replan re-plans, buy opens Materials, change_priority goes to Projects, where the priority is set; only buy_instead
   * draws Buy instead and I have a copy now. An action this build does not know draws no control.
   */
  function blockedControls(n: Next, key: string): HTMLElement[] {
    const a = n.action;
    const tag = (b: HTMLElement): HTMLElement => { if (a !== null) b.setAttribute('data-act', a); return b; };
    const off = d.replan === undefined;
    const replan = (): HTMLElement => tag(btn('replan', 'Re-plan', { pri: true, off, on: () => { void startReplan({}, n.reason ?? 'A step is blocked.'); } }));
    const byProducer = PRODUCER_REASONS.has(n.reason ?? '');
    switch (a) {
      // A producer-blocked row with no cancelled producer in the plan (basis_missing fallback) has nothing to copy: its own fields
      // are the consumer's, blocked and empty, so it re-plans instead.
      case 'restart': if (byProducer && n.restart.length === 0) return [replan()];
        return [tag(btn('step-copy', 'Copy job details', { on: () => {
        const t = (byProducer ? n.restart : [n]).map((x) => startFields(x).copy).join('\n\n');
        st.fallback = copy(t) ? null : { key, text: t };
        if (st.fallback !== null) open.add(key);
        draw();
      } }))];
      case 'replan': return [replan()];
      case 'buy': return [tag(btn('step-open-materials', 'Open Materials', { on: () => d.onNav?.('materials') }))];
      case 'change_priority': return [tag(btn('step-priority', 'Change priority', { on: () => d.onBack?.() }))];
      case 'buy_instead': return [tag(btn('step-buy-instead', 'Buy instead', { off, on: () => { void choose(n, 'buy_instead'); } })),
        tag(btn('step-have-copy', 'I have a copy now', { off, on: () => { void choose(n, 'have_copy'); } }))];
      default: return [];
    }
  }

  function row(n: Next, idx: number, steps: Record<string, unknown>[]): HTMLElement[] {
    const id = `${n.kind}:${idx}`;
    const isOpen = open.has(id);
    const r = el('div', { cls: 'in-step2', t: 'step-row' });
    r.setAttribute('data-id', id);
    r.setAttribute('data-group', n.kind);
    r.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    r.addEventListener('click', () => { if (open.has(id)) open.delete(id); else open.add(id); draw(); });
    const verb = GROUPS.find((g) => g[0] === n.kind);
    r.append(el('span', { cls: 'in-verb2', t: 'step-verb', text: verb?.[1] ?? n.kind }));
    const sub = n.kind === 'start' ? `${startFields(n).runs} · ${n.seconds === null ? '' : span(n.seconds)}`
      : n.kind === 'deliver' ? `${n.esiJobIds.length || n.jobIds.length} job${(n.esiJobIds.length || n.jobIds.length) === 1 ? '' : 's'} ready`
        : n.kind === 'blocked' ? blockReason(n.reason)
          : `${n.quantity === null ? '' : `${fmtInt(n.quantity)} · `}${n.kind === 'haul' ? `${pn(n.from)} → ${pn(n.to)}` : pn(n.from)}`;
    const mid = item(n.typeId, tn(n.typeId), { sub: el('span', { cls: 'in-sub2', text: sub }) });
    const px = n.kind === 'buy' ? price(n.typeId, n.quantity) : null;
    if (px !== null) mid.querySelector('[class="in-itx"]')?.append(px);
    const act = el('span', { cls: 'in-act' });
    const manual = n.kind === 'haul' || n.kind === 'buy';
    if (manual || n.kind === 'blocked') act.setAttribute('data-w', '1');
    act.append(chip('step-job-state', CHIP_OF[n.kind] ?? 'planned', CHIP[CHIP_OF[n.kind] ?? 'planned'] ?? ''));
    const stop = (b: HTMLElement): HTMLElement => { b.addEventListener('click', (e: Event) => e.stopPropagation()); return b; };
    if (manual) {
      const key = stepKey(n);
      act.append(stop(btn('step-done', 'Done', { on: () => { void write('step_done_manual', key); } })), stop(btn('step-skip', 'Skip', { on: () => { void write('step_skipped', key); } })));
    } else if (n.kind === 'blocked') {
      for (const b of blockedControls(n, id)) act.append(stop(b));
    }
    r.append(mid, act);
    const out: HTMLElement[] = [r];
    if (n.kind === 'buy' && steps.some((s) => s.step === stepKey(n) && s.hint === 'looks_done')) {
      const lk = el('span', { cls: 'in-ask', t: 'step-looks-done' });
      const t = el('span');
      t.append(el('b', { text: 'Looks done.' }), document.createTextNode(` Stock shows ${fmtInt(n.quantity ?? 0)} ${tn(n.typeId)} in ${pn(n.from)}.`));
      lk.append(t, stop(btn('step-done', 'Confirm done', { on: () => { void write('step_done_manual', stepKey(n)); } })));
      r.append(lk);
    }
    // An open ask shows on the row of any Next kind, not only Start; a row of another kind names its kind (data-kind).
    const ask = jobAsk(n);
    if (ask) r.append(ask);
    if (isOpen) out.push(drawer(n, id));
    return out;
  }

  // ---- the page ------------------------------------------------------------------------------------------------------------------------
  /** Paints the page and keeps the focus where it was: a price or a read redraws the rows under the user's hands. */
  function draw(): void {
    if (disposed) return;
    const held = document.activeElement as HTMLElement | null;
    const at = held !== null && root.contains(held) ? placeOf(root, held) : null;
    paint();
    if (at === null || root.contains(held)) return;
    const next = (Array.from(root.querySelectorAll('[data-t]')) as HTMLElement[]).find((n) => placeOf(root, n) === at);
    next?.focus();
  }
  function paint(): void {
    shown = [];
    const run = d.runner.latest(d.projectId);
    if (!st.loaded && run === undefined && st.error === null) { page(...loading()); return; }
    if (st.error !== null && (run === undefined || !run.ok)) { page(msg('error', 'msg-error', 'Jobs are not readable', plainError(st.error))); return; }
    if (run === undefined) { page(...loading()); return; }
    if (!run.ok) { page(msg('error', 'msg-error', 'Jobs are not readable', plainError(run.error))); return; }
    const res = rec(run.result);
    const entry = d.store.getProjectIndex().find((e) => e.id === d.projectId);
    const jobs = list(res.jobs).map(rec);
    const steps = list(res.steps).map(rec);
    const next = blockedNext(res, jobs, list(res.next).map(nextOf));
    // The carried keys Track leaves out of its plan count in the meter and in Done, as on the card.
    const carried = carriedCounts(run.carried);
    const delivered = jobs.filter((j) => j.state === 'delivered').length + carried.filter((c) => c.delivered).length;
    const total = jobs.length + carried.length;
    const todo = next.length;
    const wait = jobs.filter((j) => j.state === 'running').length;
    const done = delivered + steps.filter((s) => s.state === 'done' || s.state === 'skipped').length;
    const kids: HTMLElement[] = [];
    if (st.error !== null) kids.push(msg('error', 'msg-error', 'That did not work', plainError(st.error)));
    if (st.official) kids.push(officialNotice('Build: steps are tracked from ESI jobs as usual. Materials ready, Looks done and the sync gaps stay off until stock is read.', () => d.onHelp?.()));
    { const rn = pageNotice(st, run, d.runner, d.projectId); if (rn !== undefined) kids.push(rebaselineNotice(rn, () => { st.dismissed = true; draw(); })); }
    if (d.recompute !== undefined && !st.offerLater) {
      const rc = d.recompute;
      kids.push(recomputeOffer(rc.versions, (ticked) => { void rc.run(ticked).then(() => refresh(), (e: unknown) => { st.error = errText(e); draw(); }); }, () => { st.offerLater = true; draw(); }, rc.places));
    }
    if (st.draft !== null) kids.push(replanFacts(st.draft.draft, st.draft.why));
    const head = el('div', { cls: 'in-head2', t: 'build-head' });
    const title = el('h3', { text: `${entry?.name ?? 'Project'} · revision ${entry?.headRev ?? num(res.rev) ?? 0}` });
    const product = list(rec(res.plan).nodes).map(rec).find((n) => n.depth === 0);
    const productId = num(product?.typeId);
    head.append(productId === null ? title : item(productId, str(product?.name) ?? tn(productId), { nameEl: title }));
    const meter = el('div', { cls: 'in-meter' });
    const prog = el('div', { cls: 'in-prog' });
    const fill = el('i');
    fill.setAttribute('style', `width:${total === 0 ? 0 : Math.round((delivered / total) * 100)}%`);
    prog.append(fill);
    meter.append(prog, el('span', { cls: 'in-mono', text: `${delivered} / ${counted(total, 'job')}` }));
    head.append(meter);
    const tiles = el('div', { cls: 'in-tiles' });
    tiles.setAttribute('data-n', '3');
    for (const [t, label, n] of [['counter-todo', 'To do', todo], ['counter-wait', 'Waiting', wait], ['counter-done', 'Done', done]] as const) {
      const tile = el('div', { cls: 'in-tile', t });
      tile.append(el('span', { cls: 'in-lab', text: label }), el('span', { cls: 'in-big', text: String(n) }));
      tiles.append(tile);
    }
    head.append(tiles);
    const stockAsOf = st.official ? 0 : num(res.stockAsOf) ?? 0;
    head.append(agesBlock(num(res.jobsAsOf) ?? 0, stockAsOf, d.nowMs()));
    kids.push(head);
    const staged = stagesOf(res, jobs);
    if (staged !== null) kids.push(staged.chips);
    const drift = list(res.drift).map(rec).filter((x) => typeof x.node === 'string' && typeof x.basisRuns === 'number' && typeof x.liveRuns === 'number')
      .map((x) => ({ node: x.node as string, basisRuns: x.basisRuns as number, liveRuns: x.liveRuns as number }));
    const suggested = list(res.warnings).some((w) => rec(w).code === 'replan_suggested');
    const reason = d.replanReason?.() ?? null;
    if (d.replan !== undefined && st.draft === null && (drift.length > 0 || suggested || reason !== null)) {
      const rev = entry?.headRev ?? num(res.rev) ?? 0;
      const why = drift.length === 0 && !suggested && reason !== null ? reason : driftText(drift, rev);
      kids.push(msg('warn', 'replan-prompt', 'The plan no longer matches', `${why} Re-plan? This creates revision ${rev + 1}; revision ${rev} keeps its job list.`,
        btn('replan', 'Re-plan', { pri: true, on: () => { void startReplan({}, why); } })));
    }
    // delivered and total both count the carried keys, so the empty state compares them and never jobs.length
    if (next.length === 0 && total > 0 && delivered === total) {
      // what Track does next (runner.ts writeSummary): only an active project is moved to Done; a paused one waits for Resume
      const then = entry?.status === 'paused' ? 'Resume the project to move it to Done.' : entry?.status === 'done' || entry?.status === 'archived' ? 'The project is in Done.' : 'The project moves to Done.';
      kids.push(msg(OK, 'msg-empty', 'Everything delivered', `${delivered} of ${counted(total, 'job')} delivered. ${then}`));
    } else if (next.length === 0) {
      kids.push(msg(OK, 'msg-empty', 'Nothing to do right now', 'Running jobs finish in the game. This list updates when ESI shows them.'));
    } else {
      const list = el('div', { cls: 'in-rows in-flush', t: 'steps-list' });
      for (const [kind, name, hint] of GROUPS) {
        const rows = next.map((n, i) => [n, i] as const).filter(([n]) => n.kind === kind);
        if (rows.length === 0) continue;
        const g = el('div', { cls: 'in-group', t: 'step-group' });
        g.setAttribute('data-group', kind);
        g.append(el('h4', { text: `${name} · ${hint}` }));
        if (kind === 'buy' && market !== null) {
          needs = wholeSums(rows.map(([n]) => n));
          shown = [...needs.keys()];
          market.sync();
          const mv = market.view(rows[0]![0].typeId);
          g.append(el('div', { cls: 'in-px-head', t: 'px-head', text: `S ${hubName} sell · B ${hubName} buy${mv.noMine === true ? '' : ` · M ${mv.marketName}`}` }));
          if (market.label !== null) g.append(market.label);
        }
        for (const [n, i] of rows) g.append(...row(n, i, steps));
        list.append(g);
      }
      kids.push(list);
    }
    if (staged?.table) kids.push(...staged.table);
    page(...kids);
  }

  /** The stage chips of the plan's staged jobs and, when one is picked, its table; null when no node of the plan has a stage and jobs. */
  function stagesOf(res: Record<string, unknown>, jobs: Array<Record<string, unknown>>): { chips: HTMLElement; table?: HTMLElement[] } | null {
    const js = new Map<string, string>();
    for (const j of jobs) { const id = str(j.id), s = str(j.state); if (id !== null && s !== null) js.set(id, s); }
    const parts = list(rec(res.plan).nodes).map(rec).map((n) => ({ typeId: num(n.typeId), name: str(n.name) ?? tn(num(n.typeId) ?? 0), stage: engineStage(n),
      states: list(n.jobIds).filter((x): x is string => typeof x === 'string').map((id) => js.get(id) ?? 'planned') }))
      .filter((p) => p.stage !== null && p.states.length > 0);
    if (parts.length === 0) return null;
    const done = (states: readonly string[]): number => states.filter((s) => s === 'delivered').length;
    const rowsOf = new Map<string, Array<{ typeId?: number | null; name: string; states: string[] }>>();
    const chips = el('div', { cls: 'in-stages', t: 'stage-chips' });
    const all: string[] = [];
    const chip0 = (id: string, label: string, states: readonly string[]): void => {
      const b = el('button', { cls: 'in-stage', t: 'stage-chip', text: `${label} ` });
      b.setAttribute('data-id', id);
      b.setAttribute('aria-pressed', String(st.stage === id));
      b.append(el('small', { text: `${done(states)} / ${states.length}` }));
      b.addEventListener('click', () => { st.stage = st.stage === id ? null : id; draw(); });
      chips.append(b);
    };
    const summary: Array<{ name: string; states: string[] }> = [];
    for (const [stage, id, label] of STAGE_CHIPS) {
      const mine = parts.filter((p) => p.stage === stage);
      if (mine.length === 0) continue;
      const states = mine.flatMap((p) => p.states);
      rowsOf.set(id, mine);
      summary.push({ name: label, states });
      all.push(...states);
      chip0(id, label, states);
    }
    chip0('delivered', 'Delivered', all);
    rowsOf.set('delivered', [...summary, { name: 'All stages', states: all }]);
    const rows = st.stage === null ? undefined : rowsOf.get(st.stage);
    if (rows === undefined) return { chips };
    const table = el('div', { cls: 'in-rows in-stt', t: 'stage-table' });
    const h = el('div', { cls: 'in-cols in-stg in-head' });
    h.append(el('span', { text: 'Part' }), el('span', { cls: 'in-num', text: 'Done' }), el('span', { text: 'State' }));
    table.append(h);
    rows.forEach((r, i) => {
      const row = el('div', { cls: 'in-cols in-stg in-row', t: 'stage-row' });
      row.setAttribute('data-id', `${st.stage}-${i}`);
      const s = stageState(r.states);
      // The Delivered table lists stages, not items, so its rows have no type.
      row.append(r.typeId ? item(r.typeId, r.name) : el('span', { cls: 'in-name', text: r.name }), el('span', { cls: 'in-num', text: `${done(r.states)} / ${r.states.length}` }), chip('step-job-state', s, CHIP[s] ?? s));
      table.append(row);
    });
    const label = STAGE_CHIPS.find(([, id]) => id === st.stage)?.[2].toLowerCase();
    const note = el('p', { cls: 'in-note', t: 'stage-types', text: label === undefined ? 'All stages of the plan.' : `${counted(rows.length, `${label} type`)}.` });
    return { chips, table: [table, note] };
  }

  // ---- reads ---------------------------------------------------------------------------------------------------------------------------
  /** Reads the answer again; `keep` is an earlier error (a refused answer) that the read must not wipe. */
  async function refresh(keep: string | null = null): Promise<void> {
    try { await d.runner.runOnce({ also: [d.projectId] }); st.error = keep; } catch (e) { st.error = errText(e); }
    st.loaded = true;
    draw();
    ask();
  }
  async function probe(): Promise<void> {
    if (d.assets === undefined) return;
    try { const a = await d.assets.jobs(); st.official = !a.ok && a.state === 'not-official'; } catch { st.official = false; }
  }

  draw();
  const ready = (async (): Promise<void> => {
    await probe();
    if (d.runner.latest(d.projectId) === undefined) await refresh(); else { st.loaded = true; draw(); ask(); }
  })();
  const dispose = (): void => {
    disposed = true;
    market?.dispose();
    for (const off of offs) off?.();
    icons.dispose();
  };
  return { ready, refresh, dispose };
}
