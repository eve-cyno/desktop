// Runner registry: kind -> Runner. One registration line per runner in builtinRunners().
// This file also holds the runner contract (RunContext, RunResult) and the adapters that fit the existing names, structures and prices runners to it.
import type { Clock, EsiPort } from '../ports.js';
import { isStoreFault, type Store } from '../store/store.js';
import { classify, type JobState, type Outcome, type RejectCode } from '../logic/backoff.js';
import { jitterMs, nextDueAfterSuccess, type JobKind } from '../logic/scheduler.js';
import { candidates, type LookupWindow } from '../logic/structures.js';
import { runNames } from './names-run.js';
import { loadRoots, loadStructureRows, lookupStructure, seedLookupWindow } from './structures-run.js';
import { runPrices } from './prices-run.js';
import { assetsRunner } from './assets-run.js';
import { journalRunner, transactionsRunner, walletRunner } from './wallet-run.js';
import { contractsRunner, jobsRunner, ordersRunner } from './market-run.js';
import { ordersHistoryRunner } from './orders-history-run.js';
import { contractItemsRunner } from './contract-items-run.js';
import { entityNamesRunner, queuesNames } from './entity-names-run.js';
import { corpRunners } from './corp-run.js';
import { stationBookRunner } from './stationbook-run.js';
import { blueprintRunners } from './blueprints-run.js';
import type { EsiClient } from './esi.js';
import type { EventBus, JobId } from './events.js';

/** The persisted `sync_state` row of a job (a `prices` job gets the same shape from `price_book`). */
export interface SyncRow {
  ownerCharId: number; kind: JobKind; subjectId: number; state: JobState;
  nextDueAt: number; lastOkAt: number | null; lastTryAt: number | null; dataAsOf: number | null; etag: string | null;
  pages: number | null; cursor: number | null; errorCode: string | null; errorNote: string | null; fails: number;
}

/** Item data a runner needs, decoded once from the packs. */
export interface PackIndex {
  shipOrContainer: ReadonlySet<number>;
  npcStations: ReadonlySet<number>;
  systems: ReadonlySet<number>;
  typeNameOf(typeId: number): string;
}

/**
 * The engine's per-session structure state: the 5-per-60 s window and the (character, structure) 403 set of the name lookups, and `market`: the
 * structure-market 403s of the station-book runner (MARKET_DENY_PER_WINDOW in DENY_WINDOW_MS). `seeded` and `market.seeded` are set by each window's
 * first use in the session, which records what the store says was asked inside the broker's window (a restart does not empty the broker's window): the
 * lookups of the `structure` rows (seedLookupWindow) and the 403s of the block rows (stationbook-run.ts marketWindow).
 */
export interface StructureSession {
  window: LookupWindow; seeded: Promise<void> | null; forbidden: Set<string>; market: { window: LookupWindow; seeded: Promise<void> | null };
}

/** Thrown by a gated call when the run must stop: Pause, engine stop, or the owner left. The engine maps it to `aborted`. */
export class RunAborted extends Error {
  constructor(message = 'run aborted') { super(message); this.name = 'RunAborted'; }
}

export type EsiCalls = Pick<EsiClient, 'assetsPage' | 'structure' | 'prices' | 'get' | 'lookup'>;

export interface RunContext {
  job: JobId;
  /** The job was started by Sync now or Try again (its calls may go on during the own guard). */
  userAsked: boolean;
  /** The persisted row when the run started. */
  row: SyncRow;
  store: Store;
  /** Calls through the gate and the guard; each waits out a plugin pause and throws RunAborted when the run must stop. Outcomes, not throws. */
  esi: EsiCalls;
  /** The same calls as an EsiPort: an answer with status >= 400 is returned, a rejection of the host is thrown. For the existing runners. */
  esiPort: EsiPort;
  clock: Clock;
  rand: () => number;
  events: EventBus;
  /** `characters.list()` ids in host order. */
  characters: readonly number[];
  pack(): Promise<PackIndex>;
  structures: StructureSession;
  /** True once Pause is on, the engine stopped, or the owner left. Runners check it between pages. */
  shouldAbort(): boolean;
  /** Resolves when a call may start now; throws RunAborted when the run must stop. */
  waitForCalls(): Promise<void>;
  /** Makes another job due now (asset swap queues `asset_names` and `structures`). Persists and updates the engine. */
  queueDueNow(kind: JobKind, ownerCharId: number, subjectId: number): Promise<void>;
  /** The plugin holds the corporation scopes now (false: only the `always` kinds run). Absent: on. */
  corporationsOn?: boolean;
}

