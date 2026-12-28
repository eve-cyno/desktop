// The case with the real engine: an Avatar, 22 ticked pilots, 38 reaction and 50 manufacturing slots,
// jobs of at most 3 days. One pilot per item gave 608 days; a job per free slot gives about 151.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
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
import { TIME_SKILLS } from '../src/plan/skills.js';
import type { Skills } from '../src/plan/skills.js';
import { wizardCreate } from '../src/project/create.js';

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const flush = async (): Promise<void> => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
async function until(ok: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 60_000;
  while (!ok()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 25)); await flush(); }
}

const NOW = Date.parse('2026-12-22T12:00:00Z');
const DAY = 86_400;
const AVATAR = 11567;
const CAPITAL = 22242;
const NAMED = [3380, 3388, 45746, 3402, 3403, 3409];
/** What the hull and its parts need besides the skills that shorten a job: Capital Ship Construction and the science skills. */
const HULL = [CAPITAL, 11433, ...Array.from({ length: 15 }, (_, i) => 11441 + i), 11529, 25538, 81896];
const IDS = Array.from({ length: 22 }, (_, i) => 90000001 + i);

type Answer = { jobs: Array<{ start: number; end: number; characterId?: number; activity: number; typeId: number }>; warnings?: Array<{ code: string; typeId?: number }> };
type Call = { params: Record<string, unknown>; answer: Answer; ms: number };
const endOf = (a: Answer): number => a.jobs.reduce((m, j) => Math.max(m, j.end), 0);

interface Shown {
  calls: Call[]; root: El; store: Store; created: () => number;
  /** `call` asked again, unrecorded, with only the skills that time a job for each pilot (the named ones and the Catalog's attribute 1982). */
  timesOnly: (call: Call, times?: boolean) => Promise<Answer>;
}
/** The Avatar draft opened on Review for `ids`; `more` edits one pilot's levels (everything at 5, one slot of each kind at first). */
async function review(t: TestContext, ids: number[], more: (levels: Map<number, number>, i: number) => void, body: (s: Shown) => Promise<void>, pinnedLate = 0): Promise<void> {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  (globalThis as { document: unknown }).document = doc;
  const calls: Call[] = [];
  const client = {
    search: (p: { text: string; kind: string; limit: number }) => real.search(p),
    recipe: (p: { typeId: number }) => real.recipe(p),
    catalog: (p?: unknown) => real.catalog(p),
    facilityTerms: (p: unknown) => real.facilityTerms(p),
    assist: (p: Record<string, unknown>) => real.assist(p),
    plan: async (p: Record<string, unknown>) => {
      const from = performance.now();
      const answer = await real.plan(p) as Answer;
      // `pinnedLate`: a plan with job pins ends this many seconds later.
      if (pinnedLate > 0 && Array.isArray(p.assistPins)) for (const j of answer.jobs) j.end += pinnedLate;
      calls.push({ params: p, answer, ms: performance.now() - from });
      return answer;
    },
  };
  try {
    const all = (await real.catalog() as { skills: Array<{ typeId: number }> }).skills.map((s) => s.typeId);
    const esi = (id: number) => {
      const levels = new Map([...all, ...NAMED, ...HULL].map((s) => [s, 5]));
      for (const slot of [3387, 24625, 3406, 24624, 45748, 45749]) levels.delete(slot);
      more(levels, ids.indexOf(id));
      return { skills: [...levels].map(([skill_id, active_skill_level]) => ({ skill_id, active_skill_level })) };
    };
    const store = await Store.open(new FakeStorage(), { now: () => NOW });
    await store.putDraft({
      v: 1, ord: 3, step: 7, savedAt: new Date(NOW).toISOString(), name: 'Avatar',
      input: { targets: [{ typeId: AVATAR, quantity: 1, goal: 'build' }] },
      picks: { placeIds: [], characterIds: ids, groupProfiles: {} },
      assume: { longestJobS: 3 * DAY, fromSlots: true },
    } as never);
    const make = wizardCreate({ store, client: client as never, clock: { now: () => NOW } });
    const fake = new FakeAssets();
    let created = 0;
    const root = doc.createElement('div'); root.setAttribute('id', 'in-root');
    const deps: WizardDeps = {
      store, client, assets: createAssetsSource({ call: (p) => fake.call(p) }), clock: { now: () => NOW }, debounceMs: 0, prices: {},
      characters: ids.map((id, i) => ({ id, name: `Pilot ${i + 1}` })),
      esi: { skills: async (id: number) => esi(id) },
      create: async (req) => { const r = await make(req); created++; return r; },
    };
    const view = mountWizard(root as unknown as HTMLElement, deps);
    try {
      await view.ready;
      one(root, 'draft-continue').fire('click', {}); await flush();
      await until(() => byT(root, 'review-summary').length === 1, 'Review');
      const timing = new Set(TIME_SKILLS.map(String));
      const timesOnly = async (call: Call, times = true): Promise<Answer> => {
        const p = structuredClone(call.params) as { snapshots: { skills: Record<string, Skills> } };
        for (const sk of Object.values(p.snapshots.skills)) sk.levels = Object.fromEntries(Object.entries(sk.levels ?? {}).filter(([id]) => times && timing.has(id)));
        return await real.plan(p) as Answer;
      };
      await body({ calls, root, store, created: () => created, timesOnly });
    } finally { view.dispose(); }
  } finally { real.dispose(); }
}
/** The first four pilots have 5 reaction and 8 manufacturing slots, the others one of each. */
const slotsOf = (levels: Map<number, number>, i: number): void => { if (i < 4) { levels.set(3387, 5); levels.set(24625, 2); levels.set(45748, 4); } };
/** The answer Review shows: the last plan without the decisions Create writes. */
const shownCall = (calls: readonly Call[]): Call => calls.filter((c) => (c.params.input as { decisions?: unknown } | undefined)?.decisions === undefined).at(-1)!;
const shownBy = (calls: readonly Call[]): Answer => shownCall(calls).answer;
/** The calls that only ask who can run what: one character on every item. */
const checksOf = (calls: readonly Call[]): Call[] => calls.filter((c) => {
  const units = Object.values((c.params.assignmentUnit ?? {}) as Record<string, { characterId: number }>);
  return c.params.assistPins === undefined && units.length > 1 && new Set(units.map((u) => u.characterId)).size === 1;
});

