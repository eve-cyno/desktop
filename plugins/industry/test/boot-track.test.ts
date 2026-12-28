// Boot wiring, end to end on a fake host: boot(host, root) with a store that holds an early project (a revision with no basis) and an
// engine with Plan and Track. The runner starts at boot and re-baselines the project; the card gets its summary; the Jobs view shows the
// re-baseline notice and the engine/SDE offer, and an ask answered there writes the job_linked fact; the project then shows on
// the Active tab with a Today row; a job that turns ready between two runs notifies once through the host's notifications namespace; a
// facility profile edit raises the Re-plan prompt in Build; the Tree names the higher-priority project that holds some of its stock.
// Asserts compare strings and attribute values only: never a DOM node with deepEqual (cyclic nodes, the 2026-10-30 OOM).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult, EveCyno } from '@eve-cyno/plugin-api';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeClock } from './fakes/esi.js';
import { FakeStorage } from './fakes/storage.js';
import { FakeAssets, bareJob, stockRow } from './fakes/assets.js';
import { P, pid } from './fakes/runner.js';
import { createHash } from 'node:crypto';
import { engineHelper } from './fakes/oracle.js';
import { boot } from '../src/boot.js';
import type { BootOptions } from '../src/boot.js';
import { TIME_SKILLS } from '../src/plan/skills.js';
import type { Skills } from '../src/plan/skills.js';
import { ENCRYPTION_IDS, SCIENCE_IDS } from '../src/plan/invention-skills.js';
import type { Digest } from '../src/plan/canonical.js';
import { inputsHash } from '../src/plan/canonical.js';
import { UNNAMED_PILOTS, UNREAD_PILOT } from '../src/track/replan.js';
import { reservedWire } from '../src/track/reserve.js';
import { Store } from '../src/store/store.js';
import type { ProjectEntry, Revision } from '../src/store/schema.js';
import type { TrackInput } from '../src/track/input.js';
import type { ShellDeps } from '../src/ui/shell.js';
import { wizardCreate } from '../src/project/create.js';
import { ZERO_SKILLS } from '../src/ui/wizard-steps.js';

const A = pid(0xa);
const F1 = pid(0xf1);
const B = pid(0xb);
const ESI_JOB = 9_000_001;
const T0 = Date.parse('2026-12-05T10:00:00Z');

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const flush = async (n = 6): Promise<void> => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const fieldInput = (root: El, id: string): El => byT(root, 'field').find((f) => f.getAttribute('data-id') === id)!.all().find((k) => k.tag === 'input')!;
const type = (root: El, id: string, v: string): void => { const i = fieldInput(root, id); i.value = v; i.fire('change'); };

/** Project B's input asks for two Rifters; its Track keeps 40 Tritanium at P open (TrackInput carries no project id). */
const holds = (input: Record<string, unknown>): boolean => (input.targets as { quantity: number }[] | undefined)?.[0]?.quantity === 2;

/** The engine: the facility catalog, plus Plan (named nodes, two jobs) and Track (job states from `states`, one ask, one next step). */
function engine(states: Map<string, string>, engineVersion = '2.2.0', assistCalls?: unknown[], planCalls?: Record<string, unknown>[]) {
  const nodes = [{ typeId: 34, name: 'Tritanium', key: '34:0' }, { typeId: 35, name: 'Pyerite', key: '35:0' }, { typeId: 1001, name: 'Rifter', key: '1001:1' }];
  const jobs = [{ id: 'j1', typeId: 1001 }, { id: 'j2', typeId: 35 }];
  return {
    async catalog() { return { structures: [{ typeId: 35827, name: 'Sotiyo', group: 1404, rigSize: 4, materialE4: 9900, costE4: 9500, timeE4: 7000, reactionTimeE4: 10000 }], filters: [] }; },
    async facilityTerms() { return { rows: [] }; },
    async search() { return []; },
    async recipe(p: { typeId: number }) { return { typeId: p.typeId, name: p.typeId === 1001 ? 'Rifter' : `Type ${p.typeId}`, blueprint: false, marketOnly: true, activities: [] }; },
    async plan(p: Record<string, unknown>) {
      planCalls?.push(p);
      return { engineVersion, sdeBuild: '3700000_20261201', frozen: {}, stockTaken: [], carried: {}, nodes, jobs, wip: p.wip, totals: { incomplete: false, cost: { total: 90 } } };
    },
    ...(assistCalls === undefined ? {} : { async assist(p: unknown) {
      assistCalls.push(p);
      return { engineVersion, finish: 7200, finishAll: 7200, finishSingle: 7200, finishChange: 0, proposals: [], unplaced: [], warnings: [] };
    } }),
    async track(p: unknown) {
      const ti = p as TrackInput;
      const linked = (ti.facts ?? []).some((f) => (f as { kind?: string }).kind === 'job_linked');
      return {
        claimsOpen: holds(ti.input) ? [{ typeId: 34, place: P, quantity: 40 }] : ti.revision.basis?.claims ?? [], plan: { jobs, nodes },
        jobs: jobs.map((j) => ({ id: j.id, state: states.get(j.id) ?? 'planned', short: [] })),
        record: [], ask: linked ? [] : [{ jobKey: 'j1', reason: 'several', candidates: [ESI_JOB] }],
        next: [{ kind: 'deliver', jobIds: ['j1'], typeId: 1001, quantity: 1 }], warnings: [], drift: [], replanBase: { stock: {}, stockPlaces: [], wip: {}, rows: {}, facts: [] }, schedule: { makespan: 3600 },
      };
    },
  };
}

