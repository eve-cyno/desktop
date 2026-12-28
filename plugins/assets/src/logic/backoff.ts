// The table of how to react to an ESI answer, as a pure function.
import { jitterMs, nextDueAfterSuccess, type JobKind } from './scheduler.js';

export type JobState = 'never' | 'ok' | 'incomplete' | 'error' | 'scope_missing' | 'reauth' | 'no_role' | 'paused';
export type RejectCode = 'not_permitted' | 'bad_params' | 'not_found' | 'unavailable' | 'timeout' | 'rate_limited' | 'internal';

export type Outcome =
  | { kind: 'ok'; fetchedAt: number; expiresAt: number | null }
  /** An answer with status >= 400. `structure`: it came from /universe/structures/{id}. `corp`: it came from /corporations/{id}/... (a 403 there is `no_role`). */
  | { kind: 'http'; status: number; structure?: boolean; corp?: boolean }
  /** A rejection of the host call. `store`: the error came from the plugin's store, not from a call (sync/runners.ts outcomeOfError); its store code (storeCode). */
  | { kind: 'reject'; code: RejectCode; message?: string; store?: string };

export interface JobInfo { kind: JobKind; /** Timer in seconds for the timer rule. */ timerS: number }
export interface Env { now: number; rand: () => number }

export interface Decision {
  /** null: the persisted state is not changed by this outcome. */
  state: JobState | null;
  /** null: no time (the job is not retried by a timer: a structure lookup has its own rule, a stopped job is due at next start). */
  nextDueAt: number | null;
  scope: 'job' | 'character' | 'plugin';
  /** Counts as a failure for the own error guard. */
  guard: boolean;
  stopSession: boolean;
  checkCharacters: boolean;
}

export const RATE_SHARE_MESSAGE = 'plugin rate share exhausted';
export const SHARE_RETRY_MS = 1_000;

const MIN = 60_000;
/** A corporation kind that answered 403 waits this long, unless the user presses Try again. */
export const NO_ROLE_MS = 6 * 3_600_000;
const LADDER_5XX = [MIN, 5 * MIN, 15 * MIN];
const LADDER_TIMEOUT = [30_000, MIN, 5 * MIN, 15 * MIN];
const LADDER_UNAVAILABLE = [MIN, 5 * MIN, 15 * MIN];
const LADDER_RATE = [MIN, MIN, 2 * MIN, 4 * MIN, 8 * MIN, 15 * MIN];

/** `fails` = consecutive failures of the job recorded BEFORE this outcome (0 on the first failure). */
export function classify(outcome: Outcome, job: JobInfo, fails: number, env: Env): Decision {
  const { now, rand } = env;
  const d = (state: JobState | null, nextDueAt: number | null, o: Partial<Decision> = {}): Decision =>
    ({ state, nextDueAt, scope: 'job', guard: false, stopSession: false, checkCharacters: false, ...o });
  const timerRule = (): number => now + job.timerS * 1000 + jitterMs(rand);
  const ladder = (steps: number[]): number => (fails < steps.length ? now + steps[fails]! : timerRule());

  if (outcome.kind === 'ok') {
    return d('ok', nextDueAfterSuccess({ fetchedAt: outcome.fetchedAt, timerS: job.timerS, expiresAt: outcome.expiresAt, rand }));
  }
  if (outcome.kind === 'http') {
    const { status } = outcome;
    if (outcome.structure && (status === 403 || status === 404)) return d(null, null); // one lookup's business
    if (outcome.corp && status === 403) return d('no_role', now + NO_ROLE_MS); // stop the kind for this reader for 6 h or until Try again; an expected answer, not a guard failure
    if (status === 420) return d('paused', now + MIN, { scope: 'plugin', guard: true });
    if (status >= 500) return d('error', ladder(LADDER_5XX), { guard: true });
    return d('error', timerRule(), { guard: true });
  }
  const msg = outcome.message ?? '';
  switch (outcome.code) {
    case 'timeout': return d('error', ladder(LADDER_TIMEOUT), { guard: true });
    case 'rate_limited': return d('paused', now + rateLimitDelayMs(fails, rand), { scope: 'plugin' });
    case 'not_permitted':
      return /has not granted/.test(msg) ? d('scope_missing', now + 15 * MIN) : d('error', null, { stopSession: true });
    case 'unavailable':
      return /re-authorization needed/.test(msg)
        ? d('reauth', now + 15 * MIN, { scope: 'character' })
        : d('error', fails < LADDER_UNAVAILABLE.length ? now + LADDER_UNAVAILABLE[fails]! : now + 15 * MIN);
    case 'not_found': return d(null, null, { stopSession: true, checkCharacters: true });
    case 'bad_params':
    case 'internal': return d('error', null, { stopSession: true });
  }
}

/**
 * rate_limited pause: base 60 s, 60 s, 2, 4, 8, 15 min (cap) for `consecutive` = 0, 1, 2 ... (consecutive rate_limited answers before this one),
 * times (0.8 + 0.4 * rand()): plus or minus 20 %. Calls `rand` exactly once.
 */
export function rateLimitDelayMs(consecutive: number, rand: () => number): number {
  const base = LADDER_RATE[Math.min(Math.max(consecutive, 0), LADDER_RATE.length - 1)]!;
  return Math.round(base * (0.8 + 0.4 * rand()));
}

/** The database queue's refusal (host/src/storehost.ts: one call runs per plugin, at most 32 wait). */
export const DB_QUEUE_FULL_MESSAGE = 'too many database calls';

/**
 * True for a `rate_limited` that the host gave before running the call: its per-plugin call limit (host/src/hostapi/registry.ts, 100 calls a
 * second; the message is the method's name, `db.write`, `esi.get`) or the full database queue. Nothing ran, so the same call may go again at once after a
 * short wait; it says nothing about ESI. ESI's own `rate_limited` texts (the error-limit pause, "ESI asked to slow down", the rate share) never look so.
 */
export function isHostLimit(message: string | undefined): boolean {
  return message === DB_QUEUE_FULL_MESSAGE || /^[a-z]+\.[A-Za-z]+$/.test(message ?? '');
}

/**
 * True for a refusal that asked nothing and clears within a second: the broker's per-plugin share ("plugin rate share exhausted") or the host's own call
 * limit (isHostLimit). A short wait and the same call again: not an error, not a failure count, not a plugin pause.
 */
export function isShareWait(outcome: Outcome): boolean {
  return outcome.kind === 'reject' && outcome.code === 'rate_limited' && (outcome.message === RATE_SHARE_MESSAGE || isHostLimit(outcome.message));
}
