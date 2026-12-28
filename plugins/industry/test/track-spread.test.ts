// Tests against the real engine: the Track places the plan's own job pins again. One reaction item of 92 jobs, three pilots with
// 1, 11 and 11 slots. The stored revision holds every job pinned to the one-slot pilot, so a re-plan that kept those pins would take over 100 days.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './fakes/storage.js';
import { engineHelper } from './fakes/oracle.js';
import { Store } from '../src/store/store.js';
import type { Assume, ProjectEntry, Revision } from '../src/store/schema.js';
import { inputsHash } from '../src/plan/canonical.js';
import type { TrackLive } from '../src/track/input.js';
import { acceptOne } from '../src/track/accept.js';
import { planLive, planReplan, previewReplan, replan, replanBase, trackAssign } from '../src/track/replan.js';
import type { ReplanClient } from '../src/track/replan.js';
import { rebaseline, REBASELINE_NOTICE } from '../src/track/rebaseline.js';
import type { RebaselineClient } from '../src/track/rebaseline.js';
import { proposals } from '../src/track/propose.js';
import type { Proposals, ProposalsClient } from '../src/track/propose.js';
import { shownMakespan } from '../src/track/result.js';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeAssets } from './fakes/assets.js';
import { createAssetsSource } from '../src/assets/client.js';
import { fakeTimer } from './fakes/runner.js';
import { createRunner } from '../src/track/runner.js';
import { livePlan } from '../src/track/live.js';
import { timelineView } from '../src/ui/timeline.js';

(globalThis as unknown as { document: unknown }).document = doc;

const ID = '01900000-0000-7000-8000-0000000000f3';
const T0 = Date.parse('2026-12-04T12:00:00Z');
const HOUR = 3_600_000;
const DAY = 86_400;
const SKILLS = { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5 };
const ITEM = '57455:11';
const OWN = `${ITEM}:7`;
type Pin = { target: string; characterId: number; startAfter?: number };
type Job = { id: string; typeId: number; characterId?: number; start: number; end: number };
const jobsOf = (plan: unknown): Job[] => (plan as { jobs: Job[] }).jobs.filter((j) => j.typeId === 57455);
const days = (plan: unknown): number => Math.max(...jobsOf(plan).map((j) => j.end)) / DAY;
const pilotsOf = (plan: unknown): number[] => [...new Set(jobsOf(plan).map((j) => j.characterId ?? 0))].sort();
const pinsOf = (rev: Pick<Revision, 'input'>): Pin[] => (rev.input as { assistPins?: Pin[] }).assistPins ?? [];

const live = (now: number, read: readonly number[] = [1, 2, 3], reactions: readonly number[] = [1, 11, 11]): { ok: true; value: TrackLive } => ({ ok: true, value: {
  now, skills: SKILLS, stock: [], stockAsOf: now, jobs: [], jobsAsOf: now, blueprints: [],
  slots: new Map([1, 2, 3].map((id, i) => [id, { manufacturing: 1, science: 1, reactions: reactions[i]! }] as const)),
  charSkills: new Map(read.map((id) => [id, SKILLS] as const)),
} });

/** Revision 1 (no basis yet): every job of the item pinned to pilot 1. */
async function stored(spread: Assume['spread'] | undefined, lead = 1): Promise<{ store: Store; entry: ProjectEntry }> {
  const input = {
    targets: [{ typeId: 57455, quantity: 547_000, goal: 'build' }],
    assignmentUnit: { [ITEM]: { characterId: lead, member: `Pilot ${lead}` } },
    assistPins: Array.from({ length: 92 }, (_, i) => ({ target: `${ITEM}:${i + 1}`, characterId: 1 })),
  };
  const rev: Revision = {
    id: ID, rev: 1, baseRev: null, createdAt: T0, basis: null, sdeBuild: '3682781_20261110', engineVersion: '2.6.0', inputsHash: await inputsHash(input, null), input,
    assume: { longestJobS: 3 * DAY, fromSlots: true, ...(spread === undefined ? {} : { spread }) },
  } as Revision;
  const store = await Store.open(new FakeStorage(), { now: () => T0 });
  const entry: ProjectEntry = {
    id: ID, name: 'Home', status: 'active', priority: 0, headRev: 1, createdAt: new Date(T0).toISOString(),
    summary: { derived: true, asOf: new Date(T0).toISOString(), stages: [], jobsTotal: 0 },
  };
  await store.createProject(entry, rev);
  return { store, entry };
}
const headOf = (store: Store): Revision => { const e = store.getProjectIndex()[0]!; return store.getRev(ID, e.headRev)!; };

