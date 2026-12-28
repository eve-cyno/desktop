// A small Build or buy rig for the view tests. test/wizard.test.ts keeps its fixtures private (importing it would run its whole
// suite), so this is a trimmed copy of its chain world: Avatar (a) <- Engine (b) <- Carbide (c) <- Tritanium (d), Pyerite (e) under b,
// Mexallon (f) under a. The plan call honours the decisions the wizard sends (a Buy turns the node into a bought node and takes the
// nodes below it out; a split buys part of a built node), so a test can start from an off-default plan.
import { doc, mount } from '../fakedom.js';
import type { El } from '../fakedom.js';
import { FakeAssets } from './assets.js';
import { createAssetsSource } from '../../src/assets/client.js';
import { IconLoader } from '../../src/ui/item.js';
import { newState } from '../../src/ui/wizard-steps.js';
import type { WizardDeps } from '../../src/ui/wizard-steps.js';
import { stepBuild } from '../../src/ui/wizard-late.js';
import type { PriceCell } from '../../src/prices/cache.js';
import type { FacilityProfile } from '../../src/facilities/model.js';

export const AVATAR = 11567, ENGINE = 21009, CARBIDE = 16671, TRIT = 34, PYER = 35, MEXA = 36;
/** Distinct names, so a test tells the rows apart by name (the engine's recipe call answers with them). */
export const NAMES: Record<number, string> = { [AVATAR]: 'Avatar', [ENGINE]: 'Engine', [CARBIDE]: 'Carbide', [TRIT]: 'Tritanium', [PYER]: 'Pyerite', [MEXA]: 'Mexallon' };
/** The first type id of the `many` extra built rows (x1, x2, ...) a test asks for. */
export const MANY = 90000;
export const SOTIYO = 35827, SYSTEM = 30000021;
export const NOW = Date.parse('2026-12-04T12:00:00Z');
export const SOT: FacilityProfile = { id: '01900000-1111-7111-8111-111111111111', label: 'Sotiyo Forge', kind: 'structure', structureTypeId: SOTIYO, systemId: SYSTEM, security: 'null', rigTypeIds: [], source: {} } as FacilityProfile;

export const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
export const one = (root: El, t: string): El => { const x = byT(root, t); if (x.length !== 1) throw new Error(`${t} x${x.length}`); return x[0]!; };
export const flush = async (): Promise<void> => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
export const text = (e: El): string => e.textContent.replace(/\s+/g, ' ').trim();

/** Per type: the units the plan needs, the stock it holds and the hub's unit sell and best bid (hundredths of ISK); a price of null leaves the type unpriced. */
export interface Leaf { typeId: number; demand: number; stock: number; sell: number | null; bid: number | null }
export interface World {
  /** Demand and stock of the built nodes (b Engine, c Carbide); a node with stock above its demand is covered. */
  b: { demand: number; stock: number }; c: { demand: number; stock: number };
  /** Leaves: d Tritanium (under c), e Pyerite (under b), f Mexallon (under a). */
  d: Leaf; e: Leaf; f: Leaf;
}
export const world = (o: Partial<World> = {}): World => ({
  b: { demand: 100, stock: 0 }, c: { demand: 100, stock: 20 },
  d: { typeId: TRIT, demand: 100, stock: 30, sell: 500, bid: 450 },
  e: { typeId: PYER, demand: 200, stock: 0, sell: 800, bid: 720 },
  f: { typeId: MEXA, demand: 50, stock: 50, sell: 1200, bid: 1100 },
  ...o,
});
/** The price of a built or bought node of the chain, hundredths a unit: what buying the whole demand of it costs. */
const BUY_UNIT: Record<number, number> = { [ENGINE]: 5000, [CARBIDE]: 1300 };

