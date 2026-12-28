// Create plans on free stock on the real engine. Two earlier reserving projects (Pilot A's
// Avatar, Pilot B's Parts) hold part of one stock; a third project created on the same live reads must take only what they left free,
// and its stored cost must be the cost a re-price of the same revision finds (Track nets the stock the same way, track/input.ts). Every
// expected number comes from the fixture or the engine's own answer, never a constant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './fakes/storage.js';
import { engineHelper } from './fakes/oracle.js';
import { Store } from '../src/store/store.js';
import { createFromDraft } from '../src/project/create.js';
import type { CreateDeps } from '../src/project/create.js';
import { planOnce } from '../src/plan/run.js';
import type { PlanClient } from '../src/plan/run.js';
import { buildSnapshots } from '../src/plan/snapshots.js';
import type { Live } from '../src/plan/snapshots.js';
import { ZERO_SKILLS } from '../src/ui/wizard-steps.js';
import { buildTrackInput } from '../src/track/input.js';
import { addClaims, emptyReserved, freeStock } from '../src/track/reserve.js';
import type { Reserved } from '../src/track/reserve.js';
import type { PlanInput } from '../src/plan/input.js';

const SOTIYO = 1045000000001, TATARA = 1045000000002, JITA = 60003760;
const AVATAR = 11567, PARTS = 21037, DC2 = 2048;
const SOT_ID = '01900000-1111-7111-8111-111111111111', TAT_ID = '01900000-2222-7222-8222-222222222222';
const MINERALS = new Map([[34, 5], [35, 12], [36, 70], [37, 150], [38, 800], [39, 1500], [40, 2500]]);
const priceOf = (t: number): number => MINERALS.get(t) ?? 5 + (t * 7919) % 90000;
const homeOf = (t: number): number => Math.max(1, Math.round(priceOf(t) * 90 / 100));
const INDICES = { 30004756: { 1: 200, 3: 210, 4: 220, 5: 230, 8: 240, 11: 250 } };
const facilities = {
  [SOT_ID]: { structureTypeId: 35827, rigTypeIds: [37180], security: 'null', systemId: 30004756, placeId: SOTIYO },
  [TAT_ID]: { structureTypeId: 35836, rigTypeIds: [], security: 'null', systemId: 30004756, placeId: TATARA },
};
const input = (typeId: number, quantity: number): PlanInput => ({
  targets: [{ typeId, quantity, goal: 'build' }], pi: 'bought', me: 0, te: 0, split: { maxProductionLimit: false, thirtyDays: false },
  facilities, assign: { 'activity:1': SOT_ID, 'activity:11': TAT_ID }, stockPlaces: [SOTIYO, TATARA, JITA].sort((a, b) => a - b), reserve: { reserve: true },
} as unknown as PlanInput);
type Node = { typeId: number; kind: string; demand: number };
type Answer = { nodes?: Node[]; totals: { incomplete: boolean; cost: { total: string | number } } };

