// The job limit of every plan. A saved plan holds at most MAX_PLAN_JOBS jobs (the Track's own bound), and an answer of about
// 11,000 jobs passes the client's answer size cap. So a plan is counted before it is made: a probe plans the same input with the engine's
// splitting off (about one job per item, a small answer), and the jobs are then cut on paper by the same two rules the engine cuts by.
//   - A count well over the limit (REFUSE_ABOVE) is refused on the probe, so the large answer is never built.
//   - Anything below is planned as always and refused on its exact count, so an estimate never refuses a plan that fits.
import { MAX_PLAN_JOBS, THIRTY_DAYS_S, jobRows, nodeOfJob, tooLarge } from './longest.js';
import { logDetail } from '../log.js';
import type { PlanClient } from './run.js';

export type GuardClient = PlanClient & { recipe?: (p: { typeId: number }) => Promise<unknown> };

/** An estimate up to this many jobs is checked on the real plan: its answer (about 4 MiB) is well inside the client's 8 MiB. */
const REFUSE_ABOVE = 6_000;
/** Up to this many ordered units no probe is made: the largest build (a Keepstar class hull) takes under 400 jobs a unit. */
const FEW_UNITS = 10;
/** The first probe of a larger order plans about this many units; it then grows, so the probe's own answer stays small too. */
const PROBE_UNITS = 250;
/** A probe of this many jobs is to scale within a few percent: a count far over the limit is refused on it, with no larger probe. */
const TO_SCALE = 1_500;

const ADVICE = 'Mark items Buy, lower the quantity or split it into several projects.';
const ADVICE_NO_BUY = 'Lower the quantity or split it into several projects.';
/** The same two for a project that is saved: its quantities stay as they are. */
const SAVED_ADVICE = 'Mark items Buy or split it into several projects.';
const SAVED_ADVICE_NO_BUY = 'Split it into several projects.';
const LIMIT = MAX_PLAN_JOBS.toLocaleString('en-US');
export const PLAN_TOO_LARGE = `The plan is too large to work out. ${ADVICE}`;
export const planTooManyText = (jobs: number, about = false): string =>
  `The plan needs ${about ? 'about ' : ''}${jobs.toLocaleString('en-US')} jobs; Industry plans at most ${LIMIT}. ${ADVICE}`;

/** The same refusal where the count is known only to be past the limit. */
export const PLAN_TOO_MANY = `The plan needs more than ${LIMIT} jobs; Industry plans at most ${LIMIT}. ${ADVICE}`;

/**
 * A plan refused for its size. The message is the text for the player. `jobs` is null when there is no count to show; `overLimit` tells a plan
 * with too many jobs (counted or not) from an engine answer past the size cap.
 */
