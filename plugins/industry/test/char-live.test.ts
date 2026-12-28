// Track's live skills (src/track/char-live.ts): all pilots asked at once, one shared read, a read with a failed pilot not kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCharLive } from '../src/track/char-live.js';
import type { EsiSkills } from '../src/plan/skills.js';
import { flush } from './fakes/views-rig.js';

const SK: EsiSkills = { skills: [{ skill_id: 3380, active_skill_level: 5 }] };
const ZERO = (): never => ({ industry: 0 }) as never;
const chars = [1, 2, 3].map((id) => ({ id }));
const rig = (answer: (id: number, n: number) => Promise<EsiSkills | null>) => {
  const asked: number[] = [];
  const n = new Map<number, number>();
  const live = createCharLive({ list: chars, zero: ZERO, esi: { skills: (id) => { asked.push(id); n.set(id, (n.get(id) ?? 0) + 1); return answer(id, n.get(id)!); } } });
  return { live, asked };
};
const boom = (): Promise<never> => Promise.reject(Object.assign(new Error('esi down'), { code: 'unavailable' }));

test('all pilots are asked before the first answer lands, and overlapping callers share one read', async () => {
  const gates: Array<() => void> = [];
  const { live, asked } = rig(() => new Promise((res) => gates.push(() => res(SK))));
  const a = live(), b = live();
  assert.equal(a, b);
  await flush();
  assert.deepEqual(asked, [1, 2, 3], 'the second pilot is asked before the first answer');
  gates.forEach((g) => g());
  assert.deepEqual([...(await a).charSkills!.keys()], [1, 2, 3]);
});

test('the first read fails for all: the next call reads again and Track gets every skill', async () => {
  const { live, asked } = rig(async (_id, n) => (n === 1 ? boom() : SK));
  const first = await live();
  assert.equal(first.charSkills, undefined, 'the callers of the failed read get the fallback');
  assert.equal(first.skillsFailed, true, 'and are told that the read failed');
  const second = await live();
  assert.equal('skillsFailed' in second, false);
  assert.deepEqual([...second.charSkills!.keys()], [1, 2, 3]);
  assert.equal(second.skills.industry, 5);
  assert.equal(asked.length, 6);
  assert.equal(await live(), second, 'a complete read is kept');
  assert.equal(asked.length, 6);
});

test('some pilots fail: the others are in the result, and the next call asks again for all', async () => {
  const { live, asked } = rig(async (id, n) => (id === 2 && n === 1 ? boom() : SK));
  const first = await live();
  assert.deepEqual([...first.charSkills!.keys()], [1, 3], 'the others are not lost');
  assert.deepEqual(first.signedIn, [1, 2, 3]);
  const second = await live();
  assert.deepEqual([...second.charSkills!.keys()], [1, 2, 3]);
  assert.equal(asked.length, 6);
});

test('no scope (null) is an answer and is kept', async () => {
  const { live, asked } = rig(async (id) => (id === 2 ? null : SK));
  const a = await live();
  assert.deepEqual([...a.charSkills!.keys()], [1, 3]);
  assert.equal(await live(), a);
  assert.equal(asked.length, 3, 'not asked again');
});

test('a call during a failed read shares it; a failing ESI is asked once per call, not in a loop', async () => {
  const { live, asked } = rig(() => boom());
  const [a, b] = [live(), live()];
  await Promise.all([a, b]);
  assert.equal(asked.length, 3);
  await live(); await flush();
  assert.equal(asked.length, 6, 'one more read for the one more call; nothing runs on its own');
});
