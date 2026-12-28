// Value-point retention at run time. logic/retention.ts decides; this file reads the state, counts and runs the SQL.
//
//   cycle  = at start, every 24 h (a page timer) and after a change of `hourlyDays`:
//            1. the daily thinning with the APPLIED window (meta.hourly_days_applied): the only delete that needs no yes, it moves the boundary on;
//               it waits while an asset run is in flight and runs when the last one ends, then decides again (not after a setting change: that
//               only decides); a stored window that is not 7-365 whole days thins nothing and decides as 365;
//            2. the window decision (decideFromCount): `apply` stores the new window (and clears the question) with no prompt; `ask` hands the question to the page;
//               `wait` and `none` show nothing.
//   Thin now = the thinning with the new window, the new applied window and the cleared question in ONE write (`value.thinNow`). It thins as of the
//            instant the question was counted, so the rows it deletes or promotes are the count the banner showed; points that aged since are the next
//            daily run's. A failure leaves everything as it was, and the question is not asked again before the next start.
//   Not now  = meta.thin_asked_at only. Its value is `<epoch ms>@<days asked for>`: a question about another setting value is a new question, so a
//            change of the setting while the page was closed asks again too ("asks again after 7 days or at the next change"). A change while the
//            page is open clears the key.
//
// The thinning is set-based SQL, never a row list: at the large size (262,800 points) a row list would not fit one write (WRITE_MAX_BYTES). It is the rule
// of planThinning (logic/retention.ts) for every (owner, holder kind, holder, UTC day) group that holds an old hourly point; test/i15-retention.test.ts
// runs both on the same points. The UTC day of `taken_at` is `taken_at / 86400000` (integer division; times are positive epoch ms), never a local day.
import { ASK_AGAIN_MS, MAX_WINDOW_DAYS, cutoffOf, decideFromCount, windowDays, type RetentionDecision } from '../logic/retention.js';
import type { Clock, SettingsPort, SqlValue } from '../ports.js';
import type { Store } from '../store/store.js';
import type { NamedQuery, Statement, WriteBatch } from '../store/queries.js';
import type { EngineEvent } from './events.js';

export const HOURLY_SETTING = 'hourlyDays';
export const DEFAULT_HOURLY_DAYS = 90; // plugin.json hourlyDays default
/** The daily thinning runs once per 24 h of the page's life. */
export const THIN_EVERY_MS = 86_400_000;
const DAY = '86400000';

/** The setting as the window it asks for: whole days, 7 to 365 (the host validates it). Any other value ('', 0, 30.5, 400) reads as the default. */
export function settingDays(v: unknown): number {
  return windowDays(v) ?? DEFAULT_HOURLY_DAYS;
}

// ---- SQL ----------------------------------------------------------------------------------------------------------------------------
// `?1` is the cutoff (now - window days): a point is old when it is hourly and taken_at < ?1. A group member is an old hourly point or a day-tier point
// of the same holder and UTC day. The latest member of a group stays; the order of the three statements keeps that latest member in every step.
const SAME_HOLDER = 'w.owner_char_id = value_point.owner_char_id AND w.holder_kind = value_point.holder_kind AND w.holder_id = value_point.holder_id';
const DAY_END = `(value_point.taken_at / ${DAY} + 1) * ${DAY}`;
const DAY_START = `(value_point.taken_at / ${DAY}) * ${DAY}`;
const MEMBER = "((w.tier = 'hour' AND w.taken_at < ?1) OR w.tier = 'day')";

