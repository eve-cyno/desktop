// The wallet runners: `wallet` (the balance), `journal` (paged) and `transactions` (walked back with from_id).
//
// wallet: one call, the balance upserted with `as_of` = the answer's Last-Modified (else the time it arrived). The engine persists the outcome.
// journal: every run reads every page (ESI keeps 30 days). Each page is upserted as it arrives, so a failure keeps the pages already applied: a
//   failure after page 1 is persisted here as `incomplete` (`page <k> of <n>`; a lost scope or token keeps its own state, as for assets). A 404
//   past page 1 ends the list there (it lost a page since page 1 named the count): nothing is deleted, the next run reads it all again.
// transactions: the newest page first, then from_id = the lowest id seen, backwards, until a page holds a stored id (that page is written, then the
//   walk ends: below a stored id everything is stored) or is empty. ESI may answer from_id inclusively: the row whose id equals from_id is dropped;
//   a row above it is malformed. Every page write also sets `sync_state.cursor` to where the walk goes on; a successful walk clears it. A run that
//   finds the cursor set (the walk before failed, was stopped part way or skipped a page) does not stop at stored ids: it walks to the end, so no
//   gap is left below the rows it had stored. A walk that skipped a page (`too_large`) ends `ok` with the cursor still set, for that reason.
// Both history kinds: a page write that fails `too_large` (the quota is full) is skipped and counted on the one history skip counter
//   (valuepoint.ts noteHistorySkip, which also sets the storage status input); the run goes on and ends `ok`. Any other store error fails the run (page 1: the engine records it; later: `incomplete`, note `store`).
// Pause, an engine stop or the owner leaving abort between pages and before every write (the persisted row stays as it was).
import { type Outcome } from '../logic/backoff.js';
import { pageErrorAction, planFailure } from '../logic/pages.js';
import { TIMER_S } from '../logic/scheduler.js';
import {
  journalUpserts, knownTxnCount, pagedFail, txnUpserts, walletUpsert, type JournalRow, type TxnRow,
} from '../store/queries-wallet.js';
import type { WriteBatch } from '../store/queries.js';
import type { EsiCall } from './esi.js';
import { noteHistorySkip } from './valuepoint.js';
import { RunAborted, outcomeOfError, type RunContext, type RunResult, type Runner, storeCode } from './runners.js';

