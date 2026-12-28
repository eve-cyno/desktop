// The Build view on the fake DOM, from the board plugin-industry-build.html. The runner is a hand-made fake that answers a full
// ProjectRun; Assets is the fake host behind the real client. Asserts compare strings and attributes only (never a DOM node with deepEqual).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, mount } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeAssets } from './fakes/assets.js';
import { createAssetsSource } from '../src/assets/client.js';
import { mountBuild } from '../src/ui/build.js';
import type { BuildDeps } from '../src/ui/build.js';
import { REBASELINE_NOTICE } from '../src/track/rebaseline.js';
import type { ProjectRun } from '../src/track/runner.js';
import type { TrackAsk } from '../src/track/facts.js';
import type { FacilityProfile } from '../src/facilities/model.js';
import type { Fact, ProjectEntry } from '../src/store/schema.js';
import type { ReplanDraft, ReplanPlan, ReplanOpts } from '../src/track/replan.js';
import { engineHelper, oracle } from './fakes/oracle.js';
import { FakeBroker, FakeClock, settle } from './fakes/esi.js';
import { AS_OF, FakeData, OrdersBook, hubTable, order } from './fakes/data.js';
import { FakeStorage } from './fakes/storage.js';
import { EsiGateway } from '../src/prices/gateway.js';
import { PriceCache, DEPTH_REUSE_MS } from '../src/prices/cache.js';
import { StructureMarkets } from '../src/prices/structure.js';
import { Store } from '../src/store/store.js';
import type { MyMarket } from '../src/store/schema.js';
import { createTrackPages } from '../src/ui/track-pages.js';
import type { TrackPagesDeps } from '../src/ui/track-pages.js';

(globalThis as unknown as { document: unknown }).document = doc;

const NOW = 1_764_849_600_000;
const MIN = 60_000;
const PID = '01900000-0000-7000-8000-00000000000a';
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const click = (root: El, t: string, id?: string): void => {
  const x = byT(root, t).find((n) => id === undefined || n.getAttribute('data-id') === id);
  assert.ok(x, `${t} ${id ?? ''} present`);
  x.fire('click', {});
};
const text = (e: El): string => e.textContent;
const tagged = (e: El, tag: string): El[] => e.all().filter((n) => n.tag === tag);
const classed = (e: El, c: string): El[] => e.all().filter((n) => n.hasClass(c));

const NAMES: Record<number, string> = { 1: 'Capital Armor Plates', 2: 'Capital Propulsion Engine', 34: 'Tritanium', 35: 'Pyerite', 36: 'Morphite', 3: 'Capital Construction Parts' };
const PLACES: Record<number, string> = { 60003760: 'Jita 4-4', 1000: 'Home hangar' };

/** One Track answer with the five kinds in engine order. */
function result(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    engineVersion: '2.1.0', rev: 2,
    jobs: [
      { id: 'j1', state: 'ready', slack: 0 }, { id: 'j2', state: 'materials_ready', slack: 0 }, { id: 'j3', state: 'running', slack: 5 },
      { id: 'j4', state: 'delivered', slack: 0 }, { id: 'j5', state: 'delivered', slack: 0 }, { id: 'j6', state: 'blocked', slack: 0 },
    ],
    steps: [
      { kind: 'haul', step: 'haul:34:60003760:1000', typeId: 34, quantity: 1_760_000, from: 60003760, to: 1000, state: 'planned' },
      { kind: 'buy', step: 'buy:36', typeId: 36, quantity: 12_029, from: 60003760, state: 'planned', hint: 'looks_done' },
      { kind: 'buy', step: 'buy:35', typeId: 35, quantity: 100, state: 'done' },
      { kind: 'buy', step: 'buy:34', typeId: 34, quantity: 10, state: 'skipped' },
    ],
    next: [
      { kind: 'deliver', jobIds: ['j1'], typeId: 1, esiJobIds: [8841207, 8841208], slack: 0 },
      { kind: 'start', jobIds: ['j2', 'j2b'], node: 'n2', typeId: 2, runs: 40, seconds: 118_800, fee: 960_000_000, facility: 'fac-1', characterId: 91, member: 'alt1',
        materialsAt: [{ typeId: 34, place: 1000, quantity: 5000 }, { typeId: 36, place: 60003760, quantity: 4000 }], slack: 0 },
      { kind: 'haul', typeId: 34, quantity: 1_760_000, from: 60003760, to: 1000, slack: 3 },
      { kind: 'buy', typeId: 36, quantity: 12_029, from: 60003760, slack: 3 },
      { kind: 'blocked', jobIds: ['j6'], typeId: 3, reason: 'no_blueprint', action: 'buy_instead', slack: 0 },
    ],
    ask: [], insideJobs: [], drift: [], claimsOpen: [], warnings: [],
    jobsAsOf: NOW - 2 * MIN, stockAsOf: NOW - 12 * MIN,
    ...over,
  };
}

const run = (res: Record<string, unknown>, extra: Partial<Extract<ProjectRun, { ok: true }>> = {}): ProjectRun => ({ id: PID, ok: true, result: res, carried: [], asOf: NOW, ...extra });

const FAC: FacilityProfile = { id: 'fac-1', label: 'Sotiyo Home Forge', kind: 'structure', structureId: 1, systemId: 30000001 } as unknown as FacilityProfile;

interface Rig { root: El; deps: BuildDeps; answers: Array<[string, string, number | null]>; facts: Fact[]; runs: number; copies: string[]; backs: number; navs: string[]; setRun(r: ProjectRun | undefined): void; view: ReturnType<typeof mountBuild> }

async function rig(r: ProjectRun | undefined, o: { official?: boolean; copy?: boolean; asks?: TrackAsk[]; recompute?: BuildDeps['recompute']; replan?: BuildDeps['replan']; replanReason?: BuildDeps['replanReason']; runOnce?: () => Promise<unknown>; answerFails?: boolean; onHelp?: () => void; status?: ProjectEntry['status']; extra?: Partial<BuildDeps> } = {}): Promise<Rig> {
  const root = mount(doc.createElement('div'));
  const answers: Array<[string, string, number | null]> = [];
  const facts: Fact[] = [];
  const copies: string[] = [];
  const st = { run: r, runs: 0, backs: 0, navs: [] as string[] };
  const fake = new FakeAssets();
  fake.official = o.official ?? true;
  const deps: BuildDeps = {
    runner: { noticeSeen: () => undefined,
      latest: () => st.run,
      asks: () => o.asks ?? [],
      answer: async (p, k, id) => { if (o.answerFails) throw new Error('the fact was refused'); answers.push([p, k, id]); },
      runOnce: async () => { st.runs++; if (o.runOnce) await o.runOnce(); return { projects: st.run ? [st.run] : [], stockAsOf: null, jobsAsOf: null }; },
    },
    store: {
      getProjectIndex: () => [{ id: PID, name: 'Avatar', status: o.status ?? 'active', priority: 0, headRev: 2, createdAt: '2026-12-04T10:00:00Z', summary: { derived: true, asOf: '2026-12-04T10:00:00Z', jobsTotal: 6 } }],
      listFacilities: () => [FAC],
      appendFact: async (_id: string, f: Fact) => { facts.push(f); },
    } as unknown as BuildDeps['store'],
    projectId: PID,
    nowMs: () => NOW,
    characters: [{ id: 91, name: 'Pilot B' }],
    typeName: (id) => NAMES[id],
    placeName: (id) => PLACES[id],
    assets: createAssetsSource({ call: fake.call }),
    copy: o.copy === false ? () => false : (t) => { copies.push(t); return true; },
    ...(o.recompute ? { recompute: o.recompute } : {}),
    ...(o.replan ? { replan: o.replan } : {}),
    ...(o.replanReason ? { replanReason: o.replanReason } : {}),
    onBack: () => { st.backs++; },
    onNav: (to) => { st.navs.push(to); },
    ...(o.onHelp ? { onHelp: o.onHelp } : {}),
    ...o.extra,
  };
  const view = mountBuild(root as unknown as HTMLElement, deps);
  await view.ready;
  await flush();
  return { root, deps, answers, facts, copies, get runs() { return st.runs; }, get backs() { return st.backs; }, get navs() { return st.navs; }, setRun: (x) => { st.run = x; }, view };
}

// ---- the header and the next list ------------------------------------------------------------------------------------------------------

test('T3.1 the header names the project and revision, and the three counters add up from the answer', async () => {
  const r = await rig(run(result()));
  assert.equal(text(tagged(one(r.root, 'build-head'), 'h3')[0]!), 'Avatar · revision 2');
  assert.equal(text(classed(one(r.root, 'counter-todo'), 'in-big')[0]!), '5', 'To do: every entry of next');
  assert.equal(text(classed(one(r.root, 'counter-wait'), 'in-big')[0]!), '1', 'Waiting: the running job');
  assert.equal(text(classed(one(r.root, 'counter-done'), 'in-big')[0]!), '4', 'Done: 2 delivered jobs + 1 done and 1 skipped step');
  assert.equal(byT(r.root, 'fc-disclaimer').length, 1);
});

test('K1.10 (M2) the meter and Done count the carried keys: a delivered one is done, an open one is not, a cancelled one is left out', async () => {
  const carried: Extract<ProjectRun, { ok: true }>['carried'] = [
    { jobKey: '1:1:1', units: 1, mark: 'delivered', missing: false },
    { jobKey: '1:1:2', units: 1, esiJobId: 9, status: 'delivered', missing: false },
    { jobKey: '1:1:3', units: 1, esiJobId: 10, status: 'active', missing: false },
    { jobKey: '1:1:4', units: 1, mark: 'cancelled', missing: false },
  ];
  const r = await rig(run(result(), { carried }));
  assert.equal(text(classed(one(r.root, 'build-head'), 'in-mono')[0]!), '4 / 9 jobs', '2 delivered of 6 planned, plus 2 of 3 counted carried keys');
  const fill = tagged(classed(one(r.root, 'build-head'), 'in-prog')[0]!, 'i')[0]!;
  assert.equal(fill.getAttribute('style'), 'width:44%');
  assert.equal(text(classed(one(r.root, 'counter-done'), 'in-big')[0]!), '6', 'Done: 4 delivered jobs + 1 done and 1 skipped step');
});

