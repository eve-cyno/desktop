// The real engine (the WASM dist) plans an Avatar for one run at a null-sec Azbel, which cannot build a hull. The
// wizard's Review must show the parts as jobs, exactly one blocked node (the hull) and a Create that is on; the project made from that
// plan must go through Track's input path. Engine 2.6.0 plans the parts of a blocked hull; 2.5.1 planned nothing below it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeAssets } from './fakes/assets.js';
import { FakeStorage } from './fakes/storage.js';
import { engineHelper } from './fakes/oracle.js';
import { Store } from '../src/store/store.js';
import { createAssetsSource } from '../src/assets/client.js';
import { mountWizard } from '../src/ui/wizard.js';
import type { WizardDeps } from '../src/ui/wizard.js';
import type { CreateRequest } from '../src/ui/wizard-steps.js';
import { wizardCreate } from '../src/project/create.js';
import { resetVolumesForTests, volumesOf } from '../src/prices/volume.js';
import { runPasses } from '../src/plan/longest.js';
import { buildTrackInput } from '../src/track/input.js';
import type { FacilityProfile } from '../src/store/schema.js';

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const flush = async (): Promise<void> => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
/** The real engine answers on a worker thread: wait (up to 60 s) until the condition holds, flushing the fake DOM's microtasks between looks. */
async function until(ok: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 60_000;
  while (!ok()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 25)); await flush(); }
}
const text = (e: El): string => e.textContent.replace(/\s+/g, ' ').trim();
const click = async (e: El): Promise<void> => { e.fire('click', {}); await flush(); };
const next = async (root: El): Promise<void> => click(one(root, 'next'));

const NOW = Date.parse('2026-12-04T12:00:00Z');
const AZBEL = 35826, SYSTEM = 30000021;
const AZB: FacilityProfile = {
  id: '01900000-2222-7222-8222-222222222222', label: 'Azbel Alpha', kind: 'structure', structureTypeId: AZBEL, systemId: SYSTEM, security: 'null', rigTypeIds: [], source: {},
};
/** Reactions need a refinery (an Azbel is none: facility_activity_unsupported), so the reaction stage gets a Tatara and only the hull stays blocked. */
const TATARA: FacilityProfile = {
  id: '01900000-3333-7333-8333-333333333333', label: 'Tatara Reactor', kind: 'structure', structureTypeId: 35836, systemId: SYSTEM, security: 'null', rigTypeIds: [], source: {},
};
const MAIN_SKILLS = { skills: [{ skill_id: 3387, active_skill_level: 5 }, { skill_id: 45748, active_skill_level: 3 }] };
const PARTS_LINE = 'Creates a project for the parts; Hull assembly stays blocked until its place can build it.';

interface PlanAnswer {
  nodes: Array<{ key: string; typeId: number; kind: string; depth: number; jobIds: string[] }>;
  jobs: Array<{ id: string; typeId: number; needs?: Array<{ node: string }> }>;
  warnings?: Array<{ code: string; severity: string; node?: string }>;
  buyList?: Array<{ typeId: number }>;
  totals: { jobs: number };
}

