// Project creation: the wizard draft and one Plan answer become revision 1 and the index entry.
//
// Revision 1 holds the plan input only: the draft's user choices and ESI ids, every make-or-buy choice the engine took
// written out as a decision (so a later re-plan keeps the same job ids), and the levels of every blueprint of the chain.
// Nothing of the answer itself is stored (no node, job, price, stock or skill); the index entry keeps a derived summary.
import { inputsHash } from '../plan/canonical.js';
import type { Digest } from '../plan/canonical.js';
import { rebasePins } from '../plan/assist.js';
import type { AssistPin } from '../plan/assist.js';
import { basisOf, PLAN_INCOMPLETE } from '../plan/basis.js';
import { planOnce } from '../plan/run.js';
import { plainText, withinLimit } from '../plan/job-guard.js';
import { heldKind, safeLevels } from '../plan/flip-levels.js';
import { splitOnlyIfBuilt } from '../plan/split.js';
import type { PlanClient } from '../plan/run.js';
import type { Live } from '../plan/snapshots.js';
import type { BlueprintRow } from '../assets/types.js';
import { STAGES, engineStage } from '../plan/labels.js';
import type { LabelClient, Stage } from '../plan/labels.js';
import type { Assume, FacilityProfile, ProjectEntry, Revision, StageCount } from '../store/schema.js';
import type { Store } from '../store/store.js';
import type { Reserved } from '../track/reserve.js';
import { StoreError } from '../store/store.js';
import { STORE_FULL_TEXT } from '../store/budget.js';
import { projectTotal, storable, totalLacks } from './total.js';
import type { Formula } from './total.js';
import { createUuid7 } from '../store/uuid7.js';

export interface CreateDraft { name: string; input: Record<string, unknown>; profiles?: readonly FacilityProfile[]; /** The project's assumptions; revision 1 keeps a copy. */ assume?: Assume;
  /** The reaction formulas no pilot owns, for the project total; never stored. Absent, nobody asked (total.ts projectTotal). */ formulas?: readonly Formula[] }
export interface CreateDeps {
  store: Pick<Store, 'createProject' | 'clearDraft'>;
  client: PlanClient & LabelClient;
  /** The live reads of the wizard (stock, blueprints, prices, skills, slots): sent to the engine, never stored. */
  live: Live;
  clock: { now(): number };
  newId?: () => string;
  digest?: Digest;
  /**
   * What the other active reserving projects hold (Runner.reservedAll), read when the plan is made: the new project plans on the stock
   * they leave free, as its re-prices do. Absent or undefined, the stock goes out whole.
   */
  reserved?: () => Reserved | undefined;
}
export type CreateResult = { ok: true; id: string } | { ok: false; text: string };

export type Decision = { choice?: 'build' | 'buy' | 'stock'; decidedBy?: 'user' | 'default' | 'assist'; pinned?: boolean; buyQuantity?: number };
export type BlueprintLevels = { me: number; te: number; runs: number; assumed: boolean };

const MAKES = new Set(['manufacturing', 'reaction', 'schematic']);

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const big = (v: unknown): bigint | null => {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isSafeInteger(v)) return BigInt(v);
  return null;
};
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);
const nodesOf = (result: unknown): Record<string, unknown>[] => {
  const n = rec(result).nodes;
  if (!Array.isArray(n)) throw new Error(PLAN_INCOMPLETE);
  return n.map(rec);
};

/** The project card's numbers; `targetCount` is left out only for an input with no target, which the engine refuses. */
export type CardSummary = { stages: StageCount[]; qty?: number; targetCount?: number; jobsTotal: number };

/**
 * The card summary of one Plan answer and the input it planned: the jobs of each stage in stage order, empty stages left
 * out, `done` 0 (creation tracks no progress); a job counts under the engine stage of its node (PlanNode.stage, engine 2.2.0; the job id's
 * `typeId:activity` part names the node), and a job whose node has no stage, or one this version does not know, counts only in `jobsTotal`. `qty` is the target
 * quantity of a one-target project; several targets keep their count only. Rebuilt from a revision's input and one Plan call, it is
 * the same numbers.
 */