test('K1.10 fix: 50 carried and 50 tracked jobs, all delivered, say Everything delivered with 100 of 100', async () => {
  const jobs = Array.from({ length: 50 }, (_, i) => ({ id: `j${i}`, state: 'delivered', slack: 0 }));
  const carried: Extract<ProjectRun, { ok: true }>['carried'] = Array.from({ length: 50 }, (_, i) => ({ jobKey: `1:1:${i}`, units: 1, mark: 'delivered' as const, missing: false }));
  const r = await rig(run(result({ next: [], jobs, steps: [] }), { carried }));
  assert.equal(text(tagged(one(r.root, 'msg-empty'), 'b')[0]!), 'Everything delivered');
  assert.equal(text(tagged(one(r.root, 'msg-empty'), 'span')[0]!), '100 of 100 jobs delivered. The project moves to Done.');
});

test('K1.10 fix: an all-carried revision with every carried key delivered says Everything delivered', async () => {
  const carried: Extract<ProjectRun, { ok: true }>['carried'] = [{ jobKey: '1:1:1', units: 1, mark: 'delivered', missing: false }, { jobKey: '1:1:2', units: 1, esiJobId: 9, status: 'delivered', missing: false }];
  const r = await rig(run(result({ next: [], jobs: [], steps: [] }), { carried }));
  assert.equal(text(tagged(one(r.root, 'msg-empty'), 'span')[0]!), '2 of 2 jobs delivered. The project moves to Done.');
});

test('K1.10 fix: 3 of 10 tracked delivered and 7 carried delivered is not Everything delivered', async () => {
  const jobs = [...Array.from({ length: 3 }, (_, i) => ({ id: `d${i}`, state: 'delivered', slack: 0 })), ...Array.from({ length: 7 }, (_, i) => ({ id: `r${i}`, state: 'running', slack: 0 }))];
  const carried: Extract<ProjectRun, { ok: true }>['carried'] = Array.from({ length: 7 }, (_, i) => ({ jobKey: `1:1:${i}`, units: 1, mark: 'delivered' as const, missing: false }));
  const r = await rig(run(result({ next: [], jobs, steps: [] }), { carried }));
  assert.equal(text(tagged(one(r.root, 'msg-empty'), 'b')[0]!), 'Nothing to do right now');
});

test('T3.1 the next list keeps the engine order in five groups: Deliver, Start, Haul, Buy, Blocked', async () => {
  const r = await rig(run(result()));
  assert.deepEqual(byT(r.root, 'step-group').map((g) => g.getAttribute('data-group')), ['deliver', 'start', 'haul', 'buy', 'blocked']);
  assert.deepEqual(byT(r.root, 'step-verb').map(text), ['Deliver', 'Start', 'Haul', 'Buy', 'Blocked']);
  const names = byT(r.root, 'step-row').map((n) => text(classed(n, 'in-name')[0]!));
  assert.deepEqual(names, ['Capital Armor Plates', 'Capital Propulsion Engine', 'Tritanium', 'Morphite', 'Capital Construction Parts']);
});

test('T3.1 groups follow the engine order even when the list arrives with a later kind first', async () => {
  const res = result({ next: [
    { kind: 'buy', typeId: 36, quantity: 1, slack: 0 }, { kind: 'deliver', jobIds: ['j1'], typeId: 1, slack: 0 },
  ] });
  const r = await rig(run(res));
  assert.deepEqual(byT(r.root, 'step-group').map((g) => g.getAttribute('data-group')), ['deliver', 'buy']);
});

test('T3.1 a type or place with no name shows its id, never nothing', async () => {
  const res = result({ next: [{ kind: 'haul', typeId: 99, quantity: 5, from: 7, to: 8, slack: 0 }] });
  const r = await rig(run(res));
  const row = one(r.root, 'step-row');
  assert.ok(text(row).includes('Type 99'));
  assert.ok(text(row).includes('Place 7') && text(row).includes('Place 8'));
});

test('T3.1 nothing left to do and every job delivered shows the empty state', async () => {
  const res = result({ next: [], jobs: [{ id: 'j1', state: 'delivered', slack: 0 }], steps: [] });
  const r = await rig(run(res));
  assert.equal(text(tagged(one(r.root, 'msg-empty'), 'b')[0]!), 'Everything delivered');
  assert.equal(byT(r.root, 'step-row').length, 0);
});

test('K1.8 the delivered copy says what Track does: an active project moves to Done, a paused one only after Resume, a done one is there', async () => {
  const res = result({ next: [], jobs: [{ id: 'j1', state: 'delivered', slack: 0 }], steps: [] });
  const line = async (status: ProjectEntry['status']): Promise<string> => text(tagged(one((await rig(run(res), { status })).root, 'msg-empty'), 'span')[0]!);
  assert.equal(await line('active'), '1 of 1 job delivered. The project moves to Done.');
  assert.equal(await line('paused'), '1 of 1 job delivered. Resume the project to move it to Done.');
  assert.equal(await line('done'), '1 of 1 job delivered. The project is in Done.');
  assert.equal(await line('archived'), '1 of 1 job delivered. The project is in Done.');
});

// ---- a start step ----------------------------------------------------------------------------------------------------------------------

test('T3.1 a start step opens a drawer with character, facility, runs and jobs, time and fee per job, and where the materials are', async () => {
  const r = await rig(run(result()));
  assert.equal(byT(r.root, 'step-detail').length, 0, 'closed by default');
  const row = byT(r.root, 'step-row').find((n) => n.getAttribute('data-group') === 'start')!;
  row.fire('click', {});
  const d = text(one(r.root, 'step-detail'));
  assert.ok(d.includes('Pilot B'), 'characterId resolved through the characters list');
  assert.ok(d.includes('Sotiyo Home Forge'), 'facility label from the store');
  assert.ok(d.includes('2 jobs') && d.includes('40 runs'), 'runs and jobs');
  assert.ok(d.includes('1 d 9 h'), 'time per job (118,800 s)');
  assert.ok(d.includes('9.6 M ISK'), 'fee per job in ISK (the engine gives hundredths)');
  assert.ok(d.includes('19.2 M ISK for both'), 'the fee of all jobs');
  assert.ok(d.includes('Tritanium 5,000 in Home hangar') && d.includes('Morphite 4,000 in Jita 4-4'), 'materialsAt');
  assert.ok(d.includes('We tick this when ESI shows the jobs'));
  assert.equal(text(one(r.root, 'step-copy')), 'Copy job details');
  row.fire('click', {});
  assert.equal(byT(r.root, 'step-detail').length, 0, 'a second click closes it');
});

test('T3.1 the character falls back to the member, then to Unknown character', async () => {
  const res = result({ next: [{ kind: 'start', jobIds: ['j2'], typeId: 2, runs: 1, seconds: 60, characterId: 777, member: 'alt9', facility: 'fac-x', slack: 0 }] });
  const r = await rig(run(res));
  byT(r.root, 'step-row')[0]!.fire('click', {});
  const d = text(one(r.root, 'step-detail'));
  assert.ok(d.includes('alt9'), 'member when the id is not in characters');
  assert.ok(d.includes('fac-x'), 'the raw facility id when no profile has it');
  const res2 = result({ next: [{ kind: 'start', jobIds: ['j2'], typeId: 2, runs: 1, seconds: 60, characterId: 777, slack: 0 }] });
  const r2 = await rig(run(res2));
  byT(r2.root, 'step-row')[0]!.fire('click', {});
  assert.ok(text(one(r2.root, 'step-detail')).includes('Unknown character'));
});

test('IND-FIX1: a start that several pilots run shows the number of pilots, in the drawer and in the copied text', async () => {
  const r = await rig(run(result({ next: [{ kind: 'start', jobIds: ['j2', 'j2b'], typeId: 2, runs: 1, seconds: 60, pilots: 3, slack: 0 }] })));
  byT(r.root, 'step-row')[0]!.fire('click', {});
  assert.ok(text(one(r.root, 'step-detail')).includes('Character3 pilots'), text(one(r.root, 'step-detail')));
  click(r.root, 'step-copy');
  assert.ok(r.copies[0]!.includes('Character: 3 pilots'), r.copies[0]);
});

test('T3.1 Copy job details copies the text inside the click; a refused copy shows the read-only field', async () => {
  const r = await rig(run(result()));
  byT(r.root, 'step-row').find((n) => n.getAttribute('data-group') === 'start')!.fire('click', {});
  click(r.root, 'step-copy');
  assert.equal(r.copies.length, 1);
  assert.ok(r.copies[0]!.startsWith('Capital Propulsion Engine × 80 runs (40 + 40)'), r.copies[0]);
  assert.ok(r.copies[0]!.includes('Character: Pilot B') && r.copies[0]!.includes('Facility: Sotiyo Home Forge') && r.copies[0]!.includes('Fee: 19.2 M ISK'));
  assert.equal(byT(r.root, 'copy-fallback').length, 0, 'success needs no fallback');

  const f = await rig(run(result()), { copy: false });
  byT(f.root, 'step-row').find((n) => n.getAttribute('data-group') === 'start')!.fire('click', {});
  click(f.root, 'step-copy');
  const field = one(f.root, 'copy-field');
  assert.equal(field.getAttribute('readonly') !== null, true);
  assert.ok(field.value.startsWith('Capital Propulsion Engine × 80 runs'));
  assert.ok(text(one(f.root, 'copy-fallback')).includes('Press Ctrl+C'));
  assert.equal(byT(f.root, 'step-copy').length, 1, 'the Copy button stays');
  click(f.root, 'copy-close');
  assert.equal(byT(f.root, 'copy-fallback').length, 0);
});

test('T3.1 a deliver drawer lists the ESI jobs and a haul or buy drawer the route', async () => {
  const r = await rig(run(result()));
  const g = (k: string): El => byT(r.root, 'step-row').find((n) => n.getAttribute('data-group') === k)!;
  g('deliver').fire('click', {});
  assert.ok(text(one(r.root, 'step-detail')).includes('8841207, 8841208'));
  g('deliver').fire('click', {});
  g('haul').fire('click', {});
  assert.ok(text(one(r.root, 'step-detail')).includes('Jita 4-4') && text(one(r.root, 'step-detail')).includes('Home hangar'));
});

// ---- manual steps ----------------------------------------------------------------------------------------------------------------------

test('UX-I-06 a deliver drawer with no ESI job id says how many jobs, never plan job ids', async () => {
  const r = await rig(run(result({ next: [{ kind: 'deliver', jobIds: ['j1', 'j9'], typeId: 1, esiJobIds: [], slack: 0 }] })));
  byT(r.root, 'step-row')[0]!.fire('click', {});
  const dd = text(one(r.root, 'step-detail'));
  assert.ok(dd.includes('2 jobs'), dd);
  assert.equal(dd.includes('j1') || dd.includes('j9'), false);
});

