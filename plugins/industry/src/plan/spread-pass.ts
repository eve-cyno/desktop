// The last plan pass: asks the engine who can run each item, places the jobs (spread-jobs.ts) and plans once more.
//
// A pilot cannot run an item when the engine reports assignment_skills_missing for that pair. The check costs one plan per distinct skill set
// (none when every pilot has the same), and its answer is kept in `cache`; the load assignment before it asks the same check (ablePilots), so
// the plan the spread is compared with is one the pilots can run too. It reads every skill of the pilot: one that shortens no job, like
// Capital Ship Construction, can still be required.
import { pace, spreadJobs } from './spread-jobs.js';
import type { SpreadPilot } from './spread-jobs.js';
import { boundedMember } from './assign-load.js';
import type { AssignmentUnit, LoadPilot } from './assign-load.js';
import type { AssistPin } from './assist.js';
import { jobRows } from './longest.js';
import type { BusyLists, SlotCount } from './slots.js';
import { fullSkills } from './skills.js';
import type { Skills } from './skills.js';

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const endOf = (result: unknown): number => list(isRec(result) ? result.jobs : undefined)
  .reduce<number>((m, j) => (isRec(j) && typeof j.end === 'number' && j.end > m ? j.end : m), 0);

/** The job ids (`typeId:activity:ordinal`) among the targets of `pins`; a stage or an item pin has fewer parts. */
export const jobPinTargets = (pins: unknown): string[] => [...new Set(list(pins).flatMap((p) => (isRec(p) && typeof p.target === 'string' && p.target.split(':').length === 3 ? [p.target] : [])))];

/**
 * `overLimit`: the plan is too large to pin. `later`: a pilot per job would end it later. `changed`: it would give the plan other jobs. The plan
 * then stays as the load assignment made it.
 */
export interface SpreadPass<I, R> { input: I; result: R; pins: AssistPin[]; overLimit: boolean; later: boolean; changed: boolean }

/**
 * What a plan tells the user when it did not give each job its own pilot; null when it did, or had nothing to place, or has no assignment to
 * speak of. The user's own job pins can put one item on several pilots, so with one the note speaks of the other jobs only.
 */
export function spreadNote(p: Pick<SpreadPass<Record<string, unknown>, unknown>, 'input' | 'overLimit' | 'later' | 'changed'>): string | null {
  if (!isRec(p.input.assignmentUnit) || Object.keys(p.input.assignmentUnit).length === 0) return null;
  const why = p.overLimit ? 'This plan has too many jobs to give each one a pilot'
    : p.later ? 'Giving each job its own pilot would end this plan later'
      : p.changed ? 'Giving each job its own pilot would change the jobs of this plan' : null;
  if (why === null) return null;
  return `${why}, so each item${jobPinTargets(p.input.assistPins).length > 0 ? ', apart from the jobs you pinned,' : ''} runs on one pilot`;
}

/**
 * `result` without the engine's `pin_skills_differ` of each job whose pinned pilot times it as the node's pilot does: the engine raises it for
 * every job pinned away from that pilot, whatever their skills. A pilot times a job by the named skills of its activity and by the time skills
 * the plan reads: the keys of `skills.levels` in the params `result` was asked with (the stored input holds no `skills`). Which of them shorten
 * a given item is not known here, so a difference in any of them keeps the warning. `result` itself when nothing is left out.
 */
function trueDiffers<R extends { result: unknown; params: unknown }>(result: R, input: Record<string, unknown>, skills: ReadonlyMap<number, Skills>): R {
  if (!isRec(result.result)) return result;
  const unit = (isRec(input.assignmentUnit) ? input.assignmentUnit : {}) as AssignmentUnit;
  const pinned = new Map(list(input.assistPins).filter(isRec).map((p) => [p.target, p.characterId as number] as const));
  const sent = isRec(result.params) ? result.params.skills : undefined;
  const read = isRec(sent) && isRec(sent.levels) ? Object.keys(sent.levels).map(Number) : [];
  const warnings = list(result.result.warnings);
  const kept = warnings.filter((w) => {
    if (!isRec(w) || w.code !== 'pin_skills_differ' || typeof w.jobId !== 'string' || typeof w.node !== 'string') return true;
    const a = skills.get(pinned.get(w.jobId) ?? 0);
    const b = skills.get(unit[w.node]?.characterId ?? 0);
    const activity = Number(w.node.split(':')[1]);
    return a === undefined || b === undefined || pace(a, activity) !== pace(b, activity) || read.some((id) => (a.levels?.[id] ?? 0) !== (b.levels?.[id] ?? 0));
  });
  return kept.length === warnings.length ? result : { ...result, result: { ...result.result, warnings: kept } };
}

