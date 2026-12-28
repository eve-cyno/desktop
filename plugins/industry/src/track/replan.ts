// The plan of a new revision on the engine's re-plan base (engine 2.3.0). Used by the re-plan, by
// Assist's accept (accept.ts), by the Assist call itself (propose.ts) and by the live plan the Timeline draws (live.ts).
//
// Re-plan: a head revision with a basis becomes the next revision (rev n+1, baseRev n, its own createdAt,
// both Track calls take the project's createdAt as the floor of match rule 4). The head's Track answers a replanBase
// (eve-cyno-data industry/track.go TrackReplanBase): the stock, the stock places and the WIP of the work left (linked running jobs with
// their readyAt, carried jobs, delivered and cancelled guards), the ESI rows that back those WIP keys, and the facts it took. The new
// revision plans on that base alone (planOnBase, onEngineBase), never on a fresh read mixed with an older base, from the head's input
// rebased to now with its default decisions dropped (liveInput) and `frozen: {}`; the engine's choices are written back as decisions.
// The rows' links are written as job_linked facts with the revision (rowLinkFacts), so its Track does not count those rows again.
// The new revision is tracked in memory on the stored facts first: the facts it would ignore and the head does not are listed, and
// nothing is written until the user says so (`saveReplan`). Facts are never rewritten: an ignored fact stays in the log and the
// engine marks it fact_ignored on the new revision.
import type { Avail, UnavailableState } from '../assets/types.js';
import { rebasePins } from '../plan/assist.js';
import type { AssistPin } from '../plan/assist.js';
import { basisOf, PLAN_INCOMPLETE } from '../plan/basis.js';
import { inputsHash } from '../plan/canonical.js';
import type { Digest } from '../plan/canonical.js';
import { buildPlanCall, namesCharacter } from '../plan/run.js';
import { assignByLoad, memberOf } from '../plan/assign-load.js';
import type { LoadPilot } from '../plan/assign-load.js';
import { capJobLimit, jobRows, runPasses, THIRTY_DAYS_S, nodeOfJob, tooLarge } from '../plan/longest.js';
import type { JobRow } from '../plan/longest.js';
import { checkJobs, engineRefused, logRefusal, PlanSizeError, savedText, withinLimit } from '../plan/job-guard.js';
import type { GuardClient } from '../plan/job-guard.js';
import { assumedNote, BLUEPRINTS_KEPT, BlueprintsUnread, runsShort, todaysLevels, withLevels } from '../plan/flip-levels.js';
import type { AssumedLevel, Holdings, LevelsClient } from '../plan/flip-levels.js';
import { ablePilots, jobPinTargets, spreadNote, spreadPass } from '../plan/spread-pass.js';
import { ALWAYS_SPLIT, dropStaleSplitKeys, dropStaleSplits } from '../plan/split.js';
import { explicitDecisions } from '../project/create.js';
import type { PlanClient } from '../plan/run.js';
import type { PlanInput } from '../plan/input.js';
import { basisOf as priceBasisOf, marketGaps } from '../prices/basis.js';
import { readsMissingText } from '../project/reprice-prices.js';
import type { RepricePrices } from '../project/reprice-prices.js';
import type { RequestOptions } from '../prices/cache.js';
import type { LabelClient } from '../plan/labels.js';
import { buildSnapshots } from '../plan/snapshots.js';
import type { Live, SnapshotBlueprint, Snapshots } from '../plan/snapshots.js';
import { sameTimes } from '../plan/skills.js';
import type { Skills } from '../plan/skills.js';
import { STORE_FULL_TEXT } from '../store/budget.js';
import { createUuid7 } from '../store/uuid7.js';
import type { Assume, CostLacks, Fact, FactKind, ProjectEntry, Revision } from '../store/schema.js';
import type { Store } from '../store/store.js';
import { StoreError } from '../store/store.js';
import { recordFacts } from './facts.js';
import { heldBlueprints } from './held.js';
import { buildTrackInput, engineFacts, liveFor, nextJobFloors, projectFloor, TrackRefusal } from './input.js';
import type { TrackCtx, TrackLive } from './input.js';
import { foldLinks } from './links.js';
import { readReplanBase, shownFinish } from './result.js';
import type { TrackReplanBase } from './result.js';
import { carriedCounts, trackSummary } from './summary.js';
import { booksUnread, formulasOf, projectParts, storable, totalLacks } from '../project/total.js';
import { formulaNotes } from '../ui/formulas.js';
import { carriedJobs } from './carried.js';

/** A Track job as the plugin reads it: its key, the linked ESI job, its fold state. */
export interface TrackedJob { id: string; esiJobId?: number; state: string }

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * Each character's own skills as the new input wants them: none when it names no character; else the given ones, or the live ones when
 * the given snapshots lack them (a head that named no character sends none to Track, yet its next revision may carry pins).
 */
function withSkills(snaps: Record<string, unknown>, input: PlanInput, live: Live): void {
  if (!namesCharacter(input)) { delete snaps.skills; return; }
  if (snaps.skills !== undefined) return;
  const own = buildSnapshots({ now: live.now, skills: live.skills, ...(live.charSkills === undefined ? {} : { charSkills: live.charSkills }) }).skills;
  if (own !== undefined) snaps.skills = own;
}

/** The input's own stock places, in their order (engine stockPlaces): the places its blueprints were read at. */
function ownPlaces(input: PlanInput): number[] {
  const out: number[] = [];
  for (const p of list(input.stockPlaces)) if (Number.isSafeInteger(p) && !out.includes(p as number)) out.push(p as number);
  return out;
}

/**
 * The Plan call of a new revision on the engine's re-plan base (eve-cyno-data industry/track.go
 * TrackReplanBase): the stored input with `frozen: {}`, the base's stock and WIP in place of the read stock and the plugin's WIP, and
 * the base's stockPlaces after the input's own places the base lists, so the units the base found at a place nobody read (place 0
 * included) are netted and not bought again. The blueprints stay the ones at the input's own places, as the engine's drift plan keeps them: a blueprint at an
 * added place was never read. The other snapshots (prices, skills) are the given ones.
 */
export async function planOnBase(client: PlanClient, input: PlanInput, live: Live, snapshots: Snapshots, base: TrackReplanBase): Promise<unknown> {
  return (await answerOnBase(client, input, live, snapshots, base)).result;
}

/** planOnBase with the params it sent: the spread pass reads the slots and busy lists from them. `as` replaces the named characters' own skills. */
async function answerOnBase(
  client: PlanClient, input: PlanInput, live: Live, snapshots: Snapshots, base: TrackReplanBase, as?: ReadonlyMap<number, Skills>,
): Promise<{ result: unknown; params: Record<string, unknown> }> {
  const { params } = buildPlanCall(input, live, { frozen: true });
  const snaps: Record<string, unknown> = { ...structuredClone(snapshots) };
  withSkills(snaps, input, live);
  if (as !== undefined) snaps.skills = { ...rec(snaps.skills), ...Object.fromEntries(as) };
  const on = onEngineBase(input, snaps, base);
  if (on.input.stockPlaces !== undefined) params.stockPlaces = on.input.stockPlaces; else delete params.stockPlaces;
  if (Object.keys(on.snapshots).length > 0) params.snapshots = on.snapshots; else delete params.snapshots;
  return { result: await client.plan(params), params };
}

/**
 * Whether a re-plan keeps the revision's stored `splits`: only while the effective cap equals the head's own, both 30 days
 * when unset. On any change of the cap, in either direction, the stored splits are dropped and derived again.
 */
export function keepsSplits(head: Pick<Revision, 'assume'>, next?: { longestJobS: number }): boolean {
  return ((next ?? head.assume)?.longestJobS ?? THIRTY_DAYS_S) === (head.assume?.longestJobS ?? THIRTY_DAYS_S);
}

/** What planOnBasePasses answers. */
export interface PlannedPasses {
  plan: unknown; input: PlanInput; pass1Rows: JobRow[]; capJobs: string[]; planJobs: { jobs: number | null } | null; spreadNote: string | null;
  /** The blueprints the input gave no level that were planned at an assumed one; the returned input holds the levels (withLevels). */
  assumed: AssumedLevel[];
  /** The blueprints could not be read, and the plan counts on some the player holds: it keeps the levels it had. */
  unread: boolean;
}