export type RunResult =
  | {
      status: 'ok';
      /** The runner wrote the row itself (swap, unchanged skip, prices.replace); the engine only does the side effects. */
      persisted?: boolean;
      /** Clock time at which the first answer arrived. Default: the time the run ended. */
      fetchedAt?: number;
      expiresAt?: number | null;
      /** Overrides the timer rule. Required for kinds without a timer (else 24 h). */
      nextDueAt?: number;
      /** `sync_state.cursor` and `pages` (first-sync progress), engine-persisted runs only. */
      cursor?: number | null;
      pages?: number | null;
      /** Asset run: page 1 came from cache or the list was unchanged (cycle `Up to date`). */
      upToDate?: boolean;
    }
  | {
      status: 'failed';
      outcome: Outcome;
      persisted?: boolean;
      /** The state the runner persisted (for the attention event) when `persisted`. */
      state?: JobState;
      note?: string | null;
    }
  | { status: 'aborted' };

export interface Runner {
  kind: JobKind;
  /** Seconds; null: no fixed timer (the runner or the engine's default sets nextDueAt). */
  timerS: number | null;
  /** 'character': a `sync_state` row per character; 'local': one job for the plugin (`prices`, state in `price_book`). */
  scope: 'character' | 'local';
  subjectOf(ownerCharId: number): number;
  /** At most one job of this kind runs at a time (the structure queue is one queue for the plugin). */
  exclusive?: boolean;
  /**
   * A corporation kind. The engine makes and runs its rows only while `EngineDeps.corporations()` says the plugin holds the corporation scopes; with it off the
   * kind does not exist (no row, no probe, no call). `lazy`: the engine does not seed the row per character at Start; the reader's reconcile (sync/corp-run.ts) creates
   * it, once the character's corporation and roles are known, with the corporation id as `subject_id`.
   */
  /**
   * `always`: the kind also runs while the grant is off, on a host that answers the grant question (`EngineDeps.corporations`): `char_public`, the one public call per character per day
   * that lets the scope menu list the corporations as off. Its reconcile waits for the grant.
   */
  corp?: { lazy: boolean; always?: boolean };
  /** A kind of an optional scope group (`blueprints`): a character without the group answers `scope_missing`, the normal state, so the engine raises no attention event for it. */
  optionalScope?: true;
  run(ctx: RunContext): Promise<RunResult>;
}

const HOUR = 3_600_000;
const REJECT_CODES: readonly RejectCode[] = ['not_permitted', 'bad_params', 'not_found', 'unavailable', 'timeout', 'rate_limited', 'internal'];

/**
 * What a thrown error means as an outcome: a host rejection keeps its code, an Error with a numeric `status` (names lookup answering 5xx)
 * is an answer, a store error maps `too_large` to `internal`, anything else is `internal`. RunAborted is not an outcome: callers test it first.
 * An error a store threw (isStoreFault) also carries its store code as `store`, so the engine tells a store failure from a call answer.
 */
export function outcomeOfError(e: unknown): Outcome {
  const x = e as { code?: unknown; status?: unknown; message?: unknown } | null;
  const message = typeof x?.message === 'string' ? x.message : String(e);
  if (typeof x?.status === 'number') return { kind: 'http', status: x.status };
  const store = isStoreFault(e) ? { store: storeCode(e) } : {};
  if (REJECT_CODES.includes(x?.code as RejectCode)) return { kind: 'reject', code: x!.code as RejectCode, message, ...store };
  return { kind: 'reject', code: 'internal', message, ...store };
}

/**
 * The store's error code for `error_code` (the Sync details and database banners read it). A refusal of the host's call limit that outlasted the pacer's retries is `busy`
 * (the store was busy, nothing failed inside EVE-Cyno); anything else unknown is `internal`.
 */
export function storeCode(e: unknown): string {
  const c = (e as { code?: unknown } | null)?.code;
  if (c === 'rate_limited') return 'busy';
  return c === 'too_large' || c === 'unavailable' || c === 'bad_params' || c === 'timeout' || c === 'internal' ? c : 'internal';
}

// ---- asset_names (6.6)
export const namesRunner: Runner = {
  kind: 'asset_names', timerS: null, scope: 'character', subjectOf: o => o,
  async run(ctx) {
    const pack = await ctx.pack();
    const { ownerCharId, subjectId } = ctx.job;
    const now = ctx.clock.now();
    let chain: Promise<unknown> = Promise.resolve();
    const progress = (done: number, total: number): void => {
      ctx.events.emit({ type: 'names', job: ctx.job, done, total });
      // First sync: `Ship and container names: <i> of <m>`; a failed progress write never fails the run.
      chain = chain.then(() => ctx.store.write('names.progress', [{
        sql: "UPDATE sync_state SET cursor = ?1, pages = ?2 WHERE owner_char_id = ?3 AND kind = 'asset_names' AND subject_id = ?4",
        params: [done, total, ownerCharId, subjectId],
      }])).catch(() => undefined);
    };
    await ctx.waitForCalls();
    try {
      await runNames({
        esi: ctx.esiPort, store: ctx.store, characterId: ownerCharId, ownerCharId, holderId: subjectId, now,
        shipOrContainer: pack.shipOrContainer, typeNameOf: pack.typeNameOf, onProgress: progress,
      });
    } finally { await chain; }
    return { status: 'ok', fetchedAt: ctx.clock.now(), nextDueAt: ctx.clock.now() + 24 * HOUR + jitterMs(ctx.rand) };
  },
};

