// The Track runner.
//
// One run reads Assets once for every project it tracks: the job rows on every run (characters and corporations, since the earliest
// index `createdAt` of the tracked projects) and the stock, both on every run (Assets refreshes its snapshot on its own timers and
// a stock read is a local call, so Industry adds no ESI load and no second cache that would age the stock past Assets' own hour). Then every active project runs in order (order.ts): a head with no basis is
// re-baselined first (rebaseline.ts), Track runs on the free stock (the live stock less what earlier reserving projects claim), and a
// reserving project adds its open claims for the next ones (reserve.ts); a reserving project whose run failed adds the open claims of
// its last good run, else its basis claims, so a failure never frees its stock for the next ones. An error in one project is kept on
// that project and the others go on. Track's records (a link it made, a delivery it saw) are stored as one fact batch per project per run; a failed write keeps
// the answer, reports the error and is not retried in the run, since the engine emits the same records next time. The latest answer per
// project is kept in memory only: no stock row, job row, price or skill reaches the Store.
//
// Asks: the latest answer's asks, less the ones answered since (until a run reads the answer's fact) and the ones the user
// dismissed ("None of these") this session; a dismissal holds for that job and that candidate list, and a new candidate list is a new
// question.
//
// Carried jobs: after a re-baseline the engine's TrackResult.jobs is the plan's job list (track.go:504-508), so the jobs linked before
// it, now `basis.carried` keys, have no job state and no `linked_job_missing`. The runner lists them itself from the basis, the facts
// and the Assets rows, and flags a linked one whose row is gone and that no delivered or cancelled mark closed.
import { plainSize, savedText } from '../plan/job-guard.js';
import type { AssetsSource } from '../assets/client.js';
import type { BlueprintRow, StockRowResult } from '../assets/types.js';
import { bounded } from '../project/reprice-prices.js';
import type { Digest } from '../plan/canonical.js';
import { buildPlanCall } from '../plan/run.js';
import type { Live } from '../plan/snapshots.js';
import { busyUntil, corpSlotsUnread } from '../plan/slots.js';
import type { BusyLists } from '../plan/slots.js';
import type { Skills } from '../plan/skills.js';
import type { ProjectEntry, Revision, StockClaim } from '../store/schema.js';
import type { Store } from '../store/store.js';
import { StoreError } from '../store/store.js';
import { STORE_FULL_TEXT } from '../store/budget.js';
import { buildTrackInput, liveFor, projectFloor, TrackRefusal } from './input.js';
import type { TrackCtx, TrackLive } from './input.js';
import { answerAsk, asksOf, recordFacts, unlinkFacts } from './facts.js';
import type { TrackAsk } from './facts.js';
import { linkedEsiJobs } from './links.js';
import { carriedJobs } from './carried.js';
export { carriedJobs } from './carried.js';
export type { CarriedJob } from './carried.js';
import type { CarriedJob } from './carried.js';
import { projectOrder } from './order.js';
import { addClaims, emptyReserved, reservedBy, reservesStock } from './reserve.js';
import type { Reserved } from './reserve.js';
import { rebaseline } from './rebaseline.js';
import { livePlan } from './live.js';
import { trackedJobs } from './replan.js';
import { carriedCounts, refreshedSummary } from './summary.js';
import type { RebaselineClient } from './rebaseline.js';

/**
 * Track's answer with "who" on each start: Track takes a start's character only from the input's assignment unit,
 * while the basis plan's jobs (TrackResult.plan.jobs) carry the character the engine gave each job, pins included. A start takes the
 * characterId (and member, when given) every job it names has. When several pilots run its jobs (the unit names only the
 * item's lead pilot) it names none and gets `pilots`, their number. With a job of no known character Track's own answer stays; nothing writes
 * an assignment unit.
 */