/**
 * planOnBase with the longest-job passes: up to three Plan calls on the same base. With `keepSplits` (the cap is the head's,
 * see keepsSplits) the input's own `splits` stay, as a running job's key depends on them, minus the keys of nodes the input buys or takes
 * from stock, and only a node still over the cap gets a lower maxRuns; without it they are dropped and derived again. The returned input
 * holds the final pass's splits. The cap is 30 days (one pass) when none is given. With `assignFor` (a TrackAssign, see trackAssign) pass 1 never
 * carries an assignmentUnit; the hook turns pass 1's answer and the input sent into the assignmentUnit of pass 2, and the returned input holds it.
 * Without it the input's own assignmentUnit goes through every pass as it is. With `spread` (the pilots of spreadPilots) the
 * jobs of the last pass are placed on those pilots' slots; the returned input then holds the new job pins (the caller took the old ones out,
 * see dropPlaced) and the lead pilots. With `levels` (the blueprints held, null when not read) the owned
 * levels are today's, and a blueprint the plan builds from that has none gets one after pass 1 (flip-levels.ts); a live plan sends no `levels`, as it draws the head as it is. `spreadNote` says why the jobs did not get a pilot each, null when
 * they did or nothing was to be placed.
 */
export async function planOnBasePasses(
  client: GuardClient, input: PlanInput, live: Live, snapshots: Snapshots, base: TrackReplanBase,
  opts: { cap?: number; keepSplits?: boolean; assignFor?: TrackAssign; spread?: readonly LoadPilot[]; levels?: Holdings } = {},
): Promise<PlannedPasses> {
  const { levels } = opts;
  const from = (levels === undefined ? { ...input } : { ...todaysLevels(input as PlanInput & Record<string, unknown>, levels) }) as PlanInput & Record<string, unknown>;
  const keepSplits = opts.keepSplits === true;
  if (keepSplits && rec(from.splits) === from.splits) {
    const kept = dropStaleSplitKeys(rec(from.splits), from.decisions);
    if (Object.keys(kept).length > 0) from.splits = kept; else delete from.splits;
  }
  const { assignFor } = opts;
  const run = (i: PlanInput & Record<string, unknown>, as?: ReadonlyMap<number, Skills>) => answerOnBase(client, i, live, snapshots, base, as);
  // Pass 1 is held to the 5,000 jobs of a plan; the later passes have the cap's own refusal (laterPasses).
  const guarded = (i: PlanInput & Record<string, unknown>): ReturnType<typeof run> => answerOnBase(withinLimit(client), i, live, snapshots, base);
  let first = true;
  const pass = (i: PlanInput & Record<string, unknown>): ReturnType<typeof run> => {
    if (!first) return run(i);
    first = false;
    return guarded(i);
  };
  let assumed: AssumedLevel[] = [];
  const settle = levels === undefined ? undefined : async (i: PlanInput & Record<string, unknown>, pass1: Awaited<ReturnType<typeof run>>) => {
    const s = await withLevels(client, guarded, i, pass1, levels);
    assumed = s.assumed;
    // The checks beside the passes (ablePilots, the refusal below) read `from`.
    if (s.input.blueprints !== undefined) from.blueprints = s.input.blueprints;
    return s;
  };
  const passes = runPasses(pass, from, opts.cap ?? THIRTY_DAYS_S, {
    keepSplits, ...(settle === undefined ? {} : { settle }), ...(assignFor === undefined ? {} : { assignFor: async (r: { result: unknown }) => assignFor(r.result, from,
      await ablePilots(run, from, r.result, assignFor.pool ?? [], live.charSkills ?? new Map(), lacksOf(client), live.levels)) }),
  });
  let out: Awaited<typeof passes>;
  try { out = await passes; } catch (e) {
    if (e instanceof PlanSizeError && e.overLimit && from.splits !== undefined) {
      // Kept splits: the longest job made the jobs when the plan fits without them, and the cap refusal names the way out. When it does not
      // fit without them either, the quantity made them, and a longer longest job would change nothing.
      const { splits: _kept, ...bare } = from;
      try { await answerOnBase(withinLimit(client), bare as PlanInput, live, snapshots, base); } catch (b) {
        // A timeout or a dead Worker says nothing about the plan: it is the failure to report, not the longest job.
        if (b instanceof PlanSizeError || !engineRefused(b)) throw b;
      }
      return { plan: null, input: from, pass1Rows: [], capJobs: [], planJobs: { jobs: e.jobs }, spreadNote: null, unread: false, assumed };
    }
    throw e;
  }
  const spread = opts.spread === undefined || out.refused !== undefined ? undefined
    : await spreadPass(run, out.input, out.result, opts.spread, live.charSkills ?? new Map(), lacksOf(client), live.levels);
  const last = spread ?? out;
  if (out.refused === undefined) checkJobs(last.result.result);
  return { plan: last.result.result, input: last.input, pass1Rows: jobRows(out.pass1.result, out.pass1.params), capJobs: capJobLimit(out.pass1.result, last.result.result), planJobs: out.refused ?? null,
    spreadNote: spread === undefined ? null : spreadNote(spread), assumed,
    unread: levels === null && ((snapshots.blueprints ?? []).length > 0 || Object.values(rec(input.blueprints)).some((v) => rec(v).assumed === false)) };
}

/** What a page says of planned passes: `why` (else their own note) on the pilots, then the levels kept or assumed; null when there is nothing to say. */
export async function planNote(client: LevelsClient, passes: PlannedPasses, why: string | null = null): Promise<string | null> {
  const said = [why ?? passes.spreadNote, passes.unread ? BLUEPRINTS_KEPT : null, await assumedNote(client, passes.assumed)].filter((x) => x !== null);
  return said.length === 0 ? null : said.join('. ');
}

/** Per engine (its Plan function): which item types a skill set cannot run (spread-pass.ts), so the Timeline, Assist and each re-plan do not ask again. */
const LACKS = new WeakMap<PlanClient['plan'], Map<string, ReadonlySet<number>>>();
const LACKS_MAX = 500;
function lacksOf(client: PlanClient): Map<string, ReadonlySet<number>> {
  let m = LACKS.get(client.plan);
  if (m === undefined || m.size > LACKS_MAX) { m = new Map(); LACKS.set(client.plan, m); }
  return m;
}

/** The typeId of a plan's node by its key (a leaf the decisions buy is found under its build's `rebuildKey`, as the wizard reads it), else null. */
function nodeTypeId(plan: Record<string, unknown>, key: string): number | null {
  for (const n of Array.isArray(plan.nodes) ? plan.nodes : []) {
    const o = rec(n);
    if (typeof o.typeId !== 'number') continue;
    const k = o.kind === 'leaf' && typeof o.rebuildKey === 'string' ? o.rebuildKey : typeof o.key === 'string' ? o.key : `${o.typeId}:${typeof o.activity === 'number' ? o.activity : 0}`;
    if (k === key) return o.typeId;
  }
  return null;
}

/**
 * The assignment hook of a Track re-plan: pass 1's answer and the input that was sent, to the `assignmentUnit` for pass 2. `able` is its `pool`
 * with what each pilot cannot run (ablePilots); without it every pilot counts as able.
 */
export type TrackAssign = ((pass1: unknown, sent: { assistPins?: unknown }, able?: readonly LoadPilot[]) => Record<string, unknown> | undefined) & { pool?: readonly LoadPilot[] };

/** The pilots of `ids` a plan can use now: skills read (signed in), each kind of job allowed by its skills and slot limits. */
function poolOf(ids: Iterable<number>, names: ReadonlyMap<number, string>, assume: Assume | undefined, live: Pick<Live, 'charSkills'>): LoadPilot[] {
  return [...ids].sort((a, b) => a - b).flatMap((id) => {
    const sk = live.charSkills?.get(id);
    if (sk === undefined) return [];
    const l = assume?.slotLimits?.[String(id)];
    return [{ characterId: id, member: memberOf(id, names.get(id)), manufacturing: l?.manufacturing !== 0, reactions: sk.reactions >= 1 && l?.reactions !== 0, science: sk.science >= 1 && l?.science !== 0 }];
  });
}

/** The pilots an assignmentUnit names, each with its first stored name. */
function unitPilots(units: Record<string, unknown>): { ids: Set<number>; names: Map<number, string> } {
  const names = new Map<number, string>();
  const ids = new Set<number>();
  for (const u of Object.values(units)) {
    const o = rec(u);
    if (typeof o.characterId === 'number' && Number.isSafeInteger(o.characterId) && o.characterId >= 1) {
      ids.add(o.characterId);
      if (typeof o.member === 'string' && o.member !== '' && !names.has(o.characterId)) names.set(o.characterId, o.member);
    }
  }
  return { ids, names };
}

/**
 * The pilots a project's jobs are placed on again: those of `assume.spread` whose skills are read now. Undefined for a project
 * without the field (its job pins stay as they are), and with fewer than two such pilots of a pool of two or more: the stored pins then stay too,
 * so one expired token does not undo the spread. A pool of one pilot needs that one, as in the wizard.
 */
