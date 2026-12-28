// Job slots per character from a pinned slot table.
//
// Neither the engine's Catalog nor its Recipe names the slot skills, so the plugin pins them: one slot per pool, plus one per level of
// two skills per pool. test/slots.test.ts checks every skill id, its name and its per-level slot attribute (value 1) against the local
// SDE inside the plugin-industry gate step. Jobs that hold a slot (active, paused, ready) are subtracted per pool, never below 0.
// The result is the engine's SlotCount (eve-cyno-data industry/plan_schedule.go).
//
// Engine 2.2.0 takes each character's slot totals (slotTotals) and, apart, when each slot held by a running job frees
// (busyUntil, Snapshots.busyUntil); slotsOf, the free slots, stays for the wizard's Who step.
//
// A corporation job holds its installer's slot. Assets 1.1.0 names the installer (`installerId`) only when it is a counted
// character; a corporation row without it has an unknown installer and holds no pooled slot. A job read both as the character's and as
// the corporation's counts once. A jobs read without corporation rows (corpSlotsUnread) leaves pooled slots looking free.

export type Pool = 'manufacturing' | 'science' | 'reactions';
export interface SlotCount { manufacturing: number; science: number; reactions: number }
export interface SlotSkill { readonly pool: Pool; readonly skillTypeId: number; readonly name: string; readonly slotAttrId: number }

/** The slots a character has with none of the slot skills. */
export const BASE_SLOTS = 1;

/**
 * The slot skills (SDE build 3682781_20261110): attribute 450 is manufacturingSlotBonus, 471 laboratorySlotsBonus, 2661
 * reactionSlotBonus, each 1 per level.
 */
export const SLOT_TABLE: readonly SlotSkill[] = [
  { pool: 'manufacturing', skillTypeId: 3387, name: 'Mass Production', slotAttrId: 450 },
  { pool: 'manufacturing', skillTypeId: 24625, name: 'Advanced Mass Production', slotAttrId: 450 },
  { pool: 'science', skillTypeId: 3406, name: 'Laboratory Operation', slotAttrId: 471 },
  { pool: 'science', skillTypeId: 24624, name: 'Advanced Laboratory Operation', slotAttrId: 471 },
  { pool: 'reactions', skillTypeId: 45748, name: 'Mass Reactions', slotAttrId: 2661 },
  { pool: 'reactions', skillTypeId: 45749, name: 'Advanced Mass Reactions', slotAttrId: 2661 },
];

/** Job states that hold a slot (Assets' ACTIVE_JOB_STATUSES). */
export const SLOT_HOLDING_STATUSES: readonly string[] = ['active', 'paused', 'ready'];

/** The pool of an ESI job activity id: 1 manufacturing; 3, 4, 5, 7, 8 science; 9 (the old id) and 11 reactions; else null. */
export function poolOfActivity(activity: number): Pool | null {
  switch (activity) {
    case 1: return 'manufacturing';
    case 3: case 4: case 5: case 7: case 8: return 'science';
    case 9: case 11: return 'reactions';
    default: return null;
  }
}

/** One character's slots: BASE_SLOTS plus the slot skill levels (0..5; others count 0), with no job subtracted. */
export function slotTotals(levels: ReadonlyMap<number, number>): SlotCount {
  const out: SlotCount = { manufacturing: BASE_SLOTS, science: BASE_SLOTS, reactions: BASE_SLOTS };
  for (const row of SLOT_TABLE) {
    const lvl = levels.get(row.skillTypeId) ?? 0;
    if (Number.isInteger(lvl) && lvl >= 0 && lvl <= 5) out[row.pool] += lvl;
  }
  return out;
}

/** One character's free slots: slotTotals minus its slot-holding jobs. */
export function slotsOf(levels: ReadonlyMap<number, number>, jobs: readonly { readonly activity: number; readonly status?: string }[]): SlotCount {
  const out = slotTotals(levels);
  for (const j of jobs) {
    if (j.status !== undefined && !SLOT_HOLDING_STATUSES.includes(j.status)) continue;
    const pool = poolOfActivity(j.activity);
    if (pool !== null) out[pool] = Math.max(0, out[pool] - 1);
  }
  return out;
}

/** The engine's SlotBusy: per pool, the seconds from the plan's start at which each busy slot frees. An empty pool is left out. */
export interface BusyLists { manufacturing?: number[]; science?: number[]; reactions?: number[] }

/** The job fields busyUntil reads (Assets' JobRow). */
export interface BusyJob {
  readonly jobId: number; readonly activity: number; readonly status: string; readonly holder: string; readonly ownerKey: string;
  readonly startAt: number | null; readonly endAt: number | null;
  /** Assets 1.1.0, corporation rows only: the counted character that installed the job. */
  readonly installerId?: number;
}

/**
 * The rows whose job holds one character's slot: its own rows, and the corporation rows it installed (`installerId`), each job id once
 * (the first row). The status is not checked; slotsOf and busyUntil keep the slot-holding ones.
 */
export function slotJobsOf<J extends BusyJob>(rows: readonly J[], characterId: number): J[] {
  const owner = String(characterId);
  const seen = new Set<number>();
  const out: J[] = [];
  for (const j of rows) {
    const mine = j.holder === 'char' ? j.ownerKey === owner : j.holder === 'corp' && j.installerId === characterId;
    if (!mine || seen.has(j.jobId)) continue;
    seen.add(j.jobId);
    out.push(j);
  }
  return out;
}

/** Whether a jobs read's corporation marker leaves corporation jobs unread, so pooled slots they hold look free: all but 'shared'. */
export const corpSlotsUnread = (marker: 'shared' | 'sharing-off' | 'none' | undefined): boolean => marker !== 'shared';

/**
 * When the slots held by one character's own jobs free, in whole seconds after nowMs (the plan's start), ascending per pool: an active
 * job at its end (rounded up, 0 once past), a ready job at once (it holds the slot until delivered, which the user can do now), a
 * paused job its whole duration after now (it resumes only when the user resumes it). A job with no start or end time (Assets has not
 * read them) frees at once. The character's jobs are slotJobsOf's: its own and the corporation jobs it installed. Other characters' jobs,
 * corporation jobs of another or an unknown installer, jobs that hold no slot and unknown activities are left out.
 */
export function busyUntil(rows: readonly BusyJob[], characterId: number, nowMs: number): BusyLists {
  const out: BusyLists = {};
  for (const j of slotJobsOf(rows, characterId)) {
    if (!SLOT_HOLDING_STATUSES.includes(j.status)) continue;
    const pool = poolOfActivity(j.activity);
    if (pool === null) continue;
    let ms = 0;
    if (j.status === 'active' && j.endAt !== null) ms = j.endAt - nowMs;
    else if (j.status === 'paused' && j.endAt !== null && j.startAt !== null) ms = j.endAt - j.startAt;
    (out[pool] ??= []).push(Math.ceil(Math.max(0, ms) / 1000));
  }
  for (const l of Object.values(out) as number[][]) l.sort((a, b) => a - b);
  return out;
}