async function avatarAtAzbel(withTatara = true) {
  const h = await engineHelper();
  if (h.missingDist() !== '') return null;
  const { client: real } = await h.realClient();
  (globalThis as { document: unknown }).document = doc;
  const plans: PlanAnswer[] = [];
  const inputs: Array<Record<string, unknown>> = [];
  const sent: Array<Record<string, unknown>> = [];
  const client = {
    search: (p: { text: string; kind: string; limit: number }) => real.search(p),
    recipe: (p: { typeId: number }) => real.recipe(p),
    catalog: (p?: unknown) => real.catalog(p),
    facilityTerms: (p: unknown) => real.facilityTerms(p),
    assist: (p: Record<string, unknown>) => real.assist(p),
    plan: async (p: Record<string, unknown>) => { const a = await real.plan(p); plans.push(a as PlanAnswer); sent.push(p); inputs.push((p.input ?? p) as Record<string, unknown>); return a; },
  };
  const storage = new FakeStorage();
  const store = await Store.open(storage, { now: () => NOW });
  await store.putFacility(AZB);
  if (withTatara) await store.putFacility(TATARA);
  const fake = new FakeAssets();
  const creates: CreateRequest[] = [];
  const make = wizardCreate({ store, client: client as never, clock: { now: () => NOW } });
  const root = doc.createElement('div'); root.setAttribute('id', 'in-root');
  const deps: WizardDeps = {
    store, client, assets: createAssetsSource({ call: (p) => fake.call(p) }), clock: { now: () => NOW }, debounceMs: 0, prices: {},
    characters: [{ id: 90000001, name: 'Main' }],
    esi: { skills: async () => MAIN_SKILLS },
    create: async (req: CreateRequest) => { creates.push(req); return make(req); },
  };
  const view = mountWizard(root as unknown as HTMLElement, deps);
  await view.ready;
  const i = one(root, 'target-search'); i.value = 'Avatar'; i.fire('input', {}); await flush();
  await until(() => byT(root, 'target-row').some((x) => text(x).startsWith('Avatar')), 'the Avatar row');
  await click(byT(root, 'target-row').find((x) => text(x).startsWith('Avatar'))!);
  const stepId = (): string | null => byT(root, 'step-body')[0]?.getAttribute('data-id') ?? null;
  for (let n = 1; n <= 6; n++) {
    await until(() => stepId() === String(n) && byT(root, 'next').length === 1 && byT(root, 'next')[0]!.getAttribute('disabled') === null, `step ${n} ready`);
    await next(root);
  }
  await until(() => stepId() === '7' && byT(root, 'review-summary').length === 1, 'Review');
  /** The plan Review draws: the what-ifs of the tip carry a buy decision, the main plan carries none. */
  const mainPlan = (): PlanAnswer => { for (let i = plans.length - 1; i >= 0; i--) if (inputs[i]!.decisions === undefined) return plans[i]!; throw new Error('no main plan'); };
  const mainCall = (): Record<string, unknown> => { for (let i = plans.length - 1; i >= 0; i--) if (inputs[i]!.decisions === undefined) return sent[i]!; throw new Error('no main plan'); };
  return { h, real, root, plans, mainPlan, mainCall, store, creates, dispose: () => { try { view.dispose(); } finally { real.dispose(); } } };
}

test('real engine: an Avatar at a null-sec Azbel plans its parts and blocks only the hull; Review says so and keeps Create on', async (t) => {
  const w = await avatarAtAzbel();
  if (w === null) { t.skip('no industry-wasm dist'); return; }
  try {
    const plan = w.mainPlan();
    const blocked = plan.warnings?.filter((x) => x.severity === 'blocking') ?? [];
    assert.equal(blocked.length, 1, JSON.stringify(plan.warnings));
    assert.equal(blocked[0]!.node, '11567:1', 'the hull node blocks');
    assert.equal(blocked[0]!.code, 'supercap_requires_sotiyo');
    assert.ok(plan.totals.jobs > 0, 'component jobs are planned');
    assert.ok(plan.jobs.every((j) => j.typeId !== 11567), 'the hull has no job');
    const m = byT(w.root, 'blocked-step');
    assert.equal(m.length, 1);
    assert.match(text(m[0]!), /^Hull assembly \(Avatar\) is blocked/);
    assert.equal(one(w.root, 'create').getAttribute('disabled'), null, 'Create is on');
    assert.equal(text(one(w.root, 'partial-plan')), PARTS_LINE);
  } finally { w.dispose(); }
});

