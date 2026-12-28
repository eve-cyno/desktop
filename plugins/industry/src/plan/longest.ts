// The longest job per project (engine 2.6.0 SplitPolicy.maxRuns), planned in up to three engine passes.
//   Pass 1  the plan with `split: ALWAYS_SPLIT` and no `splits`: it shows how long one run of each manufacturing or reaction node takes.
//   Pass 2  the same input with `splits`: per node, maxRuns = floor(cap / seconds per run), so no job runs longer than the cap.
//   Pass 3  at most once: only a node that still has a job over the cap gets a lower maxRuns (the engine's own time rounding can push a
//           job over by a few seconds); it never raises one.
// Everything here is integer arithmetic (bigint where cap x runs could pass 2^53); seconds per run is never floored. At a cap of 30 days or
// more no rule applies: the engine's own 30-day rule lets a job pass the cap by one run on purpose (oneRunMoreThanFits), so no split is sent.
import { ALWAYS_SPLIT } from './split.js';
import { TRACK_BOUNDS } from '../track/input.js';

/** The engine's own 30-day job cap, seconds. */
export const THIRTY_DAYS_S = 2_592_000;
/** The engine's job count limit per node (plan_input.go maxJobsPerNode). */
export const MAX_JOBS_PER_NODE = 100_000;
/**
 * The most jobs one plan may have: a saved plan holds at most the Track's job bound (track.go, TRACK_BOUNDS.jobs), and an
 * answer far past it also passes the client's answer size cap (about 630 bytes a job). This binds well before the engine's per-node limit.
 */
export const MAX_PLAN_JOBS = TRACK_BOUNDS.jobs;

/** One engine job as the cap rules read it. */
export interface JobRow {
  id: string; typeId: number; activity: number; runs: number; seconds: number;
  /** The job runs on a blueprint copy (invented or owned): its runs never join another job's when the node is cut. */
  copy?: true;
}
/** One `splits` entry as the plugin sends it. */
export interface SplitEntry { thirtyDays: true; maxProductionLimit: true; maxRuns: number }
export type Splits = Record<string, SplitEntry>;

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** A node's key is `typeId:activity`; a job id is `typeId:activity:ord`. */
export const nodeOfJob = (id: string): string => id.split(':').slice(0, 2).join(':');
const cappable = (activity: number): boolean => activity === 1 || activity === 11;

/** The blueprints a plan runs copies of: those it invents, and those `params` (the Plan call's) lists as owned copies with no original beside them. */
function copied(result: unknown, params: unknown): Set<unknown> {
  const out = new Set<unknown>();
  const originals = new Set<unknown>();
  const snapshots = isRec(params) && isRec(params.snapshots) ? params.snapshots : {};
  for (const b of list(snapshots.blueprints)) if (isRec(b)) (b.isCopy === true ? out : originals).add(b.type);
  for (const j of list(isRec(result) ? result.jobs : undefined)) if (isRec(j) && j.activity === 8) out.add(j.typeId);
  for (const t of originals) out.delete(t);
  return out;
}

/** The jobs of a plan result that carry runs and seconds, read defensively. `params` is the Plan call that gave it: only jobsAtCap needs it. */
export function jobRows(result: unknown, params?: unknown): JobRow[] {
  const out: JobRow[] = [];
  const copies = copied(result, params);
  for (const j of list(isRec(result) ? result.jobs : undefined)) {
    if (!isRec(j) || typeof j.id !== 'string') continue;
    const { typeId, activity, runs, seconds } = j;
    if (typeof typeId !== 'number' || typeof activity !== 'number' || typeof runs !== 'number' || typeof seconds !== 'number') continue;
    if (!Number.isFinite(runs) || !Number.isFinite(seconds) || runs < 1) continue;
    out.push({ id: j.id, typeId, activity, runs, seconds, ...(activity === 1 && copies.has(j.blueprintTypeId) ? { copy: true as const } : {}) });
  }
  return out;
}

