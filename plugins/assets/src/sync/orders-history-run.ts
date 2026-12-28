// The order history runner: GET /characters/{id}/orders/history, every page every run, each page upserted as it
// arrives. A failure after page 1 keeps the applied pages and is persisted here as `incomplete` (`page <k> of <n>`); the next run reads every page.
// History wins (queries-market ordersHistoryUpserts): ESI's fields and final state replace what the open list left. Nothing is marked gone or deleted.
// A row without a boolean is_corporation is skipped, never guessed personal: the rest is applied and the run ends `ok` with `skipped <s> of <n>`.
import { TIMER_S, nextDueAfterSuccess } from '../logic/scheduler.js';
import { okWithNote, ordersHistoryUpserts, type OrderHistoryRec } from '../store/queries-market.js';
import { ordersHistoryPath } from './esi.js';
import { concludeMarketPaged, getPatiently, malformed, orderOf, rowsSkipping, skippedNote, writeAll } from './market-run.js';
import { RunAborted, type RunContext, type RunResult, type Runner } from './runners.js';

const TIMER = TIMER_S.orders_history ?? 3600;

/** A closed order, its id when only is_corporation is missing (skipped), or null when malformed (a missing state counts as malformed). */
function historyOf(r: Record<string, unknown>): OrderHistoryRec | number | null {
  const o = orderOf(r);
  if (o === null || typeof o === 'number') return o;
  if (typeof r.state !== 'string' || r.state === '') return null;
  return { ...o, state: r.state };
}

async function run(ctx: RunContext): Promise<RunResult> {
  const owner = ctx.job.ownerCharId;
  const path = ordersHistoryPath(owner);
  const p1 = await getPatiently(ctx, { characterId: owner, path, query: { page: 1 } });
  if (p1.outcome.kind !== 'ok') return { status: 'failed', outcome: p1.outcome };
  const fetchedAt = p1.outcome.fetchedAt;
  const expiresAt = p1.meta?.expiresAt ?? null;
  const got1 = rowsSkipping(p1.body, historyOf);
  if (!got1) return { status: 'failed', outcome: malformed('order history page') };
  const n = Math.max(1, p1.meta?.pages ?? 1);
  await writeAll(ctx, ordersHistoryUpserts(owner, got1.rows, fetchedAt)); // a store error on page 1 fails the run: the engine records it
  let skipped = got1.skipped.length;
  let seen = got1.rows.length + skipped;
  let read = 1;
  for (let k = 2; k <= n; k++) {
    if (ctx.shouldAbort()) return { status: 'aborted' };
    const r = await getPatiently(ctx, { characterId: owner, path, query: { page: k } });
    if (r.outcome.kind === 'http' && r.outcome.status === 404) break; // the list lost a page since page 1 named the count
    if (r.outcome.kind !== 'ok') return concludeMarketPaged(ctx, 'orders_history', k, n, { outcome: r.outcome });
    const got = rowsSkipping(r.body, historyOf);
    if (!got) return concludeMarketPaged(ctx, 'orders_history', k, n, { outcome: malformed('order history page') });
    try {
      await writeAll(ctx, ordersHistoryUpserts(owner, got.rows, r.outcome.fetchedAt));
    } catch (e) {
      if (e instanceof RunAborted) throw e;
      return concludeMarketPaged(ctx, 'orders_history', k, n, { store: e });
    }
    skipped += got.skipped.length;
    seen += got.rows.length + got.skipped.length;
    read = k;
  }
  if (skipped === 0) return { status: 'ok', fetchedAt, expiresAt, pages: read };
  if (ctx.shouldAbort()) return { status: 'aborted' };
  const nextDueAt = nextDueAfterSuccess({ fetchedAt, timerS: TIMER, expiresAt, rand: ctx.rand });
  await ctx.store.write('market.ok', [okWithNote({ owner, kind: 'orders_history', fetchedAt, nextDueAt, note: skippedNote(skipped, seen), pages: read })]);
  return { status: 'ok', persisted: true, fetchedAt, expiresAt, pages: read };
}

export { ordersHistoryPath };
export const ordersHistoryRunner: Runner = { kind: 'orders_history', timerS: TIMER, scope: 'character', subjectOf: o => o, run };
