// A tracked project's Assist proposals. The call plans on the re-plan base (the head's
// input with its pins rebased to now, the Track input's snapshots moved onto the engine's replanBase: its stock, places and WIP); it is made only with Settings.assist
// on; one answer is cached until the head, the facts, the stock read, the free slots, the characters, the skills or other projects'
// reservations change; an error is not cached.
// The session proposes again after a run that changed them; an accept of proposals older than that is refused and proposes again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './fakes/storage.js';
import { FakeAssets, bareJob } from './fakes/assets.js';
import { A, SKILLS, T0, fakeTimer, project } from './fakes/runner.js';
import { createAssetsSource } from '../src/assets/client.js';
import type { JobRow } from '../src/assets/types.js';
import type { AssistCharacter, AssistResult } from '../src/plan/assist.js';
import { ASSIST_SOURCE, SLACK_NOTE } from '../src/plan/assist.js';
import { busyUntil } from '../src/plan/slots.js';
import type { SlotCount } from '../src/plan/slots.js';
import type { Assume } from '../src/store/schema.js';
import { Store } from '../src/store/store.js';
import type { TrackInput, TrackLive } from '../src/track/input.js';
import { PROPOSALS_NO_CHARACTERS, dropProposals, proposals, slotFingerprint } from '../src/track/propose.js';
import type { Proposals, ProposalsResult } from '../src/track/propose.js';
import { createTrackSession } from '../src/track/session.js';
import { assistCharacters, createCharLive } from '../src/track/char-live.js';
import type { EsiSkills } from '../src/plan/skills.js';
import { ACCEPT_OFF, ACCEPT_STALE } from '../src/track/accept.js';
import type { RepricePrices } from '../src/project/reprice-prices.js';

const CHARS: AssistCharacter[] = [{ characterId: 101, member: 'alpha' }, { characterId: 102, member: 'beta' }];
const SLOTS = new Map<number, SlotCount>([[101, { manufacturing: 1, science: 1, reactions: 0 }], [102, { manufacturing: 1, science: 1, reactions: 0 }]]);
const ANSWER: AssistResult = {
  finish: 100, finishAll: 80, finishSingle: 200, singleCharacterId: 101, finishChange: -20,
  proposals: [{ kind: 'pin', pin: { target: '1000:1:1', characterId: 102 }, member: 'beta', finishChange: -20, reasons: [{ code: 'free_slots' }] }],
  unplaced: [{ target: '35:1', reasons: [{ code: 'no_pool' }] }],
  warnings: [{ code: 'assist_pin_delayed', node: '1000:1', jobId: '1000:1:1', detail: 'started later' }],
};

/** An engine whose Track plans one job, whose Plan answers a basis and whose Assist records each call. */
function engine(o: { failAssist?: number; nodes?: unknown[] } = {}) {
  const assists: Record<string, unknown>[] = [];
  let fail = o.failAssist ?? 0;
  return {
    assists,
    plan: () => Promise.resolve({ engineVersion: '2.2.0', sdeBuild: '3682781_20261110', frozen: {}, stockTaken: [], carried: {}, nodes: structuredClone(o.nodes ?? []), jobs: [], makespan: 10 }),
    track: (p: unknown) => {
      const ti = p as TrackInput;
      return Promise.resolve({
        claimsOpen: ti.revision.basis?.claims ?? [], plan: { nodes: [], jobs: [{ id: '1000:1:1', typeId: 1000, activity: 1 }] }, jobs: [], record: [], ask: [],
        warnings: [], drift: [], schedule: { makespan: 0 },
        replanBase: { stock: { 60003760: { 34: 5 } }, stockPlaces: [60003760], wip: { '1000:1:1': { done: 1, delivered: 0, place: 60003760 } }, rows: {}, facts: [] },
      });
    },
    recipe: () => Promise.reject(new Error('unused')),
    search: () => Promise.reject(new Error('unused')),
    assist: (p: Record<string, unknown>) => {
      assists.push(structuredClone(p));
      if (fail > 0) { fail--; return Promise.reject(new Error('engine busy')); }
      return Promise.resolve(structuredClone(ANSWER));
    },
  };
}

