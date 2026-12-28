// Pure status-line logic: sync_state rows + a clock -> the status lines, the attention banner, the chip note and the Sync details dialog rows.
// No DOM, no host. The views (view/status.ts, view/syncdetails.ts) draw these models; every sentence comes from src/strings.ts.
//
// Rules fixed here:
//  - "Needs attention" (status line Details, banner) = a character with a `reauth` row of any kind (a dead token), or a `scope_missing` row of an asset kind: the user
//    has to act. A missing scope of a business kind (wallet, orders, ...) is only a Sync details note, never attention. A transient `error` is not.
//  - The sync line, in order: paused by the setting, a cycle open (Syncing i of n), Sync now with nothing new (Up to date), else Synced (or Synced with
//    attention). With no asset swap yet there is no sync line. The prices line follows when a book was fetched.
//  - A job the engine stopped for this session (`stopped`, both writers) is not failing and has no "next update" time; it has its own
//    entry under the sync line (a store too_large stop gives way to the database-full banner, but only while that banner shows: shownStops), its dialog row is Error
//    with Try again, and a stopped prices job's line promises no retry.
//  - Times in sentences use inSentence (` UTC` in the UTC basis); the line carries the instant in both bases as its tooltip. Table cells have the
//    time in the basis and the both-bases tooltip in `lastTitle` / `nextTitle`.
import type { JobKind } from './scheduler.js';
import type { JobState } from './backoff.js';
import { bothBases, fmtAge, fmtInt, fmtTime, header, inSentence, type TimeBasis } from './format.js';
import { S36, S37, S38, S39, S03, S26, S40, S41, S22, S50, R3, reasonText, reasonDetail } from '../strings.js';
import { hubName } from './hubtext.js';
import type { HubKey, HubSide } from './prices.js';

export interface StatusRow {
  ownerCharId: number; kind: JobKind; subjectId: number; state: JobState;
  nextDueAt: number; lastOkAt: number | null; lastTryAt: number | null; errorCode: string | null; errorNote: string | null;
}
/** The price_book row, or null when there is none. */
export interface PriceRow { fetchedAt: number | null; nextDueAt: number; errorCode: string | null }
export interface StatusInput {
  rows: readonly StatusRow[];
  price: PriceRow | null;
  /** Character names by id (the host's list). */
  names: ReadonlyMap<number, string>;
  now: number; basis: TimeBasis; timeZone: string;
  /** The `priceStaleHours` setting. */
  staleHours: number;
  /** The `syncPaused` setting. */
  syncPaused: boolean;
  /** The open cycle (engine snapshot): characters counted, runs finished, the run in progress. */
  cycle: { characters: number; finished: number; who: string | null; page: number; pages: number; /** The run in progress reads blueprints. */ data?: 'blueprints' } | null;
  /** Job keys `owner/kind/subject` of the runs in progress. */
  running: ReadonlySet<string>;
  /** Set after Sync now when ESI had nothing new. */
  upToDate: { nextAssetDueAt: number } | null;
  /** End of the ESI pause (the later of the plugin pause and the guard), epoch ms; missing or past = not paused. */
  pausedUntil?: number;
  /** The database state; missing = nothing to say. */
  storage?: StorageInput | null;
  /** The hub line; it replaces the prices line while a hub basis is chosen. */
  hub?: HubLineInput | null;
  /** The last change of a corporation's reader after a 403, by name: `Corp: <name> is now read by <character>: <old> lost the role.` */
  failover?: { corporation: string; now: string; old: string } | null;
  /** The jobs the engine stopped for this session (engine.snapshot().stopped, without the station book); missing = none. */
  stopped?: readonly StoppedJob[];
}
/** One job stopped for this session, by writer (`store`: its outcome could not be saved; `call`: an answer that cannot be retried), with its code and note. */
export interface StoppedJob { ownerCharId: number; kind: JobKind; subjectId: number; by: 'store' | 'call'; code: string; note: string | null }
/** What the database banner needs: the file size against its quota, the time a history write was refused (full), and a failed open. */
/**
 * The hub line, while a hub basis is chosen (null or absent = the ESI basis and the prices line). `asOf` is the chosen hub's own table time in ms (null = no
 * table held for it); `phase` is the loader (idle, a fetch running, the last one failed with a retry time); `refusal` is a plain line that stands in for the hub line.
 */
