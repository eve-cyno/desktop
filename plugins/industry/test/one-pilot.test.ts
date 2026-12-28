// With the real engine: a plan for one pilot takes that pilot's slots and skills, the first pass counts the skills that shorten
// a job, Review and Build or buy name one time, and Track plans a one-pilot project as the wizard did.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { bareJob, FakeAssets, stockRow } from './fakes/assets.js';
import { FakeStorage } from './fakes/storage.js';
import { engineHelper } from './fakes/oracle.js';
import { Store } from '../src/store/store.js';
import { createAssetsSource } from '../src/assets/client.js';
import { mountWizard } from '../src/ui/wizard.js';
import type { WizardDeps } from '../src/ui/wizard.js';
import { wizardCreate } from '../src/project/create.js';
import { lengthText } from '../src/ui/lane.js';
import { startLines } from '../src/ui/start-list.js';
import type { BlueprintRow } from '../src/assets/types.js';
import { fullSkills, levelsOf, mergeSkills } from '../src/plan/skills.js';
import { jobsAtCap } from '../src/plan/longest.js';
import { slotTotals } from '../src/plan/slots.js';
import type { TrackLive } from '../src/track/input.js';
import { planLive, planReplan, previewReplan, replanBase, UNNAMED_PILOTS, UNREAD_PILOT } from '../src/track/replan.js';
import { createTrackSession } from '../src/track/session.js';
import type { TrackSession } from '../src/track/session.js';
import type { RunnerLive } from '../src/track/runner.js';
import { fakeTimer } from './fakes/runner.js';
import type { ReplanClient } from '../src/track/replan.js';

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const byClass = (root: El, cls: string): El[] => root.all().filter((k) => (k.attrs.get('class') ?? '').split(' ').includes(cls));
const flush = async (): Promise<void> => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
async function until(ok: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 60_000;
  while (!ok()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 25)); await flush(); }
}

const NOW = Date.parse('2026-12-26T12:00:00Z');
const DAY = 86_400;
const PILOT = 90000001;
/** The longest job the Avatar is planned with. */
const CAP = 3 * DAY;
const AVATAR = 11567, ISHTAR = 12005, ISHTAR_BP = 12006, RIFTER = 587, REVELATION = 19720;
const NAMED = [3380, 3388, 45746, 3402, 3403, 3409];
/** The other skills the four builds need or count: ship and component construction, the science and encryption skills. */
const OTHERS = [3395, 3396, 3397, 3398, 22242, 25538, 81896, 81050, 52307, 11433, ...Array.from({ length: 15 }, (_, i) => 11441 + i), 11529, 21790, 21791, 23087, 23121, 52308, 55025];

type Job = { id: string; typeId: number; activity: number; blueprintTypeId: number; characterId?: number; runs: number; seconds: number; start: number; end: number };
type Answer = { jobs: Job[]; warnings?: Array<{ code: string }> };
type Call = { params: Record<string, unknown>; answer: Answer };
const endOf = (a: Answer): number => a.jobs.reduce((m, j) => Math.max(m, j.end), 0);
const KIND = (activity: number): 'manufacturing' | 'reactions' | 'science' => (activity === 1 ? 'manufacturing' : activity === 11 ? 'reactions' : 'science');
/** The most jobs of one kind that run at the same moment. */
const peak = (jobs: readonly Job[], kind: string): number => {
  const at = jobs.filter((j) => KIND(j.activity) === kind);
  return at.reduce((m, j) => Math.max(m, at.filter((x) => x.start <= j.start && x.end > j.start).length), 0);
};

/** The structures of a null-sec system the builds run in. The Tatara always runs the reactions. */
const PLACES = {
  sotiyo: { structureTypeId: 35827, structureId: 1045000000001, rigTypeIds: [37180], taxE4: 100, sovUpgradeConfirmed: true },
  tatara: { structureTypeId: 35836, structureId: 1045000000002, rigTypeIds: [], taxE4: 50 },
  azbel: { structureTypeId: 35826, structureId: 1045000000004, rigTypeIds: [43718], taxE4: 150 },
  raitaru: { structureTypeId: 35825, structureId: 1045000000005, rigTypeIds: [37154, 37162], taxE4: 200 },
} as const;
/** Invented prices in ISK, the same on every run: round mineral prices, any other type by its id. */
const MINERALS = new Map([[34, 5], [35, 12], [36, 70], [37, 150], [38, 800], [39, 1500], [40, 2500]]);
const priceOf = (typeId: number): bigint => BigInt(MINERALS.get(typeId) ?? 5 + (typeId * 7919) % 90_000) * 100n;
/** The cost indices of the build's system: 2 % for manufacturing, then a tenth of a percent more per activity. */
const INDICES = new Map([[30004756, Object.fromEntries([1, 3, 4, 5, 8, 11].map((a, i) => [a, 200 + 10 * i]))]]);
const read = <T>(data: T) => ({ ok: true as const, data, fetchedAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW + 3_600_000).toISOString() });
/** The price and fee reads of the wizard; the adjusted prices are those of the types it asked a price for. */
function priced(): Pick<WizardDeps, 'prices' | 'fees'> {
  const adjusted = new Map<number, bigint>();
  return {
    prices: { cell: (typeId) => { adjusted.set(typeId, priceOf(typeId)); return { typeId, state: 'estimate', pending: false, estimate: { unit: priceOf(typeId), asOf: new Date(NOW).toISOString(), hub: 'jita' } }; } },
    fees: { adjustedPrices: async () => read(new Map(adjusted)), costIndices: async () => read(INDICES) },
  };
}
/** A station no build ticks. */
const AWAY = 60008494;
const [MAKES, REACTS] = ['0197a000-0000-7000-8000-000000000001', '0197a000-0000-7000-8000-000000000002'];

interface Build {
  target: number; quantity: number; pilots: number;
  /** The first `count` pilots have these levels too. */
  lead?: { count: number; levels: Record<number, number> };
  /** Skill level of every skill of `pilots`, then the exceptions. */
  level: number; levels?: Record<number, number>;
  cap: number; /** The skills of every pilot, or of this one, are not read. */ unread?: boolean | number; busy?: FakeAssets['jobs'];
  at: keyof typeof PLACES; stock?: Array<[typeId: number, quantity: number]>;
  copies?: Array<[typeId: number, runs: number]>;
  /** Blueprints owned at the build's place, or away from every place the user ticked. */
  blueprints?: Array<Pick<BlueprintRow, 'typeId' | 'me' | 'te' | 'runs'> & { away?: true }>;
  /** The levels the player typed for blueprints he does not own. */
  typed?: Record<string, { me: number; te: number }>;
  /** The slot limits of the project, by pilot. */
  slotLimits?: Record<string, Record<string, number>>;
  /** The nodes the user buys. */
  buy?: string[];
  /** With the prices, adjusted prices and cost indices of `priceOf` and `INDICES`, hauling off. */
  priced?: boolean;
  /** Runs on Build or buy, before Review is opened. */
  drawn?: (root: El, calls: Call[]) => Promise<void>;
}
interface Shown { client: ReplanClient; live: TrackLive; calls: Call[]; shown: Answer; root: El; store: Store; doneIn: string; create(): Promise<Call>; recipe(typeId: number): Promise<{ activities: Array<{ activity: number; blueprintId: number; timeSkills?: Array<{ typeId: number }> }> }> }

type Real = Awaited<ReturnType<Awaited<ReturnType<typeof engineHelper>>['realClient']>>['client'];
/** The real engine, with every Plan call and its answer kept. */
function recorded(real: Real) {
  const calls: Call[] = [];
  const client = {
    search: (p: { text: string; kind: string; limit: number }) => real.search(p),
    recipe: (p: { typeId: number }) => real.recipe(p),
    catalog: (p?: unknown) => real.catalog(p),
    facilityTerms: (p: unknown) => real.facilityTerms(p),
    assist: (p: Record<string, unknown>) => real.assist(p),
    track: (p: unknown) => real.track(p),
    plan: async (p: Record<string, unknown>) => { const answer = await real.plan(p) as Answer; calls.push({ params: structuredClone(p), answer }); return answer; },
  };
  return { client, calls };
}

/** The pilots of a build: their ids, what ESI answers for each, and the live read of the Track (src/track/char-live.ts). */
function pilotsOf(b: Build) {
  const ids = Array.from({ length: b.pilots }, (_, i) => PILOT + i);
  const levels = new Map([...NAMED, ...OTHERS].map((s) => [s, b.level]));
  for (const [id, l] of Object.entries(b.levels ?? {})) levels.set(Number(id), l);
  const skillsOf = (id: number) => ({ skills: [...levels, ...(id < PILOT + (b.lead?.count ?? 0) ? Object.entries(b.lead!.levels).map(([s, l]) => [Number(s), l] as const) : [])].map(([skill_id, active_skill_level]) => ({ skill_id, active_skill_level })) });
  const per = new Map(ids.map((id) => [id, skillsOf(id)] as const));
  const own = new Map([...per].map(([id, e]) => [id, levelsOf(e)] as const));
  const live: TrackLive = {
    now: NOW, skills: mergeSkills(per), stock: [], stockAsOf: NOW, jobs: [], jobsAsOf: NOW, levels: own,
    slots: new Map([...own].map(([id, l]) => [id, slotTotals(l)] as const)), charSkills: new Map([...own].map(([id, l]) => [id, fullSkills(l)] as const)),
  };
  return { ids, skillsOf, live };
}

