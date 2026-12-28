// The level a re-plan plans and stores a blueprint at, case by case against the real engine: what the player holds of the Caracal's blueprint,
// where it is, and how the ten hulls came into the plan. The engine's own answer at Create for the same holdings is the measure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './fakes/storage.js';
import { engineHelper } from './fakes/oracle.js';
import { AWAY, BP, CARACAL, CERBERUS, HOLDINGS, INVENTION, NEED, TICKED } from './fakes/holdings.js';
import { Store } from '../src/store/store.js';
import { createFromDraft } from '../src/project/create.js';
import type { CreateDeps } from '../src/project/create.js';
import type { BlueprintRow, StockRowResult } from '../src/assets/types.js';
import { safeLevels } from '../src/plan/flip-levels.js';
import { planReplan, replanBase, saveReplan } from '../src/track/replan.js';
import type { ReplanClient } from '../src/track/replan.js';
import type { TrackLive } from '../src/track/input.js';

const NOW = Date.parse('2026-12-20T12:00:00Z'), STEP = 60_000;
const TRITANIUM = 34;
const SKILLS = { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5 };
type Rec = Record<string, unknown>;
interface Level { me: number; te: number; runs: number; assumed: boolean }
interface Answer { nodes: Array<{ key: string; typeId: number; kind: string }>; buyList: Array<{ typeId: number; quantity: number }>; warnings: Array<{ code: string; typeId?: number }> }

const HOW = ['built, a target', 'built, a hull', 'bought, flipped', 'in stock, gone'] as const;

