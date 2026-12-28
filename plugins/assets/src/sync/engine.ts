// The sync engine core: the tick loop, the stops, due-job selection through the call gate,
// persistence of outcomes, Sync now, Try again, Pause, the cycle and the events. Runners (sync/runners.ts) do the work of one job.
//
// State: the persisted `sync_state` rows (and `price_book` for the price job) are the truth and are re-read on every tick; the engine
// keeps only an in-memory overlay per job (running, userAsked, notBefore, stoppedThisSession). A job never persists `syncing`.
import type { CharactersPort, Clock, EsiPort, SettingsPort } from '../ports.js';
import type { Store } from '../store/store.js';
import type { Statement } from '../store/queries.js';
import { classify, isShareWait, SHARE_RETRY_MS, type Decision, type JobState, type Outcome } from '../logic/backoff.js';
import { scrubNote } from '../logic/errnote.js';
import { ErrorGuard, PluginPause } from '../logic/guard.js';
import {
  CallGate, SLEEP_GAP_MS, TICK_MS, TIMER_S, applyStartSpread, applyWakeSpread, jitterMs, nextDueAfterSuccess, selectDue,
  type CallKind, type JobKind, type JobView,
} from '../logic/scheduler.js';
import { DENY_WINDOW_MS, LookupWindow, MARKET_DENY_PER_WINDOW, applyTryAgain } from '../logic/structures.js';
import { ASSETS_PATH, EsiClient, STRUCTURE_PATH, type CallStops, type EsiCall } from './esi.js';
import { loadStructureRows } from './structures-run.js';
import { ESI_NO_NAME } from '../logic/names.js';
import { EventBus, type EngineEvent, type JobId } from './events.js';
import {
  RunAborted, builtinRunners, outcomeOfError, storeCode,
  type EsiCalls, type PackIndex, type RunContext, type RunResult, type Runner, type StructureSession, type SyncRow,
} from './runners.js';

export interface EngineDeps {
  store: Store;
  esi: EsiPort;
  characters: CharactersPort;
  settings: SettingsPort;
  clock: Clock;
  rand: () => number;
  /** Default: `builtinRunners()`. */
  runners?: Runner[];
  /**
   * True while the plugin holds the corporation scopes as granted (permissions.get). Default: always false, so a host without the `permissions` namespace
   * and every test that does not ask for it runs no corporation job (the `char_public` and `roles` probes would add rows and calls to them).
   */
  corporations?: () => Promise<boolean>;
  /** Item data for the names and structures runners (decoded once). Default: rejects `unavailable`. */
  pack?: () => Promise<PackIndex>;
  events?: EventBus;
  /** The plugin log (default `console.warn`): one fixed line per distinct non-store tick error name. */
  log?: (line: string) => void;
}

export interface EngineSnapshot {
  firstRunDone: boolean;
  syncPaused: boolean;
  pluginPausedUntil: number;
  guardUntil: number;
  running: number;
  /** The open cycle: characters counted, runs finished, swaps and unchanged confirmations. */
  cycle: { characters: number; finished: number; updated: number } | null;
  /** The jobs stopped for this session, by either writer, with the code that stopped them (status-line entry, Sync details row). */
  stopped: readonly SessionStop[];
}

/**
 * Why a job is stopped for this session. `store`: the outcome write failed with a permanent store code (storeFailed; `code` from storeCode, an unknown
 * error is `internal`). `call`: the call answer cannot be retried (classify's stopSession: bad_params, internal, not_permitted without "has not granted",
 * not_found); `note` is the scrubbed host text the row keeps (not_found keeps no row state, so this is the only record of it).
 */
export interface SessionStop { job: JobId; by: 'store' | 'call'; code: string; note: string | null }

interface Entry extends JobView {
  id: JobId;
  runner: Runner;
  row: SyncRow;
  /** Bumped whenever the row is re-read after a run, so a stale tick read cannot overwrite it. */
  ver: number;
  /** Consecutive store errors while recording this job's outcome (transient codes only); picks the back-off step. */
  storeFails: number;
  /** Consecutive host-limit refusals of the store (a separate count: they are not on the unavailable ladder). */
  limitFails: number;
  /**
   * queueDueNow hit this job while it ran. Its outcome write (persistOk, failed, or the runner's own) puts next_due_at back to the job's own time, so the
   * nudge would be lost: finish() makes the job due now again once the outcome is recorded (an orders sync that lands mid-cycle). A run
   * that failed on a call keeps its retry time instead (finish()).
   */
  dueAgain: boolean;
  /** Why `stoppedThisSession` is set (stopForSession sets both, a recorded success clears both); null while the job is not stopped. */
  stop: Omit<SessionStop, 'job'> | null;
}

interface Cycle { owners: Set<number>; finished: number; updated: number; allUpToDate: boolean }

const SYNC_ROWS_SQL = `SELECT owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, last_try_at, data_as_of, etag, pages, cursor,
  error_code, error_note, fails FROM sync_state`;
const PRICE_ROW_SQL = 'SELECT next_due_at, fetched_at, last_try_at, data_as_of, etag, fails, error_code FROM price_book WHERE id = 1';
const FIRST_RUN_SQL = "SELECT value FROM meta WHERE key = 'first_run_done_at'";
const SYNC_NOW_MIN_AGE_MS = 60_000;
/** Kinds without a timer whose runner names no time (asset_names asks a name again after 24 h). */
const NO_TIMER_DEFAULT_MS = 24 * 3_600_000;
/** The longest a job backs off after a store error. */
const STORE_BACKOFF_MAX_MS = 15 * 60_000;
/** The longest a job waits after the host refused its store call for its call limit (storeFailed). */
const HOST_LIMIT_BACKOFF_MAX_MS = 15_000;
const ATTENTION: readonly JobState[] = ['error', 'incomplete', 'scope_missing', 'reauth'];

