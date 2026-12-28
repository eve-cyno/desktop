// The engine's TrackInput from the plugin's sources.
//
// The wire is the engine's (eve-cyno-data industry/track.go, engine 2.3.0): `input` is the stored input plus the live skills (a stored
// input never holds `frozen`); `revision` carries the basis with `carried` left out when empty (omitempty); the facts go out with
// `at` in Unix ms and without the note (the engine never reads it and takes 256 bytes, the Store keeps 500 characters); the Assets job
// rows go out without their null fields and with the holder spelled out. The snapshot stock is the free stock: the live stock less what
// earlier projects reserved (reserve.ts), and that reserved sum goes out as `reservedElsewhere`. Every engine bound is checked here and
// refused by name (TrackRefusal), so an input past one never reaches the engine.
import type { JobRow } from '../assets/types.js';
import { withScienceSites } from '../plan/input.js';
import type { PlanInput } from '../plan/input.js';
import { buildSnapshots, withBasis, withSlotLimits } from '../plan/snapshots.js';
import { basisOf, marketGapText, marketGaps } from '../prices/basis.js';
import { namesCharacter } from '../plan/run.js';
import type { Live, Snapshots } from '../plan/snapshots.js';
import type { Skills } from '../plan/skills.js';
import { busyUntil } from '../plan/slots.js';
import type { BusyLists } from '../plan/slots.js';
import type { FacilityProfile, Fact, FactKind, PlanFrozen, ProjectEntry, Revision, StockClaim } from '../store/schema.js';
import { jobKey } from '../store/validate.js';
import { heldBlueprints } from './held.js';
import { toWire } from './facts.js';
import { freeStock, reservedLines, reservedWire } from './reserve.js';
import type { Reserved } from './reserve.js';

/** The engine's Track bounds (track.go). */
export const TRACK_BOUNDS = {
  facts: 10_000,
  jobs: 5_000,
  claims: 20_000,
  carried: 5_000,
  linkedElsewhere: 100_000,
  reservedLines: 200_000,
  places: 10_000,
  factBytes: 256,
  owners: 1_000,
  reservedMax: 1_000_000_000_000_000,
} as const;

export type TrackRefusalCode =
  | 'too_many_facts' | 'fact_id_repeated' | 'fact_too_long' | 'fact_time' | 'too_many_jobs' | 'too_many_linked' | 'too_many_claims'
  | 'too_many_carried' | 'too_many_reserved' | 'reserved_out_of_range' | 'too_many_places' | 'too_many_owners' | 'owner_too_long' | 'market_unavailable'
  | 'reads_missing' | 'fees_refused' | 'assets_silent';

export class TrackRefusal extends Error {
  constructor(readonly code: TrackRefusalCode, message: string) {
    super(message);
    this.name = 'TrackRefusal';
  }
}

/** The live sources of one Track call: the Plan sources plus the Assets jobs, and the time each Assets answer was read. */
export type TrackLive = Live & {
  readonly stockAsOf: number | null;
  /** Assets 1.1.0 StockAtResult.asOfByOwner: each owner's stock read time (null: not read); absent from a 1.0.0 provider. */
  readonly stockAsOfByOwner?: Readonly<Record<string, number | null>>;
  readonly jobs?: readonly JobRow[]; readonly jobsAsOf: number | null;
  /** Every signed-in character, those whose skills could not be read too (`charSkills` leaves them out); absent when not known. */
  readonly signedIn?: readonly number[];
  /** True when the read of a character's skills failed; absent otherwise. */
  readonly skillsFailed?: true;
};

export interface TrackCtx {
  /** What projects earlier in the order reserved (reserve.ts). */
  readonly reserved?: Reserved;
  /** The facility profiles: each one with a structure or station id is a place. */
  readonly profiles?: readonly FacilityProfile[];
  /** The ESI job ids other projects linked (links.ts). */
  readonly linkedElsewhere?: readonly number[];
  /** Whether another active project counts WIP (engine TrackOptions.otherWip). */
  readonly otherWip?: boolean;
  /**
   * The project's createdAt (Unix ms, `ProjectEntry.createdAt`, revision 1's clock): the floor of the engine's match rule 4.
   * Each revision keeps its own createdAt, and the store keeps only the last three, so the floor comes from the index entry. It is also
   * it is the floor of the jobs the revision's jobFloors do not name (an older revision names none). Absent, the
   * revision's own createdAt is the floor.
   */
  readonly projectCreatedAt?: number;
}

