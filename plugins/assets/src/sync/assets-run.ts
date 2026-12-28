// The paged snapshot runner of the `assets` kind and, for a corporation holder, of the `corp_assets` kind: the same
// run on /corporations/{id}/assets read by the reader character, rows with `holder_kind 'corp'`, `holder_id` = the corporation, `sync_state` kind `corp_assets`
// with the corporation id as subject. Its swap also deletes the holder's rows of every other owner (a change of reader leaves no doubled rows).
// A corporation run takes no value point (corporation worth is a later task).
//
// One rule above all: a partial or inconsistent sync NEVER replaces stored rows. The run reads and stages all N pages every time (and the pages past
// N while the last is full, when every page came from the broker's cache: its 304 keeps a stale X-Pages, step 4b; and fewer when a fresh page
// names a smaller count, or a 404 proves the list ends before page 1's stale count, step 4a), and only when
//   (1) all N pages were read, (2) the pages pass the one consistency rule of the run (logic/pages.ts runConsistent), and (3) the stage holds
//   exactly as many rows as were read (INSERT OR IGNORE drops a duplicate key silently, so a difference is the "primary-key conflict";
//   checked before the swap and again as the swap's first statement, inside its transaction)
// it writes `assets.swap` (one transaction, store/queries.ts). When the pages are the stored snapshot again (same page count, same digest of
// the page ETags) it writes `assets.unchanged` instead. Every other exit clears the stage and leaves `asset` alone.
// `sync_state` data_as_of / pages / last_ok_at / etag are written only by the swap and by the unchanged write; `cursor` holds the
// cache horizon of the last read (swap, unchanged and fail write it). The state is never persisted as `syncing`.
//
// A page 1 failure is returned as an outcome and persisted by the engine (6.4: error, scope_missing, reauth, paused). A failure after
// page 1 is `incomplete` and persisted here ('assets.fail'); a lost scope or token at any page keeps its state (scope_missing, reauth), and
// a lost token reaches the character's other kinds in the same write. Pause, an engine stop or the owner leaving abort the run between pages
// without touching the persisted row; the cache horizon of an aborted run's answers is kept in memory (`horizons`).
import type { EsiMeta } from '../ports.js';
import { classify, type Outcome } from '../logic/backoff.js';
import {
  ASSET_PAGE_SIZE, MAX_EXTRA_PAGES, cacheHorizon, countMatches, endsAtNotFound, expiresSpread, expiryWait, needsCountProbe, pageSizeOf, pagesDigest,
  pastCacheWindow, planFailure, runConsistent, sameSnapshot, samePageCount, snapshotLastModified, withCount, type FailurePlan, type PageRead,
} from '../logic/pages.js';
import { TIMER_S, nextDueAfterSuccess } from '../logic/scheduler.js';
import { corpHolderDeletes } from '../store/queries-corp.js';
import { isSwapGuardError, stageClear, stageCount, stageInsert, swapStatements, type StageRow, type Statement } from '../store/queries.js';
import type { Store } from '../store/store.js';
import type { EsiCall } from './esi.js';
import { takeValuePoint } from './valuepoint.js';
import { RunAborted, outcomeOfError, type RunContext, type RunResult, type Runner, storeCode } from './runners.js';

/** At most this many asset pages in flight (the gate enforces the same number across the plugin). */
const PAGES_IN_FLIGHT = 3;
const MALFORMED: Outcome = { kind: 'reject', code: 'internal', message: 'malformed asset page' };

// Written with the stage clear in one transaction: confirms the stored snapshot. Leaves data_as_of, pages and etag alone.
const UNCHANGED_SQL = `UPDATE sync_state SET state = 'ok', last_ok_at = ?1, last_try_at = ?1, next_due_at = ?2, fails = 0, error_code = NULL, error_note = NULL,
  cursor = ?5
 WHERE owner_char_id = ?3 AND kind = ?6 AND subject_id = ?4`;