export interface HubLineInput {
  key: HubKey; side: HubSide; asOf: number | null; phase: 'idle' | 'loading' | 'failed'; retryAt: number | null; now: number;
  refusal: { kind: 'fresh' | 'retry'; at: number } | null;
}
export interface StorageInput { usage: { bytes: number; quotaBytes: number } | null; fullAt: number | null; openFailed?: boolean }

export interface Chip { text: string; note: string }
/** A time of a line in the UTC basis: drawn as <time datetime=iso title=title>text</time>. */
export interface TimeMark { text: string; iso: string; title: string }
export interface Line {
  id: 'sync' | 'prices' | 'failover' | 'stopped'; text: string; /** Both bases of the line's main time. */ title?: string; details: boolean; chip: Chip | null;
  /** The warn tone, its icon, and the Try now button. `try-again` is the Try again of the stopped job `job`. */
  tone?: 'warn'; icon?: string; action?: 'try-now' | 'refresh' | 'try-again' | null;
  /** The job the `try-again` button runs. */
  job?: { ownerCharId: number; kind: JobKind; subjectId: number };
  /** The link `About these prices` after the text. */
  about?: boolean;
  /** The text sits in `span.as-stext` (a hub refusal line has an icon and no button). */
  stext?: boolean;
  /** UTC basis only: the times inside `text`, in order, each without its ` UTC`. */
  times?: TimeMark[];
}
export interface StorageBanner { tone: 'warn' | 'bad'; icon: 'db' | 'alert'; text: string; /** The Data and backup button. */ button: boolean }
export interface Attention { ownerCharId: number; who: string; since: number | null }
export interface Banner { text: string; title?: string }
/** The state of the sync line (null: no sync line). The status line fades only when this changes, never for the counts and times inside one state. */
export type SyncState = 'paused' | 'syncing' | 'failing' | 'upToDate' | 'synced' | 'attention' | 'partial';
export interface StatusModel { state: SyncState | null; lines: Line[]; banner: Banner | null; storage: StorageBanner | null; attention: Attention[] }

/** The hub line. The age is the hub's own table time, stale beyond `staleHours`. */
function hubLine(i: StatusInput, h: HubLineInput): Line {
  const name = hubName(h.key), at = (ms: number): string => sentence(i, ms);
  if (h.refusal) {
    return h.refusal.kind === 'fresh'
      ? { id: 'prices', text: S50.upToDate(at(h.refusal.at)), icon: 'check', stext: true, details: false, chip: null, ...marks(i, h.refusal.at) }
      : { id: 'prices', text: S50.retryLater(at(h.refusal.at)), tone: 'warn', icon: 'alert', stext: true, details: false, chip: null, ...marks(i, h.refusal.at) };
  }
  if (h.asOf === null) {
    if (h.phase === 'loading') return { id: 'prices', text: S50.loading(name, h.side), details: false, chip: null };
    return { id: 'prices', text: S50.none, tone: 'warn', icon: 'alert', action: 'refresh', about: true, details: false, chip: null };
  }
  if (h.phase === 'failed' && h.retryAt !== null) {
    return { id: 'prices', text: S50.failed(name, h.side, at(h.asOf), at(h.retryAt)), tone: 'warn', icon: 'alert', action: 'refresh', about: true, details: false, chip: null, ...marks(i, h.asOf, h.retryAt) };
  }
  if (i.now - h.asOf > i.staleHours * 3_600_000) {
    return { id: 'prices', text: S50.stale(name, h.side, at(h.asOf)), title: both(i, h.asOf), tone: 'warn', icon: 'clock', action: 'refresh', about: true, details: false, chip: null, ...marks(i, h.asOf) };
  }
  return { id: 'prices', text: S50.fresh(name, h.side, fmtAge(h.asOf, i.now)), title: both(i, h.asOf), action: null, about: true, details: false, chip: null };
}