// ---- structures (6.6): one queue for the plugin, drained by whichever character's job runs; the window and the 403 set are the engine's.
// A character in `reauth` (a lost token, learned by any of its kinds) cannot ask either; it is asked again once a call of its own succeeds.
const SCOPE_MISSING_SQL = "SELECT owner_char_id FROM sync_state WHERE kind = 'structures' AND state IN ('scope_missing', 'reauth')";
// The character's state, as the engine writes it when a job fails with a lost token: every kind, retried together in 15 min. Never the row of the
// running structures job (?3 = its owner): an aborted run leaves it alone, a failed one is recorded by the engine.
const REAUTH_SQL = `UPDATE sync_state SET state = 'reauth', next_due_at = ?1, error_code = 'unavailable'
 WHERE owner_char_id = ?2 AND NOT (owner_char_id = ?3 AND kind = 'structures' AND subject_id = 0)`;
const TOKEN_LOST = /re-authorization needed/;

export const structuresRunner: Runner = {
  kind: 'structures', timerS: null, scope: 'character', subjectOf: () => 0, exclusive: true,
  async run(ctx) {
    // A lost token of an asker is the character's state, not a fact about the structure: lookupStructure writes no row for it, so it is noted here.
    const lost = new Set<number>();
    const owner = ctx.job.ownerCharId;
    /** Every kind of the characters whose token was lost; `skipOwner`: the engine records the job's own character when the run fails with it. */
    const record = async (skipOwner: boolean): Promise<void> => {
      for (const c of lost) {
        if (skipOwner && c === owner) continue;
        await ctx.store.write('structures.reauth', [{ sql: REAUTH_SQL, params: [ctx.clock.now() + 15 * 60_000, c, owner] }]);
      }
    };
    let res: RunResult;
    try {
      res = await drainQueue(ctx, lost);
    } catch (e) {
      await record(false); // aborted or failed in a way of its own: the job's row is not ours to write, its other kinds are
      throw e;
    }
    if (res.status === 'aborted') { await record(false); return res; } // an aborted run leaves the job's own row alone
    await record(true);
    // The job's own token is lost: the run fails as `reauth`, which the engine records for the job and fans out to its other kinds.
    if (lost.has(owner)) return { status: 'failed', outcome: { kind: 'reject', code: 'unavailable', message: 're-authorization needed' } };
    return res;
  },
};

async function drainQueue(ctx: RunContext, lost: Set<number>): Promise<RunResult> {
  const pack = await ctx.pack();
  const owner = ctx.job.ownerCharId;
  const esi: Pick<EsiPort, 'get'> = {
    async get(p) {
      try { return await ctx.esiPort.get(p); } catch (e) {
        const x = e as { code?: unknown; message?: unknown } | null;
        if (x?.code === 'unavailable' && typeof x.message === 'string' && TOKEN_LOST.test(x.message)) lost.add(p.characterId);
        throw e;
      }
    },
  };
  await seedLookupWindow(ctx.store, ctx.structures, ctx.clock.now()); // before the first lookup of the session
  const rows = await loadStructureRows(ctx.store);
  const roots = await loadRoots(ctx.store);
  const scopeMissing = new Set<number>((await ctx.store.all({ name: 'structures.scope', sql: SCOPE_MISSING_SQL, params: [] })).rows.map(r => Number(r[0])));
  const queue = candidates({ roots, npcStations: pack.npcStations, systems: pack.systems, rows, now: ctx.clock.now() });
  let waitUntil: number | null = null;
  for (const structureId of queue) {
    if (ctx.shouldAbort()) return { status: 'aborted' };
    await ctx.waitForCalls();
    const now = ctx.clock.now();
    const r = await lookupStructure({
      esi, store: ctx.store, window: ctx.structures.window, forbiddenSession: ctx.structures.forbidden,
      charOrder: [...ctx.characters], scopeMissing, rows, now,
    }, structureId, owner);
    if (!r.asked) {
      ctx.events.emit({ type: 'places-skip', job: ctx.job, reason: r.reason });
      if (r.reason === 'window') { waitUntil = r.nextAt; break; }
      continue;
    }
    ctx.events.emit({ type: 'places', job: ctx.job, structureId, state: r.effect.row?.state ?? 'scope_missing' });
    if (r.effect.scopeMissing) {
      await ctx.store.write('structures.scope', [{
        sql: "UPDATE sync_state SET state = 'scope_missing', next_due_at = ?1 WHERE owner_char_id = ?2 AND kind = 'structures' AND subject_id = 0",
        params: [now + 15 * 60_000, r.asker],
      }]);
    }
  }
  const now = ctx.clock.now();
  if (waitUntil !== null) return { status: 'ok', fetchedAt: now, nextDueAt: waitUntil };
  // Queue drained: look again when the first wait among the known rows ends (an error row retries in 15 min), else in a day.
  const waits = rows.map(r => r.retryAt).filter(t => t > now);
  return { status: 'ok', fetchedAt: now, nextDueAt: (waits.length > 0 ? Math.min(...waits) : now + 24 * HOUR) + jitterMs(ctx.rand) };
}

