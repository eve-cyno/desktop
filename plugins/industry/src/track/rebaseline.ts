// The re-baseline of an early revision. A head revision with `basis: null` was
// written before the engine returned frozen decisions; on its first open it becomes the next revision with a basis:
//   1. one Track call on the old revision: the engine's basis_missing fallback keys the jobs, matches the ESI rows and says what to record;
//   2. the plan the fallback keyed its jobs on (same input, same snapshots, no WIP), which gives the card its keys;
//   3. the revision plan on that Track's replanBase (its stock, stock places and WIP) with `frozen: {}`: its frozen
//      decisions, claims and carried WIP are the new basis, and replanBase.facts its takenFacts.
// The records, with a link for each replanBase row no fact links yet, are written first, as one fact batch, then the revision (rev
// n+1, baseRev n) and the index entry with the new card. The
// new revision stores its own time; the floor of the engine's match rule 4 (track_match.go) is the project's
// createdAt (TrackCtx.projectCreatedAt), so a job started after revision 1 that the fallback could not link yet still links or asks later;
// a job key only the new plan has gets the new revision's time as its own floor (revision.jobFloors). A
// retry after a failed revision write finds the links in the facts, so nothing is recorded twice. A head with a basis is left alone,
// with no engine call and no write; two opens at once share one run. With no live Assets nothing is read or written.
import { logRefusal, savedText } from '../plan/job-guard.js';
import type { Avail, UnavailableState } from '../assets/types.js';
import { inputsHash } from '../plan/canonical.js';
import type { Digest } from '../plan/canonical.js';
import { basisOf, PLAN_INCOMPLETE } from '../plan/basis.js';
import type { PlanClient } from '../plan/run.js';
import type { LabelClient } from '../plan/labels.js';
import { BlueprintsUnread } from '../plan/flip-levels.js';
import type { ProjectEntry, Revision } from '../store/schema.js';
import type { Store } from '../store/store.js';
import { StoreError } from '../store/store.js';
import { STORE_FULL_TEXT } from '../store/budget.js';
import { recordFacts } from './facts.js';
import { heldBlueprints } from './held.js';
import { buildTrackInput, liveFor, nextJobFloors, projectFloor, TrackRefusal } from './input.js';
import type { TrackCtx, TrackLive } from './input.js';
import { explicitDecisions } from '../project/create.js';
import type { PlanInput } from '../plan/input.js';
import { dropPlaced, engineBase, engineTooLarge, keepPlaced, keptDecisions, planBare, planNote, planOnBasePasses, REPLAN_ENGINE_TOO_LARGE, REPLAN_PLAN_JOBS, rowLinkFacts, spreadPilots, trackAssign, trackedJobs } from './replan.js';
import { shownFinish } from './result.js';
import { trackSummary } from './summary.js';

export interface RebaselineClient extends PlanClient, LabelClient { track(params: unknown): Promise<unknown> }
export type RebaselineResult =
  | { ok: true; rev: Revision; rebased: boolean; notice?: string }
  | { ok: false; state: UnavailableState; message: string };

export const REBASELINE_NOTICE =
  'This plan was recomputed on today\'s stock and the jobs linked to it: it was made by an older version that kept no record of its '
  + 'decisions. A job you started that is not linked yet may show its materials as needed again until you link it.';

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});

const running = new WeakMap<Store, Map<string, Promise<RebaselineResult>>>();

/** The re-baseline of one project, once at a time per Store and project. */
export function rebaseline(
  store: Store, client: RebaselineClient, project: Pick<ProjectEntry, 'id'>, live: Avail<TrackLive>, ctx: TrackCtx = {}, digest?: Digest,
): Promise<RebaselineResult> {
  let m = running.get(store);
  if (m === undefined) { m = new Map(); running.set(store, m); }
  const busy = m.get(project.id);
  if (busy !== undefined) return busy;
  const p = run(store, client, project.id, live, ctx, digest).finally(() => m.delete(project.id));
  m.set(project.id, p);
  return p;
}

