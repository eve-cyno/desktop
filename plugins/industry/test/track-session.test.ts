// The Track session: the runner plus what the views need from it. Names from the engine's answers, the "held by"
// lines from the reservation the project's Track saw, notifications from one run to the next, the engine/SDE recompute offer and
// the Re-plan prompt a facility profile edit raises.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './fakes/storage.js';
import { FakeAssets, bareJob, stockRow } from './fakes/assets.js';
import type { JobRow } from '../src/assets/types.js';
import { A, B, P, SKILLS, T0, fakeTimer, pid, project, settle } from './fakes/runner.js';
import type { FacilityProfile } from '../src/store/schema.js';
import { createAssetsSource } from '../src/assets/client.js';
import { Store } from '../src/store/store.js';
import type { TrackInput } from '../src/track/input.js';
import { UNNAMED_PILOTS } from '../src/track/replan.js';
import { createTrackSession } from '../src/track/session.js';
import type { RunnerLive } from '../src/track/runner.js';
import { ENCRYPTION_IDS, SCIENCE_IDS } from '../src/plan/invention-skills.js';
import type { RepricePrices } from '../src/project/reprice-prices.js';

const ENGINE = '2.2.0';
const SDE = '3700000_20261201';

/** An engine that names its nodes and answers job states from `states` (job id -> state), plus the `short` lines of `short`. */
function engine(o: { states: Map<string, string>; short?: Map<string, number[]>; engineVersion?: string; sdeBuild?: string; plans?: unknown[]; tracks?: unknown[]; unnamed?: number; recipe?: (p: { typeId: number }) => Promise<unknown> }) {
  const named = (n: { typeId: number; name: string }) => (n.typeId === o.unnamed ? { ...n, name: '' } : n);
  const plan = (p: unknown) => {
    o.plans?.push(structuredClone(p));
    const wip = (p as { wip?: unknown }).wip;
    return Promise.resolve({
      engineVersion: o.engineVersion ?? ENGINE, sdeBuild: o.sdeBuild ?? SDE, frozen: {}, stockTaken: [], carried: {},
      nodes: [{ typeId: 34, name: 'Tritanium', key: '34:0' }, { typeId: 35, name: 'Pyerite', key: '35:0' }, { typeId: 1001, name: 'Rifter', key: '1001:1' }].map(named),
      jobs: [{ id: 'j1', typeId: 1001 }, { id: 'j2', typeId: 35 }], wip,
    });
  };
  const track = (p: unknown) => {
    o.tracks?.push(p);
    const ti = p as TrackInput;
    const target = (ti.input.targets as { typeId: number }[])[0]!.typeId;
    const jobs = ['j1', 'j2'].map((id) => ({ id, state: o.states.get(`${target}:${id}`) ?? 'planned', short: (o.short?.get(`${target}:${id}`) ?? []).map((t) => ({ typeId: t, quantity: 1 })) }));
    return Promise.resolve({
      claimsOpen: ti.revision.basis?.claims ?? [], plan: { jobs: [{ id: 'j1', typeId: 1001 }, { id: 'j2', typeId: 35 }], nodes: [{ typeId: 34, name: 'Tritanium' }, { typeId: 35, name: 'Pyerite' }, { typeId: 1001, name: 'Rifter' }].map(named) },
      jobs, record: [], ask: [], next: [], warnings: [], drift: [], replanBase: { stock: {}, stockPlaces: [], wip: {}, rows: {}, facts: [] }, schedule: { makespan: 0 },
    });
  };
  return { plan, track, recipe: o.recipe ?? (() => Promise.resolve({ name: 'Rifter' })), search: () => Promise.resolve([]) };
}