async function setup(assist = true, assume?: Assume): Promise<Store> {
  const store = await Store.open(new FakeStorage(), { now: () => T0 });
  await project(store, {
    id: A, created: T0, revCreated: T0, carried: { '1000:1:1': 1 },
    input: { assistPins: [{ target: '1000:1', characterId: 101, startAfter: 100 }] },
    ...(assume === undefined ? {} : { assume }),
  });
  await store.setSettings({ ...store.getSettings(), assist });
  return store;
}
const running = (status: JobRow['status']): JobRow => bareJob(7, { ownerKey: '101', status, startAt: T0 - 1000, endAt: T0 + 60_000 });
/** The live read as the runner makes it: busy from the job rows of the characters with slot totals. */
const live = (now: number, jobs: JobRow[] = [running('active')]): TrackLive => ({
  now, skills: SKILLS, slots: SLOTS, busy: new Map([...SLOTS.keys()].map((c) => [c, busyUntil(jobs, c, now)])), jobs, stockAsOf: T0, jobsAsOf: now,
});
const ok = (r: ProposalsResult | null): Proposals => {
  assert.ok(r !== null && !('error' in r), JSON.stringify(r));
  return r;
};

test('T3.3: no call with Settings.assist off; none without characters', async () => {
  const off = await setup(false);
  const e = engine();
  assert.equal(proposals(off, e, { id: A }, live(T0), {}, { characters: CHARS }), null);
  const on = await setup();
  assert.deepEqual(await proposals(on, e, { id: A }, live(T0), {}, { characters: [] }), { error: PROPOSALS_NO_CHARACTERS });
  assert.equal(e.assists.length, 0);
});

test('Assist without characters after a failed skill read says that the skills could not be read, not that none is shared', async () => {
  const on = await setup();
  const failed = { ...live(T0), skillsFailed: true as const };
  assert.deepEqual(await proposals(on, engine(), { id: A }, failed, {}, { characters: [] }),
    { error: 'Assist has no character to propose: your characters\' skills could not be read. Track reads them again at its next update.' });
});

test('T3.3: the call plans on the re-plan base, and the view keeps the delayed pin, the unplaced unit, the source and the slack label', async () => {
  const store = await setup();
  const e = engine();
  const p = ok(await proposals(store, e, { id: A }, live(T0 + 10_000), {}, { characters: CHARS }));
  const call = e.assists[0]!;
  const input = call.input as Record<string, unknown>;
  assert.deepEqual(input.assistPins, [{ target: '1000:1', characterId: 101, startAfter: 90 }], 'the stored pin rebased to now (D8)');
  assert.deepEqual(call.characters, [CHARS[1], CHARS[0]], 'the freer character first (Q6): 101\'s manufacturing slot is busy');
  const snaps = call.snapshots as Record<string, unknown>;
  assert.deepEqual(snaps.wip, { '1000:1:1': { done: 1, delivered: 0, place: 60003760 } }, 'the engine base\'s WIP, as a re-plan plans it (K2.12)');
  assert.deepEqual(snaps.stock, { 60003760: { 34: 5 } }, 'the engine base\'s stock');
  assert.deepEqual(input.stockPlaces, [60003760], 'the engine base\'s places');
  assert.deepEqual(snaps.busyUntil, { 101: { manufacturing: [50] } }, 'the job holding 101\'s slot frees in 50 s');
  // The input a re-plan sends (planOnBase: `frozen: {}`), so Assist's finish is the re-plan's plan.
  assert.deepEqual(input.frozen, {}, 'Assist plans with frozen: {}, as the re-plan does');
  assert.ok(!('snapshots' in input), 'the snapshots go beside the input');
  assert.equal(p.at, T0 + 10_000);
  assert.equal(p.headRev, 1);
  assert.equal(p.source, ASSIST_SOURCE);
  assert.equal(p.slackNote, SLACK_NOTE);
  assert.equal(p.proposals[0]!.warnings.length, 1, 'the delayed pin stays with its proposal');
  assert.equal(p.warnings.length, 0, 'and is not listed again apart from it');
  assert.deepEqual(p.unplaced.map((u) => [u.target, u.reasons.length]), [['35:1', 1]]);
  assert.equal(p.leftOut, 0);
});

