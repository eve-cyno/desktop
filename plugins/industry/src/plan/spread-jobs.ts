// The last pass over a plan: every free job goes to the earliest free slot among the pilots its item runs on.
//
// assignByLoad gives a whole node (all jobs of one item) to one pilot, so a 92-job item could land on a one-slot pilot and run back to back.
// spreadJobs replays the engine's list scheduling (plan_slots.go) over pass results: a job waits for the producer jobs it needs, the job with
// the longest remaining chain goes first, and it takes the slot that is free first. The answer is sent back as job-id `assistPins`.
// Pure: plan result, sent input and pilots in; pins out.
//
// Limit: the engine gives a job the time of its assignment unit's pilot, not of the job-id pin, so `lead` names the slowest pilot that runs
// the item by the named skills. Pilots who differ in another skill that shortens the item are not told apart, so its dates can then be a
// little early. One job on a slow pilot therefore slows the whole item, so each item runs on
// the pilots that end it first at the pace of the slowest of them; a pilot who would end it later gets none of its jobs.
import { jobRows, nodeOfJob, MAX_PLAN_JOBS } from './longest.js';
import { poolOfActivity } from './slots.js';
import type { BusyLists, Pool, SlotCount } from './slots.js';
import type { Skills } from './skills.js';
import { boundedMember } from './assign-load.js';
import type { AssignmentUnit, LoadPilot } from './assign-load.js';
import type { AssistPin } from './assist.js';
import { ASSIST_PINS_MAX } from '../store/validate.js';

/** A pilot as the last pass needs it: its slots (after the user's limits), when busy slots free (seconds from now) and the items it lacks skills for. */
export interface SpreadPilot extends LoadPilot {
  slots: SlotCount;
  busy?: BusyLists;
  skills: Skills;
}
export interface Spread { pins: AssistPin[]; lead: AssignmentUnit; overLimit: boolean }

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const NONE = (overLimit: boolean): Spread => ({ pins: [], lead: {}, overLimit });

interface Work {
  id: string; node: string; typeId: number; activity: number; seconds: number; ord: number;
  /** The pace `seconds` were planned at. */
  at: number;
  after: Work[]; before: Work[];
  /** Seconds of the longest chain from this job to the end of the plan. */
  tail: number;
  waits: number; ready: number;
}

/** The time of one job under these skills, relative to untrained (the named skills of the engine's time formula). */
export function pace(s: Skills, activity: number): number {
  const cut = (level: number, per: number): number => 1 - per * level;
  if (activity === 1) return cut(s.industry, 0.04) * cut(s.advancedIndustry, 0.03);
  if (activity === 11 || activity === 9) return cut(s.reactions, 0.04);
  const own = activity === 3 ? cut(s.research, 0.05) : activity === 4 ? cut(s.metallurgy, 0.05) : activity === 5 ? cut(s.science, 0.05) : 1;
  return own * cut(s.advancedIndustry, 0.03);
}

/** The jobs of the result with their producer and consumer links: a need is the first `through + 1` jobs of the producer node. */
function graph(result: unknown): Work[] {
  const jobs: Work[] = [];
  const needs: unknown[] = [];
  const raw = new Map(list(isRec(result) ? result.jobs : undefined).filter(isRec).map((j) => [j.id, j] as const));
  for (const r of jobRows(result)) {
    const node = nodeOfJob(r.id);
    jobs.push({ id: r.id, node, typeId: r.typeId, activity: r.activity, seconds: r.seconds, ord: Number(r.id.split(':')[2] ?? 0), at: 1, after: [], before: [], tail: 0, waits: 0, ready: 0 });
    needs.push(raw.get(r.id)?.needs);
  }
  const byNode = new Map<string, Work[]>();
  for (const j of jobs) { const g = byNode.get(j.node); if (g === undefined) byNode.set(j.node, [j]); else g.push(j); }
  for (const g of byNode.values()) g.sort((a, b) => a.ord - b.ord);
  jobs.forEach((j, i) => {
    for (const n of list(needs[i])) {
      if (!isRec(n) || typeof n.node !== 'string' || typeof n.through !== 'number') continue;
      for (const p of (byNode.get(n.node) ?? []).slice(0, n.through + 1)) { j.before.push(p); p.after.push(j); }
    }
  });
  return jobs;
}

