// The full Plan of the wizard, with the live reads (stock, blueprints, prices, fees, skills, slots) behind the later steps.
// Nothing here is stored: the input is built from the wizard state (user choices and ids), the answer is read defensively and kept for the session only.
import { agedAt } from './ages.js';
import { monotonic } from '../facilities/budget.js';
import { ALWAYS_SPLIT } from '../plan/split.js';
import { fullSkills, mergeSkills, NAMED_SKILLS, sameTimes } from '../plan/skills.js';
import type { EsiSkills, Skills } from '../plan/skills.js';
import { levelsOf, bestLevels } from '../plan/skills.js';
import { booksOut, completeCost, extrasOf, reacts, sumTotal, volumesOut } from '../project/total.js';
import { skillsFailure } from '../plan/esi-skills.js';
import { BASE_SLOTS, busyUntil, corpSlotsUnread, slotJobsOf, slotTotals, slotsOf } from '../plan/slots.js';
import type { BusyLists, SlotCount } from '../plan/slots.js';
import { indicesFor } from '../plan/fees.js';
import { planOnce } from '../plan/run.js';
import { checkJobs, plainSize, withinLimit, withoutBuy, rowsClient } from '../plan/job-guard.js';
import type { PlanSizeError } from '../plan/job-guard.js';
import { defaultTriple } from '../plan/invention-skills.js';
import { assignByLoad, memberOf } from '../plan/assign-load.js';
import { ablePilots, spreadNote, spreadPass } from '../plan/spread-pass.js';
import type { AssistPin } from '../plan/assist.js';
import type { AssignmentUnit, LoadPilot } from '../plan/assign-load.js';
import { capJobLimit, jobRows, laterPasses, overCap } from '../plan/longest.js';
import type { JobRow, Splits } from '../plan/longest.js';
import { formulaLive, pricedOf, withBasis } from '../plan/snapshots.js';
import type { Live } from '../plan/snapshots.js';
import type { InventionTriple } from '../plan/invention-skills.js';
import { STAGES } from '../store/stages.js';
import type { Stage } from '../store/stages.js';
import { engineStage } from '../plan/labels.js';
import type { Avail, BlueprintRow, StockRowResult } from '../assets/types.js';
import { freshUntil } from '../prices/cache.js';
import type { MarketCell, PriceCell, PriceState, RequestOptions } from '../prices/cache.js';
import { HUB_LABEL, basisOf, homeIsHub, marketReady } from '../prices/basis.js';
import type { Basis } from '../prices/basis.js';
import { volumeE4Of } from '../prices/haul.js';
import { bounded, REPRICE_READ_MS } from '../project/reprice-prices.js';
import type { Timer } from '../prices/gateway.js';
import { planHaul } from '../plan/haul-plan.js';
import type { PlanHaul } from '../plan/haul-plan.js';
import type { Market } from '../prices/depth.js';
import { HUBS, hubOf } from '../prices/hubs.js';
import type { MyMarket } from '../store/schema.js';
import type { StructureState } from '../prices/structure.js';
import { counted } from '../plural.js';
import { reservedWire } from '../track/reserve.js';
import { LABELS, readFailure } from './codes.js';
import { safeLevels } from '../plan/flip-levels.js';
import type { BpModel, Ctx, Target, WState } from './wizard-steps.js';
import { formulaIds, formulasUnread } from './formula-ids.js';
import type { FormulaPricing } from './formulas.js';
import { ZERO_SKILLS, asList, asRecord, bpModel, clientOf, num, inventedBlueprints, inventsOf, inventionTypeIds, outsideRows, planNodes, recipeOf, targetsOf } from './wizard-steps.js';

export interface FNode {
  key: string; typeId: number; kind: string; activity: number; depth: number; demand: number; stock: number;
  buildCost: bigint | null; buyCost: bigint | null;
  /** The engine's runs of this node; absent where the answer names none. */
  runs?: number;
  /** The blueprint the engine planned this node with (absent on a bought node): its type, and whether the pilot owns it or the plan assumes it (a reaction formula to buy is one that is not owned). */
  blueprint?: { typeId: number; source: string };
}
/** The engine's fee of one job (hundredths of ISK; the rates are in 1/10000): the total is EIV x (index x structure x rig + tax + SCC + alpha), half up. */
export interface JobFee { eiv: bigint; index: bigint; structureCost: bigint; rigCost: bigint; tax: bigint; scc: bigint; alpha: bigint; total: bigint }
/**
 * One engine job. `stage` is the engine stage of the node the job belongs to (the activity's own stage when the engine named none).
 * `id` is the engine's job id ("typeId:activity:ordinal"), `node` the key of the node the job belongs to (the folded key `read` uses for nodes);
 * `characterId` and `member` are the pilot the engine put the job on (the lane and Who read them). All four are absent on a job the engine did not name.
 */
export interface FJob { typeId: number; activity: number; seconds: number; start: number; end: number; stage: Stage; id?: string; node?: string; characterId?: number; member?: string; fee?: JobFee }
export interface FPlan {
  /** The load assignment of the final pass: node key to the pilot that runs it; empty when no pilot's skills were read. */
  assignment: AssignmentUnit;
  /** The job pins of the last pass; Create saves them with the input. */
  pins: AssistPin[];
  /** The pilots the jobs are spread over; empty when no pilot's skills were read. Create saves it as `assume.spread.pilots`. */
  pool: number[];
  nodes: FNode[]; jobs: FJob[];
  /** Set on a plan made only for its rows (`rowsPlan`): why the state's own plan is refused. It is planned with splitting off, so it has no jobs, times or pilots. */
  tooMany?: PlanSizeError;
  /**
   * Set with `tooMany` when the rows were planned with invention left out: the keys of the nodes whose build cost lacks it, the items made from an
   * invented blueprint and everything built from them. Such a cost is too low to compare with a buy price.
   */
  noInvention?: ReadonlySet<string>;
  /** The reaction formulas this plan would buy, priced; absent when there are none. */
  formulas?: FormulaPricing;
  /** Assets does not share blueprints and the plan runs a reaction: no formula is in the total, and the screens say so (in memory only). */
  formulasOff?: boolean;
  /** The engine's critical path: the ids of the jobs of the chain that ends at the last job, first job first (empty with no job). The lane marks its nodes as the ones that set the date. */
  criticalPath: string[];
  jobCount: number; manufacturingRuns: number; reactionRuns: number;
  cost: { total: bigint; fees: bigint | null } | null; warnings: string[]; notes: string[];
  /** Set when `cost` is null for missing prices alone: the engine's sum of what has one. Never shown; only a comparison of two plans that lack the same reads it (`pricedPart`). */
  pricedCost?: bigint;
  /** The live reads that failed or were missing, in words for Review: each one changes what the plan counts. */
  checks: string[];
  /** Of `checks`: what the times and "You pay" lack, said on Build or buy too. */
  gaps?: Gaps;
  /** The texts of the engine's rule_unverified notes (material_tie, time_rounding): internal, in `warnings` for the engine facts and Track, never shown on Review. */
  internal: string[];
  /** Nodes the engine could not plan (a placement or limit block): one entry per blocking warning that names a node. */
  blocked: Array<{ typeId: number; node: string; code: string; text: string }>;
  /** Every blocking warning of the engine, one per code and type (typeId 0: none named): what makes the total incomplete. */
  blocking: Array<{ code: string; typeId: number }>;
  /** Per blocked node (its `node` string): the types of the plan's nodes below it, found from the recipe inputs (the plan has no edges, and its node order is not depth-first). */
  under: ReadonlyMap<string, ReadonlySet<number>>;
  /** What the plan buys, one row per type: the engine may split a type over rows. */
  buy: Array<{ typeId: number; quantity: number }>;
  /** The state of each price cell when this plan's live read was taken (a type with no cell is absent): what the plan was priced from. */
  priced: ReadonlyMap<number, PriceState>;
  /** The types liveOf priced (and asked the cache for): the only ones a price event can settle. The plan's other nodes (PI) have no cell. */
  typeIds: readonly number[];
  /** node keys whose decision was left out of the planned input: they had no price. */
  unpriced: readonly string[];
  /** Per node key (the folded key `read` uses): the quantity of each input type the node's jobs take, summed over `jobs[].inputs`. A bought node has none. */
  takes: ReadonlyMap<string, ReadonlyMap<number, bigint>>;
  /** Per node key: the blueprints the node's jobs run on. The engine names an invented blueprint, or the copy an invention uses up, only here, never in `takes`. */
  blueprints?: ReadonlyMap<string, ReadonlySet<number>>;
  /** The final pass's `splits` (empty at a 30-day longest job); Create and Track keep them in the stored input. */
  splits: Splits;
  /** The jobs of the final pass that run longer than the longest job (a run longer than the cap cannot be cut). */
  overCap: JobRow[];
  /** Node keys the cap pushed over the engine's job limit (a `job_limit` the first pass did not have). */
  capJobs: string[];
  /** Set when the cap was refused because the plan would pass the 5,000 jobs a saved plan holds (`jobs`: pass 1's estimate, null when the engine's answer was too large); the plan is then pass 1's. */
  capTotal: { jobs: number | null } | null;
  /** Pass 1's jobs, with their runs: what each longest-job option's job count is worked out from, with no engine call. */
  pass1Jobs: JobRow[];
  /** The pilots of the plan have different time skills: pass 1 counts the best of them, so a job count worked out from its jobs is an estimate. */
  jobsAbout?: true;
  /** The final pass's buy lines as the engine returned them (unmerged, `buy` merges them per type). */
  buyLines: Array<{ typeId: number; quantity: number }>;
  /** The hauling of those lines: null when the basis has no usable haul. The landed prices carry `builtIn` already; only `topUp` is extra. */
  haul: PlanHaul | null;
  /**
   * what Home fills, per type (the whole quantity of the Home ladder used, `heldOf`: not capped by the line or the bought quantity, so it may exceed the buy); null when the basis has no Home or
   * `homeScope` is set. `atHub`: Home is the hub itself, so nothing is split (the fill is empty).
   */
  home: { atHub: boolean; fill: ReadonlyMap<number, bigint> } | null;
  /** True when Home is a structure the plan could not read (no host reader, or a cell with a refusal): the plan is priced at Jita alone. */
  homeScope: boolean;
}

/**
 * What You pay: the plan's cost, the contracts' top-up beyond the hauling the landed prices already hold, and the reaction formulas the plan buys
 * (the priced ones; an unpriced formula adds nothing and is named beside the total). Null when the plan has no cost.
 */
export const totalWithHaul = (p: Pick<FPlan, 'cost' | 'haul' | 'formulas'>): bigint | null => sumTotal(p.cost?.total ?? null, p);

/**
 * What the priced part of a plan costs, and what it buys without a price (types with their units, and formulas; '' when nothing). The totals of two
 * plans compare when `lacks` is the same in both: what is left out is then left out of each alike. Null when more than prices is missing.
 */
export function pricedPart(p: Pick<FPlan, 'cost' | 'pricedCost' | 'haul' | 'formulas' | 'blocking' | 'buy'>): { total: bigint; lacks: string } | null {
  const total = sumTotal(p.cost?.total ?? p.pricedCost ?? null, p);
  if (total === null) return null;
  const types = p.cost !== null ? [] : p.blocking.map((b) => `${b.typeId}x${p.buy.find((x) => x.typeId === b.typeId)?.quantity ?? 0}`);
  const formulas = (p.formulas?.lines ?? []).filter((l) => l.cost === null).map((l) => `formula ${l.typeId}`);
  return { total, lacks: [...types, ...formulas].sort().join() };
}

/** How a pooled character's skills were read: `no-scope` without the skills scope, `reauth` when its sign-in must be renewed. */
export type SkillState = 'ok' | 'no-scope' | 'reauth' | 'failed';
/** Skills of the pooled characters; `codes` names the cause of each `reauth` or `failed` read. */
export interface SkillRead { skills: Skills; byChar: Map<number, SkillState>; codes: Map<number, string>; levels: Map<number, number> }
/** The sentences about skills and job fees that were not read, and the fee reads that failed (`at`, epoch ms). */
export interface Gaps { readonly says: readonly string[]; readonly failed: ReadonlyArray<{ readonly read: 'adjustedPrices' | 'costIndices'; readonly at: number }> }
/** Past this many pilots whose skills failed for one reason, one sentence counts them. */
const NAMED_PILOTS = 3;
/** One sentence per pilot whose skills were not read, or one for all of them with the same reason. */
function skillGaps(skill: Pick<SkillRead, 'byChar' | 'codes'>, nameOf: (id: number) => string): string[] {
  const groups = new Map<string, { st: SkillState; why: string; ids: number[] }>();
  for (const [id, st] of skill.byChar) {
    if (st === 'ok') continue;
    const why = st === 'failed' ? readFailure(skill.codes.get(id) ?? '') : '', key = `${st} ${why}`;
    const g = groups.get(key) ?? { st, why, ids: [] };
    groups.set(key, g);
    g.ids.push(id);
  }
  return [...groups.values()].flatMap(({ st, why, ids }) => {
    const many = ids.length > NAMED_PILOTS;
    const say = (who: string): string => st === 'no-scope' ? `Skills of ${who} are not read: ${many ? 'these characters have' : 'the character has'} not allowed Industry to read them, so the plan counts no skill bonuses for them.`
      : st === 'reauth' ? `Skills of ${who} could not be read: sign ${many ? 'these characters' : 'the character'} in again; until then the plan counts no skill bonuses for them.`
      : `Skills of ${who} could not be read (${why}): the plan counts no skill bonuses for them.`;
    return many ? [say(`${ids.length} pilots`)] : ids.map((id) => say(nameOf(id)));
  });
}
export interface LiveRead {
  live: Live; skill: SkillRead; stock: Avail<unknown> | null;
  /** Free slots per pooled character; null when the running jobs cannot be read (official install). */
  slots: Map<number, SlotCount> | null; jobsAvail: Avail<unknown> | null;
  /**
   * the jobs read held no corporation rows (corporation sharing off, or no corporation in scope), so a slot a corporation job of
   * a pooled character holds looks free. False when the jobs were not read. Data only: no view shows it yet.
   */
  corpJobsUnread: boolean;
  /** The adjusted prices were read, and the cost indices when a facility is picked: without them a Build cost lacks its job fees. */
  feesRead: boolean;
  /** The invention question failed while this read was made: the read leaves the state's cache once it settles, so the next one asks again. */
  invFailed?: boolean;
  stockRows: readonly StockRowResult[]; stockAsOf: number | null; bpRows: readonly BlueprintRow[];
  /** One sentence per live read that failed or is missing (no character, no skills scope, no fees), shown on Review. */
  checks: string[];
  gaps: Gaps;
  /** The state of each price cell when the live read was taken; see FPlan.priced. */
  priced: ReadonlyMap<number, PriceState>;
  /** The types liveOf priced and asked the cache for. */
  typeIds: readonly number[];
  /** The lowest Science and Encryption levels among the pooled pilots whose skills were read (an unread pilot counts 0). */
  invDefault: InventionTriple;
}