export const jobKey = (r: { ownerCharId: number; kind: JobKind; subjectId: number }): string => `${r.ownerCharId}/${r.kind}/${r.subjectId}`;
const whoOf = (i: StatusInput, id: number): string => i.names.get(id) ?? `Character ${id}`;
const sentence = (i: StatusInput, ms: number): string => inSentence(ms, i);
const both = (i: StatusInput, ms: number): string => bothBases(ms, i.basis, i.timeZone);
/** The kinds whose missing scope the user must fix for the asset list; a business kind the user never granted is not the character's problem. */
const ASSET_KINDS: readonly JobKind[] = ['assets', 'asset_names', 'structures'];
const marks = (i: StatusInput, ...ms: number[]): { times?: TimeMark[] } =>
  i.basis === 'utc' ? { times: ms.map((t) => ({ text: fmtTime(t, i), iso: `${new Date(t).toISOString().slice(0, 19)}Z`, title: both(i, t) })) } : {};
export const needsAction = (r: { kind: JobKind; state: JobState }): boolean => r.state === 'reauth' || (r.state === 'scope_missing' && ASSET_KINDS.includes(r.kind));

// ---- A job stopped for this session ------------------------------------------------------------------------------------------------
/** The stopped jobs by job key. */
const stopsOf = (i: StatusInput): Map<string, StoppedJob> => new Map((i.stopped ?? []).map((s) => [jobKey(s), s] as const));
/** A row whose job is not stopped for this session: only such a row has a retry time that comes, or counts as failing (status line and surfaces). */
export function notStopped(i: StatusInput): (r: { ownerCharId: number; kind: JobKind; subjectId: number }) => boolean {
  const stops = stopsOf(i);
  return (r) => !stops.has(jobKey(r));
}
/** The reason of a stop: a store stop says the store words whatever its code; a call stop says reasonText, as the Sync details notes do. */
const stopReason = (s: StoppedJob): string => (s.by === 'store' ? R3.storeReason : R3.callReason(s.code, s.note));
/**
 * The stops the entry shows: a too_large store stop gives way to the database-full banner while that banner shows, and is an entry like any other
 * store stop otherwise (the plugin's own write cap, a host refusal on a database that is not full); a kind without a Sync row word has no entry.
 */
const shownStops = (i: StatusInput): StoppedJob[] => {
  const full = isFull(i.storage);
  return (i.stopped ?? []).filter((s) => !(s.by === 'store' && s.code === 'too_large' && full) && (s.kind === 'prices' || WORD[s.kind] !== undefined));
};
/** The status-line entry of the stopped jobs: none, the one job with its Try again, or the several-jobs line with Details (shownStops). */
function stoppedLine(i: StatusInput): Line | null {
  const shown = shownStops(i);
  if (shown.length === 0) return null;
  const warn = { id: 'stopped' as const, tone: 'warn' as const, icon: 'alert', stext: true, chip: null };
  if (shown.length > 1) return { ...warn, text: R3.many(new Set(shown.filter((s) => s.kind !== 'prices').map((s) => s.ownerCharId)).size), details: true };
  const s = shown[0]!;
  const text = s.kind === 'prices' ? R3.prices(stopReason(s)) : R3.one(whoOf(i, s.ownerCharId), WORD[s.kind]!, stopReason(s));
  // while its Try again runs, the entry keeps its words and drops the button (a second press would only queue one more run)
  const action = i.running.has(jobKey(s)) ? null : 'try-again';
  return { ...warn, text, action, job: { ownerCharId: s.ownerCharId, kind: s.kind, subjectId: s.subjectId }, details: false };
}

/** The note of an incomplete assets row, by its `error_note` ('page <k> of <N>' | 'changed' | 'store'); null when the row has none with a text of its own. */
function incompleteNote(i: StatusInput, r: StatusRow): string | null {
  const retry = sentence(i, r.nextDueAt);
  const m = /^page (\d+) of (\d+)$/.exec(r.errorNote ?? '');
  if (m) return r.lastOkAt === null ? null : S39.pageFailed(Number(m[1]), Number(m[2]), sentence(i, r.lastOkAt), retry);
  if (r.errorNote === 'changed') return S39.changedWhileRead(retry);
  if (r.errorNote === 'store') return r.errorCode === 'busy' ? S39.storeBusy(retry) : S39.storeFailed(retry);
  return null;
}

