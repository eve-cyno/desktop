// The last pass of the wizard's plan: who can run an item, and the plan it adopts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ablePilots, spreadNote, spreadPass } from '../src/plan/spread-pass.js';
import { assignByLoad } from '../src/plan/assign-load.js';
import { planOnce } from '../src/plan/run.js';
import type { Skills } from '../src/plan/skills.js';

const DAY = 86_400;
const FIVE: Skills = { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5 };
const PILOTS = [1, 2].map((characterId) => ({ characterId, member: `Pilot ${characterId}`, manufacturing: true, reactions: true, science: true }));
const PARAMS = { snapshots: { slots: { 1: { manufacturing: 1, science: 1, reactions: 4 }, 2: { manufacturing: 1, science: 1, reactions: 4 } } } };
/** Four one-day reaction jobs of item 100; `end` is when the last of them ends. */
const answer = (end: number, warnings: unknown[] = []) => ({
  params: PARAMS,
  result: {
    nodes: [{ key: '100:11', activity: 11, stage: 'reactions', jobIds: ['100:11:0', '100:11:1', '100:11:2', '100:11:3'] }],
    jobs: [0, 1, 2, 3].map((i) => ({ id: `100:11:${i}`, typeId: 100, activity: 11, runs: 1, seconds: DAY, start: 0, end })),
    warnings,
  },
});
type In = Record<string, unknown>;
const pinsOf = (i: In) => (i.assistPins ?? []) as Array<{ target: string; characterId: number }>;

test('pilots with the same skills are not asked about: one plan, every job pinned, lead named', async () => {
  const asked: In[] = [];
  const out = await spreadPass(async (i: In) => { asked.push(i); return answer(DAY); }, { targets: [] } as In, answer(4 * DAY), PILOTS,
    new Map([[1, FIVE], [2, FIVE]]), new Map());
  assert.equal(asked.length, 1);
  assert.equal(out.pins.length, 4);
  assert.equal(pinsOf(out.input).length, 4);
  assert.deepEqual(Object.keys(out.input.assignmentUnit as object), ['100:11']);
});

test('a pilot the engine reports as missing skills for an item gets none of its jobs', async () => {
  const skills = new Map<number, Skills>([[1, FIVE], [2, { ...FIVE, reactions: 1 }]]);
  const asked: In[] = [];
  const cache = new Map<string, ReadonlySet<number>>();
  const plan = async (i: In) => {
    asked.push(i);
    const unit = (i.assignmentUnit ?? {}) as Record<string, { characterId: number }>;
    const check = i.assistPins === undefined && unit['100:11']?.characterId === 2;
    return answer(DAY, check ? [{ code: 'assignment_skills_missing', typeId: 100, node: '100:11' }] : []);
  };
  const out = await spreadPass(plan, { targets: [] } as In, answer(4 * DAY), PILOTS, skills, cache);
  assert.deepEqual(new Set(pinsOf(out.input).map((p) => p.characterId)), new Set([1]));
  assert.equal(asked.length, 3, 'one check per skill set and the last pass');
  await spreadPass(plan, { targets: [] } as In, answer(4 * DAY), PILOTS, skills, cache);
  assert.equal(asked.length, 4, 'the checks are remembered');
});

test('the load assignment gives an item to the pilots who can run it, and to the least loaded when nobody can', async () => {
  const skills = new Map<number, Skills>([[1, FIVE], [2, { ...FIVE, reactions: 4 }]]);
  const run = async (lack: readonly number[]) => {
    const able = await ablePilots(async (i: In) => {
      const who = (i.assignmentUnit as Record<string, { characterId: number }>)['100:11']!.characterId;
      return answer(DAY, lack.includes(who) ? [{ code: 'assignment_skills_missing', typeId: 100, node: '100:11' }] : []);
    }, { targets: [] } as In, answer(4 * DAY).result, PILOTS, skills, new Map());
    return assignByLoad(answer(4 * DAY).result, {}, able)['100:11']?.characterId;
  };
  assert.equal(await run([]), 1);
  assert.equal(await run([1]), 2);
  assert.equal(await run([1, 2]), 1);
});