const big = (v: unknown): bigint | null => {
  if (typeof v === 'number' && Number.isSafeInteger(v)) return BigInt(v);
  if (typeof v === 'string' && /^-?\d+$/.test(v)) return BigInt(v);
  return null;
};

/** The characters in the pool: every signed-in character not set to Out. */
export const pooled = (c: Ctx): number[] => c.deps.characters.map((x) => x.id).filter((id) => !c.s.out.has(id));

/** My market as the price cache reads it. */
export const marketRefOf = (m: Exclude<MyMarket, { kind: 'structure' }>): Market => (m.kind === 'hub' ? hubOf(m.hub) : { region: m.regionId, station: m.stationId });
/** One type at my market: the hub's own cell when my market is the Settings hub, else the market read. */
export function marketCellOf(c: Ctx, m: Exclude<MyMarket, { kind: 'structure' }>, typeId: number): MarketCell | undefined {
  if (m.kind === 'hub' && m.hub === (c.deps.hub ?? 'jita')) {
    const x = c.deps.prices.cell?.(typeId);
    return x === undefined ? undefined : { typeId, pending: x.pending, ...(x.depth ? { depth: x.depth } : {}), ...(x.error ? { error: x.error } : {}), ...(x.depthReason === 'depth_too_large' ? { depthReason: x.depthReason } : {}) };
  }
  return c.deps.prices.marketCell?.(marketRefOf(m), typeId);
}

/** Stock covers the whole need: nothing is left to build or buy. */
export const covered = (n: { stock: number; demand: number }): boolean => n.stock > 0 && n.demand > 0 && n.stock >= n.demand;

/** `input` without the decisions on `keys` (a new object; `input` is not changed). */
export function withoutDecisions<T extends Record<string, unknown>>(input: T, keys: readonly string[]): T {
  const d = input.decisions as Record<string, unknown> | undefined;
  if (d === undefined || !keys.some((k) => Object.hasOwn(d, k))) return input;
  const kept = Object.entries(d).filter(([k]) => !keys.includes(k));
  const out: Record<string, unknown> = { ...input, decisions: Object.fromEntries(kept) };
  if (kept.length === 0) delete out.decisions;
  return out as T;
}

/** `input` with no split above what is left to build or buy in `nodes`, the plan it makes (a new object; `input` is not changed): what the engine buys of it. */
export function cappedSplits<T extends Record<string, unknown>>(input: T, nodes: ReadonlyArray<{ key: string; stock: number; demand: number }>): T {
  const d = input.decisions as Record<string, { buyQuantity?: number }> | undefined;
  if (d === undefined) return input;
  const left = new Map(nodes.map((n) => [n.key, n.demand - n.stock]));
  return { ...input, decisions: Object.fromEntries(Object.entries(d).map(([k, v]) => { const m = left.get(k) ?? 0; return [k, m > 0 && (v.buyQuantity ?? 0) > m ? { ...v, buyQuantity: m } : v]; })) };
}

/**
 * The stored plan input of the wizard state: targets, the user's choices and ids. `buy` overrides the user's Buy set (a what-if).
 * `invents` is the answer to the invention question when the caller holds one (a plan asked for its own target set); else the state's shared answer.
 */
