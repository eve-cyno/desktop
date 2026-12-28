// ESI call wrapper: every call goes through the call gate, every answer or rejection becomes one Outcome,
// and the outcome feeds the own error guard and the plugin-wide pause. Runners never touch EsiPort directly.
import type { Clock, EsiMeta, EsiPort, LookupKind } from '../ports.js';
import { RATE_SHARE_MESSAGE, classify, isHostLimit, isShareWait, type Outcome, type RejectCode } from '../logic/backoff.js';
import { pageErrorAction } from '../logic/pages.js';
import type { ErrorGuard, PluginPause } from '../logic/guard.js';
import type { CallGate, CallKind } from '../logic/scheduler.js';

/** What a call came to. `status` and `body` are set when ESI answered (also for a status >= 400); `meta` only for `get`. */
export interface EsiCall<B = unknown> {
  outcome: Outcome; status: number | null; body: B | null; meta: EsiMeta | null;
  /** Asset pages only: how many share refusals were waited out before this answer. */
  shareWaits?: number;
}

/**
 * The rules of one caller for when a call may start (Pause, plugin pause, own guard, abort), asked before EVERY attempt:
 * the first one, a share retry, and a call that waited at the gate. Returns the ms to wait (0: the call may start) and throws when the call
 * must be abandoned (the engine's RunAborted). Must not block or wait itself.
 */
export type CallStops = () => number;

export interface EsiClientDeps {
  esi: EsiPort; gate: CallGate; guard: ErrorGuard; pause: PluginPause; clock: Clock;
  /** Random source for the pause ladder jitter; Math.random by default. */
  rand?: () => number;
}

/** Upper bound of the random part added to every share wait (ms): waiters of one run do not wake in lock-step. */
export const SHARE_JITTER_MS = 100;

const REJECT_CODES: readonly RejectCode[] = ['not_permitted', 'bad_params', 'not_found', 'unavailable', 'timeout', 'rate_limited', 'internal'];

/**
 * True for the rejection a runner sees when the broker's per-plugin rate share refused a call, or the host's own call limit did (isHostLimit):
 * the runners of names, structures and prices answer it with a 1 s wait and the same work again, never with an error row or a failure count.
 */
export function isShareRefusal(e: unknown): boolean {
  const x = e as { code?: unknown; message?: unknown } | null;
  return x?.code === 'rate_limited' && (x.message === RATE_SHARE_MESSAGE || (typeof x.message === 'string' && isHostLimit(x.message)));
}

// Every ESI path goes without a trailing slash: the broker refuses `/characters/1/assets/` as bad_params (cynod broker.go, Broker.get), on the first try.
/** Query keys the broker allow-list accepts: only `page`, only on the assets route. */
export const assetsPath = (characterId: number): string => `/characters/${characterId}/assets`;
export const ordersHistoryPath = (characterId: number): string => `/characters/${characterId}/orders/history`;
/** Contract items take no query (cynod broker queries.go allows none). */
export const contractItemsPath = (characterId: number, contractId: number): string => `/characters/${characterId}/contracts/${contractId}/items`;
export const structurePath = (structureId: number): string => `/universe/structures/${structureId}`;
export const PRICES_PATH = '/markets/prices';
/** The shapes of those paths, for the code that must tell a call by its path. */
export const STRUCTURE_PATH = /^\/universe\/structures\/\d+$/;
export const ASSETS_PATH = /^\/(characters|corporations)\/\d+\/assets$/;
/** A corporation route: a 403 there is the role missing, an expected answer for the own guard. */
export const CORP_PATH = /^\/corporations\/\d+\//;
export const corpAssetsPath = (corporationId: number): string => `/corporations/${corporationId}/assets`;

/**
 * Options of one asset page call. `mayNotExist`: the page may lie past the end of the list (the count probe, or a page past the stored count while
 * no fresh page named the count, sync/assets-run.ts): its 404 is an answer about the list, not an error for the own guard. ESI counts it all the same.
 */
export interface PageCallOptions {
  mayNotExist?: boolean;
  /** Read the pages of this corporation's assets (the corporations assets route) instead of the character's; `characterId` is the reader. */
  corporationId?: number;
}
/** What a corporation call is: a 403 is the answer for a missing role, kept out of the own guard. */
export const CORP_CALL: CallKind = { assetPage: false, answers: [403] };

/** A page waiting for the rate share of its character. `wake` is set while it waits for its turn at the head of the queue. */
interface ShareTicket { wake: (() => void) | null }

