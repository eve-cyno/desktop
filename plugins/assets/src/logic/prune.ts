// Prune rules: deleting old records when the database fills up. Pure: the cutoff, the question and the count. The SQL is store/queries-prune.ts.
// Nothing here deletes anything; the page deletes only after the user's `Delete`. Value points are never pruned (they follow hourlyDays only).
import { ASK_AGAIN_MS } from './retention.js';

export type PruneChoice = '1y' | '6m' | '3m';
/** The prune question is asked when the database uses at least this share of its quota. */
export const PRUNE_AT = 0.8;

const MONTHS: Record<PruneChoice, number> = { '1y': 12, '6m': 6, '3m': 3 };

/** The instant `choice` calendar months before `now`, in UTC; the day is clamped to the length of the target month (31 Aug minus 6 months = 28 Feb). Time of day is kept. */
export function pruneCutoff(choice: PruneChoice, now: number): number {
  const d = new Date(now);
  const total = d.getUTCFullYear() * 12 + d.getUTCMonth() - MONTHS[choice];
  const year = Math.floor(total / 12), month = total - year * 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const out = new Date(now);
  out.setUTCDate(1);
  out.setUTCFullYear(year, month, Math.min(d.getUTCDate(), last));
  return out.getTime();
}

/** True when the usage is at 80 % of the quota or more and the question was not asked within the last 7 days (`meta.prune_asked_at`). */
export function shouldAskPrune(u: { bytes: number; quotaBytes: number }, askedAt: number | null, now: number): boolean {
  if (!(u.quotaBytes > 0) || !(u.bytes >= u.quotaBytes * PRUNE_AT)) return false;
  // A stored time in the future (clock change) counts as now: it silences the question for 7 days, not for longer.
  const at = askedAt !== null && askedAt > now ? now : askedAt;
  return at === null || now - at >= ASK_AGAIN_MS;
}

/** Index of the contract_item delete in `pruneWrite`; its rows are not counted (the user sees business rows, not the items that go with a contract). */
export const CONTRACT_ITEM_STATEMENT = 4;
/** The business rows a prune write removed (journal, transactions, orders, jobs, contracts): the sum of the changes of its statements, contract items left out. */
export function prunedOf(changes: readonly number[]): number {
  let n = 0;
  changes.forEach((c, i) => { if (i !== CONTRACT_ITEM_STATEMENT) n += c; });
  return n;
}
