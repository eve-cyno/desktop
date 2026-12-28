// First sync: the per-character progress model, the "done" rules and the raw numbers of the estimate.
// Pure: a reducer over the engine's events (sync/events.ts). No clock, no host; the caller passes `now` with every event.
//
// What it decides, and what it leaves to the views:
//  - per character the lines of the block (`Assets: page <p> of <m>` ...) as data, never as text (strings.ts owns the text);
//  - "done" = the first asset list is in (a swap, also an empty one: `nothing owned`); a block is "settled" when it is done or shows a problem
//    line (`Needs re-authorising`, `<Data> not granted`). A failing run is neither: a run that failed on a page (`incomplete`, a changed list) says `waiting` and
//    the engine retries; a refused or failed first call (state `error`: bad_params, a 503) says `Assets: error.` and the reason in plain words (the code only in the title) until a page arrives.
//    A run whose run-end says `stopped` (the engine stopped the job for this session, a store stop or a call stop on any page) says `Assets: error.`
//    with Try again whatever state it wrote: the engine never retries it. Neither settles the block;
//  - `Open Assets` is enabled once one character is done; the first-sync banner counts done of all characters;
//  - the estimate: the timed pages and the pages still known to be missing. `Working out how long this takes…` until 3 pages are timed,
//    then the minutes are `remainingMs` rounded up (the text lives in estimate.ts). Only characters whose page count is known count;
//  - `Wallet, orders, jobs, contracts: <i> of 6`: the business kinds with a finished ok run so far; a kind the user never granted is not counted;
//  - not modelled: the polite `<name>: <n> items read.` (the events carry no row count before the swap; the swap event does: `done.items`).
import type { EngineEvent } from '../sync/events.js';
import type { JobKind } from './scheduler.js';
import { candidates, type RootHeld } from './structures.js';

export type AssetsLine =
  /** Not started: another character's run goes first. `retry`: its run failed or was cut off and the engine starts it again by itself. */
  | { kind: 'waiting'; retry?: true }
  /** A run is in flight and no page is back yet (the first call is out). */
  | { kind: 'reading' }
  /** `Assets: page <page> of <pages>`; also aria-valuenow and aria-valuemax of the bar. */
  | { kind: 'page'; page: number; pages: number }
  | { kind: 'done'; items: number }
  | { kind: 'nothing' }
  /** The first call was refused or failed (state `error`), or a run on any page left the job stopped for the session: the code (`bad_params`, `503`)
   *  and the scrubbed text, if any. Shown until a page arrives. */
  | { kind: 'error'; code: string; note: string | null; /** A run of the job is in progress (a retry): the line says so. */ retrying?: boolean; /** The job is stopped for the session: only Try again runs it. Set from the run-end's `stopped` flag (the engine decides, either writer); a run-end
   *  without the flag falls back to the codes (STOPPED_CODES). Any other failure is retried by the engine itself. */ stopped?: boolean };

export interface Counted { done: number; total: number }
export type Problem = { kind: 'reauth' } | { kind: 'not_granted'; data: string };

export interface CharProgress {
  charId: number;
  assets: AssetsLine;
  /** `Ship and container names: <done> of <total>` (batches); null before the job reports. */
  names: Counted | null;
  /** `Places: <done> of <total> looked up`; null until `setPlaces`. */
  places: Counted | null;
  /** `Wallet, orders, jobs, contracts: <done> of 6`: the business kinds read at least once. */
  business: Counted;
  problems: Problem[];
  /** The first asset list is in (done or nothing owned). */
  done: boolean;
  /** Done, or a problem line is shown. */
  settled: boolean;
}

export interface FirstSyncState {
  chars: CharProgress[];
  /** `Prices (ESI average): loading | done`. */
  prices: 'loading' | 'done';
  /** Pages timed so far and the time they took (asset runs only; the wait between runs is not counted). */
  timedPages: number;
  timedMs: number;
  /** Time of the last asset run start or page; null between runs. */
  mark: number | null;
  /** Pages read in the current asset run of each character (a page event carries its index, not the count: pages finish out of order). */
  read: Record<number, number>;
  /** The business kinds with an ok run, per character (the count behind `business`). */
  businessOk: Record<number, readonly string[]>;
}

export interface Estimate {
  timedPages: number;
  /** 3 pages are timed: the screen may show minutes. */
  ready: boolean;
  /** Pages still to read, over the characters whose page count is known. */
  remainingPages: number;
  msPerPage: number | null;
  remainingMs: number | null;
}

export interface FirstSyncView {
  chars: CharProgress[];
  prices: 'loading' | 'done';
  doneCount: number;
  total: number;
  /** `Open Assets` is enabled; the note `You can use Assets now for the characters that are done.` shows. */
  canOpen: boolean;
  /** Every character is settled: the first-sync screen has nothing more to wait for. */
  over: boolean;
  estimate: Estimate;
}