/** The build opened on Build or buy, then on Review. */
async function walk(t: TestContext, b: Build, body: (s: Shown) => Promise<void>): Promise<void> {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  (globalThis as { document: unknown }).document = doc;
  const { client, calls } = recorded(real);
  const { ids, skillsOf, live } = pilotsOf(b);
  try {
    const store = await Store.open(new FakeStorage(), { now: () => NOW });
    const home = PLACES[b.at].structureId;
    for (const [id, name] of [[MAKES, b.at], [REACTS, 'tatara']] as const) {
      await store.putFacility({ id, kind: 'structure', label: name, systemId: 30004756, security: 'null', source: {}, ...PLACES[name], rigTypeIds: [...PLACES[name].rigTypeIds] } as never);
    }
    const profiles = { 'activity:1': MAKES, 'activity:11': REACTS };
    await store.putDraft({
      v: 1, ord: 3, step: 6, savedAt: new Date(NOW).toISOString(), name: 'Build',
      input: { targets: [{ typeId: b.target, quantity: b.quantity, goal: 'build' }], assign: profiles, stockPlaces: [home], ...(b.buy === undefined ? {} : { decisions: Object.fromEntries(b.buy.map((k) => [k, { choice: 'buy', decidedBy: 'user' }])) }),
        ...(b.typed === undefined ? {} : { blueprints: Object.fromEntries(Object.entries(b.typed).map(([k, l]) => [k, { ...l, runs: 0, assumed: true }])) }) },
      picks: { placeIds: [home], characterIds: ids, groupProfiles: profiles },
      assume: { longestJobS: b.cap, fromSlots: b.slotLimits === undefined, ...(b.slotLimits === undefined ? {} : { slotLimits: b.slotLimits }) },
    } as never);
    const make = wizardCreate({ store, client: client as never, clock: { now: () => NOW } });
    const fake = new FakeAssets();
    fake.places = [{ placeId: home, name: 'Home', systemId: 30004756, kind: 'structure', holderKinds: ['char'] }] as never;
    fake.stock = (b.stock ?? []).map(([typeId, n]) => stockRow(typeId, home, n));
    if (b.busy !== undefined) fake.jobs = b.busy;
    fake.blueprints = (b.copies ?? []).map(([typeId, runs], i) => ({ typeId, kind: 'copy' as const, quantity: 1, me: 0, te: 0, runs, placeId: home, holder: 'char' as const, ownerKey: String(PILOT), itemKey: `bp${i}` }));
    for (const [i, { away, ...x }] of (b.blueprints ?? []).entries()) {
      fake.blueprints.push({ ...x, kind: x.runs === null ? 'original' : 'copy', quantity: 1, placeId: away === true ? AWAY : home, holder: 'char', ownerKey: String(PILOT), itemKey: `own${i}` });
    }
    let created = 0;
    const root = doc.createElement('div'); root.setAttribute('id', 'in-root');
    const deps: WizardDeps = {
      store, client, assets: createAssetsSource({ call: (p) => fake.call(p) }), clock: { now: () => NOW }, debounceMs: 0, prices: {}, ...(b.priced === true ? priced() : {}),
      characters: ids.map((id, i) => ({ id, name: `Pilot ${i + 1}` })),
      esi: { skills: async (id: number) => (b.unread === true || b.unread === id ? null : skillsOf(id)) },
      create: async (req) => { const r = await make(req); created++; return r; },
    };
    const view = mountWizard(root as unknown as HTMLElement, deps);
    try {
      await view.ready;
      one(root, 'draft-continue').fire('click', {}); await flush();
      await until(() => byT(root, 'done-in').length === 1 && /\d/.test(one(root, 'done-in').textContent), 'Build or buy');
      await b.drawn?.(root, calls);
      const doneIn = byClass(one(root, 'done-in'), 'in-big')[0]!.textContent.split(' · ')[0]!;
      one(root, 'next').fire('click', {}); await flush();
      await until(() => byT(root, 'review-summary').length === 1, 'Review');
      const shown = calls.filter((c) => (c.params.input as { decisions?: unknown } | undefined)?.decisions === undefined).at(-1)!.answer;
      await body({
        client: client as unknown as ReplanClient, live: { ...live, blueprints: fake.blueprints }, calls, shown, root, store, doneIn, recipe: (typeId) => real.recipe({ typeId }) as never,
        create: async () => { const n = calls.length; one(root, 'create').fire('click', {}); await until(() => created === 1, 'the project'); return calls.slice(n).at(-1)!; },
      });
    } finally { view.dispose(); }
  } finally { real.dispose(); }
}
const tileOf = (root: El, label: string): string => byClass(one(root, 'review-summary'), 'in-tile').map((x) => x.textContent).find((x) => x.startsWith(label))!.slice(label.length);

/** One Ishtar on 3 manufacturing, 2 science and 2 reaction slots. */
const ISHTAR_1: Build = { target: ISHTAR, quantity: 1, pilots: 1, level: 4, levels: { 3380: 5, 3387: 2, 3406: 1, 45748: 1 }, cap: 7 * DAY, at: 'raitaru' };
const RIFTER_40: Build = { target: RIFTER, quantity: 40, pilots: 1, level: 4, levels: { 3388: 3 }, cap: 30 * DAY, at: 'raitaru', stock: [[34, 100_000], [36, 12_345]] };
const REVELATION_3: Build = { target: REVELATION, quantity: 1, pilots: 3, level: 5, cap: 30 * DAY, at: 'azbel' };

test('real engine: one pilot gets every job, and no more run at once than he has slots', async (t) => {
  const slots = { manufacturing: 3, science: 2, reactions: 2 };
  await walk(t, ISHTAR_1, async ({ shown, root }) => {
    assert.equal(shown.jobs.length, 42);
    assert.equal(endOf(shown), 680_367, 'three manufacturing, two science and two reaction slots');
    assert.deepEqual([...new Set(shown.jobs.map((j) => j.characterId))], [PILOT]);
    for (const [kind, n] of Object.entries(slots)) assert.ok(peak(shown.jobs, kind) <= n, `${kind}: ${peak(shown.jobs, kind)} jobs on ${n} slots`);
    assert.equal(peak(shown.jobs, 'manufacturing'), 3, 'all three manufacturing slots work');
    assert.ok(!(shown.warnings ?? []).some((w) => w.code === 'slots_short'));
    assert.ok(!root.textContent.includes('More jobs run at once than you have slots'));
  });
});

test('real engine: forty Rifters of one pilot count his Industry and small ship skills', async (t) => {
  await walk(t, RIFTER_40, async ({ shown }) => assert.equal(endOf(shown), 90_444));
});

test('real engine: a slot that a running job of the one pilot holds is not used before that job ends', async (t) => {
  const running = bareJob(1, { startAt: NOW - DAY * 1000, endAt: NOW + 5 * DAY * 1000 });
  await walk(t, { ...RIFTER_40, busy: [running] }, async ({ shown }) => {
    assert.equal(Math.min(...shown.jobs.filter((j) => j.activity === 1).map((j) => j.start)), 5 * DAY);
  });
});

test('real engine: the jobs of one pilot are as long as his own time skills make them', async (t) => {
  /** A skill of the hull's recipe that shortens it by 1 % per level, from the engine. */
  let hull = 0;
  await walk(t, ISHTAR_1, async ({ shown, recipe }) => {
    const j = shown.jobs.find((x) => x.typeId === ISHTAR)!;
    const time = (await recipe(ISHTAR)).activities.find((a) => a.activity === 1 && a.blueprintId === j.blueprintTypeId)!.timeSkills ?? [];
    assert.ok(time.length > 0, 'the hull has a time skill');
    hull = j.seconds;
    await walk(t, { ...ISHTAR_1, levels: { ...ISHTAR_1.levels, ...Object.fromEntries(time.map((s) => [s.typeId, 0])) } }, async (without) => {
      const slow = without.shown.jobs.find((x) => x.typeId === ISHTAR)!.seconds;
      assert.ok(Math.abs(hull - slow * 0.96 ** time.length) <= 1, `${hull} s with ${time.length} time skills at 4, ${slow} s without`);
    });
  });
});

test('real engine: one pilot whose skills could not be read keeps the plan without a pilot', async (t) => {
  await walk(t, { ...ISHTAR_1, unread: true }, async ({ shown, root, store, create }) => {
    assert.ok(shown.jobs.every((j) => j.characterId === undefined));
    assert.ok(root.textContent.includes('Skills of Pilot 1 are not read'));
    await create();
    assert.equal(store.getRev(store.getProjectIndex()[0]!.id, 1)!.assume?.spread, undefined);
  });
});

test('real engine: Review says whose skills the times count', async (t) => {
  const line = (root: El): string => one(root, 'plan-state').textContent.split(' steps. ')[1]!;
  await walk(t, ISHTAR_1, async ({ root }) => assert.equal(line(root), 'Each job\'s time counts the skills of the character who runs it.'));
  await walk(t, { ...ISHTAR_1, unread: true }, async ({ root }) => assert.equal(line(root), 'All times assume the best-trained character in your pool.'));
  // Without Science he runs no copy or invention job.
  await walk(t, { ...ISHTAR_1, levels: { ...ISHTAR_1.levels, 3402: 0 } }, async ({ root, shown }) => {
    assert.ok(shown.jobs.some((j) => j.characterId === undefined) && shown.jobs.some((j) => j.characterId === PILOT));
    assert.equal(line(root), 'Each job\'s time counts the skills of the character who runs it. A job without a character assumes the best-trained one in your pool.');
  });
});

for (const [name, b] of [['one pilot', ISHTAR_1], ['three pilots', REVELATION_3]] as const) {
  test(`real engine: Done in on Review and on Build or buy and the created project name one time for ${name}`, async (t) => {
    await walk(t, b, async ({ shown, root, doneIn, create, store }) => {
      assert.equal(tileOf(root, 'Done in'), doneIn);
      assert.equal(doneIn, lengthText(endOf(shown)));
      const made = await create();
      assert.equal(endOf(made.answer), endOf(shown));
      const rev = store.getRev(store.getProjectIndex()[0]!.id, 1)!;
      assert.deepEqual(rev.assume?.spread, { pilots: Array.from({ length: b.pilots }, (_, i) => PILOT + i), own: [] }, 'the project keeps its pilots for Track');
      assert.ok(Object.values((rev.input as { assignmentUnit: Record<string, { characterId: number }> }).assignmentUnit).every((u) => u.characterId < PILOT + b.pilots));
    });
  });
}