test('the note says why, and only what the plan does', async () => {
  const unit = { '100:11': { member: 'Pilot 1', characterId: 1 } };
  const note = async (input: In, last: ReturnType<typeof answer>) => spreadNote(await spreadPass(async () => last, input, answer(2 * DAY), PILOTS,
    new Map([[1, FIVE], [2, FIVE]]), new Map()));
  const fewer = answer(DAY);
  fewer.result.jobs.pop();
  assert.equal(await note({ assignmentUnit: unit }, answer(3 * DAY)), 'Giving each job its own pilot would end this plan later, so each item runs on one pilot');
  assert.equal(await note({ assignmentUnit: unit }, fewer), 'Giving each job its own pilot would change the jobs of this plan, so each item runs on one pilot');
  assert.equal(await note({ assignmentUnit: unit, assistPins: [{ target: '100:11:0', characterId: 2 }] }, answer(3 * DAY)),
    'Giving each job its own pilot would end this plan later, so each item, apart from the jobs you pinned, runs on one pilot');
  assert.equal(await note({}, answer(3 * DAY)), null, 'a plan with no assignment runs no item on one pilot');
  assert.equal(await note({ assignmentUnit: unit }, answer(DAY)), null);
});

test('a last pass that ends later than the one before is not adopted', async () => {
  const before = answer(2 * DAY);
  const input = { targets: [] } as In;
  const out = await spreadPass(async () => answer(3 * DAY), input, before, PILOTS, new Map([[1, FIVE], [2, FIVE]]), new Map());
  assert.equal(out.result, before);
  assert.equal(out.input, input);
  assert.deepEqual(out.pins, []);
});

test('the warning that a job pin beats the assignment is dropped for the pins this pass made, and kept with a pin of the user', async () => {
  const warned = [{ code: 'pin_overrides_assignment', node: '100:11' }, { code: 'pin_skills_differ', node: '100:11' }];
  const codes = (r: { result: { warnings: unknown[] } }) => r.result.warnings.map((w) => (w as { code: string }).code);
  const run = (input: In) => spreadPass(async () => answer(DAY, warned), input, answer(4 * DAY), PILOTS, new Map([[1, FIVE], [2, FIVE]]), new Map());
  assert.deepEqual(codes((await run({ targets: [] })).result), ['pin_skills_differ']);
  assert.deepEqual(codes((await run({ assistPins: [{ target: '100:11:0', characterId: 2 }] })).result), ['pin_overrides_assignment', 'pin_skills_differ']);
});

test('pilots that differ only in a skill that shortens nothing are asked about apart, each with all their levels', async () => {
  const HULL = 22242;
  const levels = new Map([[1, new Map([[HULL, 1], [3380, 5], [3387, 0]])], [2, new Map([[3380, 5]])]]);
  const seen: Array<ReadonlyMap<number, Skills> | undefined> = [];
  const plan = async (i: In, as?: ReadonlyMap<number, Skills>) => {
    seen.push(as);
    const who = ((i.assignmentUnit ?? {}) as Record<string, { characterId: number }>)['100:11']?.characterId ?? 0;
    const lacks = as !== undefined && as.get(who)?.levels?.[HULL] === undefined;
    return answer(DAY, lacks ? [{ code: 'assignment_skills_missing', typeId: 100, node: '100:11' }] : []);
  };
  const out = await spreadPass(plan, { targets: [] } as In, answer(4 * DAY), PILOTS, new Map([[1, FIVE], [2, FIVE]]), new Map(), levels);
  assert.deepEqual(new Set(pinsOf(out.input).map((p) => p.characterId)), new Set([1]));
  assert.equal(seen.length, 3);
  assert.deepEqual(seen[0]!.get(1), { industry: 5, advancedIndustry: 0, reactions: 0, science: 0, research: 0, metallurgy: 0, levels: { [HULL]: 1 } });
  assert.equal(seen[2], undefined, 'the last pass plans with the skills it always had');
});

test('when the spread ends later, each item is tried on its fastest pilots, and the answer says when that is later too', async () => {
  // Pilot 2 is slow with ten times the slots, so the first try uses both; the engine here answers that any job of pilot 2 ends the plan late.
  const skills = new Map<number, Skills>([[1, FIVE], [2, { ...FIVE, reactions: 4 }]]);
  const run = (fast: number) => spreadPass(async (i: In) => answer(pinsOf(i).some((p) => p.characterId === 2) ? 9 * DAY : fast), { targets: [] } as In,
    answer(4 * DAY), PILOTS, skills, new Map());
  const slots = PARAMS.snapshots.slots as Record<number, { reactions: number }>;
  const had = slots[1]!.reactions;
  slots[1]!.reactions = 1;
  try {
    const kept = await run(4 * DAY);
    assert.deepEqual(new Set(kept.pins.map((p) => p.characterId)), new Set([1]), 'the retry is adopted');
    assert.equal(kept.later, false);
    const not = await run(5 * DAY);
    assert.deepEqual(not.pins, []);
    assert.equal(not.later, true, 'and the fallback is not silent');
  } finally { slots[1]!.reactions = had; }
});

