// The one public-ESI gateway of the plugin. Every public call (orders, /markets/prices, /industry/systems,
// /universe/systems/{id}, /universe/stations/{id}, /universe/types/{id}) goes through it, so its client buckets stand for the broker's shares.
//   - Two public buckets, chosen by path as the broker does: `orders` (250) for /markets/{region}/orders, `bucket` (20) for the rest. A host before plugin API
//     1.37.0 counts both in one share, so there every public call takes from `bucket`. `orderShare` tells which host it is; until it is known the calls go as on
//     the older host, and the books sent meanwhile are counted in `orders` too.
// The wizard's skill reads (/characters/{id}/skills, an authenticated route) go on lane 1 with a bucket of their own per character
// (src/plan/esi-skills.ts), so they never take a token of the public bucket.
//   - Three lanes, served strictly in order within one bucket: 1 interactive lookups the user waits on, 2 adjusted prices and cost indices,
//     3 depth fill. A job of a lower lane never goes while a job of a higher lane could; one that waits for a token of its bucket lets the jobs of the other
//     buckets go meanwhile, so an empty small bucket never holds the books. Within a lane, first come first served,
//     but a job marked `first` goes before the others of its lane: a structure as Home is one call for all its prices (src/prices/structure.ts), the hub one call per item.
//     It stays a lane-3 job, so the error limits below hold it like a book.
//   - A new job is sent at the end of the synchronous step that queued it (a microtask), so jobs that arrive together are
//     sorted by lane before the first one goes.
//   - A call takes one token before `esi.get` and keeps it: a `fromCache` answer is not refunded, because the broker refunds
//     only a true cache hit (FromCache && !Revalidated, broker.go:416) and EsiResult cannot tell a 304 revalidation apart.
//     Within one page load the client bucket may run below the server's, never above. Refund needs EsiResult.revalidated from the host; a later candidate.
//   - At most MAX_IN_FLIGHT calls are out at once, like the broker's slots (budget.go MaxInFlight): the broker would only queue
//     more, in its own order, and the lane order would be lost there.
//   - A share refusal (SHARE_MESSAGE) empties the bucket of the refused job, so its jobs wait one refill period, and puts the job back at
//     its place in its lane (by arrival): nothing ran, so it goes again. Calls already out when the refusal comes may be refused
//     too (at most MAX_IN_FLIGHT); they go back the same way. The other buckets keep their tokens and their calls. Every other error goes to the caller; its token
//     stays spent. After a reload the client buckets are full and the broker's may not be: this is that case.
//   - Any other rate_limited names no share: the host's own limit of calls a second, which counts every call of the plugin (host/src/hostapi/registry.ts), or
//     ESI asking the app to slow down. The job goes back, no bucket is emptied (250 tokens would take minutes to come back) and the whole gateway waits one period.
//   - `signal` withdraws a job that waits: it rejects with code 'withdrawn' and spends no token. A call already out finishes; one that is refused after the
//     signal does not go again.
//   - The broker's error pause (rate_limited with PausedMessage) is not an empty share: it lasts until the broker's window ends.
//     Every lane-1 and lane-2 job waiting, refused or arriving before the pause ends rejects at once with code 'esi_paused'
//     (the user is waiting, a retry loop would only add refusals); depth jobs (lane 3) go back by arrival, or queue, and the
//     gateway pauses PAUSE_MS. An empty share rejects nothing: lane 1 and 2 wait for the refill.
//   - The broker pauses the whole plugin at 30 failed answers in 60 s. The gateway keeps its own count over FAILED_WINDOW_MS and stops before that:
//     from SLOW_FAILED failures in the window at most 2 depth calls are out at once, from SLOWER_FAILED one; with DEPTH_FAILED_MAX in the window the depth jobs wait until enough have left it, so books that fail leave room for the reads
//     the user waits on; with FAILED_LIMIT lanes 1 and 2 reject with 'esi_paused', as in the broker's own pause. Counted: an answer that is not 2xx or 304,
//     and a call given up after CALL_TIMEOUT_MS (its answer may still fail, and then counts from there). Not counted: a refused structure (the broker counts those
//     apart, facilities/budget.ts) and a call the host threw on (no answer came).
//   - A job may bring its own bucket (`get(lane, params, { bucket })`): an authenticated route the broker counts per character
//     (the structure market, src/prices/structure.ts). Its token comes from that bucket, not from a public one.
//   - A call out longer than CALL_TIMEOUT_MS rejects with code 'esi_timeout' and frees its slot. It is not a broker error: no pause,
//     and its token stays spent. The answer of such a call, if it ever comes, is dropped (the job has settled; inFlight is
//     decremented once, when the race settles).
//   - answered() counts the calls that came back, an answer or an error the caller gets: a re-price waits for its
//     reads while this count moves (project/reprice-prices.ts). A rate refusal put back in its lane is not counted (nothing ran), nor is
//     a call given up after CALL_TIMEOUT_MS (nothing came back), nor a withdrawn one.
//   - dispose() stops the gateway: the wake timer is cleared and every waiting job rejects with code 'gateway_disposed'. A call
//     out at that moment that is refused for the rate (it would have gone again) rejects with 'gateway_disposed' and the refusal
//     as its cause; its answer and every other error reach the caller unchanged.
// Nothing sleeps: waits are timers of the injected Timer, read against the injected Clock.
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { ORDER_BURST, TokenBucket } from './bucket.js';
import type { Clock } from './bucket.js';
import { FAILED_WINDOW_MS } from '../facilities/budget.js';

