// The ME and TE of a part that is bought or in stock at Create and built later, against the real engine: the re-plan must give the plan the
// wizard makes when the part is built from the start. A project of Industry 0.7.9 holds no level for such a part; it gets one at the re-plan.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FakeStorage } from './fakes/storage.js';
import { engineHelper } from './fakes/oracle.js';
import { Store } from '../src/store/store.js';
import type { Revision } from '../src/store/schema.js';
import { createFromDraft } from '../src/project/create.js';
import type { CreateDeps } from '../src/project/create.js';
import type { BlueprintRow, StockRowResult } from '../src/assets/types.js';
import { withLevels, assumedNote, BlueprintsUnread, todaysLevels } from '../src/plan/flip-levels.js';
import { planLive, planReplan, previewReplan, replanBase, saveReplan } from '../src/track/replan.js';
import type { ReplanClient } from '../src/track/replan.js';
import { acceptFlip } from '../src/track/accept.js';
import type { TrackLive } from '../src/track/input.js';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const CERBERUS = 11993, CARACAL = 621, PLACE = 60003760, OTHER = 60008494;
const SKILLS = { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5 };
const INVENTION = { enabled: true, science1: 4, science2: 4, encryption: 4, decryptorTypeId: 0 };
type Rec = Record<string, unknown>;
type Levels = Record<string, { me: number; te: number; runs: number; assumed: boolean }>;
interface Node { key: string; typeId: number; kind: string; demand: number; runs: number; me?: number; te?: number }
interface Job { id: string; typeId: number; activity: number; blueprintTypeId?: number; runs: number; seconds?: number; start?: number; end?: number }
interface Answer { nodes: Node[]; jobs: Job[]; buyList: Array<{ typeId: number; quantity: number }>; makespan: number; totals: { incomplete: boolean; cost: { total: number | bigint } } }

const live = (stock: readonly StockRowResult[] = [], now = NOW): { ok: true; value: TrackLive } => ({ ok: true, value: {
  now, skills: SKILLS, stock, stockAsOf: now, jobs: [], jobsAsOf: now, blueprints: [],
} });
/** The same read with these blueprints. */
const holding = (l: ReturnType<typeof live>, blueprints: readonly BlueprintRow[]): ReturnType<typeof live> => ({ ok: true, value: { ...l.value, blueprints } });
const has = (typeId: number, quantity: number): StockRowResult => ({ typeId, placeId: PLACE, holder: 'char', ownerKey: '1', flagClass: 'hangar', quantity }) as StockRowResult;
/** What a player reads off a plan: its materials, jobs, time and total. */
const shown = (a: Answer): Rec => ({
  materials: a.buyList.map((b) => [b.typeId, Number(b.quantity)]).sort((x, y) => x[0]! - y[0]!),
  jobs: a.jobs.map((j) => [j.id, j.runs, j.start, j.end, j.blueprintTypeId]), makespan: a.makespan, total: String(a.totals.cost.total),
});

