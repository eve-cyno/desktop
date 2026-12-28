// Tests against the real engine: one reaction item, three pilots, the one-slot pilot with the lowest id.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineHelper } from './fakes/oracle.js';
import { planOnce } from '../src/plan/run.js';
import { laterPasses } from '../src/plan/longest.js';
import { spreadJobs } from '../src/plan/spread-jobs.js';
import type { SpreadPilot } from '../src/plan/spread-jobs.js';
import { spreadPass } from '../src/plan/spread-pass.js';
import type { SpreadPass } from '../src/plan/spread-pass.js';
import type { Skills } from '../src/plan/skills.js';
import { assignByLoad } from '../src/plan/assign-load.js';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const DAY = 86_400;
const SKILLS = { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5 };
const TYPE = 57455;
type Job = { id: string; typeId: number; characterId?: number; start: number; end: number };
const answer = (r: unknown): { jobs: Job[]; warnings?: Array<{ code: string }> } => {
  const a = r as { result?: unknown };
  return (a.result ?? a) as { jobs: Job[]; warnings?: Array<{ code: string }> };
};

test('real engine: a 92-job reaction item runs on every slot of three pilots', { timeout: 300_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  try {
    const slots = new Map([[1, 1], [2, 11], [3, 11]].map(([id, n]) => [id!, { manufacturing: 1, science: 1, reactions: n! }]));
    const pilots: SpreadPilot[] = [1, 2, 3].map((id) => ({
      characterId: id, member: `Pilot ${id}`, manufacturing: true, reactions: true, science: true, slots: slots.get(id)!, skills: SKILLS,
    }));
    const live = { now: NOW, skills: SKILLS, blueprints: [], slots, charSkills: new Map([1, 2, 3].map((id) => [id, SKILLS] as const)) };
    const input: Record<string, unknown> = { targets: [{ typeId: TYPE, quantity: 547_000, goal: 'build' }] };
    const run = (i: Record<string, unknown>) => planOnce(real, { input: i }, live);
    const first = await run(input);
    const later = await laterPasses(run, input, first, 3 * DAY, { assignFor: (r) => assignByLoad(r.result, input, pilots) });
    const before = answer(later.result.result).jobs.filter((j) => j.typeId === TYPE);
    assert.equal(before.length, 92, 'the item has 92 jobs');
    const span = (jobs: Job[]) => (Math.max(...jobs.map((j) => j.end)) - Math.min(...jobs.map((j) => j.start))) / DAY;

    const spread = spreadJobs(later.result.result, later.input, pilots);
    const last = await run({ ...later.input, assignmentUnit: { ...(later.input.assignmentUnit as object), ...spread.lead }, assistPins: spread.pins });
    const after = answer(last.result).jobs.filter((j) => j.typeId === TYPE);
    t.diagnostic(`span before ${span(before).toFixed(1)} d, after ${span(after).toFixed(1)} d`);
    assert.equal(after.length, 92);
    assert.ok(span(before) > 100, `before: one pilot runs the item, ${span(before).toFixed(1)} d`);
    assert.ok(span(after) <= 12.5, `after: ${span(after).toFixed(1)} d`);
    assert.equal(new Set(after.map((j) => j.characterId)).size, 3);
    const codes = (answer(last.result).warnings ?? []).map((w) => w.code);
    assert.equal(codes.includes('assist_pins_invalid'), false, JSON.stringify(codes));
  } finally { real.dispose(); }
});

/** The same item planned for pilots with these skills and 11 reaction slots each, through the check and the last pass. */
async function mixed(client: Parameters<typeof planOnce>[0], skills: readonly Skills[]) {
  const ids = skills.map((_, i) => i + 1);
  const slots = new Map(ids.map((id) => [id, { manufacturing: 1, science: 1, reactions: 11 }] as const));
  const charSkills = new Map(ids.map((id) => [id, skills[id - 1]!] as const));
  const pilots = ids.map((id) => ({ characterId: id, member: `Pilot ${id}`, manufacturing: true, reactions: true, science: true }));
  const live = { now: NOW, skills: SKILLS, blueprints: [], slots, charSkills };
  const input: Record<string, unknown> = { targets: [{ typeId: TYPE, quantity: 547_000, goal: 'build' }] };
  type R = Awaited<ReturnType<typeof planOnce>>;
  const run = (i: Record<string, unknown>, as?: ReadonlyMap<number, Skills>): Promise<R> => planOnce(client, { input: i }, as === undefined ? live : { ...live, charSkills: as });
  const later = await laterPasses((i: Record<string, unknown>) => run(i), input, await run(input), 3 * DAY, { assignFor: (r) => assignByLoad(r.result, input, pilots) });
  const out: SpreadPass<Record<string, unknown>, R> = await spreadPass(run, later.input, later.result, pilots, charSkills, new Map());
  const end = (r: unknown): number => Math.max(...answer(r).jobs.map((j) => j.end)) / DAY;
  return { before: end(later.result.result), after: end(out.result.result), pins: out.pins, later: out.later };
}

test('real engine: a third pilot with Reactions 1 does not end the reaction item later', { timeout: 300_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  try {
    const two = await mixed(real, [SKILLS, SKILLS]);
    const three = await mixed(real, [SKILLS, SKILLS, { ...SKILLS, reactions: 1 }]);
    t.diagnostic(`two skilled pilots ${two.after.toFixed(1)} d, with a Reactions 1 pilot ${three.after.toFixed(1)} d`);
    assert.ok(three.after <= two.after, `${three.after} d after ${two.after} d`);
    assert.ok(three.pins.length > 0);
  } finally { real.dispose(); }
});

test('real engine: one skilled and one unskilled pilot keep a pin per job', { timeout: 300_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  try {
    const none = { industry: 0, advancedIndustry: 0, reactions: 1, science: 0, research: 0, metallurgy: 0 };
    const out = await mixed(real, [SKILLS, none]);
    t.diagnostic(`one pilot per item ${out.before.toFixed(1)} d, after ${out.after.toFixed(1)} d, ${out.pins.length} pins`);
    assert.ok(out.pins.length > 0, 'the pins are not dropped');
    assert.equal(out.later, false);
    assert.ok(out.after <= out.before);
  } finally { real.dispose(); }
});