export type Lane = 1 | 2 | 3;

/** The part of `eveCyno.esi` the gateway calls. */
export interface EsiPort { get(p: EsiGetParams): Promise<EsiResult> }

/** setTimeout and clearTimeout, injected so tests run on a fake clock. */
export interface Timer { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }

/** The broker's MaxInFlight (cynod/internal/broker/budget.go). */
export const MAX_IN_FLIGHT = 4;

/** How long one `esi.get` may stay out before the gateway gives up on it (ms): the call rejects with code 'esi_timeout' and frees its slot. */
export const CALL_TIMEOUT_MS = 20_000;

/** The failed answers in one window past which nothing is sent: with the MAX_IN_FLIGHT calls that may be out it stays under the broker's ErrorBudget (30). */
export const FAILED_LIMIT = 26;
/** The failed answers in one window past which no depth job is sent; above FAILED_MAX (facilities/budget.ts), so a corporation import without the roles never holds the books. */
export const DEPTH_FAILED_MAX = 16;

/** The failed answers in one window from which depth jobs go 2 at a time, and from which one at a time; fewer: MAX_IN_FLIGHT. ESI answers 504 when it is asked too fast. */
export const SLOW_FAILED = 3;
export const SLOWER_FAILED = 8;

/** The first plugin API version whose host counts the region order books in a share of their own (packages/plugin-api, the same name; a value import would not ship). */
export const MARKET_ORDER_SHARE_API = '1.37.0';

/** How long the gateway holds depth jobs after the broker's error pause (ms). */
export const PAUSE_MS = 60_000;

/** Mirrors `PausedMessage` in cynod/internal/broker/budget.go: the message of the rate_limited error a paused plugin gets. */
export const PAUSED_MESSAGE = 'paused after too many ESI errors';

/** The message of the rate_limited error an empty share of the broker gives (budget.go Take), the same for every share. */
export const SHARE_MESSAGE = 'plugin rate share exhausted';

const says = (e: unknown, text: string): boolean => isRateError(e) && String((e as { message?: unknown }).message ?? '').includes(text);

/** True for the broker's error pause (rate_limited with PAUSED_MESSAGE), told from an empty share by its message. */
export function isPausedError(e: unknown): boolean {
  return says(e, PAUSED_MESSAGE);
}