/** The seconds of a job at another pace; the same pace gives the engine's own number. */
const secondsAt = (j: Work, p: number): number => (p === j.at ? j.seconds : Math.ceil((j.seconds * p) / j.at));

/**
 * Sets each job's `tail`, consumers before producers, by the times the engine orders by, whoever runs the job: `known` (the engine's own, by job
 * id), else the job's time at the pace of `skills`.
 */
function tails(jobs: readonly Work[], skills: Skills, known: ReadonlyMap<string, number> | undefined): void {
  const left = new Map(jobs.map((j) => [j, j.after.length] as const));
  const queue = jobs.filter((j) => j.after.length === 0);
  for (let i = 0; i < queue.length; i++) {
    const j = queue[i]!;
    let longest = 0;
    for (const c of j.after) longest = Math.max(longest, c.tail);
    j.tail = (known?.get(j.id) ?? secondsAt(j, pace(skills, j.activity))) + longest;
    for (const p of j.before) {
      const n = left.get(p)! - 1;
      left.set(p, n);
      if (n === 0) queue.push(p);
    }
  }
}

type SlotTable = Map<number, Record<Pool, number[]>>;
interface Placed { pins: AssistPin[]; lead: AssignmentUnit; end: number }
/** The pilots an item runs on, and the pace of the slowest. */
interface Team { pilots: SpreadPilot[]; pace: number }

/** The slot of this pool that is free first, or -1 with no slot. */
const first = (slots: readonly number[]): number => slots.reduce((best, s, i) => (best < 0 || s < slots[best]! ? i : best), -1);

/**
 * When `n` jobs of an item would end on `team` from `ready` on, all at the pace of the slowest pilot used, and that pace. The jobs of an
 * item can get ready one after another; they count as ready together here.
 */
function batch(team: readonly SpreadPilot[], pool: Pool, job: Work, n: number, ready: number, free: SlotTable): { end: number; pace: number } {
  const slots = team.flatMap((p) => { const at = pace(p.skills, job.activity); return free.get(p.characterId)![pool].map((s) => ({ s: Math.max(s, ready), at })); });
  const slowest = Math.max(...team.map((p) => pace(p.skills, job.activity)));
  const seconds = secondsAt(job, slowest);
  let used = 0;
  let end = 0;
  for (let k = 0; k < n; k++) {
    let best = slots[0]!;
    for (const x of slots) if (x.s < best.s || (x.s === best.s && x.at < best.at)) best = x;
    best.s += seconds;
    used = Math.max(used, best.at);
    end = Math.max(end, best.s);
  }
  return { end, pace: used };
}

/**
 * Job-id pins that put every free job on the earliest free slot of the pilots its item runs on (on an equal start a pilot that already has a
 * job of the item, then the item's pilot of `sent.assignmentUnit`, then the lower character id), and `lead`, the `assignmentUnit` entry of
 * each item pinned here. Jobs under the user's own pins keep their pilot and hold its slots. The placement is tried with all pilots, without
 * the slowest ones and without each single pilot, and the one that ends first is the answer, so one more pilot does not end the plan later.
 * With `fastest` an item runs on its fastest pilots only. `known` holds the seconds of each job under the plan's own skills, which the engine
 * orders jobs by. A pool of fewer than two pilots gives nothing; so does a plan past the job or pin
 * bound (`overLimit`).
 */