// ---- prices (6.6, 7.1): the runner writes price_book itself; the engine only does the side effects.
export const pricesRunner: Runner = {
  kind: 'prices', timerS: 3600, scope: 'local', subjectOf: () => 0,
  async run(ctx) {
    if (ctx.characters[0] === undefined) return { status: 'aborted' };
    let last: Outcome | null = null;
    const esi = {
      async get(p: Parameters<EsiPort['get']>[0]): ReturnType<EsiPort['get']> {
        try {
          const r = await ctx.esiPort.get(p);
          last = r.status >= 400 ? { kind: 'http', status: r.status } : { kind: 'ok', fetchedAt: ctx.clock.now(), expiresAt: r.expiresAt };
          return r;
        } catch (e) { last = outcomeOfError(e); throw e; }
      },
    };
    const info = { kind: 'prices' as const, timerS: 3600 };
    const timerRule = (): number => ctx.clock.now() + 3600_000 + jitterMs(ctx.rand);
    // The book is shared, not one character's: a character whose token is lost or whose scope is missing (reauth, scope_missing) cannot ask,
    // so the next one does. The first success wins; when all fail, the last try is the outcome and the only one recorded.
    const unusable = (): boolean => {
      const o = last as Outcome | null;
      if (!o || o.kind === 'ok') return false;
      const st = classify(o, info, 0, { now: ctx.clock.now(), rand: ctx.rand }).state;
      return st === 'reauth' || st === 'scope_missing';
    };
    let res!: Awaited<ReturnType<typeof runPrices>>;
    for (const [i, characterId] of ctx.characters.entries()) {
      await ctx.waitForCalls(); // before every try: a Pause, a stop, a removed owner or the guard's block set by the try before ends or holds this one
      last = null;
      const more = i < ctx.characters.length - 1;
      res = await runPrices({
        esi, store: ctx.store, characterId, now: ctx.clock.now(), fails: ctx.row.fails,
        nextDueOk: expiresAt => nextDueAfterSuccess({ fetchedAt: ctx.clock.now(), timerS: 3600, expiresAt, rand: ctx.rand }),
        nextDueFail: fails => {
          const o = last as Outcome | null;
          return (o && o.kind !== 'ok' ? classify(o, info, Math.max(0, fails - 1), { now: ctx.clock.now(), rand: ctx.rand }).nextDueAt : null) ?? timerRule();
        },
        skipFail: () => more && unusable(),
      });
      if (res.kind !== 'failed' || !more || !unusable()) break;
    }
    if (res.kind === 'failed') {
      return { status: 'failed', persisted: true, state: 'error', outcome: (last as Outcome | null) ?? { kind: 'reject', code: 'internal' }, note: res.errorCode };
    }
    return { status: 'ok', persisted: true, upToDate: res.kind === 'unchanged' };
  },
};

/** The registry: one line per runner. */
export function builtinRunners(): Runner[] {
  return [
    assetsRunner,
    namesRunner,
    structuresRunner,
    pricesRunner,
    stationBookRunner, 
    walletRunner,
    queuesNames(journalRunner),
    queuesNames(transactionsRunner),
    ordersRunner,
    ordersHistoryRunner,
    jobsRunner,
    ...blueprintRunners(), // sync/blueprints-run.ts (`corp_blueprints` runs only while the plugin holds the corporation scopes)
    queuesNames(contractsRunner),
    contractItemsRunner,
    entityNamesRunner,
    ...corpRunners(), // sync/corp-run.ts; the engine runs them only while the plugin holds the corporation scopes
  ];
}