test('real engine: 22 pilots build an Avatar on all their slots, and the created project ends when Review said', async (t) => {
  await review(t, IDS, slotsOf, async ({ calls, root, store, created }) => {
    const shown = shownBy(calls);
    t.diagnostic(`Done in ${(endOf(shown) / DAY).toFixed(2)} d, ${shown.jobs.length} jobs, ${new Set(shown.jobs.map((j) => j.characterId)).size} pilots`);
    assert.ok(endOf(shown) <= 160 * DAY, `${(endOf(shown) / DAY).toFixed(1)} d`);
    const before = calls.length;
    one(root, 'create').fire('click', {}); await flush();
    await until(() => created() === 1, 'the project');
    assert.equal(endOf(calls.slice(before).at(-1)!.answer), endOf(shown), 'the created project ends when Review said');
    const saved = (calls.slice(before).at(-1)!.params as { assistPins?: unknown[] }).assistPins ?? [];
    assert.equal(saved.length, shown.jobs.length, 'the project keeps a pin for every job');
    const rev = store.getRev(store.getProjectIndex()[0]!.id, 1)!;
    assert.deepEqual(rev.assume?.spread, { pilots: IDS, own: [] }, 'and the pool, with no pin of the user');
    assert.equal(store.getDraft(), null);
  });
});

test('real engine: the hull goes to the pilot with Capital Ship Construction when only that skill differs', async (t) => {
  for (const untrained of [0, 1]) {
    await review(t, IDS.slice(0, 2), (levels, i) => { slotsOf(levels, i); if (i === untrained) levels.delete(CAPITAL); }, async ({ calls }) => {
      const shown = shownBy(calls);
      assert.deepEqual(shown.jobs.filter((j) => j.typeId === AVATAR).map((j) => j.characterId), [IDS[1 - untrained]], `pilot ${untrained + 1} is untrained`);
      assert.equal(new Set(shown.jobs.map((j) => j.characterId)).size, 2, 'the other pilot still runs the rest');
    });
  }
});

test('real engine: 18 pilots with Industry 3 do not end the Avatar later than the four trained ones alone', async (t) => {
  let four = 0;
  await review(t, IDS.slice(0, 4), slotsOf, async ({ calls }) => { four = endOf(shownBy(calls)); });
  if (four === 0) return;
  await review(t, IDS, (levels, i) => { slotsOf(levels, i); if (i >= 4) levels.set(3380, 3); }, async ({ calls }) => {
    const all = endOf(shownBy(calls));
    t.diagnostic(`four pilots ${(four / DAY).toFixed(1)} d, with 18 Industry 3 pilots ${(all / DAY).toFixed(1)} d`);
    assert.ok(all <= four);
    // 163 d when the placement does not order the jobs by the plan's own times, as the engine does.
    assert.ok(all <= 155 * DAY, `${(all / DAY).toFixed(1)} d`);
  });
});