async function setup(o: {
  states?: Map<string, string>; short?: Map<string, number[]>; engineVersion?: string; sdeBuild?: string; specs?: Parameters<typeof project>[1][];
  live?: () => Promise<RunnerLive>; jobs?: JobRow[]; prices?: RepricePrices; unnamed?: number; recipe?: (p: { typeId: number }) => Promise<unknown>;
} = {}) {
  const store = await Store.open(new FakeStorage(), { now: () => T0 });
  for (const s of o.specs ?? [{ id: A, target: 1001, claim: 60, created: T0 - 3000 }]) await project(store, s);
  const fake = new FakeAssets();
  fake.asOf = T0;
  fake.stock = [stockRow(34, P, 100), stockRow(35, P, 5)];
  if (o.jobs !== undefined) fake.jobs = o.jobs;
  const plans: unknown[] = [];
  const tracks: unknown[] = [];
  fake.places = [{ placeId: P, name: 'Jita IV - Moon 4', systemId: 30000142, kind: 'station', holderKinds: ['char'] }];
  const states = o.states ?? new Map<string, string>();
  const shown: { title: string; body?: string }[] = [];
  const api = { notifications: { show: (p: { title: string; body?: string }) => { shown.push(p); return Promise.resolve({ id: String(shown.length) }); } } };
  const clock = { t: T0, now() { return clock.t; } };
  const session = createTrackSession({
    store, client: engine({ states, plans, tracks, ...(o.unnamed === undefined ? {} : { unnamed: o.unnamed }), ...(o.recipe === undefined ? {} : { recipe: o.recipe }), ...(o.short === undefined ? {} : { short: o.short }), ...(o.engineVersion === undefined ? {} : { engineVersion: o.engineVersion }), ...(o.sdeBuild === undefined ? {} : { sdeBuild: o.sdeBuild }) }),
    assets: createAssetsSource({ call: fake.call }), live: o.live ?? (() => Promise.resolve({ skills: SKILLS })), clock, timer: fakeTimer(), api,
    ...(o.prices === undefined ? {} : { prices: o.prices }),
  });
  return { store, session, states, shown, fake, plans, tracks };
}

test('session: a job that turns ready notifies once, by name and project, and the first run never does', async () => {
  const { session, states, shown } = await setup();
  states.set('1001:j1', 'running');
  await session.runner.runOnce();
  assert.equal(shown.length, 0, 'no previous run: nothing to compare');
  states.set('1001:j1', 'ready');
  await session.runner.runOnce();
  assert.deepEqual(shown.map((s) => s.title), ['Ready to deliver: Rifter (0a)']);
  await session.runner.runOnce();
  assert.equal(shown.length, 1, 'still ready: no second alert');
  states.set('1001:j2', 'blocked');
  await session.runner.runOnce();
  states.set('1001:j2', 'materials_ready');
  await session.runner.runOnce();
  assert.deepEqual(shown.map((s) => s.title).slice(1), ['Step unblocked: Pyerite (0a)']);
});

test('session: a stock-short line notifies once, and the switch in the settings turns it off', async () => {
  const short = new Map<string, number[]>();
  const { session, shown } = await setup({ short });
  await session.runner.runOnce();
  short.set('1001:j1', [34]);
  await session.runner.runOnce();
  await session.runner.runOnce();
  assert.deepEqual(shown.map((s) => s.title), ['Stock short: Tritanium (0a)']);

  const off = new Map<string, number[]>();
  const s2 = await setup({ short: off });
  await s2.store.setSettings({ ...s2.store.getSettings(), notifications: { stockShort: false } });
  await s2.session.runner.runOnce();
  off.set('1001:j1', [34]);
  await s2.session.runner.runOnce();
  assert.equal(s2.shown.length, 0);
});

test('session: names come from the engine answers and the Assets places, and onRun listeners hear each run after them', async () => {
  const { session } = await setup();
  assert.equal(session.typeName(34), undefined);
  const heard: (string | undefined)[] = [];
  const off = session.onRun(() => { heard.push(session.placeName(P)); });
  await session.runner.runOnce();
  assert.equal(session.typeName(34), 'Tritanium');
  assert.equal(session.typeName(1001), 'Rifter');
  assert.deepEqual(heard, ['Jita IV - Moon 4']);
  off();
  await session.runner.runOnce();
  assert.equal(heard.length, 1, 'an unsubscribed listener hears nothing');
});