// The rules of a row: a, a re-plan needs what Create needed for the same holdings; b, a level from the player's blueprints is `assumed: false`, one
// nobody holds is `assumed: true`; c, a warning about short runs stays; d, a second re-plan answers as the first; e, the live plan matches the plan before and after each re-plan.
test('real engine: a re-plan plans on the blueprints the player holds as Create did', { timeout: 1_200_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  try {
    let last!: Answer;
    const engine: ReplanClient = {
      recipe: (p) => real.recipe(p), search: (p) => real.search(p), track: (p) => real.track(p as never),
      plan: async (p) => { last = await real.plan(p as never) as unknown as Answer; return last; },
    };
    const chain = { pi: 'bought', split: { maxProductionLimit: true, thirtyDays: true }, invention: INVENTION, stockPlaces: [TICKED] };
    const cerberus = { ...chain, targets: [{ typeId: CERBERUS, quantity: NEED, goal: 'build' }] }, caracal = { ...chain, targets: [{ typeId: CARACAL, quantity: NEED, goal: 'build' }] };
    const dry = await engine.plan(cerberus) as Answer;
    const parts = dry.nodes.filter((n) => n.kind === 'manufacturing' && n.typeId !== CERBERUS && n.typeId !== CARACAL).map((n) => n.key);
    const hull = dry.nodes.find((n) => n.typeId === CARACAL && n.kind === 'manufacturing')!.key;
    const choose = (keys: readonly string[], choice: string): Rec => Object.fromEntries(keys.map((k) => [k, { choice, decidedBy: 'user' }]));
    const live = (now: number, blueprints: readonly BlueprintRow[], stock: readonly StockRowResult[] = []): { ok: true; value: TrackLive } => ({ ok: true, value: { now, skills: SKILLS, stock, stockAsOf: now, jobs: [], jobsAsOf: now, blueprints } });
    const tritanium = (): number => Number(last.buyList.find((b) => b.typeId === TRITANIUM)?.quantity ?? 0);
    const short = (): boolean => last.warnings.some((w) => w.code === 'blueprint_runs_short');

    const table: string[][] = [], faults: string[] = [];
    for (const { held, where, rows } of HOLDINGS) {
      const shown = rows.filter((r) => r.placeId === TICKED);
      for (const typed of rows.length === 0 ? [null, { me: 10, te: 20 }, { me: 3, te: 6 }] : [null]) {
        // As the wizard sends it (wizard-plan.ts inputOf): the level the player typed, or the safe one of a blueprint owned only elsewhere.
        const away = shown.length > 0 ? null : safeLevels(rows, BP);
        const sent = typed !== null ? { ...typed, runs: 0, assumed: true } : away !== null ? { ...away, runs: 0, assumed: false } : null;
        const blueprints = sent === null ? {} : { blueprints: { [BP]: sent } };
        let built = 0, warned = false;
        for (const how of HOW) {
          const name = `${held}${typed === null ? '' : ` typed ${typed.me}/${typed.te}`} | ${where} | ${how}`;
          const store = await Store.open(new FakeStorage(), { now: () => NOW });
          const base = how === 'built, a target' ? caracal : cerberus;
          const decisions = how === 'built, a target' ? {} : { ...choose(parts, 'buy'), ...(how === 'bought, flipped' ? choose([hull], 'buy') : how === 'built, a hull' ? choose([hull], 'build') : {}) };
          let stock = how === 'in stock, gone' ? [{ typeId: CARACAL, placeId: TICKED, holder: 'char', ownerKey: '1', flagClass: 'hangar', quantity: NEED } as StockRowResult] : [];
          const c = await createFromDraft({ name: 'P', input: { ...base, ...blueprints, decisions } } as never,
            { store, client: engine, live: live(NOW, rows, stock).value, clock: { now: () => NOW } } as unknown as CreateDeps);
          assert.ok(c.ok, `${name}: ${JSON.stringify(c)}`);
          if (how.startsWith('built')) { built = tritanium(); warned = short(); }
          // The live plan of Track counts on what the plan was made with: it asks for no re-plan while nothing changed.
          const settled = async (now: number): Promise<boolean> => {
            const b = await replanBase(store, engine, { id: c.id }, live(now, rows, stock));
            assert.ok(b.ok, `${name}: ${JSON.stringify(b)}`);
            // The engine's drift counts runs only, and a level changes just the minerals here, so the live amount is compared as well.
            const need = (b.base.track as unknown as { plan: Answer }).plan.buyList.find((x) => x.typeId === TRITANIUM)?.quantity ?? 0;
            return !JSON.stringify(b.base.track).includes('replan_suggested') && Number(need) === planned;
          };
          let planned = tritanium();
          let quiet = await settled(NOW + 1000);
          const got: Array<{ need: number; level: Level | undefined; short: boolean; note: string | undefined }> = [];
          for (const n of [1, 2]) {
            const e = store.getProjectIndex()[0]!, head = store.getRev(e.id, e.headRev)!;
            const input = structuredClone(head.input) as Rec;
            if (how === 'bought, flipped' && n === 1) input.decisions = { ...(input.decisions as Rec), ...choose([hull], 'build') };
            const d = await planReplan(store, engine, { id: c.id }, live(NOW + n * STEP, rows, how === 'in stock, gone' ? [] : stock), {}, { input });
            assert.ok(d.ok, `${name}: ${JSON.stringify(d)}`);
            got.push({ need: tritanium(), level: (d.draft.rev.input.blueprints as Record<string, Level> | undefined)?.[BP], short: short(), note: d.draft.spreadNote });
            assert.ok((await saveReplan(store, d.draft)).ok, name);
            if (how === 'in stock, gone') stock = [];
            planned = got.at(-1)!.need;
            quiet = await settled(NOW + n * STEP + 1000) && quiet;
          }
          const [one, two] = got as [typeof got[0], typeof got[0]];
          // Nothing held and no level given is the engine's ME 0 / TE 0 at Create, which the wizard never sends: a part built later is
          // planned at the wizard's own default instead, and the re-plan says so.
          const byDefault = rows.length === 0 && typed === null && !how.startsWith('built');
          if (byDefault) assert.match(one.note ?? '', /assumed: ME 10 \/ TE 20/, name);
          const bad = [
            one.need !== built && !byDefault ? 'a' : '', one.level !== undefined && one.level.assumed !== (rows.length === 0) ? 'b' : '',
            warned && !one.short && one.note === undefined ? 'c' : '', JSON.stringify([two.need, two.level]) !== JSON.stringify([one.need, one.level]) ? 'd' : '', quiet ? '' : 'e',
          ].join('');
          const lv = (l: Level | undefined): string => (l === undefined ? '-' : `${l.me}/${l.te}${l.assumed ? ' assumed' : ' owned'}`);
          table.push([name, String(built), String(one.need), String(two.need), lv(one.level), `${warned ? 'short' : '-'}>${one.short ? 'short' : '-'}`, bad]);
          if (bad !== '') faults.push(`${name}: rule ${bad}`);
        }
      }
    }
    if (process.env.LEVEL_TABLE !== undefined) console.log(table.map((r) => r.join(' ; ')).join('\n'));
    assert.deepEqual(faults, []);
  } finally { real.dispose(); }
});