test('real engine: 22 different skill sets cost one check each', async (t) => {
  await review(t, IDS, (levels, i) => { slotsOf(levels, i); levels.set(3300 + i, 1 + (i % 5)); levels.set(3340, i % 6); }, async ({ calls }) => {
    const checks = checksOf(calls);
    t.diagnostic(`${checks.length} checks in ${checks.reduce((m, c) => m + c.ms, 0).toFixed(0)} ms of ${calls.reduce((m, c) => m + c.ms, 0).toFixed(0)} ms in ${calls.length} plans`);
    assert.ok(checks.length >= 22 && checks.length <= 44, `${checks.length} checks`);
  });
});

test('real engine: with one skilled and one unskilled pilot no item goes to the one who cannot run it, and the jobs keep their pins', async (t) => {
  /** Ten manufacturing and ten reaction slots each; the second pilot has the skills that shorten a job at `level` and none of the others an item needs. */
  const levelsOf = (level: number) => (levels: Map<number, number>, i: number): void => {
    if (i === 1) { levels.clear(); for (const s of NAMED) levels.set(s, level); }
    levels.set(3387, 5); levels.set(24625, 4); levels.set(45748, 5); levels.set(45749, 4);
  };
  // At level 5 the load assignment alone ends first (about 248 d), so only the untrained pilot shows the pins.
  for (const level of [1, 5]) {
    await review(t, IDS.slice(0, 2), levelsOf(level), async ({ calls, root, created }) => {
      const note = root.textContent;
      const lacks = new Map(checksOf(calls).map((c) => [
        Object.values(c.params.assignmentUnit as Record<string, { characterId: number }>)[0]!.characterId,
        new Set((c.answer.warnings ?? []).filter((w) => w.code === 'assignment_skills_missing').map((w) => w.typeId)),
      ] as const));
      // What Create saves is the plan Review shows; the last Review call can be a try that was dropped.
      const before = calls.length;
      one(root, 'create').fire('click', {}); await flush();
      await until(() => created() === 1, 'the project');
      const made = calls.slice(before).at(-1)!;
      const pins = (made.params as { assistPins?: unknown[] }).assistPins ?? [];
      const wrong = made.answer.jobs.filter((j) => lacks.get(j.characterId!)!.has(j.typeId));
      t.diagnostic(`second pilot at ${level}: ${(endOf(made.answer) / DAY).toFixed(1)} d, ${pins.length} pins, ${made.answer.jobs.length} jobs, ${wrong.length} on a pilot who cannot run them`);
      assert.ok(lacks.get(IDS[1]!)!.has(AVATAR), 'the second pilot cannot build the hull');
      assert.equal(lacks.get(IDS[0]!)!.size, 0, 'the first can run everything');
      assert.equal(wrong.length, 0, 'jobs on a pilot who cannot run them');
      if (level === 1) assert.equal(pins.length, made.answer.jobs.length, 'the jobs keep their pins');
      assert.equal(note.includes('runs on one pilot'), pins.length === 0, 'the note shows only when it is true');
    });
  }
});

test('real engine: Review warns of a missing skill only when a pilot lacks one, and the plan counts what those skills save', async (t) => {
  const TEXT = 'A character is below a skill level that a job needs';
  for (const trained of [true, false]) {
    await review(t, IDS.slice(0, 2), (levels, i) => { slotsOf(levels, i); if (!trained) levels.delete(CAPITAL); }, async ({ calls, root, timesOnly }) => {
      const call = shownCall(calls);
      const lacks = (a: Answer): number[] => (a.warnings ?? []).filter((w) => w.code === 'assignment_skills_missing').map((w) => w.typeId!);
      const less = await timesOnly(call), none = await timesOnly(call, false);
      t.diagnostic(`${trained ? 'trained' : 'no Capital Ship Construction'}: ${lacks(call.answer).length} items warned, ${(endOf(call.answer) / DAY).toFixed(2)} d; with the time skills only ${lacks(less).length} items, ${(endOf(less) / DAY).toFixed(2)} d, with none ${(endOf(none) / DAY).toFixed(2)} d`);
      assert.deepEqual(lacks(call.answer).filter((id) => trained || id === AVATAR), trained ? [] : [AVATAR]);
      assert.equal(root.textContent.includes(TEXT), !trained, 'what Review says');
      // The other skills only decide who can run a job. The time skills shorten the capital parts (5 or 10 % at level 5).
      assert.equal(endOf(call.answer), endOf(less), 'the time skills alone give the same times');
      assert.ok(endOf(call.answer) < endOf(none), 'the plan ends sooner than without them');
    });
  }
});

test('Review says so when a pilot per job would end the plan later', async (t) => {
  const NOTE = 'Giving each job its own pilot would end this plan later, so each item runs on one pilot';
  for (const late of [0, 400 * DAY]) {
    await review(t, IDS.slice(0, 2), slotsOf, async ({ root }) => { assert.equal(root.textContent.includes(NOTE), late > 0); }, late);
  }
});