test('KI-44(3), real engine: where the slots set the end, no text says the plan is as long as its longest chain', async (t) => {
  /** Every text and title on the page. */
  const said = (root: El): string => [root.textContent, ...root.all().flatMap((x) => [x.getAttribute('title') ?? '', x.getAttribute('aria-label') ?? ''])].join('\n');
  // "Longest chain: 9 steps" on the step count is the depth of the tree, not a time.
  const clean = (root: El, where: string): void => assert.doesNotMatch(said(root), /longest chain(?!: \d+ steps?\.)|critical jobs/i, where);
  await walk(t, { ...ISHTAR_1, quantity: 10, drawn: async (root) => {
    clean(root, 'Build or buy');
    const row = byClass(one(root, 'time-lane'), 'in-lrow').find((x) => byClass(x, 'in-ll')[0]!.textContent === 'Sets the date');
    assert.ok(row !== undefined, 'the lane has the row');
    assert.ok(byT(row, 'lane-bar').length > 0 && byT(row, 'lane-bar').every((x) => x.getAttribute('data-crit') === '1'));
    root.all().find((x) => x.tagName.toLowerCase() === 'button' && x.textContent === 'Finish sooner')!.fire('click', {});
    assert.match(root.textContent, /jobs that set the date/, 'while it works');
    clean(root, 'while Finish sooner works');
    await until(() => /sooner by buying|would not finish the plan sooner/.test(root.textContent), 'Finish sooner');
    assert.match(root.textContent, /(sooner by buying \d+ items? of|Buying the items of) the jobs that set the date/);
    clean(root, 'Finish sooner');
  } }, async ({ shown, root, doneIn }) => {
    const by = new Map(shown.jobs.map((j) => [j.id, j]));
    const path = (shown as Answer & { criticalPath: string[] }).criticalPath.map((id) => by.get(id)!);
    // The path steps back through the job before in the slot, so it holds jobs that need nothing of each other.
    assert.ok(path.filter((j) => j.typeId === path.at(-1)!.typeId).length > 1, 'the path holds two jobs of one item: slots set the end');
    assert.equal(tileOf(root, 'Done in'), doneIn);
    clean(root, 'Review');
  });
});

/** Presses each Longest job button and compares what it said before the press with the plan it gives. */
const pressAll = (seen: Array<[string, number, number, number]>, about = false) => async (root: El, calls: Call[]): Promise<void> => {
  const count = (e: El): number => Number(/(\d+) jobs?\b/.exec(e.textContent)![1]);
  const pick = (v: string): El => byT(root, 'maxjob-pick').find((x) => x.getAttribute('data-v') === v)!;
  for (const v of ['30', '14', '7', '3', '1']) {
    const said = count(pick(v)), paced = { 30: 'few' }[v];
    const pace = (): number | undefined => (paced === undefined ? undefined : count(byT(root, 'pace-pick').find((x) => x.getAttribute('data-v') === paced)!));
    assert.equal(pace() ?? said, said, 'Pace says the same');
    if (pick(v).getAttribute('aria-pressed') !== 'true') pick(v).fire('click', {});
    await until(() => pick(v).getAttribute('aria-pressed') === 'true' && /\d+ job/.test(one(root, 'done-in').textContent), `the plan at ${v} d`);
    // The tile's lines are blocks; a date with a year ("10 Dec 2027") ends its line, so its textContent must not glue to the next line's count.
    const tile = one(root, 'done-in');
    const plan = Number(/(\d+) jobs?\b/.exec(tile.kids.map((k) => k.textContent).join(' '))![1]);
    assert.ok(calls.some((c) => c.answer.jobs.length === plan), 'the tile counts an answer of the engine');
    assert.deepEqual([count(pick(v)), pace() ?? plan], [plan, plan], 'the pressed buttons say what the tile says');
    seen.push([v, said, count(pick(v)), plan]);
    for (const x of byT(root, 'maxjob-pick')) assert.equal(x.textContent.includes('about '), about && x !== pick(v), `${x.textContent} at ${v} d`);
  }
};
const AVATAR_22: Build = { target: AVATAR, quantity: 1, pilots: 22, level: 5, lead: { count: 4, levels: { 3387: 5, 24625: 2, 45748: 4 } }, cap: CAP, at: 'sotiyo' };
for (const [name, b, jobs] of [
  ['the Avatar on 22 pilots', AVATAR_22, [274, 350, 488, 882, 2595]], ['the Ishtar on one pilot', { ...ISHTAR_1, cap: 30 * DAY }, [42, 42, 42, 42, 46]],
] as const) {
  test(`real engine: each Longest job button says how many jobs its plan has, for ${name}`, async (t) => {
    const seen: Array<[string, number, number, number]> = [];
    await walk(t, { ...b, drawn: pressAll(seen) }, async () => undefined);
    if (seen.length > 0) assert.deepEqual(seen, ['30', '14', '7', '3', '1'].map((v, i) => [v, jobs[i], jobs[i], jobs[i]]));
  });
}

test('real engine: with pilots of different skills the Longest job buttons say about, and are at most a tenth off', async (t) => {
  const seen: Array<[string, number, number, number]> = [];
  const lead = { count: 4, levels: Object.fromEntries([...NAMED, ...OTHERS].map((x) => [x, 5])) };
  await walk(t, { ...AVATAR_22, level: 3, lead, drawn: pressAll(seen, true) }, async () => undefined);
  for (const [v, said, , plan] of seen) assert.ok(Math.abs(plan - said) <= plan / 10, `${v} d: about ${said}, the plan has ${plan}`);
});

/** Ten manufacturing, ten science and ten reaction slots. */
const TEN_SLOTS = { 3387: 5, 24625: 4, 3406: 5, 24624: 4, 45748: 5, 45749: 4 };
test('KI-43, real engine: Fastest of one pilot\'s Avatar takes the Longest job whose plan ends first, not the one-day jobs', async (t) => {
  await walk(t, { target: AVATAR, quantity: 1, pilots: 1, level: 5, levels: TEN_SLOTS, cap: 30 * DAY, at: 'sotiyo', drawn: async (root, calls) => {
    const at = (hook: string, v: string): El => byT(root, hook).find((x) => x.getAttribute('data-v') === v)!;
    const pressed = (hook: string): string[] => byT(root, hook).filter((x) => x.getAttribute('aria-pressed') === 'true').map((x) => x.getAttribute('data-v')!);
    const drawnBefore = new Set(calls.map((c) => c.answer.jobs.length));
    for (const jobs of [488, 882, 2595]) assert.ok(!drawnBefore.has(jobs), `the first drawing made no plan of ${jobs} jobs`);
    at('pace-pick', 'fast').fire('click', {});
    await until(() => pressed('pace-pick').includes('fast'), 'Fastest');
    const taken = pressed('maxjob-pick')[0]!;
    // The button says which Longest job it took and what that gives.
    assert.equal(at('pace-pick', 'fast').textContent, 'FastestLongest job 7 d · 488 jobs · 244 d');
    const ends = new Map<string, number>();
    for (const v of ['30', '14', '7', '3', '1']) {
      at('maxjob-pick', v).fire('click', {});
      const jobs = (): number => Number(/(\d+) jobs?\b/.exec(at('maxjob-pick', v).textContent)![1]);
      await until(() => pressed('maxjob-pick').includes(v) && one(root, 'done-in').textContent.includes(`${jobs()} jobs`), `the plan at ${v} d`);
      // Of the passes with that many jobs, the one on his slots ends last.
      ends.set(v, Math.max(...calls.filter((c) => c.answer.jobs.length === jobs()).map((c) => endOf(c.answer))));
      assert.equal(pressed('pace-pick').includes('fast'), v === taken, `Fastest at ${v} d`);
    }
    assert.deepEqual([...ends].map(([v, s]) => [v, Math.round(s / DAY)]), [['30', 258], ['14', 252], ['7', 244], ['3', 250], ['1', 268]]);
    assert.equal(taken, '7');
    assert.equal(ends.get(taken), Math.min(...ends.values()), JSON.stringify([...ends]));
  } }, async () => undefined);
});

test('KI-39, real engine: Build or buy and Review name every blueprint that a job copies or invents', async (t) => {
  const bare = (root: El): string[] => [...new Set(root.textContent.match(/Type \d+/g) ?? [])];
  await walk(t, { ...ISHTAR_1, drawn: async (root) => {
    await flush();
    assert.deepEqual(bare(root), [], 'Build or buy');
    assert.ok(one(root, 'done-in').textContent.includes('the Ishtar Blueprint'), one(root, 'done-in').textContent);
  } }, async ({ root, shown }) => {
    assert.ok([5, 8].every((a) => shown.jobs.some((j) => j.activity === a)), 'the plan copies and invents');
    assert.deepEqual(bare(root), [], 'Review by pilot');
    root.all().find((x) => x.tagName.toLowerCase() === 'button' && x.textContent === 'By item')!.fire('click', {});
    assert.deepEqual(bare(root), [], 'Review by item');
    assert.ok(root.textContent.includes('Vexor Blueprint'));
  });
});

test('KI-39, real engine: the Stock step names a datacore that an invention takes', async (t) => {
  await walk(t, { ...ISHTAR_1, stock: [[20410, 7]], drawn: async (root) => {
    const go = async (way: 'back' | 'next', step: string): Promise<void> => {
      one(root, way).fire('click', {});
      await until(() => byT(root, step).length > 0, step);
    };
    one(root, 'back').fire('click', {}); await flush();
    await go('back', 'stock-row');
    assert.match(one(root, 'stock-row').textContent, /^Datacore - /);
    one(root, 'next').fire('click', {}); await flush();
    await go('next', 'done-in');
  } }, async () => undefined);
});

test('real engine: a cut job is as long as the longest job allows with the time skills', async (t) => {
  await walk(t, AVATAR_22, async ({ calls, shown }) => {
    assert.deepEqual([shown.jobs.length, endOf(shown)], [882, 7_432_241]);
    const input = calls.at(-1)!.params as { splits?: Record<string, unknown> };
    const cut = new Map<string, Job[]>();
    for (const j of shown.jobs) { const k = j.id.split(':').slice(0, 2).join(':'); if (input.splits?.[k] !== undefined) cut.set(k, [...(cut.get(k) ?? []), j]); }
    assert.ok(cut.size > 20, `${cut.size} items are cut`);
    for (const [k, jobs] of cut) {
      const j = jobs.reduce((m, x) => (x.runs > m.runs ? x : m));
      assert.ok(j.seconds <= CAP, `${k} fits the cap`);
      assert.ok(j.seconds + j.seconds / j.runs > CAP, `${k}: one more run of ${(j.seconds / j.runs).toFixed(0)} s fits into a job of ${j.seconds} s`);
    }
  });
});