export function spreadPilots(head: Pick<Revision, 'input' | 'assume'>, live: Pick<Live, 'charSkills'>): LoadPilot[] | undefined {
  const spread = head.assume?.spread;
  if (spread === undefined) return undefined;
  const pool = poolOf(new Set(spread.pilots), unitPilots(rec((head.input as Record<string, unknown>).assignmentUnit)).names, head.assume, live);
  return pool.length < Math.max(1, Math.min(2, new Set(spread.pilots).size)) ? undefined : pool;
}

/** Why a project saved without its characters keeps its plan: they are not certain (namedPilot). */
export const UNNAMED_PILOTS = 'This project does not name its characters. Create it again to plan on their slots';
/** Why it keeps its plan when its one character is certain: the skills are not read. The app reads them once per start. */
export const UNREAD_PILOT = 'The skills of this project\'s character could not be read, so this plan is not made for that character\'s slots. Sign the character in again, restart the app, then re-plan';

/**
 * The one character a project without `assume.spread` is for: the one its assignmentUnit and assistPins name, else the only one signed in.
 * A note when that is not certain or the skills are not read; null when nobody is signed in, and for a project its assignmentUnit spreads over several (trackAssign plans it on them). A character that is
 * signed in but was not read counts, so an expired token does not hand the project to another. Slot limits name nobody: they also shut one out.
 */
function namedPilot(input: Record<string, unknown>, live: Pick<TrackLive, 'charSkills' | 'signedIn'>): { id: number } | { note: string } | null {
  const { ids } = unitPilots(rec(input.assignmentUnit));
  if (ids.size > 1) return null;
  for (const id of unitPilots(Object.fromEntries(list(input.assistPins).map((p, i) => [i, p]))).ids) ids.add(id);
  const from = ids.size > 0 ? [...ids] : [...new Set(live.signedIn ?? [])];
  if (from.length > 1) return { note: UNNAMED_PILOTS };
  const id = from[0];
  if (id === undefined) return null;
  return live.charSkills?.has(id) === true ? { id } : { note: UNREAD_PILOT };
}

/** Takes the job pins the plan made itself out of `input`: every job pin whose job is not in `own`, the jobs the user pinned. Item and stage pins stay. */
export function dropPlaced(input: Record<string, unknown>, own: readonly string[]): void {
  const keep = new Set(own);
  const placed = new Set(jobPinTargets(input.assistPins).filter((t) => !keep.has(t)));
  const pins = list(input.assistPins).filter((p) => !placed.has(rec(p).target as string));
  if (pins.length > 0) input.assistPins = pins; else delete input.assistPins;
}

/** The pins and lead pilots a spread re-plan ended with, written onto the input the new revision stores. */
export function keepPlaced(input: Record<string, unknown>, planned: { assistPins?: unknown }): void {
  if (planned.assistPins === undefined) delete input.assistPins; else input.assistPins = planned.assistPins;
}

/**
 * The load assignment  of a Track re-plan, or undefined when there is nothing to spread. A project with `assume.spread` has its
 * pool there (spreadPilots). An older one has no stored character pool: it is derived from the head's own input. Only a head whose `assignmentUnit` names two or more pilots was spread before; its pool is the distinct
 * characters named by that `assignmentUnit` and by its `assistPins`, by character id, kept while `live.charSkills` has them (signed in, skills
 * read). `member` is the stored one, else `Character {id}`. Undefined (no hook) also when fewer than two pilots are left in the pool (none, in a stored pool of one): the
 * stored `assignmentUnit` is then sent and kept unchanged, and the engine treats a signed-out pilot as info only (`skills_unknown`). Track's skill
 * read swallows a failure per pilot and a rebaseline runs on its own, so one expired token must not delete the spread for good. Known limit: a
 * spread whose whole assignment landed on one pilot names one pilot, so it is never spread again in the Track.
 */
export function trackAssign(head: Pick<Revision, 'input' | 'assume'>, live: Pick<Live, 'charSkills'>): TrackAssign | undefined {
  const input = head.input as Record<string, unknown>;
  const units = rec(input.assignmentUnit);
  const stored = head.assume?.spread !== undefined;
  if (!stored && Object.keys(units).length === 0) return undefined;
  const { ids, names } = unitPilots(units);
  // Without a stored pool, a head whose assignmentUnit names fewer than two pilots was never spread (a hand-set or one-pilot assignment): no hook.
  if (!stored && ids.size < 2) return undefined;
  for (const p of list(input.assistPins)) {
    const id = rec(p).characterId;
    if (typeof id === 'number' && Number.isSafeInteger(id) && id >= 1) ids.add(id);
  }
  const pool = stored ? spreadPilots(head, live) : poolOf(ids, names, head.assume, live);
  // Too few pilots left: no hook, the stored assignmentUnit stays as it was.
  if (pool === undefined || (!stored && pool.length < 2)) return undefined;
  // A saved plan pins its jobs, and assignByLoad leaves a pinned node out, so that node keeps its stored unit.
  const assign: TrackAssign = (pass1, sent, able = pool) => {
    const pinned = new Set(list(sent.assistPins).flatMap((p) => { const t = rec(p).target; return typeof t === 'string' && t.split(':').length === 3 ? [nodeOfJob(t)] : []; }));
    const built = new Set(jobRows(pass1).map((j) => nodeOfJob(j.id)));
    const kept = Object.fromEntries(Object.entries(units).filter(([node]) => pinned.has(node) && built.has(node)));
    return { ...kept, ...assignByLoad(pass1, sent, able) };
  };
  assign.pool = pool;
  return assign;
}

/**
 * An input and its snapshots moved onto the engine's re-plan base (planOnBase; also the Assist call): the base's stock and WIP
 * in place of the given ones, the blueprints of the input's own places only, and stockPlaces the input's own places the base lists, then
 * the base's other places in its order (place 0 included, track.go TrackReplanBase). An own place the base does not list (an edited input
 * can add a place the head's Track never read) is left out: its stock is unknown, not empty. The given values are not changed.
 */
export function onEngineBase<I extends PlanInput>(
  input: I, snapshots: Snapshots | Readonly<Record<string, unknown>>, base: TrackReplanBase,
): { input: I; snapshots: Record<string, unknown> } {
  const snaps: Record<string, unknown> = { ...structuredClone(snapshots) };
  delete snaps.stock;
  delete snaps.wip;
  if (Object.keys(base.stock).length > 0) snaps.stock = structuredClone(base.stock);
  const own = ownPlaces(input);
  const bps = ((snaps.blueprints ?? []) as SnapshotBlueprint[]).filter((b) => own.includes(b.place));
  if (bps.length > 0) snaps.blueprints = bps; else delete snaps.blueprints;
  if (Object.keys(base.wip).length > 0) snaps.wip = structuredClone(base.wip);
  const places = [...own.filter((p) => base.stockPlaces.includes(p)), ...base.stockPlaces.filter((p) => !own.includes(p))];
  const out = structuredClone(input) as I & { stockPlaces?: number[] };
  if (places.length > 0) out.stockPlaces = places; else delete out.stockPlaces;
  return { input: out, snapshots: snaps };
}

/**
 * The decisions a plan on the re-plan base keeps: every one but a default's, as the engine's drift plan drops them, so
 * a node the user never chose follows the replanBase (a stock/default node whose stock is gone is built again). The re-plan and the
 * re-baseline write the engine's choices back with explicitDecisions.
 */
export function keptDecisions(input: Record<string, unknown>): Record<string, unknown> {
  // A split (buyQuantity) only rides on a built node: a leftover on a bought one would make the engine refuse the whole plan.
  return dropStaleSplits(Object.fromEntries(Object.entries(rec(input.decisions)).filter(([, d]) => rec(d).decidedBy !== 'default')));
}

/**
 * The input every plan on the re-plan base starts from: `input` with its assistPins rebased from `fromMs` to `toMs`
 * and only its kept decisions (keptDecisions). The re-plan and the live plan of the Timeline start here and then go through the same
 * passes (planOnBasePasses); the Assist call takes the input the live plan ends with (planLivePasses), so all three show one finish. The given input is not changed.
 */
export function liveInput(input: { assistPins?: unknown }, fromMs: number, toMs: number): Record<string, unknown> {
  const out = rebasedInput(input, fromMs, toMs) as Record<string, unknown>;
  // A revision stored before the always-on policy splits from its next plan on; a stored split stays.
  if (out.split === undefined) out.split = { ...ALWAYS_SPLIT };
  const decisions = keptDecisions(out);
  if (Object.keys(decisions).length > 0) out.decisions = decisions; else delete out.decisions;
  return out;
}

