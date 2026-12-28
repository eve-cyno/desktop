// The used-structures reader. Pure but for one in-memory note (below): the Assets jobs service and a
// structure port in, plain data out. It stores nothing and words nothing (the screen words each state); a name it hands back is for the
// caller to use as a label. Job rows and ESI answers are untrusted: every field is checked, a bad one is counted, never handed on.
//   1. `assets.jobs({ holders: ['char', 'corp'] })`; an unavailable answer is its state (sharing-off, not-official, no-data, failed).
//   2. `facilityId`, deduped. Null is skipped; NPC stations (share.ts STATION_MIN..STATION_MAX) are counted, not listed; any other id
//      below STRUCTURE_ID_MIN is counted as `other`.
//   3. Structures in ascending id order after `cursor` (the last id a call handled). A structure already in a profile costs no read and is
//      listed with `already`. Every other one is read with the existing prefillStructure (/universe/structures/{id} on lane 1, scope
//      esi-universe.read_structures.v1), one at a time, at most USED_READS_MAX per call; past it, `more` is the cursor of the next call.
//   4. The broker pauses the whole plugin at its 20th 403 on the structure routes in 60 s (cynod broker budget.go StructureDenyBudget) and
//      at its 30th other non-2xx answer (ErrorBudget). USED_READS_MAX alone keeps one call under both, but two presses (or a double click)
//      within a minute would not be, nor this reader beside a corporation import. So every read first takes a slot in the window of failed
//      answers that every reader shares (budget.ts: at most FAILED_MAX in FAILED_WINDOW_MS); a read answered 2xx gives its slot back, any
//      other read (a 403, another status, a thrown error) keeps it. The broker never caches a 403 and this reader trusts no fromCache flag,
//      so every failed read counts. With no slot free a call reads nothing more and answers `wait`, with `waitMs` until the next slot frees.
//   5. `rate_limited`, `esi_paused` or `gateway_disposed` stops the read, as in corp.ts; so does a token without the scope (`not_permitted`
//      "has not granted"), a plugin grant without it (`not_permitted` "does not list", `no-grant`) or a dead refresh token (`unavailable`
//      "re-authorization needed"), which every later read would meet too (corp.ts denialOf). What was read is kept and `more` points at the
//      structure that stopped it. Any other error is one failed read.
import type { EsiResult } from '@eve-cyno/plugin-api';
import type { Avail, JobsResult, UnavailableState } from '../assets/types.js';
import type { JobsOpts } from '../assets/client.js';
import type { FacilityProfile, Security } from './model.js';
import { prefillStructure } from './prefill.js';
import type { StructureEsi } from './prefill.js';
import { upwellHull } from './hulls.js';
import { STATION_MAX, STATION_MIN, STRUCTURE_ID_MIN } from './share.js';
import { LABEL_MAX } from './label.js';
import { securityOf } from './corp.js';
import { FAILED_MAX, FAILED_WINDOW_MS, closeSlot, freeSlot, monotonic, settleSlot, takeSlot } from './budget.js';
import type { Slot } from './budget.js';

/** The most structures read per call ("Read 15 more"); also the most failed answers in one window, over every reader (budget.ts). */
export const USED_READS_MAX = FAILED_MAX;
/** The window of failed answers (budget.ts FAILED_WINDOW_MS). */
export const USED_DENY_WINDOW_MS = FAILED_WINDOW_MS;
/** The failed state's text when the Assets source throws (it should answer a state instead); never the thrown text. */
export const USED_SOURCE_FAILED = 'Assets did not answer';

/** What the reader needs of the Assets source (assets/client.ts AssetsSource). */
export type UsedAssets = { jobs(opts?: JobsOpts): Promise<Avail<JobsResult>> };
/** What the reader needs of the engine catalog: the structure types it can price. */
export type UsedCatalog = { structures: readonly { typeId: number }[] };
export type UsedOptions = {
  catalog: UsedCatalog;
  /** The window's clock in ms; monotonic by default (performance.now). Pass one only in tests; a wall clock would let a jump free it. */
  now?: () => number;
};

/**
 * One structure of the list: read now (`already` false, every field checked; `name` null when ESI gave none, a bad one or one longer
 * than LABEL_MAX), or already in a profile (`profileId` is the first such profile in store order; no read was made).
 */
export type UsedRow =
  | { structureId: number; already: false; structureTypeId: number; systemId: number; security: Security; name: string | null }
  | { structureId: number; already: true; profileId: string };

/** Why there is no list, or why it stopped. */
export type UsedState =
  | UnavailableState | 'no-scope' | 'no-token-scope' | 'no-grant' | 'reauth' | 'wait' | 'rate_limited' | 'esi_paused' | 'gateway_disposed';

export type UsedRead = {
  /** This call's rows, in ascending structure id; a later call (with `more`) lists the next ones. */
  rows: UsedRow[];
  /** NPC stations among the facilities (all of them, every call). */
  npcStations: number;
  /** Facility ids that are neither an NPC station nor a structure (all of them, every call). */
  other: number;
  /** Job rows that are not valid (all of them, every call). */
  badRows: number;
  /** This call's 403s: not readable (no docking access). */
  unreadable: number;
  /** This call's structures of a type in neither the catalog nor UPWELL_HULLS: not offered. */
  notIndustry: number;
  /** This call's other failed reads: another status, a bad body, a system that is not one, any other thrown error. */
  failed: number;
  /**
   * The cursor of the next call, or null when every structure was handled. It may be 0 (a stop before the first structure was handled), so
   * a caller tests `more !== null`, never its truth.
   */
  more: number | null;
  state?: UsedState;
  /** With `wait` only: the ms until the next window slot frees, in the clock of UsedOptions.now. */
  waitMs?: number;
  /** The Assets text of an unavailable state. */
  message?: string;
};

