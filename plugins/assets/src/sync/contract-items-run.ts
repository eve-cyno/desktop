// The contract items runner: GET /characters/{id}/contracts/{cid}/items, one call at a time, for the contracts the
// pacer picks (logic/contractpace.ts). One job per character (subject = the character), no timer: it is made due after a contracts run stored a new
// contract that still needs its items (market-run.ts), when a contract detail opens (wantContractItems), and again while candidates remain.
// The pace is counted from `contract.items_tried_at` in the store, so a restart does not reset it.
// Answers: 200 replaces that contract's rows (`ok`); 403 and 404 give `gone` (note `refused` for 403, `ESI error 404` for 404; never asked again); 5xx and a timeout give
// `error` (asked again after RETRY_MS), and so does any other 4xx but 420 and 429 (that contract only; the others go on); anything else (420, rate_limited, unavailable, not_permitted, ...) ends the run and the engine classifies it
// by its own rules. Every write inserts only while the owner has a sync_state row (queries-contracts.ts). Pause, an engine stop or the owner leaving
// abort between calls. Logs: none here; the store rows carry codes and counts only.
import { PACE_WINDOW_MS, RETRY_MS, pickContracts, type ContractCand } from '../logic/contractpace.js';
import { jitterMs } from '../logic/scheduler.js';
import {
  contractGoneTriesQuery, contractItemCandidatesQuery, contractItemsFailed, contractItemsReplace, contractRetryAtQuery, contractTriedQuery, type EsiContractItem,
} from '../store/queries-contracts.js';
import type { WriteBatch } from '../store/queries.js';
import { contractItemsPath } from './esi.js';
import { getPatiently } from './market-run.js';
import type { RunContext, RunResult, Runner } from './runners.js';

/** The contracts a detail view asked for, per owner (page memory). The next run reads them first and forgets them. */
const wanted = new Map<number, Set<number>>();

/** The engine's queueDueNow, taken from the last run of each owner (a run exists before any detail can be opened: the job is due at the start). */
const wakers = new Map<number, RunContext['queueDueNow']>();

/**
 * A contract detail opened: remember the contract so the next run reads it first, and make the job due now (`queueDueNow`, normal class). The run is
 * NOT user-asked: it stays under the own error guard, so a flood of details that answer 404 cannot trip the broker's error budget.
 */
export function wantContractItems(owner: number, contractId: number): void {
  let set = wanted.get(owner);
  if (!set) { set = new Set(); wanted.set(owner, set); }
  set.add(contractId);
  void wakers.get(owner)?.('contract_items', owner, owner)?.catch(() => undefined);
}

/** 403 and 404 on one contract's items are that contract's answer (state `gone`), not a failure of the plugin: they stay out of the error guard. 5xx and timeouts still count. */
const ITEMS_ANSWERS: readonly number[] = [403, 404];

/**
 * After this many `gone` answers in a row the run stops and the next one starts a minute later: a backlog of unreadable contracts (a migrated store, a
 * corporation's list) is worked off at about this many per minute, well under the host broker's error budget that all of the plugin's calls share.
 */
const GONE_STREAK_MAX = 5;
const GONE_PAUSE_MS = 60_000;

/**
 * Until when a streak of `gone` answers keeps the run to the contracts the user asked for (a detail opened wakes the job early): GONE_STREAK_MAX tries
 * marked `gone` within the last GONE_PAUSE_MS. Read from the store (the tries are stored), so a restart or a wake-up cannot skip it. 0: not cooling.
 */