export const TIMED_PAGES_NEEDED = 3;

/** A character already known from the store (a restart during the first sync). */
export interface FirstSyncSeed { charId: number; assetsDone?: { items: number }; names?: Counted }

/** The codes after which the engine stops the job for the session (logic/backoff.ts stopSession, engine.ts too_large). */
const STOPPED_CODES: ReadonlySet<string> = new Set(['bad_params', 'internal', 'not_permitted', 'too_large']);

const BUSINESS_KINDS: readonly JobKind[] = ['wallet', 'journal', 'transactions', 'orders', 'jobs', 'contracts'];

const blank = (charId: number): CharProgress => ({
  charId, assets: { kind: 'waiting' }, names: null, places: null, business: { done: 0, total: BUSINESS_KINDS.length }, problems: [], done: false, settled: false,
});

/** The data words of the business kinds: a business scope the user never granted is a line in the block, but it does not stop the first sync. */
const BUSINESS_DATA: ReadonlySet<string> = new Set(['Wallet', 'Journal', 'Transactions', 'Orders', 'Jobs', 'Contracts']);
const blocks = (p: Problem): boolean => p.kind === 'reauth' || !BUSINESS_DATA.has(p.data);

function finish(c: CharProgress): CharProgress {
  const done = c.assets.kind === 'done' || c.assets.kind === 'nothing';
  return { ...c, done, settled: done || c.problems.some(blocks) };
}

export function initFirstSync(charIds: readonly number[], seeds: readonly FirstSyncSeed[] = []): FirstSyncState {
  const chars = charIds.map(id => {
    const s = seeds.find(x => x.charId === id);
    const c = blank(id);
    if (s?.assetsDone) c.assets = s.assetsDone.items === 0 ? { kind: 'nothing' } : { kind: 'done', items: s.assetsDone.items };
    if (s?.names) c.names = s.names;
    return finish(c);
  });
  return { chars, prices: 'loading', timedPages: 0, timedMs: 0, mark: null, read: {}, businessOk: {} };
}

/** The signed-in list changed: new characters get a blank block, absent ones leave. */
export function setCharacters(s: FirstSyncState, charIds: readonly number[]): FirstSyncState {
  return { ...s, chars: charIds.map(id => s.chars.find(c => c.charId === id) ?? blank(id)) };
}

/** Places progress of one character, computed by the caller (see `placesProgress`). */
export function setPlaces(s: FirstSyncState, charId: number, places: Counted): FirstSyncState {
  return update(s, charId, c => ({ ...c, places }));
}

/**
 * `m` = structure candidates of the character's holder, `i` = those with any row whose state is not `error`.
 * The candidates are taken without the "fresh row" skip of the queue: a place that was just looked up must still count in `m`.
 */
export function placesProgress(p: {
  roots: RootHeld[]; npcStations: ReadonlySet<number>; systems: ReadonlySet<number>; rows: { structureId: number; state: string }[];
}): Counted {
  const ids = candidates({ roots: p.roots, npcStations: p.npcStations, systems: p.systems, rows: [], now: 0 });
  const looked = new Set(p.rows.filter(r => r.state !== 'error').map(r => r.structureId));
  return { done: ids.filter(id => looked.has(id)).length, total: ids.length };
}

const DATA_LABEL: Partial<Record<JobKind, string>> = {
  assets: 'Assets', asset_names: 'Assets', structures: 'Places', prices: 'Prices',
  wallet: 'Wallet', journal: 'Journal', transactions: 'Transactions', orders: 'Orders', jobs: 'Jobs', contracts: 'Contracts',
};

function update(s: FirstSyncState, charId: number, f: (c: CharProgress) => CharProgress): FirstSyncState {
  if (!s.chars.some(c => c.charId === charId)) return s;
  return { ...s, chars: s.chars.map(c => (c.charId === charId ? finish(f(c)) : c)) };
}

const sameProblem = (a: Problem, b: Problem): boolean => a.kind === b.kind && (a.kind === 'reauth' || (b.kind === 'not_granted' && a.data === b.data));
const withProblem = (c: CharProgress, p: Problem): CharProgress => (c.problems.some(x => sameProblem(x, p)) ? c : { ...c, problems: [...c.problems, p] });

