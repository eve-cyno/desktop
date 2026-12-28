// The typed read of the engine's Track answer fields that 2.3.0 added (eve-cyno-data industry/track.go): the schedule
// with finishUnknownBy and replanBase. The rest of the answer is still read field by field with rec().
//
// schedule.finishUnknownBy lists, in job order, the blocked, cancelled and node-skipped jobs whose finish the engine cannot know; while
// it is not empty, makespan is a lower bound ("at least"). A 2.2.0 answer has no such list and reads as an exact makespan.
// replanBase is what a re-plan starts from (stock, stockPlaces, wip, rows, facts); 2.3.0 always answers it, so a missing or malformed one
// is a broken answer. The re-plan and the re-baseline plan on it.

/** WIPEntry as replanBase.wip carries it; `place` and `readyAt` are left out when 0. */
export interface TrackWipEntry { done: number; delivered: number; place?: number; readyAt?: number }

/** TrackReplanBase: stock is place id to type id to units (JSON keys are strings); rows is WIP key to ESI job id; facts are fact ids. */
export interface TrackReplanBase {
  stock: Record<string, Record<string, number>>;
  stockPlaces: number[];
  wip: Record<string, TrackWipEntry>;
  rows: Record<string, number>;
  facts: string[];
}

const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const ID = /^(0|[1-9][0-9]*)$/;

/** A finish as the readers show it: whole seconds, and `atLeast` while finishUnknownBy is not empty, so a lower bound never reads as exact. */
export interface ShownMakespan { seconds: number; atLeast: boolean }

/** The makespan of Track's own schedule, or null when the answer has none. The printed finish is `shownFinish`. */
export function shownMakespan(result: unknown): ShownMakespan | null {
  if (!obj(result) || !obj(result.schedule)) return null;
  const { makespan, finishUnknownBy } = result.schedule;
  if (typeof makespan !== 'number' || !Number.isFinite(makespan) || makespan < 0) return null;
  return { seconds: Math.round(makespan), atLeast: Array.isArray(finishUnknownBy) && finishUnknownBy.length > 0 };
}

/**
 * The one finish of a project, in seconds from `nowMs`: the project card, the
 * Timeline, its critical path and Assist all print the live plan's, the schedule as it would be re-planned now. `live` is that plan (the
 * Plan call a re-plan makes) and the time it was computed at. The finish is never before the ESI end of a running or ready job, and it
 * is a lower bound while Track's schedule is one. Without a live plan it is Track's own schedule, counted from the run's `asOf`.
 */
export function shownFinish(result: unknown, live: { plan: unknown; at: number } | null, nowMs: number, asOf = nowMs): ShownMakespan | null {
  const own = shownMakespan(result);
  const makespan = live !== null && obj(live.plan) ? live.plan.makespan : undefined;
  if (live === null || typeof makespan !== 'number' || !Number.isFinite(makespan) || makespan < 0) {
    return own === null ? null : { seconds: own.seconds + (asOf - nowMs) / 1000, atLeast: own.atLeast };
  }
  let end = live.at + Math.round(makespan) * 1000;
  for (const j of obj(result) && Array.isArray(result.jobs) ? result.jobs as unknown[] : []) {
    if (obj(j) && (j.state === 'running' || j.state === 'ready') && typeof j.endAt === 'number') end = Math.max(end, j.endAt);
  }
  return { seconds: (end - nowMs) / 1000, atLeast: own?.atLeast === true };
}

/** "at least " before a lower-bound makespan or the date it gives, else nothing. */
export const atLeastText = (atLeast: boolean | undefined): string => (atLeast === true ? 'at least ' : '');

function counts(v: unknown, idKeys: boolean): Record<string, number> | null {
  if (!obj(v)) return null;
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(v)) {
    if ((idKeys && !ID.test(k)) || !count(n)) return null;
    out[k] = n;
  }
  return out;
}

function wipEntry(v: unknown): TrackWipEntry | null {
  if (!obj(v) || !count(v.done) || !count(v.delivered)) return null;
  const e: TrackWipEntry = { done: v.done, delivered: v.delivered };
  for (const k of ['place', 'readyAt'] as const) {
    if (v[k] === undefined) continue;
    const n = v[k];
    if (!count(n)) return null;
    e[k] = n;
  }
  return e;
}

/** The answer's replanBase, or null when it is missing or malformed (a broken answer: the pinned engine 2.3.0 always sends one). */
export function readReplanBase(result: unknown): TrackReplanBase | null {
  if (!obj(result) || !obj(result.replanBase)) return null;
  const b = result.replanBase;
  if (!obj(b.stock) || !Array.isArray(b.stockPlaces) || !b.stockPlaces.every(count) || !strings(b.facts)) return null;
  const stock: Record<string, Record<string, number>> = {};
  for (const [place, types] of Object.entries(b.stock)) {
    const t = ID.test(place) ? counts(types, true) : null;
    if (t === null) return null;
    stock[place] = t;
  }
  if (!obj(b.wip)) return null;
  const wip: Record<string, TrackWipEntry> = {};
  for (const [k, v] of Object.entries(b.wip)) {
    const e = wipEntry(v);
    if (e === null) return null;
    wip[k] = e;
  }
  const rows = counts(b.rows, false);
  if (rows === null) return null;
  return { stock, stockPlaces: [...b.stockPlaces], wip, rows, facts: [...b.facts] };
}