/**
 * The live plan of a re-plan base: the Plan call a re-plan with no change would make (planOnBase on the
 * head's liveInput at `live.now`). Its jobs and makespan are slot-aware and in seconds after `live.now`; Track's own plan is the basis
 * plan and is not. The Timeline draws its bars and finish estimate from it.
 */
export async function planLive(client: PlanClient, b: ReplanBase, live: Live): Promise<unknown> {
  return (await planLivePasses(client, b, live)).plan;
}

/** planLive with the input it ended with: the Assist call starts from that one (propose.ts), so its finish is this plan's makespan. */
export async function planLivePasses(client: PlanClient, b: ReplanBase, from: Live): Promise<PlannedPasses> {
  const live = liveFor(b.head, from);
  const input = liveInput(b.head.input, b.head.createdAt, live.now);
  const spread = spreadPilots(b.head, live);
  if (spread !== undefined) dropPlaced(input, b.head.assume?.spread?.own ?? []);
  const passes = await planOnBasePasses(client, input as PlanInput, live, b.ti.snapshots, engineBase(b.track), {
    cap: b.head.assume?.longestJobS, keepSplits: true, assignFor: trackAssign(b.head, live), ...(spread === undefined ? {} : { spread }),
  });
  // Refused before a plan was made: there is no live plan to draw, and an empty one would read as "nothing to do".
  if (passes.plan === null) throw new Error(REPLAN_PLAN_JOBS);
  return passes;
}

/**
 * The `job_linked` facts a revision planned on a re-plan base needs: one per base row (a WIP key an ESI row backs) whose
 * link no stored fact holds. These are the otherWIP keys (unmatched running rows the engine gave a new key) and a link the matching
 * made that no Track run has recorded yet. The new revision carries these keys as WIP, so without the fact the row would come back
 * unmatched and be counted again. Sorted by key; `at` is `now`.
 */
export function rowLinkFacts(rows: Readonly<Record<string, number>>, facts: readonly Fact[], now: number): Fact[] {
  const { links } = foldLinks(facts);
  const newId = createUuid7({ now: () => now });
  const at = new Date(now).toISOString();
  return Object.keys(rows).sort().filter((k) => links.get(k) !== rows[k])
    .map((k) => ({ id: newId(), at, kind: 'job_linked' as const, jobKey: k, esiJobId: rows[k]! }));
}

/** The re-plan base of a Track answer, or an Error: engine 2.3.0 always answers one, so a missing one is a broken answer. */
export function engineBase(track: unknown): TrackReplanBase {
  const b = readReplanBase(track);
  if (b === null) throw new Error(REPLAN_NO_ENGINE_BASE);
  return b;
}

/** The type ids of a plan answer's nodes. */
const typeIdsOf = (plan: unknown): number[] => {
  const nodes = rec(plan).nodes;
  return Array.isArray(nodes) ? [...new Set(nodes.map((n) => rec(n).typeId).filter((t): t is number => typeof t === 'number'))] : [];
};
/** A plan answer's job ids, sorted, as one string. */
const jobIdsOf = (plan: unknown): string => list(rec(plan).jobs).map((j) => String(rec(j).id)).sort().join('\n');

/** The refusal of ASSETS_SILENT for a re-plan: the change itself was not applied. */
export const ASSETS_SILENT_REPLAN = 'Assets did not answer, so this change was not applied. The project is unchanged. Try again.';
/** A re-price asked Assets about reaction formulas and got no answer (in time, or a failure). */
export const ASSETS_SILENT = 'Assets did not answer, so this project was not re-priced. Its total and prices are unchanged. Try again.';

/**
 * The two plans of a revision priced on its basis (the re-price, and a re-plan's cost): `pin`'s
 * input on Track's price-free view of `live`, which fixes the jobs Track tracks and the choices; then `next` with those choices written
 * out (`next.decisions` is set) on that view plus the prices of `next`'s own basis from `prices`, read for the before plan's types and the
 * facilities `next` uses. Without `prices` the live read's own prices are used (tests, a caller that carries them). `sameJobs` is false
 * when the priced plan names other job ids than the before plan: its cost is not the revision's then. `total` is the project total of the
 * priced plan (project/total.ts: hauling and the reaction formulas to buy included), null when it is not known; `lacks` what that
 * total misses (total.ts totalLacks), a formula without a price included; `notes` say which formulas it leaves out, in Review's words, and `formulasUnread` that one is left out because its price read failed. A refused price (track/input.ts
 * market_unavailable), price reads that did not land (reads_missing), a fee index conflict (fees_refused) or an engine
 * error is thrown. `o` goes to `prices`: Re-price takes a newer order-book file, also where the held books are still fresh.
 */
export async function pricedPlans(
  client: PlanClient, pin: Revision, next: Record<string, unknown>, facts: readonly Fact[], from: TrackLive, tctx: TrackCtx, prices?: RepricePrices, o?: RequestOptions,
): Promise<{ after: unknown; sameJobs: boolean; total: string | null; lacks: CostLacks | undefined; booksOut: number; notes: string[]; formulasUnread: boolean }> {
  const live = liveFor(pin, from);
  const { prices: _prices, market: _market, home: _home, ...bare } = live;
  const before = await planBare(client, pin.input as PlanInput, { ...bare, priceBasis: pin.input.priceBasis }, buildTrackInput(pin, facts, bare, tctx).snapshots);
  // The pin's choices are written down first and the priced plan keeps them: a node the cheapest policy would flip under the prices keeps
  // the pin's choice, so pricing never changes the jobs by itself.
  next.decisions = explicitDecisions(before, next.decisions);
  const candidate = { ...pin, input: next } as Revision;
  const used = new Set(Object.keys(rec(next.facilities)));
  const profiles = (tctx.profiles ?? []).filter((p) => used.has(p.id));
  let priced: TrackLive = live;
  // The formulas of the reactions this plan runs: the price source asks who owns them and prices the rest. No reaction needs no question.
  const formulas = formulasOf(before);
  let toBuy = formulas?.length === 0 ? formulas : null;
  let unread: ReadonlySet<number> = new Set();
  if (prices !== undefined) {
    const planTypes = typeIdsOf(before);
    const { missing, feesRefused, formulasToBuy, formulasUnread, assetsSilent, ...reads } = await prices(planTypes, priceBasisOf(next), profiles, formulas ?? [], o);
    // A cost made without the Home market, the hauling volumes or the fees is never stored as the revision's cost.
    // Assets silent comes first: with it no total can be made, whatever else is missing, and the answer is the same refusal.
    if (assetsSilent === true) throw new TrackRefusal('assets_silent', ASSETS_SILENT);
    if (feesRefused !== undefined && feesRefused.length > 0) throw new TrackRefusal('fees_refused', `Nothing was re-priced: ${feesRefused.join(' ')}`);
    if (missing !== undefined && missing.length > 0) throw new TrackRefusal('reads_missing', readsMissingText(missing));
    priced = { ...bare, ...reads };
    if (formulas !== null && formulasToBuy !== undefined) toBuy = formulas.filter((f) => formulasToBuy.has(f.typeId));
    // A formula to buy whose own read failed has no price in this plan: it is left out of the total by name, never priced at another
    // market, and it does not refuse the plan. A formula the plan also buys as an item is an item of the plan and refuses as one.
    const formulaOnly = new Set([...(formulasToBuy ?? [])].filter((t) => !planTypes.includes(t)));
    unread = new Set([...(formulasUnread ?? []), ...marketGaps(priced, priceBasisOf(next))].filter((t) => formulaOnly.has(t)));
    if (unread.size > 0 && priced.prices !== undefined) priced = { ...priced, prices: priced.prices.filter((c) => !unread.has(c.typeId)) };
  }
  const after = await planBare(client, next as PlanInput, { ...priced, priceBasis: next.priceBasis }, buildTrackInput(candidate, facts, priced, tctx).snapshots);
  const parts = projectParts(after, priced, next, toBuy);
  const total = storable(parts?.total ?? null);
  const lacks = total === null ? undefined : totalLacks(after, priced, next, toBuy);
  const booksOut = total === null ? booksUnread(after, priced, next) : lacks?.books ?? 0;
  return { after, sameJobs: jobIdsOf(before) === jobIdsOf(after), total, lacks, booksOut, notes: formulaNotes(parts ?? {}), formulasUnread: unread.size > 0 };
}