export interface TrackWireFact {
  id: string; at: number; kind: FactKind; jobKey?: string; nodeKey?: string; step?: string; quantity?: number; esiJobId?: number; ref?: string;
}
export interface TrackWireJob {
  jobId: number; activity: number; blueprintTypeId?: number; productTypeId?: number; runs?: number; licensedRuns?: number; status: string;
  startAt?: number; endAt?: number; completedAt?: number; successfulRuns?: number; facilityId?: number; placeId?: number;
  holder: 'character' | 'corporation'; ownerKey: string; installedByCountedCharacter: boolean;
}
export interface TrackWireBasis { claims: StockClaim[]; carried?: Record<string, number>; frozen: PlanFrozen }
/**
 * TrackRevision. Since engine 2.3.0 (both sent from the stored revision): `jobFloors` maps
 * a job key (`<typeId>:<activity>:<ordinal>`) to its own matching floor in Unix ms, the creation time of the revision that introduced
 * the key (at most TRACK_BOUNDS.jobs keys, each value >= 0); `takenFacts` is the replanBase.facts of the Track the revision was
 * re-planned on, the facts whose done work its stock already counts (at most TRACK_BOUNDS.facts ids of 1..factBytes bytes).
 */
export interface TrackRevision { rev: number; createdAt: number; basis?: TrackWireBasis; jobFloors?: Record<string, number>; takenFacts?: string[] }
export interface TrackInput {
  input: Record<string, unknown> & { skills: Skills };
  snapshots: Snapshots;
  revision: TrackRevision;
  /**
   * Since engine 2.3.0: an owner key's stock read time (Unix ms, 0 is no read), used for that owner's job rows instead
   * of stockAsOf; at most TRACK_BOUNDS.owners keys of 1..factBytes bytes. Only the owners of the job rows that go out are sent.
   */
  stockAsOfByOwner?: Record<string, number>;
  facts?: TrackWireFact[];
  jobs?: TrackWireJob[];
  now: number;
  stockAsOf: number;
  jobsAsOf: number;
  places?: Record<number, { systemId: number; structureTypeId: number }>;
  linkedElsewhere?: number[];
  reservedElsewhere?: Record<number, Record<number, number>>;
  options: { otherWip?: boolean };
}

/** A stored record that cannot be read: written twice, too long or without a time. */
const DAMAGED = 'A record of what is done in this project is damaged, so Track cannot read it. Start a new project for the work that is left.';
const enc = new TextEncoder();

/**
 * The facts the engine reads: every kind but `blocked_choice`, which is the plugin's own log of a Build-view answer and
 * which the engine would refuse as an unknown kind. The order is the stored one; the engine sorts by time, then id.
 */
export function engineFacts(facts: readonly Fact[]): Fact[] {
  return facts.filter((f) => f.kind !== 'blocked_choice');
}

function wireFacts(all: readonly Fact[]): TrackWireFact[] {
  const facts = engineFacts(all);
  if (facts.length > TRACK_BOUNDS.facts) throw new TrackRefusal('too_many_facts', `This project has more than ${TRACK_BOUNDS.facts.toLocaleString('en-US')} records of what is done, too many for Track. Start a new project for the work that is left.`);
  const seen = new Set<string>();
  return facts.map((f) => {
    if (seen.has(f.id)) throw new TrackRefusal('fact_id_repeated', DAMAGED);
    seen.add(f.id);
    for (const s of [f.id, f.jobKey, f.nodeKey, f.step, f.ref]) {
      if (s !== undefined && enc.encode(s).length > TRACK_BOUNDS.factBytes) {
        throw new TrackRefusal('fact_too_long', DAMAGED);
      }
    }
    const w = toWire(f);
    if (!Number.isFinite(w.at)) throw new TrackRefusal('fact_time', DAMAGED);
    return w;
  });
}

const OPTIONAL_JOB_FIELDS = [
  'blueprintTypeId', 'productTypeId', 'runs', 'licensedRuns', 'startAt', 'endAt', 'completedAt', 'successfulRuns', 'facilityId', 'placeId',
] as const;

/**
 * The ESI activities the engine reads (ActivityFromESI; 11, a reaction as some ESI rows give it, since engine 2.3.0); a row of
 * another activity goes out, since the engine warns about it.
 */
const KNOWN_ACTIVITIES = new Set([1, 3, 4, 5, 7, 8, 9, 11]);

/**
 * The place ids a row's facility must be at to be a candidate of some job (rule 3), or null when any facility can be: a profile with no
 * place (the engine then asks, facility_unknown) or no profile, as the engine reads an absent `manufacturing` or `reactions`.
 */