export function planSummary(result: unknown, input: Record<string, unknown>): CardSummary {
  const stageByKey = new Map<string, Stage | null>();
  for (const n of nodesOf(result)) if (typeof n.key === 'string') stageByKey.set(n.key, engineStage(n));
  const jobs = list(rec(result).jobs).map(rec);
  const count = new Map<Stage, number>();
  for (const j of jobs) {
    const stage = typeof j.id === 'string' ? stageByKey.get(j.id.split(':').slice(0, 2).join(':')) : undefined;
    if (stage) count.set(stage, (count.get(stage) ?? 0) + 1);
  }
  const targets = list(input.targets).map(rec);
  const qty = targets.length === 1 ? int(targets[0]!.quantity) : null;
  return {
    stages: STAGES.filter((k) => count.has(k)).map((kind) => ({ kind, done: 0, total: count.get(kind)! })),
    ...(qty !== null && qty > 0 ? { qty } : {}),
    ...(targets.length > 0 ? { targetCount: targets.length } : {}),
    jobsTotal: jobs.length,
  };
}

/**
 * Every manufacturing, reaction and schematic node of the answer, with its make-or-buy choice written out: the draft's own
 * decisions as given; otherwise build when the node runs jobs or work in progress meets its demand, stock when stock meets its whole demand, else buy. A bought leaf a
 * decision could build carries a `rebuildKey` (the node key of that build): its choice, stock or buy, goes under that key, so a
 * later price rise under the `cheapest` policy keeps the buy.
 */
export function explicitDecisions(result: unknown, userDecisions: unknown): Record<string, Decision> {
  const out: Record<string, Decision> = {};
  // A `__proto__` key (JSON.parse makes it an own key) would set the prototype and make `key in out` true for its fields: skipped.
  for (const [k, v] of Object.entries(rec(userDecisions))) if (k !== '__proto__') out[k] = splitOnlyIfBuilt(structuredClone(v)) as Decision;
  // A node the engine blocked (a blocking warning names it; it has no job) was meant to be built: storing it as a default buy would
  // keep it bought after the facility is fixed. The engine keeps its netting, so stock that meets the demand still reads stock.
  const blocked = new Set(list(rec(result).warnings).map(rec).filter((w) => w.severity === 'blocking' && typeof w.node === 'string').map((w) => w.node as string));
  for (const n of nodesOf(result)) {
    const rebuild = n.kind === 'leaf' && typeof n.rebuildKey === 'string';
    const key = rebuild ? n.rebuildKey : n.key;
    if (typeof key !== 'string' || !(rebuild || (typeof n.kind === 'string' && MAKES.has(n.kind))) || key in out) continue;
    const runs = big(n.runs) ?? 0n;
    const demand = big(n.demand) ?? 0n;
    const stock = big(n.stock) ?? 0n;
    const wip = big(n.wip) ?? 0n;
    // Work in progress that meets the demand (with stock, no new run) is a build: the jobs are the user's own (they carry over).
    const choice = runs > 0n || (wip > 0n && stock + wip >= demand) ? 'build' : stock === demand ? 'stock' : !rebuild && blocked.has(key) ? 'build' : 'buy';
    out[key] = { choice, decidedBy: 'default', pinned: false };
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * The levels of every blueprint of the chain, keyed by blueprint type: manufacturing nodes that run jobs and copy nodes, then the
 * blueprints that ran no job (a part bought or covered by stock), at the draft's levels or, from `owned` (the rows the plan was made
 * with), at an original's: a later flip of such a part to Build then plans it as the wizard would have.
 * Only a manufacturing node writes assumed levels; a copy node writes only an owned original's, and only for a type with no manufacturing
 * node that runs jobs: the manufacture node's levels win whatever the node order (a copy job runs at ME 0 TE 0). An original keeps its
 * levels (`assumed: false`) and wins over an assumed one; the others keep the draft's entry (an assumed one, or `assumed: false` for one
 * owned outside the ticked places) or the levels the engine used. Reaction formulas have no levels, and those of an invented copy come from the invention.
 *
 * The copies at the project's places get no level: a stored one replaces the level of every copy and of the runs beyond them, while the
 * engine reads each copy at its own. A re-plan gives it the copies again (track/held.ts), so its answer is the one of Create.
 */
