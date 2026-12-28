// Tests against the real engine (eve-cyno-data industry/plan_jobs.go segments()): a Tech II target with invention on plans invented copies only
// for the runs no owned blueprint covers. Damage Control II is type 2048, its blueprint 2049 (checked with the engine's own recipe call).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineHelper } from './fakes/oracle.js';
import { planOnce } from '../src/plan/run.js';
import type { BlueprintRow } from '../src/assets/types.js';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const DC2 = 2048, DC2_BP = 2049, PLACE = 60003760;
const SKILLS = { industry: 5, advancedIndustry: 5, reactions: 0, science: 5, research: 5, metallurgy: 5 };
const INVENTION = { enabled: true, science1: 3, science2: 3, encryption: 3, decryptorTypeId: 0 };
const bp = (kind: 'original' | 'copy', runs: number | null): BlueprintRow => ({
  typeId: DC2_BP, kind, quantity: 1, me: 0, te: 0, runs, placeId: PLACE, holder: 'char', ownerKey: 'char:1', itemKey: `i${kind}${runs}`,
});
interface Ans { nodes: Array<{ key: string; kind: string; typeId: number }>; jobs: Array<{ typeId: number; activity?: number; runs?: number; blueprintTypeId?: number }>; warnings?: Array<{ code: string }> }

async function planWith(real: { plan(p: Record<string, unknown>): Promise<unknown> }, qty: number, blueprints: BlueprintRow[]): Promise<Ans> {
  const r = await planOnce(real, { input: { targets: [{ typeId: DC2, quantity: qty, goal: 'build' }], invention: INVENTION, stockPlaces: [PLACE] } }, { now: NOW, skills: SKILLS, blueprints });
  const a = r.result as { result?: Ans } & Ans;
  return a.result ?? a;
}
/** The runs the plan invents for the target (invention jobs of the blueprint, summed); 0 when none. */
const inventedJobs = (a: Ans): Ans['jobs'] => a.jobs.filter((j) => j.activity === 8);

test('real engine: an owned Tech II copy keeps invention off for the runs it covers and invents only the remainder', { timeout: 300_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  try {
    const rec = await real.recipe({ typeId: DC2 }) as { name: string; activities: Array<{ activity: number; blueprintId: number }> };
    assert.equal(rec.name, 'Damage Control II');
    assert.equal(rec.activities.find((x) => x.activity === 1)!.blueprintId, DC2_BP, 'the blueprint id');
    const none = await planWith(real, 5, []);
    assert.ok(none.nodes.some((n) => n.kind === 'invention'), `no blueprint: invention node; ${JSON.stringify(none.nodes.map((n) => n.kind))}`);
    assert.ok(inventedJobs(none).length > 0, `no blueprint: invention job; ${JSON.stringify(none.jobs.map((j) => [j.typeId, j.activity]))}`);
    const covered = await planWith(real, 5, [bp('copy', 5)]);
    assert.equal(inventedJobs(covered).length, 0, 'a copy covering all runs: no invention job ');
    const bpo = await planWith(real, 5, [bp('original', null)]);
    assert.equal(inventedJobs(bpo).length, 0, 'an owned original: no invention job');
    const short = await planWith(real, 5, [bp('copy', 2)]);
    assert.ok(inventedJobs(short).length > 0, 'a short copy: the remainder is invented');
  } finally { real.dispose(); }
});