/** A store holding one early project: revision 1 with no basis, planned with engine 2.0.0, its plan using facility profile F1. */
async function m6(storage: FakeStorage, holder = false, extra: { input?: Record<string, unknown>; assume?: Revision['assume'] } = {}): Promise<void> {
  const store = await Store.open(storage, { now: () => T0 });
  await store.putFacility({ id: F1, label: 'Home Sotiyo', kind: 'structure', structureTypeId: 35827, systemId: 30000142, security: 'null', rigTypeIds: [], source: { label: 'user', systemId: 'user', structureTypeId: 'user' } });
  const input: Record<string, unknown> = {
    targets: [{ typeId: 1001, quantity: 1 }], stockPlaces: [P], reserve: { reserve: true },
    facilities: { [F1]: { structureTypeId: 35827, rigTypeIds: [], security: 'null', systemId: 30000142 } }, assign: { manufacturing: F1 }, ...extra.input,
  };
  const rev: Revision = { id: A, rev: 1, ...(extra.assume === undefined ? {} : { assume: extra.assume }), baseRev: null, createdAt: T0 - 86_400_000, sdeBuild: '3682781_20261110', engineVersion: '2.0.0', basis: null, inputsHash: await inputsHash(input, null), input };
  const entry: ProjectEntry = { id: A, name: 'Rifter run', status: 'active', priority: 0, headRev: 1, createdAt: new Date(T0 - 86_400_000).toISOString(), summary: { derived: true, asOf: new Date(T0 - 86_400_000).toISOString(), stages: [] } };
  await store.createProject(entry, rev);
  if (!holder) return;
  // An older project (so it runs first and reserves first) whose Track keeps 40 Tritanium at P open.
  const bAt = T0 - 2 * 86_400_000;
  const bInput = { ...input, targets: [{ typeId: 1001, quantity: 2 }] };
  await store.createProject(
    { ...entry, id: B, name: 'Hull stock', createdAt: new Date(bAt).toISOString() },
    { ...rev, id: B, createdAt: bAt, input: bInput, inputsHash: await inputsHash(bInput, null) },
  );
}

// The waits below count setImmediate turns and fake-clock ticks. crypto.subtle.digest (the default revision hash) settles on the libuv
// thread pool, so under load a rebaseline or a recompute could still be hashing when the turns ran out. The same SHA-256,
// computed in line, settles as a microtask.
const digest: Digest = (b) => {
  const h = createHash('sha256').update(b).digest();
  return Promise.resolve(h.buffer.slice(h.byteOffset, h.byteOffset + h.byteLength) as ArrayBuffer);
};

async function rig(o: { unread?: number[]; m6?: { input?: Record<string, unknown>; assume?: Revision['assume'] }; defaults?: boolean; storage?: FakeStorage; engineVersion?: string; holder?: boolean; assistCalls?: unknown[]; planCalls?: Record<string, unknown>[]; wizardKit?: ShellDeps['wizardKit']; assist?: boolean; people?: { id: number; name: string }[]; engine?: BootOptions['engine']; skills?: { skill_id: number; active_skill_level: number }[] } = {}) {
  (globalThis as { document: unknown }).document = doc;
  const storage = o.storage ?? new FakeStorage();
  if (o.storage === undefined) await m6(storage, o.holder, o.m6);
  if (o.defaults === true) {
    // The plugin's own defaults: side sell, hauling, and a Home, so copyFor has every price part.
    const st = await Store.open(storage, { now: () => T0 });
    await st.setSettings({ ...st.getSettings(), defaults: { side: 'sell', haul: { rateH: 100_000, feeE4: 100, maxM3E4: 3_000_000, minRewardH: 5_000 }, slotLimits: { '90000001': { manufacturing: 9 } } } });
    await st.setMarket({ v: 1, kind: 'hub', hub: 'amarr' } as never);
  }
  if (o.assist === true) { const st = await Store.open(storage, { now: () => T0 }); await st.setSettings({ ...st.getSettings(), assist: true }); }
  const clock = new FakeClock(T0);
  const fake = new FakeAssets();
  fake.asOf = T0;
  fake.stock = [stockRow(34, P, 100), stockRow(35, P, 5)];
  fake.places = [{ placeId: P, name: 'Jita IV - Moon 4', systemId: 30000142, kind: 'station', holderKinds: ['char'] }];
  fake.jobs = [bareJob(ESI_JOB, { productTypeId: 1001, runs: 1, endAt: T0 + 3_600_000 })];
  const shown: { title: string; body?: string }[] = [];
  const res = (body: unknown): EsiResult => ({ status: 200, body, pages: 1, lastModified: null, etag: null } as unknown as EsiResult);
  const host = {
    storage,
    characters: { list: async () => (o.people ?? [{ id: 90000001, name: 'Pilot' }]) },
    esi: { get: async (p: EsiGetParams): Promise<EsiResult> => (o.unread ?? []).some((id) => p.path.includes(`/${id}/skills`)) ? Promise.reject(new Error('expired')) : res(p.path.endsWith('/skills') ? { skills: o.skills ?? [{ skill_id: 3380, active_skill_level: 5 }] } : []) },
    services: { call: fake.call },
    // Strict like host/src/hostapi/methods.ts notifications.show: an unknown severity is bad_params.
    notifications: {
      show: (p: { title: string; body?: string; severity?: string }) => {
        if (p.severity !== undefined && !['normal', 'attention', 'alert'].includes(p.severity)) return Promise.reject(Object.assign(new Error('severity must be normal, attention or alert'), { code: 'bad_params' }));
        shown.push(p); return Promise.resolve({ id: String(shown.length) });
      },
    },
  } as unknown as EveCyno;
  const states = new Map<string, string>([['j1', 'running']]);
  const root = doc.createElement('div'); root.setAttribute('id', 'in-root');
  const legal = doc.createElement('footer'); legal.setAttribute('data-t', 'fc-disclaimer'); root.append(legal);
  const b = boot(host, root as unknown as HTMLElement, { engine: o.engine ?? engine(states, o.engineVersion, o.assistCalls, o.planCalls), ...(o.wizardKit ? { wizardKit: o.wizardKit } : {}), clock, timer: clock, digest });
  await b.ready;
  return { b, root, clock, fake, shown, states, storage };
}