function projectPlaces(input: Record<string, unknown>): Set<number> | null {
  const rec = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : undefined);
  const profiles = [input.manufacturing, input.reactions, ...Object.values(rec(input.facilities) ?? {})];
  const out = new Set<number>();
  for (const p of profiles) {
    const placeId = rec(p)?.placeId;
    if (typeof placeId !== 'number' || placeId === 0) return null;
    out.add(placeId);
  }
  return out;
}

/**
 * Whether the engine can read the row (track_match.go, track_state.go, track_inside.go): a row a fact names gives a linked job's state;
 * a running row can be an unmatched job inside the plan; any other row counts only as a match candidate, so one that started before the
 * revision (rule 4), lacks a field (rule 8), was cancelled or reverted (rule 5), is a corporation row no counted character installed
 * (rule 7) or is at a facility no profile of the project can be at (rule 3) is left out. Rule 7 goes before the activity check: a row of
 * an activity the engine does not read stays for the engine's warning unless rule 7 drops it. The filter runs before the jobs bound, so a long job history never refuses Track.
 */
function counts(r: JobRow, floor: number, named: ReadonlySet<number>, places: ReadonlySet<number> | null): boolean {
  if (named.has(r.jobId)) return true;
  if (r.holder === 'corp' && !r.installedByCountedCharacter) return false;
  if (!KNOWN_ACTIVITIES.has(r.activity)) return true;
  if (r.status === 'active' || r.status === 'paused') return true;
  if (r.status === 'cancelled' || r.status === 'reverted') return false;
  if (r.runs === null || r.startAt === null || r.facilityId === null || r.startAt < floor) return false;
  return places === null || places.has(r.facilityId);
}

/**
 * The Assets rows on the wire, without the rows the engine cannot read (counts); a job id the answer holds twice (a character and a
 * corporation row) goes out once, the first row that counts, so a left-out row never drops the other row of its id.
 */
function wireJobs(rows: readonly JobRow[], floor: number, named: ReadonlySet<number>, places: ReadonlySet<number> | null): TrackWireJob[] {
  const seen = new Set<number>();
  const out: TrackWireJob[] = [];
  for (const r of rows) {
    if (!counts(r, floor, named, places)) continue;
    if (seen.has(r.jobId)) continue;
    seen.add(r.jobId);
    const w: TrackWireJob = {
      jobId: r.jobId, activity: r.activity, status: r.status, holder: r.holder === 'corp' ? 'corporation' : 'character',
      ownerKey: r.ownerKey, installedByCountedCharacter: r.installedByCountedCharacter,
    };
    for (const k of OPTIONAL_JOB_FIELDS) {
      const v = r[k];
      if (v !== null && v !== undefined) w[k] = v;
    }
    out.push(w);
  }
  if (out.length > TRACK_BOUNDS.jobs) throw new TrackRefusal('too_many_jobs', `More than ${TRACK_BOUNDS.jobs.toLocaleString('en-US')} industry jobs could belong to this project, too many for Track. Start a new project for the work that is left.`);
  return out;
}

function wirePlaces(profiles: readonly FacilityProfile[]): Record<number, { systemId: number; structureTypeId: number }> {
  const out: Record<number, { systemId: number; structureTypeId: number }> = {};
  for (const p of profiles) {
    const id = p.structureId ?? p.stationId;
    if (id === undefined) continue;
    const structureTypeId = p.kind === 'npc' ? 0 : p.structureTypeId;
    if (structureTypeId === undefined) continue;
    out[id] = { systemId: p.systemId, structureTypeId };
  }
  const n = Object.keys(out).length;
  if (n > TRACK_BOUNDS.places) throw new TrackRefusal('too_many_places', `You have more than ${TRACK_BOUNDS.places.toLocaleString('en-US')} facility profiles, too many for Track. Delete the ones you do not use in Facilities.`);
  return out;
}

/**
 * The jobFloors of the next revision: each job key of its plan (`planJobs`) keeps the floor it had in the head,
 * the head's stored jobFloors entry or, for an older head without them, `headFloor` (the floor its Track used: the project's createdAt)
 * when the head's own plan (`headJobs`) has the key; a key the head did not have is new, and its floor is `now`, the next
 * revision's createdAt. An id that is no job key (validate.ts jobKey) is left out, so the store takes every floor written. Undefined when
 * the plan has more keys than Track takes (TRACK_BOUNDS.jobs): its jobs then keep `headFloor`.
 */