// Deliberately leaves data_as_of, pages, etag and last_ok_at alone: the kept snapshot keeps its own time.
const FAIL_SQL = `UPDATE sync_state SET state = ?1, last_try_at = ?2, next_due_at = COALESCE(?3, next_due_at), error_code = ?4, error_note = ?5, fails = ?6,
  cursor = COALESCE(?9, cursor)
 WHERE owner_char_id = ?7 AND kind = ?10 AND subject_id = ?8`;
// A lost token (`reauth`) is the character's state: every other kind of the character gets it too, due together (as the engine's own failure write does).
const REAUTH_ALL_SQL = `UPDATE sync_state SET state = ?1, next_due_at = ?2, error_code = ?3
 WHERE owner_char_id = ?4 AND NOT (kind = ?6 AND subject_id = ?5)`;

/**
 * The cache horizon of every asset answer this plugin process saw, per store and job (`owner/holder`). An aborted run does not write its row,
 * yet the broker keeps its answers: the next run must not treat them as revalidations (logic/pages.ts pastCacheWindow).
 */
const horizons = new WeakMap<Store, Map<string, number>>();

/** Why a run ended before the swap (the first reason wins). A page 1 failure never gets here: it is returned to the engine. */
type Fail =
  | { kind: 'page'; k: number; outcome: Outcome }
  | { kind: 'malformed'; k: number }
  | { kind: 'content'; reason: 'changed' | 'conflict' }
  | { kind: 'store'; error: unknown };

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const readOf = (m: EsiMeta): PageRead => ({ lastModified: m.lastModified, pages: m.pages, etag: m.etag, fromCache: m.fromCache, expiresAt: m.expiresAt });

/** ESI rows -> stage rows, or null when the body is not an array of well-formed rows (nothing of a bad page is staged). */
function toStageRows(body: unknown, owner: number, holder: number, runId: number, holderKind: 'char' | 'corp'): StageRow[] | null {
  if (!Array.isArray(body)) return null;
  const rows: StageRow[] = [];
  for (const x of body) {
    if (typeof x !== 'object' || x === null) return null;
    const r = x as Record<string, unknown>;
    if (!isInt(r.item_id) || !isInt(r.type_id) || !isInt(r.quantity) || !isInt(r.location_id)
      || typeof r.location_type !== 'string' || typeof r.location_flag !== 'string' || typeof r.is_singleton !== 'boolean') return null;
    rows.push({
      owner_char_id: owner, run_id: runId, holder_kind: holderKind, holder_id: holder, item_id: r.item_id, type_id: r.type_id, quantity: r.quantity,
      location_id: r.location_id, location_type: r.location_type, location_flag: r.location_flag,
      is_singleton: r.is_singleton ? 1 : 0, is_copy: r.is_blueprint_copy === true ? 1 : 0,
    });
  }
  return rows;
}