/** floor(cap x runs / seconds) with no float division; at least 1 (a run longer than the cap still has to run). */
function fit(cap: number, j: JobRow): bigint {
  const seconds = BigInt(Math.ceil(j.seconds));
  if (seconds <= 0n) return BigInt(Number.MAX_SAFE_INTEGER);
  const q = (BigInt(cap) * BigInt(Math.trunc(j.runs))) / seconds;
  return q < 1n ? 1n : q;
}
const asNumber = (b: bigint): number => (b > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(b));

/**
 * Per manufacturing or reaction node with a job over the cap: the largest runs a job may have so every job of the node fits the cap, and the
 * runs of its longest job. A node whose jobs all fit is left out: the engine rounds a job's seconds up, so a short job beside a long one can
 * read as one run less than the long one has, and a re-plan would cut a node that needs no cut.
 */
function perNode(rows: readonly JobRow[], cap: number, only?: (node: string) => boolean): Map<string, { maxRuns: bigint; longestRuns: number }> {
  const nodes = new Map<string, { maxRuns: bigint; longestRuns: number; longestS: number }>();
  for (const j of rows) {
    if (!cappable(j.activity) || j.seconds <= 0) continue;
    const node = nodeOfJob(j.id);
    if (only !== undefined && !only(node)) continue;
    const f = fit(cap, j);
    const cur = nodes.get(node);
    if (cur === undefined) nodes.set(node, { maxRuns: f, longestRuns: j.runs, longestS: j.seconds });
    else {
      if (f < cur.maxRuns) cur.maxRuns = f;
      if (j.seconds > cur.longestS) { cur.longestS = j.seconds; cur.longestRuns = j.runs; }
    }
  }
  for (const [node, v] of nodes) if (v.longestS <= cap) nodes.delete(node);
  return nodes;
}

const entry = (maxRuns: number): SplitEntry => ({ ...ALWAYS_SPLIT, maxRuns });

/**
 * The `splits` for pass 2: a key for each manufacturing or reaction node whose longest job would run over the cap, with the runs a job
 * may have. Empty at a cap of 30 days or more.
 */
export function splitsFor(pass1: unknown, cap: number): Splits {
  if (cap >= THIRTY_DAYS_S) return {};
  const out: Splits = {};
  for (const [node, v] of perNode(jobRows(pass1), cap)) if (v.maxRuns < BigInt(Math.trunc(v.longestRuns))) out[node] = entry(asNumber(v.maxRuns));
  return out;
}

/**
 * The `splits` for pass 3: pass 2's, with a lower maxRuns for each node that still has a job over the cap. Null when none goes down
 * (a single run over the cap cannot be cut) and at a cap of 30 days or more.
 */
export function tighten(pass2: unknown, splits2: Splits, cap: number): Splits | null {
  if (cap >= THIRTY_DAYS_S) return null;
  const rows = jobRows(pass2);
  const over = new Set(rows.filter((j) => cappable(j.activity) && j.seconds > cap).map((j) => nodeOfJob(j.id)));
  if (over.size === 0) return null;
  const out: Splits = structuredClone(splits2);
  let lowered = false;
  for (const [node, v] of perNode(rows, cap, (n) => over.has(n))) {
    const had = splits2[node]?.maxRuns;
    const next = had === undefined ? v.maxRuns : v.maxRuns < BigInt(had) ? v.maxRuns : BigInt(had);
    if (had !== undefined ? next < BigInt(had) : next < BigInt(Math.trunc(v.longestRuns))) { out[node] = entry(asNumber(next)); lowered = true; }
  }
  return lowered ? out : null;
}

/** Every job whose seconds are over the cap, one by one. Nothing at a cap of 30 days or more. */
export function overCap(result: unknown, cap: number): JobRow[] {
  if (cap >= THIRTY_DAYS_S) return [];
  return jobRows(result).filter((j) => j.seconds > cap);
}

