// What evecyno.industry tells an AI must not depend on the blueprints the player holds: two players with the same project, made and re-planned
// on different holdings, give the same gross input, and the same answers of the four tools byte for byte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './fakes/storage.js';
import { engineHelper } from './fakes/oracle.js';
import { BP, CARACAL, CERBERUS, HOLDINGS, INVENTION, NEED, TICKED } from './fakes/holdings.js';
import { PRICES, PROPS } from './fakes/tools-rig.js';
import { Store } from '../src/store/store.js';
import { createFromDraft } from '../src/project/create.js';
import type { CreateDeps } from '../src/project/create.js';
import { createIndustryRefs } from '../src/service/refs.js';
import { createIndustryTools, grossInput } from '../src/service/tools.js';
import type { ToolsDeps, ToolsSession } from '../src/service/tools.js';
import { createAiProposals } from '../src/track/ai-proposals.js';
import { planReplan, saveReplan } from '../src/track/replan.js';
import type { ReplanClient } from '../src/track/replan.js';
import type { TrackLive } from '../src/track/input.js';
import type { BlueprintRow, StockRowResult } from '../src/assets/types.js';
import { safeLevels } from '../src/plan/flip-levels.js';

type Rec = Record<string, unknown>;
const NOW = Date.parse('2026-12-20T12:00:00Z'), ID = '01900000-0000-7000-8000-00000000abcd';
const SKILLS = { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5 };
const HOW = ['built, a target', 'built, a hull', 'bought, flipped', 'in stock, gone'] as const;

