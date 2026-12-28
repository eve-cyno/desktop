// The live plan of a tracked project, which the Timeline draws and the card dates.
//
// Engine 2.3.0's TrackResult.plan is the basis plan (eve-cyno-data industry/track.go, track_basis.go), not the plan of the work left:
// it plans every job again from the run and counts a running job both as work and through busyUntil. The live plan is the Plan call a
// re-plan with no change would make (replan.ts planLive): the head's input with its pins rebased to now and its default decisions dropped
// (liveInput), on the engine's replanBase, with `frozen: {}`. Assist starts from the input this plan ends with (propose.ts), so the
// Timeline's bars are Assist's schedule and a re-plan's. Its makespan is the one finish
// the Timeline, the project card and Assist print (result.ts shownFinish). Its jobs' start and end and its makespan are slot-aware and in
// seconds after `at`.
//
// It is its own call, not shared with the proposals: the Timeline needs it while Assist is off, and Assist answers no jobs. One answer is
// cached per Store and project under the proposals' key with no characters (head revision, facts mark, stock time, free-slot fingerprint,
// skills, other projects' reservations); time passing alone does not move it, so it is read relative to `at`. An error is not cached.
import { savedText } from '../plan/job-guard.js';
import type { ProjectEntry } from '../store/schema.js';
import type { Store } from '../store/store.js';
import { TrackRefusal } from './input.js';
import type { TrackCtx, TrackLive } from './input.js';
import { proposalsKey } from './propose.js';
import { planLive, replanBase } from './replan.js';
import type { ReplanClient } from './replan.js';

export type LivePlanClient = Pick<ReplanClient, 'track' | 'plan'>;

export interface LivePlan {
  /** The Plan answer: `jobs` (id, start, end) and `makespan`, seconds after `at`. */
  readonly plan: Record<string, unknown>;
  /** The live `now` the plan was computed at (ms). */
  readonly at: number;
  readonly headRev: number;
  /** The cache key; a change means the plan was computed again. */
  readonly key: string;
}
export type LivePlanResult = LivePlan | { error: string };

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});

async function compute(store: Store, client: LivePlanClient, id: string, live: TrackLive, ctx: TrackCtx, key: string): Promise<LivePlanResult> {
  try {
    const b = await replanBase(store, client, { id }, { ok: true, value: live }, ctx);
    if (!b.ok) return { error: b.message };
    const plan = rec(await planLive(client, b.base, live));
    return { plan, at: live.now, headRev: b.base.head.rev, key };
  } catch (e) {
    if (e instanceof TrackRefusal) return { error: e.message };
    return { error: savedText(e, 'The live plan could not be computed.') };
  }
}

interface Cached { key: string; result: Promise<LivePlanResult> }
const cache = new WeakMap<Store, Map<string, Cached>>();

/** The project's live plan on these live sources; cached as the header says, an error is not cached. */
export function livePlan(store: Store, client: LivePlanClient, project: Pick<ProjectEntry, 'id'>, live: TrackLive, ctx: TrackCtx): Promise<LivePlanResult> {
  let m = cache.get(store);
  if (m === undefined) { m = new Map(); cache.set(store, m); }
  const key = proposalsKey(store, project, live, [], ctx);
  const hit = m.get(project.id);
  if (hit !== undefined && hit.key === key) return hit.result;
  const result = compute(store, client, project.id, live, ctx, key);
  const mine: Cached = { key, result };
  m.set(project.id, mine);
  void result.then((r) => {
    if ('error' in r && m.get(project.id) === mine) m.delete(project.id);
  });
  return result;
}

/** Forgets the project's cached live plan, so the next read computes it again. */
export function dropLivePlan(store: Store, project: Pick<ProjectEntry, 'id'>): void {
  cache.get(store)?.delete(project.id);
}