/** The three statements of one thinning: [day-tier points a later member replaces, old hourly points a later member replaces, promote the rest]. */
export function thinStatements(now: number, windowDays: number): Statement[] {
  const cutoff = cutoffOf(now, windowDays);
  return [
    {
      sql: `DELETE FROM value_point WHERE tier = 'day'
 AND EXISTS (SELECT 1 FROM value_point w WHERE ${SAME_HOLDER} AND w.tier = 'hour' AND w.taken_at < ?1 AND w.taken_at >= ${DAY_START} AND w.taken_at < ${DAY_END})
 AND EXISTS (SELECT 1 FROM value_point w WHERE ${SAME_HOLDER} AND ${MEMBER} AND w.taken_at > value_point.taken_at AND w.taken_at < ${DAY_END})`,
      params: [cutoff],
    },
    {
      sql: `DELETE FROM value_point WHERE tier = 'hour' AND taken_at < ?1
 AND EXISTS (SELECT 1 FROM value_point w WHERE ${SAME_HOLDER} AND ${MEMBER} AND w.taken_at > value_point.taken_at AND w.taken_at < ${DAY_END})`,
      params: [cutoff],
    },
    { sql: "UPDATE value_point SET tier = 'day' WHERE tier = 'hour' AND taken_at < ?1", params: [cutoff] },
  ];
}
/** The hourly rows a thinning changed (deleted or promoted), from the changes of thinStatements in write order: the count the banner shows. */
export const thinnedOf = (changes: readonly number[]): number => (changes[1] ?? 0) + (changes[2] ?? 0);

const setApplied = (days: number): Statement => ({ sql: "INSERT OR REPLACE INTO meta (key, value) VALUES ('hourly_days_applied', ?1)", params: [String(days)] });
const clearAsked: Statement = { sql: "DELETE FROM meta WHERE key = 'thin_asked_at'", params: [] };

/** `value.thin`: the daily thinning with the applied window. */
export const thinWrite = (now: number, applied: number): WriteBatch => ({ name: 'value.thin', statements: thinStatements(now, applied) });
/** `value.thinNow`: the thinning with the new window, the window and the cleared question, in one write. */
export const thinNowWrite = (now: number, to: number): WriteBatch => ({ name: 'value.thinNow', statements: [...thinStatements(now, to), setApplied(to), clearAsked] });
/** `retention.apply`: a window that applies with no question (first run, raising, lowering with nothing to thin). */
export const applyWrite = (days: number): WriteBatch => ({ name: 'retention.apply', statements: [setApplied(days), clearAsked] });
/** `retention.notNow` */
export const notNowWrite = (now: number, to: number): WriteBatch => ({
  name: 'retention.notNow', statements: [{ sql: "INSERT OR REPLACE INTO meta (key, value) VALUES ('thin_asked_at', ?1)", params: [`${now}@${to}`] }],
});
/** `retention.changed`: the setting changed while the page is open; the next decision asks again. */
export const changedWrite = (): WriteBatch => ({ name: 'retention.changed', statements: [clearAsked] });

const stateQuery: NamedQuery = { name: 'retention.state', sql: "SELECT key, value FROM meta WHERE key IN ('hourly_days_applied', 'thin_asked_at')", params: [] };
/** `retention.count`: the hourly points older than `days` days. */
export const countQuery = (now: number, days: number): NamedQuery => ({
  name: 'retention.count', sql: "SELECT COUNT(*) FROM value_point WHERE tier = 'hour' AND taken_at < ?1", params: [cutoffOf(now, days)],
});

/**
 * `applied`: null when no window was ever applied (the first run); the stored window when it is a whole number from 7 to 365; 365 when the stored value
 * is anything else ('0', '', 'abc', '-5', '30.5'): the decision then treats it as the widest window, so a lowering still asks. `appliedOk` is false
 * in both of those cases, and the daily thinning does not run: a bad stored value must never become a cutoff.
 */
export interface RetentionState { applied: number | null; appliedOk: boolean; askedAt: number | null; askedTo: number | null }
const numOr = (v: SqlValue | undefined): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export async function readRetentionState(store: Pick<Store, 'all'>): Promise<RetentionState> {
  const r = await store.all(stateQuery);
  const m = new Map(r.rows.map((x) => [String(x[0]), x[1]]));
  const [at, to] = String(m.get('thin_asked_at') ?? '').split('@');
  const stored = m.has('hourly_days_applied') ? windowDays(m.get('hourly_days_applied')) : null;
  const applied = m.has('hourly_days_applied') ? stored ?? MAX_WINDOW_DAYS : null;
  return { applied, appliedOk: stored !== null, askedAt: numOr(at), askedTo: numOr(to) };
}

