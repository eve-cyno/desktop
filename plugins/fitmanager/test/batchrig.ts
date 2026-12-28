// Shared builders for the batch suites: a scripted engine whose jobs hand out the results a test wrote (page and cursor rules of the host: a page leaves only when the next
// call names its cursor), result builders, and a runner over a store. Test code only.
import type { EngineFit, FitJobResult, FitJobState, FitJobStatus, FitSolveResult, FitSolveWarning } from '../src/engine/types.js';
import { createFakeEngine } from '../src/engine/fake.js';
import { createRunner, type Runner, type RunnerDeps } from '../src/logic/batchrun.js';
import type { LibraryStore } from '../src/store/types.js';

export const NOW = new Date('2026-11-09T10:00:00.000Z');
export const FIT = (hullTypeId = 24698): EngineFit => ({ hullTypeId, modules: [{ group: 'high', index: 0, typeId: 3001, state: 'online' }], drones: [], cargo: [], implants: [] }) as unknown as EngineFit;
const nums = (dps: number, ehp: number) => ({ dps, ehp, capStable: true, valid: true });

/** A solve result as a job returns it (no `engine`, no `closest`). */
export function solved(status: FitJobResult['solve']['status'], o: { dps?: number; ehp?: number; changes?: number; warnings?: FitSolveWarning[]; fit?: EngineFit } = {}): FitJobResult['solve'] {
  const changes = Array.from({ length: o.changes ?? 0 }, (_v, i) => ({ group: 'low' as const, index: i, from: 11, to: 12, downgrade: false }));
  return {
    status, ...(status === 'no_candidate' ? {} : { fit: o.fit ?? FIT(), result: nums(o.dps ?? 480, o.ehp ?? 66000) }), changes,
    baseline: { designed: nums(512, 68400), flown: nums(500, 65000), used: 'flown' }, warnings: o.warnings ?? [], capped: false, evaluations: 3, skillsIgnored: 0,
    policy: { gates: [], baseline: 'flown', allowT2toT1: true, allowRigChanges: false, from: 'request' },
  } as FitJobResult['solve'];
}
export const result = (ref: string, hullTypeId: number, solve: FitJobResult['solve']): FitJobResult => ({ ref, hullTypeId, solve });

interface Job { id: string; total: number; results: FitJobResult[]; acked: number; issued: number | null; state: FitJobState; done: number; endedAt?: number; unreadOverride?: number }
export interface Scripted {
  engine: RunnerDeps['engine'];
  /** What jobStart was called with, in order. */
  starts: Array<Parameters<RunnerDeps['engine']['jobStart']>[0]>;
  /** Every jobPage call: the cursor named, and the `runs` read keys held at that moment (so a test can see the keys were written before the acknowledgement). */
  pages: Array<{ jobId: string; cursor: string | undefined; limit: number; readKeys: number }>;
  cancels: string[];
  /** Makes the next job start with these results ready at once, the given state, and `done` pairs counted done (default all results). */
  next(results: FitJobResult[], state?: FitJobState, done?: number): void;
  /** Changes the job (state, unread tombstone). */
  set(jobId: string, patch: { state?: FitJobState; unread?: number; endedAt?: number; done?: number }): void;
  /** The host forgets every job (the app restarted): the next call for any job id is not_found. */
  forgetAll(): void;
  /** Fails the next jobStatus call with this code. */
  failStatus(code: string): void;
}

const err = (code: string, message: string): Error & { code: string } => Object.assign(new Error(message), { code });