test('KI-39: a node the engine gives no name, as a blueprint to copy, is named by its recipe, on Track and in an alert', async () => {
  const asked: number[] = [];
  let fail = true;
  const { session, states, shown } = await setup({ unnamed: 1001, recipe: (p) => { asked.push(p.typeId); return fail ? Promise.reject(new Error('busy')) : Promise.resolve({ name: 'Vexor Blueprint' }); } });
  states.set('1001:j1', 'running');
  await session.runner.runOnce();
  assert.equal(session.typeName(1001), undefined, 'a failed lookup does not fail the run');
  fail = false;
  await session.runner.runOnce();
  assert.equal(session.typeName(1001), 'Vexor Blueprint');
  const n = asked.length;
  states.set('1001:j1', 'ready');
  await session.runner.runOnce();
  assert.deepEqual(shown.map((s) => s.title), ['Ready to deliver: Vexor Blueprint (0a)']);
  assert.deepEqual([asked.length, new Set(asked).size], [n, 1], 'asked until it has the name');
});

test('session: held and reserved name the higher projects that hold a type the project uses, with the stock it would see', async () => {
  const { session } = await setup({ specs: [{ id: A, target: 1001, claim: 60, created: T0 - 3000 }, { id: B, target: 1002, claim: 30, created: T0 - 2000 }] });
  assert.equal(session.held(B), null, 'nothing before a run');
  await session.runner.runOnce();
  assert.deepEqual(session.held(B), { typeId: 34, units: 60, of: 100, by: ['0a'] });
  assert.equal(session.held(A), null, 'the first project holds, it is not held');
  assert.deepEqual(session.reserved(B)(34), { units: 60, by: ['0a'] });
  assert.equal(session.reserved(B)(35), null);
  assert.equal(session.reserved(A)(34), null);
});

test('session: Q3, a newer engine or SDE than the head was planned with is offered, naming both, and run writes revision 2', async () => {
  const { session, store } = await setup();
  assert.equal(session.recompute(A), undefined, 'no versions known before a run');
  await session.runner.runOnce();
  const offer = session.recompute(A);
  assert.equal(offer?.versions, 'Calculations 2.1.0 → 2.2.0 · Game data 3682781 → 3700000');
  await offer!.run();
  const head = store.getProjectIndex().find((e) => e.id === A)!;
  assert.equal(head.headRev, 2);
  assert.equal(store.getRev(A, 2)?.engineVersion, ENGINE);
  assert.equal(session.recompute(A), undefined, 'the new head has the current versions');

  const same = await setup({ engineVersion: '2.1.0', sdeBuild: '3682781_20261110' });
  await same.session.runner.runOnce();
  assert.equal(same.session.recompute(A), undefined, 'same versions: no offer');
});

test('session: Recompute says in the project\'s notice why the plan did not get its characters, until a page has shown it', async () => {
  const run = async (signedIn: number[]) => {
    const { session } = await setup({ live: () => Promise.resolve({ skills: SKILLS, charSkills: new Map(signedIn.map((id) => [id, SKILLS])), signedIn }) });
    await session.runner.runOnce();
    session.runner.noticeSeen(A);
    await session.recompute(A)!.run();
    const notice = async (): Promise<string | undefined> => { await session.runner.runOnce(); const x = session.runner.latest(A); return x?.ok === true ? x.notice : 'failed'; };
    const seen = [await notice(), await notice()];
    session.runner.noticeSeen(A);
    return [...seen, await notice()];
  };
  assert.deepEqual(await run([90000001, 90000002]), [`${UNNAMED_PILOTS}.`, `${UNNAMED_PILOTS}.`, undefined]);
  assert.deepEqual(await run([90000001]), [undefined, undefined, undefined]);
});

test('session: a facility profile edit marks the projects that plan with it; the re-plan takes the edited profile and clears the mark', async () => {
  const { session, store } = await setup({ specs: [{ id: A, target: 1001, created: T0 - 3000 }, { id: B, target: 1002, created: T0 - 2000 }] });
  const F1 = pid(0xf1), F2 = pid(0xf2);
  const profile: FacilityProfile = {
    id: F1, label: 'Sotiyo', kind: 'structure', structureTypeId: 35827, systemId: 30000142, security: 'null',
    rigTypeIds: [], source: { label: 'user', systemId: 'user', structureTypeId: 'user' },
  };
  const index = store.getProjectIndex();
  const head = store.getRev(A, 1)!;
  // A plans with profile F1 (its snapshot from before the edit); B with none.
  await store.addRevision({ ...index.find((e) => e.id === A)!, headRev: 2 }, { ...head, rev: 2, baseRev: 1, input: { ...head.input, facilities: { [F1]: { structureTypeId: 35825, rigTypeIds: [], security: 'null', systemId: 30000142 } }, assign: { manufacturing: F1 } } });
  session.facilityChanged({ ...profile, id: F2, label: 'Other' });
  assert.equal(session.replanReason(A), null, 'a profile the project does not use');
  await store.putFacility(profile);
  session.facilityChanged(profile);
  assert.equal(session.replanReason(A), 'The facility "Sotiyo" changed since revision 2 was planned.');
  assert.equal(session.replanReason(B), null);

  await session.runner.runOnce();
  const rp = session.replan(A);
  const planned = await rp.plan();
  assert.ok(planned.ok, planned.ok ? '' : planned.message);
  assert.equal((planned.draft.rev.input.facilities as Record<string, { structureTypeId: number }>)[F1]!.structureTypeId, 35827, 'the profile as edited');
  const saved = await rp.save(planned.draft);
  assert.ok(saved.ok);
  assert.equal(session.replanReason(A), null, 'a saved re-plan clears the mark');
  await settle();
});