/** Lets the boot-time run finish: the ESI lane is paced on the fake clock, so the clock moves a second at a time (far below the tick). */
async function untilRun(r: Awaited<ReturnType<typeof rig>>): Promise<void> {
  for (let i = 0; i < 30 && r.b.track.session()?.runner.latest(A) === undefined; i++) { await r.clock.advance(1_000); await flush(); }
  assert.ok(r.b.track.session()?.runner.latest(A) !== undefined, 'the runner ran at boot');
  await flush();
}

test('IND-M7 boot: the runner starts at boot, re-baselines the M6 project and the card shows the summary of its answer', async () => {
  const r = await rig();
  one(r.root, 'tab-planned').fire('click');
  assert.equal(byT(r.root, 'card-progress').length, 0, 'no progress before the first run');
  await untilRun(r);
  // No click after the run: the card redraws because the run's listener refreshed Projects.
  one(r.root, 'card-progress');
  const s = r.b.track.session()!;
  const last = s.runner.latest(A)!;
  assert.ok(last.ok, last.ok ? '' : last.error);
  const saved = await Store.open(r.storage, { now: () => T0 });
  const entry = saved.getProjectIndex().find((e) => e.id === A)!;
  assert.equal(entry.headRev, 2, 'the M6 revision was re-baselined into revision 2');
  assert.notEqual(saved.getRev(A, 2)?.basis ?? null, null);
  one(r.root, 'tab-planned').fire('click');
  one(r.root, 'card-progress');
  assert.match(one(r.root, 'project-card').textContent, /0 of 2 jobs delivered/);
});

test('IND-STEP0 boot: the Defaults panel mounts on the Projects page next to notifications', async () => {
  const r = await rig();
  await untilRun(r);
  const bar = byT(r.root, 'defaults-open');
  assert.equal(bar.length, 1, 'a Defaults button in the bar');
  assert.equal(byT(r.root, 'defaults-settings').length, 0, 'closed at first');
  bar[0]!.fire('click');
  one(r.root, 'defaults-settings');
  assert.deepEqual(one(r.root, 'defaults-side').kids.map((b) => b.textContent), ['Jita sell', 'Jita buy']);
  assert.equal(byT(r.root, 'slot-cell').length, 3, 'three cells for the one pilot');
  assert.deepEqual(byT(r.root, 'slot-cell').map((c) => c.getAttribute('aria-label')), ['Pilot Manufacturing', 'Pilot Science', 'Pilot Reactions']);
  one(r.root, 'my-market');
  byT(r.root, 'defaults-open')[0]!.fire('click');
  assert.equal(byT(r.root, 'defaults-settings').length, 0, 'closed again');
});

test('IND-STEP0 boot: the Defaults slot rows follow the roster when the host list changes', async () => {
  const people: { id: number; name: string }[] = [];
  const r = await rig({ people });
  await untilRun(r);
  byT(r.root, 'defaults-open')[0]!.fire('click');
  assert.equal(byT(r.root, 'slot-cell').length, 0, 'no pilot at boot, no cells');
  people.push({ id: 90000002, name: 'Pilot B' });
  one(r.root, 'my-market').fire('focus');
  await flush(10);
  one(r.root, 'defaults-side').kids[0]!.fire('click');
  await flush(10);
  assert.deepEqual(byT(r.root, 'slot-cell').map((c) => c.getAttribute('aria-label')), ['Pilot B Manufacturing', 'Pilot B Science', 'Pilot B Reactions']);
});