export function withWho(result: unknown): unknown {
  const r = rec(result);
  const next = list(r.next);
  if (next.length === 0) return result;
  const byId = new Map<string, Record<string, unknown>>();
  for (const j of list(rec(r.plan).jobs).map(rec)) if (typeof j.id === 'string') byId.set(j.id, j);
  return {
    ...r,
    next: next.map((v) => {
      const n = rec(v);
      if (n.kind !== 'start') return v;
      const ids = list(n.jobIds).filter((x): x is string => typeof x === 'string');
      const jobs = ids.map((id) => byId.get(id));
      const first = jobs[0];
      if (first === undefined || !jobs.every((j) => j !== undefined && int(j.characterId))) return v;
      const { characterId: _lead, member: _name, ...rest } = n;
      const pilots = new Set(jobs.map((j) => j!.characterId)).size;
      if (pilots > 1) return { ...rest, pilots };
      return { ...rest, characterId: first.characterId, ...(typeof first.member === 'string' ? { member: first.member } : {}) };
    }),
  };
}

/** The background tick. */
export const TICK_MS = 300_000;
/** The longest a run waits for the player's blueprints; without them it goes on. */
export const BLUEPRINTS_WAIT_MS = 20_000;

/** The Plan sources the runner does not read itself: the skills, and the prices, indices and slots when known. */
export type RunnerLive = Omit<Live, 'now' | 'stock' | 'blueprints'> & {
  /** Per character its skill levels by skill id, for the invention levels a Reset takes; absent when none was read. */
  readonly levels?: ReadonlyMap<number, ReadonlyMap<number, number>>;
  /** Every signed-in character, read or not (TrackLive). */
  readonly signedIn?: readonly number[];
  /** The read of a character's skills failed (TrackLive). */
  readonly skillsFailed?: true;
};

export interface RunnerTimer { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }

export interface RunnerDeps {
  readonly store: Store;
  readonly client: RebaselineClient;
  readonly assets: AssetsSource;
  readonly live: () => Promise<RunnerLive>;
  readonly clock: { now(): number };
  readonly timer?: RunnerTimer;
  readonly digest?: Digest;
  /** Hears every run (a ticked one too) once its answers are set and before `runOnce` settles; what it throws or rejects is dropped. */
  readonly onRun?: (report: RunReport) => void | Promise<void>;
}

/**
 * A project's answer. `asOf` is the time of the run that made it; `stale` marks an answer kept from an earlier run because a later
 * run could not read the live sources, the jobs or the stock (the report's `error` names why).
 */
export type ProjectRun =
  | { id: string; ok: true; result: unknown; carried: CarriedJob[]; asOf: number; stale?: true; notice?: string; writeError?: string }
  | { id: string; ok: false; error: string };

/** One run. `error` is set when a shared read failed: then no project ran and each keeps its last good answer, marked stale. */
export interface RunReport { projects: ProjectRun[]; stockAsOf: number | null; jobsAsOf: number | null; error?: string;
  /** The jobs read held no corporation rows, so a slot a counted character's corporation job holds looks free (slots.ts). */
  corpJobsUnread?: boolean;
}

export interface RunOptions {
  /** Projects to run besides the active ones (a paused project the user opened); they never reserve. */
  readonly also?: readonly string[];
}

export interface Runner {
  runOnce(o?: RunOptions): Promise<RunReport>;
  start(): void;
  stop(): void;
  latest(projectId: string): ProjectRun | undefined;
  /** The open asks of a project's latest answer. */
  asks(projectId: string): TrackAsk[];
  /** Answers an open ask: a candidate's ESI job id links it, `null` dismisses it for the session. */
  answer(projectId: string, jobKey: string, esiJobId: number | null): Promise<void>;
  /**
   * The projects above `projectId` whose open claims reserved a (place, type) in the last run, highest priority first: the reservation
   * that project's Track saw, never the project itself or a lower one; [] when none did or the project was not run.
   */
  reservedBy(projectId: string, place: number, type: number): string[];
  /**
   * The live sources and the context (reservation, profiles, links elsewhere) a project's Track last ran on, so a Re-plan from a view
   * computes on what that view shows; undefined when the project was not run or failed before Track.
   */
  context(projectId: string): { live: TrackLive; ctx: TrackCtx } | undefined;
  /** A page has shown the project's re-baseline notice (or the user dismissed it): later runs stop carrying it. */
  noticeSeen(projectId: string): void;
  /** Puts `text` in the project's notice from the next run on, until a page has shown it. */
  note(projectId: string, text: string): void;
  /**
   * What every active reserving project holds now, for a new project's Create: each one's open claims from its last good run,
   * else its head revision's basis claims (so before the first run it comes from the Store alone). Read-only: it runs nothing.
   */
  reservedAll(): Reserved;
}

