// Pure decisions of the paged snapshot run.
//
// Open questions about ESI's paging, to be answered by a measuring run (the report's fields that answer each are named; sync/q20.ts):
//   1. Do the fresh pages (HTTP 200, not from the broker cache) of one ESI generation share ONE Last-Modified?
//          The run rule below assumes yes. Read `lmDistinctFresh` (and `lmDistinct` on runs whose `cachedPages` is empty): 1 on every run
//          that swapped or was unchanged, > 1 only on runs that ended `changed`.
//   2. Does the broker set `fromCache` on a 304 revalidation, and which Last-Modified does it pass with it? The exemption of cached pages
//          below needs fromCache on every 304. If the broker answers a 304 as a plain 200 with the cached headers, it must pass the 304's own
//          Last-Modified instead (that needs a host fix). Read `notModified` and `cachedPages` (fromCache per page) against `sameEtagFresh`
//          (pages answered fromCache=false with the ETag of the last swap: a 304 the broker did not flag, or a 200 with an unchanged body).
//   3. Can a cheap page-1 pre-skip return (read page 1 only, skip the run when its ETag and Last-Modified are unchanged)? Only if no list
//          change ever leaves page 1 alone. Read `etagChanged` / `lmChanged` of every swap: a swap whose lists both lack page 1 is a change
//          the pre-skip would have missed.
//   4. Does a 304 on page 1 carry the live X-Pages? Today it does not: the broker's 304 refreshes Expires, Last-Modified, Date, Cache-Control
//          and ETag only (eve-cyno-data esi/client.go entry.revalidated). So a run whose pages all came from the cache reads on past a full last
//          page until a page is short, empty or 404 (needsCountProbe; the `probes` of the report). A list that loses its last page gets a 404
//          on page N every run until page 1 changes: the run ends the list there (endsAtNotFound) at once after a short page N-1, after a full
//          one from the second such run on (the first ends `incomplete`, note `page N of N`). Read `probes` and the notes against `cachedPages`.
//   5. Do the pages of one ESI generation share one Expires? runConsistent assumes so, allowing the run's read time on top (expiresSpreadBound)
//          in case Expires is stamped per answer. Read `expiresSpreadMs` of every run: a few seconds at most on runs within one generation (about
//          the read time if stamped per answer); about an hour only on runs that ended `changed`.
import { classify, isShareWait, type Decision, type JobState, type Outcome } from './backoff.js';
import { jitterMs, nextDueAfterSuccess } from './scheduler.js';
import { SHARE_RETRY_MS } from './backoff.js';

export const MAX_RESTARTS = 2;
export const EXPIRY_GUARD_MS = 5_000;
/** After this many consecutive "rate share exhausted" refusals of one page the run fails instead of waiting on. */
export const SHARE_RETRY_MAX = 30;

/** What the run keeps of one page answer. */
export interface PageRead { lastModified: number | null; pages: number | null; etag: string | null; fromCache: boolean; expiresAt: number | null }

/**
 * Step 2: page 1 whose expiresAt is less than 5 s away (or already past) -> wait until expiresAt + 1 s, then read page 1 again.
 * `restarts` = restarts done so far; from MAX_RESTARTS on the run goes on with the page it has.
 */
export function expiryWait(p: { expiresAt: number | null; now: number; restarts: number }): { action: 'proceed' } | { action: 'restart'; waitMs: number } {
  if (p.expiresAt === null || p.expiresAt - p.now >= EXPIRY_GUARD_MS || p.restarts >= MAX_RESTARTS) return { action: 'proceed' };
  return { action: 'restart', waitMs: Math.max(0, p.expiresAt + 1000 - p.now) };
}

/** Two answers name one page count. Between fresh answers a different count is a list that changed while it was read. */
export function samePageCount(p1: Pick<PageRead, 'pages'>, pk: Pick<PageRead, 'pages'>): boolean { return pk.pages === p1.pages; }

/**
 * How far the broker may still answer a page of this job from its cache: an answer counts with its expiresAt, an answer without one (no
 * Expires: the broker cannot keep it) with the time it arrived. `prev` = the horizon so far (null: none yet).
 */