/** One Plan call; `as` replaces the named characters' own skills in it. */
export type SpreadPlan<I, R> = (input: I, as?: ReadonlyMap<number, Skills>) => Promise<R>;

type CheckedPilot = LoadPilot & { skills: Skills };

/** Per pilot id: the item types the engine says this pilot lacks skills for. */
async function cannotOf<I extends Record<string, unknown>, R extends { result: unknown }>(
  plan: SpreadPlan<I, R>, input: I, result: unknown, pilots: readonly CheckedPilot[], cache: Map<string, ReadonlySet<number>>,
  levels: ReadonlyMap<number, ReadonlyMap<number, number>> | undefined,
): Promise<Map<number, ReadonlySet<number>>> {
  const groups = new Map<string, { all: Skills; group: CheckedPilot[] }>();
  for (const p of pilots) {
    const own = levels?.get(p.characterId);
    const all = own === undefined ? p.skills : fullSkills(own);
    const key = JSON.stringify(all);
    const g = groups.get(key);
    if (g === undefined) groups.set(key, { all, group: [p] }); else g.group.push(p);
  }
  const out = new Map<number, ReadonlySet<number>>();
  if (groups.size < 2) return out;
  const nodes = list(isRec(result) ? result.nodes : undefined)
    .flatMap((n) => (isRec(n) && typeof n.key === 'string' && list(n.jobIds).length > 0 ? [n.key] : [])).sort();
  for (const [skills, { all, group }] of groups) {
    const key = `${skills} ${nodes.join(',')}`;
    let cannot = cache.get(key);
    if (cannot === undefined) {
      const as = { member: boundedMember(group[0]!.member, group[0]!.characterId), characterId: group[0]!.characterId };
      const ask: Record<string, unknown> = { ...input, assignmentUnit: Object.fromEntries(nodes.map((n) => [n, as])) };
      delete ask.assistPins; // a pin would name the character instead
      const answer = (await plan(ask as I, new Map([[as.characterId, all]]))).result;
      cannot = new Set(list(isRec(answer) ? answer.warnings : undefined)
        .flatMap((w) => (isRec(w) && w.code === 'assignment_skills_missing' && typeof w.typeId === 'number' ? [w.typeId] : [])));
      cache.set(key, cannot);
    }
    for (const p of group) out.set(p.characterId, cannot);
  }
  return out;
}

/** `pilots` with what each cannot run (`cannot`), for assignByLoad: asked of `result`, the answer to `input`. A pilot whose skills are not read is not asked about. */
export async function ablePilots<I extends Record<string, unknown>, R extends { result: unknown }>(
  plan: SpreadPlan<I, R>, input: I, result: unknown, pilots: readonly LoadPilot[],
  skills: ReadonlyMap<number, Skills>, cache: Map<string, ReadonlySet<number>>, levels?: ReadonlyMap<number, ReadonlyMap<number, number>>,
): Promise<LoadPilot[]> {
  const read = pilots.flatMap((p) => { const sk = skills.get(p.characterId); return sk === undefined ? [] : [{ ...p, skills: sk }]; });
  const cannot = read.length < 2 ? new Map<number, ReadonlySet<number>>() : await cannotOf(plan, input, result, read, cache, levels);
  return pilots.map((p) => { const c = cannot.get(p.characterId); return c === undefined ? p : { ...p, cannot: c }; });
}

/**
 * The seconds of each job under the plan's own skills, by job id: the plan with nobody assigned. The engine orders jobs by these times. A
 * pilot's `levels` can shorten a job by an amount only the engine knows, so they cannot be worked out from the pilot's times.
 */