test('session: a re-plan revision\'s Plan call carries the slot totals and busyUntil the project\'s Track saw (IND-M8 T1.6)', async () => {
  const CHAR = 90000001, totals = { manufacturing: 11, science: 1, reactions: 1 };
  const { session, plans } = await setup({
    live: () => Promise.resolve({ skills: SKILLS, slots: new Map([[CHAR, totals]]), charSkills: new Map([[CHAR, SKILLS]]) }),
    jobs: [bareJob(7, { startAt: T0 - 600_000, endAt: T0 + 3_600_000 })],
  });
  await session.runner.runOnce();
  plans.length = 0;
  const planned = await session.replan(A).plan();
  assert.ok(planned.ok, planned.ok ? '' : planned.message);
  assert.ok(plans.length > 0, 'the re-plan called Plan');
  for (const p of plans) {
    const snaps = (p as { snapshots?: Record<string, unknown> }).snapshots ?? {};
    assert.deepEqual(snaps.slots, { [CHAR]: totals });
    assert.deepEqual(snaps.busyUntil, { [CHAR]: { manufacturing: [3600] } });
    assert.equal(snaps.skills, undefined, 'no character named: no per-character skills');
  }
  await settle();
});

// ---- the recompute offer lists the plan's facility places the project does not read yet --------------------------------------------------
const FAC_A = pid(0xa1), FAC_B = pid(0xa2);
const PLACE_A = 60003760, PLACE_B = 1030000002711;
async function withFacilities(o: { stockPlaces?: number[] } = {}) {
  const r = await setup();
  const mk = (id: string, label: string, place: { stationId?: number; structureId?: number }): FacilityProfile => ({
    id, label, kind: place.structureId === undefined ? 'npc' : 'structure', systemId: 30000142, security: 'high', rigTypeIds: [],
    source: { label: 'user', systemId: 'user', ...(place.structureId === undefined ? {} : { structureTypeId: 'user' }) }, ...(place.structureId === undefined ? {} : { structureTypeId: 35827 }), ...place,
  } as FacilityProfile);
  await r.store.putFacility(mk(FAC_A, 'Jita NPC', { stationId: PLACE_A }));
  await r.store.putFacility(mk(FAC_B, 'Home Sotiyo', { structureId: PLACE_B }));
  const index = r.store.getProjectIndex();
  const head = r.store.getRev(A, 1)!;
  const snap = { structureTypeId: 35827, rigTypeIds: [], security: 'null', systemId: 30000142 };
  await r.store.addRevision({ ...index.find((e) => e.id === A)!, headRev: 2 }, {
    ...head, rev: 2, baseRev: 1,
    input: { ...head.input, facilities: { [FAC_A]: snap, [FAC_B]: snap }, assign: { manufacturing: FAC_A, reactions: FAC_B }, ...(o.stockPlaces === undefined ? {} : { stockPlaces: o.stockPlaces }) },
  });
  await r.session.runner.runOnce();
  return r;
}
const writers = (store: Store): string[] => Object.getOwnPropertyNames(Object.getPrototypeOf(store)).filter((n) => /^(put|add|set|delete|append|save|remove)/.test(n));