function joinQueue(q: ShareTicket[]): ShareTicket {
  const t: ShareTicket = { wake: null };
  q.push(t);
  return t;
}

/** Resolves once `t` is the head of the queue. */
async function turnOf(q: ShareTicket[], t: ShareTicket): Promise<void> {
  while (q[0] !== t) await new Promise<void>(resolve => { t.wake = resolve; });
}

/** Removes `t` and hands the head place to the next waiter. */
function leaveQueue(q: ShareTicket[], t: ShareTicket): void {
  const i = q.indexOf(t);
  if (i < 0) return;
  q.splice(i, 1);
  if (i === 0) { const next = q[0]; const wake = next?.wake; if (next) next.wake = null; wake?.(); }
}

export class EsiClient {
  private readonly waiters: { call: CallKind; wake: () => void }[] = [];
  /** Pages waiting for the rate share, per character, in the order of their first refusal. */
  private readonly shareQueues = new Map<number, ShareTicket[]>();
  private readonly rand: () => number;

  constructor(private readonly d: EsiClientDeps) { this.rand = d.rand ?? Math.random; }

  /**
   * One page of /characters/{id}/assets. A refusal by the per-plugin rate share is waited out and the SAME page asked again (bounded).
   *
   * The wait is fair. The share refills one credit a second, so with several pages waiting each retry competes for the one credit that is due.
   * Left alone, workers that retry at the same instants let one page lose again and again (64 cached pages on Sync now: SHARE_RETRY_MAX refusals
   * in a row). So the pages waiting for the share of a character queue up (first refusal first), and only the head asks again; a call that arrives
   * while others wait queues behind them. Each wait gets a small random part from the injected source, so the retries do not run in lock-step.
   * A refusal keeps the place in the queue; SHARE_RETRY_MAX counts the refusals of this page only, not the time spent waiting for the turn.
   */
  async assetsPage(characterId: number, page: number, stops?: CallStops, opts: PageCallOptions = {}): Promise<EsiCall> {
    const queue = this.shareQueue(characterId);
    let ticket: ShareTicket | null = null;
    try {
      for (let attempt = 0; ; attempt++) {
        if (ticket === null && queue.length > 0) ticket = joinQueue(queue);
        if (ticket !== null) await turnOf(queue, ticket);
        // Every attempt, a retry too, goes through `get` and so through the stops: a Pause, a stop or a plugin pause that came up during the share wait is seen here.
        const path = opts.corporationId !== undefined ? corpAssetsPath(opts.corporationId) : assetsPath(characterId);
        const call: CallKind = opts.corporationId !== undefined ? { assetPage: true, answers: [403] } : { assetPage: true };
        const r = await this.request({ characterId, path, query: { page } }, call, stops, opts.mayNotExist === true);
        const act = pageErrorAction(r.outcome, attempt);
        if (act.action === 'fail') return { ...r, shareWaits: attempt };
        ticket ??= joinQueue(queue);
        await this.sleep(act.waitMs + Math.floor(this.rand() * SHARE_JITTER_MS));
      }
    } finally {
      if (ticket !== null) leaveQueue(queue, ticket);
    }
  }

  private shareQueue(characterId: number): ShareTicket[] {
    let q = this.shareQueues.get(characterId);
    if (!q) { q = []; this.shareQueues.set(characterId, q); }
    return q;
  }

  structure(characterId: number, structureId: number, stops?: CallStops): Promise<EsiCall> {
    return this.get({ characterId, path: structurePath(structureId) }, { assetPage: false }, stops);
  }

  /** The public price book; `characterId` is only the identity the host call needs. */
  prices(characterId: number, stops?: CallStops): Promise<EsiCall> {
    return this.get({ characterId, path: PRICES_PATH }, { assetPage: false }, stops);
  }

  /** `stops`: the caller's rules for when a call may start (see CallStops); checked before the permit and again once it is held. */
  get(
    p: { characterId: number; path: string; query?: Record<string, string | number | boolean> }, call: CallKind = { assetPage: false }, stops?: CallStops,
  ): Promise<EsiCall> {
    return this.request(p, call, stops, false);
  }