const isAssetRun = (kind: JobKind): boolean => kind === 'assets' || kind === 'corp_assets';
const keyOf = (id: JobId): string => `${id.ownerCharId}/${id.kind}/${id.subjectId}`;
const num = (v: unknown): number => Number(v);
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function toSyncRow(r: unknown[]): SyncRow {
  return {
    ownerCharId: num(r[0]), kind: r[1] as JobKind, subjectId: num(r[2]), state: r[3] as JobState, nextDueAt: num(r[4]),
    lastOkAt: numOrNull(r[5]), lastTryAt: numOrNull(r[6]), dataAsOf: numOrNull(r[7]), etag: (r[8] as string | null) ?? null,
    pages: numOrNull(r[9]), cursor: numOrNull(r[10]), errorCode: (r[11] as string | null) ?? null, errorNote: (r[12] as string | null) ?? null, fails: num(r[13]),
  };
}
function toPriceRow(r: unknown[]): SyncRow {
  const errorCode = (r[6] as string | null) ?? null;
  return {
    ownerCharId: 0, kind: 'prices', subjectId: 0, state: errorCode !== null ? 'error' : r[1] === null ? 'never' : 'ok',
    nextDueAt: num(r[0]), lastOkAt: numOrNull(r[1]), lastTryAt: numOrNull(r[2]), dataAsOf: numOrNull(r[3]), etag: (r[4] as string | null) ?? null,
    pages: null, cursor: null, errorCode, errorNote: null, fails: num(r[5]),
  };
}

export class Engine {
  readonly events: EventBus;
  private readonly store: Store;
  private readonly clock: Clock;
  private readonly rand: () => number;
  private readonly runners = new Map<JobKind, Runner>();
  private readonly gate = new CallGate();
  private readonly guard = new ErrorGuard();
  private readonly pause = new PluginPause();
  private readonly client: EsiClient;
  private readonly entries = new Map<string, Entry>();
  private readonly session: StructureSession = {
    window: new LookupWindow(), seeded: null, forbidden: new Set<string>(), market: { window: new LookupWindow(MARKET_DENY_PER_WINDOW, DENY_WINDOW_MS), seeded: null },
  };
  private charIds: number[] = [];
  private ensuredFor = '';
  private firstRunDone = false;
  /** The plugin holds the corporation scopes (EngineDeps.corporations), as of the last reload. */
  private corpOn = false;
  private syncPaused = false;
  private started = false;
  private stopped = false;
  private lastTick: number | null = null;
  private timer: unknown = null;
  private tickP: Promise<void> | null = null;
  private again = false;
  /** Error names of tick() already surfaced. */
  private readonly tickErrors = new Set<string>();
  /** Jobs started whose first call has not yet taken its gate permit: each holds one of the four. */
  private reserved = 0;
  private cycle: Cycle | null = null;
  /** The work that can still write: the start, each tick pass, Sync now, Try again on a place and each run until its outcome is recorded (idle()). */
  private readonly work = new Set<Promise<unknown>>();

  constructor(private readonly d: EngineDeps) {
    this.events = d.events ?? new EventBus();
    this.store = d.store;
    this.clock = d.clock;
    this.rand = d.rand;
    for (const r of d.runners ?? builtinRunners()) this.runners.set(r.kind, r);
    this.client = new EsiClient({ esi: d.esi, gate: this.gate, guard: this.guard, pause: this.pause, clock: d.clock, rand: d.rand });
  }

  // ---- lifecycle

  /**
   * Reads the settings, loads the jobs and runs the first tick. `spread` (default true): every job that is due and has a finished snapshot gets `notBefore = now + 0..60 s`
   * (a job that never synced starts on the first tick). A tick before Start (`meta.first_run_done_at` unset) starts nothing and creates no row.
   */
  start(o: { spread?: boolean } = {}): Promise<void> {
    if (this.started || this.stopped) return Promise.resolve();
    this.started = true;
    return this.track(this.begin(o));
  }

  private async begin(o: { spread?: boolean }): Promise<void> {
    await this.readSettings();
    this.d.settings.onChanged(c => {
      if (c.key !== 'syncPaused') return;
      void this.readSettings().then(() => { if (!this.syncPaused) void this.tick(); });
    });
    await this.reload();
    const now = this.clock.now();
    if (o.spread !== false) {
      const list = [...this.entries.values()];
      const spread = applyStartSpread(list, now, this.rand);
      list.forEach((e, i) => { e.notBefore = spread[i]!.notBefore; });
    }
    this.lastTick = now;
    await this.tick();
  }

  /** No further tick and no further call: running jobs see `shouldAbort()` and their next gated call throws RunAborted. */
  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * Resolves when no start, tick pass, Sync now, Try again on a place or run is in flight. stop() alone does not wait: a run past its last abort check
   * still writes (the asset swap and its value point, the price book, the names). After stop() nothing new starts, so after idle() the engine writes
   * nothing more (Delete everything waits for it). Never rejects.
   */
  async idle(): Promise<void> {
    while (this.work.size > 0) await Promise.allSettled([...this.work]);
  }

  private track<T>(p: Promise<T>): Promise<T> {
    this.work.add(p);
    const done = (): void => { this.work.delete(p); };
    p.then(done, done);
    return p;
  }

  snapshot(): EngineSnapshot {
    return {
      firstRunDone: this.firstRunDone, syncPaused: this.syncPaused, pluginPausedUntil: this.pause.until, guardUntil: this.guard.blockedUntil(),
      running: [...this.entries.values()].filter(e => e.running).length,
      cycle: this.cycle ? { characters: this.cycle.owners.size, finished: this.cycle.finished, updated: this.cycle.updated } : null,
      stopped: [...this.entries.values()].filter(e => e.stop !== null).map(e => ({ job: e.id, ...e.stop! })),
    };
  }

