// With invention on and two pilots, assignByLoad gives every invention and copy job a pilot.
// The unit tests use hand-made pass-1 answers; this one checks that the keys assignByLoad reads are the keys the engine knows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineHelper } from './fakes/oracle.js';
import { planOnce } from '../src/plan/run.js';
import { assignByLoad, memberOf } from '../src/plan/assign-load.js';
import type { LoadPilot } from '../src/plan/assign-load.js';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const DC2 = 2048;
const SKILLS = { industry: 5, advancedIndustry: 5, reactions: 0, science: 5, research: 5, metallurgy: 5 };
const INVENTION = { enabled: true, science1: 3, science2: 3, encryption: 3, decryptorTypeId: 0 };
interface Job { typeId: number; activity?: number; characterId?: number; member?: string }
interface Ans { nodes: Array<{ key: string; activity?: number }>; jobs: Job[]; warnings?: Array<{ code: string }> }
const answer = (r: unknown): Ans => { const a = r as { result?: Ans } & Ans; return a.result ?? a; };

test('real engine: Damage Control II with two pilots gives every invention and copy job a pilot', { timeout: 300_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  try {
    const input = { targets: [{ typeId: DC2, quantity: 100, goal: 'build' }], invention: INVENTION };
    const names = new Map([[1, 'Pilot A'], [2, 'Pilot B']]);
    const pilots: LoadPilot[] = [1, 2].map((id) => ({ characterId: id, member: memberOf(id, names.get(id)), manufacturing: true, reactions: false, science: true }));
    // charSkills as wizard-plan.ts:291 passes it: one skill set per pilot (here both pilots' own sets equal the plan skills)
    const own = new Map([1, 2].map((id) => [id, { ...SKILLS }] as const));
    const live = { now: NOW, skills: SKILLS, blueprints: [], charSkills: own };
    const p1 = await planOnce(real, { input }, live);
    const pass1 = answer(p1.result);
    const unit = assignByLoad(p1.result, p1.input, pilots);
    const keys = pass1.nodes.map((n) => `${n.key}/${n.activity}`);
    assert.ok(pass1.nodes.some((n) => n.activity === 8), `pass 1 has an invention node; ${JSON.stringify(keys)}`);
    assert.ok(Object.keys(unit).some((k) => pass1.nodes.find((n) => n.key === k)?.activity === 8), `the assignmentUnit holds the invention node's key; unit ${JSON.stringify(unit)}, nodes ${JSON.stringify(keys)}`);
    const p2 = await planOnce(real, { input: { ...input, assignmentUnit: unit } }, live);
    const pass2 = answer(p2.result);
    const sci = pass2.jobs.filter((j) => j.activity === 5 || j.activity === 8);
    assert.ok(sci.length > 0, `pass 2 has copy or invention jobs; ${JSON.stringify(pass2.jobs.map((j) => [j.typeId, j.activity]))}`);
    const seen = JSON.stringify(sci.map((j) => [j.typeId, j.activity, j.characterId, j.member]));
    assert.equal(sci.every((j) => j.characterId === 1 || j.characterId === 2), true, `every activity 5 or 8 job has pilot 1 or 2; ${seen}; unit ${JSON.stringify(unit)}`);
    const codes = (pass2.warnings ?? []).map((w) => w.code);
    assert.equal(codes.includes('assignment_key_unknown'), false, `no assignment_key_unknown; warnings ${JSON.stringify(codes)}; unit keys ${JSON.stringify(Object.keys(unit))}`);
  } finally { real.dispose(); }
});