test('session: Q21, the offer names the plan facility places stockPlaces lacks; nothing is stored until run', async () => {
  const { session, store } = await withFacilities({ stockPlaces: [PLACE_A] });
  const calls: string[] = [];
  for (const n of writers(store)) { const f = (store as unknown as Record<string, (...a: unknown[]) => unknown>)[n]!; (store as unknown as Record<string, unknown>)[n] = (...a: unknown[]) => { calls.push(n); return f.apply(store, a); }; }
  const offer = session.recompute(A);
  assert.deepEqual(offer?.places, [{ placeId: PLACE_B, name: 'Home Sotiyo' }], 'only the place the project does not read');
  assert.deepEqual(calls, [], 'building the offer writes nothing');
  assert.deepEqual(store.getRev(A, 2)?.input.stockPlaces, [PLACE_A]);
});

test('session: Q21, run adds only the ticked places to the new revision, then recomputes; unticked places are not added', async () => {
  const both = await withFacilities();
  assert.deepEqual(both.session.recompute(A)?.places.map((p) => p.placeId), [PLACE_A, PLACE_B]);
  await both.session.recompute(A)!.run([PLACE_B]);
  assert.equal(both.store.getProjectIndex().find((e) => e.id === A)!.headRev, 3);
  assert.deepEqual(both.store.getRev(A, 3)?.input.stockPlaces, [PLACE_B, P].sort((a, b) => a - b), 'the stored place plus only the ticked one');
  assert.equal(both.store.getRev(A, 3)?.engineVersion, ENGINE);
  assert.deepEqual(both.store.getRev(A, 2)?.input.stockPlaces, [P], 'the old revision is untouched');

  const none = await withFacilities({ stockPlaces: [PLACE_A] });
  await none.session.recompute(A)!.run([]);
  assert.deepEqual(none.store.getRev(A, 3)?.input.stockPlaces, [PLACE_A], 'nothing ticked: stockPlaces as it was');
  const stray = await withFacilities({ stockPlaces: [PLACE_A] });
  await stray.session.recompute(A)!.run([999]);
  assert.deepEqual(stray.store.getRev(A, 3)?.input.stockPlaces, [PLACE_A], 'an id the offer did not list is ignored');
});

test('session: Q21, an edited facility profile plus a ticked place plans with the edited profile, as the nothing-ticked click does', async () => {
  const edit = async (r: Awaited<ReturnType<typeof withFacilities>>): Promise<void> => {
    const p = r.store.getFacility(FAC_B)!;
    const edited = { ...p, structureTypeId: 35825 } as FacilityProfile;
    await r.store.putFacility(edited);
    r.session.facilityChanged(edited);
  };
  const plain = await withFacilities({ stockPlaces: [PLACE_A] });
  await edit(plain);
  assert.notEqual(plain.session.replanReason(A), null);
  await plain.session.recompute(A)!.run([]);
  const fac = (r: Awaited<ReturnType<typeof withFacilities>>) => (r.store.getRev(A, 3)?.input.facilities as Record<string, { structureTypeId: number }>)[FAC_B]!.structureTypeId;
  assert.equal(fac(plain), 35825, 'nothing ticked: the edited profile');

  const ticked = await withFacilities({ stockPlaces: [PLACE_A] });
  await edit(ticked);
  assert.equal(ticked.session.replanReason(A), 'The facility "Home Sotiyo" changed since revision 2 was planned.');
  await ticked.session.recompute(A)!.run([PLACE_B]);
  assert.equal(fac(ticked), 35825, 'a ticked place: the edited profile too');
  assert.deepEqual(ticked.store.getRev(A, 3)?.input.stockPlaces, [PLACE_A, PLACE_B].sort((a, b) => a - b), 'and the ticked place');
  assert.equal(ticked.session.replanReason(A), null, 'the saved re-plan took the edit: the mark clears');
});