/**
 * The time the engine tries a failed assets run again, the way the status line words it (`inSentence`): the earliest `nextDueAt` of an assets row in
 * `error` or `incomplete`; null when no row is failing. The first-sync card names it. A job stopped for this session is not tried again: its
 * row keeps a time that never comes.
 */
export function retrySentence(i: StatusInput): string | null {
  const live = notStopped(i);
  const due = i.rows.filter((r) => r.kind === 'assets' && (r.state === 'error' || r.state === 'incomplete') && live(r)).map((r) => r.nextDueAt);
  return due.length === 0 ? null : sentence(i, Math.min(...due));
}

export function statusModel(i: StatusInput): StatusModel {
  const assets = i.rows.filter((r) => r.kind === 'assets');
  const owners = [...new Set(assets.map((r) => r.ownerCharId))];
  const attention: Attention[] = [];
  for (const id of new Set(i.rows.filter(needsAction).map((r) => r.ownerCharId))) {
    const times = i.rows.filter((r) => r.ownerCharId === id && r.lastOkAt !== null).map((r) => r.lastOkAt as number);
    attention.push({ ownerCharId: id, who: whoOf(i, id), since: times.length ? Math.min(...times) : null });
  }
  const lines: Line[] = [];
  let state: SyncState | null = null;
  // Characters whose blueprints were not read completely (`incomplete`; an `error` row with data is the `failing` line below, the page banner counts both); a first read that never succeeded is the first sync, not this
  const partial = new Set(i.rows.filter((r) => r.kind === 'blueprints' && r.state === 'incomplete' && r.lastOkAt !== null).map((r) => r.ownerCharId)).size;

  const swaps = assets.map((r) => r.lastOkAt).filter((t): t is number => t !== null);
  // A stopped job is not failing. A call stop persists `error` and keeps its old next_due_at, so it would turn the line into the failing one with a retry that never comes.
  const live = notStopped(i);
  // An error row that has data to show turns the line; the earliest data time is the one named
  const failing = i.rows.filter((r) => r.state === 'error' && r.lastOkAt !== null && live(r)).sort((a, b) => (a.lastOkAt as number) - (b.lastOkAt as number))[0];
  if (i.syncPaused) { state = 'paused'; lines.push({ id: 'sync', text: S36.paused, details: false, chip: null }); }
  else if (i.pausedUntil !== undefined && i.pausedUntil > i.now) { state = 'paused'; lines.push({ id: 'sync', text: S40.paused(Math.ceil((i.pausedUntil - i.now) / 1000)), tone: 'warn', icon: 'pause', details: false, chip: null }); }
  else if (i.cycle) { state = 'syncing'; lines.push({ id: 'sync', text: (i.cycle.data === 'blueprints' ? S36.syncingBlueprints : S36.syncing)(i.cycle.finished + 1, i.cycle.characters, i.cycle.who ?? '', i.cycle.page, i.cycle.pages), details: false, chip: null }); }
  else if (failing) {
    state = 'failing';
    const numeric = /^\d+$/.test(failing.errorCode ?? '') || failing.errorCode === 'timeout';
    const text = (numeric ? (failing.kind === 'assets' || i.rows.some((r) => r.kind === 'assets' && r.state === 'error' && live(r)) ? S40.notAnswering : S40.someData) : S40.unreachable)(sentence(i, failing.lastOkAt as number), sentence(i, failing.nextDueAt));
    lines.push({ id: 'sync', text, tone: 'warn', icon: 'alert', details: true, chip: null, ...marks(i, failing.lastOkAt as number, failing.nextDueAt) });
  } else if (i.upToDate) { state = 'upToDate'; lines.push({ id: 'sync', text: S36.upToDate(sentence(i, i.upToDate.nextAssetDueAt)), title: both(i, i.upToDate.nextAssetDueAt), details: false, chip: null, ...marks(i, i.upToDate.nextAssetDueAt) }); }
  else if (swaps.length > 0) {
    const last = Math.max(...swaps);
    // "next update" is the regular hourly one: a retry of an incomplete or failed row has its own note, so only rows in `ok` count (all rows if none is);
    // a stopped job keeps a time it will not run at
    const regular = assets.filter((r) => r.state === 'ok' && live(r));
    const dues = (regular.length ? regular : assets).map((r) => r.nextDueAt);
    const next = Math.min(...dues);
    // the incomplete note names the retry time: a stopped job's row has none that comes
    const inc = assets.filter((r) => r.state === 'incomplete' && live(r)).sort((a, b) => a.nextDueAt - b.nextDueAt)[0];
    const note = inc ? incompleteNote(i, inc) : null;
    const chip = note === null ? null : { text: S39.chip, note };
    state = attention.length > 0 ? 'attention' : partial > 0 ? 'partial' : 'synced';
    if (attention.length > 0) lines.push({ id: 'sync', text: S36.syncedAttention(sentence(i, last), attention.length), title: both(i, last), details: true, chip, ...marks(i, last) });
    else if (partial > 0) lines.push({ id: 'sync', text: S36.syncedPartial(sentence(i, last), owners.length, partial, sentence(i, next)), title: both(i, last), tone: 'warn', icon: 'alert', details: false, chip, ...marks(i, last, next) });
    else lines.push({ id: 'sync', text: S36.synced(sentence(i, last), owners.length, sentence(i, next)), title: both(i, last), details: false, chip, ...marks(i, last, next) });
  }

  // under the sync line, above the price line
  const stopped = stoppedLine(i);
  if (stopped) lines.push(stopped);
  if (i.failover) lines.push({ id: 'failover', text: S22.failover(S22.corp(i.failover.corporation), i.failover.now, i.failover.old), details: false, chip: null });

  const p = i.price;
  // While the prices job is stopped its line promises no retry time and has no button of its own (the entry has Try again). A stop the
  // entry does not show (too_large: the database banner speaks) leaves the line as it is, its Try now included.
  const pricesStopped = shownStops(i).some((s) => s.kind === 'prices');
  if (i.hub) lines.push(hubLine(i, i.hub));
  else if (p && pricesStopped) {
    lines.push(p.fetchedAt === null
      ? { id: 'prices', text: S26.notAvailable, tone: 'warn', icon: 'alert', details: false, chip: null }
      : { id: 'prices', text: S36.prices(fmtAge(p.fetchedAt, i.now)), title: both(i, p.fetchedAt), details: false, chip: null });
  } else if (p && p.fetchedAt === null) {
    if (p.errorCode === null) lines.push({ id: 'prices', text: S26.loading, details: false, chip: null });
    else lines.push({ id: 'prices', text: hostCode(p.errorCode) ? S26.notAvailableWhy(reasonText(p.errorCode, null), STOPS.has(p.errorCode)) : S26.notAvailable, tone: 'warn', icon: 'alert', action: 'try-now', details: false, chip: null });
  } else if (p && p.fetchedAt !== null) {
    const age = fmtAge(p.fetchedAt, i.now);
    if (p.errorCode !== null) lines.push({ id: 'prices', text: S26.failed(sentence(i, p.fetchedAt), sentence(i, p.nextDueAt)), tone: 'warn', icon: 'alert', action: 'try-now', details: false, chip: null, ...marks(i, p.fetchedAt, p.nextDueAt) });
    else if (i.now - p.fetchedAt > i.staleHours * 3_600_000) lines.push({ id: 'prices', text: S36.pricesStale(age), title: both(i, p.fetchedAt), tone: 'warn', icon: 'clock', action: 'try-now', details: false, chip: null });
    else lines.push({ id: 'prices', text: S36.prices(age), title: both(i, p.fetchedAt), details: false, chip: null });
  }

  const sinces = attention.map((a) => a.since).filter((t): t is number => t !== null);
  const banner = attention.length > 0 && sinces.length > 0
    ? { text: S38.banner(attention.map((a) => a.who), sentence(i, Math.min(...sinces))), title: both(i, Math.min(...sinces)) }
    : null;
  return { state, lines, banner, storage: storageBanner(i), attention };
}