function engineTest(name: string, body: (client: ReplanClient & RebaselineClient & ProposalsClient, plans: unknown[], t: TestContext) => Promise<void>): void {
  test(name, { timeout: 300_000 }, async (t) => {
    const h = await engineHelper();
    if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
    const { client: real } = await h.realClient();
    const plans: unknown[] = [];
    const client = {
      plan: async (p: Record<string, unknown>) => { const a = await real.plan(p); plans.push(a); return a; },
      track: (p: unknown) => real.track(p), assist: (p: Record<string, unknown>) => real.assist(p), recipe: (p: { typeId: number }) => real.recipe(p),
      search: (p: { text: string; kind: string; limit: number }) => real.search(p),
    } as unknown as ReplanClient & RebaselineClient & ProposalsClient;
    try { await body(client, plans, t); } finally { real.dispose(); }
  });
}

engineTest('real engine: a one-item project keeps all three pilots through the re-baseline and a re-plan', async (client, _plans, t) => {
  const { store, entry } = await stored({ pilots: [1, 2, 3], own: [] });
  const based = await rebaseline(store, client, entry, live(T0 + HOUR), {});
  assert.ok(based.ok, JSON.stringify(based));
  const two = headOf(store);
  assert.equal(two.rev, 2);
  assert.equal(pinsOf(two).filter((p) => p.target.startsWith(ITEM)).length, 92, 'every job is pinned again');
  assert.equal(new Set(pinsOf(two).filter((p) => p.target.startsWith(ITEM)).map((p) => p.characterId)).size, 3, 're-baseline: three pilots');
  assert.deepEqual(two.assume?.spread, { pilots: [1, 2, 3], own: [] });
  assert.equal(two.inputsHash, await inputsHash(two.input, two.basis), 'the hash covers the new pins');

  const b = await replanBase(store, client, entry, live(T0 + 2 * HOUR));
  assert.ok(b.ok);
  const shown = await planLive(client, b.base, live(T0 + 2 * HOUR).value);
  assert.deepEqual(pilotsOf(shown), [1, 2, 3], 'the Timeline too');

  const r = await replan(store, client, entry, live(T0 + 2 * HOUR), {});
  assert.ok(r.ok, JSON.stringify(r));
  const three = headOf(store);
  assert.equal(three.rev, 3);
  assert.equal(new Set(pinsOf(three).filter((p) => p.target.startsWith(ITEM)).map((p) => p.characterId)).size, 3, 're-plan: three pilots');
  assert.deepEqual(three.assume?.spread, { pilots: [1, 2, 3], own: [] });
  t.diagnostic(`live plan ${days(shown).toFixed(1)} d`);
  // 1.4 d for the fuel blocks, then 92 jobs of up to 3 d on 23 slots: four rounds.
  assert.ok(days(shown) <= 13.5, `${days(shown).toFixed(1)} d`);
});

engineTest('real engine: a job pin the user accepted in Track survives the next re-plan, the plan\'s own do not', async (client, plans) => {
  const { store, entry } = await stored({ pilots: [1, 2, 3], own: [] });
  assert.ok((await rebaseline(store, client, entry, live(T0), {})).ok);
  const a = await acceptOne(store, client, entry, live(T0 + HOUR), {}, { target: OWN, characterId: 1, startAfter: 20 * DAY });
  assert.ok(a.ok, JSON.stringify(a));
  assert.deepEqual(headOf(store).assume?.spread, { pilots: [1, 2, 3], own: [OWN] });
  const r = await planReplan(store, client, entry, live(T0 + 2 * HOUR), {}, { assume: { longestJobS: 3 * DAY, fromSlots: true, slotLimits: { 2: { reactions: 0 } } } as Assume });
  assert.ok(r.ok, JSON.stringify(r));
  const rev = r.draft.rev;
  assert.deepEqual(pinsOf(rev).filter((p) => p.target === OWN), [{ target: OWN, characterId: 1, startAfter: 20 * DAY - 3600 }], 'the user\'s pin, rebased');
  assert.equal(pinsOf(rev).some((p) => p.target.startsWith(ITEM) && p.characterId === 2), false, 'pilot 2 no longer runs reactions, so no job is pinned to it');
  assert.equal(pinsOf(rev).some((p) => p.target.startsWith(ITEM) && p.characterId === 3), true);
  assert.deepEqual(rev.assume?.spread, { pilots: [1, 2, 3], own: [OWN] }, 'a changed assumption keeps the pool and the accepted jobs');
  assert.ok(plans.length > 0);
});