test('T3.1 Done and Skip on a haul step write step_done_manual and step_skipped with the step key, then run again', async () => {
  const r = await rig(run(result()));
  const haul = byT(r.root, 'step-row').find((n) => n.getAttribute('data-group') === 'haul')!;
  const before = r.runs;
  haul.querySelectorAll('[data-t="step-done"]')[0]!.fire('click', {});
  await flush();
  assert.equal(r.facts.length, 1);
  assert.equal(r.facts[0]!.kind, 'step_done_manual');
  assert.equal(r.facts[0]!.step, 'haul:34:60003760:1000');
  assert.ok(r.runs > before, 'the view reads the answer again');
  const buy = byT(r.root, 'step-row').find((n) => n.getAttribute('data-group') === 'buy')!;
  buy.querySelectorAll('[data-t="step-skip"]')[0]!.fire('click', {});
  await flush();
  assert.equal(r.facts[1]!.kind, 'step_skipped');
  assert.equal(r.facts[1]!.step, 'buy:36');
});

test('T3.1 a buy step the stock shows as bought asks to confirm; Confirm done writes the fact', async () => {
  const r = await rig(run(result()));
  const buy = byT(r.root, 'step-row').find((n) => n.getAttribute('data-group') === 'buy')!;
  assert.ok(text(buy.querySelectorAll('[data-t="step-looks-done"]')[0]!).includes('Looks done'));
  buy.querySelectorAll('[data-t="step-looks-done"]')[0]!.querySelectorAll('[data-t="step-done"]')[0]!.fire('click', {});
  await flush();
  assert.equal(r.facts[0]!.kind, 'step_done_manual');
  assert.equal(r.facts[0]!.step, 'buy:36');
});

// ---- the inline ask --------------------------------------------------------------------------------------------------------------------

test('T3.1 an open ask on a start step shows job-ask; This one links the job, No dismisses it', async () => {
  const asks: TrackAsk[] = [{ jobKey: 'j2', reason: 'several', candidates: [8841311, 8841320] }];
  const r = await rig(run(result({ ask: asks })), { asks });
  const ask = one(r.root, 'job-ask');
  assert.deepEqual(byT(ask as unknown as El, 'job-confirm').map((n) => n.getAttribute('data-id')), ['8841311', '8841320']);
  click(r.root, 'job-confirm', '8841320');
  await flush();
  assert.deepEqual(r.answers, [[PID, 'j2', 8841320]]);
  click(r.root, 'job-reject');
  await flush();
  assert.deepEqual(r.answers[1], [PID, 'j2', null]);
});

test('T3.1 a refused answer shows its error and keeps it after the plan is read again', async () => {
  const asks: TrackAsk[] = [{ jobKey: 'j2', reason: 'several', candidates: [8841311, 8841320] }];
  const r = await rig(run(result({ ask: asks })), { asks, answerFails: true });
  const before = r.runs;
  click(r.root, 'job-confirm', '8841320');
  await flush();
  assert.ok(r.runs > before, 'the view still reads again');
  assert.ok(text(one(r.root, 'msg-error')).includes('the fact was refused'));
});

test('T3.1 a start entry of 40 runs and one of 25 each print their own total in the copy text', async () => {
  const next = [
    { kind: 'start', jobIds: ['a1', 'a2'], typeId: 2, runs: 40, seconds: 60, facility: 'fac-1', characterId: 91, slack: 0 },
    { kind: 'start', jobIds: ['a3'], typeId: 2, runs: 25, seconds: 60, facility: 'fac-1', characterId: 91, slack: 0 },
  ];
  const r = await rig(run(result({ next })));
  byT(r.root, 'step-row')[0]!.fire('click', {});
  byT(r.root, 'step-row')[1]!.fire('click', {});
  const copies = byT(r.root, 'step-copy');
  assert.equal(copies.length, 2);
  copies[0]!.fire('click', {});
  byT(r.root, 'step-copy')[1]!.fire('click', {});
  assert.ok(r.copies[0]!.startsWith('Capital Propulsion Engine × 80 runs (40 + 40)'), r.copies[0]);
  assert.ok(r.copies[1]!.startsWith('Capital Propulsion Engine × 25 runs (25)'), r.copies[1]);
});

// ---- notices ---------------------------------------------------------------------------------------------------------------------------

test('T3.1 after a re-baseline the notice says why; Got it hides it for the session', async () => {
  const r = await rig(run(result(), { notice: REBASELINE_NOTICE }));
  const n = one(r.root, 'rebaseline-notice');
  assert.ok(text(n).includes('recomputed on today\'s stock'));
  assert.equal(n.getAttribute('role'), 'status');
  click(r.root, 'rebaseline-dismiss');
  assert.equal(byT(r.root, 'rebaseline-notice').length, 0);
  const none = await rig(run(result()));
  assert.equal(byT(none.root, 'rebaseline-notice').length, 0);
});

test('T3.1 an engine or SDE change shows the recompute offer with both versions; nothing runs until Recompute plan is pressed', async () => {
  let ran = 0;
  const r = await rig(run(result()), { recompute: { versions: 'engine 2.1.0 → 2.2.0 · SDE 3021445 → 3058102', run: async () => { ran++; } } });
  assert.equal(text(one(r.root, 'recompute-versions')), 'engine 2.1.0 → 2.2.0 · SDE 3021445 → 3058102');
  assert.equal(ran, 0);
  click(r.root, 'recompute');
  await flush();
  assert.equal(ran, 1);
  const l = await rig(run(result()), { recompute: { versions: 'x', run: async () => { ran++; } } });
  click(l.root, 'recompute-later');
  assert.equal(byT(l.root, 'recompute-offer').length, 0);
  assert.equal(ran, 1, 'Not now runs nothing');
  const none = await rig(run(result()));
  assert.equal(byT(none.root, 'recompute-offer').length, 0, 'no offer without a newer version');
});

test('T3.1 Assets answers only the official install: the notice says so and names what stays off', async () => {
  const r = await rig(run(result({ stockAsOf: 0 })), { official: false });
  const n = one(r.root, 'official-install');
  assert.equal(n.getAttribute('data-k'), 'bad');
  assert.ok(text(n).includes('Needs the official install') && !text(n).includes('not_permitted'));
  assert.ok(text(one(r.root, 'official-scope')).startsWith('Build: steps are tracked from ESI jobs as usual.'));
  assert.equal(byT(r.root, 'official-help').length, 1);
  assert.equal(text(one(r.root, 'age-stock')), 'Stock not read');
  const ok = await rig(run(result()), { official: true });
  assert.equal(byT(ok.root, 'official-install').length, 0);
});

// ---- ages ------------------------------------------------------------------------------------------------------------------------------

test('T3.1 the ages of both sources show plain when both are fresh', async () => {
  const r = await rig(run(result()));
  assert.equal(text(one(r.root, 'age-jobs')), 'Jobs read 2 min ago');
  assert.equal(text(one(r.root, 'age-stock')), 'Stock read 12 min ago');
  assert.equal(byT(r.root, 'age-combined').length, 0);
  assert.equal(one(r.root, 'age-jobs').getAttribute('data-old'), null);
});

test('T3.1 a source past twice its read interval turns the ages into one combined marker listing each source', async () => {
  const r = await rig(run(result({ jobsAsOf: NOW - 14 * MIN, stockAsOf: NOW - 38 * MIN })));
  const c = one(r.root, 'age-combined');
  assert.equal(c.getAttribute('data-old'), '1');
  assert.ok(text(c).includes('Some data is old'));
  const src = byT(r.root, 'age-src');
  assert.deepEqual(src.map((s) => s.getAttribute('data-id')), ['jobs', 'stock']);
  assert.equal(text(src[0]!), 'Jobs 14 min ago (read every 5 min)');
  assert.equal(src[0]!.getAttribute('data-old'), '1');
  assert.equal(text(src[1]!), 'Stock 38 min ago (read every 60 min)');
  assert.equal(src[1]!.getAttribute('data-old'), null, 'the stock is inside twice its interval');
  assert.equal(byT(r.root, 'age-jobs').length, 0, 'the plain ages are replaced');
  const h = await rig(run(result({ stockAsOf: NOW - 3 * 3_600_000 })));
  assert.equal(text(byT(h.root, 'age-src')[1]!), 'Stock 3 h ago (read every 60 min)');
});

// ---- states ----------------------------------------------------------------------------------------------------------------------------

test('T3.1 a failed run shows the error with its text, and Back leaves the view', async () => {
  const e = await rig({ id: PID, ok: false, error: 'The industry jobs scope is missing.' });
  assert.equal(one(e.root, 'msg-error').getAttribute('data-k'), 'error');
  assert.ok(text(one(e.root, 'msg-error')).includes('The industry jobs scope is missing.'));
  click(e.root, 'back');
  assert.equal(e.backs, 1);
});

test('T3.1 with no answer yet the view reads once and shows the loading state until it comes', async () => {
  const root = mount(doc.createElement('div'));
  const st: { run: ProjectRun | undefined; done: () => void } = { run: undefined, done: () => undefined };
  const gate = new Promise<void>((res) => { st.done = res; });
  const view = mountBuild(root as unknown as HTMLElement, {
    runner: { noticeSeen: () => undefined, latest: () => st.run, asks: () => [], answer: async () => undefined, runOnce: async () => { await gate; st.run = run(result()); return { projects: [], stockAsOf: null, jobsAsOf: null }; } },
    store: { getProjectIndex: () => [{ id: PID, name: 'Avatar', status: 'active', priority: 0, headRev: 2, createdAt: '', summary: { derived: true, asOf: '' } }], listFacilities: () => [], appendFact: async () => undefined } as unknown as BuildDeps['store'],
    projectId: PID, nowMs: () => NOW,
  });
  assert.equal(byT(root, 'msg-loading').length, 1);
  st.done();
  await view.ready;
  assert.equal(byT(root, 'msg-loading').length, 0);
  assert.equal(byT(root, 'step-group').length, 5);
});