/**
 * The cost of a re-planned revision on its own basis, as a re-price right after it would show it (pricedPlans with
 * the revision as its own pin; the revision itself is not changed), with what it misses. Null, shown as unknown, when the priced plan is incomplete, names
 * other jobs, leaves out a formula whose price read failed (a re-plan has no place that names it), or could not be made (a refused price, an engine error): a re-plan is not refused for its cost, and the head's old cost
 * is never carried over. The one refusal it keeps is Assets silent about the formulas (assets_silent): the re-plan is then not applied.
 */
async function replanCost(
  client: PlanClient, rev: Revision, facts: readonly Fact[], live: TrackLive, tctx: TrackCtx, prices: RepricePrices,
): Promise<{ total: string; lacks: CostLacks | undefined } | null> {
  try {
    const p = await pricedPlans(client, rev, structuredClone(rev.input) as Record<string, unknown>, facts, live, tctx, prices);
    return p.sameJobs && !p.formulasUnread && p.total !== null ? { total: p.total, lacks: p.lacks } : null;
  } catch (e) {
    // The one refusal a re-plan keeps: with Assets silent about the formulas there is no total, and a card without one is a loss the user did not choose.
    if (e instanceof TrackRefusal && e.code === 'assets_silent') throw new TrackRefusal('assets_silent', ASSETS_SILENT_REPLAN);
    return null;
  }
}

/** The Plan call the engine's fallback makes first: the stored input on the same snapshots, no WIP, no frozen. Its jobs carry the keys. Both this call and the engine's Track now carry the science sites (withScienceSites), so the job sets match. */
export function planBare(client: PlanClient, input: PlanInput, live: Live, snapshots: Snapshots): Promise<unknown> {
  const { params } = buildPlanCall(input, live);
  const snaps: Record<string, unknown> = { ...structuredClone(snapshots) };
  withSkills(snaps, input, live);
  if (Object.keys(snaps).length > 0) params.snapshots = snaps; else delete params.snapshots;
  return client.plan(params);
}

/** The jobs of a Track answer as the plugin reads them. */
export function trackedJobs(track: unknown): TrackedJob[] {
  return list(rec(track).jobs).map(rec).filter((j) => typeof j.id === 'string').map((j) => ({
    id: j.id as string, state: typeof j.state === 'string' ? j.state : '',
    ...(typeof j.esiJobId === 'number' ? { esiJobId: j.esiJobId } : {}),
  }));
}

export interface ReplanClient extends PlanClient, LabelClient { track(params: unknown): Promise<unknown> }
/** A fact the new revision would ignore and the head does not: its id and what it names. */
export interface IgnoredFact { id: string; kind: FactKind; jobKey?: string; nodeKey?: string; step?: string }
/** One node whose live plan differs from the head's basis (TrackResult.drift). */
export interface DriftLine { node: string; basisRuns: number; liveRuns: number }
export interface ReplanDraft {
  readonly id: string;
  readonly rev: Revision;
  readonly summary: ProjectEntry['summary'];
  /**
   * The `job_linked` facts of the base's rows (rowLinkFacts), written before the revision: the revision carries those keys as
   * WIP, so a revision saved without them would count the rows again. Left out: none.
   */
  readonly links?: readonly Fact[];
  /** The engine's records of the new revision's Track, written with it. */
  readonly records: readonly Fact[];
  readonly ignoredFacts: readonly IgnoredFact[];
  /** How many facts the project held when the draft was computed (facts only append): a save with more facts is refused. */
  readonly factCount: number;
  /**
   * How many keys of revision n (the head Track's jobs and the basis' carried keys) have a live link or a delivered mark,
   * on the stored facts plus the head Track's records, each key once: the started or delivered jobs the change would replace.
   */
  readonly started: number;
  /** The keys of revision n+1 (its Track's jobs and its carried keys) that revision n lacks, sorted; an Undo counts these. */
  readonly newKeys: readonly string[];
  /** Pass 1's jobs (the cap-free plan), set only when the change dropped the stored splits (keepsSplits false). */
  readonly pass1Jobs?: JobRow[];
  /** Set when the pilots the plan spreads over run a job in different times: pass 1 has the best of their skills, so a job count from its rows is about. */
  readonly jobsAbout?: true;
  /** The nodes the cap pushed over the engine's job limit (capJobLimit), with the final plan's typeId of each, else null. */
  readonly capJobs: ReadonlyArray<{ node: string; typeId: number | null }>;
  /** What the page says of the plan: why the jobs did not get a pilot each (spread-pass.ts spreadNote) and the levels it assumed (assumedNote); left out when nothing. */
  readonly spreadNote?: string;
}
/**
 * A failed plan; `planJobs` is set when the longest job was refused because the plan would pass the 5,000 jobs a saved plan holds
 * (`jobs`: pass 1's estimate at the cap, null when the engine's answer was too large to take). Nothing was written.
 */
export type ReplanPlan = { ok: true; draft: ReplanDraft; drift: DriftLine[] } | { ok: false; state: UnavailableState; message: string; planJobs?: { jobs: number | null } };
export type ReplanSaved = { ok: true; rev: Revision } | { ok: false; state: UnavailableState; message: string };
export type ReplanResult = { ok: true; rev: Revision; ignoredFacts: readonly IgnoredFact[]; /** The draft's spreadNote. */ note?: string } | { ok: false; state: UnavailableState; message: string };

export const REPLAN_NO_BASIS = 'This revision has no tracking basis yet. Open the project to recompute it first.';
export const REPLAN_MOVED = 'The plan changed since this re-plan was computed. Open the project again.';
/** The head (or the Undo's revision n) is missing from the store. */
export const REPLAN_UNREADABLE = 'The project\'s plan could not be read.';
export const REPLAN_TOO_LARGE = 'The new revision is larger than 1 MiB, so it was not saved. Split the project or remove targets, then re-plan.';
export const REPLAN_NO_ENGINE_BASE = 'Industry could not read what is already done in this project, so the plan was not recomputed. Refresh the page and try again.';
/** The longest job would split the plan past the 5,000 jobs a saved plan holds (TRACK_BOUNDS.jobs). */
export const REPLAN_PLAN_JOBS = 'The plan would need more than the 5,000 jobs a saved plan holds. Choose a longer longest job.';
/** The engine client's own too_large (an answer past its size cap) outside a cap split; a longer longest job fixes none of its causes. */
export const REPLAN_ENGINE_TOO_LARGE = 'The plan is too large to work out, so nothing was saved. Split it into several projects.';
/** The engine's too_large, raw or as the job guard names it (a PlanSizeError that is not about the job count). */
export const engineTooLarge = (e: unknown): boolean => tooLarge(e) || (e instanceof PlanSizeError && !e.overLimit);
export const REPLAN_NO_NODE = 'This step is no longer in the plan, so there is nothing to buy instead. Open the project again.';

/**
 * Options of a re-plan: `input` replaces the head's input; `buyInstead` is a blocked job's key whose products the new input buys;
 * `pinsAt` is the time (ms) the input's assistPins count startAfter from, the head's createdAt by default (an accept passes `now`, as
 * its pins are already rebased); `assume` replaces the head's assumptions on the new revision, its slot limits capping
 * the live slots and busy lists the plan sees. `own` names the jobs whose pin the user accepted with this re-plan; a project with
 * `assume.spread` remembers them there, and keeps its pool and these jobs when `assume` does not name them. `byUser` is the user's own re-plan:
 * a project saved without its characters (one pilot, before Industry 0.7.8) then gets its pool, when the character is certain (namedPilot).
 */
export interface ReplanOpts { input?: Record<string, unknown>; buyInstead?: string; pinsAt?: number; assume?: Assume; own?: readonly string[]; byUser?: true }

/**
 * The input with its assistPins rebased from `fromMs` to `toMs`: a pin's startAfter counts seconds after the revision's createdAt,
 * so a plan made at a later `now` shortens it by the time passed. The given input is not changed; with no pin the key is omitted.
 */
export function rebasedInput<T extends { assistPins?: unknown }>(input: T, fromMs: number, toMs: number): T {
  const out = structuredClone(input) as T & { assistPins?: AssistPin[] };
  const pins = rebasePins(input.assistPins as AssistPin[] | undefined, fromMs, toMs);
  if (pins.length === 0) delete out.assistPins; else out.assistPins = pins;
  return out;
}

/** The ids of the facts a Track answer marks fact_ignored; the index is into the engine's facts sorted by time, then id. */
function ignoredIds(track: unknown, facts: readonly Fact[]): Set<string> {
  const sorted = engineFacts(facts).map((f) => ({ f, at: Date.parse(f.at) }))
    .sort((a, b) => a.at - b.at || (a.f.id < b.f.id ? -1 : a.f.id > b.f.id ? 1 : 0));
  const out = new Set<string>();
  for (const w of list(rec(track).warnings).map(rec)) {
    if (w.code !== 'fact_ignored' || typeof w.detail !== 'string') continue;
    const m = /^fact (\d+)$/.exec(w.detail);
    const f = m === null ? undefined : sorted[Number(m[1])];
    if (f !== undefined) out.add(f.f.id);
  }
  return out;
}