test('IND-M7 boot: Jobs shows the re-baseline notice; an ask answered there writes job_linked, then Today has a row', async () => {
  const r = await rig();
  await untilRun(r);
  const s = r.b.track.session()!;
  r.b.track.openJobs(A);
  await flush();
  one(r.root, 'rebaseline-notice');
  // The page opens on Slots; the asks are in the Jobs view.
  byT(r.root, 'view-tab').find((x) => x.getAttribute('data-id') === 'jobs')!.fire('click');
  one(r.root, 'job-ask').fire('click');
  one(r.root, 'ask-dialog');
  byT(r.root, 'job-confirm').find((x) => x.getAttribute('data-id') === String(ESI_JOB))!.fire('click');
  await flush(10);
  const saved = await Store.open(r.storage, { now: () => T0 });
  assert.ok(saved.getFacts(A).some((f) => (f as { kind?: string }).kind === 'job_linked'), 'the answer wrote job_linked');
  assert.ok(s.runner.latest(A) !== undefined);
  one(r.root, 'back').fire('click');
  await flush();
  one(r.root, 'tab-active').fire('click');
  assert.equal(byT(r.root, 'project-card').length, 1, 'active once a job is linked');
  assert.ok(byT(r.root, 'today-row').length >= 1, 'the Today panel lists the next step');
});

test('IND-M7 boot: a job that turns ready between two runs notifies once, by name; the first run never does', async () => {
  const r = await rig();
  await untilRun(r);
  const s = r.b.track.session()!;
  assert.equal(r.shown.length, 0);
  r.states.set('j1', 'ready');
  await s.runner.runOnce();
  await s.runner.runOnce();
  assert.deepEqual(r.shown.map((x) => x.title), ['Ready to deliver: Rifter (Rifter run)']);
});

test('IND-M7 boot: a facility profile edit in Facilities raises the Re-plan prompt in Build, with its reason', async () => {
  const r = await rig();
  await untilRun(r);
  one(r.root, 'nav-facilities').fire('click');
  await flush();
  byT(r.root, 'profile-row').find((x) => x.getAttribute('data-id') === F1)!.fire('click');
  await flush();
  type(r.root, 'label', 'Home Sotiyo 2');
  one(r.root, 'save').fire('click');
  await flush();
  r.b.track.openBuild(A);
  await flush();
  assert.match(one(r.root, 'replan-prompt').textContent, /The facility "Home Sotiyo 2" changed since revision 2 was planned\./);
});

test('IND-M7 boot: Q3, a newer engine at the next start shows the offer naming both versions; Recompute plan writes the next revision', async () => {
  const first = await rig();
  await untilRun(first);
  const r = await rig({ storage: first.storage, engineVersion: '2.3.0' });
  await untilRun(r);
  r.b.track.openJobs(A);
  await flush();
  assert.equal(one(r.root, 'recompute-versions').textContent, 'Calculations 2.2.0 → 2.3.0 · Game data 3700000 → 3700000');
  assert.equal(byT(r.root, 'rebaseline-notice').length, 0, 'revision 2 already has a basis: no re-baseline');
  one(r.root, 'recompute').fire('click');
  await flush(20);
  const saved = await Store.open(r.storage, { now: () => T0 });
  assert.equal(saved.getProjectIndex().find((e) => e.id === A)!.headRev, 3);
  assert.equal(saved.getRev(A, 3)?.engineVersion, '2.3.0');
  assert.equal(byT(r.root, 'recompute-offer').length, 0, 'the offer goes once the head has the current versions');
});

test('IND-M7 boot: Tree marks the stock a higher-priority project holds, by name', async () => {
  const r = await rig({ holder: true });
  await untilRun(r);
  r.b.track.openTree(A);
  await flush();
  const notes = byT(r.root, 'row-note').map((x) => x.textContent);
  assert.ok(notes.some((t) => /40 set aside for Hull stock \(higher priority\)\./.test(t)), notes.join(' | '));
});

test('IND-M7 boot: the project sub-nav switches Build to Jobs, Tree and Materials for the same project, and Back still returns to Projects', async () => {
  const r = await rig();
  await untilRun(r);
  one(r.root, 'tab-planned').fire('click');
  one(r.root, 'card-title').fire('click');
  await flush();
  const sel = (): string[] => byT(r.root, 'proj-nav-build').concat(byT(r.root, 'proj-nav-jobs'), byT(r.root, 'proj-nav-tree'), byT(r.root, 'proj-nav-materials')).map((b) => `${b.getAttribute('data-t')}=${b.getAttribute('aria-selected')}`);
  assert.deepEqual(sel(), ['proj-nav-build=true', 'proj-nav-jobs=false', 'proj-nav-tree=false', 'proj-nav-materials=false']);
  assert.equal(one(r.root, 'proj-nav').getAttribute('role'), 'tablist');
  assert.equal(byT(r.root, 'build-head').length, 1);
  one(r.root, 'proj-nav-jobs').fire('click');
  await flush();
  assert.equal(byT(r.root, 'job-head').length, 1, 'Jobs mounted');
  assert.equal(byT(r.root, 'build-head').length, 0, 'Build is gone');
  assert.deepEqual(sel(), ['proj-nav-build=false', 'proj-nav-jobs=true', 'proj-nav-tree=false', 'proj-nav-materials=false']);
  one(r.root, 'proj-nav-tree').fire('click');
  await flush();
  assert.equal(byT(r.root, 'tree-head').length, 1, 'Tree mounted');
  assert.match(one(r.root, 'tree-head').textContent, /Rifter run/, 'the same project');
  one(r.root, 'proj-nav-materials').fire('click');
  await flush();
  assert.equal(byT(r.root, 'mat-head').length, 1, 'Materials mounted');
  one(r.root, 'proj-nav-build').fire('click');
  await flush();
  assert.equal(byT(r.root, 'build-head').length, 1, 'back to Build');
  one(r.root, 'back').fire('click');
  await flush();
  assert.equal(one(r.root, 'nav-projects').getAttribute('aria-selected'), 'true', 'Back returns to Projects, not to the previous page');
  assert.equal(byT(r.root, 'proj-nav').length, 0);
});