test('T3.1 the ask buttons stop the click: answering does not toggle the step drawer behind them', async () => {
  const asks: TrackAsk[] = [{ jobKey: 'j2', reason: 'several', candidates: [8841311, 8841320] }];
  const r = await rig(run(result({ ask: asks })), { asks, answerFails: true });
  assert.equal(byT(r.root, 'step-detail').length, 0);
  const ev = byT(r.root, 'job-confirm')[0]!.dispatch('click', {});
  assert.equal(ev.propagationStopped, true);
  assert.equal(byT(r.root, 'step-detail').length, 0, 'job-confirm does not open the drawer');
  byT(r.root, 'job-reject')[0]!.dispatch('click', {});
  assert.equal(byT(r.root, 'step-detail').length, 0, 'job-reject does not open the drawer');
  byT(r.root, 'step-row')[1]!.dispatch('click', {});
  assert.equal(byT(r.root, 'step-detail').length, 1, 'a click on the row itself still opens it');
});

test('T3.1 How to install calls the onHelp dependency', async () => {
  let helps = 0;
  const r = await rig(run(result()), { official: false, onHelp: () => { helps++; } });
  click(r.root, 'official-help');
  assert.equal(helps, 1);
});

// ---- re-plan ------------------------------------------------------------------------------------------------------------------------

const DRIFT = [{ node: '2:1', basisRuns: 40, liveRuns: 32 }];
function draft(ignored: ReplanDraft['ignoredFacts'] = []): ReplanDraft {
  return { id: PID, rev: { id: PID, rev: 3, baseRev: 2 } as unknown as ReplanDraft['rev'], summary: { derived: true, asOf: '', jobsTotal: 6 } as unknown as ReplanDraft['summary'], records: [], ignoredFacts: ignored, factCount: 0, started: 0, newKeys: [], capJobs: [] };
}
interface Rp { deps: NonNullable<BuildDeps['replan']>; plans: ReplanOpts[]; saves: ReplanDraft[] }
function replanDep(answer: ReplanPlan | (() => ReplanPlan), save: { ok: true } | { ok: false; message: string } = { ok: true }): Rp {
  const plans: ReplanOpts[] = [];
  const saves: ReplanDraft[] = [];
  return {
    plans, saves,
    deps: {
      plan: async (o = {}) => { plans.push(o); return typeof answer === 'function' ? answer() : answer; },
      save: async (dr) => { saves.push(dr); return save.ok ? { ok: true, rev: dr.rev } : { ok: false, state: 'failed', message: save.message }; },
    },
  };
}

test('T5.1 drift shows the Re-plan prompt above the steps: what changed, and that the current revision keeps its job list', async () => {
  const rp = replanDep({ ok: true, draft: draft(), drift: DRIFT });
  const r = await rig(run(result({ drift: DRIFT })), { replan: rp.deps });
  const p = one(r.root, 'replan-prompt');
  assert.ok(p.hasClass('in-msg'));
  assert.equal(p.getAttribute('data-k'), 'warn');
  assert.equal(text(tagged(p, 'b')[0]!), 'The plan no longer matches');
  assert.equal(text(tagged(p, 'span')[0]!), 'Capital Propulsion Engine: revision 2 plans 40 runs, today\'s stock and jobs need 32. Re-plan? This creates revision 3; revision 2 keeps its job list.');
  const b = one(p, 'replan');
  assert.equal(b.getAttribute('data-pri'), '1');
  assert.equal(text(b), 'Re-plan');
  const kids = byT(r.root, 'replan-prompt').concat(byT(r.root, 'steps-list'));
  assert.equal(kids.length, 2);
  const order = r.root.all().filter((n) => ['build-head', 'replan-prompt', 'steps-list'].includes(n.getAttribute('data-t') ?? '')).map((n) => n.getAttribute('data-t'));
  assert.deepEqual(order, ['build-head', 'replan-prompt', 'steps-list'], 'the board draws the prompt between the header and the list');
});

test('IND-M7 boot: a facility profile edit raises the prompt without drift, its reason first; drift still names the step', async () => {
  const rp = replanDep({ ok: true, draft: draft(), drift: [] });
  const why = 'The facility "Sotiyo" changed since revision 2 was planned.';
  const r = await rig(run(result()), { replan: rp.deps, replanReason: () => why });
  assert.equal(text(tagged(one(r.root, 'replan-prompt'), 'span')[0]!), `${why} Re-plan? This creates revision 3; revision 2 keeps its job list.`);
  const none = await rig(run(result()), { replan: rp.deps, replanReason: () => null });
  assert.equal(byT(none.root, 'replan-prompt').length, 0, 'no reason, no drift: no prompt');
  const both = await rig(run(result({ drift: DRIFT })), { replan: rp.deps, replanReason: () => why });
  assert.match(text(tagged(one(both.root, 'replan-prompt'), 'span')[0]!), /^Capital Propulsion Engine: revision 2 plans 40 runs/);
});

test('T5.1 the prompt shows on a replan_suggested warning too, and never without drift or without a re-plan dependency', async () => {
  const rp = replanDep({ ok: true, draft: draft(), drift: [] });
  const w = await rig(run(result({ warnings: [{ code: 'replan_suggested', detail: '' }] })), { replan: rp.deps });
  assert.equal(text(tagged(one(w.root, 'replan-prompt'), 'span')[0]!), 'Today\'s stock or jobs no longer match revision 2. Re-plan? This creates revision 3; revision 2 keeps its job list.');
  const calm = await rig(run(result()), { replan: rp.deps });
  assert.equal(byT(calm.root, 'replan-prompt').length, 0);
  const off = await rig(run(result({ drift: DRIFT })));
  assert.equal(byT(off.root, 'replan-prompt').length, 0);
});

test('T5.1 Re-plan with no facts that stop fitting saves at once and reads the project again', async () => {
  const rp = replanDep({ ok: true, draft: draft(), drift: DRIFT });
  const r = await rig(run(result({ drift: DRIFT })), { replan: rp.deps });
  const before = r.runs;
  click(r.root, 'replan');
  await flush(); await flush();
  assert.deepEqual(rp.plans, [{}]);
  assert.equal(rp.saves.length, 1);
  assert.equal(r.runs, before + 1);
  assert.equal(byT(r.root, 'replan-facts').length, 0);
  assert.equal(byT(r.root, 'msg-error').length, 0);
});

test('a re-plan that could not place its jobs says why in the page\'s notice, after an earlier notice was closed too', async () => {
  const rp = replanDep({ ok: true, draft: { ...draft(), spreadNote: 'This project does not name its characters' }, drift: DRIFT });
  const r = await rig(run(result({ drift: DRIFT }), { notice: 'Plan recomputed.' }), { replan: rp.deps });
  click(r.root, 'rebaseline-dismiss');
  click(r.root, 'replan');
  await flush(); await flush();
  assert.equal(text(tagged(one(r.root, 'rebaseline-notice'), 'span')[0]!), 'This project does not name its characters.');
  click(r.root, 'rebaseline-dismiss');
  assert.equal(byT(r.root, 'rebaseline-notice').length, 0);
});

test('UXF2: a re-plan fact line never prints a raw key, step number or fact id', async () => {
  const ign = [
    { id: 'f91', kind: 'job_linked' as const, jobKey: 'zz:7:3' }, { id: 'f92', kind: 'step_skipped' as const, nodeKey: 'qq:8' },
    { id: 'f93', kind: 'step_skipped' as const, step: 'buy:36' }, { id: 'f94', kind: 'job_linked' as const },
    { id: 'f95', kind: 'step_skipped' as const, nodeKey: '2:5:9' }, { id: 'f96', kind: 'job_linked' as const, jobKey: '2:1:1' },
  ];
  const rp = replanDep({ ok: true, draft: draft(ign), drift: DRIFT });
  const r = await rig(run(result({ drift: DRIFT })), { replan: rp.deps });
  click(r.root, 'replan');
  await flush(); await flush();
  const lines = byT(r.root, 'replan-fact').map((l) => text(l).split(' · ').slice(1).join(' · '));
  assert.deepEqual(lines, ['a job', 'a step', 'a step', 'a change', 'Capital Propulsion Engine, step', 'Capital Propulsion Engine, job']);
  for (const l of lines) assert.ok(!/[:\d]/.test(l), l);
});

test('T5.1 facts that stop fitting are listed by kind first; Keep revision 2 writes nothing, Re-plan in the note saves', async () => {
  const ign = [{ id: 'f1', kind: 'job_linked' as const, jobKey: '2:1:1' }, { id: 'f2', kind: 'step_skipped' as const, step: 'buy:36' }];
  const rp = replanDep({ ok: true, draft: draft(ign), drift: DRIFT });
  const r = await rig(run(result({ drift: DRIFT })), { replan: rp.deps });
  click(r.root, 'replan');
  await flush(); await flush();
  assert.equal(rp.saves.length, 0, 'nothing is saved before the user says so');
  const n = one(r.root, 'replan-facts');
  assert.ok(n.hasClass('in-notice'));
  assert.equal(n.getAttribute('data-k'), 'warn');
  assert.equal(n.getAttribute('role'), 'status');
  assert.equal(text(tagged(n, 'b')[0]!), 'Re-plan? 2 recorded facts no longer fit');
  assert.equal(text(tagged(n, 'span')[0]!), 'Capital Propulsion Engine: revision 2 plans 40 runs, today\'s stock and jobs need 32. Revision 3 would change these steps; the facts stay in the log and are marked as left out on revision 3.');
  const ul = classed(n, 'in-facts');
  assert.equal(ul.length, 1);
  assert.equal(ul[0]!.tag, 'ul');
  const lis = byT(n, 'replan-fact');
  assert.deepEqual(lis.map((l) => l.getAttribute('data-k')), ['job_linked', 'step_skipped']);
  assert.deepEqual(lis.map((l) => text(classed(l, 'in-mono')[0]!)), ['Job linked', 'Step skipped']);
  assert.deepEqual(lis.map(text), ['Job linked · Capital Propulsion Engine, job', 'Step skipped · a step']);
  assert.equal(byT(r.root, 'replan-prompt').length, 0, 'one Re-plan question at a time');
  assert.equal(text(one(n, 'replan-later')), 'Keep revision 2');
  click(n, 'replan-later');
  await flush();
  assert.equal(byT(r.root, 'replan-facts').length, 0);
  assert.equal(rp.saves.length, 0);
  click(r.root, 'replan');
  await flush(); await flush();
  click(one(r.root, 'replan-facts'), 'replan');
  await flush(); await flush();
  assert.equal(rp.saves.length, 1);
  assert.equal(byT(r.root, 'replan-facts').length, 0);
});