export function cacheHorizon(prev: number | null, answer: { expiresAt: number | null; at: number }): number {
  return Math.max(prev ?? Number.NEGATIVE_INFINITY, answer.expiresAt ?? answer.at);
}

/**
 * True when no cache entry of an earlier read can still be served: the run started at or after the horizon of every earlier read
 * (`sync_state.cursor`). Then every page answered from the cache in this run is a revalidation made in this run (a 304: the body is ESI's
 * current one). Null (no earlier read on record): not proven.
 */
export function pastCacheWindow(runStart: number, horizon: number | null): boolean { return horizon !== null && runStart >= horizon; }

/**
 * One ESI generation of the list has one Expires (assumed, open question 5 above; the broker refreshes Expires on a 304), so the pages of one generation carry
 * Expires this close (clock and second-resolution noise); two generations are a cache time (an hour for assets) apart. If Expires is stamped per
 * answer instead (the answer's time + the cache time, as the fake ESI does by default), a run's spread also grows by the time it spent reading:
 * runConsistent allows that much more (expiresSpreadBound).
 */
export const EXPIRES_SPREAD_MS = 60_000;
/** The most read time the bound grows by: half the asset cache time, so two generations an hour apart never pass as one. */
export const EXPIRES_READ_ALLOWANCE_MAX_MS = 30 * 60_000;

/**
 * The Expires spread one generation may show in a run that started at `runStart` and got its last page answer at `lastAnswerAt`:
 * EXPIRES_SPREAD_MS plus the read time, capped at EXPIRES_READ_ALLOWANCE_MAX_MS.
 */
export function expiresSpreadBound(runStart: number, lastAnswerAt: number): number {
  const read = Number.isFinite(runStart) && lastAnswerAt > runStart ? lastAnswerAt - runStart : 0;
  return EXPIRES_SPREAD_MS + Math.min(read, EXPIRES_READ_ALLOWANCE_MAX_MS);
}

/**
 * The spread (latest - earliest) of the Expires of the pages that carry one past `runStart`, null when none does. An Expires at or before the run
 * start is a stale header (a 304 without Expires keeps its cached one): it names no generation and is left out.
 */
export function expiresSpread(reads: readonly PageRead[], runStart = Number.NEGATIVE_INFINITY): number | null {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const r of reads) {
    if (r.expiresAt === null || r.expiresAt <= runStart) continue;
    lo = Math.min(lo, r.expiresAt);
    hi = Math.max(hi, r.expiresAt);
  }
  return hi >= lo ? hi - lo : null;
}

/**
 * Step 4, one rule over the whole run (pages in page order, page 1 first): every page carries page 1's X-Pages and a Last-Modified (the run
 * passes its reads through withCount: a page from the cache counts with the run's count), and
 *   - `revalidated` (pastCacheWindow): the pages answered fresh (fromCache false) share one Last-Modified; a page from the cache is exempt,
 *     because its unchanged ETag proved its body current when it was read, while its Last-Modified is the one of its cached answer. The
 *     exemption holds within one ESI generation only: a 304 of one generation and a fresh page of the next (a list that changed between the
 *     two reads) would keep a deleted row and drop the row that moved onto the cached page. So every page's Expires past `runStart` must lie
 *     within expiresSpreadBound (expiresSpread). This also covers a cache hit the horizon does not know of (an answer of a run aborted before a
 *     plugin restart);
 *   - otherwise (a run inside the cache window: Sync now, Try again, a retry): every page shares one Last-Modified, as a cache hit may be an
 *     answer of an earlier generation.
 * `runStart` = the run's start time (sync/assets-run.ts passes its runId); `lastAnswerAt` = when its last page answer arrived (default: runStart,
 * no read time allowed).
 */
export function runConsistent(reads: readonly PageRead[], revalidated: boolean, runStart = Number.NEGATIVE_INFINITY, lastAnswerAt = runStart): boolean {
  const p1 = reads[0];
  if (!p1) return false;
  let lm: number | null = null;
  for (const r of reads) {
    if (!samePageCount(p1, r) || r.lastModified === null) return false;
    if (revalidated && r.fromCache) continue;
    if (lm === null) lm = r.lastModified;
    else if (r.lastModified !== lm) return false;
  }
  if (!revalidated) return true;
  const spread = expiresSpread(reads, runStart);
  return spread === null || spread <= expiresSpreadBound(runStart, lastAnswerAt);
}