/** The runs table is read through `readKeys` to record what was durable when each page call came. */
export function scripted(readKeys: (jobId: string) => Promise<number>): Scripted {
  const fake = createFakeEngine();
  const jobs = new Map<string, Job>();
  const queue: Array<{ results: FitJobResult[]; state: FitJobState; done: number }> = [];
  let seq = 0; let forgot = false; let statusFail: string | null = null;
  const s: Scripted = {
    starts: [], pages: [], cancels: [],
    next(results, state = 'done', done = results.length) { queue.push({ results, state, done }); },
    set(jobId, patch) { const j = jobs.get(jobId)!; if (patch.state !== undefined) j.state = patch.state; if (patch.done !== undefined) j.done = patch.done; if (patch.unread !== undefined) j.unreadOverride = patch.unread; if (patch.endedAt !== undefined) j.endedAt = patch.endedAt; },
    forgetAll() { forgot = true; },
    failStatus(code) { statusFail = code; },
    engine: {
      hash: (f) => fake.hash(f), itemInfo: (ids) => fake.itemInfo(ids),
      async jobStart(spec) {
        s.starts.push(spec);
        const q = queue.shift() ?? { results: [], state: 'done' as FitJobState, done: 0 };
        const id = `job-${++seq}`;
        jobs.set(id, { id, total: spec.fits.length * spec.hulls.length, results: q.results, acked: 0, issued: null, state: q.state, done: q.done, ...(q.state === 'done' || q.state === 'cancelled' ? { endedAt: NOW.getTime() } : {}) });
        return { jobId: id, pairs: spec.fits.length * spec.hulls.length, estimateMs: 1000 };
      },
      async jobStatus(jobId) {
        if (statusFail !== null) { const c = statusFail; statusFail = null; throw err(c, 'status failed'); }
        const j = jobs.get(jobId);
        if (j === undefined || forgot) throw err('not_found', 'unknown job');
        const counts = { ok: 0, ok_with_downgrades: 0, no_candidate: 0, uncertain: 0 };
        for (const r of j.results.slice(0, j.done)) counts[r.solve.status]++;
        return {
          jobId, state: j.state, total: j.total, done: j.done, counts, unread: j.unreadOverride ?? Math.max(0, j.done - j.acked), estimateMs: 1000,
          ...(j.endedAt !== undefined ? { endedAt: j.endedAt, expiresAt: j.endedAt + 1_800_000 } : {}), engine: { version: 'x', sdeVersion: 'x', hashVersion: 0 },
        } as FitJobStatus;
      },
      async jobPage(jobId, limit, cursor) {
        s.pages.push({ jobId, cursor, limit, readKeys: await readKeys(jobId) });
        const j = jobs.get(jobId);
        if (j === undefined || forgot || j.state === 'expired' || j.state === 'lost') throw err('not_found', 'the job has expired or was lost');
        if (cursor !== undefined) {
          const n = /^c(\d+)$/.exec(cursor) ? Number(cursor.slice(1)) : -1;
          if (n < 0 || n !== j.issued) throw err('bad_params', 'cursor is not the one this job issued last');
          j.acked = n;
        }
        const results = j.results.slice(j.acked, Math.min(j.done, j.acked + limit));   // only what the job has finished
        j.issued = j.acked + results.length;
        return { results, cursor: `c${j.issued}` };
      },
      async jobCancel(jobId) {
        s.cancels.push(jobId);
        const j = jobs.get(jobId);
        if (j === undefined) throw err('not_found', 'unknown job');
        if (j.state === 'queued' || j.state === 'running') { j.state = 'cancelled'; j.endedAt = NOW.getTime(); }
        return s.engine.jobStatus(jobId);
      },
    },
  };
  return s;
}

let ids = 0;
export const counterId = (): string => `id-${++ids}`;

/** A runner over `store` and a scripted engine; `readKeys` reads the run row of the job (id = the first job id) from the store. */
export function runnerOver(store: LibraryStore, o: { now?: () => Date } = {}): { runner: Runner; engine: Scripted } {
  const engine = scripted(async (jobId) => {
    const rows = await store.runs.list();
    const run = rows.find((r) => r.jobId === jobId);
    return run?.read.length ?? 0;
  });
  const runner = createRunner({ engine: engine.engine, store, now: o.now ?? (() => NOW), newId: counterId });
  return { runner, engine };
}

export type { FitSolveResult };