// The places can change after Create: Recompute plan adds the places of the plan's facilities, an edit adds or drops any. The engine's stock for
// a re-plan is that of the head's Track, so a place added now is read from the next re-plan on; until then its blueprints count as elsewhere.
test('real engine: places ticked or unticked after Create', { timeout: 1_200_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  try {
    let last!: Answer;
    const engine: ReplanClient = {
      recipe: (p) => real.recipe(p), search: (p) => real.search(p), track: (p) => real.track(p as never),
      plan: async (p) => { last = await real.plan(p as never) as unknown as Answer; return last; },
    };
    const tritanium = (): number => Number(last.buyList.find((b) => b.typeId === TRITANIUM)?.quantity ?? 0);
    const live = (now: number, blueprints: readonly BlueprintRow[]): { ok: true; value: TrackLive } => ({ ok: true, value: { now, skills: SKILLS, stock: [], stockAsOf: now, jobs: [], jobsAsOf: now, blueprints } as unknown as TrackLive });
    /** Create as the wizard sends it with `places` ticked, and what it needs. */
    const create = async (rows: readonly BlueprintRow[], places: readonly number[]) => {
      const store = await Store.open(new FakeStorage(), { now: () => NOW });
      const away = rows.some((r) => places.includes(r.placeId)) ? null : safeLevels(rows, BP);
      const level = rows.length === 0 ? { me: 10, te: 20, runs: 0, assumed: true } : away === null ? null : { ...away, runs: 0, assumed: false };
      const input = { targets: [{ typeId: CARACAL, quantity: NEED, goal: 'build' }], pi: 'bought', split: { maxProductionLimit: true, thirtyDays: true }, stockPlaces: [...places], ...(level === null ? {} : { blueprints: { [BP]: level } }) };
      const c = await createFromDraft({ name: 'P', input } as never, { store, client: engine, live: live(NOW, rows).value, clock: { now: () => NOW } } as unknown as CreateDeps);
      assert.ok(c.ok, JSON.stringify(c));
      return { store, id: c.id, need: tritanium() };
    };
    const table: string[] = [], faults: string[] = [];
    for (const { held, where, rows } of HOLDINGS) {
      for (const [how, from, to] of [['ticked', [TICKED], [TICKED, AWAY]], ['ticked, the lower id', [AWAY], [TICKED, AWAY]], ['unticked', [TICKED, AWAY], [TICKED]], ['swapped', [TICKED], [AWAY]]] as const) {
        const name = `${held} | ${where} | ${how}`;
        const { store, id, need: before } = await create(rows, from);
        const { need: after } = await create(rows, to);
        // The first re-plan counts on the blueprints of the places that both lists have, as Create does when the others are not ticked.
        const both = to.filter((p) => (from as readonly number[]).includes(p));
        const { need: first } = both.length === from.length ? { need: before } : await create(rows, both);
        const got: number[] = [], levels: Array<Level | undefined> = [];
        for (const n of [1, 2]) {
          const e = store.getProjectIndex()[0]!, head = store.getRev(e.id, e.headRev)!;
          const d = await planReplan(store, engine, { id }, live(NOW + n * STEP, rows), {}, n === 1 ? { input: { ...structuredClone(head.input), stockPlaces: [...to] } as never } : {});
          assert.ok(d.ok, `${name}: ${JSON.stringify(d)}`);
          got.push(tritanium());
          levels.push((d.draft.rev.input.blueprints as Record<string, Level> | undefined)?.[BP]);
          assert.ok((await saveReplan(store, d.draft)).ok, name);
        }
        table.push(`${name} ; ${before} ; ${got.join(' ; ')} ; ${after}`);
        if (got[0] !== first) faults.push(`${name}: the re-plan that changes the places needs ${got[0]}, not ${first}`);
        if (got[1] !== after) faults.push(`${name}: the next one needs ${got[1]}, Create with those places ${after}`);
        if (levels.some((l) => l !== undefined && l.assumed !== (rows.length === 0))) faults.push(`${name}: stored ${JSON.stringify(levels)}`);
      }
    }
    if (process.env.LEVEL_TABLE !== undefined) console.log(table.join('\n'));
    assert.deepEqual(faults, []);
  } finally { real.dispose(); }
});