/** ESI's asset page size: every page but the last holds this many rows. The production run reads with it (sync/assets-run.ts assetsRunner). */
export const ASSET_PAGE_SIZE = 1000;
/** A list never grows by more pages than this within one run that found pages 1..N unchanged; past it the run ends `changed`. */
export const MAX_EXTRA_PAGES = 100;

/**
 * The page size of a run: page 1's row count when there are more pages (every page but the last is full), else `pageSize`, the run's (ESI's
 * ASSET_PAGE_SIZE in production, the fake's in a test). `rows` = rows per page.
 */
export function pageSizeOf(rows: readonly number[], pageSize: number): number { return rows.length >= 2 ? rows[0]! : pageSize; }

/**
 * No fresh page named the count (page 1's X-Pages may be the stale one of its last 200), pages 1..m were read (`rows`, in order) and page m + 1
 * answered 404 while no page past m had rows (the caller checks both). Is m the end of the list?
 *   - page m is short (fewer rows than the page size, empty too): its own body ends the list, in the generation the consistency rule checks;
 *   - page m is full: a 404 alone may be a passing fault on a page that exists, and taking it would drop that page's rows. Only when the stored
 *     snapshot already ends at m (`storedPages`: an earlier run proved it; the 404 says the count stands, as after the count probe), or when the
 *     run before this one failed on the same 404 (`repeated`: two runs apart it is the list, not a fault).
 * m = 0 (a 404 on page 1) is the run's failure, never an end.
 */
export function endsAtNotFound(p: { rows: readonly number[]; pageSize: number; storedPages: number | null; repeated: boolean }): boolean {
  const m = p.rows.length;
  if (m === 0) return false;
  if (p.rows[m - 1]! < pageSizeOf(p.rows, p.pageSize)) return true;
  return p.storedPages === m || p.repeated;
}

/**
 * Step 4b: must the run read past page N? A page answered fresh carries ESI's live X-Pages (the run reads to it), so one fresh page proves N. A page from the broker's cache (a 304 or a cache hit) carries the X-Pages of its last 200: the broker's
 * 304 refreshes Expires, Last-Modified, Date, Cache-Control and ETag only. When every page came from the cache, a list that grew past a full
 * page N sits on page N + 1 unseen. A list only grows onto page N + 1 past a full page N, so the run reads on only then.
 * `reads` and `rows` = pages 1..N in order; `pageSize` = the run's (pageSizeOf).
 */
export function needsCountProbe(reads: readonly PageRead[], rows: readonly number[], pageSize: number): boolean {
  const n = rows.length;
  if (n === 0 || reads.length !== n || !reads.every(r => r.fromCache)) return false;
  const size = pageSizeOf(rows, pageSize);
  return size > 0 && rows[n - 1]! >= size;
}

/**
 * The reads of a run as runConsistent checks them: the count is `total`, the run's (the live X-Pages of its fresh pages, else page 1's, else the
 * pages read past it, needsCountProbe). A page from the cache counts with it (its X-Pages may be the stale one of its last 200); a fresh page
 * keeps its own, the live count, which must equal it.
 */
export function withCount(reads: readonly PageRead[], total: number): PageRead[] {
  return reads.map(r => (r.fromCache ? { ...r, pages: total } : r));
}

/** `data_as_of` of a swapped snapshot: the newest Last-Modified of its pages (the shared one of the fresh pages, when there are any). */
export function snapshotLastModified(reads: readonly PageRead[]): number | null {
  let m: number | null = null;
  for (const r of reads) if (r.lastModified !== null && (m === null || r.lastModified > m)) m = r.lastModified;
  return m;
}

/** 53-bit string hash (cyrb53); two seeds give the digest about 106 bits. */
function hash53(s: string, seed: number): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

/**
 * `sync_state.etag` of the assets job: a digest of the page count and every page's ETag in page order. Null when a page has no ETag (no proof).
 * An ETag names a body, so an equal digest is the stored snapshot, page for page.
 */
export function pagesDigest(n: number, etags: readonly (string | null)[]): string | null {
  if (etags.length !== n || etags.some(e => e === null)) return null;
  const s = JSON.stringify([n, ...etags]);
  return `p${n}-${hash53(s, 0)}${hash53(s, 1)}`;
}