// ---- the run ------------------------------------------------------------------------------------------------------------------------
export type ThinResult = { ok: true; thinned: number; to: number } | { ok: false };
export interface RetentionOpts {
  store: Pick<Store, 'all' | 'write'>;
  settings: SettingsPort;
  clock: Pick<Clock, 'now' | 'setTimeout' | 'clearTimeout'>;
  /** The engine's events: the daily thinning waits while an asset run is in flight. */
  events?: { on(h: (e: EngineEvent) => void): () => void };
  /** The decision to ask, or null when nothing is asked (the banner goes). */
  onAsk(d: Extract<RetentionDecision, { action: 'ask' }> | null): void;
}
export interface Retention {
  /** The first cycle, then one every 24 h. */
  start(): Promise<void>;
  /** One cycle (the daily thinning when no asset run is in flight, then the decision). */
  cycle(): Promise<void>;
  /** null: nothing was asked (the banner was already answered). */
  thinNow(): Promise<ThinResult | null>;
  notNow(): Promise<void>;
  stop(): void;
  /** Resolves when the step in flight (a cycle, an answer, a setting change) has ended; after stop() no further step writes. Never rejects. */
  idle(): Promise<void>;
}

export function createRetention(o: RetentionOpts): Retention {
  let stopped = false, failed = false, timer: unknown = null, pendingThin = false;
  let asked: Extract<RetentionDecision, { action: 'ask' }> | null = null, askedNow = 0, waitTimer: unknown = null;
  let queue: Promise<unknown> = Promise.resolve();
  const inFlight = new Set<string>();
  /** One step at a time: a cycle, an answer and a setting change never interleave. */
  const serial = <T>(f: () => Promise<T>): Promise<T> => {
    const p = queue.then(() => (stopped ? (undefined as T) : f()));
    queue = p.catch(() => undefined);
    return p;
  };
  const show = (d: typeof asked, now = 0): void => {
    asked = d;
    askedNow = now;
    o.onAsk(d);
  };
  /**
   * `wait`: decide again when the 7 days since `Not now` are over (the daily cycle would be up to a day late). The delay is at most a day: a browser
   * fires a delay over 2^31-1 ms at once, which would decide, wait and recheck in a loop.
   */
  const recheckAt = (at: number): void => {
    if (waitTimer !== null) o.clock.clearTimeout(waitTimer);
    const ms = Math.min(THIN_EVERY_MS, Math.max(0, at - o.clock.now()));
    waitTimer = stopped ? null : o.clock.setTimeout(() => { waitTimer = null; void serial(async () => { try { await decide(); } catch { /* next cycle */ } }); }, ms);
  };

  async function thinDaily(): Promise<void> {
    if (inFlight.size > 0) { pendingThin = true; return; }
    pendingThin = false;
    const { applied, appliedOk } = await readRetentionState(o.store);
    if (applied === null || !appliedOk) return; // no window yet, or a bad stored value: nothing is thinned until a window is applied
    const w = thinWrite(o.clock.now(), applied);
    try { await o.store.write(w.name, w.statements); } catch { /* history housekeeping: the next cycle tries again */ }
  }

  async function decide(): Promise<void> {
    const now = o.clock.now();
    const raw = (await o.settings.get())[HOURLY_SETTING];
    const st = await readRetentionState(o.store);
    // The host returns only the keys plugin.json declares, and hourlyDays is hidden: a missing key is no wish for a window. An applied window stays (no question, no apply).
    if (raw === undefined && st.applied !== null) { show(null, now); return; }
    const setting = settingDays(raw);
    let count = 0;
    if (st.applied !== null && setting < st.applied) {
      // A missing or non-numeric count is a failure, never 0: 0 would apply the lower window with no question.
      const v = (await o.store.all(countQuery(now, setting))).rows[0]?.[0];
      count = v === undefined || v === null || v === '' ? NaN : Number(v);
      if (!Number.isInteger(count) || count < 0) throw new Error('retention.count: no count');
    }
    // A `Not now` stored in the future (the clock went back) reads as now: it waits 7 days from now, not until then. The time is also stored as now,
    // once: a clamp in memory alone would read the future time again at every decision and wait for good. A failed write keeps the
    // clamp; the next decision (at most a day later) tries again.
    const askedAt = st.askedTo === setting && st.askedAt !== null ? Math.min(st.askedAt, now) : null;
    if (askedAt !== null && st.askedAt! > now) {
      const w = notNowWrite(now, setting);
      try { await o.store.write(w.name, w.statements); } catch { /* the next decision tries again */ }
    }
    const d = decideFromCount({ setting, applied: st.applied, now, askedAt, count: () => count });
    if (d.action === 'apply') {
      const w = applyWrite(d.applied);
      try { await o.store.write(w.name, w.statements); } catch { /* the next cycle decides again */ }
    }
    if (d.action === 'wait' && askedAt !== null) recheckAt(askedAt + ASK_AGAIN_MS);
    show(d.action === 'ask' && !failed ? d : null, now);
  }

  const cycle = (): Promise<void> => serial(async () => {
    try { await thinDaily(); await decide(); } catch { /* the store is down: the next cycle tries again */ }
  });
  const arm = (): void => {
    if (stopped) return;
    timer = o.clock.setTimeout(() => { timer = null; void cycle().then(arm); }, THIN_EVERY_MS);
  };
  const offEvents = o.events?.on((e) => {
    if (!('job' in e) || e.job.kind !== 'assets') return;
    const k = `${e.job.ownerCharId}:${e.job.subjectId}`;
    if (e.type === 'run-start') inFlight.add(k);
    else if (e.type === 'run-end') {
      inFlight.delete(k);
      // The thinning changes the hourly points the banner counted: decide again, so the banner shows what Thin now would thin.
      if (inFlight.size === 0 && pendingThin) void serial(async () => { try { await thinDaily(); await decide(); } catch { /* next cycle */ } });
    }
  });
  o.settings.onChanged((c) => {
    if (stopped || c.key !== HOURLY_SETTING) return;
    void serial(async () => {
      try {
        const w = changedWrite();
        await o.store.write(w.name, w.statements);
        await decide();
      } catch { /* the next cycle decides again */ }
    });
  });

  return {
    async start() { await cycle(); arm(); },
    cycle,
    thinNow: () => serial(async (): Promise<ThinResult | null> => {
      const d = asked, at = askedNow;
      if (d === null) return null;
      show(null);
      const w = thinNowWrite(at, d.to);
      try {
        const changes = await o.store.write(w.name, w.statements);
        return { ok: true, thinned: thinnedOf(changes), to: d.to };
      } catch {
        failed = true; // "It asks again at the next start."
        return { ok: false };
      }
    }),
    notNow: () => serial(async () => {
      const d = asked;
      if (d === null) return;
      show(null);
      const w = notNowWrite(o.clock.now(), d.to);
      try { await o.store.write(w.name, w.statements); } catch { /* not stored: the next cycle asks again */ }
    }),
    stop() {
      stopped = true;
      offEvents?.();
      if (timer !== null) o.clock.clearTimeout(timer);
      if (waitTimer !== null) o.clock.clearTimeout(waitTimer);
      timer = waitTimer = null;
    },
    async idle() {
      let q: Promise<unknown>;
      do { q = queue; await q; } while (q !== queue);
    },
  };
}

/** For tests and the 5.6 rule: `Not now` asks again after this long. */
export { ASK_AGAIN_MS };