/** The full banner shows (a history write was refused, or the usage is at the quota), unless the database cannot be opened at all. */
function isFull(s: StorageInput | null | undefined): boolean {
  return !!s && !s.openFailed && (s.fullAt !== null || (s.usage !== null && s.usage.bytes >= s.usage.quotaBytes));
}

/** One database banner: cannot open, then full, then a failed save, then near full (80 % of the quota). */
function storageBanner(i: StatusInput): StorageBanner | null {
  const s = i.storage;
  if (!s) return null;
  if (s.openFailed) return { tone: 'bad', icon: 'alert', text: S41.cannotOpen, button: false };
  const u = s.usage;
  const mb = (b: number): string => fmtInt(Math.round(b / 1_048_576));
  if (isFull(s)) return { tone: 'bad', icon: 'db', text: S41.full(u ? mb(u.quotaBytes) : fmtInt(NaN)), button: true };
  // a stopped job's failed save belongs to the stopped-job entry (the store words, no retry time): this banner names a retry that comes
  const live = notStopped(i);
  const failed = i.rows.filter((r) => r.state === 'incomplete' && r.errorNote === 'store' && live(r)).sort((a, b) => a.nextDueAt - b.nextDueAt)[0];
  if (failed) return { tone: 'warn', icon: 'alert', text: failed.errorCode === 'busy' ? S39.storeBusy(sentence(i, failed.nextDueAt)) : S41.writeFailed(sentence(i, failed.nextDueAt)), button: false };
  if (u !== null && u.quotaBytes > 0 && u.bytes / u.quotaBytes >= 0.8) return { tone: 'warn', icon: 'db', text: S41.nearFull(mb(u.bytes), mb(u.quotaBytes)), button: false };
  return null;
}