  /** `notFoundOk`: a 404 is an answer, kept out of the own guard (PageCallOptions.mayNotExist). `call.answers`: the statuses the caller reads as per-call answers, kept out too. */
  private async request(
    p: { characterId: number; path: string; query?: Record<string, string | number | boolean> }, call: CallKind, stops: CallStops | undefined, notFoundOk: boolean,
  ): Promise<EsiCall> {
    await this.acquireClear(call, stops);
    try {
      const r = await this.d.esi.get(p);
      const now = this.d.clock.now();
      const meta: EsiMeta = { pages: r.pages, lastModified: r.lastModified, etag: r.etag, expiresAt: r.expiresAt, fromCache: r.fromCache };
      const outcome: Outcome = r.status >= 400
        ? { kind: 'http', status: r.status, ...(STRUCTURE_PATH.test(p.path) ? { structure: true } : {}), ...(CORP_PATH.test(p.path) ? { corp: true } : {}) }
        : { kind: 'ok', fetchedAt: now, expiresAt: r.expiresAt };
      if (!((notFoundOk && r.status === 404) || call.answers?.includes(r.status) === true)) this.feed(outcome);
      return { outcome, status: r.status, body: r.body, meta };
    } catch (e) {
      return this.rejected(e);
    } finally {
      this.release(call);
    }
  }

  async lookup(p: { kind: LookupKind; characterId: number; ids: number[] }, stops?: CallStops): Promise<EsiCall> {
    const call: CallKind = { assetPage: false };
    await this.acquireClear(call, stops);
    try {
      const r = await this.d.esi.lookup(p);
      const outcome: Outcome = r.status >= 400 ? { kind: 'http', status: r.status } : { kind: 'ok', fetchedAt: this.d.clock.now(), expiresAt: null };
      this.feed(outcome);
      return { outcome, status: r.status, body: r.body, meta: null };
    } catch (e) {
      return this.rejected(e);
    } finally {
      this.release(call);
    }
  }

  private rejected(e: unknown): EsiCall {
    const code = (e as { code?: unknown } | null)?.code;
    const outcome: Outcome = {
      kind: 'reject',
      code: REJECT_CODES.includes(code as RejectCode) ? (code as RejectCode) : 'internal',
      message: rejectionMessage(e),
    };
    this.feed(outcome);
    return { outcome, status: null, body: null, meta: null };
  }

  /** Guard and pause bookkeeping. The decision table (classify) is the one source of what counts. */
  private feed(outcome: Outcome): void {
    const now = this.d.clock.now();
    if (outcome.kind === 'ok') { this.d.pause.onSuccess(); return; }
    if (isShareWait(outcome)) return; // a share refusal is neither an error nor a pause
    const dec = classify(outcome, { kind: 'assets', timerS: 3600 }, 0, { now, rand: () => 0 });
    if (dec.guard) this.d.guard.recordFailure(now);
    if (outcome.kind === 'http' && outcome.status === 420) this.d.pause.on420(now);
    else if (outcome.kind === 'reject' && outcome.code === 'rate_limited') this.d.pause.onRateLimited(now, this.rand);
  }

  /**
   * Waits until `stops` allow a call, takes the gate permit, and asks `stops` again: the permit may have waited in the queue while a pause opened
   * (feed() sets the pause of a 420 before it releases the permit that wakes the next call). If the stops now say wait, the permit goes back.
   * The first check and the permit are taken in one synchronous step when nothing blocks, so the engine's reservation (makeCalls) stays exact.
   */
  private async acquireClear(call: CallKind, stops?: CallStops): Promise<void> {
    if (!stops) return this.acquire(call);
    for (;;) {
      let ms = stops();
      if (ms <= 0) {
        await this.acquire(call);
        try { ms = stops(); } catch (e) { this.release(call); throw e; }
        if (ms <= 0) return;
        this.release(call);
      }
      await this.sleep(ms);
    }
  }

  private acquire(call: CallKind): Promise<void> {
    if (this.d.gate.tryAcquire(call)) return Promise.resolve();
    return new Promise(resolve => { this.waiters.push({ call, wake: resolve }); });
  }

  private release(call: CallKind): void {
    this.d.gate.release(call);
    // First come, first served; a waiter whose own permit class is full is skipped, not blocking the others.
    for (let i = 0; i < this.waiters.length; ) {
      const w = this.waiters[i]!;
      if (this.d.gate.tryAcquire(w.call)) { this.waiters.splice(i, 1); w.wake(); } else i++;
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => { this.d.clock.setTimeout(() => resolve(), ms); });
  }
}

/** The text of a rejection. The host RPC hands a plain `{ code, message }` object, not an Error: String() of it is "[object Object]". */
function rejectionMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  const x = e as { message?: unknown; code?: unknown } | null;
  if (typeof x?.message === 'string') return x.message;
  if (typeof x?.code === 'string') return x.code;
  return typeof e === 'string' ? e : 'internal error';
}