export function usedBlueprints(result: unknown, assumed: unknown, owned: readonly BlueprintRow[] = []): Record<string, BlueprintLevels> {
  const given = rec(assumed);
  const nodes = nodesOf(result);
  const jobs = list(rec(result).jobs).map(rec);
  const invented = new Set(nodes.filter((n) => n.kind === 'invention').map((n) => int(n.typeId) ?? Number(String(n.key).split(':')[0])));
  const out = new Map<string, BlueprintLevels>();
  const manufactured = new Set(nodes.filter((n) => n.kind === 'manufacturing' && (big(n.runs) ?? 0n) > 0n).map((n) => int(rec(n.blueprint).typeId)));
  const copies = (type: number): boolean => heldKind(owned, type) === 'copy';
  for (const n of nodes) {
    if (typeof n.key !== 'string') continue;
    const copy = n.kind === 'copy';
    if (!copy && !(n.kind === 'manufacturing' && (big(n.runs) ?? 0n) > 0n)) continue;
    const bp = rec(n.blueprint);
    const job = jobs.find((j) => typeof j.id === 'string' && j.id.startsWith(`${n.key}:`));
    const type = int(bp.typeId) ?? (copy ? int(n.typeId) : null) ?? int(job?.blueprintTypeId);
    if (type === null || copies(type)) continue;
    const fromOriginal = bp.source === 'owned';
    // A copy node never writes assumed levels: the manufacture node's levels win (a copy runs at ME 0 TE 0).
    if (copy && (!fromOriginal || manufactured.has(type))) continue;
    if (!fromOriginal && invented.has(type)) continue;
    const key = String(type);
    if (fromOriginal) {
      out.set(key, { me: int(bp.me) ?? 0, te: int(bp.te) ?? 0, runs: 0, assumed: false });
    } else if (!out.has(key)) {
      const g = rec(given[key]);
      out.set(key, typeof g.assumed === 'boolean' && int(g.me) !== null && int(g.te) !== null
        ? { me: g.me as number, te: g.te as number, runs: 0, assumed: g.assumed }
        : { me: int(n.me) ?? 0, te: int(n.te) ?? 0, runs: 0, assumed: true });
    }
  }
  // The rest of the chain ran no job. A blocked manufacturing node (a hull whose parts are unbuildable) is part of it: its demand on the parts
  // depends on its level, or a re-plan at the engine default would size the parts differently from the plan the user saw.
  for (const [key, v] of Object.entries(given)) {
    const g = rec(v);
    if (!out.has(key) && !invented.has(Number(key)) && !copies(Number(key)) && typeof g.assumed === 'boolean' && int(g.me) !== null && int(g.te) !== null) out.set(key, { me: g.me as number, te: g.te as number, runs: 0, assumed: g.assumed });
  }
  // A formula a reaction job of this plan runs on has no levels.
  const kinds = new Map(nodes.map((n) => [String(n.key), n.kind]));
  const formulas = new Set(jobs.filter((j) => typeof j.id === 'string' && kinds.get(j.id.split(':').slice(0, 2).join(':')) === 'reaction').map((j) => int(j.blueprintTypeId)));
  for (const type of new Set(owned.map((r) => r.typeId))) {
    const own = out.has(String(type)) || copies(type) || invented.has(type) || formulas.has(type) ? null : safeLevels(owned, type);
    if (own !== null) out.set(String(type), { ...own, runs: 0, assumed: false });
  }
  return Object.fromEntries([...out].sort(([a], [b]) => Number(a) - Number(b)));
}

