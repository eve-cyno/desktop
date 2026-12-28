// The market runners: `orders` (one call), `jobs` (one call, include_completed=true) and `contracts` (paged).
//
// orders: the character's open orders. One complete read is one write (queries-market ordersReplace): every row upserted as `open` with its
//   is_corporation, then the holder's open orders the read did not list become `gone` with their last last_seen_at. A failed, aborted or
//   malformed read writes nothing, so it never marks an order gone. A row without a boolean is_corporation is never guessed personal: it is
//   skipped, its id still counts as seen (its stored row is neither updated nor marked gone), the rest of the answer is applied, and the run ends
//   `ok` with error_note `skipped <s> of <n>` (the runner writes that row in the same transaction). An answer whose every row is skipped is malformed.
// jobs: every job of the last 90 days, upserted; a job ESI no longer lists is kept.
// contracts: every page every run, each page upserted as it arrives (a contract ESI no longer lists, past 30 days, is kept). A failure after page 1 is
//   persisted here as `incomplete` (`page <k> of <n>`; a lost scope or token keeps its own state and reaches the character's other kinds), as the
//   journal does (wallet-run.ts). A 404 past page 1 ends the list there. A row without a boolean for_corporation is skipped as for orders: its
//   stored row stays, the rest of the page is applied, the run ends `ok` with error_note `skipped <s> of <n>`; a page whose every row is skipped is malformed.
// None of these is history: a store error fails the run (page 1 and the one-call kinds: the engine records it; a later contracts page:
//   `incomplete`, note `store`). Pause, an engine stop or the owner leaving abort between pages and before every write.
// The columns worth reads: issued_at, escrow, issuer_id, is_corporation and for_corporation; jobs add 0.
import { type Outcome } from '../logic/backoff.js';
import { pageErrorAction, planFailure } from '../logic/pages.js';
import { TIMER_S, nextDueAfterSuccess, type CallKind } from '../logic/scheduler.js';
import {
  contractUpserts, jobUpserts, marketPagedFail, okWithNote, ordersReplace, type ContractRec, type JobRec, type OrderRec,
} from '../store/queries-market.js';
import { contractItemsPendingQuery } from '../store/queries-contracts.js';
import type { WriteBatch } from '../store/queries.js';
import type { EsiCall } from './esi.js';
import { queueStationBooks } from './stationbook-queue.js';
import { RunAborted, outcomeOfError, type RunContext, type RunResult, type Runner, storeCode } from './runners.js';