/** One engine event. `now` is the clock time at which it was emitted. Events of other kinds or of unknown characters change nothing. */
export function applyEvent(s: FirstSyncState, e: EngineEvent, now: number): FirstSyncState {
  switch (e.type) {
    case 'run-start': {
      if (e.job.kind !== 'assets') return s;
      return { ...update(s, e.job.ownerCharId, c => (c.done ? c : c.assets.kind === 'error' ? { ...c, assets: { ...c.assets, retrying: true } } : { ...c, assets: { kind: 'reading' } })), mark: now, read: { ...s.read, [e.job.ownerCharId]: 0 } };
    }
    case 'page': {
      const read = (s.read[e.job.ownerCharId] ?? 0) + 1;
      const timedMs = s.mark === null ? s.timedMs : s.timedMs + Math.max(0, now - s.mark);
      const next = update(s, e.job.ownerCharId, c => (c.done ? c : { ...c, assets: { kind: 'page', page: read, pages: e.n } }));
      return { ...next, read: { ...s.read, [e.job.ownerCharId]: read }, timedPages: s.timedPages + 1, timedMs, mark: now };
    }
    case 'swap': {
      if (e.job.kind !== 'assets') return s;
      return { ...update(s, e.job.ownerCharId, c => ({ ...c, assets: e.rows === 0 ? { kind: 'nothing' } : { kind: 'done', items: e.rows } })), mark: null };
    }
    case 'names':
      return update(s, e.job.ownerCharId, c => ({ ...c, names: { done: e.done, total: e.total } }));
    case 'run-end': {
      const { kind, ownerCharId } = e.job;
      if (kind === 'prices') return e.result === 'ok' ? { ...s, prices: 'done' } : s;
      if (e.result === 'ok') {
        const label = DATA_LABEL[kind];
        const had = s.businessOk[ownerCharId] ?? [];
        const ok = BUSINESS_KINDS.includes(kind) && !had.includes(kind) ? [...had, kind] : had;
        const base = ok === had ? s : { ...s, businessOk: { ...s.businessOk, [ownerCharId]: ok } };
        return update(base, ownerCharId, c => {
          // a success clears `Needs re-authorising` (any kind) and the `<Data> not granted` line of its own data
          const problems = c.problems.filter(p => p.kind === 'not_granted' && p.data !== label);
          // a names run with nothing to ask reports no batch: it is complete at 0 of 0
          const names = kind === 'asset_names' ? (c.names === null ? { done: 0, total: 0 } : { done: c.names.total, total: c.names.total }) : c.names;
          // an error line of the first assets call ends with a success of that job
          const assets: AssetsLine = kind === 'assets' && !c.done && c.assets.kind === 'error' ? { kind: 'waiting' } : c.assets;
          return { ...c, assets, problems, names, business: { done: ok.length, total: BUSINESS_KINDS.length } };
        });
      }
      if (kind !== 'assets') return s;
      // failed or aborted: the block goes back to `waiting` until the engine's retry reads page 1 again; a failed first call shows its error.
      // A run that left the job stopped for this session (`stopped`: a store stop, a call stop on any page) is never retried by the engine: it shows the
      // error line with its Try again, whatever state the run wrote, or the block would promise a retry that never comes.
      const err: AssetsLine | null = e.result === 'failed' && e.stopped === true ? { kind: 'error', code: e.errorCode ?? 'internal', note: e.message ?? null, stopped: true }
        : e.result === 'failed' && e.state === 'error' && e.incomplete !== true && e.errorCode !== null ? { kind: 'error', code: e.errorCode, note: e.message ?? null, ...(STOPPED_CODES.has(e.errorCode) ? { stopped: true } : {}) } : null;
      return { ...update(s, ownerCharId, c => (c.done ? c : { ...c, assets: err ?? { kind: 'waiting', retry: true } })), mark: null };
    }
    case 'attention': {
      const { kind, ownerCharId } = e.job;
      if (e.state === 'reauth') return update(s, ownerCharId, c => withProblem(c, { kind: 'reauth' }));
      if (e.state === 'scope_missing') {
        const data = DATA_LABEL[kind];
        return data === undefined ? s : update(s, ownerCharId, c => withProblem(c, { kind: 'not_granted', data }));
      }
      return s;
    }
    default:
      return s;
  }
}

export function estimateOf(s: FirstSyncState): Estimate {
  let remainingPages = 0;
  for (const c of s.chars) if (c.assets.kind === 'page') remainingPages += Math.max(0, c.assets.pages - c.assets.page);
  const ready = s.timedPages >= TIMED_PAGES_NEEDED;
  const msPerPage = s.timedPages > 0 ? s.timedMs / s.timedPages : null;
  return { timedPages: s.timedPages, ready, remainingPages, msPerPage, remainingMs: ready && msPerPage !== null ? remainingPages * msPerPage : null };
}

export function viewOf(s: FirstSyncState): FirstSyncView {
  const doneCount = s.chars.filter(c => c.done).length;
  return {
    chars: s.chars, prices: s.prices, doneCount, total: s.chars.length, canOpen: doneCount >= 1,
    over: s.chars.length > 0 && s.chars.every(c => c.settled), estimate: estimateOf(s),
  };
}