/** The run read the stored snapshot again (a completed run on record with the same page count and digest): nothing to swap. */
export function sameSnapshot(row: { lastOkAt: number | null; pages: number | null; etag: string | null }, n: number, digest: string | null): boolean {
  return row.lastOkAt !== null && digest !== null && row.pages === n && row.etag === digest;
}

/** the stage count must equal the rows read; a difference is the "primary-key conflict". */
export function countMatches(staged: number, rowsSeen: number): boolean { return staged === rowsSeen; }

/**
 * A page answer failed. A refusal by the per-plugin rate share ("plugin rate share exhausted") is not an error of the run:
 * wait briefly and ask THE SAME page again. `attempt` = refusals of this page so far. Anything else fails the run.
 */
export function pageErrorAction(outcome: Outcome, attempt: number): { action: 'retry-same-page'; waitMs: number } | { action: 'fail' } {
  return isShareWait(outcome) && attempt < SHARE_RETRY_MAX ? { action: 'retry-same-page', waitMs: SHARE_RETRY_MS } : { action: 'fail' };
}

export type RunFailure =
  | { reason: 'page'; k: number; n: number; outcome: Outcome }
  | { reason: 'changed' }
  | { reason: 'conflict' };

export interface FailurePlan {
  state: JobState;
  /** `page <k> of <n>` or `changed`; null for a page 1 failure (the state itself says it). */
  errorNote: string | null;
  /** The answer's status as text (`503`), the rejection code (`timeout`), `changed` or `conflict`. */
  errorCode: string;
  /** fails after this failure. */
  fails: number;
  nextDueAt: number | null;
  decision: Decision | null;
}

/**
 * What the run writes in 'assets.fail'. Page 1: the state of classify(). Page >= 2: 'incomplete', next try by the ladder of that outcome; except a lost
 * scope or token (`scope_missing`, `reauth`), which keeps the state of classify() at any page.
 * 'changed': 'incomplete', next try as after a success, max(fetchedAt + timer, expiresAt) + jitter: a retry inside the cache window would read
 * the same cached pages again, past it every cached page is a revalidation. 'conflict': 'incomplete'; the first time (fails == 0) retry at
 * (expiresAt ?? now + 60 s) + jitter, afterwards the timer rule. `fails` = failures recorded before this one; `expiresAt` = the latest
 * expiresAt of the run's pages; `fetchedAt` = when page 1 arrived (default `now`).
 */
export function planFailure(f: RunFailure, env: { now: number; rand: () => number; fails: number; expiresAt: number | null; timerS: number; fetchedAt?: number }): FailurePlan {
  const fails = env.fails + 1;
  if (f.reason === 'page') {
    const decision = classify(f.outcome, { kind: 'assets', timerS: env.timerS }, env.fails, env);
    const errorCode = f.outcome.kind === 'http' ? String(f.outcome.status) : f.outcome.kind === 'reject' ? f.outcome.code : 'ok';
    // A lost scope or token is the character's state wherever it is met, not a note on a page: it keeps its classified state (and the 15 min retry).
    if (f.k <= 1 || decision.state === 'scope_missing' || decision.state === 'reauth') {
      return { state: decision.state ?? 'error', errorNote: null, errorCode, fails, nextDueAt: decision.nextDueAt, decision };
    }
    return { state: 'incomplete', errorNote: `page ${f.k} of ${f.n}`, errorCode, fails, nextDueAt: decision.nextDueAt, decision };
  }
  if (f.reason === 'changed') {
    const nextDueAt = nextDueAfterSuccess({ fetchedAt: env.fetchedAt ?? env.now, timerS: env.timerS, expiresAt: env.expiresAt, rand: env.rand });
    return { state: 'incomplete', errorNote: 'changed', errorCode: 'changed', fails, nextDueAt, decision: null };
  }
  const base = env.fails === 0 ? (env.expiresAt ?? env.now + 60_000) : env.now + env.timerS * 1000;
  return { state: 'incomplete', errorNote: 'changed', errorCode: f.reason, fails, nextDueAt: base + jitterMs(env.rand), decision: null };
}