test('IND-M7 boot: the re-baseline notice outlives later runs until a page has shown it, then it is gone', async () => {
  const r = await rig();
  await untilRun(r);
  const s = r.b.track.session()!;
  await s.runner.runOnce();
  await s.runner.runOnce();
  r.b.track.openJobs(A);
  await flush();
  one(r.root, 'rebaseline-notice');
  await s.runner.runOnce();
  await flush();
  one(r.root, 'rebaseline-notice');
  one(r.root, 'back').fire('click');
  await flush();
  await s.runner.runOnce();
  r.b.track.openBuild(A);
  await flush();
  assert.equal(byT(r.root, 'rebaseline-notice').length, 0, 'shown once, then cleared');
});

test('IND-M7 boot: the first run after the Q4 re-baseline raises no notification', async () => {
  const r = await rig();
  r.states.set('j1', 'ready');
  await untilRun(r);
  const s = r.b.track.session()!;
  await s.runner.runOnce();
  assert.equal(r.shown.length, 0, 'the baseline run and the run after it are quiet');
});

test('IND-M7 boot: Back on a page reached by the sub-nav from Tree -> Show in Materials goes to Projects, not to Tree', async () => {
  const r = await rig();
  await untilRun(r);
  r.b.track.openTree(A);
  await flush();
  byT(r.root, 'tree-row')[0]!.fire('click', {});
  one(r.root, 'detail-materials').fire('click');
  await flush();
  one(r.root, 'proj-nav-build').fire('click');
  await flush();
  one(r.root, 'back').fire('click');
  await flush();
  assert.equal(byT(r.root, 'tree-list').length, 0, 'not the Tree');
  assert.equal(byT(r.root, 'project-card').length + byT(r.root, 'tab-planned').length > 0, true, 'Projects');
});

test('IND-M8 boot: assist off computes nothing; on, the session asks the engine over the plugin characters', async () => {
  const off: unknown[] = [];
  const a = await rig({ assistCalls: off });
  await untilRun(a);
  assert.equal(await a.b.track.session()!.proposals(A), null, 'assist is off by default');
  assert.equal(off.length, 0);
  const calls: unknown[] = [];
  const r = await rig({ assistCalls: calls, assist: true });
  await untilRun(r);
  const res = await r.b.track.session()!.proposals(A);
  assert.ok(res !== null && res !== undefined && !('error' in res), JSON.stringify(res));
  assert.equal(calls.length, 1, 'one Assist call');
  const chars = (calls[0] as { characters?: { characterId: number }[] }).characters ?? [];
  assert.deepEqual(chars.map((c) => c.characterId), [90000001]);
});

// ---- The project sub-nav has Prices; the page re-prices the project through the session.
async function pricesPage(): Promise<Awaited<ReturnType<typeof rig>>> {
  const r = await rig();
  await untilRun(r);
  one(r.root, 'tab-planned').fire('click');
  one(r.root, 'card-title').fire('click');
  await flush();
  one(r.root, 'proj-nav-prices').fire('click');
  await flush();
  return r;
}
const headRev = async (r: Awaited<ReturnType<typeof rig>>): Promise<number> => (await Store.open(r.storage, { now: () => T0 })).getProjectIndex().find((e) => e.id === A)!.headRev;

test('N1 boot: the project nav shows Prices last and selecting it mounts the Prices page with the basis picker, the header and Back', async () => {
  const r = await rig();
  await untilRun(r);
  one(r.root, 'tab-planned').fire('click');
  one(r.root, 'card-title').fire('click');
  await flush();
  assert.deepEqual(byT(one(r.root, 'proj-nav'), 'proj-nav-prices').map((b) => `${b.textContent}=${b.getAttribute('aria-selected')}`), ['Prices=false']);
  one(r.root, 'proj-nav-prices').fire('click');
  await flush();
  assert.equal(one(r.root, 'price-basis-pick').value, 'sell');
  assert.equal(one(r.root, 'proj-nav-prices').getAttribute('aria-selected'), 'true');
  assert.equal(one(r.root, 'proj-nav-build').getAttribute('aria-selected'), 'false');
  assert.equal(byT(r.root, 'prices-panel').length, 1);
  assert.equal(byT(r.root, 'build-head').length, 0, 'Build is gone');
  assert.match(one(r.root, 'bar').textContent, /Industry\s*Prices/);
  one(r.root, 'proj-nav-jobs').fire('click');
  await flush();
  assert.equal(byT(r.root, 'job-head').length, 1, 'the nav leads on to another page');
  one(r.root, 'proj-nav-prices').fire('click');
  await flush();
  one(r.root, 'back').fire('click');
  await flush();
  assert.equal(one(r.root, 'nav-projects').getAttribute('aria-selected'), 'true', 'Back returns to Projects');
});