test('real engine: the gross input and the four tools answer the same whatever blueprints the player holds, after Create and after a re-plan', { timeout: 1_200_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  try {
    const engine = real as unknown as ReplanClient;
    const chain = { pi: 'bought', split: { maxProductionLimit: true, thirtyDays: true }, invention: INVENTION, stockPlaces: [TICKED] };
    const dry = await engine.plan({ ...chain, targets: [{ typeId: CERBERUS, quantity: NEED, goal: 'build' }] } as never) as unknown as { nodes: Array<{ key: string; typeId: number; kind: string }> };
    const parts = dry.nodes.filter((n) => n.kind === 'manufacturing' && n.typeId !== CERBERUS && n.typeId !== CARACAL).map((n) => n.key);
    const hull = dry.nodes.find((n) => n.typeId === CARACAL && n.kind === 'manufacturing')!.key;
    const choose = (keys: readonly string[], choice: string): Rec => Object.fromEntries(keys.map((k) => [k, { choice, decidedBy: 'user' }]));

    /**
     * The gross input as one string. It stays inside the plugin: no levels at all are `{}` in one project and no key in another, and the keys come
     * in the order they were set, which mean the same to the engine. Every value has to be equal.
     */
    const gross = (input: Rec): string => {
      const { blueprints, ...g } = grossInput(input) as Rec;
      return JSON.stringify(Object.entries({ ...g, blueprints: blueprints ?? {} }).sort(([a], [b]) => (a < b ? -1 : 1)));
    };
    /** All that leaves the plugin for the head revision, as one string; the page's refs are counted instead of drawn. */
    const told = async (store: Store): Promise<{ out: string; levels: string[] }> => {
      let n = 0;
      const ai = createAiProposals((id) => store.getProjectIndex().find((e) => e.id === id)?.headRev ?? null, () => NOW);
      const session = { proposals: () => Promise.resolve(structuredClone(PROPS)), aiProposals: ai } as unknown as ToolsSession;
      let open: string | null = null;
      const tools = createIndustryTools({
        store, engine: { plan: (p) => real.plan(p as never) }, recipe: (p) => real.recipe(p), now: () => NOW, session: () => session, openProject: () => open, prices: PRICES,
        refs: createIndustryRefs(((b: Uint8Array) => { n++; b.fill(0); b[0] = n & 255; b[1] = n >> 8; return b; }) as never),
      } as ToolsDeps);
      const out: unknown[] = [gross(store.getRev(ID, store.getProjectIndex()[0]!.headRev)!.input as Rec)], levels: string[] = [];
      const call = async (tool: string, args: Rec = {}): Promise<Rec> => { const r = await tools.call({ tool, args }); out.push([tool, r]); return r as unknown as Rec; };
      await call('industry_plan_summary');
      open = ID;
      const s = await call('industry_plan_summary');
      assert.equal(s.status, 'ok', JSON.stringify(s));
      for (const step of (s.data as { steps: Rec[] }).steps) {
        const e = await call('industry_explain_job', { stepRef: step.ref });
        if (step.name === 'Caracal' && e.status === 'ok') levels.push(JSON.stringify((e.data as Rec).planInput));
        await call('industry_propose', { stepRef: step.ref, choice: 'buy' });
      }
      assert.equal((await call('industry_run_assist')).status, 'ok');
      return { out: JSON.stringify(out), levels };
    };

    const faults: string[] = [];
    let compared = 0;
    for (const how of HOW) {
      const seen: Array<{ name: string; stages: Array<{ out: string; levels: string[] }> }> = [];
      for (const { held, where, rows } of HOLDINGS) {
        const name = `${held} | ${where} | ${how}`;
        const target = how === 'built, a target' ? CARACAL : CERBERUS;
        const decisions = target === CARACAL ? {} : { ...choose(parts, 'buy'), ...(how === 'bought, flipped' ? choose([hull], 'buy') : how === 'built, a hull' ? choose([hull], 'build') : {}) };
        // As the wizard sends it: nothing for a blueprint at a ticked place, the safe level of one owned only elsewhere, else the default.
        const away = safeLevels(rows, BP);
        const sent = rows.some((r) => r.placeId === TICKED) ? {} : { blueprints: { [BP]: away === null ? { me: 10, te: 20, runs: 0, assumed: true } : { ...away, runs: 0, assumed: false } } };
        const stock = how === 'in stock, gone' ? [{ typeId: CARACAL, placeId: TICKED, holder: 'char', ownerKey: '1', flagClass: 'hangar', quantity: NEED } as StockRowResult] : [];
        const live = (now: number, blueprints: readonly BlueprintRow[], s: readonly StockRowResult[]): { ok: true; value: TrackLive } =>
          ({ ok: true, value: { now, skills: SKILLS, stock: s, stockAsOf: now, jobs: [], jobsAsOf: now, blueprints } as TrackLive });
        const store = await Store.open(new FakeStorage(), { now: () => NOW });
        const c = await createFromDraft({ name: 'P', input: { ...chain, targets: [{ typeId: target, quantity: NEED, goal: 'build' }], ...sent, decisions } } as never,
          { store, client: engine, live: live(NOW, rows, stock).value, clock: { now: () => NOW }, newId: () => ID } as unknown as CreateDeps);
        assert.ok(c.ok, `${name}: ${JSON.stringify(c)}`);
        await store.setSettings({ ...store.getSettings(), assist: true });
        const stages = [await told(store)];
        const input = structuredClone(store.getRev(ID, 1)!.input) as Rec;
        if (how === 'bought, flipped') input.decisions = { ...(input.decisions as Rec), ...choose([hull], 'build') };
        const d = await planReplan(store, engine, { id: ID }, live(NOW + 60_000, rows, []), {}, { input });
        assert.ok(d.ok, `${name}: ${JSON.stringify(d)}`);
        assert.ok((await saveReplan(store, d.draft)).ok, name);
        stages.push(await told(store));
        seen.push({ name, stages });
      }
      const [none, one, ...others] = seen as [typeof seen[0], typeof seen[0], ...typeof seen];
      assert.ok(none.name.startsWith('nothing'));
      if (process.env.PRIVACY_TABLE !== undefined) console.log('PRIVACY', how, 'nothing held', JSON.stringify(none.stages.map((s) => s.levels)), 'held', JSON.stringify(one.stages.map((s) => s.levels)));
      for (const o of others) for (const [i, stage] of ['Create', 're-plan'].entries()) {
        compared++;
        const [x, y] = [o.stages[i]!.out, one.stages[i]!.out], k = [...x].findIndex((ch, j) => ch !== y[j]);
        if (x !== y) faults.push(`${o.name} after ${stage}: ...${x.slice(Math.max(0, k - 60), k + 60)}... against ...${y.slice(Math.max(0, k - 60), k + 60)}...`);
      }
      // A player who holds nothing plans at the default ME 10 / TE 20, a level of the plan, which the tools give as plan input.
      if (how === 'built, a target') assert.deepEqual([none.stages[1]!.levels, one.stages[1]!.levels], [['{"me":10,"te":20}'], ['{"me":0,"te":0}']]);
    }
    assert.ok(compared >= 100, String(compared));
    assert.deepEqual(faults, []);
  } finally { real.dispose(); }
});