const fail = (code: string, message: string, cause?: unknown): Error =>
  Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { code });

/**
 * True for a rejection that means "refused for a rate, nothing ran". The message tells which: an empty share of the broker (SHARE_MESSAGE), its error pause
 * (PAUSED_MESSAGE), else the host's own limit of calls a second (the method name) or ESI asking to slow down.
 */
export function isRateError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'rate_limited';
}

interface Job { seq: number; lane: Lane; first: boolean; params: EsiGetParams; bucket?: TokenBucket; signal?: AbortSignal; resolve(r: EsiResult): void; reject(e: unknown): void }

/** The route with a share of its own (cynod/internal/broker/queries.go marketOrdersRoute). */
const isOrders = (path: string): boolean => /^\/markets\/\d+\/orders\/?$/.test(path);
const withdrawn = (): Error => fail('withdrawn', 'the call is no longer needed');

/** A refused structure: the broker counts it in a window of its own (StructureDenyBudget). */
const isStructureRefusal = (path: string, status: number): boolean => status === 403 && /^\/(universe|markets)\/structures\//.test(path);

export class EsiGateway {
  private readonly esi: EsiPort;
  private readonly clock: Clock;
  private readonly timer: Timer;
  /** The public calls: all of them on a host without the order-book share, else all but the region order books. */
  readonly bucket: TokenBucket;
  /** The region order books, on a host that counts them apart. */
  readonly orders: TokenBucket;
  private split = false;
  private readonly lanes: [Job[], Job[], Job[]] = [[], [], []];
  private inFlight = 0;
  private depthOut = 0;
  private seq = 0;
  private wake: unknown = null;
  private wakeAt = 0;
  /** When each failed answer of the window came, the oldest first. */
  private failures: number[] = [];
  private pumpQueued = false;
  private disposed = false;
  /** Epoch ms before which no call goes (0: not paused): the broker's error pause, or one period after a refusal that names no share. */
  pausedUntil = 0;
  /** Epoch ms before which new lane-1 and lane-2 jobs reject with 'esi_paused' (the broker's error pause only; 0: none). */
  errorPausedUntil = 0;

  /** `orderShare`: whether the host counts the region order books apart (MARKET_ORDER_SHARE_API); a promise that never settles or rejects is a no. */
  constructor(o: { esi: EsiPort; clock: Clock; timer: Timer; bucket?: TokenBucket; orderShare?: boolean | Promise<boolean> }) {
    this.esi = o.esi;
    this.clock = o.clock;
    this.timer = o.timer;
    this.bucket = o.bucket ?? new TokenBucket(o.clock);
    this.orders = new TokenBucket(o.clock, { capacity: ORDER_BURST });
    if (o.orderShare instanceof Promise) o.orderShare.then((yes) => { this.split = yes; this.pump(); }, () => undefined);
    else this.split = o.orderShare === true;
  }

  /**
   * Queues one call in `lane`; resolves with the broker's answer or rejects with its error. `o.bucket`: the job's own bucket (a
   * per-character route), used instead of the public one. `o.first`: before the jobs of its lane that are not marked so. `o.signal`: withdraws the call while
   * it waits (code 'withdrawn').
   */
  get(lane: Lane, params: EsiGetParams, o: { bucket?: TokenBucket; first?: boolean; signal?: AbortSignal } = {}): Promise<EsiResult> {
    if (lane !== 1 && lane !== 2 && lane !== 3) return Promise.reject(new RangeError('lane must be 1, 2 or 3'));
    if (this.disposed) return Promise.reject(fail('gateway_disposed', 'the gateway is disposed'));
    if (lane !== 3 && this.clock.now() < this.errorPausedUntil) return Promise.reject(fail('esi_paused', PAUSED_MESSAGE));
    const { signal } = o;
    if (signal?.aborted) return Promise.reject(withdrawn());
    let gone: (() => void) | undefined;
    const answer = new Promise<EsiResult>((resolve, reject) => {
      const job: Job = { seq: this.seq++, lane, first: o.first === true, params, ...(o.bucket ? { bucket: o.bucket } : {}), ...(signal ? { signal } : {}), resolve, reject };
      gone = () => {
        const q = this.lanes[lane - 1], at = q.indexOf(job);
        if (at >= 0) { q.splice(at, 1); reject(withdrawn()); }
      };
      signal?.addEventListener('abort', gone);
      this.place(job);
      this.soon();
    });
    return signal ? answer.finally(() => { signal.removeEventListener('abort', gone!); }) : answer;
  }