test('T3.3: cached until a slot frees; time passing alone, or a second read, makes no call; an error is not cached', async () => {
  const store = await setup();
  const e = engine({ failAssist: 1 });
  const first = await proposals(store, e, { id: A }, live(T0), {}, { characters: CHARS });
  assert.deepEqual(first, { error: 'engine busy' });
  const a = ok(await proposals(store, e, { id: A }, live(T0), {}, { characters: CHARS }));
  ok(await proposals(store, e, { id: A }, live(T0 + 5_000), {}, { characters: CHARS }));
  assert.equal(e.assists.length, 2, 'the failed call, then one call for both reads');
  const b = ok(await proposals(store, e, { id: A }, live(T0 + 5_000, [running('delivered')]), {}, { characters: CHARS }));
  assert.equal(e.assists.length, 3, 'the freed slot proposes again');
  assert.notEqual(a.key, b.key);
  ok(await proposals(store, e, { id: A }, live(T0 + 5_000, [running('delivered')]), {}, { characters: CHARS.slice(0, 1) }));
  assert.equal(e.assists.length, 4, 'other characters propose again');
  dropProposals(store, { id: A });
  ok(await proposals(store, e, { id: A }, live(T0 + 5_000, [running('delivered')]), {}, { characters: CHARS.slice(0, 1) }));
  assert.equal(e.assists.length, 5, 'a dropped answer is computed again');
});

test('T3.3: a trained skill, a character\'s new skills or another project\'s reservation proposes again; the same values do not', async () => {
  const store = await setup();
  const e = engine();
  const reserved = (u: number) => ({ units: new Map([[60_003_760, new Map([[34, u]])]]), by: new Map() });
  const base = live(T0);
  const charSkills = (lvl: number) => new Map([[101, { ...SKILLS, reactions: lvl }]]);
  ok(await proposals(store, e, { id: A }, base, {}, { characters: CHARS }));
  ok(await proposals(store, e, { id: A }, { ...base, skills: { ...SKILLS } }, {}, { characters: CHARS }));
  assert.equal(e.assists.length, 1, 'equal skills: the cached answer');
  ok(await proposals(store, e, { id: A }, { ...base, skills: { ...SKILLS, reactions: SKILLS.reactions + 1 } }, {}, { characters: CHARS }));
  assert.equal(e.assists.length, 2, 'a trained skill proposes again');
  ok(await proposals(store, e, { id: A }, { ...base, charSkills: charSkills(1) }, {}, { characters: CHARS }));
  ok(await proposals(store, e, { id: A }, { ...base, charSkills: charSkills(1) }, {}, { characters: CHARS }));
  assert.equal(e.assists.length, 3, 'a character\'s skills propose again, once');
  ok(await proposals(store, e, { id: A }, { ...base, charSkills: charSkills(2) }, {}, { characters: CHARS }));
  assert.equal(e.assists.length, 4);
  ok(await proposals(store, e, { id: A }, { ...base, charSkills: charSkills(2) }, { reserved: reserved(5) }, { characters: CHARS }));
  ok(await proposals(store, e, { id: A }, { ...base, charSkills: charSkills(2) }, { reserved: reserved(5) }, { characters: CHARS }));
  assert.equal(e.assists.length, 5, 'another project\'s reservation proposes again, once');
  ok(await proposals(store, e, { id: A }, { ...base, charSkills: charSkills(2) }, { reserved: reserved(6) }, { characters: CHARS }));
  assert.equal(e.assists.length, 6);
});