export function nextJobFloors(
  head: Pick<Revision, 'jobFloors'>, headJobs: unknown, planJobs: unknown, headFloor: number, now: number,
): Record<string, number> | undefined {
  const ids = (jobs: unknown): string[] => (Array.isArray(jobs) ? jobs : [])
    .map((j) => (typeof j === 'object' && j !== null ? (j as { id?: unknown }).id : undefined))
    .filter((k): k is string => typeof k === 'string' && jobKey(k));
  const had = new Set(ids(headJobs));
  const out: Record<string, number> = {};
  for (const k of ids(planJobs)) {
    const kept = head.jobFloors?.[k];
    out[k] = kept ?? (had.has(k) ? headFloor : now);
  }
  return Object.keys(out).length > TRACK_BOUNDS.jobs ? undefined : out;
}

/** The match floor of a project (TrackCtx.projectCreatedAt): its index entry's createdAt in Unix ms, none when it does not parse. */
export function projectFloor(entry: Pick<ProjectEntry, 'createdAt'>): { projectCreatedAt?: number } {
  const ms = Date.parse(entry.createdAt);
  return Number.isFinite(ms) ? { projectCreatedAt: ms } : {};
}

/**
 * The stock read time of each owner whose job rows go out: the engine reads it for that owner's rows only, so other owners' keys
 * are not sent. A null time (Assets read no snapshot for the owner) goes out as 0, the engine's "no read". Undefined when none applies.
 */
function wireOwners(jobs: readonly TrackWireJob[], times: TrackLive['stockAsOfByOwner']): Record<string, number> | undefined {
  if (times === undefined) return undefined;
  const out: Record<string, number> = {};
  let n = 0;
  for (const j of jobs) {
    if (Object.hasOwn(out, j.ownerKey) || !Object.hasOwn(times, j.ownerKey)) continue;
    if (enc.encode(j.ownerKey).length > TRACK_BOUNDS.factBytes) {
      throw new TrackRefusal('owner_too_long', 'Track could not read who owns a job. Refresh Assets and try again.');
    }
    if (++n > TRACK_BOUNDS.owners) throw new TrackRefusal('too_many_owners', `The jobs of this project belong to more than ${TRACK_BOUNDS.owners.toLocaleString('en-US')} characters and corporations, too many for Track. In Assets, share the jobs of fewer of them.`);
    out[j.ownerKey] = times[j.ownerKey] ?? 0;
  }
  return n === 0 ? undefined : out;
}

const namedJobs = (facts: readonly Fact[]): Set<number> => new Set(facts.flatMap((f) => (f.esiJobId === undefined ? [] : [f.esiJobId])));

/**
 * Each pilot's busy entries of the project's own running jobs: the job rows a fact of the project names (`esiJobId`), per character in
 * `live.slots`. The slot limits keep these and trim other work first (withSlotLimits); a job no fact names yet counts as other work.
 * Both are approximations that lean conservative: a job no fact names yet counts as other work, and an `esiJobId` link that a later
 * correction retracted still counts as own (the link is read from the facts as they stand, not from the correction history).
 */
export function ownBusy(live: Pick<TrackLive, 'jobs' | 'slots' | 'now'>, facts: readonly Fact[]): Map<number, BusyLists> {
  const named = namedJobs(facts);
  const rows = (live.jobs ?? []).filter((r) => named.has(r.jobId));
  return new Map([...(live.slots?.keys() ?? [])].map((c) => [c, busyUntil(rows, c, live.now)] as const));
}

/**
 * The live sources as a revision reads them. A revision without `assume.spread` names no pilots; its jobs were timed by the six named skills
 * alone until Industry 0.7.8, so the pool's time skills stay out of its plans and its times do not move by themselves. Whoever joins a revision with the
 * live read goes through here first.
 */
export function liveFor<L extends Pick<Live, 'skills'>>(rev: Pick<Revision, 'assume'>, live: L): L {
  if (rev.assume?.spread !== undefined || live.skills.levels === undefined) return live;
  const { levels: _time, ...skills } = live.skills;
  return { ...live, skills };
}