/** Plans the draft once, stores revision 1 and the index entry, then clears the draft. Every refusal is a text for the user. */
export async function createFromDraft(draft: CreateDraft, deps: CreateDeps): Promise<CreateResult> {
  try {
    const at = deps.clock.now();
    const iso = new Date(at).toISOString();
    // A revision-making call: it asks for the frozen decisions, which become the revision's basis as built with the claims.
    const reserved = deps.reserved?.();
    // The engine is given the blueprints of the ticked places only.
    const places = new Set(list(draft.input.stockPlaces)), here = (deps.live.blueprints ?? []).filter((r) => places.has(r.placeId));
    const live = deps.live.blueprints === undefined ? deps.live : { ...deps.live, blueprints: here };
    const once = await planOnce(withinLimit(deps.client), { input: draft.input, profiles: draft.profiles }, live, {
      frozen: true, ...(draft.assume?.slotLimits === undefined ? {} : { slotLimits: draft.assume.slotLimits }),
      ...(reserved === undefined ? {} : { reserved }),
    });
    const result = rec(once.result);
    const basis = basisOf(result);
    const input = { ...once.input };
    // The draft's accepted pins count from the plan's live reads; revision 1 counts from its creation.
    if (Array.isArray(input.assistPins)) {
      const pins = rebasePins(input.assistPins as AssistPin[], deps.live.now, at);
      if (pins.length > 0) input.assistPins = pins; else delete input.assistPins;
    }
    const decisions = explicitDecisions(result, input.decisions);
    if (Object.keys(decisions).length > 0) input.decisions = decisions; else delete input.decisions;
    const blueprints = usedBlueprints(result, input.blueprints, here);
    if (Object.keys(blueprints).length > 0) input.blueprints = blueprints; else delete input.blueprints;
    if (typeof result.engineVersion !== 'string' || typeof result.sdeBuild !== 'string') throw new Error(PLAN_INCOMPLETE);
    // No job, no project: Review turns Create off for such a plan, and this keeps a Create that slipped through (a click while the plan was made again) from storing one.
    if (list(result.jobs).length === 0) throw new Error('The plan builds nothing, so no project was created.');
    const id = (deps.newId ?? createUuid7({ now: () => deps.clock.now() }))();
    const rev: Revision = {
      id, rev: 1, baseRev: null, createdAt: at, basis,
      sdeBuild: result.sdeBuild, engineVersion: result.engineVersion,
      inputsHash: await inputsHash(input, basis, deps.digest), input,
    } as Revision;
    if (draft.assume !== undefined) rev.assume = structuredClone(draft.assume);
    // The total Review showed (total.ts). An incomplete plan's sum would read low, so it is left out.
    const total = projectTotal(result, deps.live, input, draft.formulas ?? null);
    // The Store holds an amount of at most ISK_DIGITS_MAX digits; a larger total would fail its validator with an opaque reason.
    if (total !== null && storable(total) === null) throw new Error('The plan cost is too large to store, so the project was not created. Plan fewer items or a smaller quantity.');
    const costLacks = total === null ? undefined : totalLacks(result, deps.live, input, draft.formulas ?? null);
    const makespan = int(result.makespan);
    const card = planSummary(result, input);
    const entry: ProjectEntry = {
      id, name: draft.name, status: 'active', priority: 0, headRev: 1, createdAt: iso,
      summary: {
        derived: true, asOf: iso,
        ...(total !== null ? { costTotal: total.toString() } : {}),
        ...(costLacks !== undefined ? { costLacks } : {}),
        ...(makespan !== null ? { finishAt: new Date(at + makespan * 1000).toISOString() } : {}),
        ...card,
      },
    };
    await deps.store.createProject(entry, rev);
    // The project exists now: a draft that cannot be cleared stays behind, but the creation stands.
    try { await deps.store.clearDraft(); } catch { /* the wizard offers the draft again; nothing is lost */ }
    return { ok: true, id };
  } catch (e) {
    if (e instanceof StoreError && e.code === 'store_full') return { ok: false, text: STORE_FULL_TEXT };
    return { ok: false, text: plainText(e, 'The project could not be created.') };
  }
}

/**
 * The wizard's Create seam (`WizardDeps.create`): creates the project from the request and resolves with its id; throws the refusal
 * text, so the wizard shows it and keeps the draft.
 */
export function wizardCreate(deps: Omit<CreateDeps, 'live'>): (request: CreateDraft & { live: Live }) => Promise<string> {
  return async (request) => {
    const r = await createFromDraft({ name: request.name, input: request.input, profiles: request.profiles, ...(request.assume !== undefined ? { assume: request.assume } : {}), ...(request.formulas !== undefined ? { formulas: request.formulas } : {}) }, { ...deps, live: request.live });
    if (!r.ok) throw new Error(r.text);
    return r.id;
  };
}