async function coolUntilOf(ctx: RunContext, now: number): Promise<number> {
  const rows = (await ctx.store.all(contractGoneTriesQuery(ctx.job.ownerCharId, now - GONE_PAUSE_MS, GONE_STREAK_MAX))).rows;
  return rows.length >= GONE_STREAK_MAX ? Number(rows[GONE_STREAK_MAX - 1]![0]) + GONE_PAUSE_MS : 0;
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

/** The items of an answer, or null when the body is not an array of well-formed items. */
function itemsOf(body: unknown): EsiContractItem[] | null {
  if (!Array.isArray(body)) return null;
  const out: EsiContractItem[] = [];
  for (const x of body) {
    const r = x as Record<string, unknown> | null;
    if (typeof r !== 'object' || r === null || !isInt(r.record_id) || !isInt(r.type_id) || !isInt(r.quantity) || typeof r.is_included !== 'boolean') return null;
    out.push({
      recordId: r.record_id, typeId: r.type_id, quantity: r.quantity, isIncluded: r.is_included,
      isSingleton: typeof r.is_singleton === 'boolean' ? r.is_singleton : null, rawQuantity: isInt(r.raw_quantity) ? r.raw_quantity : null,
    });
  }
  return out;
}

interface Plan { holderOf: Map<number, number>; ids: number[]; nextDueAt: number | null }

/** The candidates, the tries counted in the window and the wanted contracts, through the pacer. */
async function plan(ctx: RunContext, now: number): Promise<Plan> {
  const owner = ctx.job.ownerCharId;
  const cands = (await ctx.store.all(contractItemCandidatesQuery(owner, now))).rows;
  const tried = (await ctx.store.all(contractTriedQuery(owner, now - PACE_WINDOW_MS))).rows;
  const candidates: ContractCand[] = cands.map(r => ({
    contractId: Number(r[0]), holderId: Number(r[1]), type: String(r[2]), status: String(r[3]), issuedByOwner: r[4] === owner, issuedAt: r[5] === null ? null : Number(r[5]), forCorporation: Number(r[6]) === 1,
  }));
  const picked = pickContracts({ candidates, triedAt: tried.map(r => Number(r[2])), wanted: [...(wanted.get(owner) ?? [])], now });
  return { holderOf: new Map(candidates.map(c => [c.contractId, c.holderId] as const)), ...picked };
}

async function run(ctx: RunContext): Promise<RunResult> {
  const owner = ctx.job.ownerCharId;
  wakers.set(owner, ctx.queueDueNow);
  const first = await plan(ctx, ctx.clock.now());
  if (await coolUntilOf(ctx, ctx.clock.now()) > ctx.clock.now()) first.ids = first.ids.filter(id => wanted.get(owner)?.has(id) === true); // cooling: only what the user opened
  let goneRun = 0;
  for (const id of first.ids) {
    if (ctx.shouldAbort()) return { status: 'aborted' };
    const holder = first.holderOf.get(id) ?? owner;
    const r = await getPatiently(ctx, { characterId: owner, path: contractItemsPath(owner, id) }, { assetPage: false, answers: ITEMS_ANSWERS });
    const o = r.outcome;
    const now = ctx.clock.now();
    if (ctx.shouldAbort()) return { status: 'aborted' }; // an owner removed during the call: nothing is written for it
    let batch: WriteBatch | null = null;
    if (!(o.kind === 'http' && (o.status === 403 || o.status === 404))) goneRun = 0;
    if (o.kind === 'ok') {
      const items = itemsOf(r.body);
      const b = items
        ? contractItemsReplace(owner, holder, id, items, o.fetchedAt)
        : contractItemsFailed(owner, holder, id, { state: 'error', note: 'malformed answer', retryAt: now + RETRY_MS, now });
      batch = b;
    } else if (o.kind === 'http' && (o.status === 403 || o.status === 404)) {
      goneRun++;
      const b = contractItemsFailed(owner, holder, id, { state: 'gone', note: o.status === 403 ? 'refused' : `ESI error ${o.status}`, retryAt: null, now });
      batch = b;
    } else if ((o.kind === 'http' && o.status >= 500) || (o.kind === 'reject' && o.code === 'timeout')) {
      const note = o.kind === 'http' ? `ESI error ${o.status}` : 'timeout';
      const b = contractItemsFailed(owner, holder, id, { state: 'error', note, retryAt: now + RETRY_MS, now });
      batch = b;
    } else if (o.kind === 'http' && o.status >= 400 && o.status < 500 && o.status !== 420 && o.status !== 429) {
      // 400, 401, 422, ...: this contract only is marked, the others go on (a 420 and a 429 end the run below)
      const b = contractItemsFailed(owner, holder, id, { state: 'error', note: `ESI error ${o.status}`, retryAt: now + RETRY_MS, now });
      batch = b;
    } else {
      return { status: 'failed', outcome: o }; // 420, rate_limited, unavailable, not_permitted, ...: the engine's error rules end the run
    }
    if (batch) {
      // A store error on one contract marks that contract `error` with a retry (best effort) and the run goes on with the others.
      try { await ctx.store.write(batch.name, batch.statements); } catch {
        const f = contractItemsFailed(owner, holder, id, { state: 'error', note: 'store error', retryAt: now + RETRY_MS, now });
        try { await ctx.store.write(f.name, f.statements); } catch { /* the contract stays as it was and is asked again at the next run */ }
      }
    }
    wanted.get(owner)?.delete(id);
    if (goneRun >= GONE_STREAK_MAX) break;
  }
  const end = ctx.clock.now();
  const next = await plan(ctx, end);
  for (const w of wanted.get(owner) ?? []) if (!next.holderOf.has(w)) wanted.get(owner)!.delete(w); // read, gone or not a candidate: forgotten
  const retry = (await ctx.store.all(contractRetryAtQuery(owner, end))).rows[0]?.[0];
  // Candidates with room in the window: look again at once. Candidates and a full window: when the oldest counted try leaves it (ids are empty then).
  const cool = await coolUntilOf(ctx, end);
  const pace = next.ids.length > 0 ? end : next.nextDueAt;
  const times = [cool > end && (pace === null || pace < cool) ? cool : pace, typeof retry === 'number' ? retry : null].filter((t): t is number => t !== null);
  const at = times.length > 0 ? Math.min(...times) : end + 24 * 3_600_000; // nothing to read: the contracts run wakes the job when it stores a new one
  return { status: 'ok', fetchedAt: end, nextDueAt: at > end ? at + jitterMs(ctx.rand) : at };
}

export { contractItemsPath };
export const contractItemsRunner: Runner = { kind: 'contract_items', timerS: null, scope: 'character', subjectOf: o => o, run };