export const malformed = (what: string): Outcome => ({ kind: 'reject', code: 'internal', message: `malformed ${what}` });

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const int = (v: unknown): number | null => (isInt(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const time = (v: unknown): number | null => {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

/** Maps every element of an ESI array with `one`, or null when the body is not an array or any element is malformed (nothing of a bad answer is written). */
export function rowsOf<T>(body: unknown, one: (r: Record<string, unknown>) => T | null): T[] | null {
  if (!Array.isArray(body)) return null;
  const out: T[] = [];
  for (const x of body) {
    if (typeof x !== 'object' || x === null) return null;
    const r = one(x as Record<string, unknown>);
    if (r === null) return null;
    out.push(r);
  }
  return out;
}

/** The rows of an answer to apply, and the ids of the rows skipped for a missing ownership boolean. */
export interface Parsed<T> { rows: T[]; skipped: number[] }

/**
 * Maps every element of an ESI array with `one`: a row, the id of a row to skip (well formed but without its ownership boolean), or null
 * (malformed). Null when the body is not an array, any element is malformed, or every element is skipped (nothing of a bad answer is written).
 */
export function rowsSkipping<T extends object>(body: unknown, one: (r: Record<string, unknown>) => T | number | null): Parsed<T> | null {
  if (!Array.isArray(body)) return null;
  const out: Parsed<T> = { rows: [], skipped: [] };
  for (const x of body) {
    if (typeof x !== 'object' || x === null) return null;
    const r = one(x as Record<string, unknown>);
    if (r === null) return null;
    if (typeof r === 'number') out.skipped.push(r); else out.rows.push(r);
  }
  return out.rows.length === 0 && out.skipped.length > 0 ? null : out;
}

export const skippedNote = (skipped: number, of: number): string => `skipped ${skipped} of ${of}`;

/** An order, its id when only is_corporation is not a boolean (skipped, never guessed personal), or null when malformed. */
export function orderOf(r: Record<string, unknown>): OrderRec | number | null {
  const issuedAt = time(r.issued);
  const price = num(r.price);
  if (!isInt(r.order_id) || !isInt(r.type_id) || !isInt(r.location_id) || price === null || !isInt(r.volume_remain) || !isInt(r.volume_total)
    || issuedAt === null || (r.is_buy_order !== undefined && typeof r.is_buy_order !== 'boolean')) return null;
  if (typeof r.is_corporation !== 'boolean') return r.order_id;
  return {
    orderId: r.order_id, typeId: r.type_id, locationId: r.location_id, regionId: int(r.region_id), price, isBuy: r.is_buy_order === true,
    volumeRemain: r.volume_remain, volumeTotal: r.volume_total, minVolume: int(r.min_volume), range: str(r.range), duration: int(r.duration), issuedAt,
    escrow: num(r.escrow), isCorporation: r.is_corporation,
  };
}

export function jobOf(r: Record<string, unknown>): JobRec | null {
  if (!isInt(r.job_id) || !isInt(r.activity_id) || typeof r.status !== 'string') return null;
  return {
    jobId: r.job_id, activityId: r.activity_id, status: r.status, blueprintId: int(r.blueprint_id), blueprintTypeId: int(r.blueprint_type_id),
    blueprintLocationId: int(r.blueprint_location_id), outputLocationId: int(r.output_location_id), facilityId: int(r.facility_id), stationId: int(r.station_id ?? r.location_id),
    installerId: int(r.installer_id), runs: int(r.runs), licensedRuns: int(r.licensed_runs), productTypeId: int(r.product_type_id), cost: num(r.cost),
    probability: num(r.probability), startAt: time(r.start_date), endAt: time(r.end_date), pauseAt: time(r.pause_date), completedAt: time(r.completed_date),
    successfulRuns: int(r.successful_runs),
  };
}

/** A contract, its id when only for_corporation is not a boolean (skipped), or null when malformed. */
function contractOf(r: Record<string, unknown>): ContractRec | number | null {
  const issuedAt = time(r.date_issued);
  if (!isInt(r.contract_id) || typeof r.type !== 'string' || typeof r.status !== 'string' || issuedAt === null) return null;
  if (typeof r.for_corporation !== 'boolean') return r.contract_id;
  return {
    contractId: r.contract_id, type: r.type, status: r.status, availability: str(r.availability), issuerId: int(r.issuer_id),
    issuerCorporationId: int(r.issuer_corporation_id), assigneeId: int(r.assignee_id), acceptorId: int(r.acceptor_id), forCorporation: r.for_corporation,
    issuedAt, expiresAt: time(r.date_expired), acceptedAt: time(r.date_accepted), completedAt: time(r.date_completed), price: num(r.price), reward: num(r.reward),
    collateral: num(r.collateral), buyout: num(r.buyout), volume: num(r.volume), title: str(r.title), startLocationId: int(r.start_location_id),
    endLocationId: int(r.end_location_id), daysToComplete: int(r.days_to_complete),
  };
}

/** One call; a share refusal is waited out on the same request (logic/pages.ts pageErrorAction). Throws RunAborted when the run must stop. */
export async function getPatiently(ctx: RunContext, p: Parameters<RunContext['esi']['get']>[0], call?: CallKind): Promise<EsiCall> {
  for (let attempt = 0; ; attempt++) {
    const r = await ctx.esi.get(p, call);
    if (r.outcome.kind === 'ok') return r;
    const a = pageErrorAction(r.outcome, attempt);
    if (a.action === 'fail') return r;
    await new Promise<void>(resolve => { ctx.clock.setTimeout(() => resolve(), a.waitMs); });
    if (ctx.shouldAbort()) throw new RunAborted();
  }
}

/** Writes the batches in order, checking for a stop before each. A store error is thrown. */
export async function writeAll(ctx: RunContext, batches: WriteBatch[]): Promise<void> {
  for (const b of batches) {
    if (ctx.shouldAbort()) throw new RunAborted();
    await ctx.store.write(b.name, b.statements);
  }
}

/** A contracts (or order history) failure after page 1, persisted here (as wallet-run.ts concludePaged for the journal). */
export async function concludeMarketPaged(ctx: RunContext, kind: 'contracts' | 'orders_history' | 'blueprints', k: number, n: number, f: { outcome: Outcome } | { store: unknown }): Promise<RunResult> {
  const now = ctx.clock.now();
  const outcome = 'outcome' in f ? f.outcome : outcomeOfError(f.store);
  const plan = planFailure({ reason: 'page', k, n, outcome }, { now, rand: ctx.rand, fails: ctx.row.fails, expiresAt: null, timerS: TIMER_S[kind] ?? 300 });
  const errorCode = 'store' in f ? storeCode(f.store) : plan.errorCode;
  const errorNote = 'store' in f ? 'store' : plan.errorNote;
  const b = marketPagedFail({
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

// ---- orders
const ORDERS_TIMER_S = TIMER_S.orders ?? 1200;
export const ordersRunner: Runner = {
  kind: 'orders', timerS: ORDERS_TIMER_S, scope: 'character', subjectOf: o => o,
  async run(ctx) {
    const owner = ctx.job.ownerCharId;
    const r = await getPatiently(ctx, { characterId: owner, path: `/characters/${owner}/orders` });
    if (r.outcome.kind !== 'ok') return { status: 'failed', outcome: r.outcome };
    const fetchedAt = r.outcome.fetchedAt;
    const expiresAt = r.meta?.expiresAt ?? null;
    const got = rowsSkipping(r.body, orderOf);
    if (!got) return { status: 'failed', outcome: malformed('orders') };
    if (ctx.shouldAbort()) return { status: 'aborted' };
    const noted = got.skipped.length > 0;
    const state = noted ? [okWithNote({
      owner, kind: 'orders', fetchedAt, nextDueAt: nextDueAfterSuccess({ fetchedAt, timerS: ORDERS_TIMER_S, expiresAt, rand: ctx.rand }),
      note: skippedNote(got.skipped.length, got.rows.length + got.skipped.length),
    })] : [];
    const b = ordersReplace(owner, got.rows, fetchedAt, got.skipped, state);
    await ctx.store.write(b.name, b.statements); // a store error fails the run with nothing applied: the engine records it
    await queueStationBooks(ctx); // the watched stations' books are read right after each orders sync
    return { status: 'ok', fetchedAt, expiresAt, ...(noted ? { persisted: true } : {}) };
  },
};

// ---- jobs
export const jobsRunner: Runner = {
  kind: 'jobs', timerS: TIMER_S.jobs ?? 300, scope: 'character', subjectOf: o => o,
  async run(ctx) {
    const owner = ctx.job.ownerCharId;
    const r = await getPatiently(ctx, { characterId: owner, path: `/characters/${owner}/industry/jobs`, query: { include_completed: true } });
    if (r.outcome.kind !== 'ok') return { status: 'failed', outcome: r.outcome };
    const fetchedAt = r.outcome.fetchedAt;
    const rows = rowsOf(r.body, jobOf);
    if (!rows) return { status: 'failed', outcome: malformed('jobs') };
    await writeAll(ctx, jobUpserts(owner, rows)); // a store error fails the run: the engine records it
    return { status: 'ok', fetchedAt, expiresAt: r.meta?.expiresAt ?? null };
  },
};

// ---- contracts
const CONTRACTS_TIMER_S = TIMER_S.contracts ?? 300;
async function readContracts(ctx: RunContext): Promise<RunResult> {
  const owner = ctx.job.ownerCharId;
  const path = `/characters/${owner}/contracts`;
  const p1 = await getPatiently(ctx, { characterId: owner, path, query: { page: 1 } });
  if (p1.outcome.kind !== 'ok') return { status: 'failed', outcome: p1.outcome };
  const fetchedAt = p1.outcome.fetchedAt;
  const expiresAt = p1.meta?.expiresAt ?? null;
  const got1 = rowsSkipping(p1.body, contractOf);
  if (!got1) return { status: 'failed', outcome: malformed('contracts page') };
  const n = Math.max(1, p1.meta?.pages ?? 1);
  await writeAll(ctx, contractUpserts(owner, got1.rows)); // a store error on page 1 fails the run: the engine records it
  let skipped = got1.skipped.length;
  let seen = got1.rows.length + skipped;
  let read = 1;
  for (let k = 2; k <= n; k++) {
    if (ctx.shouldAbort()) return { status: 'aborted' };
    const r = await getPatiently(ctx, { characterId: owner, path, query: { page: k } });
    if (r.outcome.kind === 'http' && r.outcome.status === 404) break; // the list lost a page since page 1 named the count
    if (r.outcome.kind !== 'ok') return concludeMarketPaged(ctx, 'contracts', k, n, { outcome: r.outcome });
    const got = rowsSkipping(r.body, contractOf);
    if (!got) return concludeMarketPaged(ctx, 'contracts', k, n, { outcome: malformed('contracts page') });
    try {
      await writeAll(ctx, contractUpserts(owner, got.rows));
    } catch (e) {
      if (e instanceof RunAborted) throw e;
      return concludeMarketPaged(ctx, 'contracts', k, n, { store: e });
    }
    skipped += got.skipped.length;
    seen += got.rows.length + got.skipped.length;
    read = k;
  }
  if (skipped === 0) return { status: 'ok', fetchedAt, expiresAt, pages: read };
  if (ctx.shouldAbort()) return { status: 'aborted' };
  const nextDueAt = nextDueAfterSuccess({ fetchedAt, timerS: CONTRACTS_TIMER_S, expiresAt, rand: ctx.rand });
  // A store error here fails the run (the engine records it); the pages written stay, an upsert deletes nothing.
  await ctx.store.write('market.ok', [okWithNote({ owner, kind: 'contracts', fetchedAt, nextDueAt, note: skippedNote(skipped, seen), pages: read })]);
  return { status: 'ok', persisted: true, fetchedAt, expiresAt, pages: read };
}

async function pendingItems(ctx: RunContext): Promise<number | null> {
  try { return Number((await ctx.store.all(contractItemsPendingQuery(ctx.job.ownerCharId))).rows[0]?.[0] ?? 0); } catch { return null; }
}

/**
 * The contracts run, which also queues the owner's `contract_items` job when the run stored a contract that waits for its items: more contracts
 * with items `none` after the run than before it. A failed count never fails or changes the contracts run.
 */
async function runContracts(ctx: RunContext): Promise<RunResult> {
  const before = await pendingItems(ctx);
  const res = await readContracts(ctx);
  if (res.status === 'aborted' || before === null || ctx.shouldAbort()) return res;
  try {
    const after = await pendingItems(ctx);
    if (after !== null && after > before) await ctx.queueDueNow('contract_items', ctx.job.ownerCharId, ctx.job.ownerCharId);
  } catch { /* the contracts run stands; the items job runs at its own time */ }
  return res;
}

export const contractsRunner: Runner = { kind: 'contracts', timerS: CONTRACTS_TIMER_S, scope: 'character', subjectOf: o => o, run: runContracts };