test('T5.1 a refused re-plan or save shows its text and keeps the revision', async () => {
  const rp = replanDep({ ok: false, state: 'failed', message: 'The plan changed since this re-plan was computed. Open the project again.' });
  const r = await rig(run(result({ drift: DRIFT })), { replan: rp.deps });
  click(r.root, 'replan');
  await flush(); await flush();
  assert.equal(text(tagged(one(r.root, 'msg-error'), 'span')[0]!), 'The plan changed since this re-plan was computed. Open the project again.');
  const rs = replanDep({ ok: true, draft: draft(), drift: DRIFT }, { ok: false, message: 'The new revision is larger than 1 MiB, so it was not saved.' });
  const s = await rig(run(result({ drift: DRIFT })), { replan: rs.deps });
  click(s.root, 'replan');
  await flush(); await flush();
  assert.equal(text(tagged(one(s.root, 'msg-error'), 'span')[0]!), 'The new revision is larger than 1 MiB, so it was not saved.');
});

const BLOCKED = { kind: 'blocked', jobIds: ['3:5:1'], node: '3:5', typeId: 3, reason: 'no_blueprint', action: 'buy_instead', slack: 0 };

test('T5.1 Buy instead records a blocked_choice and re-plans with that job bought; the click does not open the drawer', async () => {
  const rp = replanDep({ ok: true, draft: draft(), drift: [] });
  const r = await rig(run(result({ next: [BLOCKED] })), { replan: rp.deps });
  const b = one(r.root, 'step-buy-instead');
  assert.equal(b.getAttribute('disabled'), null);
  click(r.root, 'step-buy-instead');
  await flush(); await flush();
  assert.equal(r.facts.length, 1);
  const f = r.facts[0]!;
  assert.deepEqual({ kind: f.kind, jobKey: f.jobKey, nodeKey: f.nodeKey, choice: f.choice }, { kind: 'blocked_choice', jobKey: '3:5:1', nodeKey: '3:5', choice: 'buy_instead' });
  assert.equal(f.at, new Date(NOW).toISOString());
  assert.deepEqual(rp.plans, [{ buyInstead: '3:5:1' }]);
  assert.equal(rp.saves.length, 1);
  assert.equal(byT(r.root, 'step-detail').length, 0, 'the drawer stays shut');
});

test('T5.1 I have a copy now records a blocked_choice and re-plans on the same input', async () => {
  const rp = replanDep({ ok: true, draft: draft(), drift: [] });
  const r = await rig(run(result({ next: [BLOCKED] })), { replan: rp.deps });
  click(r.root, 'step-have-copy');
  await flush(); await flush();
  assert.deepEqual(r.facts.map((f) => [f.kind, f.jobKey, f.nodeKey, f.choice]), [['blocked_choice', '3:5:1', '3:5', 'have_copy']]);
  assert.deepEqual(rp.plans, [{}]);
  assert.equal(rp.saves.length, 1);
});

test('T5.1 without a re-plan dependency the two blocked buttons stay off', async () => {
  const r = await rig(run(result({ next: [BLOCKED] })));
  assert.equal(one(r.root, 'step-buy-instead').getAttribute('disabled'), '');
  assert.equal(one(r.root, 'step-have-copy').getAttribute('disabled'), '');
});

test('M7 smoke: a failed run shows plain words, never the raw host code', async () => {
  const e = await rig({ id: PID, ok: false, error: 'Assets is not available to Industry (not_permitted).' });
  assert.equal(text(one(e.root, 'msg-error')).includes('not_permitted'), false);
  assert.ok(text(one(e.root, 'msg-error')).includes('Assets is not available to Industry.'));
});

// ---- blocked controls per engine action ----------------------------------------------------------------------------------------------

/** A blocked next[] entry as the engine sends it (track_steps.go nextSteps): no runs, seconds, fee, facility or character. */
const blockedRow = (reason: string, action: string, typeId = 3): Record<string, unknown> =>
  ({ kind: 'blocked', jobIds: [`${typeId}:5:1`], node: `${typeId}:5`, typeId, reason, action, slack: 0 });
/** next: [blockedRow]; a producer-blocked row gets the cancelled producer (2:1:1) its plan job needs, as the engine would have it. */
const blockedRes = (reason: string, action: string): Record<string, unknown> => {
  const row = blockedRow(reason, action);
  if (reason !== 'producer_cancelled' && reason !== 'producer_skipped') return result({ next: [row] });
  return result({ next: [row],
    jobs: [{ id: '2:1:1', state: 'cancelled', action: 'restart', slack: 0 }, { id: '3:5:1', state: 'blocked', reason, action, slack: 0 }],
    plan: { nodes: [], makespan: 100, jobs: [{ id: '2:1:1', typeId: 2, activity: 1, runs: 3, seconds: 60, facility: 'manufacturing', needs: [] },
      { id: '3:5:1', typeId: 3, activity: 5, runs: 1, seconds: 60, facility: 'manufacturing', needs: [{ node: '2:1', through: 0 }] }] } });
};
const ACTS: ReadonlyArray<readonly [string, string, string[]]> = [
  ['producer_cancelled', 'restart', ['step-copy']], ['producer_skipped', 'replan', ['replan']], ['input_short', 'buy', ['step-open-materials']],
  ['reserved_elsewhere', 'change_priority', ['step-priority']], ['no_blueprint', 'buy_instead', ['step-buy-instead', 'step-have-copy']], ['node_blocked', 'replan', ['replan']],
];

test('K1.3 a blocked hull short of an input offers Open Materials, not Buy instead', async () => {
  const r = await rig(run(result({ next: [blockedRow('input_short', 'buy')] })), { replan: replanDep({ ok: true, draft: draft(), drift: [] }).deps });
  assert.equal(byT(r.root, 'step-buy-instead').length, 0);
  assert.equal(byT(r.root, 'step-have-copy').length, 0);
  const b = one(r.root, 'step-open-materials');
  assert.equal(b.getAttribute('data-act'), 'buy');
  assert.equal(text(b), 'Open Materials');
  b.fire('click', {}); await flush();
  assert.deepEqual(r.navs, ['materials']);
});

test('K1.3 each of the six blocked reasons draws only its action\'s control, with data-act', async () => {
  for (const [reason, action, hooks] of ACTS) {
    const r = await rig(run(blockedRes(reason, action)), { replan: replanDep({ ok: true, draft: draft(), drift: [] }).deps });
    const act = classed(one(r.root, 'step-row'), 'in-act')[0]!;
    const btns = tagged(act, 'button').map((b) => [b.getAttribute('data-t'), b.getAttribute('data-act')]);
    assert.deepEqual(btns, hooks.map((h) => [h, action]), `${reason} → ${action}`);
  }
});

test('K2.1 (engine 2.3.0, as-built E7) the control follows the engine\'s action, not the reason: a node skip turned restart into replan', async () => {
  for (const [reason, action, hooks] of [['producer_cancelled', 'replan', ['replan']], ['producer_skipped', 'restart', ['step-copy']]] as const) {
    const r = await rig(run(blockedRes(reason, action)), { replan: replanDep({ ok: true, draft: draft(), drift: [] }).deps });
    const act = classed(one(r.root, 'step-row'), 'in-act')[0]!;
    assert.deepEqual(tagged(act, 'button').map((b) => [b.getAttribute('data-t'), b.getAttribute('data-act')]), hooks.map((h) => [h, action]), `${reason} with ${action}`);
  }
});

test('K1.3 restart copies the job details, replan re-plans, change priority goes to Projects', async () => {
  const rp = replanDep({ ok: true, draft: draft(), drift: [] });
  const a = await rig(run(blockedRes('producer_cancelled', 'restart')), { replan: rp.deps });
  click(a.root, 'step-copy'); await flush();
  assert.equal(a.copies.length, 1);
  assert.ok(a.copies[0]!.length > 0);
  const b = await rig(run(result({ next: [blockedRow('node_blocked', 'replan')] })), { replan: rp.deps });
  click(b.root, 'replan'); await flush(); await flush();
  assert.deepEqual(rp.plans, [{}]);
  const c = await rig(run(result({ next: [blockedRow('reserved_elsewhere', 'change_priority')] })), { replan: rp.deps });
  click(c.root, 'step-priority'); await flush();
  assert.equal(c.backs, 1);
});

test('R6 A fix: a producer-blocked restart row whose cancelled producer the plan does not have draws Re-plan, never a Copy of its own empty fields', async () => {
  // The basis_missing fallback: the consumer's plan job needs nothing the plan still has, so there is no producer to copy.
  const rp = replanDep({ ok: true, draft: draft(), drift: [] });
  const r = await rig(run(result({ next: [blockedRow('producer_cancelled', 'restart')] })), { replan: rp.deps });
  const act = classed(one(r.root, 'step-row'), 'in-act')[0]!;
  assert.deepEqual(tagged(act, 'button').map((b) => [b.getAttribute('data-t'), b.getAttribute('data-act')]), [['replan', 'restart']]);
  click(r.root, 'replan'); await flush(); await flush();
  assert.deepEqual(rp.plans, [{}]);
  assert.equal(r.copies.length, 0);
});

// ---- A cancelled job no blocked consumer surfaces ------------------------------------------------------------------------------
// The engine's next[] lists blocked jobs only (eve-cyno-data track_steps.go nextSteps); a cancelled job reaches it only through a consumer
// blocked by producer_cancelled or producer_skipped. The final product has no consumer, so Build draws its own Blocked row from jobs[].

/** A hull (9:1:1) whose input (8:1:1) is delivered; the hull is cancelled with `action`, or its consumer state is given. */
const cancelledHull = (action: string, over: Record<string, unknown> = {}): Record<string, unknown> => result({
  jobs: [{ id: '8:1:1', state: 'delivered', slack: 0 }, { id: '9:1:1', state: 'cancelled', action, slack: 0 }],
  steps: [], next: [],
  plan: { nodes: [], makespan: 100, jobs: [
    { id: '8:1:1', typeId: 8, activity: 1, runs: 2, seconds: 50, facility: 'manufacturing', needs: [] },
    { id: '9:1:1', typeId: 9, activity: 1, runs: 1, seconds: 3_600, facility: 'manufacturing', characterId: 91, needs: [{ node: '8:1', through: 0 }] },
  ] },
  ...over,
});

test('R6 A: a cancelled final product gets a Blocked row whose control follows jobs[].action (restart copies its details)', async () => {
  const r = await rig(run(cancelledHull('restart')), { replan: replanDep({ ok: true, draft: draft(), drift: [] }).deps });
  assert.equal(byT(r.root, 'msg-empty').length, 0, 'not "Nothing to do": the cancelled hull waits on the user');
  const row = one(r.root, 'step-row');
  assert.equal(row.getAttribute('data-group'), 'blocked');
  const act = classed(row, 'in-act')[0]!;
  assert.deepEqual(tagged(act, 'button').map((b) => [b.getAttribute('data-t'), b.getAttribute('data-act')]), [['step-copy', 'restart']]);
  assert.equal(text(one(r.root, 'counter-todo')).replace(/\D/g, ''), '1');
  click(r.root, 'step-copy'); await flush();
  assert.equal(r.copies.length, 1);
  assert.ok(r.copies[0]!.includes('× 1 run'), r.copies[0]);
});