test('real engine: with only the Azbel, Review draws one blocked-step per stage and code of the plan, not one per node', async (t) => {
  const w = await avatarAtAzbel(false);
  if (w === null) { t.skip('no industry-wasm dist'); return; }
  try {
    const plan = w.mainPlan();
    const blocked = plan.warnings?.filter((x) => x.severity === 'blocking') ?? [];
    const rx = blocked.filter((x) => x.code === 'facility_activity_unsupported');
    assert.ok(rx.length > 1, `many reaction nodes block: ${blocked.length}`);
    assert.equal(blocked.filter((x) => x.code === 'supercap_requires_sotiyo').length, 1);
    const m = byT(w.root, 'blocked-step').map(text);
    assert.equal(m.length, 2, m.join(' | '));
    const reactions = m.find((x) => x.startsWith('Reactions'))!;
    assert.match(reactions, new RegExp(`^Reactions \\(.+ and ${rx.length - 1} more\\) is blocked`));
    assert.ok(m.some((x) => /^Hull assembly \(Avatar\) is blocked/.test(x)));
    assert.equal(one(w.root, 'create').getAttribute('disabled'), null, 'Create is on: the parts have jobs');
  } finally { w.dispose(); }
});

test('real engine: Create on the Avatar plan makes a project that goes through Track; the input jobs are kept and the buy list holds their inputs', async (t) => {
  const w = await avatarAtAzbel();
  if (w === null) { t.skip('no industry-wasm dist'); return; }
  try {
    await click(one(w.root, 'create'));
    await until(() => w.creates.length === 1 && w.store.getProjectIndex().length === 1, 'the project to be created');
    const idx = w.store.getProjectIndex();
    assert.equal(idx.length, 1);
    const rev = w.store.getRev(idx[0]!.id, 1)!;
    const live = { ...w.creates[0]!.live, stockAsOf: NOW, jobsAsOf: NOW, jobs: [] };
    const out = await w.real.track(buildTrackInput(rev, [], live)) as Record<string, unknown>;
    const wiz = w.mainPlan();
    const o = out as { jobs: Array<{ id: string }>; plan: PlanAnswer };
    type J = { id: string; inputs: Array<{ typeId: number }>; outputs: Array<{ typeId: number }> };
    const pj = o.plan.jobs as unknown as J[];
    // The jobs that feed the blocked hull: the nodes whose type is an input of the hull's recipe (activity 1) and that have jobs. A part the hull and a
    // component both consume has a Need from the component, so a "no job needs it" rule would miss it.
    const hull = o.plan.nodes.find((n) => n.typeId === 11567)!;
    assert.equal(hull.key, '11567:1');
    const recipe = await w.real.recipe({ typeId: 11567 }) as { activities: Array<{ activity: number; inputs: Array<{ typeId: number }> }> };
    const hullInputs = new Set(recipe.activities.filter((a) => a.activity === 1).flatMap((a) => a.inputs.map((i) => i.typeId)));
    assert.ok(hullInputs.size > 0, 'the hull recipe has inputs');
    const feedIds = new Set(o.plan.nodes.filter((n) => hullInputs.has(n.typeId) && n.jobIds.length > 0).flatMap((n) => n.jobIds));
    const feedingHull = o.plan.jobs.filter((j) => feedIds.has(j.id));
    assert.ok(feedingHull.length > 0, 'some jobs feed the hull');
    // The older rule (jobs of nodes no job needs) must agree: its set is inside the recipe-based one.
    const needed = new Set(o.plan.jobs.flatMap((j) => (j.needs ?? []).map((n) => n.node)));
    const oldIds = new Set(o.plan.nodes.filter((n) => n.jobIds.length > 0 && !needed.has(n.key)).flatMap((n) => n.jobIds));
    for (const id of oldIds) assert.ok(feedIds.has(id), `the no-job-needs rule picks ${id}, which the recipe rule misses`);
    const kept = new Set(o.jobs.map((j) => j.id));
    for (const j of feedingHull) assert.ok(kept.has(j.id), `Track keeps hull-feeding job ${j.id}`);
    assert.equal(o.jobs.length, pj.length, 'Track drops no job');
    assert.deepEqual(pj.map((j) => j.id), wiz.jobs.map((j) => j.id), 'the stored plan has the wizard plan jobs');
    const bl = (o.plan.warnings ?? []).filter((x) => x.severity === 'blocking');
    assert.equal(bl.length, 1, JSON.stringify(o.plan.warnings));
    assert.equal(bl[0]!.node, '11567:1');
    assert.equal(bl[0]!.code, 'supercap_requires_sotiyo');
    const made = new Set(pj.flatMap((j) => j.outputs.map((x) => x.typeId)));
    const leaves = [...new Set(pj.flatMap((j) => j.inputs.map((x) => x.typeId)))].filter((t) => !made.has(t));
    const buy = new Set((o.plan.buyList ?? []).map((x) => x.typeId));
    assert.ok(leaves.length > 0);
    for (const t of leaves) assert.ok(buy.has(t), `the buy list holds type ${t}, an input of a component job`);
  } finally { w.dispose(); }
});