test('T3.3 session: a run that frees a slot proposes again once; an accept of the older proposals is refused, of the current ones writes one revision', async () => {
  const store = await setup();
  const e = engine();
  const fake = new FakeAssets();
  fake.asOf = T0;
  fake.jobs = [running('active')];
  const clock = { t: T0, now() { return clock.t; } };
  const session = createTrackSession({
    store, client: e, assets: createAssetsSource({ call: fake.call }), live: () => Promise.resolve({ skills: SKILLS, slots: SLOTS }), clock,
    timer: fakeTimer(), api: { notifications: { show: () => Promise.resolve({ id: '1' }) } }, assist: e, characters: () => CHARS,
  });
  assert.equal(await session.proposals(A), undefined, 'not run yet');
  const heard: Array<[string, ProposalsResult]> = [];
  const off = session.onProposals((id, p) => heard.push([id, p]));
  await session.runner.runOnce();
  assert.equal(heard.length, 1);
  await session.runner.runOnce();
  assert.equal(heard.length, 1, 'nothing changed: no second notification');
  assert.equal(e.assists.length, 1);
  fake.jobs = [running('delivered')];
  await session.runner.runOnce();
  assert.equal(heard.length, 2, 'the freed slot proposes again');
  assert.equal(e.assists.length, 2);

  // The first proposals were made before the slot freed: their pins are refused, nothing is written, and they are made again.
  const stale = heard[0]![1] as Proposals;
  const refused = await session.accept(A, stale.key, [stale.proposals[0]!.pin]);
  assert.deepEqual(refused, { ok: false, state: 'failed', message: ACCEPT_STALE });
  assert.equal(store.getProjectIndex()[0]!.headRev, 1, 'stale pins never reach a newer plan');
  assert.equal(e.assists.length, 3, 'the cache was dropped and the proposals made again');
  const shown = heard[1]![1] as Proposals;
  const r = await session.accept(A, shown.key, [shown.proposals[0]!.pin]);
  assert.ok(r.ok, r.ok ? '' : r.message);
  assert.equal(store.getProjectIndex()[0]!.headRev, 2, 'the current proposals\' accept writes one revision');
  assert.deepEqual(store.getRev(A, 2)!.input.assistPins, [{ target: '1000:1', characterId: 101, startAfter: 100 }, { target: '1000:1:1', characterId: 102 }]);
  off();
  await session.runner.runOnce();
  assert.equal(heard.length, 2, 'a removed listener hears nothing');
});

test('M8 review E: an accept with Assist off is refused early, writing nothing and calling nothing', async () => {
  const store = await setup();
  const e = engine();
  const fake = new FakeAssets();
  fake.asOf = T0;
  fake.jobs = [running('active')];
  const session = createTrackSession({
    store, client: e, assets: createAssetsSource({ call: fake.call }), live: () => Promise.resolve({ skills: SKILLS, slots: SLOTS }), clock: { now: () => T0 },
    timer: fakeTimer(), api: { notifications: { show: () => Promise.resolve({ id: '1' }) } }, assist: e, characters: () => CHARS,
  });
  await session.runner.runOnce();
  const p = ok(await session.proposals(A) ?? null);
  await store.setSettings({ ...store.getSettings(), assist: false });
  const calls = e.assists.length;
  const r = await session.accept(A, p.key, [p.proposals[0]!.pin]);
  assert.deepEqual(r, { ok: false, state: 'failed', message: ACCEPT_OFF });
  assert.equal(store.getProjectIndex()[0]!.headRev, 1);
  assert.equal(e.assists.length, calls);
});