test('N1 boot: changing the picker opens the dialog in the overlay over the dimmed page; Re-price writes revision n+1 with the basis', async () => {
  const r = await pricesPage();
  const before = await headRev(r);
  const ranBefore = r.b.track.session()!.runner.latest(A);
  const sel = one(r.root, 'price-basis-pick');
  sel.value = 'buy';
  sel.fire('change');
  await flush();
  const dlg = one(r.root, 'reprice-dialog');
  assert.equal(dlg.getAttribute('role'), 'dialog');
  assert.equal(dlg.parent!.className, 'in-ovl', 'the dialog is a child of the overlay');
  const under = dlg.parent!.kids.find((k) => k !== dlg)!;
  assert.equal(under.className, 'in-ovl-under');
  assert.equal(under.getAttribute('aria-hidden'), 'true');
  assert.notEqual(under.getAttribute('inert'), null);
  assert.ok(under.all().some((k) => k.getAttribute('data-t') === 'proj-nav'), 'the nav is under the overlay');
  assert.ok(under.all().some((k) => k.getAttribute('data-t') === 'prices-panel'), 'the panel is under the overlay');
  assert.equal(await headRev(r), before, 'asking writes nothing');
  one(r.root, 'reprice-confirm').fire('click');
  await flush(20);
  const saved = await Store.open(r.storage, { now: () => T0 });
  assert.equal(saved.getProjectIndex().find((e) => e.id === A)!.headRev, before + 1);
  assert.equal(JSON.stringify(saved.getRev(A, before + 1)!.input.priceBasis), JSON.stringify({ v: 1, side: 'buy', hub: 'jita' }));
  assert.equal(byT(r.root, 'reprice-dialog').length, 0, 'the dialog is gone');
  assert.ok(r.b.track.session()!.runner.latest(A) !== ranBefore, 'the tracker ran again so the cards show the new cost');
  assert.equal(one(r.root, 'price-basis-pick').value, 'buy');
  assert.equal(one(r.root, 'proj-nav').parent!.className, '', 'the page is no longer dimmed');
});

test('N1 boot: Cancel writes nothing and puts the picker back', async () => {
  const r = await pricesPage();
  const before = await headRev(r);
  const sel = one(r.root, 'price-basis-pick');
  sel.value = 'buy';
  sel.fire('change');
  await flush();
  one(r.root, 'reprice-cancel').fire('click');
  await flush(20);
  assert.equal(byT(r.root, 'reprice-dialog').length, 0);
  assert.equal(one(r.root, 'price-basis-pick').value, 'sell');
  assert.equal(await headRev(r), before, 'revision unchanged');
});

// ---- "Use my defaults" on an old project, end to end on the real store.
const OLD_ASSUME = { longestJobS: 86_400, fromSlots: false, slotLimits: { '90000001': { manufacturing: 2 } } };
async function oldProject(priceBasis: unknown): Promise<Awaited<ReturnType<typeof rig>>> {
  const r = await rig({ defaults: true, m6: { input: priceBasis === undefined ? {} : { priceBasis }, assume: OLD_ASSUME as never } });
  await untilRun(r);
  one(r.root, 'tab-planned').fire('click');
  one(r.root, 'card-title').fire('click');
  await flush();
  one(r.root, 'proj-nav-prices').fire('click');
  await flush();
  return r;
}
const headOf = async (r: Awaited<ReturnType<typeof rig>>): Promise<Revision> => {
  const st = await Store.open(r.storage, { now: () => T0 });
  return st.getRev(A, st.getProjectIndex().find((e) => e.id === A)!.headRev)!;
};

test('T14 boot: Use my defaults writes a v2 basis and leaves assume unchanged', async () => {
  const r = await oldProject({ v: 1, side: 'buy', hub: 'jita' });
  const old = await headOf(r);
  assert.equal(JSON.stringify(old.input.priceBasis), JSON.stringify({ v: 1, side: 'buy', hub: 'jita' }));
  assert.equal(JSON.stringify(old.assume), JSON.stringify(OLD_ASSUME), 'the old head keeps its own assume');
  one(r.root, 'use-defaults').fire('click');
  await flush(20);
  const now = await headOf(r);
  assert.equal(now.rev, old.rev + 1);
  assert.equal(JSON.stringify(now.input.priceBasis), JSON.stringify({
    v: 2, side: 'sell', hub: 'jita', from: { side: true, home: true, haul: true }, home: { v: 1, kind: 'hub', hub: 'amarr' },
    haul: { rateH: 100_000, feeE4: 100, maxM3E4: 3_000_000, minRewardH: 5_000 },
  }), 'the defaults as a v2 basis');
  assert.equal(JSON.stringify(now.assume), JSON.stringify(old.assume), 'assume is untouched, slot limits included');
  assert.equal(byT(r.root, 'use-defaults').length, 0);
  assert.equal(byT(r.root, 'basis-change').length, 1);
});

