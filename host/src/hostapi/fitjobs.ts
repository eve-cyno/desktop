// The jobs of the `fit` namespace on the host side. The engine knows no plugin: it hands out a job id and keeps the job table.
// This module records who started which job, so that
//  - a job id that is not the caller's answers `not_found`, the same answer (and text) as an id nobody holds;
//  - a plugin has one job queued or running at a time (`rate_limited` for a second);
//  - a job of an engine process that is gone answers `lost` (it never ended: resume the pairs not read) or `expired` (it ended and its unread results went with
//    the process: run the unread pairs again), from the last status the host saw;
//  - `purge` drops every job of a plugin in the engine and forgets it (uninstall, the `fit` grant withdrawn, Characters revoked or narrowed, the skills scope gone, the reset that follows a newly opened way out for names, a character removed).
// A record is `jobId -> { pluginId, gen, last }`. `gen` is the engine process generation (`FitEngineLike.generation`); `last` is the newest status the host saw
// (every job reply, every `jobsHeld` answer). Nothing here holds a result, a fit, a skill or a number of a pair.
// `forget` (a page stops or reloads) keeps the plugin's jobs and calls in flight, with one exception: a `jobStart` still in flight is orphaned (its caller is
// gone and nobody could learn the job id). Its start slot is freed at once, so the new page can start, and when its reply comes the job is dropped in the engine.
import { FIT_CALL_MS, FitEngineError } from '../fitengine';
import type { FitEngineLike } from '../fitengine';
import type { ApiErrorCode } from '../errors';
import { charactersLost } from '../esiforget';
import type { Granted, GrantRecord } from '../grants';
import { fail as hostFail, keepWhole } from './registry';

const fail = (code: ApiErrorCode, message: string): Error & { code: ApiErrorCode } => keepWhole(hostFail(code, message));

/** The text of `not_found` for a job: an unknown id and another plugin's id read the same. */
export const MSG_NO_JOB = 'jobId: no such job';
export const MSG_ONE_JOB = 'fit: one job at a time';
/** A `jobStart` in flight at a purge: the plugin's jobs were cleared (uninstall, a grant withdrawn or narrowed), the job it made is gone. */
const MSG_PURGED = 'fit: the plugin\'s jobs were cleared';
/** A `jobStart` whose page was forgotten meanwhile; the caller is gone, so nobody reads this. */
const MSG_ORPHANED = 'fit: the page that started the job is gone';
/** A purge waits this long for the engine's answer to each `jobDrop`. */
export const FIT_DROP_MS = 5_000;
/** Records one plugin may keep (an ended job with nothing unread goes first, then the oldest ended one); an active job is never dropped. */
export const FIT_JOB_RECORDS_PER_PLUGIN = 16;

export type JobMethod = 'jobStart' | 'jobStatus' | 'jobPage' | 'jobCancel';
const STATES = ['queued', 'running', 'done', 'cancelled', 'failed', 'expired', 'lost'] as const;
type JobState = (typeof STATES)[number];
const isActive = (s: JobState): boolean => s === 'queued' || s === 'running';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const JOB_ID = /^[0-9a-f]{32}$/;

/** The newest `FitJobStatus` the host saw of a job. Only counts and times: no pair, no result. */
interface Last extends Obj { jobId: string; state: JobState; unread: number }
interface Rec { pluginId: string; gen: number; last: Last }

const num = (v: unknown, dflt = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : dflt);
/** A `FitJobStatus` reply checked just enough to be recorded; undefined when it is not one. */
function asStatus(v: unknown): Last | undefined {
  if (!isObj(v) || typeof v.jobId !== 'string' || !JOB_ID.test(v.jobId) || typeof v.state !== 'string' || !(STATES as readonly string[]).includes(v.state)) return undefined;
  return { ...v, jobId: v.jobId, state: v.state as JobState, unread: num(v.unread) };
}