/** The head's drift lines, as Track gives them. */
export function driftOf(track: unknown): DriftLine[] {
  return list(rec(track).drift).map(rec).filter((d) => typeof d.node === 'string' && typeof d.basisRuns === 'number' && typeof d.liveRuns === 'number')
    .map((d) => ({ node: d.node as string, basisRuns: d.basisRuns as number, liveRuns: d.liveRuns as number }));
}

/**
 * The re-plan base of a project: its head revision and the head's Track on the stored facts and the live sources, whose
 * replanBase (stock, places, WIP) a new revision starts from. A re-plan and an Assist call plan on it, so accepting
 * the Assist proposals plans what Assist answered. Refused like a re-plan: no project, no head, no basis, or the live sources missing.
 */
export interface ReplanBase {
  readonly entry: ProjectEntry;
  readonly head: Revision & { basis: NonNullable<Revision['basis']> };
  readonly facts: readonly Fact[];
  readonly tctx: TrackCtx;
  readonly ti: ReturnType<typeof buildTrackInput>;
  readonly track: Record<string, unknown>;
  /**
   * The engine's re-plan base of the head's Track: a re-plan plans on it. The pinned engine (2.3.0) always answers one;
   * null only for a malformed answer (readReplanBase), which planReplan refuses with REPLAN_NO_ENGINE_BASE.
   */
  readonly engine: TrackReplanBase | null;
}
export type ReplanBaseResult = { ok: true; base: ReplanBase } | { ok: false; state: UnavailableState; message: string };

/** The re-plan base; a Track error is thrown, as planReplan reports it. */
export async function replanBase(
  store: Store, client: Pick<ReplanClient, 'track'>, project: Pick<ProjectEntry, 'id'>, live: Avail<TrackLive>, ctx: TrackCtx = {},
): Promise<ReplanBaseResult> {
  const id = project.id;
  const entry = store.getProjectIndex().find((e) => e.id === id);
  if (entry === undefined) return { ok: false, state: 'failed', message: 'The project is no longer stored.' };
  const head = store.getRev(id, entry.headRev);
  if (head === null) return { ok: false, state: 'failed', message: REPLAN_UNREADABLE };
  if (head.basis === null) return { ok: false, state: 'failed', message: REPLAN_NO_BASIS };
  if (!live.ok) return { ok: false, state: live.state, message: live.message };
  const facts = store.getFacts(id);

  const tctx: TrackCtx = { ...ctx, ...projectFloor(entry) };
  const ti = buildTrackInput(head, facts, liveFor(head, live.value), tctx);
  const track = rec(await client.track(ti));
  return { ok: true, base: { entry, head: head as ReplanBase['head'], facts, tctx, ti, track, engine: readReplanBase(track) } };
}

type ReplanInput =
  | { ok: true; b: ReplanBase; now: number; base: TrackReplanBase; input: Record<string, unknown>; decisions: Record<string, unknown>;
      assign: TrackAssign | undefined; assume: Assume | undefined; spread: LoadPilot[] | undefined; value: TrackLive;
      /** What Track reads of the head, on the next revision's assumptions. */
      snapshots: ReturnType<typeof buildTrackInput>['snapshots'];
      /** The blueprints of the input's places and the others; null when they could not be read. */
      held: Holdings; note: string | null }
  | { ok: false; state: UnavailableState; message: string };

/** The assumptions of the next revision: the given ones, else the head's; the pool and the user's own jobs of `assume.spread` stay, with `own` added. */
function nextAssume(head: Pick<Revision, 'assume'>, opts: Pick<ReplanOpts, 'assume' | 'own'>): Assume | undefined {
  const assume = opts.assume ?? head.assume;
  const spread = assume?.spread ?? head.assume?.spread;
  if (assume === undefined || spread === undefined) return assume;
  return { ...assume, spread: { pilots: [...spread.pilots], own: [...new Set([...spread.own, ...(opts.own ?? [])])] } };
}

/**
 * The steps planReplan and previewReplan share: the head's Track (the re-plan base), the input rebased to now with the defaults' decisions
 * dropped (`decisions` is a copy the caller writes back), and the head's assignment hook. A Track error is thrown.
 */
async function replanInput(
  store: Store, client: ReplanClient, project: Pick<ProjectEntry, 'id'>, live: Avail<TrackLive>, ctx: TrackCtx,
  opts: Pick<ReplanOpts, 'input' | 'pinsAt' | 'assume' | 'own' | 'byUser'>,
): Promise<ReplanInput> {
  const b = await replanBase(store, client, project, live, ctx);
  if (!b.ok) return b;
  if (!live.ok) return { ok: false, state: live.state, message: live.message };
  const now = live.value.now;
  const { head } = b.base;
  // The new revision plans on the head Track's replanBase alone, never on a fresh read mixed with an older base.
  const base = b.base.engine;
  if (base === null) throw new Error(REPLAN_NO_ENGINE_BASE);
  // The new revision's createdAt is `now`, so the pins it carries are rebased to it.
  // The decisions the defaults took are dropped (liveInput); the engine's choices are written back by planReplan.
  const input = liveInput(opts.input ?? head.input, opts.pinsAt ?? head.createdAt, now);
  // Changed invention levels replace the three levels of an invention the input already has; the other fields stay.
  const inv = opts.assume?.invention;
  if (inv !== undefined && typeof input.invention === 'object' && input.invention !== null && !Array.isArray(input.invention)) {
    input.invention = { ...rec(input.invention), science1: inv.science1, science2: inv.science2, encryption: inv.encryption };
  }
  const decisions = { ...rec(input.decisions) };
  let assume = nextAssume(head, opts);
  const pilot = opts.byUser === true && assume?.spread === undefined ? namedPilot(input, live.value) : null;
  const named = pilot !== null && 'id' in pilot;
  if (named) {
    // Every job pin of such a project is the user's: no plan of it placed a job.
    assume = { ...(assume ?? { longestJobS: THIRTY_DAYS_S, fromSlots: true }), spread: { pilots: [pilot.id], own: jobPinTargets(input.assistPins) } };
  }
  // Changed slot limits decide who stays in the load pool.
  const next = { ...head, assume };
  const assign = trackAssign(next, live.value);
  const spread = spreadPilots(next, live.value);
  if (spread !== undefined) dropPlaced(input, assume?.spread?.own ?? []);
  const value = liveFor(next, live.value);
  // Changed assumptions cap the uncapped live read with their own slot limits, slots and busy lists alike (as Track
  // builds them, input.ts), so a raised limit is planned on and the busy lists are not trimmed to the head's lower limit.
  const { facts, tctx, ti } = b.base;
  // An edited input can count on other places than the head. onEngineBase leaves out a place the head's Track never read, and the blueprints
  // there with it, so for this plan they are blueprints owned elsewhere: read as "here", their level would be dropped and no copy would stand for it.
  const placed = { ...next, input: { ...next.input, ...(input.stockPlaces === undefined ? {} : { stockPlaces: ownPlaces(input as PlanInput).filter((p) => base.stockPlaces.includes(p)) }) } } as typeof next;
  const same = JSON.stringify(input.stockPlaces) === JSON.stringify(head.input.stockPlaces);
  const snapshots = opts.assume === undefined && !named && same ? ti.snapshots : buildTrackInput(placed, facts, value, tctx).snapshots;
  const read = heldBlueprints(placed, facts, value);
  return { ok: true, b: b.base, now, base, input, decisions, assign, assume, spread, value, snapshots, held: read.read ? read : null, note: pilot !== null && 'note' in pilot ? pilot.note : null };
}

/** The `jobsAbout` mark of a plan spread over `assign`'s pilots; none without a hook (one stored assignment, or nobody named). */
function aboutJobs(assign: TrackAssign | undefined, live: Pick<Live, 'charSkills'>): { jobsAbout?: true } {
  return sameTimes((assign?.pool ?? []).flatMap((x) => live.charSkills?.get(x.characterId) ?? [])) ? {} : { jobsAbout: true };
}

/** `jobsAbout`: see ReplanDraft. */
export type ReplanPreview = { ok: true; pass1Jobs: JobRow[]; jobsAbout?: true } | { ok: false; state: UnavailableState; message: string };

/**
 * The jobs of a re-plan's pass 1 (no cap, no splits, no assignment when the head spreads one), for the Longest job
 * option counts. Two engine calls (the head's Track and one Plan); nothing is written.
 */
