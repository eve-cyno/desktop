// What the wizard stored stays through a re-price, a re-plan, an accepted Assist flip and an Undo, against the real engine: the project of a player
// who set every choice (Home and hauling, slot limits, invention levels, buys, stock places, a stage pin, the longest job).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './fakes/storage.js';
import { engineHelper } from './fakes/oracle.js';
import { Store } from '../src/store/store.js';
import type { Assume, Revision } from '../src/store/schema.js';
import { createFromDraft } from '../src/project/create.js';
import type { CreateDeps } from '../src/project/create.js';
import { reprice } from '../src/project/reprice.js';
import { planReplan, saveReplan, undoReplan } from '../src/track/replan.js';
import type { ReplanClient, ReplanOpts } from '../src/track/replan.js';
import { acceptFlip } from '../src/track/accept.js';
import type { TrackLive } from '../src/track/input.js';
import type { StoredBasisV2 } from '../src/prices/basis.js';
import type { PlanInput } from '../src/plan/input.js';

const T0 = Date.parse('2026-12-20T12:00:00Z'), HOUR = 3_600_000, DAY = 86_400;
const CERBERUS = 11993, PLACE = 60003760, SOTIYO = 1045000000001;
const FAC = '01900000-1111-7111-8111-111111111111';
const SKILLS = { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5 };
type Rec = Record<string, unknown>;
type Dec = { choice: string; decidedBy: string; buyQuantity?: number };

const BASIS: StoredBasisV2 = {
  v: 2, side: 'sell', hub: 'amarr', home: { v: 1, kind: 'hub', hub: 'dodixie' }, haul: { rateH: 70_000, feeE4: 150, maxM3E4: 3_000_000_000, minRewardH: 100_000_000 },
  from: { side: false, home: false, haul: false },
};
const INVENTION = { enabled: true, science1: 3, science2: 4, encryption: 2, decryptorTypeId: 0, confidenceE4: 9000 };

const live = (now: number): { ok: true; value: TrackLive } => ({ ok: true, value: {
  now, skills: SKILLS, stock: [], stockAsOf: now, jobs: [], jobsAsOf: now, blueprints: [],
  slots: new Map([1, 2, 3].map((id) => [id, { manufacturing: 11, science: 11, reactions: 11 }] as const)),
  charSkills: new Map([1, 2, 3].map((id) => [id, SKILLS] as const)),
} });