test('real engine: a project saved before its jobs had a pilot keeps its times, whatever time skills are read now', async (t) => {
  await walk(t, ISHTAR_1, async ({ client, live, create, store, calls }) => {
    await create();
    const made = store.getProjectIndex()[0]!;
    // As Industry 0.7.7 stored a one-pilot plan: no pool and no assignment.
    const { spread: _pool, ...assume } = store.getRev(made.id, 1)!.assume!;
    const { assignmentUnit: _unit, ...input } = store.getRev(made.id, 1)!.input as Record<string, unknown>;
    await store.addRevision({ ...made, headRev: 2 }, { ...store.getRev(made.id, 1)!, rev: 2, baseRev: 1, assume, input } as never);
    assert.ok(Object.keys(live.skills.levels ?? {}).length > 0, 'time skills are read');
    const { levels: _time, ...named } = live.skills;
    const seen = [];
    for (const skills of [live.skills, named]) {
      const value = { ...live, skills };
      const base = await replanBase(store, client, made, { ok: true, value });
      assert.ok(base.ok);
      const plan = await planLive(client, base.base, value) as Answer;
      const next = await planReplan(store, client, made, { ok: true, value });
      assert.ok(next.ok, JSON.stringify(next));
      seen.push({ sent: base.base.ti.input.skills, jobs: plan.jobs, end: endOf(plan), next: calls.filter((c) => c.params.frozen !== undefined).at(-1)!.answer.jobs });
    }
    assert.deepEqual(seen[0], seen[1]);
    assert.ok(seen[0]!.end > 0);
  });
});
test('real engine: Track plans a one-pilot project as the wizard did, and a re-plan gives him the items it adds too', async (t) => {
  await walk(t, ISHTAR_1, async ({ client, live, shown, create, store, calls }) => {
    await create();
    /** The plan the next revision is made from. */
    const planned = (): Answer => calls.filter((c) => c.params.frozen !== undefined).at(-1)!.answer;
    const entry = store.getProjectIndex()[0]!;
    const base = await replanBase(store, client, entry, { ok: true, value: live });
    assert.ok(base.ok);
    assert.equal(endOf(await planLive(client, base.base, live) as Answer), endOf(shown), 'the Timeline ends when Review said');
    const same = await planReplan(store, client, entry, { ok: true, value: live });
    assert.ok(same.ok, JSON.stringify(same));
    assert.deepEqual([planned().jobs.length, endOf(planned())], [shown.jobs.length, endOf(shown)], 'a re-plan without a change');
    assert.deepEqual(same.draft.rev.assume?.spread, { pilots: [PILOT], own: [] });

    const input = structuredClone(base.base.head.input) as Record<string, unknown>;
    input.targets = [...input.targets as unknown[], { typeId: 24690, quantity: 1, goal: 'build' }];
    const more = await planReplan(store, client, entry, { ok: true, value: live }, {}, { input });
    assert.ok(more.ok, JSON.stringify(more));
    const jobs = planned().jobs;
    assert.ok(jobs.length > shown.jobs.length, `${jobs.length} jobs`);
    assert.deepEqual([...new Set(jobs.map((j) => j.characterId))], [PILOT], 'every job is his');
    for (const [kind, n] of [['manufacturing', 3], ['science', 2], ['reactions', 2]] as const) assert.ok(peak(jobs, kind) <= n, `${kind}: ${peak(jobs, kind)} jobs on ${n} slots`);
  });
});

test('real engine: a one-pilot project keeps its pilot while his skills cannot be read', async (t) => {
  await walk(t, ISHTAR_1, async ({ client, live, create, store }) => {
    await create();
    const entry = store.getProjectIndex()[0]!;
    const unread: TrackLive = { ...live, charSkills: new Map(), levels: new Map() };
    const r = await planReplan(store, client, entry, { ok: true, value: unread });
    assert.ok(r.ok, JSON.stringify(r));
    const head = store.getRev(entry.id, 1)!;
    assert.deepEqual(r.draft.rev.input.assignmentUnit, head.input.assignmentUnit);
    assert.deepEqual(r.draft.rev.assume?.spread, { pilots: [PILOT], own: [] }, 'the next re-plan has him again');
  });
});

// ---- an explicit re-plan of a project Industry 0.7.7 stored (test/fixtures/industry-0.7.7) ----
const stored = (name: string) => JSON.parse(readFileSync(new URL(`../../test/fixtures/industry-0.7.7/${name}.json`, import.meta.url), 'utf8')) as Record<string, unknown>;
const OLD = stored('ishtar-1'), OLD_3 = stored('revelation-3');
/** The one-pilot plan version 0.7.7 made, and the plan a new project of the same build gets. */
const OLD_END = 572_453, NEW_END = 680_367;
interface Opened { store: Store; storage: FakeStorage; session: TrackSession; id: string; calls: Call[]; client: ReplanClient; live: TrackLive; bars(): Promise<number> }
/** The stored project in a session with `pilots` signed in; `unread` are those of them whose skills could not be read. */
async function reopen(t: TestContext, o: { pilots?: number; unread?: number[]; pins?: unknown[]; old?: Record<string, unknown>; build?: Build }, body: (s: Opened) => Promise<void>): Promise<void> {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  try {
    const { client, calls } = recorded(real);
    const storage = new FakeStorage({ initial: structuredClone(o.old ?? OLD) });
    const store = await Store.open(storage, { now: () => NOW });
    const entry = store.getProjectIndex()[0]!;
    if (o.pins !== undefined) {
      const rev = store.getRev(entry.id, 1)!;
      await store.addRevision({ ...entry, headRev: 2 }, { ...rev, rev: 2, baseRev: 1, input: { ...rev.input, assistPins: o.pins } } as never);
    }
    const { ids, live: all } = pilotsOf(o.build ?? { ...ISHTAR_1, pilots: o.pilots ?? 1 });
    const read = <V>(m: ReadonlyMap<number, V> | undefined): Map<number, V> => new Map([...m ?? []].filter(([id]) => !(o.unread ?? []).includes(id)));
    const live: TrackLive = { ...all, slots: read(all.slots), charSkills: read(all.charSkills), levels: read(all.levels), signedIn: ids };
    const fake = new FakeAssets();
    fake.asOf = NOW;
    const { now: _now, stock: _stock, stockAsOf: _at, jobs: _jobs, jobsAsOf: _jobsAt, ...own } = live;
    const session = createTrackSession({
      store, client: client as never, assets: createAssetsSource({ call: (p) => fake.call(p) }), live: async () => own as RunnerLive,
      clock: { now: () => NOW }, timer: fakeTimer(), api: { notifications: { show: async () => ({ id: '1' }) } } as never,
    });
    const bars = async (): Promise<number> => {
      const p = await session.livePlan(entry.id);
      assert.ok(p !== undefined && 'plan' in p, JSON.stringify(p));
      return endOf(p.plan as unknown as Answer);
    };
    await body({ store, storage, session, id: entry.id, calls, client: client as unknown as ReplanClient, live, bars });
  } finally { real.dispose(); }
}
/** The plan the last revision was made from. */
const made = (calls: readonly Call[]): Answer => calls.filter((c) => c.params.frozen !== undefined).at(-1)!.answer;
/** Re-plan as the button does it, and the revision it stores. */
async function pressed(s: Opened, o?: Parameters<ReturnType<TrackSession['replan']>['plan']>[0]) {
  const r = await s.session.replan(s.id).plan(o);
  assert.ok(r.ok, JSON.stringify(r));
  const plan = made(s.calls);
  const saved = await s.session.replan(s.id).save(r.draft);
  assert.ok(saved.ok, JSON.stringify(saved));
  return { draft: r.draft, plan, rev: s.store.getRev(s.id, saved.rev.rev)! };
}

test('a 0.7.7 one-pilot project: Re-plan gives it to the only signed-in character, and every later read agrees', async (t) => {
  await reopen(t, {}, async (s) => {
    const before = JSON.stringify(s.store.getRev(s.id, 1));
    await s.session.runner.runOnce();
    assert.equal(await s.bars(), OLD_END, 'opening it changes nothing');
    assert.deepEqual([s.store.getProjectIndex()[0]!.headRev, JSON.stringify(s.store.getRev(s.id, 1))], [1, before]);

    const p = await pressed(s);
    assert.deepEqual([p.plan.jobs.length, endOf(p.plan)], [42, NEW_END], 'the plan a new project gets');
    assert.deepEqual([...new Set(p.plan.jobs.map((j) => j.characterId))], [PILOT]);
    assert.deepEqual(p.rev.assume, { longestJobS: 7 * DAY, fromSlots: true, spread: { pilots: [PILOT], own: [] } });
    assert.equal(p.draft.spreadNote, undefined);

    await s.session.runner.runOnce();
    assert.equal(s.store.getProjectIndex()[0]!.headRev, 2, 'a run writes no revision');
    assert.equal(await s.bars(), NEW_END, 'the Timeline');
    assert.equal(Date.parse(s.store.getProjectIndex()[0]!.summary.finishAt!), NOW + NEW_END * 1000, 'the card');
    assert.equal(endOf((await pressed(s)).plan), NEW_END, 'the next re-plan');
  });
});

test('a 0.7.7 one-pilot project: a changed assumption names him too, and the option counts are of his plan', async (t) => {
  await reopen(t, {}, async (s) => {
    const jobs = await s.session.replan(s.id).preview();
    assert.ok(s.calls.at(-1)!.answer.jobs.some((j) => j.characterId === undefined) && jobs !== null, 'pass 1 has no pilots');
    assert.ok((s.calls.at(-1)!.params.skills as { levels?: unknown }).levels !== undefined, 'his time skills count');
    const p = await pressed(s, { assume: { longestJobS: 3 * DAY, fromSlots: true } });
    assert.deepEqual(p.rev.assume, { longestJobS: 3 * DAY, fromSlots: true, spread: { pilots: [PILOT], own: [] } });
    assert.deepEqual([...new Set(p.plan.jobs.map((j) => j.characterId))], [PILOT]);
  });
});