test('R6 A: a node-skipped final product (action replan) re-plans from its row', async () => {
  const rp = replanDep({ ok: true, draft: draft(), drift: [] });
  const r = await rig(run(cancelledHull('replan')), { replan: rp.deps });
  const act = classed(one(r.root, 'step-row'), 'in-act')[0]!;
  assert.deepEqual(tagged(act, 'button').map((b) => [b.getAttribute('data-t'), b.getAttribute('data-act')]), [['replan', 'replan']]);
  click(r.root, 'replan'); await flush(); await flush();
  assert.deepEqual(rp.plans, [{}]);
});

test('R6 A: a cancelled input whose consumer is blocked by it draws no second row; the consumer\'s row carries the action', async () => {
  const res = cancelledHull('restart', {
    jobs: [{ id: '8:1:1', state: 'cancelled', action: 'restart', slack: 0 }, { id: '9:1:1', state: 'blocked', reason: 'producer_cancelled', action: 'restart', slack: 0 }],
    next: [{ kind: 'blocked', jobIds: ['9:1:1'], node: '9:1', typeId: 9, runs: 1, reason: 'producer_cancelled', action: 'restart', slack: 0 }],
  });
  const r = await rig(run(res), { replan: replanDep({ ok: true, draft: draft(), drift: [] }).deps });
  assert.equal(byT(r.root, 'step-row').length, 1);
});

/**
 * A chain 8:1:1 (cancelled, restart) → 9:1:1 (blocked producer_cancelled) → 7:1:1 (blocked by the blocked 9:1:1). The
 * blocked rows are engine-shaped: Restart on either copies the cancelled producer's plan job, never the consumer's empty fields.
 */
const cancelledInput = (): Record<string, unknown> => result({
  jobs: [{ id: '8:1:1', state: 'cancelled', action: 'restart', slack: 0 }, { id: '9:1:1', state: 'blocked', reason: 'producer_cancelled', action: 'restart', slack: 0 },
    { id: '7:1:1', state: 'blocked', reason: 'producer_cancelled', action: 'restart', slack: 5 }],
  steps: [],
  next: [{ kind: 'blocked', jobIds: ['9:1:1'], node: '9:1', typeId: 9, reason: 'producer_cancelled', action: 'restart', slack: 0 },
    { kind: 'blocked', jobIds: ['7:1:1'], node: '7:1', typeId: 7, reason: 'producer_cancelled', action: 'restart', slack: 5 }],
  plan: { nodes: [], makespan: 100, jobs: [
    { id: '8:1:1', typeId: 8, activity: 1, runs: 2, seconds: 50, fee: { eiv: 1, total: 250_000_000 }, facility: 'manufacturing', characterId: 91, needs: [] },
    { id: '9:1:1', typeId: 9, activity: 1, runs: 1, seconds: 3_600, facility: 'manufacturing', needs: [{ node: '8:1', through: 0 }] },
    { id: '7:1:1', typeId: 7, activity: 1, runs: 4, seconds: 60, facility: 'manufacturing', needs: [{ node: '9:1', through: 0 }] },
  ] },
});

test('R6 A fix: Restart on a producer_cancelled consumer row copies the cancelled producer\'s plan job, also through a blocked producer', async () => {
  for (const at of ['9:1:1', '7:1:1']) {
    const r = await rig(run(cancelledInput()), { replan: replanDep({ ok: true, draft: draft(), drift: [] }).deps });
    const btns = byT(r.root, 'step-copy');
    assert.equal(btns.length, 2);
    btns[at === '9:1:1' ? 0 : 1]!.fire('click', {}); await flush();
    assert.equal(r.copies.length, 1);
    const c = r.copies[0]!;
    assert.ok(c.startsWith('Type 8 × 2 runs'), `${at}: ${c}`);
    assert.ok(!c.includes('× 0 runs'), c);
    assert.ok(c.includes('Fee: 2.5 M ISK'), c);
  }
});

test('R6 A fix: a plan job\'s fee is PlanJobFee.total; a cancelled final product\'s copy carries it', async () => {
  const res = cancelledHull('restart');
  const jobs = (res.plan as { jobs: Record<string, unknown>[] }).jobs;
  jobs[1] = { ...jobs[1], fee: { eiv: 7, total: 1_234_500_000 } };
  const r = await rig(run(res), { replan: replanDep({ ok: true, draft: draft(), drift: [] }).deps });
  click(r.root, 'step-copy'); await flush();
  assert.ok(r.copies[0]!.includes('Fee: 12.3 M ISK'), r.copies[0]);
});

test('R6 A fix: a blocked consumer holds only the producer jobs its needs reach; a cancelled job past its through gets its own row', async () => {
  // 9:1:1 needs 8:1 through 0 (8:1:1); 8:1:2 is cancelled too, and its only consumer 9:1:2 already runs, so no blocked row carries it.
  const res = result({
    jobs: [{ id: '8:1:1', state: 'cancelled', action: 'restart', slack: 0 }, { id: '8:1:2', state: 'cancelled', action: 'restart', slack: 0 },
      { id: '9:1:1', state: 'blocked', reason: 'producer_cancelled', action: 'restart', slack: 0 }, { id: '9:1:2', state: 'running', slack: 0 }],
    steps: [],
    next: [{ kind: 'blocked', jobIds: ['9:1:1'], node: '9:1', typeId: 9, reason: 'producer_cancelled', action: 'restart', slack: 0 }],
    plan: { nodes: [], makespan: 100, jobs: [
      { id: '8:1:1', typeId: 8, activity: 1, runs: 2, seconds: 50, facility: 'manufacturing', needs: [] },
      { id: '8:1:2', typeId: 8, activity: 1, runs: 3, seconds: 50, facility: 'manufacturing', needs: [] },
      { id: '9:1:1', typeId: 9, activity: 1, runs: 1, seconds: 60, facility: 'manufacturing', needs: [{ node: '8:1', through: 0 }] },
      { id: '9:1:2', typeId: 9, activity: 1, runs: 1, seconds: 60, facility: 'manufacturing', needs: [{ node: '8:1', through: 1 }] },
    ] },
  });
  const r = await rig(run(res), { replan: replanDep({ ok: true, draft: draft(), drift: [] }).deps });
  assert.equal(byT(r.root, 'step-row').length, 2);
  byT(r.root, 'step-copy')[1]!.fire('click', {}); await flush();
  assert.ok(r.copies[0]!.startsWith('Type 8 × 3 runs'), r.copies[0]);
});

test('R6 A fix: a cancelled job the plan no longer has (a basis_missing fallback leftover) draws no row, never a "Type 0" row', async () => {
  // track_facts.go: in the fallback jobs[] is pass 1 and plan.jobs pass 2 relabelled; passKeys leaves a pass-1 job pass 2 no longer needs unmapped.
  const res = cancelledHull('restart', { jobs: [{ id: '8:1:1', state: 'delivered', slack: 0 }, { id: '9:1:1', state: 'delivered', slack: 0 }, { id: '9:1:2', state: 'cancelled', action: 'restart', slack: 0 }] });
  const r = await rig(run(res), { replan: replanDep({ ok: true, draft: draft(), drift: [] }).deps });
  assert.equal(byT(r.root, 'step-row').length, 0);
});

test('R6 A fix on the real engine: Restart on a consumer of the cancelled 4312:1:1 (track-cancelled-schedule) copies 4312\'s plan job', { timeout: 900_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const { client } = await h.realClient();
  try {
    const res = await (client as unknown as { track(p: unknown): Promise<Record<string, unknown>> }).track(structuredClone(oracle(h, 'track-cancelled-schedule')));
    const restart = (res.next as Record<string, unknown>[]).filter((n) => n.kind === 'blocked' && n.reason === 'producer_cancelled' && n.action === 'restart');
    assert.ok(restart.length > 0, 'a consumer of 4312:1:1 is blocked producer_cancelled');
    assert.ok(restart.every((n) => n.runs === undefined), 'the engine\'s blocked entry has no runs');
    const pj = ((res.plan as Record<string, unknown>).jobs as Record<string, unknown>[]).find((j) => j.id === '4312:1:1')!;
    const r = await rig(run(res), { replan: replanDep({ ok: true, draft: draft(), drift: [] }).deps });
    const b = byT(r.root, 'step-copy').filter((x) => x.getAttribute('data-act') === 'restart');
    assert.equal(b.length, restart.length);
    b[0]!.fire('click', {}); await flush();
    assert.ok(r.copies[0]!.startsWith(`Type 4312 × ${String(pj.runs)} runs`), r.copies[0]);
  } finally { client.dispose(); }
});

// ---- The ask on a row of any Next kind ----------------------------------------------------------------------------------------------

test('K1.4 an open ask on a Deliver row shows on that row with data-kind=deliver, and its answer is sent', async () => {
  const asks: TrackAsk[] = [{ jobKey: 'j1', reason: 'runs_differ', candidates: [8841207] }];
  const r = await rig(run(result()), { asks });
  const a = one(r.root, 'job-ask');
  assert.equal(a.getAttribute('data-kind'), 'deliver');
  const row = byT(r.root, 'step-row').find((x) => x.getAttribute('data-group') === 'deliver')!;
  assert.equal(byT(row, 'job-ask').length, 1, 'the ask sits on the Deliver row');
  click(r.root, 'job-confirm', '8841207'); await flush();
  assert.deepEqual(r.answers, [[PID, 'j1', 8841207]]);
});

test('K1.4 the ask on a Start row keeps no data-kind', async () => {
  const asks: TrackAsk[] = [{ jobKey: 'j2', reason: 'several', candidates: [8841311, 8841320] }];
  const r = await rig(run(result()), { asks });
  assert.equal(one(r.root, 'job-ask').getAttribute('data-kind'), null);
});