test('T14 boot: Undo restores the exact old basis, a v1 buy head, a raw v1 sell head and an absent one', async () => {
  for (const stored of [{ v: 1, side: 'buy', hub: 'jita' }, { v: 1, side: 'sell', hub: 'jita' }, undefined]) {
    const r = await oldProject(stored);
    const old = await headOf(r);
    one(r.root, 'use-defaults').fire('click');
    await flush(20);
    one(r.root, 'change-undo').fire('click');
    await flush(20);
    const back = await headOf(r);
    assert.equal(back.rev, old.rev + 2, 'Undo adds a revision, it never rewrites one');
    assert.equal(JSON.stringify(back.input.priceBasis), JSON.stringify(stored));
    assert.equal('priceBasis' in back.input, stored !== undefined);
    assert.equal(JSON.stringify(back.assume), JSON.stringify(old.assume));
    assert.equal(byT(r.root, 'use-defaults').length, 1, 'the action shows again');
  }
});

test('IND-STEP0 T15c2 boot: the live read keeps each character\'s skill levels, so a Reset of the invention levels can read them', async () => {
  const skills = [{ skill_id: 3380, active_skill_level: 5 }, ...SCIENCE_IDS.map((id) => ({ skill_id: id, active_skill_level: 4 })), ...ENCRYPTION_IDS.map((id) => ({ skill_id: id, active_skill_level: 2 }))];
  const r = await rig({ people: [{ id: 90000001, name: 'Pilot A' }, { id: 90000002, name: 'Pilot B' }], skills });
  await untilRun(r);
  assert.deepEqual(await r.b.track.session()!.inventionDefault(A), { science1: 4, science2: 4, encryption: 2 });
});

test('boot: Re-plan names the character of a project without one only when a single character is signed in, read or not', async () => {
  const people = [{ id: 90000001, name: 'Pilot A' }, { id: 90000002, name: 'Pilot B' }];
  const planned = async (o: Parameters<typeof rig>[0]) => {
    const r = await rig({ ...o, engineVersion: '2.0.0' });
    await untilRun(r);
    const p = await r.b.track.session()!.replan(A).plan();
    assert.ok(p.ok, JSON.stringify(p));
    return { pilots: p.draft.rev.assume?.spread?.pilots, note: p.draft.spreadNote };
  };
  assert.deepEqual(await planned({ people: people.slice(0, 1) }), { pilots: [90000001], note: undefined });
  assert.deepEqual(await planned({ people }), { pilots: undefined, note: UNNAMED_PILOTS });
  assert.deepEqual(await planned({ people, unread: [90000002] }), { pilots: undefined, note: UNNAMED_PILOTS });
  assert.deepEqual(await planned({ people: people.slice(0, 1), unread: [90000001] }), { pilots: undefined, note: UNREAD_PILOT });
});

test('boot: after Recompute plan the page says why the project did not get its character, on Jobs and on Build', async () => {
  const people = [{ id: 90000001, name: 'Pilot A' }, { id: 90000002, name: 'Pilot B' }];
  for (const [o, note] of [[{ people }, UNNAMED_PILOTS], [{ people: people.slice(0, 1), unread: [90000001] }, UNREAD_PILOT], [{ people: people.slice(0, 1) }, null]] as const) {
    for (const open of ['openJobs', 'openBuild'] as const) {
      const first = await rig();
      await untilRun(first);
      const r = await rig({ people: [...o.people], ...('unread' in o ? { unread: [...o.unread] } : {}), storage: first.storage, engineVersion: '2.3.0' });
      await untilRun(r);
      r.b.track[open](A);
      await flush();
      one(r.root, 'recompute').fire('click');
      await flush(20);
      assert.equal(byT(r.root, 'recompute-offer').length, 0, 'recomputed');
      assert.deepEqual(byT(r.root, 'rebaseline-notice').map((x) => note !== null && x.textContent.includes(`${note}.`)), note === null ? [] : [true], `${open}: ${note}`);
    }
  }
});