test('a 0.7.7 project without a named character: with several signed in Re-plan changes nothing and says why', async (t) => {
  // Two signed in; then one of them with skills that could not be read: he may be the pilot.
  for (const unread of [[], [PILOT + 1]]) {
    await reopen(t, { pilots: 2, unread }, async (s) => {
      const p = await pressed(s);
      assert.equal(endOf(p.plan), OLD_END);
      assert.deepEqual(p.rev.assume, { longestJobS: 7 * DAY, fromSlots: true });
      assert.equal(p.rev.input.assignmentUnit, undefined);
      assert.equal(p.draft.spreadNote, UNNAMED_PILOTS);
      assert.equal(await (await s.session.runner.runOnce(), s.bars()), OLD_END);
    });
  }
});

test('a 0.7.7 project whose job the user pinned is the pinned character\'s, with several signed in, and the pin stays', async (t) => {
  const job = '12005:1:1';
  const pin = (characterId: number, target = job) => ({ target, characterId, startAfter: 0 });
  await reopen(t, { pilots: 3, pins: [pin(PILOT + 1)] }, async (s) => {
    const p = await pressed(s);
    assert.deepEqual(p.rev.assume?.spread, { pilots: [PILOT + 1], own: [job] });
    assert.deepEqual([...new Set(p.plan.jobs.map((j) => j.characterId))], [PILOT + 1]);
    assert.ok((p.rev.input.assistPins as Array<{ target: string }>).some((x) => x.target === job), 'his pin stays');
  });
  // Pinned to two characters, or to one whose skills are not read: no guess.
  await reopen(t, { pilots: 3, pins: [pin(PILOT), pin(PILOT + 1, '11478:1:1')] }, async (s) => {
    const p = await pressed(s);
    assert.deepEqual([p.rev.assume?.spread, p.draft.spreadNote], [undefined, UNNAMED_PILOTS]);
  });
  await reopen(t, { pilots: 2, unread: [PILOT + 1], pins: [pin(PILOT + 1)] }, async (s) => {
    const p = await pressed(s);
    assert.deepEqual([p.rev.assume?.spread, p.draft.spreadNote], [undefined, UNREAD_PILOT], 'he is named, so a new project would not help');
  });
});

test('a 0.7.7 one-pilot project: when the only signed-in character was not read, Re-plan changes nothing and says so', async (t) => {
  await reopen(t, { unread: [PILOT] }, async (s) => {
    const p = await pressed(s);
    assert.deepEqual([p.rev.assume?.spread, p.draft.spreadNote], [undefined, UNREAD_PILOT]);
  });
});

test('a 0.7.7 one-pilot project: only the user\'s own re-plan names him, not a plan another path makes', async (t) => {
  await reopen(t, {}, async (s) => {
    const r = await planReplan(s.store, s.client, { id: s.id }, { ok: true, value: s.live });
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual([r.draft.rev.assume?.spread, r.draft.spreadNote, endOf(made(s.calls))], [undefined, undefined, OLD_END]);
  });
});

test('a 0.7.7 project of three pilots: opening it writes no revision, and its finish moves once to the times of its pilots', async (t) => {
  await reopen(t, { old: OLD_3, build: REVELATION_3 }, async (s) => {
    const card = () => (Date.parse(s.store.getProjectIndex()[0]!.summary.finishAt!) - NOW) / 1000;
    const before = JSON.stringify(s.store.getRev(s.id, 1));
    assert.equal(card(), 3_154_984, 'as 0.7.7 stored it');
    await s.session.runner.runOnce();
    // The time skills shorten the live plan of a project that names its pilots (liveFor): 159 s less, what a new project of the same build says.
    assert.deepEqual([card(), await s.bars()], [3_154_825, 3_154_825], 'the card and the Timeline');
    await s.session.runner.runOnce();
    assert.equal(card(), 3_154_825, 'once');
    assert.deepEqual([s.store.getProjectIndex()[0]!.headRev, JSON.stringify(s.store.getRev(s.id, 1))], [1, before]);
    assert.deepEqual([...new Set(s.storage.calls.filter((c) => c.op === 'set' || c.op === 'delete').map((c) => c.key))], ['meta', 'proj:index'], 'the only keys written: meta for the schema step, the index for the finish');
  });
});

test('a project 0.7.7 or 0.7.8 stored keeps its total until the player prices or plans it again', async (t) => {
  for (const [old, build] of [[OLD, ISHTAR_1], [OLD_3, REVELATION_3]] as const) {
    const priced = structuredClone(old) as Record<string, unknown> & { 'proj:index': Array<{ summary: Record<string, unknown> }> };
    // Both versions store the total beside the plan as Create counted it, the reaction formulas included.
    priced['proj:index'][0]!.summary.costTotal = '440155163868';
    await reopen(t, { old: priced, build }, async (s) => {
      const before = JSON.stringify(s.store.getRev(s.id, 1));
      await s.session.runner.runOnce();
      await s.bars();
      await s.session.runner.runOnce();
      const entry = s.store.getProjectIndex()[0]!;
      assert.deepEqual([entry.summary.costTotal, entry.headRev, JSON.stringify(s.store.getRev(s.id, 1))], ['440155163868', 1, before]);
    });
  }
});

test('real engine: the Longest job counts of a saved project are about when its pilots run a job in different times', async (t) => {
  const uneven: Build = { ...REVELATION_3, level: 3, cap: 7 * DAY, lead: { count: 1, levels: Object.fromEntries([...NAMED, ...OTHERS].map((x) => [x, 5])) } };
  for (const [b, about] of [[uneven, true], [{ ...REVELATION_3, cap: 7 * DAY }, undefined]] as const) {
    await walk(t, b, async ({ client, live, create, store, calls, shown }) => {
      await create();
      const entry = store.getProjectIndex()[0]!;
      const seen = await previewReplan(store, client, entry, { ok: true, value: live }, {}, { byUser: true });
      assert.ok(seen.ok, JSON.stringify(seen));
      const head = store.getRev(entry.id, 1)!;
      const said = jobsAtCap(seen.pass1Jobs, DAY).jobs - jobsAtCap(seen.pass1Jobs, 7 * DAY).jobs;
      const next = await planReplan(store, client, entry, { ok: true, value: live }, {}, { byUser: true, assume: { ...head.assume!, longestJobS: DAY } });
      assert.ok(next.ok, JSON.stringify(next));
      assert.deepEqual([seen.jobsAbout, next.draft.jobsAbout], [about, about]);
      const adds = made(calls).jobs.length - shown.jobs.length;
      if (about === undefined) assert.equal(adds, said, 'exact with even pilots');
      else assert.notEqual(adds, said, 'the count is not exact with uneven ones');
    });
  }
});

// The totals are purchases after stock, job fees and one copy of each reaction formula, summed without plugin code from the same prices.
const FERMIONIC: Build = { target: 17317, quantity: 20_000, pilots: 2, level: 5, cap: 5 * DAY, at: 'azbel', buy: ['4247:1', '4312:1'] };
for (const [name, b, jobs, end, total] of [
  ['the Avatar', AVATAR_22, 882, 7_432_241, '642,367,231,725.99'], ['the Revelation', REVELATION_3, 64, 3_154_825, '18,425,599,911.24'],
  ['the Ishtar', ISHTAR_1, 42, 680_367, '4,401,551,638.68'], ['forty Rifters', RIFTER_40, 2, 90_444, '18,452,551.00'],
  ['Fermionic Condensates', FERMIONIC, 6, 1_075_680, '1,523,240,435.50'],
] as const) {
  test(`real engine: Review shows the jobs, the time and the cost after stock of ${name}`, async (t) => {
    await walk(t, { ...b, priced: true }, async ({ root, calls }) => {
      const shown = calls.filter((c) => c.answer.jobs.length === Number(tileOf(root, 'Jobs'))).at(-1)!.answer;
      const cost = byClass(one(root, 'review-summary'), 'in-tile').find((x) => x.textContent.startsWith('Cost after stock'))!;
      const exact = [cost, ...cost.all()].map((x) => (x as unknown as { title?: string }).title || x.getAttribute('title')).find(Boolean);
      assert.deepEqual([shown.jobs.length, endOf(shown), exact], [jobs, end, `${total} ISK`], cost.textContent);
    });
  });
}