  // ---- user actions (6.7)

  /** Sync now: marks `userAsked` every job whose last try is more than 60 s old. Returns how many were marked. */
  syncNow(): Promise<number> {
    return this.stopped ? Promise.resolve(0) : this.track(this.markAll());
  }

  private async markAll(): Promise<number> {
    await this.reload();
    const now = this.clock.now();
    let n = 0;
    for (const e of this.entries.values()) {
      if (e.running || e.userAsked) continue;
      if (e.row.lastTryAt === null || now - e.row.lastTryAt > SYNC_NOW_MIN_AGE_MS) { e.userAsked = true; n++; }
    }
    if (n > 0) void this.tick();
    return n;
  }

  /** Try again: `userAsked` for one job. False when the job is unknown (or its character left). */
  async tryAgain(job: JobId): Promise<boolean> {
    const e = this.entries.get(keyOf(job));
    if (!e) return false;
    e.userAsked = true;
    void this.tick();
    return true;
  }

  /**
   * Try again on a place (6.6): deletes nothing; every `forbidden` row of the structure gets `retry_at = now`, the structure leaves the
   * session's 403 set, and the structures job of the first character is queued as user-asked.
   */
  tryAgainPlace(structureId: number): Promise<void> {
    return this.stopped ? Promise.resolve() : this.track(this.retryPlace(structureId));
  }

  private async retryPlace(structureId: number): Promise<void> {
    const now = this.clock.now();
    applyTryAgain(await loadStructureRows(this.store), structureId, now, this.session.forbidden);
    await this.store.write('structures.tryagain', [{ sql: "UPDATE structure SET retry_at = ?1 WHERE structure_id = ?2 AND state = 'forbidden'", params: [now, structureId] }]);
    const jobs = [...this.entries.values()].filter(e => e.kind === 'structures' && !e.running);
    jobs.sort((a, b) => this.charPos(a.ownerCharId) - this.charPos(b.ownerCharId));
    if (jobs[0]) jobs[0].userAsked = true;
    void this.tick();
  }

  // ---- the tick