test('slotFingerprint: stable while time passes, changed by a slot total or a busy row (moved from the slot plan, K2.12)', () => {
  const now = 1_800_000_000_000;
  const busy = (o: Partial<JobRow> = {}): JobRow => ({
    jobId: 990_001, activity: 11, blueprintTypeId: 1, productTypeId: 2, runs: 1, licensedRuns: null, status: 'active',
    startAt: now - 3_600_000, endAt: now + 600_000, facilityId: 60_003_760, placeId: 60_003_760, holder: 'char',
    ownerKey: '101', installedByCountedCharacter: true, ...o,
  });
  const liveOf = (rows: JobRow[], reactions = 1): Pick<TrackLive, 'slots' | 'jobs'> =>
    ({ jobs: rows, slots: new Map<number, SlotCount>([[101, { manufacturing: 10, science: 10, reactions }]]) });
  const a = liveOf([busy()]);
  assert.equal(slotFingerprint(a), slotFingerprint(liveOf([busy()])), 'the same rows read again (a minute later) keep the fingerprint');
  assert.notEqual(slotFingerprint(a), slotFingerprint(liveOf([busy()], 2)), 'a new slot total');
  assert.notEqual(slotFingerprint(a), slotFingerprint(liveOf([])), 'a freed slot');
  assert.notEqual(slotFingerprint(a), slotFingerprint(liveOf([busy({ status: 'ready' })])), 'a job became ready');
});

test('a tracked project\'s Assist orders characters by the head\'s capped slots', async () => {
  const slots = new Map<number, SlotCount>([[101, { manufacturing: 9, science: 1, reactions: 0 }], [102, { manufacturing: 4, science: 1, reactions: 0 }]]);
  const at = (now: number): TrackLive => ({ ...live(now, []), slots, busy: new Map([[101, {}], [102, {}]]) });
  const pilots: AssistCharacter[] = [{ characterId: 101, member: 'Pilot A' }, { characterId: 102, member: 'Pilot B' }];
  const run = async (assume?: Assume) => {
    const e = engine();
    const store = await setup(true, assume);
    ok(await proposals(store, e, { id: A }, at(T0 + 10_000), {}, { characters: pilots }));
    const call = e.assists[0]!;
    return { order: (call.characters as AssistCharacter[]).map((c) => c.characterId), slots: (call.snapshots as { slots: unknown }).slots };
  };
  const capped = await run({ longestJobS: 86_400, fromSlots: false, slotLimits: { '101': { manufacturing: 2 } } });
  assert.deepEqual(capped.order, [102, 101], 'Pilot B first: Pilot A is capped below it');
  assert.deepEqual(capped.slots, { 101: { manufacturing: 2, science: 1, reactions: 0 }, 102: { manufacturing: 4, science: 1, reactions: 0 } });
  const open = await run();
  assert.deepEqual(open.order, [101, 102], 'a head without assume lists Pilot A first');
  assert.deepEqual(open.slots, { 101: { manufacturing: 9, science: 1, reactions: 0 }, 102: { manufacturing: 4, science: 1, reactions: 0 } });
});

test('a tracked project\'s Assist orders characters by the head\'s capped slots and trimmed busy list', async () => {
  // Pilot A: 9 slots, 6 busy with other work, cap 4: 4 - max(0, 6 - 5) = 3 free. Pilot B: 2 slots, none busy: 2 free.
  const slots = new Map<number, SlotCount>([[101, { manufacturing: 9, science: 1, reactions: 0 }], [102, { manufacturing: 2, science: 1, reactions: 0 }]]);
  const at = (now: number): TrackLive => ({ ...live(now, []), slots, busy: new Map([[101, { manufacturing: [10, 20, 30, 40, 50, 60] }], [102, {}]]) });
  const pilots: AssistCharacter[] = [{ characterId: 101, member: 'Pilot A' }, { characterId: 102, member: 'Pilot B' }];
  const e = engine();
  const store = await setup(true, { longestJobS: 86_400, fromSlots: false, slotLimits: { '101': { manufacturing: 4 } } });
  ok(await proposals(store, e, { id: A }, at(T0 + 10_000), {}, { characters: pilots }));
  assert.deepEqual((e.assists[0]!.characters as AssistCharacter[]).map((c) => c.characterId), [101, 102], 'untrimmed, Pilot A would have no free slot and go last');
});