test('real engine: every choice of the wizard stays through a re-price, a re-plan, an accepted flip and an Undo', { timeout: 600_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  try {
    const client = real as unknown as ReplanClient;
    const base = {
      targets: [{ typeId: CERBERUS, quantity: 30, goal: 'build' }], pi: 'planned', split: { maxProductionLimit: true, thirtyDays: true }, invention: INVENTION,
      facilities: { [FAC]: { structureTypeId: 35827, rigTypeIds: [37180], security: 'null', systemId: 30004756, placeId: SOTIYO } },
      assign: { 'activity:1': FAC }, stockPlaces: [PLACE, SOTIYO], reserve: { countBuilt: true, reserve: true }, priceBasis: BASIS,
    };
    // The nodes of the plan, to set a buy, a part buy and an assumed blueprint on.
    const dry = (await real.plan({ targets: base.targets, invention: INVENTION, pi: 'planned', skills: SKILLS } as never)) as { nodes: Array<{ key: string; kind: string; demand: number; typeId: number }>; jobs: Array<{ typeId: number; activity: number; blueprintTypeId?: number }> };
    const made = dry.nodes.filter((n) => n.kind === 'manufacturing' && n.typeId !== CERBERUS && n.demand > 3);
    assert.ok(made.length > 3, 'three parts to choose on');
    const [bought, split, levels] = made.slice(1) as [typeof made[0], typeof made[0], typeof made[0]];
    const bp = String(dry.jobs.find((j) => j.typeId === levels.typeId && j.activity === 1)!.blueprintTypeId);
    const decisions = { [bought.key]: { choice: 'buy', decidedBy: 'user' }, [split.key]: { choice: 'build', decidedBy: 'user', buyQuantity: 2 } };
    const input = { ...base, decisions, blueprints: { [bp]: { me: 7, te: 12, runs: 0, assumed: true } }, assistPins: [{ target: 'hull-assembly', characterId: 2 }] } as unknown as PlanInput;
    const assume: Assume = {
      longestJobS: 2 * DAY, fromSlots: false, slotLimits: { 1: { manufacturing: 4, science: 3, reactions: 0 }, 2: { manufacturing: 2, science: 5, reactions: 1 } },
      invention: { science1: 3, science2: 4, encryption: 2, fromSkills: false }, spread: { pilots: [1, 2, 3], own: [] },
    };

    let now = T0;
    const store = await Store.open(new FakeStorage(), { now: () => now });
    const c = await createFromDraft({ name: 'All set', input, assume, profiles: [] } as never, { store, client, live: live(now).value, clock: { now: () => now } } as unknown as CreateDeps);
    assert.ok(c.ok, JSON.stringify(c));
    const id = c.id;
    const head = (): Revision => store.getRev(id, store.getProjectIndex()[0]!.headRev)!;

    /** The choices of a revision: the player's own, without what the plan derives (its default choices, its own pins, assignment and splits). */
    const choices = (r: Revision): Rec => {
      const { decisions: d, assistPins: p, splits: _s, assignmentUnit: _u, ...rest } = structuredClone(r.input) as Rec;
      return {
        ...rest, assume: r.assume,
        decisions: Object.fromEntries(Object.entries(d as Record<string, Dec>).filter(([, x]) => x.decidedBy !== 'default')),
        pins: (p as Array<{ target: string }>).filter((x) => x.target.split(':').length < 3),
      };
    };
    const want = choices(head());
    for (const k of ['targets', 'pi', 'split', 'facilities', 'assign', 'stockPlaces', 'reserve'] as const) assert.deepEqual(want[k], base[k], `Create: ${k}`);
    assert.deepEqual(want.decisions, decisions);
    assert.deepEqual(want.priceBasis, BASIS);
    assert.deepEqual(want.assume, assume);
    assert.deepEqual(want.invention, INVENTION);
    assert.deepEqual((want.blueprints as Rec)[bp], { me: 7, te: 12, runs: 0, assumed: true });
    assert.deepEqual(want.pins, [{ target: 'hull-assembly', characterId: 2 }]);

    // A re-price moves the price basis alone, there and back.
    const buy: StoredBasisV2 = { ...BASIS, side: 'buy' };
    for (const b of [buy, BASIS]) {
      now += HOUR;
      const r = await reprice(store, client, { id }, live(now), b);
      assert.ok(r.ok, JSON.stringify(r));
      assert.deepEqual(choices(head()), { ...want, priceBasis: b }, `re-price ${b.side}`);
    }

    // Pilot 1's reaction limit is 0: no reaction job of a new plan goes to that pilot, so the limits are used and not only stored.
    const reactionsOf1 = (r: Revision): number => ((r.input as Rec).assistPins as Array<{ target: string; characterId: number }>).filter((p) => p.target.split(':')[1] === '11' && p.characterId === 1).length;

    const change = async (opts: ReplanOpts): Promise<Awaited<ReturnType<typeof planReplan>> & { ok: true }> => {
      now += HOUR;
      const r = await planReplan(store, client, { id }, live(now), {}, { ...opts, byUser: true });
      assert.ok(r.ok, JSON.stringify(r));
      const s = await saveReplan(store, r.draft);
      assert.ok(s.ok, JSON.stringify(s));
      return r;
    };
    // The request above carries no splits: the first re-plan writes them, then they stay.
    await change({});
    assert.deepEqual(choices(head()), want, 're-plan with no change');
    assert.ok(((head().input as Rec).assistPins as unknown[]).length > 1, 'the jobs are placed on the pilots');
    assert.equal(reactionsOf1(head()), 0, 'the slot limits hold');
    const splits = (head().input as Rec).splits;
    assert.ok(Object.keys(splits as Rec).length > 0);
    await change({});
    assert.deepEqual((head().input as Rec).splits, splits, 'the splits of the same longest job stay');

    // Each change of the Prices page moves its own value, and the Undo brings the revision before it back whole.
    const levelsNow = { science1: 5, science2: 5, encryption: 4, fromSkills: false };
    for (const [name, next, moved] of [
      ['longest job', { ...assume, longestJobS: DAY }, {}],
      ['slots', { ...assume, slotLimits: { 1: { manufacturing: 1, science: 1, reactions: 1 } } }, {}],
      ['invention', { ...assume, invention: levelsNow }, { invention: { ...INVENTION, science1: 5, science2: 5, encryption: 4 } }],
    ] as Array<[string, Assume, Rec]>) {
      const before = head(), summary = store.getProjectIndex()[0]!.summary;
      const r = await change({ assume: next });
      assert.deepEqual(choices(head()), { ...want, ...moved, assume: next }, `re-plan: ${name}`);
      now += HOUR;
      const u = await undoReplan(store, { id }, { n: before.rev, summary, newKeys: r.draft.newKeys, records: r.draft.records }, 0, now);
      assert.ok(u.ok, JSON.stringify(u));
      assert.deepEqual(head().input, before.input, `Undo: ${name}`);
      assert.deepEqual(head().assume, before.assume, `Undo: ${name}`);
    }

    // An accepted flip decides its own step only.
    now += HOUR;
    const f = await acceptFlip(store, client, { id }, live(now), {}, { rev: head().rev, stepKey: levels.key, choice: 'buy' }, true);
    assert.ok(f.ok, JSON.stringify(f));
    assert.deepEqual(choices(head()), { ...want, decisions: { ...decisions, [levels.key]: { choice: 'buy', decidedBy: 'assist' } } }, 'the flip');
  } finally { real.dispose(); }
});