// ---- The stage chips and the stage table ----------------------------------------------------------------------------------------
const STAGED = {
  nodes: [
    { key: 'h', typeId: 9, name: 'Avatar', depth: 0, stage: 'hull-assembly', jobIds: ['j6'] },
    { key: 'c1', typeId: 1, name: 'Capital Armor Plates', depth: 1, stage: 'capital-components', jobIds: ['j1', 'j4'] },
    { key: 'c2', typeId: 2, name: 'Capital Propulsion Engine', depth: 1, stage: 'capital-components', jobIds: ['j2', 'j3'] },
    { key: 'r1', typeId: 7, name: 'Fulleroferrocene', depth: 2, stage: 'reactions', jobIds: ['j5'] },
    { key: 'm', typeId: 34, name: 'Tritanium', depth: 2, jobIds: [] },
  ],
};

test('T2.6 the stage chips count delivered jobs per C8 stage of the plan, plus a Delivered chip for all stages', async () => {
  const r = await rig(run(result({ plan: STAGED })));
  const chips = byT(one(r.root, 'stage-chips'), 'stage-chip');
  assert.deepEqual(chips.map((c) => c.getAttribute('data-id')), ['reactions', 'capital', 'hull', 'delivered']);
  assert.deepEqual(chips.map(text), ['Reactions 1 / 1', 'Capital components 1 / 4', 'Hull assembly 0 / 1', 'Delivered 2 / 6']);
  assert.ok(chips.every((c) => c.getAttribute('aria-pressed') === 'false'));
  assert.equal(byT(r.root, 'stage-table').length, 0);
});

test('T2.6 a stage chip opens the table of its parts with done counts and a state; a second click closes it', async () => {
  const r = await rig(run(result({ plan: STAGED })));
  click(r.root, 'stage-chip', 'capital');
  assert.equal(byT(r.root, 'stage-chip').find((c) => c.getAttribute('data-id') === 'capital')!.getAttribute('aria-pressed'), 'true');
  const rows = byT(one(r.root, 'stage-table'), 'stage-row');
  assert.deepEqual(rows.map((x) => x.getAttribute('data-id')), ['capital-0', 'capital-1']);
  assert.deepEqual(rows.map((x) => classed(x, 'in-name')[0]!.textContent), ['Capital Armor Plates', 'Capital Propulsion Engine']);
  assert.deepEqual(rows.map((x) => classed(x, 'in-num')[0]!.textContent), ['1 / 2', '0 / 2']);
  assert.deepEqual(rows.map((x) => one(x, 'step-job-state').getAttribute('data-s')), ['ready', 'running']);
  assert.equal(text(one(r.root, 'stage-types')), '2 capital components types.');
  click(r.root, 'stage-chip', 'capital');
  assert.equal(byT(r.root, 'stage-table').length, 0);
});

test('T2.6 the Delivered chip lists every stage and the whole plan', async () => {
  const r = await rig(run(result({ plan: STAGED })));
  click(r.root, 'stage-chip', 'delivered');
  const rows = byT(one(r.root, 'stage-table'), 'stage-row');
  assert.deepEqual(rows.map((x) => classed(x, 'in-name')[0]!.textContent), ['Reactions', 'Capital components', 'Hull assembly', 'All stages']);
  assert.deepEqual(rows.map((x) => classed(x, 'in-num')[0]!.textContent), ['1 / 1', '1 / 4', '0 / 1', '2 / 6']);
  assert.deepEqual(rows.map((x) => one(x, 'step-job-state').getAttribute('data-s')), ['delivered', 'running', 'blocked', 'running']);
  assert.equal(text(one(r.root, 'stage-types')), 'All stages of the plan.');
});

test('T2.6 a plan with no staged jobs draws no stage chips', async () => {
  const r = await rig(run(result()));
  assert.equal(byT(r.root, 'stage-chips').length, 0);
});

test('Q21 Build: the offer lists the missing facility places pre-ticked under the consent line; no run before Recompute plan; untick excludes; none missing, no block', async () => {
  const got: Array<readonly number[] | undefined> = [];
  const mk = (places: Array<{ placeId: number; name: string }>) => ({ versions: 'x', places, run: async (p?: readonly number[]) => { got.push(p); } });
  const r = await rig(run(result()), { recompute: mk([{ placeId: 11, name: 'Sotiyo Home Forge' }, { placeId: 22, name: 'Tatara Home Reactions' }]) });
  const fp = one(r.root, 'facility-places');
  assert.equal(byT(fp, 'stock-place').length, 2);
  assert.deepEqual(byT(fp, 'stock-place').map((x) => [x.getAttribute('data-id'), x.getAttribute('aria-checked'), x.getAttribute('role')]), [['f0', 'true', 'checkbox'], ['f1', 'true', 'checkbox']], 'data-id as the wizard step 5 names facility places: f<index>');
  assert.match(text(fp), /Nothing is added until you click Recompute plan\./);
  assert.match(text(one(r.root, 'facility-consent')), /Ticking a facility lets Industry read the quantities you hold there through Assets\./);
  assert.equal(byT(one(r.root, 'recompute-offer'), 'facility-places').length, 1, 'inside the offer');
  assert.deepEqual(got, []);
  byT(r.root, 'stock-place')[0]!.fire('click', {});
  assert.equal(byT(r.root, 'stock-place')[0]!.getAttribute('aria-checked'), 'false');
  assert.equal(text(byT(r.root, 'stock-place')[0]!), 'Sotiyo Home Forge');
  assert.deepEqual(got, [], 'ticking writes nothing and runs nothing');
  click(r.root, 'recompute');
  await flush();
  assert.deepEqual(got, [[22]], 'the unticked place is not handed over');
  const l = await rig(run(result()), { recompute: mk([{ placeId: 11, name: 'A' }]) });
  click(l.root, 'recompute-later');
  assert.deepEqual(got, [[22]], 'Not now runs nothing');
  const none = await rig(run(result()), { recompute: mk([]) });
  assert.equal(byT(none.root, 'facility-places').length, 0);
  assert.equal(byT(none.root, 'recompute-offer').length, 1);
});

// ---- Item cells, copy name and the price trio on the Buy group ------------------------------------------------------------------------
const shape = (e: El): string => `${e.tag}${e.className ? `.${e.className.split(/\s+/).join('.')}` : ''}${e.getAttribute('data-t') ? `[${e.getAttribute('data-t')}]` : ''}`;
const kids = (e: El): string[] => e.kids.map(shape);
const stepRow = (root: El, id: string): El => { const r = byT(root, 'step-row').find((x) => x.getAttribute('data-id') === id); assert.ok(r, `row ${id}`); return r; };
const AMARR = 'Amarr VIII (Oris) - Emperor Family Academy';
const AMARR_REGION = 10000043, AMARR_STATION = 60008494;
const MINE: MyMarket = { v: 1, kind: 'hub', hub: 'amarr' };
const buyNext = (typeId: number, quantity: number) => ({ kind: 'buy', typeId, quantity, from: 60003760, slack: 0 });
/** Rows buy:0 (Morphite), buy:1 (Morphite again), buy:2 (Pyerite, not whole), haul:3. */
const BUYS = { next: [buyNext(36, 100), buyNext(36, 40), buyNext(35, 1.5), { kind: 'haul', typeId: 34, quantity: 10, from: 60003760, to: 1000, slack: 0 }], steps: [] };

async function priced(o: { market?: MyMarket; res?: Record<string, unknown>; live?: { market: MyMarket | null } } = {}) {
  doc.activeElement = null;
  const clock = new FakeClock(Date.parse(AS_OF) + 60_000);
  const broker = new FakeBroker(clock, 0);
  const book = new OrdersBook(clock, broker);
  let id = 0;
  for (const [t, price] of [[34, 6], [35, 12], [36, 50]] as const) {
    book.set(t, [[order({ order_id: ++id, type_id: t, price, volume_remain: 5000 })]]);
    book.set(t, [[order({ order_id: ++id, type_id: t, price: price - 1, volume_remain: 5000, location_id: AMARR_STATION })]], AMARR_REGION);
  }
  const base = book.port();
  const calls: string[] = [];
  const gateway = new EsiGateway({ esi: { get: (p) => { calls.push(p.path); return base.get(p); } }, clock, timer: clock });
  const data = new FakeData(clock, hubTable({ 34: 6, 35: 12, 36: 50 }), 0);
  const cache = new PriceCache({ gateway, data, clock, timer: clock, characterId: 90000001 });
  const subs = { n: 0 };
  const on = cache.on.bind(cache);
  cache.on = (fn) => { subs.n++; const off = on(fn); return () => { subs.n--; off(); }; };
  const store = await Store.open(new FakeStorage());
  if (o.market) await store.setMarket(o.market);
  const structures = new StructureMarkets({ gateway, clock, granted: async () => false, characters: () => [90000001] });
  const r = await rig(run(o.res ?? result(BUYS)), {
    extra: { cache, readOnly: { id: 'project', market: () => (o.live === undefined ? o.market : o.live.market) ?? null, pointer: 'Change for this project in Assumptions' }, structures, nowMs: clock.now, roster: { list: () => [{ id: 90000001, name: 'Pilot' }], refresh: async () => undefined } },
  });
  const land = async (): Promise<void> => { for (let i = 0; i < 3; i++) { for (let j = 0; j < 20; j++) await flush(); await clock.advance(1_000); await settle(); } };
  await land();
  return { ...r, root: r.root, view: r.view, copies: r.copies, clock, cache, store, calls, subs, land };
}
test('T12b carry: the read-only Home name follows the project Home when the page redraws', async () => {
  const live: { market: MyMarket | null } = { market: null };
  const r = await priced({ live });
  assert.equal(one(r.root, 'my-market-ro').textContent, 'Not used');
  live.market = MINE;
  stepRow(r.root, 'buy:0').fire('click', {});
  assert.equal(one(r.root, 'my-market-ro').textContent, AMARR, 'a redraw names the new Home');
});

const orderCalls = (calls: string[]): number => calls.filter((p) => p.endsWith('/orders')).length;

test('T-U5 every step row names its item in an item cell with the copy button; copying does not open the row', async () => {
  const r = await rig(run(result()));
  for (const row of byT(r.root, 'step-row')) {
    assert.equal(shape(row.kids[1]!), 'span.in-item[item]');
    assert.deepEqual(kids(row.kids[1]!), ['span.in-thumb[item-ico]', 'span.in-itx']);
    const itx = row.kids[1]!.kids[1]!;
    assert.deepEqual(kids(itx), ['span.in-itn', 'span.in-sub2']);
    assert.deepEqual(kids(itx.kids[0]!), ['span.in-name', 'button.in-copy-name[copy-name]']);
  }
  one(stepRow(r.root, 'buy:3'), 'copy-name').fire('click', {});
  assert.deepEqual(r.copies, ['Morphite']);
  assert.equal(stepRow(r.root, 'buy:3').getAttribute('aria-expanded'), 'false');
  assert.equal(byT(r.root, 'px').length, 0, 'no price reads, no price cells');
  assert.equal(byT(r.root, 'px-head').length, 0);
});