/** The real engine with a price for every type, and the last plan it answered. */
async function rig(t: TestContext) {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return null; }
  const { client: real } = await h.realClient();
  let last: Answer | null = null, plans = 0;
  const prices: Record<number, unknown> = {};
  const client: ReplanClient = {
    recipe: (p) => real.recipe(p), search: (p) => real.search(p), track: (p) => real.track(p as never),
    plan: async (p) => {
      const ask = () => real.plan({ ...p, snapshots: { ...(p.snapshots as Rec | undefined), prices: { ...prices } } } as never);
      let r = await ask() as Answer, fresh = false;
      for (const n of r.nodes) if (prices[n.typeId] === undefined) { prices[n.typeId] = { unit: BigInt(1000 + (n.typeId * 7919) % 900_000), source: 'top' }; fresh = true; }
      if (fresh) r = await ask() as Answer;
      plans++; last = r;
      return r;
    },
  };
  const base = { targets: [{ typeId: CERBERUS, quantity: 10, goal: 'build' }], pi: 'bought', split: { maxProductionLimit: true, thirtyDays: true }, invention: INVENTION, stockPlaces: [PLACE] };
  const dry = await client.plan(base) as Answer;
  const made = new Map(dry.nodes.filter((n) => n.kind === 'manufacturing').map((n) => [n.typeId, n] as const));
  const invented = new Set(dry.nodes.filter((n) => n.kind === 'invention').map((n) => n.typeId));
  const bpOf = (typeId: number): number => dry.jobs.find((j) => j.typeId === typeId && j.activity === 1)!.blueprintTypeId!;
  /** The levels as the wizard sends them: every blueprint of the chain, the invented one too. */
  const wizard = (over: Record<number, { me: number; te: number }> = {}): Levels =>
    Object.fromEntries([...made.keys()].map((ty) => [String(bpOf(ty)), { ...(over[ty] ?? { me: 10, te: 20 }), runs: 0, assumed: true }]));
  const create = async (input: Rec, now = live()): Promise<{ store: Store; id: string; answer: Answer }> => {
    const store = await Store.open(new FakeStorage(), { now: () => NOW });
    const c = await createFromDraft({ name: 'P', input: { ...base, ...input } } as never, { store, client, live: now.value, clock: { now: () => NOW } } as unknown as CreateDeps);
    assert.ok(c.ok, JSON.stringify(c));
    return { store, id: c.id, answer: last! };
  };
  return { real, client, base, made, bpOf, invented, wizard, create, last: () => last!, plans: () => plans };
}
const headOf = (store: Store): Revision => { const e = store.getProjectIndex()[0]!; return store.getRev(e.id, e.headRev)!; };
const buy = (keys: readonly string[]): Rec => Object.fromEntries(keys.map((k) => [k, { choice: 'buy', decidedBy: 'user' }]));
const flipped = (rev: Revision, keys: readonly string[]): Rec => {
  const input = structuredClone(rev.input) as Rec;
  input.decisions = { ...(input.decisions as Rec), ...Object.fromEntries(keys.map((k) => [k, { choice: 'build', decidedBy: 'user' }])) };
  return input;
};

test('real engine: a part bought at Create and built later gives the plan of a part built from the start', { timeout: 600_000 }, async (t) => {
  const r = await rig(t);
  if (r === null) return;
  try {
    const parts = [...r.made.values()].filter((n) => n.typeId !== CERBERUS);
    const keys = parts.map((n) => n.key);
    assert.ok(keys.length > 3 && r.made.has(CARACAL), 'the hull and several parts');
    const other = parts.find((n) => n.typeId !== CARACAL)!.typeId;
    for (const [name, levels, stock] of [
      ['the default levels', r.wizard(), []],
      ['levels the player set', r.wizard({ [CARACAL]: { me: 3, te: 6 }, [other]: { me: 5, te: 8 } }), []],
      ['with stock', r.wizard({ [CARACAL]: { me: 3, te: 6 } }), [has(CARACAL, 2), has(34, 1_000), has(other, 7)]],
    ] as Array<[string, Levels, StockRowResult[]]>) {
      const built = Object.fromEntries(keys.map((k) => [k, { choice: 'build', decidedBy: 'user' }]));
      const want = await r.create({ blueprints: levels, decisions: built }, live(stock));
      const p = await r.create({ blueprints: levels, decisions: buy(keys) }, live(stock));
      assert.ok(p.answer.jobs.every((j) => !keys.includes(j.id.split(':').slice(0, 2).join(':'))), `${name}: every part is bought`);
      assert.deepEqual(headOf(p.store).input.blueprints, headOf(want.store).input.blueprints, `${name}: Create keeps the same levels`);
      const d = await planReplan(p.store, r.client, { id: p.id }, live(stock), {}, { input: flipped(headOf(p.store), keys) });
      assert.ok(d.ok, JSON.stringify(d));
      // The plan of the new revision, priced as the wizard's: the re-plan's own answers carry the project's stock base.
      const again = await r.client.plan({ ...(d.draft.rev.input as Rec), skills: SKILLS, snapshots: stock.length === 0 ? {} : { stock: { [PLACE]: Object.fromEntries(stock.map((s) => [s.typeId, s.quantity])) } } }) as Answer;
      assert.deepEqual(shown(again), shown(want.answer), name);
      assert.equal(again.totals.incomplete, false);
      assert.deepEqual(d.draft.rev.basis, headOf(want.store).basis, `${name}: the basis, the stock claims with it`);
      assert.equal(d.draft.summary.jobsTotal, want.store.getProjectIndex()[0]!.summary.jobsTotal, name);
      assert.equal(d.draft.summary.finishAt, want.store.getProjectIndex()[0]!.summary.finishAt, name);
      assert.equal(d.draft.spreadNote, undefined, `${name}: nothing was assumed at the flip`);
    }
  } finally { r.real.dispose(); }
});