  private answers = 0;

  /** Calls that came back so far, an answer or an error passed to the caller; monotonic. Plugin-internal (a re-price's progress). */
  answered(): number {
    return this.answers;
  }

  /** Jobs waiting (not sent yet), in all lanes or in one. */
  waiting(lane?: Lane): number {
    return lane ? this.lanes[lane - 1].length : this.lanes[0].length + this.lanes[1].length + this.lanes[2].length;
  }

  /** The 20 s timers of the calls out now, so dispose can clear them. */
  private readonly callTimers = new Set<unknown>();

  /** Stops the gateway: clears the wake timer and the call timers and rejects every waiting job. Calls already out settle on their own (an answer or an error of the broker; none is timed out any more). */
  dispose(): void {
    this.disposed = true;
    for (const h of this.callTimers) this.timer.clear(h);
    this.callTimers.clear();
    if (this.wake !== null) { this.timer.clear(this.wake); this.wake = null; }
    this.rejectWaiting([1, 2, 3], () => fail('gateway_disposed', 'the gateway is disposed'));
  }

  private rejectWaiting(lanes: Lane[], err: () => Error): void {
    for (const l of lanes) for (const j of this.lanes[l - 1].splice(0)) j.reject(err());
  }

  /** Pumps once the current synchronous step ends, so jobs queued together are sorted by lane before any goes. */
  private soon(): void {
    if (this.pumpQueued) return;
    this.pumpQueued = true;
    queueMicrotask(() => { this.pumpQueued = false; this.pump(); });
  }

  /** The ms until fewer than `max` failed answers are in the window; 0 when that is so now. A failure ahead of a clock that jumped back counts from now. */
  private failedWait(max: number): number {
    const now = this.clock.now();
    this.failures = this.failures.map((t) => Math.min(t, now)).filter((t) => t > now - FAILED_WINDOW_MS);
    const over = this.failures.length - max;
    return over < 0 ? 0 : this.failures[over]! + FAILED_WINDOW_MS - now;
  }

  private schedule(ms: number): void {
    const at = this.clock.now() + ms;
    if (this.wake !== null) {
      if (this.wakeAt <= at) return; // the pending wake-up pumps and schedules again
      this.timer.clear(this.wake);
    }
    this.wakeAt = at;
    this.wake = this.timer.set(() => { this.wake = null; this.pump(); }, ms);
  }

  private bucketOf(job: Job): TokenBucket {
    return job.bucket ?? (this.split && isOrders(job.params.path) ? this.orders : this.bucket);
  }

  /** How many depth calls may be out now: fewer while books fail. */
  private depthMax(): number {
    return this.failedWait(SLOW_FAILED) === 0 ? MAX_IN_FLIGHT : this.failedWait(SLOWER_FAILED) === 0 ? 2 : 1;
  }

  private pump(): void {
    if (this.disposed) return;
    while (this.waiting() > 0 && this.inFlight < MAX_IN_FLIGHT) {
      const now = this.clock.now();
      if (now < this.pausedUntil) { this.schedule(this.pausedUntil - now); return; }
      const job = this.next();
      if (job === null) return;
      const bucket = this.bucketOf(job);
      bucket.take();
      // Before the host's version is known: the server may count this one in the order-book share.
      if (!this.split && bucket === this.bucket && isOrders(job.params.path)) this.orders.take();
      const q = this.lanes[job.lane - 1];
      q.splice(q.indexOf(job), 1);
      this.send(job);
    }
  }

