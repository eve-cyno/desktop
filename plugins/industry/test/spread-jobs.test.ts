// the last pass places every free job on the earliest free slot among the pilots who can run it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spreadJobs } from '../src/plan/spread-jobs.js';
import type { SpreadPilot } from '../src/plan/spread-jobs.js';
import { assignByLoad } from '../src/plan/assign-load.js';

const DAY = 86_400;
const REACTION = 11;
const SKILLS = { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5 };
const pilot = (characterId: number, slots: number, over: Partial<SpreadPilot> = {}): SpreadPilot => ({
  characterId, member: `Pilot ${characterId}`, manufacturing: true, reactions: true, science: true,
  slots: { manufacturing: slots, reactions: slots, science: slots }, skills: { ...SKILLS }, ...over,
});
type J = { id: string; typeId: number; activity: number; runs: number; seconds: number; needs: Array<{ node: string; through: number }> };
const node = (typeId: number, n: number, seconds: number, needs: J['needs'] = [], activity = REACTION): J[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${typeId}:${activity}:${i}`, typeId, activity, runs: 1, seconds, needs }));
const result = (...groups: J[][]) => ({
  nodes: groups.map((g) => ({ key: `${g[0]!.typeId}:${g[0]!.activity}`, activity: g[0]!.activity, stage: 'reactions', jobIds: g.map((j) => j.id) })),
  jobs: groups.flat(),
});
const counts = (pins: Array<{ characterId: number }>) => pins.reduce((m, p) => m.set(p.characterId, (m.get(p.characterId) ?? 0) + 1), new Map<number, number>());
/** When the last job ends if each pilot runs its pinned jobs on its slots (jobs of one length, no dependencies). */
const finish = (pins: Array<{ characterId: number }>, slots: Record<number, number>, seconds: number) =>
  Math.max(...[...counts(pins)].map(([id, n]) => Math.ceil(n / slots[id]!) * seconds));

test('one reaction item of 92 jobs spreads over 11 + 11 + 1 slots and finishes in 12 days', () => {
  const r = result(node(100, 92, 3 * DAY));
  const pilots = [pilot(1, 1), pilot(2, 11), pilot(3, 11)];
  const out = spreadJobs(r, {}, pilots);
  assert.equal(out.pins.length, 92);
  assert.ok(finish(out.pins, { 1: 1, 2: 11, 3: 11 }, 3 * DAY) <= 12 * DAY);
  assert.ok((counts(out.pins).get(1) ?? 0) <= 4);
  assert.equal(counts(out.pins).size, 3);
  // the path before this one: the whole node to one pilot
  assert.equal(Object.keys(assignByLoad(r, {}, pilots)).length, 1);
});

test('an item stays on one pilot when that moves no date', () => {
  const out = spreadJobs(result(node(100, 2, DAY)), {}, [pilot(1, 2), pilot(2, 2)]);
  assert.deepEqual([...counts(out.pins)], [[1, 2]]);
  const three = spreadJobs(result(node(100, 3, DAY)), {}, [pilot(1, 2), pilot(2, 2)]);
  assert.deepEqual([...counts(three.pins)], [[1, 2], [2, 1]]);
});

test('a stage pin holds: its jobs get no generated pin and no lead', () => {
  const out = spreadJobs(result(node(100, 4, DAY)), { assistPins: [{ target: 'reactions', characterId: 2 }] }, [pilot(1, 4), pilot(2, 4)]);
  assert.deepEqual(out.pins, []);
  assert.deepEqual(out.lead, {});
});

test('a job pinned by the user keeps its slot busy', () => {
  const out = spreadJobs(result(node(100, 2, DAY)), { assistPins: [{ target: '100:11:0', characterId: 1 }] }, [pilot(1, 1), pilot(2, 1)]);
  assert.deepEqual(out.pins, [{ target: '100:11:1', characterId: 2 }]);
});

test('a pilot who cannot run an item gets none of its jobs', () => {
  const out = spreadJobs(result(node(100, 6, DAY)), {}, [pilot(1, 3, { cannot: new Set([100]) }), pilot(2, 3), pilot(3, 3, { reactions: false })]);
  assert.deepEqual([...counts(out.pins)], [[2, 6]]);
});

test('slots held by running jobs count', () => {
  const out = spreadJobs(result(node(100, 3, DAY)), {}, [pilot(1, 1, { busy: { reactions: [100 * DAY] } }), pilot(2, 1)]);
  assert.deepEqual([...counts(out.pins)], [[2, 3]]);
});

test('the lead of an item is the slowest pilot that runs it', () => {
  const slow = pilot(2, 4, { skills: { ...SKILLS, reactions: 1 } });
  const out = spreadJobs(result(node(100, 8, DAY)), {}, [pilot(1, 4), slow]);
  assert.deepEqual(out.lead, { '100:11': { member: 'Pilot 2', characterId: 2 } });
});

test('the longest chain goes first, and a consumer waits for its producers', () => {
  // 200 feeds 300 (long): with one slot each, pilot 1 must take 200 first, not the short 100 job.
  const r = result(node(100, 1, DAY), node(200, 1, DAY), node(300, 1, 10 * DAY, [{ node: '200:11', through: 0 }]));
  const out = spreadJobs(r, {}, [pilot(1, 1), pilot(2, 1)]);
  const who = new Map(out.pins.map((p) => [p.target, p.characterId]));
  assert.equal(who.get('200:11:0'), 1);
  assert.equal(who.get('100:11:0'), 2);
  // 300 starts at day 1 on whichever slot is free then: both are, so it stays with its own item rule and the lower id.
  assert.equal(who.get('300:11:0'), 1);
});

test('fewer than two pilots, and more jobs than the pin limit, generate nothing', () => {
  assert.deepEqual(spreadJobs(result(node(100, 3, DAY)), {}, [pilot(1, 3)]), { pins: [], lead: {}, overLimit: false });
  const user = Array.from({ length: 9_999 }, (_, i) => ({ target: `9:1:${i}`, characterId: 1 }));
  const out = spreadJobs(result(node(100, 3, DAY)), { assistPins: user }, [pilot(1, 3), pilot(2, 3)]);
  assert.deepEqual(out, { pins: [], lead: {}, overLimit: true });
});

test('an item no pilot has the skills for is still spread: the check says nothing about who is better', () => {
  const cannot = new Set([100]);
  const out = spreadJobs(result(node(100, 4, DAY)), {}, [pilot(1, 2, { cannot }), pilot(2, 2, { cannot })]);
  assert.equal(counts(out.pins).size, 2);
});

// A chain leaves every slot free, so every start ties: the items must stay where the load assignment put them, or the saved plan names one
// pilot only and Track never spreads it again.
test('on an equal start a job stays with the pilot the load assignment chose for its item', () => {
  const r = result(node(100, 1, DAY), node(200, 1, DAY, [{ node: '100:11', through: 0 }]));
  const out = spreadJobs(r, { assignmentUnit: { '100:11': { member: 'Pilot 1', characterId: 1 }, '200:11': { member: 'Pilot 2', characterId: 2 } } }, [pilot(1, 2), pilot(2, 2)]);
  assert.deepEqual(out.pins.map((p) => p.characterId), [1, 2]);
});

test('with more running jobs than slots the latest ones hold the slots, as the engine counts them', () => {
  // Pilot 1 has two slots and three running jobs: the engine keeps the ends at day 5 and 9, so its first free slot is at day 5.
  const out = spreadJobs(result(node(100, 1, DAY)), {}, [
    pilot(1, 2, { busy: { reactions: [0, 9 * DAY, 5 * DAY] } }), pilot(2, 1, { busy: { reactions: [3 * DAY] } }),
  ]);
  assert.deepEqual([...counts(out.pins)], [[2, 1]]);
});

const UNTRAINED = { ...SKILLS, reactions: 1 };

test('a slow pilot whose free slot starts first is left out when the job would end later on it', () => {
  // The fast pilot is free after 0.1 day; the slow one now, but takes 0.96 / 0.8 = 1.2 days for the day's job.
  const out = spreadJobs(result(node(100, 1, DAY)), { skills: SKILLS }, [pilot(1, 1, { skills: UNTRAINED }), pilot(2, 1, { busy: { reactions: [0.1 * DAY] } })]);
  assert.deepEqual([...counts(out.pins)], [[2, 1]]);
  assert.equal(out.lead['100:11']?.characterId, 2);
});

test('a slow pilot does not slow a whole item for a few jobs, and helps when the item ends earlier with it', () => {
  // 22 jobs on 11 fast slots: 2 days. One slow slot more would leave two rounds of 1.2 days.
  const few = spreadJobs(result(node(100, 22, DAY)), { skills: SKILLS }, [pilot(1, 1, { skills: UNTRAINED }), pilot(2, 11)]);
  assert.deepEqual([...counts(few.pins)], [[2, 22]]);
  // 22 jobs on 2 fast slots: 11 days. Nine slow slots more: two rounds of 1.2 days.
  const many = spreadJobs(result(node(100, 22, DAY)), { skills: SKILLS }, [pilot(1, 9, { skills: UNTRAINED }), pilot(2, 2)]);
  assert.equal(counts(many.pins).size, 2);
  assert.equal(many.lead['100:11']?.characterId, 1);
});

test('the time of a job in the last answer counts at the pace of the pilot it was planned for', () => {
  // Planned for the slow pilot, 1.2 days a job; the fast one needs 1 day and is free after 0.15.
  const out = spreadJobs(result(node(100, 1, 1.2 * DAY)), { skills: SKILLS, assignmentUnit: { '100:11': { member: 'Pilot 1', characterId: 1 } } },
    [pilot(1, 1, { skills: UNTRAINED }), pilot(2, 1, { busy: { reactions: [0.15 * DAY] } })]);
  assert.deepEqual([...counts(out.pins)], [[2, 1]]);
});