test('IND-STEP0 Q7d2 boot: Create from the wizard plans on the free stock, the raw stock less what the other active project reserves', async () => {
  // The real wiring end to end: boot's `wizard.reserved` (boot.ts) -> the shell's kit.create deps (shell.ts) -> createFromDraft's Plan call.
  // Project B keeps 40 Tritanium at P open (see `holds`); the new draft needs the same type, and the live read holds 100 of it and 5 Pyerite.
  const planCalls: Record<string, unknown>[] = [];
  let mounted: { create: (request: never, news?: string) => Promise<string>; reserved?: unknown } | undefined;
  const kit: ShellDeps['wizardKit'] = {
    mount: ((root: HTMLElement, deps: { create: (request: never, news?: string) => Promise<string>; reserved?: unknown }) => {
      mounted = deps;
      const w = doc.createElement('div'); w.setAttribute('data-t', 'stepper');
      (root as unknown as El).replaceChildren(w);
      return { ready: Promise.resolve(), dispose: () => {} };
    }) as never,
    create: wizardCreate,
  };
  const r = await rig({ holder: true, planCalls, wizardKit: kit });
  await untilRun(r);
  const reserved = r.b.track.session()!.runner.reservedAll();
  assert.deepEqual(reservedWire(reserved), { [P]: { 34: 40 } }, 'holder B reserves 40 Tritanium at P, project A reserves nothing');
  planCalls.length = 0;
  one(r.root, 'new-project').fire('click');
  assert.equal(mounted !== undefined, true, 'the wizard opened through the shell');
  assert.equal(typeof mounted!.reserved === 'function', true, 'reserved reaches the wizard mount');
  const live = { now: T0, skills: ZERO_SKILLS, stock: [stockRow(34, P, 100), stockRow(35, P, 5)] };
  const input = { targets: [{ typeId: 1001, quantity: 1 }], stockPlaces: [P], reserve: { reserve: true } };
  const id = await mounted!.create({ name: 'Other', input, live } as never, 'with newer prices: 1 M \u2192 2 M ISK');
  const card = byT(r.root, 'project-card').find((x) => x.getAttribute('data-id') === id)!;
  assert.match(one(card, 'card-created').textContent, /^Created .* with newer prices: 1 M \u2192 2 M ISK$/, 'Projects, where Create goes back to, says it on the card of the new project');
  const frozen = planCalls.filter((c) => c.frozen !== undefined);
  assert.equal(frozen.length, 1, 'Create makes one frozen Plan call');
  const stock = (frozen[0]!.snapshots as { stock?: Record<number, Record<number, number>> }).stock;
  assert.deepEqual(stock, { [P]: { 34: 60, 35: 5 } }, 'the call carries the free stock');
  assert.equal((await Store.open(r.storage, { now: () => T0 })).getRev(id, 1) !== undefined, true, 'revision 1 is stored');
});

test('IND-FIX1 boot, real engine: Track warns of a missing skill only when the pilot lacks one, and the plan ends no later', { timeout: 300_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  type Answer = { jobs: { id: string; start: number; end: number }[]; warnings?: { code: string; typeId?: number }[] };
  const AVATAR = 11567;
  const CAPITAL = 22242;
  try {
    const catalog = (await real.catalog() as { skills: { typeId: number }[] }).skills;
    const timing = new Set(TIME_SKILLS.map(String));
    // Every skill of the Catalog, and what the hull needs besides.
    const all = [...new Set([...catalog.map((s) => s.typeId), 3380, 3388, 3402, 3403, 3409, 45746, CAPITAL, 11433, ...Array.from({ length: 15 }, (_, i) => 11441 + i), 11529, 25538, 81896])];
    for (const trained of [true, false]) {
      const plans: { params: Record<string, unknown>; answer: Answer }[] = [];
      const client = {
        catalog: (p?: unknown) => real.catalog(p), facilityTerms: (p: unknown) => real.facilityTerms(p), track: (p: unknown) => real.track(p),
        search: (p: { text: string; kind: string; limit: number }) => real.search(p), recipe: (p: { typeId: number }) => real.recipe(p),
        plan: async (p: Record<string, unknown>) => { const answer = await real.plan(p) as Answer; plans.push({ params: p, answer }); return answer; },
      } as unknown as NonNullable<BootOptions['engine']>;
      const r = await rig({
        engine: client, skills: all.filter((id) => trained || id !== CAPITAL).map((skill_id) => ({ skill_id, active_skill_level: 5 })),
        m6: { input: { targets: [{ typeId: AVATAR, quantity: 1, goal: 'build' }], assign: {}, assignmentUnit: { [`${AVATAR}:1`]: { characterId: 90000001, member: 'Pilot' } } } },
      });
      const end = Date.now() + 120_000;
      while (r.b.track.session()?.runner.latest(A) === undefined) {
        assert.ok(Date.now() < end, 'the runner ran');
        await r.clock.advance(1_000); await flush(); await new Promise((ok) => setTimeout(ok, 5));
      }
      const last = r.b.track.session()!.runner.latest(A)!;
      assert.ok(last.ok, last.ok ? '' : last.error);
      const own = plans.filter((p) => (p.params.snapshots as { skills?: unknown } | undefined)?.skills !== undefined);
      assert.ok(own.length > 0, 'a Plan call carries the pilot\'s skills');
      for (const { params, answer } of own) {
        const lacks = (answer.warnings ?? []).filter((w) => w.code === 'assignment_skills_missing').map((w) => w.typeId);
        assert.deepEqual(lacks, trained ? [] : [AVATAR], trained ? 'a trained pilot' : 'a pilot without Capital Ship Construction');
        const p = structuredClone(params) as { snapshots: { skills: Record<string, Skills> } };
        for (const sk of Object.values(p.snapshots.skills)) sk.levels = Object.fromEntries(Object.entries(sk.levels ?? {}).filter(([id]) => timing.has(id)));
        const less = await real.plan(p) as Answer;
        const endOf = (a: Answer): number => a.jobs.reduce((m, j) => Math.max(m, j.end), 0);
        assert.ok(answer.jobs.length > 0 && endOf(answer) <= endOf(less), 'the full levels never make the plan longer');
      }
    }
  } finally { real.dispose(); }
});