  /** The first waiting job that may go now, by lane and place; one whose bucket is dry is passed over. Null: none, and the wake-up for the soonest is set. */
  private next(): Job | null {
    const dry = new Set<TokenBucket>();
    for (const q of this.lanes) {
      if (q.length === 0) continue;
      const depth = q === this.lanes[2];
      const held = this.failedWait(depth ? DEPTH_FAILED_MAX : FAILED_LIMIT);
      if (held > 0 && !depth) { this.rejectWaiting([1, 2], () => fail('esi_paused', PAUSED_MESSAGE)); continue; }
      if (held > 0) { this.schedule(held); continue; }
      if (depth && this.depthOut >= this.depthMax()) continue; // the next answer pumps again
      for (const job of q) {
        const bucket = this.bucketOf(job);
        if (dry.has(bucket)) continue;
        if (bucket.tokens() > 0) return job;
        dry.add(bucket);
        this.schedule(bucket.msUntilToken());
      }
    }
    return null;
  }

  /** Puts a job, new or refused, at its place in its lane: the ones marked `first`, then the others, each by arrival, so jobs refused together keep their order. */
  private place(job: Job): void {
    const q = this.lanes[job.lane - 1];
    const at = q.findIndex((x) => (x.first === job.first ? x.seq > job.seq : job.first));
    q.splice(at < 0 ? q.length : at, 0, job);
  }

  private send(job: Job): void {
    this.inFlight++;
    if (job.lane === 3) this.depthOut++;
    // A synchronous throw of esi.get becomes a rejection here.
    const call = new Promise<EsiResult>((res) => res(this.esi.get(job.params)));
    let handle: unknown;
    let timedOut = false;
    const failed = (): void => { this.failures.push(this.clock.now()); };
    // A late rejection of a timed-out call is dropped; a late answer that failed counts from now.
    call.then((r) => { if (!((r.status >= 200 && r.status < 300) || r.status === 304 || isStructureRefusal(job.params.path, r.status))) failed(); }, () => {});
    const limit = new Promise<never>((_, rej) => {
      handle = this.timer.set(() => { timedOut = true; failed(); rej(fail('esi_timeout', `ESI call timed out after ${CALL_TIMEOUT_MS / 1000} s`)); }, CALL_TIMEOUT_MS);
      this.callTimers.add(handle);
    });
    Promise.race([call, limit]).then(
      (r) => { this.answers++; job.resolve(r); },
      (e) => {
        if (this.disposed) { if (!timedOut) this.answers++; job.reject(isRateError(e) ? fail('gateway_disposed', 'the gateway is disposed', e) : e); return; }
        if (isPausedError(e)) {
          this.errorPausedUntil = Math.max(this.errorPausedUntil, this.clock.now() + PAUSE_MS);
          this.pausedUntil = Math.max(this.pausedUntil, this.errorPausedUntil);
          const err = (): Error => fail('esi_paused', PAUSED_MESSAGE, e);
          this.rejectWaiting([1, 2], err);
          if (job.signal?.aborted) job.reject(withdrawn()); else if (job.lane === 3) this.place(job); else { this.answers++; job.reject(err()); }
        } else if (isRateError(e)) {
          const bucket = this.bucketOf(job);
          if (says(e, SHARE_MESSAGE)) bucket.empty(); else this.pausedUntil = Math.max(this.pausedUntil, this.clock.now() + bucket.periodMs);
          if (job.signal?.aborted) job.reject(withdrawn()); else this.place(job);
        } else {
          if (!timedOut) this.answers++;
          job.reject(e);
        }
      },
    ).finally(() => { this.timer.clear(handle); this.callTimers.delete(handle); this.inFlight--; if (job.lane === 3) this.depthOut--; this.pump(); });
  }
}