export async function previewReplan(
  store: Store, client: ReplanClient, project: Pick<ProjectEntry, 'id'>, live: Avail<TrackLive>, ctx: TrackCtx = {},
  opts: Pick<ReplanOpts, 'input' | 'pinsAt' | 'byUser'> = {},
): Promise<ReplanPreview> {
  try {
    const p = await replanInput(store, client, project, live, ctx, opts);
    if (!p.ok) return p;
    const { input, decisions } = p;
    if (Object.keys(decisions).length > 0) input.decisions = decisions; else delete input.decisions;
    delete input.splits;
    if (p.assign !== undefined) delete input.assignmentUnit;
    const pass1 = (i: Record<string, unknown>) => answerOnBase(withinLimit(client), i as PlanInput, p.value, p.snapshots, p.base);
    const { result, params } = (await withLevels(client, pass1, todaysLevels(input, p.held), await pass1(todaysLevels(input, p.held)), p.held)).made;
    return { ok: true, pass1Jobs: jobRows(result, params), ...aboutJobs(p.assign, p.value) };
  } catch (e) {
    return failed(e);
  }
}

/**
 * The next revision of a project with a basis, computed and tracked in memory; nothing is written. `opts.input` replaces the head's
 * input; by default the head's input is kept. `opts.buyInstead` adds a user decision to buy each node `buyInsteadNodes` names for that
 * job in the head's Track plan.
 */
export async function planReplan(
  store: Store, client: ReplanClient, project: Pick<ProjectEntry, 'id'>, live: Avail<TrackLive>, ctx: TrackCtx = {},
  opts: ReplanOpts = {}, digest?: Digest, prices?: RepricePrices,
): Promise<ReplanPlan> {
  try {
    const id = project.id;
    const p = await replanInput(store, client, project, live, ctx, opts);
    if (!p.ok) return p;
    const { b, now, base, input, decisions, assign, assume, spread, value, snapshots } = p;
    const { head, facts, tctx, track } = b;
    if (opts.buyInstead !== undefined) {
      const nodes = buyInsteadNodes(rec(track.plan).jobs, opts.buyInstead);
      if (nodes.length === 0) return { ok: false, state: 'failed', message: REPLAN_NO_NODE };
      for (const n of nodes) decisions[n] = { choice: 'buy', decidedBy: 'user' };
    }
    if (Object.keys(decisions).length > 0) input.decisions = decisions; else delete input.decisions;
    const keep = keepsSplits(head, opts.assume);
    const passes = await planOnBasePasses(client, input as PlanInput, value, snapshots, base, { levels: p.held,
      cap: assume?.longestJobS, keepSplits: keep, assignFor: assign, ...(spread === undefined ? {} : { spread }),
    });
    // Refused before any revision is built, so nothing is tracked or written.
    if (passes.planJobs !== null) return { ok: false, state: 'failed', message: REPLAN_PLAN_JOBS, planJobs: passes.planJobs };
    // Only the copies the head took are known then, so runs beyond them would be planned at ME 0 / TE 0 whatever the player holds.
    if (p.held === null) {
      const before = runsShort(track.plan);
      if ([...runsShort(passes.plan)].some(([node, runs]) => runs > (before.get(node) ?? 0))) throw new BlueprintsUnread();
    }
    const spreadNote = await planNote(client, passes, p.note);
    const plan = rec(passes.plan);
    if (passes.input.splits === undefined) delete input.splits; else input.splits = passes.input.splits;
    if (passes.input.blueprints === undefined) delete input.blueprints; else input.blueprints = passes.input.blueprints;
    // No hook (a head with no assignment, or too few pilots left) leaves the stored assignment as it was.
    if (assign !== undefined) { if (passes.input.assignmentUnit === undefined) delete input.assignmentUnit; else input.assignmentUnit = passes.input.assignmentUnit; }
    if (spread !== undefined) keepPlaced(input, passes.input);
    input.decisions = explicitDecisions(plan, decisions);
    const basis = basisOf(plan);
    if (typeof plan.engineVersion !== 'string' || typeof plan.sdeBuild !== 'string') throw new Error(PLAN_INCOMPLETE);
    const rev = {
      id, rev: head.rev + 1, baseRev: head.rev, createdAt: now, basis, sdeBuild: plan.sdeBuild, engineVersion: plan.engineVersion,
      inputsHash: await inputsHash(input, basis, digest), input, takenFacts: [...base.facts],
    } as Revision;
    // A job this revision introduces matches only rows started from now on; the head's jobs keep their floors.
    const floors = nextJobFloors(head, rec(track.plan).jobs, plan.jobs, tctx.projectCreatedAt ?? head.createdAt, now);
    if (floors !== undefined) rev.jobFloors = floors;
    if (assume !== undefined) rev.assume = structuredClone(assume);

    // The rows' links go with the revision, so its own Track (and the next one) does not count those rows again.
    const links = rowLinkFacts(base.rows, facts, now);
    const withLinks = [...facts, ...links];
    const next = rec(await client.track(buildTrackInput(rev, withLinks, value, tctx)));
    const before = ignoredIds(track, facts);
    const after = ignoredIds(next, withLinks);
    const ignoredFacts: IgnoredFact[] = engineFacts(facts).filter((f) => after.has(f.id) && !before.has(f.id)).map((f) => ({
      id: f.id, kind: f.kind,
      ...(f.jobKey === undefined ? {} : { jobKey: f.jobKey }), ...(f.nodeKey === undefined ? {} : { nodeKey: f.nodeKey }),
      ...(f.step === undefined ? {} : { step: f.step }),
    }));
    const tracked = trackSummary({
      // The plan of the new revision is its live plan at `now`, so the card names the finish the Timeline will draw.
      keyed: next.plan, tracked: trackedJobs(next), revisionPlan: plan, live: value, input, makespan: shownFinish(next, { plan, at: now }, now), now,
      // The new revision carries the head's WIP, counted as the runner's card counts it (carried.ts), so a
      // delivered job the replanBase keeps as a 0-unit guard stays done and a cancelled guard stays out.
      carried: carriedCounts(carriedJobs(rev, next, withLinks, value.jobs ?? [])),
    });
    // Track's live read carries no prices, so the plan above has no complete cost; with a price source the revision is priced
    // once, as a re-price prices it, and the card keeps a cost. Without one the summary is as Track's plan gives it.
    let summary = tracked;
    if (prices !== undefined) {
      const { costTotal: _unpriced, costLacks: _lacks, ...rest } = tracked;
      const cost = await replanCost(client, rev, withLinks, value, tctx, prices);
      summary = { ...rest, ...(cost !== null ? { costTotal: cost.total } : {}), ...(cost?.lacks !== undefined ? { costLacks: cost.lacks } : {}) };
    }
    const seen = new Set(links.map((f) => `${f.jobKey}:${f.esiJobId}`));
    const records = recordFacts(next, now).filter((f) => f.kind !== 'job_linked' || !seen.has(`${f.jobKey}:${f.esiJobId}`));
    // The started or delivered keys of n, on the stored facts plus the head Track's records (a link the runner has not
    // stored yet counts); a malformed record throws in recordFacts and refuses the plan.
    const keysN = new Set([...trackedJobs(track).map((j) => j.id), ...Object.keys(head.basis.carried)]);
    const started = linkedOrDelivered([...facts, ...recordFacts(track, now)], keysN);
    // Known and accepted: a carried key rowLinkFacts adds for a running row no job of n matched is new here and is always linked at
    // save, so a change made while such a row exists always gets the Undo question.
    const newKeys = [...new Set([...trackedJobs(next).map((j) => j.id), ...Object.keys(basis.carried)])].filter((k) => !keysN.has(k)).sort();
    return { ok: true, draft: { id, rev, summary, links, records, ignoredFacts, factCount: facts.length, started, newKeys,
      ...(keep ? {} : { pass1Jobs: passes.pass1Rows, ...aboutJobs(assign, value) }),
      capJobs: passes.capJobs.map((node) => ({ node, typeId: nodeTypeId(plan, node) })),
      ...(spreadNote === null ? {} : { spreadNote }),
    }, drift: driftOf(track) };
  } catch (e) {
    return failed(e);
  }
}

/**
 * Writes a draft: the row links, the revision and the index entry, then the records as one fact batch. Refused when the head moved on
 * or a fact was added since. The links go first, as the re-baseline writes its facts first, so no revision is saved without
 * them (a failed link write saves nothing); once written they belong to the draft, so the same draft saved again after a failed
 * revision write is still accepted and does not write them twice. The revision goes before the records, so a failed
 * revision write leaves no record of it behind; a failed record batch after it leaves the revision saved, and Track on it emits the
 * records again on the next run.
 */