export class PlanSizeError extends Error {
  constructor(message: string, readonly jobs: number | null, readonly overLimit: boolean = jobs !== null) {
    super(message);
    this.name = 'PlanSizeError';
  }
}
/** The same refusal for an order whose invention alone passes the limit: no Buy brings it back under, so the text does not say to buy. */
export const withoutBuy = (e: PlanSizeError): PlanSizeError => new PlanSizeError(e.message.replace(ADVICE, ADVICE_NO_BUY), e.jobs, e.overLimit);
const codeOf = (e: unknown): string | null => {
  if (!(e instanceof Error) || e.name !== 'IndustryError') return null;
  const { code } = e as { code?: unknown };
  return typeof code === 'string' ? code : '';
};
/** Writes what the engine or its client said to the console: the player gets another text for it. */
export const logRefusal = (e: unknown): void => { if (codeOf(e) !== null) logDetail('the calculation failed', codeOf(e) ?? '', e instanceof Error ? e.message : ''); };
/** The engine client's raw `too_large` in plain words; every other error as it is. */
export function plainSize(e: unknown): unknown {
  if (!tooLarge(e)) return e;
  logRefusal(e);
  return new PlanSizeError(PLAN_TOO_LARGE, null);
}
/** Failures of the engine client itself, not a refusal of the question: asking the real plan next would only fail (or wait) again. */
const CLIENT_FAILURES: ReadonlySet<string> = new Set(['timeout', 'unavailable', 'cancelled', 'worker_failed']);
/** Whether the engine itself refused the question; false for a failure of its client, which answers nothing about the plan. */
export const engineRefused = (e: unknown): boolean => { const c = codeOf(e); return c !== null && !CLIENT_FAILURES.has(c); };
/** What a refusal or a failure of the calculation itself says; its own message names fields and ids, so it is never shown. */
const CALC_FAILED: Readonly<Record<string, string>> = {
  unknown_type: 'An item of this project is not in the game data of this version of Industry. Take it out, or update Industry and try again.',
  cycle: 'Two items of this plan need each other, so it cannot be worked out. Mark one of them Buy and try again.',
  internal: 'The calculation stopped. Try again.',
  worker_failed: 'The calculation stopped. Try again.',
  unavailable: 'Industry cannot calculate now. Restart EVE-Cyno and try again.',
};
const CALC_REFUSED = 'Industry could not work this out with these quantities and settings. Change them and try again.';
/** The same for a project that is saved, where Track and a new price basis change no quantity and take no item out. */
const SAVED_TOO_LARGE = `The plan is too large to work out. ${SAVED_ADVICE_NO_BUY}`;
const SAVED_FAILED: Readonly<Record<string, string>> = { ...CALC_FAILED, unknown_type: 'An item of this project is not in the game data of this version of Industry. Update Industry and try again.' };
const SAVED_REFUSED = 'Industry could not work this plan out. Refresh the page and try again. If it stays, start a new project for the work that is left.';
const NOT_FINISHED = 'Industry could not finish this. Try again.';
/** A failure's text for the player: never the engine client's raw `industry: ...`. `fallback` stands in for an empty message. */
export const plainText = (e: unknown, fallback = NOT_FINISHED): string => said(e, fallback, PLAN_TOO_LARGE, CALC_FAILED, CALC_REFUSED);
/** `plainText` on a saved project: no advice to change a quantity, which its pages cannot do. */
export function savedText(e: unknown, fallback = NOT_FINISHED): string {
  const t = said(e, fallback, SAVED_TOO_LARGE, SAVED_FAILED, SAVED_REFUSED);
  return e instanceof PlanSizeError ? t.replace(ADVICE, SAVED_ADVICE).replace(ADVICE_NO_BUY, SAVED_ADVICE_NO_BUY) : t;
}
function said(e: unknown, fallback: string, large: string, failed: Readonly<Record<string, string>>, refused: string): string {
  const code = codeOf(e);
  logRefusal(e);
  if (tooLarge(e)) return large;
  if (code === 'timeout') return 'Industry took too long to answer. Try again.';
  if (code === 'cancelled') return 'The calculation was cancelled. Try again.';
  if (code !== null) return failed[code] ?? refused;
  const text = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  const bare = text.replace(/^(?:industry:\s*)+/, '');
  if (bare === '') return fallback;
  return bare === text ? text : bare.charAt(0).toUpperCase() + bare.slice(1);
}
/** The title of a failed plan's message: a size refusal says so, any other failure keeps `other`. */
export const planErrTitle = (e: unknown, other: string): string => (e instanceof PlanSizeError ? 'The plan is too large' : other);