/** A hub cell with a one-step ladder on each side. */
export const depthCell = (typeId: number, sell: number, bid: number): PriceCell => ({ typeId, state: 'depth', pending: false, depth: { ladder: [{ price: BigInt(sell), qty: 1_000_000n }], buyLadder: [{ price: BigInt(bid), qty: 1_000_000n }], fetchedAt: '2026-12-04T11:59:00Z', expiresAt: '2026-12-04T13:00:00Z', pages: 1 } }) as unknown as PriceCell;
export const cellsOf = (w: World, extra: Record<number, [number, number] | null> = {}): Map<number, PriceCell> => {
  const m = new Map<number, PriceCell>();
  const put = (t: number, sell: number | null, bid: number | null): void => { if (sell !== null && bid !== null) m.set(t, depthCell(t, sell, bid)); };
  for (const l of [w.d, w.e, w.f]) put(l.typeId, l.sell, l.bid);
  put(ENGINE, BUY_UNIT[ENGINE]!, 4800); put(CARBIDE, BUY_UNIT[CARBIDE]!, 1250);
  for (const [t, v] of Object.entries(extra)) { m.delete(Number(t)); if (v !== null) put(Number(t), v[0], v[1]); }
  return m;
};

/** edges: the jobs carry their inputs, so the plan has `takes` (the Tree view's edges); shared: Avatar also takes Carbide, which Engine takes (one type under two parents). */
export function engine(w: World, edges = false, shared = false, unpriced: readonly string[] = [], many = 0, blocked: readonly string[] = [], formula?: number) {
  const calls: Array<{ op: string; p: unknown }> = [];
  const days = (d: number): number => d * 86400;
  return {
    calls,
    async search() { return []; },
    async recipe(p: { typeId: number }) { calls.push({ op: 'recipe', p }); return { typeId: p.typeId, name: NAMES[p.typeId] ?? `Type ${p.typeId}`, blueprint: false, marketOnly: false, activities: p.typeId !== CARBIDE || formula === undefined ? [] : [{ kind: 'reaction', activity: 11, blueprintId: formula, blueprintName: 'Carbide Formula', inputs: [], outputs: [{ typeId: CARBIDE, quantity: 1 }] }] }; },
    async catalog() { return { structures: [], filters: [{ id: 1, name: 'Capital ships', groups: [30], categories: [] }, { id: 2, name: 'Capital components', groups: [913], categories: [] }, { id: 3, name: 'Reactions', groups: [429], categories: [] }] }; },
    async facilityTerms(req: { filterId?: number; productTypeId?: number; activity: number }) {
      const block = (f: number) => ({ structureE4: f, securityE4: 10000, rigs: [], rigOverlap: 'multiply', rigFactorsE10: [] });
      const group = req.filterId === 1 ? 30 : req.filterId === 2 ? 913 : 429;
      return { rows: [{ groupId: group, typeId: 0, material: block(9900), time: block(7500), canBuild: true, warnings: [] }] };
    },
    async assist() { return { finish: 0, finishAll: 0, finishSingle: 0, finishChange: 0, proposals: [], unplaced: [], warnings: [] }; },
    async plan(p: Record<string, unknown>) {
      calls.push({ op: 'plan', p: structuredClone(p) });
      const dec = (p.decisions ?? {}) as Record<string, { choice?: string; buyQuantity?: number }>;
      const bought = (k: string): boolean => dec[k]?.choice === 'buy';
      const split = (k: string): number => dec[k]?.buyQuantity ?? 0;
      const gone = new Set<string>();
      // A shared Carbide stays live under Avatar when Engine is bought.
      if (bought('b')) for (const k of ['c', 'd', 'e']) if (!(shared && (k === 'c' || k === 'd'))) gone.add(k);
      if (bought('c')) gone.add('d');
      if (bought('a')) for (const k of ['b', 'c', 'd', 'e', 'f']) gone.add(k);
      // A blocked Engine has no job and takes nothing below it into the plan (the engine lists those inputs with no demand; the rig leaves them out).
      if (blocked.includes('b') && !bought('b')) for (const k of ['c', 'd', 'e']) gone.add(k);
      const jobs: Array<Record<string, unknown>> = [];
      let t = 0;
      const job = (key: string, typeId: number, activity: number, d: number, ins: Array<[number, number]>): void => {
        if (gone.has(key) || bought(key) || blocked.includes(key)) return;
        jobs.push({ id: key, typeId, activity, seconds: days(d), start: t, end: t + days(d), ...(edges ? { inputs: ins.map(([typeId, quantity]) => ({ typeId, quantity })) } : {}) }); t += days(d);
      };
      job('c', CARBIDE, 11, 1, [[TRIT, w.d.demand]]); job('b', ENGINE, 1, 2, [[CARBIDE, w.c.demand], [PYER, w.e.demand]]);
      job('a', AVATAR, 1, 3, [[ENGINE, w.b.demand], [MEXA, w.f.demand], ...(shared ? [[CARBIDE, 30] as [number, number]] : []), ...Array.from({ length: many }, (_, i): [number, number] => [MANY + i, 10])]);
      for (let i = 0; i < many; i++) job(`x${i + 1}`, MANY + i, 1, 1, []);
      const node = (key: string, typeId: number, kind: string, activity: number, depth: number, stage: string | undefined, demand: number, stock: number, buildCost: number | null, buyCost: number | null) =>
        ({ key, typeId, kind, activity, depth, ...(stage !== undefined ? { stage } : {}), demand, stock, buildCost, buyCost, jobIds: jobs.some((j) => j.id === key) ? [key] : [] });
      const price = (l: Leaf, q: number): number | null => (l.sell === null ? null : l.sell * q);
      const need = (n: { demand: number; stock: number }): number => Math.max(0, n.demand - n.stock);
      const nodes: Array<Record<string, unknown>> = [];
      const buy: Array<{ typeId: number; quantity: number }> = [];
      nodes.push(node('a', AVATAR, 'manufacturing', 1, 0, 'hull-assembly', 1, 0, 150000, null));
      if (!gone.has('b')) {
        if (bought('b')) { nodes.push({ ...node('b', ENGINE, 'leaf', 0, 1, 'capital-components', w.b.demand, w.b.stock, null, BUY_UNIT[ENGINE]! * need(w.b)), rebuildKey: 'b' }); if (need(w.b) > 0) buy.push({ typeId: ENGINE, quantity: need(w.b) }); }
        else {
          nodes.push(node('b', ENGINE, 'manufacturing', 1, 1, 'capital-components', w.b.demand, w.b.stock, 40000, unpriced.includes('b') ? null : BUY_UNIT[ENGINE]! * need(w.b)));
          if (split('b') > 0) buy.push({ typeId: ENGINE, quantity: split('b') });
        }
      }
      if (!gone.has('c')) {
        if (bought('c')) { nodes.push({ ...node('c', CARBIDE, 'leaf', 0, 2, 'reactions', w.c.demand, w.c.stock, null, BUY_UNIT[CARBIDE]! * need(w.c)), rebuildKey: 'c' }); if (need(w.c) > 0) buy.push({ typeId: CARBIDE, quantity: need(w.c) }); }
        else nodes.push(node('c', CARBIDE, 'reaction', 11, 2, 'reactions', w.c.demand, w.c.stock, 10000, unpriced.includes('c') ? null : BUY_UNIT[CARBIDE]! * need(w.c)));
      }
      const leaf = (key: string, l: Leaf, depth: number): void => {
        if (gone.has(key)) return;
        nodes.push(node(key, l.typeId, 'buy', 0, depth, undefined, l.demand, l.stock, null, price(l, need(l))));
        if (need(l) > 0) buy.push({ typeId: l.typeId, quantity: need(l) });
      };
      for (let i = 0; i < many; i++) nodes.push(node(`x${i + 1}`, MANY + i, 'manufacturing', 1, 1, 'capital-components', 10, 0, 100, 500));
      leaf('d', w.d, 3); leaf('e', w.e, 2); leaf('f', w.f, 1);
      // As the engine: a bought row costs its price and saves its Build cost; one below a bought row the plan leaves out changes nothing.
      const swapped = (bought('b') && !gone.has('b') ? BUY_UNIT[ENGINE]! * need(w.b) - 40000 : 0) + (bought('c') && !gone.has('c') ? BUY_UNIT[CARBIDE]! * need(w.c) - 10000 : 0)
        + Array.from({ length: many }, (_, i) => (bought(`x${i + 1}`) ? 400 : 0)).reduce<number>((x, y) => x + y, 0);
      return {
        nodes, criticalPath: ['b', 'a'], jobs,
        totals: { incomplete: false, cost: { total: 200000 + swapped, fees: 3000 }, jobs: jobs.length, manufacturingRuns: 2, reactionRuns: 1 },
        warnings: [
          ...(blocked.includes('b') ? [{ code: 'supercap_requires_sotiyo', node: `${ENGINE}:1`, typeId: ENGINE, severity: 'blocking' }] : []),
          // 'orphan': a blocked node the plan has no node for, so it is in no group (the Raw note still has to say blocked items are left out).
          ...(blocked.includes('orphan') ? [{ code: 'supercap_requires_sotiyo', node: '99999:1', typeId: 99999, severity: 'blocking' }] : []),
        ], buyList: buy,
      };
    },
  };
}