const malformed = (what: string): Outcome => ({ kind: 'reject', code: 'internal', message: `malformed ${what}` });

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const int = (v: unknown): number | null => (isInt(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const time = (v: unknown): number | null => {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

/** ESI journal rows -> store rows, or null when the body is not an array of well-formed rows (nothing of a bad page is written). */
function journalRowsOf(body: unknown): JournalRow[] | null {
  if (!Array.isArray(body)) return null;
  const out: JournalRow[] = [];
  for (const x of body) {
    if (typeof x !== 'object' || x === null) return null;
    const r = x as Record<string, unknown>;
    const at = time(r.date);
    if (!isInt(r.id) || at === null || typeof r.ref_type !== 'string') return null;
    out.push({
      id: r.id, at, refType: r.ref_type, amount: num(r.amount), balance: num(r.balance), description: str(r.description), reason: str(r.reason),
      contextId: int(r.context_id), contextType: str(r.context_id_type), firstPartyId: int(r.first_party_id), secondPartyId: int(r.second_party_id),
      tax: num(r.tax), taxReceiverId: int(r.tax_receiver_id),
    });
  }
  return out;
}

/** ESI transaction rows -> store rows, or null when the body is not an array of well-formed rows. */
function txnRowsOf(body: unknown): TxnRow[] | null {
  if (!Array.isArray(body)) return null;
  const out: TxnRow[] = [];
  for (const x of body) {
    if (typeof x !== 'object' || x === null) return null;
    const r = x as Record<string, unknown>;
    const at = time(r.date);
    if (!isInt(r.transaction_id) || r.transaction_id < 1 || at === null || !isInt(r.type_id) || !isInt(r.quantity) || num(r.unit_price) === null
      || typeof r.is_buy !== 'boolean') return null;
    out.push({
      id: r.transaction_id, at, typeId: r.type_id, quantity: r.quantity, unitPrice: r.unit_price as number, clientId: int(r.client_id),
      locationId: int(r.location_id), isBuy: r.is_buy, isPersonal: typeof r.is_personal === 'boolean' ? r.is_personal : null, journalRefId: int(r.journal_ref_id),
    });
  }
  return out;
}

/** One call; a share refusal is waited out on the same request (logic/pages.ts pageErrorAction). Throws RunAborted when the run must stop. */
async function getPatiently(ctx: RunContext, p: Parameters<RunContext['esi']['get']>[0]): Promise<EsiCall> {
  for (let attempt = 0; ; attempt++) {
    const r = await ctx.esi.get(p);
    if (r.outcome.kind === 'ok') return r;
    const a = pageErrorAction(r.outcome, attempt);
    if (a.action === 'fail') return r;
    await new Promise<void>(resolve => { ctx.clock.setTimeout(() => resolve(), a.waitMs); });
    if (ctx.shouldAbort()) throw new RunAborted();
  }
}

/**
 * Writes the batches of one page (HISTORY_CHUNK rows a batch). `too_large` skips the rest of the page and counts one skipped write on the history
 * skip counter (in memory: a write at the full quota would fail too); any other store error is thrown. Returns false when the page was skipped.
 */
async function writeHistory(ctx: RunContext, batches: WriteBatch[]): Promise<boolean> {
  for (let i = 0; i < batches.length; i++) {
    if (ctx.shouldAbort()) throw new RunAborted();
    const b = batches[i]!;
    try {
      await ctx.store.write(b.name, b.statements);
    } catch (e) {
      if ((e as { code?: unknown } | null)?.code !== 'too_large') throw e;
      noteHistorySkip(ctx.store, ctx.clock.now());
      return false;
    }
  }
  return true;
}

/**
 * A failure after page 1, persisted here: `incomplete` with `note` (a lost scope or token keeps its state and reaches the character's other kinds),
 * by the 6.4 table for the retry time. `store`: a write failed, the code is the store's.
 */
async function concludePaged(
  ctx: RunContext, kind: 'journal' | 'transactions', k: number, note: (classified: string | null) => string | null, f: { outcome: Outcome } | { store: unknown },
): Promise<RunResult> {
  const now = ctx.clock.now();
  const outcome = 'outcome' in f ? f.outcome : outcomeOfError(f.store);
  const timerS = TIMER_S[kind] ?? 3600;
  const plan = planFailure({ reason: 'page', k, n: k, outcome }, { now, rand: ctx.rand, fails: ctx.row.fails, expiresAt: null, timerS });
  const errorCode = 'store' in f ? storeCode(f.store) : plan.errorCode;
  const errorNote = 'store' in f ? 'store' : note(plan.errorNote);
  const b = pagedFail({
    owner: ctx.job.ownerCharId, kind, state: plan.state, now, nextDueAt: plan.nextDueAt, errorCode, errorNote, fails: plan.fails,
    reauth: plan.decision?.scope === 'character' && plan.decision.state !== null,
  });
  try {
    await ctx.store.write(b.name, b.statements);
  } catch (e) {
    return { status: 'failed', outcome: outcomeOfError(e) }; // the row could not be written: the engine records what it can
  }
  return { status: 'failed', persisted: true, state: plan.state, outcome, note: errorNote };
}

// ---- wallet
export const walletRunner: Runner = {
  kind: 'wallet', timerS: TIMER_S.wallet ?? 120, scope: 'character', subjectOf: o => o,
  async run(ctx) {
    const owner = ctx.job.ownerCharId;
    const r = await getPatiently(ctx, { characterId: owner, path: `/characters/${owner}/wallet` });
    if (r.outcome.kind !== 'ok') return { status: 'failed', outcome: r.outcome };
    const fetchedAt = r.outcome.fetchedAt;
    const balance = num(r.body);
    if (balance === null) return { status: 'failed', outcome: malformed('wallet balance') };
    if (ctx.shouldAbort()) return { status: 'aborted' };
    const b = walletUpsert(owner, balance, r.meta?.lastModified ?? fetchedAt);
    await ctx.store.write(b.name, b.statements); // a store error fails the run: the engine records it
    return { status: 'ok', fetchedAt, expiresAt: r.meta?.expiresAt ?? null };
  },
};

// ---- journal
async function runJournal(ctx: RunContext): Promise<RunResult> {
  const owner = ctx.job.ownerCharId;
  const path = `/characters/${owner}/wallet/journal`;
  const write = async (rows: JournalRow[]): Promise<void> => { await writeHistory(ctx, journalUpserts(owner, rows)); }; // every run reads every page
  const p1 = await getPatiently(ctx, { characterId: owner, path, query: { page: 1 } });
  if (p1.outcome.kind !== 'ok') return { status: 'failed', outcome: p1.outcome };
  const fetchedAt = p1.outcome.fetchedAt;
  const rows1 = journalRowsOf(p1.body);
  if (!rows1) return { status: 'failed', outcome: malformed('journal page') };
  const n = Math.max(1, p1.meta?.pages ?? 1);
  await write(rows1); // a store error on page 1 fails the run before anything is applied: the engine records it
  let read = 1;
  for (let k = 2; k <= n; k++) {
    if (ctx.shouldAbort()) return { status: 'aborted' };
    const r = await getPatiently(ctx, { characterId: owner, path, query: { page: k } });
    if (r.outcome.kind === 'http' && r.outcome.status === 404) break; // the list lost a page since page 1 named the count
    const of = (classified: string | null): string | null => (classified === null ? null : `page ${k} of ${n}`);
    if (r.outcome.kind !== 'ok') return concludePaged(ctx, 'journal', k, of, { outcome: r.outcome });
    const rows = journalRowsOf(r.body);
    if (!rows) return concludePaged(ctx, 'journal', k, of, { outcome: malformed('journal page') });
    try {
      await write(rows);
    } catch (e) {
      if (e instanceof RunAborted) throw e;
      return concludePaged(ctx, 'journal', k, of, { store: e });
    }
    read = k;
  }
  return { status: 'ok', fetchedAt, expiresAt: p1.meta?.expiresAt ?? null, pages: read };
}

export const journalRunner: Runner = { kind: 'journal', timerS: TIMER_S.journal ?? 3600, scope: 'character', subjectOf: o => o, run: runJournal };

// ---- transactions
async function runTransactions(ctx: RunContext): Promise<RunResult> {
  const owner = ctx.job.ownerCharId;
  const path = `/characters/${owner}/wallet/transactions`;
  /** The walk before reached its end: a page of stored ids ends this one. Else this walk goes to the end. */
  const stopAtKnown = ctx.row.cursor === null;
  let from: number | null = null;
  let first: { fetchedAt: number; expiresAt: number | null } | null = null;
  /** Where the walk skipped a page (too_large): the cursor it ends with, so the next run walks to the end. */
  let gap: number | null = null;
  for (let k = 1; ; k++) {
    if (k > 1 && ctx.shouldAbort()) return { status: 'aborted' };
    const r = await getPatiently(ctx, { characterId: owner, path, ...(from === null ? {} : { query: { from_id: from } }) });
    const note = (classified: string | null): string | null => (classified === null ? null : `page ${k}`);
    if (r.outcome.kind !== 'ok') return k === 1 ? { status: 'failed', outcome: r.outcome } : concludePaged(ctx, 'transactions', k, note, { outcome: r.outcome });
    first ??= { fetchedAt: r.outcome.fetchedAt, expiresAt: r.meta?.expiresAt ?? null };
    const answer = txnRowsOf(r.body);
    // ESI may hold the row of from_id itself (inclusive): it is dropped. A row above from_id would never end the walk.
    const bad = answer === null || (from !== null && answer.some(x => x.id > from!));
    if (bad) {
      const outcome = malformed('transactions page');
      return k === 1 ? { status: 'failed', outcome } : concludePaged(ctx, 'transactions', k, note, { outcome });
    }
    const rows = from === null ? answer : answer.filter(x => x.id !== from);
    if (rows.length === 0) break;
    const ids = rows.map(x => x.id);
    let last = false;
    if (stopAtKnown) {
      const known = Number((await ctx.store.all(knownTxnCount(owner, ids))).rows[0]?.[0]);
      if (known === rows.length) break;
      last = known > 0; // the rest of the walk is stored: this page's new rows are written, then it ends
    }
    const lowest = Math.min(...ids);
    try {
      if (!(await writeHistory(ctx, txnUpserts(owner, rows, lowest)))) gap ??= lowest;
    } catch (e) {
      if (e instanceof RunAborted || k === 1) throw e; // page 1: nothing applied, the engine records the store error
      return concludePaged(ctx, 'transactions', k, note, { store: e });
    }
    if (last) break;
    from = lowest;
  }
  return { status: 'ok', fetchedAt: first!.fetchedAt, expiresAt: first!.expiresAt, cursor: gap };
}

export const transactionsRunner: Runner = {
  kind: 'transactions', timerS: TIMER_S.transactions ?? 3600, scope: 'character', subjectOf: o => o, run: runTransactions,
};