engineTest('real engine: with one readable pilot the stored pins and the pool stay, for the next re-plan', async (client) => {
  const { store, entry } = await stored({ pilots: [1, 2, 3], own: [] });
  assert.ok((await rebaseline(store, client, entry, live(T0), {})).ok);
  const before = pinsOf(headOf(store)).map((p) => [p.target, p.characterId]);
  const r = await planReplan(store, client, entry, live(T0 + HOUR, [2]));
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(pinsOf(r.draft.rev).map((p) => [p.target, p.characterId]), before);
  assert.deepEqual(r.draft.rev.assume?.spread, { pilots: [1, 2, 3], own: [] });
});

engineTest('real engine: a project without assume.spread keeps its job pins as they are', async (client) => {
  const { store, entry } = await stored(undefined);
  assert.ok((await rebaseline(store, client, entry, live(T0), {})).ok);
  const r = await planReplan(store, client, entry, live(T0 + HOUR));
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([...new Set(pinsOf(r.draft.rev).map((p) => p.characterId))], [1]);
  assert.equal(pinsOf(r.draft.rev).length, 92);
  assert.equal(r.draft.rev.assume?.spread, undefined);
});

engineTest('real engine: the Longest job preview and the Timeline count without the plan\'s own pins', async (client, plans) => {
  const { store, entry } = await stored({ pilots: [1, 2, 3], own: [OWN] });
  assert.ok((await rebaseline(store, client, entry, live(T0), {})).ok);
  plans.length = 0;
  const calls: Array<Record<string, unknown>> = [];
  const spy = { ...client, plan: (p: Record<string, unknown>) => { calls.push(structuredClone(p)); return client.plan(p); } } as ReplanClient;
  assert.ok((await previewReplan(store, spy, entry, live(T0 + HOUR))).ok);
  // The first call on the frozen base is pass 1; the job limit's size probe before it (job-guard.ts) has no base.
  const pass1Of = (): Record<string, unknown> => calls.find((p) => p.frozen !== undefined)!;
  assert.deepEqual((pass1Of().assistPins as Pin[]).map((p) => p.target), [OWN]);
  const b = await replanBase(store, client, entry, live(T0 + HOUR));
  assert.ok(b.ok);
  calls.length = 0;
  await planLive(spy, b.base, live(T0 + HOUR).value);
  assert.deepEqual((pass1Of().assistPins as Pin[]).map((p) => p.target), [OWN], 'the Timeline the same');
});

test('the load assignment takes the stored pool, not only the lead pilots the units name', async () => {
  const assigned = async (spread: Assume['spread'] | undefined): Promise<boolean> => trackAssign(headOf((await stored(spread)).store), live(T0).value) !== undefined;
  assert.equal(await assigned({ pilots: [1, 2, 3], own: [] }), true);
  assert.equal(await assigned(undefined), false, 'one lead pilot and no stored pool: nothing to spread');
});

engineTest('real engine: with other slots than the stored plan had, Assist finishes with the live plan before and after an accepted pin', async (client, _plans, t) => {
  const { store, entry } = await stored({ pilots: [1, 2, 3], own: [] });
  await store.setSettings({ ...store.getSettings(), assist: true });
  assert.ok((await rebaseline(store, client, entry, live(T0), {})).ok);
  const characters = [1, 2, 3].map((id) => ({ characterId: id, member: `Pilot ${id}` }));
  const finishes = async (at: number, reactions: readonly number[]): Promise<{ assist: number; plan: number; track: number }> => {
    const read = live(at, [1, 2, 3], reactions);
    const now = read.value;
    const b = await replanBase(store, client, entry, read);
    assert.ok(b.ok);
    const plan = await planLive(client, b.base, now) as { makespan: number };
    const p = await proposals(store, client, entry, now, {}, { characters });
    assert.ok(p !== null && !('error' in p), JSON.stringify(p));
    return { assist: (p as Proposals).finish, plan: plan.makespan, track: shownMakespan(b.base.track)!.seconds };
  };
  const day = (f: Record<string, number>): string => Object.entries(f).map(([k, v]) => `${k} ${(v / DAY).toFixed(2)} d`).join(', ');
  const before = await finishes(T0 + HOUR, [11, 11, 1]);
  t.diagnostic(`before: ${day(before)}`);
  // A pin the user accepted: one job waits 20 days, so the plan ends later.
  assert.ok((await acceptOne(store, client, entry, live(T0 + HOUR, [1, 2, 3], [11, 11, 1]), {}, { target: OWN, characterId: 1, startAfter: 20 * DAY })).ok);
  const after = await finishes(T0 + 2 * HOUR, [1, 11, 11]);
  t.diagnostic(`after: ${day(after)}`);
  assert.ok(after.plan > 20 * DAY, 'the accepted pin holds its job back');
  assert.equal(before.assist, before.plan, 'before Accept');
  assert.equal(after.assist, after.plan, 'after Accept');
});