// The engine warns pin_skills_differ for every job pinned away from the node's pilot, skills equal or not.
test('a job pinned to a pilot who times it like the node pilot does not say the pilots differ', async () => {
  const warned = [0, 1, 2, 3].map((i) => ({ code: 'pin_skills_differ', typeId: 100, jobId: `100:11:${i}`, node: '100:11' }));
  const other = { code: 'market_only', typeId: 100 };
  // `read` is the params' own `skills.levels`, the pool's best: the input the callers hand over holds no `skills`.
  const codes = async (skills: Map<number, Skills>, read: Record<number, number> = {}) => {
    const two = { skills: { ...FIVE, levels: read }, snapshots: { slots: { 1: { manufacturing: 1, science: 1, reactions: 2 }, 2: { manufacturing: 1, science: 1, reactions: 2 } } } };
    const out = await spreadPass(async () => ({ ...answer(DAY, [...warned, other]), params: two }), { targets: [] } as In, { ...answer(4 * DAY), params: two }, PILOTS, skills, new Map());
    assert.ok(new Set(out.pins.map((p) => p.characterId)).size === 2, 'both pilots run jobs');
    return (out.result.result.warnings as Array<{ code: string; jobId?: string }>).map((w) => w.jobId ?? w.code);
  };
  assert.deepEqual(await codes(new Map([[1, FIVE], [2, FIVE]])), ['market_only']);
  // A skill that times no job of this plan is no difference.
  assert.deepEqual(await codes(new Map([[1, FIVE], [2, { ...FIVE, levels: { 3300: 5 } }]])), ['market_only']);
  // Real differences stay: a named skill of the activity, and a time skill the plan reads.
  assert.equal((await codes(new Map([[1, FIVE], [2, { ...FIVE, reactions: 4 }]]))).length > 1, true);
  assert.equal((await codes(new Map([[1, FIVE], [2, { ...FIVE, levels: { 3395: 4 } }]]), { 3395: 4 })).length > 1, true);
});

// The plan as the wizard and the Track make it: planOnce leaves `skills` out of the input and sends the live ones in the params.
test('through planOnce, pilots that differ only in a time skill with no name of its own are told apart', async () => {
  const warned = [0, 1, 2, 3].map((i) => ({ code: 'pin_skills_differ', typeId: 100, jobId: `100:11:${i}`, node: '100:11' }));
  const run = async (second: number) => {
    const two = new Map([[1, { manufacturing: 1, science: 1, reactions: 2 }], [2, { manufacturing: 1, science: 1, reactions: 2 }]]);
    const skills = new Map<number, Skills>([[1, { ...FIVE, levels: { 3395: 5 } }], [2, { ...FIVE, levels: { 3395: second } }]]);
    const live = { now: 0, skills: { ...FIVE, levels: { 3395: 5 } }, slots: two, charSkills: skills };
    const client = { plan: async (p: In) => answer(p.assistPins === undefined ? 4 * DAY : DAY, p.assistPins === undefined ? [] : warned).result };
    const plan = (input: In) => planOnce(client, { input }, live);
    const before = await plan({ targets: [] });
    const out = await spreadPass(plan, before.input, before, PILOTS, skills, new Map());
    assert.equal(new Set(out.pins.map((p) => p.characterId)).size, 2, 'both pilots run jobs');
    return (out.result.result as { warnings: unknown[] }).warnings.length;
  };
  assert.equal(await run(5), 0, 'equal pilots');
  assert.ok(await run(1) > 0, 'a construction skill at 1 against 5 is a difference');
});

test('a plan that is not pinned anew loses the same false warning of the user\'s own pin', async () => {
  const before = answer(2 * DAY, [{ code: 'pin_skills_differ', typeId: 100, jobId: '100:11:1', node: '100:11' }]);
  const input = { assignmentUnit: { '100:11': { member: 'Pilot 1', characterId: 1 } }, assistPins: [{ target: '100:11:1', characterId: 2 }] } as In;
  const out = await spreadPass(async () => answer(3 * DAY), input, before, PILOTS, new Map([[1, FIVE], [2, FIVE]]), new Map());
  assert.equal(out.later, true);
  assert.deepEqual(out.result.result.warnings, []);
});