test('session: ind-ux F2, a running project keeps the rigs of its NPC profile until the profile is edited; the re-plan after an edit plans with none', async () => {
  const legacy = async () => {
    const r = await withFacilities({ stockPlaces: [PLACE_A] });
    const p = { ...r.store.getFacility(FAC_A)!, rigTypeIds: [37146], taxE4: 100 } as FacilityProfile;
    await r.store.putFacility(p);
    const index = r.store.getProjectIndex();
    const h = r.store.getRev(A, 2)!;
    const snap = { structureTypeId: 0, rigTypeIds: [37146], security: 'high', systemId: 30000142, taxE4: 100 };
    await r.store.addRevision({ ...index.find((e) => e.id === A)!, headRev: 3 }, { ...h, rev: 3, baseRev: 2, input: { ...h.input, facilities: { ...(h.input.facilities as object), [FAC_A]: snap } } });
    return { r, p };
  };
  const facOf = (r: Awaited<ReturnType<typeof withFacilities>>, rev: number) => JSON.stringify((r.store.getRev(A, rev)?.input.facilities as Record<string, unknown>)[FAC_A]);
  const kept = await legacy();
  assert.equal(kept.r.session.replanReason(A), null, 'not edited: nothing marks the project');
  await kept.r.session.recompute(A)!.run([PLACE_B]);
  assert.match(facOf(kept.r, 4), /"rigTypeIds":\[37146\]/, 'not edited: the stored facilities are unchanged');
  assert.match(facOf(kept.r, 4), /"taxE4":100/);
  const moved = await legacy();
  moved.r.session.facilityChanged(moved.p);
  await moved.r.session.recompute(A)!.run([]);
  assert.match(facOf(moved.r, 4), /"rigTypeIds":\[\]/, 'after an edit: no rigs');
  assert.ok(!facOf(moved.r, 4).includes('taxE4'), 'after an edit: no tax');
  assert.match(facOf(moved.r, 3), /"rigTypeIds":\[37146\]/, 'the old revision is untouched');
});

test('session: Q21, a click on an offer built for an older head is refused and writes nothing', async () => {
  const { session, store } = await withFacilities({ stockPlaces: [PLACE_A] });
  const offer = session.recompute(A)!;
  const entry = store.getProjectIndex().find((e) => e.id === A)!;
  const h = store.getRev(A, 2)!;
  await store.addRevision({ ...entry, headRev: 3 }, { ...h, rev: 3, baseRev: 2, input: { ...h.input, stockPlaces: [] } });
  await assert.rejects(offer.run([PLACE_B]), /changed since/);
  assert.equal(store.getProjectIndex().find((e) => e.id === A)!.headRev, 3, 'no revision written');
  assert.deepEqual(store.getRev(A, 3)?.input.stockPlaces, []);
});

test('session: Q21, nothing ticked keeps the stored stockPlaces verbatim; a ticked click writes the list sorted, as the wizard does', async () => {
  const none = await withFacilities({ stockPlaces: [P, PLACE_A] });
  await none.session.recompute(A)!.run([]);
  assert.deepEqual(none.store.getRev(A, 3)?.input.stockPlaces, [P, PLACE_A], 'untouched, order included');
  const one = await withFacilities({ stockPlaces: [P, PLACE_A] });
  await one.session.recompute(A)!.run([PLACE_B]);
  assert.deepEqual(one.store.getRev(A, 3)?.input.stockPlaces, [PLACE_A, PLACE_B, P], 'sorted, as wizard-plan.ts writes it');
});

test('session: Q21, no missing facility place: an empty list', async () => {
  const { session } = await withFacilities({ stockPlaces: [PLACE_A, PLACE_B] });
  assert.deepEqual(session.recompute(A)?.places, []);
});

test('session: the re-plan seam\'s undo reaches undoReplan with the session clock and passes the ask through (IND-STEP0 T15a)', async () => {
  const { store, session } = await setup();
  const entry = store.getProjectIndex().find((e) => e.id === A)!;
  const head = store.getRev(A, 1)!;
  await store.addRevision({ ...entry, headRev: 2 }, { ...structuredClone(head), rev: 2, baseRev: 1, createdAt: T0 - 1000 });
  await store.appendFacts(A, [{ id: pid(0xf01), at: new Date(T0 - 500).toISOString(), kind: 'job_linked', jobKey: '36:1:1', esiJobId: 9001 }]);
  const change = { n: 1, summary: entry.summary, newKeys: ['36:1:1'], records: [] };
  assert.deepEqual(await session.replan(A).undo(change, 0), { ok: false, ask: 1 });
  assert.equal(store.getProjectIndex().find((e) => e.id === A)!.headRev, 2, 'nothing written');
  const r = await session.replan(A).undo(change, 1);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([r.rev.rev, r.rev.baseRev, r.rev.createdAt], [3, 2, T0], 'revision n+2 at the session clock');
  await settle();
});