const jobLimitNodes = (result: unknown): Set<string> =>
  new Set(list(isRec(result) ? result.warnings : undefined).filter((w) => isRec(w) && w.code === 'job_limit' && typeof w.node === 'string').map((w) => (w as { node: string }).node));
/** The node keys whose `job_limit` warning is new in pass N: the cap, not the plan, pushed them over the engine's job limit. */
export function capJobLimit(pass1: unknown, passN: unknown): string[] {
  const before = jobLimitNodes(pass1);
  return [...jobLimitNodes(passN)].filter((n) => !before.has(n));
}

/**
 * How many jobs the plan would have at a cap, counted from pass 1 alone, the way the engine cuts (plan_jobs.go cutRuns): a node whose longest
 * job runs over the cap is cut again from all its runs together, only the jobs on a blueprint copy each on their own; every other node keeps
 * its jobs. `over` names the nodes that would pass the engine's job limit.
 */
export function jobsAtCap(rows: readonly JobRow[], cap: number): { jobs: number; over: string[] } {
  const per = new Map<string, { jobs: number; runs: bigint; cut: bigint }>();
  const max = cap >= THIRTY_DAYS_S ? new Map<string, { maxRuns: bigint; longestRuns: number }>() : perNode(rows, cap);
  const jobsOf = (runs: bigint, most: bigint): bigint => (runs + most - 1n) / most;
  for (const j of rows) {
    const node = nodeOfJob(j.id);
    const at = per.get(node) ?? { jobs: 0, runs: 0n, cut: 0n };
    per.set(node, at);
    const runs = BigInt(Math.trunc(j.runs));
    at.jobs++;
    if (j.copy === true) at.cut += jobsOf(runs, max.get(node)?.maxRuns ?? runs); else at.runs += runs;
  }
  let jobs = 0;
  const over: string[] = [];
  for (const [node, at] of per) {
    const m = max.get(node);
    const n = m !== undefined && m.maxRuns < BigInt(Math.trunc(m.longestRuns)) ? asNumber(at.cut + jobsOf(at.runs, m.maxRuns)) : at.jobs;
    jobs += n;
    if (n > MAX_JOBS_PER_NODE) over.push(node);
  }
  return { jobs, over };
}

type AssignAnswer = Record<string, unknown> | undefined;
export interface Pass<R> { result: R; params?: unknown }
export interface Passes<I, R> {
  /** The last pass's answer, and the input that made it (with its `splits`). */
  result: R; input: I;
  /** Pass 1's answer. */
  pass1: R;
  /**
   * Set when the cap was refused: pass 1's estimate at the cap (jobsAtCap) passes MAX_PLAN_JOBS, or pass 2 or 3 answered more than MAX_PLAN_JOBS jobs, or the engine answered pass 2 or 3
   * with `too_large` (then `jobs` is null). `result` and `input` are then pass 1's; nothing past pass 1 is used.
   */
  refused?: { jobs: number | null };
}

/**
 * The passes on one input. `plan` makes one engine call. The input's own `splits` are dropped first unless `keepSplits` is true
 * (the caller decides: see `keepsSplits` in src/track/replan.ts). Pass 2 runs when the cap gives splits or `assignFor` gives an assignment; pass 3 at most once, when
 * tighten gives lower runs. `bare` names the decision keys an answer left without a price: a later pass must add none (the unpriced loop settles first).
 */
export async function runPasses<I extends Record<string, unknown>, R extends Pass<unknown>>(
  plan: (input: I) => Promise<R>, input: I, cap: number,
  opts: { assignFor?: (pass1: R) => AssignAnswer | Promise<AssignAnswer>; bare?: (r: R) => string[]; keepSplits?: boolean; settle?: (first: I, pass1: R) => Promise<{ input: I; made: R }> } = {},
): Promise<Passes<I, R>> {
  const first = { ...input } as I;
  if (opts.keepSplits !== true) delete (first as Record<string, unknown>).splits;
  // With an `assignFor` hook, pass 1 never carries an assignment, kept splits or not: a stored one is stale (a pilot may have signed out, the loads change). `assignFor` makes the fresh one.
  if (opts.assignFor !== undefined) delete (first as Record<string, unknown>).assignmentUnit;
  const pass1 = await plan(first);
  const settled = await opts.settle?.(first, pass1);
  return laterPasses(plan, settled?.input ?? first, settled?.made ?? pass1, cap, opts);
}