test('real engine: an Avatar planned in passes at a 7 d cap has no job over 7 d unless one run alone exceeds it', { timeout: 900_000 }, async (t) => {
  const w = await avatarAtAzbel();
  if (w === null) { t.skip('no industry-wasm dist'); return; }
  try {
    const CAP = 7 * 86400;
    const call = w.mainCall();
    const out = await runPasses(async (inp: Record<string, unknown>) => {
      const a = await w.real.plan({ ...call, ...('input' in call ? { input: inp } : inp) } as never) as PlanAnswer;
      return { result: a, notes: [] } as never;
    }, ('input' in call ? call.input : call) as Record<string, unknown>, CAP);
    const jobs = (out.result as unknown as { result: PlanAnswer }).result.jobs as unknown as Array<{ seconds: number; runs?: number }>;
    assert.ok(jobs.length > 0);
    for (const j of jobs) {
      const one = (j.runs ?? 1) <= 1;
      assert.ok(j.seconds <= CAP || one, `a job of ${j.seconds} s over the cap with ${j.runs} runs`);
    }
  } finally { w.dispose(); }
});

test('real engine: a cold Avatar with Home and haul reads every volume it needs from the engine, no /universe/types call', async (t) => {
  const w = await avatarAtAzbel();
  if (w === null) { t.skip('no industry-wasm dist'); return; }
  try {
    const plan = w.mainPlan();
    const formulas: number[] = [];
    for (const n of plan.nodes.filter((x) => x.kind === 'reaction')) {
      const r = (await w.real.recipe({ typeId: n.typeId })) as { activities?: Array<{ activity?: number; blueprintId?: number }> };
      const id = r.activities?.find((x) => x.activity === 11)?.blueprintId;
      if (typeof id === 'number') formulas.push(id);
    }
    const ids = [...new Set([...(plan.buyList ?? []).map((b) => b.typeId), ...formulas])];
    assert.ok((plan.buyList ?? []).length > 10 && formulas.length > 20, `buy ${plan.buyList?.length}, formulas ${formulas.length}`);
    resetVolumesForTests();
    const calls: string[] = [];
    const gateway = { get: async (_lane: number, p: { path: string }) => { calls.push(p.path); throw new Error('no ESI in this test'); } };
    const engine = async (typeIds: readonly number[]): Promise<ReadonlyMap<number, number>> => {
      const a = (await w.real.volumes({ typeIds: [...typeIds] })) as { volumes: Array<{ typeId: number; volumeE4: number }> };
      return new Map(a.volumes.map((v) => [v.typeId, v.volumeE4 / 10000] as const));
    };
    const got = await volumesOf(gateway as never, ids, 90000001, engine);
    assert.deepEqual(calls, [], 'no /universe/types call');
    assert.deepEqual([...got].filter(([, v]) => typeof v !== 'number'), []);
  } finally { w.dispose(); resetVolumesForTests(); }
});