export async function saveReplan(store: Store, draft: ReplanDraft): Promise<ReplanSaved> {
  try {
    const entry = store.getProjectIndex().find((e) => e.id === draft.id);
    if (entry === undefined) return { ok: false, state: 'failed', message: 'The project is no longer stored.' };
    const links = draft.links ?? [];
    const stored = store.getFacts(draft.id);
    const linksStored = links.length > 0 && stored.length === draft.factCount + links.length
      && links.every((f, i) => stored[draft.factCount + i]!.id === f.id);
    if (entry.headRev !== draft.rev.baseRev || (stored.length !== draft.factCount && !linksStored)) return { ok: false, state: 'failed', message: REPLAN_MOVED };
    if (links.length > 0 && !linksStored) await store.appendFacts(draft.id, [...links]);
    await store.addRevision((now) => ({ ...now, headRev: draft.rev.rev, summary: draft.summary }), draft.rev);
    if (draft.records.length > 0) {
      try { await store.appendFacts(draft.id, [...draft.records]); } catch { /* the next Track run on the new head emits them again */ }
    }
    return { ok: true, rev: store.getRev(draft.id, draft.rev.rev) ?? draft.rev };
  } catch (e) {
    return failed(e);
  }
}

/** How many of `keys` have a live link or a delivered mark in the folded facts, each key once. */
function linkedOrDelivered(facts: readonly Fact[], keys: ReadonlySet<string>): number {
  const { links, marks } = foldLinks(facts, keys);
  let k = 0;
  for (const key of keys) if (links.has(key) || marks.get(key) === 'delivered') k += 1;
  return k;
}

/**
 * An applied change as its Undo needs it: `n` the revision it replaced, the entry `summary` of n, the change draft's
 * `newKeys` and its `records` (a record whose write failed still counts).
 */
export interface UndoChange { n: number; summary: ProjectEntry['summary']; newKeys: readonly string[]; records: readonly Fact[] }
/** An Undo's answer: saved, refused, or `ask`, the number of n+1's new keys started or delivered, more than the user confirmed. */
export type UndoResult = ReplanSaved | { ok: false; ask: number };

/**
 * The Undo of an applied change: revision n+2 as a copy of n (baseRev n+1, createdAt `now`, the pins rebased to it,
 * the inputs hash recomputed), written only while the head is n+1 and only when no more of n+1's new keys are linked or delivered than
 * `confirmed`. The head and the facts are read again after the hash, the only await before the write, so a link or a revision written
 * meanwhile is seen. No engine call and no fact write: the links n+1 appended stay, and n+2's Track matches them as any revision does.
 */
export async function undoReplan(
  store: Store, project: Pick<ProjectEntry, 'id'>, change: UndoChange, confirmed: number, now: number, digest?: Digest,
): Promise<UndoResult> {
  try {
    const id = project.id;
    const entry = store.getProjectIndex().find((e) => e.id === id);
    if (entry === undefined) return { ok: false, state: 'failed', message: 'The project is no longer stored.' };
    if (entry.headRev !== change.n + 1) return { ok: false, state: 'failed', message: REPLAN_MOVED };
    const n = store.getRev(id, change.n);
    if (n === null) return { ok: false, state: 'failed', message: REPLAN_UNREADABLE };
    const input = rebasedInput(n.input, n.createdAt, now);
    const basis = structuredClone(n.basis);
    const rev: Revision = {
      id, rev: change.n + 2, baseRev: change.n + 1, createdAt: now, basis, sdeBuild: n.sdeBuild, engineVersion: n.engineVersion,
      inputsHash: await inputsHash(input, basis, digest), input,
    };
    if (n.takenFacts !== undefined) rev.takenFacts = structuredClone(n.takenFacts);
    if (n.assume !== undefined) rev.assume = structuredClone(n.assume);
    if (n.jobFloors !== undefined) rev.jobFloors = structuredClone(n.jobFloors);

    // No await from the re-read to the write.
    const head = store.getProjectIndex().find((e) => e.id === id);
    if (head === undefined) return { ok: false, state: 'failed', message: 'The project is no longer stored.' };
    if (head.headRev !== change.n + 1) return { ok: false, state: 'failed', message: REPLAN_MOVED };
    const stored = store.getFacts(id);
    const ids = new Set(stored.map((f) => f.id));
    const missing = change.records.filter((f) => !ids.has(f.id));
    const k = linkedOrDelivered([...stored, ...missing], new Set(change.newKeys));
    if (k > confirmed) return { ok: false, ask: k };
    await store.addRevision((at) => ({ ...at, headRev: rev.rev, summary: { ...change.summary, asOf: new Date(now).toISOString() } }), rev);
    return { ok: true, rev: store.getRev(id, rev.rev) ?? rev };
  } catch (e) {
    return failed(e);
  }
}

function failed(e: unknown): { ok: false; state: 'failed'; message: string } {
  if (e instanceof StoreError && e.code === 'store_full') return { ok: false, state: 'failed', message: STORE_FULL_TEXT };
  if (e instanceof StoreError && e.code === 'too_large') return { ok: false, state: 'failed', message: REPLAN_TOO_LARGE };
  if (e instanceof TrackRefusal || e instanceof BlueprintsUnread) return { ok: false, state: 'failed', message: e.message };
  // The engine client's own too_large (an answer past its size cap) is never shown as its raw text. A capped pass's one is
  // already the cap refusal (laterPasses), so what reaches here is pass 1, a request past the params cap or a bare plan.
  if (engineTooLarge(e)) { logRefusal(e); return { ok: false, state: 'failed', message: REPLAN_ENGINE_TOO_LARGE }; }
  return { ok: false, state: 'failed', message: savedText(e, 'The plan could not be recomputed.') };
}

const running = new WeakMap<Store, Map<string, Promise<ReplanResult>>>();

/** Whether a re-plan of the project is running: a second `replan` call would get that re-plan's result, not its own. */
export function replanRunning(store: Store, project: Pick<ProjectEntry, 'id'>): boolean {
  return running.get(store)?.has(project.id) === true;
}

/**
 * Plan and save in one step, once at a time per Store and project. With `prices` the saved card keeps the revision's cost (see
 * planReplan); without, it has none.
 */
export function replan(
  store: Store, client: ReplanClient, project: Pick<ProjectEntry, 'id'>, live: Avail<TrackLive>, ctx: TrackCtx = {},
  opts: ReplanOpts = {}, digest?: Digest, prices?: RepricePrices,
): Promise<ReplanResult> {
  let m = running.get(store);
  if (m === undefined) { m = new Map(); running.set(store, m); }
  const busy = m.get(project.id);
  if (busy !== undefined) return busy;
  const p = (async (): Promise<ReplanResult> => {
    const planned = await planReplan(store, client, project, live, ctx, opts, digest, prices);
    if (!planned.ok) return planned;
    const saved = await saveReplan(store, planned.draft);
    return saved.ok ? { ok: true, rev: saved.rev, ignoredFacts: planned.draft.ignoredFacts, ...(planned.draft.spreadNote === undefined ? {} : { note: planned.draft.spreadNote }) } : saved;
  })().finally(() => m.delete(project.id));
  m.set(project.id, p);
  return p;
}

/**
 * The nodes a Buy instead on a blocked step decides to buy: the products built from the blueprint the blocked job would make. For a
 * copy that feeds an invention, the products built from the invented blueprint; else the products built from the copy itself. A
 * blocked manufacturing or reaction job names its own node. Node keys are `typeId:activity`, as `input.decisions` keys them.
 */
export function buyInsteadNodes(planJobs: unknown, jobId: string): string[] {
  const jobs = list(planJobs).map(rec);
  const job = jobs.find((j) => j.id === jobId);
  if (job === undefined || typeof job.typeId !== 'number' || typeof job.activity !== 'number') return [];
  if (job.activity === 1 || job.activity === 11) return [`${job.typeId}:${job.activity}`];
  const made = new Set<number>([job.typeId]);
  const invented = new Set<number>();
  for (const j of jobs) {
    if (j.activity === 8 && typeof j.blueprintTypeId === 'number' && made.has(j.blueprintTypeId) && typeof j.typeId === 'number') invented.add(j.typeId);
  }
  const bps = invented.size > 0 ? invented : made;
  const out = new Set<string>();
  for (const j of jobs) {
    if ((j.activity === 1 || j.activity === 11) && typeof j.blueprintTypeId === 'number' && bps.has(j.blueprintTypeId)) out.add(`${j.typeId}:${j.activity}`);
  }
  return [...out].sort();
}
