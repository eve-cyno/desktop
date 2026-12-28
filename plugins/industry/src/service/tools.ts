// The four tools of evecyno.industry. Every answer is library class and holds only what may leave the plugin: plan
// totals, per-run material and time factors, steps with a build-or-supply choice, stage progress counts and the plan's length.
// Nothing the user holds, owns or runs leaves: no stock, no owned blueprint, no job row, no character, no skill, no slot, no location, and nothing a
// location can be read from (no per-job fee term, no system cost index, no structure tax). rigsE4 does tell a coarse security band (a rig's
// factor scales with the system's security: three values), which is accepted under the disclosed rig terms: a band is not a location.
//
// - Gross plan: the totals, steps and factors come from a second engine run of the head revision made as if nothing were in
//   stock: no stock places and no stock snapshot, no owned blueprint (only the levels the user assumed stay), no character (no
//   assignment unit, no assist pins, zero skills), a user's or Assist's `stock` decision planned as `buy`, and no default decision
//   (create stores the engine's choices, which followed stock and work in progress, as decidedBy `default`). Two projects that differ only in stock or in
//   the blueprints they own answer the same. The engine is not changed; the run is cached per revision for GROSS_TTL_MS.
// - No location in the totals: fee = EIV x (Index x SC x RC + Tax + SCC + Alpha), so with one facility feesIsk / EIV (or
//   totalIsk - buyIsk, or perUnitIsk) gives the system cost index to 1e-4, and the public indices name a few systems. The gross run plans
//   every facility system with a cost index of 0 for every activity (given, not left out: a missing index is index_missing and an
//   incomplete plan) and with the structure tax 0 (an owner's tax fingerprints a structure). The live indices are never read.
// - Owned blueprints: ME and TE go out only as plan input, read from the gross plan's job. An owned blueprint's levels
//   are never read: the gross input drops every blueprint the user owns (blueprints[t].assumed === false), so a job of that type uses
//   the plan's default levels, the same as for a user who does not own it.
// - Stage counts: the jobs in total per stage are the gross plan's (the card's own come from the net plan and fall with stock and job
//   rows); the jobs done are the card's delivered count, capped at that total.
// - Choices: `build` or `supply`; a stock and a buy decision both go out as supply, so holdings cannot be told from purchases.
// - AI proposals (industry_propose) live in the session's page memory on the head revision (track/ai-proposals.ts); nothing is stored.
//   industry_run_assist asks the session's Assist for proposals and answers only how many there are and the finish change.
import type { Live } from '../plan/snapshots.js';
import { buildPlanCall } from '../plan/run.js';
import type { PlanInput } from '../plan/input.js';
import { engineStage } from '../plan/labels.js';
import { planSummary } from '../project/create.js';
import { assistEnabled } from '../plan/assist.js';
import { STAGES } from '../store/stages.js';
import type { ProjectEntry, Revision, Settings } from '../store/schema.js';
import type { ProposalsResult } from '../track/propose.js';
import type { AiProposals } from '../track/ai-proposals.js';
import { ZERO_SKILLS } from '../ui/wizard-steps.js';
import { ServiceFault, BAD_PARAMS } from './accept.js';
import type { IndustryRefs } from './refs.js';
import { REASON_MAX, TOOL_NAMES } from './pack.js';
import type { ToolName } from './pack.js';

export type ErrorStatus = 'not_found' | 'stale' | 'assist_off' | 'busy' | 'limit' | 'no_project' | 'no_engine';
export type ToolResult = { status: 'ok'; class: 'library'; data: Record<string, unknown> } | { status: ErrorStatus; class: 'library' };

/** What the gross run may add from the live public reads: hub prices and adjusted prices. Never stock, skills or cost indices. */
export type PublicPrices = Partial<Pick<Live, 'prices' | 'adjustedPrices'>>;

export interface ToolsSession {
  proposals(projectId: string): Promise<ProposalsResult | null | undefined>;
  aiProposals(projectId: string): AiProposals;
}