/** `client` with an engine that also asks Capital Ship Construction for the item, as it does for a capital hull. */
const asksCapital = (client: ReplanClient & RebaselineClient): ReplanClient & RebaselineClient => ({
  ...client,
  plan: async (p: Record<string, unknown>) => {
    const a = await client.plan(p) as { warnings?: unknown[] };
    const as = (p.assignmentUnit as Record<string, { characterId: number }> | undefined)?.[ITEM]?.characterId;
    const sent = (p.snapshots as { skills?: Record<string, { levels?: Record<string, number> }> } | undefined)?.skills?.[String(as)];
    if (sent === undefined || (sent.levels?.['22242'] ?? 0) >= 1) return a;
    return { ...a, warnings: [...(a.warnings ?? []), { code: 'assignment_skills_missing', typeId: 57455, node: ITEM }] };
  },
});

engineTest('real engine: Track reads every skill of a pilot, so one without a required skill gets no job of the item', async (client) => {
  const { store, entry } = await stored({ pilots: [1, 2, 3], own: [] });
  const base = [[3380, 5], [3388, 5], [45746, 5], [3402, 5], [3403, 5], [3409, 5]] as const;
  const at = (now: number) => {
    const l = live(now);
    return { ok: true as const, value: { ...l.value, levels: new Map([1, 2, 3].map((id) => [id, new Map<number, number>(id === 2 ? base : [...base, [22242, 1]])] as const)) } };
  };
  const strict = asksCapital(client);
  assert.ok((await rebaseline(store, strict, entry, at(T0), {})).ok);
  assert.deepEqual([...new Set(pinsOf(headOf(store)).filter((p) => p.target.startsWith(ITEM)).map((p) => p.characterId))].sort(), [1, 3], 're-baseline');
  const r = await planReplan(store, strict, entry, at(T0 + HOUR));
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([...new Set(pinsOf(r.draft.rev).filter((p) => p.target.startsWith(ITEM)).map((p) => p.characterId))].sort(), [1, 3], 're-plan');
});

/** `client` whose plans with job pins end a year later, so the spread falls back. */
const slowPins = (client: ReplanClient & RebaselineClient): ReplanClient & RebaselineClient => ({
  ...client,
  plan: async (p: Record<string, unknown>) => {
    const a = await client.plan(p) as { jobs: Job[] };
    const pinned = ((p.assistPins ?? []) as Pin[]).some((x) => x.target.split(':').length === 3);
    return pinned ? { ...a, jobs: a.jobs.map((j) => ({ ...j, end: j.end + 365 * DAY })) } : a;
  },
});

engineTest('real engine: a re-plan and a re-baseline that keep one pilot per item say so', async (client) => {
  const LATER = 'Giving each job its own pilot would end this plan later, so each item runs on one pilot';
  const { store, entry } = await stored({ pilots: [1, 2, 3], own: [] });
  const based = await rebaseline(store, slowPins(client), entry, live(T0), {});
  assert.ok(based.ok);
  assert.equal(based.notice, `${REBASELINE_NOTICE} ${LATER}. Oxygen Fuel Block Blueprint assumed: ME 10 / TE 20.`, 'the stored project named no level');
  const slow = await planReplan(store, slowPins(client), entry, live(T0 + HOUR));
  assert.ok(slow.ok);
  assert.equal(slow.draft.spreadNote, LATER);
  const spread = await planReplan(store, client, entry, live(T0 + HOUR));
  assert.ok(spread.ok);
  assert.equal(spread.draft.spreadNote, undefined, 'a plan that gave each job a pilot has nothing to say');
});

engineTest('real engine: when Track keeps one pilot per item, it is one who can run the item', async (client) => {
  const { store, entry } = await stored({ pilots: [1, 2, 3], own: [] });
  const named = [[3380, 5], [3388, 5], [45746, 5], [3402, 5], [3403, 5], [3409, 5]] as const;
  // Pilot 1 is the one the load assignment takes on a tie.
  const at = (now: number) => {
    const l = live(now);
    return { ok: true as const, value: { ...l.value, levels: new Map([1, 2, 3].map((id) => [id, new Map<number, number>(id === 1 ? named : [...named, [22242, 1]])] as const)) } };
  };
  const slow = slowPins(asksCapital(client));
  const leadOf = (rev: Pick<Revision, 'input'>): number => (rev.input as { assignmentUnit: Record<string, { characterId: number }> }).assignmentUnit[ITEM]!.characterId;
  assert.ok((await rebaseline(store, slow, entry, at(T0), {})).ok);
  assert.equal(leadOf(headOf(store)), 2, 're-baseline');
  const r = await planReplan(store, slow, entry, at(T0 + HOUR));
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(leadOf(r.draft.rev), 2, 're-plan');
});