export function buildTrackInput(rev: Revision, facts: readonly Fact[], live: TrackLive, ctx: TrackCtx = {}): TrackInput {
  const { frozen: _frozen, ...stored } = structuredClone(rev.input);
  // The plugin's price basis (an object, prices/basis.ts) is read by the plugin only: the engine's own `priceBasis` is a string, so sending
  // the object makes the engine refuse the whole Track call. Plan drops it the same way (run.ts buildPlanCall).
  const { priceBasis: _basis, ...sent } = stored;
  // Science jobs run at the project's manufacturing facility, as in every Plan call (plan/input.ts withScienceSites); sent only, never stored.
  const input = { ...withScienceSites(sent as PlanInput), skills: { ...live.skills } };

  // A market basis prices from the chosen market's cells (Live.market), the shortfall through the hub (engine rest). A priced type whose
  // market cell is not read (absent, still reading, failed, expired) would get hub numbers under a market label: refused by name instead.
  // A read with no prices (Track's runner) prices nothing, so there is nothing to mislabel.
  const gaps = marketGaps(live, basisOf(stored));
  if (gaps.length > 0) throw new TrackRefusal('market_unavailable', marketGapText(gaps.length, 'nothing was priced', basisOf(stored).hub));
  const snapshots = buildSnapshots(withBasis(withSlotLimits({ ...live, blueprints: heldBlueprints(rev, facts, live).here }, rev.assume?.slotLimits, ownBusy(live, facts)), stored));
  // Each character's own skills go only when a node can have a character (run.ts namesCharacter); the engine warns otherwise.
  if (!namesCharacter(stored)) delete snapshots.skills;
  if (snapshots.stock !== undefined && ctx.reserved !== undefined) snapshots.stock = freeStock(snapshots.stock, ctx.reserved);

  const floor = ctx.projectCreatedAt ?? rev.createdAt;
  const revision: TrackInput['revision'] = { rev: rev.rev, createdAt: floor };
  if (rev.basis !== null) {
    const b = rev.basis;
    if (b.claims.length > TRACK_BOUNDS.claims) throw new TrackRefusal('too_many_claims', `This plan takes stock in more than ${TRACK_BOUNDS.claims.toLocaleString('en-US')} lines, too many for Track. Split it into several projects.`);
    const nCarried = Object.keys(b.carried).length;
    if (nCarried > TRACK_BOUNDS.carried) throw new TrackRefusal('too_many_carried', `This plan keeps more than ${TRACK_BOUNDS.carried.toLocaleString('en-US')} running jobs of the plan before it, too many for Track. Start a new project for the work that is left.`);
    const basis: TrackWireBasis = { claims: structuredClone(b.claims), frozen: structuredClone(b.frozen) };
    if (nCarried > 0) basis.carried = { ...b.carried };
    revision.basis = basis;
  }
  if (rev.takenFacts !== undefined) revision.takenFacts = [...rev.takenFacts];
  if (rev.jobFloors !== undefined) revision.jobFloors = { ...rev.jobFloors };

  const out: TrackInput = {
    input, snapshots, revision, now: live.now, stockAsOf: live.stockAsOf ?? 0, jobsAsOf: live.jobsAsOf ?? 0,
    options: ctx.otherWip === true ? { otherWip: true } : {},
  };

  const wf = wireFacts(facts);
  if (wf.length > 0) out.facts = wf;
  const named = namedJobs(facts);
  const wj = wireJobs(live.jobs ?? [], floor, named, projectPlaces(stored));
  if (wj.length > 0) out.jobs = wj;
  const byOwner = wireOwners(wj, live.stockAsOfByOwner);
  if (byOwner !== undefined) out.stockAsOfByOwner = byOwner;

  const places = wirePlaces(ctx.profiles ?? []);
  if (Object.keys(places).length > 0) out.places = places;

  const linked = [...new Set(ctx.linkedElsewhere ?? [])].sort((a, b) => a - b);
  if (linked.length > TRACK_BOUNDS.linkedElsewhere) {
    throw new TrackRefusal('too_many_linked', `Your other projects use more than ${TRACK_BOUNDS.linkedElsewhere.toLocaleString('en-US')} jobs, too many for Track. Delete projects you no longer need.`);
  }
  if (linked.length > 0) out.linkedElsewhere = linked;

  if (ctx.reserved !== undefined) {
    const lines = reservedLines(ctx.reserved);
    if (lines > TRACK_BOUNDS.reservedLines) throw new TrackRefusal('too_many_reserved', `Your other projects hold stock in more than ${TRACK_BOUNDS.reservedLines.toLocaleString('en-US')} lines, too many for Track. Delete projects you no longer need.`);
    const wire = reservedWire(ctx.reserved);
    if (wire !== undefined) {
      for (const types of Object.values(wire)) {
        for (const q of Object.values(types)) {
          if (!Number.isSafeInteger(q) || q < 0 || q > TRACK_BOUNDS.reservedMax) {
            throw new TrackRefusal('reserved_out_of_range', 'Your other projects hold more units of one item than Industry can count. Delete projects you no longer need.');
          }
        }
      }
      out.reservedElsewhere = wire;
    }
  }
  return out;
}