// ---- Sync details dialog ------------------------------------------------------------------------------------------------------
export interface DetailRow {
  job: { ownerCharId: number; kind: JobKind; subjectId: number } | null;
  who: string; data: string;
  state: string; tone: 'ok' | 'warn' | 'bad' | 'own' | null; icon: string;
  last: string; lastTitle: string | null; next: string; nextTitle: string | null;
  note: string;
  /** The code and stored text behind a note about a refused call, for a tooltip; null otherwise. */
  noteTitle: string | null;
  tryAgain: boolean;
}
export interface DetailGroup { ownerCharId: number; who: string; rows: DetailRow[] }
export interface Details { lastHeader: string; nextHeader: string; groups: DetailGroup[]; prices: DetailRow | null }

const DASH = '–';
const DATA: Partial<Record<JobKind, string>> = {
  assets: S37.data.assets, asset_names: S37.data.names, structures: S37.data.places, wallet: S37.data.wallet, journal: S37.data.journal,
  transactions: S37.data.transactions, orders: S37.data.orders, jobs: S37.data.jobs, contracts: S37.data.contracts, orders_history: S37.data.orderHistory,
  contract_items: S37.data.contractItems,
  roles: S37.data.roles, corp_assets: S37.data.corpAssets, corp_divisions: S37.data.divisions, corp_orders: S37.data.corpOrders, corp_jobs: S37.data.corpJobs, corp_wallets: S37.data.corpWallets,
  blueprints: R3.data.blueprints, corp_blueprints: R3.data.corpBlueprints,
};
const ORDER: JobKind[] = ['assets', 'asset_names', 'structures', 'wallet', 'journal', 'transactions', 'orders', 'orders_history', 'jobs', 'contracts', 'contract_items',
  'blueprints', 'roles', 'corp_assets', 'corp_divisions', 'corp_orders', 'corp_jobs', 'corp_wallets', 'corp_blueprints'];
/** Kinds whose Sync row is drawn only while the job is stopped (blueprints, and char_public, which folds into the Roles row as names folds into Names). */
const ONLY_STOPPED: readonly JobKind[] = ['blueprints', 'corp_blueprints', 'char_public'];
/** The `<Data>` word of a stopped job's entry: the data word of the Sync row it is shown on (station_book has none: the marks own that state). */
const WORD: Partial<Record<JobKind, string>> = { ...DATA, names: S37.data.names, corp_asset_names: S37.data.corpAssets, char_public: S37.data.roles };
/** The Names row folds the two name jobs: the worse state of the two is shown. Earlier = worse. */
const WORST = ['reauth', 'error', 'scope_missing', 'incomplete', 'paused', 'no_role', 'never', 'syncing', 'waiting', 'current'];
/** Kinds without a timer: their `Next` is shown only when something is wrong (a retry time), not as "due in 24 h". */
const NO_TIMER: readonly JobKind[] = ['asset_names', 'names', 'structures', 'contract_items', 'corp_asset_names'];