engineTest('real engine: after a slot change and after an accepted delay the card, the Timeline, the critical path and Assist name one finish date', async (client, plans, t) => {
  const { store } = await stored({ pilots: [1, 2, 3], own: [] });
  await store.setSettings({ ...store.getSettings(), assist: true });
  const fake = new FakeAssets();
  fake.asOf = T0;
  const clock = { t: T0, now: () => clock.t };
  let reactions: readonly number[] = [1, 11, 11];
  const runner = createRunner({
    store, client, assets: createAssetsSource({ call: fake.call }), clock, timer: fakeTimer(),
    live: () => { const { skills, slots, charSkills } = live(clock.t, [1, 2, 3], reactions).value; return Promise.resolve({ skills, slots: slots!, charSkills: charSkills! }); },
  });
  const characters = [1, 2, 3].map((id) => ({ characterId: id, member: `Pilot ${id}` }));
  const entry = (): ProjectEntry => store.getProjectIndex()[0]!;
  const day = (ms: number): string => new Date(ms).toISOString().slice(5, 10);
  const text = (els: El[], hook: string): string => {
    for (const e of els) { const hit = e.querySelector(`[data-t="${hook}"]`); if (hit !== null) return hit.textContent; }
    return assert.fail(`no ${hook}`);
  };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const agree = async (when: string): Promise<{ finish: number; track: number }> => {
    const { live: value, ctx } = runner.context(ID)!;
    const run = runner.latest(ID)!;
    assert.ok(run.ok, run.ok ? '' : run.error);
    const lp = await livePlan(store, client, entry(), value, ctx);
    assert.ok(!('error' in lp), JSON.stringify(lp));
    const finish = lp.at + (lp.plan.makespan as number) * 1000;
    const p = await proposals(store, client, entry(), value, ctx, { characters });
    assert.ok(p !== null && !('error' in p), JSON.stringify(p));
    const els = timelineView({ result: run.result as Record<string, unknown>, live: lp, nowMs: clock.t, asOf: run.asOf }) as unknown as El[];
    const track = run.asOf + shownMakespan(run.result)!.seconds * 1000;
    const end = new Date(finish);
    const left = Math.floor((finish - clock.t) / 86_400_000);
    t.diagnostic(`${when}: live plan ${day(finish)}, card ${day(Date.parse(entry().summary.finishAt!))}, ${text(els, 'finish-estimate')}, ${text(els, 'critical-path')}, Assist ${day(p.at + p.finish * 1000)}, Track's schedule ${day(track)}`);
    assert.equal(day(Date.parse(entry().summary.finishAt!)), day(finish), `${when}: the card`);
    assert.equal(text(els, 'finish-estimate'), `Finish estimate ${MONTHS[end.getUTCMonth()]} ${end.getUTCDate()}`, `${when}: the Timeline`);
    assert.match(text(els, 'critical-path'), new RegExp(`^Critical path ${left} d `), `${when}: the critical path`);
    assert.equal(day(p.at + p.finish * 1000), day(finish), `${when}: Assist`);
    return { finish, track };
  };
  await runner.runOnce();
  await agree('first run');

  // (a) The free slots move from pilots 2 and 3 to pilots 1 and 2.
  reactions = [11, 11, 1];
  clock.t += HOUR;
  fake.asOf = clock.t;
  await runner.runOnce();
  const slots = await agree('slot change');
  assert.notEqual(day(slots.track), day(slots.finish), 'Track counts the stored pins, so its own schedule ends on another day');

  // (b) The user accepts a delay: one job waits 20 days.
  const c = runner.context(ID)!;
  const r = await acceptOne(store, client, entry(), { ok: true, value: c.live }, c.ctx, { target: OWN, characterId: 1, startAfter: 20 * DAY });
  assert.ok(r.ok, JSON.stringify(r));
  const saved = Date.parse(entry().summary.finishAt!);
  clock.t += HOUR;
  fake.asOf = clock.t;
  const before = plans.length;
  await runner.runOnce();
  t.diagnostic(`the run after Accept made ${plans.length - before} Plan calls`);
  const delay = await agree('accepted delay');
  assert.ok(delay.finish > slots.finish, 'the delay moves the finish');
  assert.equal(day(saved), day(delay.finish), 'the card Accept saved');
});