const ZERO_SKILLS: Skills = { industry: 0, advancedIndustry: 0, reactions: 0, science: 0, research: 0, metallurgy: 0 };
const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const int = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

function errorText(e: unknown, fallback: string): string {
  if (e instanceof StoreError && e.code === 'store_full') return STORE_FULL_TEXT;
  if (e instanceof TrackRefusal) return e.message;
  return savedText(e, fallback);
}

/** The engine's open claims, as stock claims. */
function claimsOpen(result: unknown): StockClaim[] {
  return list(rec(result).claimsOpen).map(rec).filter((c) => int(c.typeId) && int(c.place) && int(c.quantity))
    .map((c) => ({ typeId: c.typeId as number, place: c.place as number, quantity: c.quantity as number }));
}

/**
 * A stock read: `asOf` is the Assets snapshot time (sent to the engine; null when unknown, e.g. no place to read, and Track then gets 0,
 * never the runner's clock).
 */
/** One stock read: the oldest time, the rows, and (Assets 1.1.0) each owner's own time. */
interface StockRead { asOf: number | null; rows: StockRowResult[]; asOfByOwner?: Readonly<Record<string, number | null>> }

export function createRunner(deps: RunnerDeps): Runner {
  const latest = new Map<string, ProjectRun>();
  /** The re-baseline notice per project, kept across runs until a page has shown it or the user dismissed it. */
  const notices = new Map<string, string>();
  /**
   * Per project, the asks answered (ask key -> the id of the fact the answer wrote), hidden until a run whose Track read that fact
   * replaces the latest answer; a run that started before the answer did not see it and keeps it hidden. Dismissed ones hide for good.
   */
  const answered = new Map<string, Map<string, string>>();
  const dismissed = new Set<string>();
  /** Per project of the last run, the reserved sum its Track saw (the projects above it). */
  let lastSeen = new Map<string, Reserved>();
  /** Per project, the open claims of its last good Track answer: a failed run reserves them (else its basis claims) so it keeps its stock. */
  const lastClaims = new Map<string, StockClaim[]>();
  /** Per project, the live sources and context of its last Track call. */
  const contexts = new Map<string, { live: TrackLive; ctx: TrackCtx }>();
  const types = new Map<string, Promise<number[]>>();
  /** Per set of targets, the blueprints of its whole chain. */
  const chains = new Map<string, Promise<number[]>>();
  let busy: Promise<RunReport> | null = null;
  let started = false;
  let handle: unknown = undefined;
  const timer: RunnerTimer = deps.timer ?? { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

  /** The types a revision may take from stock: its plan's nodes (one Plan call per revision, cached) and its claims. */
  function stockTypes(id: string, rev: Revision, now: number): Promise<number[]> {
    const k = `${id}:${rev.rev}`;
    let p = types.get(k);
    if (p === undefined) {
      const { params } = buildPlanCall(rev.input, { now, skills: ZERO_SKILLS });
      // Only the node types are read, and neither the quantity nor splitting changes them. One unit of each target keeps the answer small for any
      // project: with splitting off alone, invention still makes a job per copy. A part bought amount may be more than one unit needs, which the
      // engine refuses, so it stays out and its item keeps the choice. The job pins may name a job of the split plan; they set job times only.
      params.targets = list(params.targets).map((t) => ({ ...rec(t), quantity: 1 }));
      if (params.decisions !== undefined) {
        params.decisions = Object.fromEntries(Object.entries(rec(params.decisions)).map(([key, d]) => { const { buyQuantity: _q, ...choice } = rec(d); return [key, choice]; }));
      }
      delete params.splits;
      delete params.assistPins;
      params.split = { thirtyDays: false, maxProductionLimit: false };
      p = deps.client.plan(params).catch((e: unknown) => { throw plainSize(e); }).then((r) => {
        const out = new Set<number>();
        for (const n of list(rec(r).nodes).map(rec)) if (int(n.typeId)) out.add(n.typeId);
        for (const c of rev.basis?.claims ?? []) out.add(c.typeId);
        return [...out];
      });
      types.set(k, p);
      p.catch(() => { if (types.get(k) === p) types.delete(k); });
    }
    return p;
  }

  /** The blueprints of every part a project can build, bought ones too: one Plan call per set of targets, cached, as the wizard asks for them. */
  async function blueprintTypes(rev: Revision, now: number): Promise<number[]> {
    const targets = list(rev.input.targets).map((t) => ({ ...rec(t), quantity: 1 }));
    const k = JSON.stringify(targets.map((t) => rec(t).typeId));
    let p = chains.get(k);
    if (p === undefined) {
      const { params } = buildPlanCall({ targets } as unknown as Revision['input'], { now, skills: ZERO_SKILLS });
      p = deps.client.plan(params).then(async (r) => {
        const jobs = new Map(list(rec(r).jobs).map(rec).map((j) => [String(j.id).split(':').slice(0, 2).join(':'), j.blueprintTypeId] as const));
        const ids = await Promise.all(list(rec(r).nodes).map(rec).filter((n) => n.kind === 'manufacturing').map(async (n) => {
          const known = jobs.get(String(n.key));
          if (int(known)) return known;
          const made = list(rec(await deps.client.recipe({ typeId: n.typeId as number })).activities).map(rec).find((a) => a.kind === 'manufacturing');
          return made?.blueprintId;
        }));
        return [...new Set(ids.filter(int))];
      });
      chains.set(k, p);
      p.catch(() => { if (chains.get(k) === p) chains.delete(k); });
    }
    return p;
  }

  /**
   * The player's blueprints of those parts, in every place; undefined when they could not be read in time, which is not "none". `unknown` names
   * the projects whose parts the engine could not name: their blueprints were not asked for. Never rejects.
   */
  async function readBlueprints(heads: ReadonlyMap<string, Revision>, now: number): Promise<{ rows: readonly BlueprintRow[]; unknown: ReadonlySet<string> } | undefined> {
    const read = (async () => {
      const ids = new Set<number>(), unknown = new Set<string>();
      await Promise.all([...heads].map(([id, h]) => blueprintTypes(h, now).then((ts) => { for (const t of ts) ids.add(t); }, () => { unknown.add(id); })));
      if (ids.size === 0) return { rows: [], unknown };
      const r = await deps.assets.blueprints([...ids]);
      return r.ok ? { rows: r.value.rows, unknown } : undefined;
    })();
    return bounded(read, BLUEPRINTS_WAIT_MS, timer);
  }

  // Open questions (2026-12-05):
  // - Track's stock counts every signed-in character: the read passes no `characterIds`, so Assets uses its default holders. The
  //   wizard (wizard-plan.ts liveOf) reads only the characters not set to Out, so a project planned without an Out character's stock
  //   is tracked with it. Decided: no stored character pool per project (privacy and persistence cost); see the README Follow-ups.
  async function readStock(typeIds: number[], places: number[]): Promise<StockRead> {
    const r = await deps.assets.stockAt(typeIds, places);
    if (!r.ok) throw new Error(r.message);
    return { asOf: r.value.asOf, rows: [...r.value.rows], ...(r.value.asOfByOwner === undefined ? {} : { asOfByOwner: r.value.asOfByOwner }) };
  }

  async function run(o: RunOptions): Promise<RunReport> {
    const { store } = deps;
    const now = deps.clock.now();
    const also = new Set(o.also ?? []);
    const index = store.getProjectIndex();
    const order = projectOrder(index, store.getSettings()).filter((e) => e.status === 'active' || also.has(e.id));
    const report: RunReport = { projects: [], stockAsOf: null, jobsAsOf: null };
    if (order.length === 0) { lastSeen = new Map(); return report; }
    // A shared read failed: no project runs. Each keeps its last good answer marked stale, and its asks, answers and reservations, since
    // nothing new is known; a project with no good answer yet gets the error.
    const fail = (message: string): RunReport => {
      report.error = message;
      for (const e of order) {
        const prev = latest.get(e.id);
        const p: ProjectRun = prev?.ok === true ? { ...prev, stale: true } : { id: e.id, ok: false, error: message };
        latest.set(e.id, p);
        report.projects.push(p);
      }
      return report;
    };

    const heads = new Map<string, Revision>();
    const failed = new Map<string, string>();
    for (const e of order) {
      const head = store.getRev(e.id, e.headRev);
      if (head === null) failed.set(e.id, 'The project\'s plan could not be read.'); else heads.set(e.id, head);
    }

    let extras: RunnerLive;
    try { extras = await deps.live(); } catch (e) { return fail(errorText(e, 'The live sources could not be read.')); }

    const since = Math.min(...order.map((e) => Date.parse(e.createdAt)).filter(Number.isFinite));
    const jobs = await deps.assets.jobs({ holders: ['char', 'corp'], ...(Number.isFinite(since) ? { sinceMs: since } : {}) });
    if (!jobs.ok) return fail(jobs.message);
    report.jobsAsOf = jobs.value.asOf;
    report.corpJobsUnread = corpSlotsUnread(jobs.value.corp);

    const typeSet = new Set<number>();
    const placeSet = new Set<number>();
    for (const e of order) {
      const head = heads.get(e.id);
      if (head === undefined) continue;
      try {
        for (const t of await stockTypes(e.id, head, now)) typeSet.add(t);
        for (const p of list(head.input.stockPlaces)) if (int(p)) placeSet.add(p);
      } catch (err) { failed.set(e.id, errorText(err, 'The plan\'s items could not be read.')); }
    }
    const owned = readBlueprints(heads, now);
    let st: StockRead;
    try { st = await readStock([...typeSet], [...placeSet]); } catch (e) { return fail(errorText(e, 'The stock could not be read.')); }
    report.stockAsOf = st.asOf;

    const blueprints = await owned;

    // Engine 2.2.0 takes the slot totals and, apart, when each running job frees its slot: from the jobs read here, for
    // each character with totals.
    const busy = extras.slots === undefined ? undefined
      : new Map<number, BusyLists>([...extras.slots.keys()].map((c) => [c, busyUntil(jobs.value.rows, c, now)]));
    const live: TrackLive = {
      ...extras, ...(busy === undefined ? {} : { busy }), now, stock: st.rows, stockAsOf: st.asOf,
      ...(st.asOfByOwner === undefined ? {} : { stockAsOfByOwner: st.asOfByOwner }), jobs: jobs.value.rows, jobsAsOf: jobs.value.asOf,
    };
    const liveOf = (id: string): TrackLive => (blueprints === undefined || blueprints.unknown.has(id) ? live : { ...live, blueprints: blueprints.rows });
    const linkedBy = new Map<string, Set<number>>();
    for (const e of index) linkedBy.set(e.id, linkedEsiJobs(store.getFacts(e.id)));
    const profiles = store.listFacilities();
    let reserved: Reserved = emptyReserved();

    const seen = new Map<string, Reserved>();
    for (const entry of order) {
      seen.set(entry.id, reserved);
      const p = await runProject(entry, heads.get(entry.id), failed.get(entry.id), liveOf(entry.id), { reserved, profiles, linkedBy, now });
      if (p.run.ok) {
        if (p.run.notice !== undefined) notices.set(entry.id, p.run.notice);
        else { const kept = notices.get(entry.id); if (kept !== undefined) p.run.notice = kept; }
      }
      setLatest(entry.id, p.run, p.seen);
      report.projects.push(p.run);
      const rev = p.rev ?? heads.get(entry.id);
      const claims = p.run.ok ? claimsOpen(p.run.result) : heldClaims(entry.id, rev);
      if (p.run.ok) lastClaims.set(entry.id, claims);
      // A project this run set done releases its claims for the next ones, as a paused one does.
      if (p.done !== true) reserved = reserveAdd(reserved, entry, rev, claims);
    }
    lastSeen = seen;
    return report;
  }

  /** A project's open claims when this run has none of its own: the last good run's, else its revision's basis claims. */
  function heldClaims(id: string, rev: Revision | undefined): StockClaim[] {
    return lastClaims.get(id) ?? rev?.basis?.claims ?? [];
  }

  /** Adds a project's claims to the reservation when it is active and reserves stock (shared by the run loop and reservedAll). */
  function reserveAdd(reserved: Reserved, entry: ProjectEntry, rev: Revision | undefined, claims: readonly StockClaim[]): Reserved {
    return rev !== undefined && entry.status === 'active' && reservesStock(entry, rev.input) ? addClaims(reserved, claims, entry.id) : reserved;
  }

  function reservedAll(): Reserved {
    let reserved = emptyReserved();
    for (const entry of projectOrder(deps.store.getProjectIndex(), deps.store.getSettings())) {
      if (entry.status !== 'active') continue;
      const rev = deps.store.getRev(entry.id, entry.headRev) ?? undefined;
      reserved = reserveAdd(reserved, entry, rev, heldClaims(entry.id, rev));
    }
    return reserved;
  }

  interface Shared { reserved: Reserved; profiles: TrackCtx['profiles']; linkedBy: Map<string, Set<number>>; now: number }

  async function runProject(
    entry: ProjectEntry, head: Revision | undefined, failure: string | undefined, live: TrackLive, s: Shared,
  ): Promise<{ run: ProjectRun; rev?: Revision; seen?: ReadonlySet<string>; done?: boolean }> {
    const id = entry.id;
    if (failure !== undefined || head === undefined) return { run: { id, ok: false, error: failure ?? 'The project\'s plan could not be read.' }, ...(head === undefined ? {} : { rev: head }) };
    let rev = head;
    try {
      const elsewhere = new Set<number>();
      for (const [other, ids] of s.linkedBy) if (other !== id) for (const x of ids) elsewhere.add(x);
      const ctx: TrackCtx = { reserved: s.reserved, ...(s.profiles === undefined ? {} : { profiles: s.profiles }), linkedElsewhere: [...elsewhere], ...projectFloor(entry) };
      contexts.set(id, { live, ctx });
      let notice: string | undefined;
      if (rev.basis === null) {
        const r = await rebaseline(deps.store, deps.client, entry, { ok: true, value: live }, ctx, deps.digest);
        if (!r.ok) return { run: { id, ok: false, error: r.message }, rev };
        rev = r.rev;
        if (r.notice !== undefined) notice = r.notice;
      }
      const before = deps.store.getFacts(id);
      const result = withWho(await deps.client.track(buildTrackInput(rev, before, liveFor(rev, live), ctx)));
      // The records go out as one batch; a failed write is not retried in this run, the engine emits them again on the next.
      // the unlinks of linked jobs that came back cancelled or reverted join the batch; the next Track matches the key anew.
      const own = recordFacts(result, s.now);
      const unlinks = unlinkFacts(before, live.jobs ?? [], s.now);
      const records = [...own, ...unlinks];
      let writeError: string | undefined;
      if (records.length > 0) {
        try {
          await deps.store.appendFacts(id, records);
          s.linkedBy.set(id, linkedEsiJobs(deps.store.getFacts(id)));
        } catch (e) {
          writeError = errorText(e, 'The tracker\'s records could not be saved.');
          // The unsaved links still hold for this run: the later projects must not link the same ESI jobs.
          s.linkedBy.set(id, linkedEsiJobs([...before, ...records]));
        }
      }
      const facts = writeError === undefined && records.length > 0 ? deps.store.getFacts(id) : before;
      const carried = carriedJobs(rev, result, facts, live.jobs ?? []);
      const run: ProjectRun = { id, ok: true, result, carried, asOf: s.now };
      let done = false;
      try { done = await writeSummary(rev, result, s.now, carried, { live, ctx }); } catch (e) { writeError ??= errorText(e, 'The project card could not be saved.'); }
      if (notice !== undefined) run.notice = notice;
      if (writeError !== undefined) run.writeError = writeError;
      return { run, rev, seen: new Set(before.map((f) => f.id)), done };
    } catch (e) {
      return { run: { id, ok: false, error: errorText(e, 'The tracker could not run.') }, rev };
    }
  }

  /**
   * Writes the project card (the stages and percent of the run, the finish of the live plan the Timeline and Assist read; the index is
   * written only when a value changed, on the entry as it is then) and sets an active project `done` when Track delivered every job of it, in one index write.
   * True when the project is now done.
   */
  async function writeSummary(rev: Revision, result: unknown, now: number, carriedJobs: readonly CarriedJob[], c: { live: TrackLive; ctx: TrackCtx }): Promise<boolean> {
    // Read before the index, so the entry below is the one of now. Cached under the proposals' key; no live plan falls back to Track's schedule.
    const lp = await livePlan(deps.store, deps.client, { id: rev.id }, c.live, c.ctx);
    const index = deps.store.getProjectIndex();
    const at = index.findIndex((e) => e.id === rev.id);
    const entry = index[at];
    if (entry === undefined || entry.headRev !== rev.rev) return false;
    const tracked = trackedJobs(result);
    // the carried keys count on the card, and an open carried job keeps the project from Done.
    const carried = carriedCounts(carriedJobs);
    const done = entry.status === 'active' && tracked.length + carried.length > 0 && tracked.every((j) => j.state === 'delivered') && carried.every((c) => c.delivered);
    const next = refreshedSummary(entry.summary, result, tracked, rev.input, now, carried, 'error' in lp || lp.headRev !== rev.rev ? null : lp);
    if (next === null && !done) return false;
    // patched inside the Store queue on the entry as it is then: a pause or delete the user queued meanwhile wins (skipped, false)
    const wrote = await deps.store.patchEntry(rev.id, { headRev: rev.rev, status: entry.status }, { ...(next === null ? {} : { summary: next }), ...(done ? { status: 'done' as const } : {}) });
    return wrote && done;
  }

  const askKey = (a: TrackAsk): string => `${a.jobKey}\n${a.candidates.join(',')}`;
  /** Sets a project's latest answer and forgets the answered asks whose fact that run's Track read (`seen`). */
  function setLatest(id: string, p: ProjectRun, seen?: ReadonlySet<string>): void {
    latest.set(id, p);
    const done = answered.get(id);
    if (done === undefined || seen === undefined) return;
    for (const [k, factId] of done) if (seen.has(factId)) done.delete(k);
    if (done.size === 0) answered.delete(id);
  }

  function asks(id: string): TrackAsk[] {
    const p = latest.get(id);
    if (p === undefined || !p.ok) return [];
    const done = answered.get(id);
    return asksOf(p.result).filter((a) => !dismissed.has(`${id}\n${askKey(a)}`) && done?.has(askKey(a)) !== true);
  }

  async function answer(id: string, jobKey: string, esiJobId: number | null): Promise<void> {
    const ask = asks(id).find((a) => a.jobKey === jobKey);
    if (ask === undefined) throw new Error('That question is no longer open.');
    if (esiJobId === null) { dismissed.add(`${id}\n${askKey(ask)}`); return; }
    const fact = await answerAsk(deps.store, id, ask, esiJobId, deps.clock.now());
    if (fact === null) return;
    let done = answered.get(id);
    if (done === undefined) answered.set(id, done = new Map());
    done.set(askKey(ask), fact.id);
  }

  function runOnce(o: RunOptions = {}): Promise<RunReport> {
    const prev = busy ?? Promise.resolve(null);
    const p = prev.catch(() => null).then(() => run(o)).then(async (r) => {
      try { await deps.onRun?.(r); } catch { /* a listener's error is not the run's */ }
      return r;
    });
    busy = p;
    p.finally(() => { if (busy === p) busy = null; }).catch(() => undefined);
    return p;
  }

  function tick(): void {
    if (!started) return;
    runOnce().catch(() => undefined).finally(() => {
      if (started) handle = timer.set(tick, TICK_MS);
    });
  }

  return {
    runOnce,
    reservedAll,
    reservedBy: (projectId: string, place: number, type: number) => reservedBy(lastSeen.get(projectId) ?? emptyReserved(), place, type),
    start() {
      if (started) return;
      started = true;
      tick();
    },
    stop() {
      started = false;
      if (handle !== undefined) timer.clear(handle);
      handle = undefined;
    },
    latest: (id) => latest.get(id),
    note(id, text) { notices.set(id, text); },
    noticeSeen(id) {
      notices.delete(id);
      const run = latest.get(id);
      if (run?.ok === true) delete run.notice;
    },
    context: (id) => contexts.get(id),
    asks,
    answer,
  };
}