test('Create (Q7d, C1): a new project plans on the stock earlier reserving projects left free, at the cost a re-price finds', { timeout: 900_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const { client: real } = await h.realClient();
  try {
    const PRICES: Record<number, { unit: bigint; source: string }> = {};
    const ADJ: Record<number, bigint> = {};
    let stockOverride: Record<number, Record<number, number>> | null = null;
    // Prices, adjusted prices and indices are injected into every Plan call; the stock is the call's own unless a check overrides it.
    const client: PlanClient & Pick<CreateDeps['client'], 'recipe' | 'search'> = { recipe: (...a) => real.recipe(...a), search: (...a) => real.search(...a), plan: async (p) => {
      const snapshots: Record<string, unknown> = { ...((p.snapshots as object | undefined) ?? {}), prices: { ...PRICES }, adjustedPrices: { ...ADJ }, indices: INDICES };
      if (stockOverride !== null) { if (Object.keys(stockOverride).length > 0) snapshots.stock = stockOverride; else delete snapshots.stock; }
      return real.plan({ ...p, snapshots });
    } };
    const now = Date.parse('2026-12-20T12:00:00Z');
    const dryLive: Live = { now, skills: ZERO_SKILLS };
    const types = new Set<number>();
    for (const [ty, q] of [[AVATAR, 1], [PARTS, 200000], [DC2, 100]] as const) {
      for (const n of ((await planOnce(client, { input: input(ty, q) }, dryLive)).result as Answer).nodes ?? []) types.add(n.typeId);
    }
    for (const ty of types) { PRICES[ty] = { unit: BigInt(homeOf(ty)) * 100n, source: 'top' }; ADJ[ty] = BigInt(priceOf(ty)) * 100n; }

    // Seed-style stock: about half the bought inputs of a dry Avatar plan, spread over the three places, all held by Pilot A.
    const places = [SOTIYO, TATARA, JITA];
    const mineral = (ty: number): boolean => ty >= 34 && ty <= 40;
    const dry = (await planOnce(client, { input: input(AVATAR, 1) }, dryLive)).result as Answer;
    const stock = (dry.nodes ?? []).filter((n) => n.kind !== 'job' && n.kind !== 'build' && n.demand > 0).filter((n, i) => i % 2 === 0 || mineral(n.typeId))
      .map((n, i) => ({ typeId: n.typeId, placeId: places[i % 3]!, holder: 'char' as const, ownerKey: '90000201', flagClass: 'hangar' as const,
        quantity: mineral(n.typeId) ? n.demand + 1 : Math.max(1, Math.floor(n.demand / (i % 3 === 0 ? 1 : 2))) }));
    assert.ok(stock.length > 0, 'the fixture holds stock');
    const live = { now, skills: ZERO_SKILLS, stock, stockAsOf: now - 41 * 60000 } as unknown as Live;

    const store = await Store.open(new FakeStorage(), { now: () => now });
    let reserved: Reserved = emptyReserved();
    let made = 0;
    const make = async (name: string, ty: number, q: number): Promise<string> => {
      const at = now - 48 * 3600000 + (made++) * 1000;
      const deps = { store, client, live, clock: { now: () => at }, reserved: () => reserved };
      const r = await createFromDraft({ name, input: input(ty, q), formulas: [] }, deps as CreateDeps);
      assert.ok(r.ok, r.ok ? '' : r.text);
      reserved = addClaims(reserved, store.getRev(r.id, 1)!.basis?.claims ?? [], r.id);
      return r.id;
    };
    await make('Pilot A Avatar', AVATAR, 1);
    await make('Pilot B Parts', PARTS, 200000);
    const held = reserved;
    assert.ok(held.units.size > 0, 'the two earlier projects reserve stock');
    const D = await make('DC II', DC2, 100);
    const rev = store.getRev(D, 1)!;

    // 1. The stored cost is the cost of the same revision on the stock Track gives it (track/input.ts nets the stock by ctx.reserved).
    const track = buildTrackInput(rev, [], { ...live, stockAsOf: now - 41 * 60000, jobsAsOf: null }, { reserved: held });
    stockOverride = (track.snapshots.stock ?? {}) as Record<number, Record<number, number>>;
    const replan = (await planOnce(client, { input: rev.input as PlanInput }, live, { frozen: true })).result as Answer;
    stockOverride = null;
    assert.equal(replan.totals.incomplete, false, 'the re-price prices every part');
    const entry = store.getProjectIndex().find((e) => e.id === D)!;
    assert.equal(entry.summary.costTotal, String(BigInt(replan.totals.cost.total)), 'Create stores the cost a re-price on free stock finds');
    // 2. No claim of the new project exceeds the free stock at its place.
    const free = freeStock(buildSnapshots(live).stock ?? {}, held);
    const took = new Map<string, number>();
    for (const c of rev.basis?.claims ?? []) took.set(`${c.place}:${c.typeId}`, (took.get(`${c.place}:${c.typeId}`) ?? 0) + c.quantity);
    assert.ok(took.size > 0, 'the new project takes stock');
    const over = [...took].filter(([k, q]) => { const [p, ty] = k.split(':').map(Number); return q > (free[p!]?.[ty!] ?? 0); });
    assert.deepEqual(over, [], `claims over the free stock: ${JSON.stringify(over)}`);

  } finally { real.dispose(); }
});
