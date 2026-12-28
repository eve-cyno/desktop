// The project card after a Track call: the jobs of each stage under the keys Track shows, the delivered
// ones done, the finish of the live plan (result.ts shownFinish), the cost of the revision's plan when it is complete.
import { planSummary } from '../project/create.js';
import type { ProjectEntry } from '../store/schema.js';
import { projectTotal, storable, totalLacks } from '../project/total.js';
import type { Live } from '../plan/snapshots.js';
import type { TrackedJob } from './replan.js';
import type { CarriedJob } from './carried.js';
import { shownFinish, type ShownMakespan } from './result.js';

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export interface TrackSummaryArgs {
  /** The plan whose jobs carry Track's keys (the fallback's first plan, or the basis plan). */
  keyed: unknown;
  tracked: readonly TrackedJob[];
  /** The plan of the revision, for its cost. */
  revisionPlan: unknown;
  /** The live reads that plan was made on; null with no `revisionPlan`. Who owns a reaction formula is not read here, so a plan that runs a reaction gets no cost. */
  live: Live | null;
  input: Record<string, unknown>;
  /** The project's finish from `now` (result.ts shownFinish): a lower bound stores `finishAtLeast`. */
  makespan: ShownMakespan | null;
  now: number;
  /**
   * the revision's carried keys, which Track leaves out of its plan, and whether each is delivered. A re-plan carries the
   * delivered jobs of the head as WIP, so without them the card would read 0 of 50 where 50 of 100 are done.
   */
  carried?: readonly CarriedCount[];
}

/** A carried key on the card: counted in the totals, done when delivered. */
export interface CarriedCount { jobKey: string; delivered: boolean }

/**
 * The carried jobs the card counts: a job a mark cancelled feeds nothing and is left out; one is delivered when a mark says so or, with
 * no mark, when its linked row reads delivered.
 */
export function carriedCounts(carried: readonly CarriedJob[]): CarriedCount[] {
  return carried.filter((c) => c.mark !== 'cancelled')
    .map((c) => ({ jobKey: c.jobKey, delivered: c.mark === 'delivered' || (c.mark === undefined && c.status === 'delivered') }));
}

export function trackSummary(a: TrackSummaryArgs): ProjectEntry['summary'] {
  const delivered = new Set(a.tracked.filter((j) => j.state === 'delivered').map((j) => j.id));
  const carried = a.carried ?? [];
  for (const c of carried) if (c.delivered) delivered.add(c.jobKey);
  const keyed = rec(a.keyed);
  const planned = new Set(list(keyed.jobs).map((j) => String(rec(j).id)));
  const jobs = [...list(keyed.jobs), ...carried.filter((c) => !planned.has(c.jobKey)).map((c) => ({ id: c.jobKey }))];
  const all = planSummary({ ...keyed, jobs }, a.input);
  const done = planSummary({ ...keyed, jobs: jobs.filter((j) => delivered.has(String(rec(j).id))) }, a.input);
  const doneBy = new Map(done.stages.map((s) => [s.kind, s.total]));
  const stages = all.stages.map((s) => ({ ...s, done: doneBy.get(s.kind) ?? 0 }));
  const nDone = stages.reduce((n, s) => n + s.done, 0);
  const nAll = stages.reduce((n, s) => n + s.total, 0);
  const iso = new Date(a.now).toISOString();
  const cost = storable(projectTotal(a.revisionPlan, a.live, a.input, null));
  const lacks = cost === null ? undefined : totalLacks(a.revisionPlan, a.live, a.input, null);
  return {
    derived: true, asOf: iso,
    ...(nAll > 0 ? { progressPct: Math.floor((100 * nDone) / nAll) } : {}),
    ...(a.makespan !== null ? { finishAt: new Date(a.now + a.makespan.seconds * 1000).toISOString() } : {}),
    ...(a.makespan?.atLeast === true ? { finishAtLeast: true as const } : {}),
    ...(cost !== null ? { costTotal: cost } : {}),
    ...all, stages,
    ...(lacks !== undefined ? { costLacks: lacks } : {}),
  };
}

/** A `finishAt` that moved less than this on the same UTC day is no change; a move over midnight is one, so the card names the Timeline's date. */
export const FINISH_TOLERANCE_MS = 15 * 60_000;
const DAY_MS = 86_400_000;

const sameSummary = (a: ProjectEntry['summary'], b: ProjectEntry['summary']): boolean => {
  const strip = ({ asOf: _asOf, finishAt: _finishAt, ...rest }: ProjectEntry['summary']) => rest;
  if (JSON.stringify(strip(a)) !== JSON.stringify(strip(b))) return false;
  if (a.finishAt === undefined || b.finishAt === undefined) return a.finishAt === b.finishAt;
  const [x, y] = [Date.parse(a.finishAt), Date.parse(b.finishAt)];
  return Math.abs(x - y) < FINISH_TOLERANCE_MS && Math.floor(x / DAY_MS) === Math.floor(y / DAY_MS);
};

/**
 * The summary of a Track run: the stage counts, `progressPct` and `finishAt` of the run, the cost the revision was planned
 * with kept as it is, with what it misses. `live` is the project's live plan, whose finish the card names; null falls back to Track's schedule. Returns `null` when nothing but `asOf` changed, so a quiet 300 s tick writes nothing.
 */
export function refreshedSummary(
  prev: ProjectEntry['summary'], result: unknown, tracked: readonly TrackedJob[], input: Record<string, unknown>, now: number,
  carried: readonly CarriedCount[] = [], live: { plan: unknown; at: number } | null = null,
): ProjectEntry['summary'] | null {
  if (!Array.isArray(rec(rec(result).plan).nodes)) return null;   // no plan in the answer: nothing to count, the card stays as it was
  const next = trackSummary({ keyed: rec(result).plan, tracked, revisionPlan: null, live: null, input, makespan: shownFinish(result, live, now), now, carried });
  if (prev.costTotal !== undefined) next.costTotal = prev.costTotal;
  if (prev.costSoFar !== undefined) next.costSoFar = prev.costSoFar;
  if (prev.costLacks !== undefined) next.costLacks = prev.costLacks;
  return sameSummary(prev, next) ? null : next;
}