export class FitJobs {
  private recs = new Map<string, Rec>();
  /**
   * Plugins with a `jobStart` in flight: the second start of the same plugin is refused while the first runs. The entry says what became of the start: `purge`
   * or `forget` marks it, and takes it out of the map (a forget frees the slot for the next page), so the reply of a marked start drops the job it made.
   * Nothing outlives the start, so no per-plugin counter grows.
   */
  private starting = new Map<string, { cleared?: 'purge' | 'forget' }>();
  /**
   * The owner tag of each plugin that started a job: `jobStart` carries it, and the engine's cap on ended jobs that hold results
   * evicts from the owner holding the most, so one plugin's unread jobs cannot push out another's results. Opaque (`o1`, `o2`, ...), never the plugin id;
   * one entry per plugin id that ever started a job in this app run.
   */
  private owners = new Map<string, string>();

  constructor(private readonly engine: FitEngineLike) {}

  /** The generation of the engine process that is alive; undefined while there is none. A double without `generation` is one process that never dies. */
  private current(): number | undefined { return this.engine.generation ? this.engine.generation() : 1; }
  private dead(r: Rec): boolean { return r.gen !== this.current(); }
  private call(method: JobMethod, params: unknown, pluginId: string): Promise<unknown> {
    return this.engine.call(method, params, { pluginId, timeoutMs: FIT_CALL_MS });
  }

  private ownerOf(pluginId: string): string {
    let o = this.owners.get(pluginId);
    if (o === undefined) { o = `o${this.owners.size + 1}`; this.owners.set(pluginId, o); }
    return o;
  }

  /** The record of `jobId` when `pluginId` started it; any other case is the one `not_found`. */
  private owned(pluginId: string, jobId: string): Rec {
    const r = this.recs.get(jobId);
    if (!r || r.pluginId !== pluginId) throw fail('not_found', MSG_NO_JOB);
    return r;
  }

  /**
   * The status of a job the engine no longer has (its process is gone, or it dropped the job): `lost` when the job never ended as far as the host saw,
   * `expired` when it ended (the unread results went with the process). The newest `last` carries the counts and `unread`.
   */
  private gone(r: Rec): Last {
    r.last = { ...r.last, state: r.last.state === 'expired' || r.last.state === 'done' || r.last.state === 'cancelled' || r.last.state === 'failed' ? 'expired' : 'lost' };
    return r.last;
  }

  /** Records a status reply of the engine (kept even after `forget`); a purged record is not brought back. */
  private note(r: Rec, reply: unknown): void {
    const s = asStatus(reply);
    if (s && s.jobId === r.last.jobId && this.recs.get(s.jobId) === r) r.last = s;
  }

  async start(pluginId: string, params: unknown): Promise<unknown> {
    if (this.starting.has(pluginId)) throw fail('rate_limited', MSG_ONE_JOB);
    const slot: { cleared?: 'purge' | 'forget' } = {};
    this.starting.set(pluginId, slot);
    try {
      // A job the host last saw queued or running may have ended since: ask the engine before refusing.
      for (const r of [...this.recs.values()].filter(x => x.pluginId === pluginId && isActive(x.last.state))) {
        if (this.dead(r)) { this.gone(r); continue; }
        try { this.note(r, await this.call('jobStatus', { jobId: r.last.jobId }, pluginId)); } catch (e) {
          if (!(e instanceof FitEngineError && e.code === 'not_found')) throw e;
          this.gone(r);
        }
        if (isActive(r.last.state)) throw fail('rate_limited', MSG_ONE_JOB);
      }
      const reply = await this.call('jobStart', isObj(params) ? { ...params, owner: this.ownerOf(pluginId) } : params, pluginId);
      const id = isObj(reply) && typeof reply.jobId === 'string' && JOB_ID.test(reply.jobId) ? reply.jobId : undefined;
      if (id === undefined) return reply;
      if (slot.cleared) {
        // The plugin was purged, or its page was forgotten, while its start ran: the job is nobody's.
        void this.drop(id);
        throw fail('unavailable', slot.cleared === 'purge' ? MSG_PURGED : MSG_ORPHANED);
      }
      const total = num((reply as Obj).pairs);
      this.recs.set(id, { pluginId, gen: this.current() ?? 0, last: {
        jobId: id, state: 'queued', total, done: 0, counts: { ok: 0, ok_with_downgrades: 0, no_candidate: 0, uncertain: 0 }, unread: 0,
        estimateMs: num((reply as Obj).estimateMs), engine: (reply as Obj).engine } });
      this.trim(pluginId);
      return reply;
    } finally {
      if (this.starting.get(pluginId) === slot) this.starting.delete(pluginId);
    }
  }