/** Refuses a made plan with more jobs than a plan may have. */
export function checkJobs(result: unknown): void {
  const n = jobRows(result).length;
  if (n > MAX_PLAN_JOBS) throw new PlanSizeError(planTooManyText(n), n);
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const rec = (v: unknown): Rec => (isRec(v) ? v : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * Per client: the production limits read so far, the last input known to fit, the last refusals, and about how many jobs the last probed inputs
 * have with splitting off. Build or buy asks for the all-build plan again at every change, and for the rows right after a refusal: neither
 * probes a second time.
 */
interface Known { limits: Map<number, Promise<Map<number, number>>>; fits: string; refused: Map<string, PlanSizeError>; flat: Map<string, number> }
/** The most refusals and the most counts kept. */
const KEPT = 8;
const keep = <T>(m: Map<string, T>, key: string, v: T): void => {
  m.delete(key); m.set(key, v);
  for (const old of m.keys()) { if (m.size <= KEPT) break; m.delete(old); }
};
const known = new WeakMap<GuardClient, Known>();
const knownOf = (client: GuardClient): Known => {
  let k = known.get(client);
  if (k === undefined) { k = { limits: new Map(), fits: '', refused: new Map(), flat: new Map() }; known.set(client, k); }
  return k;
};

/** The production limit of each activity that makes the item; empty when the engine refuses the recipe (the count is then low, never high). */
function limitsOf(client: GuardClient, k: Known, typeId: number): Promise<Map<number, number>> {
  let p = k.limits.get(typeId);
  if (p === undefined) {
    p = Promise.resolve(client.recipe?.({ typeId })).then((r) => new Map(list(rec(r).activities).filter(isRec)
      .filter((a) => typeof a.activity === 'number' && typeof a.runsPerCopy === 'number').map((a) => [a.activity as number, a.runsPerCopy as number])));
    k.limits.set(typeId, p);
    p.catch(() => k.limits.delete(typeId));
  }
  return p.catch((e: unknown) => { if (engineRefused(e)) return new Map<number, number>(); throw e; });
}

/** Whether the engine cuts any job of this input: a plan with nothing to cut is its own count, and its answer is the small one. */
const cuts = (params: Rec): boolean => {
  const all = rec(params.split);
  return all.thirtyDays === true || all.maxProductionLimit === true || Object.keys(rec(params.splits)).length > 0;
};

/** How many jobs the engine cuts an unsplit plan into: a node's own `splits` entry, else `split`, names the caps (as the engine reads them). */
async function cutJobs(client: GuardClient, k: Known, result: unknown, params: Rec): Promise<{ jobs: number; rows: number; nodes: number }> {
  const splits = rec(params.splits);
  const rows = jobRows(result);
  const cut = rows.filter((j) => (j.activity === 1 || j.activity === 11) && j.runs > 1);
  const limits = new Map(await Promise.all([...new Set(cut.map((j) => j.typeId))].map(async (t) => [t, await limitsOf(client, k, t)] as const)));
  let n = rows.length - cut.length;
  for (const j of cut) {
    const limit = limits.get(j.typeId)?.get(j.activity) ?? 0;
    const by = rec(splits[nodeOfJob(j.id)] ?? params.split);
    const own = by.maxRuns;
    const most = Math.min(
      by.thirtyDays === true && j.seconds > 0 ? Math.floor((THIRTY_DAYS_S * j.runs) / j.seconds) + 1 : Infinity,
      by.maxProductionLimit === true && limit > 0 ? limit : Infinity, typeof own === 'number' && own > 0 ? own : Infinity,
    );
    // A job is at least one, whatever its runs read as.
    n += Math.max(1, Math.ceil(j.runs / most));
  }
  return { jobs: n, rows: rows.length, nodes: new Set(rows.map((j) => nodeOfJob(j.id))).size };
}

const quantityOf = (t: unknown): number => { const q = rec(t).quantity; return typeof q === 'number' && q > 0 ? q : 0; };

/**
 * The count of `params` before it is planned; null when the engine refuses the probe (the real plan then decides). `jobs` is null when some
 * target was rounded up to one unit: the probe is then not to scale, so there is no count to show, only that the limit is passed. `large`: the
 * probe itself passed the answer size cap, so the real plan does too.
 */
async function estimate(client: GuardClient, k: Known, params: Rec, units: number): Promise<{ jobs: number | null; over: boolean; large?: boolean } | null> {
  const { splits: _splits, frozen: _frozen, assistPins, ...rest } = params;
  // A job pin names a job of the split plan, which the probe does not have; item and stage pins stay, they set the job times.
  const pins = list(assistPins).filter((p) => String(rec(p).target).split(':').length < 3);
  const base: Rec = { ...rest, split: { thirtyDays: false, maxProductionLimit: false }, ...(pins.length > 0 ? { assistPins: pins } : {}) };
  let share = Math.min(1, PROBE_UNITS / units);
  for (;;) {
    const targets = share === 1 ? params.targets : list(params.targets).map((t) => ({ ...rec(t), quantity: Math.max(1, Math.ceil(quantityOf(t) * share)) }));
    let jobs: number, rows: number, nodes: number;
    try { ({ jobs, rows, nodes } = await cutJobs(client, k, await client.plan({ ...base, targets }), params)); } catch (e) {
      if (tooLarge(e)) keep(k.flat, flatKey(params), Infinity);
      if (tooLarge(e)) return { jobs: null, over: true, large: true };
      if (engineRefused(e)) return null;
      throw e;
    }
    const clamped = list(params.targets).some((t) => quantityOf(t) > 0 && quantityOf(t) * share < 1);
    const scale = list(targets).reduce<number>((n, t) => n + quantityOf(t), 0) / units;
    // Every item's jobs are rounded up, so the probe may count one job an item too many; what is left scales with the quantity.
    const farOver = !clamped && jobs >= TO_SCALE && (jobs - nodes) / scale > 2 * REFUSE_ABOVE;
    if (!clamped) keep(k.flat, flatKey(params), nodes + (rows - nodes) / scale);
    if (jobs > REFUSE_ABOVE || farOver) return { jobs: clamped ? null : Math.round(jobs / scale), over: true };
    if (share === 1) return { jobs, over: false };
    // The next probe aims at a count that can be told from the limit, and no further: with invention its answer grows with the count.
    const aim = jobs < TO_SCALE ? 1.5 * TO_SCALE : 1.1 * REFUSE_ABOVE;
    share = Math.min(1, share * Math.max(1.1, aim / Math.max(1, jobs)));
  }
}

/** What decides the number of jobs, without the decisions: a decision to buy only takes jobs away, so a plan that fits still fits with it. */
function sizeKey(params: Rec): string {
  const { decisions: _d, now: _n, frozen: _f, assistPins: _p, assignmentUnit: _a, snapshots, ...rest } = params;
  const { prices: _x, adjustedPrices: _y, ...snaps } = rec(snapshots);
  return JSON.stringify([rest, snaps]);
}

/** The same question: everything but the clock, which only frozen jobs are read against. */
function askKey(params: Rec): string {
  const { now, ...rest } = params;
  // Prices are bigints.
  return JSON.stringify([rest, rest.frozen === undefined ? null : now], (_k, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v));
}
/** The same question whatever the splitting. */
const flatKey = ({ split: _p, splits: _s, ...rest }: Rec): string => askKey(rest);

/**
 * The client behind the rows of a plan refused for its size: it plans with splitting off, whose answer stays small at any quantity, except for
 * invention: a Tech II ship takes a job per invented copy whatever the splitting. Where those alone pass the limit (no Buy brings such an
 * order back under it), the rows are planned with invention left out and `onNoInvention` is called: such rows understate what the invented
 * items cost to build.
 */
export function rowsClient(client: GuardClient, onNoInvention?: () => void): PlanClient {
  return {
    async plan(params) {
      const { splits: _s, invention, ...rest } = params as Rec;
      const flat: Rec = { ...rest, split: { thirtyDays: false, maxProductionLimit: false } };
      if (invention === undefined) return client.plan(flat);
      const sent = { ...flat, invention };
      const units = list(params.targets).reduce<number>((n, t) => n + quantityOf(t), 0);
      const k = knownOf(client);
      // The refusal before this counted them already; only a count that was not to scale is probed here.
      const known = k.flat.get(flatKey(params as Rec));
      const over = known !== undefined ? known > REFUSE_ABOVE : units > FEW_UNITS && (await estimate(client, k, sent, units))?.over === true;
      if (over) onNoInvention?.();
      return client.plan(over ? flat : sent);
    },
  };
}

/**
 * `client.plan` for the first pass of a plan: rejects with a PlanSizeError when the plan has more than MAX_PLAN_JOBS jobs, before the
 * large answer is asked for wherever the probe can tell. A client without `recipe` is checked on the exact count alone.
 */
export function withinLimit(client: GuardClient): PlanClient {
  return {
    async plan(params) {
      const units = list(params.targets).reduce<number>((n, t) => n + quantityOf(t), 0);
      const probed = client.recipe !== undefined && units > FEW_UNITS && cuts(params);
      const k = knownOf(client);
      const choices = Object.values(rec(params.decisions)).map((d) => rec(d).choice);
      const key = probed ? sizeKey(params) : '';
      const ask = probed ? askKey(params) : '';
      const was = k.refused.get(ask);
      if (was !== undefined) throw was;
      const refuse = (e: PlanSizeError): PlanSizeError => { if (probed) keep(k.refused, ask, e); return e; };
      if (probed && !(k.fits === key && !choices.includes('build'))) {
        const est = await estimate(client, k, params, units);
        if (est?.over === true) {
          if (est.large === true) throw refuse(new PlanSizeError(PLAN_TOO_LARGE, null));
          throw refuse(new PlanSizeError(est.jobs === null ? PLAN_TOO_MANY : planTooManyText(est.jobs, true), est.jobs, true));
        }
      }
      let result: unknown;
      try {
        try { result = await client.plan(params); } catch (e) { throw plainSize(e); }
        checkJobs(result);
      } catch (e) { throw e instanceof PlanSizeError ? refuse(e) : e; }
      if (probed && choices.length === 0) k.fits = key;
      return result;
    },
  };
}