test('a tracked project\'s Assist keeps the busy entry of a job a fact names when the limit trims the busy list', async () => {
  // Pilot A: 3 slots, cap 2, two jobs busy: job 7 (the project's own, frees in 50 s) and job 8 (other work, frees in 10 s).
  const jobs = [bareJob(7, { ownerKey: '101', status: 'active', startAt: T0 - 1000, endAt: T0 + 60_000 }), bareJob(8, { ownerKey: '101', status: 'active', startAt: T0 - 1000, endAt: T0 + 20_000 })];
  const now = T0 + 10_000;
  const slots = new Map<number, SlotCount>([[101, { manufacturing: 3, science: 1, reactions: 0 }]]);
  const at: TrackLive = { ...live(now, jobs), slots, busy: new Map([[101, busyUntil(jobs, 101, now)]]) };
  const sentBusy = async (linked: boolean): Promise<unknown> => {
    const store = await setup(true, { longestJobS: 86_400, fromSlots: false, slotLimits: { '101': { manufacturing: 2 } } });
    if (linked) await store.appendFacts(A, [{ id: '01900000-0000-7000-8000-00000000ff07', at: new Date(T0).toISOString(), kind: 'job_linked', jobKey: '1000:1:1', esiJobId: 7 } as never]);
    const e = engine();
    ok(await proposals(store, e, { id: A }, at, {}, { characters: [CHARS[0]!] }));
    return (e.assists[0]!.snapshots as { busyUntil: unknown }).busyUntil;
  };
  assert.deepEqual(await sentBusy(true), { 101: { manufacturing: [50] } }, 'the linked job keeps its entry');
  assert.deepEqual(await sentBusy(false), { 101: { manufacturing: [10] } }, 'unlinked, both jobs are other work and the earliest is trimmed');
});

test('a tracked project\'s Assist orders characters counting the project\'s own jobs as held slots', async () => {
  // Pilot A: 4 slots, cap 2, three busy: jobs 7 and 8 are the project's own, job 9 is other work. Pilot B: 1 slot, none busy.
  const run = (n: number, end: number): JobRow => bareJob(n, { ownerKey: '101', status: 'active', startAt: T0 - 1000, endAt: end });
  const jobs = [run(7, T0 + 60_000), run(8, T0 + 61_000), run(9, T0 + 20_000)];
  const now = T0 + 10_000;
  const slots = new Map<number, SlotCount>([[101, { manufacturing: 4, science: 1, reactions: 0 }], [102, { manufacturing: 1, science: 1, reactions: 0 }]]);
  const at: TrackLive = { ...live(now, jobs), slots, busy: new Map([[101, busyUntil(jobs, 101, now)], [102, {}]]) };
  const order = async (linked: boolean): Promise<number[]> => {
    const store = await setup(true, { longestJobS: 86_400, fromSlots: false, slotLimits: { '101': { manufacturing: 2 } } });
    if (linked) {
      await store.appendFacts(A, [7, 8].map((n) => ({ id: `01900000-0000-7000-8000-00000000ff0${n}`, at: new Date(T0).toISOString(), kind: 'job_linked', jobKey: `1000:1:${n}`, esiJobId: n }) as never));
    }
    const e = engine();
    ok(await proposals(store, e, { id: A }, at, {}, { characters: [CHARS[0]!, CHARS[1]!] }));
    return (e.assists[0]!.characters as AssistCharacter[]).map((c) => c.characterId);
  };
  assert.deepEqual(await order(true), [102, 101], 'both own jobs hold slots: Pilot A has none free');
  assert.deepEqual(await order(false), [101, 102], 'unlinked, one is other work that the cap hides: Pilot A has one free and wins the tie on id');
});