  async status(pluginId: string, params: { jobId: string }): Promise<unknown> {
    const r = this.owned(pluginId, params.jobId);
    if (this.dead(r)) return this.gone(r);
    try {
      const reply = await this.call('jobStatus', params, pluginId);
      this.note(r, reply);
      return reply;
    } catch (e) {
      if (e instanceof FitEngineError && e.code === 'not_found' && this.recs.get(params.jobId) === r) return this.gone(r);
      throw e;
    }
  }

  /** A page of a job that is gone has nothing to give: the engine's own answer for an id it does not hold. */
  async page(pluginId: string, params: unknown): Promise<unknown> {
    const r = this.owned(pluginId, (params as { jobId: string }).jobId);
    if (this.dead(r)) throw fail('not_found', MSG_NO_JOB);
    return this.call('jobPage', params, pluginId);
  }

  async cancel(pluginId: string, params: { jobId: string }): Promise<unknown> {
    const r = this.owned(pluginId, params.jobId);
    if (this.dead(r)) return this.gone(r);
    try {
      const reply = await this.call('jobCancel', params, pluginId);
      this.note(r, reply);
      return reply;
    } catch (e) {
      if (e instanceof FitEngineError && e.code === 'not_found' && this.recs.get(params.jobId) === r) return this.gone(r);
      throw e;
    }
  }

  /** A `jobsHeld` answer of the engine (the idle check): updates `last` of every job it names that is still on this process. */
  noteHeld(resp: unknown): void {
    if (!isObj(resp) || !Array.isArray(resp.jobs)) return;
    for (const j of resp.jobs) {
      if (!isObj(j) || typeof j.jobId !== 'string') continue;
      const r = this.recs.get(j.jobId);
      if (!r || this.dead(r) || typeof j.state !== 'string' || !(STATES as readonly string[]).includes(j.state)) continue;
      const last: Last = { ...r.last, state: j.state as JobState, unread: num(j.unread, r.last.unread) };
      if (typeof j.expiresAt === 'number') last.expiresAt = j.expiresAt;
      r.last = last;
    }
  }

  /**
   * The plugin's page stopped or reloaded: its jobs stay, and so does any status, page or cancel call in flight. A `jobStart` in flight is
   * orphaned: its caller is gone, so its job would never be read. The start slot is freed (the new page can start at once) and the reply drops the job.
   */
  forget(pluginId: string): void {
    const slot = this.starting.get(pluginId);
    if (!slot) return;
    slot.cleared ??= 'forget';
    this.starting.delete(pluginId);
  }

  /** Sends `jobDrop` for every job of the plugin that lives on the running engine, and forgets all its records. Never rejects. */
  async purge(pluginId: string): Promise<void> {
    const slot = this.starting.get(pluginId);
    if (slot) { slot.cleared = 'purge'; this.starting.delete(pluginId); }
    const mine = [...this.recs.entries()].filter(([, r]) => r.pluginId === pluginId);
    for (const [id] of mine) this.recs.delete(id);
    await Promise.all(mine.filter(([, r]) => !this.dead(r)).map(([id]) => this.drop(id)));
  }

  private async drop(jobId: string): Promise<void> {
    try { await this.engine.internal?.('jobDrop', { jobId }, { timeoutMs: FIT_DROP_MS }); } catch { /* the engine is going or the job is gone: either way nothing is left to drop */ }
  }

