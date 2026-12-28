// The New project wizard, steps What, Where and Blueprints, on the fake DOM with a stub engine client and the fake Assets provider.
// Asserts compare strings and attribute values only: never a DOM node with deepEqual (cyclic nodes, the 2026-10-30 OOM).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { doc, mount, moveFocus } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeAssets, blueprintRow, bareJob, stockRow } from './fakes/assets.js';
import { FakeStorage } from './fakes/storage.js';
import { FakeBroker, FakeClock, settle } from './fakes/esi.js';
import { FakeData, OrdersBook, hubTable, order } from './fakes/data.js';
import { EsiGateway } from '../src/prices/gateway.js';
import { PriceCache, freshUntil } from '../src/prices/cache.js';
import { toPriceEntry } from '../src/prices/entry.js';
import { Store, StoreError } from '../src/store/store.js';
import { DRAFT_KEY } from '../src/store/keys.js';
import { STORE_FULL_TEXT } from '../src/store/budget.js';
import type { MyMarket, Settings, WizardDraft } from '../src/store/schema.js';
import type { PriceCell } from '../src/prices/cache.js';
import type { EsiSkills } from '../src/plan/skills.js';
import type { AdjustedPrices, CostIndices, FeeRead } from '../src/prices/fees.js';
import type { CreateRequest } from '../src/ui/wizard-steps.js';
import { esiSkillsReader } from '../src/plan/esi-skills.js';
import { createAssetsSource } from '../src/assets/client.js';
import { mountWizard } from '../src/ui/wizard.js';
import { finText } from '../src/ui/wizard-late.js';
import { dayText } from '../src/ui/wizard-plan.js';
import { buildHint } from '../src/ui/close.js';
import { mountDefaults } from '../src/ui/defaults-panel.js';
import { wizardCreate } from '../src/project/create.js';

// A best-priced cell (wizard-best.test.ts) has a glyph and a verdict line over its own hover: these read the figure and the hover alone.
const VERDICT = /^(?:Best price|Same cost)[^\n]*(?:\n|$)/;
const figure = (e: El): string => text(e).replace(/[✓◐=]/g, '');
const ownTitle = (e: El): string | null => e.getAttribute('title')?.replace(VERDICT, '') || null;
import type { Group } from '../src/ui/wizard-steps.js';
import { LABELS } from '../src/ui/codes.js';
import { groupWords, inventsOf, newState, sentence, targetsOf, whereGroups } from '../src/ui/wizard-steps.js';
import { ENCRYPTION_IDS, SCIENCE_IDS } from '../src/plan/invention-skills.js';
import type { Label } from '../src/plan/labels.js';
import { duration } from '../src/plan/assist.js';
import { assumeKey, createLive, fullPlan, inputOf, liveOf, pilotsOf, planProv, totalWithHaul, warningText } from '../src/ui/wizard-plan.js';
import { iskShort } from '../src/ui/dom.js';
import { blockedView, projectName, stepBuild, stepReview } from '../src/ui/wizard-late.js';
import type { FPlan } from '../src/ui/wizard-plan.js';
import type { WizardDeps } from '../src/ui/wizard.js';
import { bonusCells } from '../src/facilities/format.js';
import { IconLoader, bootIconPort, setIconPort } from '../src/ui/item.js';
import type { TypeIconCall } from '../src/ui/item.js';
import type { FacilityProfile, TermsRow } from '../src/facilities/model.js';
import { project, pid, T0, SKILLS as RSKILLS } from './fakes/runner.js';
import { planReplan } from '../src/track/replan.js';
import { reprice } from '../src/project/reprice.js';
import { cachePrices } from '../src/project/reprice-prices.js';
import type { ReplanClient } from '../src/track/replan.js';
import type { Skills } from '../src/plan/skills.js';
import { addClaims, emptyReserved } from '../src/track/reserve.js';
import type { Reserved } from '../src/track/reserve.js';
import { VOLUME_FAILED } from '../src/prices/volume.js';

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const flush = async (): Promise<void> => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };

// ---- the stub world: real SDE ids where the id matters, made-up where it does not -------------------------------------------------------
type Item = { typeId: number; name: string; group: number; category: number; bp: number; bpName: string; activity: 1 | 11 };
const ITEMS: Item[] = [
  { typeId: 11567, name: 'Avatar', group: 30, category: 6, bp: 11568, bpName: 'Avatar Blueprint', activity: 1 },
  { typeId: 19720, name: 'Revelation', group: 485, category: 6, bp: 19721, bpName: 'Revelation Blueprint', activity: 1 },
  { typeId: 23913, name: 'Nyx', group: 659, category: 6, bp: 23914, bpName: 'Nyx Blueprint', activity: 1 },
  { typeId: 12005, name: 'Ishtar', group: 358, category: 6, bp: 12006, bpName: 'Ishtar Blueprint', activity: 1 },
  { typeId: 21009, name: 'Capital Propulsion Engine', group: 913, category: 17, bp: 21010, bpName: 'Capital Propulsion Engine Blueprint', activity: 1 },
  { typeId: 16671, name: 'Titanium Carbide', group: 429, category: 4, bp: 46166, bpName: 'Titanium Carbide Reaction Formula', activity: 11 },
  { typeId: 21011, name: 'Capital Shield Emitter', group: 914, category: 17, bp: 21012, bpName: 'Capital Shield Emitter Blueprint', activity: 1 },
  { typeId: 21013, name: 'Zeta Assembly Part', group: 913, category: 17, bp: 21014, bpName: 'Zeta Assembly Part Blueprint', activity: 1 },
  { typeId: 21015, name: 'Zeta Tech Two Hull', group: 358, category: 6, bp: 21016, bpName: 'Zeta Tech Two Hull Blueprint', activity: 1 },
  { typeId: 34, name: 'Tritanium', group: 18, category: 4, bp: 0, bpName: 'none', activity: 1 },
];
const TECH2 = 21015, DATACORE = 20415;
const AVATAR = 11567, NYX = 23913, ISHTAR = 12005, ENGINE = 21009, CARBIDE = 16671;
// The Titanium Carbide Reaction Formula: no pilot owns it in these rigs, so the plan prices it as a bought item.
const CARBIDE_FORMULA = 46166;
const SOTIYO = 35827, AZBEL = 35826, SYSTEM = 30000021;
/** Per structure type: [material factor, time factor (both in ten-thousandths), builds hulls]; Azbel is better for reactions. */
const TERMS: Record<number, { m: number; t: number; hull: boolean; reactionM?: number }> = {
  [SOTIYO]: { m: 9900, t: 7500, hull: true },
  [AZBEL]: { m: 10000, t: 8000, hull: false, reactionM: 9500 },
};

/** A gate the tests close to hold the engine's Plan call (a late answer) and open to release it. */
const planGate: { p: Promise<void>; warnings: Array<{ code: string; detail?: string; typeId?: number; severity?: string }>; buy: Array<{ typeId: number; quantity: number }>; incomplete: boolean; drop: string[] } = { p: Promise.resolve(), warnings: [], buy: [], incomplete: false, drop: [] };
/** A node the full plan carries but the first read of the targets does not (a PI type: liveOf never prices it). */
const extraNode: { t: number | null } = { t: null };
/** A second components node (key b2, the engine's type) the full plan carries when `on`: a group with two items to decide. */
const extraComp = { on: false };
/** Buying b2 moves the project's total by nothing. */
const evenB2 = { on: false };
/** When on, every job the stub plans carries an engine fee of 1 ISK a day (hundredths: 100 per day), so Jobs and Materials can be told apart. */
const jobFee = { on: false };
/** When on, the full plan carries a second capital-components node of another group (914, which no Azbel can build): the stage splits into two job groups. */
const splitComp = { on: false };
/** Extra components nodes x0..x(n-1) (the engine's type), for the lazy Days added tests that need more items than one screen's eager few. */
const extraMany = { n: 0 };
/** That many zero-demand input nodes (distinct types, keys z0..) after the plan's own nodes, as a 2.5.1 plan lists the inputs of a blocked hull. */
const zeroMany = { n: 0 };
/** The input types a recipe lists per type (activity of the item), and nodes appended after the plan's own (engine order is not depth-first). */
const recipeInputs: Record<number, number[]> = {};
const tailNodes: Array<Record<string, unknown>> = [];
/** Extra nodes of distinct types, each with its own blueprint: `bp` manufacturing nodes and `rx` reaction nodes (formulas). The recipe stub knows them by id. */
const bulkBp = { bp: 0, rx: 0 };
const BULK_BP = 900000, BULK_RX = 910000;
const bulkNodes = (): never[] => [...Array.from({ length: bulkBp.bp }, (_, i) => ({ key: `bp${i}`, typeId: BULK_BP + i, kind: 'manufacturing', activity: 1, depth: 1, buildCost: 1000, buyCost: 2000 })), ...Array.from({ length: bulkBp.rx }, (_, i) => ({ key: `rx${i}`, typeId: BULK_RX + i, kind: 'reaction', activity: 11, depth: 2, buildCost: 1000, buyCost: 2000 }))] as never[];
/** A hook the tests set to hold or shape single Plan calls (it sees the call's input); null outside those tests. */
const tailJobs: Array<{ id: string; typeId: number; activity: number }> = [];
/**
 * nodes with runs. Each is cut into jobs `key:ord` of at most `splits[key].maxRuns` runs (none when the call carries no
 * splits), each job runs `sec` seconds a run; the fake engine's jobs have no runs otherwise. `over` makes a job run `over` extra seconds
 * (the engine's own time rounding), `jobLimitAt` adds a job_limit warning for a node that would need more jobs than that.
 */
const runModel: { nodes: Array<{ key: string; typeId: number; activity: number; runs: number; sec: number }>; over: number; jobLimitAt: number | null } = { nodes: [], over: 0, jobLimitAt: null };
/** When on, the stub's jobs carry `runs: 1`, so the load assignment, which reads jobs with runs, has something to spread. */
const jobRuns = { on: false };
/** When on, job a takes one more day when the call's assignmentUnit gives it to character 90000002: a finish time follows the assignment. */
const pilotBias = { on: false };
const EXTRA_NODE = 88888, COPY_BP = 21017;
const detectExtra = { on: false };
const planHook: { fn: ((p: Record<string, unknown>) => Promise<void>) | null } = { fn: null };
/** When on, the days of job b follow the Carbide unit price the call carried: a result from another price epoch is told apart by its days. */
const dayBias = { on: false };
/** When on, the first job starts when the pilot's running job ends, as the call says (`busyUntil`, seconds from the clock). */
const busyStart = { on: false };
/** When on, job b takes 4 more days while c is bought: the answer of a plan that carries a bought c is told apart by its days. */
const cBias = { on: false };
/** When on, node b's build cost falls by the quantity a split buys (the real engine costs a split item by what is built): a cost cell tells a stale base from a fresh one. */
const splitBias = { on: false };
/** When on, the plan's total cost is the unit price of type 34 the call carried: the Review cost tile tells the hub price from my market's. */
const cost34 = { on: false };
/** When on, no catalog filter lists the titan group (as in the real catalog: only filter 3 "Ships" holds it, by category), so Where asks the hull's terms by product. */
const hullByProduct = { on: false };
/** When on, the plan leaves out the nodes below a bought node (as the engine does): bought b takes node c with it. */
const dropUnder = { on: false };
/** When set, bought `when` takes the nodes with these keys with it (as dropUnder does for c below b). */
const dropBelow: { when: string | null; keys: string[] } = { when: null, keys: [] };
/** When on, node c covers what the call's snapshot holds of Carbide at Jita (of a demand of 100), and the total grows 1000 a unit short: a Review or a stored cost tells a netted stock from a raw one. */
const stockFree = { on: false };
function client() {
  const calls: Array<{ op: string; p: unknown }> = [];
  const hit = (i: Item) => ({ typeId: i.typeId, name: i.name, group: i.group, category: i.category });
  const c = {
    calls,
    async search(p: { text: string; kind: string; limit: number }) {
      calls.push({ op: 'search', p });
      const q = p.text.trim().toLowerCase();
      return ITEMS.filter((i) => i.name.toLowerCase().includes(q) && (p.kind !== 'buildable' || i.category === 6)).slice(0, p.limit).map(hit);
    },
    async recipe(p: { typeId: number }) {
      calls.push({ op: 'recipe', p });
      const bulk = p.typeId >= BULK_RX ? p.typeId - BULK_RX : p.typeId - BULK_BP;
      const i = p.typeId >= BULK_BP && p.typeId < BULK_RX + 1000 ? { typeId: p.typeId, name: p.typeId >= BULK_RX ? `Bulk ${bulk} Reaction` : `Bulk ${bulk}`, group: 913, category: 17, bp: p.typeId + 100000, bpName: p.typeId >= BULK_RX ? `Bulk ${bulk} Reaction Formula` : `Bulk ${bulk} Blueprint`, activity: p.typeId >= BULK_RX ? 11 as const : 1 as const } : ITEMS.find((x) => x.typeId === p.typeId);
      if (!i) throw new Error('unknown type');
      return { typeId: i.typeId, name: i.name, blueprint: false, marketOnly: false, activities: [{ kind: i.activity === 11 ? 'reaction' : 'manufacturing', activity: i.activity, blueprintId: i.bp, blueprintName: i.bpName, inputs: (recipeInputs[i.typeId] ?? []).map((t) => ({ typeId: t, quantity: 1 })), outputs: [{ typeId: i.typeId, quantity: 1 }] }] };
    },
    /** A chain Carbide (1 d) -> Engine (2 d) -> Avatar (3 d); a bought key drops its own job and the jobs below it. */
    async plan(p: Record<string, unknown>) {
      calls.push({ op: 'plan', p });
      await planGate.p;
      if (planHook.fn !== null) await planHook.fn(p);
      const tg = (p.targets as Array<{ typeId: number }> | undefined)?.[0]?.typeId;
      // A stub whose invention question answers extra nodes for a Tech I target (read only when the target invents), and a `copy` node in the Tech II invention plan.
      if (detectExtra.on && isDetect(p)) return { nodes: [{ key: 'x', typeId: EXTRA_NODE, kind: 'buy', activity: 0, depth: 1, buildCost: null, buyCost: 1, demand: 1 }], jobs: [], totals: { incomplete: false, cost: { total: 1, fees: 0 }, jobs: 0, manufacturingRuns: 0, reactionRuns: 0 } };
      if (tg === TECH2) {
        // A Tech II hull: the plan holds an invention job only when the call carried `invention.enabled` (as the engine does for a blueprint nobody owns).
        const inv = (p.invention as { enabled?: boolean } | undefined)?.enabled === true;
        return {
          nodes: [{ key: 't', typeId: TECH2, kind: 'manufacturing', activity: 1, depth: 0, stage: 'hull-assembly', buildCost: 80000, buyCost: null, demand: 100 }, ...(inv ? [{ key: 'v', typeId: 21016, kind: 'invention', activity: 8, depth: 1, stage: 'invention', buildCost: 5000, buyCost: null, demand: 100 }, { key: 'cp', typeId: COPY_BP, kind: 'copy', activity: 5, depth: 1, stage: 'copy', buildCost: 100, buyCost: null, demand: 100 }, { key: 'dc', typeId: DATACORE, kind: 'buy', activity: 0, depth: 2, buildCost: null, buyCost: 7000, demand: 100 }] : []), { key: 'd', typeId: 34, kind: 'buy', activity: 0, depth: 1, buildCost: null, buyCost: 5000, demand: 100 }],
          jobs: [{ id: 't', typeId: TECH2, activity: 1, seconds: 86400, start: 0, end: 86400 }], totals: { incomplete: planGate.incomplete, cost: { total: 85000, fees: 1000 }, jobs: 1, manufacturingRuns: 1, reactionRuns: 0 },
        };
      }
      if (tg === ISHTAR) {
        return {
          nodes: [{ key: 'i', typeId: ISHTAR, kind: 'manufacturing', activity: 1, depth: 0, stage: 'hull-assembly', buildCost: 90000, buyCost: null }, { key: 'd', typeId: 34, kind: 'buy', activity: 0, depth: 1, buildCost: null, buyCost: 5000 }],
          jobs: [{ id: 'i', typeId: ISHTAR, activity: 1, seconds: 86400, start: 0, end: 86400 }], totals: { incomplete: planGate.incomplete, cost: { total: 90000, fees: 1000 }, jobs: 1, manufacturingRuns: 1, reactionRuns: 0 },
        };
      }
      const bought = new Set(Object.keys((p.decisions ?? {}) as Record<string, unknown>));
      const jobs: Array<{ id: string; typeId: number; activity: number; seconds: number; start: number; end: number }> = [];
      const gone = bought.has('b') || bought.has('a');
      let t = busyStart.on ? (p as { snapshots?: { busyUntil?: Record<number, { manufacturing?: number[] }> } }).snapshots?.busyUntil?.[90000001]?.manufacturing?.[0] ?? 0 : 0;
      const job = (key: string, typeId: number, activity: number, days: number): void => {
        if (bought.has(key)) return;
        jobs.push({ id: key, typeId, activity, ...(jobRuns.on ? { runs: 1 } : {}), ...(jobFee.on ? { fee: { eiv: 0, index: 0, structureCost: 0, rigCost: 0, tax: 0, scc: 0, alpha: 0, total: days * 100 } } : {}), seconds: days * 86400, start: t, end: t + days * 86400 } as never); t += days * 86400;
      };
      if (!gone) job('c', CARBIDE, 11, 1);
      if (!bought.has('a')) job('b', ENGINE, 1, 2 + (cBias.on && bought.has('c') ? 4 : 0) + (dayBias.on ? Number((p as { snapshots?: { prices?: Record<number, { unit?: unknown }> } }).snapshots?.prices?.[CARBIDE]?.unit ?? 0) % 7 : 0));
      job('a', AVATAR, 1, 3 + (pilotBias.on && (p.assignmentUnit as Record<string, { characterId?: number }> | undefined)?.['a']?.characterId === 90000002 ? 1 : 0));
      for (const j of tailJobs) job(j.id, j.typeId, j.activity, 1);
      const limitWarn: Array<{ code: string; node: string }> = [];
      for (const n of runModel.nodes) {
        const mx = Number(((p.splits ?? {}) as Record<string, { maxRuns?: number }>)[n.key]?.maxRuns ?? Infinity);
        if (runModel.jobLimitAt !== null && Math.ceil(n.runs / mx) > runModel.jobLimitAt) limitWarn.push({ code: 'job_limit', node: n.key });
        for (let left = n.runs, ord = 1; left > 0; ord++) {
          const r = Math.min(left, mx); left -= r;
          const sec = r * n.sec + runModel.over;
          jobs.push({ id: `${n.key}:${ord}`, typeId: n.typeId, activity: n.activity, runs: r, seconds: sec, start: t, end: t + sec } as never); t += sec;
        }
      }
      const unit34 = (p as { snapshots?: { prices?: Record<number, { unit?: unknown }> } }).snapshots?.prices?.[34]?.unit;
      const carbideHeld = Number((p as { snapshots?: { stock?: Record<number, Record<number, number>> } }).snapshots?.stock?.[JITA]?.[CARBIDE] ?? 0);
      const total = cost34.on ? Number(unit34 ?? 0) : 200000 + (stockFree.on ? (100 - Math.min(100, carbideHeld)) * 1000 : 0);
      // The buy cost of the reaction follows the live price the wizard sent (10 units of Carbide, price in hundredths); 13000 without one.
      const px = (p as { snapshots?: { prices?: Record<number, { unit?: unknown }> } }).snapshots?.prices?.[CARBIDE]?.unit;
      const carbideBuy = px === undefined ? 13000 : Number(px) * 10;
      // A real engine gives every node a demand; a node nobody needs folds away, so the stub's nodes need something unless a test says otherwise.
      const cover = (n: { key: string }): Record<string, unknown> => ({
        demand: n.key.startsWith('z') ? 0 : 100,
        ...(nodeCover[n.key] !== undefined ? nodeCover[n.key]! : {}),
        ...(stockFree.on && n.key === 'c' ? { demand: 100, stock: Math.min(100, carbideHeld) } : {}),
        ...(splitBias.on && n.key === 'b' ? { buildCost: 40000 - Number(((p.decisions ?? {}) as { b?: { buyQuantity?: number } }).b?.buyQuantity ?? 0) } : {}),
      });
      // A blocked node has no job: the test names the job keys the engine would have dropped.
      for (let i = jobs.length - 1; i >= 0; i--) if (planGate.drop.includes(jobs[i]!.id)) jobs.splice(i, 1);
      const nodes = [
        { key: 'a', typeId: AVATAR, kind: 'manufacturing', activity: 1, depth: 0, stage: 'hull-assembly', buildCost: 150000, buyCost: null },
        { key: 'b', typeId: ENGINE, kind: 'manufacturing', activity: 1, depth: 1, stage: 'capital-components', buildCost: 40000, buyCost: 50000 },
        { key: 'c', typeId: CARBIDE, kind: 'reaction', activity: 11, depth: 2, stage: 'reactions', buildCost: 10000, buyCost: carbideBuy },
        { key: 'd', typeId: 34, kind: 'buy', activity: 0, depth: 3, buildCost: null, buyCost: 5000 },
      ].filter((n) => !(dropUnder.on && n.key === 'c' && bought.has('b'))).filter((n) => !(dropBelow.when !== null && bought.has(dropBelow.when) && dropBelow.keys.includes(n.key))).concat(Array.from({ length: extraMany.n }, (_, i) => ({ key: `x${i}`, typeId: ENGINE, kind: 'manufacturing', activity: 1, depth: 1, buildCost: 30000, buyCost: 35000 }) as never)).concat(splitComp.on ? [{ key: 'b3', typeId: 21011, kind: 'manufacturing', activity: 1, depth: 1, stage: 'capital-components', buildCost: 30000, buyCost: 35000 } as never] : []).concat(Array.from({ length: zeroMany.n }, (_, i) => ({ key: `z${i}`, typeId: 800000 + i, kind: 'buy', activity: 0, depth: 1, buildCost: null, buyCost: 100 }) as never)).concat(bulkNodes()).concat(tailNodes as never[]).concat(extraComp.on ? [{ key: 'b2', typeId: ENGINE, kind: 'manufacturing', activity: 1, depth: 1, buildCost: 30000, buyCost: 35000 } as never] : []).concat(extraNode.t !== null && p.pi !== undefined ? [{ key: 'pi', typeId: extraNode.t, kind: 'buy', activity: 0, depth: 3, buildCost: null, buyCost: 1 } as never] : []).map((n) => ({ ...n, ...cover(n) }));
      // As the engine: a bought row costs its price and saves its Build cost; one below a bought row the plan leaves out changes nothing.
      const decs = (p.decisions ?? {}) as Record<string, { choice?: string }>;
      const swapped = cost34.on ? 0 : nodes.reduce((x, n) => x + (decs[n.key]?.choice === 'buy' && n.buildCost !== null && n.buyCost !== null && !(n.key === 'c' && gone) && !(n.key === 'b2' && evenB2.on) ? Number(n.buyCost) - Number(n.buildCost) : 0), 0);
      return {
        nodes: nodes.map((n) => ({ ...n, jobIds: jobs.some((j) => j.id === n.key) ? [n.key] : [] })).map((n) => (bought.has(n.key) && n.kind !== 'buy' ? { ...n, key: `${n.key}:0`, kind: 'leaf', activity: 0, rebuildKey: n.key } : n)),
        criticalPath: jobs.filter((j) => j.id === 'c' || j.id === 'b' || j.id === 'a').map((j) => j.id),
        jobs: jobs.map((j) => (jobInputs[j.id] !== undefined ? { ...j, inputs: jobInputs[j.id] } : j)), totals: { incomplete: planGate.incomplete, cost: { total: total + swapped, fees: 3000 }, jobs: jobs.length, manufacturingRuns: 2, reactionRuns: 1 }, warnings: [...planGate.warnings, ...limitWarn], buyList: planGate.buy,
      };
    },
    /**
     * Assist on the plan above: Carbide (node key) to Main 2 h in, a day sooner; Avatar (job id) to Alt, an hour sooner. A target the input already
     * pins is not proposed again.
     */
    async assist(p: Record<string, unknown>) {
      calls.push({ op: 'assist', p: structuredClone(p) });
      return { finish: 0, finishAll: 0, finishSingle: 0, finishChange: 0, proposals: [], unplaced: [], warnings: [] };
    },
    async catalog() {
      return { structures: [], filters: [{ id: 1, name: 'Capital ships', groups: hullByProduct.on ? [] : [30], categories: [] }, { id: 2, name: 'Capital components', groups: [913], categories: [] },
        { id: 3, name: 'Reactions', groups: [429], categories: [] }, { id: 4, name: 'Capital shield parts', groups: [914], categories: [] }] };
    },
    async facilityTerms(req: { filterId?: number; productTypeId?: number; activity: number; facility: { structureTypeId: number } }) {
      calls.push({ op: 'terms', p: req });
      const t = TERMS[req.facility.structureTypeId]!;
      const group = req.productTypeId !== undefined ? ITEMS.find((i) => i.typeId === req.productTypeId)!.group : req.filterId === 1 ? 30 : req.filterId === 2 ? 913 : req.filterId === 4 ? 914 : 429;
      const m = req.activity === 11 && t.reactionM !== undefined ? t.reactionM : t.m;
      const block = (f: number) => ({ structureE4: f, securityE4: 10000, rigs: [], rigOverlap: 'multiply', rigFactorsE10: [] });
      const row: TermsRow = { groupId: group, typeId: 0, material: block(m), time: block(t.t), canBuild: (group !== 30 && group !== 914) || t.hull, warnings: [] };
      return { rows: [row] };
    },
  };
  return c;
}

const profile = (id: string, label: string, structureTypeId: number, over: Partial<FacilityProfile> = {}): FacilityProfile =>
  ({ id, label, kind: 'structure', structureTypeId, systemId: SYSTEM, security: 'null', rigTypeIds: [], source: {}, ...over });
const SOT = profile('01900000-1111-7111-8111-111111111111', 'Sotiyo Forge', SOTIYO);
const AZB = profile('01900000-2222-7222-8222-222222222222', 'Azbel Alpha', AZBEL);

interface RigOpts {
  profiles?: FacilityProfile[]; assets?: (a: FakeAssets) => void; characters?: Array<{ id: number; name: string }>;
  /** The draft the Store hands the wizard at mount. */
  draft?: WizardDraft | null;
  /** ESI skills per character; null is a missing scope, 'fail' a failing call without a code, `{ code }` a refusal with that code. */
  skills?: Record<number, EsiSkills | null | 'fail' | { code: string; message?: string } | { host: { code: string; message: string } }>;
  // `{ host }` is a refusal of the host's gateway, read through the real esiSkillsReader.
  /** Event-loop turns (setImmediate) a character's skills answer lags, to make the answers land in another order than they were asked. */
  skillLag?: (id: number) => number;
  /** The fee reads; a string is the error code of a failed read. */
  fees?: { adjusted: AdjustedPrices | string; indices: CostIndices | string };
  prices?: PriceCell[]; storeFull?: boolean; create?: (r: CreateRequest) => Promise<string | void>;
  /** A real Store over this storage serves the draft calls instead of the capture stub. */
  store?: Store;
  /** Every putDraft rejects with this (a full store). */
  putFails?: boolean; debounceMs?: number;
  /** Called after each clearDraft has run. */
  onClear?: () => void;
  /** A clock a test moves: `t` is now (ms). Absent: NOW. */
  clock?: { t: number };
  /** The Settings hub. Absent: the dep is not wired. */
  hub?: 'jita' | 'amarr';
  /** The engine's buy list. */
  buy?: Array<{ typeId: number; quantity: number }>;
  /** Dependencies laid over the rig's own. */
  extra?: Partial<WizardDeps>;
  /** The plugin store's settings and my market; absent, the store has no getSettings. A test may change the object later. */
  settings?: Settings; market?: MyMarket | null;
}
const NOW = Date.parse('2026-12-04T12:00:00Z');
const feeRead = <T,>(v: T | string): FeeRead<T> => (typeof v === 'string' ? { ok: false, error: { code: v, at: '' } } : { ok: true, data: v, fetchedAt: '', expiresAt: '' });
/** Demand and stock the fake engine puts on the chain's nodes, by node key; a test sets it and clears it in a finally. */
const nodeCover: Record<string, { demand: number; stock: number; buyCost?: number | null; buildCost?: number | null }> = {};
/** The inputs the fake engine puts on a job (by job id), as `jobs[].inputs` in a real plan. */
const jobInputs: Record<string, Array<{ typeId: number; quantity: number }>> = {};

function rig(o: RigOpts = {}) {
  (globalThis as { document: unknown }).document = doc;
  const fake = new FakeAssets();
  const hold: { p: Promise<void> | null } = { p: null };
  planGate.p = Promise.resolve(); planGate.incomplete = false; planGate.drop = []; planGate.warnings = []; planGate.buy = o.buy ?? [];
  o.assets?.(fake);
  const cl = client();
  const saved: FacilityProfile[] = [];
  const puts: WizardDraft[] = [];
  const clears: number[] = [];
  /** Flip mid-test: `full` refuses with store_full, `other` with a plain error; `clear` makes clearDraft fail. */
  const ctl: { fail: 'none' | 'full' | 'other' | 'clear' } = { fail: o.putFails === true ? 'full' : 'none' };
  const list = [...(o.profiles ?? [])];
  const store = {
    listFacilities: () => list.map((p) => structuredClone(p)),
    putFacility: async (p: FacilityProfile) => { saved.push(structuredClone(p)); const i = list.findIndex((x) => x.id === p.id); if (i >= 0) list[i] = p; else list.push(p); },
    getDraft: (): unknown => (o.store !== undefined ? o.store.getDraft() : o.draft ?? null),
    putDraft: async (d: WizardDraft) => { if (ctl.fail === 'full') throw new StoreError('store_full', 'full'); if (ctl.fail === 'other') throw new Error('disk gone'); puts.push(structuredClone(d)); if (o.store !== undefined) await o.store.putDraft(d); },
    ...(o.settings !== undefined ? { getSettings: (): Settings => o.settings!, getMarket: (): MyMarket | null => o.market ?? null } : {}),
    clearDraft: async () => { clears.push(1); if (ctl.fail === 'clear') throw new Error('disk gone'); if (o.store !== undefined) await o.store.clearDraft(); o.onClear?.(); },
  };
  const root = mount(doc.createElement('div')); root.setAttribute('id', 'in-root');
  const legal = doc.createElement('footer'); legal.setAttribute('data-t', 'fc-disclaimer'); root.append(legal);
  const cells = new Map((o.prices ?? []).map((c) => [c.typeId, c]));
  const signIns: Array<number | undefined> = [];
  const skillReads: number[] = [];
  const feeCalls: string[] = [];
  const deps: WizardDeps = {
    store, client: cl, assets: createAssetsSource({ call: (p) => (hold.p === null ? fake.call(p) : hold.p.then(() => fake.call(p))) }), clock: { now: () => o.clock?.t ?? NOW }, debounceMs: o.debounceMs ?? 0,
    prices: o.prices === undefined ? {} : { request: () => undefined, cell: (t: number) => cells.get(t) },
    characters: o.characters ?? [{ id: 90000001, name: 'Main' }],
    ...(o.skills !== undefined ? { esi: { skills: async (id: number) => {
      skillReads.push(id);
      const r = o.skills![id];
      if (o.skillLag !== undefined) for (let i = o.skillLag(id); i > 0; i--) await new Promise((res) => setImmediate(res));
      if (r === 'fail') throw new Error('esi down');
      if (r !== null && r !== undefined && 'host' in r) return esiSkillsReader({ get: async () => { throw Object.assign(new Error(r.host.message), { code: r.host.code }); } }, { now: () => 0 }).skills(id);
      if (r !== null && r !== undefined && 'code' in r) throw Object.assign(new Error(r.message ?? r.code), { code: r.code });
      return r ?? null;
    } } } : {}),
    ...(o.fees !== undefined ? { fees: {
      adjustedPrices: async () => { feeCalls.push('adjusted'); return feeRead(o.fees!.adjusted); },
      costIndices: async () => { feeCalls.push('indices'); return feeRead(o.fees!.indices); },
    } } : {}),
    signIn: (id?: number) => { signIns.push(id); },
    ...(o.hub !== undefined ? { hub: o.hub } : {}),
    ...(o.storeFull !== undefined ? { storeFull: () => o.storeFull! } : {}),
    ...(o.create !== undefined ? { create: o.create } : {}),
    ...o.extra,
  };
  const view = mountWizard(root as unknown as HTMLElement, deps);
  return { root, view, fake, cl, saved, puts, clears, hold, ctl, signIns, skillReads, feeCalls, deps };
}
const type = async (root: El, t: string, v: string): Promise<void> => { const i = one(root, t); i.value = v; i.fire('input', {}); await flush(); };
const click = async (e: El): Promise<void> => { e.fire('click', {}); await flush(); };
/** Ticks or unticks the pilot at index `i` on the Who card. */
const pick = async (root: El, i: number, on: boolean): Promise<void> => { const b = byT(root, 'pilot-pick')[i]!; b.checked = on; b.fire('change', {}); await flush(); };
const next = async (root: El): Promise<void> => click(one(root, 'next'));
const tags = (e: El, tag: string): El[] => e.all().filter((k) => k.tag === tag);
const cls = (e: El, c: string): El[] => e.all().filter((k) => k.hasClass(c));
const text = (e: El): string => e.textContent.replace(/\s+/g, ' ').trim();
const disabled = (e: El): boolean => e.getAttribute('disabled') !== null;

/** Pick the Avatar through the search box. */
/** When on, `pickAvatar` picks the Tech II hull instead. */
const techTwo = { on: false };
async function pickAvatar(r: ReturnType<typeof rig>): Promise<void> {
  const name = techTwo.on ? 'Zeta Tech' : 'Avatar';
  await type(r.root, 'target-search', name);
  await click(byT(r.root, 'target-row').find((x) => text(x).startsWith(name))!);
}

// ---- frame -----------------------------------------------------------------------------------------------------------------------------
test('frame: bar with Cancel, a seven-step stepper on step 1, no Back, Next disabled until a target is set, the disclaimer last', async () => {
  const r = rig();
  await r.view.ready;
  assert.deepEqual(byT(r.root, 'step').map((s) => text(s)), ['1What', '2Where', '3Blueprints', '4Stock', '5Who', '6Build or buy', '7Review']);
  assert.equal(byT(r.root, 'step').filter((s) => s.getAttribute('aria-current') === 'step').length, 1);
  assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '1');
  assert.equal(text(one(r.root, 'bar')), 'IndustryNew projectCancel');
  assert.equal(byT(r.root, 'back').length, 0);
  assert.ok(disabled(one(r.root, 'next')));
  assert.equal(text(tags(one(r.root, 'step-body'), 'h3')[0]!), 'What do you want to build?');
  assert.equal(r.root.kids[r.root.kids.length - 1]!.getAttribute('data-t'), 'fc-disclaimer');
});

// ---- step 1: What ----------------------------------------------------------------------------------------------------------------------
test('What: search lists buildable hulls with a blueprint hint from Assets; a click selects the row and enables Next', async () => {
  const r = rig({ assets: (a) => { a.blueprints = [blueprintRow(11568, 1)]; } });
  await r.view.ready;
  await type(r.root, 'target-search', 'a');
  const rows = byT(r.root, 'target-row');
  assert.deepEqual(rows.map((x) => text(x.querySelector('[data-t="bp-hint"]')!.parent!.kids[0]!)), rows.map((x) => text(x.kids[0]!)));
  const avatar = rows.find((x) => text(x).startsWith('Avatar'))!, rev = rows.find((x) => text(x).startsWith('Revelation'))!;
  assert.equal(text(avatar.querySelector('[data-t="bp-hint"]')!), 'blueprint owned, ME 10 / TE 20');
  assert.equal(text(rev.querySelector('[data-t="bp-hint"]')!), 'blueprint not in your assets');
  assert.ok(r.cl.calls.some((c) => c.op === 'search' && (c.p as { kind: string }).kind === 'buildable'), 'the picker searches buildable types');
  assert.ok(disabled(one(r.root, 'next')));
  await click(avatar);
  assert.equal(byT(r.root, 'target-row').find((x) => text(x).startsWith('Avatar'))!.getAttribute('aria-selected'), 'true');
  assert.ok(!disabled(one(r.root, 'next')));
  assert.deepEqual(r.view.snapshot().input.targets, [{ typeId: AVATAR, quantity: 1, goal: 'build' }]);
});

test('What: the hint says "ME/TE unknown" for a blueprint Assets lists without levels, and "blueprint status unknown" when Assets cannot answer', async () => {
  const a = rig({ assets: (f) => { f.blueprints = [blueprintRow(11568, 1, { me: null, te: null })]; } });
  await a.view.ready; await type(a.root, 'target-search', 'Avatar');
  assert.equal(text(one(a.root, 'bp-hint')), 'blueprint owned, ME/TE unknown');
  const b = rig({ assets: (f) => { f.shareIndustry = false; } });
  await b.view.ready; await type(b.root, 'target-search', 'Avatar');
  assert.equal(text(one(b.root, 'bp-hint')), 'blueprint status unknown');
});

test('What: quantity must be a whole number from 1 to 10^12; an error marks the field and blocks Next', async () => {
  const r = rig();
  await r.view.ready; await pickAvatar(r);
  for (const [v, msg] of [['0', 'Quantity must be at least 1.'], ['', 'Quantity must be at least 1.'], ['2.5', 'Quantity must be a whole number.'], ['1000000000001', 'Quantity must be at most 1,000,000,000,000.']] as const) {
    await type(r.root, 'qty', v);
    assert.equal(one(r.root, 'qty').getAttribute('aria-invalid'), 'true', v);
    assert.equal(text(one(r.root, 'msg-error')), msg, v);
    assert.ok(disabled(one(r.root, 'next')), v);
  }
  await type(r.root, 'qty', '1,000');
  assert.equal(one(r.root, 'qty').getAttribute('aria-invalid'), null);
  assert.equal(byT(r.root, 'msg-error').length, 0);
  assert.ok(!disabled(one(r.root, 'next')));
  assert.equal((r.view.snapshot().input.targets as Array<{ quantity: number }>)[0]!.quantity, 1000);
});

test('What: the goal toggle switches Build and Keep in stock; the draft carries the goal', async () => {
  const r = rig();
  await r.view.ready; await pickAvatar(r);
  const buttons = (): El[] => tags(one(r.root, 'goal-toggle'), 'button');
  assert.deepEqual(buttons().map((b) => [text(b), b.getAttribute('aria-pressed')]), [['Build', 'true'], ['Keep in stock', 'false']]);
  await click(buttons()[1]!);
  assert.deepEqual(buttons().map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
  assert.equal((r.view.snapshot().input.targets as Array<{ goal: string }>)[0]!.goal, 'keep');
  await click(buttons()[0]!);
  assert.equal((r.view.snapshot().input.targets as Array<{ goal: string }>)[0]!.goal, 'build');
});

test('What: the supercapital note shows for a titan or supercarrier and not for a battleship or a cruiser', async () => {
  const r = rig();
  await r.view.ready;
  assert.equal(byT(r.root, 'rule-note').length, 0, 'nothing picked');
  await pickAvatar(r);
  assert.match(text(one(r.root, 'rule-note')), /^Titans and other supercapitals need a Sotiyo with Standup Supercapital Shipyard I/);
  await type(r.root, 'target-search', 'Ishtar');
  await click(byT(r.root, 'target-row')[0]!);
  assert.equal(byT(r.root, 'rule-note').length, 0);
  await type(r.root, 'target-search', 'Nyx');
  await click(byT(r.root, 'target-row')[0]!);
  assert.equal(byT(r.root, 'rule-note').length, 1, 'a supercarrier too');
});

test('What: a multibuy paste becomes rows with their blueprint state and the plan targets; the format toggle starts on Multibuy', async () => {
  const r = rig({ assets: (a) => { a.blueprints = [blueprintRow(11568, 1), blueprintRow(12006, 1)]; } });
  await r.view.ready;
  assert.deepEqual(tags(one(r.root, 'paste-format'), 'button').map((b) => [text(b), b.getAttribute('aria-pressed')]), [['Multibuy', 'true'], ['EFT', 'false']]);
  await type(r.root, 'paste-input', 'Avatar 1\nNyx\t2\nIshtar x 10');
  assert.deepEqual(byT(r.root, 'paste-row').map((x) => [x.getAttribute('data-id'), text(x)]),
    [['p0', 'Avatar × 1 · blueprint owned'], ['p1', 'Nyx × 2 · blueprint not owned'], ['p2', 'Ishtar × 10 · blueprint owned']]);
  assert.ok(!disabled(one(r.root, 'next')));
  assert.deepEqual(r.view.snapshot().input.targets, [
    { typeId: AVATAR, quantity: 1, goal: 'build' }, { typeId: NYX, quantity: 2, goal: 'build' }, { typeId: ISHTAR, quantity: 10, goal: 'build' }]);
});

test('What: an invalid paste names each bad line, shows no target and blocks Next', async () => {
  const r = rig();
  await r.view.ready;
  await type(r.root, 'paste-input', 'Avatar 1\nBogus Hull 3\nnonsense\nNyx 0');
  assert.deepEqual(byT(r.root, 'paste-row').map((x) => text(x)), ['Avatar × 1 · blueprint not owned', 'Bogus Hull × 3 · not a buildable item', 'nonsense · cannot read the line', 'Nyx × 0 · quantity must be at least 1']);
  assert.match(text(one(r.root, 'msg-error')), /^3 lines cannot be used: 2, 3, 4\./);
  assert.ok(disabled(one(r.root, 'next')));
  assert.equal(r.view.snapshot().input.targets, undefined);
  await type(r.root, 'paste-input', '');
  assert.equal(byT(r.root, 'paste-row').length, 0);
  assert.equal(byT(r.root, 'msg-error').length, 0);
});

test('What: the EFT format reads the hull from the header line only', async () => {
  const r = rig();
  await r.view.ready;
  await click(tags(one(r.root, 'paste-format'), 'button')[1]!);
  await type(r.root, 'paste-input', '[Ishtar, my fit]\nDrone Link Augmentor I\n\nHobgoblin II x5');
  assert.deepEqual(byT(r.root, 'paste-row').map((x) => text(x)), ['Ishtar × 1 · blueprint not owned']);
  assert.deepEqual(r.view.snapshot().input.targets, [{ typeId: ISHTAR, quantity: 1, goal: 'build' }]);
});

// ---- step 2: Where ---------------------------------------------------------------------------------------------------------------------
async function toWhere(r: ReturnType<typeof rig>): Promise<void> { await r.view.ready; await pickAvatar(r); await next(r.root); }

test('Where: one row per job group of the plan tree, the best facility first, its bonuses, and the Can build check', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  await toWhere(r);
  assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '2');
  assert.equal(text(tags(one(r.root, 'step-body'), 'h3')[0]!), 'Where do you build?');
  const rows = byT(r.root, 'facility-pick');
  assert.deepEqual(rows.map((x) => text(cls(x, 'in-name')[0]!)), ['Reactions', 'Capital components', 'Hull assembly']);
  assert.deepEqual(rows.map((x) => x.getAttribute('data-id')), ['g0', 'g1', 'g2']);
  const fac = (x: El): string => text(cls(x, 'in-dim')[0]!);
  assert.deepEqual(rows.map(fac), ['Azbel Alpha ▾', 'Sotiyo Forge ▾', 'Sotiyo Forge ▾'], 'ranked by material, then time, then label; reactions go to the better Azbel');
  const row = (m: number, t: number): TermsRow => ({ groupId: 0, typeId: 0, canBuild: true, warnings: [],
    material: { structureE4: m, securityE4: 10000, rigs: [], rigOverlap: 'multiply', rigFactorsE10: [] }, time: { structureE4: t, securityE4: 10000, rigs: [], rigOverlap: 'multiply', rigFactorsE10: [] } });
  assert.equal(text(rows[2]!.querySelector('[data-t="mat-bonus"]')!), bonusCells(row(9900, 7500)).material);
  assert.equal(text(rows[2]!.querySelector('[data-t="time-bonus"]')!), bonusCells(row(9900, 7500)).time);
  assert.match(text(rows[2]!.querySelector('[data-t="mat-bonus"]')!), /1\.0%$/);
  assert.deepEqual(rows.map((x) => { const c = x.querySelector('[data-t="can-build"]')!; return [text(c), c.getAttribute('data-s')]; }), Array(3).fill(['Can build', 'done']));
  assert.ok(!disabled(one(r.root, 'next')));
  assert.equal(byT(r.root, 'facility-form').length, 0);
  assert.equal(byT(r.root, 'facility-add').length, 1);
  const g = r.view.snapshot().picks.groupProfiles;
  assert.deepEqual(g, { 'activity:11': AZB.id, 'group:913': SOT.id, 'group:30': SOT.id });
  assert.deepEqual((r.view.snapshot().input as { assign?: unknown }).assign, g);
});

test('Where: a click on the facility name takes the next profile; the row and the draft follow', async () => {
  const r = rig({ profiles: [SOT, AZB] });
  await toWhere(r);
  const hull = (): El => byT(r.root, 'facility-pick')[2]!;
  assert.equal(text(cls(hull(), 'in-dim')[0]!), 'Sotiyo Forge ▾');
  await click(cls(hull(), 'in-dim')[0]!);
  assert.equal(text(cls(hull(), 'in-dim')[0]!), 'Azbel Alpha ▾');
  assert.equal(r.view.snapshot().picks.groupProfiles['group:30'], AZB.id);
  assert.equal(text(hull().querySelector('[data-t="can-build"]')!), 'Cannot build');
});

test('Where: a picked facility that cannot build blocks Next, says why and offers Edit facility, while another place in the pool can', async () => {
  const r = rig({ profiles: [SOT, AZB] });
  await toWhere(r);
  await click(cls(byT(r.root, 'facility-pick')[2]!, 'in-dim')[0]!);
  const rows = byT(r.root, 'facility-pick');
  assert.deepEqual(rows.map((x) => x.querySelector('[data-t="can-build"]')!.getAttribute('data-s')), ['done', 'done', 'blocked']);
  assert.equal(text(rows[2]!.querySelector('[data-t="can-build"]')!), 'Cannot build');
  assert.ok(disabled(one(r.root, 'next')));
  const m = one(r.root, 'msg-error');
  assert.equal(m.getAttribute('data-k'), 'error');
  assert.match(text(m), /^Azbel Alpha cannot build Hull assembly/);
  await click(m.querySelector('[data-t="edit-facility"]')!);
  assert.equal(byT(r.root, 'facility-form').length, 1, 'Edit facility opens the editor for that row');
});

// No catalog filter lists the titan group, so the hull row's terms are asked by product.
test('Where (IND-REVIEW F1-B): a hull no filter lists is asked by product; with only an Azbel the row says Cannot build and Where warns, Next stays on', async () => {
  hullByProduct.on = true;
  try {
    const r = rig({ profiles: [AZB] });
    await toWhere(r);
    const asked = (r.cl.calls.filter((x) => x.op === 'terms').map((x) => x.p) as Array<{ productTypeId?: number; filterId?: number }>).filter((x) => x.productTypeId !== undefined);
    assert.deepEqual(asked.map((x) => x.productTypeId), [AVATAR], 'one request by product, for the first type of the hull group');
    assert.ok(asked.every((x) => x.filterId === undefined), 'a product request carries no filterId');
    const rows = byT(r.root, 'facility-pick');
    assert.equal(text(rows[2]!.querySelector('[data-t="can-build"]')!), 'Cannot build');
    const w = one(r.root, 'where-warning');
    assert.equal(w.getAttribute('data-k'), 'warn');
    assert.equal(text(w), 'None of your places can build Hull assemblyA titan or supercarrier needs a Sotiyo in null security space. Add one in Facilities, or go on: the plan leaves Hull assembly blocked.');
    assert.equal(byT(r.root, 'msg-error').length, 0, 'a warning, not an error');
    assert.ok(!disabled(one(r.root, 'next')), 'Where lets the player go on');
  } finally { hullByProduct.on = false; }
});

test('Where (IND-REVIEW F1-B): a null-sec Sotiyo in the pool is picked for the hull by default and there is no warning', async () => {
  hullByProduct.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toWhere(r);
    assert.equal(r.view.snapshot().picks.groupProfiles['group:30'], SOT.id);
    assert.equal(text(byT(r.root, 'facility-pick')[2]!.querySelector('[data-t="can-build"]')!), 'Can build');
    assert.equal(byT(r.root, 'where-warning').length, 0);
    assert.ok(!disabled(one(r.root, 'next')));
  } finally { hullByProduct.on = false; }
});

test('Where (IND-REVIEW F1-B): when a place in the pool can build and the picked one cannot, the error and the block stay', async () => {
  hullByProduct.on = true;
  try {
    const r = rig({ profiles: [SOT, AZB] });
    await toWhere(r);
    await click(cls(byT(r.root, 'facility-pick')[2]!, 'in-dim')[0]!);
    assert.match(text(one(r.root, 'msg-error')), /^Azbel Alpha cannot build Hull assembly/);
    assert.equal(byT(r.root, 'where-warning').length, 0);
    assert.ok(disabled(one(r.root, 'next')));
  } finally { hullByProduct.on = false; }
});

test('Where: two profiles of one system that set different cost indices give the named D11 refusal and block Next', async () => {
  const r = rig({ profiles: [{ ...SOT, costIndexE4: { 1: 410 } }, { ...AZB, costIndexE4: { 1: 360 } }] });
  await toWhere(r);
  const m = one(r.root, 'index-clash');
  assert.equal(m.getAttribute('data-k'), 'error');
  assert.match(text(m), /Two profiles disagree on the cost index/);
  assert.match(text(m), /Sotiyo Forge/); assert.match(text(m), /Azbel Alpha/); assert.match(text(m), /4\.1% and 3\.6%|3\.6% and 4\.1%/);
  assert.ok(disabled(one(r.root, 'next')));
  const fine = rig({ profiles: [{ ...SOT, costIndexE4: { 1: 410 } }, { ...AZB, costIndexE4: { 1: 410 } }] });
  await toWhere(fine);
  assert.equal(byT(fine.root, 'index-clash').length, 0);
  assert.ok(!disabled(one(fine.root, 'next')));
});

test('Where: Edit opens the inline editor with the profile name; Save keeps the new label through the Store, Cancel changes nothing', async () => {
  const r = rig({ profiles: [SOT] });
  await toWhere(r);
  const edit = byT(r.root, 'facility-edit')[2]!;
  assert.equal(edit.getAttribute('data-id'), 'g2');
  await click(edit);
  const form = one(r.root, 'facility-form');
  assert.deepEqual(tags(form, 'input').map((i) => i.getAttribute('aria-label')), ['Facility name', 'Material bonus', 'Time bonus']);
  assert.equal(tags(form, 'input')[0]!.value, 'Sotiyo Forge');
  await click(one(r.root, 'facility-cancel'));
  assert.equal(byT(r.root, 'facility-form').length, 0);
  assert.equal(r.saved.length, 0);
  await click(byT(r.root, 'facility-edit')[2]!);
  const name = tags(one(r.root, 'facility-form'), 'input')[0]!;
  name.value = 'Sotiyo Prime'; name.fire('input', {});
  await click(one(r.root, 'facility-save'));
  assert.equal(r.saved.length, 1);
  assert.equal(r.saved[0]!.label, 'Sotiyo Prime');
  assert.equal(r.saved[0]!.id, SOT.id);
  assert.equal(byT(r.root, 'facility-form').length, 0);
  assert.equal(text(cls(byT(r.root, 'facility-pick')[2]!, 'in-dim')[0]!), 'Sotiyo Prime ▾');
});

test('Where: Add a facility opens an empty editor; Save adds a copy of the first profile under the new name; an empty name is refused', async () => {
  const r = rig({ profiles: [SOT] });
  await toWhere(r);
  await click(one(r.root, 'facility-add'));
  assert.equal(tags(one(r.root, 'facility-form'), 'input')[0]!.value, '');
  await click(one(r.root, 'facility-save'));
  assert.equal(r.saved.length, 0);
  assert.equal(text(one(r.root, 'msg-error')), 'Name the facility.');
  const name = tags(one(r.root, 'facility-form'), 'input')[0]!;
  name.value = 'Second Sotiyo'; name.fire('input', {});
  await click(one(r.root, 'facility-save'));
  assert.equal(r.saved.length, 1);
  assert.equal(r.saved[0]!.label, 'Second Sotiyo');
  assert.notEqual(r.saved[0]!.id, SOT.id);
  assert.equal(r.saved[0]!.structureTypeId, SOTIYO);
});

test('Where: without a profile the rows name the default facility, show no check and do not block Next', async () => {
  const r = rig();
  await toWhere(r);
  const rows = byT(r.root, 'facility-pick');
  assert.equal(rows.length, 3);
  assert.equal(text(cls(rows[0]!, 'in-dim')[0]!), 'Default facility');
  assert.equal(byT(r.root, 'can-build').length, 0);
  assert.ok(!disabled(one(r.root, 'next')));
});

test('Back returns to the step before, with its picks kept; the stepper marks the done steps', async () => {
  const r = rig({ profiles: [SOT] });
  await toWhere(r);
  assert.deepEqual(byT(r.root, 'step').map((s) => s.getAttribute('data-done')), ['1', null, null, null, null, null, null]);
  await click(one(r.root, 'back'));
  assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '1');
  assert.equal(byT(r.root, 'target-row').find((x) => x.getAttribute('aria-selected') === 'true')!.kids[0]!.textContent, 'Avatar');
});

// ---- step 3: Blueprints ----------------------------------------------------------------------------------------------------------------
async function toBlueprints(r: ReturnType<typeof rig>): Promise<void> { await toWhere(r); await next(r.root); }
const levelsOf = (x: El): El => cls(x, 'in-mono')[0]!;
const src = (x: El): El => x.querySelector('[data-t="bp-source"]')!;

test('Blueprints: one row per blueprint the plan uses; owned ones show Owned and their ME / TE', async () => {
  const r = rig({ profiles: [SOT], assets: (a) => { a.blueprints = [blueprintRow(11568, 1, { me: 8, te: 16 }), blueprintRow(21010, 1), blueprintRow(46166, 1, { me: 0, te: 0 })]; } });
  await toBlueprints(r);
  assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '3');
  assert.equal(text(tags(one(r.root, 'step-body'), 'h3')[0]!), 'Blueprints');
  const rows = byT(r.root, 'bp-row');
  assert.deepEqual(rows.map((x) => x.getAttribute('data-id')), ['b0', 'b1', 'b2']);
  assert.deepEqual(rows.map((x) => text(cls(x, 'in-name')[0]!)), ['Avatar Blueprint', 'Capital Propulsion Engine Blueprint', 'Titanium Carbide Reaction Formula']);
  assert.deepEqual(rows.map((x) => [text(src(x)), src(x).getAttribute('data-s')]), Array(3).fill(['Owned', 'owned']));
  assert.deepEqual(rows.slice(0, 2).map((x) => [text(x.querySelector('[data-t="bp-me"]')!), text(x.querySelector('[data-t="bp-te"]')!)]), [['8', '16'], ['10', '20']]);
  // A reaction formula has no ME or TE: a dash (board frame 40), no inputs.
  assert.equal(byT(rows[2]!, 'bp-me').length + byT(rows[2]!, 'bp-te').length, 0);
  assert.equal(text(one(rows[2]!, 'bp-none')), '—');
  assert.equal(one(rows[2]!, 'bp-none').getAttribute('aria-label'), 'A formula has no ME or TE');
  assert.deepEqual(rows.map((x) => text(one(x, 'bp-owned'))), ['—', '—', '—'], 'an owned row has nothing to decide');
  assert.deepEqual(rows.map((x) => x.getAttribute('class')), Array(3).fill('in-cols in-w12 in-row'));
  assert.equal(rows[0].parent!.kids[0]!.getAttribute('class'), 'in-cols in-w12 in-head');
  assert.equal(byT(r.root, 'bp-missing-note').length + byT(r.root, 'buy-all-missing').length, 0, 'nothing is missing: no note, no bulk button');
  assert.equal(rows[0]!.querySelector('[data-t="bp-me"]')!.tag, 'span');
  assert.equal(byT(r.root, 'assumed-chip').length, 0);
  assert.equal(byT(r.root, 'review-warning').length, 0);
  assert.ok(!disabled(one(r.root, 'next')));
  const bpCalls = r.fake.calls.filter((c) => c.method === 'blueprints' && ((c.params as { typeIds?: number[] }).typeIds ?? []).length === 3);
  assert.equal(bpCalls.length, 1, 'one Assets call for the whole list');
  assert.deepEqual((bpCalls[0]!.params as { typeIds: number[] }).typeIds, [11568, 21010, 46166]);
});

test('Blueprints: copies of different levels at a ticked place show the range the jobs run at, copies elsewhere the lowest', async () => {
  const copyOf = (typeId: number, placeId: number, me: number, te: number, itemKey: string) => blueprintRow(typeId, placeId, { kind: 'copy', runs: 5, me, te, itemKey });
  const r = rig({ profiles: [SOT], assets: (a) => {
    places(a);
    a.blueprints = [copyOf(11568, JITA, 2, 4, 'a'), copyOf(11568, JITA, 8, 16, 'b'), copyOf(21010, 1, 4, 8, 'c'), copyOf(21010, 1, 6, 10, 'd'), blueprintRow(46166, JITA)];
  } });
  await toBlueprints(r);
  const shown = (): string[][] => byT(r.root, 'bp-row').slice(0, 2).map((x) => [text(one(x, 'bp-me')), text(one(x, 'bp-te'))]);
  assert.deepEqual(shown(), [['2', '4'], ['4', '8']], 'no place is ticked yet: the level every copy reaches, which the plan uses');
  await next(r.root);
  await tick(r, 'p0');
  await click(one(r.root, 'back'));
  assert.deepEqual(shown(), [['2 to 8', '4 to 16'], ['4', '8']], 'each ticked copy runs at its own level');
  assert.equal(r.view.snapshot().input.blueprints?.['11568'], undefined, 'and no single level is sent for them');
});

test('Blueprints: a missing blueprint is assumed (chip, ME and TE inputs, a warning naming it); the values go to the draft as assumed', async () => {
  const r = rig({ assets: (a) => { a.blueprints = [blueprintRow(11568, 1)]; } });
  await toBlueprints(r);
  const rows = byT(r.root, 'bp-row');
  const miss = rows[1]!;
  assert.equal(src(miss).getAttribute('data-s'), 'missing');
  assert.equal(text(one(miss, 'assumed-chip')), 'Not in your assets');
  assert.equal(one(miss, 'assumed-chip').getAttribute('data-s'), 'warn');
  const [me, te] = [one(miss, 'bp-me'), one(miss, 'bp-te')];
  assert.equal(me.tag, 'input'); assert.equal(me.getAttribute('aria-label'), 'Assumed ME'); assert.equal(te.getAttribute('aria-label'), 'Assumed TE');
  assert.equal(byT(r.root, 'review-warning').length, 0, 'no message per missing blueprint any more');
  assert.equal(text(cls(levelsOf(miss), 'in-dim')[0]!), 'assumed');
  const note = one(r.root, 'bp-missing-note');
  assert.equal(note.tag, 'p'); assert.equal(note.getAttribute('class'), 'in-note'); assert.equal(note.getAttribute('data-k'), 'warn');
  assert.equal(text(note), '2 blueprints are not in your assets. Industry plans a blueprint at ME 10 and TE 20 unless you enter other levels (marked assumed); a formula has no ME or TE. Choose Buy to buy the item instead of building it.');
  assert.equal(byT(r.root, 'bp-missing-note').length, 1, 'ONE note');
  assert.equal(r.view.snapshot().input.blueprints?.['21010']?.assumed, true);
  me.value = '8'; me.fire('input', {}); te.value = '16'; te.fire('input', {});
  await flush();
  assert.deepEqual(r.view.snapshot().input.blueprints?.['21010'], { me: 8, te: 16, runs: 0, assumed: true });
  assert.equal(r.view.snapshot().input.blueprints?.['11568'], undefined, 'an owned blueprint is not an assumption');
  me.value = '11'; me.fire('input', {}); await flush();
  assert.equal(me.getAttribute('aria-invalid'), 'true');
  assert.ok(disabled(one(r.root, 'next')), 'ME is 0 to 10');
  me.value = '10'; me.fire('input', {}); await flush();
  assert.ok(!disabled(one(r.root, 'next')));
  te.value = '21'; te.fire('input', {}); await flush();
  assert.equal(te.getAttribute('aria-invalid'), 'true', 'TE is 0 to 20');
});

test('Blueprints: an assumed original defaults to ME 10 / TE 20, an owned one keeps its levels, and an edit of the default persists', async () => {
  const r = rig({ assets: (a) => { a.blueprints = [blueprintRow(11568, 1, { me: 3, te: 6 })]; } });
  await toBlueprints(r);
  const miss = byT(r.root, 'bp-row')[1]!;
  assert.deepEqual([one(miss, 'bp-me').value, one(miss, 'bp-te').value], ['10', '20']);
  assert.deepEqual(r.view.snapshot().input.blueprints?.['21010'], { me: 10, te: 20, runs: 0, assumed: true });
  assert.equal(r.view.snapshot().input.blueprints?.['11568'], undefined, 'the owned original keeps the levels it has');
  assert.ok(text(r.root).includes('Industry plans a blueprint at ME 10 and TE 20 unless you enter other levels (marked assumed)'), 'the step note names the default levels');
  const owned = byT(r.root, 'bp-row')[0]!;
  assert.deepEqual([text(one(owned, 'bp-me')), text(one(owned, 'bp-te'))], ['3', '6']);
  const me = one(miss, 'bp-me');
  me.value = '7'; me.fire('input', {}); await flush();
  assert.equal(r.view.snapshot().input.blueprints?.['21010']?.me, 7);
  // Leaving the step and coming back keeps the edit.
  await click(one(r.root, 'back')); await next(r.root);
  assert.equal(one(byT(r.root, 'bp-row')[1]!, 'bp-me').value, '7');
});

test('Blueprints: a reaction formula you do not own has the missing chip, a dash instead of ME and TE, and sends no levels', async () => {
  const r = rig({ assets: (a) => { a.blueprints = [blueprintRow(11568, 1), blueprintRow(21010, 1)]; } });
  await toBlueprints(r);
  const form = byT(r.root, 'bp-row')[2]!;
  assert.equal(text(one(src(form), 'assumed-chip')), 'Not in your assets');
  assert.equal(byT(form, 'bp-me').length + byT(form, 'bp-te').length, 0);
  assert.equal(text(one(form, 'bp-none')), '—');
  assert.equal(byT(form, 'decision-toggle').length, 1, 'a missing formula can still be bought');
  assert.equal(r.view.snapshot().input.blueprints?.['46166'], undefined, 'nothing is sent for the formula');
  assert.ok(!disabled(one(r.root, 'next')));
});

// ---- A reaction formula the player's corporation owns is not one to buy, where the player shares corporation data with Industry.
test('Corporation formula (KI-31): shared, it counts as owned in Blueprints and in the total; not shared or none, everything is as before', async () => {
  const corp = (typeId: number): ReturnType<typeof blueprintRow> => blueprintRow(typeId, JITA, { holder: 'corp', ownerKey: 'corp-98000001', me: 3, te: 4, itemKey: 'b9' });
  const walk = async (set: (a: FakeAssets) => void) => {
    let sent: CreateRequest | null = null;
    let calls: FakeAssets | null = null;
    const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE_FORMULA, 5_000_000)], create: async (q) => { sent = q; },
      assets: (a) => { calls = a; a.blueprints = [blueprintRow(11568, JITA), corp(CARBIDE_FORMULA), corp(21010)]; set(a); } });
    await toBlueprints(r);
    const rows = byT(r.root, 'bp-row').map((x) => text(src(x)));
    await next(r.root); await flush();
    await next(r.root); await flush();
    await next(r.root); await flush();
    const pay = text(one(r.root, 'you-pay'));
    await next(r.root); await flush();
    const checks = byT(r.root, 'review-check').map(text);
    await click(one(r.root, 'create')); await flush();
    const plans = r.cl.calls.filter((c) => c.op === 'plan').map((c) => c.p as { snapshots?: Record<string, unknown> });
    r.view.dispose();
    return { rows, pay, checks, formulas: sent!.formulas, input: sent!.input, last: { ...plans.at(-1)!, snapshots: { ...plans.at(-1)!.snapshots, prices: null } }, calls: calls!.calls.filter((c) => c.method === 'blueprints') };
  };
  const shared = await walk((a) => { a.shareCorp = true; });
  assert.deepEqual(shared.formulas, [], 'Create is told of no formula to buy');
  assert.equal(shared.rows[2], 'Owned');
  assert.equal(shared.rows[1], 'Not in your assets', 'a corporation blueprint that is no formula stays an assumed one');
  assert.ok(!shared.checks.some((c) => /outside the places/.test(c) && /Formula|formula/.test(c)), shared.checks.join('|'));

  const off = await walk(() => undefined);
  const none = await walk((a) => { a.shareCorp = true; a.corpInScope = false; });
  for (const x of [off, none]) {
    assert.deepEqual(x.formulas!.map((f) => f.typeId), [CARBIDE_FORMULA]);
    assert.equal(x.rows[2], 'Not in your assets');
  }
  assert.notEqual(shared.pay, off.pay, 'You pay is lower by the formula');
  assert.deepEqual(shared.input.blueprints, off.input.blueprints, 'the levels sent do not change');
  assert.deepEqual(shared.last, off.last, 'the engine is asked the same question, but for the price of the formula');
  // Only the formulas are asked of the corporation; a corporation read that fails leaves the characters' answer standing.
  assert.deepEqual(shared.calls.filter((c) => (c.params as { holders?: string[] }).holders?.includes('corp')).map((c) => (c.params as { typeIds: number[] }).typeIds)[0], [CARBIDE_FORMULA]);
  const broken = await walk((a) => {
    a.shareCorp = true;
    const call = a.call;
    a.call = (p) => ((p.params as { holders?: string[] } | undefined)?.holders?.includes('corp') && p.method === 'blueprints' ? Promise.reject(new Error('query failed')) : call(p));
  });
  assert.deepEqual(broken.formulas!.map((f) => f.typeId), [CARBIDE_FORMULA]);
  assert.equal(broken.rows[0], 'Owned');
});

test('Blueprints: Buy all missing sets every missing row to Buy through the same decision keys, and Build puts one back', async () => {
  const r = rig({ assets: (a) => { a.blueprints = [blueprintRow(11568, 1, { me: 8, te: 16 })]; } });
  await toBlueprints(r);
  const note = one(r.root, 'bp-missing-note');
  const bulk = one(r.root, 'buy-all-missing');
  assert.equal(text(bulk), 'Buy all missing'); assert.equal(bulk.tag, 'button'); assert.equal(bulk.getAttribute('class'), 'in-btn');
  assert.equal(bulk.parent!.getAttribute('class'), 'in-wchips');
  assert.equal(note.parent!.kids.indexOf(bulk.parent!), note.parent!.kids.indexOf(note) + 1, 'the button line follows the note');
  const pressed = (): string[] => byT(r.root, 'decision-toggle').map((t) => tags(t, 'button').map((b) => b.getAttribute('aria-pressed')).join('/'));
  assert.deepEqual(byT(r.root, 'decision-toggle').map((t) => t.getAttribute('data-id')), ['21010', '46166']);
  assert.deepEqual(pressed(), ['true/false', 'true/false']);
  assert.equal(Object.keys(last(r).input.decisions ?? {}).length, 0);
  await click(bulk);
  await flush();
  assert.deepEqual(pressed(), ['false/true', 'false/true']);
  const d = last(r).input.decisions ?? {};
  assert.ok(Object.keys(d).length >= 2, 'every node of both blueprints is a Buy decision');
  assert.ok(!disabled(one(r.root, 'next')));
  await click(tags(byT(r.root, 'decision-toggle')[0]!, 'button')[0]!);
  assert.deepEqual(pressed(), ['true/false', 'false/true'], 'a single Build still works after the bulk press');
  assert.ok(Object.keys(last(r).input.decisions ?? {}).length < Object.keys(d).length);
});

test('Blueprints: Buy all missing never buys the project target, only the items of the other missing blueprints', async () => {
  const r = rig({ assets: (a) => { a.blueprints = []; } });
  await toBlueprints(r);
  const targetKey = Object.keys(last(r).input.decisions ?? {});
  assert.equal(targetKey.length, 0);
  assert.match(text(one(r.root, 'bp-missing-note')), /^3 blueprints are not in your assets/);
  await click(one(r.root, 'buy-all-missing'));
  await flush();
  const d = last(r).input.decisions ?? {};
  const keys = Object.keys(d);
  assert.ok(keys.length >= 2, 'the component nodes are Buy decisions');
  assert.ok(!keys.some((k) => k === `${AVATAR}` || k.startsWith(`${AVATAR}:`) || k.startsWith(`${AVATAR}/`)), `the target stays Build: ${keys.join(',')}`);
  const pressed = byT(r.root, 'decision-toggle').map((t) => [t.getAttribute('data-id'), tags(t, 'button').map((b) => b.getAttribute('aria-pressed')).join('/')]);
  assert.deepEqual(pressed.find(([id]) => id === '11568'), ['11568', 'true/false'], 'the target blueprint row stays Build');
});

test('Blueprints: the note counts one missing blueprint in the singular', async () => {
  const r = rig({ assets: (a) => { a.blueprints = [blueprintRow(11568, 1), blueprintRow(21010, 1)]; } });
  await toBlueprints(r);
  assert.match(text(one(r.root, 'bp-missing-note')), /^1 blueprint is not in your assets\. Industry plans/);
});

test('Blueprints: owned with unknown ME/TE (no blueprint scope) is listed as such, with the scope message, a sign-in and inputs', async () => {
  const r = rig({ assets: (a) => { a.blueprints = [blueprintRow(11568, 1, { me: null, te: null }), blueprintRow(21010, 1), blueprintRow(46166, 1)]; } });
  await toBlueprints(r);
  const first = byT(r.root, 'bp-row')[0]!;
  assert.equal(src(first).getAttribute('data-s'), 'unknown');
  assert.equal(text(one(first, 'assumed-chip')), 'owned, ME/TE unknown');
  assert.equal(one(first, 'bp-me').tag, 'input');
  const m = one(r.root, 'scope-state');
  assert.equal(m.getAttribute('data-k'), 'warn');
  assert.match(text(m), /^ME and TE are not readable/);
  assert.equal(text(m.querySelector('[data-t="sign-in"]')!), 'Sign in again');
  assert.equal(r.view.snapshot().input.blueprints?.['11568']?.assumed, true);
  assert.equal(byT(byT(r.root, 'bp-row')[1]!, 'assumed-chip').length, 0, 'the blueprints with levels stay owned');
});

test('Blueprints: a developer-folder install is refused by Assets: needs the official install, every blueprint assumed', async () => {
  const r = rig({ assets: (a) => { a.official = false; } });
  await toBlueprints(r);
  const m = one(r.root, 'official-state');
  assert.equal(m.getAttribute('data-k'), 'warn');
  assert.match(text(m), /^Needs the official install/);
  assert.match(text(m), /Assets answers built-in plugins only\./);
  assert.deepEqual(byT(r.root, 'bp-row').filter((x) => byT(x, 'assumed-chip').length > 0).map((x) => [src(x).getAttribute('data-s'), text(one(x, 'assumed-chip'))]), [['unknown', 'No data'], ['unknown', 'No data']]);
  assert.equal(byT(r.root, 'scope-state').length, 0);
  assert.ok(!disabled(one(r.root, 'next')));
});

test('Blueprints: sharing off in Assets is a state, not an error: every blueprint assumed and Next stays enabled', async () => {
  const r = rig({ assets: (a) => { a.shareIndustry = false; } });
  await toBlueprints(r);
  assert.match(text(one(r.root, 'official-state')), /^Sharing is off in Assets/);
  assert.equal(one(r.root, 'official-state').getAttribute('data-k'), 'off');
  assert.equal(byT(r.root, 'msg-error').length, 0);
  assert.equal(byT(r.root, 'assumed-chip').length, 2, 'the two blueprints; the formula has no chip');
  assert.ok(!disabled(one(r.root, 'next')));
});

test('Blueprints: a failing Assets read shows an error and leaves every blueprint assumed', async () => {
  const r = rig({ assets: (a) => { a.readFails = true; } });
  await toBlueprints(r);
  assert.equal(one(r.root, 'msg-error').getAttribute('data-k'), 'error');
  assert.equal(byT(r.root, 'assumed-chip').length, 2, 'the two blueprints; the formula has no chip');
});

test('Blueprints: the plan tree is read once with no snapshot and no skill bonus; Back and Next again do not ask the engine twice', async () => {
  const r = rig({ profiles: [SOT] });
  await toBlueprints(r);
  const plans = r.cl.calls.filter((c) => c.op === 'plan');
  assert.equal(plans.length, 1);
  assert.equal((plans[0]!.p as { snapshots?: unknown }).snapshots, undefined);
  await click(one(r.root, 'back')); await next(r.root);
  assert.equal(r.cl.calls.filter((c) => c.op === 'plan').length, 1);
});

test('the wizard writes no HTML from data: a facility label with markup stays text', async () => {
  const r = rig({ profiles: [{ ...SOT, label: '<img src=x onerror=alert(1)>' }] });
  await toWhere(r);
  assert.equal(text(cls(byT(r.root, 'facility-pick')[2]!, 'in-dim')[0]!), '<img src=x onerror=alert(1)> ▾');
  assert.equal(tags(byT(r.root, 'step-body')[0]!, 'img').length, 0);
});

// ---- steps 4 to 7 and the draft -------------------------------------------------------------------------------------------------
const toStock = async (r: ReturnType<typeof rig>): Promise<void> => { await toBlueprints(r); await next(r.root); };
const toWho = async (r: ReturnType<typeof rig>): Promise<void> => { await toStock(r); await next(r.root); };
const toBuild = async (r: ReturnType<typeof rig>): Promise<void> => { await toWho(r); await next(r.root); };
const toReview = async (r: ReturnType<typeof rig>): Promise<void> => { await toBuild(r); await next(r.root); };
const est = (typeId: number, unit: number, asOf = '2026-12-04T11:56:00Z'): PriceCell =>
  ({ typeId, state: 'estimate', pending: false, estimate: { unit: BigInt(unit), asOf, hub: 'jita' } });
const last = (r: ReturnType<typeof rig>): WizardDraft => r.puts[r.puts.length - 1]!;
const JITA = 60003760, STRUCT = 1022000000001;
const places = (a: FakeAssets): void => {
  a.asOf = NOW - 12 * 60_000;
  a.places = [{ placeId: JITA, name: 'Jita IV - Moon 4', systemId: 30000142, kind: 'station', holderKinds: ['char'] },
    { placeId: STRUCT, name: 'Azbel Alpha', systemId: SYSTEM, kind: 'structure', holderKinds: ['char'] }];
  a.stock = [stockRow(34, JITA, 7777), stockRow(CARBIDE, JITA, 5)];
};
const tick = async (r: ReturnType<typeof rig>, id: string): Promise<void> => click(byT(r.root, 'stock-place').find((x) => x.getAttribute('data-id') === id)!);
const MAIN_SKILLS: EsiSkills = { skills: [{ skill_id: 3387, active_skill_level: 5 }, { skill_id: 45748, active_skill_level: 3 }] };

test('Build: one row per group with build cost, buy cost and the days the group adds; the price age comes from the oldest cell', async () => {
  const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300)] });
  await toBuild(r);
  assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '6');
  assert.equal(text(tags(one(r.root, 'step-body'), 'h3')[0]!), 'Build or buy');
  const rows = byT(r.root, 'decision-row');
  assert.deepEqual(rows.map((x) => x.getAttribute('data-id')), ['d0', 'd1', 'd2']);
  assert.deepEqual(rows.map((x) => text(cls(x, 'in-name')[0]!)), ['Reactions', 'Capital components', 'Hull assembly']);
  assert.deepEqual(byT(r.root, 'cost-build').map(figure), ['100 ISK', '400 ISK', '1,500 ISK']);
  assert.deepEqual(byT(r.root, 'cost-buy').map(figure), ['130 ISK', '500 ISK', '—']);
  assert.deepEqual(byT(r.root, 'cost-build').map((x) => ownTitle(x)), ['100.00 ISK', '400.00 ISK', '1,500.00 ISK'], 'rule A: the full figure sits in the cell title');
  assert.deepEqual(byT(r.root, 'cost-buy').map((x) => ownTitle(x)), ['Jita sell: 130.00 ISK', 'Jita sell: 500.00 ISK', null]);
  assert.deepEqual(byT(r.root, 'days-added').map(text), ['1 d', '2 d', '3 d'], 'the row\'s own build time');
  assert.deepEqual(byT(r.root, 'days-added').map((x) => x.getAttribute('title')), ['First job start to last job end of the stage: 1 d, on the slots you have', 'First job start to last job end of the stage: 2 d, on the slots you have', 'First job start to last job end of the stage: 3 d, on the slots you have'], 'the title says the number is a span, not a chain');
  assert.equal(text(one(r.root, 'price-age')), 'Jita prices read 4 min ago');
  assert.equal(byT(rows[0]!, 'depth-fallback').length, 1, 'a price read from the estimate only is a floor');
  assert.equal(byT(rows[1]!, 'depth-fallback').length, 0);
  assert.equal(byT(rows[2]!, 'decision-toggle').length, 0, 'the hull is always built');
});

// ---- Build or buy draws at once --------------------------------------------------------------------------------------------------
/** A price cache whose depth reads never finish on their own: a test settles types with `settle` and fires the change signal. */
function quickPrices(cells: PriceCell[]) {
  const map = new Map(cells.map((x) => [x.typeId, x]));
  const settled = new Set<number>();
  const asked: number[][] = [];
  const counted: number[][] = [];
  const subs = new Set<() => void>();
  const prices = {
    readCount: (ids: readonly number[]) => { counted.push([...ids]); return { n: ids.filter((t) => settled.has(t)).length, m: ids.length }; },
    requestQuick: async (ids: readonly number[]) => { asked.push([...ids]); },
    request: async () => { throw new Error('the wizard must not wait for the depth'); },
    cell: (t: number): PriceCell | undefined => map.get(t),
    settledCount: (ids: readonly number[]) => ({ n: ids.filter((t) => settled.has(t)).length, m: ids.length }),
    on: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; },
  };
  const put = (x: PriceCell, done = true): void => { map.set(x.typeId, x); if (done) settled.add(x.typeId); for (const fn of [...subs]) fn(); };
  return { prices: prices as unknown as WizardDeps['prices'], put, asked, counted, subs, settled };
}
const pend = (e: PriceCell): PriceCell => ({ ...e, pending: true });
const sleep = (ms: number): Promise<void> => new Promise((res) => setTimeout(res, ms));

test('Build (W1): the rows are drawn and Next is enabled while no depth read has finished; the line reads "0 of N" and the estimate chip shows', async () => {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
  await toBuild(r);
  assert.deepEqual(byT(r.root, 'decision-row').map((x) => x.getAttribute('data-id')), ['d0', 'd1', 'd2']);
  assert.equal(disabled(one(r.root, 'next')), false, 'Next does not wait for the depth');
  assert.equal(q.asked.length > 0, true, 'the depth reads were started');
  const line = text(one(r.root, 'price-progress'));
  assert.equal(/^Prices: 0 of \d+ read from the order book$/.test(line), true, line);
  assert.equal(byT(r.root, 'estimate-chip').length, 1);
  assert.equal(byT(r.root, 'cost-note').length, 1);
  assert.equal(byT(r.root, 'price-age').length, 0, 'the age line gives way to the progress line');
  assert.equal(byT(r.root, 'depth-fallback').length, 0, 'a read that still runs is not a floor yet');
  assert.notEqual(text(byT(r.root, 'cost-buy')[0]!), '—');
});

// ---- The first load of Build or buy, in words and with a count (board frames 112 and 113) -----------------------------------
/** Build or buy opened with the plan's price read held back: `land` lets it go on, `fail` ends the step's plan in an error. `held: false` is a load that does not wait. */
async function firstLoad(held = true) {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const clock = new FakeClock(NOW);
  let land = (): void => {}, fail = (_: Error): void => {};
  let gate: Promise<void> = Promise.resolve();
  const prices = { ...q.prices, requestQuick: async (ids: readonly number[]) => { q.asked.push([...ids]); await gate; } } as unknown as WizardDeps['prices'];
  const r = rig({ profiles: [AZB, SOT], extra: { prices, timer: clock, repriceMs: 20 } });
  // The read starts in an earlier step and Build or buy joins it.
  if (held) gate = new Promise<void>((res, rej) => { land = res; fail = rej; });
  await toBuild(r);
  assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '6');
  assert.equal(q.asked.length, 1);
  const body = (): El => one(r.root, 'step-body');
  const state = (): El[] => byT(body(), 'plan-state');
  const status = (): El => tags(state()[0]!, 'span').find((x) => x.getAttribute('role') === 'status')!;
  const total = (): number => q.asked[0]!.length;
  const read = (n: number): void => { for (const t of q.asked[0]!.slice(0, n)) if (!q.settled.has(t)) q.put({ typeId: t, state: 'estimate', pending: true }); };
  return { q, r, clock, body, state, status, total, read, land: async () => { land(); await flush(); }, fail: async (e: Error) => { fail(e); await flush(); } };
}
const READING = 'Reading prices from the order book…';

test('Build (first load): after 1 s without a plan the words, the count and its bar stand above the same skeleton, as on the board', async () => {
  const f = await firstLoad();
  const sk = cls(f.body(), 'in-sk')[0]!;
  await f.clock.advance(900);
  assert.equal(f.state().length, 0, 'a short load shows the skeleton only');
  f.read(2);
  await f.clock.advance(200);
  assert.equal(f.state().length, 1);
  const [h, block, skel, ...rest] = f.body().kids;
  assert.equal(text(h!), 'Build or buy');
  assert.equal(block === f.state()[0], true, 'the block is above the skeleton');
  assert.equal(skel === sk, true, 'the skeleton is the same element: no flicker');
  assert.equal(rest.length, 0);
  assert.equal(block!.className, 'in-msg');
  assert.equal(block!.getAttribute('data-k'), 'loading');
  const [title, say, chips, status, ...more] = block!.kids;
  assert.equal(more.length, 0);
  assert.equal(text(title!), 'Planning');
  assert.equal(text(say!), READING);
  assert.equal(chips!.className, 'in-wchips');
  const [count, bar] = chips!.kids;
  assert.equal(count!.className, 'in-age');
  assert.equal(count!.getAttribute('data-t'), 'price-progress');
  assert.equal(text(count!), `2 of ${f.total()} prices read`);
  assert.equal(count!.getAttribute('role') ?? count!.getAttribute('aria-live'), null, 'the visible count is not live');
  assert.equal(bar!.className, 'in-prog');
  assert.equal(bar!.getAttribute('data-t'), 'msg-loading');
  assert.equal(bar!.getAttribute('style'), 'flex:1 1 120px');
  assert.equal(tags(bar!, 'i')[0]!.getAttribute('style'), `width:${Math.round((2 / f.total()) * 100)}%`);
  assert.equal(status!.getAttribute('role'), 'status');
  assert.equal(status!.getAttribute('style'), 'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)');
  assert.equal(disabled(one(f.r.root, 'next')), true, 'Next waits for the plan');
  assert.equal(disabled(one(f.r.root, 'back')), false);
  await f.land();
});

test('Build (first load): the count and the bar move with every read, in place', async () => {
  const f = await firstLoad();
  await f.clock.advance(1_000);
  const count = one(f.body(), 'price-progress');
  for (const n of [1, 2, 3]) {
    f.read(n);
    assert.equal(text(one(f.body(), 'price-progress')), `${n} of ${f.total()} prices read`);
    assert.equal(tags(f.state()[0]!, 'i')[0]!.getAttribute('style'), `width:${Math.round((n / f.total()) * 100)}%`);
  }
  assert.equal(one(f.body(), 'price-progress') === count, true, 'the line is the same element');
  assert.equal(f.state().length, 1);
  await f.land();
});

test('Build (first load): a read the cache takes back does not lower the shown count; another set of types starts afresh', async () => {
  const f = await firstLoad();
  let pg = { n: 8, m: 16 };
  (f.r.deps.prices as { readCount: unknown }).readCount = () => pg;
  await f.clock.advance(1_000);
  const shown = (): [string, string | null] => [text(one(f.body(), 'price-progress')), tags(f.state()[0]!, 'i')[0]!.getAttribute('style')];
  assert.deepEqual(shown(), ['8 of 16 prices read', 'width:50%']);
  pg = { n: 5, m: 16 }; f.read(1);
  assert.deepEqual(shown(), ['8 of 16 prices read', 'width:50%']);
  pg = { n: 12, m: 16 }; f.read(2);
  assert.deepEqual(shown(), ['12 of 16 prices read', 'width:75%']);
  pg = { n: 2, m: 8 }; f.read(3);
  assert.deepEqual(shown(), ['2 of 8 prices read', 'width:25%']);
  await f.land();
});

test('Build (first load): with no count known the words stand alone; the count joins them when the reads are known', async () => {
  const f = await firstLoad();
  const real = f.q.prices.readCount!;
  let known = false;
  const current: unknown[] = [];
  // The step's cache answers "nothing to count" until the reads are known.
  const p = f.r.deps.prices as { readCount: unknown };
  p.readCount = (ids: readonly number[], c?: boolean) => { current.push(c); return known ? real(ids) : { n: 0, m: 0 }; };
  await f.clock.advance(1_200);
  assert.equal(f.state().length, 1);
  assert.equal(byT(f.body(), 'price-progress').length, 0, 'no count is made up');
  assert.equal(cls(f.state()[0]!, 'in-wchips').length, 0);
  assert.equal(text(f.status()), `Planning. ${READING}`);
  const status = f.status();
  known = true; f.read(1);
  assert.equal(text(one(f.body(), 'price-progress')), `1 of ${f.total()} prices read`);
  assert.equal(f.state()[0]!.kids[3] === status, true, 'the hidden line stays the same element, last in the block');
  assert.equal(current.length > 0 && current.every((c) => c === true), true, 'the first load counts current reads only');
  await f.land();
});

test('Build (first load): a screen reader hears the start, then the count at most every 30 s, from one element that was there before its text', async () => {
  const f = await firstLoad();
  await f.clock.advance(1_000);
  const status = f.status();
  assert.equal(text(status), '', 'the live region is in the page before it speaks');
  await f.clock.advance(200);
  assert.equal(text(status), `Planning. ${READING} 0 of ${f.total()} prices read.`);
  f.read(2);
  await f.clock.advance(29_000);
  assert.equal(text(status), `Planning. ${READING} 0 of ${f.total()} prices read.`, 'the reads in between are not spoken');
  await f.clock.advance(1_000);
  assert.equal(text(status), `Planning. ${READING} 2 of ${f.total()} prices read.`);
  f.read(3);
  await f.clock.advance(29_000);
  assert.equal(text(status), `Planning. ${READING} 2 of ${f.total()} prices read.`);
  await f.clock.advance(1_000);
  assert.equal(text(status), `Planning. ${READING} 3 of ${f.total()} prices read.`);
  assert.equal(f.status() === status, true);
  await f.land();
});

test('Build (first load): a load faster than 1 s never shows the words and leaves no timer', async () => {
  const f = await firstLoad(false);
  assert.equal(byT(f.body(), 'decision-row').length, 3);
  assert.equal(f.clock.pending(), 0);
  await f.clock.advance(60_000);
  assert.equal(f.state().length, 0);
});

test('Build (first load): the plan arriving takes the block away and stops its timers', async () => {
  const f = await firstLoad();
  await f.clock.advance(31_500);
  assert.equal(f.state().length, 1);
  assert.equal(f.clock.pending(), 1);
  await f.land();
  assert.equal(byT(f.body(), 'decision-row').length, 3);
  assert.equal(f.state().length, 0);
  assert.equal(f.clock.pending(), 0);
  assert.match(text(one(f.r.root, 'price-progress')), /^Prices: 0 of \d+ read from the order book$/, 'the line of the drawn plan keeps its own words');
});

test('Build (first load): a plan that fails takes the block away and stops its timers', async () => {
  const f = await firstLoad();
  await f.clock.advance(31_500);
  assert.equal(f.state().length, 1);
  await f.fail(new Error('the read broke'));
  assert.equal(byT(f.body(), 'msg-error').length, 1);
  assert.equal(f.state().length, 0);
  assert.equal(f.clock.pending(), 0);
});

test('Build (first load): leaving the step or closing the wizard stops the timers; coming back shows one block', async () => {
  const f = await firstLoad();
  await f.clock.advance(1_200);
  assert.equal(f.clock.pending(), 1);
  await click(one(f.r.root, 'back'));
  assert.equal(f.clock.pending(), 0, 'left the step');
  await next(f.r.root);
  assert.equal(f.clock.pending(), 1);
  assert.equal(f.state().length, 0, 'the wait starts again');
  await f.clock.advance(1_200);
  assert.equal(f.state().length, 1);
  assert.equal(text(one(f.body(), 'price-progress')), `0 of ${f.total()} prices read`, 'the read that still runs is counted');
  assert.equal(f.clock.pending(), 1, 'one timer');
  f.r.view.dispose();
  assert.equal(f.clock.pending(), 0, 'closed');
  await f.land();
  assert.equal(f.clock.pending(), 0);
});

test('Build (first load): a re-plan of a drawn step shows the skeleton only', async () => {
  const f = await firstLoad(false);
  let release = (): void => {};
  planGate.p = new Promise<void>((res) => { release = res; });
  await click(tags(byT(f.body(), 'decision-toggle').find((x) => x.getAttribute('data-id') === 'pi')!, 'button').find((b) => b.getAttribute('aria-pressed') !== 'true')!);
  assert.equal(cls(f.body(), 'in-sk').length, 1, 'the step is planned again');
  await f.clock.advance(5_000);
  assert.equal(f.state().length, 0);
  release(); await flush();
});

test('Build (W1): You pay says it is reading, then names what has no price as the reads end, with no re-plan (IND-FIX1)', async () => {
  const queued = (typeId: number): PriceCell => ({ typeId, state: 'queued', pending: true });
  const q = quickPrices([CARBIDE, 34, CARBIDE_FORMULA, AVATAR, ENGINE].map(queued));
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 1_000 } });
  planGate.incomplete = true; planGate.warnings = [{ code: 'price_missing', typeId: 34, severity: 'blocking' }];
  await toBuild(r);
  const tile = (): string => text(one(r.root, 'you-pay'));
  assert.match(tile(), /Reading Jita prices; the total follows\./);
  const plans = r.cl.calls.filter((c) => c.op === 'plan').length;
  for (const t of q.asked.flat()) q.put({ typeId: t, state: 'failed', pending: false });
  await flush();
  assert.match(tile(), /Not priced: Tritanium /);
  assert.equal(r.cl.calls.filter((c) => c.op === 'plan').length, plans, 'the line changed before any re-plan');
  await sleep(1_200); await flush();   // let the re-plan timer run out
});

test('Build (W1): the progress line counts through readCount and only over the types the plan asked the cache for', async () => {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
  await toBuild(r);
  assert.equal(q.counted.length > 0, true, 'the line reads the read-this-round count, not the expiry-sensitive settledCount');
  const asked = new Set(q.asked.flat());
  for (const ids of q.counted) assert.equal(ids.every((t) => asked.has(t)), true, `counted ${ids.join(',')} but asked ${[...asked].join(',')}`);
});

test('Build (W1): when prices land the line counts them, the plan is re-run after the quiet time, the cost changes and the toggles stay', async () => {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 25 } });
  await toBuild(r);
  const before = byT(r.root, 'cost-buy').map(text);
  const g1 = (): El => byT(r.root, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'g1')!;
  await click(tags(g1(), 'button')[1]!);
  assert.deepEqual(tags(g1(), 'button').map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
  q.put({ ...est(CARBIDE, 1700), state: 'depth', pending: false });
  q.put({ ...est(34, 400), state: 'depth', pending: false });
  await flush();
  assert.equal(/^Prices: 2 of \d+ read from the order book$/.test(text(one(r.root, 'price-progress'))), true, 'the count follows at once');
  assert.deepEqual(byT(r.root, 'cost-buy').map(text), before, 'the cost waits for the quiet time');
  // Other prices are still out: the re-plan comes after 5 waits of 25 ms, not 1.
  await sleep(300); await flush();
  const after = byT(r.root, 'cost-buy').map(text);
  assert.notDeepEqual(after, before, 'the cost text changed after the re-plan');
  assert.deepEqual(tags(g1(), 'button').map((b) => b.getAttribute('aria-pressed')), ['false', 'true'], 'the Buy choice is kept');
  assert.equal(disabled(one(r.root, 'next')), false);
});

test('Build (W1): at N of N the progress line, the estimate chip and the note go and no top of book floor is shown for a failed type (UX-I-05)', async () => {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
  await toBuild(r);
  assert.equal(byT(r.root, 'depth-fallback').length, 0);
  const ids = q.asked[q.asked.length - 1]!;
  for (const t of ids) q.put(t === CARBIDE ? { ...est(CARBIDE, 1300), state: 'failed', pending: false, error: { code: 'esi_timeout', message: 'x' } } as unknown as PriceCell : { ...est(t, 100), state: 'depth', pending: false });
  await sleep(120); await flush();
  assert.equal(byT(r.root, 'estimate-chip').length, 0);
  assert.equal(byT(r.root, 'cost-note').length, 0);
  assert.equal(byT(byT(r.root, 'decision-row')[0]!, 'depth-fallback').length, 0, 'a failed read is not a top of book floor (UX-I-05)');
});

test('UX-I-05: a failed hub read has its own chip, count and Try again', async () => {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const retried: number[][] = [];
  (q.prices as unknown as { request: (ids: readonly number[]) => Promise<void> }).request = async (ids) => { retried.push([...ids]); };
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
  await toBuild(r);
  const ids = q.asked[q.asked.length - 1]!;
  for (const t of ids) q.put(t === CARBIDE ? { ...est(CARBIDE, 1300), state: 'failed', pending: false, error: { code: 'esi_timeout', message: 'x' } } as unknown as PriceCell : { ...est(t, 100), state: 'depth', pending: false });
  await sleep(120); await flush();
  assert.equal(byT(r.root, 'depth-fallback').length, 0, 'a failed read is not labelled top of book');
  assert.equal(byT(r.root, 'hub-failed').length, 1);
  assert.equal(text(one(r.root, 'hub-failed')), 'Hub prices not read');
  assert.equal(one(r.root, 'hub-failed').getAttribute('data-s'), 'blocked');
  assert.equal(text(one(r.root, 'price-progress')), `Prices: ${ids.length - 1} of ${ids.length} read, 1 failed`);
  const m = byT(r.root, 'msg-error').find((x) => byT(x, 'retry').length === 1)!;
  assert.equal(text(tags(m, 'b')[0]!), 'The Jita 4-4 prices could not be read');
  assert.equal(disabled(one(r.root, 'next')), false, 'Next stays enabled');
  await click(one(r.root, 'retry'));
  assert.deepEqual(retried, [[CARBIDE]], 'Try again asks again for the failed cell only');
});

test('UX-I-05 (review): a failed hub read shows its chip and Try again, and the best bid comes from that read too', async () => {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
  await toBuild(r);
  const ids = q.asked[q.asked.length - 1]!;
  for (const t of ids) q.put(t === CARBIDE ? { ...est(CARBIDE, 1300), state: 'failed', pending: false, error: { code: 'esi_timeout', message: 'x' } } as unknown as PriceCell : { ...est(t, 100), state: 'depth', pending: false });
  await sleep(120); await flush();
  await sleep(60); await flush();
  assert.equal(byT(r.root, 'hub-failed').length, 1, 'the failure is shown');
  assert.equal(byT(r.root, 'retry').length, 1);
});

test('UX-I-05: Try again waits for the cache hold (60 s), names the wait, and then asks again; the prices come back without it too (real cache, fake clock)', async () => {
  const q = realPrices();
  const OTHER = 34;
  q.book.status.set(CARBIDE, 500);
  q.book.status.set(OTHER, 500);
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, clock: q.clock, timer: q.clock, repriceMs: 20 } });
  try {
    await toBuild(r);
    await q.land();
    await sleep(60); await flush();
    assert.equal(byT(r.root, 'hub-failed').length, 1, 'the failed read shows');
    const m = (): El => byT(r.root, 'msg-error').find((x) => byT(x, 'retry').length === 1)!;
    assert.equal(disabled(one(r.root, 'retry')), true, 'within the hold the button is off');
    assert.match(text(m()), /It tries again at \d\d:\d\d UTC\./, 'and the wait is named');
    const calls = q.broker.calls.length;
    await click(one(r.root, 'retry'));
    assert.equal(q.broker.calls.length, calls, 'a click inside the hold reads nothing');
    // The hold is over: one of the two failed prices is asked by itself and fails again, and the button comes back on its own, with the wait gone.
    assert.equal(q.cache.cell(OTHER)?.state, 'failed');
    for (let i = 0; i < 70; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(60); await flush();
    assert.equal(byT(r.root, 'retry').length, 1, 'the button is still there after the hold');
    assert.equal(disabled(one(r.root, 'retry')), false, 'after 60 s the button is on');
    assert.doesNotMatch(text(m()), /tries again at/);
    q.book.status.clear();
    await click(one(r.root, 'retry'));
    for (let i = 0; i < 5; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(60); await flush();
    const left = [CARBIDE, OTHER].filter((t) => q.cache.cell(t)?.state === 'failed');
    assert.equal(left.length, 1, 'the click read the price whose wait was over');
    for (let i = 0; i < 70; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(60); await flush();
    assert.equal(byT(r.root, 'hub-failed').length, 0, 'the other one was read by itself');
  } finally { r.view.dispose(); }
});

test('UX-I-09: zero-demand items fold into one row', async () => {
  extraComp.on = true;
  nodeCover.b = { demand: 0, stock: 0 };
  nodeCover.c = { demand: 0, stock: 0 };
  nodeCover.b2 = { demand: 100, stock: 0 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    assert.equal(byT(r.root, 'decision-row').length, 2, 'the zero-demand items add no row of their own');
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    assert.equal(itemsOf(r).length, 1, 'only the item with a need keeps a row');
    assert.equal(itemsOf(r)[0]!.getAttribute('data-key'), 'b2');
    const nn = one(r.root, 'not-needed');
    assert.equal(text(nn), 'Covered by stock, not needed: 1 item', 'the engine type is needed on b2, so only the idle Carbide is listed');
    assert.equal(nn.getAttribute('aria-expanded'), 'false');
    assert.equal(byT(r.root, 'not-needed-list').length, 0);
    await click(nn);
    assert.equal(one(r.root, 'not-needed').getAttribute('aria-expanded'), 'true');
    assert.equal(text(one(r.root, 'not-needed-list')).split(', ').length, 1);
    await click(one(r.root, 'not-needed'));
    assert.equal(one(r.root, 'not-needed').getAttribute('aria-expanded'), 'false');
    assert.equal(byT(r.root, 'not-needed-list').length, 0);
    r.view.dispose();
    // One item reads in the singular; none leaves no row.
    delete nodeCover.b;
    const r2 = rig({ profiles: [AZB, SOT] });
    await toBuild(r2);
    assert.equal(text(one(r2.root, 'not-needed')), 'Covered by stock, not needed: 1 item');
    r2.view.dispose();
    delete nodeCover.c;
    const r3 = rig({ profiles: [AZB, SOT] });
    await toBuild(r3);
    assert.equal(byT(r3.root, 'not-needed').length, 0);
    r3.view.dispose();
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.c; delete nodeCover.b2; }
});

test('UX-I-09 (review 2): a type needed on another node is not listed as not needed; a type idle on two nodes is listed once', async () => {
  extraComp.on = true;
  nodeCover.b = { demand: 0, stock: 0 };
  nodeCover.c = { demand: 0, stock: 0 };
  nodeCover.b2 = { demand: 100, stock: 0 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    assert.equal(text(one(r.root, 'not-needed')), 'Covered by stock, not needed: 1 item', 'b is idle but its type is needed on b2');
    r.view.dispose();
    nodeCover.b2 = { demand: 0, stock: 0 };
    const r2 = rig({ profiles: [AZB, SOT] });
    await toBuild(r2);
    assert.equal(text(one(r2.root, 'not-needed')), 'Covered by stock, not needed: 2 items', 'b and b2 share a type: counted once, with Carbide');
    await click(one(r2.root, 'not-needed'));
    const names = text(one(r2.root, 'not-needed-list')).split(', ');
    assert.equal(new Set(names).size, 2);
    r2.view.dispose();
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.c; delete nodeCover.b2; }
});

test('UX-I-09 (review): the group toggle ignores hidden zero-demand items; the decisions sent stay whole; the open list shows plain names', async () => {
  extraComp.on = true;
  nodeCover.b = { demand: 0, stock: 0 };
  nodeCover.c = { demand: 0, stock: 0 };
  nodeCover.b2 = { demand: 100, stock: 0 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    const g1 = (): El => byT(r.root, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'g1')!;
    await click(tags(g1(), 'button')[1]!);
    const all = Object.keys(last(r).input.decisions as object).sort();
    assert.ok(all.includes('b2') && all.includes('b'), `the group Buy still decides every key: ${all.join(',')}`);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    await click(tags(itemToggleOf(r, 'b2'), 'button')[0]!);
    assert.equal(g1().getAttribute('data-state'), null, 'the hidden Buy on items nobody needs does not make the group mixed');
    assert.deepEqual(tags(g1(), 'button').map((b) => b.getAttribute('aria-pressed')), ['true', 'false']);
    assert.deepEqual(Object.keys(last(r).input.decisions as object).sort(), all.filter((k) => k !== 'b2'), 'the decisions sent are unchanged by the display rule');
    await click(one(r.root, 'not-needed'));
    const names = text(one(r.root, 'not-needed-list'));
    assert.equal(names, [...new Set(names.split(', '))].join(', '), 'each name once');
    assert.ok(names.split(', ').every((n) => n.length > 0 && !n.startsWith('Type ') && !n.includes('{')), names);
    r.view.dispose();
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.c; delete nodeCover.b2; }
});

test('UX-I-09 (review): a group whose items all have no demand leaves the rows', async () => {
  extraComp.on = true;
  nodeCover.b = { demand: 0, stock: 0 };
  nodeCover.c = { demand: 0, stock: 0 };
  nodeCover.b2 = { demand: 0, stock: 0 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    assert.equal(byT(r.root, 'decision-toggle').filter((x) => x.getAttribute('data-id') === 'g1').length, 0, 'no toggle for a group nobody needs');
    assert.equal(byT(r.root, 'decision-row').filter((x) => x.getAttribute('data-id') === 'g1').length, 0);
    assert.equal(text(one(r.root, 'not-needed')), 'Covered by stock, not needed: 2 items', 'b and b2 share one name: counted once');
    r.view.dispose();
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.c; delete nodeCover.b2; }
});

test('UX-I-05: a thin market (estimate from a real read) still reads as top of book, with no failure chip', async () => {
  const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300)] });
  await toBuild(r);
  assert.equal(byT(r.root, 'depth-fallback').length, 1);
  assert.equal(byT(r.root, 'hub-failed').length, 0);
  assert.equal(byT(r.root, 'retry').length, 0);
});

/** The REAL PriceCache on fake time, spied: how often the wizard asked for quick prices. Depth reads wait for `land`. */
/** The real price cache on a fake ESI. `hold` may keep one call back until a promise settles (a read that lands later than the others). */
function realPrices(hold?: (path: string, typeId: number) => Promise<void> | undefined) {
  const clock = new FakeClock(NOW);
  const broker = new FakeBroker(clock, 5_000);
  const book = new OrdersBook(clock, broker);
  const port = book.port();
  const esi = hold === undefined ? port : { get: async (p: Parameters<typeof port.get>[0]) => { await hold(p.path, Number(p.query?.type_id)); return port.get(p); } };
  const gateway = new EsiGateway({ esi, clock, timer: clock });
  const data = new FakeData(clock, hubTable({ [CARBIDE]: 1300, 34: 5 }), 0);
  const cache = new PriceCache({ gateway, data, clock, timer: clock, characterId: 90000001 });
  const asks: number[][] = [];
  const prices = {
    requestQuick: (ids: readonly number[]) => { asks.push([...ids]); return cache.requestQuick(ids); },
    request: (ids: readonly number[]) => cache.request(ids),
    cell: (id: number) => cache.cell(id), settledCount: (ids: readonly number[]) => cache.settledCount(ids),
    on: (fn: () => void) => cache.on(fn), requestMarket: cache.requestMarket.bind(cache), marketCell: cache.marketCell.bind(cache),
  } as unknown as WizardDeps['prices'];
  const land = async (): Promise<void> => {
    for (const id of new Set(asks.flat())) book.set(id, [[order({ order_id: id, type_id: id, price: 1000 + id % 7, volume_remain: 1_000_000_000 })]]);
    for (let i = 0; i < 20; i++) { await clock.advance(1_000); await settle(); }
  };
  /** Raises a real price event on the cache for the asked types, with no cell changed: no depth has settled. */
  const poke = (): void => { (cache as unknown as { emit(ids: readonly number[]): void }).emit([...new Set(asks.flat())]); };
  return { prices, asks, cache, land, clock, poke, broker, book };
}

/** Several estimate windows on the fake clock: the cache refreshes and settles at every one of them. */
const windows = async (q: ReturnType<typeof realPrices>, n: number): Promise<void> => { for (let i = 0; i < n; i++) { await q.clock.advance(60_000); await settle(); await sleep(30); } };

test('Build (W1): the real cache with nothing new arriving never re-plans or asks again, however many windows pass', async () => {
  const q = realPrices();
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
  try {
    await toBuild(r);
    await flush();
    assert.equal(q.asks.length > 0, true);
    await windows(q, 5);
    await flush();
    const plans = planCalls(r).length, asks = q.asks.length;
    await windows(q, 10);
    await flush();
    assert.equal(planCalls(r).length, plans, 'no further plan calls');
    assert.equal(q.asks.length, asks, 'no further requestQuick calls');
  } finally { r.view.dispose(); }
});

test('Build (W1) loop gate: price events with no settled depth never re-plan; one depth arrival re-plans once and asks nothing', async () => {
  const q = realPrices();
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
  try {
    await toStock(r);
    const pre = planCalls(r).length;
    await next(r.root); await next(r.root);
    await sleep(400); await flush();
    const plans = planCalls(r).length, asks = q.asks.length;
    assert.equal(asks > 0, true);
    for (let i = 0; i < 4; i++) { q.poke(); await sleep(60); await flush(); }
    assert.equal(planCalls(r).length, plans, 'gate-a: an event with no settled depth does not re-plan');
    assert.equal(q.asks.length, asks, 'gate-a: and asks for nothing');
    await q.land();
    await sleep(150); await flush();
    // The plan itself, under the new price epoch. Its rows and times did not change, so the finish dates already done stay; what Buy costs is asked once per group.
    const regen = planCalls(r).length;
    assert.deepEqual(planCalls(r).slice(plans).map((p) => Object.keys((p.decisions ?? {}) as object).join()), ['', 'c', 'b'], `gate-b: the depth that landed re-plans once (${pre} -> ${plans} -> ${regen})`);
    assert.equal(planCalls(r)[plans]!.decisions, undefined, 'gate-b: the plan itself');
    assert.equal(q.asks.length, asks, 'gate-b: the re-plan does not ask again');
    const esi = q.broker.calls.length;
    await windows(q, 4);
    q.poke(); await sleep(60); await flush();
    assert.equal(q.broker.calls.length, esi, 'gate-c: no ESI call across the settled windows');
    assert.equal(planCalls(r).length, regen, 'gate-c: no plan after the settled windows');
    assert.equal(q.asks.length, asks, 'gate-c: no ask after the settled windows');
  } finally { r.view.dispose(); }
});

test('Build (B1): under Jita sell a set market changes nothing; the Jita depth prices every type, and an empty Jita book prices none (the V1 rig)', async () => {
  /** The price units the last plan call carried, by type, after the Jita depth landed with orders (`book`) or with none. */
  const run = async (market: 'amarr' | null, book: 'orders' | 'empty'): Promise<string> => {
    const q = realPrices();
    const store = await Store.open(new FakeStorage());
    if (market !== null) await store.setMarket({ v: 1, kind: 'hub', hub: market });
    const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
    try {
      await toBuild(r);
      await flush();
      assert.equal(byT(r.root, 'price-basis').length, 0, 'no basis select');
      if (book === 'empty') {
        for (const id of new Set(q.asks.flat())) q.book.set(id, [[]]);
        for (let i = 0; i < 20; i++) { await q.clock.advance(1_000); await settle(); }
      } else await q.land();
      await sleep(150); await flush();
      const calls = planCalls(r);
      const last1 = calls[calls.length - 1] as { priceBasis?: unknown; snapshots?: { prices?: Record<string, { unit: bigint; source: string }> } };
      if (market === null) assert.equal(last1.priceBasis, undefined, 'Jita sell is stored as absent');
      const px = last1.snapshots?.prices ?? {};
      return Object.keys(px).sort().map((k) => `${k}:${px[k]!.source}:${px[k]!.unit}`).join(',');
    } finally { r.view.dispose(); }
  };
  const bare = await run(null, 'orders');
  assert.match(bare, new RegExp(`${CARBIDE}:depth:\\d+`), bare);
  assert.equal(await run('amarr', 'orders'), bare, 'a set Amarr market leaves the Jita sell prices as they were');
  assert.equal(await run('amarr', 'empty'), '', 'an empty Jita book is no price at all (ruling 11), the estimate is not used: screen 36');
});

test('Build (W1): after the depth landed and the asked key is unchanged, more windows add neither a plan nor a read', async () => {
  const q = realPrices();
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
  try {
    await toBuild(r);
    await flush();
    await q.land();
    await sleep(150); await flush();
    // Who asked first and Build asks again on entry (it resets the asked key): the count starts once the depth has landed.
    const asks = q.asks.length;
    const plans = planCalls(r).length;
    await windows(q, 10);
    await flush();
    assert.equal(planCalls(r).length, plans, 'settled cells do not schedule another plan');
    assert.equal(q.asks.length, asks, 'the unchanged key asks for nothing again');
  } finally { r.view.dispose(); }
});

test('Build (W1): a real depth arrival re-plans exactly once, asks for nothing again, and the cells stop changing', async () => {
  const q = realPrices();
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 60 } });
  try {
    await toStock(r);
    const pre = planCalls(r).length;
    await next(r.root); await next(r.root);
    // Past the 10 waits after which a group stops waiting for its prices: the finish dates are done before the depth lands.
    await sleep(800); await flush();
    const plans = planCalls(r).length, asks = q.asks.length;
    await q.land();
    await sleep(300); await flush();
    const after = planCalls(r).length;
    assert.deepEqual(planCalls(r).slice(plans).map((p) => Object.keys((p.decisions ?? {}) as object).join()), ['', 'c', 'b'],
      `the depth that landed was planned once, and what Buy costs then once per group (${pre} -> ${plans} -> ${after})`);
    assert.equal(planCalls(r)[plans]!.decisions, undefined, 'the plan itself');
    assert.equal(q.asks.length, asks, 'the re-plan did not start the reads again');
    await sleep(300); await flush();
    assert.equal(planCalls(r).length, after, 'nothing further after the one re-plan');
    assert.equal(q.asks.length, asks);
  } finally { r.view.dispose(); }
});

test('Build (W1): a type that had no price cell when the plan was made re-plans the plan when its depth lands', async () => {
  const q = quickPrices([]);
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
  await toStock(r);
  await next(r.root); await next(r.root);
  await flush();
  // The plan itself has no decisions; the finish dates, which wait for the prices, have.
  const base = (): number => planCalls(r).filter((p) => p.decisions === undefined).length;
  const plans = base();
  q.put({ ...est(CARBIDE, 1700), state: 'depth', pending: false });
  await sleep(300); await flush();
  assert.equal(base() - plans, 1, 'planned again, once');
  const all = planCalls(r).length;
  await sleep(200); await flush();
  assert.equal(planCalls(r).length, all, 'and it stops there');
});

test('Build (W1): a depth cell on a plan node liveOf never priced (PI) does not keep the re-plan loop open', async () => {
  const PI = 2398;
  extraNode.t = PI;
  try {
    const q = quickPrices([pend(est(CARBIDE, 1300))]);
    const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
    await toBuild(r);
    await flush();
    assert.equal(q.asked.flat().includes(PI), false, 'the PI type is not one liveOf asks the cache for');
    // the two priced types settle: one re-plan
    q.put({ ...est(CARBIDE, 1700), state: 'depth', pending: false });
    q.put({ ...est(34, 400), state: 'depth', pending: false });
    // Past the 10 waits after which the group whose price is missing asks for its date.
    await sleep(400); await flush();
    const plans = planCalls(r).length;
    // another consumer's shared-cache depth on the PI type, then price events: nothing to re-plan
    q.put({ ...est(PI, 5), state: 'depth', pending: false });
    await sleep(120); await flush();
    q.put({ ...est(PI, 6), state: 'depth', pending: false });
    await sleep(120); await flush();
    assert.equal(planCalls(r).length, plans, 'a settled cell on an unpriced node schedules no plan');
  } finally { extraNode.t = null; }
});

test('Build (W1): a re-plan that fails keeps the numbers on screen, shows the error and does not stick at the waiting dots', async () => {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
  await toBuild(r);
  await flush();
  const before = byT(r.root, 'cost-buy').map(text);
  (r.cl as unknown as { plan: () => Promise<never> }).plan = async () => { throw new Error('engine down'); };
  q.put({ ...est(CARBIDE, 1700), state: 'depth', pending: false });
  await sleep(120); await flush();
  assert.deepEqual(byT(r.root, 'cost-buy').map(text), before, 'the previous numbers stay');
  assert.equal(byT(r.root, 'msg-error').length, 1, 'the error is shown');
  assert.equal(text(one(r.root, 'msg-error')).includes('engine down'), true);
  assert.equal(byT(r.root, 'days-added').some((x) => text(x) === '…'), false, 'no day cell waits for ever');
});

test('Build (W1): leaving the step stops the price subscription and a pending re-plan', async () => {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
  await toBuild(r);
  assert.equal(q.subs.size >= 1, true);
  q.put({ ...est(CARBIDE, 1700), state: 'depth', pending: false });
  await next(r.root);
  assert.equal(q.subs.size, 0);
  await sleep(80);
  assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '7');
});

test('Build: the price age, the buy column and the note name the Settings hub; without one they say Jita', async () => {
  for (const [hub, name] of [['amarr', 'Amarr'], [undefined, 'Jita']] as const) {
    const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300)], ...(hub !== undefined ? { hub } : {}) });
    await toBuild(r);
    assert.equal(text(one(r.root, 'price-age')), `${name} prices read 4 min ago`);
    const body = text(one(r.root, 'step-body'));
    assert.equal(body.includes('Buy SBuy BBuy M'), true);
    assert.equal(r.root.all().some((x) => x.getAttribute('title') === `${name} sell`), true, 'the S head names the hub in full in its title');
    assert.equal(r.root.all().some((x) => x.getAttribute('title') === `${name} buy`), true, 'the B head names the hub in full in its title');
    assert.equal(body.includes('Buy S, B and M walk the order book to the quantity you need; a row marked top of book had too little depth and uses the best price only, so treat it as a floor.'), true);
    assert.equal(body.includes(`(here ${name} sell, the Buy S column)`), true, 'the hint note names the hub');
    assert.equal(body.includes(name === 'Jita' ? 'Amarr' : 'Jita prices'), false);
  }
});

test('Build: Buy on a group sends the user decision to the next plan and to the draft; Build takes it back', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  await toBuild(r);
  const g1 = byT(r.root, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'g1')!;
  await click(tags(g1, 'button')[1]!);
  assert.deepEqual(last(r).input.decisions, { b: { choice: 'buy', decidedBy: 'user' } });
  await next(r.root);
  assert.ok(r.cl.calls.some((c) => c.op === 'plan' && JSON.stringify((c.p as { decisions?: unknown }).decisions) === JSON.stringify({ b: { choice: 'buy', decidedBy: 'user' } })));
  await click(one(r.root, 'back'));
  const again = byT(r.root, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'g1')!;
  assert.deepEqual(tags(again, 'button').map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
  await click(tags(again, 'button')[0]!);
  assert.equal(last(r).input.decisions, undefined);
});

test('Build or buy (IND-M1 4a): the tiles, the change line, the pace selector and Finish sooner are on the page, and a decision shows on the change line with an Undo and a Reset', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  try {
    await toBuild(r);
    await flush();
    for (const t of ['you-pay', 'done-in', 'buy-instead', 'change-line', 'pace', 'pace-pick', 'maxjob-pick']) assert.ok(byT(r.root, t).length > 0, `${t} is on the page`);
    assert.match(text(one(r.root, 'change-line')), /Change any row or group/, 'idle: nothing changed yet');
    assert.equal(byT(r.root, 'change-undo').length, 0);
    const g1 = byT(r.root, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'g1')!;
    await click(tags(g1, 'button')[1]!);
    await flush();
    assert.match(text(one(r.root, 'change-line')), /: Buy/, 'the line says what changed');
    assert.match(text(one(r.root, 'change-line')), /1 change/);
    await click(one(r.root, 'change-reset'));
    await flush();
    assert.equal(last(r).input.decisions, undefined, 'Reset takes the decision back');
    assert.match(text(one(r.root, 'change-line')), /Change any row or group/);
  } finally { r.view.dispose(); }
});

test('Build: the PI toggle plans the planetary stage and is kept in the draft', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  await toBuild(r);
  const pi = byT(r.root, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'pi')!;
  assert.deepEqual(tags(pi, 'button').map((b) => [text(b), b.getAttribute('aria-pressed')]), [['PI bought', 'true'], ['PI planned', 'false']]);
  await click(tags(pi, 'button')[1]!);
  assert.equal(last(r).input.pi, 'planned');
  await flush();
  assert.equal((r.cl.calls.filter((c) => c.op === 'plan').pop()!.p as { pi?: string }).pi, 'planned');
});

test('Build: without prices the price age says so and no cost is invented', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  await toBuild(r);
  assert.equal(text(one(r.root, 'price-age')), 'Prices not read');
  assert.equal(byT(r.root, 'depth-fallback').length, 0);
});

test('Stock: the places Assets knows, ticked ones feed the plan and the stock table, the age and the privacy line show', async () => {
  const r = rig({ profiles: [AZB, SOT], assets: places });
  await toStock(r);
  assert.equal(text(tags(one(r.root, 'step-body'), 'h3')[0]!), 'Stock');
  assert.deepEqual(byT(r.root, 'stock-place').map((x) => [x.getAttribute('data-id'), text(x), x.getAttribute('aria-checked')]),
    [['p0', 'Jita IV - Moon 4', 'false'], ['p1', 'Azbel Alpha', 'false']]);
  assert.equal(text(one(r.root, 'age-stock')), 'Stock not read');
  assert.equal(byT(r.root, 'stock-row').length, 0);
  assert.match(text(one(r.root, 'privacy-line')), /^.*Industry sees quantities only at the places you tick\. Holdings stay on this computer; nothing derived from them is sent to a server or an AI\.$/);
  await tick(r, 'p0');
  assert.equal(byT(r.root, 'stock-place')[0]!.getAttribute('aria-checked'), 'true');
  assert.deepEqual(last(r).picks.placeIds, [JITA]);
  assert.deepEqual(last(r).input.stockPlaces, [JITA]);
  assert.equal(text(one(r.root, 'age-stock')), 'Stock read 12 min ago');
  assert.equal(one(r.root, 'age-stock').getAttribute('data-old'), null);
  const rows = byT(r.root, 'stock-row');
  assert.deepEqual(rows.map((x) => x.getAttribute('data-id')), ['s0', 's1']);
  assert.deepEqual(rows.map((x) => text(cls(x, 'in-name')[0]!)), ['Tritanium', 'Titanium Carbide']);
  assert.equal(text(cls(rows[0]!, 'in-num')[0]!), '7,777');
  assert.deepEqual(headOf(rows[0]!), ['Item:0', 'In stock:1', 'Set aside:1']);
  const plan = r.cl.calls.filter((c) => c.op === 'plan').pop()!.p as { stockPlaces?: number[]; snapshots?: { stock?: Record<string, Record<string, number>> } };
  assert.deepEqual(plan.stockPlaces, [JITA]);
  assert.equal(plan.snapshots?.stock?.[String(JITA)]?.['34'], 7777);
});

// a new build site holds nothing, so Assets does not list it; the plan's facility places are offered pre-ticked under the
// consent line, so Track reads stock where the jobs run.
const NEWP = 1022000000077;
const SOT_AT = { ...SOT, structureId: NEWP };
const facChecks = (r: ReturnType<typeof rig>): El[] => byT(one(r.root, 'facility-places'), 'stock-place');
test('Stock: the plan\'s facility places are listed pre-ticked under the consent line, one Assets does not list included', async () => {
  const r = rig({ profiles: [SOT_AT], assets: places });
  await toStock(r);
  const f = facChecks(r);
  assert.deepEqual(f.map((x) => [x.getAttribute('data-id'), x.getAttribute('data-s'), x.getAttribute('aria-checked'), text(x)]), [['f0', 'facility', 'true', '✓Sotiyo Forge']]);
  assert.deepEqual(byT(r.root, 'stock-place').filter((x) => x.getAttribute('data-s') === null).map((x) => x.getAttribute('aria-checked')), ['false', 'false']);
  assert.match(text(one(r.root, 'facility-consent')), /^.*Ticking a facility lets Industry read the quantities you hold there through Assets\. Untick it and that place is not read\. Nothing leaves this computer\.$/);
  assert.equal(one(r.root, 'facility-consent').parent === one(r.root, 'facility-places'), true);
  assert.ok((last(r).input.stockPlaces as number[]).includes(NEWP), 'the facility place reaches the plan');
  assert.ok(last(r).picks.placeIds.includes(NEWP));
  // Unticking stops its read, and coming back to the step does not tick it again.
  await click(f.find((x) => text(x).endsWith('Sotiyo Forge'))!);
  assert.ok(!((last(r).input.stockPlaces ?? []) as number[]).includes(NEWP));
  await next(r.root);
  await click(one(r.root, 'back'));
  assert.equal(facChecks(r).find((x) => text(x).endsWith('Sotiyo Forge'))!.getAttribute('aria-checked'), 'false');
  assert.ok(!((last(r).input.stockPlaces ?? []) as number[]).includes(NEWP));
});

test('Stock: a facility unticked before a reload stays unticked; a profile with no place lists no facility', async () => {
  const storage = new FakeStorage();
  const a = rig({ profiles: [SOT_AT], assets: places, store: await Store.open(storage) });
  await toStock(a);
  await click(facChecks(a).find((x) => text(x).endsWith('Sotiyo Forge'))!);
  await next(a.root);
  await flush();
  const b = rig({ profiles: [SOT_AT], assets: places, store: await Store.open(storage) });
  await b.view.ready;
  await click(one(b.root, 'draft-continue'));
  // saved at Build or buy (step 5), it reopens there; Back to Stock, which has already offered the places
  await click(one(b.root, 'back')); await flush();
  assert.equal(facChecks(b).find((x) => text(x).endsWith('Sotiyo Forge'))!.getAttribute('aria-checked'), 'false');
  assert.ok(!((last(b).input.stockPlaces ?? []) as number[]).includes(NEWP));
  const c = rig({ profiles: [AZB, SOT], assets: places });
  await toStock(c);
  assert.equal(byT(c.root, 'facility-places').length, 0);
  assert.equal(byT(c.root, 'facility-consent').length, 0);
});

test('Stock: a facility Assets also lists is one place: its two checks flip together', async () => {
  const r = rig({ profiles: [{ ...SOT, structureId: STRUCT }], assets: places });
  await toStock(r);
  const p1 = byT(r.root, 'stock-place').find((x) => x.getAttribute('data-id') === 'p1')!;
  assert.equal(p1.getAttribute('aria-checked'), 'true');
  await click(facChecks(r)[0]!);
  assert.equal(p1.getAttribute('aria-checked'), 'false');
  assert.ok(!text(p1).includes('✓'), 'the mark clears too');
  assert.deepEqual(last(r).picks.placeIds, []);
});

test('Stock: a read older than two hours is marked old; count-built and reserve go to the draft', async () => {
  const r = rig({ assets: (a) => { places(a); a.asOf = NOW - 3 * 3600_000; } });
  await toStock(r);
  await tick(r, 'p0');
  assert.equal(text(one(r.root, 'age-stock')), 'Stock read 3 h ago');
  assert.equal(one(r.root, 'age-stock').getAttribute('data-old'), '1');
  await click(one(r.root, 'stock-count-built'));
  assert.deepEqual(last(r).input.reserve, { countBuilt: true });
  await click(one(r.root, 'stock-reserve'));
  assert.deepEqual(last(r).input.reserve, { countBuilt: true, reserve: true });
  assert.equal(one(r.root, 'stock-reserve').getAttribute('aria-checked'), 'true');
});

test('Stock: sharing off is a state with the off tone; the plan counts nothing as owned and Next stays enabled', async () => {
  const r = rig({ assets: (a) => { a.shareStock = false; } });
  await toStock(r);
  const m = one(r.root, 'stock-state');
  assert.equal(m.getAttribute('data-k'), 'off');
  assert.match(text(m), /^Sharing is off in Assets/);
  assert.equal(text(one(r.root, 'age-stock')), 'Stock not read');
  assert.equal(byT(r.root, 'stock-place').length, 0);
  assert.equal(byT(r.root, 'privacy-line').length, 1);
  assert.equal(byT(r.root, 'msg-error').length, 0);
  assert.ok(!disabled(one(r.root, 'next')));
});

test('Stock: a developer-folder install needs the official install', async () => {
  const r = rig({ assets: (a) => { a.official = false; } });
  await toStock(r);
  const m = one(r.root, 'official-state');
  assert.equal(m.getAttribute('data-k'), 'warn');
  assert.match(text(m), /^Needs the official install/);
  assert.match(text(m), /Assets answers built-in plugins only\./);
  assert.equal(byT(r.root, 'stock-state').length, 0);
  assert.ok(!disabled(one(r.root, 'next')));
});

const TWO = [{ id: 90000001, name: 'Main' }, { id: 90000002, name: 'Alt' }];
test('Who: free slots come from the skills and running jobs, an unreadable skill list warns with a sign-in, and every pilot starts in the pool', async () => {
  const r = rig({ characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null },
    assets: (a) => { a.jobs = [bareJob(1, { ownerKey: '90000001' }), bareJob(2, { ownerKey: '90000001' })]; } });
  await toWho(r);
  const rows = byT(r.root, 'pilot-pick').map((b) => cls(b.parent!, 'in-tl').map(text));
  assert.equal(rows[0]![0], 'Manufacturing 4/6 · Reactions 4/4 · Science 1/1');
  assert.equal(rows[1]![0], 'Skills not read');
  const sk = one(r.root, 'skills-state');
  assert.equal(sk.getAttribute('data-k'), 'warn');
  assert.match(text(sk), /^Skills cannot be read for Alt/);
  assert.equal(text(sk.querySelector('[data-t="sign-in"]')!), 'Sign in again');
  assert.equal(byT(r.root, 'official-state').length, 0);
  assert.deepEqual(last(r).picks.characterIds, [90000001, 90000002]);
});

test('Who: a character set to Out leaves the pool and the draft; no assist controls exist, only the note', async () => {
  const r = rig({ characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: MAIN_SKILLS } });
  await toWho(r);
  await pick(r.root, 0, false); // Alt first: equal slots order by name
  assert.deepEqual(last(r).picks.characterIds, [90000001]);
  assert.equal(byT(r.root, 'pilot-pick')[0]!.checked, false);
  const assist = r.root.all().map((x) => x.getAttribute('data-t') ?? '').filter((t) => t.startsWith('assist') && t !== 'assist-note');
  assert.deepEqual(assist, []);
  assert.equal(byT(r.root, 'assist-note').length, 1);
});


// ---- Create stores the load assignment of the pooled pilots whose skills were read ----
async function createdWith(o: Parameters<typeof rig>[0]): Promise<CreateRequest> {
  const reqs: CreateRequest[] = [];
  jobRuns.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT], ...o, create: async (q) => { reqs.push(q); return 'x'; } });
    await toBuild(r);
    await next(r.root);
    await click(one(r.root, 'create'));
    r.view.dispose();
  } finally { jobRuns.on = false; }
  assert.equal(reqs.length, 1);
  return reqs[0]!;
}

test('T6: two pooled characters with skills give an assignment, and Create stores it as the input\'s assignmentUnit', async () => {
  const q = await createdWith({ characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: MAIN_SKILLS } });
  const unit = q.input.assignmentUnit as Record<string, { member: string; characterId: number }> | undefined;
  assert.ok(unit !== undefined && Object.keys(unit).length > 0);
  for (const u of Object.values(unit)) assert.ok([90000001, 90000002].includes(u.characterId));
});

/** A draft stored with `slotLimits`, restored and continued, so the plan step runs under them. */
async function limitedRig(slotLimits: Record<string, Record<string, number>>, extra: Partial<Parameters<typeof rig>[0]> = {}): Promise<{ r: ReturnType<typeof rig>; start: number }> {
  const storage = new FakeStorage();
  const skills = { 90000001: MAIN_SKILLS, 90000002: MAIN_SKILLS };
  const a = rig({ profiles: [AZB, SOT], characters: TWO, skills, store: await Store.open(storage), ...extra });
  await toWho(a);
  const draft = storage.peek(DRAFT_KEY) as WizardDraft;
  storage.poke(DRAFT_KEY, { ...draft, assume: { longestJobS: 2_592_000, fromSlots: false, slotLimits } });
  const b = rig({ profiles: [AZB, SOT], characters: TWO, skills, store: await Store.open(storage), ...extra });
  await b.view.ready;
  await click(one(b.root, 'draft-continue'));
  return { r: b, start: planCalls(b).length };
}

test('T12a: a later pass (the load assignment) is capped by the draft\'s slot limits too', async () => {
  jobRuns.on = true;
  try {
    const { r } = await limitedRig({ '90000001': { manufacturing: 2 } });
    await next(r.root);
    const withAssign = planCalls(r).filter((p) => p.assignmentUnit !== undefined);
    assert.ok(withAssign.length > 0, 'the plan reached pass 2');
    for (const p of withAssign) assert.equal((p.snapshots as { slots: Record<string, Record<string, number>> }).slots['90000001']!.manufacturing, 2, 'pass 2 sends the capped slots');
    r.view.dispose();
  } finally { jobRuns.on = false; }
});

test('T12a: a pilot whose manufacturing and reactions limits are 0 gets no node in the load assignment', async () => {
  jobRuns.on = true;
  try {
    const { r } = await limitedRig({ '90000002': { manufacturing: 0, reactions: 0 } });
    await next(r.root);
    const unit = [...planCalls(r)].reverse().map((p) => p.assignmentUnit as Record<string, { characterId: number }> | undefined).find((u) => u !== undefined);
    assert.ok(unit !== undefined && Object.keys(unit).length > 0, 'the load was assigned');
    for (const u of Object.values(unit)) assert.equal(u.characterId, 90000001);
    r.view.dispose();
  } finally { jobRuns.on = false; }
});

test('T12a: a Reactions limit of 0 alone keeps the reaction node off an idle pilot who has the Reactions skill', async () => {
  jobRuns.on = true;
  try {
    // Both pilots can run reactions by skill (Reactions I). Pilot A holds the big manufacturing node, Pilot B is idle: by load B would take the reaction node.
    const rx = { skills: [...MAIN_SKILLS.skills, { skill_id: 45746, active_skill_level: 1 }] };
    const skills = { 90000001: rx, 90000002: rx };
    const open = await limitedRig({}, { skills });
    await next(open.r.root);
    const units = (r: ReturnType<typeof rig>): Array<Record<string, { characterId: number }>> => planCalls(r).map((p) => p.assignmentUnit as Record<string, { characterId: number }> | undefined).filter((u) => u !== undefined) as never;
    assert.equal(units(open.r).find((u) => u['c'] !== undefined)?.['c']?.characterId, 90000002, 'without the limit the idle pilot takes the reaction node');
    open.r.view.dispose();
    const { r } = await limitedRig({ '90000002': { reactions: 0 } }, { skills });
    await next(r.root);
    const withC = units(r).find((u) => u['c'] !== undefined);
    assert.ok(withC !== undefined, 'the reaction node is assigned to someone');
    assert.equal(withC['c']!.characterId, 90000001, 'with Reactions 0 the node goes to the pilot whose Reactions slots are open');
    assert.equal(withC['b']?.characterId, 90000002, 'his manufacturing stays open to him');
    r.view.dispose();
  } finally { jobRuns.on = false; }
});

test('T6, KI-36: one pooled character gets every node, and Create stores the pool of one', async () => {
  const q = await createdWith({ skills: { 90000001: MAIN_SKILLS } });
  const units = Object.values(q.input.assignmentUnit as Record<string, { characterId: number }>);
  assert.ok(units.length > 0 && units.every((u) => u.characterId === 90000001));
  assert.deepEqual(q.assume?.spread, { pilots: [90000001], own: [] });
  assert.equal(q.input.assistPins, undefined, 'the engine orders the jobs of one pilot, so no job is pinned');
});

test('T6, KI-36: one pooled character whose skills were not read stores no assignmentUnit and no pool', async () => {
  const q = await createdWith({ skills: { 90000001: null } });
  assert.equal(q.input.assignmentUnit, undefined);
  assert.equal(q.assume?.spread, undefined);
});

test('T6 (S1): a pooled character whose skills were not read gets no node', async () => {
  const q = await createdWith({ characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null } });
  const units = Object.values(q.input.assignmentUnit as Record<string, { characterId: number }>);
  assert.ok(units.length > 0 && units.every((u) => u.characterId === 90000001), 'the pilot with skills carries the plan');
  assert.deepEqual(q.assume?.spread, { pilots: [90000001], own: [] });
});

test('M8 T2.4: pin-stage on a stage adds one assistPins entry with that stage as target and no assignmentUnit', async () => {
  const r = rig({ characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: MAIN_SKILLS } });
  await toWho(r);
  const pins = (): El[] => byT(r.root, 'pin-stage');
  // One chip per stage the plan has, in stage order; none is pinned yet.
  assert.deepEqual(pins().map((p) => p.getAttribute('data-id')), ['reactions', 'capital-components', 'hull-assembly']);
  assert.deepEqual(pins().map((p) => [text(p).trim(), p.getAttribute('data-s')]), [['Reactions', null], ['Capital components', null], ['Hull assembly', null]]);
  assert.equal(last(r).input.assistPins, undefined);
  await click(pins()[0]!);
  assert.deepEqual([text(pins()[0]!).trim(), pins()[0]!.getAttribute('data-s')], ['Reactions → Main', 'manual']);
  assert.deepEqual(last(r).input.assistPins, [{ target: 'reactions', characterId: 90000001 }]);
  assert.equal(last(r).input.assignmentUnit, undefined);
  // A second click moves the pin to the next pooled character, a third clears it.
  await click(pins()[0]!);
  assert.deepEqual(last(r).input.assistPins, [{ target: 'reactions', characterId: 90000002 }]);
  await click(pins()[0]!);
  assert.equal(last(r).input.assistPins, undefined);
  assert.equal(pins()[0]!.getAttribute('data-s'), null);
  // A pin to a character set to Out is not sent.
  await click(pins()[2]!);
  assert.deepEqual(last(r).input.assistPins, [{ target: 'hull-assembly', characterId: 90000001 }]);
  await pick(r.root, 1, false); // Alt sorts before Main on equal slots, so Main is the second card
  assert.equal(last(r).input.assistPins, undefined);
  assert.equal(last(r).input.assignmentUnit, undefined);
});

test('K1 review: a pin-stage chip is a keyboard button; Enter and Space pin like a click, another key does nothing', async () => {
  const r = rig({ characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: MAIN_SKILLS } });
  await toWho(r);
  const pins = (): El[] => byT(r.root, 'pin-stage');
  for (const p of pins()) {
    assert.equal(p.getAttribute('role'), 'button');
    assert.equal(p.getAttribute('tabindex'), '0');
    assert.equal(p.getAttribute('class'), 'in-chip', 'no class the board lacks');
  }
  pins()[0]!.fire('keydown', { key: 'a' });
  await flush();
  assert.equal(last(r).input.assistPins, undefined);
  const ev = pins()[0]!.fire('keydown', { key: 'Enter' });
  assert.equal(ev.defaultPrevented, true);
  await flush();
  assert.deepEqual(last(r).input.assistPins, [{ target: 'reactions', characterId: 90000001 }]);
  const sp = pins()[0]!.fire('keydown', { key: ' ' });
  assert.equal(sp.defaultPrevented, true, 'Space does not scroll the page');
  await flush();
  assert.deepEqual(last(r).input.assistPins, [{ target: 'reactions', characterId: 90000002 }]);
});

test('M8 T2.4: a stage pin reaches the Plan call and survives a draft restore', async () => {
  const storage = new FakeStorage();
  const skills = { 90000001: MAIN_SKILLS, 90000002: MAIN_SKILLS };
  const r = rig({ profiles: [AZB, SOT], characters: TWO, skills, store: await Store.open(storage) });
  await toWho(r);
  await click(byT(r.root, 'pin-stage')[2]!);
  await next(r.root);
  const input = lastPlan(r);
  assert.deepEqual(input.assistPins, [{ target: 'hull-assembly', characterId: 90000001 }]);
  assert.equal(input.assignmentUnit, undefined);
  await flush();
  const b = rig({ profiles: [AZB, SOT], characters: TWO, skills, store: await Store.open(storage) });
  await b.view.ready;
  await click(one(b.root, 'draft-continue'));
  await click(one(b.root, 'back'));
  const hull = byT(b.root, 'pin-stage').find((p) => p.getAttribute('data-id') === 'hull-assembly')!;
  assert.deepEqual([text(hull).trim(), hull.getAttribute('data-s')], ['Hull assembly → Main', 'manual']);
});

test('Who: the official install cannot read running jobs, so free slots are unknown', async () => {
  const r = rig({ skills: { 90000001: MAIN_SKILLS }, assets: (a) => { a.official = false; } });
  await toWho(r);
  const box = one(r.root, 'pilot-pick');
  assert.equal(box.parent!.querySelector('[data-s="unknown"]') !== null, true);
  assert.equal(cls(box.parent!, 'in-tl').map(text)[0], 'Manufacturing 6 · Reactions 4 · Science 1');
  const m = one(r.root, 'official-state');
  assert.equal(m.getAttribute('data-k'), 'warn');
  assert.match(text(m), /^Running jobs are unavailable/);
});

test('Review: an incomplete plan (a type with no price) shows a dash in the cost tiles, not 0.00 or a low sum', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null } });
  planGate.incomplete = true;
  await toReview(r);
  assert.deepEqual(cls(one(r.root, 'review-summary'), 'in-tile').map(text), ['Jobs3', 'Cost after stock—', 'Fees (included)—', 'Done in6 d']);
});

const BLOCK_AVATAR = { code: 'supercap_requires_sotiyo', typeId: AVATAR, node: `${AVATAR}:1`, severity: 'blocking' };
const BLOCK_ENGINE = { code: 'reaction_highsec', typeId: ENGINE, node: `${ENGINE}:1`, severity: 'blocking' };

test('Review (IND-REVIEW F1-R): a blocked node gets a message with Edit places, a Blocked row, dashes for the cost, and a note that Create still builds the parts', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null } });
  planGate.warnings = [BLOCK_AVATAR]; planGate.incomplete = true; planGate.drop = ['a'];
  await toReview(r);
  const m = byT(r.root, 'blocked-step');
  assert.equal(m.length, 1);
  assert.match(text(m[0]!), /^Hull assembly \(Avatar\) is blockedA titan or supercarrier needs a Sotiyo in null security space\. Its parts are planned; pick a null-sec Sotiyo for the hull in Where\.Edit places$/);
  assert.equal(m[0]!.getAttribute('data-k'), 'warn');
  const tiles = cls(one(r.root, 'review-summary'), 'in-tile');
  assert.deepEqual(tiles.map(text).slice(0, 3), ['Jobs2', 'Cost after stock—', 'Fees (included)—']);
  assert.equal(cls(tiles[1]!, 'in-big')[0]!.getAttribute('title'), 'Not counted while Hull assembly is blocked.');
  assert.equal(cls(tiles[2]!, 'in-big')[0]!.getAttribute('title'), 'Not counted while Hull assembly is blocked.');
  assert.match(text(one(r.root, 'blocked-amounts')), /^Amounts for Hull assembly follow its place; they change when you pick one that can build it\.$/);
  const rows = byT(r.root, 'review-stage').map(text);
  assert.ok(rows.some((t) => /^Hull assembly—Blocked$/.test(t)), rows.join('|'));
  assert.equal(byT(r.root, 'stage-state').length, 1);
  assert.equal(byT(r.root, 'stage-state')[0]!.getAttribute('data-s'), 'blocked');
  assert.match(text(one(r.root, 'partial-plan')), /^Creates a project for the parts; Hull assembly stays blocked until its place can build it\.$/);
  assert.equal(disabled(one(r.root, 'create')), false);
  await click(one(m[0]!, 'edit-places'));
  assert.ok(byT(r.root, 'facility-pick').length > 0, 'Edit places goes to Where');
});

test('Review (IND-REVIEW F1-R): a plan with no jobs turns Create off and says why, with dashes and the zero-job line', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null } });
  planGate.warnings = [BLOCK_AVATAR]; planGate.incomplete = true; planGate.drop = ['a', 'b', 'c'];
  await toReview(r);
  const why = 'The plan builds nothing: Hull assembly (Avatar) is blocked.';
  assert.match(text(byT(r.root, 'blocked-step')[0]!), /Nothing else is planned until it has one; pick a null-sec Sotiyo for it in Where\./);
  assert.deepEqual(cls(one(r.root, 'review-summary'), 'in-tile').map(text).slice(0, 3), ['Jobs0', 'Cost after stock—', 'Fees (included)—']);
  assert.match(text(one(r.root, 'plan-state')), /^No jobs planned; 1 step is blocked\./);
  assert.equal(byT(r.root, 'blocked-amounts').length, 0);
  assert.equal(text(one(r.root, 'create-reason')), why);
  const create = one(r.root, 'create');
  assert.equal(disabled(create), true);
  assert.equal(create.getAttribute('title'), why);
  assert.equal(byT(r.root, 'partial-plan').length, 0);
});

test('Review (IND-REVIEW F1-R): two blocked nodes draw two messages and two Blocked rows', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null } });
  planGate.warnings = [BLOCK_AVATAR, BLOCK_ENGINE]; planGate.incomplete = true; planGate.drop = ['a', 'b'];
  await toReview(r);
  assert.equal(byT(r.root, 'blocked-step').length, 2);
  assert.equal(byT(r.root, 'stage-state').length, 2);
});

const BLOCK_LIMIT = { code: 'job_limit', typeId: AVATAR, node: `${AVATAR}:1`, severity: 'blocking' };

test('Review (IND-REVIEW fix b): a job-limit block names the cause only: no place advice, no Edit places, and the partial note does not promise a place', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null } });
  planGate.warnings = [BLOCK_LIMIT]; planGate.incomplete = true; planGate.drop = ['a'];
  await toReview(r);
  const m = byT(r.root, 'blocked-step');
  assert.equal(m.length, 1);
  assert.equal(text(m[0]!), 'Hull assembly (Avatar) is blockedA step would need more jobs than a plan can hold; it is not planned.');
  assert.equal(byT(m[0]!, 'edit-places').length, 0);
  assert.equal(text(one(r.root, 'partial-plan')), 'Creates a project for the parts; Hull assembly stays blocked.');
});

test('Review (IND-REVIEW fix b): a placement block keeps its advice, the button and the "until its place can build it" note', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null } });
  planGate.warnings = [BLOCK_AVATAR]; planGate.incomplete = true; planGate.drop = ['a'];
  await toReview(r);
  assert.equal(byT(byT(r.root, 'blocked-step')[0]!, 'edit-places').length, 1);
  assert.equal(text(one(r.root, 'partial-plan')), 'Creates a project for the parts; Hull assembly stays blocked until its place can build it.');
});

test('Build or buy (IND-REVIEW fix b): a job-limit block keeps "Blocked: ..." but offers no Edit places; a placement block does', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  planGate.warnings = [BLOCK_LIMIT]; planGate.incomplete = true; planGate.drop = ['a'];
  await toBuild(r);
  const rowOf = byT(r.root, 'decision-row').find((x) => byT(x, 'blocked-note').length > 0);
  assert.ok(rowOf !== undefined);
  assert.equal(text(one(rowOf, 'blocked-note').childNodes[0] as never), 'Blocked: A step would need more jobs than a plan can hold; it is not planned');
  assert.equal(byT(rowOf, 'edit-places').length, 0);
  r.view.dispose();
});

test('Review (IND-REVIEW F1-R): a complete plan draws no blocked message, no note and keeps Create on', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null } });
  await toReview(r);
  assert.equal(byT(r.root, 'blocked-step').length, 0);
  assert.equal(byT(r.root, 'partial-plan').length + byT(r.root, 'create-reason').length, 0);
  assert.equal(disabled(one(r.root, 'create')), false);
});

test('Review (IND-REVIEW F4): Done in is a dash at 0 jobs; with a blocked node it counts the planned jobs and says the blocked stage is not counted', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null } });
  planGate.warnings = [BLOCK_AVATAR]; planGate.incomplete = true; planGate.drop = ['a'];
  await toReview(r);
  let chain = cls(one(r.root, 'review-summary'), 'in-tile')[3]!;
  assert.match(text(chain), /^Done in\d/);
  assert.equal(cls(chain, 'in-big')[0]!.getAttribute('title'), 'The blocked Hull assembly is not counted.');
  const z = rig({ profiles: [AZB, SOT], characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null } });
  planGate.warnings = [BLOCK_AVATAR]; planGate.incomplete = true; planGate.drop = ['a', 'b', 'c'];
  await toReview(z);
  chain = cls(one(z.root, 'review-summary'), 'in-tile')[3]!;
  assert.equal(text(chain), 'Done in—');
});

/** The engine jobs run side by side: a second Engine job of 1.5 days starts half a day after job b (2 days), so the stage takes 2 days for 3.5 days of work. */
const besideB = (r: ReturnType<typeof rig>): void => {
  const plan = r.cl.plan.bind(r.cl);
  (r.cl as unknown as { plan: (p: Record<string, unknown>) => Promise<unknown> }).plan = async (p) => {
    const x = await plan(p) as { jobs: Array<{ id: string; typeId: number; activity: number; seconds: number; start: number; end: number }> };
    const b = x.jobs.find((j) => j.id === 'b');
    return b === undefined ? x : { ...x, jobs: [...x.jobs, { ...b, id: 'b2', seconds: 129_600, start: b.start + 43_200, end: b.start + 172_800 }] };
  };
};

test('Stage time (IND-TRUTH): Build or buy and Review show the same first start to last end for jobs that run side by side; Review names the work in the title', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  besideB(r);
  await toBuild(r);
  assert.ok(byT(r.root, 'days-added').map(text).includes('2 d'), byT(r.root, 'days-added').map(text).join('|'));
  await next(r.root);
  const stage = byT(r.root, 'review-stage').find((x) => text(cls(x, 'in-name')[0]!) === 'Capital components')!;
  const mono = cls(stage, 'in-mono');
  assert.deepEqual(mono.map(text), ['2', '2 d']);
  assert.equal(mono[1]!.getAttribute('title'), 'First job start to last job end of the stage: 2 d; 2 jobs, 3.5 d of work');
  r.view.dispose();
});

test('Stage time (IND-TRUTH): Review\'s "Done in" reads exactly as Build or buy\'s, also for a plan of 6 days and 10 hours', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  const plan = r.cl.plan.bind(r.cl);
  (r.cl as unknown as { plan: (p: Record<string, unknown>) => Promise<unknown> }).plan = async (p) => {
    const x = await plan(p) as { jobs: Array<{ id: string; seconds: number; end: number }> };
    return { ...x, jobs: x.jobs.map((j) => (j.id === 'a' ? { ...j, seconds: j.seconds + 36_000, end: j.end + 36_000 } : j)) };
  };
  await toBuild(r);
  const doneIn = text(cls(one(r.root, 'done-in'), 'in-big')[0]!).split(' · ')[0]!;
  assert.equal(doneIn, '6 d');
  await next(r.root);
  const chain = cls(one(r.root, 'review-summary'), 'in-tile')[3]!;
  assert.equal(text(cls(chain, 'in-lab')[0]!), 'Done in');
  assert.equal(text(cls(chain, 'in-big')[0]!), doneIn);
  r.view.dispose();
});

test('Review: the summary tiles, one row per stage, no what-if plan, the assumed-blueprint check and the best-trained-pilot line', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null } });
  await toBuild(r);
  const before = planCalls(r).length;
  await next(r.root);
  assert.equal(text(tags(one(r.root, 'step-body'), 'h3')[0]!), 'Review');
  assert.equal(byT(r.root, 'next').length, 0);
  // Review draws the plan it was given: no plan per job group, which held a very large plan back for minutes.
  assert.deepEqual(planCalls(r).slice(before).filter((p) => JSON.stringify(p.decisions ?? {}) !== '{}'), [], 'Review plans no what-if purchase');
  assert.deepEqual(cls(one(r.root, 'review-summary'), 'in-tile').map(text), ['Jobs3', 'Cost after stock2,000 ISK', 'Fees (included)30 ISK', 'Done in6 d']);
  assert.equal(cls(one(r.root, 'review-summary'), 'in-big').map((x) => x.getAttribute('title'))[1], '2,000.00 ISK', 'the tile keeps the full figure in its title');
  assert.deepEqual(byT(r.root, 'review-stage').map((x) => text(cls(x, 'in-name')[0]!)), ['Reactions', 'Capital components', 'Hull assembly']);
  assert.deepEqual(byT(r.root, 'review-stage').map((x) => cls(x, 'in-mono').map(text)), [['1', '1 d'], ['1', '2 d'], ['1', '3 d']]);
  assert.equal(byT(r.root, 'review-tip').length, 0);
  assert.match(text(one(r.root, 'review-summary').parent!), /times assume the best-trained character/);
  // the review keeps to "character"; the board's own slot toggle ("By pilot") is outside them
  assert.doesNotMatch(text(one(r.root, 'step-body')).replace(text(one(r.root, 'time-lane')), '').replace(text(one(r.root, 'start-list')), ''), /\bpilot/i);
  assert.equal(byT(r.root, 'plan-state').length, 1);
  assert.match(text(one(r.root, 'plan-state')), /^3 jobs, \d+ steps\. /);
  assert.equal(byT(r.root, 'store-full').length, 0);
});

test('Review (F2): one job and one node read in the singular ("1 job, 2 nodes", never "1 jobs")', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  await r.view.ready;
  await type(r.root, 'target-search', 'Ishtar');
  await click(byT(r.root, 'target-row').find((x) => text(x).startsWith('Ishtar'))!);
  for (let i = 0; i < 6 && byT(r.root, 'plan-state').length === 0; i++) await next(r.root);
  assert.match(text(one(r.root, 'plan-state')), /^1 job, 2 steps\. All times assume/);
});

/** The head row of the table that holds `row`, as "label:num" per cell ("Jobs:1" when the head cell is right-aligned). */
const headOf = (row: El): string[] => row.parent!.kids.find((k) => k.hasClass('in-head'))!.kids.map((k) => `${text(k)}:${k.hasClass('in-num') ? 1 : 0}`);

test('Review (F3): a right-aligned number column has a right-aligned head, so the jobs count sits under JOBS, not under DURATION', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  await r.view.ready;
  await type(r.root, 'target-search', 'Ishtar');
  await click(byT(r.root, 'target-row').find((x) => text(x).startsWith('Ishtar'))!);
  for (let i = 0; i < 6 && byT(r.root, 'plan-state').length === 0; i++) await next(r.root);
  const stage = byT(r.root, 'review-stage')[0]!;
  assert.equal(cls(stage, 'in-num').map(text).join('|'), '1');
  assert.deepEqual(headOf(stage), ['Stage:0', 'Jobs:1', 'Duration:0']);
});

test('Review (KI-44): the slot lane counts the slots the project may use (its limit), not all slots of the pilot', async () => {
  const labels = async (limits: Record<string, Record<string, number>>): Promise<string[]> => {
    const { r } = await limitedRig(limits);
    try {
      for (let i = 0; i < 12 && byT(r.root, 'slots-by-pilot').length === 0; i++) await next(r.root);
      return cls(byT(r.root, 'time-lane').find((x) => byT(x, 'slots-by-pilot').length > 0)!, 'in-slotl').map(text);
    } finally { r.view.dispose(); }
  };
  const open = await labels({});
  const cut = await labels({ '90000001': { manufacturing: 1, science: 1, reactions: 1 }, '90000002': { manufacturing: 1, science: 1, reactions: 1 } });
  const n = (l: string): number => Number(/· (\d+)(?:\/\d+)? slots?$/.exec(l)![1]);
  assert.ok(open.length > 0 && n(open[0]!) > 3, open.join('|'));
  assert.deepEqual(cut.slice(0, 2).map(n), [3, 3], cut.join('|'));
});

test('Review (IND-M1 item 3): the slot lane and the start list follow the chips, By item redraws in place and a redraw keeps it', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  await r.view.ready;
  await type(r.root, 'target-search', 'Ishtar');
  await click(byT(r.root, 'target-row').find((x) => text(x).startsWith('Ishtar'))!);
  for (let i = 0; i < 6 && byT(r.root, 'plan-state').length === 0; i++) await next(r.root);
  assert.equal(byT(r.root, 'time-lane').length, 1);
  assert.equal(one(r.root, 'slots-by-pilot').getAttribute('aria-pressed'), 'true');
  const lines = cls(one(r.root, 'start-list'), 'in-tl').map(text).filter((l) => !l.startsWith('The project keeps'));
  assert.ok(lines.length > 0 && lines.every((l) => /^Day \d+ · /.test(l)), lines.join('|'));
  assert.equal(byT(r.root, 'start-copy').length, 1);
  await click(one(r.root, 'slots-by-item'));
  assert.equal(one(r.root, 'slots-by-item').getAttribute('aria-pressed'), 'true');
  assert.equal(byT(r.root, 'time-lane').length, 1);
  r.view.dispose();
});

test('Review (F4): the summary line is one name span, so the copy button follows the whole line and leaves no gap after "× 1"', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  await r.view.ready;
  await type(r.root, 'target-search', 'Ishtar');
  await click(byT(r.root, 'target-row').find((x) => text(x).startsWith('Ishtar'))!);
  for (let i = 0; i < 6 && byT(r.root, 'plan-state').length === 0; i++) await next(r.root);
  const item = byT(one(r.root, 'step-body'), 'item')[0]!;
  const kids = item.kids;
  assert.match(text(kids[1]!), /^Ishtar × 1 · PI bought · pool of \d+$/);
  assert.equal(kids[kids.length - 1]!.getAttribute('data-t'), 'copy-name');
  assert.equal(item.parent!.kids.length, 1, 'no text after the item cell');
});

test('Review: an assumed blueprint is listed as a check, and blueprints outside the ticked places are named', async () => {
  const r = rig({ profiles: [AZB, SOT], assets: (a) => { places(a); a.blueprints = [blueprintRow(11568, STRUCT, { me: 10, te: 20 }), blueprintRow(21010, JITA)]; } });
  await toBlueprints(r);
  const form = byT(r.root, 'bp-row').find((x) => text(x).startsWith('Titanium Carbide'))!;
  assert.equal(byT(form, 'bp-me').length, 0, 'a formula has no ME input');
  await next(r.root);
  await tick(r, 'p0');
  await next(r.root); await next(r.root); await next(r.root);
  const checks = byT(r.root, 'review-check').map(text);
  // A formula has no ME or TE, so it is never an assumed level and the review does not list it as one.
  assert.ok(!checks.some((c) => /reaction formula/.test(c)), checks.join('|'));
  assert.equal(byT(r.root, 'assumed-more').length, 0);
  assert.ok(checks.some((c) => /^Avatar Blueprint is outside the places you ticked/.test(c)), checks.join('|'));
});

const planCalls = (r: ReturnType<typeof rig>): Array<Record<string, unknown>> => r.cl.calls.filter((c) => c.op === 'plan').map((c) => c.p as Record<string, unknown>);
/** The engine call that asks whether the targets need invention (targets and an invention block, nothing else); made once per target set, not per generation. */
const isDetect = (p: Record<string, unknown>): boolean => Object.keys(p).sort().join() === 'invention,skills,targets';
const lastPlan = (r: ReturnType<typeof rig>): Record<string, unknown> => { const a = planCalls(r); return a[a.length - 1]!; };
const THREE = [...TWO, { id: 90000003, name: 'Third' }];

test('Review (T6.1, F3): the engine rule_unverified notes (material_tie, time_rounding) are not shown; fee_rule_unverified is a plain check', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  planGate.warnings = [{ code: 'rule_unverified', detail: 'time_rounding: job seconds round ceil' }, { code: 'rule_unverified', detail: 'material_tie: ties break by key' }, { code: 'fee_rule_unverified', detail: 'exordium: the Exordium fee rules are not modelled' }];
  await toReview(r);
  const checks = byT(r.root, 'review-check').map(text);
  assert.ok(checks.includes('The special job fees of Exordium are not known yet; the plan counts the usual fees there'), checks.join('|'));
  assert.ok(!checks.some((c) => /rule_unverified|time_rounding|material_tie|Not yet confirmed in game/.test(c)), checks.join('|'));
});

test('Review (F2): the target keeps its chip; the other assumed blueprints and formulas are one chip with a names list behind a link', async () => {
  bulkBp.bp = 30; bulkBp.rx = 15;
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toReview(r);
    const checks = byT(r.root, 'review-check').map(text);
    // 30 bulk plus the stub's own Engine blueprint: 31 blueprints besides the Avatar's; the 16 formulas are not assumed levels.
    assert.ok(checks.includes('Avatar Blueprint assumed: ME 10 / TE 20'), checks.join('|'));
    assert.ok(checks.includes('31 blueprints you do not own are assumed at ME 10 / TE 20'), checks.join('|'));
    assert.equal(checks.filter((c) => /assumed/.test(c)).length, 2, checks.join('|'));
    assert.equal(byT(r.root, 'assumed-list').length, 0);
    const more = one(r.root, 'assumed-more');
    assert.equal(more.getAttribute('aria-expanded'), 'false');
    await click(more);
    const names = text(one(r.root, 'assumed-list')).split(', ');
    assert.equal(names.length, 31);
    assert.ok(names.includes('Bulk 0 Blueprint') && !names.some((n) => /Formula/.test(n)) && !names.includes('Avatar Blueprint'), names.join('|'));
    assert.equal(one(r.root, 'assumed-more').getAttribute('aria-expanded'), 'true');
    await click(one(r.root, 'assumed-more'));
    assert.equal(byT(r.root, 'assumed-list').length, 0);
  } finally { bulkBp.bp = 0; bulkBp.rx = 0; }
});

test('Review (F2): formulas only, and blueprints only, get their own wording; nothing assumed besides the target gives no summary', async () => {
  const withOwned = (a: FakeAssets, ids: number[]): void => { places(a); a.blueprints = [blueprintRow(11568, STRUCT, { me: 10, te: 20 }), ...ids.map((id) => blueprintRow(id, STRUCT, { me: 10, te: 20 }))]; };
  // The Engine blueprint owned: only the Carbide formula is left, and a formula is never assumed, so no summary.
  const f = rig({ profiles: [AZB, SOT], assets: (a) => withOwned(a, [21010]) });
  await toReview(f);
  assert.ok(!byT(f.root, 'review-check').map(text).some((c) => /you do not own/.test(c)));
  // The Carbide formula owned: only the Engine blueprint.
  const b = rig({ profiles: [AZB, SOT], assets: (a) => withOwned(a, [46166]) });
  await toReview(b);
  const bc = byT(b.root, 'review-check').map(text);
  assert.ok(bc.includes('1 blueprint you do not own is assumed at ME 10 / TE 20'), bc.join('|'));
  assert.equal(byT(b.root, 'assumed-more').length, 1);
  // Both owned: no summary, no toggle.
  const n = rig({ profiles: [AZB, SOT], assets: (a) => withOwned(a, [21010, 46166]) });
  await toReview(n);
  assert.equal(byT(n.root, 'assumed-more').length, 0);
  assert.ok(!byT(n.root, 'review-check').map(text).some((c) => /you do not own/.test(c)));
});

test('Review (fix d, A3): the partial-plan note is not shown while Create is off for another reason', async () => {
  // the store is full
  const full = rig({ profiles: [AZB, SOT], storeFull: true });
  planGate.warnings = [BLOCK_AVATAR]; planGate.incomplete = true; planGate.drop = ['a'];
  await toReview(full);
  assert.equal(disabled(one(full.root, 'create')), true);
  assert.equal(byT(full.root, 'partial-plan').length, 0, 'no "Creates a project" promise beside a full store');
  full.view.dispose();
});

test('Review (fix d, A3): a new plan clears the old reason, so a zero-job plan does not keep Create off while the next one is made', async () => {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 }, assets: (a) => { places(a); a.blueprints = [blueprintRow(11568, STRUCT, { me: 10, te: 20 })]; } });
  planGate.warnings = [BLOCK_AVATAR]; planGate.incomplete = true; planGate.drop = ['a', 'b', 'c'];
  await toBlueprints(r);
  await next(r.root); await tick(r, 'p0'); await next(r.root); await next(r.root); await next(r.root);
  assert.equal(disabled(one(r.root, 'create')), true);
  assert.equal(byT(r.root, 'create-reason').length, 1);
  // a late price draws Review again at a new price epoch: that plan is held
  let release: () => void = () => undefined;
  planGate.p = new Promise<void>((res) => { release = res; });
  planGate.warnings = []; planGate.incomplete = false; planGate.drop = [];
  q.put({ ...est(CARBIDE, 1700), state: 'depth', pending: false });
  await flush();
  assert.equal(byT(r.root, 'create-reason').length, 0, 'the old plan\'s reason is gone while the new plan is made');
  release(); await settle(); await settle();
  assert.equal(disabled(one(r.root, 'create')), false);
  r.view.dispose();
});

test('Review (IR fix 1): Show names works in place; the button keeps its focus and the late price subscription is still armed', async () => {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 }, assets: (a) => { places(a); a.blueprints = [blueprintRow(11568, STRUCT, { me: 10, te: 20 })]; } });
  try {
    await toBlueprints(r);
    await next(r.root); await tick(r, 'p0'); await next(r.root); await next(r.root); await next(r.root);
    const more = one(r.root, 'assumed-more');
    assert.equal(more.getAttribute('aria-expanded'), 'false');
    assert.equal(q.subs.size > 0, true, 'the hub cell is still pending, so Review watches for it');
    const plans = mainPlans(r, 0);
    doc.activeElement = null;
    more.focus();
    await click(more);
    assert.equal(one(r.root, 'assumed-more') === more, true, 'the same button node');
    assert.equal(doc.activeElement === more, true, 'the focus stays');
    assert.equal(more.getAttribute('aria-expanded'), 'true');
    assert.equal(text(more), 'Hide names');
    assert.equal(byT(r.root, 'assumed-list').length, 1);
    assert.equal(mainPlans(r, 0), plans, 'no plan was asked for');
    assert.equal(q.subs.size > 0, true, 'the price subscription survived the click');
    q.put({ ...est(CARBIDE, 1700), state: 'depth', pending: false });
    await sleep(30); await flush(); await settle();
    assert.equal(mainPlans(r, 0), plans + 1, 'the late price re-planned Review');
    assert.equal(byT(r.root, 'assumed-list').length, 1, 'the list is still open after the redraw');
    assert.equal(one(r.root, 'assumed-more').getAttribute('aria-expanded'), 'true');
  } finally { r.view.dispose(); }
});

/** Review with the first place (Jita) ticked and the listed blueprints owned at the given place; the rest are assumed. */
async function outsideRig(owned: Array<[number, number]>, rx = 0) {
  bulkBp.rx = rx;
  const r = rig({ profiles: [AZB, SOT], assets: (a) => { places(a); a.blueprints = owned.map(([id, at]) => blueprintRow(id, at, { me: 10, te: 20 })); } });
  // A throw while the Review is reached must not leave rx set for the later tests or the rig undisposed.
  try {
    await toBlueprints(r);
    await next(r.root); await tick(r, 'p0'); await next(r.root); await next(r.root); await next(r.root);
  } catch (e) { bulkBp.rx = 0; r.view.dispose(); throw e; }
  return r;
}
const bodyT = (r: ReturnType<typeof rig>): string[] => one(r.root, 'step-body').kids.map((k) => k.getAttribute('data-t') ?? k.tag);

test('Review (IR fix 2): more than one blueprint outside the ticked places is one summary chip with the names behind a toggle', async () => {
  const r = await outsideRig([[11568, STRUCT], [21010, STRUCT]]);
  try {
    const checks = byT(r.root, 'review-check').map(text);
    assert.ok(checks.includes('2 blueprints you own are outside the places you ticked'), checks.join('|'));
    assert.equal(checks.filter((c) => /is outside the places/.test(c)).length, 0, 'no per-name chip');
    const more = one(r.root, 'outside-more');
    assert.equal(more.getAttribute('type'), 'button');
    assert.equal(text(more), 'Show names');
    assert.equal(more.getAttribute('aria-expanded'), 'false');
    assert.equal(byT(r.root, 'outside-list').length, 0);
    doc.activeElement = null; more.focus();
    await click(more);
    assert.equal(one(r.root, 'outside-more') === more, true, 'the same node');
    assert.equal(doc.activeElement === more, true, 'the focus stays');
    assert.equal(more.getAttribute('aria-expanded'), 'true');
    assert.equal(text(more), 'Hide names');
    assert.deepEqual(text(one(r.root, 'outside-list')).split(', ').sort(), ['Avatar Blueprint', 'Capital Propulsion Engine Blueprint']);
    await click(more);
    assert.equal(byT(r.root, 'outside-list').length, 0);
    assert.equal(text(more), 'Show names');
  } finally { bulkBp.rx = 0; r.view.dispose(); }
});

test('Review (IR fix 2): the summary names formulas, or blueprints and formulas, by what is outside', async () => {
  const BX = 910000 + 100000;
  const only = await outsideRig([[11568, JITA], [21010, JITA], [46166, JITA], [BX, STRUCT], [BX + 1, STRUCT]], 2);
  try {
    const t = byT(only.root, 'review-check').map(text);
    assert.ok(t.includes('2 reaction formulas you own are outside the places you ticked'), t.join('|'));
  } finally { bulkBp.rx = 0; only.view.dispose(); }
  const mixed = await outsideRig([[11568, STRUCT], [21010, JITA], [46166, JITA], [BX, STRUCT], [BX + 1, JITA]], 2);
  try {
    const t = byT(mixed.root, 'review-check').map(text);
    assert.ok(t.includes('2 blueprints and formulas you own are outside the places you ticked'), t.join('|'));
  } finally { bulkBp.rx = 0; mixed.view.dispose(); }
});

test('Review (IR fix 2): both name lists open sit in order after the chips and each toggle leaves the other alone', async () => {
  const r = await outsideRig([[11568, STRUCT], [46166, STRUCT]]);
  try {
    assert.equal(byT(r.root, 'assumed-more').length, 1);
    await click(one(r.root, 'outside-more'));
    await click(one(r.root, 'assumed-more'));
    const order = bodyT(r);
    const ci = one(r.root, 'step-body').kids.indexOf(byT(r.root, 'review-check')[0]!.parent!);
    assert.equal(order[ci + 1], 'assumed-list', order.join('|'));
    assert.equal(order[ci + 2], 'outside-list', order.join('|'));
    await click(one(r.root, 'assumed-more'));
    assert.equal(bodyT(r)[ci + 1], 'outside-list', 'closing assumed leaves outside open');
    assert.equal(one(r.root, 'outside-more').getAttribute('aria-expanded'), 'true');
    await click(one(r.root, 'assumed-more'));
    assert.deepEqual(bodyT(r).slice(ci + 1, ci + 3), ['assumed-list', 'outside-list'], 'reopening puts it before the outside list');
    await click(one(r.root, 'outside-more'));
    assert.equal(byT(r.root, 'outside-list').length, 0);
    assert.equal(one(r.root, 'assumed-more').getAttribute('aria-expanded'), 'true');
    assert.equal(byT(r.root, 'assumed-list').length, 1);
  } finally { r.view.dispose(); }
});

test('Review (fix round 2, N1): while a zero-job or partial plan is planned again, Create stays off and shows no reason; it settles on the new plan', async () => {
  for (const drop of [['a', 'b', 'c'], ['a']]) {
    const q = quickPrices([pend(est(CARBIDE, 1300))]);
    const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 }, assets: (a) => { places(a); a.blueprints = [blueprintRow(11568, STRUCT, { me: 10, te: 20 })]; } });
    planGate.warnings = [BLOCK_AVATAR]; planGate.incomplete = true; planGate.drop = drop;
    await toBlueprints(r);
    await next(r.root); await tick(r, 'p0'); await next(r.root); await next(r.root); await next(r.root);
    const zero = drop.length === 3;
    assert.equal(disabled(one(r.root, 'create')), zero);
    // a late price draws Review again at a new price epoch; the same plan is asked for again and held
    let release: () => void = () => undefined;
    planGate.p = new Promise<void>((res) => { release = res; });
    q.put({ ...est(CARBIDE, 1700), state: 'depth', pending: false });
    await flush();
    assert.equal(disabled(one(r.root, 'create')), true, 'Create is off while the engine is asked');
    assert.equal(byT(r.root, 'create-reason').length + byT(r.root, 'partial-plan').length, 0, 'no reason of the old plan, none of the new one yet');
    assert.equal(one(r.root, 'create').getAttribute('title'), null);
    release(); await settle(); await settle();
    assert.equal(disabled(one(r.root, 'create')), zero, 'the new plan decides');
    assert.equal(byT(r.root, zero ? 'create-reason' : 'partial-plan').length, 1);
    r.view.dispose();
  }
});

test('Review (fix round 3): Show names while a replan of a zero-job plan throws leaves Create off under "Plan failed"', async () => {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 }, assets: (a) => { places(a); a.blueprints = [blueprintRow(11568, STRUCT, { me: 10, te: 20 })]; } });
  try {
    planGate.warnings = [BLOCK_AVATAR]; planGate.incomplete = true; planGate.drop = ['a', 'b', 'c'];
    await toBlueprints(r);
    await next(r.root); await tick(r, 'p0'); await next(r.root); await next(r.root); await next(r.root);
    assert.equal(disabled(one(r.root, 'create')), true);
    assert.equal(byT(r.root, 'assumed-more').length, 1, 'the toggle is there');
    // a late price asks for a new plan, which is held and then fails; Show names works in place (IR fix 1) and asks for no plan of its own
    let release: () => void = () => undefined;
    planGate.p = new Promise<void>((res) => { release = res; });
    planHook.fn = async () => { throw new Error('boom'); };
    q.put({ ...est(CARBIDE, 1700), state: 'depth', pending: false });
    await flush();
    await click(one(r.root, 'assumed-more'));
    release(); await settle(); await settle();
    assert.match(text(one(r.root, 'step-body')), /Plan failed/);
    assert.equal(disabled(one(r.root, 'create')), true, 'Create stays off under Plan failed');
  } finally { planHook.fn = null; r.view.dispose(); }
});

test('Review (fix round 2, N2): the amounts note promises a place only for a placement block', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null } });
  planGate.warnings = [BLOCK_LIMIT]; planGate.incomplete = true; planGate.drop = ['a'];
  await toReview(r);
  assert.equal(byT(r.root, 'blocked-step').length, 1);
  assert.equal(byT(r.root, 'blocked-amounts').length, 0, 'a job limit does not change with the place');
  r.view.dispose();
});

test('Review (fix round 2, N3): the blocked-node walk asks for no recipe of a buy node', async () => {
  const reads = async (blocked: boolean): Promise<number[]> => {
    const r = rig({ profiles: [AZB, SOT], characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null } });
    recipeInputs[AVATAR] = [ENGINE]; recipeInputs[ENGINE] = [34];
    if (blocked) { planGate.warnings = [BLOCK_AVATAR]; planGate.incomplete = true; planGate.drop = ['a']; }
    try {
      await toReview(r);
      return r.cl.calls.filter((c) => c.op === 'recipe').map((c) => (c.p as { typeId: number }).typeId);
    } finally { delete recipeInputs[AVATAR]; delete recipeInputs[ENGINE]; r.view.dispose(); }
  };
  const base = await reads(false);
  const walk = await reads(true);
  assert.ok(walk.includes(ENGINE), 'the walk read the engine recipe');
  // Other steps read recipes of their own; only the walk differs between the two runs, and it must add no read of the buy node (34).
  assert.equal(walk.filter((t) => t === 34).length, base.filter((t) => t === 34).length, 'type 34 is a buy node (activity 0): the walk asks nothing of it');
});

test('Review (grouped blocked-step): blocked nodes of one stage and code share ONE message ("and N more"); another stage gets its own', async () => {
  tailNodes.push(
    { key: 'rx1', typeId: 920000, kind: 'reaction', activity: 11, depth: 2, stage: 'reactions', buildCost: 1000, buyCost: 2000 },
    { key: 'rx2', typeId: 920001, kind: 'reaction', activity: 11, depth: 2, stage: 'reactions', buildCost: 1000, buyCost: 2000 });
  tailJobs.push({ id: 'rx1', typeId: 920000, activity: 11 }, { id: 'rx2', typeId: 920001, activity: 11 });
  const rx = (typeId: number) => ({ code: 'reaction_highsec', typeId, node: `${typeId}:11`, severity: 'blocking' });
  const r = rig({ profiles: [AZB, SOT] });
  const r2 = rig({ profiles: [AZB, SOT] });
  try {
    planGate.warnings = [rx(CARBIDE), rx(920000), rx(920001)]; planGate.incomplete = true; planGate.drop = ['c', 'rx1', 'rx2'];
    await toReview(r);
    const m = byT(r.root, 'blocked-step');
    assert.equal(m.length, 1, 'three blocked reactions are one message');
    assert.match(text(m[0]!), /^Reactions \(.+ and 2 more\) is blocked/);
    assert.equal(byT(m[0]!, 'edit-places').length, 1, 'one Edit places for the group');
    // the plural body: the rule and the tail of a group read in the plural; jobs remain
    assert.match(text(m[0]!), /is blockedReactions cannot run in high security space; they are not planned\. Their parts are planned; pick a place that can build them in Where\.Edit places$/);
    planGate.warnings = [rx(CARBIDE), rx(920000), BLOCK_AVATAR]; planGate.incomplete = true; planGate.drop = ['c', 'rx1', 'a'];
    await toReview(r2);
    const m2 = byT(r2.root, 'blocked-step').map(text);
    assert.equal(m2.length, 2, 'two stages, two messages');
    assert.match(m2[0]!, /^Reactions \(.+ and 1 more\) is blocked/);
    assert.match(m2[1]!, /^Hull assembly \(Avatar\) is blocked/);
    assert.match(m2[1]!, /A titan or supercarrier needs a Sotiyo in null security space\. Its parts are planned; pick a null-sec Sotiyo for the hull in Where\./, 'a single node keeps the singular text');
  } finally { tailNodes.length = 0; tailJobs.length = 0; r.view.dispose(); r2.view.dispose(); }
});

test('Review (KI-44): copy and invention jobs have rows, so the stage rows add up to the jobs tile', async () => {
  tailNodes.push(
    { key: 'cp9', typeId: 971, kind: 'copy', activity: 5, depth: 1, stage: 'copy', name: 'Ishtar Blueprint', buildCost: 100, buyCost: null },
    { key: 'iv9', typeId: 972, kind: 'invention', activity: 8, depth: 1, stage: 'invention', name: 'Ishtar Blueprint', buildCost: 100, buyCost: null });
  tailJobs.push({ id: 'cp9', typeId: 971, activity: 5 }, { id: 'iv9', typeId: 972, activity: 8 });
  const r = rig({ profiles: [AZB, SOT] });
  try {
    await toReview(r);
    const tile = Number(text(cls(one(r.root, 'review-summary'), 'in-tile')[0]!).replace(/^Jobs/, ''));
    const rows = byT(r.root, 'review-stage');
    assert.deepEqual(rows.map((x) => text(cls(x, 'in-name')[0]!)).slice(0, 2), ['Copying', 'Invention']);
    assert.equal(rows.reduce((n, x) => n + Number(text(cls(x, 'in-mono')[0]!)), 0), tile);
  } finally { tailNodes.length = 0; tailJobs.length = 0; r.view.dispose(); }
});

test('Review (fix round 3): a group of several blocked nodes reads in the plural when nothing else is planned; the rule text is the plural one', async () => {
  tailNodes.push(
    { key: 'rx1', typeId: 920000, kind: 'reaction', activity: 11, depth: 2, stage: 'reactions', buildCost: 1000, buyCost: 2000 });
  tailJobs.push({ id: 'rx1', typeId: 920000, activity: 11 });
  const r = rig({ profiles: [AZB, SOT] });
  try {
    const rx = (typeId: number) => ({ code: 'reaction_highsec', typeId, node: `${typeId}:11`, severity: 'blocking' });
    planGate.warnings = [rx(CARBIDE), rx(920000)]; planGate.incomplete = true; planGate.drop = ['a', 'b', 'c', 'rx1'];
    await toReview(r);
    const m = byT(r.root, 'blocked-step');
    assert.equal(m.length, 1);
    assert.match(text(m[0]!), /^Reactions \(.+ and 1 more\) is blockedReactions cannot run in high security space; they are not planned\. Nothing else is planned until they have a place that can build them; pick one in Where\.Edit places$/);
  } finally { tailNodes.length = 0; tailJobs.length = 0; r.view.dispose(); }
});

test('Review (fix d, A4): a stage with a blocked node and planned jobs keeps its job count and time beside the Blocked chip; with no job it stays a dash', async () => {
  // Carbide (reaction) is blocked; the Bulk reaction keeps its job in the same stage.
  tailNodes.push({ key: 'rxj', typeId: 920000, kind: 'reaction', activity: 11, depth: 2, stage: 'reactions', buildCost: 1000, buyCost: 2000 }); tailJobs.push({ id: 'rxj', typeId: 920000, activity: 11 });
  try {
    const r = rig({ profiles: [AZB, SOT] });
    const BLOCK_CARBIDE = { code: 'reaction_highsec', typeId: CARBIDE, node: `${CARBIDE}:11`, severity: 'blocking' };
    planGate.warnings = [BLOCK_CARBIDE]; planGate.incomplete = true; planGate.drop = ['c'];
    await toReview(r);
    const hit = byT(r.root, 'review-stage').find((x) => text(x).startsWith('Reactions'));
    assert.ok(hit !== undefined);
    assert.equal(byT(hit, 'stage-state').length, 1);
    assert.equal(text(cls(hit, 'in-num')[0]!), '1', 'the job count stays');
    assert.match(text(hit), /^Reactions11 d Blocked$/, text(hit));
    r.view.dispose();
    // no job left in the stage: the dash stays
    tailJobs.length = 0; tailNodes.length = 0;
    const r2 = rig({ profiles: [AZB, SOT] });
    planGate.warnings = [BLOCK_CARBIDE]; planGate.incomplete = true; planGate.drop = ['c'];
    await toReview(r2);
    assert.match(text(byT(r2.root, 'review-stage').find((x) => text(x).startsWith('Reactions'))!), /^Reactions—Blocked$/);
    r2.view.dispose();
  } finally { tailNodes.length = 0; tailJobs.length = 0; }
});

test('Review (fix d, F2): blueprints assumed at different ME and TE say the values are set in Blueprints', async () => {
  bulkBp.bp = 2;
  try {
    const r = rig({ profiles: [AZB, SOT], assets: (a) => { places(a); } });
    await toBlueprints(r);
    const me = one(byT(r.root, 'bp-row').find((x) => text(x).startsWith('Capital Propulsion Engine'))!, 'bp-me');
    me.value = '5'; me.fire('input', {}); await flush();
    await next(r.root); await tick(r, 'p0'); await next(r.root); await next(r.root); await next(r.root);
    const checks = byT(r.root, 'review-check').map(text);
    assert.ok(checks.some((c) => /^\d+ blueprints you do not own are assumed at the ME \/ TE set in Blueprints$/.test(c)), checks.join('|'));
    r.view.dispose();
  } finally { bulkBp.bp = 0; }
});

// Every Warn or Info code of the engine 2.1.0 severity table (industry/plan_result.go): the Plan codes, then the eleven codes 2.1.0 adds.
const ENGINE_PLAN_CODES = [
  'blueprint_assumed', 'blueprint_runs_short', 'cheapest_unstable', 'copy_recipe_missing', 'facility_place_unknown', 'fee_rule_unverified',
  'implant_slot_conflict', 'implant_unknown', 'input_not_used', 'market_only', 'no_rig', 'price_depth_short', 'price_top_of_book',
  'product_pick_default', 'product_type_unknown', 'rig_disallowed_highsec', 'rig_filter_excludes', 'rig_overlap', 'rig_size_mismatch',
  'rig_unknown', 'rig_unmodelled', 'rule_unverified', 'security_unknown', 'slots_short', 'sov_upgrade_unconfirmed', 'structure_unknown',
  'tax_capped', 'thirty_day_unbounded', 'time_skills_unset',
];
const ENGINE_210_CODES = [
  'track_wip_ignored', 'basis_missing', 'claims_not_ticked', 'claim_beyond_demand', 'fact_ignored', 'linked_job_missing', 'replan_suggested',
  'job_activity_unknown', 'job_runs_differ', 'drift_deferred', 'estimate_inputs',
];

// The 19 Warn or Info codes engine 2.2.0 adds (assignment, snapshot skills and slots, pins, Assist), from the same severity table at f94e7f3.
const ENGINE_220_CODES = [
  'assignment_invalid', 'assignment_key_unknown', 'assignment_no_slots', 'assignment_skills_missing', 'assist_budget_exhausted',
  'assist_pin_delayed', 'assist_pins_capped', 'assist_pins_invalid', 'assist_req_skills_unavailable', 'pin_dependency_conflict',
  'pin_duplicate', 'pin_overrides_assignment', 'pin_skills_differ', 'pin_slot_conflict', 'pin_target_unknown', 'skills_invalid',
  'skills_unknown', 'slots_busy_invalid', 'slots_unknown',
];

test('M8 T1.2: every engine 2.2.0 Warn or Info code has its own plain sentence, and the Review page shows it with no raw code', async () => {
  assert.equal(ENGINE_220_CODES.length, 19);
  const seen = new Set<string>();
  for (const code of ENGINE_220_CODES) {
    const t = warningText({ code });
    assert.ok(t !== null && t !== code && !/_/.test(t) && /^[A-Z]/.test(t), `${code} -> ${String(t)}`);
    assert.ok(!seen.has(t), `${code} shares its sentence`);
    seen.add(t);
  }
  const r = rig({ profiles: [AZB, SOT] });
  planGate.warnings = ENGINE_220_CODES.map((code) => ({ code, detail: 'index 0' }));
  await toReview(r);
  const checks = byT(r.root, 'review-check').map(text);
  for (const code of ENGINE_220_CODES) assert.ok(checks.some((c) => c.startsWith(warningText({ code })!)), `${code}: ${checks.join('|')}`);
  assert.ok(!checks.some((c) => /[a-z]_[a-z]/.test(c)), checks.join('|'));
});

test('IR fix 6: the facility-place check shows the facility name, never its profile id', async () => {
  const names = new Map([[AZB.id as string, 'Azbel Alpha']]);
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  assert.equal(warningText({ code: 'facility_place_unknown', detail: AZB.id }, names), 'The place of a facility is not known: Azbel Alpha');
  const lone = warningText({ code: 'facility_place_unknown', detail: '01a28e75-396a-74b4-8173-97f2283a8053' }, names)!;
  assert.equal(lone, 'The place of a facility is not known');
  assert.ok(!UUID.test(lone));
  assert.equal(warningText({ code: 'facility_place_unknown', detail: '12345' }, names), 'The place of a facility is not known');
  assert.equal(warningText({ code: 'rule_unverified', detail: 'ruleX: some text' }), 'Not yet confirmed in game');
  const r = rig({ profiles: [AZB, SOT] });
  planGate.warnings = [{ code: 'facility_place_unknown', detail: AZB.id }, { code: 'facility_place_unknown', detail: SOT.id }, { code: 'facility_place_unknown', detail: '01a28e75-396a-74b4-8173-97f2283a8053' }];
  await toReview(r);
  const checks = byT(r.root, 'review-check').map(text);
  assert.ok(checks.includes('The place of a facility is not known: Azbel Alpha'), checks.join('|'));
  assert.ok(checks.includes('The place of a facility is not known: Sotiyo Forge'), checks.join('|'));
  assert.ok(checks.includes('The place of a facility is not known'), checks.join('|'));
  assert.ok(!checks.some((c) => UUID.test(c)), checks.join('|'));
  r.view.dispose();
});

test('blueprint_assumed label claims no ME/TE', () => {
  assert.doesNotMatch(LABELS.blueprint_assumed as string, /ME \d+/);
  assert.doesNotMatch(LABELS.blueprint_assumed as string, /TE \d+/);
});

test('Review (T6.1, M7 T1.2): every engine 2.1.0 Warn or Info code has a plain label', () => {
  assert.equal(ENGINE_210_CODES.length, 11);
  for (const code of [...ENGINE_PLAN_CODES, ...ENGINE_210_CODES]) {
    const t = warningText({ code });
    assert.ok(t !== null && t !== code && !/_/.test(t) && /^[A-Z]/.test(t), `${code} -> ${String(t)}`);
  }
  // The Track labels, worded to match what the engine means.
  assert.deepEqual(['claims_not_ticked', 'drift_deferred', 'estimate_inputs', 'track_wip_ignored'].map((code) => warningText({ code })), [
    'Stock is set aside at a place the plan does not take stock from',
    'A plan item has changes that cannot be checked yet; they are shown once its jobs are settled',
    'A running job outside the plan has no recipe in game data or no run count; its inputs are not estimated',
    'Work in progress listed when the plan was made is not read; tracking uses the saved plan and the live jobs',
  ]);
});

test('Review (T6.1, M8 T1.2): engine warnings read as plain checks; the engine details are never drawn; an unknown code reads as a plain sentence', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  planGate.warnings = [{ code: 'blueprint_assumed', detail: 'no blueprint snapshot lists this Tech I original' }, { code: 'no_rig', detail: 'no installed rig applies to this product' },
    { code: 'slots_short', detail: 'manufacturing: peak 3 running jobs, 1 slots in the snapshot' }, { code: 'brand_new_code', detail: 'x' }];
  await toReview(r);
  const checks = byT(r.root, 'review-check').map(text);
  assert.ok(checks.includes(warningText({ code: 'blueprint_assumed' })!), checks.join('|'));
  assert.ok(checks.includes(warningText({ code: 'no_rig' })!), checks.join('|'));
  assert.ok(checks.includes('More jobs run at once than you have slots: up to 3 manufacturing jobs, and you have 1 slot'), checks.join('|'));
  assert.ok(checks.includes(warningText({ code: 'brand_new_code' })!), checks.join('|'));
  assert.ok(!checks.some((c) => /blueprint_assumed|no_rig|slots_short|brand_new_code/.test(c)), checks.join('|'));
});

// The engine's whole warning registry (test/fixtures/engine/warnings.json, made by scripts/make-warning-codes.mjs from the engine's frozen
// registry), blocking codes included: each one has its own plain sentence, never the unknown-check fallback.
const REGISTRY_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'engine', 'warnings.json');
const REGISTRY = JSON.parse(readFileSync(REGISTRY_FILE, 'utf8')) as { engineVersion: string; codes: Record<string, string> };
const ENGINE_MANIFEST = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'packages', 'industry-wasm', 'dist', 'MANIFEST.json');

test('Review (B2): the warning registry is the shipped engine\'s; with the data checkout it equals the engine\'s registry and its Go map', (t) => {
  assert.equal(REGISTRY.engineVersion, (JSON.parse(readFileSync(ENGINE_MANIFEST, 'utf8')) as { engineVersion: string }).engineVersion,
    'the engine was bumped: run scripts/make-warning-codes.mjs');
  assert.ok(Object.keys(REGISTRY.codes).length >= 78, String(Object.keys(REGISTRY.codes).length));
  const data = process.env.EVE_CYNO_DATA;
  if (data === undefined || data === '') { t.skip('EVE_CYNO_DATA is not set'); return; }
  const golden = JSON.parse(readFileSync(join(data, 'industry', 'testdata', 'goldens', 'shapes', 'warnings.json'), 'utf8')) as Record<string, string>;
  assert.equal(JSON.stringify(Object.keys(REGISTRY.codes).sort()), JSON.stringify(Object.keys(golden).sort()));
  const go = readFileSync(join(data, 'industry', 'plan_result.go'), 'utf8');
  const block = /var warningSeverity = map\[string\]string\{([\s\S]*?)\n\}/.exec(go);
  assert.ok(block !== null, 'warningSeverity not found in plan_result.go');
  const keys = [...block[1]!.matchAll(/^\s*"([a-z0-9_]+)":\s*Severity\w+,/gm)].map((m) => m[1]!).sort();
  assert.equal(JSON.stringify(keys), JSON.stringify(Object.keys(REGISTRY.codes).sort()));
});

test('Review (B2): every code of the engine registry has its own plain sentence, never the unknown-check fallback', () => {
  const unknown = warningText({ code: 'brand_new_code' });
  const seen = new Map<string, string>();
  const bad: string[] = [];
  for (const code of Object.keys(REGISTRY.codes)) {
    const t = warningText({ code });
    if (t === null || t === unknown || t === code || /_/.test(t) || !/^[A-Z]/.test(t)) bad.push(`${code} -> ${String(t)}`);
    else if (seen.has(t)) bad.push(`${code} shares its sentence with ${seen.get(t)!}`);
    else seen.set(t, code);
  }
  assert.equal(bad.join('\n'), '');
});

test('Review (B2): blocking checks read as plain sentences, once each however many items they name', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  planGate.warnings = [{ code: 'price_missing', typeId: 34, severity: 'blocking', detail: 'no market price; the item is left out of the cost' },
    { code: 'price_missing', typeId: 35, severity: 'blocking', detail: 'no market price; the item is left out of the cost' },
    { code: 'index_missing', typeId: 0, severity: 'blocking', detail: 'no cost index for system 30000142, activity 1; its jobs have no fee' },
    { code: 'price_rest_used', typeId: 34, severity: 'info', detail: 'the order depth holds 5 of 9; the other 4 are priced by the rest price' }];
  await toReview(r);
  const checks = byT(r.root, 'review-check').map(text);
  for (const code of ['price_missing', 'index_missing', 'price_rest_used']) {
    assert.equal(checks.filter((c) => c === warningText({ code })).length, 1, `${code}: ${checks.join('|')}`);
  }
  assert.ok(!checks.includes(warningText({ code: 'brand_new_code' })!), checks.join('|'));
});

test('Failure messages (T6.1): a message with no full stop gets one before the next sentence, and one that has it gets no second', async () => {
  assert.equal(sentence('query failed'), 'query failed.');
  assert.equal(sentence('Assets is not available to Industry (internal).'), 'Assets is not available to Industry (internal).');
  assert.equal(sentence('Is it?'), 'Is it?');
  const r = rig({ assets: (a) => { a.readFails = true; } });
  await toBlueprints(r);
  const m = text(one(r.root, 'msg-error'));
  assert.match(m, /\. Every blueprint below is planned/);
  assert.doesNotMatch(m, /\.\. |[a-z] Every blueprint/);
});

test('Who and Review (T6.0): no character signed in says so, offers sign-in, and is a check', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: [], skills: {} });
  await toWho(r);
  const sk = one(r.root, 'skills-state');
  assert.equal(sk.getAttribute('data-k'), 'warn');
  assert.match(text(sk), /^No character is signed in/);
  assert.match(text(sk), /no skill bonuses, 1 slot per pool and no job fees/);
  assert.equal(text(sk.querySelector('[data-t="sign-in"]')!), 'Sign in');
  await click(sk.querySelector('[data-t="sign-in"]')!);
  assert.deepEqual(r.signIns, [undefined], 'the button opens the Characters page, no character named');
  await next(r.root);
  await next(r.root);
  const checks = byT(r.root, 'review-check').map(text);
  assert.ok(checks.some((c) => /^No character is signed in: the plan counts no skill bonuses, 1 slot per pool, no running jobs and no job fees\./.test(c)), checks.join('|'));
});

test('Review (T6.0 fix): with no character the fee reads are skipped, so failing fees add no check', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: [], skills: {}, fees: { adjusted: 'esi_502', indices: 'unavailable' } });
  await toReview(r);
  const checks = byT(r.root, 'review-check').map(text);
  assert.ok(checks.some((c) => /^No character is signed in/.test(c)), checks.join('|'));
  assert.ok(!checks.some((c) => /Adjusted prices|Cost indices/.test(c)), checks.join('|'));
  assert.deepEqual(r.feeCalls, []);
});

test('Review (T6.0 fix): without a picked facility the cost indices are not read and add no check', async () => {
  const r = rig({ skills: { 90000001: MAIN_SKILLS }, fees: { adjusted: new Map([[34, 5n]]), indices: 'unavailable' } });
  await toReview(r);
  assert.ok(r.feeCalls.includes('adjusted'));
  assert.ok(!r.feeCalls.includes('indices'), r.feeCalls.join(','));
  assert.ok(!byT(r.root, 'review-check').map(text).some((c) => /Cost indices/.test(c)));
});

test('Who and Review (T6.0 fix): an ended sign-in is a sign-in-again state; a plain failure names its cause; Sign in again names the character', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: THREE, skills: { 90000001: { code: 'unavailable', message: 're-authorization needed' }, 90000002: null, 90000003: { code: 'rate_limited' } } });
  await toWho(r);
  const sk = byT(r.root, 'skills-state');
  assert.deepEqual(sk.map((m) => text(m).split('.')[0]), [
    "Skills cannot be read for MainThe character's sign-in has ended or no longer allows reading skills",
    'Skills cannot be read for AltThe character has not allowed Industry to read its skills',
    'Skills cannot be read for ThirdThe read failed: ESI takes no more requests for now',
  ]);
  assert.deepEqual(sk.map((m) => m.querySelector('[data-t="sign-in"]') === null ? null : text(m.querySelector('[data-t="sign-in"]')!)), ['Sign in again', 'Sign in again', null]);
  await click(sk[0]!.querySelector('[data-t="sign-in"]')!);
  await click(sk[1]!.querySelector('[data-t="sign-in"]')!);
  assert.deepEqual(r.signIns, [90000001, 90000002]);
  await next(r.root);
  await next(r.root);
  const checks = byT(r.root, 'review-check').map(text);
  const has = (re: RegExp): void => assert.ok(checks.some((c) => re.test(c)), `${re} in ${checks.join('|')}`);
  has(/^Skills of Main could not be read: sign the character in again; until then the plan counts no skill bonuses for them\./);
  has(/^Skills of Third could not be read \(ESI takes no more requests for now\): the plan counts no skill bonuses for them\./);
  assert.ok(!checks.some((c) => /ESI did not answer/.test(c)));
});

test('Review (T6.0): skills that cannot be read and failed fee reads are each named as a check', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: THREE, skills: { 90000001: MAIN_SKILLS, 90000002: null, 90000003: 'fail' },
    fees: { adjusted: 'esi_502', indices: 'unavailable' } });
  await toReview(r);
  const checks = byT(r.root, 'review-check').map(text);
  const has = (re: RegExp): void => assert.ok(checks.some((c) => re.test(c)), `${re} in ${checks.join('|')}`);
  has(/^Skills of Alt are not read: the character has not allowed Industry to read/);
  has(/^Skills of Third could not be read \(the cause is not known\): the plan counts no skill bonuses for them/);
  has(/^Adjusted prices could not be read \(ESI is not answering now\): job fees are not counted/);
  has(/^Cost indices could not be read \(ESI is not answering now\): only the cost indices set in your facility profiles are used/);
  assert.equal((lastPlan(r).snapshots as Record<string, unknown> | undefined)?.adjustedPrices, undefined);
});

test('Plan (T6.0): the time skills the pool has go with every plan, a slot skill does not', async () => {
  const r = rig({ profiles: [AZB, SOT], skills: { 90000001: { skills: [...MAIN_SKILLS.skills, { skill_id: 3380, active_skill_level: 5 }, { skill_id: 3398, active_skill_level: 4 }, { skill_id: 11443, active_skill_level: 2 }] } } });
  await toReview(r);
  assert.deepEqual((lastPlan(r).skills as { levels?: unknown }).levels, { 3398: 4, 11443: 2 });
});

test('M8 T1.4: the Plan call carries each character\'s slot totals and when its running jobs free their slots; Who still shows free slots', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null },
    assets: (a) => { a.jobs = [bareJob(1, { ownerKey: '90000001', startAt: NOW - 1000, endAt: NOW + 90_500 }),
      bareJob(2, { ownerKey: '90000001', activity: 11, status: 'paused', startAt: NOW - 9_000_000, endAt: NOW - 1_800_000 })]; } });
  await toWho(r);
  assert.equal(cls(byT(r.root, 'pilot-pick')[0]!.parent!, 'in-tl').map(text)[0], 'Manufacturing 5/6 · Reactions 3/4 · Science 1/1');
  await next(r.root);
  const snap = lastPlan(r).snapshots as { slots?: Record<string, unknown>; busyUntil?: Record<string, unknown>; skills?: unknown };
  assert.deepEqual(snap.slots, { 90000001: { manufacturing: 6, science: 1, reactions: 4 }, 90000002: { manufacturing: 1, science: 1, reactions: 1 } });
  assert.deepEqual(snap.busyUntil, { 90000001: { manufacturing: [91], reactions: [7200] } });
  assert.equal(snap.skills, undefined, 'no node has a character, so no per-character skills are sent');
});

test('K2.9: a corporation job a pooled character installed takes that character\'s slot on Who and in busyUntil; another installer\'s does not', async () => {
  const corp = { holder: 'corp' as const, ownerKey: '98000001' };
  const r = rig({ profiles: [AZB, SOT], characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null },
    assets: (a) => {
      a.shareCorp = true;
      a.jobs = [bareJob(1, { ownerKey: '90000001', startAt: NOW - 1000, endAt: NOW + 90_500 }),
        bareJob(1, { ...corp, installerId: 90000001, startAt: NOW - 1000, endAt: NOW + 90_500 }),
        bareJob(2, { ...corp, installerId: 90000001, startAt: NOW - 1000, endAt: NOW + 30_000 }),
        bareJob(3, { ...corp, installedByCountedCharacter: false, startAt: NOW - 1000, endAt: NOW + 60_000 })];
    } });
  await toWho(r);
  assert.equal(cls(byT(r.root, 'pilot-pick')[0]!.parent!, 'in-tl').map(text)[0], 'Manufacturing 4/6 · Reactions 4/4 · Science 1/1');
  await next(r.root);
  const snap = lastPlan(r).snapshots as { busyUntil?: Record<string, unknown> };
  assert.deepEqual(snap.busyUntil, { 90000001: { manufacturing: [30, 91] } });
});

test('Plan (T6.0): read fees reach the engine, one index row per system for two profiles on it, and no fee check shows', async () => {
  const r = rig({ profiles: [AZB, SOT], skills: { 90000001: MAIN_SKILLS },
    fees: { adjusted: new Map([[34, 818181n]]), indices: new Map([[SYSTEM, { 1: 431, 11: 77 }], [30000142, { 1: 9 }]]) as CostIndices } });
  await toReview(r);
  const snap = lastPlan(r).snapshots as { adjustedPrices?: Record<string, unknown>; indices?: Record<string, Record<string, number>> };
  assert.equal(String(snap.adjustedPrices?.['34']), '818181');
  assert.deepEqual(Object.keys(snap.indices ?? {}), [String(SYSTEM)]);
  assert.equal(snap.indices?.[String(SYSTEM)]?.['1'], 431);
  assert.ok(!byT(r.root, 'review-check').map(text).some((c) => /could not be read|could not be loaded/.test(c)));
});

test('Review: a full store shows the message and disables Create; a free store lets Create call the seam, then the draft is cleared', async () => {
  const full = rig({ profiles: [AZB, SOT], storeFull: true });
  await toReview(full);
  assert.equal(text(one(full.root, 'store-full')), `Cannot create the project${STORE_FULL_TEXT}`);
  assert.ok(disabled(one(full.root, 'create')));
  const calls: CreateRequest[] = [];
  const ok = rig({ profiles: [AZB, SOT], storeFull: false, create: async (q) => { calls.push(structuredClone(q)); } });
  await toReview(ok);
  assert.equal(text(one(ok.root, 'create')), 'Create project');
  await click(one(ok.root, 'create'));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]!.input.targets, [{ typeId: AVATAR, quantity: 1, goal: 'build' }]);
  assert.equal(calls[0]!.name, 'Avatar');
  assert.equal(ok.clears.length, 1);
});

test('Review (A11): a disabled Create says why in its title: a full store, and a plan that failed', async () => {
  const full = rig({ profiles: [AZB, SOT], storeFull: true });
  await toReview(full);
  assert.equal(one(full.root, 'create').getAttribute('title'), STORE_FULL_TEXT);
  full.view.dispose();
  const bad = rig({ profiles: [AZB, SOT], storeFull: false });
  try {
    await toReview(bad);
    assert.equal(one(bad.root, 'create').getAttribute('title'), null, 'an enabled Create gives no reason');
    await click(one(bad.root, 'back'));
    planHook.fn = async () => { throw new Error('boom'); };
    await next(bad.root);
    assert.match(text(one(bad.root, 'step-body')), /Plan failed/);
    assert.ok(disabled(one(bad.root, 'create')));
    assert.equal(one(bad.root, 'create').getAttribute('title'), 'The plan failed, so Create is off.');
  } finally { planHook.fn = null; bad.view.dispose(); }
});

test('Create: depth that landed while Review was open reaches the stored project, not the estimates cached when the step opened', async () => {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const reqs: CreateRequest[] = [];
  const r = rig({ profiles: [AZB, SOT], storeFull: false, extra: { prices: q.prices, repriceMs: 20 }, create: async (x) => { reqs.push(x); return 'p-1'; } });
  await toReview(r);
  q.put({ ...est(CARBIDE, 1777), state: 'depth', pending: false });
  await sleep(120); await flush();   // Review is made again: Create stores the total it shows
  await click(one(r.root, 'create'));
  assert.equal(reqs.length, 1);
  const cell = reqs[0]!.live.prices!.find((x) => x.typeId === CARBIDE)!;
  assert.equal(cell.state, 'depth');
  assert.equal(String(cell.estimate!.unit), '1777');
});

test('Create: once the project exists a failed draft clear shows no error, and Create stays disabled so a second click makes no duplicate', async () => {
  const calls: CreateRequest[] = [];
  const r = rig({ profiles: [AZB, SOT], storeFull: false, create: async (q) => { calls.push(structuredClone(q)); return 'p-1'; } });
  await toReview(r);
  r.ctl.fail = 'clear';
  await click(one(r.root, 'create'));
  assert.equal(calls.length, 1);
  assert.equal(r.clears.length, 1, 'the clear was tried');
  assert.equal(byT(r.root, 'msg-error').length, 0, 'no "could not be created" for a project that exists');
  assert.ok(disabled(one(r.root, 'create')), 'Create stays disabled after success');
  await click(one(r.root, 'create'));
  assert.equal(calls.length, 1, 'no second project');
  // A refused creation leaves Create enabled for another try.
  const bad = rig({ profiles: [AZB, SOT], storeFull: false, create: async () => { throw new Error('no'); } });
  await toReview(bad);
  await click(one(bad.root, 'create'));
  assert.equal(byT(bad.root, 'msg-error').length, 1);
  assert.ok(!disabled(one(bad.root, 'create')));
});

test('Who and Review (host codes): not_permitted "has not granted" is the grant-scope prompt, unavailable "re-authorization needed" the sign-in-ended one, any other host refusal a plain failure', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: THREE, skills: {
    90000001: { host: { code: 'not_permitted', message: 'character has not granted esi-skills.read_skills.v1; re-authorise it' } },
    90000002: { host: { code: 'unavailable', message: 're-authorization needed' } },
    90000003: { host: { code: 'unavailable', message: 'service unavailable' } } } });
  await toWho(r);
  const sk = byT(r.root, 'skills-state');
  const btnOf = (m: El): El | null => m.querySelector('[data-t="sign-in"]');
  assert.match(text(sk[0]!), /^Skills cannot be read for Main.*has not allowed Industry to read/);
  assert.equal(text(btnOf(sk[0]!)!), 'Sign in again');
  assert.match(text(sk[1]!), /^Skills cannot be read for Alt.*sign-in has ended or no longer allows reading skills\./);
  assert.equal(text(btnOf(sk[1]!)!), 'Sign in again');
  assert.match(text(sk[2]!), /^Skills cannot be read for Third.*The read failed: ESI is not answering now/);
  assert.equal(btnOf(sk[2]!), null);
  await click(btnOf(sk[0]!)!);
  await click(btnOf(sk[1]!)!);
  assert.deepEqual(r.signIns, [90000001, 90000002]);
  await next(r.root);
  await next(r.root);
  const checks = byT(r.root, 'review-check').map(text);
  assert.ok(checks.some((c) => /^Skills of Main are not read: the character has not allowed Industry to read/.test(c)), checks.join('|'));
  assert.ok(checks.some((c) => /^Skills of Alt could not be read: sign the character in again/.test(c)), checks.join('|'));
  assert.ok(checks.some((c) => /^Skills of Third could not be read \(ESI is not answering now\): the plan counts/.test(c)), checks.join('|'));
});

test('Create: Back is disabled while Create is in flight and enabled again after a refusal', async () => {
  let release: (() => void) | undefined;
  let fail = true;
  const r = rig({ profiles: [AZB, SOT], storeFull: false, create: () => new Promise<void>((res, rej) => { release = () => (fail ? rej(new Error('no')) : res()); }) });
  await toReview(r);
  assert.ok(!disabled(one(r.root, 'back')));
  r.root.querySelector('[data-t="create"]')!.fire('click', {});
  await flush();
  assert.ok(release !== undefined, 'create is in flight');
  assert.ok(disabled(one(r.root, 'back')), 'Back is off while creating');
  assert.ok(disabled(one(r.root, 'create')));
  release!();
  await flush();
  assert.ok(!disabled(one(r.root, 'back')), 'a refusal gives Back back');
});

test('Review: a refused plan shows the error and Edit facility, and no tiles', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  await toBuild(r);
  r.cl.plan = async () => { throw new Error('rig_overlap'); };
  r.cl.calls.length = 0;
  await next(r.root);
  assert.equal(byT(r.root, 'review-summary').length, 0);
  assert.equal(one(r.root, 'msg-error').getAttribute('data-k'), 'error');
  assert.ok(disabled(one(r.root, 'create')));
});

// ---- the draft -------------------------------------------------------------------------------------------------------------------------
test('Draft: every step change saves it; it holds ids and choices only', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  await toWhere(r);
  assert.equal(last(r).step, 2);
  assert.equal(last(r).v, 1);
  assert.deepEqual(last(r).input.targets, [{ typeId: AVATAR, quantity: 1, goal: 'build' }]);
  await next(r.root);
  assert.equal(last(r).step, 3);
});

test('Draft: a step 3 Buy choice survives a reload; the prompt offers Continue and Discard', async () => {
  const storage = new FakeStorage();
  const a = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
  await toBlueprints(a);
  // a missing blueprint is the only place step 3 offers the toggle
  const t = byT(a.root, 'decision-toggle')[0]!;
  await click(tags(t, 'button')[1]!);
  await next(a.root);
  await flush();
  const b = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
  await b.view.ready;
  const bar = one(b.root, 'draft-restored');
  assert.match(text(bar), /^You have a draft: Avatar × 1, saved .* at step 4, Stock\./);
  assert.equal(byT(b.root, 'draft-continue').length, 1);
  await click(one(b.root, 'draft-continue'));
  assert.equal(byT(b.root, 'draft-restored').length, 0);
  assert.equal(one(b.root, 'step-body').getAttribute('data-id'), '4');
  assert.deepEqual(b.view.snapshot().input.targets, [{ typeId: AVATAR, quantity: 1, goal: 'build' }]);
  assert.ok(Object.keys(last(b).input.decisions ?? {}).length > 0, 'the Buy choice came back');
});

test('Draft: Discard clears it and stays on step 1', async () => {
  const storage = new FakeStorage();
  const a = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
  await toWhere(a);
  await flush();
  const b = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
  await b.view.ready;
  await click(one(b.root, 'draft-discard'));
  assert.equal(byT(b.root, 'draft-restored').length, 0);
  assert.equal(b.clears.length, 1);
  assert.equal(one(b.root, 'step-body').getAttribute('data-id'), '1');
  assert.equal(storage.peek(DRAFT_KEY), undefined);
});

test('Draft: a Discard whose clear fails leaves no unhandled rejection', async () => {
  const storage = new FakeStorage();
  const a = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
  await toWhere(a);
  await flush();
  const b = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
  await b.view.ready;
  b.ctl.fail = 'clear';
  const unhandled: unknown[] = [];
  const hear = (e: unknown): void => { unhandled.push(e); };
  process.on('unhandledRejection', hear);
  try {
    await click(one(b.root, 'draft-discard'));
    await new Promise((r) => setTimeout(r, 0));
  } finally { process.off('unhandledRejection', hear); }
  assert.deepEqual(unhandled.map(String), []);
  assert.equal(b.clears.length, 1);
  assert.equal(byT(b.root, 'draft-restored').length, 0);
});

test('Draft: the stored draft holds no stock, skills, jobs or derived output', async () => {
  const storage = new FakeStorage();
  const r = rig({ profiles: [AZB, SOT], store: await Store.open(storage), characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: MAIN_SKILLS },
    assets: (a) => { places(a); a.jobs = [bareJob(1, { ownerKey: '90000001' })]; }, prices: [est(CARBIDE, 1300)] });
  await toStock(r);
  await tick(r, 'p0');
  await next(r.root); await next(r.root);
  await flush();
  const raw = JSON.stringify(storage.peek(DRAFT_KEY));
  assert.ok(raw.length > 10);
  for (const bad of ['7777', '"skills"', '"rows"', '"nodes"', '"jobs"', '"totals"', '"snapshots"', '"prices"']) assert.ok(!raw.includes(bad), bad);
  assert.deepEqual(Object.keys(storage.peek(DRAFT_KEY) as object).sort(), ['assume', 'input', 'name', 'ord', 'picks', 'savedAt', 'step', 'v']);
  assert.deepEqual((storage.peek(DRAFT_KEY) as WizardDraft).picks.placeIds, [JITA]);
});

// ---- wizard: more cases -------------------------------------------------------------------------------------
const gate = (): { open(): void } => { let open!: () => void; planGate.p = new Promise<void>((res) => { open = res; }); return { open }; };

test('Back before the Where plan answers: step 1 stays intact and no draft is saved at the wrong step', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  await r.view.ready; await pickAvatar(r);
  const g = gate();
  await next(r.root);
  await click(one(r.root, 'back'));
  const before = r.puts.length;
  g.open(); await flush();
  assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '1');
  assert.equal(byT(r.root, 'target-search').length, 1);
  assert.equal(byT(r.root, 'facility-pick').length, 0);
  assert.equal(r.puts.length, before, 'a late answer saved nothing');
  assert.equal(last(r).step, 1);
});

test('Back before the Blueprints read answers: step 2 stays intact and no draft is saved at the wrong step', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  await toWhere(r);
  r.hold.p = new Promise<void>((res) => { setTimeout(res, 40); });
  await next(r.root);
  await click(one(r.root, 'back'));
  const before = r.puts.length;
  await new Promise((res) => setTimeout(res, 80)); await flush();
  assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '2');
  assert.equal(byT(r.root, 'bp-row').length, 0);
  assert.equal(r.puts.length, before);
  assert.equal(last(r).step, 2);
});

test('Live reads follow the item: back to step 1, another item, forward again: steps 4 to 6 read the new item', async () => {
  const r = rig({ profiles: [AZB, SOT], prices: [est(AVATAR, 1000), est(ISHTAR, 2000)], assets: places });
  await toBuild(r);
  for (let i = 0; i < 5; i++) await click(one(r.root, 'back'));
  assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '1');
  await type(r.root, 'target-search', 'Ishtar');
  await click(byT(r.root, 'target-row').find((x) => text(x).startsWith('Ishtar'))!);
  await next(r.root); await next(r.root); await next(r.root); await next(r.root); await next(r.root);
  assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '6');
  const plan = r.cl.calls.filter((c) => c.op === 'plan').pop()!.p as { snapshots?: { prices?: Record<string, unknown> } };
  assert.ok(plan.snapshots?.prices?.[String(ISHTAR)] !== undefined, 'the Ishtar price reached the plan');
});

test('Draft name: the type name with a count, never the paste row label with its blueprint status; at most 100 characters', async () => {
  const one1 = rig({ profiles: [AZB, SOT], assets: (a) => { a.blueprints = [blueprintRow(11568, 1), blueprintRow(12006, 1)]; } });
  await one1.view.ready;
  await type(one1.root, 'paste-input', 'Avatar 1');
  await next(one1.root);
  assert.equal(last(one1).name, 'Avatar');
  const many = rig({ profiles: [AZB, SOT], assets: (a) => { a.blueprints = [blueprintRow(11568, 1)]; } });
  await many.view.ready;
  await type(many.root, 'paste-input', 'Avatar 1\nNyx 2');
  await next(many.root);
  assert.equal(last(many).name, 'Avatar + 1 more');
  const s = newState();
  s.selected = { typeId: 1, name: 'x'.repeat(300), group: null };
  assert.equal(projectName(s).length, 100);
  s.paste = 'a'; s.rows = [{ label: 'y · blueprint owned', name: 'y'.repeat(300), target: { typeId: 1, quantity: 1, goal: 'build' } }, { label: 'z' }];
  assert.ok(projectName(s).length <= 100);
  assert.ok(!projectName(s).includes('blueprint'));
});

test('Draft: a restored multi-item paste keeps its text and name; one edit on step 1 still resolves the targets', async () => {
  const storage = new FakeStorage();
  const a = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
  await a.view.ready;
  await type(a.root, 'paste-input', 'Avatar 1\nNyx 2');
  await next(a.root);
  await flush();
  assert.equal((storage.peek(DRAFT_KEY) as WizardDraft).picks.paste, 'Avatar 1\nNyx 2');
  const b = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
  await b.view.ready;
  await click(one(b.root, 'draft-continue'));
  assert.equal(last(b).name, 'Avatar + 1 more');
  assert.deepEqual(b.view.snapshot().input.targets, [{ typeId: AVATAR, quantity: 1, goal: 'build' }, { typeId: NYX, quantity: 2, goal: 'build' }]);
  await click(one(b.root, 'back'));
  assert.equal(one(b.root, 'paste-input').value, 'Avatar 1\nNyx 2');
  await type(b.root, 'paste-input', 'Avatar 1\nNyx 3');
  assert.deepEqual(b.view.snapshot().input.targets, [{ typeId: AVATAR, quantity: 1, goal: 'build' }, { typeId: NYX, quantity: 3, goal: 'build' }]);
  assert.equal(last(b).name, 'Avatar + 1 more');
});

test('Draft: a refused draft shows store-full on every step, once, for store_full only, and a good save clears it', async () => {
  const r = rig({ profiles: [AZB, SOT], putFails: true });
  await r.view.ready; await pickAvatar(r); await flush();
  assert.equal(text(one(r.root, 'store-full')), `Cannot create the project${STORE_FULL_TEXT}`, 'step 1 shows the refusal');
  assert.equal(byT(r.root, 'next').length, 1);
  assert.ok(!disabled(one(r.root, 'next')), 'Next stays enabled');
  await toReview(r);
  assert.equal(byT(r.root, 'store-full').length, 1);
  assert.equal(text(one(r.root, 'store-full')), `Cannot create the project${STORE_FULL_TEXT}`);
  r.ctl.fail = 'none';
  await click(one(r.root, 'back')); await next(r.root); await flush();
  assert.equal(byT(r.root, 'store-full').length, 0, 'a good save clears it');
  r.ctl.fail = 'other';
  await click(one(r.root, 'back')); await next(r.root); await flush();
  assert.equal(byT(r.root, 'store-full').length, 0, 'another refusal shows no store-full text');
});

test('Create: a pending keystroke save never lands after the draft is cleared', async () => {
  const r = rig({ profiles: [AZB, SOT], debounceMs: 40, create: async () => undefined });
  await toReview(r);
  const base = r.puts.length; // late answers on the way to Review left a keystroke save pending
  await click(one(r.root, 'create'));
  await new Promise((res) => setTimeout(res, 100));
  assert.equal(r.clears.length, 1);
  assert.equal(r.puts.length, base, 'no putDraft after Create');
});

test('Create (T4.1): the button stores revision 1 and the index entry in the real Store; the stock reaches the engine, not the Store', async () => {
  const storage = new FakeStorage();
  const store = await Store.open(storage, { now: () => NOW });
  let make: ((q: CreateRequest) => Promise<string | void>) | null = null;
  // The creation settles one of two ways: the wizard clears its draft (its last step) or the create call rejects.
  let cleared!: () => void;
  let failed!: () => void;
  const settled = Promise.race([new Promise<void>((res) => { cleared = res; }), new Promise<void>((res) => { failed = res; }).then(flush)]);
  const r = rig({ onClear: () => cleared(), profiles: [AZB, SOT], store, characters: TWO, skills: { 90000001: { skills: [...MAIN_SKILLS.skills, { skill_id: 3398, active_skill_level: 4 }] }, 90000002: MAIN_SKILLS },
    fees: { adjusted: new Map([[34, 8181817n]]), indices: new Map([[SYSTEM, { 1: 431 }]]) as CostIndices },
    assets: places, create: (q) => make!(q).catch((e: unknown) => { failed(); throw e; }) });
  // The stub answer as the engine gives it: demand and runs per made node, the engine and SDE builds, and the frozen decisions
  // that engine 2.1.0 returns for a call that sent `frozen` (every revision-making call does).
  const sent: Array<Record<string, unknown>> = [];
  const engine = { plan: async (p: Record<string, unknown>) => {
    sent.push(p);
    const a = await r.cl.plan(p) as { nodes: Array<Record<string, unknown>> };
    const frozen = 'frozen' in p ? { frozen: { attempts: {}, runCaps: {}, blueprints: {} } } : {};
    return { ...a, ...frozen, nodes: a.nodes.map((n) => (n.kind === 'buy' ? n : { ...n, demand: 1, runs: 1 })), engineVersion: '2.1.0', sdeBuild: '3682781_20261110' };
  }, recipe: r.cl.recipe, search: r.cl.search };
  make = wizardCreate({ store, client: engine, clock: { now: () => NOW } });
  await toStock(r); await tick(r, 'p0'); await next(r.root); await next(r.root); await next(r.root);
  await click(one(r.root, 'create'));
  // The creation hashes the input and writes twice: wait until it settles, but not forever; a hang names where the wizard stopped.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hung = new Promise<never>((_res, rej) => {
    timer = setTimeout(() => rej(new Error(`Create did not settle in 60 s: draft clears ${r.clears.length}, stored projects ${store.getProjectIndex().length}, `
      + `engine calls ${sent.length}, plan-state "${byT(r.root, 'plan-state').map(text).join('|')}", errors "${byT(r.root, 'msg-error').map(text).join('|')}"`)), 60_000);
  });
  try { await Promise.race([settled, hung]); } finally { clearTimeout(timer); }
  assert.equal(byT(r.root, 'msg-error').length, 0, byT(r.root, 'msg-error').map(text).join('|'));

  const idx = store.getProjectIndex();
  assert.equal(idx.length, 1);
  assert.equal(idx[0]!.name, 'Avatar');
  const rev = store.getRev(idx[0]!.id, 1)!;
  assert.deepEqual(rev.input.targets, [{ typeId: AVATAR, quantity: 1, goal: 'build' }]);
  assert.deepEqual(rev.input.stockPlaces, [JITA]);
  assert.deepEqual(Object.keys(rev.input.decisions as object).sort(), ['a', 'b', 'c']);
  assert.deepEqual(sent[sent.length - 1]!.frozen, {}, 'the create call asks for the frozen decisions');
  assert.deepEqual(rev.basis, { claims: [], carried: {}, frozen: { attempts: {}, runCaps: {}, blueprints: {} } }, 'the basis is stored');
  assert.equal(store.getDraft(), null, 'the draft is gone');
  // The live reads went to the engine with the create call, and none of them was stored.
  const call = JSON.stringify(sent[sent.length - 1], (_k, v) => (typeof v === 'bigint' ? String(v) : v));
  assert.ok(call.includes('7777') && call.includes('"skills"'), 'the create call carries the stock and the skills');
  assert.ok(call.includes('"levels"') && call.includes('8181817') && call.includes('"indices"'), 'the create call carries the time skills and the fees');
  const used = Object.keys((sent[sent.length - 1]!.facilities ?? {}) as object);
  assert.ok(used.length > 0 && used.every((id) => id === AZB.id || id === SOT.id), `the create call names the picked facilities: ${used.join(',')}`);
  // The project's random id and the hash of its input are hex text that can hold any digits: they are cut out before the search.
  const bytes = storage.ownKeys().map((k) => JSON.stringify(storage.peek(k))).join('\n').replaceAll('\\"', '"').replaceAll(rev.id, '').replaceAll(rev.inputsHash, '');
  for (const b of ['7777', '"skills"', '"levels"', '"snapshots"', '"adjustedPrices"', '"indices"', '8181817', '"jobs"', '"start"']) assert.ok(!bytes.includes(b), `no stored value carries ${b}`);
});

test('Draft: restored paste rows keep their group, so the supercapital note shows on step 1', async () => {
  const storage = new FakeStorage();
  const a = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
  await a.view.ready;
  await type(a.root, 'paste-input', 'Avatar 1\nNyx 2');
  await next(a.root); await flush();
  const b = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
  await b.view.ready;
  await click(one(b.root, 'draft-continue'));
  await click(one(b.root, 'back')); await flush();
  assert.equal(byT(b.root, 'rule-note').length, 1);
});

test('Draft: keystrokes save after a wait; a step change saves at once', async () => {
  const r = rig({ profiles: [AZB, SOT], debounceMs: 40 });
  await r.view.ready; await pickAvatar(r);
  await new Promise((res) => setTimeout(res, 80));
  const base = r.puts.length;
  await type(r.root, 'qty', '2'); await type(r.root, 'qty', '25'); await type(r.root, 'qty', '250');
  assert.equal(r.puts.length, base, 'nothing saved while typing');
  await new Promise((res) => setTimeout(res, 80));
  assert.equal(r.puts.length, base + 1);
  assert.equal((last(r).input.targets as Array<{ quantity: number }>)[0]!.quantity, 250);
  await type(r.root, 'qty', '300');
  await next(r.root);
  assert.equal(last(r).step, 2);
  assert.equal((last(r).input.targets as Array<{ quantity: number }>)[0]!.quantity, 300);
  await new Promise((res) => setTimeout(res, 80));
});

// ---- item cells, copy name and the priced Review ---------------------------------------------------------------------------------------
const shape = (e: El): string => `${e.tag}${e.className ? `.${e.className.split(/\s+/).join('.')}` : ''}${e.getAttribute('data-t') ? `[${e.getAttribute('data-t')}]` : ''}`;
const kids = (e: El): string[] => e.kids.map(shape);
const CELL = ['span.in-thumb[item-ico]', 'span.in-name', 'button.in-copy-name[copy-name]'];
const isCell = (e: El, name: string): void => {
  assert.equal(shape(e), 'span.in-item[item]');
  assert.equal(e.kids[2]!.getAttribute('aria-label'), `Copy ${name}`);
};
const MORPHITE = 11399;
/** Tritanium split over two engine rows, then a quantity no BigInt takes, and a second type. */
const BUYS = [{ typeId: 34, quantity: 1_000_000 }, { typeId: 34, quantity: 500 }, { typeId: MORPHITE, quantity: 1.5 }, { typeId: CARBIDE, quantity: 12 }];

/** A price cache stand-in: it records the reads and the live subscriptions, and fires its listeners on demand. */
function priceStub(cells: PriceCell[] = [est(34, 492), est(CARBIDE, 6810)]) {
  const map = new Map(cells.map((x) => [x.typeId, x]));
  const reads: number[][] = [];
  const mine: Array<{ market: unknown; ids: number[] }> = [];
  const subs = new Set<() => void>();
  const prices = {
    request: async (ids: readonly number[]) => { reads.push([...ids]); },
    cell: (t: number): PriceCell => map.get(t) ?? { typeId: t, state: 'missing', pending: false } as unknown as PriceCell,
    requestMarket: async (market: unknown, ids: readonly number[]) => { mine.push({ market, ids: [...ids] }); },
    marketCell: () => undefined,
    on: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; },
  };
  const fire = (): void => { for (const fn of [...subs]) (fn as () => void)(); };
  return { prices: prices as unknown as WizardDeps['prices'], map, reads, mine, subs, fire };
}

test('T-U6 step 1: each pick row names its item in an item cell; pasted rows stay plain', async () => {
  const r = rig();
  await type(r.root, 'target-search', 'Avatar');
  const row = byT(r.root, 'target-row')[0]!;
  assert.deepEqual(kids(row), ['span.in-item[item]', 'span.in-dim.in-mono[bp-hint]']);
  isCell(row.kids[0]!, 'Avatar');
  assert.deepEqual(kids(row.kids[0]!), CELL);
  await type(r.root, 'paste-input', 'Avatar 2');
  assert.equal(byT(r.root, 'item').filter((x) => x.parent !== null && !x.parent.hasClass('in-pick-row')).length, 0);
});

test('T-U6 steps 2, 4 and 6 carry no item cell; step 3 rows carry the blueprint variant; step 5 rows the item cell', async () => {
  const r = rig({ profiles: [AZB, SOT], assets: (a) => { places(a); a.stock = [stockRow(34, JITA, 7777)]; } });
  await pickAvatar(r);
  await next(r.root);
  assert.equal(byT(r.root, 'item').length, 0, 'Where');
  await next(r.root);
  const bps = byT(r.root, 'bp-row');
  assert.ok(bps.length > 0);
  for (const row of bps) {
    const cell = row.kids[0]!;
    assert.deepEqual(kids(cell), CELL);
    assert.equal(cell.kids[0]!.getAttribute('data-v'), 'bp');
    isCell(cell, cell.kids[1]!.textContent);
  }
  await next(r.root);
  await tick(r, 'p0');
  const stock = byT(r.root, 'stock-row')[0]!;
  isCell(stock.kids[0]!, 'Tritanium');
  await next(r.root);
  assert.equal(byT(r.root, 'item').length, 0, 'Build or buy');
  await next(r.root);
  assert.equal(byT(r.root, 'item').length, 0, 'Who');
});

test('T-U6 Review: the summary names the product in an item cell; the buy table sums each type once, with the price trio; stages stay plain', async () => {
  const p = priceStub();
  const r = rig({ profiles: [AZB, SOT], buy: BUYS, extra: { prices: p.prices } });
  await toReview(r);
  const body = one(r.root, 'step-body');
  const summary = tags(body, 'p')[0]!;
  assert.deepEqual(kids(summary), ['span.in-item[item]']);
  assert.deepEqual(kids(summary.kids[0]!), ['span.in-thumb[item-ico]', 'span', 'button.in-copy-name[copy-name]']);
  assert.equal(summary.kids[0]!.kids[1]!.textContent, 'Avatar × 1 · PI bought · pool of 1');
  assert.equal(summary.kids[0]!.kids[2]!.getAttribute('aria-label'), 'Copy Avatar');
  const rows = byT(r.root, 'review-buy');
  assert.deepEqual(rows.map((x) => [shape(x), x.getAttribute('data-id')]), ['y0', 'y1', 'y2'].map((id) => ['div.in-cols.in-wpx.in-row[review-buy]', id]));
  assert.deepEqual(rows[0]!.kids.map((x) => x.getAttribute('data-l')), ['Buy', 'Quantity', 'Price (S · B)']);
  const [name, qty, price] = rows[0]!.kids;
  isCell(name!, 'Tritanium');
  assert.equal(shape(qty!), 'span.in-mono.in-num');
  assert.equal(qty!.textContent, '1,000,500');
  assert.deepEqual(kids(price!), ['span.in-pxw']);
  assert.match(text(one(price!, 'px-sell')), /4\.92/);
  // A quantity that is not whole keeps its row and carries no price, like Materials.
  isCell(rows[1]!.kids[0]!, `Type ${MORPHITE}`);
  assert.equal(rows[1]!.kids[1]!.textContent, '1.5');
  assert.equal(byT(rows[1]!, 'px').length, 0);
  assert.match(text(one(rows[2]!, 'px-sell')), /68\.10/);
  assert.ok(p.reads.every((ids) => !ids.includes(MORPHITE)), 'no price is read for it');
  for (const s of byT(r.root, 'review-stage')) assert.equal(byT(s, 'item').length, 0);
  const order = body.all().map((x) => x.getAttribute('data-t')).filter((t) => t === 'review-stage' || t === 'review-buy');
  assert.deepEqual([...new Set(order)], ['review-stage', 'review-buy']);
  assert.ok(p.reads.some((ids) => ids.join() === `34,${CARBIDE}`), 'the buy rows ask for their prices');
});

test('T-U6 Review: price events redraw the price cells and ask for nothing, and the focused price keeps the focus', async () => {
  doc.activeElement = null;
  const p = priceStub();
  const r = rig({ profiles: [AZB, SOT], buy: BUYS, extra: { prices: p.prices } });
  await toReview(r);
  const asked = p.reads.length;
  const row = byT(r.root, 'review-buy')[0]!;
  const copy = one(row, 'copy-name');
  one(row, 'px').focus();
  p.map.set(34, est(34, 500));
  p.fire(); p.fire();
  await flush();
  assert.equal(byT(r.root, 'review-buy')[0] === row, true, 'the row stays');
  assert.equal(one(row, 'copy-name') === copy, true, 'the item cell stays');
  assert.match(text(one(row, 'px-sell')), /5\.00/);
  assert.equal(doc.activeElement === one(row, 'px'), true);
  assert.equal(p.reads.length, asked);
  assert.equal(p.mine.length, 0);
});

test('T-U6 Review: S and B name the Settings hub, M my stored market, read once when the step is shown', async () => {
  const store = await Store.open(new FakeStorage());
  await store.setMarket({ v: 1, kind: 'hub', hub: 'jita' });
  const p = priceStub();
  const r = rig({ profiles: [AZB, SOT], buy: BUYS, hub: 'amarr', settings: {}, market: store.getMarket(), extra: { prices: p.prices } });
  await toReview(r);
  assert.equal(byT(r.root, 'review-buy')[0]!.kids[2]!.getAttribute('data-l'), 'Price (S · B · M)');
  assert.match(text(one(r.root, 'px-legend')), /S Amarr sell · B Amarr buy · M Jita IV - Moon 4 - Caldari Navy Assembly Plant/);
  assert.equal(p.mine.length, 2, 'one read for Build or buy and one for Review; the reader refuses what is not due');
  assert.deepEqual(p.mine[1]!.ids, [34, CARBIDE]);
  p.fire();
  await flush();
  assert.equal(p.mine.length, 2, 'a price event reads nothing more');
});

test('T-U6 Review: a buy row with no hub data still shows my market depth', async () => {
  const store = await Store.open(new FakeStorage());
  await store.setMarket({ v: 1, kind: 'hub', hub: 'jita' });
  const p = priceStub();
  const depth = { ladder: [{ price: 500n, qty: 10_000_000n }], fetchedAt: '2026-12-04T11:58:00Z', expiresAt: '2026-12-04T12:03:00Z', pages: 1 };
  const prices = Object.assign(p.prices as object, {
    cell: () => undefined,
    marketCell: (_m: unknown, t: number) => (t === 34 ? { typeId: t, state: 'depth', pending: false, depth } : undefined),
  }) as unknown as WizardDeps['prices'];
  const r = rig({ profiles: [AZB, SOT], buy: BUYS, hub: 'amarr', settings: {}, market: store.getMarket(), extra: { prices } });
  await toReview(r);
  const rows = byT(r.root, 'review-buy');
  assert.equal(byT(rows[0]!, 'px').length, 1, 'my market depth alone is shown');
  assert.match(text(rows[0]!.kids[2]!), /5\.00/);
  assert.equal(byT(rows[rows.length - 1]!, 'px').length, 0, 'a row with no data anywhere stays empty');
});

test('T-U6 Review: nothing to buy draws no buy table and listens to nothing', async () => {
  const p = priceStub();
  const r = rig({ profiles: [AZB, SOT], extra: { prices: p.prices } });
  await toReview(r);
  assert.equal(byT(r.root, 'review-buy').length, 0);
  assert.equal(cls(r.root, 'in-wpx').length, 0);
  assert.equal(p.subs.size, 0);
});

test('T-U6 leaving Review by Back, Cancel, create or dispose drops its price listeners', async () => {
  for (const leave of ['back', 'cancel', 'create', 'dispose'] as const) {
    const p = priceStub();
    const structures = new Set<() => void>();
    const markets = { on: (fn: () => void) => { structures.add(fn); return () => { structures.delete(fn); }; }, request: async () => undefined, cell: () => undefined };
    const r = rig({ profiles: [AZB, SOT], buy: BUYS, create: async () => 'p1', extra: { prices: p.prices, structures: markets as unknown as NonNullable<WizardDeps['structures']> } });
    await toReview(r);
    assert.equal(p.subs.size, 1, leave);
    assert.equal(structures.size, 1, leave);
    if (leave === 'dispose') r.view.dispose();
    else if (leave === 'back') { await click(one(r.root, leave)); await click(one(r.root, leave)); } // Review, Build or buy (which listens too), then Who
    else await click(one(r.root, leave));
    assert.equal(p.subs.size, 0, leave);
    assert.equal(structures.size, 0, leave);
  }
});

test('T-U6 Review: without a stored market the head has no M; with one it names the market in full', async () => {
  const store = await Store.open(new FakeStorage());
  await store.setMarket({ v: 1, kind: 'hub', hub: 'amarr' });
  for (const [market, name] of [[undefined, null], [store, 'Amarr VIII (Oris) - Emperor Family Academy']] as const) {
    const p = priceStub();
    const full = p.prices as { request?: unknown; cell?: unknown; on?: unknown };
    const r = rig({ profiles: [AZB, SOT], buy: BUYS, settings: {}, market: market === undefined ? null : market.getMarket(), extra: { prices: { request: full.request, cell: full.cell, on: full.on } as unknown as WizardDeps['prices'] } });
    await toReview(r);
    assert.equal(byT(r.root, 'review-buy')[0]!.kids[2]!.getAttribute('data-l'), name === null ? 'Price (S · B)' : 'Price (S · B · M)');
    assert.equal(text(one(r.root, 'px-legend')), name === null ? 'S Jita sell · B Jita buy' : `S Jita sell · B Jita buy · M ${name}`);
  }
});

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
test('T-U6 one icon loader per wizard: a type is asked once across the steps, and Cancel, create and dispose end it, a failed create does not', async () => {
  const before = bootIconPort();
  try {
    for (const leave of ['cancel', 'create', 'dispose', 'refused'] as const) {
      const asked: number[] = [];
      let answer: (v: string) => void = () => undefined;
      setIconPort((async (q: { typeId: number }) => { asked.push(q.typeId); return q.typeId === 34 ? new Promise<string>((res) => { answer = res; }) : PNG; }) as TypeIconCall);
      let cancelled = 0;
      const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 5 }], create: async () => { if (leave === 'refused') throw new Error('no'); return 'p1'; }, extra: { onCancel: () => { cancelled++; } } });
      await toReview(r);
      assert.equal(asked.filter((t) => t === 11567).length, 1, 'Avatar once, from step 1 to Review');
      const slot = one(byT(r.root, 'review-buy')[0]!, 'item-ico');
      if (leave === 'dispose') { r.view.dispose(); r.view.dispose(); }
      else await click(one(r.root, leave === 'cancel' ? 'cancel' : 'create'));
      if (leave === 'cancel') assert.equal(cancelled, 1);
      answer(PNG);
      await flush();
      assert.equal(tags(slot, 'img').length, leave === 'refused' ? 1 : 0, leave);
    }
  } finally { setIconPort(before); }
});

// ---- price basis picker, basis chips and the form A shortfall ---------------------------------------------------------------------





/** A station market holding 7 500 of the 10 000 Tritanium the plan buys; the hub sells at 10.00 and bids 8.00; the market sells at 9.00. */
async function marketRig(opts: { noBid?: boolean; noMarket?: boolean; home?: MyMarket; pending?: boolean; draft?: WizardDraft; create?: WizardDeps['create']; facilities?: FacilityProfile[]; extra?: Partial<WizardDeps>; live?: boolean } = {}) {
  const store = await Store.open(new FakeStorage());
  for (const f of opts.facilities ?? []) await store.putFacility(f);
  if (opts.noMarket !== true) await store.setMarket({ v: 1, kind: 'station', stationId: 60000001, systemId: 30000001, regionId: 10000001, name: 'Home' });
  const exp = '2026-12-04T13:00:00Z', at = '2026-12-04T11:59:00Z';
  const hub = { typeId: 34, state: 'depth', pending: false, depth: { ladder: [{ price: 1000n, qty: 100000n }], ...(opts.noBid === true ? {} : { buyLadder: [{ price: 800n, qty: 100000n }] }), fetchedAt: at, expiresAt: exp, pages: 1 } } as unknown as PriceCell;
  const mk = { typeId: 34, pending: false, depth: { ladder: [{ price: 900n, qty: 7500n }], fetchedAt: at, expiresAt: exp, pages: 1 } };
  const asked: Array<{ market: unknown; ids: number[] }> = [];
  /** `live`: the market cells stay pending until `ctl.pending` is cleared; `ctl.fire()` is a price event. */
  const ctl = { pending: opts.pending === true || opts.live === true, stay: new Set<number>(), qty: new Map<number, bigint>(), subs: new Set<() => void>(), fire(): void { for (const f of [...ctl.subs]) f(); } };
  const prices = {
    request: async () => undefined,
    cell: (t: number) => (t === 34 ? hub : est(t, 1300)),
    requestMarket: async (market: unknown, ids: readonly number[]) => { asked.push({ market, ids: [...ids] }); },
    // the real cache holds a cell for every type it read, with an empty ladder when the station has none (a cell with no depth is a failed read)
    // `ctl.stay`: types whose cell stays pending after `ctl.pending` clears; `ctl.qty`: the sell quantity a type's market holds (a ladder of one order at 9.00).
    marketCell: (_m: unknown, t: number) => (ctl.pending || ctl.stay.has(t) ? { typeId: t, pending: true } : t === 34 ? mk : { typeId: t, pending: false, depth: { ladder: ctl.qty.has(t) ? [{ price: 900n, qty: ctl.qty.get(t)! }] : [], fetchedAt: at, expiresAt: exp, pages: 1 } }),
    on: (fn: () => void) => { ctl.subs.add(fn); return () => { ctl.subs.delete(fn); }; },
  } as unknown as WizardDeps['prices'];
  const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 10000 }], settings: {}, market: opts.home ?? store.getMarket(), extra: { prices, ...opts.extra }, ...(opts.draft === undefined ? {} : { draft: opts.draft }), ...(opts.create === undefined ? {} : { create: opts.create }) });
  return { r, asked, store, ctl, mk, at, exp };
}

const mainPlans = (r: ReturnType<typeof rig>, from: number): number => planCalls(r).slice(from).filter((p) => p.decisions === undefined).length;



test('Review (A6): a hub cell that lands while the first draw is still being made re-plans Review', async () => {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
  try {
    await toBuild(r);
    const from = planCalls(r).length;
    let fired = false;
    planHook.fn = async () => {
      if (fired) return;
      fired = true;
      q.put({ ...est(CARBIDE, 1777), state: 'depth', pending: false });
    };
    await next(r.root);
    await sleep(30); await flush();
    assert.equal(fired, true, 'the cell landed during the first draw');
    assert.equal(mainPlans(r, from), 2, 'the first plan, then one at the new epoch');
  } finally { planHook.fn = null; r.view.dispose(); }
  assert.equal(q.subs.size, 0, 'no price listener is left behind');
});

test('Review (A10): a hub re-read still in flight is counted apart from one that failed, and leaves the line when it lands', async () => {
  const old = '2026-12-04T11:00:00Z';
  const cellOf = (t: number, pending: boolean): PriceCell => ({ typeId: t, state: 'none', pending, ...(pending ? {} : { error: { code: 'esi_500', at: old } }), depth: { ladder: [{ price: 1000n, qty: 100000n }], buyLadder: [], fetchedAt: '2026-12-04T10:00:00Z', expiresAt: old, pages: 1 } }) as unknown as PriceCell;
  let first = cellOf(34, true);
  const subs = new Set<() => void>();
  const prices = {
    request: async () => undefined,
    cell: (t: number) => (t === 34 ? first : t === 16671 ? cellOf(16671, false) : est(t, 1300)),
    on: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; },
  } as unknown as WizardDeps['prices'];
  const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 10000 }], storeFull: false, extra: { prices, repriceMs: 10_000, marketTimeoutMs: 10 } });
  try {
    await toBuild(r);
    await next(r.root); await sleep(50); await flush();
    const line = (): string => byT(r.root, 'review-check').map(text).find((x) => x.startsWith('Jita prices'))!;
    assert.equal(line(), 'Jita prices: 1 item is being read again; Review updates when it lands. Until then the order book from 2 h ago is used.');
    first = { ...first, state: 'depth', pending: false, depth: { ...first.depth!, fetchedAt: '2026-12-04T11:59:00Z', expiresAt: '2026-12-04T13:00:00Z' } } as PriceCell;
    for (const fn of [...subs]) fn();
    await sleep(30); await flush();
    assert.equal(line(), 'Jita prices for 1 item could not be read again; it uses the order book from 2 h ago.');
  } finally { r.view.dispose(); }
});

test('Review: books that were never read and failed get a line: the item uses an estimate, or has no price', async () => {
  const failed = { state: 'failed', pending: false, error: { code: 'esi_500', at: '2026-12-04T11:59:00Z' } } as const;
  let first = { ...est(34, 1300), pending: true } as PriceCell;
  const subs = new Set<() => void>();
  const prices = {
    request: async () => undefined,
    cell: (t: number) => (t === 34 ? first : t === 16671 ? { typeId: t, ...failed } : est(t, 1300)),
    on: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; },
  } as unknown as WizardDeps['prices'];
  const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 10000 }], storeFull: false, extra: { prices, repriceMs: 10_000, marketTimeoutMs: 10 } });
  try {
    await toBuild(r);
    await next(r.root); await sleep(50); await flush();
    const lines = (): string[] => byT(r.root, 'review-check').map(text).filter((x) => x.startsWith('Jita prices'));
    const none = 'Jita prices for 1 item could not be read; it has no price.';
    assert.deepEqual(lines(), [none], 'a book that is still out has not failed');
    assert.equal(reviewMark(r), true);
    first = { ...first, ...failed } as PriceCell;
    for (const fn of [...subs]) fn();
    await sleep(30); await flush();
    assert.equal(reviewMark(r), false);
    assert.deepEqual(lines(), ['Jita prices for 1 item could not be read; it uses an estimate.', none]);
  } finally { r.view.dispose(); }
});

/**
 * An item with no entry in either book: by default Jita's book is read and empty, my market's too; the engine gives it no buy cost.
 * `hub` and `market` set the item's own cells (ENGINE): priced, never read, read but expired; my market with sell orders.
 */
type HubCellKind = 'empty' | 'priced' | 'unread' | 'stale';
async function noPriceRig(_basis: 'market' | 'sell', o: { hub?: HubCellKind; market?: 'empty' | 'orders' | 'pending' | 'stale' | 'lapsed'; create?: WizardDeps['create'] } = {}) {
  const store = await Store.open(new FakeStorage());
  await store.setMarket({ v: 1, kind: 'station', stationId: 60000001, systemId: 30000001, regionId: 10000001, name: 'Home' });
  const exp = '2026-12-04T13:00:00Z', at = '2026-12-04T11:59:00Z', old = '2026-12-04T11:00:00Z';
  const hubCell = (t: number): PriceCell => {
    switch (o.hub ?? 'empty') {
      case 'priced': return est(t, 1300);
      case 'unread': return { typeId: t, state: 'none', pending: false } as unknown as PriceCell;
      case 'stale': return { typeId: t, state: 'depth', pending: false, depth: { ladder: [{ price: 1000n, qty: 100000n }], buyLadder: [], fetchedAt: '2026-12-04T10:00:00Z', expiresAt: old, pages: 1 } } as unknown as PriceCell;
      default: return { typeId: t, state: 'depth', pending: false, depth: { ladder: [], buyLadder: [], fetchedAt: at, expiresAt: exp, pages: 1 } } as unknown as PriceCell;
    }
  };
  const prices = {
    request: async () => undefined,
    cell: (t: number) => (t === ENGINE ? hubCell(t) : est(t, 1300)),
    requestMarket: async () => undefined,
    marketCell: (_m: unknown, t: number) => (t === ENGINE && o.market === 'pending'
      ? { typeId: t, pending: true }
      : { typeId: t, pending: false, depth: { ladder: t === ENGINE && o.market === 'orders' ? [{ price: 900n, qty: 10n }] : [], fetchedAt: t === ENGINE && o.market === 'stale' ? old : at, expiresAt: t === ENGINE && (o.market === 'stale' || o.market === 'lapsed') ? old : exp, pages: 1 } }),
    on: () => () => undefined,
  } as unknown as WizardDeps['prices'];
  const r = rig({ profiles: [AZB, SOT], create: o.create, settings: {}, market: store.getMarket(), extra: { prices, repriceMs: 10_000 } });
  await toBuild(r);
  await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
  return r;
}

for (const [basis, where] of [['sell', 'Jita 4-4']] as const) {
  test(`Build or buy (G4, ${basis}): an item with no price anywhere keeps its row, says "no price at ${where}" and shows it is built`, async () => {
    extraComp.on = true;
    nodeCover.b = { demand: 100, stock: 0, buyCost: null };
    try {
      const r = await noPriceRig(basis);
      try {
        const items = itemsOf(r);
        assert.equal(items.length, 2, 'the open group lists both of its items, the unpriced one included');
        const row = items.find((x) => x.getAttribute('data-key') === 'b')!;
        const tg = byT(row, 'decision-toggle');
        assert.equal(tg.length, 1, 'the unpriced item still shows its Build or Buy state');
        const bs = tags(tg[0]!, 'button');
        assert.equal(bs.map((b) => `${text(b)}:${b.getAttribute('aria-pressed')}:${b.getAttribute('disabled') !== null}`).join(','), 'Build:true:false,Buy:false:true', 'Build is pressed, Buy cannot be chosen');
        assert.equal(bs[1]!.getAttribute('title'), `No price at ${where}`);
        const lines = byT(r.root, 'noprice-line').map(text);
        assert.equal(lines.length, 1, 'one line under the item names the gap, under its own hook');
        assert.equal(lines[0], `No price at ${where}: no sell orders, so it is built.`);
        assert.equal(byT(row, 'shortfall-line').length, 0, 'shortfall-line keeps its one meaning: a market shortfall');
      } finally { r.view.dispose(); }
    } finally { extraComp.on = false; delete nodeCover.b; }
  });
}



const itemToggleOf = (r: ReturnType<typeof rig>, key: string): El => byT(itemsOf(r).find((x) => x.getAttribute('data-key') === key)!, 'decision-toggle')[0]!;


/** The engine's answer for a bought item with no price: the node has no buy cost and its type is reported price_missing. */
const unpricedB = async (p: Record<string, unknown>): Promise<void> => {
  const bare = (p.decisions as { b?: unknown } | undefined)?.b !== undefined && nodeCover.b!.buyCost === null;
  planGate.warnings = bare ? [{ code: 'price_missing', typeId: ENGINE, severity: 'blocking', detail: 'no market price' }] : [];
};
// A kept Buy on an item with no price is left out of what Review plans and Create saves; the draft keeps it for when the price is back.
test('Review (A7): a kept Buy on an unpriced item is left out of the plan while unpriced, and counts again once it has a price', async () => {
  extraComp.on = true;
  nodeCover.b = { demand: 100, stock: 0 };
  const reqs: Array<Parameters<NonNullable<WizardDeps['create']>>[0]> = [];
  const buyB = JSON.stringify({ b: { choice: 'buy', decidedBy: 'user' } });
  try {
    const r = await noPriceRig('sell', { hub: 'unread', create: async (q) => { reqs.push(q); return 'x'; } });
    // Armed after the rig, which resets the gate.
    planHook.fn = unpricedB;
    try {
      await click(tags(itemToggleOf(r, 'b'), 'button')[1]!);
      nodeCover.b.buyCost = null;
      await next(r.root);
      assert.doesNotMatch(text(one(r.root, 'step-body')), /no market price at this price basis/, 'no blocking line for a Buy nobody can price');
      await click(one(r.root, 'create'));
      assert.equal((reqs[0]!.input as { decisions?: unknown }).decisions, undefined, 'Create saves what Review priced');
      assert.equal(JSON.stringify(last(r).input.decisions), buyB, 'the draft keeps the Buy');
    } finally { planHook.fn = null; r.view.dispose(); }
  } finally { extraComp.on = false; delete nodeCover.b; }
});

test('Review (A7): the price back, the kept Buy is in the plan input again', async () => {
  extraComp.on = true;
  nodeCover.b = { demand: 100, stock: 0 };
  const reqs: Array<Parameters<NonNullable<WizardDeps['create']>>[0]> = [];
  try {
    const r = await noPriceRig('sell', { hub: 'unread', create: async (q) => { reqs.push(q); return 'x'; } });
    planHook.fn = unpricedB;
    try {
      await click(tags(itemToggleOf(r, 'b'), 'button')[1]!);
      nodeCover.b.buyCost = null;
      nodeCover.b.buyCost = 50000;
      await next(r.root);
      await click(one(r.root, 'create'));
      assert.equal(JSON.stringify((reqs[0]!.input as { decisions?: unknown }).decisions), JSON.stringify({ b: { choice: 'buy', decidedBy: 'user' } }));
    } finally { planHook.fn = null; r.view.dispose(); }
  } finally { extraComp.on = false; delete nodeCover.b; }
});

test('Review (A7): a Buy on a priced node the engine blocks has no buy cost either, and stays in the plan input', async () => {
  extraComp.on = true;
  nodeCover.b = { demand: 100, stock: 0 };
  const reqs: Array<Parameters<NonNullable<WizardDeps['create']>>[0]> = [];
  try {
    const r = await noPriceRig('sell', { hub: 'unread', create: async (q) => { reqs.push(q); return 'x'; } });
    planHook.fn = async () => { planGate.warnings = [{ code: 'job_limit', typeId: ENGINE, severity: 'blocking', detail: 'the node has no job' }]; };
    try {
      await click(tags(itemToggleOf(r, 'b'), 'button')[1]!);
      nodeCover.b.buyCost = null;
      await next(r.root);
      await click(one(r.root, 'create'));
      assert.equal(JSON.stringify((reqs[0]!.input as { decisions?: unknown }).decisions), JSON.stringify({ b: { choice: 'buy', decidedBy: 'user' } }));
    } finally { planHook.fn = null; r.view.dispose(); }
  } finally { extraComp.on = false; delete nodeCover.b; }
});

















test('Review (H1 expired hub depth): depth that expired between Build or buy and Review is read again, so Review prices at the depth, not the best price', async () => {
  const q = realPrices();
  const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 10000 }], storeFull: false, extra: { prices: q.prices, repriceMs: 20, marketTimeoutMs: 2_000, clock: q.clock, timer: q.clock } });
  const costTile = (): string | undefined => cls(one(r.root, 'review-summary'), 'in-tile').map(text).find((x) => x.startsWith('Cost after stock'));
  cost34.on = true;
  try {
    await toBuild(r);
    await q.land();
    await flush();
    const depth = q.cache.cell(34)!;
    assert.equal(depth.state, 'depth', 'Build or buy ended with fresh depth');
    // The depth expires while the user is on Build or buy; the estimate stays the best price only.
    await q.clock.advance(freshUntil(depth.depth!) - q.clock.now() + 1_000);
    await settle();
    assert.notEqual(q.cache.cell(34)!.state, 'depth', 'the depth has expired');
    await next(r.root);
    for (let i = 0; i < 6; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(50); await flush();
    assert.equal(q.cache.cell(34)!.state, 'depth', 'Review read the expired depth again');
    assert.equal(costTile(), 'Cost after stock2,007 ISK', 'Review prices type 34 (1,006) and the formula nobody owns (1,001) at their depth, not the 5 of the best price');
  } finally { cost34.on = false; r.view.dispose(); }
});

/** A held re-read of the expired hub depth of type 34 is out when Review is entered. */
async function i2Rig(limitMs = 8_000, create?: (x: CreateRequest) => Promise<string>, first?: number): Promise<{ q: ReturnType<typeof realPrices>; r: ReturnType<typeof rig>; hold: { release(): void; fail(): void }; body(): string }> {
  let held: Promise<void> | undefined;
  const q = realPrices((_p, t) => (t === 34 ? held : undefined));
  const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 10000 }], storeFull: false, ...(create === undefined ? {} : { create }), extra: { prices: q.prices, repriceMs: 20, marketTimeoutMs: limitMs, ...(first === undefined ? {} : { reviewFirstMs: first }), clock: q.clock, timer: q.clock } });
  await toBuild(r);
  await q.land();
  await flush();
  // Every book of the plan has expired: agedRig has one that expires later, during the wait.
  await q.clock.advance(Math.max(...[...new Set(q.asks.flat())].map((t) => freshUntil(q.cache.cell(t)!.depth!))) - q.clock.now() + 1_000);
  await settle();
  let release!: () => void, reject!: (e: unknown) => void;
  held = new Promise<void>((res, rej) => { release = res; reject = rej; });
  void q.cache.request([34]);
  await settle();
  assert.equal(q.cache.cell(34)!.pending, true, 'the re-read is in flight');
  await next(r.root);
  return { q, r, hold: { release: () => { held = undefined; release(); }, fail: () => { reject(new Error('no answer')); } }, body: () => text(one(r.root, 'step-body')) };
}

test('Review (I2 re-read in flight): expired hub depth whose re-read is already out is waited for, so Review does not plan at the best price', async () => {
  const { q, r, hold, body } = await i2Rig();
  cost34.on = true;
  try {
    for (let i = 0; i < 5; i++) { await q.clock.advance(1_000); await settle(); }
    await flush();
    assert.doesNotMatch(body(), /Cost after stock/, 'Review waits: no plan is drawn from the best price while the read is out');
    hold.release();
    for (let i = 0; i < 6; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(50); await flush();
    assert.match(body(), /Cost after stock2,007 ISK/, 'priced at the depth that landed');
  } finally { cost34.on = false; r.view.dispose(); }
});

/** The plans of a Review drawing (no what-if decisions). */
const reviewPlans = (r: ReturnType<typeof rig>): number => planCalls(r).filter((p) => p.decisions === undefined).length;

test('Review (first drawing): many books out: drawn after 3 s with the lines of the full wait, then drawn once more when they land, at the price of a plan with all books', async () => {
  const { q, r, hold, body } = await i2Rig(30_000, undefined, 200);
  const base = reviewPlans(r);
  cost34.on = true;
  try {
    await sleep(60); await flush();
    assert.doesNotMatch(body(), /Cost after stock/, 'inside the first wait nothing is drawn yet');
    await sleep(300); await flush();
    assert.match(body(), /Cost after stock/, 'after 3 s Review is drawn, not after 30 s');
    assert.match(body(), /Jita prices: \d+ items? (is|are) being read again; .* Until then the order book from \d+ (min|h) ago is used\./, 'with the age of the book it uses, as after the full wait');
    const early = reviewPlans(r);
    assert.equal(early - base, 1, 'one drawing so far');
    for (let i = 0; i < 4; i++) { await q.clock.advance(1_000); await settle(); }
    assert.equal(reviewPlans(r), early, 'nothing is drawn again while the books are still out');
    hold.release();
    for (let i = 0; i < 6; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(50); await flush();
    assert.equal(reviewPlans(r) - base, 2, 'one more drawing when the books landed, not more');
    assert.match(body(), /Cost after stock2,007 ISK/, 'the total of a plan with all books');
    assert.doesNotMatch(body(), /being read again/, 'and the line is gone');
  } finally { cost34.on = false; r.view.dispose(); }
});

test('Review (first drawing): few books out: they land inside 3 s, one drawing and no second', async () => {
  const { q, r, hold, body } = await i2Rig(30_000, undefined, 200);
  const base = reviewPlans(r);
  cost34.on = true;
  try {
    await q.clock.advance(1_000); await settle();
    hold.release();
    for (let i = 0; i < 20; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(50); await flush();
    assert.match(body(), /Cost after stock2,007 ISK/);
    const n = reviewPlans(r) - base;
    for (let i = 0; i < 6; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(50); await flush();
    assert.equal(reviewPlans(r) - base, n, 'no flicker: nothing is drawn after the one drawing');
    assert.equal(n, 1, 'one plan in all');
  } finally { cost34.on = false; r.view.dispose(); }
});

test('Review (first drawing): leaving Review during the wait draws nothing and plans nothing', async () => {
  const { q, r, hold } = await i2Rig(30_000, undefined, 200);
  cost34.on = true;
  try {
    await q.clock.advance(1_000); await settle();
    await click(one(r.root, 'back')); await flush();
    for (let i = 0; i < 6; i++) { await q.clock.advance(1_000); await settle(); }
    hold.release();
    for (let i = 0; i < 4; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(50); await flush();
    assert.equal(byT(r.root, 'review-summary').length, 0, 'Review is not drawn after leaving');
  } finally { cost34.on = false; r.view.dispose(); }
});

test('Review (first drawing): Create right after the early drawing waits for the books and stores the total of all books', async () => {
  const reqs: CreateRequest[] = [];
  const { q, r, hold, body } = await i2Rig(30_000, async (x) => { reqs.push(x); return 'x'; }, 200);
  cost34.on = true;
  try {
    await sleep(400); await flush();
    assert.match(body(), /Cost after stock/, 'the early drawing is on screen');
    await click(one(r.root, 'create')); await flush();
    assert.equal(reqs.length, 0, 'Create still waits for the books (30 s), it does not store the early estimate');
    hold.release();
    for (let i = 0; i < 20; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(100); await flush();
    assert.equal(reqs.length, 1);
    const cell = reqs[0]!.live.prices?.find((x) => x.typeId === 34);
    assert.equal(cell?.state, 'depth', 'stored at the depth that landed');
  } finally { cost34.on = false; r.view.dispose(); }
});

/** The fake clock moves `n` seconds, then real time passes for a planned drawing. */
const landTick = async (q: ReturnType<typeof realPrices>, n: number): Promise<void> => { for (let i = 0; i < n; i++) { await q.clock.advance(1_000); await settle(); } await sleep(50); await flush(); };

for (const [how, change] of [
  ['the side changed and changed back', async (r: ReturnType<typeof rig>) => { await click(byT(r.root, 'basis-pick')[1]!); await sleep(60); await flush(); await click(byT(r.root, 'basis-pick')[0]!); }],
  ['a slot limit changed', async (r: ReturnType<typeof rig>) => { await click(one(r.root, 'assume-open')); await flush(); const i = byT(r.root, 'slots-set')[0]!; i.value = '1'; i.fire('change', {}); }],
] as const) test(`Review (books land after a change): early drawing, ${how}, then the books land: drawn once more at their price`, async () => {
  const { q, r, hold, body } = await i2Rig(30_000, undefined, 200);
  cost34.on = true;
  try {
    await sleep(400); await flush();
    assert.match(body(), /being read again/, 'the early drawing');
    await change(r); await sleep(60); await flush();
    assert.match(body(), /being read again/, 'the books are still out after the change');
    const before = reviewPlans(r);
    hold.release(); await landTick(q, 20);
    assert.match(body(), /Cost after stock2,007 ISK/, 'the total of a plan with all books');
    assert.doesNotMatch(body(), /being read again/, 'and the line is gone');
    assert.equal(reviewPlans(r) - before, 1, 'one more drawing, not more');
  } finally { cost34.on = false; r.view.dispose(); }
});

for (const fails of [false, true]) test(`Review (two drawings at once): the side changes while the drawing for landed books is planned, and that older plan ${fails ? 'fails' : 'answers'} last: the newest stands`, async () => {
  const { q, r, hold, body } = await i2Rig(30_000, undefined, 200);
  cost34.on = true;
  let older!: () => void, held = 0;
  const wait = new Promise<void>((res) => { older = res; });
  try {
    await sleep(400); await flush();
    planHook.fn = async () => { if (held++ > 0) return; await wait; if (fails) throw new Error('the older plan'); };
    q.book.set(34, [[order({ order_id: 34, type_id: 34, price: 1006, volume_remain: 1_000_000_000 }), order({ order_id: 35, type_id: 34, is_buy_order: true, price: 700, volume_remain: 1_000_000_000 })]]);
    hold.release(); await landTick(q, 20);
    assert.equal(held, 1, 'the books landed and their plan is under way');
    await click(byT(r.root, 'basis-pick')[1]!); await sleep(60); await flush();
    const newest = /Cost after stock[\d,]+/.exec(body())?.[0];
    assert.match(body(), /Priced at Jita buy/);
    assert.notEqual(newest, 'Cost after stock2,007', 'the total of the buy side');
    older(); await sleep(60); await flush();
    assert.equal(/Cost after stock[\d,]+/.exec(body())?.[0], newest, 'the older plan does not replace it');
    assert.match(body(), /Priced at Jita buy/);
  } finally { planHook.fn = null; cost34.on = false; r.view.dispose(); }
});

/** The mark of Build or buy, right after Review's total. */
const reviewMark = (r: ReturnType<typeof rig>): boolean => {
  const kids = one(r.root, 'step-body').kids, at = kids.findIndex((k) => k.getAttribute('data-t') === 'review-summary');
  const all = byT(r.root, 'estimate-chip');
  if (all.length === 0) return false;
  assert.equal(all.length, 1);
  assert.equal(kids[at + 1]!.kids[0] === all[0], true, 'the mark follows the total');
  assert.equal(kids[at + 1]!.className, 'in-wchips');
  assert.match(text(all[0]!), /^Estimates until (the order book|\d+ order books|the last( \d+)? of \d+ order books) (is|are) read$/);
  return true;
};

test('Review (mark): a first visit with no book read shows the mark by the total, and is drawn once more without it when the books land', async () => {
  let held = true; const waits: Array<() => void> = [];
  const q = realPrices(() => (held ? new Promise<void>((res) => waits.push(res)) : undefined));
  const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 10000 }], storeFull: false, extra: { prices: q.prices, repriceMs: 20, marketTimeoutMs: 30_000, reviewFirstMs: 200, clock: q.clock, timer: q.clock } });
  cost34.on = true;
  try {
    await toBuild(r); await flush();
    assert.equal(byT(r.root, 'estimate-chip').length, 1, 'Build or buy shows it');
    await next(r.root); await sleep(60); await flush();
    assert.match(text(one(r.root, 'step-body')), /Cost after stock5 ISK/, 'the estimate');
    assert.equal(reviewMark(r), true);
    const before = reviewPlans(r);
    for (const id of new Set(q.asks.flat())) q.book.set(id, [[order({ order_id: id, type_id: id, price: 1000 + id % 7, volume_remain: 1_000_000_000 })]]);
    held = false; for (const w of waits.splice(0)) w();
    await landTick(q, 20);
    assert.match(text(one(r.root, 'step-body')), /Cost after stock2,007 ISK/, 'with the formula nobody owns, 1,001 ISK');
    assert.equal(reviewMark(r), false, 'all books are read');
    assert.equal(reviewPlans(r) - before, 1, 'drawn once more');
  } finally { held = false; cost34.on = false; r.view.dispose(); }
});

test('Review (mark): Create on a first visit stores at once, at the estimate', async () => {
  const q = realPrices(() => new Promise<void>(() => undefined));
  const reqs: CreateRequest[] = [];
  const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 10000 }], storeFull: false, create: async (x) => { reqs.push(x); return 'x'; }, extra: { prices: q.prices, repriceMs: 20, marketTimeoutMs: 30_000, reviewFirstMs: 200, clock: q.clock, timer: q.clock } });
  try {
    await toBuild(r); await flush(); await next(r.root); await sleep(60); await flush();
    assert.equal(reviewMark(r), true);
    await click(one(r.root, 'create')); await sleep(60); await flush();
    assert.equal(reqs.length, 1, 'no wait for a book that was never read');
  } finally { r.view.dispose(); }
});

for (const how of ['lands', 'fails'] as const) test(`Review (mark): expired books: shown on the early drawing, taken away when the re-read ${how}`, async () => {
  const { q, r, hold } = await i2Rig(30_000, undefined, 200);
  cost34.on = true;
  try {
    await sleep(400); await flush();
    assert.equal(reviewMark(r), true);
    if (how === 'fails') hold.fail(); else hold.release();
    await landTick(q, 20);
    assert.equal(q.cache.cell(34)!.state, how === 'fails' ? 'failed' : 'depth');
    assert.equal(reviewMark(r), false);
  } finally { cost34.on = false; r.view.dispose(); }
});

test('Review: the redraw when the books land keeps the text being typed in the Assumptions drawer and the focus on its field', async () => {
  const { r, q, hold } = await i2Rig(30_000, undefined, 200);
  cost34.on = true;
  try {
    await sleep(400); await flush();
    await click(one(r.root, 'assume-open'));
    const cell = byT(r.root, 'slots-set')[1]!;
    cell.focus(); cell.value = '7'; cell.fire('input', {});
    hold.release(); await landTick(q, 20);
    const now = byT(r.root, 'slots-set')[1]!;
    assert.notEqual(now, cell, 'Review was drawn again');
    assert.equal(now.value, '7');
    assert.equal(doc.activeElement, now);
  } finally { cost34.on = false; r.view.dispose(); }
});

test('Review (I2 limit): a re-read in flight that never lands is waited for only as long as the limit, then Review is drawn', async () => {
  const { q, r, body } = await i2Rig(150);
  cost34.on = true;
  try {
    for (let i = 0; i < 4; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(400); await flush();
    assert.match(body(), /Cost after stock/, 'past the limit Review is drawn');
    assert.match(body(), /Jita prices: \d+ items? (is|are) being read again; .* Until then the order book from \d+ (min|h) ago is used\./, 'priced at the kept depth with its age, not the best price');
  } finally { cost34.on = false; r.view.dispose(); }
});

test('Review (H1 failed re-read): the expired depth is used with its age and Review says so, not the best price only', async () => {
  const q = realPrices();
  const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 10000 }], storeFull: false, extra: { prices: q.prices, repriceMs: 20, marketTimeoutMs: 200, clock: q.clock, timer: q.clock } });
  const costTile = (): string | undefined => cls(one(r.root, 'review-summary'), 'in-tile').map(text).find((x) => x.startsWith('Cost after stock'));
  cost34.on = true;
  try {
    await toBuild(r);
    await q.land();
    await sleep(60); await flush();
    const depth = q.cache.cell(34)!;
    await q.clock.advance(freshUntil(depth.depth!) - q.clock.now() + 1_000);
    await settle();
    const buyAtBuild = byT(r.root, 'cost-buy').map(text);
    // The re-read cannot happen: ESI answers 500 for every type.
    for (const id of new Set([...q.asks.flat(), 34])) q.book.status.set(id, 500);
    await next(r.root);
    for (let i = 0; i < 6; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(300); await flush();
    assert.equal(costTile(), 'Cost after stock2,007 ISK', 'priced at the cached depth, the formula too');
    assert.match(text(one(r.root, 'step-body')), /Jita prices for \d+ items? could not be read again; (it uses|they use) the order book from \d+ (min|h) ago\./, 'one line says so, with the age');
    // Back to Build or buy: the kept depth belongs to Review, so Build prices from the cells as before and says nothing of it.
    await click(one(r.root, 'back')); await flush();
    for (let i = 0; i < 4; i++) { await q.clock.advance(1_000); await settle(); }
    assert.doesNotMatch(text(one(r.root, 'step-body')), /could not be read again/, 'no stale-depth line on Build or buy');
    assert.deepEqual(byT(r.root, 'cost-buy').map(text), buyAtBuild, 'Build or buy prices as it did before Review');
  } finally { cost34.on = false; r.view.dispose(); }
});

test('Review (I1 Create after a failed re-read): Create goes ahead on the kept depth, sends its ladder to the engine, and Review told the old age', async () => {
  const reqs: CreateRequest[] = [];
  const q = realPrices();
  const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 10000 }], storeFull: false, create: async (x) => { reqs.push(x); return 'x'; }, extra: { prices: q.prices, repriceMs: 20, marketTimeoutMs: 200, clock: q.clock, timer: q.clock } });
  cost34.on = true;
  try {
    await toBuild(r);
    await q.land();
    await flush();
    const depth = q.cache.cell(34)!;
    await q.clock.advance(freshUntil(depth.depth!) - q.clock.now() + 1_000);
    await settle();
    q.book.status.set(34, 500);
    // The reaction formula is one more priced type of the plan: its re-read fails too.
    q.book.status.set(CARBIDE_FORMULA, 500);
    await next(r.root);
    // The formula of the reaction is a priced type of the plan too: its re-read shares the broker, so the clock runs longer.
    for (let i = 0; i < 16; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(300); await flush();
    // The line carries the age of the read (never "just now": the time the depth was read, not the time of the re-read).
    const line = text(one(r.root, 'step-body')).match(/could not be read again; (?:it uses|they use) the order book from (\d+ (?:min|h) ago)\./);
    assert.notEqual(line, null, 'the line is on Review');
    assert.match(line![1]!, /^\d+ (min|h) ago$/);
    assert.equal(one(r.root, 'create').getAttribute('disabled'), null, 'Create is on: a failed hub re-read does not refuse');
    await click(one(r.root, 'create'));
    await sleep(400); await flush();
    assert.equal(reqs.length, 1);
    const cell = reqs[0]!.live.prices?.find((x) => x.typeId === 34);
    assert.equal(cell?.state, 'depth', 'Create hands over the kept depth, not the best price');
    assert.equal(cell?.depth?.fetchedAt, depth.depth!.fetchedAt, 'with the time it was read, never the time of Create');
    assert.equal((cell?.depth?.ladder ?? []).length > 0, true, 'and its ladder');
  } finally { cost34.on = false; r.view.dispose(); }
});

/**
 * The formula nobody owns (1,001 ISK, no hub estimate) has a book that expires while the book of type 34 is still out. The true total is 2,007.
 * `hold(id)` keeps the next read of a type out until `let(id)`; `price` is what the next read of the formula answers.
 */
async function agedRig(create?: (x: CreateRequest) => Promise<string>) {
  const gates = new Map<number, { p: Promise<void>; go: () => void }>();
  const reads: number[] = [];
  const q = realPrices((_p, t) => { reads.push(t); return gates.get(t)?.p; });
  const hold = (id: number): void => { let go!: () => void; const p = new Promise<void>((res) => { go = res; }); gates.set(id, { p, go }); };
  const letGo = (id: number): void => { const g = gates.get(id)!; gates.delete(id); g.go(); };
  const price = (n: number): void => { q.book.set(CARBIDE_FORMULA, [[order({ order_id: CARBIDE_FORMULA, type_id: CARBIDE_FORMULA, price: n, volume_remain: 1_000_000_000 })]]); };
  const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 10000 }], storeFull: false, ...(create === undefined ? {} : { create }), extra: { prices: q.prices, repriceMs: 20, marketTimeoutMs: 30_000, reviewFirstMs: 200, clock: q.clock, timer: q.clock } });
  /** The clock moves past the freshness of the formula's book. */
  const age = async (): Promise<void> => { await q.clock.advance(Math.max(0, freshUntil(q.cache.cell(CARBIDE_FORMULA)!.depth!) - q.clock.now()) + 1_000); await settle(); };
  const asked = (): number => reads.filter((x) => x === CARBIDE_FORMULA).length;
  return { q, r, hold, letGo, price, age, asked };
}

test('Review (aged book): a formula whose book expires during the wait stays in the total at its old price, is asked again, and Review is drawn once more when it lands', async () => {
  const { q, r, hold, letGo, price, age, asked } = await agedRig();
  cost34.on = true;
  try {
    await toBuild(r); await q.land(); await flush();
    // Type 34 expires first; its new read is out when Review opens, and the formula's book expires during the wait.
    await q.clock.advance(freshUntil(q.cache.cell(34)!.depth!) - q.clock.now()); await settle();
    assert.equal(q.cache.cell(CARBIDE_FORMULA)!.state, 'depth', 'the formula is still fresh when Review opens');
    hold(34);
    await next(r.root); await sleep(30); await flush();
    assert.equal(byT(r.root, 'review-summary').length, 0, 'Review waits for type 34');
    const before = asked(), plans = reviewPlans(r);
    hold(CARBIDE_FORMULA); price(3001);
    await age();
    letGo(34);
    await landTick(q, 6); await sleep(250); await flush();
    assert.match(text(one(r.root, 'review-summary')), /Cost after stock2,007 ISK/, 'the formula counts at the book it had');
    assert.doesNotMatch(text(one(r.root, 'step-body')), /not priced/);
    assert.match(text(one(r.root, 'step-body')), /being read again; .* the order book from \d+ min ago is used\./, 'with its age');
    assert.equal(reviewMark(r), true, 'a book is out');
    assert.equal(asked(), before + 1, 'asked again, once');
    const drawn = reviewPlans(r);
    letGo(CARBIDE_FORMULA);
    await landTick(q, 6);
    assert.match(text(one(r.root, 'review-summary')), /Cost after stock4,007 ISK/, 'the new price');
    assert.equal(reviewMark(r), false);
    assert.equal(reviewPlans(r) - drawn, 1, 'drawn once more');
    assert.ok(drawn > plans);
  } finally { cost34.on = false; r.view.dispose(); }
});

for (const how of ['lands', 'fails'] as const) test(`Build (aged book): a formula whose book expires while another is read stays in You pay, is asked again, and the plan is made once more when it ${how}`, async () => {
  const { q, r, hold, letGo, price, age, asked } = await agedRig();
  cost34.on = true;
  try {
    // The formula's book was read before the wizard opened, and has 12 s left when Build or buy starts to read the others.
    price(1001);
    void q.cache.request([CARBIDE_FORMULA]); await settle();
    for (let i = 0; i < 8; i++) { await q.clock.advance(1_000); await settle(); }
    await q.clock.advance(freshUntil(q.cache.cell(CARBIDE_FORMULA)!.depth!) - q.clock.now() - 12_000);
    hold(34);
    await toBuild(r);
    for (const id of new Set(q.asks.flat())) if (id !== CARBIDE_FORMULA) q.book.set(id, [[order({ order_id: id, type_id: id, price: 1000 + id % 7, volume_remain: 1_000_000_000 })]]);
    await landTick(q, 6);
    assert.equal(q.cache.cell(34)!.pending, true, 'type 34 is still out');
    assert.equal(q.cache.cell(CARBIDE_FORMULA)!.state, 'depth', 'the formula is still fresh');
    const before = asked();
    hold(CARBIDE_FORMULA); price(3001);
    await age();
    letGo(34);
    await landTick(q, 6); await sleep(80); await flush();
    assert.match(text(one(r.root, 'you-pay')), /2,007/, 'the formula counts at the book it had');
    assert.equal(asked(), before + 1, 'asked again, once');
    const plans = reviewPlans(r);
    if (how === 'fails') q.book.status.set(CARBIDE_FORMULA, 500);
    letGo(CARBIDE_FORMULA);
    await landTick(q, 20); await sleep(80); await flush();
    assert.match(text(one(r.root, 'you-pay')), how === 'lands' ? /4,007/ : /2,007/);
    assert.equal(reviewPlans(r) - plans, 1, 'made once more, no loop');
  } finally { cost34.on = false; r.view.dispose(); }
});

test('Create (aged book): a formula whose book expires during the wait of Create is stored at the book it had', async () => {
  const reqs: CreateRequest[] = [];
  const { q, r, hold, letGo, age } = await agedRig(async (x) => { reqs.push(x); return 'x'; });
  cost34.on = true;
  try {
    await toBuild(r); await q.land(); await flush();
    await next(r.root); await landTick(q, 3); await sleep(250); await flush();
    const was = q.cache.cell(CARBIDE_FORMULA)!.depth!.fetchedAt;
    await q.clock.advance(freshUntil(q.cache.cell(34)!.depth!) - q.clock.now()); await settle();
    assert.equal(q.cache.cell(CARBIDE_FORMULA)!.state, 'depth', 'the formula is still fresh at the click');
    hold(34); hold(CARBIDE_FORMULA);
    await click(one(r.root, 'create')); await flush();
    await age();
    assert.equal(reqs.length, 0, 'Create waits for type 34');
    letGo(34);
    await landTick(q, 6); await sleep(80); await flush();
    assert.equal(reqs.length, 1, 'and not for the formula');
    const cell = reqs[0]!.live.prices?.find((x) => x.typeId === CARBIDE_FORMULA);
    assert.equal(cell?.state, 'depth');
    assert.equal(cell?.depth?.fetchedAt, was);
  } finally { cost34.on = false; r.view.dispose(); }
});

test('Build (I3 expiry): depth that expires while Build or buy is open asks for nothing and plans nothing', async () => {
  const q = realPrices();
  const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 10000 }], storeFull: false, extra: { prices: q.prices, repriceMs: 20, clock: q.clock, timer: q.clock } });
  cost34.on = true;
  try {
    await toBuild(r);
    await q.land();
    await flush();
    const depth = q.cache.cell(34)!;
    const asks = q.asks.length, plans = planCalls(r).length;
    await q.clock.advance(freshUntil(depth.depth!) - q.clock.now() + 1_000);
    await settle();
    await windows(q, 3);
    await flush();
    assert.notEqual(q.cache.cell(34)!.state, 'depth', 'the depth has expired');
    assert.equal(q.asks.length, asks, 'no request on expiry');
    assert.equal(planCalls(r).length, plans, 'no re-plan on expiry');
  } finally { cost34.on = false; r.view.dispose(); }
});








// Who is step 5 and Build or buy step 6, so Build or buy and every date are planned on the chosen pilots.
test('IND-M1: the stepper reads What, Where, Blueprints, Stock, Who, Build or buy, Review', async () => {
  const r = rig();
  await r.view.ready;
  assert.deepEqual(byT(r.root, 'step').map((x) => [x.getAttribute('data-id'), text(x).replace(/^[0-9✓]+/, '')]),
    [['1', 'What'], ['2', 'Where'], ['3', 'Blueprints'], ['4', 'Stock'], ['5', 'Who'], ['6', 'Build or buy'], ['7', 'Review']]);
});

test('IND-M1: Next from Stock lands on Who, Next from Who on Build or buy, and Back from Build or buy returns to Who', async () => {
  const r = rig({ characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: MAIN_SKILLS } });
  await toStock(r);
  assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '4');
  await next(r.root);
  assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '5');
  assert.equal(text(tags(one(r.root, 'step-body'), 'h3')[0]!), 'Who builds?');
  assert.equal(byT(r.root, 'step').find((x) => x.getAttribute('aria-current') === 'step')!.getAttribute('data-id'), '5');
  await next(r.root);
  assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '6');
  assert.equal(text(tags(one(r.root, 'step-body'), 'h3')[0]!), 'Build or buy');
  await click(one(r.root, 'back'));
  assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '5');
});

test('IND-M1: a draft saved under an older numbering reopens on the same screen', async () => {
  // [ord, saved step, the screen it showed, the step it reopens at now]
  const cases: Array<[number | undefined, number, string, number]> = [
    [undefined, 5, 'Stock', 4], [undefined, 4, 'Stock', 4], [undefined, 6, 'Who', 5], [undefined, 7, 'Review', 7],
    [2, 4, 'Stock', 4], [2, 5, 'Build or buy', 6], [2, 6, 'Who', 5], [2, 7, 'Review', 7],
    [3, 4, 'Stock', 4], [3, 5, 'Who', 5], [3, 6, 'Build or buy', 6], [3, 7, 'Review', 7],
  ];
  for (const [ord, saved, screen, now] of cases) {
    const storage = new FakeStorage();
    const a = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
    await toStock(a);
    await flush();
    const d = storage.peek(DRAFT_KEY) as Record<string, unknown>;
    assert.equal(d.ord, 3, 'a new draft carries the step-order marker of this order');
    if (ord === undefined) delete d.ord; else d.ord = ord;
    d.step = saved;
    storage.poke(DRAFT_KEY, d);
    const b = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
    await b.view.ready;
    const label = `ord ${ord ?? 'none'} step ${saved}`;
    assert.match(text(one(b.root, 'draft-restored')), new RegExp(`at step ${now}, ${screen}\\.`), label);
    await click(one(b.root, 'draft-continue'));
    assert.equal(one(b.root, 'step-body').getAttribute('data-id'), String(now), label);
  }
});

test('IND-M1: the Who card is the board\'s "1 · Who builds": one tick box per pilot with its slots, and the total of the ticked pilots', async () => {
  // Main reads Mass Production 5 and Mass Reactions 3 with 2 running jobs (4 of 6 manufacturing, 4 of 4 reactions free, 1 of 1 science); Alt has no skills read.
  const r = rig({ characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: null },
    assets: (a) => { a.jobs = [bareJob(1, { ownerKey: '90000001' }), bareJob(2, { ownerKey: '90000001' })]; } });
  await toWho(r);
  assert.equal(text(tags(one(r.root, 'step-body'), 'h3')[0]!), 'Who builds?');
  const card = one(r.root, 'step-body').all().find((x) => x.hasClass('in-card'))!;
  assert.equal(text(tags(card, 'h3')[0]!), '1 · Who builds');
  assert.ok(cls(card, 'in-lab').length === 1 && text(cls(card, 'in-lab')[0]!) === '1 · Who');
  assert.equal(cls(one(r.root, 'step-body'), 'in-m1').length, 1, 'the card sits in the in-m1 wrapper');
  const boxes = byT(r.root, 'pilot-pick');
  assert.deepEqual(boxes.map((b) => [b.getAttribute('data-v'), b.getAttribute('type') ?? b.type, b.checked]), [['c0', 'checkbox', true], ['c1', 'checkbox', true]]);
  const lines = boxes.map((b) => cls(b.parent!, 'in-tl').map(text));
  assert.deepEqual(lines[0], ['Manufacturing 4/6 · Reactions 4/4 · Science 1/1', '4 reaction slots · 4 manufacturing · 1 science']);
  assert.deepEqual(lines[1], ['Skills not read', '1 reaction slots · 1 manufacturing · 1 science']);
  assert.deepEqual(boxes.map((b) => text(tags(b.parent!, 'b')[0]!)), ['Main', 'Alt']);
  assert.equal(text(one(r.root, 'pilot-total')), 'Together: 5 reaction slots, 5 manufacturing slots.');
  assert.deepEqual(cls(one(r.root, 'pilot-total'), 'in-n').map(text), ['5', '5']);
  assert.equal(byT(r.root, 'char-row').length, 0, 'the old character table is gone');
  assert.equal(byT(r.root, 'pool-toggle').length, 0);
  assert.match(text(one(r.root, 'skills-state')), /^Skills cannot be read for Alt/);
  assert.deepEqual(last(r).picks.characterIds, [90000001, 90000002]);
});

const GRID_PILOTS = ['D', 'B', 'C', 'A', 'E'].map((n, i) => ({ id: 90001000 + i, name: `Pilot ${n}` }));
const gridSkills = (): Record<number, EsiSkills | null> => ({ 90001000: null, 90001001: MAIN_SKILLS, 90001002: null, 90001003: MAIN_SKILLS, 90001004: null });
test('Who (IND-DOCKED): pilot cards sit in the in-pilots grid, most slots first and ties by name, with the one quiet order line', async () => {
  const r = rig({ characters: GRID_PILOTS, skills: gridSkills() });
  await toWho(r);
  const grid = one(r.root, 'pilots');
  assert.ok(grid.hasClass('in-pilots'));
  assert.equal(byT(grid, 'pilot-pick').length, 5, 'every card is inside the grid');
  assert.deepEqual(byT(r.root, 'pilot-pick').map((b) => text(tags(b.parent!, 'b')[0]!)), ['Pilot A', 'Pilot B', 'Pilot C', 'Pilot D', 'Pilot E']);
  const order = one(r.root, 'pilot-order');
  assert.ok(order.hasClass('in-pilot-order') && order.hasClass('in-tl'));
  assert.equal(text(order), 'Pilots with the most slots come first.');
  assert.ok(one(r.root, 'pilot-count').parent!.hasClass('in-pilot-head'));
});

test('Who (IND-DOCKED): Select all and Select none change only the ticks, the count follows, and a click on a box does the same', async () => {
  const r = rig({ characters: GRID_PILOTS, skills: gridSkills() });
  await toWho(r);
  assert.equal(text(one(r.root, 'pilot-count')), '5 of 5 selected');
  assert.equal(text(one(r.root, 'pilot-select-all')), 'Select all');
  assert.equal(text(one(r.root, 'pilot-select-none')), 'Select none');
  one(r.root, 'pilot-select-none').fire('click', {}); await flush();
  assert.deepEqual(byT(r.root, 'pilot-pick').map((b) => b.checked), [false, false, false, false, false]);
  assert.equal(text(one(r.root, 'pilot-count')), '0 of 5 selected');
  assert.deepEqual(last(r).picks.characterIds, []);
  assert.equal(text(one(r.root, 'pilot-total')), 'Together: 0 reaction slots, 0 manufacturing slots.');
  await pick(r.root, 1, true);
  assert.equal(text(one(r.root, 'pilot-count')), '1 of 5 selected');
  one(r.root, 'pilot-select-all').fire('click', {}); await flush();
  assert.deepEqual(byT(r.root, 'pilot-pick').map((b) => b.checked), [true, true, true, true, true]);
  assert.equal(text(one(r.root, 'pilot-count')), '5 of 5 selected');
  assert.equal(last(r).picks.characterIds.length, 5);
  assert.equal(byT(r.root, 'pilot-pick').map((b) => b.getAttribute('data-v')).join(), 'c3,c1,c2,c0,c4', 'a box keeps the index of its pilot, whatever the order');
});

test('IND-M1: unticking a pilot takes it out of the pool and the total; its line says it is not used unless ticked; Who reads no Build or buy decision', async () => {
  const r = rig({ characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: MAIN_SKILLS } });
  await toWho(r);
  assert.equal(text(one(r.root, 'pilot-total')), 'Together: 8 reaction slots, 12 manufacturing slots.');
  const box = byT(r.root, 'pilot-pick')[0]!;
  box.checked = false; box.fire('change', {}); await flush();
  assert.deepEqual(last(r).picks.characterIds, [90000001]);
  const again = byT(r.root, 'pilot-pick');
  assert.deepEqual(again.map((b) => b.checked), [false, true]);
  assert.deepEqual(cls(again[0]!.parent!, 'in-tl').map(text), ['Manufacturing 6/6 · Reactions 4/4 · Science 1/1', 'not used unless ticked']);
  assert.equal(text(one(r.root, 'pilot-total')), 'Together: 4 reaction slots, 6 manufacturing slots.');
  again[1]!.checked = false; again[1]!.fire('change', {}); await flush();
  assert.equal(text(one(r.root, 'pilot-total')), 'Together: 0 reaction slots, 0 manufacturing slots.');
  assert.deepEqual(last(r).picks.characterIds, []);
});

test('W3: Stock comes before Build or buy; a draft saved at either reopens at its own step', async () => {
  for (const [go, want, name] of [[toStock, '4', 'Stock'], [toBuild, '6', 'Build or buy']] as const) {
    const storage = new FakeStorage();
    const a = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
    await go(a);
    await flush();
    const b = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
    await b.view.ready;
    assert.match(text(one(b.root, 'draft-restored')), new RegExp(`at step ${want}, ${name}\\.`));
    await click(one(b.root, 'draft-continue'));
    assert.equal(one(b.root, 'step-body').getAttribute('data-id'), want);
  }
});

test('Draft: a draft of the old step order (no ord) saved at step 5 reopens at Stock, one saved at step 4 stays there', async () => {
  for (const saved of [4, 5]) {
    const storage = new FakeStorage();
    const a = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
    await toStock(a);
    await flush();
    const d = storage.peek(DRAFT_KEY) as Record<string, unknown>;
    assert.equal(d.ord, 3, 'a new draft carries the step-order marker');
    delete d.ord; d.step = saved;
    storage.poke(DRAFT_KEY, d);
    const b = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
    await b.view.ready;
    assert.match(text(one(b.root, 'draft-restored')), /at step 4, Stock\./);
    await click(one(b.root, 'draft-continue'));
    assert.equal(one(b.root, 'step-body').getAttribute('data-id'), '4');
  }
});

test('Draft: the banner goes at the first step change and Discard clears only the draft it showed', async () => {
  const storage = new FakeStorage();
  const a = rig({ profiles: [AZB, SOT], store: await Store.open(storage), clock: { t: 1_000_000 } });
  await toWhere(a);
  await flush();
  // The banner stays while the user works on step 1: a pick saves a newer draft, and Discard must not clear it.
  const c = { t: 1_000_000 + 60_000 };
  const b = rig({ profiles: [AZB, SOT], store: await Store.open(storage), clock: c });
  await b.view.ready;
  assert.equal(byT(b.root, 'draft-restored').length, 1);
  await pickAvatar(b);
  await flush();
  await click(one(b.root, 'draft-discard'));
  assert.equal(b.clears.length, 0, 'the stored draft is the current work now');
  assert.ok(storage.peek(DRAFT_KEY) !== undefined);
  // A step change drops the banner.
  const e = rig({ profiles: [AZB, SOT], store: await Store.open(storage), clock: { t: 1_000_000 + 120_000 } });
  await e.view.ready;
  assert.equal(byT(e.root, 'draft-restored').length, 1);
  await pickAvatar(e);
  await next(e.root);
  assert.equal(byT(e.root, 'draft-restored').length, 0);
});

const itemsOf = (r: ReturnType<typeof rig>): El[] => byT(r.root, 'decision-item');
const gToggle = (r: ReturnType<typeof rig>, id: string): El => byT(r.root, 'decision-toggle').find((x) => x.getAttribute('data-id') === id)!;

test('W4: a group opens to its items; one item flipped to Buy sends exactly that key and the group reads mixed; the group toggle sets all', async () => {
  extraComp.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    assert.equal(itemsOf(r).length, 0, 'closed by default');
    const xp = (): El => byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!;
    assert.equal(xp().getAttribute('aria-expanded'), 'false');
    await click(xp());
    assert.equal(xp().getAttribute('aria-expanded'), 'true');
    assert.deepEqual(itemsOf(r).map((x) => x.getAttribute('data-key')), ['b', 'b2']);
    const itemToggle = (key: string): El => byT(itemsOf(r).find((x) => x.getAttribute('data-key') === key)!, 'decision-toggle')[0]!;
    await click(tags(itemToggle('b2'), 'button')[1]!);
    assert.equal(JSON.stringify(last(r).input.decisions), JSON.stringify({ b2: { choice: 'buy', decidedBy: 'user' } }));
    assert.equal(gToggle(r, 'g1').getAttribute('data-state'), 'mixed');
    assert.deepEqual(tags(itemToggle('b2'), 'button').map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
    assert.deepEqual(tags(itemToggle('b'), 'button').map((b) => b.getAttribute('aria-pressed')), ['true', 'false']);
    // Set all: the group Buy flips every key and the mixed mark goes.
    await click(tags(gToggle(r, 'g1'), 'button')[1]!);
    assert.equal(JSON.stringify(Object.keys(last(r).input.decisions as object)), JSON.stringify(['b', 'b2']));
    assert.equal(gToggle(r, 'g1').getAttribute('data-state'), null);
    assert.deepEqual(tags(itemToggle('b'), 'button').map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
    // Build takes back what that Buy had set; b2 was bought on its own before it and stays, until the next Build.
    await click(tags(gToggle(r, 'g1'), 'button')[0]!);
    assert.equal(JSON.stringify(last(r).input.decisions), JSON.stringify({ b2: { choice: 'buy', decidedBy: 'user' } }));
    assert.equal(gToggle(r, 'g1').getAttribute('data-state'), 'mixed');
    await click(tags(gToggle(r, 'g1'), 'button')[0]!);
    assert.equal(last(r).input.decisions, undefined, 'the next Build takes every key back');
    await click(xp());
    assert.equal(itemsOf(r).length, 0, 'closed again');
  } finally { extraComp.on = false; }
});

// ---- a group with items on both sides: no switch of the whole group says what a click on it saves -----------------------------------------------
const PART = 'Part bought, part built';
/** The page with the group g1 open (Engine `b` and two more items) and every finish date in. `hint`: the hint cell of its row, with the finish effect. */
const mixedRig = async () => {
  const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300), est(ENGINE, 70000)] });
  const settle = async (): Promise<void> => { await sleep(80); await flush(); };
  await toBuild(r);
  await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
  await settle();
  const cell = (): El => { let x = gToggle(r, 'g1'); while (x.getAttribute('data-t') !== 'decision-row') x = x.parentNode as El; return one(x, 'build-hint'); };
  const btn = (key: string, buy: boolean): El => tags(byT(itemsOf(r).find((x) => x.getAttribute('data-key') === key)!, 'decision-toggle')[0]!, 'button')[buy ? 1 : 0]!;
  return { r, settle, cell, hint: () => text(cell()), btn, press: async (key: string, buy: boolean) => { await click(btn(key, buy)); await settle(); } };
};
const asksOf = (r: ReturnType<typeof rig>): string[] => planCalls(r).map((p) => Object.keys((p.decisions ?? {}) as object).sort().join());

test('a group with an item bought and others built says so: no saving, no finish effect, no plan for either side; the item hints stay', async () => {
  extraMany.n = 2;
  try {
    const x = await mixedRig();
    const had = x.hint();
    assert.match(had, /saves .*Finish [+\u2212]/);
    const n = asksOf(x.r).length;
    x.btn('x0', true).fire('click', {});
    assert.equal(x.hint(), PART, 'at the press: the flip from before it is gone');
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) { await new Promise((res) => setTimeout(res, 2)); seen.add(x.hint()); }
    await x.settle();
    seen.add(x.hint());
    assert.deepEqual([...seen], [PART], 'in every draw since');
    assert.equal(x.cell().getAttribute('data-k'), 'none');
    assert.equal(gToggle(x.r, 'g1').getAttribute('data-state'), 'mixed');
    assert.equal(asksOf(x.r).slice(n).includes('b,x0,x1'), false, 'no plan of the whole group bought');
    for (const i of itemsOf(x.r)) assert.match(text(one(i, 'build-hint')), /saves/, i.getAttribute('data-key')!);
    x.r.view.dispose();
  } finally { extraMany.n = 0; }
});

test('a group on both sides gets its hint back when its items are on one side again: by an item press, by Undo and by Reset', async () => {
  extraMany.n = 2;
  try {
    const x = await mixedRig();
    const built = x.hint();
    for (const [name, back] of [
      ['the item back to Build', () => x.press('x0', false)],
      ['Undo', async () => { await click(one(x.r.root, 'change-undo')); await x.settle(); }],
      ['Reset', async () => { await click(one(x.r.root, 'change-reset')); await x.settle(); }],
    ] as const) {
      await x.press('x0', true);
      assert.equal(x.hint(), PART, name);
      await back();
      assert.equal(x.hint(), built, name);
    }
    // The last item of the group joins the others: all bought is one side too.
    for (const k of ['b', 'x0']) { await x.press(k, true); assert.equal(x.hint(), PART, k); }
    await x.press('x1', true);
    assert.equal(gToggle(x.r, 'g1').getAttribute('data-state'), null);
    assert.equal(x.hint().replace(/Finish.*/, ''), built.replace(/Finish.*/, ''), 'the same two sides, the same saving');
    assert.match(x.hint(), /Finish [+\u2212]/);
    x.r.view.dispose();
  } finally { extraMany.n = 0; }
});

test('a group with a split item is on both sides, also when it is the only item; without the split the hint is back', async () => {
  nodeCover.b = { demand: 10000, stock: 2000 };
  try {
    for (const more of [0, 2]) {
      extraMany.n = more;
      const x = await mixedRig();
      const had = x.hint();
      assert.match(had, /saves/);
      const qty = async (v: string): Promise<void> => { const i = byT(x.r.root, 'split-qty')[0]!; i.value = v; i.fire('input', {}); await flush(); await x.settle(); };
      await qty('2500');
      assert.equal(x.hint(), PART, `${more} more items`);
      await qty('');
      assert.equal(x.hint(), had);
      x.r.view.dispose();
    }
  } finally { extraMany.n = 0; delete nodeCover.b; }
});

test('a row covered by stock or without a price does not put its group on both sides', async () => {
  extraMany.n = 1; extraComp.on = true;
  nodeCover.b2 = { demand: 5, stock: 5 };
  try {
    const x = await mixedRig();
    await x.press('b', true);
    assert.equal(x.hint(), PART, 'x0 is still built');
    await x.press('x0', true);
    assert.equal(gToggle(x.r, 'g1').getAttribute('data-state'), null);
    assert.match(x.hint(), /saves/, 'b2 comes from stock: it is on no side');
    x.r.view.dispose();
    nodeCover.b2 = { demand: 5, stock: 0, buyCost: null } as never;
    const y = await mixedRig();
    await y.press('b', true);
    await y.press('x0', true);
    assert.equal(gToggle(y.r, 'g1').getAttribute('data-state'), null);
    assert.doesNotMatch(y.hint(), /Part bought/, 'b2 has no price: it is on no side');
    y.r.view.dispose();
  } finally { extraMany.n = 0; extraComp.on = false; delete nodeCover.b2; }
});

test('W4: a fully covered item shows the From stock chip and no toggle; a part covered one says how much is built', async () => {
  extraComp.on = true;
  nodeCover.b = { demand: 10000, stock: 3000 };
  nodeCover.b2 = { demand: 5, stock: 5 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    const by = (key: string): El => itemsOf(r).find((x) => x.getAttribute('data-key') === key)!;
    assert.equal(byT(by('b2'), 'from-stock-chip').length, 1);
    assert.equal(text(one(by('b2'), 'from-stock-chip')), 'From stock');
    assert.equal(byT(by('b2'), 'decision-toggle').length, 0);
    assert.equal(byT(by('b'), 'from-stock-chip').length, 0);
    assert.equal(byT(by('b'), 'decision-toggle').length, 1);
    assert.equal(text(one(by('b'), 'stock-cover')), '3,000 of 10,000');
    assert.equal(text(one(r.root, 'partial-line')), '3,000 from stock · build 7,000');
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.b2; }
});

test('W3: the stock-cover cell reads "N of M" for a part covered group, "From stock" for a full one with no toggle, a dash for none', async () => {
  nodeCover.c = { demand: 10000, stock: 2000 };
  nodeCover.b = { demand: 5, stock: 5 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    const rows = byT(r.root, 'decision-row');
    const covers = rows.map((x) => { const c = one(x, 'stock-cover'); return `${text(c)}|${c.getAttribute('data-s')}|${byT(x, 'decision-toggle').length}`; });
    assert.equal(covers.some((c) => c === '2,000 of 10,000|part|1'), true, covers.join(' / '));
    assert.equal(covers.some((c) => c === 'From stock|full|0'), true, covers.join(' / '));
    assert.equal(covers.some((c) => c.startsWith('—|none|')), true, covers.join(' / '));
  } finally { delete nodeCover.c; delete nodeCover.b; }
});

test('Lane: Build or buy draws one time lane for the whole plan, no per-item Time view; a row click selects its bar and a bought row says so', async () => {
  extraComp.on = true;
  nodeCover.b2 = { demand: 5, stock: 5 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    const rowOf = (key: string): El => itemsOf(r).find((x) => x.getAttribute('data-key') === key)!;
    for (const h of ['gantt-open', 'gantt', 'gantt-variant', 'gantt-finish', 'gantt-delta', 'gantt-stage']) assert.equal(byT(r.root, h).length, 0, `${h} is gone`);
    assert.equal(byT(r.root, 'time-lane').length, 1, 'one lane for the whole plan');
    assert.ok(byT(r.root, 'lane-bar').length > 0);
    await click(rowOf('b'));
    assert.equal(rowOf('b').getAttribute('aria-selected'), 'true');
    assert.equal(byT(r.root, 'time-lane').length, 1, 'selecting redraws, never adds a second lane');
    const chainRow = (): El => byT(r.root, 'time-lane')[0]!.querySelectorAll('[class="in-lrow"]').find((x) => text(x).startsWith('Sets the date'))!;
    assert.ok(chainRow() !== undefined, 'the row follows the engine critical path');
    assert.ok(byT(chainRow(), 'lane-bar').every((b) => b.getAttribute('data-crit') === '1'));
  } finally { extraComp.on = false; delete nodeCover.b2; }
});

test('IND-FIX1 item 4: after two changes the time lane and Done in show the same "was" (the baseline plan, not the previous draw)', async () => {
  extraComp.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    const buy = async (key: string): Promise<void> => { await click(tags(byT(itemsOf(r).find((x) => x.getAttribute('data-key') === key)!, 'decision-toggle')[0]!, 'button')[1]!); };
    const wasOf = (hook: string): string => byT(r.root, hook)[0]!.querySelectorAll('[class="in-was"]').map(text).join(' | ');
    await buy('b');
    const first = wasOf('done-in');
    assert.match(first, /^was /);
    assert.equal(wasOf('time-lane'), first);
    await buy('b2'); // no job of its own: the end stays where the first change left it
    assert.equal(wasOf('done-in'), first);
    assert.equal(wasOf('time-lane'), first);
  } finally { extraComp.on = false; }
});

// ---- The You pay baseline ignores redraws of the same plan and plans the decisions moved past, and only reverts the change undone ----
const wasIn = (root: El, hook: string): string => byT(root, hook)[0]!.querySelectorAll('[class="in-was"]').map(text).join(' | ');
/**
 * Every "was" `hook` shows while `run` runs, in order, each with what `at` says at that moment: read after each node the page puts in its tree,
 * so a "was" drawn and replaced within one turn of the event loop is seen too.
 */
const wasSeen = async (root: El, hook: string, at: () => string, run: () => Promise<void>): Promise<Array<{ was: string; at: string }>> => {
  const seen: Array<{ was: string; at: string }> = [];
  const proto = Object.getPrototypeOf(root) as { append: (...k: El[]) => void; insertBefore: (c: El, ref: El | null) => El };
  const { append, insertBefore } = proto;
  const look = (): void => {
    const w = byT(root, hook).length === 0 ? '' : wasIn(root, hook), a = at();
    if (seen.at(-1)?.was !== w || seen.at(-1)?.at !== a) seen.push({ was: w, at: a });
  };
  proto.append = function (this: El, ...k: El[]): void { append.apply(this, k); look(); };
  proto.insertBefore = function (this: El, c: El, ref: El | null): El { const x = insertBefore.call(this, c, ref); look(); return x; };
  try { await run(); } finally { proto.append = append; proto.insertBefore = insertBefore; }
  return seen;
};

test('IND-073 m1: an Undo of a Buy with a redraw of the old plan before its re-plan lands puts "was" back, never moves it by the undone change', async () => {
  extraComp.on = true; evenB2.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    const buy = async (key: string): Promise<void> => { await click(tags(byT(itemsOf(r).find((x) => x.getAttribute('data-key') === key)!, 'decision-toggle')[0]!, 'button')[1]!); };
    await buy('b2'); // the total stays 200000
    await buy('b'); // 210000, was 200000
    assert.match(wasIn(r.root, 'you-pay'), /^was /);
    one(r.root, 'change-undo').fire('click');
    itemsOf(r)[0]!.fire('click'); // a row selected while the Undo is planned: the old plan is drawn again
    await flush(); await flush();
    assert.equal(wasIn(r.root, 'you-pay'), '', 'the plan is back at the baseline total: no "was" (the redraw must not take the Undo for itself)');
    assert.match(text(one(r.root, 'change-line')), /: Buy/, 'the first change is still named');
    assert.doesNotMatch(text(one(r.root, 'change-line')), /You pay/);
  } finally { extraComp.on = false; evenB2.on = false; }
});

test('IND-073 m1: a Buy with a redraw of the old plan before its re-plan lands is counted once, against the plan before it', async () => {
  extraComp.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    tags(byT(itemsOf(r).find((x) => x.getAttribute('data-key') === 'b')!, 'decision-toggle')[0]!, 'button')[1]!.fire('click');
    itemsOf(r)[0]!.fire('click'); // the old plan is drawn again while the decisions already hold the Buy
    await flush(); await flush();
    assert.match(wasIn(r.root, 'you-pay'), /^was /, 'the Buy moved the total from 200000 to 210000: "was" shows the plan before it');
    assert.match(text(one(r.root, 'change-line')), /: Buy · You pay .*1 change/, 'one change, the Buy, against the plan before it');
  } finally { extraComp.on = false; }
});

test('R4: a stock-covered item takes no part in the group state: flipping the one decidable item reads Buy, and a group Buy then Build leaves no hidden decision', async () => {
  extraComp.on = true;
  nodeCover.b = { demand: 100, stock: 0 };
  nodeCover.b2 = { demand: 5, stock: 5 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    const itemToggle = (key: string): El => byT(itemsOf(r).find((x) => x.getAttribute('data-key') === key)!, 'decision-toggle')[0]!;
    await click(tags(itemToggle('b'), 'button')[1]!);
    assert.equal(gToggle(r, 'g1').getAttribute('data-state'), null, 'not mixed: the covered item is outside the group state');
    assert.deepEqual(tags(gToggle(r, 'g1'), 'button').map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
    await click(tags(itemToggle('b'), 'button')[0]!);
    await click(tags(gToggle(r, 'g1'), 'button')[1]!);
    assert.equal(JSON.stringify(Object.keys(last(r).input.decisions as object)), JSON.stringify(['b']), 'set all skips the covered item');
    await click(tags(itemToggle('b'), 'button')[0]!);
    assert.equal(last(r).input.decisions, undefined, 'no hidden decision for the covered item reaches the engine');
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.b2; }
});

test('R4: the Time view plans and the day plans follow the price epoch: a depth that lands re-plans them at the depth prices', async () => {
  const q = realPrices();
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
  try {
    await toBuild(r);
    await flush();
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    const unit = (p: Record<string, unknown>): string => String(((p as { snapshots?: { prices?: Record<number, { unit?: unknown }> } }).snapshots?.prices ?? {})[CARBIDE]?.unit);
    const withB = (): Array<Record<string, unknown>> => planCalls(r).filter((p) => Object.keys((p.decisions ?? {}) as object).includes('b'));
    const before = unit(planCalls(r).filter((p) => p.decisions === undefined).pop()!);
    assert.deepEqual([...new Set(withB().map(unit))], [before], 'the day plans do not wait for the prices: they are made at the estimates');
    await q.land();
    await sleep(150); await flush();
    const base = unit(planCalls(r).filter((p) => p.decisions === undefined).pop()!);
    assert.notEqual(base, before, 'the base plan moved to the depth price');
    assert.equal(unit(withB().pop()!), base, 'the plan with b bought was re-planned at the same basis (the key carries the epoch)');
  } finally { r.view.dispose(); }
});

test('R4: a burst of toggles in an open group makes no plan call until the debounce, then exactly the plans the end state needs', async () => {
  extraComp.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT], debounceMs: 80 });
    await toBuild(r);
    await sleep(120); await flush();
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    await sleep(300); await flush();
    const itemToggle = (key: string): El => byT(itemsOf(r).find((x) => x.getAttribute('data-key') === key)!, 'decision-toggle')[0]!;
    const n0 = planCalls(r).length;
    for (let i = 0; i < 5; i++) { await click(tags(itemToggle('b'), 'button')[i % 2 === 0 ? 1 : 0]!); await click(tags(itemToggle('b2'), 'button')[i % 2 === 0 ? 1 : 0]!); }
    assert.equal(planCalls(r).length, n0, 'the burst itself plans nothing');
    assert.equal(byT(r.root, 'decision-item').length, 2, 'and the rows stay drawn');
    await sleep(500); await flush();
    const n1 = planCalls(r).length - n0;
    // The burst ends on Buy for b and b2. Every plan of that state is already cached (the group's Buy of both, each item's own pair) but the
    // reactions group's Buy with both items bought: exactly one new call, whatever the toggles did on the way.
    assert.equal(n1, 1, `exactly the one new plan after the burst (${n1})`);
    assert.equal(Object.keys(lastPlan(r).decisions as object).sort().join(','), 'b,b2,c', 'and it is the reactions group bought on top of the two items');
    await sleep(300); await flush();
    assert.equal(planCalls(r).length - n0, n1, 'and then none');
    r.view.dispose();
  } finally { extraComp.on = false; }
});

test('R4: a part covered item says "buy N" once it is set to Buy', async () => {
  extraComp.on = true;
  nodeCover.b = { demand: 10000, stock: 3000 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    assert.equal(text(one(r.root, 'partial-line')), '3,000 from stock · build 7,000');
    await click(tags(byT(itemsOf(r)[0]!, 'decision-toggle')[0]!, 'button')[1]!);
    assert.equal(text(one(r.root, 'partial-line')), '3,000 from stock · buy 7,000');
  } finally { extraComp.on = false; delete nodeCover.b; }
});

test('Days added: expanding a group computes each item once, fills the finish effect when it lands; collapsing and re-expanding asks nothing again', async () => {
  extraComp.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await sleep(60); await flush();
    const n0 = planCalls(r).length;
    const xp = (): El => byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!;
    await click(xp());
    await sleep(60); await flush();
    const cells = (): string[] => itemsOf(r).map((x) => text(one(x, 'finish-effect')));
    assert.deepEqual(cells().map((x) => /^Finish \+\d+(\.\d+)? d if built$/.test(x)), [true, false], cells().join('|'));
    assert.equal(cells()[1], '', 'an item with no effect shows nothing, never +0');
    const n1 = planCalls(r).length;
    assert.equal(n1 > n0, true, 'the items were planned');
    await click(xp()); await click(xp());
    await sleep(60); await flush();
    assert.equal(planCalls(r).length, n1, 're-expanding is served from the cache');
    assert.equal(cells()[0] !== '', true);
    r.view.dispose();
  } finally { extraComp.on = false; }
});

test('Days added: collapsing the group while the plans are out stops the queue', async () => {
  extraComp.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await sleep(60); await flush();
    const xp = (): El => byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!;
    let release: () => void = () => undefined;
    planGate.p = new Promise<void>((res) => { release = res; });
    await click(xp());
    assert.equal(itemsOf(r).map((x) => text(one(x, 'finish-effect'))).join('|'), 'Finish: working…|Finish: working…', 'pending: the finish effect says so');
    const n0 = planCalls(r).length;
    await click(xp());
    release();
    await sleep(80); await flush();
    // The call in flight finishes; the second item is never asked.
    assert.equal(planCalls(r).length - n0, 0, 'after collapse no further item is planned');
    const settled = planCalls(r).length;
    await sleep(120); await flush();
    assert.equal(planCalls(r).length, settled, 'nothing further');
    r.view.dispose();
  } finally { extraComp.on = false; }
});

test('Days added: an open screen with the values landed makes no plan call across settled windows (real price cache)', async () => {
  const q = realPrices();
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
  try {
    await toBuild(r);
    await flush();
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    await q.land();
    await sleep(200); await flush();
    assert.equal(itemsOf(r).every((x) => /^Finish \+/.test(text(one(x, 'finish-effect')))), true);
    const n = planCalls(r).length, esi = q.broker.calls.length, asks = q.asks.length;
    await windows(q, 6);
    q.poke(); await sleep(80); await flush();
    assert.equal(planCalls(r).length, n, 'no plan call');
    assert.equal(q.broker.calls.length, esi, 'no ESI call');
    assert.equal(q.asks.length, asks, 'no new price read');
  } finally { r.view.dispose(); }
});

/** A fake IntersectionObserver the tests drive: it records what is observed and disconnected and fires on demand. */
type IoEntry = { target: unknown; isIntersecting: boolean };
function fakeIo() {
  const seen: Array<{ cb: (e: IoEntry[]) => void; observed: unknown[]; disconnects: number }> = [];
  (globalThis as Record<string, unknown>)['IntersectionObserver'] = class {
    private r: (typeof seen)[number];
    constructor(cb: (e: IoEntry[]) => void) { this.r = { cb, observed: [], disconnects: 0 }; seen.push(this.r); }
    observe(t: unknown): void { this.r.observed.push(t); }
    unobserve(): void { /* unused */ }
    disconnect(): void { this.r.disconnects++; }
  };
  return { seen, restore: (): void => { delete (globalThis as Record<string, unknown>)['IntersectionObserver']; } };
}
/** The item keys planned one at a time (the plan that buys exactly one x item), in call order. */
const itemPlanned = (r: ReturnType<typeof rig>): string[] => planCalls(r).flatMap((p) => { const k = Object.keys((p.decisions ?? {}) as object).filter((x) => x.startsWith('x')); return k.length === 1 ? k : []; });

test('Days added: with an IntersectionObserver only the first 12 items plan; the rest wait until they scroll into view (60 items, no scroll)', async () => {
  extraMany.n = 60;
  const io = fakeIo();
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await sleep(60); await flush();
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    await sleep(400); await flush();
    // Twelve items in all: b and x0 to x10; the first eleven are planned.
    assert.equal(new Set(itemPlanned(r)).size, 11, 'the first eleven (b and x0 to x9), once each');
    assert.equal(itemPlanned(r).length, 11, 'one Buy plan each (the Build plan is shared), no more without scrolling');
    const cells = itemsOf(r).map((x) => text(one(x, 'finish-effect')));
    assert.equal(cells.filter((x) => x !== '').length <= 11, true, `only the planned eleven can show an effect (${cells.length} rows)`);
    // The 20th item scrolls into view: only it is planned, and only once.
    const target = one(itemsOf(r)[19]!, 'finish-effect');
    io.seen[0]!.cb([{ target, isIntersecting: true }]);
    await sleep(100); await flush();
    assert.equal(new Set(itemPlanned(r)).size, 12);
    assert.equal(itemPlanned(r).length, 12);
    assert.equal(/^(Finish \+\d+(\.\d+)? d if built)?$/.test(text(target)), true, text(target));
    r.view.dispose();
  } finally { extraMany.n = 0; io.restore(); }
});

/** An IntersectionObserver with a viewport of item keys: like a browser it answers for each element it is given, and for each that comes or goes on a scroll. */
function viewportIo() {
  let on: ReadonlySet<string> = new Set();
  let cb: (e: IoEntry[]) => void = () => undefined;
  let els: El[] = [];
  const keyOf = (t: El): string | null => { for (let x: El | null = t; x !== null; x = x.parentNode as El | null) { const k = x.getAttribute('data-key'); if (k !== null) return k; } return null; };
  const inView = (t: El): boolean => { const k = keyOf(t); return k !== null && on.has(k); };
  (globalThis as Record<string, unknown>)['IntersectionObserver'] = class {
    constructor(f: (e: IoEntry[]) => void) { cb = f; }
    observe(t: El): void { els.push(t); queueMicrotask(() => { if (els.includes(t)) cb([{ target: t, isIntersecting: inView(t) }]); }); }
    unobserve(): void { /* unused */ }
    disconnect(): void { els = []; }
  };
  return {
    scroll: (keys: readonly string[]): void => {
      const was = els.map(inView);
      on = new Set(keys);
      const es = els.flatMap((t, i) => (inView(t) === was[i] ? [] : [{ target: t, isIntersecting: inView(t) }]));
      if (es.length > 0) cb(es);
    },
    restore: (): void => { delete (globalThis as Record<string, unknown>)['IntersectionObserver']; },
  };
}

test('Finish dates: the rows on the screen come first, the flipped one and its neighbours ahead, and a scroll puts the new ones first with no plan made twice', async () => {
  extraMany.n = 40;
  const io = viewportIo();
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await sleep(60); await flush();
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    // Down the whole list, six rows at a time, to the bottom: every row has been on the screen once.
    for (let i = 0; i < 40; i += 6) { io.scroll(Array.from({ length: 6 }, (_, j) => `x${Math.min(39, i + j)}`)); await sleep(20); }
    const bottom = ['x34', 'x35', 'x36', 'x37', 'x38', 'x39'];
    io.scroll(bottom);
    await sleep(300); await flush();
    const n0 = planCalls(r).length;
    // The rows a plan was asked for since the flip, in order: each buys x36 and that one row.
    const bought = (): string[][] => planCalls(r).slice(n0).map((p) => Object.keys((p.decisions ?? {}) as object).sort());
    const asked = (): string[] => bought().flatMap((d) => (d.length === 2 && d.includes('x36') && !d.includes('c') ? [d.find((k) => k !== 'x36')!] : []));
    planHook.fn = async () => { await sleep(10); };
    await click(tags(byT(itemsOf(r).find((x) => x.getAttribute('data-key') === 'x36')!, 'decision-toggle')[0]!, 'button')[1]!);
    while (asked().length < 7) await sleep(2);
    assert.deepEqual(asked().slice(0, 5), ['x35', 'x37', 'x34', 'x38', 'x39'], 'the rows on the screen, from the flipped one outwards');
    // Back up to the middle: those rows are next, whatever is still in line.
    const n1 = asked().length;
    io.scroll(['x20', 'x21', 'x22']);
    while (asked().length < n1 + 4) await sleep(2);
    assert.deepEqual(asked().slice(n1, n1 + 3), ['x20', 'x21', 'x22'], 'the rows scrolled to');
    await sleep(1200); await flush();
    const all = bought().map((d) => d.join());
    assert.equal(new Set(all).size, all.length, 'no plan was made twice');
    assert.equal(new Set(asked()).size, 40, 'b and the other 39: rows seen before get their hint in the end');
    r.view.dispose();
  } finally { planHook.fn = null; extraMany.n = 0; io.restore(); }
});

test('Days added: a redraw drops the observation of the cells it replaced', async () => {
  extraMany.n = 20;
  const io = fakeIo();
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await sleep(60); await flush();
    const g0 = io.seen[0]!.observed.length, groups = byT(r.root, 'decision-row').length;
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    await sleep(100); await flush();
    const d0 = io.seen[0]!.disconnects, o0 = io.seen[0]!.observed.length;
    assert.equal(o0 - g0, 21 + groups, 'the 21 items and the group rows are observed');
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    assert.equal(io.seen[0]!.disconnects - d0, 2, 'each draw disconnects the observer before it observes the new cells');
    assert.equal(io.seen[0]!.observed.length - o0, groups + 21 + groups, 'and the new cells are observed again');
    r.view.dispose();
  } finally { extraMany.n = 0; io.restore(); }
});

test('Days added: a group answer that comes back late does not overwrite the later one (Buy slow, then Build instant)', async () => {
  cBias.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT], debounceMs: 20 });
    await toBuild(r);
    await sleep(60); await flush();
    // The capital group (row 1): with c bought b takes 4 days longer, so its answer is +6 d then and +3 d with c built.
    const cell = (): string => text(one(byT(r.root, 'decision-row')[1]!, 'finish-effect'));
    assert.equal(cell(), 'Finish +3 d if built');
    let release: () => void = () => undefined;
    let held = false;
    const slow = new Promise<void>((res) => { release = res; });
    // Only the plan with both b and c bought is slow: it is the Buy side of the capital group once c is bought.
    planHook.fn = async (p) => { if (Object.keys((p.decisions ?? {}) as object).sort().join() === 'b,c') { held = true; await slow; } };
    const tog = (i: number): El => tags(byT(r.root, 'decision-toggle')[1]!, 'button')[i]!;
    await click(tog(1));
    await sleep(80); await flush();
    assert.equal(held, true, 'the slow plan is out');
    await click(tog(0));
    await sleep(80); await flush();
    // One finish date is worked out at a time: the later one waits for the plan that is out.
    assert.equal(cell(), 'Finish: working…', 'no date of the earlier decision is shown for the later one');
    release();
    await sleep(80); await flush();
    assert.equal(cell(), 'Finish +3 d if built', 'the late answer (+6 d, with c bought) did not land over it');
    r.view.dispose();
  } finally { planHook.fn = null; cBias.on = false; }
});

test('Days added: an item plan from the old price epoch does not land after the epoch moved on', async () => {
  dayBias.on = true;
  extraComp.on = true;
  const q = realPrices();
  try {
    const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
    await toBuild(r);
    await flush();
    let release: () => void = () => undefined;
    let held = false;
    // The item's own buy plan (decisions b only) goes out under the estimate prices and stays out.
    planHook.fn = async (p) => { if (!held && Object.keys((p.decisions ?? {}) as object).join() === 'b') { held = true; await new Promise<void>((res) => { release = res; }); } };
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    // No price lands for 5 waits of 20 ms: the finish dates start without them.
    await sleep(250); await flush();
    assert.equal(held, true);
    await q.land();
    await sleep(200); await flush();
    release();
    await sleep(200); await flush();
    const cell = text(one(itemsOf(r)[0]!, 'finish-effect'));
    // The group row of the new epoch already holds the day plans at depth prices; the item must show the same answer, not the old epoch's.
    const group = text(one(byT(r.root, 'decision-row')[1]!, 'finish-effect'));
    assert.equal(cell, group, `item ${cell} equals the group of the same single item ${group}`);
    r.view.dispose();
  } finally { planHook.fn = null; dayBias.on = false; extraComp.on = false; }
});

test('Days added: a plan that never answers shows no effect after the time limit and the next item is planned', async () => {
  extraComp.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT], extra: { ganttTimeoutMs: 60 } });
    await toBuild(r);
    await sleep(60); await flush();
    let hung = false;
    // The first plan of the first item (b) never answers.
    planHook.fn = async (p) => { if (!hung && Object.keys((p.decisions ?? {}) as object).join() === 'b') { hung = true; await new Promise<void>(() => undefined); } };
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    await sleep(40); await flush();
    assert.equal(hung, true);
    assert.equal(text(one(itemsOf(r)[0]!, 'finish-effect')), 'Finish: working…', 'waiting inside the limit');
    await sleep(250); await flush();
    const cells = itemsOf(r).map((x) => text(one(x, 'finish-effect')));
    assert.equal(cells[0], '', 'the hung item shows no effect');
    assert.equal(planCalls(r).some((p) => Object.keys((p.decisions ?? {}) as object).join() === 'b2'), true, 'the next item was planned');
    assert.equal(cells[1]!.includes('+0'), false);
    // The dash is kept for this epoch and these decisions: no retry loop.
    const n = planCalls(r).length;
    await sleep(200); await flush();
    assert.equal(planCalls(r).length, n);
    r.view.dispose();
  } finally { planHook.fn = null; extraComp.on = false; }
});

test('Days added: a fully covered item shows no finish effect and never a bare "+0", its Build time is a plain cell of its own', async () => {
  extraComp.on = true;
  nodeCover.b2 = { demand: 5, stock: 5 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    await sleep(60); await flush();
    const full = itemsOf(r).find((x) => x.getAttribute('data-key') === 'b2')!;
    const cell = one(full, 'days-added');
    assert.equal(/\+0/.test(text(cell)), false);
    assert.equal(text(one(full, 'finish-effect')), '');
    assert.equal(cell.getAttribute('data-key'), null, 'the board has no data-key on the cell');
    assert.equal(cell.getAttribute('class'), 'in-mono in-num');
    assert.equal(byT(full, 'gantt-open').length, 0);
    r.view.dispose();
  } finally { extraComp.on = false; delete nodeCover.b2; }
});

// ---- split an item by quantity ("buy N of it, build the rest") --------------------------------------------------------------------
const splitRig = async (store?: Store, debounceMs?: number): Promise<{ r: ReturnType<typeof rig>; setQ: (v: string) => Promise<void> }> => {
  nodeCover.b = { demand: 10000, stock: 2000 };
  const r = rig({ profiles: [AZB, SOT], ...(store !== undefined ? { store } : {}), ...(debounceMs !== undefined ? { debounceMs } : {}) });
  await toBuild(r);
  await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
  return { r, setQ: (v: string) => type(r.root, 'split-qty', v) };
};

test('W6: entering 2500 puts buyQuantity in the plan input and the draft; the row says what is bought and built', async () => {
  try {
    const { r, setQ } = await splitRig();
    assert.equal(byT(r.root, 'split').length, 1);
    assert.equal(text(one(r.root, 'split-range')), 'Allowed: 0 to 8,000');
    await setQ('2500');
    assert.deepEqual(last(r).input.decisions, { b: { choice: 'build', decidedBy: 'user', buyQuantity: 2500 } });
    await next(r.root);
    assert.ok(planCalls(r).some((p) => JSON.stringify(p.decisions) === JSON.stringify({ b: { choice: 'build', decidedBy: 'user', buyQuantity: 2500 } })), 'a plan call carried the split');
  } finally { delete nodeCover.b; }
});

test('W6: a split on a node whose blueprint is only assumed goes to the engine with the assumed levels (the engine builds it at ME 0 TE 0 and warns)', async () => {
  try {
    const { r, setQ } = await splitRig();
    await setQ('2500');
    const inp = last(r).input;
    assert.deepEqual(inp.decisions, { b: { choice: 'build', decidedBy: 'user', buyQuantity: 2500 } });
    const bps = Object.values(inp.blueprints ?? {}) as Array<{ assumed?: boolean }>;
    assert.ok(bps.length > 0 && bps.every((b) => b.assumed === true), 'every blueprint of the rig is assumed, none owned');
  } finally { delete nodeCover.b; }
});

test('W6: after a split the item shows the bought chip and line, and the partial line reads build N / buy M', async () => {
  try {
    const { r, setQ } = await splitRig();
    assert.equal(byT(r.root, 'bought-chip').length, 0);
    await setQ('2500');
    assert.equal(text(one(r.root, 'bought-chip')), 'Bought 2,500 · built 5,500');
    assert.equal(text(one(r.root, 'bought-line')), 'Type 2: Bought 2,500 · built 5,500'.replace('Type 2', text(tags(itemsOf(r)[0]!, 'span').find((x) => x.getAttribute('class') === 'in-name')!)));
    assert.equal(text(one(r.root, 'partial-line')), '2,000 from stock · build 5,500 / buy 2,500');
    assert.equal(byT(itemsOf(r)[0]!, 'decision-toggle').length, 0, 'the chip stands where the toggle was');
    await setQ('0');
    assert.equal(byT(r.root, 'bought-chip').length, 0);
    assert.equal(byT(r.root, 'bought-line').length, 0);
    assert.equal(byT(itemsOf(r)[0]!, 'decision-toggle').length, 1);
  } finally { delete nodeCover.b; }
});

test('W6: entering 0 or nothing puts no buyQuantity in the plan input', async () => {
  try {
    const { r, setQ } = await splitRig();
    await setQ('2500');
    await setQ('0');
    assert.equal(last(r).input.decisions, undefined);
    await setQ('1');
    await setQ('');
    assert.equal(last(r).input.decisions, undefined);
    const before = planCalls(r).length;
    await next(r.root);
    assert.ok(planCalls(r).length > before, 'later steps plan again');
    assert.ok(!JSON.stringify(planCalls(r).slice(before)).includes('buyQuantity'));
  } finally { delete nodeCover.b; }
});

test('W6: an over-value typed right after a valid one survives the debounced redraw the valid one queued (board F8b)', async () => {
  try {
    const { r, setQ } = await splitRig(undefined, 300);
    await setQ('2500');
    await setQ('12000');
    await sleep(450); await flush();
    assert.equal(one(r.root, 'split-qty').value, '12000', 'the typed value stays after the redraw');
    assert.equal(one(r.root, 'split-qty').getAttribute('aria-invalid'), 'true');
    assert.equal(byT(r.root, 'msg-error').length, 1);
    assert.deepEqual(last(r).input.decisions, { b: { choice: 'build', decidedBy: 'user', buyQuantity: 2500 } }, 'the old split stands');
    await setQ('100');
    await sleep(450); await flush();
    assert.equal(byT(r.root, 'msg-error').length, 0, 'a valid value clears it');
    assert.equal(one(r.root, 'split-qty').value, '100');
  } finally { delete nodeCover.b; }
});

test('W6: the debounced base redraw keeps the caret and the selection where the user is typing', async () => {
  try {
    const { r, setQ } = await splitRig(undefined, 300);
    const caret = (): string => { const i = one(r.root, 'split-qty'); return `${i.selectionStart} ${i.selectionEnd}`; };
    const select = async (value: string, from: number, to: number): Promise<El> => {
      await setQ(value);
      const i = one(r.root, 'split-qty');
      i.focus(); i.setSelectionRange(from, to);
      await sleep(450); await flush();
      assert.equal(one(r.root, 'split-qty') === i, false, 'the control was drawn again');
      return one(r.root, 'split-qty');
    };
    const again = await select('123', 1, 1);
    assert.equal(doc.activeElement === again, true, 'the new input has the focus');
    assert.equal(caret(), '1 1');
    await select('4567', 1, 3);
    assert.equal(caret(), '1 3');
    await select('89', 9, 9);
    assert.equal(caret(), '2 2', 'a position past the new text is its end');
  } finally { delete nodeCover.b; }
});

test('W6: a refused text does not come back after the item went to Buy and back to Build (board F8b)', async () => {
  try {
    const { r, setQ } = await splitRig(undefined, 300);
    await setQ('2500');
    await setQ('12000');
    const g1 = (): El => byT(r.root, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'g1')!;
    await click(tags(g1(), 'button')[1]!);
    await click(tags(g1(), 'button')[0]!);
    await sleep(450); await flush();
    assert.equal(byT(r.root, 'msg-error').length, 0, 'no stale error');
    assert.equal(one(r.root, 'split-qty').value, '2500', 'no stale text: the split as it was');
  } finally { delete nodeCover.b; }
});

test('W6: a refused text does not come back once the limit grows past it: the field shows the stored split and no error (board F8b)', async () => {
  extraComp.on = true;
  nodeCover.b = { demand: 10000, stock: 2000 };
  nodeCover.b2 = { demand: 5000, stock: 1000 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    const inputs = (): El[] => byT(r.root, 'split-qty');
    const at = (k: number, v: string): Promise<void> => { inputs()[k]!.value = v; inputs()[k]!.fire('input', {}); return flush(); };
    await at(0, '2500');
    await at(0, '12000');
    assert.equal(inputs()[0]!.getAttribute('aria-invalid'), 'true');
    // 12,000 are left now (less stock): the refused text would be valid, so it is not restored; an edit of b2 draws the rows again
    nodeCover.b = { demand: 14000, stock: 2000 };
    await at(1, '100');
    await sleep(20); await flush();
    assert.equal(inputs()[0]!.value, '2500', 'the stored split is shown');
    assert.equal(inputs()[0]!.getAttribute('aria-invalid'), null);
    assert.equal(byT(r.root, 'msg-error').length, 0, 'no stale error');
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.b2; }
});

test('W6: a value over what is left keeps what was typed, says so and keeps the old split; a non-number changes nothing (board F8b)', async () => {
  try {
    const { r, setQ } = await splitRig();
    await setQ('2500');
    await sleep(300); await flush();
    const calls = planCalls(r).length;
    await setQ('12000');
    assert.deepEqual(last(r).input.decisions, { b: { choice: 'build', decidedBy: 'user', buyQuantity: 2500 } }, 'the old split stands');
    assert.equal(one(r.root, 'split-qty').value, '12000', 'the typed value stays');
    assert.equal(one(r.root, 'split-qty').getAttribute('aria-invalid'), 'true');
    assert.equal(text(one(r.root, 'msg-error')), 'Enter a quantity from 0 to 8,000.');
    assert.match(one(r.root, 'msg-error').getAttribute('style') ?? '', /margin-left/, 'the message has a margin like the range text');
    await sleep(300); await flush();
    assert.equal(planCalls(r).length, calls, 'an invalid value runs no plan');
    await setQ('100');
    assert.equal(byT(r.root, 'msg-error').length, 0);
    assert.equal(one(r.root, 'split-qty').getAttribute('aria-invalid'), null);
    await setQ('abc');
    assert.equal(text(one(r.root, 'msg-error')), 'Enter a quantity from 0 to 8,000.');
    assert.deepEqual(last(r).input.decisions, { b: { choice: 'build', decidedBy: 'user', buyQuantity: 100 } });
  } finally { delete nodeCover.b; }
});

test('W6: the change event after an input with the same over-value does not wipe the error (a real keystroke then blur)', async () => {
  try {
    const { r, setQ } = await splitRig();
    await setQ('2500');
    await setQ('12000');
    const i = one(r.root, 'split-qty');
    i.fire('change', {}); await flush();
    assert.equal(byT(r.root, 'msg-error').length, 1, 'the error is still there after blur');
    assert.equal(one(r.root, 'split-qty').getAttribute('aria-invalid'), 'true');
    assert.equal(one(r.root, 'split-qty').value, '12000');
    assert.deepEqual(last(r).input.decisions, { b: { choice: 'build', decidedBy: 'user', buyQuantity: 2500 } });
    // a valid value then its change event: still applied once, no error
    await setQ('300');
    const saves = r.puts.length;
    one(r.root, 'split-qty').fire('change', {}); await flush();
    assert.equal(r.puts.length, saves, 'a change with the text the input already applied decides nothing again');
    assert.equal(byT(r.root, 'msg-error').length, 0);
    assert.deepEqual(last(r).input.decisions, { b: { choice: 'build', decidedBy: 'user', buyQuantity: 300 } });
  } finally { delete nodeCover.b; }
});

test('W6: the split control and the Bought line carry the sub-line indent, and no Time view button', async () => {
  try {
    const { r, setQ } = await splitRig();
    await setQ('2500');
    const host = (one(r.root, 'split').parentNode as El).parentNode as El;
    assert.match(host.getAttribute('class') ?? '', /in-subline/, 'the host is the indented child of the rows');
    assert.equal(byT(host, 'bought-line').length, 1, 'the Bought line sits inside the indented host');
  } finally { delete nodeCover.b; }
});

test('W6: choosing Buy for a split item sends a plain buy decision and hides the control; Build brings the split back', async () => {
  try {
    const { r, setQ } = await splitRig();
    await setQ('2500');
    // the chip replaced the toggle, so the group toggle is the way to Buy
    const g1 = byT(r.root, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'g1')!;
    await click(tags(g1, 'button')[1]!);
    assert.deepEqual(last(r).input.decisions, { b: { choice: 'buy', decidedBy: 'user' } });
    assert.equal(byT(r.root, 'split').length, 0);
    await click(tags(g1, 'button')[0]!);
    assert.equal(byT(r.root, 'split').length, 1);
    assert.deepEqual(last(r).input.decisions, { b: { choice: 'build', decidedBy: 'user', buyQuantity: 2500 } }, 'Build of the group');
    assert.equal(one(r.root, 'split-qty').value, '2500');
    assert.match(text(one(r.root, 'bought-chip')), /2,500/);
    await click(tags(g1, 'button')[1]!);
    await click(one(r.root, 'change-undo'));
    assert.deepEqual(last(r).input.decisions, { b: { choice: 'build', decidedBy: 'user', buyQuantity: 2500 } }, 'Undo');
    await click(tags(byT(r.root, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'g1')!, 'button')[1]!);
    assert.deepEqual(last(r).input.decisions, { b: { choice: 'buy', decidedBy: 'user' } });
    await click(one(r.root, 'change-reset'));
    assert.equal(last(r).input.decisions, undefined, 'Reset takes the quantity back too: it was typed after the start');
  } finally { delete nodeCover.b; }
});

/** The quantity to buy of item b as the draft stores it. */
const splitStored = (r: ReturnType<typeof rig>): number | undefined => (last(r).input.decisions as Record<string, { buyQuantity?: number }> | undefined)?.b?.buyQuantity;

test('a quantity typed by hand is a change on the line, with what it was and what it is; Undo and Reset take it back', async () => {
  try {
    const { r, setQ } = await splitRig();
    const line = (): string => text(one(r.root, 'change-line')), undos = (): number => byT(r.root, 'change-undo').length;
    const settled = async (): Promise<void> => { await sleep(40); await flush(); };
    const put = async (v: string): Promise<void> => { await setQ(v); await settled(); };
    const press = async (t: string): Promise<void> => { await click(one(r.root, t)); await settled(); };
    /** What is stored, what the field and the row show, and whether the line has an Undo. */
    const now = (): unknown => [splitStored(r), one(r.root, 'split-qty').value, byT(r.root, 'bought-chip').length, undos()];
    const atStart = [undefined, '', 0, 0];
    const says = (was: string, is: string): void => assert.ok(new RegExp(`: buy ${was} → ${is}(?![\\d,])`).test(line()), line());
    assert.match(line(), /^Cyno's plan/);

    await put('2500');
    says('0', '2,500');
    assert.deepEqual(now(), [2500, '2500', 1, 1]);
    // The same field again takes the place of the change, and says where it started.
    await put('3000');
    says('0', '3,000');
    await press('change-undo');
    assert.deepEqual(now(), atStart, 'one Undo for both');
    assert.match(line(), /^Cyno's plan/);
    // The text that was taken back is taken again.
    await put('3000');
    assert.deepEqual(now(), [3000, '3000', 1, 1]);
    // Cleared before another change: no change at all.
    await put('');
    assert.deepEqual(now(), atStart);

    // Another change in between: the next quantity, and an emptied field, are changes of their own.
    const cap = async (v: string): Promise<void> => { await click(byT(r.root, 'maxjob-pick').find((x) => x.getAttribute('data-v') === v)!); await settled(); };
    await put('2500'); await cap('3'); await put('');
    says('2,500', '0');
    assert.equal(last(r).input.decisions, undefined);
    await press('change-undo');
    assert.deepEqual(now(), [2500, '2500', 1, 1]);
    await put('4000');
    says('2,500', '4,000');
    // The line keeps it over Review and Back.
    await next(r.root); await click(one(r.root, 'back')); await settled();
    says('2,500', '4,000');
    await press('change-reset');
    if (byT(r.root, 'split-qty').length === 0) await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    assert.deepEqual(now(), atStart, 'Reset');
    assert.match(line(), /^Cyno's plan/);
    r.view.dispose();
  } finally { delete nodeCover.b; }
});

test('Reset gives back the quantity the project was opened with, and does not take a refused text for a change', async () => {
  const storage = new FakeStorage();
  try {
    const a = await splitRig(await Store.open(storage));
    await a.setQ('2500'); await flush();
    const r = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
    await r.view.ready;
    await click(one(r.root, 'draft-continue'));
    for (let n = 0; n < 3 && byT(r.root, 'you-pay').length === 0; n++) await next(r.root);
    await sleep(40); await flush();
    if (byT(r.root, 'split-qty').length === 0) await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    assert.equal(one(r.root, 'split-qty').value, '2500');
    await type(r.root, 'split-qty', '99999'); await sleep(40); await flush();
    assert.equal(byT(r.root, 'change-undo').length, 0);
    await type(r.root, 'split-qty', ''); await sleep(40); await flush();
    assert.match(text(one(r.root, 'change-line')), /: buy 2,500 → 0/);
    await click(one(r.root, 'change-reset')); await sleep(40); await flush();
    assert.equal(splitStored(r), 2500);
    assert.equal(one(r.root, 'split-qty').value, '2500');
    a.r.view.dispose(); r.view.dispose();
  } finally { delete nodeCover.b; }
});

test('W6: the split survives the draft round trip (real Store); a stored split on a bought node is dropped on restore', async () => {
  const storage = new FakeStorage();
  try {
    const a = await splitRig(await Store.open(storage));
    await a.setQ('2500');
    await flush();
    const b = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
    await b.view.ready;
    await click(one(b.root, 'draft-continue'));
    assert.deepEqual(last(b).input.decisions, { b: { choice: 'build', decidedBy: 'user', buyQuantity: 2500 } });
    // a draft hand-made with a leftover split on a bought node: the buy stays; Build later does not bring the split back
    const d = structuredClone(last(b));
    d.input.decisions = { b: { choice: 'buy', decidedBy: 'user', buyQuantity: 2500 } };
    const c = rig({ profiles: [AZB, SOT], draft: d });
    await c.view.ready;
    await click(one(c.root, 'draft-continue'));
    for (let n = 0; n < 3 && byT(c.root, 'decision-toggle').every((x) => x.getAttribute('data-id') !== 'g1'); n++) await next(c.root);
    const g1 = byT(c.root, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'g1')!;
    assert.deepEqual(tags(g1, 'button').map((x) => x.getAttribute('aria-pressed')), ['false', 'true'], 'the buy came back');
    await click(tags(g1, 'button')[0]!);
    assert.equal(last(c).input.decisions, undefined, 'the split did not come back with Build');
  } finally { delete nodeCover.b; }
});

test('W6 loop gate: with a real PriceCache a split plans once per change, a depth arrival re-plans it once, then no more plan calls', async () => {
  nodeCover.b = { demand: 10000, stock: 2000 };
  const q = realPrices();
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
  try {
    await toBuild(r);
    await flush();
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    await type(r.root, 'split-qty', '2500');
    await sleep(150); await flush();
    const n0 = planCalls(r).length;
    assert.ok(planCalls(r).some((p) => JSON.stringify(p.decisions ?? {}).includes('"buyQuantity":2500')), 'the split reached a plan call');
    await q.land();
    await sleep(200); await flush();
    const n1 = planCalls(r).length;
    await sleep(400); await flush();
    assert.equal(planCalls(r).length, n1, 'and then none: the split adds no re-plan loop');
    assert.ok(n1 >= n0);
  } finally { r.view.dispose(); delete nodeCover.b; }
});

test('W6: the base plan is drawn again after a split: the cost cells follow it, and the next split edit does not bring the old numbers back', async () => {
  splitBias.on = true;
  try {
    const { r, setQ } = await splitRig();
    const cost = (): string => figure(byT(itemsOf(r).find((x) => x.getAttribute('data-key') === 'b')!, 'cost-build')[0]!);
    const before = cost();
    await setQ('2500');
    await sleep(20); await flush();
    assert.notEqual(cost(), before, 'the build cost of the item moved with the split');
    assert.equal(cost(), '375 ISK', '40000 less 2500, in hundredths');
    doc.activeElement = null;
    one(r.root, 'split-qty').focus();
    await setQ('1000');
    await sleep(20); await flush();
    assert.equal(cost(), '390 ISK');
    assert.equal(doc.activeElement === one(r.root, 'split-qty'), true, 'the redraw gave the focus back to the new control');
  } finally { splitBias.on = false; delete nodeCover.b; }
});

test('W6: a burst of split edits makes the plan calls of one edit with the last value', async () => {
  const run = async (values: string[]): Promise<number> => {
    nodeCover.b = { demand: 10000, stock: 2000 };
    const r = rig({ profiles: [AZB, SOT], debounceMs: 60 });
    try {
      await toBuild(r);
      await flush();
      await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
      await sleep(150); await flush();
      const n0 = planCalls(r).length;
      for (const v of values) { const i = one(r.root, 'split-qty'); i.value = v; i.fire('input', {}); await flush(); }
      await sleep(300); await flush();
      const calls = planCalls(r).slice(n0);
      assert.ok(calls.every((p) => !JSON.stringify(p.decisions ?? {}).includes('"buyQuantity":') || JSON.stringify(p.decisions).includes(`"buyQuantity":${values[values.length - 1]}`)), 'no plan call carries an edit the burst replaced');
      return calls.length;
    } finally { r.view.dispose(); delete nodeCover.b; }
  };
  const one1 = await run(['2500']);
  const burst = await run(['1', '12', '125', '1250', '2500']);
  assert.ok(one1 > 0);
  assert.equal(burst, one1, 'five edits, as many plan calls as one');
});

test('W6: a stored split above what is left (more stock since) is clamped on the redraw: no negative count anywhere, the input and message say so', async () => {
  extraComp.on = true;
  nodeCover.b = { demand: 10000, stock: 2000 };
  nodeCover.b2 = { demand: 5000, stock: 1000 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    const inputs = (): El[] => byT(r.root, 'split-qty');
    const at = (k: number, v: string): Promise<void> => { inputs()[k]!.value = v; inputs()[k]!.fire('input', {}); return flush(); };
    await at(0, '7000');
    assert.equal(text(byT(r.root, 'partial-line')[0]!), '2,000 from stock · build 1,000 / buy 7,000');
    // the stock grows (a parent split or more stock): b has 5,000 left, the stored 7,000 is above it; an edit of b2 draws the rows again
    nodeCover.b = { demand: 10000, stock: 5000 };
    await at(1, '100');
    await sleep(20); await flush();
    const shown = [...byT(r.root, 'partial-line'), ...byT(r.root, 'bought-chip'), ...byT(r.root, 'bought-line')].map(text);
    assert.ok(shown.length >= 3, 'the lines are on screen');
    assert.ok(shown.every((t) => !/-\d/.test(t)), `no negative count: ${shown.join(' | ')}`);
    assert.equal(text(byT(r.root, 'partial-line')[0]!), '5,000 from stock · build 0 / buy 5,000');
    assert.equal(inputs()[0]!.value, '5,000');
    assert.equal(inputs()[0]!.getAttribute('aria-invalid'), 'true');
    assert.equal(text(one(r.root, 'msg-error')), 'Enter a quantity from 0 to 5,000.');
    assert.equal((last(r).input.decisions as { b: { buyQuantity: number } }).b.buyQuantity, 7000, 'the draft holds what the player typed');
    // the parent split is undone: 8,000 are left again, so the 7,000 come back and the warning goes
    nodeCover.b = { demand: 10000, stock: 2000 };
    await at(1, '200');
    await sleep(20); await flush();
    assert.equal(inputs()[0]!.value, '7000', 'the split as the player typed it');
    assert.equal(inputs()[0]!.getAttribute('aria-invalid'), null, 'no longer marked invalid');
    assert.equal(byT(r.root, 'msg-error').length, 0, 'no stale "from 0 to 8,000" message');
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.b2; }
});

test('W6: a row with no buy price shows no split control, but a stored split above what is left never gives a negative count in its partial line', async () => {
  extraComp.on = true;
  nodeCover.b = { demand: 10000, stock: 2000 };
  nodeCover.b2 = { demand: 5000, stock: 1000 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    const inputs = (): El[] => byT(r.root, 'split-qty');
    const at = (k: number, v: string): Promise<void> => { inputs()[k]!.value = v; inputs()[k]!.fire('input', {}); return flush(); };
    await at(0, '7000');
    nodeCover.b = { demand: 10000, stock: 5000, buyCost: null };
    await at(1, '100');
    await sleep(20); await flush();
    const lines = byT(r.root, 'partial-line').map(text);
    assert.equal(lines.length, 2, 'both rows have a partial line');
    assert.ok(lines.every((t) => !/-\d/.test(t)), `no negative count: ${lines.join(' | ')}`);
    assert.equal(lines[0], '5,000 from stock · build 0 / buy 5,000', 'the split is shown as what the engine buys: min(q, left)');
    assert.equal(inputs().length, 1, 'the row with no buy price has no control');
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.b2; }
});

test('W6: a split above what is left after a re-price shows what is left; the draft keeps what the player typed, the created project what is bought', async () => {
  nodeCover.b = { demand: 10000, stock: 2000 };
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const reqs: CreateRequest[] = [];
  const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 }, create: async (x) => { reqs.push(x); return 'x'; } });
  try {
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    byT(r.root, 'split-qty')[0]!.value = '7000'; byT(r.root, 'split-qty')[0]!.fire('input', {});
    await sleep(30); await flush();
    assert.equal((last(r).input.decisions as { b: { buyQuantity: number } }).b.buyQuantity, 7000);
    nodeCover.b = { demand: 10000, stock: 5000 };
    q.put({ ...est(CARBIDE, 1700), state: 'depth', pending: false });
    q.put({ ...est(34, 400), state: 'depth', pending: false });
    await sleep(120); await flush();
    assert.equal(byT(r.root, 'split-qty')[0]!.value, '5,000', 'the re-price redraw clamped it');
    assert.equal((last(r).input.decisions as { b: { buyQuantity: number } }).b.buyQuantity, 7000, 'the draft holds what the player typed');
    await next(r.root);
    await click(one(r.root, 'create')); await flush();
    assert.deepEqual(reqs.map((x) => (x.input.decisions as { b: { buyQuantity: number } }).b.buyQuantity), [5000]);
  } finally { delete nodeCover.b; }
});

test('Where: two job groups of one stage are labelled by their first item names; a lone group keeps the stage name', () => {
  const names = new Map<number, [string, number | null, 'components' | 'capital-components' | 'hull-assembly']>([
    [1, ['Fernite Carbide', 334, 'components']], [2, ['Sylramic Fibers', 334, 'components']], [3, ['Ceramic Powder', 334, 'components']], [4, ['Hypersynaptic Fibers', 334, 'components']], [5, ['Nanotransistors', 334, 'components']],
    [6, ['Capital Armor Plates', 913, 'components']], [7, ['Capital Shield Emitter', 913, 'components']],
    [8, ['Lone Part', 30, 'components']],
    [9, ['Hull One', 55, 'capital-components']],
  ]);
  const nodes = [...names.keys()].map((typeId) => ({ key: `${typeId}:1`, typeId, kind: 'manufacturing', activity: 1, depth: 1 }));
  const labels = new Map<number, Label>([...names].map(([t, [name, groupId, stage]]) => [t, { name, groupId, categoryId: 17, stage }]));
  const three = whereGroups(nodes, labels);
  assert.deepEqual(three.map((g) => g.label), ['Components: Fernite Carbide, Sylramic Fibers, +3', 'Components: Capital Armor Plates, Capital Shield Emitter', 'Components: Lone Part', 'Capital components']);
  const one = whereGroups(nodes.filter((n) => n.typeId === 8 || n.typeId === 9), labels);
  assert.deepEqual(one.map((g) => g.label), ['Components', 'Capital components'], 'one group per stage keeps the plain name');
});

test('Where: a split group reads "Components (A, B, +3)" inside a sentence, a lone group its stage name, and an unnamed type "Type N"', () => {
  const labels = new Map<number, Label>([
    [1, { name: 'Fernite Carbide', groupId: 334, categoryId: 17, stage: 'components' }], [2, { name: 'Sylramic Fibers', groupId: 334, categoryId: 17, stage: 'components' }], [3, { name: 'Ceramic Powder', groupId: 334, categoryId: 17, stage: 'components' }],
    [6, { name: 'Capital Armor Plates', groupId: 913, categoryId: 17, stage: 'components' }],
  ]);
  const nodes = [1, 2, 3, 6].map((typeId) => ({ key: `${typeId}:1`, typeId, kind: 'manufacturing', activity: 1, depth: 1 }));
  const gs = whereGroups(nodes, labels);
  assert.deepEqual(gs.map(groupWords), ['Components (Fernite Carbide, Sylramic Fibers, +1)', 'Components (Capital Armor Plates)']);
  assert.deepEqual(whereGroups(nodes.filter((n) => n.typeId === 6), labels).map(groupWords), ['Components']);
  const bare = whereGroups([...nodes.filter((n) => n.typeId === 6), { key: '99:1', typeId: 99, kind: 'manufacturing', activity: 1, depth: 1 }], new Map<number, Label>([...labels, [99, { name: undefined as unknown as string, groupId: 30, categoryId: 17, stage: 'components' }]]));
  assert.deepEqual(bare.map((g) => g.label), ['Components: Capital Armor Plates', 'Components: Type 99']);
});

test('UXF2 review: step 2 names a split group "Capital components (A)" in the cannot-build error, and the Build or buy expand button reads it the same way', async () => {
  splitComp.on = true;
  try {
    const r = rig({ profiles: [SOT, AZB] });
    await toWhere(r);
    // A Sotiyo is in the pool, so a cannot-build pick is an error (with no place able to build, Where only warns): take the Azbel for the split rows.
    for (const row of byT(r.root, 'facility-pick').filter((x) => text(x).startsWith('Capital components'))) await click(cls(row, 'in-dim')[0]!);
    const errs = byT(r.root, 'msg-error').map((m) => text(m));
    assert.ok(errs.some((e) => e.startsWith('Azbel Alpha cannot build Capital components (Capital Shield Emitter)')), errs.join(' | '));
    assert.ok(!errs.some((e) => e.includes('Capital components:')), 'the sentence never carries the "Stage: items" label');
    const r2 = rig({ profiles: [AZB, SOT] });
    await toBuild(r2);
    const labels = byT(r2.root, 'group-expand').map((x) => x.getAttribute('aria-label'));
    assert.ok(labels.includes('Show items of Capital components (Capital Shield Emitter)'), String(labels));
    assert.ok(labels.includes('Show items of Capital components (Capital Propulsion Engine)'), String(labels));
  } finally { splitComp.on = false; }
});

test('Build or buy (IND-REVIEW F6): a blocked hull draws one blocked note with Edit places, and its zero-demand inputs are counted there, not in Covered by stock', async () => {
  zeroMany.n = 65;
  recipeInputs[AVATAR] = Array.from({ length: 65 }, (_, i) => 800000 + i);
  try {
    const r = rig({ profiles: [AZB, SOT] });
    planGate.warnings = [BLOCK_AVATAR]; planGate.incomplete = true; planGate.drop = ['a'];
    await toBuild(r);
    const rowOf = byT(r.root, 'decision-row').find((x) => byT(x, 'blocked-note').length > 0);
    assert.ok(rowOf !== undefined, 'the hull group draws the blocked row');
    assert.equal(byT(rowOf, 'cost-build').length + byT(rowOf, 'cost-buy').length, 0, 'no row of dashes');
    assert.equal(text(one(rowOf, 'blocked-note').childNodes[0] as never), 'Blocked: needs a Sotiyo in null security space');
    assert.equal(text(one(rowOf, 'not-planned')), '65 inputs are not planned while Hull assembly is blocked');
    assert.equal(byT(r.root, 'not-needed').length, 0, 'the 65 inputs are not in the stock fold');
    await click(one(rowOf, 'edit-places'));
    assert.ok(byT(r.root, 'facility-pick').length > 0, 'Edit places goes to Where');
    r.view.dispose();
  } finally { zeroMany.n = 0; delete recipeInputs[AVATAR]; }
});

test('Build or buy (IND-VIEWS 2): the blocked note is the second child of its w13 row, and main.css lets it take the whole line and shrink under 480px, so the note wraps instead of overflowing', async () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'static', 'main.css'), 'utf8');
  const rule = /@container \(max-width:480px\)\{\n(\.in-cols\.in-w13>\.in-blk:nth-child\(2\))\{([^}]*)\}\n\}/.exec(css);
  assert.ok(rule !== null, 'main.css has the narrow By stage blocked-row rule');
  assert.deepEqual(rule![2]!.split(';').filter(Boolean), ['flex:1 1 100%', 'min-width:0']);
  recipeInputs[AVATAR] = [800000];
  try {
    const r = rig({ profiles: [AZB, SOT] });
    planGate.warnings = [BLOCK_AVATAR]; planGate.incomplete = true; planGate.drop = ['a'];
    await toBuild(r);
    const rowOf = byT(r.root, 'decision-row').find((x) => byT(x, 'blocked-note').length > 0);
    assert.ok(rowOf !== undefined, 'the blocked group draws its row');
    assert.ok(rowOf.hasClass('in-w13'), 'the stage row is the w13 row');
    const second = rowOf.childNodes[1]!;
    assert.ok(second.hasClass('in-blk') && second === one(rowOf, 'blocked-note'), 'the second child of the row is the in-blk note');
    r.view.dispose();
  } finally { delete recipeInputs[AVATAR]; }
});

test('Build or buy (fix c): the subtree of a blocked node comes from the recipe inputs, not from the node order (Kahn order puts a deeper stranger right after it)', async () => {
  // b (Engine) is blocked; its only input is zx. c (Carbide) comes right after b and is deeper, but no input of b: the stock fold names it, "not planned" counts only zx.
  recipeInputs[ENGINE] = [800500];
  tailNodes.push({ key: 'zx', typeId: 800500, kind: 'buy', activity: 0, depth: 2, buildCost: null, buyCost: 100 });
  nodeCover.c = { demand: 0, stock: 0 }; nodeCover.zx = { demand: 0, stock: 0 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    planGate.warnings = [BLOCK_ENGINE]; planGate.incomplete = true; planGate.drop = ['b'];
    await toBuild(r);
    const rowOf = byT(r.root, 'decision-row').find((x) => byT(x, 'blocked-note').length > 0);
    assert.ok(rowOf !== undefined, 'the blocked group draws the blocked row');
    assert.match(text(one(rowOf, 'not-planned')), /^1 input is not planned while /);
    assert.equal(text(one(r.root, 'not-needed')), 'Covered by stock, not needed: 1 item');
    r.view.dispose();
  } finally { delete recipeInputs[ENGINE]; tailNodes.length = 0; delete nodeCover.c; delete nodeCover.zx; }
});

test('Build or buy (fix c): a group with one blocked and one planned node keeps its normal rows', async () => {
  extraComp.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT] });
    planGate.warnings = [BLOCK_ENGINE]; planGate.incomplete = true; planGate.drop = ['b'];
    await toBuild(r);
    assert.equal(byT(r.root, 'blocked-note').length, 0);
    assert.ok(byT(r.root, 'decision-row').some((x) => byT(x, 'decision-toggle').length > 0 && text(x).includes('Capital components')), 'the group draws its Build or Buy row');
    r.view.dispose();
  } finally { extraComp.on = false; }
});

test('Build or buy (fix c): a partly blocked stage says "part of" it is blocked in the Tree note', async () => {
  // b (Engine) is blocked and its input zx has no demand; extraComp keeps a planned node in the same group, so the group is not collapsed and the Tree is the only place that names the block.
  recipeInputs[ENGINE] = [800500];
  tailNodes.push({ key: 'zx', typeId: 800500, kind: 'buy', activity: 0, depth: 2, buildCost: null, buyCost: 100 });
  nodeCover.zx = { demand: 0, stock: 0 };
  extraComp.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT] });
    planGate.warnings = [BLOCK_ENGINE]; planGate.incomplete = true; planGate.drop = ['b'];
    await toBuild(r);
    assert.equal(byT(r.root, 'blocked-note').length, 0, 'By stage draws no note for a partial group');
    await click(byT(r.root, 'view-chip').find((x) => x.getAttribute('data-id') === 'tree')!);
    const gone = byT(r.root, 'not-planned');
    assert.equal(gone.length, 1);
    assert.equal(text(gone[0]!), '1 input is not planned while part of Capital components is blocked');
    r.view.dispose();
  } finally { extraComp.on = false; delete recipeInputs[ENGINE]; tailNodes.length = 0; delete nodeCover.zx; }
});

test('Build or buy (fix c): a collapsed blocked group makes no Days added plan call', async () => {
  const seen: string[][] = [];
  planHook.fn = async (p) => { seen.push(Object.keys((p.decisions ?? {}) as Record<string, unknown>)); };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    planGate.warnings = [BLOCK_ENGINE]; planGate.incomplete = true; planGate.drop = ['b'];
    await toBuild(r);
    await settle(); await settle();
    assert.ok(byT(r.root, 'blocked-note').length > 0);
    assert.ok(!seen.some((d) => d.includes('b')), `a plan call carried a decision on the blocked item: ${JSON.stringify(seen)}`);
    r.view.dispose();
  } finally { planHook.fn = null; }
});

test('blockedView (fix c): keys in engine typeId:activity form match, a block in no group still keeps its subtree out of the fold, and a partial group is not collapsed', () => {
  const node = (typeId: number, activity: number, demand: number) => ({ key: `${typeId}:${activity}`, typeId, kind: 'manufacturing', activity, depth: 1, demand, stock: 0, buildCost: null, buyCost: null });
  const base = {
    nodes: [node(10, 1, 5), node(11, 1, 5), node(20, 1, 0), node(30, 1, 0)],
    blocked: [{ typeId: 10, node: '10:1', code: 'job_limit', text: 'x' }, { typeId: 99, node: '99:8', code: 'confidence_unreachable', text: 'y' }],
    under: new Map([['10:1', new Set([20])], ['99:8', new Set([30])]]),
  } as never as FPlan;
  const groups = [{ id: 'g1', keys: ['10:1', '11:1'] }] as never as Group[];
  const v = blockedView(groups, base);
  assert.equal(v.groups.get('g1')!.collapsed, false, 'a planned node 11:1 keeps the group');
  assert.deepEqual([...v.groups.get('g1')!.idle], [20]);
  assert.deepEqual([...v.underBlocked].sort(), [20, 30]);
  assert.equal(v.groups.get('g1')!.placement, false);
  const solo = blockedView([{ id: 'g2', keys: ['10:1'] }] as never as Group[], base);
  assert.equal(solo.groups.get('g2')!.collapsed, true);
});

test('Build or buy (IND-REVIEW F6): with no blocked node, two inputs covered by stock keep the Covered by stock fold', async () => {
  nodeCover.b = { demand: 0, stock: 0 };
  nodeCover.c = { demand: 0, stock: 0 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    assert.equal(byT(r.root, 'blocked-note').length, 0);
    assert.equal(byT(r.root, 'not-planned').length, 0);
    assert.equal(text(one(r.root, 'not-needed')), 'Covered by stock, not needed: 2 items');
    r.view.dispose();
  } finally { delete nodeCover.b; delete nodeCover.c; }
});

test('Review (F5): depth read 5 minutes ago is reused (no ESI call, no line, no ask on a redraw); at 16 minutes Review asks once, counts the pending cells and the line goes when they land', async () => {
  let held: Promise<void> | undefined;
  const q = realPrices(() => held);
  q.book.expiresIn = 60_000;
  const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 10000 }], storeFull: false, extra: { prices: q.prices, repriceMs: 20, marketTimeoutMs: 150, clock: q.clock, timer: q.clock } });
  const jita = (): string[] => (text(one(r.root, 'step-body')).match(/Jita prices: .*?is used\./g) ?? []);
  try {
    await toBuild(r);
    await q.land();
    await flush();
    const ids = new Set([...q.asks.flat(), 34]);
    for (const id of ids) assert.equal(q.cache.cell(id)?.state, 'depth');
    await q.clock.advance(5 * 60_000); await settle();
    const calls = q.broker.calls.length;
    await next(r.root); await sleep(60); await flush();
    assert.equal(q.broker.calls.length, calls, 'Review at 5 minutes asks for no read');
    assert.deepEqual(jita(), [], 'and shows no being-read line');
    for (const id of ids) assert.equal(toPriceEntry(q.cache.cell(id)!, q.clock.now())?.source, 'depth', `type ${id} reads as depth past its ESI expiry`);
    const sent = (lastPlan(r) as { snapshots?: { prices?: Record<string, { source: string }> } }).snapshots?.prices ?? {};
    assert.equal(Object.keys(sent).length > 0, true, 'Review plans with prices');
    assert.deepEqual(Object.values(sent).map((x) => x.source), Object.values(sent).map(() => 'depth'), 'every price Review sends comes from the depth, none from the top-of-book estimate');
    await q.clock.advance(11 * 60_000); await settle();
    let release!: () => void;
    held = new Promise<void>((res) => { release = res; });
    await click(one(r.root, 'back')); await next(r.root);
    for (let i = 0; i < 4; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(400); await flush();
    assert.equal(q.broker.calls.length, calls, 'nothing is asked while the re-reads are held');
    assert.match(jita()[0] ?? '', /Jita prices: \d+ items? (is|are) being read again; Review updates when (it lands|they land)\. Until then the order book from 16 min ago is used\./);
    held = undefined; release();
    for (let i = 0; i < 40; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(60); await flush();
    assert.deepEqual(jita(), [], 'the line goes when the cells land');
    const done = q.broker.calls.length;
    assert.equal(done - calls, ids.size, 'Review asked once per re-read type, one call each');
    // A real redraw: a cache event, the clock past repriceMs, and a re-draw from the next window; the depth just read is fresh, so nothing is asked.
    q.poke();
    await q.clock.advance(2 * 60_000); await settle();
    await sleep(120); await flush();
    assert.equal(q.broker.calls.length, done, 'a redraw asks no more');
    await click(one(r.root, 'back')); await next(r.root);
    for (let i = 0; i < 4; i++) { await q.clock.advance(1_000); await settle(); }
    await sleep(120); await flush();
    assert.equal(q.broker.calls.length, done, 'Review entered again 2 minutes after the re-read asks no more');
  } finally { r.view.dispose(); }
});

// ---- The plan is priced at hub sell; B and M are comparison values; a market change redraws M only ------------------------------

test('Build (F9): no market is read, the group cell carries S and B only, and buy-totals has two lines', async () => {
  const { r, asked } = await marketRig({ noMarket: true });
  try {
    await toBuild(r); await flush();
    assert.equal(asked.length, 0, 'no market: no requestMarket');
    assert.equal(byT(r.root, 'cost-buy-m').every((x) => text(x) === '—'), true, 'no market: the M cells stay and read a dash');
    assert.equal(byT(r.root, 'total-market').length, 0);
    assert.deepEqual(byT(one(r.root, 'buy-totals'), 'total-buy').concat(byT(one(r.root, 'buy-totals'), 'total-alt')).length, 2);
    assert.match(text(r.root), /Buy SBuy BBuy M/);
    assert.equal(byT(r.root, 'price-basis').length, 0, 'no basis select');
    assert.equal(byT(r.root, 'basis-hint').length, 0);
    assert.equal(byT(r.root, 'basis-note').length, 0);
  } finally { r.view.dispose(); }
});

test('Build (F9): with a market the group cell is S, B and M; S is the plan cost at Jita sell, B the bid, M the market; buy-totals has three lines', async () => {
  const { r, asked } = await marketRig();
  try {
    await toBuild(r); await flush();
    assert.equal(asked.length > 0, true);
    assert.match(text(r.root), /Buy SBuy BBuy M/);
    const g = byT(r.root, 'cost-buy');
    assert.equal(g.length > 0, true);
    for (const s of g) {
      if (text(s) !== '—') assert.match(s.getAttribute('title') ?? '', /^Jita sell: [\d,.]+ ISK$/);
    }
    assert.equal(byT(r.root, 'cost-buy-b').length, g.length);
    assert.equal(byT(r.root, 'cost-buy-m').length, g.length);
    assert.match(byT(r.root, 'cost-buy-b')[0]!.getAttribute('title') ?? '', /^Jita buy: /);
    assert.match(byT(r.root, 'cost-buy-m')[0]!.getAttribute('title') ?? '', /^Home: /);
    const tot = one(r.root, 'buy-totals');
    assert.equal(text(one(tot, 'total-buy')), "Buy total at Jita sell 100,000 ISK");
    assert.equal(text(one(tot, 'total-alt')), 'At Jita buy: 80,000 ISK');
    assert.equal(text(one(tot, 'total-market')), 'At Home: 92,500 ISK (sell orders there, the shortfall at Jita sell)');
    for (const x of byT(r.root, 'group-expand')) await click(x);
    const sc = byT(r.root, 'shortfall');
    assert.equal(sc.length > 0, true, 'the shortfall chip stays');
    for (const x of sc) {
      assert.equal(x.parent?.getAttribute('class'), 'in-wchips', 'in the item cell');
      assert.match(text(x), /^[\d,]+ short$/);
    }
    assert.equal(byT(r.root, 'shortfall-line').length, sc.length, 'and its subline');
  } finally { r.view.dispose(); }
});

test('Build (F9): a type with no buy orders is priced at sell in B, and the basis-fallback subline is a note, not a chip', async () => {
  const { r } = await marketRig({ noBid: true });
  try {
    await toBuild(r); await flush();
    const f = byT(r.root, 'basis-fallback');
    assert.equal(f.length > 0, true);
    for (const n of f) {
      assert.equal(n.tag, 'p');
      assert.equal(n.getAttribute('data-k'), 'warn');
      assert.match(n.className, /in-note/);
      assert.match(n.className, /in-subline/);
      assert.match(text(n), /^Jita buy: \d+ types? here (has|have) no buy orders; B prices (it|them) at sell\.$/);
    }
  } finally { r.view.dispose(); }
});

test('Build (F8): the draft Home is read for the buy types, a price event never plans again, and there is no picker', async () => {
  const { r, asked } = await marketRig({});
  try {
    await toBuild(r); await flush();
    assert.equal(asked.length > 0, true, 'the Home is read');
    assert.equal(asked.some((a) => a.ids.includes(34)), true, 'for the buy types');
    const plans = planCalls(r).length;
    await flush(); await flush();
    assert.equal(planCalls(r).length, plans, 'no plan call: the plan does not depend on the market');
    assert.equal(byT(r.root, 'my-market').length, 0, 'no picker');
    assert.equal(byT(r.root, 'cost-buy-m').length > 0, true);
  } finally { r.view.dispose(); }
});

describe('My market is read-only in the wizard Build and Review steps', () => {
  // The stored default Home is the station 'Home'; the draft is seeded with another market, so the two never read alike.
  const DRAFT_HOME = { v: 1, kind: 'hub', hub: 'amarr' } as const;
  const AMARR_FULL = 'Amarr VIII (Oris) - Emperor Family Academy';
  for (const [step, id, hint] of [['Build or buy', 'draft-build', 'Change in Assumptions'], ['Review', 'draft', 'Change in Assumptions (Build or buy)']] as const) {
    test(`${step}: the draft Home is shown read-only with its own hint, and the draft Home is the one read`, async () => {
      const { r, asked, store } = await marketRig({ home: { ...DRAFT_HOME } as never });
      const writes: string[] = [];
      store.setMarket = (async () => { writes.push('set'); }) as never;
      store.clearMarket = (async () => { writes.push('clear'); }) as never;
      try {
        if (step === 'Review') await toReview(r); else await toBuild(r);
        await flush();
        assert.equal(byT(r.root, 'my-market').length, 0, 'no picker');
        assert.deepEqual(byT(r.root, 'my-market-mount').map((e) => e.getAttribute('data-id')), [id]);
        assert.deepEqual(byT(r.root, 'my-market-ro').map((e) => e.textContent), [AMARR_FULL]);
        assert.deepEqual(byT(r.root, 'my-market-hint').map((e) => e.textContent), [hint]);
        assert.equal(asked.length > 0, true, 'a market is read');
        assert.equal(asked.every((a) => (a.market as { key?: string }).key === 'amarr'), true, 'only the draft Home, never the stored key');
        assert.deepEqual(writes, []);
      } finally { r.view.dispose(); }
    });
  }
});

test('Build or buy (F8): a draft stored with a market basis plans at once at hub sell, and Create is on while the market read is out', async () => {
  const a = rig({ profiles: [AZB, SOT] });
  await toBuild(a);
  const d = structuredClone(last(a));
  (d.input as Record<string, unknown>).priceBasis = { v: 1, side: 'market', hub: 'jita', market: { v: 1, kind: 'station', stationId: 60000001, systemId: 30000001, regionId: 10000001, name: 'Home' } };
  const reqs: Array<Parameters<NonNullable<WizardDeps['create']>>[0]> = [];
  const { r } = await marketRig({ pending: true, draft: d, create: async (q) => { reqs.push(q); return 'x'; } });
  try {
    await r.view.ready;
    await click(one(r.root, 'draft-continue')); await flush();
    assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '6');
    assert.equal(planCalls(r).length > 0, true, 'planned without waiting for the market');
    assert.equal(disabled(one(r.root, 'next')), false);
    await next(r.root); await flush();
    assert.equal(disabled(one(r.root, 'create')), false, 'Create is on while the market read is out');
    assert.equal(text(one(r.root, 'old-basis-line')), 'This project was priced at Home; the new plan is priced at Jita sell.');
    await click(one(r.root, 'create')); await flush();
    assert.equal(reqs.length, 1);
    assert.equal((reqs[0]!.input as Record<string, unknown>).priceBasis, undefined, 'Create stores no priceBasis');
  } finally { r.view.dispose(); }
});

test('Review (F9): a draft stored with the buy basis opens at sell, shows old-basis-line, and Create stores no priceBasis', async () => {
  const a = rig({ profiles: [AZB, SOT] });
  await toBuild(a);
  const d = structuredClone(last(a));
  (d.input as Record<string, unknown>).priceBasis = { v: 1, side: 'buy', hub: 'jita' };
  const reqs: Array<Parameters<NonNullable<WizardDeps['create']>>[0]> = [];
  const b = rig({ profiles: [AZB, SOT], draft: d, create: async (q) => { reqs.push(q); return 'x'; } });
  try {
    await b.view.ready;
    await click(one(b.root, 'draft-continue')); await flush();
    assert.equal(byT(b.root, 'price-basis').length, 0);
    await next(b.root); await flush();
    assert.equal(byT(b.root, 'old-basis-line').length, 1);
    assert.match(text(one(b.root, 'old-basis-line')), /^This project was priced at Jita buy; the new plan is priced at Jita sell\.$/);
    await click(one(b.root, 'create')); await flush();
    assert.equal((reqs[0]!.input as Record<string, unknown>).priceBasis, undefined);
  } finally { b.view.dispose(); }
});

// ---- The Build or buy picker works for every market kind ---------------------------------------------------------------
const ROSTER = { list: () => [{ id: 90000001, name: 'Main' }], refresh: async () => undefined };

const SOTIYO_MARKET = { v: 1, kind: 'structure', structureId: 1035000007947, name: 'Home Sotiyo', characterId: 90000001 } as const;
/** A structures reader whose cell for every type is `cell()`; `fire()` is the reader's change signal. */
const structureRig = () => {
  const subs = new Set<() => void>();
  const st: { cell: unknown } = { cell: { structureId: SOTIYO_MARKET.structureId, typeId: 34, pending: true } };
  const structures = {
    on: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; },
    request: async () => undefined,
    cell: () => st.cell,
  };
  return { structures, st, subs, fire: (): void => { for (const f of [...subs]) f(); } };
};

test('Build or buy (F98 A2): M of a structure market reads "reading" until its orders arrive, then shows the value', async () => {
  const sr = structureRig();
  const { r, at, exp } = await marketRig({ home: { ...SOTIYO_MARKET } as never, extra: { structures: sr.structures as never, roster: ROSTER } });
  try {
    await toBuild(r); await flush();
    assert.equal(sr.subs.size > 0, true, 'the step listens to the structure reader');
    assert.equal(text(byT(r.root, 'cost-buy-m')[0]!), '…');
    assert.match(text(one(r.root, 'total-market')), /^At Home Sotiyo: … \(reading\)$/);
    sr.st.cell = { structureId: SOTIYO_MARKET.structureId, typeId: 34, pending: false, state: 'ok', depth: { ladder: [{ price: 900n, qty: 7500n }], fetchedAt: at, expiresAt: exp, pages: 1 } };
    sr.fire(); await flush();
    assert.notEqual(text(byT(r.root, 'cost-buy-m')[0]!), '…');
    assert.match(text(byT(r.root, "cost-buy-m")[0]!), /^[0-9]/);
    assert.equal(text(one(r.root, 'total-market')), 'At Home Sotiyo: 92,500 ISK (sell orders there, the shortfall at Jita sell)');
  } finally { r.view.dispose(); }
  assert.equal(sr.subs.size, 0, 'leaving the step ends the listener');
});
// ---- M redraws in place -----------------------------------------------------------------------------------------------
test('Build or buy (F98 B): a market price event updates the M cells in place; the focused input keeps its focus and the plan is not called', async () => {
  nodeCover.b = { demand: 10000, stock: 2000 };
  const { r, ctl } = await marketRig({ live: true });
  try {
    await toBuild(r); await flush();
    await click(byT(r.root, 'group-expand')[0]!);
    const input = one(r.root, 'split-qty');
    assert.equal(r.root.contains(input), true, 'the split input is in the step before the event');
    input.focus();
    const m0 = byT(r.root, 'cost-buy-m')[0]!;
    assert.equal(text(m0), '…');
    const plans = planCalls(r).length;
    ctl.pending = false; ctl.fire(); await flush();
    assert.equal((document as unknown as { activeElement: unknown }).activeElement === input, true, 'the focus stays');
    assert.equal(r.root.contains(input), true, 'and the input is still in the step');
    assert.equal(byT(r.root, 'cost-buy-m')[0], m0, 'the M cell is the same node');
    assert.notEqual(text(m0), '…');
    assert.equal(planCalls(r).length, plans);
  } finally { delete nodeCover.b; r.view.dispose(); }
});

// ---- picker and market details ---------------------------------------------------------------------------------------------------------------
test('Build or buy (F98 nit 1): a structure market with no cell yet at the first draw reads "reading", not "—", then shows the value when its orders arrive', async () => {
  const sr = structureRig();
  sr.st.cell = undefined;
  const { r, at, exp } = await marketRig({ home: { ...SOTIYO_MARKET } as never, extra: { structures: sr.structures as never, roster: ROSTER } });
  try {
    await toBuild(r); await flush();
    const m0 = byT(r.root, 'cost-buy-m')[0]!;
    assert.equal(m0.getAttribute('data-s'), 'estimate', 'the reading state of a price cell');
    assert.equal(text(m0), '…');
    assert.equal(m0.getAttribute('title'), 'Reading Home Sotiyo');
    assert.match(text(one(r.root, 'total-market')), /^At Home Sotiyo: … \(reading\)$/);
    sr.st.cell = { structureId: SOTIYO_MARKET.structureId, typeId: 34, pending: false, state: 'ok', depth: { ladder: [{ price: 900n, qty: 7500n }], fetchedAt: at, expiresAt: exp, pages: 1 } };
    sr.fire(); await flush();
    assert.equal(byT(r.root, 'cost-buy-m')[0], m0, 'the M cell is refilled in place');
    assert.notEqual(m0.getAttribute('data-s'), 'estimate');
    assert.match(text(m0), /^[0-9]/);
  } finally { r.view.dispose(); }
});

test('Build or buy (F98 nit 1): a structure market that cannot be read (no character signed in) stays "—", not "reading"', async () => {
  const sr = structureRig();
  sr.st.cell = undefined;
  const { r } = await marketRig({ home: { ...SOTIYO_MARKET } as never, extra: { structures: sr.structures as never, roster: { list: () => [], refresh: async () => undefined } } });
  try {
    await toBuild(r); await flush();
    assert.notEqual(text(byT(r.root, 'cost-buy-m')[0]!), '…');
    assert.notEqual(byT(r.root, 'cost-buy-m')[0]!.getAttribute('data-s'), 'estimate');
  } finally { r.view.dispose(); }
});

/** The Build or buy step with a split input open on item b, the draft's Home a structure whose cells are not read yet (a banner can appear later). */
const focusRig = async () => {
  nodeCover.b = { demand: 10000, stock: 2000 };
  const sr = structureRig();
  sr.st.cell = undefined;
  const m = await marketRig({ home: { ...SOTIYO_MARKET } as never, live: true, extra: { structures: sr.structures as never, roster: ROSTER } });
  await toBuild(m.r); await flush();
  await click(byT(m.r.root, 'group-expand')[0]!);
  return { ...m, sr };
};

test('Build or buy (F98 nit 3): the full redraw when the Home read state changes keeps the focus and the caret of a split input', async () => {
  const { r, sr } = await focusRig();
  try {
    const input = one(r.root, 'split-qty');
    await type(r.root, 'split-qty', '1234');
    const typed = one(r.root, 'split-qty');
    typed.focus(); typed.setSelectionRange(1, 3);
    // The Home's read state changes to no_scope: the permission banner appears, so the control's nodes change and the step is drawn again.
    sr.st.cell = { structureId: SOTIYO_MARKET.structureId, typeId: 34, pending: false, state: 'no_scope' } as never;
    sr.fire(); await flush(); await flush();
    const again = one(r.root, 'split-qty');
    assert.equal(byT(r.root, 'mm-state').length > 0, true, 'the banner is the change that redrew the step');
    assert.equal(again === input || again === typed, false, 'the step was drawn again');
    assert.equal(doc.activeElement === again, true, 'the new input has the focus');
    assert.equal(`${again.selectionStart} ${again.selectionEnd}`, '1 3', 'and the caret');
  } finally { delete nodeCover.b; r.view.dispose(); }
});

test('Build or buy (F98 nit 4): the shortfall chip and its line change in place when my market\'s cells land; the row stays', async () => {
  nodeCover.b = { demand: 10000, stock: 2000 };
  try {
    const { r, ctl } = await marketRig({});
    ctl.stay.add(CARBIDE);
    try {
      await toBuild(r); await flush();
      for (const x of byT(r.root, 'group-expand')) await click(x);
      const row = itemsOf(r).find((x) => x.getAttribute('data-key') === 'b')!;
      const chip = byT(row, 'shortfall')[0]!;
      assert.equal(text(chip), '8,000 short');
      const other = itemsOf(r).find((x) => x.getAttribute('data-key') === 'c')!;
      ctl.qty.set(ENGINE, 3000n);
      ctl.fire(); await flush();
      assert.equal(itemsOf(r).find((x) => x.getAttribute('data-key') === 'b') === row, true, 'the row is the same node');
      assert.equal(itemsOf(r).find((x) => x.getAttribute('data-key') === 'c') === other, true, 'a row outside M is the same node');
      assert.equal(text(byT(row, 'shortfall')[0]!), '5,000 short', 'the chip text follows my market');
      assert.match(text(byT(r.root, 'shortfall-line')[0]!), /^5,000 of 8,000 not on the Home market/);
    } finally { r.view.dispose(); }
  } finally { delete nodeCover.b; }
});

test('Review (F98 nit 5): a stored market that is not a market draws no "undefined" in the old basis line', async () => {
  const a = rig({ profiles: [AZB, SOT] });
  await toBuild(a);
  const d = structuredClone(last(a));
  (d.input as Record<string, unknown>).priceBasis = { v: 1, side: 'market', hub: 'jita', market: { kind: 'station' } };
  const { r } = await marketRig({ draft: d });
  try {
    await openedAtReview(r);
    assert.equal(text(r.root).includes('undefined'), false);
    for (const x of byT(r.root, 'old-basis-line')) assert.equal(text(x).includes('undefined'), false);
  } finally { r.view.dispose(); }
});

// ---- old-basis-line names the stored basis, not the market picked now -------------------------------------------------
const oldBasisDraft = async (): Promise<WizardDraft> => {
  const a = rig({ profiles: [AZB, SOT] });
  await toBuild(a);
  const d = structuredClone(last(a));
  (d.input as Record<string, unknown>).priceBasis = { v: 1, side: 'market', hub: 'jita', market: { v: 1, kind: 'station', stationId: 60000001, systemId: 30000001, regionId: 10000001, name: 'Home' } };
  return d;
};
const openedAtReview = async (r: Awaited<ReturnType<typeof marketRig>>['r']): Promise<void> => {
  await r.view.ready;
  await click(one(r.root, 'draft-continue')); await flush();
  await next(r.root); await flush();
};

test('Review (F98 C4): the old basis line names the market the project was stored at while the store holds another', async () => {
  const { r, store } = await marketRig({ draft: await oldBasisDraft() });
  await store.setMarket({ v: 1, kind: 'station', stationId: 60000002, systemId: 30000002, regionId: 10000002, name: 'Amarr VIII' });
  try {
    await openedAtReview(r);
    assert.equal(text(one(r.root, 'old-basis-line')), 'This project was priced at Home; the new plan is priced at Jita sell.');
  } finally { r.view.dispose(); }
});

test('Review (F98 C4): the old basis line names the stored market when no market is stored now', async () => {
  const { r } = await marketRig({ noMarket: true, draft: await oldBasisDraft() });
  try {
    await openedAtReview(r);
    assert.equal(text(one(r.root, 'old-basis-line')), 'This project was priced at Home; the new plan is priced at Jita sell.');
  } finally { r.view.dispose(); }
});

test('Review (F98 C4): the old basis line names the stored hub of a buy basis, not the hub set now', async () => {
  const a = rig({ profiles: [AZB, SOT] });
  await toBuild(a);
  const d = structuredClone(last(a));
  (d.input as Record<string, unknown>).priceBasis = { v: 1, side: 'buy', hub: 'amarr' };
  const { r } = await marketRig({ draft: d });
  try {
    await openedAtReview(r);
    assert.equal(text(one(r.root, 'old-basis-line')), 'This project was priced at Amarr buy; the new plan is priced at Jita sell.');
  } finally { r.view.dispose(); }
});

test('inputOf always sends the split policy', () => {
  const c = { deps: { characters: [] }, s: newState() } as unknown as Parameters<typeof inputOf>[0];
  const targets = [{ typeId: AVATAR, quantity: 1 }] as unknown as Parameters<typeof inputOf>[1];
  assert.deepEqual(inputOf(c, targets).split, { thirtyDays: true, maxProductionLimit: true });
  assert.deepEqual(inputOf(c, targets, new Set(['x'])).split, { thirtyDays: true, maxProductionLimit: true });
});

test('Build or buy totals equal the decided plan', async () => {
  dropUnder.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    const g1 = (): El => byT(r.root, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'g1')!;
    await click(tags(g1(), 'button')[1]!);
    await flush();
    const decided = planCalls(r).filter((p) => JSON.stringify(p.decisions) === JSON.stringify({ b: { choice: 'buy', decidedBy: 'user' } }));
    assert.ok(decided.length > 0, 'the table drew from the plan with the Buy decided');
    // The decided plan builds Hull assembly (150000 hundredths) only: b is bought and c is below it.
    const titles = byT(r.root, 'cost-build').map((x) => x.getAttribute('title'));
    assert.deepEqual(titles, [null, null, '1,500.00 ISK'], 'the bought node and the node below it add nothing to Build cost');
    // The node below the bought one stays a row, marked and not counted; toggling b back to Build counts it again.
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g0')!);
    const cRow = (): El => byT(r.root, 'decision-item').find((x) => x.getAttribute('data-key') === 'c')!;
    assert.ok(cRow().hasClass('in-dim'), 'the child row is greyed');
    assert.equal(byT(cRow(), 'cost-build')[0]!.getAttribute('title'), null);
    await click(tags(g1(), 'button')[0]!);
    await flush();
    assert.deepEqual(byT(r.root, 'cost-build').map((x) => ownTitle(x)), ['100.00 ISK', '100.00 ISK', '400.00 ISK', '1,500.00 ISK'], 'back to Build, the rows count again');
    assert.equal(cRow().hasClass('in-dim'), false);
  } finally { dropUnder.on = false; }
});

// ---- The engine names a bought leaf by `<typeId>:0` and gives its build key as `rebuildKey` -----------------------
test('Build or buy (engine-shaped leaf): Buy, then Build again: the bought row and its group keep their toggle and the decision leaves the next request', async () => {
  extraComp.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await click(tags(gToggle(r, 'g1'), 'button')[1]!);
    assert.equal(JSON.stringify(Object.keys(last(r).input.decisions as object)), JSON.stringify(['b', 'b2']));
    assert.equal(gToggle(r, 'g1').getAttribute('data-state'), null, 'the group reads Buy, not mixed');
    assert.deepEqual(tags(gToggle(r, 'g1'), 'button').map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    const rowToggle = (key: string): El => byT(itemsOf(r).find((x) => x.getAttribute('data-key') === key)!, 'decision-toggle')[0]!;
    assert.deepEqual(itemsOf(r).map((x) => x.getAttribute('data-key')), ['b', 'b2'], 'the bought rows are real rows under their build key');
    assert.deepEqual(tags(rowToggle('b'), 'button').map((b) => b.getAttribute('aria-pressed')), ['false', 'true'], 'Buy pressed on the bought row');
    await click(tags(rowToggle('b'), 'button')[0]!);
    assert.equal(JSON.stringify(Object.keys(last(r).input.decisions as object)), JSON.stringify(['b2']), 'one Build click takes b back');
    await click(tags(gToggle(r, 'g1'), 'button')[0]!);
    assert.equal(last(r).input.decisions, undefined, 'Build for the group takes every decision back');
    assert.equal(byT(r.root, 'decision-toggle').filter((x) => x.getAttribute('data-id') === 'g1').length, 1, 'the group toggle stays');
  } finally { extraComp.on = false; }
});

test('Build or buy (engine-shaped leaf): a draft that holds a Buy draws the row with Buy pressed, not as a row below a bought node', async () => {
  extraComp.on = true;
  try {
    const storage = new FakeStorage();
    const a = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
    await toBuild(a);
    await click(tags(gToggle(a, 'g1'), 'button')[1]!);
    await flush();
    const b = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
    await b.view.ready;
    await click(one(b.root, 'draft-continue'));
    await flush();
    assert.deepEqual(Object.keys(last(b).input.decisions as object).sort(), ['b', 'b2']);
    await click(byT(b.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    const row = byT(b.root, 'decision-item').find((x) => x.getAttribute('data-key') === 'b')!;
    assert.deepEqual(tags(byT(row, 'decision-toggle')[0]!, 'button').map((x) => x.getAttribute('aria-pressed')), ['false', 'true']);
    assert.deepEqual(tags(gToggle(b, 'g1'), 'button').map((x) => x.getAttribute('aria-pressed')), ['false', 'true']);
  } finally { extraComp.on = false; }
});

test('Build or buy (engine-shaped leaf): Days added for a bought group is the engine difference, not +0 d', async () => {
  const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300)] });
  await toBuild(r);
  assert.deepEqual(byT(r.root, 'days-added').map(text), ['1 d', '2 d', '3 d']);
  await click(tags(gToggle(r, 'g1'), 'button')[1]!);
  await flush();
  const rows = byT(r.root, 'decision-row');
  const fin = text(byT(rows[1]!, 'finish-effect')[0]!);
  assert.equal(/^Finish [+−-]?\d+(\.\d+)? d if (built|bought)$/.test(fin) || fin === '', true, `the engine finish difference stays a finish effect (${fin})`);
  assert.equal(fin.includes('+0'), false);
  assert.equal(byT(rows[1]!, 'decision-toggle').length, 1);
});

// ---- ghost rows, toggle focus, stale base -------------------------------------------------------------------------
test('Build or buy (F4): a row below a bought node has no split control, no Time view panel, no no-price line and no buy figures', async () => {
  dropUnder.on = true;
  try {
    for (const noPrice of [false, true]) {
      if (noPrice) nodeCover.c = { demand: 100, stock: 0, buyCost: null };
      try {
        const r = rig({ profiles: [AZB, SOT] });
        await toBuild(r);
        await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g0')!);
        const cRow = (): El => byT(r.root, 'decision-item').find((x) => x.getAttribute('data-key') === 'c')!;
        const has = (): { split: number; noprice: number; buy: number; chip: number } => ({
          split: byT(r.root, 'split-qty').length, noprice: byT(r.root, 'noprice-line').length,
          buy: byT(cRow(), 'cost-buy').length, chip: byT(cRow(), 'shortfall').length,
        });
        const before = has();
        assert.equal(before.split, noPrice ? 0 : 1, 'built: the split control shows where a price exists');
        assert.equal(before.noprice, noPrice ? 1 : 0, 'built: the no-price line shows where there is no price');
        assert.equal(before.buy, 1, 'built: the buy cell has its figures');
        const g1 = byT(r.root, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'g1')!;
        await click(tags(g1, 'button')[1]!);
        await flush();
        assert.ok(cRow().hasClass('in-dim'), 'c is a ghost under the bought b');
        assert.deepEqual(has(), { split: 0, noprice: 0, buy: 1, chip: 0 }, 'the ghost row carries none of them');
        assert.deepEqual(byT(cRow(), 'cost-buy').map(text), ['—'], 'the ghost row shows a dash in the buy cell and no figure');
        r.view.dispose();
      } finally { delete nodeCover.c; }
    }
  } finally { dropUnder.on = false; }
});

test('Build or buy (F3): the focus stays on the Build or Buy toggle of the same row after the redraw', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  await toBuild(r);
  await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
  const rowToggle = (key: string): El => byT(itemsOf(r).find((x) => x.getAttribute('data-key') === key)!, 'decision-toggle')[0]!;
  const old = tags(rowToggle('b'), 'button')[1]!;
  doc.activeElement = null;
  old.focus();
  await click(old);
  await sleep(20); await flush();
  const now = tags(rowToggle('b'), 'button')[1]!;
  assert.notEqual(now, old, 'the table was drawn again');
  assert.equal(doc.activeElement === now, true, 'the focus is on the Buy button of row b');
  // The group's own toggle too.
  const gOld = tags(gToggle(r, 'g1'), 'button')[0]!;
  gOld.focus();
  await click(gOld);
  await sleep(20); await flush();
  assert.equal(doc.activeElement === tags(gToggle(r, 'g1'), 'button')[0]!, true, 'the focus is on the Build button of the group');
  r.view.dispose();
});

test('Build or buy (F5): a Buy pruned for a certain no-sell-orders item draws the base plan again from the pruned decisions', async () => {
  dropUnder.on = true;
  try {
    const storage = new FakeStorage();
    const a = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
    await toBuild(a);
    await click(tags(gToggle(a, 'g1'), 'button')[1]!);
    await flush();
    nodeCover.b = { demand: 100, stock: 0, buyCost: null };
    const at = '2026-12-04T11:59:00Z';
    const empty = { typeId: ENGINE, state: 'depth', pending: false, depth: { ladder: [], buyLadder: [], fetchedAt: at, expiresAt: '2026-12-04T13:00:00Z', pages: 1 } } as unknown as PriceCell;
    const prices = { request: async () => undefined, cell: (t: number) => (t === ENGINE ? empty : est(t, 1300)), requestMarket: async () => undefined, marketCell: () => undefined, on: () => () => undefined } as unknown as WizardDeps['prices'];
    const b = rig({ profiles: [AZB, SOT], store: await Store.open(storage), extra: { prices, repriceMs: 10_000 } });
    await b.view.ready;
    await click(one(b.root, 'draft-continue'));
    await flush();
    const n0 = planCalls(b).length;
    await click(byT(b.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g0')!);
    await sleep(40); await flush();
    assert.equal(last(b).input.decisions, undefined, 'the Buy for b is gone');
    // The pruned plan is the cached all-build plan, so the redraw costs no new plan call; what shows it is the row below.
    assert.ok(planCalls(b).length >= n0);
    const cRow = byT(b.root, 'decision-item').find((x) => x.getAttribute('data-key') === 'c')!;
    assert.equal(cRow.hasClass('in-dim'), false, 'c is no longer drawn below a bought node: the base plan follows the pruned decisions');
    b.view.dispose();
  } finally { dropUnder.on = false; delete nodeCover.b; }
});

// ---- exact group totals (what a built row takes of another row of its group is counted once) -----------------------
/** Group "Capital components" holds the engine node `b` (ENGINE) and the bulk node `bp0`; `bp0`'s job takes the given inputs. */
const groupTotals = async (setup: { a: { demand: number; stock?: number; buildCost: number; buyCost: number }; b: { demand: number; stock?: number; buildCost: number; buyCost: number }; takes: Array<{ typeId: number; quantity: number }>; parent?: number }, act?: (r: ReturnType<typeof rig>) => Promise<void>, prices: PriceCell[] = [est(ENGINE, 1300)]): Promise<{ build: string | null; buy: string | null; r: ReturnType<typeof rig> }> => {
  tailNodes.push({ key: 'bp0', typeId: 21013, kind: 'manufacturing', activity: 1, depth: 1, stage: 'capital-components', buildCost: 1, buyCost: 1 });
  tailJobs.push({ id: 'bp0', typeId: 21013, activity: 1 });
  nodeCover.b = { stock: 0, ...setup.a };
  nodeCover.bp0 = { stock: 0, ...setup.b };
  jobInputs.bp0 = setup.takes;
  if (setup.parent !== undefined) jobInputs.a = [{ typeId: ENGINE, quantity: setup.parent }];
  const r = rig({ profiles: [AZB, SOT], prices });
  await toBuild(r);
  if (act !== undefined) await act(r);
  const row = byT(r.root, 'decision-row').find((x) => text(x).includes('Capital components'))!;
  const bt = ownTitle(byT(row, 'cost-build')[0]!) ?? '';
  // With no job fee the title reads Jobs 0 · Materials X, and X is the exact total.
  return { build: /^Jobs 0\.00 ISK · Materials (.+?)( · |$)/.exec(bt)?.[1] ?? bt, buy: ownTitle(byT(row, 'cost-buy')[0]!), r };
};
const resetTotals = (): void => { dropBelow.when = null; dropBelow.keys = []; planHook.fn = null; tailNodes.length = 0; tailJobs.length = 0; for (const k of Object.keys(nodeCover)) delete nodeCover[k]; for (const k of Object.keys(jobInputs)) delete jobInputs[k]; };

test('Build or buy (fix C, T-a): a child that is itself a row is not counted twice in the group Build total, nor bought in the Buy total', async () => {
  try {
    const t = await groupTotals({ a: { demand: 100, buildCost: 1001, buyCost: 900 }, b: { demand: 10, buildCost: 1501, buyCost: 2000 }, takes: [{ typeId: ENGINE, quantity: 100 }] });
    assert.equal(t.build, '15.01 ISK', 'A is inside B: 1001 + 1501 - 1001');
    assert.equal(t.buy, 'Jita sell: 20.00 ISK', 'B is bought, A is not: 0 + 2000');
    t.r.view.dispose();
  } finally { resetTotals(); }
});

test('Build or buy (fix C, T-b): the part of a child another row takes leaves the Build total pro rata; a bought child shows what the plan pays for all of it', async () => {
  try {
    const t = await groupTotals({ a: { demand: 100, buildCost: 1001, buyCost: 900 }, b: { demand: 10, buildCost: 1101, buyCost: 2000 }, takes: [{ typeId: ENGINE, quantity: 60 }], parent: 40 }, async (r) => {
      await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    });
    assert.equal(t.build, '15.01 ISK', '1001 + 1101 - HalfUp(1001 * 60 / 100) = 2102 - 601');
    t.r.view.dispose();
    resetTotals();
    const u = await groupTotals({ a: { demand: 100, buildCost: 1001, buyCost: 900 }, b: { demand: 10, buildCost: 1101, buyCost: 2000 }, takes: [{ typeId: ENGINE, quantity: 60 }], parent: 40 }, async (r) => {
      await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
      const rowA = itemsOf(r).find((x) => x.getAttribute('data-key') === 'b')!;
      await click(tags(byT(rowA, 'decision-toggle')[0]!, 'button')[1]!);
      await flush();
    });
    const rowA = itemsOf(u.r).find((x) => x.getAttribute('data-key') === 'b')!;
    assert.equal(ownTitle(byT(rowA, 'cost-buy')[0]!), 'Jita sell: 9.00 ISK', 'A is bought: all its 100 units at the plan\'s buy cost, also the 60 that B is made from');
    u.r.view.dispose();
  } finally { resetTotals(); }
});

test('Build or buy (fix C, T-c): the pro rata share rounds half up, once per pair', async () => {
  try {
    const down = await groupTotals({ a: { demand: 3, buildCost: 1000, buyCost: 900 }, b: { demand: 10, buildCost: 5000, buyCost: 7000 }, takes: [{ typeId: ENGINE, quantity: 1 }] });
    assert.equal(down.build, '56.67 ISK', '6000 - 333 (1000 / 3 = 333.33 rounds down)');
    down.r.view.dispose();
    resetTotals();
    const half = await groupTotals({ a: { demand: 2, buildCost: 1001, buyCost: 900 }, b: { demand: 10, buildCost: 5000, buyCost: 7000 }, takes: [{ typeId: ENGINE, quantity: 1 }] });
    assert.equal(half.build, '55.00 ISK', '6001 - 501 (1001 / 2 = 500.5 rounds up)');
    half.r.view.dispose();
  } finally { resetTotals(); }
});

// ---- ghost rows stay out of every group total and subline; test strength for the group Build total ------------------
const buyBp0 = async (r: ReturnType<typeof rig>): Promise<void> => {
  await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
  const rowB = itemsOf(r).find((x) => x.getAttribute('data-key') === 'bp0')!;
  await click(tags(byT(rowB, 'decision-toggle')[0]!, 'button')[1]!);
  await flush();
};

test('Build or buy (fix D): a row below a bought node adds nothing to the group Buy header', async () => {
  try {
    dropBelow.when = 'bp0'; dropBelow.keys = ['b'];
    const t = await groupTotals({ a: { demand: 100, buildCost: 1001, buyCost: 900 }, b: { demand: 10, buildCost: 1501, buyCost: 2000 }, takes: [{ typeId: ENGINE, quantity: 100 }] }, buyBp0);
    assert.equal(t.buy, 'Jita sell: 20.00 ISK', 'only the bought row counts; A below it has no buy line');
    t.r.view.dispose();
  } finally { resetTotals(); }
});

test('Build or buy (fix D): a group whose rows all sit below a bought node shows no buy figure; its no-buy-orders subline does not count them', async () => {
  dropUnder.on = true;
  try {
    const at = '2026-12-04T11:59:00Z', exp = '2026-12-04T13:00:00Z';
    const noBid = { typeId: CARBIDE, state: 'depth', pending: false, depth: { ladder: [{ price: 1300n, qty: 100000n }], fetchedAt: at, expiresAt: exp, pages: 1 } } as unknown as PriceCell;
    const bid = (t: number): PriceCell => ({ typeId: t, state: 'depth', pending: false, depth: { ladder: [{ price: 1300n, qty: 100000n }], buyLadder: [{ price: 1200n, qty: 100000n }], fetchedAt: at, expiresAt: exp, pages: 1 } }) as unknown as PriceCell;
    const prices = { request: async () => undefined, cell: (t: number) => (t === CARBIDE ? noBid : bid(t)), requestMarket: async () => undefined, marketCell: () => undefined, on: () => () => undefined } as unknown as WizardDeps['prices'];
    const r = rig({ profiles: [AZB, SOT], extra: { prices } });
    await toBuild(r);
    const g0 = (): El => byT(r.root, 'decision-row').find((x) => x.getAttribute('data-id') === 'd0')!;
    assert.equal(byT(r.root, 'basis-fallback').length > 0, true, 'built: Carbide has no buy orders and the note says so');
    await click(tags(gToggle(r, 'g1'), 'button')[1]!);
    await flush();
    assert.equal(text(byT(g0(), 'cost-buy')[0]!), '—', 'c is below the bought b: nothing is bought in this group');
    assert.equal(byT(r.root, 'basis-fallback').length, 0, 'and its type is not counted as lacking buy orders');
    r.view.dispose();
  } finally { dropUnder.on = false; }
});

test('Build or buy (fix D): a row below a bought node with part stock has no partial line', async () => {
  dropUnder.on = true;
  nodeCover.c = { demand: 100, stock: 40 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g0')!);
    assert.equal(byT(r.root, 'partial-line').length, 1, 'built: the line shows');
    await click(tags(gToggle(r, 'g1'), 'button')[1]!);
    await flush();
    assert.ok(itemsOf(r).find((x) => x.getAttribute('data-key') === 'c')!.hasClass('in-dim'), 'c is a ghost');
    assert.equal(byT(r.root, 'partial-line').length, 0, 'a ghost row says nothing of its stock');
    r.view.dispose();
  } finally { dropUnder.on = false; delete nodeCover.c; }
});

test('Build or buy (fix D): the quantities a job takes are summed exactly past 2^53', async () => {
  try {
    // 9007199254740991 + 2 is 9007199254740993 exactly; as a Number it would round to ...992.
    const t = await groupTotals({ a: { demand: 9007199254740991, buildCost: 9007199254740991, buyCost: 900 }, b: { demand: 10, buildCost: 1000, buyCost: 2000 }, takes: [{ typeId: ENGINE, quantity: 9007199254740991 }, { typeId: ENGINE, quantity: 2 }] });
    assert.equal(t.build, '9.98 ISK', 'A + B - HalfUp(A * 9007199254740993 / A) = 991 + 1000 - 993 in the low digits (a Number sum would give 9.99)');
    t.r.view.dispose();
  } finally { resetTotals(); }
});

test('Build or buy (fix D, mutant a): the pro rata share divides by the gross demand, not the demand left after stock', async () => {
  try {
    const t = await groupTotals({ a: { demand: 100, stock: 40, buildCost: 1000, buyCost: 900 }, b: { demand: 10, buildCost: 5000, buyCost: 7000 }, takes: [{ typeId: ENGINE, quantity: 30 }] });
    assert.equal(t.build, '57.00 ISK', '6000 - HalfUp(1000 * 30 / 100); over 60 it would be 55.00');
    t.r.view.dispose();
  } finally { resetTotals(); }
});

test('Build or buy (fix D, mutant b): the share rounds once per consumer and input, not per unit or job', async () => {
  try {
    const t = await groupTotals({ a: { demand: 3, buildCost: 1000, buyCost: 900 }, b: { demand: 10, buildCost: 5000, buyCost: 7000 }, takes: [{ typeId: ENGINE, quantity: 1 }, { typeId: ENGINE, quantity: 1 }] });
    assert.equal(t.build, '53.33 ISK', '6000 - HalfUp(1000 * 2 / 3) = 6000 - 667; rounded per job it would be 6000 - 666');
    t.r.view.dispose();
  } finally { resetTotals(); }
});

test('Build or buy (fix D, mutant c): a Buy the engine did not apply (unpriced) leaves the row built in the Build header', async () => {
  try {
    planHook.fn = async (p) => {
      const bare = (p.decisions as { bp0?: unknown } | undefined)?.bp0 !== undefined;
      if (bare) nodeCover.bp0!.buyCost = null;
      planGate.warnings = bare ? [{ code: 'price_missing', typeId: 21013, severity: 'blocking', detail: 'no market price' }] : [];
    };
    const t = await groupTotals({ a: { demand: 100, buildCost: 1001, buyCost: 900 }, b: { demand: 10, buildCost: 1501, buyCost: 2000 }, takes: [{ typeId: ENGINE, quantity: 100 }] }, buyBp0);
    assert.equal(last(t.r).input.decisions !== undefined, true, 'the Buy is kept in the draft');
    assert.equal(t.build, '15.01 ISK', 'B still counts as built: 1001 + 1501 - 1001');
    t.r.view.dispose();
  } finally { resetTotals(); }
});

// ---- ghost rows feed no group figure (top of book chip, Stock cell) and show no From stock chip -----------------------
test('Build or buy (fix E, 1): a ghost type with an estimate price puts no top of book chip on its group', async () => {
  try {
    dropBelow.when = 'bp0'; dropBelow.keys = ['b'];
    const t = await groupTotals({ a: { demand: 100, buildCost: 1001, buyCost: 900 }, b: { demand: 10, buildCost: 1501, buyCost: 2000 }, takes: [{ typeId: ENGINE, quantity: 100 }] });
    const row = (): El => byT(t.r.root, 'decision-row').find((x) => text(x).includes('Capital components'))!;
    assert.equal(byT(row(), 'depth-fallback').length, 1, 'built: the estimate-only Engine price is a floor on its row');
    await buyBp0(t.r);
    assert.equal(byT(row(), 'depth-fallback').length, 0, 'the Engine row sits below the bought node: its floor is not the group');
    t.r.view.dispose();
  } finally { resetTotals(); }
});

test('Build or buy (fix E, 2): a ghost row\'s stock does not count in its group\'s Stock cell; a group of ghosts only shows none', async () => {
  try {
    dropBelow.when = 'bp0'; dropBelow.keys = ['b'];
    const t = await groupTotals({ a: { demand: 50, stock: 50, buildCost: 1001, buyCost: 900 }, b: { demand: 100, buildCost: 1501, buyCost: 2000 }, takes: [{ typeId: ENGINE, quantity: 100 }] });
    const row = (): El => byT(t.r.root, 'decision-row').find((x) => text(x).includes('Capital components'))!;
    assert.match(text(byT(row(), 'stock-cover')[0]!), /^50 of 150/, 'built: both rows count');
    await buyBp0(t.r);
    const s = byT(row(), 'stock-cover')[0]!;
    assert.equal(text(s), '—', 'only the bought row counts: no stock');
    assert.equal(s.getAttribute('data-s'), 'none');
    t.r.view.dispose();
  } finally { resetTotals(); }
  try {
    // Part stock on the bought row: the need is its own, not the ghost's added.
    dropBelow.when = 'bp0'; dropBelow.keys = ['b'];
    const t = await groupTotals({ a: { demand: 50, stock: 50, buildCost: 1001, buyCost: 900 }, b: { demand: 100, stock: 40, buildCost: 1501, buyCost: 2000 }, takes: [{ typeId: ENGINE, quantity: 100 }] }, buyBp0);
    const row = byT(t.r.root, 'decision-row').find((x) => text(x).includes('Capital components'))!;
    assert.equal(text(byT(row, 'stock-cover')[0]!), '40 of 100', 'the ghost adds neither its stock nor its demand');
    t.r.view.dispose();
  } finally { resetTotals(); }
  dropUnder.on = true;
  nodeCover.c = { demand: 100, stock: 100 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    const g0 = (): El => byT(r.root, 'decision-row').find((x) => x.getAttribute('data-id') === 'd0')!;
    assert.equal(text(byT(g0(), 'stock-cover')[0]!), 'From stock', 'built: the stock covers c');
    await click(tags(gToggle(r, 'g1'), 'button')[1]!);
    await flush();
    const s = byT(g0(), 'stock-cover')[0]!;
    assert.equal(text(s), '—', 'c is a ghost: the group has no stock of its own');
    assert.equal(s.getAttribute('data-s'), 'none');
    assert.equal(byT(g0(), 'decision-toggle').length, 0, 'and still nothing to decide');
    r.view.dispose();
  } finally { dropUnder.on = false; delete nodeCover.c; }
});

test('Build or buy (fix E, 3): a ghost row of an open group shows no From stock chip', async () => {
  dropUnder.on = true;
  nodeCover.c = { demand: 100, stock: 100 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g0')!);
    const rowC = (): El => itemsOf(r).find((x) => x.getAttribute('data-key') === 'c')!;
    assert.equal(byT(rowC(), 'from-stock-chip').length, 1, 'built: the stock covers c');
    await click(tags(gToggle(r, 'g1'), 'button')[1]!);
    await flush();
    assert.ok(rowC().hasClass('in-dim'), 'c is a ghost');
    assert.equal(byT(rowC(), 'from-stock-chip').length, 0, 'a ghost row says nothing of its stock');
    r.view.dispose();
  } finally { dropUnder.on = false; delete nodeCover.c; }
});

// "Your stock covers" counts only the stock the plan uses; a ghost (an input below a bought item) is not in it.
const stockLine = (r: ReturnType<typeof rig>): string => text(one(r.root, 'you-pay')).match(/Your stock covers .*? of it \(counted free\)/)?.[0] ?? 'NO LINE';
test('Your stock covers (B1): the stock of an input below a bought item is not counted; Build again brings it back', async () => {
  dropUnder.on = true;
  nodeCover.c = { demand: 100, stock: 100, buyCost: 0, buildCost: 0 };
  try {
    const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300), est(ENGINE, 70000)] });
    await toBuild(r);
    assert.match(stockLine(r), /Your stock covers 1,300 ISK of it/, 'built: c is used');
    await click(tags(gToggle(r, 'g1'), 'button')[1]!);
    await flush();
    assert.equal(stockLine(r), 'NO LINE', 'b is bought: c is a ghost, its stock is not used');
    await click(tags(gToggle(r, 'g1'), 'button')[0]!);
    await flush();
    assert.match(stockLine(r), /Your stock covers 1,300 ISK of it/, 'built again: the line is back');
    r.view.dispose();
  } finally { dropUnder.on = false; delete nodeCover.c; }
});

test('Your stock covers (B1): with a second, used stock only that one counts, and an unpriced ghost does not hide it', async () => {
  dropUnder.on = true;
  nodeCover.c = { demand: 100, stock: 100, buyCost: 0, buildCost: 0 };
  nodeCover.d = { demand: 100, stock: 40 };
  try {
    // Carbide (the ghost once b is bought) has no price at all here.
    const r = rig({ profiles: [AZB, SOT], prices: [est(34, 500), est(ENGINE, 70000)] });
    await toBuild(r);
    await click(tags(gToggle(r, 'g1'), 'button')[1]!);
    await flush();
    assert.match(stockLine(r), /Your stock covers 200 ISK of it/, '40 Tritanium at 5.00; the ghost Carbide neither adds nor hides');
    r.view.dispose();
  } finally { dropUnder.on = false; delete nodeCover.c; delete nodeCover.d; }
});

// ---- longest job per project ----
const withRuns = async (nodes: typeof runModel.nodes, f: () => Promise<void>, over = 0, jobLimitAt: number | null = null): Promise<void> => {
  runModel.nodes = nodes; runModel.over = over; runModel.jobLimitAt = jobLimitAt;
  try { await f(); } finally { runModel.nodes = []; runModel.over = 0; runModel.jobLimitAt = null; }
};
const BIG = [{ key: '9999:1', typeId: AVATAR, activity: 1, runs: 100, sec: 36000 }];
const ljPlans = (r: ReturnType<typeof rig>): Array<{ splits?: Record<string, { maxRuns?: number }> }> => r.cl.calls.filter((c) => c.op === 'plan').map((c) => c.p as never);
// The pace row's Longest job presets, in LJ order: 0 = 30 days ... 4 = 1 day. The row sits in the m1 view (ui/m1.ts).
const optBy = (r: ReturnType<typeof rig>, id: number): El => byT(r.root, 'maxjob-pick')[id]!;
/** Type hours into the pace row's Custom field and commit it. */

test('Longest job: a preset re-plans with splits, shows the change line, Undo restores, Reset goes back to 30 days', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [SOT] });
    await toBuild(r);
    assert.equal(ljPlans(r).at(-1)!.splits, undefined, 'one pass at 30 days sends no splits');
    await click(optBy(r, 2));
    assert.equal(ljPlans(r).at(-1)!.splits?.['9999:1']?.maxRuns, 16);
    assert.match(text(one(r.root, 'change-line')), /Longest job: 30 days → 7 days/);
    assert.equal(last(r).assume?.longestJobS, 7 * 86400);
    await click(one(r.root, 'change-undo'));
    assert.equal(last(r).assume?.longestJobS, 2592000);
    await click(optBy(r, 3));
    await click(one(r.root, 'change-reset'));
    await sleep(20); await flush();
    assert.equal(last(r).assume?.longestJobS ?? 2592000, 2592000);
    r.view.dispose();
  });
});



test('Longest job: the engine refusing the cap keeps the old cap and shows the alert', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [SOT] });
    await toBuild(r);
    runModel.jobLimitAt = 5;
    await click(optBy(r, 3));
    assert.equal(last(r).assume?.longestJobS ?? 2592000, 2592000);
    assert.ok(byT(r.root, 'assume-capjobs').length === 1, 'alert shown');
    r.view.dispose();
  });
});

test('Longest job: a run longer than the cap says so and offers no further split', async () => {
  await withRuns([{ key: '9999:1', typeId: AVATAR, activity: 1, runs: 2, sec: 20 * 86400 }], async () => {
    const r = rig({ profiles: [SOT] });
    await toBuild(r);
    await click(optBy(r, 2));
    assert.equal(byT(r.root, 'assume-overcap').length, 1);
    r.view.dispose();
  });
});

test('Longest job: each evaluation adds at most two later passes to its pass-1 calls', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [SOT] });
    await toBuild(r);
    const before = ljPlans(r).length;
    await click(optBy(r, 3));
    const fresh = ljPlans(r).slice(before);
    const withSplits = fresh.filter((p) => p.splits !== undefined).length;
    const without = fresh.length - withSplits;
    assert.ok(without >= 1);
    assert.ok(withSplits >= 1 && withSplits <= 2 * without, `with ${withSplits} without ${without}`);
    r.view.dispose();
  }, 100000);
});

test('Longest job: every part of the basis misses the plan cache', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [SOT] });
    await toBuild(r);
    const n0 = ljPlans(r).length;
    await click(optBy(r, 1));
    assert.ok(ljPlans(r).length > n0, 'cap change misses the cache');
    r.view.dispose();
  });
});

/** Holds the first Plan call the hook sees until `release()`; the engine answers the later ones at once. */
const holdFirstPlan = (): { release: () => void; held: () => boolean } => {
  let open!: () => void, taken = false;
  const gate = new Promise<void>((res) => { open = res; });
  planHook.fn = async () => { if (taken) return; taken = true; await gate; };
  return { release: () => open(), held: () => taken };
};
const g1Buy = async (r: ReturnType<typeof rig>): Promise<void> => { await click(tags(gToggle(r, 'g1'), 'button')[1]!); };
const paneBusy = (r: ReturnType<typeof rig>): string | null => cls(r.root, 'in-m1')[0]!.getAttribute('aria-busy');

test('Longest job: a re-plan that a decision overtakes still settles the panel, the cap and the change line', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [AZB, SOT] });
    try {
      await toBuild(r);
      const hold = holdFirstPlan();
      byT(r.root, 'maxjob-pick')[2]!.fire('click', {});
      await flush();
      assert.ok(hold.held(), 'the cap plan is held in the engine');
      assert.equal(paneBusy(r), 'true');
      await g1Buy(r);
      await sleep(10); await flush();
      hold.release();
      await sleep(10); await flush();
      assert.equal(paneBusy(r), null, 'the panel is not busy');
      assert.equal(last(r).assume?.longestJobS, 7 * 86400, 'the new cap is kept');
      // both changes are counted, in the order they were made: the Buy came after the cap, so the line names the Buy.
      assert.match(text(one(r.root, 'change-line')), /: Buy · .*Undo2 changes/);
      const lastSplits = ljPlans(r).at(-1)!.splits;
      assert.ok(lastSplits !== undefined && '9999:1' in lastSplits, 'the last plan carries the splits');
      assert.equal(lastSplits['9999:1']!.maxRuns, 16, 'and the last draw reads the new cap');
      await click(optBy(r, 3));
      assert.equal(last(r).assume?.longestJobS, 86400 * 3, 'a later preset works');
    } finally { planHook.fn = null; r.view.dispose(); }
  });
});

test('IND-074 m1: a Longest job press queued behind a change in flight, then a Buy: the Buy is the newer change, and Undo takes it back first', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [AZB, SOT] });
    try {
      await toBuild(r);
      const hold = holdFirstPlan();
      byT(r.root, 'maxjob-pick')[2]!.fire('click', {}); // 7 d, in flight
      await flush();
      assert.ok(hold.held(), 'the first cap plan is held in the engine');
      optBy(r, 3).fire('click', {}); // 3 d: queued behind the change in flight
      await flush();
      await g1Buy(r); // made after the queued press
      await sleep(10); await flush();
      hold.release();
      await sleep(80); await flush(); await flush();
      assert.equal(last(r).assume?.longestJobS, 3 * 86400, 'the queued press ran');
      assert.match(text(one(r.root, 'change-line')), /: Buy · .*Undo3 changes/, 'the Buy, pressed last, is the newest of three changes');
      await click(one(r.root, 'change-undo'));
      await sleep(80); await flush(); await flush();
      assert.equal(Object.keys(last(r).input.decisions ?? {}).length, 0, 'the first Undo took back the Buy');
      assert.equal(last(r).assume?.longestJobS, 3 * 86400, 'and kept the cap');
      assert.match(text(one(r.root, 'change-line')), /^Longest job: 7 days → 3 days · .*Undo2 changes/, 'the queued press is next');
    } finally { planHook.fn = null; r.view.dispose(); }
  });
});

test('IND-073 m1: a Longest job change made while a Buy waits for its re-plan is the newer change: Undo reverts the cap, then the Buy', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [AZB, SOT], debounceMs: 80 });
    try {
      await toBuild(r);
      const rest = text(one(r.root, 'you-pay'));
      tags(gToggle(r, 'g1'), 'button')[1]!.fire('click', {}); // Buy: its re-plan waits for the debounce
      await flush();
      byT(r.root, 'maxjob-pick')[2]!.fire('click', {}); // then the cap, inside the debounce: its plan carries the Buy and lands first
      await sleep(200); await flush();
      const was = wasIn(r.root, 'you-pay');
      assert.match(was, /^was /, `both changes moved the plan: ${text(one(r.root, 'you-pay'))} (at rest ${rest})`);
      assert.ok(rest.includes(was.slice(4)), '"was" is the plan before the first change');
      assert.match(text(one(r.root, 'change-line')), /^Longest job: 30 days → 7 days · .*Undo2 changes/, 'the cap was made last, so it is the change named');
      assert.match(text(one(r.root, 'change-line')), /· jobs 2 → 8(?: · |Undo)/, 'its own figures start from the plan with the Buy (2 jobs), not the plan before the Buy (4 jobs)');
      await click(one(r.root, 'change-undo'));
      await sleep(200); await flush();
      assert.equal(last(r).assume?.longestJobS ?? 2592000, 2592000, 'the first Undo put the cap back');
      assert.ok(Object.keys(last(r).input.decisions ?? {}).length > 0, 'and kept the Buy');
      assert.match(text(one(r.root, 'change-line')), /: Buy · .*Undo1 change/, 'the Buy is the one change left');
      assert.equal(wasIn(r.root, 'you-pay'), was, '"was" stays at the plan before the first change');
      await click(one(r.root, 'change-undo'));
      await sleep(200); await flush();
      assert.equal(Object.keys(last(r).input.decisions ?? {}).length, 0, 'the second Undo put the Buy back');
      assert.equal(wasIn(r.root, 'you-pay'), '', 'at rest: no "was"');
    } finally { r.view.dispose(); }
  });
});

test('IND-074 m1: a Buy, then a hand Build of the same row, then a Longest job change inside the debounce: three changes in the order made', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [AZB, SOT], debounceMs: 80 });
    try {
      await toBuild(r);
      await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
      const toggleB = (): El => byT(itemsOf(r).find((x) => x.getAttribute('data-key') === 'b')!, 'decision-toggle')[0]!;
      tags(toggleB(), 'button')[1]!.fire('click', {}); // Buy b
      await sleep(200); await flush();
      assert.match(text(one(r.root, 'change-line')), /: Buy · .*Undo1 change/, 'the Buy is counted');
      tags(toggleB(), 'button')[0]!.fire('click', {}); // a hand Build of b, not an Undo: its re-plan waits for the debounce
      await flush();
      byT(r.root, 'maxjob-pick')[2]!.fire('click', {}); // then the cap, inside the debounce
      await sleep(200); await flush();
      assert.equal(Object.keys(last(r).input.decisions ?? {}).length, 0, 'b is built');
      assert.equal(last(r).assume?.longestJobS, 7 * 86400, 'the new cap is kept');
      // The cap's own figures, from the plan with b built (the hand Build below it) to the same Buy set under the new cap.
      assert.match(text(one(r.root, 'change-line')), /^Longest job: 30 days → 7 days · jobs 4 → 10(?: · .*)?Undo3 changes/,
        'the cap is the newest of three changes, with its own figures');
      await click(one(r.root, 'change-undo'));
      await sleep(200); await flush();
      assert.equal(last(r).assume?.longestJobS ?? 2592000, 2592000, 'the first Undo put the cap back');
      assert.equal(Object.keys(last(r).input.decisions ?? {}).length, 0, 'and kept b built');
      // The fixture's row keys are not "typeId:activity", so the row is named by its type id.
      assert.match(text(one(r.root, 'change-line')), /^[^:·]+: BuildUndo2 changes/, 'the hand Build is the next change (back at the start state: no arrows)');
      assert.doesNotMatch(text(one(r.root, 'change-line')), /Longest job|finish|jobs/, 'and carries none of the cap\'s figures');
      await click(one(r.root, 'change-undo'));
      await sleep(200); await flush();
      assert.deepEqual(Object.keys(last(r).input.decisions ?? {}), ['b'], 'the second Undo bought b again');
      assert.match(text(one(r.root, 'change-line')), /: Buy · .*Undo1 change/, 'the Buy is the one change left');
      await click(one(r.root, 'change-undo'));
      await sleep(200); await flush();
      assert.equal(Object.keys(last(r).input.decisions ?? {}).length, 0, 'the third Undo built b again');
      assert.equal(wasIn(r.root, 'you-pay'), '', 'at rest: no "was"');
    } finally { r.view.dispose(); }
  });
});

test('IND-073 m1: a change planned over a Buy with ghost rows, overtaken by a Build, is not counted as the Build', async () => {
  // A bought b takes c with it: a plan for a Buy set holding b draws c as a ghost row from the all-build plan (decidedPlan merges it).
  dropUnder.on = true; extraComp.on = true; evenB2.on = true;
  try {
    await withRuns(BIG, async () => {
      const r = rig({ profiles: [AZB, SOT] });
      try {
        await toBuild(r);
        await g1Buy(r); // b and b2
        await sleep(200); await flush();
        await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g0')!);
        assert.ok(itemsOf(r).find((x) => x.getAttribute('data-key') === 'c')!.hasClass('in-dim'), 'c is a ghost row of the plan drawn');
        await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
        assert.match(wasIn(r.root, 'you-pay'), /^was /, 'the Buy moved the plan');
        // Hold the cap change's own plan, made for the Buy set {b, b2} (the engine answers every other plan at once).
        let open!: () => void, held = false;
        const gate = new Promise<void>((res) => { open = res; });
        planHook.fn = async (p) => { if (held || !('b' in ((p.decisions ?? {}) as object))) return; held = true; await gate; };
        byT(r.root, 'maxjob-pick')[2]!.fire('click', {});
        await sleep(10); await flush();
        assert.ok(held, 'the cap plan made for the Buy is held in the engine');
        // Build b again while it is planned: b2 stays bought, so the cap plan, when it lands, still merges its ghost rows.
        const bToggle = byT(itemsOf(r).find((x) => x.getAttribute('data-key') === 'b')!, 'decision-toggle')[0]!;
        tags(bToggle, 'button')[0]!.fire('click', {});
        await flush();
        open();
        await sleep(200); await flush();
        assert.equal(last(r).assume?.longestJobS, 7 * 86400, 'the cap change is kept');
        assert.deepEqual(Object.keys(last(r).input.decisions ?? {}), ['b2']);
        // The cap plan was made for the Buy set left since: drawn, not counted as the Build. The Build is counted by its own plan, so
        // its move back to the first total is a change, not a price move that shifts "was" (the stub's total follows b only).
        assert.equal(wasIn(r.root, 'you-pay'), '', 'You pay is back at the plan before the first change, so no "was" shows');
        assert.match(text(one(r.root, 'change-line')), /: Build · .*Undo3 changes/, 'the Build is the newest of three changes');
        await click(one(r.root, 'change-undo'));
        await sleep(200); await flush();
        assert.deepEqual(Object.keys(last(r).input.decisions ?? {}).sort(), ['b', 'b2'], 'the first Undo put the Buy of b back');
        assert.match(text(one(r.root, 'change-line')), /^Longest job: 30 days → 7 days · .*Undo2 changes/, 'the cap is the next change');
      } finally { planHook.fn = null; r.view.dispose(); }
    });
  } finally { dropUnder.on = false; extraComp.on = false; evenB2.on = false; }
});

test('Longest job: a refusal that a decision overtakes restores the old cap, shows the alert and draws with the old cap', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [AZB, SOT] });
    try {
      await toBuild(r);
      runModel.jobLimitAt = 5;
      const hold = holdFirstPlan();
      byT(r.root, 'maxjob-pick')[3]!.fire('click', {});
      await flush();
      assert.ok(hold.held());
      await g1Buy(r);
      await sleep(10); await flush();
      hold.release();
      await sleep(10); await flush();
      assert.equal(paneBusy(r), null, 'the panel is not busy');
      assert.equal(last(r).assume?.longestJobS ?? 2592000, 2592000, 'the old cap is back');
      assert.equal(byT(r.root, 'assume-capjobs').length, 1, 'the alert is shown');
      assert.equal(ljPlans(r).at(-1)!.splits, undefined, 'the last plan was made at the old cap');
      runModel.jobLimitAt = null;
      await click(optBy(r, 2));
      assert.equal(last(r).assume?.longestJobS, 7 * 86400, 'a later preset is taken');
      assert.equal(byT(r.root, 'assume-capjobs').length, 0, 'and the alert goes');
    } finally { planHook.fn = null; r.view.dispose(); }
  });
});

/** Holds the first Plan call (the cap plan) on `a` and the splits pass of the load a PI toggle starts on `b`; `fail` makes the first one throw. */
const holdCapThenPi = (fail = false): { releaseCap: () => void; releasePi: () => void; held: () => boolean } => {
  let openA!: () => void, openB!: () => void, taken = false;
  const a = new Promise<void>((res) => { openA = res; });
  const b = new Promise<void>((res) => { openB = res; });
  planHook.fn = async (p) => {
    if (!taken) { taken = true; await a; if (fail) throw new Error('boom'); return; }
    if (p.pi === 'planned' && p.splits !== undefined) await b;
  };
  return { releaseCap: () => openA(), releasePi: () => openB(), held: () => taken };
};
const piPlanned = async (r: ReturnType<typeof rig>): Promise<void> => { await click(tags(byT(r.root, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'pi')!, 'button')[1]!); };

test('Longest job: a refusal that a PI toggle overtakes ends with a draw at the old cap and the alert', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [AZB, SOT] });
    try {
      await toBuild(r);
      const base0 = text(r.root);
      runModel.jobLimitAt = 5;
      const hold = holdCapThenPi();
      byT(r.root, 'maxjob-pick')[3]!.fire('click', {});
      await flush();
      assert.ok(hold.held());
      await piPlanned(r);
      await sleep(10); await flush();
      hold.releaseCap();
      await sleep(10); await flush();
      hold.releasePi();
      await sleep(20); await flush();
      assert.equal(paneBusy(r), null, 'the panel is not busy');
      assert.equal(last(r).assume?.longestJobS ?? 2592000, 2592000, 'the old cap is back');
      assert.equal(byT(r.root, 'assume-capjobs').length, 1, 'the alert is shown');
      const alert = byT(r.root, 'assume-capjobs')[0];
      assert.equal(text(r.root).replace(alert === undefined ? '' : text(alert), ''), base0, 'the drawn plan is the one made at the old cap, not the refused one');
    } finally { planHook.fn = null; r.view.dispose(); }
  }, 233_280);
});

test('Longest job: a failed re-plan that a PI toggle overtakes ends with a draw at the old cap', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [AZB, SOT] });
    try {
      await toBuild(r);
      const base0 = text(r.root);
      const hold = holdCapThenPi(true);
      byT(r.root, 'maxjob-pick')[2]!.fire('click', {});
      await flush();
      assert.ok(hold.held());
      await piPlanned(r);
      await sleep(10); await flush();
      hold.releaseCap();
      await sleep(10); await flush();
      hold.releasePi();
      await sleep(20); await flush();
      assert.equal(paneBusy(r), null, 'the panel is not busy');
      assert.equal(last(r).assume?.longestJobS ?? 2592000, 2592000, 'the old cap is back');
      assert.match(text(one(r.root, 'msg-error')), /The plan could not be updated\./, 'the cap that failed is still owed');
      const n = ljPlans(r).length;
      await click(optBy(r, 0));
      assert.equal(ljPlans(r).length, n, 'the cap in effect needs no plan');
      assert.equal(text(r.root), base0, 'the drawn plan is the one made at the old cap, not the failed one');
    } finally { planHook.fn = null; r.view.dispose(); }
  }, 233_280);
});

test('Longest job: after a refusal the current option clears the alert and Next with no engine call', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [SOT] });
    await toBuild(r);
    runModel.jobLimitAt = 5;
    await click(optBy(r, 3));
    assert.equal(byT(r.root, 'assume-capjobs').length, 1);
    assert.equal(disabled(one(r.root, 'next')), true, 'Next is blocked');
    const n = ljPlans(r).length;
    await click(optBy(r, 0));
    assert.equal(byT(r.root, 'assume-capjobs').length, 0, 'the alert is gone');
    assert.equal(disabled(one(r.root, 'next')), false, 'Next is open');
    assert.equal(ljPlans(r).length, n, 'no engine call');
    r.view.dispose();
  });
});


/**
 * Holds the first Plan call (a change in flight) and the second (the read a decision starts, so no plan is drawn); `toRead()` lets the change settle,
 * `release()` lets the read answer.
 */

/** A held change on the Prices row (Jita buy): the panel is busy until `release()`. */
















// ---- A waiting entry keeps the user's focus, the Custom text and drops a stale re-plan error ------------------------------
/** Runs `fn` with a fake DOM that blurs a focused control once it is disabled, as Chromium does. */


test('Longest job: a cap that failed is said through later redraws, until it takes', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [SOT] });
    try {
      await toBuild(r);
      let thrown = 0;
      planHook.fn = async (p) => { if (p.splits !== undefined && thrown === 0) { thrown++; throw new Error('engine down'); } };
      await click(optBy(r, 1));
      assert.equal(thrown, 1, 'the engine threw for the cap');
      assert.match(text(one(r.root, 'msg-error')), /The plan could not be updated\./);
      planHook.fn = null;
      await g1Buy(r);
      await sleep(20); await flush();
      assert.match(text(one(r.root, 'msg-error')), /The plan could not be updated\./, 'a decision redraw does not hold the cap');
      // The same through a read (a PI toggle reads the plan again), after the cap failed once more.
      planHook.fn = async (p) => { if (p.splits !== undefined && thrown === 1) { thrown++; throw new Error('engine down'); } };
      await click(optBy(r, 1));
      assert.equal(thrown, 2);
      assert.match(text(one(r.root, 'msg-error')), /The plan could not be updated\./);
      planHook.fn = null;
      await piPlanned(r);
      await sleep(20); await flush();
      assert.match(text(one(r.root, 'msg-error')), /The plan could not be updated\./, 'nor does a read');
      await click(optBy(r, 1));
      assert.equal(byT(r.root, 'msg-error').length, 0, 'the cap took');
    } finally { planHook.fn = null; r.view.dispose(); }
  });
});




// Known gap (ruled out of scope): the Undo's change closes Custom when it starts, not when it takes; nothing draws the panel while the
// Undo is held here, so the field is still on screen until the change draws.


// ---- An emptied Custom field stays empty; a change's end leaves the focus the user chose; a re-price drops a stale error ----





// ---- A Custom field drawn for a non-preset cap keeps what the user types; a label press or a Tab while busy keeps the focus ----
/** Commits Custom `hours` from the open Custom field and waits for the change to settle. */




/** The own-change setup: Custom open, the slots table open, a cell committed by a Tab to the next cell while its change is held. */





test('Longest job: the over-cap line names one run, not the whole job', async () => {
  // 60 runs of 2.2 d; the engine adds 2.7 d to every job (its time rounding). At 7 d pass 2 cuts 3 runs a job, pass 3 cuts 2: each of the
  // 30 jobs is 2 x 190,080 s + 233,280 s = 613,440 s, still over the cap, and one run of it is ceil(613,440 / 2) = 306,720 s.
  await withRuns([{ key: '9999:1', typeId: AVATAR, activity: 1, runs: 60, sec: 190_080 }], async () => {
    const r = rig({ profiles: [SOT] });
    await toBuild(r);
    await click(optBy(r, 2));
    const line = text(one(r.root, 'assume-overcap'));
    assert.match(line, /^30 jobs run longer than 7 days: one run takes /);
    assert.ok(line.includes(duration(306_720)), `${line} names 306,720 s`);
    assert.ok(!line.includes(duration(613_440)), `${line} does not name the whole job`);
    r.view.dispose();
  }, 233_280);
});

test('Longest job: an invention job over the cap is not counted as a cut that failed', async () => {
  // One invention job of 10 days: the plan never cuts it. The note says so apart from the jobs the setting cuts.
  await withRuns([{ key: '8888:8', typeId: AVATAR, activity: 8, runs: 1, sec: 864_000 }], async () => {
    const r = rig({ profiles: [SOT] });
    await toBuild(r);
    await click(optBy(r, 2));
    const line = text(one(r.root, 'assume-overcap'));
    assert.doesNotMatch(line, /jobs? runs? longer than/, line);
    assert.match(line, /^1 invention or copy job takes longer than 7 days \(10 d\); Longest job does not cut them\.$/);
    r.view.dispose();
  });
});

test('Longest job: each part of the assumptions and the basis alone misses the plan cache', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [SOT] });
    const s = newState();
    s.selected = { typeId: AVATAR, name: 'Avatar', group: 30, category: 6 } as never;
    s.profiles = [SOT];
    s.pick = { 'group:30': SOT.id };
    const ctx = { deps: r.deps, s, icons: new IconLoader(null), changed: () => undefined };
    const plans = (): number => ljPlans(r).length;
    s.basis = { v: 2, side: 'sell', hub: 'jita', from: { side: false, home: true, haul: true } };
    await fullPlan(ctx);
    const n0 = plans();
    assert.ok(n0 > 0, 'the first read plans');
    await fullPlan(ctx);
    assert.equal(plans(), n0, 'the same state hits the cache');
    const steps: Array<[string, () => void]> = [
      ['assume.slotLimits', () => { s.assume = { ...s.assume, slotLimits: { '90000001': { manufacturing: 3 } } }; }],
      ['assume.invention', () => { s.assume = { ...s.assume, invention: { science1: 4, science2: 4, encryption: 4, fromSkills: false } }; }],
      ['basis.side', () => { s.basis = { ...s.basis!, side: 'buy' }; }],
      ['basis.haul', () => { s.basis = { ...s.basis!, haul: { rateH: 100, feeE4: 0, maxM3E4: 1000, minRewardH: 0 } }; }],
      ['basis.home', () => { s.basis = { ...s.basis!, home: { v: 1, kind: 'structure', structureId: 1035000007947, name: 'Home', characterId: 90000001 } as never }; }],
    ];
    for (const [name, change] of steps) {
      change();
      const before = plans();
      await fullPlan(ctx);
      assert.ok(plans() > before, `${name} alone misses the cache`);
    }
    r.view.dispose();
  });
});

// ---- hauling as landed prices --------------------------------------------------------------------------------------------
/** 1000 ISK a m3, no fee, 300 m3 a contract; `minRewardH` is the test's knob. Type 34 is 0.01 m3 a unit (100 in m3 x 10^4). */
const haulBasis = (minRewardH: number): NonNullable<ReturnType<typeof newState>['basis']> =>
  ({ v: 2, side: 'sell', hub: 'jita', haul: { rateH: 100_000, feeE4: 0, maxM3E4: 3_000_000, minRewardH }, from: { side: false, home: false, haul: false } });
function haulRig(minRewardH: number | null, o: { settings?: Settings; market?: MyMarket | null; characters?: Array<{ id: number; name: string }>; volumeTimeoutMs?: number; prices?: PriceCell[]; more?: Partial<WizardDeps>; buy?: Array<{ typeId: number; quantity: number }>; volumes?: (ids: readonly number[]) => Promise<ReadonlyMap<number, number | null>>; selected?: { typeId: number; name: string; group: number; category: number }; skills?: RigOpts['skills'] } = {}) {
  const asked: number[][] = [];
  const volumes = o.volumes ?? (async (ids: readonly number[]) => new Map(ids.map((i) => [i, i === 34 ? 0.01 : null] as const)));
  const r = rig({ profiles: [SOT], ...(o.settings !== undefined ? { settings: o.settings } : {}), ...(o.market !== undefined ? { market: o.market } : {}), ...(o.characters !== undefined ? { characters: o.characters } : {}), ...(o.skills !== undefined ? { skills: o.skills } : {}), prices: o.prices ?? [est(34, 1000)], buy: o.buy ?? [{ typeId: 34, quantity: 1000 }], extra: { ...o.more, ...(o.volumeTimeoutMs !== undefined ? { volumeTimeoutMs: o.volumeTimeoutMs } : {}), volumes: async (ids) => { asked.push([...ids]); return volumes(ids); } } });
  const s = newState();
  s.selected = (o.selected ?? { typeId: AVATAR, name: 'Avatar', group: 30, category: 6 }) as never;
  s.profiles = [SOT];
  s.pick = { [`group:${o.selected?.group ?? 30}`]: SOT.id };
  if (minRewardH !== null) s.basis = haulBasis(minRewardH);
  const ctx = { deps: r.deps, s, icons: new IconLoader(null), changed: () => undefined };
  const plans = (): Array<{ priceBasis?: unknown; snapshots?: { prices?: Record<string, { unit: bigint }> } }> => r.cl.calls.filter((c) => c.op === 'plan').map((c) => c.p as never);
  return { r, s, ctx, asked, plans };
}

test('Hauling (T8a): a plan whose built-in hauling covers the contract minimum has no top-up, and its total is the engine total', async () => {
  const h = haulRig(500_000);
  const p = await fullPlan(h.ctx);
  assert.equal(p.haul?.builtIn, 1_000_000n, '1000 units x 0.01 m3 x 1000 per m3 = 10 m3 -> 1,000,000 hundredths in the landed prices');
  assert.equal(p.haul?.contracts, 1);
  assert.equal(p.haul?.topUp, 0n);
  assert.equal(totalWithHaul(p), p.cost!.total, 'the total is the engine total');
  h.r.view.dispose();
});

test('Hauling (T8a): a contract minimum above the built-in hauling adds the difference to the total, once', async () => {
  const h = haulRig(3_000_000);
  const p = await fullPlan(h.ctx);
  assert.equal(p.haul?.topUp, 2_000_000n);
  assert.equal(totalWithHaul(p), p.cost!.total + 2_000_000n);
  h.r.view.dispose();
});

test('Hauling (T8a): an item the plan builds is not on the buy list, so it adds no hauling', async () => {
  const h = haulRig(3_000_000, { buy: [] });
  const p = await fullPlan(h.ctx);
  assert.equal(p.haul?.builtIn, 0n);
  assert.equal(p.haul?.contracts, 0);
  assert.equal(p.haul?.topUp, 0n);
  assert.equal(totalWithHaul(p), p.cost!.total);
  h.r.view.dispose();
});

// This checks that hauling follows the engine's buy lines (the engine leaves the stocked part out), not the stock logic itself.
test('Hauling (T8a): hauling follows the engine\'s buy lines: the part the engine took from Home stock is not hauled', async () => {
  const h = haulRig(0, { buy: [{ typeId: 34, quantity: 400 }] });
  const p = await fullPlan(h.ctx);
  assert.equal(p.haul?.builtIn, 400_000n, 'only the 400 units still bought are hauled');
  h.r.view.dispose();
});

test('Hauling (T8a): without a haul in the basis the plan has no haul line and the total is the engine total', async () => {
  const h = haulRig(null);
  const p = await fullPlan(h.ctx);
  assert.equal(p.haul, null);
  assert.equal(h.asked.length, 0, 'no volume is read');
  assert.equal(totalWithHaul(p), p.cost!.total);
  h.r.view.dispose();
});

test('Hauling (T8a): the volume read does not cost a second plan, and a new volume version alone misses the plan cache, with or without the epoch', async () => {
  for (const withEpoch of [true, false]) {
    const h = haulRig(500_000);
    await fullPlan(h.ctx, h.s.dec, withEpoch);
    const n0 = h.plans().length;
    assert.ok(n0 > 0);
    assert.equal(h.asked.length, 1, 'the volumes are read once');
    await fullPlan(h.ctx, h.s.dec, withEpoch);
    assert.equal(h.plans().length, n0, `the next call hits the cache (epoch ${withEpoch})`);
    assert.equal(h.asked.length, 1, 'and reads no volume again');
    h.s.volumeVer++;
    await fullPlan(h.ctx, h.s.dec, withEpoch);
    assert.ok(h.plans().length > n0, `a new volume version alone misses the cache (epoch ${withEpoch})`);
    h.r.view.dispose();
  }
});

test('Hauling (T8a): the stored input carries the price basis, the engine call does not, and the snapshots are landed under it', async () => {
  const h = haulRig(500_000);
  const input = inputOf(h.ctx, [{ typeId: AVATAR, quantity: 1, goal: 'build' }] as never);
  assert.deepEqual(input.priceBasis, h.s.basis);
  assert.notEqual(input.priceBasis, h.s.basis, 'a copy');
  await fullPlan(h.ctx);
  const sent = h.plans();
  assert.ok(sent.length > 0);
  for (const c of sent) assert.equal(c.priceBasis, undefined, 'priceBasis is carried, not sent');
  assert.equal(sent[sent.length - 1]!.snapshots?.prices?.['34']?.unit, 2000n, '1000 + 1000 per unit of hauling');
  assert.equal(inputOf(newCtxNoBasis(h), [{ typeId: AVATAR, quantity: 1, goal: 'build' }] as never).priceBasis, undefined);
  h.r.view.dispose();
});
function newCtxNoBasis(h: ReturnType<typeof haulRig>) { return { ...h.ctx, s: { ...h.s, basis: null } }; }


test('Hauling (T8a fix): a plan that fails after a volume read is planned again', async () => {
  const h = haulRig(500_000);
  const real = h.r.deps.client.plan.bind(h.r.deps.client);
  let failNext = true;
  // liveOf plans once to read the type ids; the failure comes on a plan call after the volume read moved the version.
  const ctx = { ...h.ctx, deps: { ...h.r.deps, client: { ...h.r.deps.client, plan: async (p: Record<string, unknown>) => { if (failNext && h.s.volumeVer > 0) { failNext = false; throw new Error('engine down'); } return real(p); } } } };
  await assert.rejects(fullPlan(ctx), /engine down/);
  assert.equal(h.s.volumeVer, 1, 'the read moved the version');
  const p = await fullPlan(ctx);
  assert.equal(p.haul?.builtIn, 1_000_000n, 'the second call planned again and landed');
  h.r.view.dispose();
});

test('Hauling (T8a fix): a plan lands the volumes it read even when the state map is cleared during its engine call', async () => {
  const h = haulRig(500_000);
  const real = h.r.deps.client.plan.bind(h.r.deps.client);
  let cleared = false;
  // The first plan call after the volume read empties the shared map, as a newer pass could: the plan holds its own copy.
  const ctx = { ...h.ctx, deps: { ...h.r.deps, client: { ...h.r.deps.client, plan: async (p: Record<string, unknown>) => { if (!cleared && h.s.volumeVer > 0) { cleared = true; h.s.volumes.clear(); } return real(p); } } } };
  const p = await fullPlan(ctx);
  assert.equal(cleared, true, 'the map was cleared during the plan');
  assert.equal(p.haul?.builtIn, 1_000_000n, 'the plan still landed the volumes it read');
  h.r.view.dispose();
});

test('Hauling (T8a fix): a volume read that never answers does not hold the plan', async () => {
  const clock = new FakeClock(NOW);
  const h = haulRig(500_000, { volumeTimeoutMs: 15, more: { timer: clock }, volumes: () => new Promise(() => undefined) });
  const pending = fullPlan(h.ctx);
  for (let i = 0; i < 5; i++) { await clock.advance(15); await settle(); }
  const p = await pending;
  assert.ok(p.haul !== null);
  assert.deepEqual([...p.haul!.unknown], [34]);
  h.r.view.dispose();
});

test('Hauling (IND-STEP0 Q7b): a failed volume read is treated as an unknown volume, as a body with none', async () => {
  for (const answer of [VOLUME_FAILED, null]) {
    const h = haulRig(500_000, { volumes: async (ids) => new Map(ids.map((i) => [i, answer] as const)) as never });
    try {
      const p = await fullPlan(h.ctx);
      assert.ok(p.haul !== null, JSON.stringify(answer));
      assert.deepEqual([...p.haul!.unknown], [34], `${JSON.stringify(answer)}: Volume unknown, not hauled`);
      assert.equal(h.s.volumes.size, 0, 'no volume is kept for it');
    } finally {
      h.r.view.dispose();
    }
  }
});

test('Hauling (T8a fix): each type is asked once per price epoch', async () => {
  const h = haulRig(500_000, { volumes: async (ids) => new Map(ids.map((i) => [i, null] as const)) });
  await fullPlan(h.ctx);
  h.s.assume = { ...h.s.assume, longestJobS: h.s.assume.longestJobS + 1 };
  await fullPlan(h.ctx);
  assert.equal(h.asked.length, 1, 'a null answer is not asked again in the epoch');
  h.s.priceEpoch++;
  await fullPlan(h.ctx);
  assert.equal(h.asked.length, 2, 'asked again after the epoch moved');
  h.r.view.dispose();
  const f = haulRig(500_000, { volumes: async () => { throw new Error('no'); } });
  await fullPlan(f.ctx);
  f.s.assume = { ...f.s.assume, longestJobS: f.s.assume.longestJobS + 1 };
  await fullPlan(f.ctx);
  assert.equal(f.asked.length, 1, 'a rejected read is not asked again in the epoch');
  f.r.view.dispose();
});

test('Hauling (T8a fix): concurrent plans share one volume read', async () => {
  const h = haulRig(500_000);
  const [a, b] = await Promise.all([fullPlan(h.ctx), fullPlan(h.ctx, new Set(['x']))]);
  assert.equal(h.asked.length, 1);
  assert.equal(a.haul?.builtIn, 1_000_000n);
  assert.deepEqual(b.haul?.m3E4, a.haul?.m3E4);
  assert.ok(a.haul!.m3E4 > 0n && b.haul!.m3E4 > 0n, 'both landed');
  h.r.view.dispose();
});

test('Hauling (T8a fix): a late volume answer is used by the next plan', async () => {
  let release: (m: ReadonlyMap<number, number | null>) => void = () => undefined;
  const clock = new FakeClock(NOW);
  const h = haulRig(500_000, { volumeTimeoutMs: 15, more: { timer: clock }, volumes: () => new Promise((r) => { release = r; }) });
  const firstP = fullPlan(h.ctx);
  for (let i = 0; i < 5; i++) { await clock.advance(15); await settle(); }
  const first = await firstP;
  assert.deepEqual([...first.haul!.unknown], [34]);
  release(new Map([[34, 0.01]]));
  await settle();
  const next = await fullPlan(h.ctx);
  assert.equal(next.haul?.builtIn, 1_000_000n);
  assert.equal(h.asked.length, 1);
  h.r.view.dispose();
});

test('Hauling (T8a fix): Create plans with the volumes Review used', async () => {
  const h = haulRig(500_000);
  await fullPlan(h.ctx);
  const lv = await liveOf(h.ctx);
  const withHaul = createLive(h.ctx, lv.live);
  assert.equal(withHaul.volumes?.get(34), 100n);
  assert.notEqual(withHaul.volumes, h.s.volumes, 'a copy');
  const n = haulRig(null);
  await fullPlan(n.ctx);
  assert.equal(createLive(n.ctx, (await liveOf(n.ctx)).live).volumes, undefined);
  h.r.view.dispose(); n.r.view.dispose();
});

// ---- hauling in Review (tile, notice, flags) ----------------------------------------------------------------------------------
type HaulOpts = Parameters<typeof haulRig>[1];
/** Review drawn over a hand-built wizard state (the wizard itself has no way to set a basis before Home was added); the body is the step body. */
async function haulReview(minRewardH: number | null, o: HaulOpts = {}) {
  const h = haulRig(minRewardH, o);
  const body = mount(doc.createElement('div'));
  const view = stepReview(h.ctx, body as unknown as HTMLElement);
  await flush(); await flush();
  const tile = (): string | undefined => cls(one(body, 'review-summary'), 'in-tile').map(text).find((x) => x.startsWith('Cost after stock'));
  return { ...h, body, view, tile };
}
const vol25 = async (ids: readonly number[]): Promise<ReadonlyMap<number, number | null>> => new Map(ids.map((i) => [i, i === 34 ? 2.5 : null] as const));

const BOOK_CHIP = 'Estimates until the order book is read', BOOK_VOLUME_CHIP = 'Estimates until the order book or volume is read';
/** Review counts the books that are out. */
const COUNT_CHIP = 'Estimates until 5 order books are read', COUNT_VOLUME_CHIP = 'Estimates until 5 order books and the item volumes are read';
const BOOK_NOTE = 'Rows show estimates first; each price is replaced as its order book arrives. Next stays enabled, and the plan uses what has been read.';
const BOOK_VOLUME_NOTE = 'Rows show estimates first; each price is replaced as its order book or volume arrives. Next stays enabled, and the plan uses what has been read.';
for (const step of ['Build or buy', 'Review'] as const) test(`${step} (mark): the chip names the volume when, and only when, one the plan hauls with is not read`, async () => {
  const at = async (minRewardH: number | null, volumes: NonNullable<HaulOpts>['volumes']): Promise<{ chip: string; note: string }> => {
    // No book ever lands, so the mark stays.
    const q = realPrices(() => new Promise<void>(() => undefined));
    const h = haulRig(minRewardH, { volumes: volumes!, volumeTimeoutMs: 15, more: { prices: q.prices, reviewFirstMs: 15 } });
    const body = mount(doc.createElement('div'));
    const view = (step === 'Review' ? stepReview : stepBuild)(h.ctx, body as unknown as HTMLElement);
    try {
      await sleep(150); await flush();
      const note = byT(body, 'cost-note');
      return { chip: text(one(body, 'estimate-chip')), note: note.length === 0 ? '' : text(note[0]!) };
    } finally { view.dispose?.(); h.r.view.dispose(); }
  };
  const books = step === 'Review' ? { chip: COUNT_CHIP, note: '' } : { chip: BOOK_CHIP, note: BOOK_NOTE }, both = step === 'Review' ? { chip: COUNT_VOLUME_CHIP, note: '' } : { chip: BOOK_VOLUME_CHIP, note: BOOK_VOLUME_NOTE };
  assert.deepEqual(await at(500_000, () => new Promise(() => undefined)), both, 'the volume is still out');
  assert.deepEqual(await at(500_000, async (ids) => new Map(ids.map((i) => [i, 'failed'] as const)) as never), both, 'its read failed');
  assert.deepEqual(await at(500_000, vol25), books, 'the volume is read');
  assert.deepEqual(await at(500_000, async (ids) => new Map(ids.map((i) => [i, null] as const))), books, 'the item has no volume, so nothing waits for it');
  assert.deepEqual(await at(null, () => new Promise(() => undefined)), books, 'nothing is hauled');
});

test('Review (mark): the chip stops naming the volume when it lands while the book is still out', async () => {
  let release: (m: ReadonlyMap<number, number | null>) => void = () => undefined;
  const q = realPrices(() => new Promise<void>(() => undefined));
  const h = haulRig(500_000, { volumes: () => new Promise((r) => { release = r; }), volumeTimeoutMs: 15, more: { prices: q.prices, reviewFirstMs: 15 } });
  const body = mount(doc.createElement('div'));
  const view = stepReview(h.ctx, body as unknown as HTMLElement);
  try {
    await sleep(150); await flush();
    assert.equal(text(one(body, 'estimate-chip')), COUNT_VOLUME_CHIP);
    release(new Map([[34, 2.5]]));
    await settle(); await sleep(50); await flush();
    assert.equal(text(one(body, 'estimate-chip')), COUNT_CHIP);
  } finally { view.dispose?.(); h.r.view.dispose(); }
});

test('Review with hauling shows the Hauling tile: contracts, volume rounded up, Included in the prices above', async () => {
  const h = await haulReview(0, { buy: [{ typeId: 34, quantity: 1001 }], volumes: vol25 });
  const t = one(h.body, 'haul-tile');
  assert.ok(t.hasClass('in-tile') && t.hasClass('ind-tile-wide'));
  assert.equal(text(t), 'Hauling9 contracts · 2,503 m³Included in the prices above');
  assert.equal(text(cls(t, 'in-lab')[0]!), 'Hauling');
  assert.equal(cls(one(h.body, 'review-summary'), 'in-tile').length, 5, 'after the four tiles');
  assert.equal(byT(h.body, 'haul-off-notice').length, 0);
  h.view.dispose?.(); h.r.view.dispose?.();
  const s = await haulReview(0, { buy: [{ typeId: 34, quantity: 1000 }] });
  assert.equal(text(cls(one(s.body, 'haul-tile'), 'in-big')[0]!), '1 contract · 10 m³');
  s.view.dispose?.(); s.r.view.dispose?.();
});

test('the top-up line shows only when the minimum reward wins', async () => {
  const w = await haulReview(3_000_000);
  assert.equal(text(one(w.body, 'haul-topup')), 'Minimum reward top-up +20,000 ISK');
  assert.ok(one(w.body, 'haul-topup').hasClass('ind-sub'));
  w.view.dispose?.(); w.r.view.dispose?.();
  const n = await haulReview(500_000);
  assert.equal(byT(n.body, 'haul-topup').length, 0);
  n.view.dispose?.(); n.r.view.dispose?.();
});

test('Cost after stock is the engine total plus the top-up', async () => {
  const w = await haulReview(3_000_000);
  const p = await fullPlan(w.ctx);
  assert.equal(p.haul?.topUp, 2_000_000n);
  const want = p.cost!.total + 2_000_000n;
  const big = cls(one(w.body, 'review-summary'), 'in-big')[1]!;
  assert.equal(big.getAttribute('title'), `${(Number(want) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })} ISK`);
  assert.notEqual(want, p.cost!.total);
  assert.equal(text(big), w.tile()!.replace('Cost after stock', ''));
  assert.ok(text(big).length > 0);
  w.view.dispose?.(); w.r.view.dispose?.();
  const n = await haulReview(500_000);
  const q = await fullPlan(n.ctx);
  assert.equal(cls(one(n.body, 'review-summary'), 'in-big')[1]!.getAttribute('title'), `${(Number(q.cost!.total) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })} ISK`, 'no top-up: the engine total');
  n.view.dispose?.(); n.r.view.dispose?.();
});

test('with hauling off Review shows Hauling not included and no Hauling tile', async () => {
  const h = await haulReview(null);
  const n = one(h.body, 'haul-off-notice');
  assert.equal(text(n), 'Hauling not includedThe prices above are Jita prices without the cost of moving them. Fill the hauling fields on Projects › Defaults, then use them for this project.');
  assert.equal(byT(h.body, 'haul-tile').length, 0);
  const kids = h.body.childNodes;
  const at = (x: El): number => kids.indexOf(x);
  assert.ok(at(n) >= 0 && at(n) < at(one(h.body, 'review-summary')), 'the notice sits before the tiles');
  h.view.dispose?.(); h.r.view.dispose?.();
});

test('a buy line larger than one contract carries the flag, and a price redraw keeps it', async () => {
  let fire: () => void = () => undefined;
  const more: Partial<WizardDeps> = { prices: { request: () => undefined, cell: (t: number) => (t === 34 ? est(34, 1000) : est(ENGINE, 500)), on: (cb: () => void) => { fire = cb; return () => undefined; } } as never };
  const h = await haulReview(0, { buy: [{ typeId: 34, quantity: 3 }, { typeId: ENGINE, quantity: 10 }], prices: [est(34, 1000), est(ENGINE, 500)], volumes: async (ids) => new Map(ids.map((i) => [i, i === 34 ? 400 : 0.01] as const)), more });
  const rows = byT(h.body, 'review-buy');
  assert.equal(rows.length, 2);
  const flagged = rows.filter((r) => byT(r, 'haul-flag').length > 0);
  assert.equal(flagged.length, 1);
  assert.equal(text(one(flagged[0]!, 'haul-flag')), 'Larger than one contract');
  assert.equal(rows.indexOf(flagged[0]!), 0, 'the flagged line is the first buy line (type 34), not the ordinary one');
  assert.equal(cls(flagged[0]!, 'in-wchips').length, 1);
  const px = (r: El): string => text(byT(r, 'px')[0] ?? r);
  const before = px(flagged[0]!);
  fire(); await flush();
  const after = byT(h.body, 'review-buy').filter((r) => byT(r, 'haul-flag').length > 0);
  assert.equal(after.length, 1, 'the flag survives a redraw');
  assert.equal(px(after[0]!), before, 'and the price cell is drawn again');
  assert.ok(byT(after[0]!, 'px').length > 0, 'the price cell is there');
  h.view.dispose?.(); h.r.view.dispose?.();
});

test('a line with no packaged volume says Volume unknown, not hauled, only with hauling on', async () => {
  const opts = { buy: [{ typeId: 34, quantity: 10 }, { typeId: ENGINE, quantity: 10 }], prices: [est(34, 1000), est(ENGINE, 500)] };
  const h = await haulReview(0, opts);
  const u = one(h.body, 'haul-unknown');
  assert.equal(text(u), 'Volume unknown, not hauled');
  assert.ok(u.hasClass('ind-sub'));
  assert.equal(byT(h.body, 'haul-flag').length, 0);
  h.view.dispose?.(); h.r.view.dispose?.();
  const o = await haulReview(null, opts);
  assert.equal(byT(o.body, 'haul-unknown').length, 0);
  assert.equal(byT(o.body, 'haul-flag').length, 0);
  o.view.dispose?.(); o.r.view.dispose?.();
});

test('the longest-job change line no longer repeats the cost, and You pay counts the top-up', async () => {
  await withRuns(BIG, async () => {
    const h = haulRig(3_000_000);
    const body = mount(doc.createElement('div'));
    const view = stepBuild(h.ctx, body as unknown as HTMLElement);
    await flush(); await flush();
    await click(byT(body, 'maxjob-pick')[2]!);
    const p = await fullPlan(h.ctx);
    assert.ok(p.haul!.topUp > 0n);
    const total = iskShortOf(totalWithHaul(p));
    assert.doesNotMatch(text(one(body, 'change-line')), /(cost|Total) .* → /, 'the Longest job label no longer repeats the cost: You pay says it');
    assert.notEqual(total, iskShortOf(p.cost!.total), 'the top-up is in it');
    assert.ok(text(one(body, 'you-pay')).includes(total), `You pay shows the total with the top-up (${total}): ${text(one(body, 'you-pay'))}`);
    view.dispose?.(); h.r.view.dispose?.();
  });
});
const iskShortOf = (h: bigint | null): string => (h === null ? '—' : iskShort(Number(h) / 100));

// ---- Home market as a price source ---------------------------------------------------------------------------------------
const HOME_STATION = { v: 1, kind: 'station', stationId: 60099999, systemId: 30000001, regionId: 10000001, name: 'Home' } as const;
const homeDepth = (price: bigint, qty: bigint) => ({ ladder: [{ price, qty }], fetchedAt: '2026-12-04T11:58:00Z', expiresAt: '2026-12-04T12:03:00Z', pages: 1 });
/** A Home rig: the Jita estimate for type 34 plus a market reader that answers with `ladder` (or nothing); `reads` counts the Home asks. */
function homeRig(o: { home: NonNullable<ReturnType<typeof newState>['basis']>['home']; ladder?: { price: bigint; qty: bigint } | null; structures?: WizardDeps['structures'] }) {
  const reads: number[][] = [];
  const jita = est(34, 1000);
  let landed = false;
  const prices = {
    request: () => undefined, cell: (t: number) => (t === 34 ? jita : undefined),
    requestMarket: async (_m: unknown, ids: readonly number[]) => { reads.push([...ids]); landed = true; },
    marketCell: (_m: unknown, t: number) => (t === 34 && landed && o.ladder ? { typeId: 34, pending: false, depth: homeDepth(o.ladder.price, o.ladder.qty) } : undefined),
  };
  const h = haulRig(0, { prices: [jita], more: { prices, ...(o.structures ? { structures: o.structures } : {}) } });
  h.s.basis = { ...haulBasis(0), home: o.home };
  return { ...h, reads };
}

test('Home (T9a): a landed Home read moves the plan key, and a changed Home is another plan', async () => {
  const h = homeRig({ home: HOME_STATION, ladder: { price: 1500n, qty: 300n } });
  const before = h.s.homeVer;
  await fullPlan(h.ctx);
  assert.ok(h.s.homeVer > before, 'the answered read moves homeVer');
  const n = h.plans().length;
  await fullPlan(h.ctx);
  assert.equal(h.plans().length, n, 'same state: cached');
  h.s.homeVer++;
  await fullPlan(h.ctx);
  assert.ok(h.plans().length > n, 'a new homeVer misses the cache');
  const m = h.plans().length;
  h.s.basis = { ...h.s.basis!, home: { ...HOME_STATION, stationId: 60099998 } };
  await fullPlan(h.ctx);
  assert.ok(h.plans().length > m, 'another Home misses the cache');
  h.r.view.dispose();
});

test('IND-073 m1: a plan whose Home read lands after an assumption change is not cached as the plan for the newer assumptions', async () => {
  const h = homeRig({ home: HOME_STATION, ladder: { price: 1500n, qty: 300n } });
  const prices = h.ctx.deps.prices as { requestMarket: (m: unknown, ids: readonly number[]) => Promise<void> };
  const read = prices.requestMarket;
  let asked = 0, open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  prices.requestMarket = async (m, ids) => { asked++; await gate; await read(m, ids); };
  try {
    const older = fullPlan(h.ctx);
    for (let i = 0; i < 20 && asked === 0; i++) await flush();
    assert.equal(asked, 1, 'the first plan waits for its Home read');
    h.s.assume = { ...h.s.assume, longestJobS: 7 * 86400 };
    const newer = fullPlan(h.ctx);
    await flush();
    open();
    await Promise.all([older, newer]);
    const now = await fullPlan(h.ctx);
    assert.equal(planProv(now)?.assume, assumeKey(h.s), 'the plan served for the current state was made under the current assumptions');
  } finally { h.r.view.dispose(); }
});
test('Home (T9a): the plan is priced from the Home ladder with Jita beyond it, and only the Jita part is hauled', async () => {
  const h = homeRig({ home: HOME_STATION, ladder: { price: 1500n, qty: 300n } });
  const p = await fullPlan(h.ctx);
  const last = h.plans().at(-1)!.snapshots!.prices!['34'] as unknown as { unit: bigint; ladder?: Array<{ price: bigint; qty: bigint }>; rest?: { unit: bigint } };
  assert.equal(last.unit, 1500n);
  assert.deepEqual(last.ladder, [{ price: 1500n, qty: 300n }]);
  assert.equal(last.rest?.unit, 2000n, 'beyond Home: Jita, landed');
  assert.equal(p.home?.fill.get(34), 300n);
  assert.equal(p.home?.atHub, false);
  assert.equal(p.homeScope, false);
  assert.equal(p.haul?.builtIn, 700_000n, '700 units from Jita at 1000 each');
  h.r.view.dispose();
});

test('Home (T9a): a structure Home the host cannot read is a scope note: priced at Jita alone, the whole line hauled', async () => {
  const structures = { on: () => () => undefined, request: async () => undefined, cell: (structureId: number, typeId: number) => ({ structureId, typeId, pending: false, state: 'no_scope' as const }) } as unknown as WizardDeps['structures'];
  const h = homeRig({ home: { v: 1, kind: 'structure', structureId: 1000000000001, name: 'Home', characterId: 1 } as never, structures });
  const p = await fullPlan(h.ctx);
  assert.equal(p.homeScope, true);
  assert.equal(p.home, null);
  const last = h.plans().at(-1)!.snapshots!.prices!['34'] as unknown as { unit: bigint; ladder?: unknown };
  assert.equal(last.unit, 2000n);
  assert.equal(last.ladder, undefined);
  assert.equal(p.haul?.builtIn, 1_000_000n);
  h.r.view.dispose();
});

test('Home (T9a): the Home read is asked once per price epoch, not once per plan', async () => {
  const h = homeRig({ home: HOME_STATION, ladder: { price: 1500n, qty: 300n } });
  await fullPlan(h.ctx);
  h.s.assume = { ...h.s.assume, longestJobS: 86_400 };
  await fullPlan(h.ctx);
  assert.equal(h.reads.length, 1, 'two plans, one read');
  h.s.priceEpoch++;
  await fullPlan(h.ctx);
  assert.equal(h.reads.length, 2, 'a new price epoch asks again');
  h.r.view.dispose();
});

test('Home (T12d): a new Home is read again within one price epoch, and the same Home is not', async () => {
  const h = homeRig({ home: HOME_STATION, ladder: { price: 1500n, qty: 300n } });
  await fullPlan(h.ctx);
  assert.equal(h.reads.length, 1);
  h.s.basis = { ...h.s.basis!, home: { ...HOME_STATION, stationId: 60099998 } };
  await fullPlan(h.ctx);
  assert.equal(h.reads.length, 2, 'another Home in the same epoch is asked');
  h.s.assume = { ...h.s.assume, longestJobS: 86_400 };
  await fullPlan(h.ctx);
  assert.equal(h.reads.length, 2, 'the same Home is not asked again');
  h.r.view.dispose();
});

const HOME_STRUCT = { v: 1, kind: 'structure', structureId: 1000000000001, name: 'Home', characterId: 1 } as never;

test('Home (T9a): a structure Home with one readable cell and one refused cell is off for the whole plan', async () => {
  const structures = {
    on: () => () => undefined, request: async () => undefined,
    cell: (structureId: number, typeId: number) => (typeId === 34
      ? { structureId, typeId, pending: false, state: 'ok' as const, depth: homeDepth(1500n, 300n) }
      : { structureId, typeId, pending: false, state: 'no_access' as const }),
  } as unknown as WizardDeps['structures'];
  const jitas = [est(34, 1000), est(35, 1000)];
  const h = haulRig(0, { prices: jitas, buy: [{ typeId: 34, quantity: 1000 }, { typeId: 35, quantity: 1000 }], more: { structures } });
  h.s.basis = { ...haulBasis(0), home: HOME_STRUCT };
  const p = await fullPlan(h.ctx);
  assert.equal(p.homeScope, true);
  assert.equal(p.home, null);
  const last = h.plans().at(-1)!.snapshots!.prices!['34'] as unknown as { unit: bigint; ladder?: unknown };
  assert.equal(last.unit, 2000n, 'Jita landed, no Home ladder');
  assert.equal(last.ladder, undefined);
  h.r.view.dispose();
});

test('Home (T9a): a structure Home whose cell is read feeds the plan from the structure reader', async () => {
  const requests: Array<[number, readonly number[]]> = [];
  const structures = {
    on: () => () => undefined, request: async (id: number, ids: readonly number[]) => { requests.push([id, ids]); },
    cell: (structureId: number, typeId: number) => ({ structureId, typeId, pending: false, state: 'ok' as const, depth: homeDepth(1500n, 300n) }),
  } as unknown as WizardDeps['structures'];
  const h = haulRig(0, { prices: [est(34, 1000)], more: { structures } });
  h.s.basis = { ...haulBasis(0), home: HOME_STRUCT };
  const p = await fullPlan(h.ctx);
  assert.equal(requests.length, 1, 'one structure read');
  assert.equal(requests[0]![0], 1000000000001);
  assert.ok(requests[0]![1].includes(34), 'for the priced type');
  const last = h.plans().at(-1)!.snapshots!.prices!['34'] as unknown as { unit: bigint; ladder?: Array<{ price: bigint; qty: bigint }> };
  assert.equal(last.unit, 1500n);
  assert.deepEqual(last.ladder, [{ price: 1500n, qty: 300n }]);
  assert.equal(p.home?.fill.get(34), 300n);
  assert.equal(p.homeScope, false);
  h.r.view.dispose();
});

test('Home (T9a): a rejected Home read stores nothing: the plan is made, priced at Jita', async () => {
  const jita = est(34, 1000);
  let marketReads = 0;
  const prices = { request: () => undefined, cell: (t: number) => (t === 34 ? jita : undefined), requestMarket: async () => { marketReads++; throw new Error('read failed'); }, marketCell: () => undefined };
  const h = haulRig(0, { prices: [jita], more: { prices } });
  h.s.basis = { ...haulBasis(0), home: HOME_STATION };
  const before = h.s.homeVer;
  const p = await fullPlan(h.ctx);
  assert.equal(marketReads, 1, 'the market was asked once');
  assert.equal(h.s.homeVer, before, 'a rejected read does not move homeVer');
  const last = h.plans().at(-1)!.snapshots!.prices!['34'] as unknown as { unit: bigint; ladder?: unknown };
  assert.equal(last.unit, 2000n);
  assert.equal(last.ladder, undefined);
  assert.ok(p.cost !== null, 'the plan is made');
  h.r.view.dispose();
});

/** Review over `buy` of type 34 and ENGINE (Jita 10.00 each) with a Home that sells `ladders`; `off` turns hauling off. */
async function homeReview(o: { buy: number[]; ladders?: Record<number, bigint>; home?: unknown; off?: boolean; side?: 'sell' | 'buy' }) {
  const ids = [34, ENGINE];
  let landed = false;
  const prices = {
    request: () => undefined, cell: (t: number) => (ids.includes(t) ? est(t, 1000) : undefined),
    requestMarket: async () => { landed = true; },
    marketCell: (_m: unknown, t: number) => (landed ? { typeId: t, pending: false, depth: o.ladders?.[t] === undefined ? { ...homeDepth(1n, 1n), ladder: [] } : homeDepth(500n, o.ladders[t]!) } : undefined),
  };
  const h = haulRig(0, { prices: ids.map((t) => est(t, 1000)), buy: o.buy.map((quantity, i) => ({ typeId: ids[i]!, quantity })), more: { prices } as never });
  const basis = { ...haulBasis(0), side: o.side ?? 'sell', ...(o.home === null ? {} : { home: o.home ?? HOME_STATION }) } as NonNullable<typeof h.s.basis>;
  if (o.off === true) delete (basis as { haul?: unknown }).haul;
  h.s.basis = basis;
  const body = mount(doc.createElement('div'));
  const view = stepReview(h.ctx, body as unknown as HTMLElement);
  await flush(); await flush();
  const line = text(one(body, 'price-basis-line')), notice = byT(body, 'haul-off-notice').map(text);
  return { h, body, line, notice, end: () => { view.dispose?.(); h.r.view.dispose(); } };
}

test('KI-54 (3): the price line of Review names the prices the plan really uses: Home, the hub, the side and hauling', async () => {
  const said = async (o: Parameters<typeof homeReview>[0]): Promise<string> => { const x = await homeReview(o); x.end(); const age = x.line.startsWith('Priced at Home sell,') ? 2 : 4, end = /[,;].*\. /.test(x.line) ? `. Order books read ${age} min ago.` : `, read ${age} min ago.`; assert.ok(x.line.endsWith(end), x.line); return `${x.line.slice(0, -end.length)}.`; };
  assert.equal(await said({ buy: [1000], ladders: { 34: 300n } }), 'Priced at Home sell first, then Jita sell for the rest, with hauling from Jita.');
  assert.equal(await said({ buy: [1000], ladders: { 34: 300n }, side: 'buy', off: true }), 'Priced at Home sell first, then Jita buy (Jita sell for 1 item with no buy orders) for the rest.');
  assert.equal(await said({ buy: [1000, 10], ladders: { 34: 1000n } }), 'Priced at Home sell first, then Jita sell for the rest.', 'the rest has no volume, so nothing is hauled');
  assert.equal(await said({ buy: [1000, 10], ladders: { 34: 1000n, [ENGINE]: 10n } }), 'Priced at Home sell.');
  assert.equal(await said({ buy: [1000], off: true }), 'Priced at Jita sell; nothing is bought at Home.');
  assert.equal(await said({ buy: [1000], home: null }), 'Priced at Jita sell, with hauling from Jita.');
  assert.equal(await said({ buy: [1000], home: null, off: true, side: 'buy' }), 'Priced at Jita buy (Jita sell for 1 item with no buy orders).');
  assert.equal(await said({ buy: [1000], home: { v: 1, kind: 'hub', hub: 'jita' } }), 'Priced at Jita sell, your home market.');
});

test('KI-54 (3): the notice about hauling names only what is bought at the hub, and is left out when nothing has to be moved', async () => {
  const said = async (o: Parameters<typeof homeReview>[0]): Promise<string[]> => { const x = await homeReview({ ...o, off: true }); x.end(); return x.notice; };
  const tail = ' Fill the hauling fields on Projects › Defaults, then use them for this project.';
  assert.deepEqual(await said({ buy: [1000], ladders: { 34: 300n } }), [`Hauling not includedThe prices above leave out the cost of moving what you buy at Jita.${tail}`]);
  assert.deepEqual(await said({ buy: [1000], home: null }), [`Hauling not includedThe prices above are Jita prices without the cost of moving them.${tail}`]);
  assert.deepEqual(await said({ buy: [1000], ladders: { 34: 1000n } }), []);
  assert.deepEqual(await said({ buy: [1000], home: { v: 1, kind: 'hub', hub: 'jita' } }), []);
});

test('KI-54 (3): the line of an older price basis names the same new prices', async () => {
  const h = await homeReview({ buy: [1000], ladders: { 34: 300n } });
  h.h.s.oldBasis = { side: 'buy', hub: 'jita' } as never;
  const body = mount(doc.createElement('div'));
  const view = stepReview(h.h.ctx, body as unknown as HTMLElement);
  await flush(); await flush();
  assert.equal(text(one(body, 'old-basis-line')), 'This project was priced at Jita buy; the new plan is priced at Home sell first, then Jita sell for the rest, with hauling from Jita.');
  view.dispose?.(); h.end();
});

// ---- Home as a source in Build or buy ---------------------------------------------------------------------------------------
// The rig's nodes: ENGINE (group g1, 100 units), CARBIDE (group g0, 100 units) and, with tailNodes, a second type (21013) in the Capital components group.
const T9B_TYPES = [CARBIDE, ENGINE, 21013];
/** Build or buy over a Home whose ladder holds `fills[type]` units of each type at 1000 (Jita 1300); `haul: false` turns hauling off. */
async function homeBuild(o: { home: HomeRigOpts['home']; fills?: Record<number, bigint>; haul?: boolean; structures?: WizardDeps['structures'] }) {
  const jitas = T9B_TYPES.map((t) => est(t, 1300));
  const fills = o.fills ?? {};
  let landed = false;
  const prices = {
    request: () => undefined, cell: (t: number) => jitas.find((x) => x.typeId === t),
    requestMarket: async () => { landed = true; },
    marketCell: (_m: unknown, t: number) => (landed && fills[t] !== undefined ? { typeId: t, pending: false, depth: homeDepth(1000n, fills[t]!) } : undefined),
  };
  const h = haulRig(0, { prices: jitas, more: { prices, ...(o.structures ? { structures: o.structures } : {}) } });
  const hauled = { ...haulBasis(0), home: o.home };
  if (o.haul === false) delete (hauled as { haul?: unknown }).haul;
  h.s.basis = hauled;
  const body = mount(doc.createElement('div'));
  const view = stepBuild(h.ctx, body as unknown as HTMLElement);
  await flush(); await flush(); await flush();
  const src = (): string[] => byT(body, 'buy-source').map(text).map((x) => x.replace(/^Bought at: /, ''));
  const itemSrc = (): string[] => byT(body, 'buy-source').filter((x) => x.hasClass('in-subline')).map(text);
  const group = (id: string): string[] => byT(byT(body, 'decision-row').find((x) => x.getAttribute('data-id') === id)!, 'buy-source').map(text);
  // The raw text, no-break spaces kept: text() folds every \s, U+00A0 included, into a plain space.
  const groupRaw = (id: string): string[] => byT(byT(body, 'decision-row').find((x) => x.getAttribute('data-id') === id)!, 'buy-source').map((x) => x.textContent);
  const itemRaw = (): string[] => byT(body, 'buy-source').filter((x) => x.hasClass('in-subline')).map((x) => x.textContent);
  return { ...h, body, view, src, group, itemSrc, groupRaw, itemRaw };
}
type HomeRigOpts = Parameters<typeof homeRig>[0];
const closeBuild = (h: { view: { dispose?: () => void }; r: { view: { dispose?: () => void } } }): void => { h.view.dispose?.(); h.r.view.dispose?.(); };
const openGroups = async (body: Parameters<typeof byT>[0]): Promise<void> => { for (const b of byT(body, 'group-expand')) await click(b); await flush(); };
/** Sets every group to Buy (the source line of an item row is drawn on bought rows only), then opens the groups. */
const buyItems = async (body: Parameters<typeof byT>[0]): Promise<void> => {
  const ids = byT(body, 'decision-row').map((x) => x.getAttribute('data-id'));
  for (const id of ids) {
    const row = byT(body, 'decision-row').find((x) => x.getAttribute('data-id') === id)!;
    const t = byT(row, 'decision-toggle')[0];
    if (t !== undefined) { await click(tags(t, 'button')[1]!); await flush(); await flush(); }
  }
  if (byT(body, 'decision-item').length === 0) await openGroups(body);
};

test('Build or buy (T9b): the row source reads Jita + haul with no Home, Home when Home holds the line, and the split when it holds part', async () => {
  const none = await homeBuild({ home: undefined });
  await buyItems(none.body);
  assert.ok(none.src().length >= 5, 'three groups and the items of the two groups that can be bought');
  assert.ok(none.src().every((x) => x === 'Jita + haul'), none.src().join('|'));
  closeBuild(none);
  const all = await homeBuild({ home: HOME_STATION, fills: { [CARBIDE]: 5000n, [ENGINE]: 5000n } });
  await buyItems(all.body);
  assert.equal(all.group('d0')[0], 'Home');
  assert.equal(all.group('d1')[0], 'Home');
  assert.equal(all.group('d2')[0], 'Jita + haul', 'a group of a type Home has no ladder for');
  assert.equal(all.itemSrc().filter((x) => x === 'Bought at: Home').length, 2);
  closeBuild(all);
  const part = await homeBuild({ home: HOME_STATION, fills: { [CARBIDE]: 30n } });
  await buyItems(part.body);
  assert.equal(part.group('d0')[0], 'Home 30 · Jita + haul 70');
  assert.equal(part.groupRaw('d0')[0], 'Home\u00a030 · Jita\u00a0+\u00a0haul\u00a070', 'a no-break space joins each label to its number, so a narrow cell breaks only at the separator; the copy reads the same');
  assert.ok(part.itemRaw().includes('Bought at: Home\u00a030 · Jita\u00a0+\u00a0haul\u00a070'), 'the item line keeps the pairs together too');
  assert.ok(part.itemSrc().includes('Bought at: Home 30 · Jita + haul 70'), 'the open item row agrees with its group row, as a quiet line under it');
  const line = byT(part.body, 'buy-source').find((x) => x.hasClass('in-subline'))!;
  assert.ok(line.hasClass('in-note'));
  assert.equal(line.tagName.toLowerCase(), 'p');
  const sibs = (line.parentNode as unknown as { childNodes: { getAttribute?(a: string): string | null }[] }).childNodes;
  assert.equal(sibs.findIndex((x) => x === (line as unknown)) - 1 >= 0 && sibs[sibs.findIndex((x) => x === (line as unknown)) - 1]!.getAttribute?.('data-t'), 'shortfall-line', 'it sits under the item row, after its shortfall line');
  assert.ok(byT(part.body, 'buy-source').some((x) => x.hasClass('ind-src')), 'the group row keeps its own source');
  closeBuild(part);
});

test('Build or buy (0.7.3): with a structure market as Home the Buy S head and a Home-bought row name Home; a hub-bought row names the hub', async () => {
  const structures = {
    on: () => () => undefined, request: async () => undefined,
    cell: (structureId: number, typeId: number) => ({ structureId, typeId, pending: false, state: 'ok' as const, ...(typeId === CARBIDE ? { depth: homeDepth(1000n, 5000n) } : {}) }),
  } as unknown as WizardDeps['structures'];
  const h = await homeBuild({ home: HOME_STRUCT, fills: {}, structures });
  try {
    await buyItems(h.body);
    const buyS = cls(h.body, 'in-head')[0]!.kids[2]!;
    assert.equal(text(buyS), 'Buy S');
    assert.equal(ownTitle(buyS), 'Home sell, Jita sell for what Home cannot fill');
    const titleOf = (id: string): string | null => byT(byT(h.body, 'decision-row').find((x) => x.getAttribute('data-id') === id)!, 'cost-buy')[0]!.getAttribute('title')?.replace(VERDICT, '') ?? null;
    assert.equal(h.group('d0')[0], 'Home');
    assert.match(titleOf('d0') ?? '', /^Home sell: /, 'a row Home holds in full');
    assert.equal(h.group('d1')[0], 'Jita + haul');
    assert.match(titleOf('d1') ?? '', /^Jita sell: /, 'a row Home has nothing of is bought at the hub');
  } finally { closeBuild(h); }
});

test('Build or buy: a bought row that a built row of its group partly takes names Home, under a Home that holds it in full', async () => {
  const structures = {
    on: () => () => undefined, request: async () => undefined,
    cell: (structureId: number, typeId: number) => ({ structureId, typeId, pending: false, state: 'ok' as const, depth: homeDepth(1000n, 5000n) }),
  } as unknown as WizardDeps['structures'];
  // Group "Capital components": the ENGINE row b (demand 100) and the built row bp0, which takes 40 of it: the plan buys all 100 from Home.
  tailNodes.push({ key: 'bp0', typeId: 21013, kind: 'manufacturing', activity: 1, depth: 1, stage: 'capital-components', buildCost: 1, buyCost: 1 });
  tailJobs.push({ id: 'bp0', typeId: 21013, activity: 1 });
  jobInputs.bp0 = [{ typeId: ENGINE, quantity: 40 }];
  const h = await homeBuild({ home: HOME_STRUCT, fills: {}, structures });
  try {
    await openGroups(h.body);
    const item = (key: string) => byT(h.body, 'decision-item').find((x) => x.getAttribute('data-key') === key)!;
    const buyIt = async (key: string): Promise<void> => { await click(tags(byT(item(key), 'decision-toggle')[0]!, 'button')[1]!); await flush(); await flush(); };
    await buyIt('b'); await buyIt('c');
    const titleOf = (key: string): string | null => ownTitle(byT(item(key), 'cost-buy')[0]!);
    assert.match(titleOf('b') ?? '', /^Home sell: /, 'all 100 units come from Home, also the 40 that bp0 takes');
    assert.match(titleOf('c') ?? '', /^Home sell: /, 'a fully bought Home row still names Home');
    assert.deepEqual(h.itemSrc().sort(), ['Bought at: Home', 'Bought at: Home'], 'one quiet line per bought row, each names Home');
  } finally { resetTotals(); closeBuild(h); }
});

test('Build or buy (IND-DOCKED review): a row set to Build draws no Bought at line, a Buy row does', async () => {
  const h = await homeBuild({ home: HOME_STATION, fills: { [CARBIDE]: 5000n, [ENGINE]: 5000n } });
  await openGroups(h.body);
  assert.deepEqual(h.itemSrc(), [], 'every item is on Build: nothing is bought');
  await buyItems(h.body);
  assert.ok(h.itemSrc().length > 0, 'the Buy rows say where their units come from');
  closeBuild(h);
});

test('Build or buy (T9b): with hauling off the source names the hub alone', async () => {
  const none = await homeBuild({ home: undefined, haul: false });
  assert.ok(none.src().length >= 3);
  assert.ok(none.src().every((x) => x === 'Jita'), none.src().join('|'));
  closeBuild(none);
  const part = await homeBuild({ home: HOME_STATION, fills: { [CARBIDE]: 30n }, haul: false });
  assert.equal(part.group('d0')[0], 'Home 30 · Jita 70');
  assert.equal(part.groupRaw('d0')[0], 'Home\u00a030 · Jita\u00a070');
  closeBuild(part);
});

test('Build or buy (T9b): a group row sums the Home and Jita parts of its lines', async () => {
  tailNodes.push({ key: 'bp0', typeId: 21013, kind: 'manufacturing', activity: 1, depth: 1, stage: 'capital-components', buildCost: 1, buyCost: 1 });
  tailJobs.push({ id: 'bp0', typeId: 21013, activity: 1 });
  nodeCover.b = { stock: 0, demand: 100, buildCost: 1001, buyCost: 900 };
  nodeCover.bp0 = { stock: 0, demand: 10, buildCost: 1501, buyCost: 2000 };
  try {
    const h = await homeBuild({ home: HOME_STATION, fills: { [ENGINE]: 30n, 21013: 4n } });
    const row = byT(h.body, 'decision-row').find((x) => text(x).includes('Capital components'))!;
    assert.deepEqual(byT(row, 'buy-source').map(text), ['Home 34 · Jita + haul 76'], 'Home 30 + 4, Jita 70 + 6');
    assert.deepEqual(byT(row, 'buy-source').map((x) => x.textContent), ['Home\u00a034 · Jita\u00a0+\u00a0haul\u00a076'], 'the group sum keeps each label with its number');
    closeBuild(h);
  } finally { resetTotals(); }
});

test('Build or buy (T9b): Home at the hub reads Home', async () => {
  const hub = await homeBuild({ home: { v: 1, kind: 'hub', hub: 'jita' } as never });
  assert.equal((await fullPlan(hub.ctx)).home?.atHub, true);
  assert.ok(hub.src().length >= 3);
  assert.ok(hub.src().every((x) => x === 'Home'), hub.src().join('|'));
  closeBuild(hub);
});


// ---- The Prices row (Jita sell or Jita buy) with its change line and Undo ------------------------------------------------------
const SIDE_AT = '2026-12-04T11:59:00Z', SIDE_EXP = '2026-12-04T13:00:00Z';
/** Every type's Jita book: sell 1300, best bid 1200, so a plan priced at the bid differs from one priced at the sell. */
const sideCell = (t: number): PriceCell => ({ typeId: t, state: 'depth', pending: false, depth: { ladder: [{ price: 1300n, qty: 100000n }], buyLadder: [{ price: 1200n, qty: 100000n }], fetchedAt: SIDE_AT, expiresAt: SIDE_EXP, pages: 1 } }) as unknown as PriceCell;
const sidePrices = { request: async () => undefined, cell: sideCell, requestMarket: async () => undefined, marketCell: () => undefined, on: () => () => undefined } as unknown as WizardDeps['prices'];
const SIDE_V2 = (side: 'sell' | 'buy', f = { side: false, home: true, haul: true }): NonNullable<ReturnType<typeof newState>['basis']> => ({ v: 2, side, hub: 'jita', from: f });
/** Build or buy over a hand-built wizard state (the plan's total is the unit price of type 34 the call carried, so the side shows in it). */
async function sideBuild(basis: ReturnType<typeof newState>['basis'] = null, settings?: Settings, more: { market?: MyMarket | null; characters?: Array<{ id: number; name: string }>; deps?: Partial<WizardDeps>; selected?: { typeId: number; name: string; group: number; category: number }; skills?: RigOpts['skills'] } = {}, assume: Partial<ReturnType<typeof newState>['assume']> = {}) {
  cost34.on = true;
  const { deps: extraDeps, ...rest } = more;
  const h = haulRig(null, { ...(settings !== undefined ? { settings } : {}), ...rest, prices: [sideCell(34)], more: { prices: sidePrices, ...(extraDeps ?? {}) } });
  h.s.basis = basis === null ? null : structuredClone(basis);
  h.s.assume = { ...h.s.assume, ...structuredClone(assume) };
  const body = mount(doc.createElement('div'));
  const view = stepBuild(h.ctx, body as unknown as HTMLElement);
  await flush(); await flush(); await flush();
  const btns = (): El[] => tags(one(body, 'assume-side'), 'button');
  const pressed = (): string[] => btns().map((b) => b.getAttribute('aria-pressed') ?? '');
  const row = (): El => byT(body, 'assume-row').find((x) => x.getAttribute('data-id') === 'prices')!;
  const done = (): void => { cost34.on = false; view.dispose?.(); h.r.view.dispose?.(); };
  return { ...h, body, view, btns, pressed, row, done };
}
type SideBuild = Awaited<ReturnType<typeof sideBuild>>;












test('Prices (T10): Review names the side the plan is priced at, and the old-basis line follows it', async () => {
  cost34.on = true;
  try {
    for (const side of ['sell', 'buy'] as const) {
      const h = haulRig(null, { prices: [sideCell(34)], more: { prices: sidePrices } });
      h.s.basis = SIDE_V2(side);
      h.s.oldBasis = { side: 'buy', hub: 'jita' };
      const body = mount(doc.createElement('div'));
      const view = stepReview(h.ctx, body as unknown as HTMLElement);
      await flush(); await flush();
      assert.equal(text(one(body, 'price-basis-line')), side === 'buy' ? 'Priced at Jita buy (Jita sell for 1 formula), read 1 min ago.' : `Priced at Jita ${side}, read 1 min ago.`);
      assert.equal(text(one(body, 'old-basis-line')), `This project was priced at Jita buy; the new plan is priced at Jita ${side}${side === 'buy' ? ' (Jita sell for 1 formula)' : ''}.`);
      view.dispose?.(); h.r.view.dispose?.();
    }
    const n = haulRig(null, { prices: [sideCell(34)], more: { prices: sidePrices } });
    const body = mount(doc.createElement('div'));
    const view = stepReview(n.ctx, body as unknown as HTMLElement);
    await flush(); await flush();
    assert.equal(text(one(body, 'price-basis-line')), 'Priced at Jita sell, read 1 min ago.', 'no basis reads as sell');
    view.dispose?.(); n.r.view.dispose?.();
  } finally { cost34.on = false; }
});

// ---- A draft keeps its price side; the pressed side follows the basis; Reset clears an older note --------------------------



// ---- A new project copies the defaults ------------------------------------------------------------------------------------
const D_HOME: MyMarket = { v: 1, kind: 'station', stationId: 60099999, systemId: 30000001, regionId: 10000001, name: 'Home' };
const D_HAUL = { rateH: 100_000, feeE4: 200, maxM3E4: 3_000_000, minRewardH: 5_000 };
const D_ALL = { v: 2, side: 'buy', hub: 'jita', home: D_HOME, haul: D_HAUL, from: { side: true, home: true, haul: true } };
const D_SETTINGS = (): Settings => ({ hub: 'jita', defaults: { side: 'buy', haul: { ...D_HAUL }, slotLimits: { '90000001': { manufacturing: 2 } } as never } });

test('Defaults (T11): a new draft copies defaults with from flags true', async () => {
  const r = rig({ profiles: [AZB, SOT], settings: D_SETTINGS(), market: D_HOME });
  try {
    await toBuild(r); await flush();
    const d = last(r);
    assert.deepEqual(d.input.priceBasis, D_ALL);
    assert.deepEqual(d.assume, { longestJobS: 2_592_000, slotLimits: { '90000001': { manufacturing: 2 } }, fromSlots: true });
  } finally { r.view.dispose(); }
});

test('Defaults (T11): a rig store without getSettings keeps no basis and the plain assume', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  try {
    await toBuild(r); await flush();
    assert.equal(last(r).input.priceBasis, undefined);
    assert.deepEqual(last(r).assume, { longestJobS: 2_592_000, fromSlots: true });
  } finally { r.view.dispose(); }
});

test('Defaults (T11): a new project starts at a 30 d longest job', async () => {
  const reqs: CreateRequest[] = [];
  const r = rig({ profiles: [AZB, SOT], settings: D_SETTINGS(), market: D_HOME, storeFull: false, create: async (q) => { reqs.push(structuredClone(q)); return 'p-1'; } });
  try {
    await toReview(r);
    assert.equal(last(r).assume?.longestJobS, 2_592_000);
    await click(one(r.root, 'create'));
    assert.equal(reqs.length, 1);
    assert.equal(reqs[0]!.assume?.longestJobS, 2_592_000);
    assert.deepEqual(reqs[0]!.assume?.slotLimits, { '90000001': { manufacturing: 2 } });
  } finally { r.view.dispose(); }
});

test('Defaults (T11): changing the defaults later leaves an existing project\'s basis and assume unchanged', async () => {
  const reqs: CreateRequest[] = [];
  const settings = D_SETTINGS();
  const store = await Store.open(new FakeStorage(), { now: () => NOW });
  let make: ((q: CreateRequest) => Promise<string | void>) | null = null;
  const r = rig({ profiles: [AZB, SOT], settings, market: D_HOME, store, storeFull: false, create: async (q) => { reqs.push(structuredClone(q)); return make!(q); } });
  make = wizardCreate({ store, client: { plan: async (p: Record<string, unknown>) => ({ ...(await r.cl.plan(p) as object), engineVersion: '2.1.0', sdeBuild: '3682781_20261110', ...('frozen' in p ? { frozen: { attempts: {}, runCaps: {}, blueprints: {} } } : {}) }), recipe: r.cl.recipe, search: r.cl.search }, clock: { now: () => NOW } });
  try {
    await toReview(r);
    await click(one(r.root, 'create'));
    for (let i = 0; i < 50 && store.getProjectIndex().length === 0; i++) await sleep(5);
    assert.equal(store.getProjectIndex().length, 1, `the project is stored: ${byT(r.root, 'msg-error').map(text).join('|')}`);
    const was = structuredClone({ basis: reqs[0]!.input.priceBasis, assume: reqs[0]!.assume });
    assert.deepEqual(was.basis, D_ALL);
    const stored = store.getRev(store.getProjectIndex()[0]!.id, 1)!;
    assert.deepEqual(stored.input.priceBasis, D_ALL, 'revision 1 stores the basis the project was made with');
    assert.deepEqual(stored.assume, was.assume, 'and its assume');
    settings.defaults = { side: 'sell', haul: { ...D_HAUL, rateH: 7 }, slotLimits: { '90000001': { manufacturing: 9 } } as never };
    settings.hub = 'amarr';
    assert.deepEqual({ basis: reqs[0]!.input.priceBasis, assume: reqs[0]!.assume }, was, 'the request is a copy');
    // A wizard opened now copies the new defaults, and the existing project keeps its own.
    const r2 = rig({ profiles: [AZB, SOT], settings, market: D_HOME });
    try {
      await toBuild(r2); await flush();
      assert.equal((last(r2).input.priceBasis as { side: string }).side, 'sell');
      assert.equal((last(r2).input.priceBasis as { haul: { rateH: number } }).haul.rateH, 7);
    } finally { r2.view.dispose(); }
    assert.deepEqual({ basis: reqs[0]!.input.priceBasis, assume: reqs[0]!.assume }, was);
    const after = store.getRev(store.getProjectIndex()[0]!.id, 1)!;
    assert.deepEqual({ basis: after.input.priceBasis, assume: after.assume }, was, 'the stored revision 1 keeps its own');
  } finally { r.view.dispose(); }
});

test('Defaults (T12c): a default edited on Projects > Defaults reaches a new draft and leaves an existing project unchanged', async () => {
  const reqs: CreateRequest[] = [];
  const settings = D_SETTINGS();
  const r = rig({ profiles: [AZB, SOT], settings, market: D_HOME, storeFull: false, create: async (q) => { reqs.push(q); return 'p-1'; } });
  try {
    await toReview(r);
    await click(one(r.root, 'create'));
    // The request object itself is kept (not a clone), so a later write into it would show.
    assert.deepEqual(reqs[0]!.input.priceBasis, D_ALL);
    assert.deepEqual(reqs[0]!.assume?.slotLimits, { '90000001': { manufacturing: 2 } });
    // The panel edits the very Settings the wizard reads.
    const panel = mountDefaults({
      store: {
        getSettings: () => structuredClone(settings),
        setSettings: async (n: Settings) => { for (const k of Object.keys(settings)) delete (settings as Record<string, unknown>)[k]; Object.assign(settings, structuredClone(n)); },
        getMarket: () => D_HOME, setMarket: async () => undefined, clearMarket: async () => undefined, listFacilities: () => [],
      } as never,
      pilots: () => [{ id: 90000001, name: 'Pilot A' }], hub: 'jita',
      cache: { cell: () => undefined, requestMarket: async () => undefined, marketCell: () => undefined } as never,
    });
    const at = (t: string): El => (panel.el as unknown as El).querySelectorAll(`[data-t="${t}"]`)[0]!;
    const edit = async (e: El, v: string): Promise<void> => { e.value = v; e.fire('change'); await flush(); };
    at('defaults-side').kids[0]!.fire('click'); await flush();
    await edit(at('defaults-rate'), '7');
    await edit(at('slot-cell'), '9');
    assert.equal(settings.defaults?.side, 'sell');
    assert.equal(settings.defaults?.haul?.rateH, 700);
    assert.equal(settings.defaults?.haul?.feeE4, 200, 'the other hauling values stay');
    assert.deepEqual(reqs[0]!.input.priceBasis, { v: 2, side: 'buy', hub: 'jita', home: D_HOME, haul: { rateH: 100_000, feeE4: 200, maxM3E4: 3_000_000, minRewardH: 5_000 }, from: { side: true, home: true, haul: true } }, 'the saved project keeps its own side and haul');
    assert.deepEqual(reqs[0]!.assume?.slotLimits, { '90000001': { manufacturing: 2 } }, 'and its own slot limits');
    const r2 = rig({ profiles: [AZB, SOT], settings, market: D_HOME });
    try {
      await toBuild(r2); await flush();
      assert.equal((last(r2).input.priceBasis as { side: string }).side, 'sell');
      assert.equal((last(r2).input.priceBasis as { haul: { rateH: number } }).haul.rateH, 700);
      assert.deepEqual(last(r2).assume?.slotLimits, { '90000001': { manufacturing: 9 } });
    } finally { r2.view.dispose(); }
  } finally { r.view.dispose(); }
});

test('Defaults (T11): restore precedence: a v2 draft keeps its basis, a v1 draft clears the seed, a draft without a basis keeps the seed', async () => {
  const a = rig({ profiles: [AZB, SOT] });
  await toBuild(a);
  const base = structuredClone(last(a));
  a.view.dispose();
  const open = async (priceBasis: unknown, assume?: WizardDraft['assume']): Promise<ReturnType<typeof rig>> => {
    const d = structuredClone(base);
    delete (d.input as Record<string, unknown>).priceBasis; delete d.assume;
    if (priceBasis !== undefined) (d.input as Record<string, unknown>).priceBasis = priceBasis;
    if (assume !== undefined) d.assume = assume;
    const r = rig({ profiles: [AZB, SOT], draft: d, settings: D_SETTINGS(), market: D_HOME });
    await r.view.ready;
    await click(one(r.root, 'draft-continue')); await flush(); await flush();
    return r;
  };
  const own = { v: 2, side: 'sell', hub: 'jita', from: { side: false, home: true, haul: true } };
  const v2 = await open(own, { longestJobS: 3600, fromSlots: false });
  assert.deepEqual(last(v2).input.priceBasis, own, 'a v2 draft keeps its basis');
  assert.deepEqual(last(v2).assume, { longestJobS: 3600, fromSlots: false }, 'a draft assume is kept');
  v2.view.dispose();
  const v1 = await open({ v: 1, side: 'buy', hub: 'jita' });
  assert.equal(last(v1).input.priceBasis, undefined, 'a v1 draft clears the seed');
  assert.deepEqual(last(v1).assume, { longestJobS: 2_592_000, slotLimits: { '90000001': { manufacturing: 2 } }, fromSlots: true }, 'no draft assume keeps the seed');
  v1.view.dispose();
  const bad = await open({ v: 2, side: 'buy', hub: 'jita' });
  assert.equal(last(bad).input.priceBasis, undefined, 'a v2 without a valid from clears the seed');
  bad.view.dispose();
  const none = await open(undefined);
  assert.deepEqual(last(none).input.priceBasis, D_ALL, 'a draft without a basis keeps the seeded one');
  none.view.dispose();
});



test('the wizard\'s plan call is capped by the draft\'s slot limits', async () => {
  const storage = new FakeStorage();
  const skills = { 90000001: MAIN_SKILLS, 90000002: null };
  const r = rig({ profiles: [AZB, SOT], characters: TWO, skills, store: await Store.open(storage) });
  await toBuild(r);
  const open = (lastPlan(r).snapshots as { slots: Record<string, Record<string, number>> }).slots;
  assert.equal(open['90000001']!.manufacturing, 6, 'the live total, no limit');
  const draft = storage.peek(DRAFT_KEY) as WizardDraft;
  storage.poke(DRAFT_KEY, { ...draft, assume: { longestJobS: 2_592_000, fromSlots: false, slotLimits: { '90000001': { manufacturing: 2 } } } });
  const b = rig({ profiles: [AZB, SOT], characters: TWO, skills, store: await Store.open(storage) });
  await b.view.ready;
  await click(one(b.root, 'draft-continue'));
  await next(b.root);
  const snap = (lastPlan(b).snapshots as { slots: Record<string, Record<string, number>> }).slots;
  assert.equal(snap['90000001']!.manufacturing, 2, 'the draft\'s limit caps the pilot');
  assert.equal(snap['90000001']!.science, open['90000001']!.science, 'a kind with no limit keeps the live count');
  assert.deepEqual(snap['90000002'], open['90000002'], 'a pilot with no limit is unchanged');
});

// ---- Assumptions edit the draft's Home, hauling and slot limits.
const PILOTS = [{ id: 90000001, name: 'Pilot A' }, { id: 90000002, name: 'Pilot B' }];









/** The deps a structure pick needs: a roster, the host's question (answered by `ask`, held while `ask.gate` is), and a name read held by `name.gate`. */














// ---- The lock across redraws, picks kept while busy, slot focus after the attach, the revert candidate, the notice ----
/** Holds the first plan call made after it is set (an apply's re-plan); later calls (a re-price) go through. */






// ---- The focus goes back after a re-plan only when it was lost; the Tab state is cleared on blur ----
/** A control outside the wizard (the shell's search box): attached, so it can take the focus. */







// ---- A Tech II target plans invention with the pilots' lowest skill levels ----------------------------------------------
const T2_SEL = { typeId: TECH2, name: 'Zeta Tech Two Hull', group: 358, category: 6 };
const pilotSkills = (sci: number, enc: number): EsiSkills => ({ skills: [...SCIENCE_IDS.map((i) => ({ skill_id: i, active_skill_level: sci })), ...ENCRYPTION_IDS.map((i) => ({ skill_id: i, active_skill_level: enc }))] });
const PILOT_SKILLS = { 90000001: pilotSkills(4, 3), 90000002: pilotSkills(2, 0) };
/** The Build step over the Tech II hull (or the Avatar) with two pilots whose skills differ; `inv` is a draft the test sets before the plan runs. */
async function invBuild(o: { settings?: Settings; tech?: boolean; skills?: RigOpts['skills'] } = {}) {
  return sideBuild(SIDE_V2('sell'), o.settings ?? { defaults: {} }, { characters: PILOTS, skills: o.skills ?? PILOT_SKILLS, ...(o.tech === false ? {} : { selected: T2_SEL }) });
}
const planInputs = (h: SideBuild): Array<Record<string, unknown>> => h.plans().map((x) => x as unknown as Record<string, unknown>);
const realPlans = (h: SideBuild): Array<Record<string, unknown>> => planInputs(h).filter((x) => 'snapshots' in x);
const invOf = (h: SideBuild): Record<string, unknown> | undefined => (inputOf(h.ctx, targetsOf(h.s)!) as Record<string, unknown>).invention as Record<string, unknown> | undefined;

test('Invention (T13): a Tech II target is asked once with zero skills, and the plan then carries the pilots\' lowest levels', async () => {
  const h = await invBuild();
  try {
    const det = planInputs(h).filter(isDetect);
    assert.equal(det.length, 1, 'one detection call');
    assert.deepEqual(det[0]!.invention, { enabled: true, science1: 0, science2: 0, encryption: 0, decryptorTypeId: 0 });
    assert.equal(h.s.invents, true);
    assert.deepEqual(h.s.invDefault, { science1: 2, science2: 2, encryption: 0 });
    const last = realPlans(h).at(-1)!;
    assert.deepEqual(last.invention, { enabled: true, science1: 2, science2: 2, encryption: 0, decryptorTypeId: 0 });
    assert.equal(realPlans(h).every((x) => x.invention !== undefined), true, 'every real plan of a Tech II target carries it');
  } finally { h.done(); }
});

test('Invention (T13): a newer target set during the invention question leaves the older plan its invention block', async () => {
  const h = await invBuild();
  try {
    const before = realPlans(h).length;
    // Set A's plan is asked (a Buy key makes it a new plan); in the gap before it reads the state, set B's question clears the shared answer.
    const a = fullPlan(h.ctx, new Set(['zz']));
    void inventsOf(h.ctx, [{ typeId: AVATAR, quantity: 1, goal: h.s.goal }]);
    assert.equal(h.s.invents, null, 'set B cleared the shared answer');
    await a;
    const made = realPlans(h).slice(before);
    assert.equal(made.length > 0, true, 'set A was planned');
    assert.equal(made.every((x) => x.invention !== undefined), true, 'every plan of set A carries the invention block');
  } finally { h.done(); }
});

test('Invention (T13): assume.invention wins over the pilots\' default in the input', async () => {
  const h = await invBuild();
  try {
    h.s.assume = { ...h.s.assume, invention: { science1: 5, science2: 4, encryption: 3, fromSkills: false } };
    assert.deepEqual(invOf(h), { enabled: true, science1: 5, science2: 4, encryption: 3, decryptorTypeId: 0 });
  } finally { h.done(); }
});

test('Invention (T13): a Tech I target sends no invention and the pilots\' skills do not touch its input', async () => {
  const a = await invBuild({ tech: false });
  const b = await invBuild({ tech: false, skills: { 90000001: pilotSkills(1, 1), 90000002: pilotSkills(5, 5) } });
  try {
    assert.equal(a.s.invents, false);
    assert.equal(realPlans(a).every((x) => !('invention' in x)), true, 'no real plan carries the key');
    assert.equal('invention' in (inputOf(a.ctx, targetsOf(a.s)!) as Record<string, unknown>), false);
    assert.equal(JSON.stringify(inputOf(a.ctx, targetsOf(a.s)!)), JSON.stringify(inputOf(b.ctx, targetsOf(b.s)!)), 'the pilots\' skills leave the input alone');
  } finally { a.done(); b.done(); }
});

test('Invention (T13): the stored confidence is clamped to 9999 and left out at 0 or when absent', async () => {
  for (const [conf, want] of [[10000, 9999], [7500, 7500], [0, undefined], [undefined, undefined]] as const) {
    const h = await invBuild({ settings: { defaults: {}, ...(conf !== undefined ? { inventionConfidence: conf } : {}) } });
    try {
      const inv = invOf(h)!;
      assert.equal(inv.confidenceE4, want, `confidence ${conf}`);
      assert.equal('confidenceE4' in inv, want !== undefined, `key present for ${conf}`);
    } finally { h.done(); }
  }
});

test('Invention (T13): a failed detection fails the plan and plans no Tech II target without invention', async () => {
  planHook.fn = async (p) => { if (isDetect(p)) throw new Error('engine down'); };
  const h = await sideBuild(SIDE_V2('sell'), { defaults: {} }, { characters: PILOTS, skills: PILOT_SKILLS, selected: T2_SEL });
  try {
    await assert.rejects(fullPlan(h.ctx), /engine down/);
    assert.equal(h.s.invents, null);
    assert.equal(h.s.inv, null, 'the failed question is not cached');
    assert.equal(realPlans(h).length, 0, 'no plan was made without the question answered');
  } finally { planHook.fn = null; h.done(); }
});

test('Invention (T13): with a failed detection the Review step shows the plan failure and Create stays off', async () => {
  // Create's own await of the detection is a safety net: the Build/Review blocking already stops the click, so no project is made without the question answered.
  const reqs: CreateRequest[] = [];
  techTwo.on = true;
  const storage = new FakeStorage();
  const a = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
  await toWho(a);
  a.view.dispose();
  const draft = storage.peek(DRAFT_KEY) as WizardDraft;
  storage.poke(DRAFT_KEY, { ...draft, step: 7 });
  planHook.fn = async (p) => { if (isDetect(p)) throw new Error('engine down'); };
  const b = rig({ profiles: [AZB, SOT], store: await Store.open(storage), create: async (q) => { reqs.push(q); return 'x'; } });
  try {
    await b.view.ready;
    await click(one(b.root, 'draft-continue'));
    await flush(); await flush();
    const create = one(b.root, 'create');
    assert.equal(create.getAttribute('disabled') !== null, true, 'Create is off');
    await click(create);
    assert.equal(reqs.length, 0, 'nothing was created');
    assert.equal(text(b.root).includes('engine down'), true, 'the plan failure is shown');
  } finally { planHook.fn = null; techTwo.on = false; b.view.dispose(); }
});







// ---- The inputs of an invention plan are priced like any other node --------------------------------------------------------
/** A price cache that records each request and answers a cell for every type. */
function invPrices() {
  const asked: number[][] = [], homeAsked: number[][] = [];
  const prices = {
    requestQuick: async (ids: readonly number[]) => { asked.push([...ids]); },
    request: async (ids: readonly number[]) => { asked.push([...ids]); },
    cell: (t: number): PriceCell | undefined => est(t, 1000 + t % 7),
    requestMarket: async (_m: unknown, ids: readonly number[]) => { homeAsked.push([...ids]); },
    marketCell: () => undefined,
    on: () => () => undefined,
  };
  return { prices: prices as unknown as WizardDeps['prices'], asked, homeAsked };
}
test('Invention prices (F1): a Tech II target asks the price of the datacore and the plan carries its snapshot, signed in or not', async () => {
  for (const signed of [true, false]) {
    const ip = invPrices();
    const h = haulRig(null, { selected: T2_SEL, prices: [est(34, 1000)], characters: signed ? [PILOTS[0]!] : [], ...(signed ? { skills: { 90000001: pilotSkills(4, 3) } } : {}), more: { prices: ip.prices } });
    try {
      await fullPlan(h.ctx);
      assert.equal(ip.asked.flat().includes(DATACORE), true, `signed ${signed}: the datacore is asked`);
      assert.equal(h.plans().at(-1)!.snapshots?.prices?.[String(DATACORE)] !== undefined, true, `signed ${signed}: the plan counts its price`);
    } finally { h.r.view.dispose(); }
  }
});
test('Invention prices (F1): a Tech I target asks exactly the types of its plan', async () => {
  const ip = invPrices();
  const h = haulRig(null, { prices: [est(34, 1000)], more: { prices: ip.prices } });
  try {
    await fullPlan(h.ctx);
    assert.deepEqual(ip.asked.flat(), [AVATAR, ENGINE, CARBIDE, 34, CARBIDE_FORMULA]);
  } finally { h.r.view.dispose(); }
});
test('Invention prices (F1, carry-AA): a Tech I target does not read the nodes its invention question answers (the yes gate)', async () => {
  const ip = invPrices();
  detectExtra.on = true;
  const h = haulRig(null, { prices: [est(34, 1000)], more: { prices: ip.prices } });
  try {
    await fullPlan(h.ctx);
    assert.equal(ip.asked.flat().includes(EXTRA_NODE), false, 'a node of the question of a target that does not invent is not asked');
    assert.deepEqual(ip.asked.flat(), [AVATAR, ENGINE, CARBIDE, 34, CARBIDE_FORMULA]);
  } finally { detectExtra.on = false; h.r.view.dispose(); }
});
test('Invention prices (F1, carry-AA): the invention and copy blueprints are not priced, stocked or sized; the datacore is', async () => {
  const ip = invPrices();
  const h = haulRig(null, { selected: T2_SEL, prices: [est(34, 1000)], more: { prices: ip.prices } });
  try {
    await fullPlan(h.ctx);
    const lv = await liveOf(h.ctx);
    const asked = ip.asked.flat();
    for (const bp of [21016, COPY_BP]) {
      assert.equal(asked.includes(bp), false, `blueprint ${bp} is not priced`);
      assert.equal(lv.typeIds.includes(bp), false, `blueprint ${bp} is not read`);
      assert.equal(h.plans().at(-1)!.snapshots?.prices?.[String(bp)] === undefined, true, `blueprint ${bp} has no price snapshot`);
    }
    assert.equal(lv.typeIds.includes(DATACORE), true, 'the datacore is read');
  } finally { h.r.view.dispose(); }
});
test('Invention prices (F1, carry-AA): changing the targets while an older read waits leaves the invention answer of the newer set', async () => {
  const h = haulRig(null, {});
  let held = false, release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  planHook.fn = async (p) => { if (!isDetect(p) && !held) { held = true; await gate; } };
  try {
    const targetsA = targetsOf(h.s)!;
    const a = liveOf(h.ctx);
    await flush();
    h.s.selected = T2_SEL as never;
    const targetsB = targetsOf(h.s)!;
    assert.equal(await inventsOf(h.ctx, targetsB), true, 'set B invents');
    release();
    await a.catch(() => undefined);
    await flush(); await flush();
    assert.equal(h.s.inv?.key, JSON.stringify(targetsB), 'the cache answers for set B, not set A');
    assert.equal(h.s.invents, true, 'invents is the answer for set B');
    assert.notEqual(JSON.stringify(targetsA), JSON.stringify(targetsB));
  } finally { planHook.fn = null; h.r.view.dispose(); }
});
test('Invention prices (F1): a failed question is asked again; the read made meanwhile leaves out the datacore and is dropped', async () => {
  const ip = invPrices();
  let fail = true;
  planHook.fn = async (p) => { if (isDetect(p) && fail) { fail = false; throw new Error('engine down'); } };
  const h = haulRig(null, { selected: T2_SEL, prices: [est(34, 1000)], more: { prices: ip.prices } });
  try {
    const first = await liveOf(h.ctx);
    assert.equal(first.typeIds.includes(DATACORE), false, 'the first read resolves without the datacore');
    await flush();
    assert.equal(h.s.live, null, 'the read is dropped once it settles');
    const second = await liveOf(h.ctx);
    assert.equal(second.typeIds.includes(DATACORE), true, 'the next read asks again and holds it');
    assert.equal(ip.asked.flat().includes(DATACORE), true);
  } finally { planHook.fn = null; h.r.view.dispose(); }
});
test('Invention prices (F1): with a usable haul and a Home market the volume and Home reads ask the datacore too', async () => {
  const ip = invPrices();
  const vol: number[][] = [];
  const h = haulRig(500_000, { selected: T2_SEL, prices: [est(34, 1000)], volumes: async (ids) => { vol.push([...ids]); return new Map(ids.map((i) => [i, 0.01] as const)); }, more: { prices: ip.prices } });
  h.s.basis = { ...h.s.basis!, home: { ...HOME_STATION, stationId: 60099998 } };
  try {
    await fullPlan(h.ctx);
    assert.equal(vol.flat().includes(DATACORE), true, 'the volume read asks the datacore');
    assert.equal(ip.homeAsked.flat().includes(DATACORE), true, 'the Home read asks the datacore');
  } finally { h.r.view.dispose(); }
});

const RID = pid(0x93);
/** The stub chain's node keys as the store wants them (`<typeId>:<activity>`): a project with an assignmentUnit must pass validation. */
const REAL_KEY: Record<string, string> = { a: `${AVATAR}:1`, b: `${ENGINE}:1`, c: `${CARBIDE}:11`, d: '34:0' };
/** The stub's plan with real node keys: keys in the call go back to the stub's, keys in the answer go out real; each call and answer is kept. */
function realKeyed(stub: ReturnType<typeof client>, seen: Array<{ p: Record<string, unknown>; a: Record<string, unknown> }>): (p: Record<string, unknown>) => Promise<Record<string, unknown>> {
  const back: Record<string, string> = Object.fromEntries(Object.entries(REAL_KEY).map(([k, v]) => [v, k]));
  const rekey = (o: unknown, m: Record<string, string>): unknown => (typeof o === 'object' && o !== null && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).map(([k, v]) => [m[k] ?? k, v])) : o);
  return async (p) => {
    const q = structuredClone(p);
    for (const f of ['decisions', 'assignmentUnit', 'splits']) if (q[f] !== undefined) q[f] = rekey(q[f], back);
    const a = await stub.plan(q) as Record<string, unknown>;
    seen.push({ p: q, a });
    // A job id is `<typeId>:<activity>:<ordinal>` in the engine; the stub names a job after its node.
    const id = (k: unknown): unknown => (REAL_KEY[k as string] === undefined ? k : `${REAL_KEY[k as string]}:1`);
    const nodes = (a.nodes as Array<Record<string, unknown>>).map((n) => ({ ...n, key: REAL_KEY[n.key as string] ?? n.key, jobIds: (n.jobIds as unknown[]).map(id) }));
    const jobs = (a.jobs as Array<Record<string, unknown>>).map((j) => ({ ...j, id: id(j.id) }));
    return { ...a, nodes, jobs, criticalPath: ((a.criticalPath ?? []) as unknown[]).map(id) };
  };
}
// ---- The wizard pools pilots in roster order, the Track by character id; a tie at load 0
// went to the first pilot of each pool, so a no-change Track re-plan moved nodes between pilots. Both now break ties by character id.
test('P3: a wizard plan whose roster is not in id order keeps its assignmentUnit and finish time through a no-change Track re-plan', async () => {
  const roster = [{ id: 90000002, name: 'Pilot B' }, { id: 90000001, name: 'Pilot A' }];
  const reqs: CreateRequest[] = [];
  jobRuns.on = true; pilotBias.on = true;
  try {
    const wz = client();
    const wizSeen: Array<{ p: Record<string, unknown>; a: Record<string, unknown> }> = [];
    const r = rig({ profiles: [AZB, SOT], characters: roster, skills: { 90000001: MAIN_SKILLS, 90000002: MAIN_SKILLS }, create: async (q) => { reqs.push(q); return 'x'; },
      extra: { client: { ...wz, plan: realKeyed(wz, wizSeen) } as unknown as WizardDeps['client'] } });
    await toBuild(r);
    await next(r.root);
    await click(one(r.root, 'create'));
    r.view.dispose();
    assert.equal(reqs.length, 1);
    const saved = reqs[0]!.input;
    const unit = saved.assignmentUnit as Record<string, { member: string; characterId: number }> | undefined;
    assert.ok(unit !== undefined && new Set(Object.values(unit).map((u) => u.characterId)).size === 2, 'the wizard spread the plan over both pilots');
    // The wizard also plans each Buy-instead what-if (with decisions); the saved plan is the one without, as the saved input has none.
    assert.equal(saved.decisions, undefined);
    const wizPass2 = [...wizSeen].reverse().find((x) => x.p.assignmentUnit !== undefined && x.p.decisions === undefined);
    assert.ok(wizPass2 !== undefined, 'the wizard ran the load assignment');
    const finishOf = (a: unknown): number => Math.max(...((a as { jobs: Array<{ end: number }> }).jobs.map((j) => j.end)));
    const wizFinish = finishOf(wizPass2.a);

    const store = await Store.open(new FakeStorage(), { now: () => T0 });
    await project(store, { id: RID, created: T0, input: structuredClone(saved) as Record<string, unknown> });
    const answers: Array<{ p: Record<string, unknown>; a: Record<string, unknown> }> = [];
    const eng = realKeyed(client(), answers);
    const track = {
      plan: async (p: unknown) => ({ ...await eng(p as Record<string, unknown>), engineVersion: '2.3.0', sdeBuild: 's', frozen: { attempts: {}, runCaps: {}, blueprints: {} }, stockTaken: [], carried: {} }),
      track: async () => ({ plan: { nodes: [], jobs: [] }, jobs: [], record: [], warnings: [], drift: [], replanBase: { stock: {}, stockPlaces: [], wip: {}, rows: {}, facts: [] } }),
      recipe: () => Promise.reject(new Error('unused')),
      search: () => Promise.reject(new Error('unused')),
    } as unknown as ReplanClient;
    const sent = (wizPass2.p.snapshots as { skills: Record<string, Skills> }).skills;
    const charSkills = new Map(Object.entries(sent).map(([k, v]) => [Number(k), v] as const));
    assert.equal(charSkills.size, 2, 'the wizard sent both pilots\' skills');
    const live = { ok: true as const, value: { now: T0 + 3_600_000, skills: RSKILLS, stock: [], stockAsOf: T0, jobs: [], jobsAsOf: T0, charSkills } };
    const p = await planReplan(store, track, { id: RID }, live, {});
    assert.ok(p.ok, JSON.stringify(p));
    assert.deepEqual(p.draft.rev.input.assignmentUnit, unit, 'the re-plan keeps every node with its pilot');
    const trackPass2 = [...answers].reverse().find((x) => x.p.assignmentUnit !== undefined);
    assert.ok(trackPass2 !== undefined, 'the re-plan ran the load assignment');
    assert.equal(finishOf(trackPass2.a), wizFinish, 'the re-plan finishes when the wizard plan did');
  } finally { jobRuns.on = false; pilotBias.on = false; }
});

// ---- A cap whose plan would pass the 5,000 jobs a saved plan holds is refused before pass 2 ----
const W1_TOO_LARGE = 'industry: the answer is larger than the client takes';



test('W1: an engine too_large from pass 2 is the same refusal; Build or buy never shows the client\'s text', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [SOT] });
    try {
      await toBuild(r);
      planHook.fn = async (p) => { if (p.splits !== undefined) throw Object.assign(new Error(W1_TOO_LARGE), { name: 'IndustryError', code: 'too_large' }); };
      await click(optBy(r, 2));
      await sleep(40); await flush();
      assert.equal(last(r).assume?.longestJobS ?? 2592000, 2592000, 'the old cap stays');
      assert.equal(text(one(r.root, 'assume-capjobs')), 'A 7 days longest job would need more than 5,000 jobs. Choose a longer longest job.');
      assert.equal(text(r.root).includes('larger than the client takes'), false, 'no raw client text on the page');
    } finally { planHook.fn = null; r.view.dispose(); }
  });
});


// ---- A stored cap that is refused is shown and blocks Next ----
test('W2: a draft with a stored 1 hour cap that needs over 5,000 jobs shows the alert and blocks Next; 30 days clears both', async () => {
  await withRuns([{ key: '9999:1', typeId: AVATAR, activity: 1, runs: 6000, sec: 3600 }], async () => {
    const a = rig({ profiles: [SOT] });
    await toBuild(a);
    const base = structuredClone(last(a));
    a.view.dispose();
    delete base.assume;
    base.assume = { longestJobS: 3600, fromSlots: false };
    const r = rig({ profiles: [SOT], draft: base });
    try {
      await r.view.ready;
      await click(one(r.root, 'draft-continue')); await flush(); await flush();
      if (byT(r.root, 'assumptions').length === 0) { await next(r.root); await sleep(40); await flush(); }
      const cj = one(r.root, 'assume-capjobs');
      assert.equal(text(cj), 'A 1 hour longest job would need about 6,000 jobs; a plan holds at most 5,000. Choose a longer longest job.');
      assert.equal(cj.getAttribute('role'), 'alert');
      assert.equal(one(r.root, 'next').hasAttribute('disabled'), true, 'Next is blocked');
      await click(optBy(r, 0));
      await sleep(40); await flush();
      assert.equal(byT(r.root, 'assume-capjobs').length, 0, 'the alert goes with a cap that fits');
      assert.equal(one(r.root, 'next').hasAttribute('disabled'), false, 'Next is open again');
    } finally { r.view.dispose(); }
  });
});

// ---- A redraw that flips the job-cap refusal refreshes Next at once ----
const W3_FIT = [{ key: '9999:1', typeId: AVATAR, activity: 1, runs: 2400, sec: 3600 }];
const W3_OVER = [{ key: '9999:1', typeId: AVATAR, activity: 1, runs: 200_000, sec: 3600 }];

test('Fix W3: a price-settle re-plan that turns the plan refused disables Next without other input', async () => {
  await withRuns(W3_FIT, async () => {
    const q = quickPrices([pend(est(CARBIDE, 1300))]);
    const r = rig({ profiles: [AZB, SOT], extra: { prices: q.prices, repriceMs: 20 } });
    try {
      await toBuild(r);
      await click(optBy(r, 4));
      await sleep(40); await flush();
      assert.equal(last(r).assume?.longestJobS, 86400, 'the 1 day cap is taken');
      assert.equal(byT(r.root, 'assume-capjobs').length, 0, 'the plan fits at 1 day');
      assert.equal(disabled(one(r.root, 'next')), false, 'Next is open');
      runModel.nodes = W3_OVER;
      q.put({ ...est(CARBIDE, 1700), state: 'depth', pending: false });
      await sleep(120); await flush();
      assert.equal(byT(r.root, 'assume-capjobs').length, 1, 'the re-plan is refused at 1 day');
      assert.equal(disabled(one(r.root, 'next')), true, 'Next is blocked by the re-plan alone');
    } finally { r.view.dispose(); }
  });
});

test('Fix W3: a price-settle re-plan that turns a refused plan into one that fits enables Next without other input', async () => {
  await withRuns(W3_OVER, async () => {
    const a = rig({ profiles: [AZB, SOT] });
    await toBuild(a);
    const base = structuredClone(last(a));
    a.view.dispose();
    base.assume = { longestJobS: 86400, fromSlots: false };
    const q = quickPrices([pend(est(CARBIDE, 1300))]);
    const r = rig({ profiles: [AZB, SOT], draft: base, extra: { prices: q.prices, repriceMs: 20 } });
    try {
      await r.view.ready;
      await click(one(r.root, 'draft-continue')); await flush(); await flush();
      if (byT(r.root, 'assumptions').length === 0) { await next(r.root); await sleep(40); await flush(); }
      assert.equal(byT(r.root, 'assume-capjobs').length, 1, 'the stored 1 day cap is refused');
      assert.equal(disabled(one(r.root, 'next')), true, 'Next is blocked');
      runModel.nodes = W3_FIT;
      q.put({ ...est(CARBIDE, 1700), state: 'depth', pending: false });
      await sleep(120); await flush();
      assert.equal(byT(r.root, 'assume-capjobs').length, 0, 'the re-plan fits at 1 day');
      assert.equal(disabled(one(r.root, 'next')), false, 'Next is open again by the re-plan alone');
    } finally { r.view.dispose(); }
  });
});

// ---- Review and Create refuse a plan past 5,000 jobs ----
const W3_1H = 'A 1 hour longest job would need about 6,000 jobs; a plan holds at most 5,000. Choose a longer longest job.';
const W3_6K = [{ key: '9999:1', typeId: AVATAR, activity: 1, runs: 6000, sec: 3600 }];

test('Fix W3: a draft at Review with a stored 1 hour cap past 5,000 jobs keeps Create off and says why; a cap that fits turns it on', async () => {
  await withRuns(W3_6K, async () => {
    const a = rig({ profiles: [AZB, SOT] });
    await toReview(a);
    await sleep(40); await flush();
    const base = structuredClone(last(a));
    a.view.dispose();
    assert.equal(base.step, 7, 'the draft was saved at Review');
    base.assume = { longestJobS: 3600, fromSlots: false };
    const reqs: CreateRequest[] = [];
    const r = rig({ profiles: [AZB, SOT], draft: base, create: async (x) => { reqs.push(x); return 'p-1'; } });
    try {
      await r.view.ready;
      await click(one(r.root, 'draft-continue')); await flush();
      await sleep(40); await flush();
      const cr = one(r.root, 'create');
      assert.equal(disabled(cr), true, 'Create is off for a refused plan');
      assert.equal(cr.getAttribute('title'), W3_1H, 'Create\'s title names the job count');
      assert.equal(text(one(r.root, 'create-reason')), W3_1H, 'the foot note names the job count');
      await click(cr);
      assert.equal(reqs.length, 0, 'nothing is created');
      await click(one(r.root, 'back'));
      await sleep(40); await flush();
      await click(optBy(r, 0));
      await sleep(40); await flush();
      await next(r.root);
      await sleep(40); await flush();
      assert.equal(disabled(one(r.root, 'create')), false, 'Create is on at 30 days');
      assert.equal(byT(r.root, 'create-reason').length, 0, 'no reason at 30 days');
      await click(one(r.root, 'create'));
      assert.equal(reqs.length, 1, 'the plan that fits is created');
    } finally { r.view.dispose(); }
  });
});

test('Fix W3: create() with a plan past 5,000 jobs never calls deps.create and says why in its failure message', async () => {
  await withRuns(W3_FIT, async () => {
    const reqs: CreateRequest[] = [];
    const r = rig({ profiles: [AZB, SOT], create: async (x) => { reqs.push(x); return 'p-1'; } });
    try {
      await toBuild(r);
      await click(optBy(r, 4));
      await sleep(40); await flush();
      await next(r.root);
      await sleep(40); await flush();
      // A Create drawn while the plan fitted keeps its click handler; the plan then turns refused behind it (the fakes' only way to reach create() with one).
      const stale = one(r.root, 'create');
      assert.equal(disabled(stale), false, 'Create is on while the plan fits at 1 day');
      await click(one(r.root, 'back'));
      runModel.nodes = W3_OVER;
      await next(r.root);
      await sleep(40); await flush();
      assert.equal(disabled(one(r.root, 'create')), true, 'Review now refuses the plan');
      await click(stale);
      await sleep(40); await flush();
      assert.equal(reqs.length, 0, 'deps.create is never called with a refused plan');
      const err = byT(r.root, 'msg-error');
      assert.equal(err.length, 1, 'one failure message');
      assert.equal(text(tags(err[0]!, 'b')[0]!), 'The project could not be created');
      assert.equal(text(tags(err[0]!, 'span')[0]!), 'A 1 day longest job would need about 8,334 jobs; a plan holds at most 5,000. Choose a longer longest job.');
    } finally { r.view.dispose(); }
  });
});

test('Review (IND-STEP0 Q6): after the Where picks the plan call carries the science selectors with the picked profile, and the stored draft input does not', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  await toReview(r);
  const assign = lastPlan(r).assign as Record<string, string>;
  const g = r.view.snapshot().picks.groupProfiles;
  assert.equal(g['group:30'], SOT.id);
  for (const k of ['activity:3', 'activity:4', 'activity:5', 'activity:8']) assert.equal(assign[k], SOT.id, `${k} goes to the profile most group picks name`);
  const stored = (r.view.snapshot().input as { assign?: Record<string, string> }).assign ?? {};
  assert.deepEqual(Object.keys(stored).filter((k) => /^activity:[3458]$/.test(k)), [], 'the draft input holds no science selector');
});

// Create plans on free stock, the stock less what other active projects reserve, as Track's re-price does.
// The stub ties node c's stock and the plan total to the Carbide the call's snapshot holds at Jita (5 in `places`).
const q7dRun = async (reserved: (() => Reserved | undefined) | undefined): Promise<{ cover: string[]; tile: string | undefined; stored: string; sent: Record<string, unknown> }> => {
  const store = await Store.open(new FakeStorage(), { now: () => NOW });
  let make: ((q: CreateRequest) => Promise<string | void>) | null = null;
  const sent: Array<Record<string, unknown>> = [];
  const r = rig({ profiles: [AZB, SOT], assets: places, store, storeFull: false, create: async (q) => make!(q), ...(reserved === undefined ? {} : { extra: { reserved } }) });
  const engine = { plan: async (p: Record<string, unknown>) => { sent.push(p); return { ...(await r.cl.plan(p) as object), engineVersion: '2.1.0', sdeBuild: '3682781_20261110', ...('frozen' in p ? { frozen: { attempts: {}, runCaps: {}, blueprints: {} } } : {}) }; }, recipe: r.cl.recipe, search: r.cl.search };
  make = wizardCreate({ store, client: engine, clock: { now: () => NOW }, ...(reserved === undefined ? {} : { reserved }) });
  stockFree.on = true;
  try {
    await toStock(r); await tick(r, 'p0'); await next(r.root); await next(r.root); await flush();
    const cover = byT(r.root, 'stock-cover').map(text);
    await next(r.root); await flush();
    const tile = cls(one(r.root, 'review-summary'), 'in-tile').map(text).find((x) => x.startsWith('Cost after stock'));
    await click(one(r.root, 'create'));
    for (let i = 0; i < 100 && store.getProjectIndex().length === 0; i++) await sleep(5);
    assert.equal(store.getProjectIndex().length, 1, `the project is stored: ${byT(r.root, 'msg-error').map(text).join('|')}`);
    const last = sent.filter((p) => 'frozen' in p).pop();
    assert.notEqual(last, undefined, 'Create called the engine with frozen');
    return { cover, tile, stored: store.getProjectIndex()[0]!.summary!.costTotal!, sent: last! };
  } finally { stockFree.on = false; r.view.dispose(); }
};

test('Create (Q7d): with a reservation, the Review cost and the stock cover match what Create stores, both on free stock', async () => {
  const held = 2;
  const R = addClaims(emptyReserved(), [{ place: JITA, typeId: CARBIDE, quantity: held }] as never, 'other');
  const raw = 5; // places() holds 5 Carbide at Jita
  const free = raw - held;
  const out = await q7dRun(() => R);
  const total = 200000 + (100 - free) * 1000;
  assert.equal(out.stored, String(total), 'revision 1 is planned on the free stock');
  assert.equal(out.tile, `Cost after stock${iskShortOf(BigInt(total))}`, 'Review shows the cost Create stores');
  assert.equal(out.cover.includes(`${free} of 100`), true, `Build covers ${free} of 100: ${out.cover.join('|')}`);
  assert.equal(out.cover.includes(`${raw} of 100`), false, 'never the raw stock');
  const stock = (out.sent.snapshots as { stock?: Record<number, Record<number, number>> }).stock;
  assert.equal(stock?.[JITA]?.[CARBIDE], free, 'the create call sends the free stock');
  assert.equal(stock?.[JITA]?.[34], 7777, 'an unreserved line is unchanged');
});

test('Create (Q7d): with no reserved dep, Create and Review plan on the raw stock as before', async () => {
  for (const dep of [undefined, () => undefined]) {
    const out = await q7dRun(dep);
    const total = 200000 + (100 - 5) * 1000;
    assert.equal(out.stored, String(total));
    assert.equal(out.tile, `Cost after stock${iskShortOf(BigInt(total))}`);
    assert.equal(out.cover.includes('5 of 100'), true, out.cover.join('|'));
    assert.deepEqual((out.sent.snapshots as { stock?: unknown }).stock, { [JITA]: { 34: 7777, [CARBIDE]: 5 } }, 'the raw stock goes to the engine');
  }
});

test('Review lists the formulas its total charges (KI-32): one row each in the buy table; the listed rows and the fees are the total; an unpriced or an owned one has no row', async () => {
  const walk = async (cells: PriceCell[], owned: number[]) => {
    const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 1000 }], prices: cells, assets: (a) => { a.blueprints = owned.map((id) => blueprintRow(id, JITA, { me: 10, te: 20 })); },
      extra: { prices: { request: () => undefined, cell: (t: number) => cells.find((x) => x.typeId === t), on: () => () => undefined } as never } });
    await toReview(r); await flush();
    const rows = byT(r.root, 'review-buy').map((x) => ({ id: x.getAttribute('data-id'), name: text(cls(x.kids[0]!, 'in-item')[0] ?? x.kids[0]!), qty: x.kids[1]!.textContent, sell: byT(x, 'px-sell').map(text).join() }));
    const total = cls(one(r.root, 'review-summary'), 'in-tile').map(text).find((x) => x.startsWith('Cost after stock'));
    const notes = text(one(r.root, 'step-body')).includes('formula not priced, left out of the total');
    r.view.dispose();
    return { rows, total, notes };
  };
  const FORMULA_ROW = { id: 'y1', name: 'Titanium Carbide Reaction Formula', qty: '1' };
  const charged = await walk([est(34, 1000), est(CARBIDE_FORMULA, 5_000_000)], []);
  assert.equal(charged.rows.length, 2, JSON.stringify(charged.rows));
  assert.deepEqual({ id: charged.rows[1]!.id, name: charged.rows[1]!.name, qty: charged.rows[1]!.qty }, FORMULA_ROW);
  assert.match(charged.rows[1]!.sell, /50,000|50 K/);
  // The engine's own cost is 200,000 hundredths; the formula row is the rest of the total.
  assert.equal(charged.total, `Cost after stock${iskShortOf(5_200_000n)}`);
  const unpriced = await walk([est(34, 1000)], []);
  assert.deepEqual([unpriced.rows.length, unpriced.total, unpriced.notes], [1, `Cost after stock${iskShortOf(200_000n)}`, true], 'left out of the total, named by the note');
  const owned = await walk([est(34, 1000), est(CARBIDE_FORMULA, 5_000_000)], [CARBIDE_FORMULA]);
  assert.deepEqual([owned.rows.length, owned.total], [1, `Cost after stock${iskShortOf(200_000n)}`]);
});

// ---- One project total and one build time on every screen ----------------------------------------------------------------------
test('One total (IND-TRUTH): Build or buy, Review, Create, a re-price and a Track re-plan show the same total and build time, hauling and a formula to buy included', async () => {
  // Engine 200,000 (hundredths) + the contract top-up 2,000,000 (minimum 3,000,000 less 1,000,000 landed) + the Carbide formula 5,000,000.
  const TOTAL = 7_200_000n;
  const DAYS = 6; // Carbide 1 d, Engine 2 d, Avatar 3 d, one after another
  const store = await Store.open(new FakeStorage(), { now: () => T0 });
  const cells = [est(34, 1000), est(CARBIDE_FORMULA, 5_000_000)];
  const stub = realKeyed(client(), []);
  /** The stub plan as the engine answers it: a makespan, the runs of each made node and, on the reaction, its formula. */
  const plan = async (p: unknown): Promise<Record<string, unknown>> => {
    // The stub reads every decision as Buy; a stored revision writes the Build ones down too.
    const q = p as Record<string, unknown>;
    const buys = Object.fromEntries(Object.entries((q.decisions ?? {}) as Record<string, { choice?: string }>).filter(([, d]) => d.choice === 'buy'));
    const a = await stub({ ...q, decisions: buys });
    const jobs = a.jobs as Array<{ end: number }>;
    return { ...a, nodes: (a.nodes as Array<Record<string, unknown>>).map((n) => (n.activity === 0 ? n : { ...n, runs: 1, ...(n.activity === 11 ? { blueprint: { typeId: CARBIDE_FORMULA, source: 'default' } } : {}) })),
      makespan: Math.max(...jobs.map((j) => j.end)), engineVersion: '2.3.0', sdeBuild: 's', frozen: { attempts: {}, runCaps: {}, blueprints: {} }, stockTaken: [], carried: {} };
  };
  let make: ((q: CreateRequest) => Promise<string | void>) | null = null;
  const base = client();
  const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 1000 }], prices: cells, store, create: async (q) => make!(q), clock: { t: T0 },
    settings: { defaults: { side: 'sell', haul: { rateH: 100_000, feeE4: 0, maxM3E4: 3_000_000, minRewardH: 3_000_000 } } } as never,
    extra: { client: { ...base, plan } as unknown as WizardDeps['client'], volumes: async (ids) => new Map(ids.map((i) => [i, i === 34 ? 0.01 : null] as const)) } });
  make = wizardCreate({ store, client: { plan, recipe: base.recipe, search: base.search } as never, clock: { now: () => T0 } });
  await toBuild(r);
  assert.match(text(one(r.root, 'you-pay')), new RegExp(`Cost after stock ${iskShortOf(TOTAL).replace('.', '\\.')}`), 'Build or buy');
  assert.match(text(one(r.root, 'done-in')), new RegExp(`${DAYS} d`), 'Build or buy names the time');
  await next(r.root); await flush();
  const tiles = cls(one(r.root, 'review-summary'), 'in-tile').map(text);
  assert.ok(tiles.includes(`Cost after stock${iskShortOf(TOTAL)}`), `Review: ${tiles.join('|')}`);
  assert.ok(tiles.some((x) => x.startsWith('Done in') && x.includes(`${DAYS} d`)), `Review names the time: ${tiles.join('|')}`);
  await click(one(r.root, 'create'));
  for (let i = 0; i < 100 && store.getProjectIndex().length === 0; i++) await sleep(5);
  const entry = () => store.getProjectIndex()[0]!;
  assert.equal(store.getProjectIndex().length, 1, byT(r.root, 'msg-error').map(text).join('|'));
  r.view.dispose();
  const days = (at: number): number => (Date.parse(entry().summary!.finishAt!) - at) / 86_400_000;
  assert.equal(entry().summary!.costTotal, String(TOTAL), 'the project card after Create');
  assert.equal(days(T0), DAYS, 'the card names the same time');

  // The Prices tab reads the same stored total; a re-price to the same basis changes nothing in it.
  const track = {
    plan, track: async () => ({ plan: { nodes: [], jobs: [] }, jobs: [], record: [], warnings: [], drift: [], replanBase: { stock: {}, stockPlaces: [], wip: {}, rows: {}, facts: [] } }),
    recipe: base.recipe, search: base.search,
  } as unknown as ReplanClient;
  const live = { ok: true as const, value: { now: T0, skills: RSKILLS, stock: [], stockAsOf: T0, jobs: [], jobsAsOf: T0 } };
  let owned: ReadonlySet<number> | null = new Set();
  const prices = cachePrices({
    cache: { request: async () => undefined, cell: (t) => cells.find((c) => c.typeId === t), requestMarket: async () => undefined, marketCell: () => undefined },
    hub: () => 'jita', timer: { set: (f, ms) => setTimeout(f, ms), clear: (h) => clearTimeout(h as never) },
    volumes: async (ids) => new Map(ids.map((i) => [i, i === 34 ? 0.01 : null] as const)), ownedBlueprints: async () => owned,
  });
  const basis = store.getRev(entry().id, 1)!.input.priceBasis as never;
  const again = async (): Promise<string | undefined> => {
    const p = await reprice(store, track, { id: entry().id }, live, basis, {}, undefined, prices);
    assert.ok(p.ok, JSON.stringify(p));
    return entry().summary!.costTotal;
  };
  const same = await reprice(store, track, { id: entry().id }, live, basis, {}, undefined, prices);
  assert.ok(!same.ok && same.message.startsWith('Nothing changed: '), JSON.stringify(same));
  assert.equal(entry().summary!.costTotal, String(TOTAL), 'the Prices tab after a re-price');
  assert.equal(entry().headRev, 1);
  assert.equal(days(T0), DAYS);

  const p = await planReplan(store, track, { id: entry().id }, live, {}, {}, undefined, prices);
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(p.draft.summary!.costTotal, String(TOTAL), 'the Track re-plan');
  assert.equal((Date.parse(p.draft.summary!.finishAt!) - T0) / 86_400_000, DAYS);

  // A pilot who has the formula by now pays no formula; a formula nobody could ask about leaves the total unknown, never too low.
  owned = new Set([CARBIDE_FORMULA]);
  assert.equal(await again(), String(TOTAL - 5_000_000n), 'an owned formula is not bought');
  const { costTotal: _c, costLacks: _l, ...bare } = entry().summary!;
  const blind = cachePrices({ cache: { request: async () => undefined, cell: (t) => cells.find((c) => c.typeId === t), requestMarket: async () => undefined, marketCell: () => undefined },
    hub: () => 'jita', timer: { set: (f, ms) => setTimeout(f, ms), clear: (h) => clearTimeout(h as never) }, volumes: async (ids) => new Map(ids.map((i) => [i, i === 34 ? 0.01 : null] as const)) });
  assert.ok((await reprice(store, track, { id: entry().id }, live, basis, {}, undefined, blind)).ok);
  assert.deepEqual(entry().summary, bare, 'ownership not read: the total is unknown');

  // Assets asked but silent in time is no answer: the re-price and the re-plan are refused, the old total and prices stay.
  owned = new Set();
  assert.equal(await again(), String(TOTAL), 'Assets answers again');
  const SILENT = 'Assets did not answer, so this project was not re-priced. Its total and prices are unchanged. Try again.';
  const silent = cachePrices({ cache: { request: async () => undefined, cell: (t) => cells.find((c) => c.typeId === t), requestMarket: async () => undefined, marketCell: () => undefined },
    hub: () => 'jita', timer: { set: (f, ms) => setTimeout(f, ms), clear: (h) => clearTimeout(h as never) }, timeoutMs: 5,
    volumes: async (ids) => new Map(ids.map((i) => [i, i === 34 ? 0.01 : null] as const)), ownedBlueprints: () => new Promise(() => undefined) });
  const kept = structuredClone(entry());
  const refused = await reprice(store, track, { id: entry().id }, live, basis, {}, undefined, silent);
  assert.deepEqual(refused, { ok: false, state: 'failed', message: SILENT });
  assert.deepEqual(entry(), kept, 'nothing stored: the card keeps its total, the head its revision');
  const replanned = await planReplan(store, track, { id: entry().id }, live, {}, {}, undefined, silent);
  assert.deepEqual(replanned, { ok: false, state: 'failed', message: 'Assets did not answer, so this change was not applied. The project is unchanged. Try again.' });
  // Other reads missing at the same time (the volumes read does not land): Assets silent still decides, for the re-price and the re-plan alike.
  const both = cachePrices({ cache: { request: async () => undefined, cell: (t) => cells.find((c) => c.typeId === t), requestMarket: async () => undefined, marketCell: () => undefined },
    hub: () => 'jita', timer: { set: (f, ms) => setTimeout(f, ms), clear: (h) => clearTimeout(h as never) }, timeoutMs: 5,
    volumes: () => new Promise(() => undefined), ownedBlueprints: () => new Promise(() => undefined) });
  assert.deepEqual(await reprice(store, track, { id: entry().id }, live, basis, {}, undefined, both), { ok: false, state: 'failed', message: SILENT });
  assert.equal((await planReplan(store, track, { id: entry().id }, live, {}, {}, undefined, both)).ok, false, 'the re-plan is refused too, not saved without a total');
  assert.deepEqual(entry(), kept, 'nothing stored');
  // A failed read (a throw from the source) is silence too.
  const crash = cachePrices({ cache: { request: async () => undefined, cell: (t) => cells.find((c) => c.typeId === t), requestMarket: async () => undefined, marketCell: () => undefined },
    hub: () => 'jita', timer: { set: (f, ms) => setTimeout(f, ms), clear: (h) => clearTimeout(h as never) }, timeoutMs: 5,
    volumes: async (ids) => new Map(ids.map((i) => [i, i === 34 ? 0.01 : null] as const)), ownedBlueprints: async () => { throw new Error('service unavailable'); } });
  assert.deepEqual(await reprice(store, track, { id: entry().id }, live, basis, {}, undefined, crash), { ok: false, state: 'failed', message: SILENT });
  assert.deepEqual(entry(), kept, 'nothing stored after a failed read');
  // The volume of the formula alone fails. A re-price names it; a re-plan has no place to name it, so its total stays unknown, never too low.
  const gap = cachePrices({ cache: { request: async () => undefined, cell: (t) => cells.find((c) => c.typeId === t), requestMarket: async () => undefined, marketCell: () => undefined },
    hub: () => 'jita', timer: { set: (f, ms) => setTimeout(f, ms), clear: (h) => clearTimeout(h as never) },
    volumes: async (ids) => new Map(ids.map((i) => [i, i === 34 ? 0.01 : i === CARBIDE_FORMULA ? 'failed' as const : null] as const)), ownedBlueprints: async () => new Set<number>() });
  const short = await planReplan(store, track, { id: entry().id }, live, {}, {}, undefined, gap);
  assert.ok(short.ok, JSON.stringify(short));
  assert.equal(short.draft.summary!.costTotal, undefined, 'the re-plan stores no total without the formula');
  const named = await reprice(store, track, { id: entry().id }, live, basis, {}, undefined, gap);
  assert.ok(named.ok, JSON.stringify(named));
  assert.deepEqual((named as { notes?: unknown }).notes, ['1 formula not priced, left out of the total']);
  assert.equal(entry().summary!.costTotal, String(TOTAL - 5_000_000n), 'the total without the formula');
  // A clear refusal by Assets (null) stays as it is: the formulas are left out and the re-price is stored.
  owned = null;
  assert.ok((await reprice(store, track, { id: entry().id }, live, basis, {}, undefined, prices)).ok, 'null is an answer');
});

// ---- The setup line, the Prices row and the Assumptions drawer, in Build or buy -------------------------------------
const drawerOf = (r: ReturnType<typeof rig>): El => one(r.root, 'assume-drawer');
const basisOf = (r: ReturnType<typeof rig>): { side?: string; haul?: unknown } | undefined => last(r).input.priceBasis as { side?: string; haul?: unknown } | undefined;
const hauls = (r: ReturnType<typeof rig>): El[] => byT(drawerOf(r), 'haul-set');
const setVal = async (e: El, v: string): Promise<void> => { e.value = v; e.fire('input', {}); e.fire('change', {}); await sleep(30); await flush(); };

test('Drawer (IND-M1 4b): the setup line names pilots, facilities, the price side and Home; Change goes back to Where', async () => {
  const r = rig({ profiles: [AZB, SOT] });
  await toBuild(r);
  const line = text(one(r.root, 'setup-line'));
  assert.match(line, /^Setup/);
  assert.match(line, /Jita sell/);
  assert.match(line, /Home market: /);
  await click(one(r.root, 'setup-change'));
  assert.equal(last(r).step, 2, 'Change opens the Where step');
  r.view.dispose();
});

test('Drawer (IND-M1 4b): the Prices row switches the side and the change line has Undo; Assumptions opens and Close shuts the drawer', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [SOT] });
    await toBuild(r);
    const picks = byT(r.root, 'basis-pick');
    assert.deepEqual(picks.map((b) => b.getAttribute('aria-pressed')), ['true', 'false']);
    assert.deepEqual(picks.map((b) => b.getAttribute('data-v')), ['sell', 'buy']);
    await click(picks[1]!);
    await sleep(30); await flush();
    assert.equal(basisOf(r)?.side, 'buy');
    assert.deepEqual(byT(r.root, 'basis-pick').map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
    assert.match(text(one(r.root, 'setup-line')), /Jita buy/);
    await click(one(r.root, 'change-undo'));
    await sleep(30); await flush();
    assert.ok(basisOf(r)?.side === undefined || basisOf(r)?.side === 'sell');
    assert.equal(byT(r.root, 'assume-drawer').length, 0, 'the drawer starts shut');
    await click(one(r.root, 'assume-open'));
    assert.equal(byT(r.root, 'assume-drawer').length, 1);
    await click(one(r.root, 'drawer-close'));
    assert.equal(byT(r.root, 'assume-drawer').length, 0);
    r.view.dispose();
  });
});

test('Drawer (IND-M1 4b): the hauling fields show the defaults; a changed number applies with a change line and Undo, and emptying all four leaves hauling out', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [AZB, SOT], settings: D_SETTINGS(), market: D_HOME });
    await toBuild(r);
    await click(one(r.root, 'assume-open'));
    assert.equal(hauls(r).length, 4);
    assert.deepEqual(hauls(r).map((e) => e.getAttribute('data-v')), ['rate', 'coll', 'max', 'min']);
    assert.deepEqual(hauls(r).map((e) => e.value), ['1000', '2', '300', '0.00005'], 'the minimum reward reads in M ISK, as the board draws it');
    await setVal(hauls(r)[3]!, '60');
    assert.equal((basisOf(r)?.haul as { minRewardH: number }).minRewardH, 6_000_000_000, '60 M ISK is stored as hundredths of ISK');
    assert.match(text(one(r.root, 'change-line')), /Hauling/);
    await click(one(r.root, 'change-undo'));
    await sleep(30); await flush();
    assert.deepEqual(basisOf(r)?.haul, D_HAUL, 'Undo takes the number back');
    for (const e of hauls(r)) await setVal(e, '');
    assert.equal(basisOf(r)?.haul, undefined, 'four empty fields leave hauling out');
    r.view.dispose();
  });
});

test('Drawer (IND-M1 4b): a half-filled hauling form or a bad number applies nothing', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [AZB, SOT], settings: D_SETTINGS(), market: D_HOME });
    await toBuild(r);
    await click(one(r.root, 'assume-open'));
    await setVal(hauls(r)[0]!, '');
    assert.deepEqual(basisOf(r)?.haul, D_HAUL, 'one empty field is not a haul change');
    await setVal(hauls(r)[0]!, 'abc');
    assert.deepEqual(basisOf(r)?.haul, D_HAUL, 'a bad number is not applied');
    assert.equal(hauls(r)[0]!.getAttribute('aria-invalid'), 'true');
    r.view.dispose();
  });
});

test('Drawer (IND-M1 4b): Not using the home market drops it with a change line; the change line Reset puts every assumption back to the defaults', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [AZB, SOT], settings: D_SETTINGS(), market: D_HOME });
    await toBuild(r);
    await click(one(r.root, 'assume-open'));
    const use = one(r.root, 'home-use');
    assert.equal(use.checked, true);
    use.checked = false; use.fire('change', {});
    await sleep(40); await flush();
    assert.equal((basisOf(r) as { home?: unknown }).home, undefined, 'Home is off');
    assert.match(text(one(r.root, 'setup-line')), /Home market: not used/);
    await setVal(hauls(r)[3]!, '60');
    await click(one(r.root, 'change-reset'));
    await sleep(60); await flush();
    assert.deepEqual(last(r).input.priceBasis, D_ALL, 'every assumption is back to the defaults');
    r.view.dispose();
  });
});

test('Drawer (IND-M1 4b): a slot limit applies per pilot and kind with a change line', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [SOT] });
    await toBuild(r);
    await click(one(r.root, 'assume-open'));
    const cells = byT(drawerOf(r), 'slots-set');
    assert.ok(cells.length >= 3, 'one cell per kind');
    assert.deepEqual(cells.slice(0, 3).map((c) => c.getAttribute('data-v')), ['r', 'm', 's']);
    assert.ok(cells[0]!.getAttribute('data-p') !== null);
    await setVal(cells[1]!, '1');
    assert.equal(last(r).assume?.slotLimits?.[cells[1]!.getAttribute('data-p')!]?.manufacturing, 1);
    assert.match(text(one(r.root, 'change-line')), /[Ss]lots/);
    r.view.dispose();
  });
});

test('Drawer (IND-M1 4b): the width variant follows the page width; a narrow page reads s', async () => {
  const r = rig({ profiles: [SOT] });
  await toBuild(r);
  assert.equal(cls(r.root, 'in-m1')[0]!.getAttribute('data-w'), 'm');
  r.view.dispose();
});

test('Drawer (IND-M1 4b): the old Assumptions panel and its per-row undo notes are gone', async () => {
  const r = rig({ profiles: [SOT] });
  await toBuild(r);
  for (const t of ['assumptions', 'assume-row', 'assume-side', 'longest-opt', 'haul-edit', 'slots-edit', 'inv-edit']) assert.equal(byT(r.root, t).length, 0, t);
  r.view.dispose();
});


// ---- Invention skills in the drawer, the same drawer over Review --------------------------------------------------
const invCells = (h: SideBuild): El[] => byT(h.body, 'inv-set');
const invLine = (h: SideBuild): string => text(one(h.body, 'change-line'));
const setInvCell = async (h: SideBuild, i: number, v: string): Promise<void> => { const c = invCells(h)[i]!; c.value = v; c.fire('input', {}); c.fire('change', {}); await flush(); await flush(); await flush(); };
const openDrawer = async (h: SideBuild): Promise<void> => { await click(one(h.body, 'assume-open')); };

test('Drawer (IND-M1 fix): the Invention skills section shows only for a plan that invents, with the pilots\' lowest levels and the defaults tag', async () => {
  const t1 = await invBuild({ tech: false });
  try {
    await openDrawer(t1);
    assert.equal(invCells(t1).length, 0, 'a Tech I plan has no invention jobs, so no section');
    assert.equal(text(one(t1.body, 'assume-drawer')).includes('Invention skills'), false);
  } finally { t1.done(); }
  const h = await invBuild();
  try {
    await openDrawer(h);
    assert.deepEqual(invCells(h).map((x) => x.value), ['2', '2', '0']);
    assert.deepEqual(invCells(h).map((x) => x.getAttribute('data-v')), ['0', '1', '2']);
    assert.equal(text(one(h.body, 'assume-drawer')).includes('From your defaults'), true);
  } finally { h.done(); }
});

test('Drawer (IND-M1 fix): a changed level applies with a change line and Undo; the level lands in the planning input', async () => {
  const h = await invBuild();
  try {
    await openDrawer(h);
    await setInvCell(h, 0, '5');
    assert.deepEqual(h.s.assume.invention, { science1: 5, science2: 2, encryption: 0, fromSkills: false });
    assert.match(invLine(h), /Invention skills: Science 2 · Science 2 · Encryption 0 → Science 5 · Science 2 · Encryption 0 · same finish, same jobs/);
    assert.deepEqual(realPlans(h).at(-1)!.invention, { enabled: true, science1: 5, science2: 2, encryption: 0, decryptorTypeId: 0 });
    assert.equal(text(one(h.body, 'assume-drawer')).includes('Changed for this project'), true);
    await click(one(h.body, 'change-undo'));
    await flush(); await flush();
    assert.equal(h.s.assume.invention, undefined, 'Undo takes the triple back to the pilots\' levels');
  } finally { h.done(); }
});

test('Drawer (IND-M1 fix): a level that is not a whole number from 0 to 5 applies nothing; an equal level plans nothing', async () => {
  const h = await invBuild();
  try {
    await openDrawer(h);
    const calls = realPlans(h).length;
    for (const bad of ['6', '1.5', 'x', '', '-1']) {
      await setInvCell(h, 1, bad);
      assert.equal(invCells(h)[1]!.getAttribute('aria-invalid'), 'true', `"${bad}" is marked invalid`);
      assert.equal(h.s.assume.invention, undefined, `"${bad}" stored nothing`);
      assert.equal(byT(h.body, 'change-undo').length, 0, 'no change line');
    }
    await setInvCell(h, 1, '2');
    assert.equal(invCells(h)[1]!.getAttribute('aria-invalid'), null);
    assert.equal(realPlans(h).length, calls, 'nothing was planned');
  } finally { h.done(); }
});

test('Drawer (IND-CLARITY): invention levels that fail each come back on Retry; one chosen back is not owed; a failed Undo takes back its own level', async () => {
  const h = await invBuild();
  const engine = (down: boolean): void => { planHook.fn = down ? async () => { throw new Error('boom'); } : null; };
  const toasts = (): number => byT(h.body, 'toast-error').length;
  const retry = async (): Promise<void> => { engine(false); await click(one(h.body, 'toast-retry')); await sleep(30); for (let i = 0; i < 6; i++) await flush(); };
  const levels = (): string[] => invCells(h).map((x) => x.value);
  try {
    await openDrawer(h);
    engine(true);
    await setInvCell(h, 0, '5');
    assert.equal(toasts(), 1);
    await setInvCell(h, 0, '2');
    assert.equal(toasts(), 0, 'the level in effect chosen again');
    await setInvCell(h, 0, '5');
    await setInvCell(h, 1, '4');
    assert.deepEqual(levels(), ['2', '2', '0'], 'nothing took');
    await retry();
    assert.deepEqual(levels(), ['5', '4', '0']);
    assert.equal(toasts(), 0);
    // The last change is the second level: its Undo fails after another level did.
    h.s.fulls.clear();
    engine(true);
    await setInvCell(h, 2, '3');
    await click(one(h.body, 'change-undo'));
    await sleep(30); await flush();
    assert.equal(toasts(), 1);
    await retry();
    assert.deepEqual(levels(), ['5', '2', '3']);
    assert.equal(toasts(), 0);
  } finally { planHook.fn = null; h.done(); }
});

test('Drawer (IND-M1 fix): the change line Reset puts a changed invention triple back to the pilots\' levels', async () => {
  const h = await invBuild();
  try {
    await openDrawer(h);
    await setInvCell(h, 2, '3');
    assert.deepEqual(h.s.assume.invention, { science1: 2, science2: 2, encryption: 3, fromSkills: false });
    await click(one(h.body, 'change-reset'));
    await flush(); await flush(); await flush();
    assert.equal(h.s.assume.invention, undefined);
    assert.deepEqual(invOf(h), { enabled: true, science1: 2, science2: 2, encryption: 0, decryptorTypeId: 0 });
  } finally { h.done(); }
});

test('Drawer (IND-M1 fix): the invention inputs are locked while a change is applied', async () => {
  const h = await invBuild();
  try {
    await openDrawer(h);
    let open!: () => void;
    const p = new Promise<void>((r) => { open = r; });
    let n = 0;
    planHook.fn = async () => { if (n++ === 0) await p; };
    try {
      const c = invCells(h)[0]!;
      c.value = '4'; c.fire('input', {}); c.fire('change', {}); await flush();
      assert.deepEqual(invCells(h).filter((k) => !disabled(k)).map((k) => k.getAttribute('data-v')), [], 'every level is disabled while busy');
    } finally { open(); }
    await flush(); await flush(); await flush();
    assert.equal(invCells(h).every((k) => !disabled(k)), true, 'enabled again');
    assert.equal(h.s.assume.invention?.science1, 4);
  } finally { planHook.fn = null; h.done(); }
});

/** The Review step over the same side rig: the setup line, the Prices row and the drawer sit under the heading, as the board draws them. */
async function reviewOf(side: 'sell' | 'buy' = 'sell', o: { v1?: boolean; characters?: Array<{ id: number; name: string }>; skills?: RigOpts['skills']; home?: MyMarket } = {}) {
  cost34.on = true;
  const h = haulRig(null, { prices: [sideCell(34)], more: { prices: sidePrices }, ...(o.characters !== undefined ? { characters: o.characters } : {}), ...(o.skills !== undefined ? { skills: o.skills } : {}) });
  h.s.basis = o.v1 === true ? null : { ...SIDE_V2(side), ...(o.home !== undefined ? { home: o.home } : {}) };
  const body = mount(doc.createElement('div'));
  const view = stepReview(h.ctx, body as unknown as HTMLElement);
  await flush(); await flush(); await flush();
  const done = (): void => { cost34.on = false; view.dispose?.(); h.r.view.dispose?.(); };
  return { ...h, body, view, done };
}

test('Review (IND-M1 fix): the setup line and the Prices row sit on Review; Assumptions opens the drawer and Close shuts it', async () => {
  const h = await reviewOf();
  try {
    assert.match(text(one(h.body, 'setup-line')), /^Setup/);
    assert.deepEqual(byT(h.body, 'basis-pick').map((b) => b.getAttribute('data-v')), ['sell', 'buy']);
    assert.equal(byT(h.body, 'assume-drawer').length, 0, 'the drawer starts shut');
    await click(one(h.body, 'assume-open'));
    assert.equal(byT(h.body, 'assume-drawer').length, 1);
    assert.equal(byT(h.body, 'haul-set').length, 4, 'the same hauling fields');
    await click(one(h.body, 'drawer-close'));
    assert.equal(byT(h.body, 'assume-drawer').length, 0);
  } finally { h.done(); }
});

test('Review (IND-M1 fix): switching the price side on Review re-plans and the draft keeps the side', async () => {
  const h = await reviewOf('sell');
  try {
    await click(byT(h.body, 'basis-pick')[1]!);
    await flush(); await flush(); await flush();
    assert.equal(h.s.basis?.side, 'buy');
    assert.deepEqual(byT(h.body, 'basis-pick').map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
    assert.match(text(one(h.body, 'setup-line')), /Jita buy/);
  } finally { h.done(); }
});

test('Review (IND-M1 fix): a hauling number typed in the drawer on Review changes the draft basis', async () => {
  const h = await reviewOf('sell');
  try {
    await click(one(h.body, 'assume-open'));
    const f = byT(h.body, 'haul-set');
    for (const [i, v] of ['1000', '2', '300', '60'].entries()) { f[i]!.value = v; f[i]!.fire('input', {}); }
    f[3]!.fire('change', {}); await flush(); await flush(); await flush();
    assert.deepEqual(h.s.basis?.haul, { rateH: 100_000, feeE4: 200, maxM3E4: 3_000_000, minRewardH: 6_000_000_000 });
  } finally { h.done(); }
});

/** The drawer of Build or buy or of Review, open, with the book of type 34 still out: `land` lets it land, and the step is drawn again. */
async function lateDrawer(step: typeof stepBuild | typeof stepReview) {
  cost34.on = true;
  let out = true;
  const on = new Set<() => void>();
  const prices = { ...sidePrices, on: (f: () => void) => { on.add(f); return () => { on.delete(f); }; },
    cell: (t: number): PriceCell => (out && t === 34 ? { typeId: t, state: 'none', pending: true } as unknown as PriceCell : sideCell(t)) } as unknown as WizardDeps['prices'];
  const h = haulRig(null, { settings: { defaults: {} }, characters: PILOTS, skills: PILOT_SKILLS, selected: T2_SEL, prices: [sideCell(34)], more: { prices, repriceMs: 10, reviewFirstMs: 10, marketTimeoutMs: 10 } });
  h.s.basis = { ...SIDE_V2('sell'), haul: { rateH: 100_000, feeE4: 200, maxM3E4: 3_000_000, minRewardH: 6_000_000_000 } };
  const body = mount(doc.createElement('div'));
  const view = step(h.ctx, body as unknown as HTMLElement);
  const rest = async (): Promise<void> => { await sleep(80); await flush(); await flush(); };
  await rest();
  await click(one(body, 'assume-open'));
  await rest();
  return { ...h, body, rest, land: async () => { out = false; for (const f of [...on]) f(); await rest(); },
    plans: () => planCalls(h.r).filter((p) => p.decisions === undefined).length,
    done: () => { cost34.on = false; view.dispose?.(); h.r.view.dispose?.(); } };
}
const KEPT_FIELDS: Array<{ name: string; t: string; at: number; half: string; whole: string; get: (s: ReturnType<typeof newState>) => unknown; was: unknown; halfIs: unknown; wholeIs: unknown }> = [
  { name: 'a hauling field', t: 'haul-set', at: 0, half: '9', whole: '95', get: (s) => s.basis?.haul?.rateH, was: 100_000, halfIs: 900, wholeIs: 9_500 },
  { name: 'a slot limit', t: 'slots-set', at: 1, half: '1', whole: '12', get: (s) => s.assume.slotLimits?.['90000001']?.manufacturing, was: undefined, halfIs: 1, wholeIs: 12 },
  { name: 'an invention level', t: 'inv-set', at: 0, half: '1', whole: '3', get: (s) => s.assume.invention?.science1, was: undefined, halfIs: 1, wholeIs: 3 },
];
for (const [name, step] of [['Build or buy', stepBuild], ['Review', stepReview]] as const) for (const f of KEPT_FIELDS) {
  test(`${name}: a redraw does not apply the half-typed text of ${f.name}; it is applied once when the field is left`, async () => {
    for (const more of [false, true]) {
      const h = await lateDrawer(step);
      try {
        const cell = byT(h.body, f.t)[f.at]!;
        cell.focus(); cell.value = f.half; cell.fire('input', {});
        await h.land();
        const now = byT(h.body, f.t)[f.at]!;
        assert.notEqual(now, cell, 'drawn again');
        assert.equal(f.get(h.s), f.was, 'the half-typed text is not applied');
        assert.equal(now.value, f.half, 'and still there');
        assert.equal(doc.activeElement, now, 'with the focus');
        if (more) { now.value = f.whole; now.fire('input', {}); }
        const plans = h.plans();
        // Without more typing Chromium fires no `change` on the new field when it is left.
        moveFocus(now, null, { tab: 'next', change: more });
        await h.rest();
        assert.equal(f.get(h.s), more ? f.wholeIs : f.halfIs, 'applied when the field is left');
        assert.equal(byT(h.body, f.t)[f.at]!.value, more ? f.whole : f.half, 'and shown');
        assert.equal(h.plans() - plans, 1, 'by one plan');
        const last = byT(h.body, f.t)[f.at]!;
        last.focus(); moveFocus(last, null, { tab: 'next', change: false });
        await h.rest();
        assert.equal(h.plans() - plans, 1, 'leaving it again plans nothing');
      } finally { h.done(); }
    }
  });
}

/** Enter as Chromium handles it: `keydown`, then `change` on the field with the focus when it was edited. */
const enter = (cell: El): void => { cell.fire('keydown', { key: 'Enter' }); const at = doc.activeElement; if (at?.edited === true) at.fire('change', {}); };
for (const [name, step] of [['Build or buy', stepBuild], ['Review', stepReview]] as const) for (const f of KEPT_FIELDS) {
  test(`${name}: Enter applies the typed text of ${f.name} once, also after a redraw`, async () => {
    for (const redraw of [false, true]) {
      const h = await lateDrawer(step);
      try {
        const field = (): El => byT(h.body, f.t)[f.at]!;
        const cell = field();
        cell.focus(); cell.value = f.whole; cell.fire('input', {});
        if (redraw) { await h.land(); assert.notEqual(field(), cell, 'drawn again'); }
        const plans = h.plans();
        enter(field());
        await h.rest();
        assert.equal(f.get(h.s), f.wholeIs, `applied, redraw ${redraw}`);
        enter(field());
        moveFocus(field(), null, { tab: 'next', change: false });
        await h.rest();
        assert.equal(h.plans() - plans, 1, 'by one plan');
      } finally { h.done(); }
    }
  });
}

test('Build or buy: a redraw keeps the half-typed Home structure and opens no picker; Enter or leaving the field does', async () => {
  for (const how of ['enter', 'leave'] as const) {
    const h = await lateDrawer(stepBuild);
    try {
      const field = (): El => one(h.body, 'home-structure');
      const cell = field();
      cell.focus(); cell.value = 'Soti'; cell.fire('input', {});
      await h.land();
      assert.notEqual(field(), cell, 'drawn again');
      assert.equal(field().value, 'Soti', 'the text is still there');
      assert.equal(doc.activeElement, field(), 'with the focus');
      assert.equal(byT(h.body, 'assume-home-picker').length, 0, 'no picker opened');
      if (how === 'enter') enter(field()); else moveFocus(field(), null, { tab: 'next', change: false });
      await h.rest();
      assert.equal(byT(h.body, 'assume-home-picker').length, 1, 'the picker opens');
      assert.equal(field().value, 'Soti', 'and the text stays');
      await click(one(h.body, 'drawer-close'));
      await click(one(h.body, 'assume-open'));
      assert.equal(field().value, '', 'closing the drawer drops it');
    } finally { h.done(); }
  }
});

// ---- Replacements for behaviours whose tests went with the old Assumptions panel ---------------------------------
const picksOf = (h: SideBuild): El[] => byT(h.body, 'basis-pick');

test('Drawer (replaces Prices T10): a failed re-plan puts the basis back, shows the error and leaves no change Undo', async () => {
  const h = await sideBuild(null);
  try {
    planHook.fn = async () => { throw new Error('engine down'); };
    await click(picksOf(h)[1]!);
    planHook.fn = null;
    await flush(); await flush();
    assert.equal(h.s.basis, null, 'the previous basis is back');
    assert.match(text(one(h.body, 'msg-error')), /The plan could not be updated\./);
    assert.equal(byT(h.body, 'change-undo').length, 0);
    assert.deepEqual(picksOf(h).map((b) => b.getAttribute('aria-pressed')), ['true', 'false'], 'the pressed side is the held one');
  } finally { planHook.fn = null; h.done(); }
});

test('Drawer (replaces Prices T10): the pressed side again changes nothing', async () => {
  const h = await sideBuild(SIDE_V2('sell'));
  try {
    const n = h.plans().length;
    await click(picksOf(h)[0]!);
    await flush();
    assert.equal(h.plans().length, n, 'no plan was made');
    assert.equal(byT(h.body, 'change-undo').length, 0);
  } finally { h.done(); }
});

test('Drawer (replaces P1): side presses made while a change is applied wait, and the last one applies', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(SIDE_V2('sell'), undefined, { characters: PILOTS });
    try {
      await openDrawer(h);
      const hold = holdFirstPlan();
      await click(picksOf(h)[1]!);
      assert.ok(hold.held(), 'the first switch is being planned');
      picksOf(h)[0]!.fire('click', {});
      picksOf(h)[1]!.fire('click', {});
      await flush();
      hold.release();
      await sleep(80); await flush(); await flush();
      assert.equal(h.s.basis?.side, 'buy', 'the last press of the row won');
      assert.equal(byT(h.body, 'change-line').length, 1, 'one change line at a time');
    } finally { planHook.fn = null; h.done(); }
  });
});

test('Drawer (replaces T12d): an invalid slot cell applies nothing; a value equal to the stored one draws no change line', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(SIDE_V2('sell'), undefined, { characters: PILOTS });
    try {
      await openDrawer(h);
      const cell = (): El => byT(h.body, 'slots-set')[1]!;
      await setVal(cell(), '-3');
      assert.equal(cell().getAttribute('aria-invalid'), 'true');
      assert.equal(h.s.assume.slotLimits, undefined, 'nothing applied');
      assert.equal(byT(h.body, 'change-undo').length, 0);
      await setVal(cell(), '2');
      assert.equal(byT(h.body, 'change-undo').length, 1, 'a valid value applies');
      await click(one(h.body, 'change-undo'));
      await sleep(30); await flush();
      await setVal(cell(), '');
      assert.equal(byT(h.body, 'change-undo').length, 0, 'the stored (empty) value again plans nothing');
    } finally { h.done(); }
  });
});

// ---- An assumption note leaves the stack only when its own Undo took ----
const redrawSame = async (h: SideBuild): Promise<void> => { byT(h.body, 'group-expand')[0]!.fire('click'); await flush(); };

test('IND-073 m1: undoing the newer of two notes keeps the older one, also through a redraw of the same plan', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(SIDE_V2('sell'), undefined, { characters: PILOTS });
    try {
      await openDrawer(h);
      await click(picksOf(h)[1]!);
      await sleep(30); await flush();
      assert.equal(h.s.basis?.side, 'buy');
      const was = wasIn(h.body, 'you-pay');
      assert.match(was, /^was /, 'the side switch moved the total');
      await setVal(byT(h.body, 'slots-set')[1]!, '1');
      await click(one(h.body, 'change-undo'));
      await sleep(30); await flush();
      await redrawSame(h);
      assert.match(text(one(h.body, 'change-line')), /Price basis: Jita sell → Jita buy/, 'the side switch is still the change named');
      assert.equal(wasIn(h.body, 'you-pay'), was, 'and "was" still shows the plan before it');
    } finally { h.done(); }
  });
});

test('IND-073 m1: a structure Home whose consent is declined goes back off the change line, and the tiles are back at rest', async () => {
  const asked: unknown[] = [];
  const permissions = { get: async () => ({ granted: {}, declined: {} }), request: async (p: unknown) => { asked.push(p); return 'declined'; } };
  const h = await sideBuild(SIDE_V2('sell'), undefined, { characters: PILOTS, deps: { permissions: permissions as never, roster: ROSTER } });
  try {
    await openDrawer(h);
    assert.equal(h.s.basis?.home, undefined, 'no Home to start with');
    const field = (): El => one(h.body, 'home-structure');
    field().value = '1022734985679'; field().fire('change', {});
    await sleep(30); await flush();
    one(h.body, 'mm-use').fire('click', {});
    await sleep(80); await flush(); await flush();
    assert.equal(asked.length, 1, 'the structure pick asked for the consent');
    assert.equal(h.s.basis?.home, undefined, 'the declined consent put the Home back');
    const line = byT(h.body, 'change-line').map(text).join('');
    assert.doesNotMatch(line, /Home market:|1 change/, 'the reverted Home pick is not listed');
    assert.match(line, /Change any row or group/, 'the line is back at rest');
    assert.equal(wasIn(h.body, 'you-pay'), '', 'You pay shows no "was"');
  } finally { h.done(); }
});

test('IND-073 m1: a marker-only Prices reset that waits for a slot change in flight runs, and Reset sets that slot change back too', async () => {
  await withRuns(BIG, async () => {
    // The side is the default one (sell) but not marked as such: the Prices reset only puts the marker back, it moves no plan.
    const h = await sideBuild(SIDE_V2('sell'), undefined, { characters: PILOTS });
    try {
      await openDrawer(h);
      const cell = (): El => byT(h.body, 'slots-set')[1]!;
      await setVal(cell(), '1');
      assert.equal(byT(h.body, 'change-reset').length, 1, 'a change shows Reset');
      const hold = holdFirstPlan();
      cell().value = '2'; cell().fire('input', {}); cell().fire('change', {});
      await flush();
      assert.ok(hold.held(), 'the second slot change is being planned');
      // Reset while it is in flight: the Prices reset and Reset's own slot reset wait for it; the slot change lands after Reset cleared
      // the line, and the waiting resets run after it (Reset's reset of a locked row is no player commit, it is not ignored).
      one(h.body, 'change-reset').fire('click', {});
      await flush();
      hold.release();
      await sleep(80); await flush(); await flush();
      assert.equal(h.s.basis?.from.side, true, 'the waiting Prices reset ran');
      assert.equal(h.s.assume.slotLimits, undefined, 'Reset set the slots back, the change in flight included');
      atRest(h);
    } finally { planHook.fn = null; h.done(); }
  });
});

// ---- Reset on its way. An assumption commit made then is ignored (Reset sets every assumption back); Reset's own applies that
// wait for a change in flight stay Reset's: they are no change of their own on the line.
const atRest = (h: SideBuild): void => {
  const line = byT(h.body, 'change-line').map(text).join('');
  assert.match(line, /Change any row or group/, 'the line is back at rest');
  assert.doesNotMatch(line, /Undo/, 'and lists no change');
  assert.equal(wasIn(h.body, 'you-pay'), '', 'You pay shows no "was"');
};

test('IND-074 m1: a Longest job pick made while Reset is on its way is ignored, it does not vanish into "was"', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(SIDE_V2('sell'), undefined, { characters: PILOTS });
    try {
      await openDrawer(h);
      await click(picksOf(h)[1]!);
      await sleep(30); await flush();
      assert.equal(h.s.basis?.side, 'buy');
      h.s.fulls.clear(); // the sell plan is not served from the cache: Reset asks the engine and waits
      const hold = holdFirstPlan();
      one(h.body, 'change-reset').fire('click', {});
      await flush();
      assert.ok(hold.held(), 'Reset is planning the switch back to sell');
      byT(h.body, 'maxjob-pick')[2]!.fire('click', {});
      await flush();
      hold.release();
      await sleep(80); await flush(); await flush();
      assert.equal(h.s.basis?.side, 'sell', 'Reset went back to sell');
      assert.equal(h.s.assume.longestJobS ?? 2592000, 2592000, 'the pick made during Reset did not take');
      atRest(h);
    } finally { planHook.fn = null; h.done(); }
  });
});

test('IND-074 m1: a Prices switch made while Reset is on its way is ignored, it does not vanish into "was"', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(SIDE_V2('sell'), undefined, { characters: PILOTS });
    try {
      await openDrawer(h);
      await setVal(byT(h.body, 'slots-set')[1]!, '1');
      assert.equal(byT(h.body, 'change-reset').length, 1, 'a change shows Reset');
      h.s.fulls.clear(); // the plan without the slot limit is not served from the cache: Reset asks the engine and waits
      const hold = holdFirstPlan();
      one(h.body, 'change-reset').fire('click', {});
      await flush();
      assert.ok(hold.held(), 'Reset is planning the slots back to your defaults');
      picksOf(h)[1]!.fire('click', {});
      await flush();
      hold.release();
      await sleep(80); await flush(); await flush();
      assert.equal(h.s.assume.slotLimits, undefined, 'Reset put the slots back');
      assert.equal(h.s.basis?.side, 'sell', 'the switch made during Reset did not take');
      atRest(h);
    } finally { planHook.fn = null; h.done(); }
  });
});

test('IND-074 m1: Reset pressed while a change is in flight: its own Longest job and Prices resets wait and are no change of their own', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(SIDE_V2('sell'), undefined, { characters: PILOTS });
    try {
      await openDrawer(h);
      await click(byT(h.body, 'maxjob-pick')[2]!);
      await sleep(30); await flush();
      assert.equal(h.s.assume.longestJobS, 7 * 86400);
      const hold = holdFirstPlan();
      picksOf(h)[1]!.fire('click', {});
      await flush();
      assert.ok(hold.held(), 'the switch to buy is being planned');
      one(h.body, 'change-reset').fire('click', {});
      await flush();
      hold.release();
      await sleep(120); await flush(); await flush();
      assert.equal(h.s.assume.longestJobS ?? 2592000, 2592000, 'Reset went back to 30 days');
      assert.equal(h.s.basis?.side ?? 'sell', 'sell', 'and back to sell');
      atRest(h);
    } finally { planHook.fn = null; h.done(); }
  });
});

test('IND-074 m1: a Buy made while Reset waits for a change in flight does not make the next Reset go back to that change\'s Longest job', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [AZB, SOT] });
    try {
      await toBuild(r);
      await g1Buy(r);
      await sleep(10); await flush();
      await click(optBy(r, 2));
      await sleep(10); await flush();
      assert.equal(last(r).assume?.longestJobS, 7 * 86400);
      const hold = holdFirstPlan();
      optBy(r, 3).fire('click', {}); // 3 d, in flight
      await flush();
      assert.ok(hold.held(), 'the 3 d plan is held in the engine');
      // Reset: its Longest job reset waits behind the 3 d change in flight.
      one(r.root, 'change-reset').fire('click', {});
      await sleep(10); await flush();
      // While it waits: a Buy and its Build at once (no change at all), and the plan for that is drawn; then a Buy of its own.
      tags(gToggle(r, 'g1'), 'button')[1]!.fire('click', {});
      tags(gToggle(r, 'g1'), 'button')[0]!.fire('click', {});
      await sleep(30); await flush(); await flush();
      await g1Buy(r);
      await sleep(10); await flush();
      hold.release();
      await sleep(80); await flush(); await flush();
      assert.equal(last(r).assume?.longestJobS ?? 2592000, 2592000, 'Reset went back to 30 days');
      assert.match(text(one(r.root, 'change-line')), /: Buy · .*Undo1 change(?!s)/, 'the Buy made during Reset is the one change');
      one(r.root, 'change-reset').fire('click', {});
      await sleep(80); await flush(); await flush();
      assert.equal(last(r).assume?.longestJobS ?? 2592000, 2592000, 'the next Reset keeps 30 days, not the 3 d the first Reset waited behind');
      assert.doesNotMatch(text(one(r.root, 'change-line')), /Undo/, 'and the line is at rest');
    } finally { planHook.fn = null; r.view.dispose(); }
  });
});

test('IND-074 m1: Reset pressed while a pick waits behind a change in flight: Reset wins, the waiting pick is no change', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(SIDE_V2('sell'), undefined, { characters: PILOTS });
    try {
      await openDrawer(h);
      const hold = holdFirstPlan();
      picksOf(h)[1]!.fire('click', {});
      await flush();
      assert.ok(hold.held(), 'the switch to buy is being planned');
      byT(h.body, 'maxjob-pick')[2]!.fire('click', {});
      await flush();
      one(h.body, 'change-reset').fire('click', {});
      await flush();
      hold.release();
      await sleep(120); await flush(); await flush();
      assert.equal(h.s.assume.longestJobS ?? 2592000, 2592000, 'the pick made before Reset is not in effect');
      assert.equal(h.s.basis?.side ?? 'sell', 'sell', 'Reset went back to sell');
      atRest(h);
    } finally { planHook.fn = null; h.done(); }
  });
});

// ---- Reset pressed while a change is in flight sets every earlier change back, the locked rows included.
test('IND-074 m1: Reset pressed while a Longest job change is in flight also sets an earlier Slots change back', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(SIDE_V2('sell', { side: true, home: true, haul: true }), undefined, { characters: PILOTS });
    try {
      await openDrawer(h);
      await setVal(byT(h.body, 'slots-set')[1]!, '1');
      assert.ok(h.s.assume.slotLimits, 'the slot limit is in effect');
      h.s.fulls.clear();
      const hold = holdFirstPlan();
      byT(h.body, 'maxjob-pick')[2]!.fire('click', {});
      await flush();
      assert.ok(hold.held(), 'the 7 d change is being planned');
      one(h.body, 'change-reset').fire('click', {});
      await flush();
      hold.release();
      await sleep(150); await flush(); await flush();
      assert.equal(h.s.assume.longestJobS ?? 2592000, 2592000, 'Reset went back to 30 days');
      assert.equal(h.s.assume.slotLimits, undefined, 'Reset set the slots back');
      assert.equal(h.s.assume.fromSlots, true, 'the slots follow your skills again');
      atRest(h);
    } finally { planHook.fn = null; h.done(); }
  });
});

/** Holds the first Plan call the hook sees until `release()`, then fails it; the engine answers the later ones at once. */
const failFirstPlan = (): { release: () => void; held: () => boolean } => {
  let open!: () => void, taken = false;
  const gate = new Promise<void>((res) => { open = res; });
  planHook.fn = async () => { if (taken) return; taken = true; await gate; throw new Error('engine down'); };
  return { release: () => open(), held: () => taken };
};

test('IND-074 m1: Reset pressed while a change is in flight that then fails still puts the Home and Hauling markers back', async () => {
  await withRuns(BIG, async () => {
    // Home and Hauling already are the default ones but not marked as such: their resets only put the markers back.
    const h = await sideBuild(SIDE_V2('sell', { side: true, home: false, haul: false }), undefined, { characters: PILOTS });
    try {
      await openDrawer(h);
      h.s.fulls.clear();
      const fail = failFirstPlan();
      picksOf(h)[1]!.fire('click', {});
      await flush();
      assert.ok(fail.held(), 'the switch to buy is being planned');
      one(h.body, 'change-reset').fire('click', {});
      await flush();
      fail.release();
      await sleep(150); await flush(); await flush();
      assert.equal(h.s.basis?.side, 'sell', 'the failed switch is not in effect');
      assert.equal(h.s.basis?.from.home, true, 'the Home follows your defaults again');
      assert.equal(h.s.basis?.from.haul, true, 'the Hauling follows your defaults again');
      assert.equal(h.s.basis?.from.side, true, 'the Prices follow your defaults again');
    } finally { planHook.fn = null; h.done(); }
  });
});

// Reset pressed while a change back to the default Longest job is in flight: when that change does not take, the cap is not the default
// one after all, so Reset's own cap reset must still run. (A change back to 30 days cannot be refused: 30 days splits no job, so the
// refusal case is a change to a shorter cap.)
for (const how of ['fails', 'is refused'] as const) {
  test(`IND-074 m1: Reset pressed while a Longest job change is in flight that ${how} goes back to 30 days`, async () => {
    await withRuns(BIG, async () => {
      const h = await sideBuild(SIDE_V2('sell', { side: true, home: true, haul: true }), undefined, { characters: PILOTS });
      try {
        await openDrawer(h);
        await click(byT(h.body, 'maxjob-pick')[2]!);
        await sleep(30); await flush();
        assert.equal(h.s.assume.longestJobS, 7 * 86400);
        h.s.fulls.clear();
        let open!: () => void, n = 0;
        const gate = new Promise<void>((res) => { open = res; });
        planHook.fn = async () => {
          n += 1;
          if (n > 1) return;
          await gate;
          if (how === 'fails') throw new Error('engine down');
        };
        if (how === 'fails') byT(h.body, 'pace-pick')[0]!.fire('click', {}); // Fewest jobs: 30 d, the cap Reset goes back to
        else { runModel.jobLimitAt = 5; byT(h.body, 'maxjob-pick')[3]!.fire('click', {}); } // a shorter cap the job limit refuses
        await flush();
        assert.equal(n, 1, 'the change is being planned');
        one(h.body, 'change-reset').fire('click', {});
        await flush();
        open();
        await sleep(150); await flush(); await flush();
        assert.equal(h.s.assume.longestJobS ?? 2592000, 2592000, 'Reset went back to 30 days');
        assert.notEqual(byT(h.body, 'maxjob-pick')[2]!.getAttribute('aria-pressed'), 'true', 'the 7 d preset is not pressed');
        atRest(h);
      } finally { planHook.fn = null; runModel.jobLimitAt = null; h.done(); }
    });
  });
}

// Reset whose own Longest job reset does not take: the cap is not back at 30 days, so every Longest job change that led to it stays on the
// line, each with an Undo that works, and two Undos bring the cap back to 30 days.
test('IND-074 m1: Reset whose Longest job reset fails keeps every Longest job change that led to the cap held', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(SIDE_V2('sell', { side: true, home: true, haul: true }), undefined, { characters: PILOTS });
    try {
      await openDrawer(h);
      await click(byT(h.body, 'maxjob-pick')[2]!);
      await sleep(30); await flush();
      await click(byT(h.body, 'maxjob-pick')[3]!);
      await sleep(30); await flush();
      const held = h.s.assume.longestJobS;
      assert.ok(held !== undefined && held < 7 * 86400, 'the shorter cap is in effect');
      h.s.fulls.clear();
      const fail = failFirstPlan();
      one(h.body, 'change-reset').fire('click', {});
      await flush();
      assert.ok(fail.held(), 'Reset is planning the cap back to 30 days');
      fail.release();
      await sleep(150); await flush(); await flush();
      planHook.fn = null;
      assert.equal(h.s.assume.longestJobS, held, 'the cap reset failed: the shorter cap is still in effect');
      assert.match(text(one(h.body, 'change-line')), /Undo\s*2 changes/, 'both Longest job changes stay on the line');
      await click(one(h.body, 'change-undo'));
      await sleep(60); await flush(); await flush();
      assert.equal(h.s.assume.longestJobS, 7 * 86400, 'the first Undo goes back to 7 days');
      assert.match(text(one(h.body, 'change-line')), /Undo\s*1 change(?!s)/, 'the 7 d change is still on the line');
      await click(one(h.body, 'change-undo'));
      await sleep(60); await flush(); await flush();
      assert.equal(h.s.assume.longestJobS ?? 2592000, 2592000, 'the second Undo goes back to 30 days');
      atRest(h);
    } finally { planHook.fn = null; h.done(); }
  });
});

test('IND-074 m1: a Longest job change in flight at Reset that fails leaves the line, also when Reset cannot put the cap back', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(SIDE_V2('sell', { side: true, home: true, haul: true }), undefined, { characters: PILOTS });
    try {
      await openDrawer(h);
      await click(byT(h.body, 'maxjob-pick')[2]!);
      await sleep(30); await flush();
      assert.equal(h.s.assume.longestJobS, 7 * 86400, 'the 7 d cap is in effect');
      h.s.fulls.clear();
      // The change in flight at Reset fails, and so does every plan at the 30 days Reset puts back (a finish date may ask for one first).
      let open!: () => void, calls = 0;
      const gate = new Promise<void>((res) => { open = res; });
      planHook.fn = async () => { calls++; if (calls === 1) { await gate; throw new Error('engine down'); } if (h.s.assume.longestJobS === 2592000) throw new Error('engine down'); };
      byT(h.body, 'maxjob-pick')[3]!.fire('click', {});
      await flush();
      assert.equal(calls, 1, 'the shorter cap is being planned');
      one(h.body, 'change-reset').fire('click', {});
      await flush();
      open();
      await sleep(150); await flush(); await flush();
      planHook.fn = null;
      assert.ok(calls >= 2, 'Reset tried to put the cap back');
      assert.equal(h.s.assume.longestJobS, 7 * 86400, 'neither the shorter cap nor the cap reset took: 7 d is in effect');
      assert.match(text(one(h.body, 'change-line')), /Undo\s*1 change(?!s)/, 'only the 7 d change is on the line, not the one that failed');
      await click(one(h.body, 'change-undo'));
      await sleep(60); await flush(); await flush();
      assert.equal(h.s.assume.longestJobS ?? 2592000, 2592000, 'its Undo goes back to 30 days');
      atRest(h);
    } finally { planHook.fn = null; h.done(); }
  });
});

// The class sweep of Reset during a change, over the rows the seeded model in pay.test.ts does not drive (Home, Hauling, Slots, Invention) and
// Longest job with them: an earlier change (none, taken, or a Longest job pick queued behind the change in flight); the change in flight at
// Reset, of each kind, taken or failed (none: Reset pressed after its plan landed); Reset's own reset of one row it has to put back failing.
// The expectations come from the actions only: after Reset settles, every row Reset put back is at its default, a row whose reset failed keeps
// the value in effect, the line lists exactly the changes of that row that took, the controls show the values in effect, and Undo takes the
// listed changes back one by one to the defaults.
// The hauling fields show the haul in effect: after Undo or Reset puts hauling back, the numbers of the change are not left in them.
test('IND-074 m1: the hauling fields show the haul in effect after Undo and after Reset', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild({ v: 2, side: 'sell', hub: 'jita', home: D_HOME, from: { side: true, home: true, haul: true } }, { defaults: {} },
      { market: D_HOME, characters: PILOTS });
    try {
      await openDrawer(h);
      const fields = (): string => byT(h.body, 'haul-set').map((x) => x.value).join();
      const type = async (): Promise<void> => {
        const f = byT(h.body, 'haul-set');
        for (const [i, v] of ['1000', '2', '300', '60'].entries()) { f[i]!.value = v; f[i]!.fire('input', {}); }
        f[3]!.fire('change', {}); await sleep(30); await flush(); await flush();
      };
      await type();
      assert.ok(h.s.basis?.haul, 'the haul took');
      assert.equal(fields(), '1000,2,300,60');
      await click(one(h.body, 'change-undo'));
      await sleep(30); await flush(); await flush();
      assert.equal(h.s.basis?.haul, undefined, 'Undo put hauling back');
      assert.equal(fields(), ',,,', 'the fields show no haul after Undo');
      await type();
      assert.ok(h.s.basis?.haul, 'the haul took again');
      await click(one(h.body, 'change-reset'));
      await sleep(30); await flush(); await flush();
      assert.equal(h.s.basis?.haul, undefined, 'Reset put hauling back');
      assert.equal(fields(), ',,,', 'the fields show no haul after Reset');
      atRest(h);
    } finally { h.done(); }
  });
});

// Home and Hauling share the basis and its "from your defaults" markers. Reset that puts one back and cannot put the other back lists the
// changes of the row still off only; each Undo moves that row alone.
const homeHaulReset = async (doom: 'home' | 'haul'): Promise<SideBuild> => {
  const h = await sideBuild({ v: 2, side: 'sell', hub: 'jita', home: D_HOME, from: { side: true, home: true, haul: true } }, { defaults: {} },
    { market: D_HOME, characters: PILOTS });
  await openDrawer(h);
  const f = byT(h.body, 'haul-set');
  for (const [i, v] of ['1000', '2', '300', '60'].entries()) { f[i]!.value = v; f[i]!.fire('input', {}); }
  f[3]!.fire('change', {}); await sleep(120); for (let i = 0; i < 6; i++) await flush();
  assert.ok(h.s.basis?.haul, 'the haul took');
  h.s.fulls.clear();
  // The Home change is held in flight and then takes; Reset's own reset of `doom` fails (the first build plan made with that row back).
  let open!: () => void, calls = 0, released = false, doomed = false;
  const gate = new Promise<void>((res) => { open = res; });
  const back = (): boolean => (doom === 'home' ? h.s.basis?.home !== undefined : h.s.basis?.haul === undefined);
  planHook.fn = async (p) => {
    calls++;
    if (calls === 1) { await gate; return; }
    // The plan of the whole build (not a Buy/Build row's figure plan) is the one Reset waits on.
    if (released && !doomed && p['decisions'] === undefined && back()) { doomed = true; throw new Error('engine down'); }
  };
  const use = one(h.body, 'home-use');
  use.checked = false; use.fire('change', {}); await flush();
  assert.equal(calls, 1, 'the Home change is in flight');
  one(h.body, 'change-reset').fire('click', {});
  await flush();
  released = true; open();
  await sleep(120); for (let i = 0; i < 6; i++) await flush();
  planHook.fn = null;
  assert.ok(doomed, 'Reset tried to put the row back');
  return h;
};

test('IND-074 m1: Reset that cannot put Hauling back while a Home change lands lists the Hauling change only', async () => {
  await withRuns(BIG, async () => {
    const h = await homeHaulReset('haul');
    try {
      assert.deepEqual([h.s.basis?.home, h.s.basis?.from.home], [D_HOME, true], 'Home is back');
      assert.deepEqual([h.s.basis?.haul?.minRewardH, h.s.basis?.from.haul], [6_000_000_000, false], 'the haul stays');
      assert.match(text(one(h.body, 'change-line')), /^Hauling:.*Undo\s*1 change(?!s)/, 'the Hauling change only');
      await click(one(h.body, 'change-undo'));
      await sleep(60); await flush(); await flush();
      assert.deepEqual([h.s.basis?.haul, h.s.basis?.from.haul], [undefined, true], 'Undo puts hauling back');
      assert.deepEqual([h.s.basis?.home, h.s.basis?.from.home], [D_HOME, true], 'Home stays');
      atRest(h);
    } finally { planHook.fn = null; h.done(); }
  });
});

test('IND-074 m1: Reset that cannot put Home back while it lands lists the Home change only, and its Undo leaves Hauling at its default', async () => {
  await withRuns(BIG, async () => {
    const h = await homeHaulReset('home');
    try {
      assert.deepEqual([h.s.basis?.home, h.s.basis?.from.home], [undefined, false], 'Home stays off');
      assert.deepEqual([h.s.basis?.haul, h.s.basis?.from.haul], [undefined, true], 'the haul is back');
      assert.match(text(one(h.body, 'change-line')), /^Home market:.*Undo\s*1 change(?!s)/, 'the Home change only');
      await click(one(h.body, 'change-undo'));
      await sleep(60); await flush(); await flush();
      assert.deepEqual([h.s.basis?.home, h.s.basis?.from.home], [D_HOME, true], 'Undo puts Home back');
      assert.deepEqual([h.s.basis?.haul, h.s.basis?.from.haul], [undefined, true], 'the haul stays at its default');
      assert.deepEqual(byT(h.body, 'haul-set').map((x) => x.value).join(), ',,,', 'the hauling fields show no haul');
      atRest(h);
    } finally { planHook.fn = null; h.done(); }
  });
});

/** How long a sweep case waits for the plans it started to land (the fake engine answers in a few ms). */
const SETTLE = 40;
// The locked-row sweep: a change of every row kind, in flight or taken, with Reset clicked while it is on its way and Reset's own reset of one
// row refused. Run from every starting state the page can open at: the defaults, and a project saved with one row off them (or a page mounted
// again after Review). Reset sends every row to the Settings defaults and the cap to the one the page started with.
type LK = 'cap' | 'slots' | 'inv' | 'haul' | 'home' | 'prices';
const LKINDS: LK[] = ['cap', 'slots', 'inv', 'haul', 'home', 'prices'];
type LCase = { e: LK | 'none' | 'queued'; j: LK | 'none'; jOk: boolean; doom: LK | 'none' };
const lRowKey = (h: SideBuild, r: LK): string => {
  const a = h.s.assume, b = h.s.basis;
  if (r === 'cap') return JSON.stringify(a.longestJobS ?? 2592000);
  if (r === 'slots') return JSON.stringify([a.slotLimits ?? null, a.fromSlots !== false]);
  if (r === 'inv') return JSON.stringify(a.invention ?? null);
  if (r === 'haul') return JSON.stringify([b?.haul ?? null, b?.from.haul]);
  if (r === 'prices') return JSON.stringify([b?.side, b?.from.side]);
  return JSON.stringify([b?.home ?? null, b?.from.home]);
};
// What each control shows, as the row it belongs to.
const lShown = (h: SideBuild, r: LK): string => {
  if (r === 'cap') return byT(h.body, 'maxjob-pick').map((b) => b.getAttribute('aria-pressed')).join();
  if (r === 'slots') return byT(h.body, 'slots-set')[1]!.value;
  if (r === 'inv') return invCells(h).map((x) => x.value).join();
  if (r === 'haul') return byT(h.body, 'haul-set').map((x) => x.value).join();
  if (r === 'prices') return byT(h.body, 'basis-pick').map((b) => b.getAttribute('aria-pressed')).join();
  return String(one(h.body, 'home-use').checked);
};
const lHaul = async (h: SideBuild, last: string): Promise<void> => {
  const f = byT(h.body, 'haul-set');
  for (const [i, v] of ['1000', '2', '300', last].entries()) { f[i]!.value = v; f[i]!.fire('input', {}); }
  f[3]!.fire('change', {}); await flush();
};
const lAct = async (h: SideBuild, r: LK, second: boolean): Promise<void> => {
  if (r === 'cap') { byT(h.body, 'maxjob-pick')[second ? 3 : 2]!.fire('click', {}); await flush(); return; }
  if (r === 'slots') { await setVal(byT(h.body, 'slots-set')[1]!, second ? '2' : '1'); return; }
  if (r === 'inv') { await setInvCell(h, 0, second ? '4' : '3'); return; }
  // The side not in effect: buy, then back to sell, from the default start.
  if (r === 'prices') { byT(h.body, 'basis-pick').find((b) => b.getAttribute('aria-pressed') !== 'true')!.fire('click', {}); await flush(); return; }
  if (r === 'haul') { await lHaul(h, second ? '70' : '60'); return; }
  const use = one(h.body, 'home-use');
  use.checked = !use.checked; use.fire('change', {}); await flush();
};
const lSettle = async (): Promise<void> => { await sleep(SETTLE); for (let i = 0; i < 6; i++) await flush(); };
const L_BASIS = (): NonNullable<ReturnType<typeof newState>['basis']> => ({ v: 2, side: 'sell', hub: 'jita', home: D_HOME, from: { side: true, home: true, haul: true } });
const L_MORE = { market: D_HOME, characters: PILOTS, skills: PILOT_SKILLS, selected: T2_SEL };
/** A starting state: the row it leaves off the defaults, and the change that puts it there (made on a page at the defaults, then saved). */
type LStart = { name: string; row: LK | null; v1?: boolean; prep?: (h: SideBuild) => Promise<void> };
const L_STARTS: LStart[] = [
  { name: 'custom slots', row: 'slots', prep: async (h) => { await setVal(byT(h.body, 'slots-set')[1]!, '5'); } },
  { name: 'custom invention', row: 'inv', prep: async (h) => { await setInvCell(h, 0, '1'); } },
  { name: 'home off', row: 'home', prep: async (h) => { await lAct(h, 'home', false); } },
  { name: 'hauling off the default', row: 'haul', prep: async (h) => { await lHaul(h, '50'); } },
  { name: 'side buy', row: 'prices', prep: async (h) => { await lAct(h, 'prices', false); } },
  { name: 'a v1 project with no basis', row: null, v1: true },
  { name: 'a cap off 30 d', row: 'cap', prep: async (h) => { byT(h.body, 'maxjob-pick')[1]!.fire('click', {}); await flush(); } },
];
/** Every case of the sweep: the earlier change, the change in flight at the Reset click (taken or not), and the row whose reset is refused. */
const lCases = (start: LStart | null): LCase[] => {
  const R = start?.row ?? null;
  // A project with no basis offers no Home or Hauling change (its rows carry no marker and take no edit until a switch of the side makes a
  // basis): those rows are left out of its actions.
  const kinds = start?.v1 === true ? LKINDS.filter((k) => k !== 'home' && k !== 'haul') : LKINDS;
  const cases: LCase[] = [];
  for (const e of ['none', 'queued', ...kinds] as const) {
    for (const j of ['none', ...kinds] as const) {
      for (const jOk of j === 'none' ? [true] : [true, false]) {
        // No change at all offers no Reset; a pick queues only behind a change in flight of another row.
        if ((e === 'none' && j === 'none') || (e === 'queued' && (j === 'none' || j === 'cap'))) continue;
        // The rows off their default when Reset puts them back, from the actions.
        const off = new Set<LK>();
        if (e !== 'none' && e !== 'queued') off.add(e);
        if (j !== 'none' && jOk) off.add(j);
        // The row the start left off the defaults, when no change touched it: Reset puts it back too (the cap goes back to the start).
        if (R !== null && R !== 'cap' && e !== R && j !== R) off.add(R);
        for (const doom of ['none', ...off] as const) cases.push({ e, j, jOk, doom });
      }
    }
  }
  // Once a switch of the side has made a basis, Home and Hauling take an edit: the side switched, then a Home or Hauling change in flight.
  if (start?.v1 === true) {
    for (const j of ['home', 'haul'] as const) {
      for (const jOk of [true, false]) {
        for (const doom of ['none', 'prices', ...(jOk ? [j] : [])] as const) cases.push({ e: 'prices', j, jOk, doom });
      }
    }
  }
  return cases;
};
/** Runs the cases `pick` takes from a start; returns how many ran and the ones that failed, each with its start, case and message. */
const lSweep = async (start: LStart | null, pick: (cases: LCase[]) => LCase[]): Promise<{ n: number; failed: string[] }> => {
  // The Settings defaults each row goes back to, read off a page opened at them.
  const d0 = await sideBuild(L_BASIS(), { defaults: {} }, L_MORE);
  let defK: Map<LK, string>, defS: Map<LK, string>;
  try {
    await openDrawer(d0);
    defK = new Map(LKINDS.map((r) => [r, lRowKey(d0, r)] as const));
    defS = new Map(LKINDS.map((r) => [r, lShown(d0, r)] as const));
  } finally { d0.done(); }
  // The saved starting state.
  let basis0: ReturnType<typeof newState>['basis'] = L_BASIS(), assume0: Partial<ReturnType<typeof newState>['assume']> = {};
  if (start?.v1 === true) basis0 = null;
  if (start?.prep !== undefined) {
    const p = await sideBuild(L_BASIS(), { defaults: {} }, L_MORE);
    try {
      await openDrawer(p);
      await start.prep(p); await lSettle();
      assert.notEqual(lRowKey(p, start.row!), defK.get(start.row!), `${start.name}: the start is off the defaults`);
      basis0 = structuredClone(p.s.basis); assume0 = structuredClone(p.s.assume);
    } finally { p.done(); }
  }
  const one1 = async (cs: LCase): Promise<void> => {
    const h = await sideBuild(structuredClone(basis0), { defaults: {} }, L_MORE, structuredClone(assume0));
    try {
      await openDrawer(h);
      const st = new Map(LKINDS.map((r) => [r, { key: lRowKey(h, r), shown: lShown(h, r) }] as const));
      if (start?.row != null) assert.notEqual(st.get(start.row)!.key, defK.get(start.row), 'the page opens off the defaults');
      // Where Reset sends each row: the Settings defaults, and the cap the page opened at.
      const def = new Map(defK), defShown = new Map(defS);
      def.set('cap', st.get('cap')!.key); defShown.set('cap', st.get('cap')!.shown);
      // A project with no basis prices at the defaults: Reset leaves it with none, or (after a switch of the side made one) with a basis whose
      // rows follow the defaults. A row that follows the defaults is at its default whatever value it holds.
      const norm = (r: LK, k: string): string =>
        (start?.v1 === true && (r === 'home' || r === 'haul' || r === 'prices') && (JSON.parse(k) as unknown[])[1] !== false ? 'default' : k);
      // Its Home row shows what it showed at the start: a basis made by a switch of the side holds no home of its own.
      const shownOk = (r: LK): boolean => lShown(h, r) === defShown.get(r) || (start?.v1 === true && r === 'home' && lShown(h, r) === st.get(r)!.shown);
      // The value each row has after each action that took, and what its control shows then.
      const vals = new Map<LK, Array<{ key: string; shown: string }>>(LKINDS.map((r) => [r, [st.get(r)!]]));
      if (cs.e !== 'none' && cs.e !== 'queued') {
        await lAct(h, cs.e, false); await lSettle();
        assert.notEqual(lRowKey(h, cs.e), st.get(cs.e)!.key, 'the earlier change took');
        vals.get(cs.e)!.push({ key: lRowKey(h, cs.e), shown: lShown(h, cs.e) });
      }
      h.s.fulls.clear();
      // Home and the side flip between two values: picked back to the default value (an even number of flips from the defaults, counting the
      // start's own), the row differs from the default only by its marker, so Reset sets the marker and has nothing to plan or fail.
      const flips = (cs.e === cs.doom ? 1 : 0) + (cs.j === cs.doom && cs.jOk ? 1 : 0) + (start?.row === cs.doom ? 1 : 0);
      // On a basis made by a switch of the side, Home picked on takes the default market: its row differs from the default only by its marker.
      const markerOnly = ((cs.doom === 'home' || cs.doom === 'prices') && flips % 2 === 0) || (start?.v1 === true && cs.doom === 'home');
      let open!: () => void, calls = 0, held = false, doomed = false;
      const gate = new Promise<void>((res) => { open = res; });
      // With no change in flight Reset plans at once: its own resets may fail from the click on.
      let released = cs.j === 'none';
      planHook.fn = async (p) => {
        calls++;
        if (cs.j !== 'none' && calls === 1) { held = true; await gate; if (!cs.jOk) throw new Error('engine down'); return; }
        // Reset's own reset of the doomed row: the first plan of the whole build (not a Buy/Build row's figure plan) made once that row is back
        // at its default.
        if (released && cs.doom !== 'none' && !markerOnly && !doomed && p['decisions'] === undefined && lRowKey(h, cs.doom) === def.get(cs.doom)) {
          doomed = true; throw new Error('engine down');
        }
      };
      let jKey = '';
      if (cs.j !== 'none') {
        await lAct(h, cs.j, cs.e === cs.j);
        assert.ok(held, 'the change is in flight');
        jKey = lRowKey(h, cs.j);
        if (cs.e === 'queued') { byT(h.body, 'maxjob-pick')[2]!.fire('click', {}); await flush(); }
      }
      one(h.body, 'change-reset').fire('click', {});
      await flush();
      released = true;
      open();
      await lSettle();
      if (cs.j !== 'none' && cs.jOk) vals.get(cs.j)!.push({ key: jKey, shown: '' });
      const stays = cs.doom !== 'none' && !markerOnly ? cs.doom : null;
      planHook.fn = null;
      if (stays !== null) assert.ok(doomed, 'Reset tried to put the row back');
      for (const r of LKINDS) {
        const v = vals.get(r)!;
        const want = r === stays ? v[v.length - 1]!.key : def.get(r)!;
        if (r === stays) assert.equal(lRowKey(h, r), want, `${r}: its reset failed, the value in effect stays`);
        else assert.equal(norm(r, lRowKey(h, r)), norm(r, want), `${r}: back at its default`);
        if (r !== stays) assert.ok(shownOk(r), `${r}: the control shows the default (${lShown(h, r)} vs ${defShown.get(r)})`);
      }
      // The line: exactly the changes of the row Reset could not put back, each with a working Undo.
      let n = stays === null ? 0 : vals.get(stays)!.length - 1;
      if (n === 0) { atRest(h); return; }
      assert.match(text(one(h.body, 'change-line')), n === 1 ? /Undo\s*1 change(?!s)/ : new RegExp(`Undo\\s*${n} changes`), `the line lists the ${n} change(s) of ${stays}: ${text(one(h.body, 'change-line'))}`);
      assert.equal(byT(h.body, 'change-reset').length, 1, 'Reset is offered again');
      while (n > 0) {
        await click(one(h.body, 'change-undo'));
        await lSettle();
        n -= 1;
        const v = vals.get(stays!)!;
        assert.equal(norm(stays!, lRowKey(h, stays!)), norm(stays!, v[n]!.key), `Undo takes ${stays} one change back`);
        for (const r of LKINDS) if (r !== stays) assert.equal(norm(r, lRowKey(h, r)), norm(r, def.get(r)!), `${r}: the Undo of ${stays} leaves it at its default`);
        if (n > 0) assert.match(text(one(h.body, 'change-line')), n === 1 ? /Undo\s*1 change(?!s)/ : new RegExp(`Undo\\s*${n} changes`));
      }
      assert.equal(lShown(h, stays!), vals.get(stays!)![0]!.shown, `${stays}: the control shows the start again`);
      atRest(h);
    } finally { planHook.fn = null; h.done(); }
  };
  const cases = pick(lCases(start));
  const failed: string[] = [];
  await withRuns(BIG, async () => {
    for (const cs of cases) {
      try { await one1(cs); } catch (err) { failed.push(`${start?.name ?? 'defaults'}: case ${JSON.stringify(cs)}: ${(err as Error).message}`); }
    }
  });
  return { n: cases.length, failed };
};

test('IND-074 m1: Reset during a change, swept over every locked row kind: the line lists exactly the changes still in effect', async () => {
  const { n, failed } = await lSweep(null, (cs) => cs);
  assert.deepEqual(failed, [], failed.join('\n'));
  assert.ok(n > 100, `${n} cases`);
});

// The same sweep from a start off the defaults, over a fixed slice of the cases for each start (the full product would run for minutes): every
// fourth case that touches the row the start left off its default or refuses its reset, and every ninth of the rest (every third for the
// project with no basis, which has no such row, but all of its Home and Hauling changes), the slice shifted by start so the starts together
// cover different cases.
test('IND-074 m1: Reset during a change, swept from every starting state off the defaults: every row goes to the defaults, the cap to the start', async () => {
  let n = 0;
  const failed: string[] = [];
  for (const [i, st] of L_STARTS.entries()) {
    const run = await lSweep(st, (cs) => {
      const R = st.row;
      // The project with no basis runs every Home or Hauling change made after a switch of the side (ten cases).
      const v1hh = cs.filter((c) => st.v1 === true && (c.j === 'home' || c.j === 'haul'));
      const mine = cs.filter((c) => R !== null && (c.e === R || c.j === R || c.doom === R));
      const rest = cs.filter((c) => !mine.includes(c) && !v1hh.includes(c)), step = R === null ? 3 : 9;
      return [...v1hh, ...mine.filter((_, k) => k % 4 === i % 4), ...rest.filter((_, k) => k % step === i % step)];
    });
    n += run.n; failed.push(...run.failed);
  }
  assert.deepEqual(failed, [], failed.join('\n'));
  assert.ok(n > 100, `${n} cases`);
});

test('IND-074 m1: Reset during a Buy/Build or Longest job change, swept: every row goes back to its default and the line is at rest', async () => {
  type K = 'dec' | 'cap';
  const KINDS: K[] = ['dec', 'cap'];
  type Case = { e: K | 'none'; j: K | 'none'; jOk: boolean };
  const rowKey = (r: ReturnType<typeof rig>, k: K): string =>
    (k === 'cap' ? JSON.stringify(last(r).assume?.longestJobS ?? 2592000) : JSON.stringify(Object.keys(last(r).input.decisions ?? {}).sort()));
  const shown = (r: ReturnType<typeof rig>, k: K): string => (k === 'cap'
    ? byT(r.root, 'maxjob-pick').map((b) => b.getAttribute('aria-pressed')).join()
    : ['g0', 'g1'].map((id) => tags(gToggle(r, id), 'button').map((b) => b.getAttribute('aria-pressed')).join()).join('|'));
  // The first change of a kind, and a second one of the same kind on top of it.
  const act = async (r: ReturnType<typeof rig>, k: K, second: boolean): Promise<void> => {
    if (k === 'cap') optBy(r, second ? 3 : 2).fire('click', {});
    else tags(gToggle(r, second ? 'g0' : 'g1'), 'button')[1]!.fire('click', {});
    await flush();
  };
  const settle = async (): Promise<void> => { await sleep(SETTLE); for (let i = 0; i < 6; i++) await flush(); };
  const cases: Case[] = [];
  for (const e of ['none', ...KINDS] as const) {
    for (const j of ['none', ...KINDS] as const) {
      for (const jOk of j === 'none' ? [true] : [true, false]) {
        if (e === 'none' && j === 'none') continue;
        // A second Buy/Build change is answered from the figure plans already worked out for the first: it is never in flight.
        if (e === 'dec' && j === 'dec') continue;
        cases.push({ e, j, jOk });
      }
    }
  }
  const one1 = async (cs: Case): Promise<void> => {
    const r = rig({ profiles: [AZB, SOT] });
    try {
      await toBuild(r);
      const def = new Map(KINDS.map((k) => [k, rowKey(r, k)] as const));
      const defShown = new Map(KINDS.map((k) => [k, shown(r, k)] as const));
      if (cs.e !== 'none') {
        await act(r, cs.e, false); await settle();
        assert.notEqual(rowKey(r, cs.e), def.get(cs.e), 'the earlier change took');
      }
      // Reset's own plans here are the default plan, served from the cache, so they cannot fail: the sweep over the locked rows, whose
      // harness can clear the cache, covers a Reset whose reset of the cap is refused.
      let open!: () => void, calls = 0, held = false;
      const gate = new Promise<void>((res) => { open = res; });
      planHook.fn = async () => {
        calls++;
        if (cs.j !== 'none' && calls === 1) { held = true; await gate; if (!cs.jOk) throw new Error('engine down'); }
      };
      if (cs.j !== 'none') {
        await act(r, cs.j, cs.e === cs.j);
        for (let i = 0; i < 50 && !held; i++) await sleep(2);
        assert.ok(held, 'the change is in flight');
      }
      one(r.root, 'change-reset').fire('click', {});
      await flush();
      open();
      await settle();
      planHook.fn = null;
      // Every row is back at its default, the control shows it, and the line is at rest (the change in flight was dropped, taken or not).
      for (const k of KINDS) {
        assert.equal(rowKey(r, k), def.get(k)!, `${k}: back at its default`);
        assert.equal(shown(r, k), defShown.get(k), `${k}: the control shows the default`);
      }
      assert.doesNotMatch(text(one(r.root, 'change-line')), /Undo/, `the line is at rest: ${text(one(r.root, 'change-line'))}`);
    } finally { planHook.fn = null; r.view.dispose(); }
  };
  await withRuns(BIG, async () => {
    const failed: string[] = [];
    for (const cs of cases) {
      try { await one1(cs); } catch (err) { failed.push(`case ${JSON.stringify(cs)}: ${(err as Error).message}`); }
    }
    assert.deepEqual(failed, [], failed.join('\n'));
  });
  assert.equal(cases.length, 12, `${cases.length} cases`);
});

// Reset from a starting state off the defaults (a project opened with a custom row, a v1 project with no basis, a page
// mounted again after Review). Reset sends every row to the Settings defaults and the cap to the one before the first change: once it is
// done, the line is at rest and You pay is the total of the plan a fresh page opened at that state draws.
type Start = { basis: ReturnType<typeof newState>['basis']; settings?: Settings; more?: Parameters<typeof sideBuild>[2]; assume?: Partial<ReturnType<typeof newState>['assume']> };
const resetNow = async (root: El): Promise<void> => { await click(one(root, 'change-reset')); await sleep(100); for (let i = 0; i < 6; i++) await flush(); };
/** You pay on a fresh page opened at the state `h` holds now: the total of the plan for that state, with no change behind it. */
const freshPay = async (h: SideBuild, st: Start): Promise<string> => {
  const basis = structuredClone(h.s.basis), assume = structuredClone(h.s.assume);
  const f = await sideBuild(basis, st.settings, st.more ?? {}, assume);
  // Not f.done(): it would turn the priced type off under the page `h` still holds.
  try { return text(one(f.body, 'you-pay')); } finally { f.view.dispose?.(); f.r.view.dispose?.(); }
};
const resetCase = async (st: Start, change: (h: SideBuild) => Promise<void>, back: (h: SideBuild) => void): Promise<void> => {
  const h = await sideBuild(st.basis, st.settings, st.more ?? {}, st.assume ?? {});
  try {
    await change(h);
    assert.match(text(one(h.body, 'change-line')), /Undo/, 'the change is on the line');
    await resetNow(h.body);
    back(h);
    atRest(h);
    assert.equal(text(one(h.body, 'you-pay')), await freshPay(h, st), 'You pay is the total of the plan at the defaults');
  } finally { planHook.fn = null; h.done(); }
};
const sideBack = (h: SideBuild): void => { assert.deepEqual([h.s.basis?.side, h.s.basis?.from.side], ['sell', true], 'Prices is back at the default side'); };

test('IND-074 m1: Reset on a project with no price basis (an older project) after a switch to buy is at rest', async () => {
  await resetCase({ basis: null, settings: { defaults: {} } }, async (h) => { await click(picksOf(h)[1]!); await sleep(30); await flush(); await flush(); assert.equal(h.s.basis?.side, 'buy'); }, sideBack);
});
test('IND-074 m1: Reset on a project saved at a custom side, after a switch there and back, is at rest', async () => {
  await resetCase({ basis: SIDE_V2('buy'), settings: { defaults: {} } }, async (h) => {
    await click(picksOf(h)[0]!); await sleep(30); await flush(); await flush();
    await click(picksOf(h)[1]!); await sleep(30); await flush(); await flush();
    assert.equal(h.s.basis?.side, 'buy');
  }, sideBack);
});
test('IND-074 m1: Reset on a project saved at a custom side, after a switch to the default side, is at rest', async () => {
  await resetCase({ basis: SIDE_V2('buy'), settings: { defaults: {} } }, async (h) => { await click(picksOf(h)[0]!); await sleep(30); await flush(); await flush(); assert.equal(h.s.basis?.side, 'sell'); }, sideBack);
});
test('IND-074 m1: Reset on a project saved with custom slots, after a slot change, is at rest with the slots at the defaults', async () => {
  await withRuns(BIG, async () => {
    await resetCase({ basis: SIDE_V2('sell', { side: true, home: true, haul: true }), settings: { defaults: {} }, more: { characters: PILOTS }, assume: { slotLimits: { '90000001': { manufacturing: 2 } }, fromSlots: false } },
      async (h) => { await openDrawer(h); await setVal(byT(h.body, 'slots-set')[1]!, '3'); await sleep(30); await flush(); assert.equal(h.s.assume.slotLimits?.['90000001']?.manufacturing, 3); },
      (h) => { assert.deepEqual([h.s.assume.slotLimits, h.s.assume.fromSlots], [undefined, true], 'the slots are back at the defaults'); });
  });
});

// The same through the whole wizard: a change, Review, Back (the page is mounted again and still lists the change), another
// change, Reset. Every row goes to the defaults and the line is at rest.
test('IND-074 m1: customize, Review, Back, customize again, Reset: every row is at the defaults and the line is at rest', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [AZB, SOT], settings: D_SETTINGS(), market: D_HOME });
    try {
      await toBuild(r);
      await click(one(r.root, 'assume-open'));
      await click(byT(r.root, 'basis-pick')[0]!);
      await sleep(40); await flush();
      assert.equal(basisOf(r)?.side, 'sell', 'the side is off its default (buy)');
      await next(r.root); await flush();
      await click(one(r.root, 'back')); await flush(); await sleep(40); await flush();
      assert.match(text(one(r.root, 'change-line')), /^Price basis: .*Undo/, 'the page mounted again still lists the change');
      await click(one(r.root, 'assume-open'));
      await setVal(hauls(r)[3]!, '60');
      await sleep(40); await flush();
      assert.match(text(one(r.root, 'change-line')), /Hauling/);
      // The row the first visit left off its default: back to the default side.
      await click(byT(r.root, 'basis-pick')[1]!);
      await sleep(40); await flush();
      assert.equal(basisOf(r)?.side, 'buy');
      await resetNow(r.root);
      assert.deepEqual(last(r).input.priceBasis, D_ALL, 'every assumption is back to the defaults');
      const line = byT(r.root, 'change-line').map(text).join('');
      assert.match(line, /Change any row or group/, `the line is back at rest: ${line}`);
      assert.doesNotMatch(line, /Undo/, 'and lists no change');
      assert.equal(wasIn(r.root, 'you-pay'), '', 'You pay shows no "was"');
    } finally { planHook.fn = null; r.view.dispose(); }
  });
});

test('IND-074 m1: a Custom Longest job typed while Reset is on its way is not taken, and the control shows the cap in effect', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(SIDE_V2('sell'), undefined, { characters: PILOTS });
    try {
      await click(picksOf(h)[1]!);
      await sleep(30); await flush();
      h.s.fulls.clear();
      const hold = holdFirstPlan();
      one(h.body, 'change-reset').fire('click', {});
      await flush();
      assert.ok(hold.held(), 'Reset is planning the switch back to sell');
      byT(h.body, 'maxjob-custom')[0]!.fire('click', {});
      const v = byT(h.body, 'custom-value')[0]!;
      v.value = '2'; v.fire('input', {}); v.fire('change', {}); v.fire('keydown', { key: 'Enter' }); v.fire('blur', {});
      await flush();
      // Not taken, and not left typed in the control while Reset is on its way: the control shows the cap held.
      assert.equal(byT(h.body, 'maxjob-custom')[0]!.getAttribute('aria-pressed'), 'false', 'Custom is not pressed while Reset is on its way');
      assert.equal(byT(h.body, 'custom-value')[0]!.value, '30', 'the field shows the cap held, not the one typed');
      hold.release();
      await sleep(100); await flush(); await flush();
      assert.equal(h.s.assume.longestJobS ?? 2592000, 2592000, 'the Custom cap typed during Reset did not take');
      assert.notEqual(byT(h.body, 'maxjob-custom')[0]?.getAttribute('aria-pressed'), 'true', 'Custom is not pressed');
      assert.equal(byT(h.body, 'maxjob-pick').map((b) => b.getAttribute('aria-pressed')).join(','), 'true,false,false,false,false', 'the 30 d preset is pressed');
      atRest(h);
    } finally { planHook.fn = null; h.done(); }
  });
});

// Minor 4: the page closed while the change line's own plan is on its way. A plan the closed page asked for may still answer (or fail); the
// page asks the engine for nothing more. Both guards hold this: m1 asks a failed answer again only while the page is open, and the wizard's
// planAt answers a closed page with no engine call.
test('IND-074 m1: a figure plan that fails after the page is closed asks the engine for nothing more', async () => {
  const listeners: Array<() => void> = [];
  const cell = { x: { typeId: 34, state: 'estimate', pending: false, estimate: { unit: 150000n, asOf: '2026-12-04T11:56:00Z', hub: 'jita', book: { buy: 110000n } } } as unknown as PriceCell };
  const prices = { request: async () => undefined, cell: (t: number) => (t === 34 ? cell.x : undefined), requestMarket: async () => undefined, marketCell: () => undefined, on: (fn: () => void) => { listeners.push(fn); return () => undefined; } } as unknown as WizardDeps['prices'];
  const h = await sideBuild(SIDE_V2('sell'), undefined, { deps: { prices, repriceMs: 20 } });
  try {
    await openDrawer(h);
    await click(picksOf(h)[1]!);
    await sleep(30); await flush();
    assert.equal(h.s.basis?.side, 'buy');
    h.s.fulls.clear();
    // The re-plan at the new prices is answered; every plan after it (the line's own: the sell side at the new prices) is held, then fails.
    const fails: Array<() => void> = [];
    let n = 0;
    planHook.fn = async () => {
      n += 1;
      if (n === 1) return;
      await new Promise<void>((_, rej) => { fails.push(() => { rej(new Error('engine down')); }); });
    };
    cell.x = { typeId: 34, state: 'depth', pending: false, depth: { ladder: [{ price: 170000n, qty: 100000n }], buyLadder: [{ price: 160000n, qty: 100000n }], fetchedAt: SIDE_AT, expiresAt: SIDE_EXP, pages: 1 } } as unknown as PriceCell;
    for (const f of listeners) f();
    await sleep(100); await flush(); await flush();
    assert.ok(fails.length > 0, 'the change line asked for the plan before the change at the new prices');
    const before = n;
    h.view.dispose?.();
    for (let i = 0; i < 4; i += 1) { for (const f of fails.splice(0)) f(); await sleep(20); await flush(); }
    assert.equal(n, before, 'a closed page asks the engine for nothing more');
  } finally { planHook.fn = null; h.done(); }
});

// The page closed while Reset runs its own resets one after the other: the one in flight still lands, the ones after it are not started
// (each would plan the closed page again).
test('IND-074 m1: Reset on its way when the page is closed starts no further plan', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(SIDE_V2('sell', { side: true, home: true, haul: true }), undefined, { characters: PILOTS });
    try {
      await openDrawer(h);
      await click(picksOf(h)[1]!);
      await sleep(30); await flush();
      await setVal(byT(h.body, 'slots-set')[1]!, '1');
      await sleep(30); await flush();
      assert.equal(h.s.basis?.side, 'buy');
      assert.ok(h.s.assume.slotLimits, 'the slot limit is in effect');
      h.s.fulls.clear();
      let open!: () => void, n = 0;
      const gate = new Promise<void>((res) => { open = res; });
      planHook.fn = async () => { n += 1; if (n === 1) await gate; };
      one(h.body, 'change-reset').fire('click', {});
      await flush();
      assert.equal(n, 1, 'Reset is planning the switch back to sell');
      h.view.dispose?.();
      open();
      await sleep(150); await flush(); await flush();
      assert.equal(n, 1, 'the slots reset after it is not planned on the closed page');
    } finally { planHook.fn = null; h.done(); }
  });
});

test('IND-073 m1: a refused Longest job change keeps the note before it, also through a redraw', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(SIDE_V2('sell'), undefined, { characters: PILOTS });
    try {
      await openDrawer(h);
      await click(picksOf(h)[1]!);
      await sleep(30); await flush();
      const was = wasIn(h.body, 'you-pay');
      assert.match(was, /^was /);
      runModel.jobLimitAt = 5;
      await click(byT(h.body, 'maxjob-pick')[3]!);
      await sleep(30); await flush();
      assert.equal(h.s.assume.longestJobS ?? 2592000, 2592000, 'the engine refused the cap');
      await redrawSame(h);
      assert.match(text(one(h.body, 'change-line')), /Price basis: Jita sell → Jita buy/);
      assert.equal(wasIn(h.body, 'you-pay'), was);
    } finally { runModel.jobLimitAt = null; h.done(); }
  });
});

test('IND-073 m1: a slot change whose plan fails keeps the note before it, also through a redraw', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(SIDE_V2('sell'), undefined, { characters: PILOTS });
    try {
      await openDrawer(h);
      await click(picksOf(h)[1]!);
      await sleep(30); await flush();
      const was = wasIn(h.body, 'you-pay');
      assert.match(was, /^was /);
      planHook.fn = async () => { throw new Error('boom'); };
      await setVal(byT(h.body, 'slots-set')[1]!, '1');
      planHook.fn = null;
      assert.equal(h.s.assume.slotLimits, undefined, 'the failed change was put back');
      await redrawSame(h);
      assert.match(text(one(h.body, 'change-line')), /Price basis: Jita sell → Jita buy/);
      assert.equal(wasIn(h.body, 'you-pay'), was);
    } finally { planHook.fn = null; h.done(); }
  });
});

test('IND-073 m1: after an Undo whose plan failed, a price re-plan shows "was" as the plan before the change at the new prices', async () => {
  const listeners: Array<() => void> = [];
  const cell = { x: { typeId: 34, state: 'estimate', pending: false, estimate: { unit: 150000n, asOf: '2026-12-04T11:56:00Z', hub: 'jita', book: { buy: 110000n } } } as unknown as PriceCell };
  const prices = { request: async () => undefined, cell: (t: number) => (t === 34 ? cell.x : undefined), requestMarket: async () => undefined, marketCell: () => undefined, on: (fn: () => void) => { listeners.push(fn); return () => undefined; } } as unknown as WizardDeps['prices'];
  const h = await sideBuild(SIDE_V2('sell'), undefined, { deps: { prices, repriceMs: 20 } });
  try {
    await openDrawer(h);
    await click(picksOf(h)[1]!);
    await sleep(30); await flush();
    assert.equal(h.s.basis?.side, 'buy');
    assert.equal(wasIn(h.body, 'you-pay'), `was ${iskShortOf(150000n)}`, 'the switch to buy: 150000 -> 110000');
    h.s.fulls.clear(); // the sell plan is not served from the cache: the Undo asks the engine, which fails
    planHook.fn = async () => { throw new Error('boom'); };
    await click(one(h.body, 'change-undo'));
    await sleep(30); await flush();
    planHook.fn = null;
    assert.equal(h.s.basis?.side, 'buy', 'the failed Undo was put back');
    cell.x = { typeId: 34, state: 'depth', pending: false, depth: { ladder: [{ price: 170000n, qty: 100000n }], buyLadder: [{ price: 160000n, qty: 100000n }], fetchedAt: SIDE_AT, expiresAt: SIDE_EXP, pages: 1 } } as unknown as PriceCell;
    for (const f of listeners) f();
    await sleep(100); await flush(); await flush();
    assert.ok(text(one(h.body, 'you-pay')).includes(iskShortOf(160000n)), `re-planned at the depth bid: ${text(one(h.body, 'you-pay'))}`);
    // "was" is the plan before the changes (sell) at the new prices, 170000, no longer the old "was" moved by the buy side's move
    // (150000 + 50000): the change's own figures are worked out again at the new prices, so the two agree.
    assert.equal(wasIn(h.body, 'you-pay'), `was ${iskShortOf(170000n)}`, 'the plan for the sell side at the new prices (the depth ask)');
    assert.match(text(one(h.body, 'change-line')), /Price basis: Jita sell → Jita buy/);
  } finally { planHook.fn = null; h.done(); }
});

test('Drawer (replaces T12d): a draft with no stored basis still switches the side and keeps Home and hauling off', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(null);
    try {
      await click(picksOf(h)[1]!);
      await sleep(30); await flush();
      assert.equal(h.s.basis?.side, 'buy');
      assert.equal(h.s.basis?.home, undefined);
      assert.equal(h.s.basis?.haul, undefined);
    } finally { h.done(); }
  });
});

// ---- The drawer of a v1 draft, the Home structure field, the pilots read once ---------------------------------------
test('Drawer (IND-M1 fix): a reopened v1 draft (no stored basis) keeps hauling and Home off but edits slots and Invention skills on Build or buy', async () => {
  const h = await sideBuild(null, { defaults: {} }, { characters: PILOTS, skills: PILOT_SKILLS, selected: T2_SEL });
  try {
    await openDrawer(h);
    assert.ok(byT(h.body, 'haul-set').length === 4 && byT(h.body, 'haul-set').every((i) => i.hasAttribute('disabled')), 'hauling is off');
    assert.ok(byT(h.body, 'home-use').every((i) => i.hasAttribute('disabled')) && byT(h.body, 'home-structure').every((i) => i.hasAttribute('disabled')), 'Home is off');
    assert.ok(byT(h.body, 'slots-set').length > 0 && byT(h.body, 'slots-set').every((i) => !i.hasAttribute('disabled')), 'slots are editable');
    assert.ok(byT(h.body, 'inv-set').length === 3 && byT(h.body, 'inv-set').every((i) => !i.hasAttribute('disabled')), 'Invention skills are editable');
    await setVal(byT(h.body, 'slots-set')[1]!, '1');
    assert.equal(h.s.assume.slotLimits?.['90000001']?.manufacturing, 1, 'a slot limit applies without a basis');
  } finally { h.done(); }
});

test('Drawer (IND-M1 fix): a v1 draft on Review keeps the same split: slots editable, hauling and Home off', async () => {
  const h = await reviewOf('sell', { v1: true, characters: PILOTS, skills: PILOT_SKILLS });
  try {
    await click(one(h.body, 'assume-open'));
    assert.ok(byT(h.body, 'haul-set').every((i) => i.hasAttribute('disabled')));
    assert.ok(byT(h.body, 'slots-set').length > 0 && byT(h.body, 'slots-set').every((i) => !i.hasAttribute('disabled')));
  } finally { h.done(); }
});

test('Drawer (IND-M1 fix): text typed in the Home structure field reaches the picker as its query and stays in the field; Close resets it; an empty field drops the Home', async () => {
  const h = await sideBuild({ ...SIDE_V2('sell'), home: D_HOME }, D_SETTINGS(), { market: D_HOME });
  try {
    await openDrawer(h);
    const field = (): El => one(h.body, 'home-structure');
    field().value = '1022734985679'; field().fire('change', {});
    await sleep(30); await flush();
    assert.equal(one(h.body, 'mm-structure-id').value, '1022734985679', 'a number opens the structure ID entry with the text');
    assert.equal(field().value, '1022734985679', 'the field keeps what was typed');
    field().value = 'Perimeter'; field().fire('change', {});
    await sleep(30); await flush();
    assert.equal(one(h.body, 'mm-system').value, 'Perimeter', 'a name opens the system entry with the text');
    assert.equal(byT(h.body, 'mm-structure-id').length, 0);
    await click(one(h.body, 'drawer-close'));
    await openDrawer(h);
    assert.equal(byT(h.body, 'mm-system').length + byT(h.body, 'mm-structure-id').length, 0, 'the picker does not come back on its own');
    assert.notEqual(field().value, 'Perimeter');
    // The Assumptions button closes the drawer too, and resets the same state.
    field().value = 'Perimeter'; field().fire('change', {});
    await sleep(30); await flush();
    assert.equal(one(h.body, 'mm-system').value, 'Perimeter');
    await click(one(h.body, 'assume-open'));
    assert.equal(byT(h.body, 'assume-drawer').length, 0, 'the button closed the drawer');
    await openDrawer(h);
    assert.equal(byT(h.body, 'mm-system').length + byT(h.body, 'mm-structure-id').length, 0, 'closing by the button resets the picker as well');
    assert.notEqual(field().value, 'Perimeter');
    field().value = ''; field().fire('change', {});
    await sleep(60); await flush();
    assert.equal(h.s.basis?.home, undefined, 'an empty field drops the Home');
  } finally { h.done(); }
});

test('Build or buy (IND-M1 fix): Buying it instead shows a dash while the item\'s price is only an estimate or queued, and the figure once the order book is read', async () => {
  const loading = { ...sidePrices, cell: (t: number) => ({ ...sideCell(t), state: 'estimate' }) } as unknown as WizardDeps['prices'];
  const h = await sideBuild(SIDE_V2('sell'), undefined, { deps: { prices: loading } });
  try {
    const tile = text(one(h.body, 'buy-instead'));
    assert.match(tile, /^Buying it instead ?—/, tile);
    assert.doesNotMatch(tile, /ISK/);
  } finally { h.done(); }
  const g = await sideBuild(SIDE_V2('sell'));
  try { assert.match(text(one(g.body, 'buy-instead')), /^Buying it instead ?([\d,.]+ ?[A-Za-z]* ?ISK|Not sold)/); } finally { g.done(); }
});

test('Drawer (IND-M1 fix): on Review the Home structure field is read-only and points to Build or buy', async () => {
  const h = await reviewOf('sell', { home: D_HOME });
  try {
    await click(one(h.body, 'assume-open'));
    assert.ok(one(h.body, 'home-structure').hasAttribute('readonly'));
    assert.match(text(one(h.body, 'assume-drawer')), /Change the home structure on Build or buy/);
  } finally { h.done(); }
});

test('Pilots (IND-M1 fix): pilotsOf reads each character\'s skills and the running jobs once per live key; a changed key reads again', async () => {
  const h = haulRig(null, { characters: PILOTS, skills: PILOT_SKILLS });
  const asked: number[] = [];
  const esi = h.ctx.deps.esi!;
  (h.ctx.deps as { esi: typeof esi }).esi = { ...esi, skills: async (id: number) => { asked.push(id); return esi.skills(id); } };
  const jobsCalls = (): number => h.r.fake.calls.filter((c) => c.method === 'jobs').length;
  try {
    const [a, b] = await Promise.all([pilotsOf(h.ctx), pilotsOf(h.ctx)]);
    await pilotsOf(h.ctx);
    assert.equal(a, b, 'concurrent callers share one read');
    assert.deepEqual(asked, [90000001, 90000002], 'one skills read per character');
    assert.equal(jobsCalls(), 1, 'one jobs read');
    h.s.priceEpoch++;
    await pilotsOf(h.ctx);
    assert.equal(asked.length, 4, 'a changed key reads again');
    assert.equal(jobsCalls(), 2);
  } finally { h.r.view.dispose(); }
});

test('Pilots (IND-M1 fix): one Review round trip (mount, open the drawer, change a slot, a hauling field) reads nothing beyond the mount\'s reads', async () => {
  const h = await reviewOf('sell', { characters: PILOTS, skills: PILOT_SKILLS });
  const jobs = (): number => h.r.fake.calls.filter((c) => c.method === 'jobs').length;
  try {
    const mounted = { skills: h.r.skillReads.length, jobs: jobs() };
    await click(one(h.body, 'assume-open'));
    await setVal(byT(h.body, 'slots-set')[1]!, '1');
    await setVal(byT(h.body, 'haul-set')[0]!, '90');
    console.log(`pilots round trip: after mount skills ${mounted.skills} jobs ${mounted.jobs}; after the round trip skills ${h.r.skillReads.length} jobs ${jobs()}`);
    // The mount itself reads once per price epoch (the price arrival bumps it): 2 epochs x 2 pilots, 2 jobs reads.
    assert.deepEqual([mounted.skills, mounted.jobs], [4, 2], 'the mount read');
    assert.equal(h.r.skillReads.length, mounted.skills, 'the round trip adds no skills read');
    assert.equal(jobs(), mounted.jobs, 'the round trip adds no jobs read');
  } finally { h.done(); }
});

// A failed running-jobs read keeps the slot totals from the skills and is read again.
const sentLast = (r: ReturnType<typeof rig>): { slots?: Record<string, { reactions: number }>; busyUntil?: unknown } =>
  (planCalls(r).filter((p) => p.snapshots !== undefined).at(-1)?.snapshots ?? {}) as { slots?: Record<string, { reactions: number }>; busyUntil?: unknown };
const RX_PILOT: EsiSkills = { skills: [{ skill_id: 45746, active_skill_level: 5 }, { skill_id: 45748, active_skill_level: 4 }] };
const AB = [{ id: 90000001, name: 'Pilot A' }, { id: 90000002, name: 'Pilot B' }];
const MAKER_ONLY: EsiSkills = { skills: [{ skill_id: 3387, active_skill_level: 5 }] };

test('IND-FIX1: a failed running-jobs read plans with the slot totals from the skills, says so, and is read again on the next plan', async () => {
  const r = rig({ characters: AB, skills: { 90000001: RX_PILOT, 90000002: RX_PILOT }, assets: (a) => { a.storeOpen = false; } });
  await toWho(r);
  assert.match(text(one(r.root, 'step-body')), /Running jobs could not be read/);
  assert.match(text(one(r.root, 'step-body')), /The plan counts every slot as free\./);
  await next(r.root);
  const failed = sentLast(r);
  assert.deepEqual([failed.slots?.['90000001']?.reactions, failed.slots?.['90000002']?.reactions], [5, 5]);
  assert.equal(failed.busyUntil, undefined);
});

test('IND-FIX1: Review shows that running jobs could not be read, and a later read that works is used', async () => {
  let fake!: FakeAssets;
  const r = rig({ characters: AB, skills: { 90000001: RX_PILOT, 90000002: RX_PILOT }, assets: (a) => { fake = a; a.storeOpen = false; } });
  await toWho(r);
  fake.storeOpen = true;
  fake.jobs = [bareJob(1, { ownerKey: '90000001', startAt: NOW - 1000, endAt: NOW + 90_500 })];
  await next(r.root);
  assert.ok(sentLast(r).busyUntil !== undefined, 'the failed read was not kept');
  const b = rig({ characters: AB, skills: { 90000001: RX_PILOT, 90000002: RX_PILOT }, assets: (a) => { a.storeOpen = false; } });
  await toReview(b);
  assert.match(text(b.root), /Running jobs could not be read, so the plan counts every slot as free\./);
});

// Large plans: the skills come from ESI one read a second, so a read dropped for its jobs alone made every plan of the step read every pilot again.
test('Build (large plan): with the running jobs refused, a step reads each pilot\'s skills once, however many plans it runs; a price re-plan once more', async () => {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const r = rig({ profiles: [AZB, SOT], characters: AB, skills: { 90000001: MAKER_ONLY, 90000002: MAKER_ONLY }, assets: (a) => { a.storeOpen = false; }, extra: { prices: q.prices, repriceMs: 20 } });
  const jobs = (): number => r.fake.calls.filter((x) => x.method === 'jobs').length;
  await toWho(r);
  const at = { skills: r.skillReads.length, jobs: jobs(), plans: planCalls(r).length };
  await next(r.root); await sleep(60); await flush();
  const drawn = { skills: r.skillReads.length, jobs: jobs(), plans: planCalls(r).length };
  assert.deepEqual([drawn.skills - at.skills, drawn.jobs - at.jobs], [2, 1], 'two pilots, one read each; Assets asked once, on the way in');
  for (const t of new Set(q.asked.flat())) q.put({ ...est(t, 1700), state: 'depth', pending: false });
  await sleep(120); await flush();
  assert.ok(planCalls(r).length - drawn.plans >= 3, `the prices ran ${planCalls(r).length - drawn.plans} plans: the plan again and the finish dates`);
  assert.deepEqual([r.skillReads.length - drawn.skills, jobs() - drawn.jobs], [2, 1], 'one re-plan, one more read of each pilot');
});

// ---- prices that land one by one (the large-plan stall) --------------------------------------------------------------------------------------
// The times are scaled: repriceMs 25 stands for the 3 s after the last price, 5 x 25 = 125 ms for the 15 s between re-plans while prices still land,
// 10 x 25 = 250 ms for the 30 s after which a group stops waiting for a row that has no price at all.
// One re-plan reads the skills of the two pilots once, so the reads count the re-plans. More plans than re-plans: finish dates.
const landing = async (repriceMs = 25, o: RigOpts = {}) => {
  const q = quickPrices([pend(est(CARBIDE, 1300))]);
  const r = rig({ profiles: [AZB, SOT], characters: AB, skills: { 90000001: MAKER_ONLY, 90000002: MAKER_ONLY }, ...o, extra: { prices: q.prices, repriceMs, ...o.extra } });
  await toWho(r);
  await next(r.root); await sleep(10); await flush();
  const from = { reads: r.skillReads.length };
  const types = [...new Set(q.asked.flat())];
  return {
    q, r, types,
    land: (t: number): void => q.put({ ...est(t, 1700), state: 'depth', pending: false }),
    replans: (): number => (r.skillReads.length - from.reads) / 2,
    fins: (): string[] => byT(r.root, 'finish-effect').map(text),
  };
};
const DATED = /^Finish [+\u2212]|^Same finish/;

test('Build (large plan): prices that land one by one make at most one re-plan per wait and one after the last', async () => {
  const x = await landing();
  // Slower than the 25 ms wait, as 1 price per 4 s is slower than 3 s: each landing had its own re-plan.
  const t0 = performance.now();
  for (const [i, t] of x.types.entries()) {
    x.land(t);
    if (i === x.types.length - 1) break;
    await sleep(40); await flush();
  }
  const took = performance.now() - t0;
  await sleep(300); await flush();
  // At least 125 ms apart while they land, and one after the last.
  const max = Math.floor(took / 125) + 1;
  assert.ok(max < x.types.length - 1, `the test can tell: ${x.types.length} landings, at most ${max}`);
  assert.ok(x.replans() >= 1 && x.replans() <= max, `${x.replans()} re-plans for ${x.types.length} landings in ${Math.round(took)} ms, at most ${max}`);
  assert.ok(x.fins().some((f) => DATED.test(f)), `the dates are in: ${x.fins().join(' / ')}`);
  assert.equal(x.fins().filter((f) => f === 'Finish: working…').length, 0, 'none is still waiting');
});

test('Build (large plan): a price that never lands stops neither the re-plan nor the finish dates', async () => {
  const x = await landing();
  for (const t of x.types.slice(1)) x.land(t);
  await sleep(500); await flush();
  assert.equal(x.replans(), 1, 'the prices that did land are in the plan');
  assert.ok(x.fins().some((f) => DATED.test(f)), `the dates are in: ${x.fins().join(' / ')}`);
  const y = await landing();
  await sleep(400); await flush();
  assert.equal(y.replans(), 0);
  assert.ok(y.fins().some((f) => DATED.test(f)), 'nor when no price lands at all');
});

test('Build (large plan): a price re-plan keeps the finish dates of a plan that did not change', async () => {
  const x = await landing();
  for (const t of x.types.slice(1)) x.land(t);
  await sleep(500); await flush();
  const had = x.fins(), plans = planCalls(x.r).length;
  assert.ok(had.some((f) => DATED.test(f)));
  x.land(x.types[0]!);
  for (let i = 0; i < 30; i++) { await sleep(10); await flush(); assert.deepEqual(x.fins(), had, 'on screen all the while'); }
  assert.equal(x.replans(), 2, 'the last price ran the plan again');
  assert.deepEqual(planCalls(x.r).slice(plans).map((p) => Object.keys((p.decisions ?? {}) as object).join()), ['', 'c', 'b'], 'the plan itself, and what Buy costs at the new price once per group');
});

const hintsOf = (r: ReturnType<typeof rig>): string[] => byT(r.root, 'build-hint').map((h) => text(h).replace(/Finish.*$|Same finish.*$/, ''));
const SAVED = /saves|Same cost/;

test('Build (large plan): the savings stand soon after the first drawing, stay while order books land one a second, and are those of the last prices at rest', async () => {
  zeroMany.n = 60; extraComp.on = true;
  try {
    // 13 ms stand for a second: the re-plans come every 200 ms (15 s).
    const x = await landing(40, { assets: (a) => { a.storeOpen = false; a.blueprints = [blueprintRow(CARBIDE_FORMULA, JITA, { me: 10, te: 20 })]; } });
    for (const id of ['g0', 'g1']) await click(byT(x.r.root, 'group-expand').find((g) => g.getAttribute('data-id') === id)!);
    const shown = (): string[] => hintsOf(x.r).filter((_, i) => i < 5);
    const t0 = performance.now();
    // The price that moves the savings lands first, so that every later re-plan holds it.
    landNow(x, CARBIDE);
    assert.ok(await landUntil(x, 13, () => shown().every((h) => SAVED.test(h))), `every row has its saving while prices land: ${shown().join(' / ')}`);
    assert.ok(performance.now() - t0 < 200, `within the first seconds, not after ${Math.round(performance.now() - t0)} ms`);
    const first = shown(), asked = datePlans(x.r).length, blank: string[] = [];
    const look = (): void => { if (!shown().every((h) => SAVED.test(h))) blank.push(shown().join(' / ')); };
    const n = x.replans();
    await landUntil(x, 13, () => { look(); return false; });
    assert.ok(x.replans() >= n + 2, `${x.replans() - n} re-plans while they land`);
    assert.equal(datePlans(x.r).length, asked, 'no saving is worked out again while prices land');
    x.land(x.types.pop()!);
    for (let i = 0; i < 60; i++) { await sleep(10); await flush(); look(); }
    assert.deepEqual(blank, [], 'never blank without a click');
    assert.ok(datePlans(x.r).length > asked, 'at rest they are worked out once more');
    // The project pays 17 000 for the Carbide in place of 13 000, and 10 000 to build it (hundredths).
    assert.deepEqual([first.slice(0, 2), shown().slice(0, 2)], [['Build saves 30 ISK', 'Build saves 30 ISK'], ['Build saves 70 ISK', 'Build saves 70 ISK']]);
    assert.deepEqual(shown().slice(2), first.slice(2), 'the other rows cost what they did');
    x.r.view.dispose();
  } finally { zeroMany.n = 0; extraComp.on = false; }
});

test('Build (large plan): a click while prices land takes the savings of the other plan away at once, also those of open items', async () => {
  zeroMany.n = 60; extraComp.on = true;
  let slow = 0;
  planHook.fn = async () => { if (slow > 0) await sleep(slow); };
  try {
    const x = await landing(40);
    for (const id of ['g0', 'g1']) await click(byT(x.r.root, 'group-expand').find((g) => g.getAttribute('data-id') === id)!);
    landNow(x, CARBIDE);
    const other = (): string[] => hintsOf(x.r).slice(2, 5);
    assert.ok(await landUntil(x, 13, () => other().every((h) => SAVED.test(h))));
    const clicks: Array<[string, () => El]> = [
      ['a switch', () => tags(byT(byT(x.r.root, 'decision-row')[0]!, 'decision-toggle')[0]!, 'button')[1]!],
      ['the side', () => byT(x.r.root, 'basis-pick')[1]!],
    ];
    for (const [what, at] of clicks) {
      slow = 15;
      await click(at());
      // Each plan takes 15 ms: the plan of the click is on screen before its savings are.
      assert.ok(await landUntil(x, 5, () => other().every((h) => !SAVED.test(h))), `${what}: ${other().join(' / ')}`);
      slow = 0;
      assert.ok(await landUntil(x, 13, () => other().every((h) => SAVED.test(h))), `${what}: they come back while prices land`);
    }
    x.r.view.dispose();
  } finally { planHook.fn = null; zeroMany.n = 0; extraComp.on = false; }
});

/** Lands a price every `gap` ms until `until` says stop (true) or only one price is left (false). */
const landUntil = async (x: Awaited<ReturnType<typeof landing>>, gap: number, until: () => boolean): Promise<boolean> => {
  while (!until()) {
    if (x.types.length < 2) return false;
    x.land(x.types.pop()!);
    await sleep(gap); await flush();
  }
  return true;
};
const allDated = (x: Awaited<ReturnType<typeof landing>>): boolean => { const f = x.fins(); return f.some((t) => DATED.test(t)) && !f.includes('Finish: working…'); };
/** The plans the finish dates asked for: those with a Buy, by the Buys. The plan on screen has none. */
const datePlans = (r: ReturnType<typeof rig>): string[] => planCalls(r).map((p) => Object.keys((p.decisions ?? {}) as object).sort().join()).filter((k) => k !== '');

test('Build (large plan): the finish dates start with the first drawn plan while prices still land, and a re-plan with the same jobs asks for none again', async () => {
  zeroMany.n = 60;
  try {
    const x = await landing(40);
    landNow(x, ...OWN);
    const t0 = performance.now();
    // One price per 80 ms: never the 200 ms without one that ends the wait for the later prices, and one is left at the end.
    assert.ok(await landUntil(x, 80, () => allDated(x)), 'the dates are in while prices still land');
    const took = performance.now() - t0;
    assert.ok(took < 330, `they do not wait for the prices (${Math.round(took)} ms)`);
    const had = x.fins(), n = x.replans(), asked = datePlans(x.r);
    assert.equal(asked.length, new Set(asked).size, `each plan of a date was asked for once: ${asked.join(' / ')}`);
    const plans = planCalls(x.r).length;
    let blank = 0;
    assert.ok(await landUntil(x, 80, () => { if (x.fins().join() !== had.join()) blank++; return x.replans() >= n + 2; }), 'two more re-plans while prices land');
    await sleep(100); await flush();
    assert.equal(blank, 0, 'the dates stay on screen through the re-plans');
    assert.deepEqual(datePlans(x.r), asked, 'no finish date is worked out again');
    assert.equal(planCalls(x.r).length - plans, x.replans() - n, 'a re-plan is one plan');
    x.r.view.dispose();
  } finally { zeroMany.n = 0; }
});

test('Build (large plan): a re-plan with the same jobs keeps the date at work, its plans and the dates behind it', async () => {
  zeroMany.n = 60;
  let release: () => void = () => undefined, held = '';
  // The second plan of the first date stays out over a re-plan.
  planHook.fn = async (p) => {
    const k = Object.keys((p.decisions ?? {}) as object).sort().join();
    if (held === '' && k !== '') { held = k; await new Promise<void>((res) => { release = res; }); }
  };
  try {
    const x = await landing(40);
    landNow(x, ...OWN);
    assert.ok(await landUntil(x, 80, () => held !== ''), 'a date is at work while prices land');
    const n = x.replans();
    assert.ok(await landUntil(x, 80, () => x.replans() >= n + 1), 'a re-plan runs');
    release();
    assert.ok(await landUntil(x, 80, () => allDated(x)));
    const asked = datePlans(x.r);
    assert.equal(asked.length, 2, `two groups, one Buy plan each: ${asked.join(' / ')}`);
    assert.equal(new Set(asked).size, 2, 'the plan that was out counted');
    x.r.view.dispose();
  } finally { release(); planHook.fn = null; zeroMany.n = 0; }
});

test('Build (large plan): a date whose plan answers during a re-plan waits for it, and is dropped when the jobs changed', async () => {
  for (const changed of [false, true]) {
    dayBias.on = changed;
    let freeDate: () => void = () => undefined, freeBase: () => void = () => undefined, date = '', base = false, armed = false;
    planHook.fn = async (p) => {
      const k = Object.keys((p.decisions ?? {}) as object).sort().join();
      if (date === '' && k === 'b') { date = k; await new Promise<void>((res) => { freeDate = res; }); } else if (armed && !base && k === '') { base = true; await new Promise<void>((res) => { freeBase = res; }); }
    };
    try {
      const x = await landing(25);
      const cell = (): string => text(one(byT(x.r.root, 'decision-row')[1]!, 'finish-effect'));
      await sleep(400); await flush();
      assert.equal(date, 'b', 'the date of the capital group is at work');
      armed = true;
      x.land(CARBIDE);
      await sleep(150); await flush();
      assert.equal(base, true, 'the re-plan is out');
      freeDate();
      await sleep(30); await flush();
      assert.equal(cell(), 'Finish: working…', 'no date before the jobs of the new prices are known');
      freeBase();
      await sleep(400); await flush();
      assert.equal(datePlans(x.r).filter((k) => k === 'b').length, 2, 'asked again: other jobs, or the same jobs at another price');
      // b is 2 days, and with the bias 1300 % 7 = 5 or 1700 % 7 = 6 more; bought, c below it (1 day) goes too.
      assert.equal(cell(), changed ? 'Finish +9 d if built' : 'Finish +3 d if built');
      x.r.view.dispose();
    } finally { freeDate(); freeBase(); planHook.fn = null; dayBias.on = false; }
  }
});

test('Build (large plan): a re-plan that changes the jobs drops the dates on screen and works them out again', async () => {
  dayBias.on = true;
  let hold: Promise<void> | null = null, release: () => void = () => undefined;
  planHook.fn = async (p) => { if (hold !== null && Object.keys((p.decisions ?? {}) as object).length > 0) await hold; };
  try {
    const x = await landing(25);
    const cell = (): string => text(one(byT(x.r.root, 'decision-row')[1]!, 'finish-effect'));
    await sleep(500); await flush();
    assert.equal(cell(), 'Finish +8 d if built');
    hold = new Promise<void>((res) => { release = res; });
    x.land(CARBIDE);
    await sleep(400); await flush();
    assert.equal(x.replans(), 1);
    assert.equal(cell(), 'Finish: working…', 'the date of the old jobs is not shown for the new ones');
    release();
    await sleep(300); await flush();
    assert.equal(cell(), 'Finish +9 d if built');
    x.r.view.dispose();
  } finally { release(); planHook.fn = null; dayBias.on = false; }
});

test('Build (large plan): an item that gets its first price joins the Buy of its group: that date is worked out again, the others stay', async () => {
  extraComp.on = true; nodeCover.b = { demand: 100, stock: 0, buyCost: null };
  try {
    // The idle time of the app, 200 ms before a date starts: one that is asked for again shows.
    const x = await landing(25, { extra: { debounceMs: 200 } });
    await sleep(1200); await flush();
    // Buy takes the second component only, and no job goes with it.
    assert.deepEqual(datePlans(x.r).filter((k) => k !== 'c'), ['b2']);
    const cell = (): string => text(one(byT(x.r.root, 'decision-row')[1]!, 'finish-effect'));
    assert.equal(cell(), '', 'it changes no finish');
    const n = datePlans(x.r).length;
    const other = (): string => text(one(byT(x.r.root, 'decision-row')[0]!, 'finish-effect')), had = other();
    assert.match(had, DATED);
    delete nodeCover.b;
    x.land(CARBIDE);
    for (let i = 0; i < 80; i++) { await sleep(10); await flush(); assert.equal(other(), had, 'on screen all the while'); }
    assert.equal(x.replans(), 1);
    assert.equal(cell(), 'Finish +3 d if built');
    assert.deepEqual(datePlans(x.r).slice(n), ['b,b2', 'c'], 'the new Buy at once; the reactions are asked for their saving at the new price only: their date stays');
    x.r.view.dispose();
  } finally { extraComp.on = false; delete nodeCover.b; }
});

test('Build (large plan): a re-plan that needs another amount of an item, with the jobs as long as before, works the dates out again', async () => {
  extraComp.on = true; nodeCover.b = { demand: 100, stock: 0 };
  try {
    const x = await landing();
    await sleep(500); await flush();
    const asked = datePlans(x.r);
    assert.ok(asked.includes('c') && asked.includes('b,b2'), asked.join(' / '));
    nodeCover.b = { demand: 100, stock: 40 };
    x.land(CARBIDE);
    await sleep(500); await flush();
    assert.equal(x.replans(), 1);
    assert.deepEqual(datePlans(x.r).slice(asked.length).sort(), [...asked].sort());
    x.r.view.dispose();
  } finally { extraComp.on = false; delete nodeCover.b; }
});

test('Build (large plan): a bought item below a bought one that loses its price works the dates out again, though the plan on screen has the same jobs', async () => {
  extraComp.on = true; dropUnder.on = true; cBias.on = true; nodeCover.c = { demand: 100, stock: 0 };
  try {
    const x = await landing();
    const buy = async (i: number): Promise<void> => { await click(tags(byT(byT(x.r.root, 'decision-row')[i]!, 'decision-toggle')[0]!, 'button')[1]!); await sleep(30); await flush(); };
    await buy(0); await buy(1);
    await sleep(500); await flush();
    const n = x.replans(), cell = (): string => text(one(byT(x.r.root, 'decision-row')[1]!, 'finish-effect'));
    // The Build side of this date leaves the Buy of c, which makes b 4 days longer; without a price for c the engine leaves that Buy out.
    assert.equal(cell(), 'Finish +6 d if built');
    nodeCover.c = { demand: 100, stock: 0, buyCost: null }; cBias.on = false;
    x.land(CARBIDE);
    await sleep(500); await flush();
    assert.equal(x.replans(), n + 1);
    assert.match(cell(), /^Finish \+[23] d if built$/);
    x.r.view.dispose();
  } finally { extraComp.on = false; dropUnder.on = false; cBias.on = false; delete nodeCover.c; }
});

test('Build (large plan): a date whose group gets a first price while its plan is out is worked out for the new Buy', async () => {
  extraComp.on = true; nodeCover.b = { demand: 100, stock: 0, buyCost: null };
  let release: () => void = () => undefined, held = false;
  planHook.fn = async (p) => { if (!held && Object.keys((p.decisions ?? {}) as object).join() === 'b2') { held = true; await new Promise<void>((res) => { release = res; }); } };
  try {
    const x = await landing();
    await sleep(500); await flush();
    assert.ok(held);
    delete nodeCover.b;
    x.land(CARBIDE);
    // The re-plan comes and goes while the plan of the old Buy is out.
    await sleep(400); await flush();
    assert.equal(x.replans(), 1);
    release();
    await sleep(500); await flush();
    assert.equal(text(one(byT(x.r.root, 'decision-row')[1]!, 'finish-effect')), 'Finish +3 d if built');
    x.r.view.dispose();
  } finally { release(); planHook.fn = null; extraComp.on = false; delete nodeCover.b; }
});

test('Build (large plan): a re-plan with the same jobs keeps the finish dates of the items of an open group too', async () => {
  extraComp.on = true;
  try {
    const x = await landing(25, { extra: { debounceMs: 200 } });
    await click(byT(x.r.root, 'group-expand').find((g) => g.getAttribute('data-id') === 'g1')!);
    await sleep(1800); await flush();
    const n = datePlans(x.r).length, items = (): string[] => itemsOf(x.r).map((i) => byT(i, 'finish-effect').map(text).join());
    const had = items();
    assert.ok(had.includes('Finish +3 d if built'), had.join(' / '));
    x.land(CARBIDE);
    for (let i = 0; i < 50; i++) { await sleep(10); await flush(); assert.deepEqual(items(), had, 'on screen all the while'); }
    assert.equal(x.replans(), 1);
    assert.deepEqual(datePlans(x.r).slice(n).sort(), ['b', 'b,b2', 'b2', 'c'], 'what each Buy costs at the new price, once');
    x.r.view.dispose();
  } finally { extraComp.on = false; }
});

test('Build (large plan): a decision while prices land drops the date at work and the ones on screen', async () => {
  cBias.on = true; zeroMany.n = 60;
  let release: () => void = () => undefined, held = false;
  planHook.fn = async (p) => { if (!held && Object.keys((p.decisions ?? {}) as object).join() === 'b') { held = true; await new Promise<void>((res) => { release = res; }); } };
  try {
    const x = await landing(40);
    landNow(x, ...OWN);
    const cell = (): string => text(one(byT(x.r.root, 'decision-row')[1]!, 'finish-effect'));
    assert.ok(await landUntil(x, 80, () => held), 'the date of the capital group is at work');
    // Reactions to Buy: b then takes 4 days longer, so its date is +6 d.
    await click(tags(byT(x.r.root, 'decision-toggle')[1]!, 'button')[1]!);
    release();
    await sleep(20); await flush();
    assert.notEqual(cell(), 'Finish +3 d if built', 'the answer of the earlier decisions is not shown');
    assert.ok(await landUntil(x, 80, () => allDated(x)));
    assert.equal(cell(), 'Finish +6 d if built');
    x.r.view.dispose();
  } finally { release(); planHook.fn = null; cBias.on = false; zeroMany.n = 0; }
});

test('Build (large plan): running jobs that are nearer their end by the time that passed keep the dates; one that ends sooner than that does not', async () => {
  let slow = false;
  planHook.fn = async (p) => { if (slow && buysOf(p) !== '') await sleep(40); };
  for (const sooner of [0, 3600]) {
    busyStart.on = true; slow = false;
    const clock = { t: NOW };
    let fake!: FakeAssets;
    try {
      const x = await landing(25, { clock, assets: (a) => { fake = a; a.jobs = [bareJob(1, { ownerKey: '90000001', startAt: NOW - 1000, endAt: NOW + 7_200_000 })]; } });
      await sleep(500); await flush();
      assert.ok(allDated(x));
      const n = datePlans(x.r).length;
      clock.t += 16_000;
      fake.jobs = [bareJob(1, { ownerKey: '90000001', startAt: NOW - 1000, endAt: NOW + 7_200_000 - sooner * 1000 })];
      slow = true;
      x.land(CARBIDE);
      let blank = false;
      for (let i = 0; i < 40; i++) { await sleep(10); await flush(); blank ||= !x.fins().slice(0, 2).every((f) => DATED.test(f)); }
      assert.equal(x.replans(), 1);
      assert.equal(blank, sooner !== 0, 'the dates leave the screen only when the jobs changed');
      assert.deepEqual((sentLast(x.r).busyUntil as Record<number, { manufacturing: number[] }>)[90000001]!.manufacturing, [7184 - sooner]);
      assert.equal(datePlans(x.r).length - n, n, 'each Buy is asked for once more');
      x.r.view.dispose();
    } finally { busyStart.on = false; planHook.fn = sooner === 0 ? planHook.fn : null; }
  }
});

// A group's date takes its rows' prices: the Buy of an unpriced row is not in it, so it waits for them. ENGINE prices the capital components, CARBIDE the reactions.
const finOf = (x: Awaited<ReturnType<typeof landing>>, i: number): string => text(one(byT(x.r.root, 'decision-row')[i]!, 'finish-effect'));
/** Takes these types off the list and lands them now. */
const landNow = (x: Awaited<ReturnType<typeof landing>>, ...ts: number[]): void => { for (const t of ts) { x.types.splice(x.types.indexOf(t), 1); x.land(t); } };
/** The types of the rows on screen: with them landed, no group waits for a price of its own. */
const OWN = [CARBIDE, ENGINE, AVATAR];
/** Keeps these types off the list, so that `landUntil` does not land them. */
const keepOut = (x: Awaited<ReturnType<typeof landing>>, ...ts: number[]): void => { for (const t of ts) x.types.splice(x.types.indexOf(t), 1); };

/** Opens and closes the group of c: the rows are drawn again. At most the date of c itself is asked for, a plan with c alone on Buy. */
const redraw = async (x: Awaited<ReturnType<typeof landing>>): Promise<void> => {
  for (let i = 0; i < 2; i++) await click(byT(x.r.root, 'group-expand').find((g) => g.getAttribute('data-id') === 'g0')!);
};

test('Build (large plan): a group with an unpriced row says its date is on the way while a priced group shows its own; its date comes with its prices and stays', async () => {
  zeroMany.n = 60; nodeCover.b = { demand: 100, stock: 0, buyCost: null };
  try {
    const x = await landing(40);
    landNow(x, CARBIDE); keepOut(x, ENGINE);
    const seen = new Set<string>();
    assert.ok(await landUntil(x, 80, () => { seen.add(finOf(x, 1)); return DATED.test(finOf(x, 0)); }), 'the priced group has its date while prices still land');
    const other = finOf(x, 0), n = x.replans();
    assert.ok(await landUntil(x, 80, () => { seen.add(finOf(x, 1)); assert.equal(finOf(x, 0), other); return x.replans() >= n + 2; }));
    assert.deepEqual([...seen], ['Finish: working…'], 'the unpriced group: no date, and not blank');
    assert.ok(!datePlans(x.r).some((k) => k.split(',').includes('b')), 'nor a plan for it');
    delete nodeCover.b;
    x.land(ENGINE);
    assert.ok(await landUntil(x, 80, () => DATED.test(finOf(x, 1))), 'its date is in while other prices still land');
    assert.equal(finOf(x, 1), 'Finish +3 d if built');
    const asked = datePlans(x.r), m = x.replans();
    assert.ok(await landUntil(x, 80, () => { assert.deepEqual([finOf(x, 0), finOf(x, 1)], [other, 'Finish +3 d if built']); return x.replans() >= m + 2; }), 'two more re-plans');
    assert.deepEqual(datePlans(x.r), asked, 'no date is worked out again');
    x.r.view.dispose();
  } finally { zeroMany.n = 0; delete nodeCover.b; }
});

test('Build (large plan): a group with one row priced and one not shows no date for the priced row alone', async () => {
  // b has an estimate from the start, b2 beside it no price until ENGINE lands.
  zeroMany.n = 60; extraComp.on = true; nodeCover.b2 = { demand: 100, stock: 0, buyCost: null };
  try {
    const x = await landing(40);
    landNow(x, CARBIDE); keepOut(x, ENGINE);
    const seen = new Set<string>();
    assert.ok(await landUntil(x, 80, () => { seen.add(finOf(x, 1)); return DATED.test(finOf(x, 0)); }));
    assert.deepEqual([...seen], ['Finish: working…']);
    assert.ok(!datePlans(x.r).includes('b'), `no plan with the priced row alone: ${datePlans(x.r).join(' / ')}`);
    delete nodeCover.b2;
    x.land(ENGINE);
    assert.ok(await landUntil(x, 80, () => DATED.test(finOf(x, 1))));
    assert.deepEqual(datePlans(x.r).filter((k) => k !== 'c'), ['b,b2'], 'the whole Buy, once');
    x.r.view.dispose();
  } finally { zeroMany.n = 0; extraComp.on = false; delete nodeCover.b2; }
});

test('Build (large plan): the last price to land keeps its group waiting until the re-plan that reads it is in', async () => {
  zeroMany.n = 60; extraComp.on = true; nodeCover.b2 = { demand: 100, stock: 0, buyCost: null };
  let slow = false;
  planHook.fn = async (p) => { if (slow && buysOf(p) === '') await sleep(200); };
  try {
    const x = await landing(40);
    landNow(x, CARBIDE); keepOut(x, ENGINE);
    // Past the limit of 10 waits, so that only the prices of its own rows hold the other group.
    assert.ok(await landUntil(x, 80, () => DATED.test(finOf(x, 0))));
    assert.equal(finOf(x, 1), 'Finish: working…');
    landNow(x, ...x.types);
    delete nodeCover.b2;
    slow = true;
    x.land(ENGINE);
    // A redraw while the re-plan is due, and one while it runs.
    await redraw(x); await sleep(250); await flush(); await redraw(x);
    assert.ok(await until(() => DATED.test(finOf(x, 1))));
    assert.deepEqual(datePlans(x.r).filter((k) => k !== 'c' && k !== 'b2'), ['b,b2'], 'no plan with the priced row alone');
    x.r.view.dispose();
  } finally { planHook.fn = null; zeroMany.n = 0; extraComp.on = false; delete nodeCover.b2; }
});

test('Build (large plan): a date in line behind another waits again when a re-plan leaves a row of its group without a price', async () => {
  zeroMany.n = 60; extraComp.on = true;
  let release: () => void = () => undefined, held = false;
  planHook.fn = async (p) => { if (!held && buysOf(p) === 'c') { held = true; await new Promise<void>((res) => { release = res; }); } };
  try {
    const x = await landing(40);
    landNow(x, CARBIDE); keepOut(x, ENGINE);
    assert.ok(await landUntil(x, 80, () => held), 'the date of the reactions is at work');
    nodeCover.b2 = { demand: 100, stock: 0, buyCost: null };
    const n = x.replans();
    assert.ok(await landUntil(x, 80, () => x.replans() >= n + 2));
    release();
    assert.ok(await landUntil(x, 80, () => DATED.test(finOf(x, 0))));
    const m = x.replans();
    assert.ok(await landUntil(x, 80, () => x.replans() >= m + 2));
    assert.equal(finOf(x, 1), 'Finish: working…');
    assert.ok(!datePlans(x.r).includes('b'), `no plan with the priced row alone: ${datePlans(x.r).join(' / ')}`);
    x.r.view.dispose();
  } finally { release(); planHook.fn = null; zeroMany.n = 0; extraComp.on = false; delete nodeCover.b2; }
});

test('Build (large plan): a price that failed releases its group, with the rows that have one', async () => {
  zeroMany.n = 60; extraComp.on = true; nodeCover.b2 = { demand: 100, stock: 0, buyCost: null };
  try {
    const x = await landing(40);
    landNow(x, CARBIDE); keepOut(x, ENGINE);
    assert.ok(await landUntil(x, 80, () => DATED.test(finOf(x, 0))));
    assert.equal(finOf(x, 1), 'Finish: working…');
    x.q.put({ ...est(ENGINE, 1700), state: 'failed', pending: false, error: { code: 'esi_502', at: '2026-12-04T12:00:00Z' } });
    assert.ok(await landUntil(x, 80, () => finOf(x, 1) !== 'Finish: working…'), 'released while other prices still land');
    assert.ok(datePlans(x.r).includes('b'), 'the row with a price is what Buy takes');
    x.r.view.dispose();
  } finally { zeroMany.n = 0; extraComp.on = false; delete nodeCover.b2; }
});

test('Build (large plan): a group whose rows all failed to get a price stops waiting and shows nothing', async () => {
  zeroMany.n = 60; nodeCover.b = { demand: 100, stock: 0, buyCost: null };
  try {
    const x = await landing(40);
    keepOut(x, ENGINE);
    assert.equal(finOf(x, 1), 'Finish: working…', 'from the first draw');
    x.q.put({ typeId: ENGINE, state: 'failed', pending: false, error: { code: 'esi_502', at: '2026-12-04T12:00:00Z' } });
    assert.ok(await landUntil(x, 80, () => finOf(x, 1) === ''), 'released while other prices still land');
    x.r.view.dispose();
  } finally { zeroMany.n = 0; delete nodeCover.b; }
});

test('Build (large plan): a price that never lands holds its group until none has landed for 10 waits, not for good', async () => {
  // b2 has no price at all, b beside it an estimate.
  extraComp.on = true; nodeCover.b2 = { demand: 100, stock: 0, buyCost: null };
  try {
    const x = await landing(100);
    landNow(x, CARBIDE);
    // The group of the missing price still waits, as its call may only fail after 20 s (7 waits).
    await sleep(750); await flush();
    assert.match(finOf(x, 0), DATED);
    assert.equal(finOf(x, 1), 'Finish: working…');
    await sleep(700); await flush();
    assert.equal(finOf(x, 1), 'Finish +3 d if built');
    x.r.view.dispose();
  } finally { extraComp.on = false; delete nodeCover.b2; }
});

const buysOf = (p: Record<string, unknown>): string => Object.keys((p.decisions ?? {}) as object).sort().join();
/** Waits (at most `ms`) until `ok`. */
const until = async (ok: () => boolean, ms = 3000): Promise<boolean> => { for (const t0 = performance.now(); performance.now() - t0 < ms;) { if (ok()) return true; await sleep(5); await flush(); } return ok(); };

test('Build (large plan): a re-plan slower than the wait between two of them is run to its end and drawn; one more follows, never two at once', async () => {
  zeroMany.n = 60;
  let slow = false, out = 0, most = 0, started = 0, ended = 0;
  // The plan of 12 pilots: 200 ms, where a re-plan is due every 125 ms while prices land. The finish dates carry a Buy.
  planHook.fn = async (p) => {
    if (!slow || buysOf(p) !== '') return;
    started++; most = Math.max(most, ++out);
    await sleep(200);
    out--; ended++;
  };
  try {
    const x = await landing(25);
    slow = true;
    landNow(x, ...OWN);
    assert.ok(await landUntil(x, 40, () => ended >= 1 && allDated(x)), `the dates are in while prices still land: ${x.fins().join(' / ')} after ${ended} of ${started} re-plans`);
    const n = ended;
    assert.ok(await landUntil(x, 40, () => ended >= n + 2), 'and the re-plans go on');
    assert.equal(most, 1, `${started} re-plans, at most one at a time`);
    // The prices that landed during the last one are in the one after it, and then it is over.
    while (x.types.length > 0) landNow(x, x.types[0]!);
    await sleep(900); await flush();
    const all = started;
    await sleep(400); await flush();
    assert.deepEqual([out, started], [0, all], 'none is left over');
    assert.equal(byT(x.r.root, 'busy-text').map(text).join(), '');
    x.r.view.dispose();
  } finally { planHook.fn = null; zeroMany.n = 0; }
});

test('Build (large plan): prices that land during a re-plan are in one more re-plan, and only one', async () => {
  let hold = false, release: () => void = () => undefined, started = 0;
  planHook.fn = async (p) => { if (hold && buysOf(p) === '') { started++; if (started === 1) await new Promise<void>((res) => { release = res; }); } };
  try {
    const x = await landing(25);
    hold = true;
    landNow(x, x.types[0]!);
    assert.ok(await until(() => started === 1), 'the re-plan is out');
    await sleep(20); await flush();
    const asked = datePlans(x.r).length;
    // Each of them is due before the next one lands.
    while (x.types.length > 0) { landNow(x, x.types[0]!); await sleep(140); await flush(); }
    assert.equal(started, 1, 'it is left to end');
    await redraw(x); await sleep(20); await flush();
    assert.equal(datePlans(x.r).length, asked, 'and no finish date starts before it did, also after a redraw');
    release();
    await sleep(400); await flush();
    assert.equal(started, 2);
    x.r.view.dispose();
  } finally { release(); planHook.fn = null; }
});

test('Build (large plan): after a price re-plan that failed, the finish dates are those of the plan on screen, not of the new prices', async () => {
  dayBias.on = true;
  let fail = false, failed = 0;
  // The first date fails, so that none is in before the re-plan does.
  planHook.fn = async (p) => { if (failed === 0 && (fail || buysOf(p) !== '')) { if (buysOf(p) === '') failed++; throw new Error('boom'); } };
  try {
    const x = await landing(25);
    assert.ok(!x.fins().some((f) => DATED.test(f)), 'no date is in before it');
    fail = true;
    // One price stays out: they still land.
    keepOut(x, x.types.find((t) => !OWN.includes(t))!);
    landNow(x, ...x.types);
    assert.ok(await until(() => failed === 1), 'the re-plan failed');
    assert.ok(await until(() => DATED.test(finOf(x, 1))), x.fins().join(' / '));
    // b takes 2 days and 1300 % 7 = 5 more, c below it 1: at the new price 1700 it is 9.
    assert.equal(finOf(x, 1), 'Finish +8 d if built');
    x.r.view.dispose();
  } finally { planHook.fn = null; dayBias.on = false; }
});

test('Build (large plan): a finish date and a price re-plan that fail at the same moment leave no date waiting for ever', async () => {
  // The failed re-plan asks again for a date without an answer. It must get one also when the date's job has stored "no answer" and not ended yet,
  // a gap of a few microtasks: the offsets go from the re-plan failing first (k < 0) to the date failing first.
  for (let k = -3; k <= 6; k++) {
    let armed = false, date: (() => void) | null = null, base: (() => void) | null = null;
    planHook.fn = async (p) => {
      const buys = buysOf(p);
      if (buys === 'b' && date === null) await new Promise<void>((_, rej) => { date = () => rej(new Error('boom')); });
      else if (armed && buys === '' && base === null) await new Promise<void>((_, rej) => { base = () => rej(new Error('boom')); });
    };
    const ticks = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) await Promise.resolve(); };
    try {
      const x = await landing(25);
      // The rows on screen have their prices: no date waits for one of its own.
      landNow(x, ...OWN);
      assert.ok(await until(() => date !== null), 'the date of the capital group is at work');
      armed = true;
      landNow(x, x.types[0]!);
      assert.ok(await until(() => base !== null), 'the re-plan is out');
      const [first, second] = k < 0 ? [base!, date!] : [date!, base!];
      (first as () => void)();
      await ticks(Math.abs(k));
      (second as () => void)();
      assert.ok(await until(() => finOf(x, 1) !== 'Finish: working…'), `offset ${k}: still waiting`);
      // For k < 0 a blank cell is acceptable: the date failed after the re-plan, and no answer is kept.
      if (k >= 0) assert.ok(await until(() => DATED.test(finOf(x, 1))), `offset ${k}: asked again, ${finOf(x, 1)}`);
      x.r.view.dispose();
    } finally { planHook.fn = null; (date as (() => void) | null)?.(); (base as (() => void) | null)?.(); }
  }
});

test('Build (large plan): a date dropped because its own price landed last is asked for again when the re-plan with that price fails right after it', async () => {
  // The date waits for the price again, so its answer is dropped; the failed re-plan asks for it anew, maybe before the job of the dropped one has ended.
  const run = async (k: number, broken: boolean): Promise<void> => {
    const at = `offset ${k}, date ${broken ? 'failed' : 'in'}`;
    let armed = false, dates = 0, date: (() => void) | null = null, base: (() => void) | null = null, second: () => void = () => undefined;
    planHook.fn = async (p) => {
      const buys = buysOf(p);
      if (buys === 'b' && ++dates === 1) await new Promise<void>((res, rej) => { date = () => (broken ? rej(new Error('boom')) : res()); });
      else if (buys === 'b' && dates === 2) await new Promise<void>((res) => { second = res; });
      else if (armed && buys === '' && base === null) await new Promise<void>((_, rej) => { base = () => rej(new Error('boom')); });
    };
    try {
      const x = await landing(10);
      keepOut(x, ENGINE);
      landNow(x, ...x.types);
      assert.ok(await until(() => date !== null), `${at}: the wait for the price is given up and the date is at work`);
      armed = true;
      x.land(ENGINE);
      assert.ok(await until(() => base !== null), `${at}: the re-plan is out`);
      (date as unknown as () => void)();
      for (let i = 0; i < k; i++) await Promise.resolve();
      (base as unknown as () => void)();
      if (broken) {
        // No answer was kept, so its plan is made again: the cell waits for it, whatever the end of the dropped job does.
        assert.ok(await until(() => dates === 2), `${at}: asked again`);
        await flush();
        assert.equal(finOf(x, 1), 'Finish: working…', at);
        second();
      }
      assert.ok(await until(() => DATED.test(finOf(x, 1)), 1000), `${at}: ${finOf(x, 1)}`);
      x.r.view.dispose();
    } finally { planHook.fn = null; second(); (date as (() => void) | null)?.(); (base as (() => void) | null)?.(); }
  };
  const bad: string[] = [];
  // The gap is a few microtasks wide, and starts later when the date has an answer to pass on.
  for (const broken of [false, true]) for (let k = 0; k <= (broken ? 6 : 18); k++) await run(k, broken).catch((e: unknown) => { bad.push((e as Error).message); });
  assert.deepEqual(bad, []);
});

test('Build (large plan): prices that land while Retry runs a failed price re-plan are in one more re-plan after it', async () => {
  let armed = false, started = 0, out = 0, most = 0, release: () => void = () => undefined;
  planHook.fn = async (p) => {
    if (!armed || buysOf(p) !== '') return;
    started++; most = Math.max(most, ++out);
    try {
      if (started === 1) throw new Error('boom');
      if (started === 2) await new Promise<void>((res) => { release = res; });
    } finally { out--; }
  };
  try {
    const x = await landing(25);
    armed = true;
    landNow(x, x.types[0]!);
    assert.ok(await until(() => byT(x.r.root, 'toast-retry').length === 1), 'the price re-plan failed');
    assert.equal(started, 1);
    await click(one(x.r.root, 'toast-retry'));
    assert.ok(await until(() => started === 2), 'Retry is out');
    // Each of the two is due before the next one lands.
    for (let i = 0; i < 2; i++) { landNow(x, x.types[0]!); await sleep(160); await flush(); }
    assert.deepEqual([started, most], [2, 1], 'Retry is left to end');
    release();
    await sleep(400); await flush();
    assert.deepEqual([started, most, out], [3, 1, 0], 'one more, with both prices');
    assert.equal(byT(x.r.root, 'toast-error').length, 0);
    x.r.view.dispose();
  } finally { release(); planHook.fn = null; }
});

test('Build (large plan): a date whose first plan outlasts a price re-plan that fails is worked out from one set of prices', async () => {
  dayBias.on = true;
  const run = async (broken: boolean): Promise<string> => {
    let armed = false, held = false, failed = false, release: () => void = () => undefined;
    // With c on Buy the first plan of the date of b's group is the one with both, the second the plan on screen.
    planHook.fn = async (p) => {
      if (!armed) return;
      if (buysOf(p) === 'b,c' && !held) { held = true; await new Promise<void>((res) => { release = res; }); }
      else if (held && !failed && broken && buysOf(p) === 'c') { failed = true; throw new Error('boom'); }
    };
    try {
      const x = await landing(25);
      armed = true;
      await click(tags(byT(x.r.root, 'decision-toggle').find((t) => t.getAttribute('data-id') === 'g0')!, 'button')[1]!);
      assert.ok(await until(() => held), 'the first plan of the date is out');
      if (broken) { x.land(CARBIDE); assert.ok(await until(() => failed), 'the re-plan failed'); await sleep(20); await flush(); }
      release();
      assert.ok(await until(() => DATED.test(finOf(x, 1))), x.fins().join(' / '));
      const f = finOf(x, 1);
      x.r.view.dispose();
      return f;
    } finally { release(); planHook.fn = null; }
  };
  try { assert.equal(await run(true), await run(false)); } finally { dayBias.on = false; }
});

test('Build (large plan): a change of the price side that overtakes a price re-plan drops the item dates of the old prices', async () => {
  for (const back of [false, true]) {
    dayBias.on = true;
    let hold = false, release: () => void = () => undefined, held = 0;
    const gate = new Promise<void>((res) => { release = res; });
    planHook.fn = async (p) => { if (hold && buysOf(p) === '') { held++; await gate; } };
    try {
      const x = await landing(25);
      await click(byT(x.r.root, 'group-expand').find((g) => g.getAttribute('data-id') === 'g1')!);
      const item = (): string => text(one(itemsOf(x.r)[0]!, 'finish-effect'));
      assert.ok(await until(() => item() === 'Finish +8 d if built'), item());
      hold = true;
      x.land(CARBIDE);
      assert.ok(await until(() => held > 0), 'the re-plan is out');
      await click(byT(x.r.root, 'basis-pick')[1]!);
      if (back) { await sleep(20); await flush(); await click(byT(x.r.root, 'basis-pick')[0]!); }
      hold = false; release();
      assert.ok(await until(() => finOf(x, 1) === 'Finish +9 d if built'), finOf(x, 1));
      assert.ok(await until(() => item() !== 'Finish: working…'));
      assert.equal(item(), 'Finish +9 d if built', 'as its group');
      x.r.view.dispose();
    } finally { release(); planHook.fn = null; dayBias.on = false; }
  }
});

test('IND-FIX1: Together counts reaction slots only for pilots who can run reactions', async () => {
  const r = rig({ characters: AB, skills: { 90000001: RX_PILOT, 90000002: MAKER_ONLY } });
  await toWho(r);
  assert.equal(text(one(r.root, 'pilot-total')), 'Together: 5 reaction slots, 7 manufacturing slots.');
});

const REPLACED = 'Earlier pilot suggestions were replaced: each job now goes to the earliest free slot. Stage pins stay.';
const replacedLines = (r: ReturnType<typeof rig>): number => r.root.all().filter((x) => x.hasClass('in-note') && text(x) === REPLACED).length;

test('IND-FIX1: Who offers no item or job suggestions, even with Assist on; the stage pins stay', async () => {
  const r = rig({ profiles: [AZB, SOT], characters: TWO, skills: { 90000001: MAIN_SKILLS, 90000002: MAIN_SKILLS },
    extra: { assist: { on: () => true, set: async () => undefined } } as unknown as Partial<WizardDeps> });
  await toWho(r);
  for (const hook of ['assist-toggle', 'assist-hint', 'assist-accept']) assert.equal(byT(r.root, hook).length, 0, hook);
  assert.equal(byT(r.root, 'assist-note').length, 1);
  assert.ok(byT(r.root, 'pin-stage').length > 0);
  assert.equal(r.cl.calls.filter((x) => x.op === 'assist').length, 0);
});

test('IND-FIX1: a restored draft drops its item and job pins, says so in one line, and keeps its stage pins', async () => {
  const skills = { 90000001: MAIN_SKILLS, 90000002: MAIN_SKILLS };
  const a = rig({ profiles: [AZB, SOT], characters: TWO, skills });
  await toWho(a);
  const stage = { target: 'reactions', characterId: 90000002 };
  const stale = Array.from({ length: 92 }, (_, i) => ({ target: `${CARBIDE}:11:${i + 1}`, characterId: 90000001 + (i % 2), startAfter: 60 }));
  const draft = structuredClone(last(a));
  draft.input.assistPins = [stage, { target: `${CARBIDE}:11`, characterId: 90000001 }, { target: `${AVATAR}:1:1`, characterId: 90000002 }, ...stale];
  a.view.dispose();
  const reqs: CreateRequest[] = [];
  const b = rig({ profiles: [AZB, SOT], characters: TWO, skills, draft, create: async (q) => { reqs.push(q); return 'x'; } });
  await b.view.ready;
  assert.equal(replacedLines(b), 0, 'nothing is said before the draft is continued');
  await click(one(b.root, 'draft-continue'));
  assert.equal(replacedLines(b), 1);
  assert.deepEqual(last(b).input.assistPins, [stage]);
  await next(b.root);
  assert.equal(replacedLines(b), 0, 'the line goes with the draft banner, on the next step');
  await next(b.root);
  await click(one(b.root, 'create'));
  assert.deepEqual(reqs[0]!.input.assistPins, [stage]);
});

test('IND-FIX1: a restored draft with stage pins only says nothing', async () => {
  const skills = { 90000001: MAIN_SKILLS, 90000002: MAIN_SKILLS };
  const a = rig({ profiles: [AZB, SOT], characters: TWO, skills });
  await toWho(a);
  const draft = structuredClone(last(a));
  draft.input.assistPins = [{ target: 'reactions', characterId: 90000002 }];
  a.view.dispose();
  const b = rig({ profiles: [AZB, SOT], characters: TWO, skills, draft });
  await b.view.ready;
  await click(one(b.root, 'draft-continue'));
  assert.equal(replacedLines(b), 0);
});

// ---- The Build or buy table, one line per row, hints, build time and the stock brackets ----------------------------------------
const rowsOf = (r: ReturnType<typeof rig>): El[] => byT(r.root, 'decision-row');

test('Build or buy (2d A, B): eight cells on one line, S B M are plain number cells, M is always there, Build cost hover is Jobs and Materials', async () => {
  jobFee.on = true;
  try {
    const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300)] });
    await toBuild(r);
    const head = cls(one(r.root, 'step-body'), 'in-head')[0]!;
    assert.deepEqual(head.kids.map(text), ['Group', 'Build cost', 'Buy S', 'Buy B', 'Buy M', 'From stock', 'Build time', 'Hint']);
    assert.equal(head.hasClass('in-w13'), true);
    for (const x of rowsOf(r)) { assert.equal(x.hasClass('in-w13'), true); assert.equal(x.kids.length, 8, 'one cell per head'); }
    assert.equal(cls(r.root, 'in-trio').length, 0, 'no S B M trio any more');
    assert.deepEqual(byT(r.root, 'cost-buy').map(figure), ['130 ISK', '500 ISK', '—'], 'no letter in the cell');
    assert.deepEqual(byT(r.root, 'cost-buy-b').map(text).length, 3);
    assert.deepEqual(byT(r.root, 'cost-buy-m').map(text), ['—', '—', '—'], 'no market: the cell stays, with a dash');
    assert.deepEqual(byT(r.root, 'cost-buy-m').map((x) => x.getAttribute('title')), ['No market is set', 'No market is set', 'No market is set']);
    assert.deepEqual(byT(r.root, 'cost-build').map(figure), ['100 ISK', '400 ISK', '1,500 ISK'], 'the sum of jobs and materials');
    assert.deepEqual(byT(r.root, 'cost-build').map((x) => ownTitle(x)), ['Jobs 1.00 ISK · Materials 99.00 ISK', 'Jobs 2.00 ISK · Materials 398.00 ISK', 'Jobs 3.00 ISK · Materials 1,497.00 ISK']);
    r.view.dispose();
  } finally { jobFee.on = false; }
});

test('Build or buy (2d A): a row with no engine fee keeps the full figure as its hover', async () => {
  const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300)] });
  try {
    await toBuild(r);
    assert.deepEqual(byT(r.root, 'cost-build').map((x) => ownTitle(x)), ['100.00 ISK', '400.00 ISK', '1,500.00 ISK']);
  } finally { r.view.dispose(); }
});

test('Build or buy (2d C): each row says what building saves or buying saves at the plan\'s price basis, and an unpriced row says so', async () => {
  // The formula is owned: without it Carbide's Build buys a formula that has no price here, and its row claims no saving.
  const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300)], assets: (a) => { a.blueprints = [blueprintRow(CARBIDE_FORMULA, JITA, { me: 10, te: 20 })]; } });
  try {
    await toBuild(r);
    const hints = byT(r.root, 'build-hint');
    assert.deepEqual(hints.map((x) => text(x).replace(/Finish.*$/, '')), ['Build saves 30 ISK', 'Build saves 100 ISK', 'No price to compare']);
    assert.deepEqual(hints.map((x) => x.getAttribute('data-k')), ['build', 'build', 'none']);
    for (const h of hints) assert.equal(h.hasClass('in-bbhint'), true);
    assert.match(text(one(r.root, 'hint-note')), /^A hint says how much less the whole project costs with the row on that side; Buy is at the plan's price basis \(here Jita sell, the Buy S column\)\./);
    // A hint never changes a decision: buying the group leaves its own hint. That of Capital components counts the bought Carbide now: its Build needs it.
    // The saving words stay; only the finish effect (a plan fact) may move with the decision.
    const words = (xs: El[]): string[] => xs.map((x) => text(x).replace(/Finish.*$/, ''));
    const before = words(hints);
    await click(byT(rowsOf(r)[0]!, 'decision-toggle')[0]!.kids[1]!);
    assert.deepEqual(words(byT(r.root, 'build-hint')), [before[0], 'Build saves 70 ISK', before[2]]);
  } finally { r.view.dispose(); }
});

test('Build or buy: a hint whose saving holds a formula the Build has to buy names it', async () => {
  const cells = [est(34, 1000), est(CARBIDE, 1300), est(CARBIDE_FORMULA, 5_000_000)];
  const walk = async (owned: number[]): Promise<{ hint: string; other: string }> => {
    const r = rig({ profiles: [AZB, SOT], prices: cells, assets: (a) => { a.blueprints = owned.map((id) => blueprintRow(id, JITA, { me: 10, te: 20 })); },
      extra: { prices: { request: () => undefined, cell: (t: number) => cells.find((x) => x.typeId === t), on: () => () => undefined } as never } });
    try {
      await toBuild(r); await flush();
      const rows = rowsOf(r), of = (i: number): string => text(byT(rows[i]!, 'build-hint')[0]!).replace(/Finish.*$/, '');
      return { hint: of(0), other: of(1) };
    } finally { r.view.dispose(); }
  };
  // Carbide builds for 100 ISK and buys for 130: the Buy wins by the formula of 50,000 ISK alone.
  const charged = await walk([]);
  assert.equal(charged.hint, 'Buy saves 49,970 ISK (building needs a formula, 50,000 ISK)');
  assert.equal(charged.other, 'Build saves 100 ISK', 'both plans of this row buy the formula: it is no part of the saving');
  assert.equal((await walk([CARBIDE_FORMULA])).hint, 'Build saves 30 ISK', 'an owned formula is not bought');
});

test('Build or buy (2d C): the hint note and the hint follow the plan\'s basis, here Jita buy (the Buy B column)', async () => {
  const r = rig({ profiles: [AZB, SOT], settings: { hub: 'jita', defaults: { side: 'buy' } } as never, prices: [est(CARBIDE, 1300)] });
  try {
    await toBuild(r);
    assert.match(text(one(r.root, 'hint-note')), /\(here Jita buy, the Buy B column\)/);
    assert.match(text(one(r.root, 'hint-note')), /An item's Buy covers every unit it needs, also those other rows of its group use, so items do not add up to the group\./);
    const buyCost = byT(r.root, 'cost-buy-b').map(text)[0]!;
    assert.notEqual(buyCost, '—');
  } finally { r.view.dispose(); }
});

test('Build or buy (2d C): a close call and a buy win', async () => {
  nodeCover.b = { demand: 100, stock: 0, buildCost: 40000, buyCost: 40500 };
  try {
    const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300)] });
    await toBuild(r);
    const h = byT(rowsOf(r)[1]!, 'build-hint')[0]!;
    assert.equal(text(h).replace(/Finish.*$/, ''), 'Close call · Build saves 5 ISK (1.2 %)');
    assert.equal(h.getAttribute('data-k'), 'close');
    r.view.dispose();
    nodeCover.b = { demand: 100, stock: 0, buildCost: 60000, buyCost: 50000 };
    const q = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300)] });
    await toBuild(q);
    const g = byT(rowsOf(q)[1]!, 'build-hint')[0]!;
    assert.equal(text(g).replace(/Finish.*$/, ''), 'Buy saves 100 ISK');
    assert.equal(g.getAttribute('data-k'), 'buy');
    q.view.dispose();
  } finally { delete nodeCover.b; }
});

test('Build or buy (2d D): Build time is the row\'s own time; the finish effect shows only where it is not zero, never a bare +0 d', async () => {
  const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300)] });
  try {
    await toBuild(r);
    assert.deepEqual(byT(r.root, 'days-added').map(text), ['1 d', '2 d', '3 d']);
    assert.equal(byT(r.root, 'days-added').some((x) => /\+/.test(text(x))), false);
    assert.deepEqual(byT(r.root, 'finish-effect').map(text).filter((x) => x !== ''), ['Finish +1 d if built', 'Finish +3 d if built'], 'the hull has no Buy, so no effect');
    assert.equal(/\+0/.test(text(r.root)), false);
  } finally { r.view.dispose(); }
});

test('Build or buy (2d D): when buying wins the finish effect is the saving', async () => {
  nodeCover.b = { demand: 100, stock: 0, buildCost: 60000, buyCost: 50000 };
  try {
    const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300)] });
    await toBuild(r);
    assert.equal(text(byT(rowsOf(r)[1]!, 'finish-effect')[0]!), 'Finish \u22123 d if bought');
    r.view.dispose();
  } finally { delete nodeCover.b; }
});

test('Build or buy (2d stock rule): a fully covered item shows 0 with the market value in brackets, a part covered one brackets the stock part', async () => {
  extraComp.on = true;
  nodeCover.b = { demand: 10000, stock: 3000 };
  nodeCover.b2 = { demand: 5, stock: 5, buyCost: 0, buildCost: 0 };
  try {
    const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300), est(ENGINE, 70000)] });
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    const by = (key: string): El => itemsOf(r).find((x) => x.getAttribute('data-key') === key)!;
    const mk = /^\(market [\d,.]+( [MB])? ISK\)$/;
    const full = by('b2');
    assert.match(text(one(full, 'cost-buy')), /^0 ISK/);
    assert.match(text(one(one(full, 'cost-buy'), 'stock-market')), mk);
    assert.match(text(one(one(full, 'cost-buy-b'), 'stock-market')), mk);
    assert.match(ownTitle(one(full, 'cost-build')) ?? '', /^Jobs 0\.00 ISK · Materials 0\.00 ISK · Stock used 0 ISK \(market [\d,.]+( [MB])? ISK\)$/);
    assert.match(text(one(full, 'stock-cover')), /^From stock/);
    assert.match(text(one(one(full, 'stock-cover'), 'stock-market')), mk);
    const part = by('b');
    assert.match(text(one(part, 'stock-cover')), /^3,000 of 10,000/);
    assert.match(text(one(one(part, 'stock-cover'), 'stock-market')), mk);
    assert.match(ownTitle(one(part, 'cost-build')) ?? '', /Stock used 0 ISK \(market [\d,.]+( [MB])? ISK\)$/);
    assert.equal(byT(part, 'stock-market').length, 1, 'only the From stock cell and the hover: S B M of a part covered row are not stock amounts');
    r.view.dispose();
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.b2; }
});

test('Build or buy (2d stock rule): with a market the M cell of a covered item brackets the stock at Home', async () => {
  extraComp.on = true;
  nodeCover.b2 = { demand: 5, stock: 5, buyCost: 0, buildCost: 0 };
  const { r } = await marketRig();
  try {
    await toBuild(r); await flush();
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    const full = itemsOf(r).find((x) => x.getAttribute('data-key') === 'b2')!;
    assert.match(text(one(one(full, 'cost-buy-m'), 'stock-market')), /^\(market [\d,.]+( [MB])? ISK\)$/);
  } finally { extraComp.on = false; delete nodeCover.b2; r.view.dispose(); }
});

// ---- exact figures, one price basis, zero-day reads, ties --------------------------------------------------------
const mktOf = (x: El): string => text(one(x, 'stock-market'));
const itemOf = (r: ReturnType<typeof rig>, key: string): El => itemsOf(r).find((x) => x.getAttribute('data-key') === key)!;
const openG1 = async (r: ReturnType<typeof rig>): Promise<void> => { await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!); };

test('Build or buy (2d fix 1): a finish effect or build time under 0.1 d never reads 0 d', () => {
  assert.equal(finText(3000, 'build'), '');
  assert.equal(finText(-3000, 'buy'), '');
  assert.equal(finText(3000, 'buy'), '');
  assert.equal(finText(4320, 'build'), 'Finish +0.1 d if built');
  assert.equal(finText(86_400, 'buy'), 'Finish \u22121 d if bought');
  assert.equal(dayText(3000), '<0.1 d');
  assert.equal(dayText(0), '0 d');
  assert.equal(dayText(172_800), '2 d');
});

test('Build or buy (2d fix 5): the stock bracket prices at most the demand, as You pay does', async () => {
  extraComp.on = true;
  nodeCover.b2 = { demand: 5, stock: 5, buyCost: 0, buildCost: 0 };
  nodeCover.b = { demand: 5, stock: 9, buyCost: 0, buildCost: 0 };
  try {
    const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300), est(ENGINE, 70000)] });
    await toBuild(r); await openG1(r);
    const exact = mktOf(one(itemOf(r, 'b2'), 'stock-cover'));
    assert.equal(exact, '(market 3,500 ISK)', '5 units at 700 ISK');
    assert.equal(mktOf(one(itemOf(r, 'b'), 'stock-cover')), exact, 'stock 9 of demand 5 is priced as 5');
    assert.equal(mktOf(one(itemOf(r, 'b'), 'cost-buy')), exact);
    assert.equal(mktOf(one(itemOf(r, 'b'), 'cost-build')), exact);
    r.view.dispose();
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.b2; }
});

test('Build or buy (2d fix 4): a fully covered Build cost shows 0 with the market bracket in the cell', async () => {
  extraComp.on = true;
  nodeCover.b2 = { demand: 5, stock: 5, buyCost: 0, buildCost: 0 };
  try {
    const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300), est(ENGINE, 70000)] });
    await toBuild(r); await openG1(r);
    const cell = one(itemOf(r, 'b2'), 'cost-build');
    assert.match(text(cell), /^0 ISK\(market [\d,.]+( [MB])? ISK\)$/);
    assert.equal(mktOf(cell), mktOf(one(itemOf(r, 'b2'), 'stock-cover')));
    r.view.dispose();
  } finally { extraComp.on = false; delete nodeCover.b2; }
});

test('Build or buy (2d fix 6): equal totals read "Close call · Same cost"', () => {
  assert.equal(buildHint(5000n, 5000n).text, 'Close call \u00b7 Same cost');
  assert.equal(buildHint(5000n, 5000n).pick, 'build');
});

test('Build or buy: a child its parent in the same group takes in full shows what its Buy costs and saves, never 0 ISK', async () => {
  try {
    const { r } = await groupTotals({ a: { demand: 100, buildCost: 40000, buyCost: 50000 }, b: { demand: 10, buildCost: 100, buyCost: 100 }, takes: [{ typeId: ENGINE, quantity: 100 }] }, async (rr) => { await openG1(rr); });
    const h = one(itemOf(r, 'b'), 'build-hint');
    assert.equal(ownTitle(one(itemOf(r, 'b'), 'cost-buy')), 'Jita sell: 500.00 ISK', 'the 100 units the parent needs are bought when the child is on Buy');
    assert.equal(text(h).replace(/Finish.*$/, ''), 'Build saves 100 ISK', '400 ISK built, 500 ISK bought');
    assert.equal(h.getAttribute('data-k'), 'build');
    r.view.dispose();
  } finally { resetTotals(); }
});

test('Build or buy (2d fix 3b): a child its parent takes in part is compared whole, as its Buy buys it', async () => {
  try {
    const { r } = await groupTotals({ a: { demand: 100, buildCost: 40000, buyCost: 50000 }, b: { demand: 10, buildCost: 100, buyCost: 100 }, takes: [{ typeId: ENGINE, quantity: 50 }] }, async (rr) => { await openG1(rr); });
    const h = text(one(itemOf(r, 'b'), 'build-hint')).replace(/Finish.*$/, '');
    assert.equal(h, 'Build saves 100 ISK', '100 units: 400 ISK built, 500 ISK bought');
    r.view.dispose();
  } finally { resetTotals(); }
});

test('Build or buy (IND-DOCKED review): with stock the hint compares both sides for the units the stock does not cover', async () => {
  try {
    const { r } = await groupTotals({ a: { demand: 100, stock: 20, buildCost: 40000, buyCost: 50000 }, b: { demand: 10, buildCost: 100, buyCost: 100 }, takes: [{ typeId: ENGINE, quantity: 50 }] }, async (rr) => { await openG1(rr); });
    const h = text(one(itemOf(r, 'b'), 'build-hint')).replace(/Finish.*$/, '');
    assert.equal(h, 'Build saves 100 ISK', 'the 80 units the stock does not cover: 400 ISK built, 500 ISK bought');
    r.view.dispose();
  } finally { resetTotals(); }
});

test('Build or buy (0.7.3): a row part in stock and part taken by a built row is compared per unit, build and buy on the same units', async () => {
  try {
    // Demand 100, stock 50, a built row takes 40: both costs cover the 50 net units, 10 ISK a unit built and 12 ISK bought.
    const { r } = await groupTotals({ a: { demand: 100, stock: 50, buildCost: 50000, buyCost: 60000 }, b: { demand: 10, buildCost: 100, buyCost: 100 }, takes: [{ typeId: ENGINE, quantity: 40 }] }, async (rr) => { await openG1(rr); }, [est(ENGINE, 1200)]);
    const h = one(itemOf(r, 'b'), 'build-hint');
    assert.equal(text(h).replace(/Finish.*$/, ''), 'Build saves 100 ISK', '50 units: 500 ISK built, 600 ISK bought');
    assert.equal(h.getAttribute('data-k'), 'build');
    r.view.dispose();
  } finally { resetTotals(); }
});

test('Build or buy (2d fix 7): a covered row says why it has no build time', async () => {
  extraComp.on = true;
  nodeCover.b2 = { demand: 5, stock: 5, buyCost: 0, buildCost: 0 };
  try {
    const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300), est(ENGINE, 70000)] });
    await toBuild(r); await openG1(r);
    const d = one(itemOf(r, 'b2'), 'days-added');
    assert.equal(d.getAttribute('title'), 'Covered by stock: nothing to build');
    r.view.dispose();
  } finally { extraComp.on = false; delete nodeCover.b2; }
});

test('Build or buy (2d fix 2): with Home set the hint, its note and the brackets use one basis, the plan cost in the S cell', async () => {
  extraComp.on = true;
  nodeCover.b2 = { demand: 5, stock: 5, buyCost: 0, buildCost: 0 };
  nodeCover.b = { demand: 5, stock: 5, buyCost: 0, buildCost: 0 };
  const { r, ctl } = await marketRig();
  ctl.qty.set(ENGINE, 100000n); // Home sells it at 9.00 a unit, so M (45) differs from S (6.50 x 5 = 130 here)
  try {
    await toBuild(r); await flush();
    assert.match(text(one(r.root, 'hint-note')), /\(here Home, the Buy S column\)/);
    const g = rowsOf(r)[1]!;
    assert.equal(mktOf(one(g, 'stock-cover')), '(market 130 ISK)');
    assert.equal(mktOf(one(g, 'cost-build')), '(market 130 ISK)');
    assert.equal(mktOf(one(g, 'cost-buy')), '(market 130 ISK)', 'the S cell holds the same figure the note names');
    assert.equal(text(one(g, 'cost-build')), '0 ISK(market 130 ISK)');
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.b2; r.view.dispose(); }
});

test('Build or buy (large plan): a group whose Build total is a dash shows no saving and no pick, its priced row keeps its own, and a tie says Same cost', async () => {
  extraComp.on = true;
  nodeCover.b = { demand: 100, stock: 0, buildCost: null, buyCost: 50000 };
  nodeCover.b2 = { demand: 100, stock: 0, buildCost: 30000, buyCost: 35000 };
  try {
    const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300), est(ENGINE, 70000)] });
    await toBuild(r);
    const g = rowsOf(r)[1]!;
    assert.equal(text(one(g, 'cost-build')), '\u2014');
    // A sum of the priced rows only would read as the saving of the whole group.
    assert.equal(text(one(g, 'build-hint')).replace(/Finish.*$/, ''), 'No price to compare');
    assert.equal(one(g, 'build-hint').getAttribute('data-k'), 'none');
    assert.equal(byT(g, 'best-mark').length, 0, 'no pick');
    await click(one(g, 'group-expand'));
    assert.deepEqual(byT(r.root, 'decision-item').map((x) => text(one(x, 'build-hint')).replace(/Finish.*$/, '')), ['No price to compare', 'Build saves 50 ISK'], 'the priced row still compares');
    r.view.dispose();
    nodeCover.b = { demand: 100, stock: 0, buildCost: 40000, buyCost: 40000 };
    delete nodeCover.b2;
    extraComp.on = false;
    const q = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300)] });
    await toBuild(q);
    assert.equal(text(one(rowsOf(q)[1]!, 'build-hint')).replace(/Finish.*$/, ''), 'Close call \u00b7 Same cost');
    q.view.dispose();
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.b2; }
});

test('Build or buy (2d fix 9): a fully covered group brackets the stock in its Build, Buy S and B and From stock cells', async () => {
  extraComp.on = true;
  nodeCover.b2 = { demand: 5, stock: 5, buyCost: 0, buildCost: 0 };
  nodeCover.b = { demand: 5, stock: 5, buyCost: 0, buildCost: 0 };
  try {
    const r = rig({ profiles: [AZB, SOT], prices: [est(CARBIDE, 1300), est(ENGINE, 70000)] });
    await toBuild(r);
    const g = rowsOf(r)[1]!;
    for (const t of ['cost-build', 'cost-buy', 'cost-buy-b', 'stock-cover']) assert.equal(mktOf(one(g, t)), '(market 7,000 ISK)', t);
    assert.equal(byT(g, 'cost-buy-m').every((x) => byT(x, 'stock-market').length === 0), true, 'no market: no M bracket');
    r.view.dispose();
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.b2; }
});

test('Build or buy (2d fix 8): the M bracket of a covered row follows the market read when it lands', async () => {
  extraComp.on = true;
  nodeCover.b2 = { demand: 5, stock: 5, buyCost: 0, buildCost: 0 };
  nodeCover.b = { demand: 5, stock: 5, buyCost: 0, buildCost: 0 };
  const { r, ctl } = await marketRig({ live: true });
  try {
    await toBuild(r); await flush();
    const m = byT(rowsOf(r)[1]!, 'cost-buy-m')[0]!;
    assert.equal(byT(m, 'stock-market').length, 0, 'reading: no bracket yet');
    ctl.pending = false; ctl.fire(); await flush();
    assert.equal(byT(rowsOf(r)[1]!, 'cost-buy-m')[0], m);
    assert.match(mktOf(m), /^\(market [\d,.]+( [MB])? ISK\)$/);
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.b2; r.view.dispose(); }
});


test('IND-074 m1: a plan read that fails while Reset waits for a change in flight shows the error; the step built again lists what Reset did not put back, and its Reset works', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [AZB, SOT] });
    try {
      await toBuild(r);
      const start = last(r).assume?.longestJobS ?? 2592000;
      await click(optBy(r, 2));
      await sleep(10); await flush();
      // The 3 d change is held in the engine; every plan asked after it fails while `fail` is set.
      let open!: () => void, taken = false, fail = false;
      const gate = new Promise<void>((res) => { open = res; });
      planHook.fn = async () => { if (!taken) { taken = true; await gate; return; } if (fail) throw new Error('boom'); };
      optBy(r, 3).fire('click', {});
      await flush();
      assert.ok(taken, 'the 3 d plan is held in the engine');
      // Reset: its own Longest job reset waits behind the change in flight. Then PI planned reads the plan again, and that read fails.
      one(r.root, 'change-reset').fire('click', {});
      await sleep(10); await flush();
      fail = true;
      tags(byT(r.root, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'pi')!, 'button')[1]!.fire('click', {});
      await sleep(30); await flush(); await flush();
      open();
      await sleep(80); await flush(); await flush();
      assert.match(text(one(r.root, 'step-body')), /The plan could not be read/, 'the failed read is said; nothing on the step reads the plan again');
      assert.ok(disabled(one(r.root, 'next')), 'and Next is off');
      // Back and Next build the step again from the draft: it lists the change that Reset did not put back.
      fail = false;
      await click(one(r.root, 'back'));
      await sleep(30); await flush();
      const left = last(r).assume?.longestJobS;
      assert.notEqual(left ?? start, start, 'the draft still holds a change');
      await next(r.root);
      await sleep(80); await flush(); await flush();
      const line = (): string => byT(r.root, 'change-line').map(text).join('');
      assert.match(line(), /^Longest job: 30 days → 7 days · jobs 4 → 10Undo/, 'and the line says so, with its figures');
      await click(one(r.root, 'change-reset'));
      await sleep(80); await flush(); await flush();
      assert.equal(last(r).assume?.longestJobS ?? start, start, 'Reset puts the Longest job back to the start');
      assert.match(line(), /Change any row or group/, 'and the line is at rest');
      assert.doesNotMatch(line(), /Undo/);
      assert.equal(wasIn(r.root, 'you-pay'), '');
    } finally { planHook.fn = null; r.view.dispose(); }
  });
});

test('IND-074 m1: a Buy made while Reset puts a custom side back: its "was" is You pay at the defaults, not at the side the page started from', async () => {
  await withRuns(BIG, async () => {
    const h = await sideBuild(SIDE_V2('buy'), { defaults: {} }, { characters: PILOTS });
    try {
      await openDrawer(h);
      await click(byT(h.body, 'maxjob-pick')[2]!);
      await sleep(30); await flush();
      const startPay = text(one(h.body, 'you-pay'));
      const hold = holdFirstPlan();
      one(h.body, 'change-reset').fire('click', {});
      await flush();
      assert.ok(hold.held(), 'Reset\'s own Longest job reset is planned');
      // Group g0's Buy changes You pay, so its "was" is shown. The plan at the defaults cannot be held (the side is no engine input: it is the plan
      // Reset's own Longest job reset asked for, served from the cache), so it lands in the same run as Reset's end. Between the two the page
      // still draws: once Reset is done, the "was" made for the state before Reset is not shown again, only none until the one at the defaults.
      let released = false;
      const shown = await wasSeen(h.body, 'you-pay', () => String(released), async () => {
        tags(byT(h.body, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'g0')!, 'button')[1]!.fire('click', {});
        await sleep(30); await flush(); await flush();
        hold.release(); released = true;
        await sleep(150); for (let i = 0; i < 6; i++) await flush();
      });
      assert.deepEqual([h.s.basis?.side, h.s.basis?.from.side, h.s.assume.longestJobS ?? 2592000], ['sell', true, 2592000], 'Reset went to the defaults');
      assert.match(text(one(h.body, 'change-line')), /: Buy · .*Undo1 change(?!s)/, 'the Buy is the one change');
      const was = wasIn(h.body, 'you-pay');
      const after = shown.filter((x) => x.at === 'true').map((x) => x.was).filter((w, i, a) => i === 0 || w !== a[i - 1]);
      const at = after.indexOf(was);
      assert.ok(at >= 0, `the "was" at the defaults (${was}) is drawn once Reset's own plan is in: ${after.join(', ')}`);
      assert.equal(after[at - 1], '', `the "was" made before Reset is dropped when Reset is done, not shown up to the one at the defaults: ${after.join(', ')}`);
      await click(one(h.body, 'change-undo'));
      await sleep(80); for (let i = 0; i < 6; i++) await flush();
      atRest(h);
      const pay = text(one(h.body, 'you-pay')).match(/You pay(.*?)Cost/)?.[1];
      assert.notEqual(pay, startPay.match(/You pay(.*?)Cost/)?.[1], 'the defaults cost another total than the side the page started from');
      assert.equal(was, `was ${pay}`, 'the Buy was measured against You pay at the defaults');
    } finally { planHook.fn = null; h.done(); }
  });
});

test('IND-074 m1: Reset after a Buy and its Build again (two changes on one item) leaves the line at rest', async () => {
  await withRuns(BIG, async () => {
    const r = rig({ profiles: [AZB, SOT] });
    try {
      await toBuild(r);
      await g1Buy(r);
      await sleep(10); await flush();
      await click(tags(gToggle(r, 'g1'), 'button')[0]!);
      await sleep(10); await flush();
      await click(optBy(r, 2));
      await sleep(30); await flush();
      assert.match(text(one(r.root, 'change-line')), /Undo3 changes/, 'the Buy, the Build and the Longest job are three changes');
      await resetNow(r.root);
      const line = byT(r.root, 'change-line').map(text).join('');
      assert.match(line, /Change any row or group/, `the Build, back at the state Reset went to, is no change left: ${line}`);
      assert.doesNotMatch(line, /Undo/);
    } finally { planHook.fn = null; r.view.dispose(); }
  });
});

// What the total leaves out is said on Build or buy and on Review alike, from one function (ui/formulas.ts formulaNotes).
const NOT_PRICED_NOTE = /1 formula not priced, left out of the total/;

test('Formula notes (F1a): a formula with no price is named under Cost after stock on Review as on Build or buy', async () => {
  const r = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 1000 }], prices: [est(34, 1000)], clock: { t: T0 } });
  await toBuild(r);
  assert.match(text(one(r.root, 'you-pay')), NOT_PRICED_NOTE, 'Build or buy');
  await next(r.root); await flush();
  assert.match(r.root.all().filter((n) => n.attrs.get('class') === 'in-note').map(text).join(' '), NOT_PRICED_NOTE, 'Review, right under the tiles');
  r.view.dispose();
});

const NOT_SHARED_NOTE = 'Blueprints could not be read from Assets: reaction formulas are left out of the total.';
test('Formula notes (F1b): Assets not sharing blueprints is said on Build or buy and on Review when the plan runs a reaction, and nowhere else', async () => {
  const mk = (off: boolean) => rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 1000 }], prices: [est(34, 1000), est(CARBIDE_FORMULA, 5_000_000)], clock: { t: T0 }, ...(off ? { assets: (a: { shareIndustry: boolean }) => { a.shareIndustry = false; } } : {}) });
  const off = mk(true);
  await toBuild(off);
  assert.ok(text(one(off.root, 'you-pay')).includes(NOT_SHARED_NOTE), text(one(off.root, 'you-pay')));
  await next(off.root); await flush();
  assert.ok(off.root.all().filter((n) => n.attrs.get('class') === 'in-note').some((n) => text(n) === NOT_SHARED_NOTE), 'Review');
  off.view.dispose();
  // One wording for every unread case: a failed read and Assets not installed (the host's refusal) say the same.
  for (const e of [Object.assign(new Error('service unavailable'), { code: 'unavailable' }), Object.assign(new Error('services.call'), { code: 'not_permitted' })]) {
    const bad = rig({ profiles: [AZB, SOT], buy: [{ typeId: 34, quantity: 1000 }], prices: [est(34, 1000), est(CARBIDE_FORMULA, 5_000_000)], clock: { t: T0 }, assets: (a) => { a.hostError = e as never; } });
    await toBuild(bad);
    assert.ok(text(one(bad.root, 'you-pay')).includes(NOT_SHARED_NOTE), e.message);
    bad.view.dispose();
  }
  const on = mk(false);
  await toBuild(on);
  assert.ok(!text(one(on.root, 'you-pay')).includes('could not be read from Assets'), 'sharing on: no note');
  on.view.dispose();
});

test('Skill reads are asked for all pilots at once: answers landing in reverse order give the same Review checks and the same plan input', async () => {
  const skills = { 90000001: { host: { code: 'not_permitted', message: 'character has not granted esi-skills.read_skills.v1; re-authorise it' } }, 90000002: { code: 'unavailable', message: 're-authorization needed' }, 90000003: { code: 'rate_limited' } } as const;
  const run = async (lag?: (id: number) => number) => {
    const r = rig({ profiles: [AZB, SOT], characters: THREE, skills: { ...skills }, ...(lag === undefined ? {} : { skillLag: lag }) });
    try {
      await toReview(r);
      for (let i = 0; i < 40 && byT(r.root, 'review-check').length === 0; i++) await flush();
      return { checks: byT(r.root, 'review-check').map(text), plan: JSON.stringify(lastPlan(r)), asked: r.skillReads.slice(0, 3) };
    } finally { r.view.dispose(); }
  };
  const inOrder = await run();
  const reversed = await run((id) => (90000004 - id) * 3);
  assert.deepEqual(reversed.asked, [90000001, 90000002, 90000003]);
  assert.deepEqual(reversed.checks, inOrder.checks);
  assert.equal(reversed.plan, inOrder.plan);
  assert.ok(inOrder.checks.some((c) => /^Skills of Main are not read/.test(c)));
});

test('Skill reads: pilotsOf and liveOf ask every pilot before the first answer lands (no await in a loop)', async () => {
  const chars = [90000001, 90000002, 90000003].map((id) => ({ id, name: `P${id}` }));
  for (const which of ['pilotsOf', 'liveOf'] as const) {
    const h = haulRig(null, { characters: chars, skills: {} });
    const asked: number[] = [];
    const gates: Array<() => void> = [];
    (h.ctx.deps as { esi: unknown }).esi = { skills: (id: number) => { asked.push(id); return new Promise<null>((res) => gates.push(() => res(null))); } };
    try {
      const done = which === 'pilotsOf' ? pilotsOf(h.ctx) : liveOf(h.ctx);
      await flush();
      assert.ok(asked.length >= 2, `${which}: ${asked.length} read(s) out before any answer`);
      assert.equal(gates.length, asked.length, `${which}: every read is out while none has answered`);
      for (const g of gates) g();
      await done;
    } finally { h.r.view.dispose(); }
  }
});

// ---- stacked below 1205 px a cell reads "<data-l>: <value>", so a cell with nothing to say, or that already says its label, has none ----------
const hintLabels = (r: ReturnType<typeof rig>): void => {
  for (const h of byT(r.root, 'build-hint')) assert.equal(h.getAttribute('data-l'), text(h) === '' ? null : 'Hint', `hint cell "${text(h)}"`);
};

test('Build or buy (IND-LAYOUT): a hint cell is labelled only while it shows something, also when its saving and finish date land later', async () => {
  // bp0 takes every unit of the two engine rows: neither b nor b2 has a hint until its two plans are in (b's give a saving and a finish effect, b2's only a saving).
  extraComp.on = true;
  nodeCover.b2 = { demand: 10, stock: 0 };
  let release: () => void = () => undefined;
  try {
    const { r } = await groupTotals({ a: { demand: 100, buildCost: 40000, buyCost: 50000 }, b: { demand: 10, buildCost: 100, buyCost: 100 }, takes: [{ typeId: ENGINE, quantity: 1_000 }] }, async (rr) => {
      await sleep(60); await flush();
      planGate.p = new Promise<void>((res) => { release = res; });
      await openG1(rr);
    });
    const hint = (key: string): string => text(one(itemOf(r, key), 'build-hint'));
    assert.equal(hint('b'), 'Finish: working…', 'no saving yet, the plans are out');
    hintLabels(r);
    release();
    await sleep(80); await flush();
    assert.match(hint('b'), /^Build saves [\d.]+ ISKFinish \+[\d.]+ d if built$/, 'the saving and the date landed in the empty cell');
    assert.match(hint('b2'), /^Build saves [\d.]+ ISK$/, 'a saving without a finish effect');
    hintLabels(r);
    r.view.dispose();
  } finally { release(); planGate.p = Promise.resolve(); extraComp.on = false; resetTotals(); }
});

test('Build or buy (IND-LAYOUT): a stock cell that reads "From stock" is not labelled "From stock" again; a part cover keeps the label', async () => {
  extraComp.on = true;
  nodeCover.b2 = { demand: 5, stock: 5 };
  nodeCover.b = { demand: 5, stock: 2 };
  try {
    const r = rig({ profiles: [AZB, SOT] });
    await toBuild(r);
    await click(byT(r.root, 'group-expand').find((x) => x.getAttribute('data-id') === 'g1')!);
    const stock = (key: string): El => one(itemsOf(r).find((x) => x.getAttribute('data-key') === key)!, 'stock-cover');
    assert.match(text(stock('b2')), /^From stock/);
    assert.equal(stock('b2').getAttribute('data-l'), null);
    assert.equal(text(stock('b')).startsWith('2 of 5'), true);
    assert.equal(stock('b').getAttribute('data-l'), 'From stock');
    r.view.dispose();
  } finally { extraComp.on = false; delete nodeCover.b; delete nodeCover.b2; }
});

// An idle wizard told the age of the moment it was drawn. The ages move on with the clock; nothing is planned, read or drawn again.
test('KI-54 (4): Stock, Build and Review tell the ages of now on an idle page, and leaving the wizard leaves no timer', async () => {
  const t = new FakeClock(NOW);
  const clock = { get t() { return t.now(); } };
  const old = '2026-12-04T11:50:00Z';
  let failed = false;
  const kept = { typeId: 34, state: 'none', pending: false, error: { code: 'esi_500', at: old }, depth: { ladder: [{ price: 1000n, qty: 100000n }], buyLadder: [], fetchedAt: old, expiresAt: old, pages: 1 } } as unknown as PriceCell;
  const reads: number[] = [];
  const prices = { request: async (ids: number[]) => { reads.push(ids.length); }, cell: (id: number) => (failed && id === 34 ? kept : est(id, 1300)), on: () => () => undefined } as unknown as WizardDeps['prices'];
  const r = rig({ profiles: [AZB, SOT], assets: places, clock, buy: [{ typeId: 34, quantity: 10000 }], extra: { prices, ageTimer: t, repriceMs: 10_000, marketTimeoutMs: 10 } });
  /** Lets `min` minutes pass on an idle page and holds that it is the same page, with nothing asked. */
  const idle = async (min: number): Promise<void> => {
    await sleep(30); await flush();
    const body = one(r.root, 'step-body');
    const nodes = body.all(), calls = r.cl.calls.length, asked = reads.length, focus = one(r.root, 'back');
    focus.focus();
    await t.advance(min * 60_000);
    const now = body.all();
    assert.ok(one(r.root, 'step-body') === body && now.length === nodes.length && now.every((n, i) => n === nodes[i]), 'no node was drawn again');
    assert.ok(doc.activeElement === focus, 'the focus stays');
    assert.deepEqual([r.cl.calls.length, reads.length], [calls, asked], 'no engine call and no price read');
  };
  try {
    await toStock(r);
    await tick(r, 'p0');
    const stock = one(r.root, 'age-stock');
    assert.equal(text(stock), 'Stock read 12 min ago');
    await idle(3);
    assert.equal(text(stock), 'Stock read 15 min ago');
    await next(r.root); await next(r.root);
    assert.equal(text(one(r.root, 'price-age')), 'Jita prices read 7 min ago');
    await idle(2);
    assert.equal(text(one(r.root, 'price-age')), 'Jita prices read 9 min ago');
    failed = true;
    await next(r.root); await sleep(50); await flush();
    const line = (): string => byT(r.root, 'review-check').map(text).find((x) => x.startsWith('Jita prices for'))!;
    assert.match(line(), /the order book from 15 min ago\.$/);
    await idle(4);
    assert.match(line(), /the order book from 19 min ago\.$/);
    assert.equal(t.pending(), 1);
  } finally { r.view.dispose(); }
  assert.equal(t.pending(), 0, 'the tick ends with the wizard');
});

test('KI-54 (4): the age of the kept draft moves on while the question waits', async () => {
  const storage = new FakeStorage();
  const a = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
  await toBlueprints(a);
  await click(tags(byT(a.root, 'decision-toggle')[0]!, 'button')[1]!);
  await next(a.root); await flush();
  a.view.dispose();
  const saved = a.puts[a.puts.length - 1]!.savedAt;
  const t = new FakeClock(Date.parse(saved) + 2 * 60_000);
  const b = rig({ profiles: [AZB, SOT], store: await Store.open(storage), clock: { get t() { return t.now(); } }, extra: { ageTimer: t } });
  await b.view.ready;
  assert.match(text(one(b.root, 'draft-restored')), /, saved 2 min ago at step 4, Stock\./);
  const go = one(b.root, 'draft-continue');
  await t.advance(3 * 60_000);
  assert.match(text(one(b.root, 'draft-restored')), /, saved 5 min ago at step 4, Stock\./);
  assert.ok(one(b.root, 'draft-continue') === go);
  b.view.dispose();
  assert.equal(t.pending(), 0);
});

// ---- The change line over Review and Back. Build or buy is built again on the way back; the changes the player made, their Undo
// and Reset stay. (test/fakes/undo-random.ts plays the same with the real engine, in random orders.)
const calm = async (ms = 60): Promise<void> => { await sleep(ms); for (let i = 0; i < 6; i++) await flush(); };
const reviewAndBack = async (r: ReturnType<typeof rig>, onReview: () => Promise<void> = async () => undefined): Promise<void> => {
  await next(r.root); await calm();
  assert.equal(byT(r.root, 'review-summary').length, 1, 'Review is on screen');
  await onReview();
  await click(one(r.root, 'back')); await calm();
};
const lineOf = (r: ReturnType<typeof rig>): string => text(one(r.root, 'change-line'));
const payOf = (r: ReturnType<typeof rig>): string => text(one(r.root, 'you-pay'));
/** What the draft plans with: its assumptions, its price basis and its decisions. */
const planOf = (r: ReturnType<typeof rig>): unknown => { const d = last(r); return JSON.parse(JSON.stringify({ assume: d.assume, basis: d.input.priceBasis, invention: (d.input as { invention?: unknown }).invention, decisions: d.input.decisions ?? {} })); };
const lineAtRest = (r: ReturnType<typeof rig>): void => {
  assert.match(lineOf(r), /Change any row or group/, 'the line is at rest');
  assert.doesNotMatch(lineOf(r), /Undo/);
  assert.equal(wasIn(r.root, 'you-pay'), '', 'You pay shows no "was"');
};
const undoNow = async (r: ReturnType<typeof rig>): Promise<void> => { await click(one(r.root, 'change-undo')); await calm(); };
const openAssume = async (r: ReturnType<typeof rig>): Promise<void> => { if (byT(r.root, 'assume-drawer').length === 0) await click(one(r.root, 'assume-open')); };
/** Build or buy of the whole wizard, on the user's defaults, with a total that follows the price side. */
const lineRig = async (f: (r: ReturnType<typeof rig>) => Promise<void>, o: RigOpts = {}): Promise<void> => {
  await withRuns(BIG, async () => {
    cost34.on = true;
    const r = rig({ profiles: [AZB, SOT], settings: D_SETTINGS(), market: D_HOME, characters: PILOTS, skills: PILOT_SKILLS, extra: { prices: sidePrices }, ...o });
    try { await toBuild(r); await calm(); await f(r); } finally { planHook.fn = null; cost34.on = false; techTwo.on = false; r.view.dispose(); }
  });
};
const setCell = async (r: ReturnType<typeof rig>, hook: string, i: number, v: string): Promise<void> => { await openAssume(r); await setVal(byT(r.root, hook)[i]!, v); await calm(); };
const LINE_ROWS: Array<{ name: string; tech?: boolean; head: RegExp; make: (r: ReturnType<typeof rig>) => Promise<void> }> = [
  { name: 'Longest job', head: /^Longest job: 30 days → 7 days/, make: async (r) => { await click(optBy(r, 2)); } },
  { name: 'Prices', head: /^Price basis: Jita buy → Jita sell/, make: async (r) => { await openAssume(r); await click(byT(r.root, 'basis-pick')[0]!); } },
  { name: 'Home', head: /^Home market: .+ → Not used/, make: async (r) => { await openAssume(r); const u = one(r.root, 'home-use'); u.checked = false; u.fire('change', {}); } },
  { name: 'Hauling', head: /^Hauling: .+ → .+min 60/, make: async (r) => { await setCell(r, 'haul-set', 3, '60'); } },
  { name: 'Slots', head: /^Slots per pilot: Pilot B manufacturing .+ → 3/, make: async (r) => { await setCell(r, 'slots-set', 4, '3'); } },
  { name: 'Invention', tech: true, head: /^Invention skills: .+ → .+/, make: async (r) => { await setCell(r, 'inv-set', 0, '5'); } },
];
for (const row of LINE_ROWS) {
  test(`Review and Back: a ${row.name} change stays on the line, and Undo and Reset give the start back`, async () => {
    for (const how of ['Undo', 'Reset'] as const) {
      techTwo.on = row.tech === true;
      await lineRig(async (r) => {
        const start = planOf(r), pay = payOf(r);
        await row.make(r); await calm();
        const line = lineOf(r), paid = payOf(r);
        assert.match(line, row.head);
        assert.notDeepEqual(planOf(r), start, 'the change is in the draft');
        await reviewAndBack(r);
        assert.equal(lineOf(r), line, 'the line is the one the player left');
        assert.equal(payOf(r), paid, 'with You pay and its "was"');
        if (how === 'Undo') await undoNow(r); else { await resetNow(r.root); await calm(); }
        assert.deepEqual(planOf(r), start, `${how} puts the settings back`);
        assert.equal(payOf(r), pay, `${how} gives the earlier total`);
        lineAtRest(r);
      });
    }
  });
}

test('Review and Back: a Buy and two settings are taken back one at a time, also over a second visit to Review', async () => {
  await lineRig(async (r) => {
    const states = [planOf(r)];
    await openAssume(r); await click(byT(r.root, 'basis-pick')[0]!); await calm(); states.push(planOf(r));
    await g1Buy(r); await calm(); states.push(planOf(r));
    await setCell(r, 'slots-set', 4, '3');
    await reviewAndBack(r);
    assert.match(lineOf(r), /3 changes/);
    await undoNow(r);
    assert.deepEqual(planOf(r), states[2], 'the slots are back');
    await reviewAndBack(r);
    assert.match(lineOf(r), /2 changes/);
    await undoNow(r);
    assert.deepEqual(planOf(r), states[1], 'the Buy is back to Build');
    await undoNow(r);
    assert.deepEqual(planOf(r), states[0], 'the price side is back');
    lineAtRest(r);
  });
});

test('Review and Back: Next pressed while a change is being planned keeps the change and its Undo', async () => {
  await lineRig(async (r) => {
    const start = planOf(r), pay = payOf(r);
    const hold = holdFirstPlan();
    optBy(r, 2).fire('click', {});
    await flush();
    assert.ok(hold.held(), 'the change is being planned');
    await next(r.root);
    hold.release(); await calm();
    assert.equal(last(r).assume?.longestJobS, 7 * 86400, 'Review plans with the change');
    await click(one(r.root, 'back')); await calm();
    assert.match(lineOf(r), /^Longest job: 30 days → 7 days/);
    await undoNow(r);
    assert.deepEqual(planOf(r), start);
    assert.equal(payOf(r), pay);
    lineAtRest(r);
  });
});

test('Review and Back: Next pressed while a change is being planned, and that plan fails: the draft and the line still agree', async () => {
  await lineRig(async (r) => {
    const start = planOf(r);
    let fail!: () => void, taken = false;
    const gate = new Promise<void>((_, rej) => { fail = () => { rej(new Error('engine down')); }; });
    planHook.fn = async () => { if (!taken) { taken = true; await gate; } };
    optBy(r, 2).fire('click', {});
    await flush();
    assert.ok(taken);
    await next(r.root);
    fail(); await calm();
    // Review plans the draft as it was when the player left: the failed plan of the closed page takes nothing back under it.
    assert.equal(last(r).assume?.longestJobS, 7 * 86400);
    await click(one(r.root, 'back')); await calm();
    assert.match(lineOf(r), /^Longest job: 30 days → 7 days/);
    await undoNow(r);
    assert.deepEqual(planOf(r), start);
    lineAtRest(r);
  });
});

test('Review and Back: Next pressed while Reset is on its way lists what Reset had not put back, and Reset finishes it', async () => {
  await lineRig(async (r) => {
    const start = planOf(r), pay = payOf(r);
    await openAssume(r); await click(byT(r.root, 'basis-pick')[0]!); await calm();
    await setCell(r, 'slots-set', 4, '3');
    const hold = holdFirstPlan();
    one(r.root, 'change-reset').fire('click', {});
    await flush();
    await next(r.root);
    hold.release(); await calm(150);
    await click(one(r.root, 'back')); await calm();
    assert.match(lineOf(r), /Slots per pilot: Pilot B manufacturing .+ → 3/, 'the slots Reset had not reached are listed');
    await resetNow(r.root); await calm();
    assert.deepEqual(planOf(r), start);
    assert.equal(payOf(r), pay);
    lineAtRest(r);
  });
});

test('Review and Back: prices that moved on Review are the prices of the change line, its "was" and its Undo', async () => {
  let read = false;
  const on = new Set<() => void>();
  // An estimate of 13.00 (best bid 12.00) until the order book lands: 18.00 and 17.00.
  const cell = (t: number): PriceCell => (read
    ? { typeId: t, state: 'depth', pending: false, depth: { ladder: [{ price: 180000n, qty: 100000n }], buyLadder: [{ price: 170000n, qty: 100000n }], fetchedAt: SIDE_AT, expiresAt: SIDE_EXP, pages: 1 } }
    : { typeId: t, state: 'estimate', pending: false, estimate: { unit: 130000n, asOf: '2026-12-04T11:56:00Z', hub: 'jita', book: { buy: 120000n } } }) as unknown as PriceCell;
  const prices = { ...(sidePrices as object), cell, on: (f: () => void) => { on.add(f); return () => { on.delete(f); }; } } as unknown as WizardDeps['prices'];
  await lineRig(async (r) => {
    const start = planOf(r);
    await openAssume(r); await click(byT(r.root, 'basis-pick')[0]!); await calm();
    assert.match(lineOf(r), /Total 2,500 ISK → 2,600 ISK/);
    await reviewAndBack(r, async () => { read = true; for (const f of [...on]) f(); await calm(); });
    await calm();
    assert.match(lineOf(r), /^Price basis: Jita buy → Jita sell · Total 3,500 ISK → 3,600 ISK/, 'both ends of the change at the new prices');
    assert.match(wasIn(r.root, 'you-pay'), /3,500 ISK/, 'and the "was"');
    await undoNow(r);
    assert.deepEqual(planOf(r), start);
    assert.match(payOf(r), /^You pay3,500 ISK/, 'the total of the start at the prices now');
    lineAtRest(r);
  }, { extra: { prices, repriceMs: 5 } });
});

test('Review and Back: a setting changed again on Review joins its change; put back on Review, the change is gone', async () => {
  await lineRig(async (r) => {
    const start = planOf(r);
    await setCell(r, 'slots-set', 4, '3');
    await reviewAndBack(r, () => setCell(r, 'slots-set', 4, '5'));
    assert.match(lineOf(r), /^Slots per pilot: Pilot B manufacturing .+ → 5/, 'one change, from the value before both');
    assert.doesNotMatch(lineOf(r), /changes/);
    await undoNow(r);
    assert.deepEqual(planOf(r), start);
    lineAtRest(r);
    await openAssume(r); await click(byT(r.root, 'basis-pick')[0]!); await calm();
    await reviewAndBack(r, async () => { await openAssume(r); await click(byT(r.root, 'basis-pick')[1]!); await calm(); });
    assert.equal(basisOf(r)?.side, 'buy');
    lineAtRest(r);
  });
});

test('Review and Back: a setting changed on Review only is no change of the line', async () => {
  await lineRig(async (r) => {
    await reviewAndBack(r, () => setCell(r, 'slots-set', 4, '5'));
    assert.equal(last(r).assume?.slotLimits?.['90000002']?.manufacturing, 5);
    lineAtRest(r);
  });
});

test('Back to step 1: the changes stay when nothing there changed, and another quantity drops them', async () => {
  await lineRig(async (r) => {
    const walk = async (qty: string | null): Promise<void> => {
      for (let i = 0; i < 5; i++) await click(one(r.root, 'back'));
      assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '1');
      if (qty !== null) await type(r.root, 'qty', qty);
      for (let i = 0; i < 5; i++) { await next(r.root); await calm(10); }
      assert.equal(one(r.root, 'step-body').getAttribute('data-id'), '6');
      await calm();
    };
    await click(optBy(r, 2)); await calm();
    await walk(null);
    assert.match(lineOf(r), /^Longest job: 30 days → 7 days/, 'the same project: the change is still listed');
    await walk('2');
    assert.equal(last(r).assume?.longestJobS, 7 * 86400, 'the setting itself stays');
    lineAtRest(r);
  });
});

test('Continue on a stored draft: the line is at rest, the changes are not stored', async () => {
  await withRuns(BIG, async () => {
    const storage = new FakeStorage();
    const a = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
    await toBuild(a);
    await click(optBy(a, 2)); await calm();
    await reviewAndBack(a);
    assert.match(lineOf(a), /Undo/);
    a.view.dispose();
    const b = rig({ profiles: [AZB, SOT], store: await Store.open(storage) });
    try {
      await b.view.ready;
      await click(one(b.root, 'draft-continue')); await calm();
      assert.equal(one(b.root, 'step-body').getAttribute('data-id'), '6');
      assert.equal(last(b).assume?.longestJobS, 7 * 86400);
      lineAtRest(b);
    } finally { b.view.dispose(); }
  });
});