export function inputOf(c: Ctx, targets: Target[], buy: ReadonlySet<string> = c.s.dec, invents: boolean | null = c.s.invents): Record<string, unknown> {
  const { s } = c;
  const input: Record<string, unknown> = { targets, pi: s.pi, split: { ...ALWAYS_SPLIT } };
  // A split rides on a built node only: a key in `buy` (the user's Buy or a what-if) is a plain buy, the engine refuses the whole plan otherwise.
  const decisions = new Map<string, Record<string, unknown>>([...buy].map((k) => [k, { choice: 'buy', decidedBy: 'user' }]));
  for (const [k, q] of s.buyQty) if (q > 0 && !buy.has(k)) decisions.set(k, { choice: 'build', decidedBy: 'user', buyQuantity: q });
  if (decisions.size > 0) input.decisions = Object.fromEntries([...decisions].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const blueprints: Record<string, { me: number; te: number; runs: number; assumed: boolean }> = {};
  for (const id of s.assumedIds) {
    const a = s.assumed.get(id);
    if (a !== undefined && /^\d+$/.test(a.me.trim()) && /^\d+$/.test(a.te.trim())) blueprints[String(id)] = { me: Number(a.me), te: Number(a.te), runs: 0, assumed: true };
  }
  // The engine is shown only the blueprints at the ticked places, so one the player owns elsewhere goes in by its level, or it would plan it at ME 0 TE 0.
  const read = blueprintsRead(s, targets);
  for (const { id, formula } of read?.list ?? []) {
    const own = formula || s.assumedIds.includes(id) ? null : safeLevels(outsideRows(s, read!, id), id);
    if (own !== null) blueprints[String(id)] = { ...own, runs: 0, assumed: false };
  }
  if (Object.keys(blueprints).length > 0) input.blueprints = blueprints;
  if (Object.keys(s.pick).length > 0) input.assign = { ...s.pick };
  if (s.places.length > 0) input.stockPlaces = [...s.places].sort((a, b) => a - b);
  if (s.countBuilt || s.reserve) input.reserve = { ...(s.countBuilt ? { countBuilt: true } : {}), ...(s.reserve ? { reserve: true } : {}) };
  // Stage pins to pooled characters only, in stage order; a pin to a character set to Out stays in the state but is not sent.
  const pool = new Set(pooled(c));
  const pins = STAGES.flatMap((st) => { const id = s.pins.get(st); return id !== undefined && pool.has(id) ? [{ target: st, characterId: id }] : []; });
  if (pins.length > 0) input.assistPins = pins;
  // The project's price basis rides with the input (a carried key: stored, never sent), so the snapshots are priced under it.
  if (s.basis !== null) input.priceBasis = structuredClone(s.basis);
  // A plan that needs invention (the engine said so, see `inventsOf`) carries one plan-wide skill triple: the project's own when set, else the pilots' lowest.
  // A Tech I plan, or one not known yet, sends nothing. The plugin keeps the confidence in 0..10000 and the engine takes 0..9999.
  if (invents === true) {
    const t = s.assume.invention ?? s.invDefault ?? { science1: 0, science2: 0, encryption: 0 };
    const conf = c.deps.store.getSettings?.()?.inventionConfidence ?? 0;
    input.invention = { enabled: true, science1: t.science1, science2: t.science2, encryption: t.encryption, decryptorTypeId: 0, ...(conf > 0 ? { confidenceE4: Math.min(9999, conf) } : {}) };
  }
  return input;
}

/**
 * the cells of the types a read priced whose hub depth was read and has expired since (not being read now): the plan would price them from
 * the best price only. Review and Create read them again first. With `inFlight`, the cells whose re-read is already out are listed too
 * (they are waited for, not asked again).
 */
export function expiredHub(c: Ctx, typeIds: readonly number[], inFlight = false): number[] {
  const { deps } = c;
  if (deps.prices.cell === undefined) return [];
  const now = deps.clock.now();
  return typeIds.filter((t) => {
    const x = deps.prices.cell!(t);
    return x !== undefined && (inFlight || !x.pending) && x.state !== 'depth' && x.depth !== undefined && now >= freshUntil(x.depth);
  });
}

/**
 * A cell whose depth has expired, with that depth kept for the plan (its age is told on Review) until it is read again: a type that had a price
 * never falls to the best price, or out of the total, because of the age of its book. Other cells stay as they are.
 */
function withStale(c: Ctx, cells: PriceCell[]): PriceCell[] {
  const until = new Date(c.deps.clock.now() + 3_600_000).toISOString();
  return cells.map((x) => (x.state !== 'depth' && x.depth !== undefined ? { ...x, state: 'depth' as const, depth: { ...x.depth, expiresAt: until } } : x));
}

/** The types whose hub book is past its age and prices them anyway (`withStale`): the mark of the total counts them as not read. */
const hubOldOf = (cells: readonly PriceCell[]): ReadonlySet<number> => new Set(cells.filter((x) => x.state !== 'depth' && x.depth !== undefined).map((x) => x.typeId));

/** The lines on the order books of `market` that are used past their age: those being read again, and those that could not be. The age is a time in the line (`agedAt`). */
function agedChecks(market: string, cells: readonly Pick<MarketCell, 'pending' | 'depth' | 'error'>[]): string[] {
  const kept = cells.filter((x) => x.depth !== undefined && (x.pending || x.error !== undefined));
  const reading = kept.filter((x) => x.pending), failed = kept.filter((x) => !x.pending);
  const ageOf = (xs: typeof kept): string => agedAt(Math.min(...xs.map((x) => Date.parse(x.depth!.fetchedAt))));
  const out: string[] = [];
  if (reading.length > 0) out.push(`${market} prices: ${counted(reading.length, 'item')} ${reading.length === 1 ? 'is' : 'are'} being read again; Review updates when ${reading.length === 1 ? 'it lands' : 'they land'}. Until then the order book from ${ageOf(reading)} is used.`);
  if (failed.length > 0) out.push(`${market} prices for ${counted(failed.length, 'item')} could not be read again; ${failed.length === 1 ? 'it uses' : 'they use'} the order book from ${ageOf(failed)}.`);
  return out;
}

/** One signed-in pilot as the Who card draws it: skills and free slots read for every pilot, ticked or not. */
export interface PilotRead {
  /** True when the skills were read; false draws "Skills not read" and counts the base slot per pool. */
  skills: boolean;
  /** False when the skills were read and the pilot cannot run reactions: the Together line leaves its reaction slot out. */
  reacts: boolean;
  /** False when the skills were read and the pilot has no Science: such a pilot runs no copy or invention job. */
  science: boolean;
  total: SlotCount;
  /** Free slots; null when the running jobs cannot be read (official install, or the read failed). */
  free: SlotCount | null;
}
const REACTIONS = NAMED_SKILLS.reactions.typeId;
const SCIENCE = NAMED_SKILLS.science.typeId;

/** Skills and running jobs of every signed-in character, ticked or not: the Who card shows the slots of a pilot before the user ticks it. */
export function pilotsOf(c: Ctx): Promise<Map<number, PilotRead>> {
  const { s, deps } = c;
  // One read per key (the characters and the price epoch): every caller of a step, and the drawer's re-plans, share it. A step change drops it.
  const key = JSON.stringify({ c: deps.characters.map((x) => x.id), e: s.priceEpoch });
  if (s.pilots?.key === key) return s.pilots.p as Promise<Map<number, PilotRead>>;
  const p = readPilots(c);
  s.pilots = { key, p };
  p.catch(() => { if (s.pilots?.p === p) s.pilots = null; });
  return p;
}

async function readPilots(c: Ctx): Promise<Map<number, PilotRead>> {
  const { deps } = c;
  const ids = deps.characters.map((x) => x.id);
  const levels = new Map<number, Map<number, number> | null>();
  // All pilots are asked at once (the gateway caps the calls out); the Map is filled in the pilots' order, whatever order the answers land in.
  const read = await Promise.all(ids.map(async (id): Promise<Map<number, number> | null> => {
    if (deps.esi === undefined) return null;
    try { const r = await deps.esi.skills(id); return r !== null ? levelsOf(r) : null; } catch { return null; /* an unread pilot counts the base slots */ }
  }));
  ids.forEach((id, i) => levels.set(id, read[i] ?? null));
  const jr = ids.length === 0 ? null : await deps.assets.jobs({ activeOnly: true, holders: ['char', 'corp'], characterIds: ids }).catch(() => null);
  const out = new Map<number, PilotRead>();
  for (const id of ids) {
    const lv = levels.get(id) ?? null;
    const own = lv ?? new Map<number, number>();
    const total = slotTotals(own);
    // A pilot whose skills were read without Reactions runs no reaction; a reaction slot skill implies it. Unread skills are not judged.
    const reacts = lv === null || (lv.get(REACTIONS) ?? 0) >= 1 || total.reactions > BASE_SLOTS;
    const science = lv === null || (lv.get(SCIENCE) ?? 0) >= 1;
    out.set(id, { skills: lv !== null, reacts, science, total, free: jr !== null && jr.ok ? slotsOf(own, slotJobsOf(jr.value.rows, id)) : null });
  }
  return out;
}

/**
 * The live reads of the current places and pool, once per change. Skills and running jobs are read here and nowhere stored. The books that have
 * expired are asked again, not waited for; `askExpired` false leaves that to the caller (liveAfterRead waits for them).
 */
export function liveOf(c: Ctx, askExpired = true): Promise<LiveRead> {
  const { s, deps } = c;
  const pool = pooled(c);
  // The key holds everything the reads depend on: the targets, the user's facility picks and the places and pool.
  const key = JSON.stringify({ p: s.places, c: pool, t: targetsOf(s) ?? [], pick: s.pick, prof: s.profiles, e: s.priceEpoch });
  if (s.live !== null && s.live.key === key) return s.live.p as Promise<LiveRead>;
  const p = (async (): Promise<LiveRead> => {
    const checks: string[] = [];
    const gaps = { says: [] as string[], failed: [] as Array<Gaps['failed'][number]> };
    const lacks = (text: string): void => { checks.push(text); gaps.says.push(text); };
    const now = deps.clock.now();
    const targets = targetsOf(s) ?? [];
    // The invention question's plan buys the datacores, so they are stocked, priced and given a volume like any node (a failed question leaves them out and the read is dropped below).
    let invFailed = false;
    // Both calls start before the first await: a later `inventsOf` for newer targets must not be overwritten by this read's answer for the older set.
    const [nodes, invIds] = await Promise.all([planNodes(c, targets), inventionTypeIds(c, targets).catch(() => { invFailed = true; return [] as readonly number[]; })]);
    // The reaction formulas the plan would buy are priced like any bought item, so the price cache is asked for them too.
    const formulas = await formulaIds(c, targets).catch(() => []);
    const typeIds = [...new Set([...nodes.map((n) => n.typeId), ...invIds, ...formulas.map((f) => f.typeId)])];
    // skills
    const byChar = new Map<number, SkillState>();
    const codes = new Map<number, string>();
    const esi = new Map<number, EsiSkills>();
    const signedIn = deps.characters.length > 0;
    if (!signedIn) checks.push('No character is signed in: the plan counts no skill bonuses, 1 slot per pool, no running jobs and no job fees.');
    if (deps.esi !== undefined) {
      // All pooled pilots are asked at once; the Maps are filled in the pool's order, whatever order the answers land in.
      const esiPort = deps.esi;
      const settled = await Promise.all(pool.map(async (id): Promise<{ r: EsiSkills | null; e: unknown; failed: boolean }> => {
        try { return { r: await esiPort.skills(id), e: undefined, failed: false }; } catch (e) { return { r: null, e, failed: true }; }
      }));
      pool.forEach((id, i) => {
        const o = settled[i]!;
        if (o.failed) { const f = skillsFailure(o.e); byChar.set(id, f.state); codes.set(id, f.code); }
        else if (o.r === null) byChar.set(id, 'no-scope');
        else { esi.set(id, o.r); byChar.set(id, 'ok'); }
      });
    }
    const nameOf = (id: number): string => deps.characters.find((x) => x.id === id)?.name ?? `character ${id}`;
    for (const w of skillGaps({ byChar, codes }, nameOf)) lacks(w);
    const skills = esi.size > 0 ? mergeSkills(esi) : { ...ZERO_SKILLS };
    const levels = bestLevels([...esi.values()].map(levelsOf));
    // The default invention skills, over the pooled pilots (an unread one counts 0); the wizard state keeps them for the plan input.
    const invDefault = defaultTriple(pool, new Map([...esi].map(([id, r]) => [id, levelsOf(r)] as const)));
    // running jobs: free slots per character for Who; slot totals and when the running jobs free their slots for the engine (2.2.0).
    // A failed jobs read still sends the totals from the skills, without the busy times, and Review says every slot counts as free:
    // without them the engine counts 1 slot per pilot.
    let slots: Map<number, SlotCount> | null = null;
    let totals: Map<number, SlotCount>;
    let busy: Map<number, BusyLists> | null = null;
    let jobsAvail: Avail<unknown> | null = null;
    let corpJobsUnread = false;
    // Corporation rows too: a corporation job a pooled character installed holds that character's slot.
    const jr = await deps.assets.jobs({ activeOnly: true, holders: ['char', 'corp'], characterIds: pool });
    jobsAvail = jr;
    totals = new Map();
    for (const id of pool) {
      const own = esi.get(id);
      totals.set(id, slotTotals(own === undefined ? new Map<number, number>() : levelsOf(own)));
    }
    if (jr.ok) {
      corpJobsUnread = corpSlotsUnread(jr.value.corp);
      slots = new Map(); busy = new Map();
      for (const id of pool) {
        const own = esi.get(id);
        const lv = own === undefined ? new Map<number, number>() : levelsOf(own);
        slots.set(id, slotsOf(lv, slotJobsOf(jr.value.rows, id)));
        busy.set(id, busyUntil(jr.value.rows, id, now));
      }
    } else if (pool.length > 0) checks.push('Running jobs could not be read, so the plan counts every slot as free.');
    // each character's own skills, for the nodes the input gives a character (run.ts sends them only then): every skill, not only those that
    // time a job, because the engine warns when a pilot lacks one that a job needs
    const charSkills = new Map([...esi].map(([id, r]) => [id, fullSkills(levelsOf(r))] as const));
    // stock and blueprints at the ticked places
    let stockRows: readonly StockRowResult[] = [];
    let stockAsOf: number | null = null;
    let stock: Avail<unknown> | null = null;
    let bpRows: readonly BlueprintRow[] = [];
    if (s.places.length > 0) {
      const sr = await deps.assets.stockAt(typeIds, s.places, { characterIds: pool });
      stock = sr;
      if (sr.ok) { stockRows = sr.value.rows; stockAsOf = sr.value.asOf; }
      const bm = await bpModel(c, targets);
      if (bm.av.ok) bpRows = bm.av.value.rows.filter((r) => s.places.includes(r.placeId));
    }
    // prices and fees
    let prices: PriceCell[] | undefined;
    let hubOld: ReadonlySet<number> = new Set();
    let priced: LiveRead['priced'] = new Map();
    if (deps.prices.cell !== undefined) {
      // The estimates are enough to draw; the depth reads go on in the background and the wizard re-plans when they land.
      // Asked once per set of types: a re-plan after a price change reads the cells as they are and does not start the reads again.
      const ask = JSON.stringify([deps.hub ?? 'jita', [...typeIds].sort((a, b) => a - b)]);
      if (s.live?.key === key) s.live.reading = typeIds;
      if (s.asked !== ask) {
        s.asked = ask;
        await (deps.prices.requestQuick ?? deps.prices.request)?.call(deps.prices, typeIds);
      } else if (askExpired) {
        // One whose last read failed is not asked by a re-plan, or a failing ESI would be asked and Review drawn without end: entering Review and Create ask it.
        const expired = expiredHub(c, typeIds).filter((t) => deps.prices.cell!(t)?.error === undefined);
        if (expired.length > 0) void Promise.resolve(deps.prices.request?.call(deps.prices, expired)).catch(() => undefined);
      }
      const cells = typeIds.map((t) => deps.prices.cell!(t)).filter((x): x is PriceCell => x !== undefined);
      prices = withStale(c, cells);
      hubOld = hubOldOf(cells);
      // The cache's own states: an expired book is not 'depth' here, so its landing is seen. A failed read that is out again has not failed yet.
      priced = new Map(cells.map((x) => [x.typeId, x.pending && x.state === 'failed' ? 'estimate' : x.state] as const));
      // The line is built from the cache's own facts for the cells the read asked again: `pending` is being read, `error` is
      // could not be read; a cell that has landed (even one past its ESI expiry since) is counted in neither.
      const hub = HUB_LABEL[deps.hub ?? 'jita'];
      checks.push(...agedChecks(hub, cells.filter((x) => x.state !== 'depth')));
      // The same for a book that was never read: nothing else says that its price is not the order book's.
      const unread = cells.filter((x) => x.depth === undefined && !x.pending && x.error !== undefined);
      for (const [n, one, more] of [[unread.filter((x) => x.estimate !== undefined).length, 'it uses an estimate', 'they use estimates'], [unread.filter((x) => x.estimate === undefined).length, 'it has no price', 'they have no price']] as const) {
        if (n > 0) checks.push(`${hub} prices for ${counted(n, 'item')} could not be read; ${n === 1 ? one : more}.`);
      }
    }
    let adjusted: Live['adjustedPrices'];
    let indices: Live['indices'];
    let feesRead = false;
    // Fees need a signed-in character (the no-character check says so); cost indices need a picked facility to apply to.
    if (deps.fees !== undefined && signedIn) {
      const a = await deps.fees.adjustedPrices();
      feesRead = a.ok;
      if (a.ok) adjusted = a.data; else { lacks(`Adjusted prices could not be read (${readFailure(a.error.code)}): job fees are not counted.`); gaps.failed.push({ read: 'adjustedPrices', at: Date.parse(a.error.at) }); }
      const used = s.profiles.filter((x) => Object.values(s.pick).includes(x.id));
      if (used.length > 0) {
        const ix = await indicesFor(used, deps.fees);
        if (ix.error !== undefined) { lacks(`Cost indices could not be read (${readFailure(ix.error)}): only the cost indices set in your facility profiles are used.`); gaps.failed.push({ read: 'costIndices', at: deps.clock.now() }); }
        if (ix.error !== undefined || ix.refused.length > 0) feesRead = false;
        for (const m of ix.refused) lacks(m);
        if (ix.refused.length === 0) indices = ix.indices;
      }
    }
    const live: Live = {
      now, skills,
      ...(s.places.length > 0 && stock?.ok ? { stock: stockRows } : {}),
      ...(s.places.length > 0 ? { blueprints: bpRows } : {}),
      ...(prices !== undefined ? { prices } : {}),
      ...(hubOld.size > 0 ? { hubOld } : {}),
      ...(adjusted !== undefined ? { adjustedPrices: adjusted } : {}),
      ...(indices !== undefined ? { indices } : {}),
      ...(totals.size > 0 ? { slots: totals } : {}),
      ...(busy !== null ? { busy } : {}),
      ...(charSkills.size > 0 ? { charSkills, levels: new Map([...esi].map(([id, r]) => [id, levelsOf(r)] as const)) } : {}),
    };
    if (s.live?.key === key) s.invDefault = invDefault;
    return { live, skill: { skills, byChar, codes, levels }, stock, slots, jobsAvail, corpJobsUnread, stockRows, stockAsOf, bpRows, checks, gaps, priced, typeIds, invDefault, invFailed, feesRead };
  })();
  s.live = { key, p };
  // A failed read is not kept: the next plan asks again (the official install never answers, so that answer stays). When the running jobs alone
  // failed, the read is kept until the next step: dropping it made every plan of the step read every pilot's skills again, one a second from ESI.
  p.then((r) => {
    const jobsFailed = r.jobsAvail !== null && !r.jobsAvail.ok && r.jobsAvail.state !== 'not-official';
    if (s.live?.p !== p) return;
    if (r.invFailed) s.live = null; else if (jobsFailed) s.live.untilStep = true;
  }, () => undefined);
  p.catch(() => { if (s.live?.p === p) s.live = null; });
  return p;
}

/**
 * The live read with its price cells taken again from the cache. The read is cached from the
 * moment a step opened; depth that landed since is in the cells, and a project created from the cached read would store the older estimates.
 */
export function freshPrices(c: Ctx, live: Live): Live {
  const { deps } = c;
  if (live.prices === undefined || deps.prices.cell === undefined) return live;
  const ids = live.prices.map((x) => x.typeId);
  const cells = ids.map((t) => deps.prices.cell!(t)).filter((x): x is PriceCell => x !== undefined);
  const hubOld = hubOldOf(cells);
  const { hubOld: _was, ...rest } = live;
  return { ...rest, prices: withStale(c, cells), ...(hubOld.size > 0 ? { hubOld } : {}) };
}

/** The live read with the volumes the state holds (a copy) and the types that answered "none"; the second only while volumes are read. */
const withVolumesOf = (c: Ctx, live: Live): Live => {
  const reading = c.deps.volumes !== undefined && c.s.basis !== null && basisOf({ priceBasis: c.s.basis }).haul !== undefined;
  return { ...live, ...(c.s.volumes.size > 0 ? { volumes: new Map(c.s.volumes) } : {}), ...(reading ? { volumeNone: new Set(c.s.volumeNone) } : {}) };
};

/** What the total of `plan` pays for: what it buys, and the formulas with a price. */
const paidOf = (plan: FPlan): { typeId: number; quantity?: number }[] => [...plan.buy, ...(plan.formulas?.lines ?? []).filter((l) => l.cost !== null).map((l) => ({ typeId: l.typeId }))];

/** Whether a volume the plan hauls with is not read now, by the rule of the stored mark (project/total.ts). */
export function volumesLate(c: Ctx, plan: FPlan): boolean {
  const pin = sources.get(plan)?.pin;
  if (pin === undefined || c.s.basis === null) return false;
  return volumesOut(paidOf(plan), withVolumesOf(c, pin.live), { priceBasis: c.s.basis }).size > 0;
}

/** When the oldest of some books was read, those of the hub and those of a second Home market apart; a market without one is left out. */
export interface BooksRead { readonly hub?: number; readonly home?: number }
const oldest = (plan: FPlan, hub: Iterable<number>, home: Iterable<number>): BooksRead => {
  const from = sources.get(plan)!;
  const first = (at: readonly (string | undefined)[]): number | undefined => { const ms = at.map((x) => Date.parse(x ?? '')).filter(Number.isFinite); return ms.length === 0 ? undefined : Math.min(...ms); };
  const atHub = first([...hub].map((t) => { const x = from.cells.get(t); return x?.depth?.fetchedAt ?? x?.estimate?.asOf; })), atHome = first([...home].map((t) => from.pin.homeSeen.get(t)?.at));
  return { ...(atHub === undefined ? {} : { hub: atHub }), ...(atHome === undefined ? {} : { home: atHome }) };
};
/** The books in the total of `plan` that are past their age now, by the rule of the stored mark, so Create would mark the project. A book that was never read is not old. */
export function oldBooks(c: Ctx, plan: FPlan): BooksRead {
  const pin = sources.get(plan)?.pin;
  if (pin === undefined || c.s.basis === null) return {};
  const live = storedLive(c, plan)!;
  if (live.hubOld === undefined && live.homeOld === undefined) return {};
  const out = [...booksOut(paidOf(plan), { ...live, now: c.deps.clock.now() }, { priceBasis: c.s.basis })];
  return oldest(plan, out.filter((t) => live.hubOld?.has(t) === true), out.filter((t) => live.homeOld?.has(t) === true));
}
/** Whether a book in the total of `plan` is past its age now (`oldBooks`). */
export function booksOld(c: Ctx, plan: FPlan): boolean {
  const old = oldBooks(c, plan);
  return old.hub !== undefined || old.home !== undefined;
}
/** The books the total of `plan` was priced from: of each item bought, the hub's, Home's or both. An own price has none. */
export function booksRead(plan: FPlan): BooksRead {
  const from = sources.get(plan);
  if (from === undefined) return {};
  const paid = paidOf(plan).filter((x) => !from.own.has(x.typeId)), atHome = (t: number): bigint => plan.home?.fill.get(t) ?? 0n;
  return oldest(plan, paid.filter((x) => atHome(x.typeId) < (x.quantity ?? 1)).map((x) => x.typeId), paid.filter((x) => atHome(x.typeId) > 0n).map((x) => x.typeId));
}

/** How newer prices moved a total: both figures and whether the first was an estimate, or only `newer` when anything else may have moved it too. */
export type PriceMove = { readonly from: bigint; readonly to: bigint; readonly estimate: boolean } | 'newer';
/**
 * What newer prices did between two plans: null when `now` pays with no newer price than `was`, or when the two totals are the same. The figures are given only
 * when prices alone can have moved them: the same choices, purchases, jobs and fees, both totals there and every book of the second one read.
 */
export function priceMove(c: Ctx, was: FPlan, now: FPlan): PriceMove | null {
  const a = sources.get(was), b = sources.get(now), pa = made.get(was), pb = made.get(now);
  if (a === undefined || b === undefined) return null;
  const later = (x: string | undefined, than: string | undefined): boolean => x !== undefined && (than === undefined || Date.parse(x) > Date.parse(than));
  const newer = paidOf(now).some(({ typeId: t }) => {
    if (b.own.has(t)) return false;
    const x = a.cells.get(t), y = b.cells.get(t);
    return later(y?.depth?.fetchedAt, x?.depth?.fetchedAt) || (y?.depth === undefined && later(y?.estimate?.asOf, x?.estimate?.asOf)) || later(b.pin.homeSeen.get(t)?.at, a.pin.homeSeen.get(t)?.at);
  });
  if (!newer) return null;
  /** What a total depends on besides the prices of the market (the hauled volume follows from them and the purchases). */
  const rest = (p: FPlan, prov: Prov | undefined, from: typeof a): string => {
    const buy = new Map<number, number>();
    for (const x of p.buy) buy.set(x.typeId, (buy.get(x.typeId) ?? 0) + x.quantity);
    const byId = (x: readonly [unknown, unknown], y: readonly [unknown, unknown]): number => (String(x[0]) < String(y[0]) ? -1 : 1);
    return JSON.stringify([[...prov?.dec ?? []].sort(), [...prov?.qty ?? []].sort(byId), prov?.assume, Object.entries(from.pin.live.ownPrices ?? {}).sort(byId).map(([t, x]) => [t, String(x)]),
      [...buy].sort(byId), p.jobCount, (p.formulas?.lines ?? []).map((l) => [l.typeId, l.cost !== null]), String(p.cost?.fees ?? null)]);
  };
  const from = totalWithHaul(was), to = totalWithHaul(now);
  // Home orders that were old when the plan was made count as not read, as in the stored mark.
  const homeOld = (x: typeof a): ReadonlySet<number> => new Set([...x.pin.homeSeen].filter(([, y]) => y.old === true).map(([t]) => t));
  const whole = (p: FPlan, x: typeof a): boolean => booksOut(paidOf(p), { ...x.pin.live, homeOld: homeOld(x) }, { priceBasis: c.s.basis }).size === 0;
  if (pa === undefined || pb === undefined || from === null || to === null || was.blocked.length > 0 || now.blocked.length > 0 || rest(was, pa, a) !== rest(now, pb, b) || !whole(now, b)) return 'newer';
  return from === to ? null : { from, to, estimate: !whole(was, a) };
}

/** When the next book `plan` is priced from passes its age; null when none will. */
export function nextBookEnd(c: Ctx, plan: FPlan): number | null {
  const own = sources.get(plan)?.pin.live.ownPrices ?? {}, now = c.deps.clock.now();
  const ids = plan.typeIds.filter((t) => !Object.hasOwn(own, String(t)));
  const ends = [...ids.map((t) => { const d = c.deps.prices.cell?.(t)?.depth; return d === undefined ? 0 : freshUntil(d); }), ...[...homeBooks(c, ids).values()].map((x) => x.until ?? 0)].filter((x) => x > now);
  return ends.length === 0 ? null : Math.min(...ends);
}

/**
 * The Live Create plans revision 1 on: the one `plan` was made from, so the stored total is the total on screen, whatever has landed since. The books
 * that have passed their age by now are named, for the mark. Null for a plan `fullPlan` did not make.
 */
export function storedLive(c: Ctx, plan: FPlan): Live | null {
  const pin = sources.get(plan)?.pin;
  if (pin === undefined) return null;
  const now = c.deps.clock.now();
  const hubOld = new Set([...(pin.live.hubOld ?? []), ...(pin.live.prices ?? []).filter((x) => x.depth !== undefined && now >= freshUntil(x.depth)).map((x) => x.typeId)]);
  const homeOld = new Set([...pin.homeSeen].filter(([t, x]) => pin.live.home?.has(t) === true && x.until !== undefined && now >= x.until).map(([t]) => t));
  return { ...pin.live, ...(pin.refused ? { homeOff: true } : {}), ...(hubOld.size > 0 ? { hubOld } : {}), ...(homeOld.size > 0 ? { homeOld } : {}) };
}

/** As `storedLive`, for a Create without a plan of its own: the fresh prices, with the volumes Review landed them with (a copy) when the wizard holds some. */
export function createLive(c: Ctx, live: Live): Live {
  const fresh = freshPrices(c, live);
  const withVolumes = withVolumesOf(c, fresh);
  // A structure without access stays unread for good; one whose read only failed is a book the total still lacks.
  const { cells: home, scope: homeOff } = homeCells(c, (live.prices ?? []).map((x) => x.typeId), live.ownPrices);
  // Old Home orders price the total whether their new read is still out or failed, and the mark counts them.
  const now = c.deps.clock.now();
  const homeOld = new Set([...homeBooks(c, [...home?.keys() ?? []])].filter(([, x]) => x.until !== undefined && now >= x.until).map(([t]) => t));
  return { ...withVolumes, ...(home === undefined ? {} : { home }), ...(homeOff ? { homeOff } : {}), ...(homeOld.size > 0 ? { homeOld } : {}) };
}

/**
 * the Home market's cell of each type (a copy), read from where the wizard reads it: the structure reader, or the market read.
 * `cells` is undefined with no Home, with Home at the hub, or when no cell has a read; `scope` is true when Home is a structure that cannot be
 * read (no reader, or refused, `why`): Home is then all or nothing, so no cell is returned and the plan prices at Jita alone. A read that only failed
 * refuses nothing: its orders of before stay. Own-priced types are skipped.
 * A book is kept until it is read again, past its age too, as the hub's (withStale); home-line.ts says so.
 */
export function homeCells(c: Ctx, typeIds: readonly number[], ownPrices?: Record<string, unknown>): { cells?: Map<number, MarketCell>; scope: boolean; why?: StructureState } {
  const home = c.s.basis?.home;
  if (home === undefined || c.s.basis === null || homeIsHub(home, c.s.basis.hub)) return { scope: false };
  const own = ownPrices ?? {};
  const ids = typeIds.filter((t) => !Object.hasOwn(own, String(t)));
  const cells = new Map<number, MarketCell>();
  let why: StructureState | undefined;
  if (home.kind === 'structure') {
    if (c.deps.structures === undefined) return { scope: true };
    for (const t of ids) {
      const x = c.deps.structures.cell(home.structureId, t);
      if (x === undefined) continue;
      if (x.state !== undefined && x.state !== 'ok' && x.state !== 'failed') { why = x.state; continue; }
      cells.set(t, { typeId: t, pending: x.pending, ...(x.depth ? { depth: x.depth } : {}) });
    }
  } else {
    for (const t of ids) { const x = marketCellOf(c, home, t); if (x !== undefined) cells.set(t, x); }
  }
  if (why !== undefined) return { scope: true, why };
  const now = c.deps.clock.now(), until = new Date(now + 3_600_000).toISOString();
  for (const x of cells.values()) if (x.depth !== undefined && (x.pending || now >= freshUntil(x.depth))) cells.set(x.typeId, { ...x, pending: false, depth: { ...x.depth, expiresAt: until } });
  return { ...(cells.size > 0 ? { cells } : {}), scope: false };
}

/** What `homeAsked` counts for: the price epoch and the draft's Home. */
const homeAskOf = (epoch: number, home: MyMarket): string => `${epoch}|${home.kind === 'structure' ? `t${home.structureId}` : home.kind === 'station' ? `s${home.stationId}` : `h${home.hub}`}`;

/** The state of one Home book: being read, when its orders were read and until when they are fresh, whether they were old at this look, and why it has none newer. */
export interface HomeBook { readonly pending: boolean; readonly at?: string; readonly until?: number; readonly old?: true; readonly bad?: string }
/** The Home book of each type as the reader holds it now, an own price or not; empty when a plan reads no second market (see ensureHome). */
export function homeBooks(c: Ctx, typeIds: readonly number[]): Map<number, HomeBook> {
  const home = c.s.basis?.home, books = new Map<number, HomeBook>(), now = c.deps.clock.now();
  if (home === undefined || c.s.basis === null || homeIsHub(home, c.s.basis.hub) || (home.kind === 'hub' && home.hub === (c.deps.hub ?? 'jita'))) return books;
  for (const t of typeIds) {
    const x = home.kind === 'structure' ? c.deps.structures?.cell(home.structureId, t) : marketCellOf(c, home, t);
    if (x === undefined) continue;
    const bad = x.error?.code ?? ('depthReason' in x ? x.depthReason : 'state' in x && x.state !== 'ok' ? x.state : undefined);
    books.set(t, { pending: x.pending, ...(x.depth ? { at: x.depth.fetchedAt, until: freshUntil(x.depth), ...(now >= freshUntil(x.depth) ? { old: true as const } : {}) } : {}), ...(bad === undefined ? {} : { bad }) });
  }
  return books;
}

/** The Home books `plan` is priced from, against what it was made with: one is still being read; one landed since; one landed or failed since. `held` changes with each book that lands. */
export function homeSince(c: Ctx, plan: FPlan): { out: boolean; landed: boolean; moved: boolean; held: string } {
  const pin = sources.get(plan)?.pin;
  if (pin === undefined) return { out: false, landed: false, moved: false, held: '' };
  const ids = plan.typeIds.filter((t) => !Object.hasOwn(pin.live.ownPrices ?? {}, String(t)));
  const now = homeBooks(c, ids);
  const landed = ids.some((t) => now.get(t)?.at !== undefined && now.get(t)!.at !== pin.homeSeen.get(t)?.at);
  return {
    out: ids.some((t) => now.get(t)?.pending === true), landed, held: ids.map((t) => now.get(t)?.at ?? '').join(),
    // The same failure once more changes nothing the plan says.
    moved: landed || ids.some((t) => { const was = pin.homeSeen.get(t), x = now.get(t); return was?.at !== x?.at || was?.bad !== x?.bad || (was?.pending === true && x?.pending !== true); }),
  };
}

/** The plans of this price epoch do not ask the Home books again whose last read failed or is still out. */
export function keepHomeFailures(c: Ctx, typeIds: readonly number[]): void {
  const home = c.s.basis?.home;
  if (home === undefined) return;
  c.s.homeAskedFor = homeAskOf(c.s.priceEpoch, home);
  c.s.homeAsked = new Set([...homeBooks(c, typeIds)].filter(([, x]) => x.bad !== undefined || x.pending).map(([t]) => t));
}

/**
 * asks for the Home market of the priced types not asked yet in this price epoch (a shared read in flight is waited for, at most
 * deps.reviewFirstMs: then the plan is made at the hub's prices, and Build or buy and Review make it again when Home lands). A rejected read stores nothing; an answered one moves `homeVer`, so the plan is made again with what landed.
 * `wait` false only asks: the caller waits (liveForCreate). `o` goes to the market read of a station or a hub.
 */
async function ensureHome(c: Ctx, typeIds: readonly number[], live: Live, wait = true, o: RequestOptions = {}): Promise<void> {
  const { s, deps } = c;
  const home = s.basis?.home;
  if (home === undefined || s.basis === null || homeIsHub(home, s.basis.hub)) return;
  if (home.kind === 'hub' && home.hub === (deps.hub ?? 'jita')) return;
  if (home.kind === 'structure' ? deps.structures === undefined : deps.prices.requestMarket === undefined) return;
  const limit = Math.min(deps.marketTimeoutMs ?? MARKET_READ_MS, deps.reviewFirstMs ?? REVIEW_FIRST_MS);
  const timer = deps.timer ?? volumeTimerDefault;
  if (wait && s.homeRead !== null) await s.homeWait;
  const askedFor = homeAskOf(s.priceEpoch, home);
  if (s.homeAskedFor !== askedFor) { s.homeAsked.clear(); s.homeAskedFor = askedFor; }
  const own = live.ownPrices ?? {};
  const ask = typeIds.filter((t) => !s.homeAsked.has(t) && !Object.hasOwn(own, String(t)));
  if (ask.length === 0) return;
  for (const t of ask) s.homeAsked.add(t);
  const started = home.kind === 'structure' ? deps.structures!.request(home.structureId, ask) : deps.prices.requestMarket!(marketRefOf(home), ask, o);
  const read = Promise.resolve(started).then(() => { s.homeVer++; });
  const at = homeAskOf(0, home);
  if (s.homeOut.at !== at) s.homeOut = { at, reads: new Set() };
  const { reads } = s.homeOut;
  const shared = read.catch(() => undefined).then(() => { reads.delete(shared); if (s.homeRead === shared) s.homeRead = null; s.onRead?.(); });
  s.homeRead = shared;
  reads.add(shared);
  // One wait for one read: a later plan does not wait again for a read this one gave up on.
  s.homeWait = bounded(shared, limit, timer).then(() => undefined);
  if (wait) await s.homeWait;
}

/** The Home books past their age that price a total, with the time their orders were read. */
function expiredHome(c: Ctx, lv: LiveRead): Map<number, string | undefined> {
  const now = c.deps.clock.now(), own = lv.live.ownPrices ?? {};
  const books = homeBooks(c, lv.typeIds.filter((t) => !Object.hasOwn(own, String(t))));
  return new Map([...books].filter(([, x]) => x.until !== undefined && now >= x.until).map(([t, x]) => [t, x.at]));
}

/**
 * The live read for Create. Books that were read and are past their age now are asked again and waited for, at most deps.marketTimeoutMs for the hub
 * and Home together: `reread`, and the plan has to be made again. A book that was never read is not waited for: the total on screen lacks it and says so.
 * A structure Home is asked beside the hub (its pages have a limit of their own); the books of a station share the hub's limit and are asked
 * after the hub's, so with many hub books they may not come in time. What did not come keeps the orders it had, and the total says so (total.ts).
 * `left` is told how many old books are still waited for, and 0 at the end.
 */
export async function liveForCreate(c: Ctx, left: (n: number) => void = () => undefined): Promise<{ lv: LiveRead; reread: boolean }> {
  const { s, deps } = c, from = monotonic();
  const first = await liveOf(c, false);
  const hub = new Map(expiredHub(c, first.typeIds, true).map((t) => [t, deps.prices.cell!(t)?.depth?.fetchedAt]));
  const home = expiredHome(c, first);
  if (hub.size === 0 && home.size === 0) return { lv: first, reread: false };
  let homeAsked = false, wake: () => void = () => undefined;
  /** The old Home books that may still come: not asked yet, or being read. */
  const homeLeft = (): number => { const now = homeBooks(c, [...home.keys()]); return [...home].filter(([t, at]) => now.get(t)?.at === at && (!homeAsked || now.get(t)?.pending === true)).length; };
  const hubLeft = (): number => [...hub].filter(([t, at]) => { const x = deps.prices.cell!(t); return x?.pending === true && x.depth?.fetchedAt === at; }).length;
  const say = (): void => { left(hubLeft() + homeLeft()); wake(); };
  const offs = [deps.prices.on?.call(deps.prices, say), deps.structures?.on(say)];
  left(hub.size + home.size);
  /** Asks Home for its old books, then for those it never answered; resolves when the reads this started for the old ones have ended. */
  const askHome = async (lv: LiveRead): Promise<void> => {
    // With no hub book past its age there is no new price epoch, and `homeAsked` still holds every type of the old one.
    s.homeAsked.clear();
    await ensureHome(c, [...home.keys()], lv.live, false);
    const read = s.homeRead;
    homeAsked = true;
    await ensureHome(c, lv.typeIds, lv.live, false);
    reads.push(read ?? Promise.resolve());
  };
  const reads: Promise<unknown>[] = [];
  try {
    if (home.size > 0 && s.basis?.home?.kind === 'structure') await askHome(first);
    let lv = await liveAfterRead(c);
    if (home.size > 0) {
      await askHome(lv);
      let over = false;
      // A book Review had asked for is waited for by its own landing: a second request does not wait for a read that is out.
      const landed = async (): Promise<void> => { await Promise.all(reads); while (!over && homeLeft() > 0) await new Promise<void>((res) => { wake = res; }); };
      try { await bounded(landed(), Math.max(0, (deps.marketTimeoutMs ?? MARKET_READ_MS) - (monotonic() - from)), deps.timer ?? volumeTimerDefault); } finally { over = true; wake(); }
      // The plan is made with the books that came, also when others of the same request did not.
      s.homeVer++;
    }
    // A hub book can have landed after Review was drawn. The total is a new one anyway, so it takes that book too.
    if ((lv.live.prices ?? []).some((x) => deps.prices.cell?.(x.typeId)?.depth?.fetchedAt !== x.depth?.fetchedAt)) {
      nextPriceEpoch(c);
      keepHomeFailures(c, lv.typeIds);
      lv = await liveOf(c, false);
    }
    // The plan made next does not wait again.
    s.homeWait = null;
    return { lv, reread: true };
  } finally { for (const off of offs) off?.(); left(0); }
}

/** The Home market was read outside a plan (Build's Buy M column): with a book `plan` was not made with, `homeVer` moves, so the plan is due again. */
export function homeLanded(c: Ctx, plan: FPlan): void {
  const from = sources.get(plan);
  if (from === undefined || from.reads !== readsAt(c.s)) return;
  const was = from.pin.live.home;
  if (![...homeCells(c, plan.typeIds, from.pin.live.ownPrices).cells?.values() ?? []].some((x) => x.depth !== undefined && x.depth.fetchedAt !== was?.get(x.typeId)?.depth?.fetchedAt)) return;
  c.s.homeVer++;
  c.s.onRead?.();
}

/** Which skill set lacks which items, kept per wizard state (spread-pass.ts). */
const canRun = new WeakMap<object, Map<string, ReadonlySet<number>>>();
/** The wizard state a `stateAt` view stands for: its skill-check cache is the wizard's own. */
const roots = new WeakMap<object, object>();
/** The skill-check cache of a wizard state (one per wizard, whichever state a plan is made for). */
export function lacksOf(s: object): Map<string, ReadonlySet<number>> {
  const root = roots.get(s) ?? s;
  let cache = canRun.get(root);
  if (cache === undefined) canRun.set(root, cache = new Map());
  return cache;
}
/** The wizard state `s` with another Buy set, other quantities to buy and other assumptions in place: the state a plan the page never draws is made for. */
export function stateAt<T extends object>(s: T, st: { readonly dec: ReadonlySet<string>; readonly qty?: ReadonlyMap<string, number>; readonly assume: unknown; readonly basis: unknown }): T {
  const at = new Proxy(s, { get: (t, k, r) => (k === 'dec' ? st.dec : k === 'buyQty' && st.qty !== undefined ? st.qty : k === 'assume' ? st.assume : k === 'basis' ? st.basis : Reflect.get(t, k, r)) });
  roots.set(at, roots.get(s) ?? s);
  return at;
}
const UNKNOWN_CHECK = 'The plan has a check that this version of Industry cannot describe yet';
/** The kinds of the engine's slots_short detail, `<kind>: peak <n> running jobs, <m> slots in the snapshot`. */
const SLOT_KINDS: Readonly<Record<string, string>> = { manufacturing: 'manufacturing', science: 'science', reactions: 'reaction' };
/**
 * The plain sentence of one engine check. The engine's detail is never drawn, only read: `names` maps the facility profile id in the detail of
 * facility_place_unknown to its label (what Where shows), and slots_short and the Exordium fee say their case in words of our own.
 */
export function warningText(w: Record<string, unknown>, names?: ReadonlyMap<string, string>): string | null {
  if (typeof w.code !== 'string') return null;
  const label = LABELS[w.code];
  if (label === undefined) return UNKNOWN_CHECK;
  const d = typeof w.detail === 'string' ? w.detail : '';
  if (w.code === 'facility_place_unknown') {
    const n = names?.get(d);
    return n !== undefined && n !== '' ? `${label}: ${n}` : label;
  }
  if (w.code === 'fee_rule_unverified' && d.startsWith('exordium:')) return 'The special job fees of Exordium are not known yet; the plan counts the usual fees there';
  if (w.code === 'slots_short') {
    const m = /^(\w+): peak (\d+) running jobs?, (\d+) slots?\b/.exec(d), kind = m === null ? undefined : SLOT_KINDS[m[1]!];
    if (m !== null && kind !== undefined) return `${label}: up to ${counted(Number(m[2]), `${kind} job`)}, and you have ${m[3] === '0' ? 'no slots' : counted(Number(m[3]), 'slot')}`;
  }
  return label;
}

/** The codes where a place cannot build the node: the advice to pick another place (Edit places) fits only these; the rollback codes (job_limit, recipe_cycle, ...) are not fixed in Where. */
export const PLACEMENT_CODES: ReadonlySet<string> = new Set(['reaction_highsec', 'supercap_requires_sotiyo', 'capital_requires_35881', 'facility_activity_unsupported', 'service_missing']);
/** Blocking codes that stop a node (it has no job); the other blocking codes keep the jobs and only drop a price or a fee. */
const NODE_BLOCKS = new Set(['reaction_highsec', 'supercap_requires_sotiyo', 'capital_requires_35881', 'facility_activity_unsupported', 'service_missing',
  'rig_factor_nonpositive', 'job_limit', 'int64_overflow', 'demand_implausible', 'recipe_cycle', 'confidence_unreachable']);
/**
 * The nodes the engine could not plan: a blocking placement or limit warning on a node that has no job. A warning that names a job, or a node
 * that keeps a job (rig_factor_nonpositive and int64_overflow are cost-only there), is not a block. One entry per node.
 */
export function blockedOf(x: Record<string, unknown>): FPlan['blocked'] {
  const out: FPlan['blocked'] = [];
  const seen = new Set<string>();
  const planned = new Set<string>();
  for (const j of asList(x.jobs)) {
    const o = asRecord(j); const typeId = num(o.typeId);
    if (typeId !== null) planned.add(`${typeId}:${num(o.activity) ?? 0}`);
    if (typeof o.id === 'string') planned.add(o.id.split(':').slice(0, 2).join(':'));
  }
  for (const w of asList(x.warnings)) {
    const o = asRecord(w);
    if (o.severity !== 'blocking' || typeof o.code !== 'string' || !NODE_BLOCKS.has(o.code) || typeof o.node !== 'string') continue;
    if (typeof o.jobId === 'string' && o.jobId !== '') continue;
    if (planned.has(o.node)) continue;
    const typeId = num(o.typeId) ?? num(o.node.split(':')[0]);
    const text = warningText(o);
    if (typeId === null || text === null || seen.has(o.node)) continue;
    seen.add(o.node);
    out.push({ typeId, node: o.node, code: o.code, text });
  }
  return out;
}

const blockingOf = (x: Record<string, unknown>): FPlan['blocking'] => {
  const out = new Map<string, FPlan['blocking'][number]>();
  for (const w of asList(x.warnings)) {
    const o = asRecord(w);
    if (o.severity !== 'blocking' || typeof o.code !== 'string') continue;
    const typeId = num(o.typeId) ?? 0;
    out.set(`${o.code}:${typeId}`, { code: o.code, typeId });
  }
  return [...out.values()];
};

const blueprintOf = (v: unknown): { blueprint?: FNode['blueprint'] } => {
  const b = asRecord(v); const typeId = num(b.typeId);
  return typeId === null || typeof b.source !== 'string' ? {} : { blueprint: { typeId, source: b.source } };
};
/** The job's fee as the engine returned it; null when the job has none (no adjusted prices or indices). */
const feeOf = (v: unknown): JobFee | null => {
  const f = asRecord(v); const g = (k: string): bigint | null => big(f[k]);
  const eiv = g('eiv'), index = g('index'), structureCost = g('structureCost'), rigCost = g('rigCost'), tax = g('tax'), scc = g('scc'), alpha = g('alpha'), total = g('total');
  return eiv === null || index === null || structureCost === null || rigCost === null || tax === null || scc === null || alpha === null || total === null ? null : { eiv, index, structureCost, rigCost, tax, scc, alpha, total };
};

export function read(r: unknown, notes: string[], checks: string[], names?: ReadonlyMap<string, string>): Omit<FPlan, 'unpriced' | 'priced' | 'typeIds' | 'under' | 'splits' | 'assignment' | 'pins' | 'pool' | 'overCap' | 'capJobs' | 'capTotal' | 'pass1Jobs' | 'haul' | 'home' | 'homeScope'> {
  const x = asRecord(r);
  const nodes: FNode[] = [];
  for (const n of asList(x.nodes)) {
    const o = asRecord(n); const typeId = num(o.typeId);
    if (typeId === null || typeof o.kind !== 'string') continue;
    // A leaf the decisions buy comes back under its own key (`<typeId>:0`) with the key of its build in `rebuildKey`; decisions and groups use
    // the build key, so the node is read under it (kind and activity stay the engine's: activity 0 is a bought node). Same fold as explicitDecisions.
    const key = o.kind === 'leaf' && typeof o.rebuildKey === 'string' ? o.rebuildKey : typeof o.key === 'string' ? o.key : `${typeId}:${num(o.activity) ?? 0}`;
    nodes.push({ key, typeId, kind: o.kind, activity: num(o.activity) ?? 0, depth: num(o.depth) ?? 0,
      demand: num(o.demand) ?? 0, stock: num(o.stock) ?? 0, buildCost: big(o.buildCost), buyCost: big(o.buyCost), ...(num(o.runs) === null ? {} : { runs: num(o.runs)! }), ...blueprintOf(o.blueprint) });
  }
  const inputsOfJob = new Map<string, Array<[number, number]>>();
  const blueprintOfJob = new Map<string, number>();
  for (const j of asList(x.jobs)) {
    const o = asRecord(j);
    if (typeof o.id !== 'string') continue;
    const ins: Array<[number, number]> = [];
    for (const i of asList(o.inputs)) { const r = asRecord(i); const t = num(r.typeId), q = num(r.quantity); if (t !== null && q !== null) ins.push([t, q]); }
    inputsOfJob.set(o.id, ins);
    const bp = num(o.blueprintTypeId);
    if (bp !== null) blueprintOfJob.set(o.id, bp);
  }
  const takes = new Map<string, Map<number, bigint>>();
  const blueprints = new Map<string, Set<number>>();
  for (const n of asList(x.nodes)) {
    const o = asRecord(n); const typeId = num(o.typeId);
    if (typeId === null || typeof o.kind !== 'string') continue;
    const key = o.kind === 'leaf' && typeof o.rebuildKey === 'string' ? o.rebuildKey : typeof o.key === 'string' ? o.key : `${typeId}:${num(o.activity) ?? 0}`;
    const m = takes.get(key) ?? new Map<number, bigint>();
    for (const id of asList(o.jobIds)) for (const [t, q] of typeof id === 'string' ? inputsOfJob.get(id) ?? [] : []) m.set(t, (m.get(t) ?? 0n) + BigInt(Math.trunc(q)));
    takes.set(key, m);
    const bps = blueprints.get(key) ?? new Set<number>();
    for (const id of asList(o.jobIds)) { const bp = typeof id === 'string' ? blueprintOfJob.get(id) : undefined; if (bp !== undefined) bps.add(bp); }
    blueprints.set(key, bps);
  }
  const jobs: FJob[] = [];
  const stageOfJob = new Map<string, Stage>();
  const nodeOfJob = new Map<string, string>();
  for (const n of asList(x.nodes)) {
    const o = asRecord(n); const st = engineStage(o);
    if (st === null) continue;
    if (typeof o.key === 'string') stageOfJob.set(o.key, st);
    for (const id of asList(o.jobIds)) if (typeof id === 'string') stageOfJob.set(id, st);
  }
  for (const n of asList(x.nodes)) {
    const o = asRecord(n); const typeId = num(o.typeId);
    if (typeId === null || typeof o.kind !== 'string') continue;
    const key = o.kind === 'leaf' && typeof o.rebuildKey === 'string' ? o.rebuildKey : typeof o.key === 'string' ? o.key : `${typeId}:${num(o.activity) ?? 0}`;
    for (const id of asList(o.jobIds)) if (typeof id === 'string') nodeOfJob.set(id, key);
  }
  for (const j of asList(x.jobs)) {
    const o = asRecord(j); const typeId = num(o.typeId);
    if (typeId === null) continue;
    const activity = num(o.activity) ?? 0; const id = typeof o.id === 'string' ? o.id : '';
    const stage = stageOfJob.get(id) ?? stageOfJob.get(id.split(':').slice(0, 2).join(':')) ?? (activity === 11 ? 'reactions' : activity === 8 ? 'invention' : 'components');
    const node = nodeOfJob.get(id); const characterId = num(o.characterId); const fee = feeOf(o.fee);
    jobs.push({ typeId, activity, seconds: num(o.seconds) ?? 0, start: num(o.start) ?? 0, end: num(o.end) ?? 0, stage,
      ...(id === '' ? {} : { id }), ...(node === undefined ? {} : { node }), ...(characterId === null ? {} : { characterId }), ...(typeof o.member === 'string' && o.member !== '' ? { member: o.member } : {}), ...(fee === null ? {} : { fee }) });
  }
  const bought = new Map<number, number>();
  const buyLines: Array<{ typeId: number; quantity: number }> = [];
  for (const b of asList(x.buyList)) {
    const o = asRecord(b); const typeId = num(o.typeId); const q = num(o.quantity);
    if (typeId !== null && q !== null) { bought.set(typeId, (bought.get(typeId) ?? 0) + q); if (q > 0) buyLines.push({ typeId, quantity: q }); }
  }
  const buy = [...bought].filter(([, q]) => q > 0).map(([typeId, quantity]) => ({ typeId, quantity }));
  const t = asRecord(x.totals); const cost = asRecord(t.cost);
  const total = big(cost.total);
  const complete = total !== null && completeCost(x) !== null, blocking = blockingOf(x);
  const onlyPrices = blocking.length > 0 && blocking.every((b) => b.code === 'price_missing' && b.typeId !== 0);
  return {
    nodes, jobs, criticalPath: asList(x.criticalPath).filter((i): i is string => typeof i === 'string'), jobCount: num(t.jobs) ?? jobs.length, manufacturingRuns: num(t.manufacturingRuns) ?? 0, reactionRuns: num(t.reactionRuns) ?? 0,
    // An incomplete plan (a type with no price) sums to less than it costs: no cost at all, so Review and the time view show a dash and no delta.
    cost: complete ? { total, fees: big(cost.fees) } : null, ...(!complete && total !== null && onlyPrices ? { pricedCost: total } : {}),
    // One line per sentence: the engine repeats a code per item (price_missing on every unpriced type), and the sentence names no item.
    warnings: [...new Set(asList(x.warnings).map((w) => warningText(asRecord(w), names)).filter((w): w is string => w !== null))], notes, checks, buy, buyLines, blocked: blockedOf(x), blocking, takes, blueprints,
    internal: [...new Set(asList(x.warnings).map(asRecord).filter((w) => w.code === 'rule_unverified').map((w) => warningText(w)).filter((w): w is string => w !== null))],
  };
}

/**
 * The types of the plan's nodes below each blocked node, from the recipe inputs: the blocked node's inputs, then theirs, limited to types the plan has a node for.
 * A recipe that cannot be read ends that branch.
 */
async function underOf(c: Ctx, plan: Omit<FPlan, 'unpriced' | 'priced' | 'typeIds' | 'under' | 'splits' | 'assignment' | 'pins' | 'pool' | 'overCap' | 'capJobs' | 'capTotal' | 'pass1Jobs' | 'haul' | 'home' | 'homeScope'>): Promise<Map<string, Set<number>>> {
  const out = new Map<string, Set<number>>();
  const inPlan = new Set(plan.nodes.map((n) => n.typeId));
  for (const b of plan.blocked) {
    const start = plan.nodes.find((n) => n.key === b.node) ?? plan.nodes.find((n) => n.typeId === b.typeId);
    const found = new Set<number>();
    const seen = new Set<string>();
    const queue: Array<[number, number]> = [[b.typeId, start?.activity ?? num(b.node.split(':')[1]) ?? 1]];
    for (let q = queue.shift(); q !== undefined; q = queue.shift()) {
      const [typeId, activity] = q;
      const k = `${typeId}:${activity}`;
      if (seen.has(k)) continue;
      seen.add(k);
      if (activity === 0) continue; // a buy node has no recipe of its own: asking for one reads a raw material for nothing
      for (const t of (await recipeOf(c, typeId))?.inputs.get(activity) ?? []) {
        if (!inPlan.has(t)) continue;
        found.add(t);
        for (const n of plan.nodes) if (n.typeId === t) queue.push([t, n.activity]);
      }
    }
    out.set(b.node, found);
  }
  return out;
}

/** The nodes of `plan` whose build needs one of the `invented` blueprints, directly or through an input. */
async function inventedOf(c: Ctx, nodes: readonly FNode[], invented: ReadonlySet<number>): Promise<Set<string>> {
  const recipes = await Promise.all(nodes.map((n) => recipeOf(c, n.typeId)));
  const types = new Set<number>();
  const keys = new Set<string>();
  for (let more = true; more;) {
    more = false;
    nodes.forEach((n, i) => {
      const r = recipes[i];
      if (keys.has(n.key) || r === null || r === undefined) return;
      const own = n.activity === 1 && invented.has(r.blueprintFor.get(1)?.id ?? 0);
      if (!own && !(r.inputs.get(n.activity) ?? []).some((t) => types.has(t))) return;
      keys.add(n.key);
      types.add(n.typeId);
      more = true;
    });
  }
  return keys;
}

/** What the blueprints read of these targets answered, once it has; null while it is out, and after a failed one. */
const blueprintsRead = (s: WState, targets: Target[]): BpModel | null => (s.bpsRead !== undefined && s.bpsRead.of === s.bps && s.bpKey === JSON.stringify(targets) ? s.bpsRead.model : null);
/** Waits for the blueprints `inputOf` takes the owned levels from; a failed read leaves them out. Once they are read a plan is asked for with no wait more, so its key holds the state of the call. */
const levelsRead = async (c: Ctx, targets: Target[]): Promise<void> => { await bpModel(c, targets).catch(() => null); };

/** One full Plan of the wizard state with `buy` as the user's Buy set, cached for the session. A refusal or an engine error rejects. */
export function fullPlan(c: Ctx, buy: ReadonlySet<string> = c.s.dec, withEpoch = true): Promise<FPlan> {
  const targets = targetsOf(c.s);
  if (targets === undefined) return Promise.reject(new Error('The project has no usable target.'));
  // The plan's key holds the invention block, so it is asked first whether the targets need invention and, when they do, the live read sets the pilots' default skills.
  // A failed question fails the plan; a Tech II target is never planned without invention.
  return inventsOf(c, targets).then(async (inv) => { if (blueprintsRead(c.s, targets) === null) await levelsRead(c, targets); if (inv) await liveOf(c); return fullPlanNow(c, targets, buy, withEpoch, inv); });
}
/** `fullPlan` at the prices, stock and skills `like` was made with, whatever has landed since: a plan to compare with the one on screen. */
export function planLike(c: Ctx, buy: ReadonlySet<string>, like: FPlan): Promise<FPlan> {
  const pin = sources.get(like)?.pin, targets = targetsOf(c.s);
  if (pin === undefined || targets === undefined) return fullPlan(c, buy);
  return inventsOf(c, targets).then(async (inv) => { if (blueprintsRead(c.s, targets) === null) await levelsRead(c, targets); return fullPlanNow(c, targets, buy, true, inv, null, pin); });
}
/**
 * The rows of a plan `fullPlan` refused for its size (`why`), so Build or buy can still mark items Buy: the same items, amounts and prices, with
 * splitting off and `tooMany` set. Never a plan to save or to take times from.
 */
export function rowsPlan(c: Ctx, buy: ReadonlySet<string>, why: PlanSizeError): Promise<FPlan> {
  const targets = targetsOf(c.s);
  if (targets === undefined) return Promise.reject(new Error('The project has no usable target.'));
  return inventsOf(c, targets).then(async (inv) => { if (blueprintsRead(c.s, targets) === null) await levelsRead(c, targets); if (inv) await liveOf(c); return fullPlanNow(c, targets, buy, true, inv, why); });
}
/**
 * what a plan was made from, as far as the change line counts a change: the user's Buy set, the quantities to buy and the assumption parts (the "from your
 * defaults" markers left out, they change no plan). Prices, stock reads and the volume and Home reads are not in it: a re-plan they cause is not a change.
 */
export interface Prov {
  readonly dec: ReadonlySet<string>; readonly assume: string;
  /** The quantities to buy typed by hand, by item. */
  readonly qty?: ReadonlyMap<string, number>;
  /** The price epoch the plan was asked at; a plan at a newer one moves every figure worked out before. */
  readonly epoch?: number;
}
const made = new WeakMap<FPlan, Prov>();
/** The provenance `fullPlan` stamped on a plan; undefined for a plan it did not make. */
export const planProv = (p: FPlan): Prov | undefined => made.get(p);
/** Copies the provenance of `from` onto `to` (a plan built from it, such as Build or buy's merged plan). */
export const sameProvAs = (to: FPlan, from: FPlan): void => { const p = made.get(from); if (p !== undefined) made.set(to, p); };
/**
 * What the figures of a plan were priced from: the price cell of each type as the plan read it, the clock of that read and the side of the basis.
 * The cache and the state move on while a plan stays on screen (until the next one lands, and longer when that one fails), so nothing about its
 * figures is read from them. A plan of rows only has it too.
 */
export interface PricedFrom {
  readonly cells: ReadonlyMap<number, PriceCell>; readonly now: number; readonly side: 'sell' | 'buy';
  /**
   * The types whose every other input of a comparison of Build with Buy was read: the job fees, the book of the Home market when one is set, the
   * item volume when hauling is on. A type with an own price needs neither of the last two.
   */
  readonly complete: ReadonlySet<number>;
  /** The types whose book of the Home market was read. */
  readonly homeRead: ReadonlySet<number>;
  /** The whole basis the plan was priced at, and the types with a price of the user's own. */
  readonly basis: Basis; readonly own: ReadonlySet<number>;
  /** The Home and volume answers the plan was made with (`readsAt`). */
  readonly reads: string;
}
const sources = new WeakMap<FPlan, PricedFrom & { readonly pin: Pin }>();
/** What `fullPlan` or `rowsPlan` priced a plan from; undefined for a plan they did not make. */
export const pricedFrom = (p: FPlan): (PricedFrom & { readonly pin: Pin }) | undefined => sources.get(p);
/** Copies what `from` was priced from onto `to` (a plan with its figures, such as Build or buy's merged plan). */
export const samePricesAs = (to: FPlan, from: FPlan): void => { const x = sources.get(from); if (x !== undefined) sources.set(to, x); };
/** The Home and volume answers the state holds now: another value than a plan's `reads` means one landed after it. */
export const readsAt = (s: Pick<Ctx['s'], 'homeVer' | 'volumeVer'>): string => `${s.homeVer}|${s.volumeVer}`;
/** All a plan was given besides its input: the live read, that read with the volumes and the Home cells, whether the Home structure refused its read and why, the versions of those two reads, the price epoch, and the Home books as they were then. */
export interface Pin { readonly lv: LiveRead; readonly live: Live; readonly refused: boolean; readonly why?: StructureState; readonly volumeVer: number; readonly homeVer: number; readonly epoch: number; readonly homeSeen: ReadonlyMap<number, HomeBook> }
const completeOf = (input: { readonly priceBasis?: unknown }, { lv, live, refused }: Pin): ReadonlySet<number> => {
  if (!lv.feesRead) return new Set();
  const { home, hub, haul } = basisOf(input);
  // As `pricedOf`: a Home at the hub is the bare hub price, with no second book and no hauling.
  const atHub = home !== undefined && homeIsHub(home, hub);
  const homeRead = (t: number): boolean => home === undefined || (!refused && marketReady(live.home?.get(t), live.now));
  const volumeRead = (t: number): boolean => haul === undefined || live.volumes?.has(t) === true;
  return new Set(lv.typeIds.filter((t) => atHub || Object.hasOwn(live.ownPrices ?? {}, String(t)) || (homeRead(t) && volumeRead(t))));
};
/** Records it for a new plan. The cells are the cache's snapshots, which a later read replaces and never changes. */
export const pricedAt = (plan: FPlan, input: { readonly priceBasis?: unknown }, pin: Pin): FPlan => {
  const { live } = pin;
  sources.set(plan, {
    cells: new Map((live.prices ?? []).map((x) => [x.typeId, x])), now: live.now, side: basisOf(input).side === 'buy' ? 'buy' : 'sell',
    basis: basisOf(input), own: new Set(Object.keys(live.ownPrices ?? {}).map(Number)), complete: completeOf(input, pin),
    homeRead: new Set(pin.refused ? [] : pin.lv.typeIds.filter((t) => marketReady(live.home?.get(t), live.now))), reads: readsAt(pin), pin,
  });
  return plan;
};
/** The assumption parts of the state as one string, without the "from your defaults" markers. */
export const assumeKey = (s: Pick<Ctx['s'], 'assume' | 'basis'>): string => {
  const assume: Record<string, unknown> = { ...s.assume };
  delete assume.fromSlots;
  if (s.assume.invention !== undefined) { const inv: Record<string, unknown> = { ...s.assume.invention }; delete inv.fromSkills; assume.invention = inv; }
  const basis: Record<string, unknown> | null = s.basis === null ? null : { ...s.basis };
  if (basis !== null) delete basis.from;
  // Keys sorted: an object put back by an Undo may hold its keys in another order.
  const sorted = (v: unknown): unknown => (v === null || typeof v !== 'object' ? v : Array.isArray(v) ? v.map(sorted)
    : Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, sorted(x)])));
  return JSON.stringify(sorted([assume, basis]));
};
// `inv` is this target set's own answer: a newer set may clear the state's shared one while the live read is awaited.
// `over`: the plan was refused for its size, and only its rows are wanted (`rowsPlan`). `pin`: nothing is read, the plan is made from this (`planLike`).
function fullPlanNow(c: Ctx, targets: Target[], buy: ReadonlySet<string>, withEpoch: boolean, inv: boolean, over: PlanSizeError | null = null, pin: Pin | null = null): Promise<FPlan> {
  const input = inputOf(c, targets, buy, inv);
  // The plan takes only the stock other reserving projects leave free, read once here; the key holds it, so a changed reservation plans again.
  const reserved = c.deps.reserved?.();
  const r = JSON.stringify(reserved === undefined ? null : reservedWire(reserved) ?? null);
  const epoch = pin?.epoch ?? c.s.priceEpoch;
  const keyAt = (v: number, h: number): string => JSON.stringify({ input, pool: pooled(c), assume: c.s.assume, basis: c.s.basis, v, h, r, ...(over === null ? {} : { rows: over.message }), ...(withEpoch ? { e: pin?.epoch ?? c.s.priceEpoch } : {}) });
  const v0 = pin?.volumeVer ?? c.s.volumeVer, h0 = pin?.homeVer ?? c.s.homeVer;
  const key = keyAt(v0, h0);
  const hit = c.s.fulls.get(key);
  if (hit !== undefined) return hit as Promise<FPlan>;
  // Taken now, with the key: the state may move on while the plan is made.
  const prov: Prov = { dec: new Set(buy), qty: new Map(c.s.buyQty), assume: assumeKey(c.s), epoch };
  const invented = over !== null && inv ? inventedBlueprints(c, targets) : Promise.resolve<readonly number[]>([]);
  const self: { p?: Promise<FPlan>; settled?: string } = {};
  const readNow = async (): Promise<Pin> => {
    const lv = await liveOf(c);
    // With a usable haul the packaged volume of each priced type is read once (the state keeps it); the snapshots are landed with it.
    // The version moved by that read is also the key of this very call, so the next call finds it and does not plan again.
    // Home's depth is read at the same time (once per price epoch); a landed answer moves homeVer like a volume read does.
    await Promise.all([ensureVolumes(c, lv.typeIds, lv.live), ensureHome(c, lv.typeIds, lv.live)]);
    // One copy for this plan: a concurrent call or a late answer changes the state's map while later passes still run.
    const hc = homeCells(c, lv.typeIds, lv.live.ownPrices);
    let live: Live = withVolumesOf(c, lv.live);
    if (hc.cells !== undefined) live = { ...live, home: hc.cells };
    // Only the volume and Home reads this call waited for may move its key: under assumptions changed meanwhile it is not that state's plan
    // (its provenance is the state it was asked under), so the call made for that state keeps the key.
    const settledKey = keyAt(c.s.volumeVer, c.s.homeVer);
    if (settledKey !== key && keyAt(v0, h0) === key && c.s.fulls.get(settledKey) === undefined && self.p !== undefined) { c.s.fulls.set(settledKey, self.p); self.settled = settledKey; }
    return { lv, live, refused: hc.scope, ...(hc.why === undefined ? {} : { why: hc.why }), volumeVer: c.s.volumeVer, homeVer: c.s.homeVer, epoch, homeSeen: homeBooks(c, lv.typeIds) };
  };
  const p = (async (): Promise<FPlan> => {
    const from = pin ?? await readNow();
    const { lv, live, refused } = from;
    // A decision to buy (all or part of) an item the plan finds unpriced is left out and the plan is made again, so it builds what Build
    // or buy shows; the decision stays in the state and counts again once there is a price. Each round leaves out at least one more key.
    let sent = inputOf(c, targets, buy, inv);
    const unpriced: string[] = [];
    const names = new Map(c.s.profiles.map((x) => [x.id as string, x.label] as const));
    /** The decision keys an answer to `input` left without a price (see the rule above). */
    const bareOf = (input: typeof sent, out: { result: unknown; notes: unknown }, plan: Omit<FPlan, 'unpriced' | 'priced' | 'typeIds' | 'under' | 'splits' | 'assignment' | 'pins' | 'pool' | 'overCap' | 'capJobs' | 'capTotal' | 'pass1Jobs' | 'haul' | 'home' | 'homeScope'>): string[] => {
      const decided = (input.decisions ?? {}) as Record<string, unknown>;
      // A node the engine blocks has no buy cost either, priced or not: only the types it reports as unpriced count.
      const noPrice = new Set(asList(asRecord(out.result).warnings).map(asRecord).filter((w) => w.code === 'price_missing').map((w) => num(w.typeId)));
      return plan.nodes.filter((n) => Object.hasOwn(decided, n.key) && n.buyCost === null && noPrice.has(n.typeId) && !covered(n)).map((n) => n.key);
    };
    // As the Track's pool: only pooled pilots whose skills were read; without one the plan sends no assignment.
    // A pilot whose slot limit for a kind is 0 gets no node of that kind.
    const pilots: LoadPilot[] = pooled(c).filter((id) => lv.live.charSkills?.has(id) === true).map((id) => {
      const l = c.s.assume.slotLimits?.[String(id)];
      const sk = lv.live.charSkills?.get(id);
      return {
        characterId: id, member: memberOf(id, c.deps.characters.find((x) => x.id === id)?.name),
        manufacturing: l?.manufacturing !== 0, reactions: (sk?.reactions ?? 0) >= 1 && l?.reactions !== 0, science: (sk?.science ?? 0) >= 1 && l?.science !== 0,
      };
    });
    const limits = { ...(c.s.assume.slotLimits === undefined ? {} : { slotLimits: c.s.assume.slotLimits }), ...(reserved === undefined ? {} : { reserved }) };
    const client = clientOf(c);
    /** The Home fill of each priced type, as the snapshots split it (per buy line, the engine walks each from the top). */
    const homeOf = (input: { readonly priceBasis?: unknown }, formulaTypes: ReadonlySet<number> = new Set()): FPlan['home'] => {
      const b = basisOf(input);
      if (b.home === undefined || refused) return null;
      const fill = new Map<number, bigint>();
      const atHub = homeIsHub(b.home, b.hub);
      if (!atHub) {
        const under = withBasis(live, input);
        // A formula is priced at sell whatever the side (formulaLive), so Home fills it at sell.
        const forFormula = formulaLive(under);
        for (const cell of live.prices ?? []) {
          const h = pricedOf(cell, formulaTypes.has(cell.typeId) ? forFormula : under).home;
          if (h > 0n) fill.set(cell.typeId, h);
        }
      }
      return { atHub, fill };
    };
    for (;;) {
      let left = false;
      // A plan of more than 5,000 jobs is refused here, before its large answer is asked for.
      const out = await planOnce(over === null ? withinLimit(client) : rowsClient(client, () => { left = true; }), { input: sent, profiles: c.s.profiles }, live, limits);
      const plan = read(out.result, out.notes, lv.checks, names);
      const bare = bareOf(sent, out, plan);
      if (bare.length > 0) { unpriced.push(...bare); sent = withoutDecisions(sent, bare); continue; }
      if (over !== null) {
        const why = left ? { tooMany: withoutBuy(over), noInvention: await inventedOf(c, plan.nodes, new Set(await invented)) } : { tooMany: over };
        return pricedAt({ ...plan, jobs: [], criticalPath: [], jobCount: 0, ...why, haul: planHaul(plan.buyLines, live, sent as { readonly priceBasis?: unknown }), home: homeOf(sent as { readonly priceBasis?: unknown }), homeScope: refused,
          under: await underOf(c, plan), unpriced, priced: lv.priced, gaps: lv.gaps, typeIds: lv.typeIds, splits: {}, assignment: {}, pins: [], pool: [], overCap: [], capJobs: [], capTotal: null, pass1Jobs: [] }, sent as { readonly priceBasis?: unknown }, from);
      }
      // The unpriced rule has settled on pass 1; the longest job's passes 2 and 3 run on the settled input and add no decision key.
      const cap = c.s.assume.longestJobS;
      const lacks = lacksOf(c.s);
      // A turn before each further request too, so placing the jobs (or reading the last answer) and building the request are two tasks.
      const planAs = async (i: typeof sent, as?: ReadonlyMap<number, Skills>) => {
        await c.deps.breathe?.();
        return planOnce(client, { input: i, profiles: c.s.profiles }, as === undefined ? live : { ...live, charSkills: as }, limits);
      };
      const later = await laterPasses((i: typeof sent) => planAs(i), sent, out, cap, {
        bare: (r) => bareOf(sent, r, read(r.result, r.notes, lv.checks, names)),
        // The nodes are spread over the ticked pilots by load, none to a pilot who cannot run it; the stage pins already sent stay where they are.
        assignFor: async (r) => assignByLoad(r.result, sent, await ablePilots(planAs, sent, r.result, pilots, lv.live.charSkills ?? new Map(), lacks, lv.live.levels)),
      });
      // The last pass gives every free job its own slot; Create saves these job pins.
      await c.deps.breathe?.();
      const spread = await spreadPass(planAs, later.input, later.result, pilots, lv.live.charSkills ?? new Map(), lacks, lv.live.levels);
      // The pilots' own times can cut a job once more than pass 1 did.
      checkJobs(spread.result.result);
      const final = spread.result === out ? plan : read(spread.result.result, spread.result.notes, lv.checks, names);
      const why = spreadNote(spread);
      const last = why === null ? final : { ...final, warnings: [...final.warnings, why] };
      const splits = ((later.input as Record<string, unknown>).splits ?? {}) as Splits;
      const assignment = ((spread.input as Record<string, unknown>).assignmentUnit ?? {}) as AssignmentUnit;
      // The formulas of the reactions this plan builds, priced as bought items (at sell, whatever the side), counted once in You pay (project/total.ts).
      const extras = extrasOf(last.nodes, last.buyLines, live, later.input as { readonly priceBasis?: unknown }, await formulaIds(c, targets).catch(() => []));
      const home = homeOf(later.input as { readonly priceBasis?: unknown }, new Set((extras.formulas?.lines ?? []).map((l) => l.typeId)));
      const formulasOff = last.nodes.some(reacts) && await formulasUnread(c, targets).catch(() => true);
      const full: FPlan = { ...last, ...extras, ...(formulasOff ? { formulasOff } : {}), home, homeScope: refused, under: await underOf(c, last), unpriced, priced: lv.priced, gaps: lv.gaps, typeIds: lv.typeIds, splits: structuredClone(splits), assignment: structuredClone(assignment), pins: spread.pins, pool: pilots.map((x) => x.characterId),
        overCap: overCap(spread.result.result, cap), capJobs: capJobLimit(out.result, spread.result.result), capTotal: later.refused ?? null, pass1Jobs: jobRows(out.result, out.params),
        ...(sameTimes(pilots.flatMap((x) => lv.live.charSkills?.get(x.characterId) ?? [])) ? {} : { jobsAbout: true as const }) };
      made.set(full, prov);
      return pricedAt(full, later.input as { readonly priceBasis?: unknown }, from);
    }
  })().catch((e: unknown) => { throw plainSize(e); });
  self.p = p;
  c.s.fulls.set(key, p);
  p.catch(() => { for (const k of [key, self.settled]) if (k !== undefined && c.s.fulls.get(k) === p) c.s.fulls.delete(k); });
  return p;
}