  /** One pass: reload, wake spread, select, start. Concurrent calls collapse into the running pass plus one more. */
  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.tickP) { this.again = true; return this.tickP; }
    const p = (async () => {
      try {
        do { this.again = false; await this.tickOnce(); } while (this.again && !this.stopped);
      } catch (e) {
        // A store error (unavailable, timeout, rate_limited) is transient: the next tick tries again, silently. Anything else is a bug in the engine or a runner and
        // would otherwise stop all sync with nothing shown: it is logged once per distinct error name, as a name only, never the message.
        this.surfaceTickError(e);
      }
      // The slot is released in the same synchronous step that leaves the loop. A tick() call from a microtask between here and a later
      // .finally() would set `again` with nobody left to read it, and a timer firing there would end the timer chain for good.
      this.tickP = null;
      this.schedule();
    })();
    this.tickP = p;
    return this.track(p);
  }

  private surfaceTickError(e: unknown): void {
    // Nothing here may throw: tick() reschedules after this call, and a throw would end the timer chain for good.
    try {
      const code = (e as { code?: unknown } | null)?.code;
      if (code === 'unavailable' || code === 'timeout' || code === 'rate_limited') return; // rate_limited: the host's call limit, gone within a second
      const raw = e instanceof Error ? e.name : typeof e;
      const name = String(raw).replace(/[^A-Za-z_]/g, '') || 'Error';
      if (this.tickErrors.has(name)) return;
      this.tickErrors.add(name);
      // Fixed text plus the error's name: never the message, ids or names.
      (this.d.log ?? ((line: string) => { console.warn(line); }))(`assets sync: tick failed (${name}); the next tick tries again`);
    } catch { /* a failing log or an odd error object is not worth the timer chain */ }
  }

  private schedule(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = this.stopped ? null : this.clock.setTimeout(() => { this.timer = null; void this.tick(); }, TICK_MS);
  }

  private async tickOnce(): Promise<void> {
    await this.reload();
    if (this.stopped) return;
    const now = this.clock.now();
    if (this.lastTick !== null && now - this.lastTick > SLEEP_GAP_MS) {
      const list = [...this.entries.values()];
      const spread = applyWakeSpread(list, this.lastTick, now, this.rand);
      list.forEach((e, i) => { e.notBefore = spread[i]!.notBefore; });
    }
    this.lastTick = now;
    const due = selectDue({
      jobs: [...this.entries.values()], now, charOrder: this.charIds,
      stops: { firstRunDone: this.firstRunDone, syncPaused: this.syncPaused, pluginPausedUntil: this.pause.until, guardUntil: this.guard.blockedUntil() },
    }) as Entry[];
    for (const e of due) {
      if (e.running) continue; // isDue selects a running user-asked job; it never starts twice
      if (4 - this.gate.inFlight - this.reserved < 1) break; // a job starts only if its first call can get a permit
      if (e.runner.exclusive && this.isRunning(e.kind)) continue;
      if (isAssetRun(e.kind) && !this.gate.tryStartAssetRun()) continue; // one asset run at a time, a corporation's too
      this.launch(e);
    }
    this.trackCycle(now);
  }

  // ---- state loading

  private async readSettings(): Promise<void> {
    const s = await this.d.settings.get();
    this.syncPaused = s.syncPaused === true;
  }

  private charPos(id: number): number {
    const i = this.charIds.indexOf(id);
    return i < 0 ? this.charIds.length : i;
  }

  /** Re-reads the characters, the Start flag and every job row. Rows of a running job, or of one re-read after a run during this read, are kept. */
  private async reload(): Promise<void> {
    const ids = (await this.d.characters.list()).map(c => c.id);
    this.charIds = ids;
    const first = await this.store.all({ name: 'engine.first-run', sql: FIRST_RUN_SQL, params: [] });
    this.firstRunDone = first.rows.length > 0;
    this.corpOn = this.d.corporations ? await this.d.corporations().catch(() => false) : false;
    const key = `${ids.join(',')}${this.corpOn ? '+corp' : ''}${this.d.corporations ? '+aware' : ''}`;
    if (this.firstRunDone && key !== this.ensuredFor) { await this.ensureRows(ids); this.ensuredFor = key; }

    const seen = new Map<string, number>();
    for (const [k, e] of this.entries) seen.set(k, e.ver);
    const found = new Set<string>();
    const have = new Set(ids);
    const rows = (await this.store.all({ name: 'engine.rows', sql: SYNC_ROWS_SQL, params: [] })).rows.map(toSyncRow);
    if (this.runners.has('prices') && ids.length > 0) {
      const p = await this.store.all({ name: 'engine.price', sql: PRICE_ROW_SQL, params: [] });
      if (p.rows[0]) rows.push(toPriceRow(p.rows[0]));
    }
    for (const row of rows) {
      const runner = this.runners.get(row.kind);
      if (!runner || (runner.scope === 'character' && !have.has(row.ownerCharId))) continue; // an absent owner is hidden at once
      if (runner.corp && !this.corpOn && !this.always(runner)) continue; // corporation data is off: no job
      const id: JobId = { ownerCharId: row.ownerCharId, kind: row.kind, subjectId: row.subjectId };
      const k = keyOf(id);
      found.add(k);
      const e = this.entries.get(k);
      if (!e) {
        this.entries.set(k, {
          id, runner, row, ver: 0, ownerCharId: row.ownerCharId, kind: row.kind, subjectId: row.subjectId, nextDueAt: row.nextDueAt,
          notBefore: 0, running: false, userAsked: false, stoppedThisSession: false, stop: null, storeFails: 0, limitFails: 0, dueAgain: false, neverSynced: row.lastOkAt === null,
        });
      } else if (!e.running && e.ver === seen.get(k)) {
        e.row = row;
        e.nextDueAt = row.nextDueAt;
        e.neverSynced = row.lastOkAt === null;
      }
    }
    for (const [k, e] of this.entries) if (!found.has(k) && !e.running) this.entries.delete(k);
  }

  /** A corporation kind that runs without the grant (`char_public`), on a host that can say whether it is granted. */
  private always(r: Runner): boolean { return r.corp?.always === true && this.d.corporations !== undefined; }

  /** `INSERT OR IGNORE` the sync_state rows of every character-scope runner, due now (6.7 Start). */
  private async ensureRows(ids: number[]): Promise<void> {
    const now = this.clock.now();
    const statements: Statement[] = [];
    for (const id of ids) {
      for (const r of this.runners.values()) {
        if (r.scope !== 'character' || r.corp?.lazy || (r.corp && !this.corpOn && !this.always(r))) continue;
        statements.push({
          sql: "INSERT OR IGNORE INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at) VALUES (?1, ?2, ?3, 'never', ?4)",
          params: [id, r.kind, r.subjectOf(id), now],
        });
      }
    }
    if (statements.length > 0) await this.store.write('sync.rows', statements);
  }

  /** Re-reads one job's row after its run. */
  private async refresh(e: Entry): Promise<void> {
    const r = e.kind === 'prices'
      ? (await this.store.all({ name: 'engine.price', sql: PRICE_ROW_SQL, params: [] })).rows[0]
      : (await this.store.all({
        name: 'engine.row', sql: `${SYNC_ROWS_SQL} WHERE owner_char_id = ?1 AND kind = ?2 AND subject_id = ?3`, params: [e.ownerCharId, e.kind, e.subjectId],
      })).rows[0];
    if (!r) return;
    e.row = e.kind === 'prices' ? toPriceRow(r) : toSyncRow(r);
    e.nextDueAt = e.row.nextDueAt;
    e.ver++;
  }

  // ---- running a job

  private launch(e: Entry): void {
    const asked = e.userAsked;
    e.userAsked = false; // consumed: isDue would select a running user-asked job again
    e.running = true;
    this.reserved++;
    if (e.kind === 'assets' && !this.cycle) this.openCycle(e);
    this.events.emit({ type: 'run-start', job: e.id, ...(e.row.lastOkAt === null ? { first: true as const } : {}) });
    const calls = this.makeCalls(e, asked);
    const ctx: RunContext = {
      job: e.id, userAsked: asked, row: e.row, store: this.store, esi: calls.esi, esiPort: calls.port, clock: this.clock, rand: this.rand,
      events: this.events, characters: this.charIds, structures: this.session,
      pack: this.d.pack ?? (() => Promise.reject(Object.assign(new Error('item data pack not loaded'), { code: 'unavailable' }))),
      shouldAbort: () => this.shouldAbort(e),
      waitForCalls: () => this.waitForCalls(e, asked),
      queueDueNow: (kind, owner, subject) => this.queueDueNow(kind, owner, subject),
      corporationsOn: this.corpOn,
    };
    void this.track((async () => {
      let result: RunResult;
      try {
        result = await e.runner.run(ctx);
      } catch (err) {
        result = err instanceof RunAborted ? { status: 'aborted' } : { status: 'failed', outcome: outcomeOfError(err) };
      } finally {
        calls.release();
      }
      await this.finish(e, asked, result);
    })());
  }

  private isRunning(kind: JobKind): boolean {
    for (const e of this.entries.values()) if (e.kind === kind && e.running) return true;
    return false;
  }

  private shouldAbort(e: Entry): boolean {
    return this.stopped || this.syncPaused || (e.runner.scope === 'character' && !this.charIds.includes(e.ownerCharId));
  }

  /** Resolves when a call of this job may start: waits out a plugin pause and, for a job not user-asked, the own guard. */
  private async waitForCalls(e: Entry, asked: boolean): Promise<void> {
    for (;;) {
      const ms = this.callWait(e, asked);
      if (ms <= 0) return;
      await new Promise<void>(resolve => { this.clock.setTimeout(() => resolve(), ms); });
    }
  }

  /** The stops of one job as a number (CallStops): ms until a call may start, 0 when it may; throws RunAborted on Pause, stop or a removed owner. */
  private callWait(e: Entry, asked: boolean): number {
    if (this.shouldAbort(e)) throw new RunAborted(this.stopped ? 'engine stopped' : this.syncPaused ? 'paused' : 'owner left');
    const until = Math.max(this.pause.until, asked ? 0 : this.guard.blockedUntil());
    return Math.max(0, until - this.clock.now());
  }

  /** The job's ESI calls: each waits for the stops, then takes its permit from the gate (inside EsiClient). The first one frees the job's reservation. */
  private makeCalls(e: Entry, asked: boolean): { esi: EsiCalls; port: EsiPort; release: () => void } {
    let touched = false;
    const release = (): void => { if (!touched) { touched = true; this.reserved--; } };
    const gated = async <T>(f: () => Promise<T>): Promise<T> => {
      await this.waitForCalls(e, asked);
      release(); // the call below takes its permit synchronously
      return f();
    };
    const c = this.client;
    /** The sync report reads the answer of every call as an event; a subscriber's failure is its own (EventBus.emit). */
    const seen = (r: EsiCall, call: Extract<EngineEvent, { type: 'call' }>['call'], page: number | null, asked: number | null): EsiCall => {
      const body = Array.isArray(r.body) ? r.body : null;
      this.events.emit({
        type: 'call', job: e.id, call, page, status: r.status, fromCache: r.meta?.fromCache === true, shareWaits: r.shareWaits ?? 0,
        rows: body === null ? null : body.length, asked,
        none: call === 'lookup' && body !== null ? body.filter(x => (x as { name?: unknown } | null)?.name === ESI_NO_NAME).length : 0,
        lastModified: r.meta?.lastModified ?? null, etag: r.meta?.etag ?? null,
      });
      return r;
    };
    /** Handed to every client call: the same stops again before each retry and after the gate permit (see CallStops). */
    const stops: CallStops = () => this.callWait(e, asked);
    const esi: EsiCalls = {
      assetsPage: async (characterId, page, _stops, opts) => seen(await gated(() => c.assetsPage(characterId, page, stops, opts)), 'page', page, null),
      structure: async (characterId, structureId) => seen(await gated(() => c.structure(characterId, structureId, stops)), 'structure', null, null),
      prices: characterId => gated(() => c.prices(characterId, stops)),
      get: async (p, call: CallKind = { assetPage: false }) => {
        const r = await gated(() => c.get(p, call, stops));
        const page = typeof p.query?.page === 'number' ? p.query.page : null;
        return seen(r, call.assetPage ? 'page' : STRUCTURE_PATH.test(p.path) ? 'structure' : 'get', page, null);
      },
      lookup: async p => seen(await gated(() => c.lookup(p, stops)), 'lookup', null, p.ids.length),
    };
    const throwing = (r: EsiCall): EsiCall => {
      if (r.outcome.kind === 'reject') throw Object.assign(new Error(r.outcome.message ?? r.outcome.code), { code: r.outcome.code });
      return r;
    };
    const port: EsiPort = {
      get: async p => {
        const r = throwing(await esi.get(p, { assetPage: ASSETS_PATH.test(p.path) }));
        return { status: r.status!, body: r.body, ...r.meta! };
      },
      lookup: async p => {
        const r = throwing(await esi.lookup(p));
        return { status: r.status!, body: r.body };
      },
    };
    return { esi, port, release };
  }

  /**
   * Makes one job due now, from outside a run (a station added in the Stations dialog makes the station-book job of the first enabled character due). The same
   * path as a runner's ctx.queueDueNow, so a job that is running keeps the nudge (Entry.dueAgain) instead of its outcome write putting the time back. Like a
   * runner's nudge it starts no tick: the next tick (at most 10 s) runs the job.
   */
  nudge(kind: JobKind, ownerCharId: number, subjectId: number): Promise<void> {
    return this.stopped ? Promise.resolve() : this.track(this.queueDueNow(kind, ownerCharId, subjectId));
  }

  private async queueDueNow(kind: JobKind, ownerCharId: number, subjectId: number): Promise<void> {
    const now = this.clock.now();
    const e = this.entries.get(keyOf({ ownerCharId, kind, subjectId }));
    // Marked before the write: a run that ends while the write is in flight still sees the mark (finish() reads it after its own outcome write).
    if (e?.running) e.dueAgain = true;
    await this.store.write('sync.due-now', [{
      sql: 'UPDATE sync_state SET next_due_at = MIN(next_due_at, ?1) WHERE owner_char_id = ?2 AND kind = ?3 AND subject_id = ?4',
      params: [now, ownerCharId, kind, subjectId],
    }]);
    if (e && !e.running) this.dueInMemory(e, now);
  }

  private dueInMemory(e: Entry, now: number): void {
    e.nextDueAt = Math.min(e.nextDueAt, now);
    e.row = { ...e.row, nextDueAt: e.nextDueAt };
    e.ver++;
  }

  /**
   * A nudge hit the job while it ran (Entry.dueAgain): after the outcome write, next_due_at = min(next, now) in the store and in memory. Only sync_state rows:
   * nothing nudges `prices` (its state is in price_book, and queueDueNow writes sync_state only), so a prices entry never carries the mark.
   */
  private async dueAgainNow(e: Entry): Promise<void> {
    if (!e.dueAgain) return;
    const now = this.clock.now();
    await this.store.write('sync.due-again', [{
      sql: 'UPDATE sync_state SET next_due_at = MIN(next_due_at, ?1) WHERE owner_char_id = ?2 AND kind = ?3 AND subject_id = ?4', params: [now, e.ownerCharId, e.kind, e.subjectId],
    }]);
    e.dueAgain = false;
    this.dueInMemory(e, now);
  }

  // ---- the end of a run

  private async finish(e: Entry, asked: boolean, result: RunResult): Promise<void> {
    if (isAssetRun(e.kind)) this.gate.endAssetRun();
    // `running` stays on until the outcome is persisted and re-read: a tick that reloads in between must not see the old row of an idle job.
    // No run-end after stop(): nothing is recorded (the persisted row stays as it was) and the session is over. Every stop() ends with the page starting
    // again (pagehide; Restore and Delete everything reload once their dialog closes), so the subscribers' state (the status feed's running job and
    // progress entry) goes with the page, while a run-end would wake them (Places, the Stations dialog, the first-sync view) during the delete.
    if (this.stopped) { e.running = false; e.dueAgain = false; return; }
    let kick = true;
    /** A run-end was sent: the catch below sends one only for a run that has none. */
    let ended = false;
    try {
      if (result.status === 'aborted') {
        // Pause, stop or removal: the persisted row stays as it was and the job is still due.
        e.userAsked = asked;
        kick = false;
        ended = true;
        this.events.emit({ type: 'run-end', job: e.id, result: 'aborted', state: null, errorCode: null });
        return;
      }
      let state: JobState | null = null;
      let errorCode: string | null = null;
      let failNote: string | null = null;
      if (result.status === 'ok') {
        if (!result.persisted) await this.persistOk(e, result);
        // A recorded success ends a stop of either writer (a store error, a call answer), so a Try again that works puts the job back on its schedule.
        // Only a success does: a Try again that fails again, on the same call or on another one, leaves the job stopped.
        e.stoppedThisSession = false;
        e.stop = null;
        state = 'ok';
        this.countRun(e, result.upToDate === true);
      } else {
        const r = await this.failed(e, result);
        state = r.state;
        errorCode = r.errorCode;
        failNote = r.note;
      }
      // A nudge that hit the run makes the job due now after an ok end, and after a runner that failed on the content (outcome kind ok, a malformed body):
      // its calls went fine and it has no retry ladder. A failed call keeps its retry time (the ladder, no_role's 6 h, reauth's 15 min): the retry reads the
      // input the nudge was about, and running at once would call what just failed again. That mark is cleared without a write (finally).
      const dueAgain = result.status === 'ok' || result.outcome.kind === 'ok';
      await this.afterRecorded(e, result.status === 'ok', dueAgain);
      const upToDate = result.status === 'ok' && result.upToDate === true;
      const note = result.status === 'failed' && typeof result.note === 'string' ? result.note : null;
      ended = true;
      this.events.emit({
        type: 'run-end', job: e.id, result: result.status === 'ok' ? 'ok' : 'failed', state, errorCode,
        ...(upToDate ? { upToDate: true as const } : {}), ...(note !== null ? { note } : {}), ...(failNote !== null && note === null ? { message: failNote } : {}),
        ...(result.status === 'failed' && result.persisted === true && result.state === 'incomplete' ? { incomplete: true as const } : {}),
        // The failure left the job stopped for this session (failed() above, or an earlier stop a Try again did not end)
        ...(result.status === 'failed' && e.stoppedThisSession ? { stopped: true as const } : {}),
      });
      // A character without the corporation scopes answers `roles` with scope_missing every 15 minutes: that is the normal state of a character the user did not turn the data on for.
      const quiet = (e.runner.corp !== undefined || e.runner.optionalScope === true) && state === 'scope_missing';
      if (result.status === 'failed' && state !== null && ATTENTION.includes(state) && !quiet) this.events.emit({ type: 'attention', job: e.id, state, errorCode });
      e.storeFails = 0;
      e.limitFails = 0;
    } catch (err) {
      // The outcome write (persistOk or failed) threw: nothing was recorded. The run still ends for the subscribers, as failed with the store marker
      // (`state` null: the persisted row is as it was), or the status feed would keep its running job and progress entry, for the whole session when
      // the error stops the job. storeFailed first: the run-end says whether the job is now stopped for this session (the first-sync card reads it).
      this.storeFailed(e, err);
      if (!ended) this.events.emit({ type: 'run-end', job: e.id, result: 'failed', state: null, errorCode: storeCode(err), note: 'store', ...(e.stoppedThisSession ? { stopped: true as const } : {}) });
    } finally {
      // A mark left here came after dueAgainNow (its write follows the outcome write, so the store is due now and the next reload reads it), or the run was
      // aborted (the row was never rewritten: the nudge's write stands), or the run failed on a call (its retry time stands, see above), or a store error kept
      // the outcome or the due-again write from landing (the job then waits for its back-off or the next nudge, as for any store error there). Either way it
      // must not make a later, unrelated run due again.
      e.dueAgain = false;
      e.running = false;
      this.trackCycle(this.clock.now());
      if (kick && !this.stopped) void this.tick();
    }
  }

  /**
   * After the outcome is in the store: make the job due again if a nudge hit it while it ran and `dueAgain` allows it (dueAgainNow, in its own try: a failed
   * due-again write loses that nudge only, the job keeps its recorded time), wake the character's `reauth` kinds (on success) and re-read the row. A store error here no longer reaches storeFailed:
   * the row is recorded and no longer due, so the job would not run again and its run-end would never be sent (seen once: the first sync stayed at `5 of 6` and
   * `Prices: loading` with every row ok). The entry keeps its old row, marked so that no reload started earlier writes over it, and waits a moment:
   * the next tick reads the row again before it selects anything. A failed wake leaves those kinds at their own retry time.
   */
  private async afterRecorded(e: Entry, ok: boolean, dueAgain: boolean): Promise<void> {
    if (dueAgain) {
      try { await this.dueAgainNow(e); } catch { /* the nudge is lost (the job keeps its recorded time); the wake and the re-read below still run */ }
    }
    try {
      if (ok) await this.wakeReauth(e);
      await this.refresh(e);
    } catch {
      e.ver++;
      e.notBefore = Math.max(e.notBefore, this.clock.now() + SHARE_RETRY_MS);
    }
  }

  /**
   * The store failed while the outcome was recorded; the persisted row is as it was, so the job stays due. Transient codes (`unavailable`: the host
   * restarts its DB process after a time-cap kill; `timeout`) back the job off by the classify() ladder of that code, at most 15 min, and count up
   * until an outcome is recorded. Permanent ones (`too_large`: the quota is full; `bad_params`, `internal`, or an error without a store code: a bug)
   * would fail the same way again: the job is stopped for the session, as classify() does for bad_params and internal (Try again still runs it).
   * `rate_limited` is the host's call limit or its full database queue: the call did not run, so the job runs again after a short wait
   * (SHARE_RETRY_MS doubling per consecutive refusal, at most 15 s). It never stops the job: that left it `never` with no error and its first-sync line open.
   */
  private storeFailed(e: Entry, err: unknown): void {
    const code = (err as { code?: unknown } | null)?.code;
    if (code === 'rate_limited') {
      e.notBefore = this.clock.now() + Math.min(SHARE_RETRY_MS * 2 ** Math.min(e.limitFails, 4), HOST_LIMIT_BACKOFF_MAX_MS) + Math.floor(this.rand() * SHARE_RETRY_MS);
      e.limitFails++;
      return;
    }
    if (code !== 'unavailable' && code !== 'timeout') { this.stopForSession(e, 'store', storeCode(err), null); return; }
    const now = this.clock.now();
    const d = classify({ kind: 'reject', code }, { kind: e.kind, timerS: this.timerOf(e) }, e.storeFails, { now, rand: this.rand });
    e.storeFails++;
    e.notBefore = Math.min(d.nextDueAt ?? now + STORE_BACKOFF_MAX_MS, now + STORE_BACKOFF_MAX_MS);
  }

  /** The one place a job is stopped for the session, by either writer; `stop` keeps why for snapshot().stopped (the status-line entry and the Sync details row). */
  private stopForSession(e: Entry, by: SessionStop['by'], code: string, note: string | null): void {
    e.stoppedThisSession = true;
    e.stop = { by, code, note };
  }

  private timerOf(e: Entry): number { return e.runner.timerS ?? TIMER_S[e.kind] ?? 3600; }

  private async persistOk(e: Entry, r: Extract<RunResult, { status: 'ok' }>): Promise<void> {
    const fetchedAt = r.fetchedAt ?? this.clock.now();
    const timer = e.runner.timerS;
    const next = r.nextDueAt ?? (timer !== null
      ? nextDueAfterSuccess({ fetchedAt, timerS: timer, expiresAt: r.expiresAt ?? null, rand: this.rand })
      : fetchedAt + NO_TIMER_DEFAULT_MS + jitterMs(this.rand));
    if (e.kind === 'prices') {
      // The local job keeps its state in price_book; the real runner writes it with the book, this covers a runner that does not.
      await this.store.write('sync.ok', [{
        sql: 'UPDATE price_book SET fetched_at = ?1, last_try_at = ?1, next_due_at = ?2, fails = 0, error_code = NULL WHERE id = 1', params: [fetchedAt, next],
      }]);
      return;
    }
    const sets = ["state = 'ok'", 'last_ok_at = ?1', 'last_try_at = ?1', 'next_due_at = ?2', 'fails = 0', 'error_code = NULL', 'error_note = NULL'];
    const params: (number | string | null)[] = [fetchedAt, next];
    if (r.cursor !== undefined) { sets.push(`cursor = ?${params.length + 1}`); params.push(r.cursor); }
    if (r.pages !== undefined) { sets.push(`pages = ?${params.length + 1}`); params.push(r.pages); }
    const n = params.length;
    params.push(e.ownerCharId, e.kind, e.subjectId);
    await this.store.write('sync.ok', [{
      sql: `UPDATE sync_state SET ${sets.join(', ')} WHERE owner_char_id = ?${n + 1} AND kind = ?${n + 2} AND subject_id = ?${n + 3}`, params,
    }]);
  }

  /** A success of a character makes its other `reauth` kinds due now (6.1). */
  private async wakeReauth(e: Entry): Promise<void> {
    if (e.runner.scope !== 'character') return;
    const others = [...this.entries.values()].filter(o => o !== e && o.ownerCharId === e.ownerCharId && o.row.state === 'reauth');
    if (others.length === 0) return;
    await this.store.write('sync.wake', [{
      sql: "UPDATE sync_state SET next_due_at = MIN(next_due_at, ?1) WHERE owner_char_id = ?2 AND state = 'reauth' AND NOT (kind = ?3 AND subject_id = ?4)",
      params: [this.clock.now(), e.ownerCharId, e.kind, e.subjectId],
    }]);
  }

  /** classify() (6.4), the persisted failure unless the runner wrote it, and the effects on the session, the character and the events. */
  private async failed(e: Entry, r: Extract<RunResult, { status: 'failed' }>): Promise<{ state: JobState | null; errorCode: string | null; note: string | null }> {
    const now = this.clock.now();
    const o: Outcome = r.outcome;
    const errorCode = o.kind === 'http' ? (o.corp === true && r.note === 'roles' ? 'roles' : String(o.status)) : o.kind === 'reject' ? o.code : (r.note ?? null);
    if (o.kind === 'ok') return { state: r.state ?? 'error', errorCode, note: r.note ?? null }; // the runner failed on the content (a malformed book), not on a call
    if (!r.persisted && isShareWait(o)) {
      // The broker's per-plugin share: a short wait, not an error and not a pause (the client does not pause for it either).
      e.notBefore = now + SHARE_RETRY_MS;
      return { state: null, errorCode: null, note: null };
    }
    const d: Decision = classify(o, { kind: e.kind, timerS: this.timerOf(e) }, e.row.fails, { now, rand: this.rand });
    // The host's refusal text, scrubbed, unless the runner wrote a note or the state says it all (reauth, scope_missing).
    const note = r.note ?? (o.kind === 'reject' && o.message && d.state !== 'reauth' && d.state !== 'scope_missing' ? scrubNote(o.message) || null : null);
    // A store failure inside the run (an error the store threw, as outcomeOfError marks it, or a failure the runner persisted with the note `store`) stops the job as the
    // store's, with the store code (too_large then keeps its database-full banner and adds no entry); only a call answer is a `call` stop.
    const storeHit = o.kind === 'reject' && o.store !== undefined ? o.store : r.persisted === true && r.note === 'store' ? (o.kind === 'reject' ? o.code : errorCode ?? 'internal') : null;
    if (d.stopSession) {
      if (storeHit !== null) this.stopForSession(e, 'store', storeHit, null);
      else this.stopForSession(e, 'call', errorCode ?? 'internal', note);
    }
    if (d.checkCharacters) this.events.emit({ type: 'characters-check', job: e.id });
    if (!r.persisted) {
      const next = d.scope === 'plugin' && d.nextDueAt !== null ? Math.max(d.nextDueAt, this.pause.until) : d.nextDueAt;
      const statements: Statement[] = e.kind === 'prices' ? [{
        sql: 'UPDATE price_book SET error_code = ?1, fails = fails + 1, last_try_at = ?2, next_due_at = COALESCE(?3, next_due_at) WHERE id = 1',
        params: [errorCode, now, next],
      }] : [{
        sql: `UPDATE sync_state SET state = COALESCE(?1, state), last_try_at = ?2, next_due_at = COALESCE(?3, next_due_at), error_code = ?4, error_note = ?5,
  fails = fails + 1 WHERE owner_char_id = ?6 AND kind = ?7 AND subject_id = ?8`,
        params: [d.state, now, next, errorCode, note, e.ownerCharId, e.kind, e.subjectId],
      }];
      if (d.scope === 'character' && d.state !== null && next !== null) {
        // "re-authorization needed" holds for every kind of the character, retried together.
        statements.push({
          sql: 'UPDATE sync_state SET state = ?1, next_due_at = ?2, error_code = ?3 WHERE owner_char_id = ?4 AND NOT (kind = ?5 AND subject_id = ?6)',
          params: [d.state, next, errorCode, e.ownerCharId, e.kind, e.subjectId],
        });
      }
      await this.store.write('sync.fail', statements);
    }
    return { state: d.state ?? r.state ?? null, errorCode, note };
  }

  // ---- the cycle (6.7)

  /** Due, not running, not stopped: `notBefore` is ignored so the start-up spread does not close and reopen the cycle between runs. */
  private pending(e: Entry, now: number): boolean {
    return !e.running && !e.stoppedThisSession && (e.userAsked || now >= e.nextDueAt);
  }

  private assetJobs(): Entry[] { return [...this.entries.values()].filter(e => e.kind === 'assets'); }

  private openCycle(first: Entry): void {
    const now = this.clock.now();
    const owners = new Set<number>([first.ownerCharId]);
    for (const e of this.assetJobs()) if (e.running || this.pending(e, now)) owners.add(e.ownerCharId);
    this.cycle = { owners, finished: 0, updated: 0, allUpToDate: true };
    this.events.emit({ type: 'cycle-start', characters: owners.size });
  }

  /** An asset run that ended `ok` (a swap or an unchanged confirmation). */
  private countRun(e: Entry, upToDate: boolean): void {
    if (e.kind !== 'assets' || !this.cycle) return;
    this.cycle.finished++;
    this.cycle.updated++;
    if (!upToDate) this.cycle.allUpToDate = false;
  }

  /** Adds characters whose asset job became due during the cycle; closes the cycle when no asset job is due or running. */
  private trackCycle(now: number): void {
    const c = this.cycle;
    if (!c) return;
    let open = false;
    for (const e of this.assetJobs()) {
      if (e.running || this.pending(e, now)) { open = true; c.owners.add(e.ownerCharId); }
    }
    if (open) return;
    this.cycle = null;
    // A job stopped for this session does not run at its time (a call stop keeps its old next_due_at): Up to date would name a past time
    const next = this.assetJobs().filter(e => !e.stoppedThisSession).map(e => e.nextDueAt);
    this.events.emit({
      type: 'cycle-end', characters: c.owners.size, updated: c.updated, upToDate: c.updated > 0 && c.allUpToDate,
      nextAssetDueAt: next.length > 0 ? Math.min(...next) : null,
    });
  }
}