export interface RigOpts {
  world?: World; extra?: Record<number, [number, number] | null>;
  basis?: NonNullable<ReturnType<typeof newState>['basis']> | null;
  dec?: string[]; split?: Record<string, number>;
  slots?: Record<string, Record<string, number>>;
  /** A hub price the test changes between draws. */
  cells?: Map<number, PriceCell>;
  /** Replaces members of the fake price cache, such as the Home market's read. */
  market?: Partial<WizardDeps['prices']>;
  /** My market (the draft's Home) and what its sell ladder holds per type: a unit price and a quantity, hundredths of ISK. A type with no entry was not read; with `read` it was, and has nothing on sale there. */
  home?: { market: NonNullable<ReturnType<typeof newState>['basis']>['home']; ladder: Record<number, { price: number; qty: number }>; read?: boolean };
  /** The jobs carry their inputs (the plan has edges), and with `shared` Carbide hangs under two parents. */
  edges?: boolean; shared?: boolean;
  /** Built nodes ('b', 'c') the plan could not price: their buyCost is null (the no-price row). */
  unpriced?: string[];
  /** The container width the body reports (the fake DOM has no layout): 420 is the narrow frame. */
  width?: number;
  /** This many extra built rows (x1, x2, ...) under Avatar, each with a job, a price and a stage, so a Tree has more timed rows than the eager twelve. */
  many?: number;
  /** Node keys the engine could not plan ('b', Engine, is a node in a group; 'orphan' is a blocked node in no group): no job, a blocking supercap_requires_sotiyo warning. */
  blocked?: string[];
  /** The reaction formula of Carbide, which no pilot owns: the plan buys it when it builds Carbide, at the price in `cells`. */
  formula?: number;
  /** The price reads still running: the cache reports this many of this many types read. */
  reading?: { n: number; m: number };
  /** Wizard deps the test sets itself (the debounce, the yield hook, the plan time limit). */
  deps?: Partial<WizardDeps>;
  /** Stands between the page and the fake engine's plan call: the test decides when `run` answers. */
  gate?: (p: Record<string, unknown>, run: () => Promise<unknown>) => Promise<unknown>;
}