/**
 * reads the packaged volume of the priced types not read yet, only while the basis has a usable haul and the host gave a reader.
 * A rejected read is no answer (the plan is made without hauling for those types); an unknown volume (null) or a failed type read
 * (VOLUME_FAILED) is kept out of the state.
 * Types with an own price are never landed, so they are not asked. A read that added a type moves `volumeVer`.
 */
async function ensureVolumes(c: Ctx, typeIds: readonly number[], live: Live): Promise<void> {
  const { s, deps } = c;
  if (deps.volumes === undefined || s.basis === null || basisOf({ priceBasis: s.basis }).haul === undefined) return;
  // A read in flight is shared: this plan decides what is still missing only after it.
  const limit = deps.volumeTimeoutMs ?? REPRICE_READ_MS;
  if (s.volumeRead !== null) await bounded(s.volumeRead, limit, deps.timer ?? volumeTimerDefault);
  // Each type is asked once per price epoch (answered, unknown, failed or late alike).
  if (s.volumeAskedAt !== s.priceEpoch) { s.volumeAsked.clear(); s.volumeNone.clear(); s.volumeAskedAt = s.priceEpoch; }
  const own = live.ownPrices ?? {};
  const ask = typeIds.filter((t) => !s.volumes.has(t) && !s.volumeAsked.has(t) && !Object.hasOwn(own, String(t)));
  if (ask.length === 0) return;
  for (const t of ask) s.volumeAsked.add(t);
  const read = deps.volumes(ask).then((got) => {
    let added = false;
    for (const [t, v] of got) {
      if (v === null) s.volumeNone.add(t);
      const e4 = typeof v === 'number' ? volumeE4Of(v) : undefined; // null (no usable volume) and a failed read alike: unknown, not hauled
      if (e4 !== undefined && !s.volumes.has(t)) { s.volumes.set(t, e4); added = true; }
    }
    if (added) s.volumeVer++;
  });
  // The answer is stored whenever it comes; the plan waits for it only up to the limit. A rejected read stores nothing.
  const shared = read.catch(() => undefined).then(() => { if (s.volumeRead === shared) s.volumeRead = null; s.onRead?.(); });
  s.volumeRead = shared;
  await bounded(shared, limit, deps.timer ?? volumeTimerDefault);
}
const volumeTimerDefault: Timer = { set: (fn, ms) => { const h = setTimeout(fn, ms); (h as { unref?(): void }).unref?.(); return h; }, clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

/** The end of the last job in seconds. */
export const endOf = (p: FPlan): number => p.jobs.reduce((m, j) => Math.max(m, j.end), 0);

export const days = (sec: number): string => {
  const d = Math.round((sec / 86_400) * 10) / 10;
  return Number.isInteger(d) ? String(d) : d.toFixed(1);
};

/** A job time in days for a cell: a time under 0.05 d would round to a bare 0, so it reads "<0.1 d". */
export const dayText = (sec: number): string => (sec > 0 && days(sec) === '0' ? '<0.1 d' : `${days(sec)} d`);

/** The wait for expired hub depth to be read again before a plan is priced (ms). */
export const MARKET_READ_MS = 30_000;

/**
 * The longest Review's FIRST drawing waits for hub depth (ms). A small plan's books land inside it; past it Review draws with the depth it has, with the
 * lines it shows after the full wait (the order book's age, the cells still being read), and is drawn again once by watchLate when the books land.
 * Create keeps the full wait, so the amount it stores does not depend on this one.
 */
export const REVIEW_FIRST_MS = 3_000;

/** The prices moved: the cached live read and the plans of an epoch are dropped, so the next ones price what has landed since. */
export function nextPriceEpoch(c: Ctx): void {
  const { s } = c;
  // Of every epoch: `planLike` makes plans of the one on screen after a newer one has started.
  for (const k of [...s.fulls.keys()]) if (/,"e":\d+\}$/.test(k)) s.fulls.delete(k);
  s.priceEpoch++; s.live = null;
}