type Shown = { state: string; tone: DetailRow['tone']; icon: string; tryAgain: boolean; quiet: boolean };
const SHOWN: Record<string, Shown> = {
  current: { state: S37.state.current, tone: 'ok', icon: 'check', tryAgain: false, quiet: true },
  syncing: { state: S37.state.syncing, tone: 'own', icon: 'sync', tryAgain: false, quiet: true },
  waiting: { state: S37.state.waiting, tone: null, icon: 'clock', tryAgain: true, quiet: true },
  never: { state: S37.state.neverSynced, tone: null, icon: 'minus', tryAgain: true, quiet: false },
  incomplete: { state: S37.state.incomplete, tone: 'warn', icon: 'alert', tryAgain: true, quiet: false },
  error: { state: S37.state.error, tone: 'bad', icon: 'err', tryAgain: true, quiet: false },
  scope_missing: { state: S37.state.notGranted, tone: 'warn', icon: 'lock', tryAgain: true, quiet: false },
  // a revoked sign-in: Try again cannot help (only the user can), and the retry time is not promised
  reauth: { state: S37.state.needsReauth, tone: 'warn', icon: 'key', tryAgain: false, quiet: true },
  no_role: { state: S37.state.noRole, tone: null, icon: 'role', tryAgain: true, quiet: false },
  paused: { state: S37.state.paused, tone: 'warn', icon: 'pause', tryAgain: true, quiet: false },
};

/** A code other than an ESI status, a timeout or "could not reach": the host's or the broker's word, or a content failure (`bad_book`). */
const hostCode = (code: string | null): code is string => code !== null && !/^\d+$/.test(code) && code !== 'timeout' && code !== 'unavailable';
/** Codes after which the engine does not run the job again this session (backoff.ts stopSession). */
const STOPS = new Set(['bad_params', 'internal', 'not_found', 'not_permitted']);

function errorNote(code: string | null, note: string | null = null): string {
  if (code === null) return '';
  if (/^\d+$/.test(code)) return S37.noteEsiError(Number(code));
  if (code === 'timeout') return S37.noteTimeout;
  if (hostCode(code)) return S37.noteReason(code, note);
  return S37.noteUnreachable;
}

function rowNote(i: StatusInput, r: StatusRow, who: string): string {
  switch (r.state) {
    case 'reauth': return r.kind === 'assets' ? S37.noteReauth(who) : '';
    case 'scope_missing': {
      if (r.kind === 'structures') return S37.notePlacesNotGranted(who);
      if (r.kind === 'assets') return S03.notGrantedNote(who, 'assets');
      const word = (S37.grantWord as Partial<Record<JobKind, string>>)[r.kind];
      return word === undefined ? '' : S37.noteNotGranted(who, word);
    }
    case 'incomplete': return incompleteNote(i, r) ?? '';
    case 'error': return errorNote(r.errorCode, r.errorNote);
    default: return '';
  }
}