/** Build or buy over a hand-built wizard state; the body is mounted, so `data-w` and focus work as in the page. */
export async function buildRig(o: RigOpts = {}) {
  (globalThis as { document: unknown }).document = doc;
  const w = o.world ?? world();
  const cl = engine(w, o.edges === true || o.shared === true, o.shared === true, o.unpriced, o.many, o.blocked, o.formula);
  const gate = o.gate;
  if (gate !== undefined) { const run = cl.plan.bind(cl); cl.plan = ((p: Record<string, unknown>) => gate(p, () => run(p))) as typeof cl.plan; }
  const cells = o.cells ?? cellsOf(w, o.extra);
  const fake = new FakeAssets();
  const store = {
    listFacilities: () => [structuredClone(SOT)], putFacility: async () => undefined, getDraft: (): unknown => null, putDraft: async () => undefined, clearDraft: async () => undefined,
  };
  const ladder = o.home?.ladder ?? {};
  const marketCell = (_m: unknown, t: number): unknown => (ladder[t] === undefined && o.home?.read !== true ? undefined : { typeId: t, pending: false, depth: { ladder: ladder[t] === undefined ? [] : [{ price: BigInt(ladder[t]!.price), qty: BigInt(ladder[t]!.qty) }], fetchedAt: '2026-12-04T11:59:00Z', expiresAt: '2026-12-04T13:00:00Z', pages: 1 } });
  const heard = new Set<() => void>();
  const prices = { request: () => undefined, cell: (t: number) => cells.get(t), requestMarket: async () => undefined, marketCell, on: (cb: () => void) => { heard.add(cb); return () => { heard.delete(cb); }; }, ...(o.reading === undefined ? {} : { readCount: () => o.reading }), ...o.market } as unknown as WizardDeps['prices'];
  // The job fees were read; the fake engine does not count them, a plan without them only has no best-price marks.
  const fees = {
    adjustedPrices: async () => ({ ok: true, data: new Map([AVATAR, ENGINE, CARBIDE, TRIT, PYER, MEXA].map((t) => [t, 100n])) }),
    costIndices: async () => ({ ok: true, data: new Map([[SYSTEM, { manufacturing: 500, reaction: 500 }]]) }),
  } as unknown as NonNullable<WizardDeps['fees']>;
  const deps: WizardDeps = {
    store, client: cl as unknown as WizardDeps['client'], assets: createAssetsSource({ call: (p) => fake.call(p) }), clock: { now: () => NOW }, debounceMs: 0,
    prices, characters: [{ id: 90000001, name: 'Pilot A' }], fees, ...o.deps,
  };
  const s = newState();
  s.selected = { typeId: AVATAR, name: 'Avatar', group: 30, category: 6 } as never;
  s.profiles = [SOT];
  s.pick = { 'group:30': SOT.id };
  if (o.basis !== undefined && o.basis !== null) s.basis = structuredClone(o.basis);
  if (o.home !== undefined) s.basis = { ...(s.basis ?? { v: 2, side: 'sell', hub: 'jita', from: { side: false, home: false, haul: false } }), home: o.home.market } as never;
  for (const k of o.dec ?? []) s.dec.add(k);
  for (const [k, q] of Object.entries(o.split ?? {})) s.buyQty.set(k, q);
  if (o.slots !== undefined) s.assume = { ...s.assume, slotLimits: structuredClone(o.slots) as never };
  const ctx = { deps, s, icons: new IconLoader(null), changed: () => undefined };
  const body = mount(doc.createElement('div'));
  if (o.width !== undefined) body.clientWidth = o.width;
  const view = stepBuild(ctx, body as unknown as HTMLElement);
  await flush(); await flush(); await flush();
  const plans = (): number => cl.calls.filter((c) => c.op === 'plan').length;
  /** A price event: what the test changed in `cells` is told to the page. */
  const pricesChanged = (): void => { for (const cb of [...heard]) cb(); };
  return { body, view, s, ctx, cl, cells, plans, pricesChanged, close: (): void => { view.dispose?.(); } };
}
export type Rig = Awaited<ReturnType<typeof buildRig>>;