export interface ToolsDeps {
  readonly store: {
    getSettings(): Settings;
    getProjectIndex(): readonly ProjectEntry[];
    getRev(id: string, rev: number): Revision | null;
  };
  /** The engine's Plan call; null when the engine cannot plan. */
  readonly engine: { plan(p: Record<string, unknown>): Promise<unknown> } | null;
  readonly now: () => number;
  readonly refs: IndustryRefs;
  /** The project the user has open, if any: the summary's default. */
  readonly openProject?: () => string | null;
  /** The Track session; null before it started. */
  readonly session?: () => ToolsSession | null;
  /** The engine's Recipe call: it names a blueprint to copy or invent, which the engine's plan leaves without a name. */
  readonly recipe?: (p: { typeId: number }) => Promise<unknown>;
  /** The public prices of the plan's types; without it the gross plan has no prices (its ISK fields read unknown). */
  readonly prices?: (typeIds: readonly number[], input: PlanInput) => Promise<PublicPrices>;
  /** How long a call waits for the prices (default PRICE_WAIT_MS); the host's service call deadline is 30 s. */
  readonly priceWaitMs?: number;
}

export interface IndustryTools { call(params: unknown): Promise<ToolResult> }

/** How long a gross plan of one revision is reused. */
export const GROSS_TTL_MS = 600_000;
const GROSS_MAX = 8;
const MAX_PROJECTS = 20, MAX_PRODUCTS = 20, MAX_STEPS = 40, NAME_MAX = 80;
/**
 * How long a summary waits for the public prices of a cold cache (the ESI gateway is paced, so 55 types pass the host's 30 s deadline).
 * Past it the answer is the unpriced plan: its ISK fields read unknown (never a guess). The fill goes on in the price cache, and the
 * partial plan is not kept, so the next call is priced.
 */
export const PRICE_WAIT_MS = 10_000;
/** An ISK amount the gross plan could not price. */
export const UNKNOWN_ISK = 'unknown';

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Rec : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const int = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const nat = (v: unknown): number => (int(v) && v >= 0 ? v : 0);
const name = (v: unknown, fallback: string): string => (typeof v === 'string' && v !== '' ? v : fallback).slice(0, NAME_MAX);

const ok = (data: Rec): ToolResult => ({ status: 'ok', class: 'library', data });
const err = (status: ErrorStatus): ToolResult => ({ status, class: 'library' });
const bad = (): never => { throw new ServiceFault('bad_params', BAD_PARAMS); };

/** Hundredths of ISK as a decimal string with two digits ("-12.30"). */
export function iskText(h: bigint): string {
  const neg = h < 0n, a = neg ? -h : h;
  return `${neg ? '-' : ''}${a / 100n}.${(a % 100n).toString().padStart(2, '0')}`;
}
const big = (v: unknown): bigint | null => (int(v) ? BigInt(v) : null);
const isk = (v: unknown): string => { const b = big(v); return b === null ? UNKNOWN_ISK : iskText(b); };

// ---- arguments ----

function args(p: unknown): { tool: ToolName; a: Rec } {
  const r = rec(p);
  if (typeof p !== 'object' || p === null || Array.isArray(p)) return bad();
  for (const k of Object.keys(r)) if (k !== 'tool' && k !== 'args') bad();
  if (typeof r.tool !== 'string' || !(TOOL_NAMES as readonly string[]).includes(r.tool)) bad();
  if (r.args !== undefined && (typeof r.args !== 'object' || r.args === null || Array.isArray(r.args))) bad();
  return { tool: r.tool as ToolName, a: rec(r.args) };
}
function only(a: Rec, keys: readonly string[]): void { for (const k of Object.keys(a)) if (!keys.includes(k)) bad(); }
function optStr(a: Rec, k: string, max = 24): string | undefined {
  const v = a[k];
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > max) bad();
  return v as string;
}
function reqStr(a: Rec, k: string): string { const v = optStr(a, k); return v === undefined ? bad() : v; }

// ---- the gross run ----