test('accept through the session prices the decided revision with the session\'s price source (IND-STEP0 fix Q7c)', async () => {
  const store = await setup();
  const e = engine({ nodes: [{ key: '34:1', typeId: 34, kind: 'manufacturing', activity: 1, runs: 1, demand: 1 }, { key: '35:0', typeId: 35, kind: 'buy', demand: 1 }] });
  const asked: number[][] = [];
  const prices: RepricePrices = async (ids) => { asked.push([...ids]); return {}; };
  const fake = new FakeAssets();
  fake.asOf = T0;
  fake.jobs = [running('active')];
  const session = createTrackSession({
    store, client: e, assets: createAssetsSource({ call: fake.call }), live: () => Promise.resolve({ skills: SKILLS, slots: SLOTS }), clock: { now: () => T0 },
    timer: fakeTimer(), api: { notifications: { show: () => Promise.resolve({ id: '1' }) } }, assist: e, characters: () => CHARS, prices,
  });
  await session.runner.runOnce();
  const p = ok(await session.proposals(A) ?? null);
  assert.equal(asked.length, 0, 'a Track run and a proposal price nothing');
  const r = await session.accept(A, p.key, [p.proposals[0]!.pin]);
  assert.ok(r.ok, r.ok ? '' : r.message);
  assert.equal(store.getProjectIndex()[0]!.headRev, 2);
  assert.deepEqual(asked, [[34, 35]], 'the source is asked once, for the revision\'s types');
});

test('Assist takes its characters from the run\'s own skills: with ESI failing a run asks each of 22 pilots once, whatever the number of projects', async () => {
  const list = Array.from({ length: 22 }, (_, i) => ({ id: 101 + i, name: `Pilot ${i + 1}` }));
  const run = async (projects: number) => {
    const store = await setup();
    for (let n = 1; n < projects; n++) await project(store, { id: A.slice(0, -1) + String(n), created: T0, revCreated: T0, carried: { '1000:1:1': 1 } });
    const asked: number[] = [];
    let up: (id: number) => boolean = () => false;
    const skills = async (id: number): Promise<EsiSkills> => { asked.push(id); if (!up(id)) throw new Error('esi down'); return { skills: [{ skill_id: 3380, active_skill_level: 5 }] }; };
    const charLive = createCharLive({ list, zero: () => SKILLS as never, esi: { skills } });
    const e = engine();
    const fake = new FakeAssets();
    fake.asOf = T0;
    const session = createTrackSession({
      store, client: e, assets: createAssetsSource({ call: fake.call }), live: charLive, clock: { now: () => T0 },
      timer: fakeTimer(), api: { notifications: { show: () => Promise.resolve({ id: '1' }) } }, assist: e,
      characters: (l) => assistCharacters(list, l),
    });
    return { session, asked, e, ids: store.getProjectIndex().map((x) => x.id), up: (f: (id: number) => boolean) => { up = f; } };
  };
  for (const projects of [1, 3]) {
    const r = await run(projects);
    await r.session.runner.runOnce();
    for (const id of r.ids) await r.session.proposals(id); // the open Jobs page
    assert.equal(r.asked.length, 22, `${projects} project(s): one read per pilot`);
  }
  // One pilot's read fails in the run and would work a moment later: Assist proposes for the pilots of the run, whose skills the engine gets with them.
  const r = await run(1);
  r.up((id) => id !== 101 || r.asked.length > 22);
  await r.session.runner.runOnce();
  ok(await r.session.proposals(A) ?? null);
  const call = r.e.assists[0]!;
  const sent = (call.characters as AssistCharacter[]).map((c) => c.characterId);
  assert.ok(sent.length > 0 && !sent.includes(101), `sent ${sent.join()}`);
});