test('KI-44(6), real engine: Who warns that no pilot has Science when the drawn plan copies or invents, and is quiet otherwise', async (t) => {
  /** The warnings of Who, seen from Build or buy, and whether the plan has a copy or invention job. */
  const who = async (b: Build, warns: boolean): Promise<{ said: string[]; science: boolean }> => {
    let said: string[] = [], science = false;
    await walk(t, { ...b, drawn: async (root, calls) => {
      science = calls.at(-1)!.answer.jobs.some((j) => j.activity === 5 || j.activity === 8);
      one(root, 'back').fire('click', {});
      await until(() => byT(root, 'assist-note').length === 1, 'Who');
      // The warning waits for the plan: seconds at most.
      for (let i = 0; i < 40 && !(warns && byT(root, 'skills-state').length > 0); i++) { await new Promise((r) => setTimeout(r, 50)); await flush(); }
      said = byT(root, 'skills-state').map((x) => x.textContent);
      one(root, 'next').fire('click', {}); await flush();
      await until(() => byT(root, 'done-in').length === 1 && /\d/.test(one(root, 'done-in').textContent), 'Build or buy again');
    } }, async () => undefined);
    return { said, science };
  };
  if ((await engineHelper()).missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const noScience: Build = { ...ISHTAR_1, levels: { ...ISHTAR_1.levels, 3402: 0 } };
  const WARNING = 'No pilot in the pool has ScienceCopy and invention jobs need Science, so they get no pilot; their times assume the best-trained character in your pool.';
  assert.deepEqual(await who(noScience, true), { said: [WARNING], science: true });
  assert.deepEqual(await who(ISHTAR_1, false), { said: [], science: true }, 'he has Science');
  const half = await who({ ...noScience, pilots: 2, unread: PILOT + 1 }, false);
  assert.ok(half.science);
  assert.ok(half.said.every((x) => !x.includes('No pilot in the pool has Science')), 'the skills of the other pilot are not known');
  assert.deepEqual(await who({ ...noScience, copies: [[ISHTAR_BP, 10]] }, false), { said: [], science: false }, 'the invented copy is owned');
  assert.deepEqual(await who({ ...RIFTER_40, levels: { ...RIFTER_40.levels, 3402: 0 } }, false), { said: [], science: false }, 'nothing is copied or invented');
});

test('KI-44, real engine: the start list keeps the lines of each of three pilots together within a day', async (t) => {
  await walk(t, { ...ISHTAR_1, quantity: 10, pilots: 3 }, async ({ shown }) => {
    const lines = startLines(shown as never, new Map(), [1, 2, 3].map((n) => ({ id: PILOT + n - 1, name: `Pilot ${n}` })));
    let shared = 0;
    for (const day of new Set(lines.map((l) => l.day))) {
      const at = lines.filter((l) => l.day === day);
      const runs = at.filter((l, i) => l.pilot !== at[i - 1]?.pilot).map((l) => l.pilot);
      assert.equal(new Set(runs).size, runs.length, `day ${day}: ${runs.join(', ')}`);
      const first = runs.map((p) => Math.min(...at.filter((l) => l.pilot === p).map((l) => l.start)));
      assert.deepEqual(first, [...first].sort((a, b) => a - b), `day ${day}: pilots by first start`);
      for (const p of runs) { const own = at.filter((l) => l.pilot === p).map((l) => l.start); assert.deepEqual(own, [...own].sort((a, b) => a - b), `day ${day}, ${p}: by start`); }
      if (runs.length > 1 && at.length > runs.length) shared++;
    }
    assert.ok(shared > 0, 'a day has several pilots with several lines');
  });
});

test('KI-44, real engine: a pilot with fewer slots than in the game says so when the project limit cuts them, and only then', async (t) => {
  const label = async (slotLimits?: Build['slotLimits']): Promise<[string, string | null]> => {
    let got: [string, string | null] = ['', null];
    await walk(t, { ...ISHTAR_1, ...(slotLimits === undefined ? {} : { slotLimits }) }, async ({ root }) => {
      const lane = byT(root, 'time-lane').find((x) => byT(x, 'slots-by-pilot').length > 0)!;
      const x = byClass(lane, 'in-slotl')[0]!;
      got = [x.textContent, x.getAttribute('title')];
    });
    return got;
  };
  if ((await engineHelper()).missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  assert.deepEqual(await label(), ['Pilot 1 · 7 slots', null]);
  assert.deepEqual(await label({ [PILOT]: { manufacturing: 1, science: 1, reactions: 1 } }), ['Pilot 1 · 3/7 slots', 'Project limit: 3 of 7 slots']);
  assert.deepEqual(await label({ [PILOT]: { manufacturing: 9 } }), ['Pilot 1 · 7 slots', null], 'a limit above his slots cuts nothing');
});

test('real engine: an item that others of its group are made from shows what its Buy costs, not 0 ISK, in the table and in the Tree', async (t) => {
  type Rows = { nodes: Array<{ key: string; typeId: number }>; buyList: Array<{ typeId: number; quantity: number }>; totals: { cost: { total: bigint | number } } };
  await walk(t, {
    ...ISHTAR_1, priced: true,
    drawn: async (root, calls) => {
      const last = (): Rows => calls.at(-1)!.answer as unknown as Rows;
      const bought = (a: Rows, typeId: number): number => a.buyList.filter((x) => x.typeId === typeId).reduce((n, x) => n + x.quantity, 0);
      const row = (key: string): El => byT(root, 'decision-item').find((x) => x.getAttribute('data-key') === key)!;
      for (const x of byT(root, 'group-expand')) if (x.getAttribute('aria-expanded') === 'false') { x.fire('click', {}); await flush(); }
      assert.deepEqual(byT(root, 'decision-item').filter((r) => one(r, 'cost-buy').textContent === '0 ISK').map((r) => r.getAttribute('data-key')), [], 'no item of this plan is free to buy');
      // Caesarium Cadmide: all of it goes into Fermionic Condensates, a row of the same group that is built.
      const key = '16663:11', typeId = 16663;
      const shown = one(row(key), 'cost-buy').getAttribute('title');
      const before = last();
      assert.equal(bought(before, typeId), 0, 'built');
      const n = calls.length;
      one(row(key), 'decision-toggle').all().filter((x) => x.tag === 'button')[1]!.fire('click', {}); await flush();
      await until(() => calls.slice(n).some((c) => bought(c.answer as unknown as Rows, typeId) > 0), 'the plan that buys it');
      const units = bought(calls.slice(n).map((c) => c.answer as unknown as Rows).find((a) => bought(a, typeId) > 0)!, typeId);
      const isk = Number(priceOf(typeId) / 100n) * units;
      assert.equal(shown, `Jita sell: ${isk.toLocaleString('en-US')}.00 ISK`, `the row named the price of the ${units} units its Buy buys`);
      byT(root, 'view-chip').find((x) => x.getAttribute('data-id') === 'tree')!.fire('click', {}); await flush();
      const inTree = byT(root, 'tree-row').filter((x) => x.getAttribute('data-key') === key);
      assert.ok(inTree.length > 0);
      for (const x of inTree) assert.equal(one(x, 'cost-buy').getAttribute('title'), shown, 'the Tree shows the same');
    },
  }, async () => undefined);
});

test('real engine: the hint of every item on Build or buy says what the switch does to what the project costs, also where the Build and Buy cost of the row say the opposite', async (t) => {
  type Costed = Answer & { nodes: Array<{ key: string; buildCost: number | null; buyCost: number | null }>; totals: { cost: { total: number } } };
  /** What the project costs, in ISK: the plan and one of each reaction formula it runs (the pilot owns none). */
  const costOf = (a: Costed): number => (a.totals.cost.total + [...new Set(a.jobs.filter((j) => j.activity === 11).map((j) => j.blueprintTypeId))].reduce((n, id) => n + Number(priceOf(id)), 0)) / 100;
  await walk(t, {
    ...ISHTAR_1, priced: true,
    drawn: async (root, calls) => {
      for (let i = 0; i < byT(root, 'group-expand').length; i++) { byT(root, 'group-expand')[i]!.fire('click', {}); await flush(); }
      const items = byT(root, 'decision-item').map((r) => r.getAttribute('data-key')!);
      assert.ok(items.length > 30, `${items.length} items`);
      const hintOf = (k: string): string => one(byT(root, 'decision-item').find((r) => r.getAttribute('data-key') === k)!, 'build-hint').textContent;
      await until(() => items.every((k) => !/^$|working/.test(hintOf(k))), 'every hint');
      const asked = new Map(calls.map((c) => [Object.keys((c.params.decisions ?? {}) as object).join(), c.answer as Costed]));
      const built = asked.get('')!;
      let turned = 0;
      for (const k of items) {
        const more = costOf(asked.get(k)!) - costOf(built), n = built.nodes.find((x) => x.key === k)!;
        assert.match(hintOf(k), more > 0 ? /Build saves/ : /Buy saves/, `${k}: Buy changes the cost by ${more} ISK`);
        if ((n.buyCost! - n.buildCost!) * more < 0) turned++;
      }
      assert.ok(turned > 0, 'a row whose own two costs say the opposite');
    },
  }, async () => { /* Review adds nothing here. */ });
});

test('real engine: You pay moves by the hint of a group when the group is pressed, also after item presses; a group with items on both sides has no saving', { timeout: 600_000 }, async (t) => {
  const SCALE: Record<string, number> = { '': 1, K: 1e3, M: 1e6, B: 1e9, T: 1e12 };
  /** A figure in short ISK, and the half of its last digit. */
  const figure = (x: string): { isk: number; half: number } => {
    const m = /(-?[\d,]+(?:\.(\d+))?)(?: ([KMBT]))? ISK/.exec(x);
    assert.ok(m !== null, `no figure in "${x}"`);
    const unit = SCALE[m[3] ?? '']!;
    return { isk: Number(m[1]!.replaceAll(',', '')) * unit, half: unit / 10 ** (m[2]?.length ?? 0) / 2 };
  };
  let checked = 0, mixed = 0;
  await walk(t, {
    ...ISHTAR_1, priced: true,
    drawn: async (root) => {
      const rows = (): El[] => byT(root, 'decision-row').filter((r) => byT(r, 'decision-toggle').length === 1);
      const idOf = (r: El): string => one(r, 'decision-toggle').getAttribute('data-id')!;
      const rowOf = (id: string): El => rows().find((r) => idOf(r) === id)!;
      const buttons = (r: El): El[] => one(r, 'decision-toggle').all().filter((x) => x.tag === 'button');
      const hintOf = (r: El): string => one(r, 'build-hint').textContent;
      const pay = (): { isk: number; half: number } => figure(byClass(one(root, 'you-pay'), 'in-big')[0]!.textContent);
      const settled = (): boolean => rows().every((r) => !/^$|working/.test(hintOf(r)));
      const press = async (b: El): Promise<void> => {
        const was = rows()[0];
        b.fire('click', {}); await flush();
        await until(() => rows()[0] !== was && settled(), 'the plan of the press and the hint of every group');
      };
      const items = (): El[] => byT(root, 'decision-item').filter((r) => byT(r, 'decision-toggle').length === 1);
      for (let i = 0; i < byT(root, 'group-expand').length; i++) { byT(root, 'group-expand')[i]!.fire('click', {}); await flush(); }
      await until(settled, 'the hint of every group');
      assert.ok(rows().length > 3, `${rows().length} groups`);
      let seed = 7;
      const next = (n: number): number => { seed = (seed * 48271) % 2147483647; return seed % n; };
      for (let round = 0; round < 6; round++) {
        for (const id of rows().map(idOf)) {
          // There and back: the hint of the other side is checked too.
          for (let i = 0; i < 2 && rows().some((r) => idOf(r) === id); i++) {
            const row = rowOf(id), hint = hintOf(row);
            if (one(row, 'decision-toggle').getAttribute('data-state') === 'mixed') { assert.equal(hint, 'Part bought, part built', id); mixed++; break; }
            const m = /(Build|Buy) saves (.* ISK)/.exec(hint);
            if (m === null) break;
            const toBuy = buttons(row)[0]!.getAttribute('aria-pressed') === 'true', said = figure(m[2]!), before = pay();
            await press(buttons(row)[toBuy ? 1 : 0]!);
            const after = pay(), moves = (m[1] === 'Build') === toBuy ? said.isk : -said.isk;
            assert.ok(Math.abs(after.isk - before.isk - moves) <= said.half + before.half + after.half + 1,
              `round ${round}, ${id} to ${toBuy ? 'Buy' : 'Build'}: "${hint}", You pay ${before.isk} -> ${after.isk}`);
            checked++;
          }
        }
        for (let i = 0; i < 2; i++) { const at = items(), it = buttons(at[next(at.length)]!); await press(it.find((b) => b.getAttribute('aria-pressed') !== 'true')!); }
      }
      assert.ok(checked >= 10 && mixed >= 3, `${checked} hints checked, ${mixed} groups on both sides`);
      t.diagnostic(`${checked} group hints checked against You pay, ${mixed} groups on both sides`);
    },
  }, async () => { /* Review adds nothing here. */ });
});

/** The groups and items of Build or buy, pressed as a player does; every press waits for the plan it makes. */
async function pressing(root: El) {
  const rows = (): El[] => byT(root, 'decision-row').filter((r) => byT(r, 'decision-toggle').length === 1);
  const items = (): El[] => byT(root, 'decision-item').filter((r) => byT(r, 'decision-toggle').length === 1);
  const idOf = (r: El): string => one(r, 'decision-toggle').getAttribute('data-id')!;
  const keyOf = (r: El): string => r.getAttribute('data-key')!;
  const isBuy = (r: El): boolean => one(r, 'decision-toggle').all().filter((x) => x.tag === 'button')[1]!.getAttribute('aria-pressed') === 'true';
  const redrawn = async (b: El, what: string, event = 'click'): Promise<void> => {
    const was = rows()[0];
    b.fire(event, {}); await flush();
    await until(() => rows()[0] !== was && byClass(one(root, 'you-pay'), 'in-big')[0]!.textContent.includes('ISK'), what);
  };
  const choose = (r: El, buy: boolean): Promise<void> => redrawn(one(r, 'decision-toggle').all().filter((x) => x.tag === 'button')[buy ? 1 : 0]!, buy ? 'Buy' : 'Build');
  /** The quantity field stands in the row under its item, below the line that says where it is bought. */
  const splitOf = (key: string): El => { const r = byT(root, 'decision-item').find((x) => keyOf(x) === key)!, all = r.parentNode!.kids; return one(all.slice(all.indexOf(r) + 1).find((x) => byT(x, 'split-qty').length === 1)!, 'split-qty'); };
  const openAll = async (): Promise<void> => { for (let i = 0; i < byT(root, 'group-expand').length; i++) { const e = byT(root, 'group-expand')[i]!; if (e.getAttribute('aria-expanded') !== 'true') { e.fire('click', {}); await flush(); } } };
  await openAll();
  return {
    groups: () => rows().map(idOf), bought: () => items().filter(isBuy).map(keyOf).sort(), shown: () => items().map(keyOf),
    group: (id: string, buy: boolean) => choose(rows().find((r) => idOf(r) === id)!, buy),
    item: (key: string, buy: boolean) => choose(items().find((r) => keyOf(r) === key)!, buy),
    undo: () => redrawn(one(root, 'change-undo'), 'Undo'),
    reset: () => redrawn(one(root, 'change-reset'), 'Reset'),
    /** Types how many of the item to buy; the rest is built. */
    split: async (key: string, n: number): Promise<void> => {
      const input = splitOf(key);
      input.value = String(n);
      await redrawn(input, 'split', 'input');
    },
    splitIn: (key: string): string => splitOf(key).value,
    /** Next to Review and Back, with every group open again. */
    review: async (): Promise<void> => {
      one(root, 'next').fire('click', {});
      await until(() => byT(root, 'review-summary').length === 1, 'Review');
      one(root, 'back').fire('click', {});
      await until(() => rows().length > 0 && byT(root, 'you-pay').length === 1 && byClass(one(root, 'you-pay'), 'in-big')[0]!.textContent.includes('ISK'), 'Back');
      await openAll();
    },
    /** Back to Blueprints, "Buy all missing", and forward to Build or buy again. */
    buyMissing: async (): Promise<void> => {
      for (let i = 0; i < 4 && byT(root, 'buy-all-missing').length === 0; i++) { one(root, 'back').fire('click', {}); for (let k = 0; k < 5; k++) await flush(); }
      one(root, 'buy-all-missing').fire('click', {});
      for (let k = 0; k < 5; k++) await flush();
      for (let i = 0; i < 4 && byT(root, 'you-pay').length === 0; i++) { one(root, 'next').fire('click', {}); for (let k = 0; k < 5; k++) await flush(); }
      await until(() => rows().length > 0 && byT(root, 'you-pay').length === 1 && byClass(one(root, 'you-pay'), 'in-big')[0]!.textContent.includes('ISK'), 'Build or buy');
      await openAll();
    },
    /** What the project costs, its jobs, its date, its buy list to the hundredth of an ISK, and what is bought. */
    state: () => ({
      pay: byClass(one(root, 'you-pay'), 'in-big')[0]!.textContent, done: byClass(one(root, 'done-in'), 'in-big')[0]!.textContent, jobs: one(root, 'done-in').kids.slice(1).map((k) => k.textContent).join(' '),
      list: one(root, 'total-buy').all().map((x) => x.getAttribute('title')).find((x) => x !== null) ?? one(root, 'total-buy').textContent, bought: items().filter(isBuy).map(keyOf).sort(),
    }),
  };
}

for (const [name, b] of [['Ishtar', ISHTAR_1], ['Revelation', REVELATION_3]] as const) {
  test(`KI-51, real engine: Buy then Build of each group of the ${name} gives back what the project costs, its jobs and its date, and Undo takes the press back`, { timeout: 600_000 }, async (t) => {
    const seen: string[] = [];
    await walk(t, { ...b, priced: true, drawn: async (root) => {
      const p = await pressing(root), start = p.state();
      for (const id of p.groups()) {
        await p.group(id, true);
        const all = p.state();
        assert.notEqual(all.list, start.list, `${id}: Buy changes the buy list`);
        await p.group(id, false);
        assert.deepEqual(p.state(), start, `${id}: Build after Buy`);
        await p.undo();
        assert.deepEqual(p.state(), all, `${id}: Undo of Build`);
        await p.group(id, false);
        assert.deepEqual(p.state(), start, `${id}: Build after that Undo`);
        await p.undo(); await p.undo();
        assert.deepEqual([p.state(), byT(root, 'change-undo').length], [start, 0], `${id}: Undo of both`);
        seen.push(id);
      }
      assert.ok(seen.length > 3, `${seen.length} groups`);
      t.diagnostic(`${name}, ${start.pay}, ${start.done}, ${start.jobs}: ${seen.join(', ')}`);
    } }, async () => undefined);
  });
}

test('KI-51, real engine: Build of a group leaves an item bought that the player bought on its own', { timeout: 600_000 }, async (t) => {
  await walk(t, { ...ISHTAR_1, priced: true, drawn: async (root) => {
    const p = await pressing(root), start = p.state();
    // Caesarium Cadmide goes into Fermionic Condensates, a row of the same group (Reactions, the first).
    const low = '16663:11', group = p.groups()[0]!;
    // Bought before the press on the group.
    await p.item(low, true);
    const own = p.state();
    assert.deepEqual(own.bought, [low]);
    await p.group(group, true);
    assert.ok(p.bought().length > 1 && p.bought().every((k) => k.endsWith(':11')), 'the reactions');
    await p.group(group, false);
    assert.deepEqual(p.state(), own, 'bought first');
    // Nothing is left of the Buy of the group: the next Build builds all of it.
    await p.group(group, false);
    assert.deepEqual(p.state(), start, 'the next press');
    // Bought in between: Build of the items above it brings its row up again.
    await p.group(group, true);
    for (let i = 0; i < 20 && !p.shown().includes(low); i++) await p.item(p.bought().find((k) => k !== low)!, false);
    await p.item(low, false);
    await p.item(low, true);
    const mixed = p.state();
    await p.group(group, false);
    assert.deepEqual(p.state(), own, 'bought in between');
    // Undo brings back whose Buy it was, too.
    await p.undo();
    assert.deepEqual(p.state(), mixed);
    await p.group(group, false);
    assert.deepEqual(p.state(), own, 'after Undo');
  } }, async () => undefined);
});

test('KI-51, real engine: Undo sets back whose Buy each item was by the change it takes back, whatever way led there, also after Review and Back', { timeout: 600_000 }, async (t) => {
  await walk(t, { ...ISHTAR_1, priced: true, drawn: async (root) => {
    const p = await pressing(root), start = p.state();
    const group = p.groups()[0]!, low = '16670:11';
    for (const away of [false, true]) {
      await p.group(group, true);
      const all = p.state();
      assert.ok(all.bought.includes(low));
      await p.item(low, false);
      await p.item(low, true);
      assert.deepEqual(p.state(), all, 'bought again on its own');
      if (away) await p.review();
      await p.undo(); await p.undo();
      assert.deepEqual(p.state(), all, 'back at the Buy of the group');
      await p.group(group, false);
      assert.deepEqual(p.state(), start, `Build takes all of them back${away ? ', after Review and Back' : ''}`);
      while (byT(root, 'change-undo').length > 0) await p.undo();
    }
  } }, async () => undefined);
});

test('real engine: a quantity to buy comes back as it was after a Buy of its group, by Build and Undo, also after Review and Back; Undo and Reset of the quantity itself give back the start', { timeout: 600_000 }, async (t) => {
  await walk(t, { ...ISHTAR_1, priced: true, drawn: async (root) => {
    const p = await pressing(root), whole = p.state();
    const group = p.groups()[0]!, part = '16670:11', n = 145_349;
    await p.split(part, n);
    const start = p.state();
    assert.notEqual(start.pay, whole.pay, 'the quantity counts');
    const says = (): string => one(root, 'change-line').textContent, named = 'Crystalline Carbonide: buy 0 → 145,349';
    assert.ok(says().startsWith(named), says());
    const text = says();
    const none = (what: string): void => { assert.deepEqual([p.state(), p.splitIn(part), byT(root, 'change-undo').length], [whole, '', 0], what); };
    await p.undo(); none('Undo of the quantity');
    await p.split(part, n);
    const back = (what: string): void => { assert.deepEqual([p.state(), p.splitIn(part)], [start, String(n)], what); };
    await p.group(group, true);
    assert.notEqual(p.state().pay, start.pay);
    await p.group(group, false); back('Build of the group');
    await p.undo(); await p.undo(); back('Undo of both');
    await p.group(group, true); await p.item(part, false); assert.equal(p.splitIn(part), String(n), 'Build of the item'); await p.group(group, false); back('Build of the rest');
    await p.group(group, true); await p.reset(); none('Reset');
    await p.split(part, n); back('typed again');
    await p.group(group, true); await p.review(); await p.group(group, false); back('Build of the group after Review and Back');
    await p.group(group, true); await p.review(); await p.undo(); back('Undo after Review and Back');
    t.diagnostic(`You pay ${whole.pay}, with ${n} bought ${start.pay}; the line: ${text}`);
  } }, async () => undefined);
});

test('KI-51, real engine: Build of a group leaves bought what "Buy all missing" on Blueprints bought, also where the Buy of the group came first', { timeout: 600_000 }, async (t) => {
  // The one blueprint in the assets is that of a component of the Ishtar. Every other blueprint and formula is missing.
  const owned = '11531:1', b: Build = { ...ISHTAR_1, priced: true, copies: [[17329, 1]] };
  let only: unknown;
  await walk(t, { ...b, drawn: async (root) => {
    const p = await pressing(root);
    await p.buyMissing();
    only = p.state();
    assert.ok(p.bought().length > 0 && !p.bought().includes(owned), p.bought().join(', '));
  } }, async () => undefined);
  await walk(t, { ...b, drawn: async (root) => {
    const p = await pressing(root);
    let group: string | undefined;
    for (const id of p.groups()) { await p.group(id, true); if (p.bought().includes(owned)) { group = id; break; } await p.undo(); }
    assert.ok(group !== undefined && p.bought().length > 1, 'the group of the components');
    await p.buyMissing();
    assert.ok(p.bought().includes(owned), 'the group bought it');
    await p.group(group, false);
    assert.deepEqual(p.state(), only);
  } }, async () => undefined);
});

test('real engine: the change line of Longest job and the pace never says a figure that stayed as "x → x", nor the job count twice, and never ends after the head alone', { timeout: 600_000 }, async (t) => {
  await walk(t, { ...ISHTAR_1, priced: true, drawn: async (root) => {
    const line = (): string => byClass(one(root, 'change-line'), 'in-st')[0]!.textContent;
    const pressed = (name: string): string | undefined => byT(root, name).filter((x) => x.getAttribute('aria-pressed') === 'true').map((x) => x.getAttribute('data-v')!)[0];
    const seen: string[] = [];
    for (const [name, v] of [['maxjob-pick', '7'], ['maxjob-pick', '14'], ['maxjob-pick', '30'], ['maxjob-pick', '3'], ['maxjob-pick', '1'], ['pace-pick', 'fast'], ['pace-pick', 'few']] as const) {
      if (pressed(name) === v) continue;
      byT(root, name).find((x) => x.getAttribute('data-v') === v)!.fire('click', {});
      await until(() => pressed(name) === v && / · /.test(line()), `${name} ${v}`);
      seen.push(line());
    }
    for (const l of seen) {
      for (const part of l.split(' · ')) {
        const m = /^(?:.*?: )?(?:[A-Z]?[a-z ]+ )?(\S.*?) → (.*?)(?: \(.*\))?$/.exec(part);
        assert.ok(m === null || m[1] !== m[2], `${part} in ${l}`);
      }
      assert.ok((l.match(/\d+ → \d+ jobs?|jobs \d+ → \d+/g) ?? []).length <= 1, l);
      assert.doesNotMatch(l, / · $|(\d+) → \1 d /, l);
    }
    assert.ok(seen.some((l) => l.includes('same finish, same jobs')), 'one of them moves nothing');
    t.diagnostic(seen.join('\n'));
  } }, async () => undefined);
});

const CARACAL = 621, CARACAL_BP = 687;
const CARACAL_10: Build = { target: CARACAL, quantity: 10, pilots: 1, level: 5, cap: 30 * DAY, at: 'raitaru' };
/** What a player reads off an answer for the ten Caracals: the hull's levels, the shopping list and the time. */
const hullOf = (a: Answer) => {
  const x = a as Answer & { nodes: Array<{ typeId: number; me: number; te: number }>; buyList: Array<{ typeId: number; quantity: number }> };
  const hull = x.nodes.find((n) => n.typeId === CARACAL)!;
  return { me: hull.me, te: hull.te, buy: x.buyList.map((b) => [b.typeId, Number(b.quantity)]).sort((p, q) => p[0]! - q[0]!), end: endOf(a) };
};
/** Reads Review, creates the project and plans it again with nothing changed: each must say `want`. Returns the checks of Review. */
async function everywhere(t: TestContext, b: Build, level: { me: number; te: number; assumed: boolean }, want?: ReturnType<typeof hullOf>) {
  let checks: string[] = [], got: ReturnType<typeof hullOf> | undefined;
  await walk(t, b, async ({ shown, root, store, client, live, calls, create }) => {
    checks = byT(root, 'review-check').map((x) => x.textContent);
    got = hullOf(shown);
    assert.deepEqual([got.me, got.te], [level.me, level.te], 'Review');
    if (want !== undefined) assert.deepEqual(got, want, 'the amounts and the time of the same level elsewhere');
    const draft = store.getDraft()!;
    assert.equal(draft.step, 7);
    assert.deepEqual(Object.keys(draft.input.blueprints ?? {}), Object.keys(b.typed ?? {}), 'the draft keeps only what the player typed');
    assert.deepEqual(hullOf((await create()).answer), got, 'Create');
    const e = store.getProjectIndex()[0]!, stored = (i: Record<string, unknown>) => (i.blueprints as Record<string, unknown>)[CARACAL_BP];
    assert.deepEqual(stored(store.getRev(e.id, 1)!.input), { me: level.me, te: level.te, runs: 0, assumed: level.assumed }, 'the project keeps the level');
    const d = await planReplan(store, client, e, { ok: true, value: live });
    assert.ok(d.ok, JSON.stringify(d));
    assert.deepEqual(hullOf(calls.at(-1)!.answer), got, 'a plain re-plan');
    assert.deepEqual(stored(d.draft.rev.input), stored(store.getRev(e.id, 1)!.input));
    assert.equal(d.draft.spreadNote, undefined);
  });
  return { checks, got };
}
const FEW = /too few runs/;

test('real engine: a blueprint owned outside the ticked places is planned, stored and planned again at its own level', { timeout: 600_000 }, async (t) => {
  const bp = { typeId: CARACAL_BP, me: 10, te: 20, runs: null };
  const here = await everywhere(t, { ...CARACAL_10, blueprints: [bp] }, { me: 10, te: 20, assumed: false });
  assert.ok(!here.checks.some((x) => /outside the places/.test(x)), 'a blueprint at a ticked place says nothing');
  const away = await everywhere(t, { ...CARACAL_10, blueprints: [{ ...bp, away: true }] }, { me: 10, te: 20, assumed: false }, here.got);
  if (here.got === undefined) return;
  assert.ok(away.checks.includes('Caracal Blueprint is outside the places you ticked'), away.checks.join(' | '));
  assert.ok(!away.checks.some((x) => FEW.test(x)), 'an original has no limit of runs');
  // The blueprint at the ticked place is the one the plan runs on, whatever a better one elsewhere has.
  await everywhere(t, { ...CARACAL_10, blueprints: [{ ...bp, me: 4, te: 8 }, { ...bp, away: true }] }, { me: 4, te: 8, assumed: false });
  // A level the player typed (the levels of his blueprint could not be read then) wins.
  await everywhere(t, { ...CARACAL_10, typed: { [CARACAL_BP]: { me: 3, te: 6 } }, blueprints: [{ ...bp, away: true }] }, { me: 3, te: 6, assumed: true });
});

test('real engine: copies outside the ticked places are planned at their lowest levels, and Review says when their runs are too few', { timeout: 600_000 }, async (t) => {
  const copy = (me: number, te: number, runs: number) => ({ typeId: CARACAL_BP, me, te, runs, away: true as const });
  const few = await everywhere(t, { ...CARACAL_10, blueprints: [copy(10, 4, 5), copy(2, 20, 4)] }, { me: 2, te: 4, assumed: false });
  if (few.got === undefined) return;
  assert.ok(few.checks.includes('Your copies of Caracal Blueprint have too few runs; the rest are planned at the same ME / TE'), few.checks.join(' | '));
  const enough = await everywhere(t, { ...CARACAL_10, blueprints: [copy(10, 4, 5), copy(2, 20, 5)] }, { me: 2, te: 4, assumed: false }, few.got);
  assert.ok(!enough.checks.some((x) => FEW.test(x)), enough.checks.join(' | '));
  // At a ticked place the engine runs the rest at ME 0 / TE 0, and says it with its own words.
  await walk(t, { ...CARACAL_10, blueprints: [{ typeId: CARACAL_BP, me: 10, te: 20, runs: 3 }] }, async ({ root }) => {
    const said = byT(root, 'review-check').map((x) => x.textContent).filter((x) => FEW.test(x));
    assert.equal(said.length, 1, said.join(' | '));
    assert.match(said[0]!, /assumed blueprint/);
  });
});