// ---- the seam's read-only preview, and Undo clears the facility mark --------------------------------------------------------
const spy = (store: Store): string[] => {
  const calls: string[] = [];
  for (const n of writers(store)) { const f = (store as unknown as Record<string, (...a: unknown[]) => unknown>)[n]!; (store as unknown as Record<string, unknown>)[n] = (...a: unknown[]) => { calls.push(n); return f.apply(store, a); }; }
  return calls;
};
const editFacB = async (r: Awaited<ReturnType<typeof withFacilities>>): Promise<void> => {
  const edited = { ...r.store.getFacility(FAC_B)!, structureTypeId: 35825 } as FacilityProfile;
  await r.store.putFacility(edited);
  r.session.facilityChanged(edited);
};

test('session: the seam\'s preview answers pass 1\'s jobs and writes nothing (IND-STEP0 T15c1)', async () => {
  const { session, store, plans, tracks } = await setup();
  await session.runner.runOnce();
  plans.length = 0; tracks.length = 0;
  const calls = spy(store);
  assert.deepEqual(await session.replan(A).preview(), { pass1Jobs: [] }, 'the fake engine\'s jobs carry no runs or seconds');
  assert.deepEqual(calls, [], 'a preview writes nothing');
  assert.deepEqual([tracks.length, plans.length], [1, 1], 'the head Track and one Plan');
  await settle();
});

test('session: after a facility edit the preview plans with the edited profile, as plan() does (IND-STEP0 T15c1)', async () => {
  const r = await withFacilities();
  await editFacB(r);
  r.plans.length = 0;
  assert.notEqual(await r.session.replan(A).preview(), null);
  assert.equal(r.plans.length, 1);
  assert.equal((r.plans[0] as { facilities: Record<string, { structureTypeId: number }> }).facilities[FAC_B]!.structureTypeId, 35825, 'the profile as edited');
  assert.notEqual(r.session.replanReason(A), null, 'a preview does not clear the mark');
  await settle();
});

test('session: a preview that fails answers null and never throws (IND-STEP0 T15c1)', async () => {
  const { session, store } = await setup();
  await session.runner.runOnce();
  (store as unknown as { getProjectIndex: () => unknown[] }).getProjectIndex = () => [];
  assert.equal(await session.replan(A).preview(), null);
  const r = await withFacilities();
  await editFacB(r);
  (r.store as unknown as { getFacility: () => never }).getFacility = () => { throw new Error('unreadable'); };
  assert.equal(await r.session.replan(A).preview(), null, 'an unreadable facility');
  await settle();
});

test('session: a written Undo clears the facility mark, as a saved re-plan does (IND-STEP0 T15c1, S3)', async () => {
  const r = await withFacilities();
  await editFacB(r);
  const entry = r.store.getProjectIndex().find((e) => e.id === A)!;
  await r.store.addRevision({ ...entry, headRev: 3 }, { ...structuredClone(r.store.getRev(A, 2)!), rev: 3, baseRev: 2 });
  assert.notEqual(r.session.replanReason(A), null);
  const u = await r.session.replan(A).undo({ n: 2, summary: entry.summary, newKeys: [], records: [] }, 0);
  assert.ok(u.ok, JSON.stringify(u));
  assert.equal(r.session.replanReason(A), null, 'the written Undo clears the mark');
  await settle();
});

test('session: a Longest change whose cap moves no node makes three engine calls; Undo makes none (IND-STEP0 T15c1)', async () => {
  const { session, store, plans, tracks } = await setup();
  await session.runner.runOnce();
  plans.length = 0; tracks.length = 0;
  const p = await session.replan(A).plan({ assume: { longestJobS: 604_800, fromSlots: true } });
  assert.ok(p.ok, p.ok ? '' : p.message);
  assert.equal(tracks.length + plans.length, 3, 'the head Track, pass 1, the new revision\'s Track');
  const saved = await session.replan(A).save(p.draft);
  assert.ok(saved.ok);
  plans.length = 0; tracks.length = 0;
  const entry = store.getProjectIndex().find((e) => e.id === A)!;
  const u = await session.replan(A).undo({ n: 1, summary: entry.summary, newKeys: p.draft.newKeys, records: p.draft.records }, 0);
  assert.ok(u.ok, JSON.stringify(u));
  assert.equal(tracks.length + plans.length, 0, 'Undo calls no engine');
  await settle();
});