export function detailRows(i: StatusInput): Details {
  const cell = (ms: number | null): { text: string; title: string | null } => (ms === null ? { text: DASH, title: null } : { text: fmtTime(ms, i), title: both(i, ms) });
  const make = (job: DetailRow['job'], who: string, data: string, key: keyof typeof SHOWN, last: number | null, next: number | null, note: string, noteTitle: string | null = null): DetailRow => {
    const s = SHOWN[key]!;
    const l = cell(last), n = cell(next);
    return { job, who, data, state: s.state, tone: s.tone, icon: s.icon, last: l.text, lastTitle: l.title, next: n.text, nextTitle: n.title, note, noteTitle, tryAgain: s.tryAgain };
  };
  const cycleOpen = i.cycle !== null;
  const stops = stopsOf(i);
  /** The row of a stopped job, by either writer: Error, Next dropped, the reason plus "Stopped for this session.", Try again. */
  const stoppedRow = (job: DetailRow['job'], who: string, data: string, last: number | null, s: StoppedJob): DetailRow =>
    make(job, who, data, 'error', last, null, R3.rowNote(stopReason(s)), reasonDetail(s.code, s.note));
  const groups: DetailGroup[] = [];
  // the host's character order (names is filled from characters.list()), unknown ids last by id
  const rank = new Map([...i.names.keys()].map((id, n) => [id, n] as const));
  const ids = [...new Set(i.rows.map((r) => r.ownerCharId))].sort((a, b) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity) || a - b);
  for (const id of ids) {
    const who = whoOf(i, id);
    const rows: DetailRow[] = [];
    for (const kind of ORDER) {
      const keyOf = (r: StatusRow): string => {
        let k: string = r.state === 'ok' ? 'current' : r.state;
        if (i.running.has(jobKey(r))) k = 'syncing'; // a Try again of a stopped job runs: Syncing until it ends
        else if (stops.has(jobKey(r))) k = 'error'; // drawn Error whatever the row says (not_found persists no state)
        else if (k === 'current' && cycleOpen && r.nextDueAt <= i.now) k = 'waiting';
        return k;
      };
      // the names job of a corporation's assets has no row of its own; char_public folds into Roles
      const kinds: JobKind[] = kind === 'asset_names' ? ['asset_names', 'names'] : kind === 'corp_assets' ? ['corp_assets', 'corp_asset_names'] : kind === 'roles' ? ['roles', 'char_public'] : [kind];
      let r: StatusRow | undefined, key = 'current';
      for (const k of kinds) {
        const c = i.rows.find((x) => x.ownerCharId === id && x.kind === k);
        if (!c || (ONLY_STOPPED.includes(c.kind) && !stops.has(jobKey(c)))) continue;
        const ck = keyOf(c);
        if (r === undefined || WORST.indexOf(ck) < WORST.indexOf(key)) { r = c; key = ck; }
      }
      if (!r) continue;
      const stop = key === 'error' ? stops.get(jobKey(r)) : undefined;
      if (stop) { rows.push(stoppedRow({ ownerCharId: id, kind: r.kind, subjectId: r.subjectId }, who, DATA[kind]!, r.lastOkAt, stop)); continue; }
      const kind2 = r.kind;
      const quiet = SHOWN[key]!.quiet;
      const next = key === 'no_role' || (quiet && (NO_TIMER.includes(kind2) || key === 'syncing' || key === 'waiting' || key === 'reauth')) ? null : r.nextDueAt; // `No role`: the read waits for a role, not for a time
      rows.push(make({ ownerCharId: id, kind: kind2, subjectId: r.subjectId }, who, DATA[kind]!, key, r.lastOkAt, next, rowNote(i, r, who), r.state === 'error' && hostCode(r.errorCode) ? reasonDetail(r.errorCode, r.errorNote) : null));
    }
    groups.push({ ownerCharId: id, who, rows });
  }
  let prices: DetailRow | null = null;
  const p = i.price;
  const pStop = (i.stopped ?? []).find((s) => s.kind === 'prices');
  if (pStop) prices = stoppedRow(null, S37.pricesWho, S37.data.prices, p?.fetchedAt ?? null, pStop);
  else if (p === null) prices = make(null, S37.pricesWho, S37.data.prices, 'never', null, null, S37.pricesNever);
  else if (p.errorCode !== null) prices = make(null, S37.pricesWho, S37.data.prices, 'error', p.fetchedAt, p.nextDueAt, errorNote(p.errorCode), hostCode(p.errorCode) ? reasonDetail(p.errorCode, null) : null);
  else if (p.fetchedAt === null) prices = make(null, S37.pricesWho, S37.data.prices, 'never', null, p.nextDueAt, S37.pricesNever);
  else prices = make(null, S37.pricesWho, S37.data.prices, 'current', p.fetchedAt, p.nextDueAt, '');
  return { lastHeader: header(S37.columns[3]!, i.basis), nextHeader: header(S37.columns[4]!, i.basis), groups, prices };
}