/** The engine's activity ids (prices/fees.ts ACTIVITY_IDS): a gross index row names every one. */
const ACTIVITIES = [1, 3, 4, 5, 8, 11] as const;

/** The head revision's input as the gross run plans it: nothing in stock, nothing owned, no character, no clone state, no structure tax. */
export function grossInput(input: Rec): PlanInput {
  const g = structuredClone(input);
  delete g.stockPlaces; delete g.assignmentUnit; delete g.assistPins; delete g.reserve; delete g.alpha;
  if (g.facilities !== undefined) {
    const fs: Rec = {};
    for (const [id, f] of Object.entries(rec(g.facilities))) {
      const c: Rec = { ...rec(f), taxE4: 0 };
      delete c.activityTaxE4;
      fs[id] = c;
    }
    g.facilities = fs;
  }
  const bps = rec(g.blueprints);
  const kept: Rec = {};
  for (const [t, b] of Object.entries(bps)) if (rec(b).assumed === true) kept[t] = b;
  if (g.blueprints !== undefined) g.blueprints = kept;
  if (g.decisions !== undefined) {
    // A default decision is the engine's own choice stored at create, and it followed stock (stock when stock met the demand) and
    // work in progress: the gross run leaves it out and the engine's policy decides again without them. The user's and Assist's stay.
    const d: Rec = {};
    for (const [k, v] of Object.entries(rec(g.decisions))) {
      if (rec(v).decidedBy === 'default') continue;
      d[k] = rec(v).choice === 'stock' ? { ...rec(v), choice: 'buy' } : v;
    }
    g.decisions = d;
  }
  return g;
}

/** The gross cost indices: 0 for every activity in every facility system of the input. */
export function grossIndices(input: PlanInput): Record<number, Record<number, number>> {
  const out: Record<number, Record<number, number>> = {};
  for (const f of Object.values(rec(input.facilities))) {
    const sys = rec(f).systemId;
    if (int(sys) && sys > 0) out[sys] = Object.fromEntries(ACTIVITIES.map((a) => [a, 0]));
  }
  return out;
}

const planTypeIds = (plan: Rec): number[] => [...new Set(list(plan.nodes).map((n) => rec(n).typeId).filter(int))].sort((a, b) => a - b);