/** A part whose blueprint nothing but its own job uses: the Caracal's is also copied for the invention, which stores its level anyway. */
const partOf = (r: { made: ReadonlyMap<number, unknown> }): number => [...r.made.keys()].find((ty) => ty !== CERBERUS && ty !== CARACAL)!;

test('real engine: a part stock covered at Create and gone later is built at the level of the wizard', { timeout: 600_000 }, async (t) => {
  const r = await rig(t);
  if (r === null) return;
  try {
    const PART = partOf(r);
    const levels = r.wizard({ [PART]: { me: 3, te: 6 } });
    const p = await r.create({ blueprints: levels }, live([has(PART, 1_000)]));
    assert.ok(p.answer.jobs.every((j) => j.typeId !== PART), 'stock covers the part');
    const want = await r.create({ blueprints: levels });
    const d = await planReplan(p.store, r.client, { id: p.id }, live());
    assert.ok(d.ok, JSON.stringify(d));
    assert.deepEqual(shown(await r.client.plan({ ...(d.draft.rev.input as Rec), skills: SKILLS }) as Answer), shown(want.answer));
  } finally { r.real.dispose(); }
});

test('real engine: an owned blueprint of a bought part keeps its own levels through Create and the flip', { timeout: 600_000 }, async (t) => {
  const r = await rig(t);
  if (r === null) return;
  try {
    const PART = partOf(r), bp = r.bpOf(PART), key = r.made.get(PART)!.key;
    const row: BlueprintRow = { typeId: bp, kind: 'original', quantity: 1, me: 8, te: 14, runs: null, placeId: PLACE, holder: 'char', ownerKey: '1', itemKey: 'x' } as BlueprintRow;
    const { [String(bp)]: _own, ...levels } = r.wizard();
    const at = live();
    const own = { ok: true as const, value: { ...at.value, blueprints: [row] } };
    const want = await r.create({ blueprints: levels }, own);
    const p = await r.create({ blueprints: levels, decisions: buy([key]) }, own);
    assert.deepEqual((headOf(p.store).input.blueprints as Levels)[bp], { me: 8, te: 14, runs: 0, assumed: false });
    const f = await acceptFlip(p.store, r.client, { id: p.id }, live(), {}, { rev: 1, stepKey: key, choice: 'build' }, true);
    assert.ok(f.ok, JSON.stringify(f));
    assert.equal(f.note, undefined);
    assert.deepEqual(shown(await r.client.plan({ ...(f.rev.input as Rec), skills: SKILLS }) as Answer), shown(want.answer));
  } finally { r.real.dispose(); }
});

/** The Ishtar project Industry 0.7.9 stored, with its hull bought: 0.7.9 then stored no level for the hull's blueprint (its only job is gone). */
async function old079(r: NonNullable<Awaited<ReturnType<typeof rig>>>) {
  const kept = JSON.parse(readFileSync(new URL('../../test/fixtures/industry-0.7.9/ishtar-1.json', import.meta.url), 'utf8')) as Record<string, Rec>;
  const at = Object.keys(kept).find((k) => k.endsWith(':rev:1'))!;
  const input = kept[at]!.input as Rec & { blueprints: Levels; decisions: Rec };
  const VEXOR = 626, key = `${VEXOR}:1`;
  assert.ok(key in input.decisions, 'the hull is a part of the project');
  const recipe = await r.client.recipe({ typeId: VEXOR }) as { activities: Array<{ kind: string; blueprintId: number; blueprintName: string }> };
  const bp = recipe.activities.find((a) => a.kind === 'manufacturing')!;
  assert.ok(String(bp.blueprintId) in input.blueprints);
  input.decisions[key] = { choice: 'buy', decidedBy: 'user' };
  delete input.blueprints[String(bp.blueprintId)];
  const storage = new FakeStorage({ initial: kept });
  const store = await Store.open(storage, { now: () => NOW });
  const id = store.getProjectIndex()[0]!.id;
  return { store, id, key, bp, now: headOf(store).createdAt + 60_000 };
}