test('T-U5 the head and the stage rows carry the item cell; the delivered table stays plain', async () => {
  const r = await rig(run(result({ plan: STAGED })));
  const cell = one(r.root, 'build-head').kids[0]!;
  assert.equal(shape(cell), 'span.in-item[item]');
  assert.deepEqual(kids(cell), ['span.in-thumb[item-ico]', 'h3', 'button.in-copy-name[copy-name]']);
  assert.equal(cell.kids[2]!.getAttribute('aria-label'), 'Copy Avatar');
  assert.equal(text(cell.kids[1]!), 'Avatar · revision 2');
  click(r.root, 'stage-chip', 'capital');
  const row = byT(one(r.root, 'stage-table'), 'stage-row')[0]!;
  assert.equal(shape(row.kids[0]!), 'span.in-item[item]');
  assert.deepEqual(kids(row.kids[0]!), ['span.in-thumb[item-ico]', 'span.in-name', 'button.in-copy-name[copy-name]']);
  one(row, 'copy-name').fire('click', {});
  assert.deepEqual(r.copies, ['Capital Armor Plates']);
  click(r.root, 'stage-chip', 'delivered');
  assert.equal(byT(one(r.root, 'stage-table'), 'item').length, 0);
});

test('T-U5 buy rows show the price trio under the sub line and the Buy group names the hub and my market', async () => {
  const r = await priced({ market: MINE });
  const group = byT(r.root, 'step-group').find((g) => g.getAttribute('data-group') === 'buy')!;
  assert.deepEqual(kids(group).slice(0, 2), ['h4', 'div.in-px-head[px-head]']);
  assert.equal(text(one(group, 'px-head')), `S Jita sell · B Jita buy · M ${AMARR}`);
  const itx = stepRow(r.root, 'buy:0').kids[1]!.kids[1]!;
  assert.deepEqual(kids(itx), ['span.in-itn', 'span.in-sub2', 'span.in-pxw']);
  assert.equal(text(one(itx, 'px-sell')), 'S50.00');
  assert.match(text(one(itx, 'px-mine')), /^M49\.00/);
  assert.equal(byT(stepRow(r.root, 'buy:1'), 'px').length, 1);
  assert.equal(byT(stepRow(r.root, 'buy:2'), 'px').length, 0, 'a quantity that is not whole has no price');
  assert.equal(byT(stepRow(r.root, 'haul:3'), 'px').length, 0, 'haul rows have no price');
  assert.equal(byT(r.root, 'px-head').length, 1);
  assert.equal(byT(r.root, 'my-market').length, 0, 'the Build board draws no picker');
});

test('a type split over buy rows is covered or thin by the sum of its rows', async () => {
  const r = await priced({ market: MINE, res: result({ next: [buyNext(36, 3000), buyNext(36, 3000)], steps: [] }) });
  for (const id of ['buy:0', 'buy:1']) {
    assert.equal(one(stepRow(r.root, id), 'px').parentNode!.getAttribute('data-s'), 'thin', `${id}: 6000 needed, 5000 offered`);
    assert.match(text(one(stepRow(r.root, id), 'px-need')), /^Needs 6.000 /);
  }
});

test('a buy row keeps the price of my market when the hub has nothing for the type', async () => {
  const r = await priced({ market: MINE });
  const cell = r.cache.cell.bind(r.cache);
  r.cache.cell = () => undefined;
  await r.view.refresh();
  assert.match(text(one(stepRow(r.root, 'buy:0'), 'px-mine')), /^M49\.00/);
  r.cache.cell = cell;
});

test('T-U5 a click on the price does not open the row', async () => {
  const r = await priced();
  assert.ok(one(stepRow(r.root, 'buy:0'), 'px').dispatch('click').propagationStopped);
  assert.equal(stepRow(r.root, 'buy:0').getAttribute('aria-expanded'), 'false');
});

test('T-U5 prices are asked when the page is shown and when it reads again past expiry, never from a price event', async () => {
  const r = await priced({ market: MINE });
  const first = orderCalls(r.calls);
  assert.equal(first, 2, 'one type at the hub and at my market: a type whose only quantity is not whole is not asked');
  await r.view.refresh();
  await r.land();
  assert.equal(orderCalls(r.calls), first, 'nothing is due yet');
  await r.clock.advance(DEPTH_REUSE_MS);
  await r.cache.request([999]);
  await r.land();
  assert.equal(orderCalls(r.calls), first + 1, 'only the type this test asked for itself');
  await r.view.refresh();
  await r.land();
  assert.equal(orderCalls(r.calls), first + 3);
});

test('T-U5 a price event keeps the focus, and a disposed page stops listening and drawing', async () => {
  const r = await priced();
  const button = (): El => one(stepRow(r.root, 'buy:1'), 'copy-name');
  const before = button();
  before.focus();
  await r.cache.request([999]);
  assert.ok(button() !== before, 'the row was redrawn');
  assert.ok(doc.activeElement === button(), 'the same button of the same row has the focus');
  assert.equal(r.subs.n, 1);
  r.view.dispose();
  assert.equal(r.subs.n, 0);
  const kept = byT(r.root, 'build-head')[0]!;
  await r.view.refresh();
  assert.ok(byT(r.root, 'build-head')[0] === kept, 'nothing is drawn after dispose');
});

test('T-U5 a redraw does not pull the focus back to the copy fallback field', async () => {
  const r = await rig(run(result()), { copy: false });
  const shows: unknown[] = [];
  const el = doc.createElement('div').constructor.prototype as { scrollIntoView(o?: unknown): void };
  const own = Object.getOwnPropertyDescriptor(el, 'scrollIntoView');
  el.scrollIntoView = function (this: unknown, o?: unknown): void { shows.push(o); };
  click(r.root, 'step-row', 'start:1');
  click(r.root, 'step-copy');
  await flush();
  assert.ok(doc.activeElement === one(r.root, 'copy-field'), 'selected once, when it appears');
  if (own === undefined) delete (el as { scrollIntoView?: unknown }).scrollIntoView; else Object.defineProperty(el, 'scrollIntoView', own);
  assert.deepEqual(shows, [{ block: 'nearest' }], 'and brought into view');
  let selected = 0;
  const proto = one(r.root, 'copy-field').constructor.prototype as { select?: () => void };
  const select = Object.getOwnPropertyDescriptor(proto, 'select');
  proto.select = () => { selected++; };
  await r.view.refresh();
  await flush();
  if (select === undefined) delete proto.select; else Object.defineProperty(proto, 'select', select);
  assert.ok(doc.activeElement === one(r.root, 'copy-field'));
  assert.equal(selected, 0, 'a redraw does not select it again: the user may have selected a part of the text');
  const other = one(stepRow(r.root, 'buy:3'), 'copy-name');
  other.focus();
  await r.view.refresh();
  await flush();
  assert.ok(doc.activeElement === one(stepRow(r.root, 'buy:3'), 'copy-name'));
});

test('T-U5 the Track pages hand Build the price reads with the Settings hub and dispose it when the page goes', async () => {
  let subs = 0;
  const res = run(result({ next: [buyNext(36, 100)] }));
  const session = {
    onRun: () => () => undefined, recompute: () => undefined, typeName: () => 'x', placeName: () => 'p', replan: () => undefined, replanReason: () => null,
    runner: { noticeSeen: () => undefined, latest: () => res, asks: () => [], answer: async () => undefined, runOnce: async () => ({ projects: [res], stockAsOf: null, jobsAsOf: null }) },
  };
  const cache = { on: () => { subs++; return () => { subs--; }; }, cell: () => undefined, request: async () => undefined, requestMarket: async () => undefined, marketCell: () => undefined };
  const store = { getProjectIndex: () => [], getMarket: () => null, listFacilities: () => [], getSettings: () => ({ hub: 'amarr' }) };
  const pages = createTrackPages({ session, store, cache, assets: createAssetsSource({ call: new FakeAssets().call }), nowMs: () => NOW, characters: [], showPriority: () => undefined } as unknown as TrackPagesDeps);
  const root = mount(doc.createElement('div'));
  const into = root as unknown as HTMLElement;
  pages.openBuild(into, PID, () => undefined); await flush(); await flush();
  assert.equal(subs, 1);
  assert.equal(text(one(root, 'px-head')), 'S Amarr sell · B Amarr buy', 'a project with no Home has no M');
  assert.equal(byT(root, 'my-market').length, 0, 'no picker');
  pages.openBuild(into, PID, () => undefined); await flush();
  assert.equal(subs, 1, 'the second page replaced the first');
  click(root, 'back');
  assert.equal(subs, 0, 'Back disposes it');
});

test('UX-I-06: no raw code or id reaches a blocked step', async () => {
  const CODE = /\b[a-z]+_[a-z_]+\b/;
  for (const [reason, action] of [['producer_cancelled', 'restart'], ['producer_skipped', 'restart'], ['node_blocked', 'replan'], ['input_short', 'buy'], ['reserved_elsewhere', 'change_priority'], ['no_blueprint', 'buy_instead'], ['brand_new_code', 'replan']] as const) {
    const r = await rig(run(result({ next: [{ ...blockedRow(reason, action), jobIds: ['3:5:1', '3:5:2'] }] })));
    byT(r.root, 'step-row')[0]!.fire('click', {});
    const t = text(r.root);
    assert.equal(CODE.test(t), false, `${reason}: ${t.match(CODE)?.[0]}`);
    assert.equal(t.includes('3:5:1'), false, `${reason}: no plan job id`);
    assert.equal(t.includes('Affects'), true);
    assert.equal(t.includes('2 jobs'), true, `${reason}: the count of jobs`);
  }
  const r = await rig(run(result({ next: [blockedRow('no_blueprint', 'buy_instead')] })));
  assert.equal(text(one(r.root, 'step-row')).includes('No blueprint is available for it'), true);
});

test('UX-I-06: a blocked step with ESI job ids names them', async () => {
  const r = await rig(run(result({ next: [{ ...blockedRow('node_blocked', 'replan'), esiJobIds: [8841207] }] })));
  byT(r.root, 'step-row')[0]!.fire('click', {});
  assert.equal(text(r.root).includes('8841207'), true);
});