async function run(store: Store, client: RebaselineClient, id: string, live: Avail<TrackLive>, ctx: TrackCtx, digest?: Digest): Promise<RebaselineResult> {
  try {
    const entry = store.getProjectIndex().find((e) => e.id === id);
    if (entry === undefined) return { ok: false, state: 'failed', message: 'The project is no longer stored.' };
    const head = store.getRev(id, entry.headRev);
    if (head === null) return { ok: false, state: 'failed', message: 'The project\'s plan could not be read.' };
    if (head.basis !== null) return { ok: true, rev: head, rebased: false };
    if (!live.ok) return { ok: false, state: live.state, message: live.message };
    const value = liveFor(head, live.value);
    const now = value.now;

    const stored = store.getFacts(id);
    const tctx: TrackCtx = { ...ctx, ...projectFloor(entry) };
    const ti = buildTrackInput(head, stored, value, tctx);
    const track = await client.track(ti);
    const tracked = trackedJobs(track);
    // The plan the fallback keyed its jobs on gives the card its keys; the revision plans on the Track's replanBase.
    const keyed = await planBare(client, head.input, value, ti.snapshots);
    const base = engineBase(track);
    // As the re-plan, the defaults' decisions are dropped and the engine's choices stored and hashed.
    const input = structuredClone(head.input) as Record<string, unknown>;
    const decisions = keptDecisions(input);
    if (Object.keys(decisions).length > 0) input.decisions = decisions; else delete input.decisions;
    const assign = trackAssign(head, value);
    // The plan's own job pins are placed again, as a re-plan places them.
    const spread = spreadPilots(head, value);
    if (spread !== undefined) dropPlaced(input, head.assume?.spread?.own ?? []);
    const held = heldBlueprints(head, stored, value);
    const passes = await planOnBasePasses(client, input as PlanInput, value, ti.snapshots, base, { levels: held.read ? held : null,
      cap: head.assume?.longestJobS, keepSplits: true, assignFor: assign, ...(spread === undefined ? {} : { spread }),
    });
    // A stored cap the plan cannot honour is the re-plan's refusal; no revision is built and nothing is written.
    if (passes.planJobs !== null) return { ok: false, state: 'failed', message: REPLAN_PLAN_JOBS };
    const plan = rec(passes.plan);
    if (passes.input.splits === undefined) delete input.splits; else input.splits = passes.input.splits;
    if (passes.input.blueprints === undefined) delete input.blueprints; else input.blueprints = passes.input.blueprints;
    // No hook (a head with no assignment, or too few pilots left) leaves the stored assignment as it was.
    if (assign !== undefined) { if (passes.input.assignmentUnit === undefined) delete input.assignmentUnit; else input.assignmentUnit = passes.input.assignmentUnit; }
    if (spread !== undefined) keepPlaced(input, passes.input);
    input.decisions = explicitDecisions(plan, decisions);
    const basis = basisOf(plan);
    if (typeof plan.engineVersion !== 'string' || typeof plan.sdeBuild !== 'string') throw new Error(PLAN_INCOMPLETE);

    const rev: Revision = {
      id, rev: head.rev + 1, baseRev: head.rev, createdAt: now, basis, sdeBuild: plan.sdeBuild, engineVersion: plan.engineVersion,
      inputsHash: await inputsHash(input, basis, digest), input, takenFacts: [...base.facts],
    } as Revision;
    // the keys the fallback's plan had keep the old floor; a job only the new plan has matches rows started from now on.
    const floors = nextJobFloors(head, rec(keyed).jobs, plan.jobs, tctx.projectCreatedAt ?? head.createdAt, now);
    if (floors !== undefined) rev.jobFloors = floors;
    if (head.assume !== undefined) rev.assume = structuredClone(head.assume);
    // The card is the fallback's Track on the old revision (its keyed jobs and their states) with the finish of the new plan, not a
    // Track of the new revision: it differs from revision n+1 (a job the new plan drops or adds, the carried jobs) until the runner's first refresh,
    // which writes the card from revision n+1's own Track (runner.ts writeSummary).
    const summary = trackSummary({
      keyed, tracked, revisionPlan: plan, live: value, input, makespan: shownFinish(track, { plan, at: now }, now), now,
    });

    const note = await planNote(client, passes);
    const records = recordFacts(track, now);
    const facts = [...records, ...rowLinkFacts(base.rows, [...stored, ...records], now)];
    if (facts.length > 0) await store.appendFacts(id, facts);
    await store.addRevision((at) => ({ ...at, headRev: rev.rev, summary }), rev);
    return { ok: true, rev: store.getRev(id, rev.rev) ?? rev, rebased: true, notice: note === null ? REBASELINE_NOTICE : `${REBASELINE_NOTICE} ${note}.` };
  } catch (e) {
    if (e instanceof StoreError && e.code === 'store_full') return { ok: false, state: 'failed', message: STORE_FULL_TEXT };
    if (e instanceof TrackRefusal || e instanceof BlueprintsUnread) return { ok: false, state: 'failed', message: e.message };
    // The engine's too_large is named as the re-plan's failed() names it, never with the client's raw text.
    if (engineTooLarge(e)) { logRefusal(e); return { ok: false, state: 'failed', message: REPLAN_ENGINE_TOO_LARGE }; }
    return { ok: false, state: 'failed', message: savedText(e, 'The plan could not be recomputed.') };
  }
}