/** `pageSize` = rows per full page (ESI's ASSET_PAGE_SIZE in production): decides whether a single page is full (needsCountProbe, endsAtNotFound). */
async function runAssets(ctx: RunContext, pageSize: number): Promise<RunResult> {
  const owner = ctx.job.ownerCharId;
  const holder = ctx.job.subjectId;
  const runId = ctx.clock.now();
  const corp = ctx.job.kind === 'corp_assets';
  const kind = corp ? 'corp_assets' : 'assets';
  const holderKind = corp ? 'corp' : 'char';
  /** The corporation's pages are read by the reader (`owner`) from the corporation route. */
  const pageOpts = (o: { mayNotExist?: boolean } = {}): { mayNotExist?: boolean; corporationId?: number } => (corp ? { ...o, corporationId: holder } : o);
  const timerS = TIMER_S[kind] ?? 3600;
  const jobKey = `${owner}/${holder}`;
  const known = horizons.get(ctx.store) ?? new Map<string, number>();
  horizons.set(ctx.store, known);
  // Cached pages are exempt from the Last-Modified test only past the horizon of every earlier read: the persisted one, or a later one of a run
  // that was aborted in this process.
  const before = Math.max(ctx.row.cursor ?? Number.NEGATIVE_INFINITY, known.get(jobKey) ?? Number.NEGATIVE_INFINITY);
  const revalidated = pastCacheWindow(runId, Number.isFinite(before) ? before : null);
  /** The latest expiresAt of this run's answers (the next due time is not before it). */
  let latestExpiry: number | null = null;
  /** When the last page answer of this run arrived: the read time the Expires spread may grow by (runConsistent). */
  let lastAnswerAt = runId;
  /** Every answer of a page goes into the horizon, a dropped or a restarted one too: the broker keeps it all the same. */
  const noteAnswer = (r: EsiCall): void => {
    if (r.outcome.kind !== 'ok' || !r.meta) return;
    lastAnswerAt = Math.max(lastAnswerAt, ctx.clock.now());
    known.set(jobKey, cacheHorizon(known.get(jobKey) ?? null, { expiresAt: r.meta.expiresAt, at: ctx.clock.now() }));
    if (r.meta.expiresAt !== null) latestExpiry = Math.max(latestExpiry ?? r.meta.expiresAt, r.meta.expiresAt);
  };
  const horizon = (): number | null => known.get(jobKey) ?? null;
  /** True from the first stage write on; every exit but the swap clears the stage (best effort, the start-up clear is the net). */
  let stageDirty = false;
  const clearStage = async (): Promise<void> => {
    if (!stageDirty) return;
    try {
      const b = stageClear(owner, holder);
      await ctx.store.write(b.name, b.statements);
      stageDirty = false;
    } catch { /* the next run's first clear, or the start-up one, removes the rows; the swap never reads another run's rows */ }
  };
  try {
    return await body();
  } catch (e) {
    await clearStage();
    if (e instanceof RunAborted) return { status: 'aborted' };
    throw e;
  }

  async function body(): Promise<RunResult> {
    // ---- page 1, with the bounded wait when its answer expires within 5 s (step 2)
    let p1: EsiCall;
    let fetchedAt: number;
    for (let restarts = 0; ; restarts++) {
      p1 = await ctx.esi.assetsPage(owner, 1, undefined, pageOpts());
      fetchedAt = ctx.clock.now();
      noteAnswer(p1);
      if (p1.outcome.kind !== 'ok') return { status: 'failed', outcome: p1.outcome };
      const w = expiryWait({ expiresAt: p1.meta?.expiresAt ?? null, now: fetchedAt, restarts });
      if (w.action === 'proceed') break;
      await new Promise<void>(resolve => { ctx.clock.setTimeout(() => resolve(), w.waitMs); });
      if (ctx.shouldAbort()) return { status: 'aborted' };
    }
    const meta = p1.meta!;
    /**
     * The page count of the run. A page answered fresh carries ESI's live X-Pages; a page from the broker's cache (a 304 or a cache hit) carries
     * the X-Pages of its last 200, as the broker's 304 refreshes Expires, Last-Modified, Date, Cache-Control and ETag only. So page 1's count
     * stands until a fresh page names the live one (`live`); a larger live count is read on to (a list that grew while page 1 stayed the same),
     * a smaller one ends the run there (a list that lost pages). Without a fresh page, a 404 may end it too (step 4a).
     */
    let n = meta.pages ?? 1;
    let live: number | null = meta.fromCache ? null : n;
    const rows1 = toStageRows(p1.body, owner, holder, runId, holderKind);
    if (!rows1) return { status: 'failed', outcome: MALFORMED };
    const reads: (PageRead | undefined)[] = Array.from({ length: n }, () => undefined);
    reads[0] = readOf(meta);
    /** Rows of each page read, in page order (step 4b needs the last page's against the page size). */
    const rowsPer: number[] = Array.from({ length: n }, () => 0);
    rowsPer[0] = rows1.length;

    // ---- step 1, then page 1 into the stage. Every run reads all N pages: a change may touch any page alone (step 3 is decided at the end).
    const s: { fail: Fail | null; aborted: boolean; rowsSeen: number } = { fail: null, aborted: false, rowsSeen: 0 };
    const flags: Record<string, number> = {}; // location_flag histogram for the swap event (sync report)
    const countFlags = (rows: StageRow[]): void => { for (const r of rows) flags[r.location_flag] = (flags[r.location_flag] ?? 0) + 1; };
    const stopped = (): boolean => s.fail !== null || s.aborted;
    stageDirty = true;
    try {
      const c = stageClear(owner, holder);
      await ctx.store.write(c.name, c.statements);
      s.rowsSeen += rows1.length;
      countFlags(rows1);
      const b = stageInsert(rows1);
      await ctx.store.write(b.name, b.statements);
    } catch (e) {
      return conclude({ kind: 'store', error: e });
    }
    ctx.events.emit({ type: 'page', job: ctx.job, k: 1, n });

    // ---- step 4: pages 2..N, at most 3 in flight. An answer that arrives after a failure or an abort is dropped, never staged.
    // When the rate share is the limit (cached pages answer at once), the pages that wait for it queue up in sync/esi.ts, oldest first: no page loses
    // the share again and again, however many workers read. A worker that finds no page left leaves `next` alone: a live count learned later
    // (a fresh page) lets the workers still reading go on to it, and growTo() starts more of them, up to PAGES_IN_FLIGHT.
    let next = 2;
    /**
     * The lowest page that answered 404 while no fresh page had named the count, with its answer: maybe the end of a list that lost pages (decided
     * in step 4a, after the workers settle). No worker takes a page past it.
     */
    const end: { notFound: { k: number; outcome: Outcome } | null } = { notFound: null };
    const lastPage = (): number => (end.notFound === null ? n : Math.min(n, end.notFound.k - 1));
    let active = 0;
    const running: Promise<void>[] = [];
    const spawn = (): void => {
      // worker() takes its page before its first await, so `next` has moved when the loop asks again
      while (active < PAGES_IN_FLIGHT && next <= lastPage() && !stopped()) {
        active++;
        running.push(worker().finally(() => { active--; }));
      }
    };
    const growTo = (m: number): void => {
      while (reads.length < m) { reads.push(undefined); rowsPer.push(0); }
      n = m;
      spawn();
    };
    const worker = async (): Promise<void> => {
      while (!stopped()) {
        if (next > lastPage()) return;
        const k = next++;
        if (ctx.shouldAbort()) { s.aborted = true; return; }
        // A page past the stored count, while no fresh page has named the count, may not exist (a list that lost pages): its 404 is no error.
        const mayNotExist = live === null && ctx.row.pages !== null && k > ctx.row.pages;
        let r: EsiCall;
        try {
          r = await ctx.esi.assetsPage(owner, k, undefined, pageOpts({ mayNotExist }));
        } catch (e) {
          if (e instanceof RunAborted) s.aborted = true;
          else s.fail ??= { kind: 'page', k, outcome: outcomeOfError(e) };
          return;
        }
        noteAnswer(r);
        if (stopped()) return;
        if (r.outcome.kind === 'http' && r.outcome.status === 404 && (live === null || k > live)) {
          // Without a live count page 1's may be stale: step 4a decides. Past the live count the page does not exist: nothing to read.
          if (live === null && (end.notFound === null || k < end.notFound.k)) end.notFound = { k, outcome: r.outcome };
          continue;
        }
        if (r.outcome.kind !== 'ok') { s.fail = { kind: 'page', k, outcome: r.outcome }; return; }
        const m = r.meta!;
        if (!m.fromCache) {
          // Fresh pages carry the live count, all of them one. The first sets the run's count: a larger one is read on to, a smaller one (a list
          // that lost pages) ends the run there; a page read past it ends the run `changed` (step 4a).
          if (live === null) {
            if (m.pages === null) { s.fail = { kind: 'content', reason: 'changed' }; return; }
            live = m.pages;
            if (live > n) growTo(live);
            else n = live;
          } else if (!samePageCount({ pages: live }, m)) { s.fail = { kind: 'content', reason: 'changed' }; return; }
        }
        if (ctx.shouldAbort()) { s.aborted = true; return; }
        const rows = toStageRows(r.body, owner, holder, runId, holderKind);
        if (!rows) { s.fail = { kind: 'malformed', k }; return; }
        reads[k - 1] = readOf(r.meta!);
        rowsPer[k - 1] = rows.length;
        s.rowsSeen += rows.length;
        countFlags(rows);
        try {
          const b = stageInsert(rows);
          await ctx.store.write(b.name, b.statements);
        } catch (e) {
          s.fail ??= { kind: 'store', error: e };
          return;
        }
        ctx.events.emit({ type: 'page', job: ctx.job, k, n });
      }
    };
    spawn();
    // Every worker settles before anything is cleared or swapped: no write of a late page can follow the clear. growTo() may add workers while
    // the first ones run, so the list is read to its end; a worker that threw stops the others at their next page and is rethrown after them.
    let thrown: { e: unknown } | null = null;
    for (let i = 0; i < running.length; i++) {
      try { await running[i]; } catch (e) { thrown ??= { e }; s.fail ??= { kind: 'store', error: e }; }
    }
    if (thrown) throw thrown.e;
    if (s.fail !== null) return conclude(s.fail);
    // Checked once more before the swap: a Pause, or an owner who left (6.8), must not get rows written after the abort.
    if (s.aborted || ctx.shouldAbort()) { await clearStage(); return { status: 'aborted' }; }

    // ---- step 4a: a 404 while no fresh page named the count. Page m = k - 1 ends the list when pages 1..m were read, no page past m was, and
    // logic/pages.ts endsAtNotFound says so (a short page m; a full one only when the stored snapshot ends there or the run before met the same
    // 404). Else the 404 fails the run as any other page error. A 404 past a live count only shows that the page does not exist.
    const nf = end.notFound;
    if (nf !== null) {
      if (live !== null && nf.k <= live) return conclude({ kind: 'page', k: nf.k, outcome: nf.outcome });
      if (live === null) {
        const m = nf.k - 1;
        const note = `page ${nf.k} of ${Math.max(n, nf.k)}`; // as conclude() writes it
        const repeated = ctx.row.state === 'incomplete' && ctx.row.errorCode === '404' && ctx.row.errorNote === note;
        const ends = m >= 1 && reads.slice(0, m).every(x => x !== undefined) && reads.slice(m).every(x => x === undefined)
          && endsAtNotFound({ rows: rowsPer.slice(0, m), pageSize, storedPages: ctx.row.pages, repeated });
        if (!ends) return conclude({ kind: 'page', k: nf.k, outcome: nf.outcome });
        n = m;
      }
    }
    // A page read past a smaller live count: the list changed while it was read.
    if (reads.slice(n).some(x => x !== undefined)) return conclude({ kind: 'content', reason: 'changed' });
    reads.length = n;
    rowsPer.length = n;

    const all = reads.filter((x): x is PageRead => x !== undefined);
    if (all.length !== n) return conclude({ kind: 'content', reason: 'changed' });

    // ---- step 4b: the page count. When every page came from the broker's cache no page named the live count, and page 1's may be stale: past a
    // full last page the run reads on, page by page, until a page is short, empty or 404 (logic/pages.ts needsCountProbe). The pages read past N
    // join the snapshot like any other. Not after step 4a ended the list at a 404, and not for the stored snapshot read again from the cache
    // inside the cache window (every page a cache hit of an earlier read, at or before the horizon): the run that read those answers settled
    // the count already.
    let total = n;
    const settled = !revalidated && all.every(x => x.expiresAt !== null && x.expiresAt <= before)
      && sameSnapshot(ctx.row, n, pagesDigest(n, all.map(x => x.etag)));
    if (nf === null && !settled && needsCountProbe(all, rowsPer, pageSize)) {
      for (let k = n + 1; ; k++) {
        if (k > n + MAX_EXTRA_PAGES) return conclude({ kind: 'content', reason: 'changed' });
        if (ctx.shouldAbort()) { await clearStage(); return { status: 'aborted' }; }
        let r: EsiCall;
        try {
          r = await ctx.esi.assetsPage(owner, k, undefined, pageOpts({ mayNotExist: true }));
        } catch (e) {
          if (e instanceof RunAborted) throw e; // the outer catch clears the stage
          return conclude({ kind: 'page', k, outcome: outcomeOfError(e) });
        }
        noteAnswer(r);
        ctx.events.emit({ type: 'probe', job: ctx.job, page: k, status: r.status, rows: Array.isArray(r.body) ? r.body.length : null });
        if (r.outcome.kind === 'http' && r.outcome.status === 404) break; // no such page: the count stands
        if (r.outcome.kind !== 'ok') return conclude({ kind: 'page', k, outcome: r.outcome });
        const rows = toStageRows(r.body, owner, holder, runId, holderKind);
        if (!rows) return conclude({ kind: 'malformed', k });
        if (rows.length === 0) break;
        if (ctx.shouldAbort()) { await clearStage(); return { status: 'aborted' }; }
        try {
          const b = stageInsert(rows);
          await ctx.store.write(b.name, b.statements);
        } catch (e) {
          return conclude({ kind: 'store', error: e });
        }
        all.push(readOf(r.meta!));
        rowsPer.push(rows.length);
        s.rowsSeen += rows.length;
        countFlags(rows);
        total = k;
        ctx.events.emit({ type: 'page', job: ctx.job, k, n: k });
        if (rows.length < pageSizeOf(rowsPer, pageSize)) break; // a short page is the last one
      }
    }

    // ---- step 5: one consistency rule over the run, the count check, then the unchanged write or the swap.
    // The stored snapshot read again (every page's ETag as stored) needs no consistency proof: it had one when it was swapped.
    ctx.events.emit({ type: 'pages-check', job: ctx.job, expiresSpreadMs: expiresSpread(all, runId) });
    const digest = pagesDigest(total, all.map(x => x.etag));
    const same = sameSnapshot(ctx.row, total, digest);
    // A page from the cache counts with the run's count (its own X-Pages may be stale); the fresh pages carry it (checked as they arrived).
    if (!same && !runConsistent(withCount(all, total), revalidated, runId, lastAnswerAt)) return conclude({ kind: 'content', reason: 'changed' });
    let staged: number;
    try {
      const q = stageCount(owner, runId, holder);
      staged = Number((await ctx.store.all(q)).rows[0]?.[0]);
    } catch (e) {
      return conclude({ kind: 'store', error: e });
    }
    if (!countMatches(staged, s.rowsSeen)) return conclude({ kind: 'content', reason: 'conflict' });

    const at = ctx.clock.now();
    const nextDueAt = nextDueAfterSuccess({ fetchedAt, timerS, expiresAt: latestExpiry, rand: ctx.rand });
    if (same) {
      // ---- step 3: the stored snapshot is ESI's current list. Nothing is swapped, the stage goes in the same transaction.
      try {
        await ctx.store.write('assets.unchanged', [
          ...stageClear(owner, holder).statements,
          { sql: UNCHANGED_SQL, params: [at, nextDueAt, owner, holder, horizon(), kind] },
        ]);
      } catch (e) {
        return conclude({ kind: 'store', error: e });
      }
      stageDirty = false;
      await takeValuePoint(ctx.store, owner, holder, ctx.clock.now(), holderKind); // history after the sync's write; never throws, never fails the run
      return { status: 'ok', persisted: true, fetchedAt, expiresAt: meta.expiresAt, upToDate: true };
    }
    const sw = swapStatements(owner, holder, runId, {
      at, dataAsOf: snapshotLastModified(all), pages: total, etag: digest, nextDueAt, rows: s.rowsSeen, cursor: horizon(), kind,
      ...(corp ? { replace: corpHolderDeletes(holder, owner) } : {}),
    });
    try {
      await ctx.store.write(sw.name, sw.statements); // one transaction: a failure rolled it back, the old rows stand
    } catch (e) {
      // The guard statement found another stage count than the rows read: the stage changed after the count check.
      return conclude(isSwapGuardError(e) ? { kind: 'content', reason: 'conflict' } : { kind: 'store', error: e });
    }
    stageDirty = false; // the swap deleted this run's stage rows in the same transaction

    // ---- step 6
    ctx.events.emit({ type: 'swap', job: ctx.job, rows: s.rowsSeen, flags });
    for (const [next, subject] of [[corp ? 'corp_asset_names' : 'asset_names', holder], ['structures', 0]] as const) {
      try { await ctx.queueDueNow(next, owner, subject); } catch { /* the swap stands; the jobs run at their own times */ }
    }
    await takeValuePoint(ctx.store, owner, holder, ctx.clock.now(), holderKind); // after the swap (a full database skips the point, not the swap)
    return { status: 'ok', persisted: true, fetchedAt, expiresAt: meta.expiresAt, upToDate: false };

    /** A failure after page 1: clear the stage, write 'assets.fail' (state `incomplete`), return it as persisted. */
    async function conclude(f: Fail): Promise<RunResult> {
      await clearStage();
      const now = ctx.clock.now();
      const env = { now, rand: ctx.rand, fails: ctx.row.fails, expiresAt: latestExpiry, timerS, fetchedAt };
      let plan: FailurePlan;
      let outcome: Outcome;
      switch (f.kind) {
        case 'page':
          outcome = f.outcome;
          plan = planFailure({ reason: 'page', k: f.k, n: Math.max(n, f.k), outcome }, env); // a page read past X-Pages (step 4b) is past n
          break;
        case 'malformed':
          outcome = MALFORMED;
          plan = planFailure({ reason: 'page', k: f.k, n: Math.max(n, f.k), outcome }, env);
          break;
        case 'content':
          outcome = { kind: 'ok', fetchedAt, expiresAt: meta.expiresAt }; // the content failed, not a call: the engine keeps our note
          plan = planFailure({ reason: f.reason }, env);
          break;
        case 'store': {
          outcome = outcomeOfError(f.error);
          const decision = classify(outcome, { kind, timerS }, ctx.row.fails, { now, rand: ctx.rand });
          plan = { state: 'incomplete', errorNote: 'store', errorCode: storeCode(f.error), fails: ctx.row.fails + 1, nextDueAt: decision.nextDueAt, decision };
          break;
        }
      }
      const statements: Statement[] = [{
        sql: FAIL_SQL, params: [plan.state, now, plan.nextDueAt, plan.errorCode, plan.errorNote, plan.fails, owner, holder, horizon(), kind],
      }];
      if (plan.decision?.scope === 'character' && plan.decision.state !== null && plan.nextDueAt !== null) {
        // A lost token holds for every kind of the character, retried together (the engine does the same for a failure it persists itself).
        statements.push({ sql: REAUTH_ALL_SQL, params: [plan.decision.state, plan.nextDueAt, plan.errorCode, owner, holder, kind] });
      }
      try {
        await ctx.store.write('assets.fail', statements);
      } catch (e) {
        return { status: 'failed', outcome: outcomeOfError(e) }; // the row could not be written: the engine records what it can
      }
      return { status: 'failed', persisted: true, state: plan.state, outcome, note: f.kind === 'content' ? plan.errorCode : plan.errorNote };
    }
  }
}

/** The assets runner for pages of `pageSize` rows: ESI's in production (assetsRunner), the fake's in a test that pages by another size. */
export function assetsRunnerOf(o: { pageSize: number }): Runner {
  return { kind: 'assets', timerS: 3600, scope: 'character', subjectOf: x => x, run: ctx => runAssets(ctx, o.pageSize) };
}

/** The corporation snapshot run (`corp_assets`); sync/corp-run.ts wraps it with the reader and roles checks. */
export const runCorpAssets = (ctx: RunContext, pageSize: number = ASSET_PAGE_SIZE): Promise<RunResult> => runAssets(ctx, pageSize);

export const assetsRunner: Runner = assetsRunnerOf({ pageSize: ASSET_PAGE_SIZE });