test('real engine: a project of Industry 0.7.9 that holds no level flips at the default of the wizard and says so', { timeout: 600_000 }, async (t) => {
  const r = await rig(t);
  if (r === null) return;
  try {
    const { store, id, key, bp, now } = await old079(r);
    const before = JSON.stringify(headOf(store));

    // Opened, nothing moves: the live plan asks the engine once, as before, and the revision is byte-equal.
    const b = await replanBase(store, r.client, { id }, live([], now));
    assert.ok(b.ok);
    const asked = r.plans();
    await planLive(r.client, b.base, live([], now).value);
    assert.equal(r.plans(), asked + 1);
    assert.equal(JSON.stringify(headOf(store)), before);

    const input = flipped(headOf(store), [key]);
    const d = await planReplan(store, r.client, { id }, live([], now), {}, { input });
    assert.ok(d.ok, JSON.stringify(d));
    assert.deepEqual((d.draft.rev.input.blueprints as Levels)[bp.blueprintId], { me: 10, te: 20, runs: 0, assumed: true });
    assert.equal(d.draft.spreadNote, `${bp.blueprintName} assumed: ME 10 / TE 20`);
    const pre = await previewReplan(store, r.client, { id }, live([], now), {}, { input });
    assert.ok(pre.ok);
    const answer = r.last();
    const hull = answer.nodes.find((n) => n.key === key)!;
    assert.deepEqual([hull.me, hull.te], [10, 20], 'the preview counts on the same levels');

    // Owned: the levels of the blueprint the player has, those at the project's places first, and no word of an assumption.
    const row = (placeId: number, me: number): BlueprintRow => ({ typeId: bp.blueprintId, kind: 'original', quantity: 1, me, te: 12, runs: null, placeId, holder: 'char', ownerKey: '1', itemKey: `${me}` }) as BlueprintRow;
    const place = (headOf(store).input.stockPlaces as number[])[0]!;
    for (const [rows, me] of [[[row(place, 6), row(OTHER, 9)], 6], [[row(OTHER, 9)], 9]] as Array<[BlueprintRow[], number]>) {
      const o = await planReplan(store, r.client, { id }, holding(live([], now), rows), {}, { input });
      assert.ok(o.ok, JSON.stringify(o));
      // One at the project's place is the engine's to read, at Create and now; only the one elsewhere needs its level in the input.
      assert.deepEqual((o.draft.rev.input.blueprints as Levels | undefined)?.[bp.blueprintId], me === 6 ? undefined : { me, te: 12, runs: 0, assumed: false });
      assert.equal(r.last().nodes.find((n) => n.key === key)!.me, me);
      assert.equal(o.draft.spreadNote, undefined);
    }

    // Accepted from Assist, the note comes with the answer; the levels are then stored, so the next re-plan has nothing to assume.
    const f = await acceptFlip(store, r.client, { id }, live([], now), {}, { rev: headOf(store).rev, stepKey: key, choice: 'build' }, true);
    assert.ok(f.ok, JSON.stringify(f));
    assert.equal(f.note, `${bp.blueprintName} assumed: ME 10 / TE 20`);
    const next = await planReplan(store, r.client, { id }, live([], now + 60_000));
    assert.ok(next.ok, JSON.stringify(next));
    assert.equal(next.draft.spreadNote, undefined);
    assert.ok((await saveReplan(store, next.draft)).ok);
  } finally { r.real.dispose(); }
});

