// The carried jobs of a revision: the `basis.carried` keys Track leaves
// out of its plan, listed from the basis, the facts (links and marks) and the Assets rows. The runner's card and jobs view and the
// re-plan's summary read them from here, so both count the same jobs.
import type { JobRow } from '../assets/types.js';
import type { Revision } from '../store/schema.js';
import { foldLinks } from './links.js';
import type { JobMark } from './links.js';

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A `basis.carried` job of the head revision. */
export interface CarriedJob {
  jobKey: string;
  /** The units the basis carries for it. */
  units: number;
  esiJobId?: number;
  /** The Assets row's status, end time and place, when the row is in the jobs read. */
  status?: string;
  endAt?: number;
  placeId?: number;
  mark?: JobMark;
  /** Linked, its row is gone from the jobs read, and no mark closed it: the user marks it delivered or cancelled. */
  missing: boolean;
}

/** The keys the engine reads facts on (rule 8): the plan's jobs and the carried keys. */
function inList(result: unknown, rev: Revision): Set<string> {
  const keys = new Set(Object.keys(rev.basis?.carried ?? {}));
  for (const j of list(rec(rec(result).plan).jobs).map(rec)) if (typeof j.id === 'string') keys.add(j.id);
  return keys;
}

/**
 * The carried jobs of a revision, from its basis, the facts (links and marks) and the jobs read. A key with units is listed; a 0-unit
 * key (a replanBase.wip guard) is listed only when a delivered mark or, with no mark, a delivered row closes it: a delivered job whose
 * output a later job used keeps 0 units in the stock, yet it is a done job of the project. A cancelled guard feeds nothing
 * and stays out.
 */
export function carriedJobs(rev: Revision, result: unknown, facts: Parameters<typeof foldLinks>[0], rows: readonly JobRow[]): CarriedJob[] {
  const carried = rev.basis?.carried ?? {};
  const keys = Object.keys(carried).sort();
  if (keys.length === 0) return [];
  const { links, marks } = foldLinks(facts, inList(result, rev));
  const byId = new Map<number, JobRow>();
  for (const r of rows) if (!byId.has(r.jobId)) byId.set(r.jobId, r);
  return keys.map((jobKey) => {
    const out: CarriedJob = { jobKey, units: carried[jobKey]!, missing: false };
    const esi = links.get(jobKey);
    const mark = marks.get(jobKey);
    if (mark !== undefined) out.mark = mark;
    if (esi !== undefined) {
      out.esiJobId = esi;
      const row = byId.get(esi);
      if (row !== undefined) {
        out.status = row.status;
        if (row.endAt !== null) out.endAt = row.endAt;
        if (row.placeId !== null) out.placeId = row.placeId;
      } else if (mark === undefined) out.missing = true;
    }
    return out;
  }).filter((c) => c.units > 0 || c.mark === 'delivered' || (c.mark === undefined && c.status === 'delivered'));
}