export function createIndustryTools(deps: ToolsDeps): IndustryTools {
  const gross = new Map<string, { at: number; plan: Promise<Rec> }>();
  /** Gross plans made without their prices because the price read ran past the bound: never cached. */
  const partial = new WeakSet<Rec>();

  async function grossPlan(engine: NonNullable<ToolsDeps['engine']>, rev: Revision): Promise<Rec> {
    const input = grossInput(rev.input);
    const base: Live = { now: deps.now(), skills: { ...ZERO_SKILLS }, indices: grossIndices(input) };
    let plan = rec(await engine.plan(buildPlanCall(input, base).params));
    if (deps.prices !== undefined) {
      const wait = deps.priceWaitMs ?? PRICE_WAIT_MS;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<'late'>((res) => { timer = setTimeout(() => res('late'), wait); });
      const got = await Promise.race([deps.prices(planTypeIds(plan), input).catch(() => null), late]);
      clearTimeout(timer);
      if (got === 'late') { partial.add(plan); return plan; }
      const p = got;
      // Only the prices are taken from the answer, whatever else it carries (cost indices included).
      if (p !== null) {
        const live: Live = {
          ...base,
          ...(p.prices === undefined ? {} : { prices: p.prices }),
          ...(p.adjustedPrices === undefined ? {} : { adjustedPrices: p.adjustedPrices }),
        };
        plan = rec(await engine.plan(buildPlanCall(input, live).params));
      }
    }
    return plan;
  }

  /** Names the nodes the engine left without one (a copy or invention job's blueprint) from the recipe, in place; a failed lookup leaves the node bare. */
  async function named(plan: Rec): Promise<Rec> {
    const recipe = deps.recipe;
    if (recipe === undefined) return plan;
    await Promise.all(list(plan.nodes).map(rec).filter((n) => int(n.typeId) && (typeof n.name !== 'string' || n.name === '')).map(async (n) => {
      const r = rec(await recipe({ typeId: n.typeId as number }).catch(() => null));
      if (typeof r.name === 'string' && r.name !== '') n.name = r.name;
    }));
    return plan;
  }

  /** The gross plan of revision `rev` of project `id`, from the cache when fresh; null when the engine refused or failed. */
  async function grossOf(engine: NonNullable<ToolsDeps['engine']>, id: string, rev: Revision): Promise<Rec | null> {
    const key = JSON.stringify([id, rev.rev]);
    const now = deps.now();
    let c = gross.get(key);
    if (c === undefined || now - c.at > GROSS_TTL_MS) {
      c = { at: now, plan: grossPlan(engine, rev).then(named) };
      gross.set(key, c);
      while (gross.size > GROSS_MAX) gross.delete(gross.keys().next().value as string);
    }
    try {
      const plan = await c.plan;
      if (partial.has(plan) && gross.get(key) === c) gross.delete(key);
      return plan;
    } catch {
      if (gross.get(key) === c) gross.delete(key);
      return null;
    }
  }

  const entryOf = (id: string): ProjectEntry | undefined => deps.store.getProjectIndex().find((e) => e.id === id);
  const visible = (e: ProjectEntry): boolean => e.status !== 'archived';

  // ---- industry_plan_summary ----

  function projectList(): ToolResult {
    const l = deps.store.getProjectIndex().filter(visible).slice(0, MAX_PROJECTS);
    if (l.length === 0) return err('no_project');
    return ok({ projects: l.map((e) => ({ ref: deps.refs.projectRef(e.id), name: name(e.name, 'Project'), revision: nat(e.headRev) })) });
  }

  async function summary(a: Rec): Promise<ToolResult> {
    only(a, ['projectRef']);
    const ref = optStr(a, 'projectRef');
    let id: string | null;
    if (ref !== undefined) {
      id = deps.refs.projectId(ref);
      if (id === null) return err('not_found');
    } else {
      id = deps.openProject?.() ?? null;
      if (id === null || entryOf(id) === undefined || !visible(entryOf(id)!)) return projectList();
    }
    const e = entryOf(id);
    if (e === undefined) return err('not_found');
    if (deps.engine === null) return err('no_engine');
    const rev = deps.store.getRev(id, e.headRev);
    if (rev === null) return err('not_found');
    const plan = await grossOf(deps.engine, id, rev);
    if (plan === null) return err('busy');
    const projectId = id;
    const step = (key: string): string => deps.refs.stepRef({ projectId, rev: rev.rev, key });

    const nodes = list(plan.nodes).map(rec);
    const products = list(plan.targets).map(rec).slice(0, MAX_PRODUCTS).flatMap((t) => {
      const n = nodes.find((x) => x.typeId === t.typeId && typeof x.key === 'string' && x.kind !== 'leaf');
      return n === undefined ? [] : [{ ref: step(n.key as string), name: name(n.name, `Type ${String(t.typeId)}`), quantity: nat(t.quantity) }];
    });

    const t = rec(plan.totals), cost = rec(t.cost);
    const perUnit = list(cost.perUnit).map(rec);
    const totals = {
      jobs: nat(t.jobs), manufacturingRuns: nat(t.manufacturingRuns), reactionRuns: nat(t.reactionRuns), inventionAttempts: nat(t.inventionAttempts),
      incomplete: t.incomplete === true ? 1 : 0,
      buyIsk: isk(cost.buy), feesIsk: isk(cost.fees), totalIsk: isk(cost.total),
      // The engine leaves the per-unit cost out for several targets (their shared parts have no fair split): so does this answer.
      perUnitIsk: perUnit.length === 1 ? isk(perUnit[0]!.cost) : UNKNOWN_ISK,
    };

    const decisions = rec(rec(rev.input).decisions);
    const steps = nodes.filter((n) => typeof n.key === 'string' && n.kind !== 'leaf');
    // Stage counts: the jobs in total are the gross plan's (the card's own totals come from the net plan, so they fall with stock and
    // the job rows Track keeps); the jobs done are the card's delivered count capped at that total. A stage only the net plan holds
    // adds nothing.
    const grossJobs = new Map(planSummary(plan, rev.input).stages.map((s) => [s.kind, s.total] as const));
    const done = new Map((e.summary.stages ?? []).map((s) => [s.kind, nat(s.done)] as const));
    const stages = STAGES.flatMap((s) => {
      const count = steps.filter((n) => engineStage(n) === s).length;
      const total = grossJobs.get(s) ?? 0;
      if (count === 0 && total === 0) return [];
      return [{ stage: s, steps: count, jobsDone: Math.min(done.get(s) ?? 0, total), jobsTotal: total }];
    });
    const stepRows = steps.slice(0, MAX_STEPS).map((n) => {
      const d = decisions[n.key as string];
      // A default decision went into the gross run as nothing (grossInput): the choice is the gross plan's, as for no decision.
      const dec = d === undefined || rec(d).decidedBy === 'default' ? null : rec(d);
      const choice = dec !== null ? (dec.choice === 'build' ? 'build' : 'supply') : (list(n.jobIds).length > 0 ? 'build' : 'supply');
      const by = dec === null ? 'default' : (dec.decidedBy === 'assist' || dec.decidedBy === 'default' ? dec.decidedBy : 'user');
      return { ref: step(n.key as string), name: name(n.name, `Type ${String(n.typeId)}`), activity: name(n.kind, 'step').slice(0, 24), choice, decidedBy: by };
    });

    return ok({
      ref: deps.refs.projectRef(id), name: name(e.name, 'Project'), revision: nat(e.headRev),
      products, totals, stages, steps: stepRows,
      finishHours: typeof plan.makespan === 'number' && plan.makespan > 0 ? Math.round(plan.makespan / 3600) : 0,
    });
  }

  // ---- industry_explain_job ----

  /** The step behind a ref on the project's head: not_found for an unknown ref or project, stale for an older revision. */
  function headStep(ref: string): { projectId: string; rev: Revision; key: string } | ErrorStatus {
    const s = deps.refs.step(ref);
    if (s === null) return 'not_found';
    const e = entryOf(s.projectId);
    if (e === undefined) return 'not_found';
    if (e.headRev !== s.rev) return 'stale';
    const rev = deps.store.getRev(s.projectId, s.rev);
    return rev === null ? 'not_found' : { projectId: s.projectId, rev, key: s.key };
  }

  const factorE4 = (levelPct: number, structureE4: unknown, rigs: unknown): number => {
    let f = (100 - levelPct) / 100 * (int(structureE4) ? structureE4 : 10_000) / 10_000;
    for (const r of list(rigs)) if (int(r)) f *= r / 1e10;
    return Math.max(0, Math.round(f * 10_000));
  };
  const rigsE4 = (rigs: unknown): number => { let f = 1; for (const r of list(rigs)) if (int(r)) f *= r / 1e10; return Math.max(0, Math.round(f * 10_000)); };

  async function explain(a: Rec): Promise<ToolResult> {
    only(a, ['stepRef']);
    const s = headStep(reqStr(a, 'stepRef'));
    if (typeof s === 'string') return err(s);
    if (deps.engine === null) return err('no_engine');
    const plan = await grossOf(deps.engine, s.projectId, s.rev);
    if (plan === null) return err('busy');
    const node = list(plan.nodes).map(rec).find((n) => n.key === s.key);
    const job = list(plan.jobs).map(rec).find((j) => typeof j.id === 'string' && j.id.startsWith(`${s.key}:`));
    if (node === undefined || job === undefined) return err('not_found');
    const m = rec(job.material), t = rec(job.time);
    const me = nat(m.me ?? job.me), te = nat(t.te ?? job.te);
    const f = rec(rec(rec(s.rev.input).facilities)[typeof job.facility === 'string' ? job.facility : '']);
    // No location. No fee term (any ISK term gives the EIV, the EIV and the index term give the system cost index, the
    // index a system) and no security: only the facility kind and the per-run factors the plan applies. rigsE4 still tells a coarse
    // security band (three values), accepted under the disclosed rig terms: a band is not a location.
    const facility = { kind: int(f.structureTypeId) && f.structureTypeId > 0 ? 'structure' : 'npc' };
    return ok({
      ref: deps.refs.stepRef({ projectId: s.projectId, rev: s.rev.rev, key: s.key }),
      name: name(node.name, `Type ${String(node.typeId)}`), activity: name(node.kind, 'step').slice(0, 24),
      planInput: { me, te },
      perRun: {
        materialFactorE4: factorE4(me, m.structureE4, m.rigFactorsE10),
        timeFactorE4: factorE4(te, t.structureE4, t.rigFactorsE10),
        structureE4: nat(m.structureE4 ?? 10_000), rigsE4: rigsE4(m.rigFactorsE10),
      },
      facility,
    });
  }

  // ---- industry_propose, industry_run_assist ----

  const assistOn = (): boolean => assistEnabled(deps.store.getSettings());

  /** assist_off, and the project's Assist pane learns the AI asked (its ai-assist-off header). */
  function askedWhileOff(id: string | null): ToolResult {
    if (id !== null) deps.session?.()?.aiProposals(id).noteAskedWhileOff();
    return err('assist_off');
  }

  function propose(a: Rec): ToolResult {
    only(a, ['stepRef', 'choice', 'reason']);
    const ref = reqStr(a, 'stepRef');
    if (a.choice !== 'build' && a.choice !== 'buy') bad();
    const reason = optStr(a, 'reason', REASON_MAX);
    if (!assistOn()) return askedWhileOff(deps.refs.step(ref)?.projectId ?? null);
    const s = headStep(ref);
    if (typeof s === 'string') return err(s);
    const session = deps.session?.() ?? null;
    if (session === null) return err('no_engine');
    const ai = session.aiProposals(s.projectId);
    const r = ai.add(s.rev.rev, { stepKey: s.key, choice: a.choice as 'build' | 'buy', ...(reason === undefined ? {} : { reason }) });
    if (r === 'limit' || r === 'stale') return err(r);
    return ok({ posted: r === 'posted', pending: ai.list().length });
  }

  async function runAssist(a: Rec): Promise<ToolResult> {
    only(a, ['projectRef']);
    const ref = optStr(a, 'projectRef');
    if (!assistOn()) return askedWhileOff(ref === undefined ? (deps.openProject?.() ?? null) : deps.refs.projectId(ref));
    let id: string | null;
    if (ref !== undefined) {
      id = deps.refs.projectId(ref);
      if (id === null || entryOf(id) === undefined) return err('not_found');
    } else {
      id = deps.openProject?.() ?? null;
      if (id === null || entryOf(id) === undefined) return err('no_project');
    }
    const session = deps.session?.() ?? null;
    if (session === null) return err('no_engine');
    let p: ProposalsResult | null | undefined;
    try { p = await session.proposals(id); } catch { return err('busy'); }
    if (p === null) return askedWhileOff(id);
    if (p === undefined || 'error' in p) return err('busy');
    session.aiProposals(id).markRequested(p.key);
    const change = Number.isFinite(p.finishAll) && Number.isFinite(p.finish) ? Math.round((p.finishAll - p.finish) / 3600) : 0;   // whole hours, as finishHours
    return ok({ count: p.proposals.length, finishChangeHours: Object.is(change, -0) ? 0 : change });
  }

  return {
    async call(params) {
      const { tool, a } = args(params);
      switch (tool) {
        case 'industry_plan_summary': return summary(a);
        case 'industry_explain_job': return explain(a);
        case 'industry_propose': return propose(a);
        case 'industry_run_assist': return runAssist(a);
      }
    },
  };
}