/** Whether the last read of the draft's Home market failed for one of these types, or its book is past its age. */
function homeDue(c: Ctx, typeIds: readonly number[]): boolean {
  const home = c.s.basis?.home, now = c.deps.clock.now();
  if (home === undefined) return false;
  return typeIds.some((t) => {
    const x = home.kind === 'structure' ? c.deps.structures?.cell(home.structureId, t) : marketCellOf(c, home, t);
    if (x === undefined) return false;
    return ('state' in x ? x.state === 'failed' : x.error !== undefined) || (!x.pending && x.depth !== undefined && now >= freshUntil(x.depth));
  });
}

/** Asks the hub's books, and those of a Home that is a trade hub, from a newer order-book file; waits for the hub's at most `ms` or until `signal` aborts. Never throws; Home is waited for by the plan. */
async function newerFile(c: Ctx, lv: LiveRead, ms: number, signal?: AbortSignal): Promise<void> {
  const { prices } = c.deps, home = c.s.basis?.home, ask = prices.requestQuick ?? prices.request;
  if (home !== undefined && home.kind !== 'structure') {
    const at = marketRefOf(home);
    if (HUBS.some((h) => h.region === at.region && h.station === at.station)) {
      c.s.homeAsked.clear();
      void ensureHome(c, lv.typeIds, lv.live, false, { newer: true });
    }
  }
  if (ask === undefined || prices.cell === undefined || lv.typeIds.length === 0) return;
  const read = Promise.resolve(ask.call(prices, lv.typeIds, { newer: true })).then(() => undefined, () => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined, end!: () => void;
  const limit = new Promise<void>((res) => { end = res; timer = setTimeout(res, ms); signal?.addEventListener('abort', end, { once: true }); });
  try { await Promise.race([read, limit]); } finally { clearTimeout(timer); signal?.removeEventListener('abort', end); }
}

/**
 * The live read once the hub depth that expired since the plan was drawn has been read again (a read already out is waited for, not asked
 * again), at most deps.marketTimeoutMs, with the epoch bumped so the plan prices what landed. It never throws: a read that does not answer in
 * time keeps the depth it had, with its age. An aborted `signal` (Review is left) ends the wait at once: no listener and no timer stay behind,
 * and nothing is read again. `firstMs` shortens the wait (Review's first drawing, REVIEW_FIRST_MS); Create passes none. With `firstMs` every type whose read failed is asked once more too:
 * a hub book that was never read is not waited for, and the plan asks Home again in the new epoch. My market is not waited for: the plan is priced at the hub and my market only fills the M values.
 * `newer` (Review is entered, nothing else) first takes a newer order-book file for the hub and a Home that is a trade hub, inside the same `firstMs`.
 */
export async function liveAfterRead(c: Ctx, signal?: AbortSignal, firstMs?: number, newer = false): Promise<LiveRead> {
  const { deps } = c;
  let lv = await liveOf(c, false);
  const gone = (): boolean => signal?.aborted === true;
  if (gone()) return lv;
  const from = monotonic();
  if (newer) {
    await newerFile(c, lv, Math.min(deps.marketTimeoutMs ?? MARKET_READ_MS, firstMs ?? Infinity), signal);
    if (gone()) return lv;
    if (firstMs !== undefined) firstMs = Math.max(0, firstMs - (monotonic() - from));
  }
  // Hub depth that expired since the plan was drawn is read again (a read already out is waited for, not asked again) (it prices Review, the number Create saves), under the same limit.
  const hubStale = expiredHub(c, lv.typeIds);
  const hubOut = expiredHub(c, lv.typeIds, true).filter((t) => !hubStale.includes(t));
  const hubRead: Promise<void> | null = hubStale.length > 0 && deps.prices.request !== undefined ? Promise.resolve(deps.prices.request.call(deps.prices, hubStale)).then(() => undefined, () => undefined) : null;
  const unread = firstMs === undefined ? [] : lv.typeIds.filter((t) => { const x = deps.prices.cell?.(t); return x?.error !== undefined && x.depth === undefined && !x.pending; });
  if (unread.length > 0) void Promise.resolve(deps.prices.request?.call(deps.prices, unread)).catch(() => undefined);
  const homeAgain = firstMs !== undefined && homeDue(c, lv.typeIds);
  // A book this read priced has landed again since: the plan takes the new one.
  const readAgain = (lv.live.prices ?? []).some((x) => (newer || x.depth !== undefined) && deps.prices.cell?.(x.typeId)?.depth?.fetchedAt !== x.depth?.fetchedAt);
  if (hubRead !== null || hubOut.length > 0 || readAgain || homeAgain) {
    const hubLanded = (): boolean => hubOut.every((t) => deps.prices.cell?.(t)?.pending !== true);
    if (hubRead !== null || !hubLanded()) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let off: (() => void) | undefined;
      let over = false;
      const limit = new Promise<void>((res) => {
        timer = setTimeout(res, Math.min(deps.marketTimeoutMs ?? MARKET_READ_MS, firstMs ?? Infinity));
        signal?.addEventListener('abort', () => res(), { once: true });
      });
      const cells = (async (): Promise<void> => {
        if (hubRead !== null) await hubRead;
        // Over (the limit passed): no listener is left behind.
        if (over || hubLanded() || deps.prices.on === undefined) return;
        await new Promise<void>((res) => { off = deps.prices.on!.call(deps.prices, () => {
          // Between a type's estimate and the start of its book nothing is pending for a moment: a second look before the wait ends.
          if (hubLanded()) setTimeout(() => { if (hubLanded()) res(); }, 0);
        }); if (hubLanded()) res(); });
      })();
      try { await Promise.race([cells, limit]); } finally { over = true; clearTimeout(timer); off?.(); }
    }
    if (gone()) return lv;
    // A hub type still without fresh depth (the read failed or ran past the limit, or it expired during the wait) keeps the depth it had (withStale).
    nextPriceEpoch(c);
    lv = await liveOf(c);
  }
  return lv;
}
