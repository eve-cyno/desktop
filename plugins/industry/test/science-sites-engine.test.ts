// a Tech II plan whose only facility pick is a Where manufacturing selector plans its
// invention and copy jobs at that facility, so the plan has no index_missing and its totals are complete.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineHelper } from './fakes/oracle.js';
import { planOnce } from '../src/plan/run.js';
import { buildTrackInput } from '../src/track/input.js';
import type { Revision } from '../src/store/schema.js';
import { completeCost } from '../src/project/total.js';
import type { FacilityProfile } from '../src/store/schema.js';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const DC2 = 2048, SYSTEM = 30000021, AZBEL = 35826;
const SKILLS = { industry: 5, advancedIndustry: 5, reactions: 0, science: 5, research: 5, metallurgy: 5 };
const INVENTION = { enabled: true, science1: 3, science2: 3, encryption: 3, decryptorTypeId: 0 };
const REACT: FacilityProfile = { id: '01900000-3333-7333-8333-333333333333', label: 'Reactor', kind: 'structure', structureTypeId: 35836, systemId: SYSTEM, security: 'null', rigTypeIds: [], source: {} };
const HOME: FacilityProfile = { id: '01900000-2222-7222-8222-222222222222', label: 'Home', kind: 'structure', structureTypeId: AZBEL, systemId: SYSTEM, security: 'null', rigTypeIds: [], source: {} };
interface Ans {
  jobs: Array<{ typeId: number; activity?: number }>;
  warnings?: Array<{ code: string; detail?: string; typeId?: number }>;
  buyList: Array<{ typeId: number }>;
  totals: { incomplete?: boolean; cost?: { total?: unknown; fees?: unknown } };
}
const answer = (r: unknown): Ans => { const a = r as { result?: Ans } & Ans; return a.result ?? a; };

test('real engine: a Where manufacturing pick alone puts invention and copy jobs at that facility (no index_missing, complete totals)', { timeout: 300_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  try {
    const input = { targets: [{ typeId: DC2, quantity: 100, goal: 'build' }], invention: INVENTION, assign: { 'activity:1': HOME.id, 'activity:11': REACT.id } };
    const indices = { [SYSTEM]: { 1: 431, 11: 77, 3: 100, 4: 100, 5: 200, 8: 300 } };
    const live = { now: NOW, skills: SKILLS, blueprints: [], indices };
    const bare = await planOnce(real, { input, profiles: [HOME, REACT] }, live);
    const types = answer(bare.result).buyList.map((b) => b.typeId);
    const prices = Object.fromEntries(types.map((id) => [id, { unit: 100n, source: 'top' }]));
    // The engine names every type that lacks an adjusted price; the test gives each one.
    const unadjusted = [...new Set((answer(bare.result).warnings ?? []).filter((w) => w.code === 'adjusted_price_missing').map((w) => w.typeId!))];
    const adjusted = Object.fromEntries(unadjusted.map((id) => [id, 100n]));
    const params = { ...bare.params, snapshots: { ...(bare.params.snapshots as object), prices, adjustedPrices: adjusted } };
    const full = answer(await real.plan(params));
    const sci = full.jobs.filter((j) => j.activity === 5 || j.activity === 8);
    assert.ok(sci.length > 0, `the plan has copy and invention jobs; ${JSON.stringify(full.jobs.map((j) => [j.typeId, j.activity]))}`);
    const missing = (full.warnings ?? []).filter((w) => w.code === 'index_missing');
    assert.deepEqual(missing, [], `no index_missing; ${JSON.stringify(missing)}`);
    assert.equal(full.totals.incomplete, false, `totals complete; ${JSON.stringify((full.warnings ?? []).map((w) => w.code))}`);
    assert.notEqual(completeCost(full), null, 'the cost total is a number');
    assert.equal(typeof full.totals.cost?.fees, 'number', `fees total ${JSON.stringify(full.totals.cost)}`);
    // Nothing is stored with the science keys.
    assert.deepEqual(Object.keys(bare.input.assign as object), ['activity:1', 'activity:11']);
  } finally { real.dispose(); }
});

test('real engine: Track on the revision Create would store plans the science jobs at the manufacturing facility (no index_missing, the Plan job ids)', { timeout: 300_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  try {
    const input = { targets: [{ typeId: DC2, quantity: 100, goal: 'build' }], invention: INVENTION, assign: { 'activity:1': HOME.id, 'activity:11': REACT.id } };
    const indices = { [SYSTEM]: { 1: 431, 11: 77, 3: 100, 4: 100, 5: 200, 8: 300 } };
    const live = { now: NOW, skills: SKILLS, blueprints: [], indices };
    const bare = await planOnce(real, { input, profiles: [HOME, REACT] }, live);
    const planJobs = answer(bare.result).jobs as unknown as Array<{ id: string }>;
    const rev = { id: '01900000-0000-7000-8000-000000000001', rev: 1, baseRev: null, createdAt: NOW, basis: null, sdeBuild: 'x', engineVersion: 'x', inputsHash: '0'.repeat(64), input: bare.input } as unknown as Revision;
    const out = await real.track(buildTrackInput(rev, [], { now: NOW, skills: SKILLS, stockAsOf: null, jobsAsOf: null, indices } as never)) as { jobs: Array<{ id: string }>; plan: Ans };
    const missing = (out.plan.warnings ?? []).filter((w) => w.code === 'index_missing');
    assert.deepEqual(missing, [], `no index_missing in Track; ${JSON.stringify(missing)}`);
    assert.ok(out.plan.jobs.some((j) => j.activity === 5 || j.activity === 8), 'Track plans copy or invention jobs');
    assert.deepEqual(out.jobs.map((j) => j.id), planJobs.map((j) => j.id), 'Track keys the same jobs as the plan');
  } finally { real.dispose(); }
});