test('real engine: a plan on owned copies of different levels keeps no level through Create and a plain re-plan', { timeout: 600_000 }, async (t) => {
  const r = await rig(t);
  if (r === null) return;
  try {
    const bp = r.bpOf(CARACAL);
    const copy = (me: number, te: number, runs: number): BlueprintRow => ({ typeId: bp, kind: 'copy', quantity: 1, me, te, runs, placeId: PLACE, holder: 'char', ownerKey: '1', itemKey: `c${me}` });
    const targets = [{ typeId: CARACAL, quantity: 10, goal: 'build' }];
    const tritanium = (a: Answer): number => Number(a.buyList.find((b) => b.typeId === 34)!.quantity);
    const rows = [copy(2, 4, 5), copy(8, 16, 5)];
    const p = await r.create({ targets }, { ok: true, value: { ...live().value, blueprints: rows } });
    assert.equal(tritanium(p.answer), 5_130_000, 'five runs at each copy');
    assert.equal(headOf(p.store).input.blueprints, undefined, 'no single level is right');
    const d = await planReplan(p.store, r.client, { id: p.id }, holding(live(), rows));
    assert.ok(d.ok, JSON.stringify(d));
    assert.equal('blueprints' in (d.draft.rev.input as Rec), false, 'the re-plan stores none either');
    assert.equal(d.draft.spreadNote, undefined);
    assert.equal(tritanium(r.last()), 5_130_000, 'five runs at each copy, as at Create');
  } finally { r.real.dispose(); }
});

test('withLevels: a blocked part gets a level through its recipe, a failed blueprint read refuses, and an input with its own ME is left alone', async () => {
  const answer = (input: Rec) => ({ input, result: {
    nodes: [{ key: '1:1', typeId: 1, kind: 'manufacturing', runs: 0 }, { key: '2:1', typeId: 2, kind: 'manufacturing', runs: 3 }, { key: '3:1', typeId: 3, kind: 'manufacturing', runs: 0 }],
    jobs: [{ id: '2:1:1', blueprintTypeId: 102 }], warnings: [{ severity: 'blocking', node: '1:1' }],
  } });
  const client = { recipe: async ({ typeId }: { typeId: number }) => ({ activities: [{ kind: 'manufacturing', blueprintId: typeId > 100 ? typeId : typeId + 100, blueprintName: `B${typeId}` }] }) };
  const at = { me: 10, te: 20, runs: 0, assumed: true }, none = { here: [], away: [] };
  let plans = 0;
  const plan = async (i: Rec) => { plans++; return answer(i); };
  const s = await withLevels(client, plan, {}, answer({}), none);
  assert.deepEqual(s.input, { blueprints: { 101: at, 102: at } }, 'not type 3: it needs no build');
  assert.deepEqual(s.made.input, s.input, 'the answer is of the filled input');
  assert.equal(await assumedNote(client, s.assumed), '2 blueprints you do not own are assumed at ME 10 / TE 20');
  assert.equal(await assumedNote(client, []), null);
  // Not read is not "not owned": no level is made up for the player.
  await assert.rejects(withLevels(client, plan, {}, answer({}), null), BlueprintsUnread);
  const own = { me: 0, te: 0 };
  assert.equal((await withLevels(client, plan, own, answer(own), null)).input, own);
  const full = { blueprints: { 101: at, 102: at } }, made = answer(full);
  plans = 0;
  const kept = await withLevels(client, plan, full, made, null);
  assert.ok(kept.input === full && kept.made === made && plans === 0, 'nothing missing: nothing planned again');
});

test('levels: today\'s holdings replace an owned level and stay the player\'s own, a typed one stays', () => {
  const row = (kind: 'original' | 'copy', me: number, placeId: number, runs: number | null = 5): BlueprintRow => ({ typeId: 101, kind, quantity: 1, me, te: 2 * me, runs, placeId, holder: 'char', ownerKey: '1', itemKey: `${kind}${me}` });
  const own = (me: number) => ({ me, te: 2 * me, runs: 0, assumed: false }), input = { blueprints: { 101: own(4) } };
  assert.deepEqual(todaysLevels(input, { here: [row('copy', 2, PLACE)], away: [] }), {}, 'copies at the place are the engine\'s to read');
  assert.deepEqual(todaysLevels(input, { here: [row('original', 8, PLACE, null)], away: [] }), { blueprints: { 101: own(8) } });
  assert.deepEqual(todaysLevels(input, { here: [], away: [row('copy', 6, OTHER), row('copy', 3, OTHER)] }), { blueprints: { 101: own(3) } });
  assert.equal(todaysLevels(input, null), input, 'not read: as it is');
  const typed = { blueprints: { 101: { ...own(4), assumed: true } } };
  assert.deepEqual(todaysLevels(typed, { here: [row('copy', 2, PLACE)], away: [] }), typed);
});