/** Passes 2 and 3 on an input whose pass 1 is already made (the wizard's unpriced loop settles pass 1 first). `first` carries no `splits` unless
 * the caller kept the stored ones (runPasses keepSplits). */
export async function laterPasses<I extends Record<string, unknown>, R extends Pass<unknown>>(
  plan: (input: I) => Promise<R>, first: I, pass1: R, cap: number,
  opts: { assignFor?: (pass1: R) => AssignAnswer | Promise<AssignAnswer>; bare?: (r: R) => string[] } = {},
): Promise<Passes<I, R>> {
  // A Track re-plan keeps the splits the revision already runs on (keepSplits): a running job's key depends on them. Pass 1 then shows
  // which nodes still run over the cap; those get the lower maxRuns, every other stored split stays.
  const kept = isRec(first.splits) ? (first.splits as Splits) : {};
  const derived = splitsFor(pass1.result, cap);
  const splits: Splits = { ...kept, ...derived };
  const assign = await opts.assignFor?.(pass1);
  const hasAssign = assign !== undefined && Object.keys(assign).length > 0;
  const capped = Object.keys(derived).length > 0;
  if (!capped && !hasAssign) return { result: pass1, input: first, pass1 };
  // The cap would split the plan past what a saved plan holds; refused on pass 1's estimate, so pass 2 is never asked for.
  const refuse = (jobs: number | null): Passes<I, R> => ({ result: pass1, input: first, pass1, refused: { jobs } });
  if (capped) {
    const est = jobsAtCap(jobRows(pass1.result, pass1.params), cap).jobs;
    if (est > MAX_PLAN_JOBS) return refuse(est);
  }
  // An engine answer past the client's size cap on a capped pass is the same refusal (the estimate can miss: it counts pass 1's jobs only).
  const later = async (i: I): Promise<R | null> => {
    try { return await plan(i); } catch (e) { if (capped && tooLarge(e)) return null; throw e; }
  };
  const second = { ...first, ...(Object.keys(splits).length > 0 ? { splits } : {}), ...(hasAssign ? { assignmentUnit: assign } : {}) } as I;
  const pass2 = await later(second);
  if (pass2 === null) return refuse(null);
  checkBare(opts.bare?.(pass2), 2);
  // The estimate counts pass 1's jobs only; a later pass can return more (tighten lowers maxRuns, an invention job can multiply).
  const n2 = capped ? jobRows(pass2.result).length : 0;
  if (n2 > MAX_PLAN_JOBS) return refuse(n2);
  const t = tighten(pass2.result, splits, cap);
  if (t === null) return { result: pass2, input: second, pass1 };
  const third = { ...second, splits: t } as I;
  const pass3 = await later(third);
  if (pass3 === null) return refuse(null);
  checkBare(opts.bare?.(pass3), 3);
  const n3 = capped ? jobRows(pass3.result).length : 0;
  if (n3 > MAX_PLAN_JOBS) return refuse(n3);
  return { result: pass3, input: third, pass1 };
}

/** The engine client's own `too_large` (IndustryError, src/engine.ts), by name and code: a StoreError carries the same code. */
export const tooLarge = (e: unknown): boolean => e instanceof Error && e.name === 'IndustryError' && (e as { code?: unknown }).code === 'too_large';

function checkBare(keys: string[] | undefined, pass: number): void {
  if (keys !== undefined && keys.length > 0) throw new Error(`Pass ${pass} of the plan left the decision ${keys[0]} without a price; only the first pass may.`);
}