const posId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

type Stop = 'rate_limited' | 'esi_paused' | 'gateway_disposed' | 'no-token-scope' | 'no-grant' | 'reauth';
/** What a thrown error stops, as corp.ts denialOf reads the host's errors; null for an error that is one failed read. */
function stopOf(e: unknown): Stop | null {
  const c = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
  const v = typeof e === 'object' && e !== null ? (e as { message?: unknown }).message : undefined;
  const m = typeof v === 'string' ? v : '';
  if (c === 'rate_limited' || c === 'esi_paused' || c === 'gateway_disposed') return c;
  if (c === 'not_permitted' && /has not granted/.test(m)) return 'no-token-scope';
  if (c === 'not_permitted' && /does not list/.test(m)) return 'no-grant';
  if (c === 'unavailable' && /re-authori[sz]ation needed/.test(m)) return 'reauth';
  return null;
}

/**
 * Lists the structures of the user's jobs from `cursor` on (0 for the first call, then the `more` of the call before). Never throws for an
 * Assets or ESI answer or error: each outcome is a row, a count or a state.
 */
export async function usedStructures(
  assets: UsedAssets, esi: StructureEsi, profiles: readonly FacilityProfile[], cursor: number, o: UsedOptions,
): Promise<UsedRead> {
  const out: UsedRead = { rows: [], npcStations: 0, other: 0, badRows: 0, unreadable: 0, notIndustry: 0, failed: 0, more: null };
  let jobs: Avail<JobsResult>;
  try { jobs = await assets.jobs({ holders: ['char', 'corp'] }); } catch { return { ...out, state: 'failed', message: USED_SOURCE_FAILED }; }
  if (!jobs.ok) return { ...out, state: jobs.state, message: jobs.message };
  const list: unknown = obj(jobs.value)?.rows;
  if (!Array.isArray(list)) return { ...out, state: 'failed', message: USED_SOURCE_FAILED };

  // 2. Facility ids, every field checked.
  const stations = new Set<number>();
  const others = new Set<number>();
  const structures = new Set<number>();
  for (const v of list) {
    const r = obj(v);
    const f = r?.facilityId;
    if (!r || (r.holder !== 'char' && r.holder !== 'corp') || !(f === null || posId(f))) { out.badRows++; continue; }
    if (f === null) continue;
    if (f >= STRUCTURE_ID_MIN) structures.add(f);
    else if (f >= STATION_MIN && f <= STATION_MAX) stations.add(f);
    else others.add(f);
  }
  out.npcStations = stations.size;
  out.other = others.size;

  // 3. Structures after the cursor, ascending.
  const from = posId(cursor) ? cursor : 0;
  const todo = [...structures].filter((id) => id > from).sort((a, b) => a - b);
  const inProfile = new Map<number, string>();
  for (const p of profiles) if (posId(p.structureId) && !inProfile.has(p.structureId)) inProfile.set(p.structureId, p.id);

  const now = o.now ?? monotonic;
  let reads = 0;
  let last = from;
  let granted: boolean | null = null;
  let stop: Stop | null = null;
  let slot: Slot | null = null;
  // The port prefillStructure reads through: the scope was checked once, a stop is noted before prefillStructure folds it into 'failed',
  // and the read's slot is given back on a 2xx answer, closed (kept in the window) on any other answer or a throw.
  const port: StructureEsi = {
    granted: async () => true,
    async get(path: string): Promise<EsiResult> {
      const s = slot!;
      let r: EsiResult;
      // Deliberate: a throw keeps the slot, also one from before the request was sent (the port cannot tell the two apart).
      try { r = await esi.get(path); } catch (e) { stop = stopOf(e); closeSlot(s, now()); throw e; }
      settleSlot(s, r.status, now());
      return r;
    },
  };

  for (const id of todo) {
    const profileId = inProfile.get(id);
    if (profileId !== undefined) { out.rows.push({ structureId: id, already: true, profileId }); last = id; continue; }
    if (granted === null) {
      try { granted = await esi.granted(); } catch { granted = false; }
      if (!granted) { out.state = 'no-scope'; out.more = last; return out; }
    }
    if (reads >= USED_READS_MAX) { out.more = last; return out; }
    const taken = takeSlot(now());
    if (!('open' in taken)) { out.state = 'wait'; out.waitMs = taken.waitMs; out.more = last; return out; }
    slot = taken;
    reads++;
    const r = await prefillStructure(id, port);
    if (slot.open) freeSlot(slot); // no request was sent (a freed slot is no longer in the window: a no-op)
    if (stop !== null) { out.state = stop; out.more = last; return out; }
    last = id;
    if ('state' in r) {
      if (r.state === 'forbidden') out.unreadable++; else out.failed++;
      continue;
    }
    const sec = securityOf(r.systemId);
    if (sec === undefined) { out.failed++; continue; }
    if (!o.catalog.structures.some((s) => s.typeId === r.structureTypeId) && !upwellHull(r.structureTypeId)) { out.notIndustry++; continue; }
    const name = r.name.length > 0 && r.name.length <= LABEL_MAX ? r.name : null;
    out.rows.push({ structureId: id, already: false, structureTypeId: r.structureTypeId, systemId: r.systemId, security: sec, name });
  }
  return out;
}