export function spreadJobs(
  result: unknown, sent: { assistPins?: unknown; assignmentUnit?: unknown; skills?: unknown }, pilots: readonly SpreadPilot[], o: { fastest?: boolean; known?: ReadonlyMap<string, number> } = {},
): Spread {
  if (pilots.length < 2) return NONE(false);
  const jobs = graph(result);
  if (jobs.length > MAX_PLAN_JOBS) return NONE(true);
  const byId = [...pilots].sort((a, b) => a.characterId - b.characterId);
  const pilotOf = new Map(byId.map((p) => [p.characterId, p] as const));

  const user = new Map<string, { characterId: number; startAfter: number }>();
  let userPins = 0;
  for (const p of list(sent.assistPins)) {
    userPins++;
    if (isRec(p) && typeof p.target === 'string' && typeof p.characterId === 'number' && !user.has(p.target)) {
      user.set(p.target, { characterId: p.characterId, startAfter: typeof p.startAfter === 'number' ? p.startAfter : 0 });
    }
  }
  const stageOf = new Map(list(isRec(result) ? result.nodes : undefined).filter(isRec).map((n) => [n.key, n.stage] as const));
  const ownOf = (j: Work): { characterId: number; startAfter: number } | undefined => {
    const stage = stageOf.get(j.node);
    return user.get(j.id) ?? user.get(j.node) ?? (typeof stage === 'string' ? user.get(stage) : undefined);
  };
  const own = new Map(jobs.map((j) => [j, ownOf(j)] as const));
  const assigned = (isRec(sent.assignmentUnit) ? sent.assignmentUnit : {}) as AssignmentUnit;

  // The engine's own times: a node counts at the pace of the pilot it was planned for, or at the plan's skills when it names none.
  const best = (k: 'industry' | 'advancedIndustry' | 'reactions' | 'science' | 'research' | 'metallurgy'): number => Math.max(...byId.map((p) => p.skills[k]));
  const reference: Skills = {
    industry: best('industry'), advancedIndustry: best('advancedIndustry'), reactions: best('reactions'), science: best('science'),
    research: best('research'), metallurgy: best('metallurgy'), ...(isRec(sent.skills) ? sent.skills : {}),
  };
  const freeJobs = new Map<string, number>();
  for (const j of jobs) {
    const stage = stageOf.get(j.node);
    const who = user.get(j.node)?.characterId ?? (typeof stage === 'string' ? user.get(stage)?.characterId : undefined) ?? assigned[j.node]?.characterId;
    j.at = pace((who === undefined ? undefined : pilotOf.get(who))?.skills ?? reference, j.activity);
    if (own.get(j) === undefined && poolOfActivity(j.activity) !== null) freeJobs.set(j.node, (freeJobs.get(j.node) ?? 0) + 1);
  }
  if (userPins + [...freeJobs.values()].reduce((a, n) => a + n, 0) > ASSIST_PINS_MAX) return NONE(true);
  tails(jobs, reference, o.known);

  const place = (use: ReadonlySet<number>): Placed => {
    /** Per pilot and pool: when each slot is next free. */
    const free: SlotTable = new Map();
    for (const p of byId) {
      const of = (pool: Pool): number[] => {
        const out = new Array<number>(Math.max(0, p.slots[pool])).fill(0);
        // With more running jobs than slots the engine keeps the latest ones (plan_slots.go poolInit).
        const busy = [...(p.busy?.[pool] ?? [])].sort((a, b) => a - b);
        busy.slice(Math.max(0, busy.length - out.length)).forEach((s, i) => { out[i] = s; });
        return out;
      };
      free.set(p.characterId, { manufacturing: of('manufacturing'), science: of('science'), reactions: of('reactions') });
    }
    const teams = new Map<string, Team | undefined>();
    const teamOf = (j: Work, pool: Pool): Team | undefined => {
      if (teams.has(j.node)) return teams.get(j.node);
      const open = byId.filter((p) => p[pool] && first(free.get(p.characterId)![pool]) >= 0);
      // Missing skills leave a pilot out; when every pilot misses them the check tells nothing about who is better.
      const able = open.filter((p) => p.cannot?.has(j.typeId) !== true);
      const can = able.length > 0 ? able : open;
      const picked = can.filter((p) => use.has(p.characterId));
      const from = picked.length > 0 ? picked : can;
      const paces = [...new Set(from.map((p) => pace(p.skills, j.activity)))].sort((a, b) => a - b);
      let team: Team | undefined;
      let ends = Infinity;
      for (const limit of o.fastest === true ? paces.slice(0, 1) : paces) {
        const with_ = from.filter((p) => pace(p.skills, j.activity) <= limit);
        if (paces.length === 1) { team = { pilots: with_, pace: limit }; break; }
        const b = batch(with_, pool, j, freeJobs.get(j.node) ?? 1, j.ready, free);
        if (b.end < ends) { ends = b.end; team = { pilots: with_.filter((p) => pace(p.skills, j.activity) <= b.pace), pace: b.pace }; }
      }
      teams.set(j.node, team);
      return team;
    };

    for (const j of jobs) { j.waits = j.before.length; j.ready = 0; }
    const ready = jobs.filter((j) => j.waits === 0);
    const pins: AssistPin[] = [];
    const ran = new Map<string, Map<number, number>>();
    let last = 0;
    while (ready.length > 0) {
      let at = 0;
      for (let i = 1; i < ready.length; i++) {
        const a = ready[i]!, b = ready[at]!;
        if (a.tail > b.tail || (a.tail === b.tail && (a.node < b.node || (a.node === b.node && a.ord < b.ord)))) at = i;
      }
      const j = ready.splice(at, 1)[0]!;
      const pool = poolOfActivity(j.activity);
      const mine = own.get(j);
      const has = ran.get(j.node);
      // A node with a free job takes the pace of the pilots chosen here, its jobs pinned by the user included.
      const team = pool !== null && freeJobs.has(j.node) ? teamOf(j, pool) : undefined;
      let start = Math.max(j.ready, mine?.startAfter ?? 0);
      let slots: number[] | undefined;
      let slot = -1;
      if (pool !== null && mine !== undefined) {
        slots = free.get(mine.characterId)?.[pool];
        slot = slots === undefined ? -1 : first(slots);
        if (slot >= 0) start = Math.max(start, slots![slot]!);
      } else if (pool !== null) {
        // The tie-break on an equal start: a pilot who already runs the item, then the one the load assignment chose.
        const rank = (p: SpreadPilot): number => (has?.has(p.characterId) === true ? 2 : assigned[j.node]?.characterId === p.characterId ? 1 : 0);
        let pick: SpreadPilot | undefined;
        let earliest = 0;
        for (const p of team?.pilots ?? []) {
          const s = free.get(p.characterId)![pool];
          const i = first(s);
          const from = Math.max(start, s[i]!);
          if (pick === undefined || from < earliest || (from === earliest && rank(p) > rank(pick))) {
            pick = p; earliest = from; slots = s; slot = i;
          }
        }
        if (pick !== undefined) {
          start = earliest;
          pins.push({ target: j.id, characterId: pick.characterId });
          const counted = has ?? new Map<number, number>();
          counted.set(pick.characterId, (counted.get(pick.characterId) ?? 0) + 1);
          ran.set(j.node, counted);
        }
      }
      const end = start + (team === undefined ? j.seconds : secondsAt(j, team.pace));
      if (slot >= 0) slots![slot] = end;
      last = Math.max(last, end);
      for (const c of j.after) {
        c.ready = Math.max(c.ready, end);
        if (--c.waits === 0) ready.push(c);
      }
    }

    const lead: AssignmentUnit = {};
    for (const [node, who] of ran) {
      const activity = Number(node.split(':')[1]);
      let pick: SpreadPilot | undefined;
      for (const p of byId) {
        if (!who.has(p.characterId)) continue;
        if (pick === undefined) { pick = p; continue; }
        const d = pace(p.skills, activity) - pace(pick.skills, activity);
        if (d > 0 || (d === 0 && who.get(p.characterId)! > who.get(pick.characterId)!)) pick = p;
      }
      lead[node] = { member: boundedMember(pick!.member, pick!.characterId), characterId: pick!.characterId };
    }
    return { pins, lead, end: last };
  };

  let done: Placed | undefined;
  for (const use of o.fastest === true ? [new Set(pilotOf.keys())] : pools(byId, jobs)) {
    const p = place(use);
    if (done === undefined || p.end < done.end) done = p;
  }
  return { pins: done!.pins, lead: done!.lead, overLimit: false };
}

/** The pilot sets a placement is tried with: all, then the fastest ones at each overall pace, then all but one. */
function pools(pilots: readonly SpreadPilot[], jobs: readonly Work[]): ReadonlySet<number>[] {
  const work = new Map<number, number>();
  for (const j of jobs) work.set(j.activity, (work.get(j.activity) ?? 0) + j.seconds / j.at);
  const total = new Map(pilots.map((p) => [p.characterId, [...work].reduce((sum, [activity, s]) => sum + s * pace(p.skills, activity), 0)] as const));
  const ids = pilots.map((p) => p.characterId);
  const sets = [ids];
  for (const t of [...new Set(total.values())].sort((a, b) => a - b).slice(0, -1)) sets.push(ids.filter((id) => total.get(id)! <= t));
  for (const id of ids) sets.push(ids.filter((x) => x !== id));
  const seen = new Set<string>();
  return sets.filter((s) => { const k = s.join(','); return !seen.has(k) && seen.add(k); }).map((s) => new Set(s));
}
