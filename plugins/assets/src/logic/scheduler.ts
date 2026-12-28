// Pure scheduling rules: next due time, priority classes, due-job selection, start-up spread, call gate.
// No DOM, no host, no timers: the clock and the random source are passed in.
export type JobKind =
  | 'assets' | 'asset_names' | 'structures' | 'prices'
  // The watched stations' order books; one job for the plugin, run by the first enabled character's row.
  | 'station_book'
  | 'wallet' | 'orders' | 'jobs' | 'contracts' | 'journal' | 'transactions' | 'names' | 'orders_history' | 'contract_items'
  // `char_public` and `roles` are a character's own jobs (subject = the character); the `corp_*` kinds belong to the reader and carry the corporation id as subject.
  | 'char_public' | 'roles' | 'corp_assets' | 'corp_asset_names' | 'corp_divisions' | 'corp_orders' | 'corp_jobs' | 'corp_wallets'
  // The blueprint list of a character (`blueprints`) and of the corporation its reader reads (`corp_blueprints`, subject = the corporation).
  | 'blueprints' | 'corp_blueprints';

/** Timers in seconds (6.2). `null`: no fixed timer (asset_names after each swap, structures per 6.5, names after new party ids). */
export const TIMER_S: Record<JobKind, number | null> = {
  assets: 3600, prices: 3600, asset_names: null, structures: null, station_book: null,
  wallet: 120, journal: 3600, transactions: 3600, orders: 1200, jobs: 300, contracts: 300, names: null, orders_history: 3600, contract_items: null,
  char_public: 86400, roles: 3600, corp_assets: 3600, corp_asset_names: null, corp_divisions: 3600, corp_orders: 1200, corp_jobs: 300, corp_wallets: 300,
  // ESI caches both blueprint routes 3600 s (`x-cache-age`).
  blueprints: 3600, corp_blueprints: 3600,
};
export const TICK_MS = 10_000;
export const SLEEP_GAP_MS = 5 * 60_000;
export const SPREAD_MS = 60_000;

export interface JobView {
  ownerCharId: number; kind: JobKind; subjectId: number;
  nextDueAt: number; notBefore: number;
  running: boolean; userAsked: boolean; stoppedThisSession: boolean;
  /** No finished snapshot yet (sync_state.last_ok_at is null). Such a job is not spread at start. Absent: counts as synced. */
  neverSynced?: boolean;
}
export interface Stops {
  /** meta.first_run_done_at is set. */
  firstRunDone: boolean;
  syncPaused: boolean;
  /** The plugin-wide pause (420, rate_limited) lasts until this time; 0 = none. */
  pluginPausedUntil: number;
  /** The own error guard blocks non-user calls until this time; 0 = none. */
  guardUntil: number;
}

/** floor(rand() * 60_001): 0..60 000 ms. Calls `rand` exactly once. */
export function jitterMs(rand: () => number): number { return Math.floor(rand() * 60_001); }

/** max(fetchedAt + timerS * 1000, expiresAt ?? 0) + jitterMs(rand). Calls `rand` exactly once. */
export function nextDueAfterSuccess(p: { fetchedAt: number; timerS: number; expiresAt: number | null; rand: () => number }): number {
  return Math.max(p.fetchedAt + p.timerS * 1000, p.expiresAt ?? 0) + jitterMs(p.rand);
}

/**
 * 1 user asked; 2 business kinds (char_public, roles, corp_wallets, corp_orders, corp_jobs); 3 prices and station_book; 4 asset_names and structures (corp_divisions,
 * corp_asset_names); 5 assets (corp_assets); 6 contract_items.
 */
export function priorityClass(kind: JobKind, userAsked: boolean): 1 | 2 | 3 | 4 | 5 | 6 {
  if (userAsked) return 1;
  if (kind === 'prices' || kind === 'station_book') return 3;
  if (kind === 'asset_names' || kind === 'structures' || kind === 'corp_divisions' || kind === 'corp_asset_names') return 4;
  if (kind === 'assets' || kind === 'corp_assets') return 5;
  if (kind === 'contract_items') return 6;
  return 2;
}

/** (now >= nextDueAt && now >= notBefore && !running && !stoppedThisSession) || userAsked */
export function isDue(job: JobView, now: number): boolean {
  return job.userAsked || (now >= job.nextDueAt && now >= job.notBefore && !job.running && !job.stoppedThisSession);
}

/**
 * The jobs that may start now, in start order: class, then nextDueAt, then the owner's position in `charOrder`.
 * Stops: before Start, syncPaused and the plugin-wide pause block every job, userAsked or not (the test is the contract);
 * the own guard blocks only jobs that are not userAsked.
 */
export function selectDue(p: { jobs: JobView[]; now: number; stops: Stops; charOrder: number[] }): JobView[] {
  const { now, stops } = p;
  const pos = (id: number): number => { const i = p.charOrder.indexOf(id); return i < 0 ? p.charOrder.length : i; };
  const blocked = !stops.firstRunDone || stops.syncPaused || now < stops.pluginPausedUntil;
  const inGuard = now < stops.guardUntil;
  return p.jobs
    .filter(j => isDue(j, now) && !blocked && (j.userAsked || !inGuard))
    .sort((a, b) =>
      priorityClass(a.kind, a.userAsked) - priorityClass(b.kind, b.userAsked) || a.nextDueAt - b.nextDueAt || pos(a.ownerCharId) - pos(b.ownerCharId));
}

function spreadDue(jobs: JobView[], now: number, rand: () => number, keepNever: boolean): JobView[] {
  return jobs.map(j => (isDue(j, now) && !(keepNever && j.neverSynced === true) ? { ...j, notBefore: now + jitterMs(rand) } : j));
}

/**
 * At start: every due job that has a finished snapshot gets notBefore = now + jitterMs(rand). A job that never synced
 * keeps its notBefore and starts on the first tick. Returns new objects; others are unchanged.
 */
export function applyStartSpread(jobs: JobView[], now: number, rand: () => number): JobView[] {
  return spreadDue(jobs, now, rand, true);
}

/** After a sleep (now - lastTick > 5 min, strictly): the same spread as at start, never-synced jobs included. Otherwise the jobs come back unchanged. */
export function applyWakeSpread(jobs: JobView[], lastTick: number, now: number, rand: () => number): JobView[] {
  return now - lastTick > SLEEP_GAP_MS ? spreadDue(jobs, now, rand, false) : jobs;
}

/** `answers`: HTTP statuses that are an expected per-call answer on this route, so they stay out of the plugin-wide error guard (contract items: 403, 404). */
export interface CallKind { assetPage: boolean; answers?: readonly number[] }
/** Gate: total <= 4 calls in flight, assetPage <= 3, one asset run across all characters. */
export class CallGate {
  private total = 0;
  private assets = 0;
  private runs = 0;
  tryAcquire(call: CallKind): boolean {
    if (this.total >= 4 || (call.assetPage && this.assets >= 3)) return false;
    this.total++;
    if (call.assetPage) this.assets++;
    return true;
  }
  release(call: CallKind): void {
    if (this.total > 0) this.total--;
    if (call.assetPage && this.assets > 0) this.assets--;
  }
  tryStartAssetRun(): boolean {
    if (this.runs >= 1) return false;
    this.runs++;
    return true;
  }
  endAssetRun(): void { if (this.runs > 0) this.runs--; }
  get inFlight(): number { return this.total; }
  get assetInFlight(): number { return this.assets; }
  get assetRuns(): number { return this.runs; }
}