// The invention levels a Reset of the Invention skills row takes, from the levels the live read cached.
const at = (sci: number, enc: number): Map<number, number> => new Map([
  ...SCIENCE_IDS.map((id) => [id, sci] as const), ...ENCRYPTION_IDS.map((id) => [id, enc] as const),
]);
const levelsLive = (levels: RunnerLive['levels']) => () => Promise.resolve({ skills: SKILLS, ...(levels === undefined ? {} : { levels }) });

test('session: inventionDefault takes the lowest levels of the pilots the head names', async () => {
  const input = { assignmentUnit: { '1001:1': { member: 'Pilot A', characterId: 1 } }, assistPins: [{ target: '1001:1', characterId: 2, startAfter: 0 }] };
  const levels = new Map([[1, at(4, 3)], [2, at(3, 4)], [3, at(1, 1)]]);
  const { session } = await setup({ specs: [{ id: A, target: 1001, created: T0 - 3000, input }], live: levelsLive(levels) });
  assert.deepEqual(await session.inventionDefault(A), { science1: 3, science2: 3, encryption: 3 }, 'Pilot A and Pilot B; the third pilot is not in the head');
});

test('session: inventionDefault takes every pilot read when the head names none', async () => {
  const levels = new Map([[1, at(4, 3)], [3, at(2, 5)]]);
  const { session } = await setup({ live: levelsLive(levels) });
  assert.deepEqual(await session.inventionDefault(A), { science1: 2, science2: 2, encryption: 3 });
});

test('session: inventionDefault is null without levels, for an unknown project, and when the live read throws', async () => {
  const { session } = await setup({ live: levelsLive(undefined) });
  assert.equal(await session.inventionDefault(A), null, 'no levels');
  const known = await setup({ live: levelsLive(new Map([[1, at(4, 3)]])) });
  assert.equal(await known.session.inventionDefault(pid(0xee)), null, 'no head');
  const thrown = await setup({ live: () => Promise.reject(new Error('read failed')) });
  assert.equal(await thrown.session.inventionDefault(A), null, 'the read threw');
});

test('session: the re-plan seam prices the decided revision with the session\'s price source (IND-STEP0 fix Q7a)', async () => {
  const asked: number[][] = [];
  const prices: RepricePrices = async (ids) => { asked.push([...ids]); return {}; };
  const { session, plans } = await setup({ prices });
  await session.runner.runOnce();
  plans.length = 0;
  assert.equal(asked.length, 0, 'a Track run prices nothing');
  const p = await session.replan(A).plan({ assume: { longestJobS: 2_592_000, fromSlots: true } });
  assert.ok(p.ok, p.ok ? '' : p.message);
  assert.deepEqual(asked, [[34, 35, 1001]], 'the source is asked once, for the revision\'s types');
  await settle();
});

test('KI-26: a re-price the tracker cannot run names its reason in plain words, without a host code or a file path', async () => {
  const said = async (message: string, code = ''): Promise<string> => {
    const { session, fake } = await setup();
    fake.hostError = Object.assign(new Error(message), { code });
    const r = await session.reprice(A, { v: 1, side: 'buy', hub: 'jita' });
    assert.equal(r.ok, false);
    return (r as { message: string }).message;
  };
  const why = 'The tracker could not run, so the project was not re-priced. ';
  assert.equal(await said('services.call', 'not_permitted'), `${why}Assets is not available to Industry.`);
  for (const path of ["ENOENT: no such file or directory, open '/opt/app/data/assets.json'", 'EPERM: C:\\Program Files\\App\\assets.db', 'Cannot load file:///opt/app/x.js', 'Cannot read [/opt/app/x]', 'Cannot read (/opt/app/x)']) {
    assert.equal(await said(path), `${why}The read failed. Try again.`);
  }
  assert.equal(await said('Prices at https://example.com/a/b and/or Assets did not answer.'), `${why}Prices at https://example.com/a/b and/or Assets did not answer.`, 'a link is not a path');
  const gone = 'The project "Rorqual / Avatar / Titan" is gone.';
  assert.equal(await said(gone), `${why}${gone}`, 'a name with slashes is not a path');
});
