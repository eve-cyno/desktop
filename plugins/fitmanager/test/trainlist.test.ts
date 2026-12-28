// The training list of missing skills (data rule withPrereqs, 2026-11-14): the item's own missing skills first, then the unmet prerequisites of those skills.
// canUse names only the item's own requirements; a pilot who trained a skill is not asked for its prerequisites.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeEngine } from '../src/engine/fake.js';
import { SKILL, typeByName } from '../src/engine/faketypes.js';
import type { SkillInput } from '../src/engine/types.js';
import { levelFn, trainingList, withPrereqs } from '../src/logic/trainlist.js';

const engine = createFakeEngine();
const GUN = typeByName('425mm AutoCannon II')!.typeId;   // needs Medium Projectile Turret IV; that skill needs Gunnery III and Small Projectile Turret III
const lv = (...p: Array<[number, 0 | 1 | 2 | 3 | 4 | 5]>): SkillInput => ({ kind: 'levels', levels: p });
const pairs = (l: Array<{ typeId: number; needs: number; has: number }>): number[][] => l.map((m) => [m.typeId, m.needs, m.has]);

describe('canUse of the fake engine checks only the type\'s own skills', () => {
  test('a pilot with nothing misses the own skill only; a pilot who trained it can use the item without its prerequisites', async () => {
    const zero = (await engine.canUse({ kind: 'allZero' }, [GUN])).items[0]!;
    assert.deepEqual(pairs(zero.missing), [[SKILL.mediumProjectile, 4, 0]]);
    const trained = (await engine.canUse(lv([SKILL.mediumProjectile, 4]), [GUN])).items[0]!;
    assert.equal(trained.ok, true);
    assert.deepEqual(trained.missing, []);
  });
});

describe('trainingList', () => {
  test('own missing skill first, then its unmet prerequisites at the level needed', async () => {
    const input: SkillInput = { kind: 'allZero' };
    const own = (await engine.canUse(input, [GUN])).items[0]!.missing;
    assert.deepEqual(pairs(await trainingList(engine, input, own)), [[SKILL.mediumProjectile, 4, 0], [SKILL.gunnery, 3, 0], [SKILL.smallProjectile, 3, 0]]);
  });
  test('a prerequisite the pilot already has is left out; one held too low is listed with its level', async () => {
    const input = lv([SKILL.mediumProjectile, 1], [SKILL.gunnery, 5], [SKILL.smallProjectile, 2]);
    const own = (await engine.canUse(input, [GUN])).items[0]!.missing;
    assert.deepEqual(pairs(await trainingList(engine, input, own)), [[SKILL.mediumProjectile, 4, 1], [SKILL.smallProjectile, 3, 2]]);
  });
  test('nothing missing asks the engine nothing and answers an empty list', async () => {
    let calls = 0;
    const spy = { requiredSkills: async (...a: Parameters<typeof engine.requiredSkills>) => { calls++; return engine.requiredSkills(...a); } };
    assert.deepEqual(await trainingList(spy, { kind: 'allV' }, []), []);
    assert.equal(calls, 0);
  });
  test('withPrereqs: a skill listed twice keeps the higher level, in first-seen position; the own list stays ahead of every prerequisite', () => {
    const reqs = new Map<number, Array<[number, 0 | 1 | 2 | 3 | 4 | 5]>>([[10, [[30, 2]]], [20, [[30, 4], [10, 1]]]]);
    const out = withPrereqs([{ typeId: 10, needs: 3, has: 0 }, { typeId: 20, needs: 2, has: 0 }, { typeId: 10, needs: 5, has: 0 }], reqs, () => 0);
    assert.deepEqual(pairs(out), [[10, 5, 0], [20, 2, 0], [30, 4, 0]]);
  });
  test('levelFn: allV is V, allZero is 0, levels count 0 unless the base is allV', () => {
    assert.equal(levelFn({ kind: 'allV' })(7), 5);
    assert.equal(levelFn({ kind: 'allZero' })(7), 0);
    assert.equal(levelFn({ kind: 'levels', levels: [[7, 2]] })(7), 2);
    assert.equal(levelFn({ kind: 'levels', levels: [[7, 2]] })(8), 0);
    assert.equal(levelFn({ kind: 'levels', levels: [[7, 2]], base: 'allV' })(8), 5);
  });
});