async function planTimes<I extends Record<string, unknown>, R extends { result: unknown }>(plan: SpreadPlan<I, R>, input: I): Promise<Map<string, number>> {
  const ask: Record<string, unknown> = { ...input };
  delete ask.assignmentUnit;
  delete ask.assistPins;
  return new Map(jobRows((await plan(ask as I)).result).map((j) => [j.id, j.seconds] as const));
}

/**
 * The pass after `before` (the answer to `input`): every free job pinned to a slot and the plan made again. When that ends later, each item is
 * tried on its fastest pilots only. `before` and `input` come back unchanged when there is nothing to pin (`overLimit`: the plan is too large)
 * or both tries end later (`later`) or have other jobs (`changed`). `skills` holds what the plan's times read, `levels` every skill of each
 * pilot, for the check of who can run an item. The warning that a job pin beats the assignment is left out of the answer unless the user pinned
 * an item or a job: the pins here are the plan's own.
 */
export async function spreadPass<I extends Record<string, unknown>, R extends { result: unknown; params: unknown }>(
  plan: SpreadPlan<I, R>, input: I, before: R, pilots: readonly LoadPilot[],
  skills: ReadonlyMap<number, Skills>, cache: Map<string, ReadonlySet<number>>, levels?: ReadonlyMap<number, ReadonlyMap<number, number>>,
): Promise<SpreadPass<I, R>> {
  const same = (why: { overLimit?: boolean; later?: boolean; changed?: boolean } = {}): SpreadPass<I, R> => ({ input, result: trueDiffers(before, input, skills), pins: [], overLimit: false, later: false, changed: false, ...why });
  const params = isRec(before.params) && isRec(before.params.snapshots) ? before.params.snapshots : {};
  const slots = (isRec(params.slots) ? params.slots : {}) as Record<string, SlotCount>;
  const busy = (isRec(params.busyUntil) ? params.busyUntil : {}) as Record<string, BusyLists>;
  const all: SpreadPilot[] = pilots.flatMap((p) => {
    const sk = skills.get(p.characterId);
    const b = busy[String(p.characterId)];
    // A pilot with no slot entry has one of each, as the engine counts it.
    return sk === undefined ? [] : [{ ...p, skills: sk, slots: slots[String(p.characterId)] ?? { manufacturing: 1, science: 1, reactions: 1 }, ...(b === undefined ? {} : { busy: b }) }];
  });
  if (all.length < 2 || jobRows(before.result).length === 0) return same();
  const cannot = await cannotOf(plan, input, before.result, all, cache, levels);
  const able = all.map((p) => { const c = cannot.get(p.characterId); return c === undefined ? p : { ...p, cannot: c }; });
  const known = able.some((p) => p.skills.levels !== undefined) ? await planTimes(plan, input) : undefined;
  const userPins = list(input.assistPins);
  let tried = '';
  let later = false;
  for (const fastest of [false, true]) {
    const spread = spreadJobs(before.result, input, able, { fastest, ...(known === undefined ? {} : { known }) });
    if (spread.pins.length === 0) return same({ overLimit: spread.overLimit });
    const now = JSON.stringify(spread.pins);
    if (now === tried) break;
    tried = now;
    const next = {
      ...input,
      assignmentUnit: { ...((input.assignmentUnit ?? {}) as AssignmentUnit), ...spread.lead },
      assistPins: [...userPins, ...spread.pins],
    } as I;
    const after = await plan(next);
    if (jobRows(after.result).length !== jobRows(before.result).length) continue;
    if (endOf(after.result) > endOf(before.result)) { later = true; continue; }
    // A stage target has no colon; a node or job target has.
    const ownItemPin = userPins.some((p) => isRec(p) && typeof p.target === 'string' && p.target.includes(':'));
    const result = ownItemPin || !isRec(after.result) ? after
      : { ...after, result: { ...after.result, warnings: list(after.result.warnings).filter((w) => !(isRec(w) && w.code === 'pin_overrides_assignment')) } };
    return { input: next, result: trueDiffers(result, next, skills), pins: spread.pins, overLimit: false, later: false, changed: false };
  }
  return same(later ? { later } : { changed: true });
}
