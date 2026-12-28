// Pilot assignment by load: after pass 1, whole nodes are spread over the ticked pilots so the work is level.
// Pure: it reads pass 1's answer and the input that was sent, and returns the `assignmentUnit` for pass 2.
import { jobRows } from './longest.js';
import { MEMBER_BYTES_MAX } from '../store/validate.js';

/**
 * One pilot of the pool: the character, the name `assignmentUnit` carries as `member`, whether manufacturing is open to the pilot (the slot
 * limit is not 0), and whether reactions is (Reactions trained at level 1 or more, and the slot limit is not 0), and whether science is (Science trained at level 1 or more, and the slot limit is not 0).
 * `cannot`: the item types the engine says the pilot lacks skills for (spread-pass.ts ablePilots); left out when nobody asked.
 */
export interface LoadPilot { characterId: number; member: string; manufacturing: boolean; reactions: boolean; science: boolean; cannot?: ReadonlySet<number> }
export type AssignmentUnit = Record<string, { member: string; characterId: number }>;

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const MANUFACTURING = 1, REACTION = 11;
/** Research TE, research ME, copying, invention: the science activities. */
const SCIENCE = new Set([3, 4, 5, 8]);

/** The member the Assist path writes: the character's name, else `Character {id}`. */
export const memberOf = (id: number, name: string | undefined): string => (name !== undefined && name.trim() !== '' ? name : `Character ${id}`);

/** `s` cut to at most MEMBER_BYTES_MAX UTF-8 bytes, on a whole character. */
function bounded(s: string): string {
  const enc = new TextEncoder();
  let out = '';
  let n = 0;
  for (const ch of s) {
    const b = enc.encode(ch).length;
    if (n + b > MEMBER_BYTES_MAX) break;
    out += ch; n += b;
  }
  return out;
}

/** The `member` text of an `assignmentUnit` entry: the name within the engine's byte bound, else `Character {id}`. */
export const boundedMember = (name: string, id: number): string => bounded(name) || bounded(`Character ${id}`);

/**
 * `assignmentUnit` for pass 2. Load per node is the sum of its jobs' seconds in pass 1. Pins in `sent.assistPins` come first and follow the engine
 * (plan_assign.go): every pin counts whether or not its pilot is in the pool, and the first pin on a target wins. A pin on a node key or on the
 * node's stage pins the whole node: it gets no entry, and its seconds join the pinned pilot's load only when that pilot is in the pool. A job-id
 * pin takes that job's seconds out of the node's free load, to the pinned pilot's load only when that pilot is in the pool. Then the unpinned
 * nodes, biggest load first (ties by node key), each whole to the pilot with the least seconds who can run it (ties by character id, whatever
 * the pool order: the wizard pools in roster order, the Track by id, and both must give one answer). A manufacturing node needs
 * `manufacturing`, a reaction node needs `reactions`, a science node (activity 3, 4, 5 or 8) needs `science`; a node no pilot can run gets no
 * entry. A pilot whose `cannot` has the node's item gets it only when every pilot open to that activity lacks the skills. One pilot
 * gets every node open to them, so the engine plans on that pilot's slots and skills; without a pilot on a job it counts neither. An empty pool gives `{}`.
 */
export function assignByLoad(pass1: unknown, sent: { assistPins?: unknown }, pool: readonly LoadPilot[]): AssignmentUnit {
  if (pool.length === 0) return {};
  const byId = [...pool].sort((a, b) => a.characterId - b.characterId);
  const load = new Map<number, number>(pool.map((p) => [p.characterId, 0]));
  const seconds = new Map(jobRows(pass1).map((j) => [j.id, j.seconds] as const));
  const pins = new Map<string, number>();
  for (const p of list(sent.assistPins)) {
    if (isRec(p) && typeof p.target === 'string' && typeof p.characterId === 'number' && !pins.has(p.target)) pins.set(p.target, p.characterId);
  }
  /** Seconds to a pilot's load; a pinned pilot outside the pool carries no load of the pool. */
  const add = (id: number, s: number): void => { if (load.has(id)) load.set(id, load.get(id)! + s); };

  const free: Array<{ key: string; typeId: number; activity: number; load: number }> = [];
  for (const n of list(isRec(pass1) ? pass1.nodes : undefined)) {
    if (!isRec(n) || typeof n.key !== 'string') continue;
    const activity = Number(n.activity);
    if (activity !== MANUFACTURING && activity !== REACTION && !SCIENCE.has(activity)) continue;
    const jobs = list(n.jobIds).filter((id): id is string => typeof id === 'string' && seconds.has(id));
    if (jobs.length === 0) continue;
    const whole = pins.get(n.key) ?? (typeof n.stage === 'string' ? pins.get(n.stage) : undefined);
    if (whole !== undefined) { for (const id of jobs) add(whole, seconds.get(id)!); continue; }
    let rest = 0;
    for (const id of jobs) {
      const own = pins.get(id);
      if (own !== undefined) add(own, seconds.get(id)!); else rest += seconds.get(id)!;
    }
    if (rest > 0) free.push({ key: n.key, typeId: Number(n.key.split(':')[0]), activity, load: rest });
  }

  free.sort((a, b) => b.load - a.load || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const out: AssignmentUnit = {};
  for (const n of free) {
    const open = byId.filter((p) => (n.activity === REACTION ? p.reactions : SCIENCE.has(n.activity) ? p.science : p.manufacturing));
    const able = open.filter((p) => p.cannot?.has(n.typeId) !== true);
    let pick: LoadPilot | undefined;
    for (const p of able.length > 0 ? able : open) {
      if (pick === undefined || (load.get(p.characterId) ?? 0) < (load.get(pick.characterId) ?? 0)) pick = p;
    }
    if (pick === undefined) continue;
    add(pick.characterId, n.load);
    out[n.key] = { member: boundedMember(pick.member, pick.characterId), characterId: pick.characterId };
  }
  return out;
}