  /**
   * Keeps at most FIT_JOB_RECORDS_PER_PLUGIN records of a plugin. An active job on the live engine is never dropped. Of the rest the oldest goes first, but a
   * job with nothing unread (`unread` 0) before one whose results the plugin has not read. A trimmed record of the live engine is dropped there too, so that
   * the engine does not keep a job nobody can ask about.
   */
  private trim(pluginId: string): void {
    const mine = [...this.recs.entries()].filter(([, r]) => r.pluginId === pluginId);
    let over = mine.length - FIT_JOB_RECORDS_PER_PLUGIN;
    if (over <= 0) return;
    const goes = mine.filter(([, r]) => !(isActive(r.last.state) && !this.dead(r)));
    const order = [...goes.filter(([, r]) => r.last.unread === 0), ...goes.filter(([, r]) => r.last.unread !== 0)];
    for (const [id, r] of order) {
      if (over <= 0) break;
      this.recs.delete(id);
      if (!this.dead(r)) void this.drop(id);
      over--;
    }
  }

  /** For tests and diagnostics: how many records a plugin has (all plugins without an id). */
  count(pluginId?: string): number {
    return pluginId === undefined ? this.recs.size : [...this.recs.values()].filter(r => r.pluginId === pluginId).length;
  }
}

/**
 * Whether a grant change takes the plugin's jobs (purge): the record went (the uninstall's grant step, a whole revoke), the `fit` grant was
 * withdrawn (an update whose manifest no longer asks for it), the skills scope is gone from its ESI list, or the plugin sees fewer characters (`charactersLost`: a Characters revoke, a narrowed
 * selection, a character removed from every selection, an update to fewer). A job holds a character's skills: it must not outlive the grant that let the plugin
 * read them. A new record never had a job.
 */
/** The ESI scope a job's skill data comes from. */
const SKILLS_SCOPE = 'esi-skills.read_skills.v1';
export function fitJobsLost(prev: Granted | undefined, next: Granted | undefined): boolean {
  if (!prev) return false;
  if (!next) return true;
  if (prev.flags.fit && !next.flags.fit) return true;
  if (prev.esi.includes(SKILLS_SCOPE) && !next.esi.includes(SKILLS_SCOPE)) return true;   // the skills scope revoked or no longer asked for
  return charactersLost(prev, next) !== null;
}

type GrantSource = { onChange(fn: (id: string, kind: 'set' | 'revoke', prev: GrantRecord | undefined) => void): void; get(id: string): GrantRecord | undefined };
/** Follows the grant store (plugins.ts): every change `fitJobsLost` names purges the plugin's jobs (`FitHandle.purge`, which never rejects). */
export function purgeFitJobsOnGrantChange(grants: GrantSource, purge: (pluginId: string) => Promise<void>): void {
  grants.onChange((id, _kind, prev) => {
    if (fitJobsLost(prev?.granted, grants.get(id)?.granted)) void purge(id).catch(() => undefined);
  });
}

/**
 * A character left the vault: the jobs of every plugin with `fit` that saw it go. A plugin that saw it through `all` has no grant change (its record
 * is the same), so the listener never hears of it; one that had it selected also narrows (a second, harmless purge: `purge` is idempotent).
 */
export function purgeFitJobsOnCharacterRemoved(records: Iterable<GrantRecord>, characterId: number, purge: (pluginId: string) => Promise<void>): void {
  for (const rec of records) {
    const g = rec.granted;
    if (g.flags.fit && (g.characters === 'all' || (g.characters === 'selected' && g.selected.includes(characterId)))) void purge(rec.pluginId).catch(() => undefined);
  }
}

/** The grant reset (plugins.ts): the plugin's jobs go, fire-and-forget; a rejection is logged by code only (no plugin id, no message). */
export function purgeFitJobsOnReset(purge: (pluginId: string) => Promise<void>, pluginId: string, log: (code: string) => void): void {
  void purge(pluginId).catch(() => log('FIT_JOBS_PURGE_FAILED'));
}
