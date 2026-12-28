// On the real Industry engine: what Review says about its prices against what the engine charged. The amounts are worked out again
// here from the books below and the engine's own buy list, so neither the wizard's price code nor its record of a plan is taken at its word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOW, ONE, PRICED_FROM_START, byT, one, rig, text, until } from './fakes/guard-rig.js';
import { FakeStorage } from './fakes/storage.js';
import { Store } from '../src/store/store.js';
import { copyFor, readDefaults } from '../src/plan/defaults.js';
import { IconLoader } from '../src/ui/item.js';
import { basisText, unhauledText } from '../src/ui/basis-text.js';
import { newState } from '../src/ui/wizard-steps.js';
import type { Ctx, WizardDeps } from '../src/ui/wizard-steps.js';
import { fullPlan, planLike, pricedFrom } from '../src/ui/wizard-plan.js';
import { formulasOf } from '../src/project/total.js';
import type { FPlan } from '../src/ui/wizard-plan.js';

// Hundredths of ISK. Every source has its own price, so a sum tells them apart. Each item is 2 m3, hauled at 7.77 ISK a m3.
const SELL = 100_003n, BID = 90_001n, HOME = 50_021n, HAUL_UNIT = 1_554n;
const HAULING = { rateH: 777, feeE4: 0, maxM3E4: 3_600_000_000, minRewardH: 0 };
const MUCH = 10n ** 12n;
const STATION = { v: 1, kind: 'station', stationId: 60099999, systemId: 30000001, regionId: 10000001, name: 'Keepstar Hall' } as const;
const at = { fetchedAt: new Date(NOW - 60_000).toISOString(), expiresAt: new Date(NOW + 300_000).toISOString() };

interface Case { home?: 'station' | 'jita'; /** Units of each item on sale at Home. */ held?: bigint; side?: 'sell' | 'buy'; haul?: boolean; /** The hub's buy orders: for every item, for Tritanium only (`ore`), or for none. */ bids?: false | 'ore'; /** Nobody sells or buys Tritanium at the hub; Home sells `held` of it and enough of the rest. */ oreAtHomeOnly?: boolean; /** Every read of a Home book fails. */ homeFails?: boolean }
const heldAt = (o: Case, typeId: number): bigint => (o.oreAtHomeOnly === true && typeId !== 34 ? MUCH : o.held ?? 0n);
/** A wizard whose defaults (side, Home, hauling) are the case's. */
async function open(o: Case): Promise<Awaited<ReturnType<typeof rig>>> {
  const storage = new FakeStorage();
  const store = await Store.open(storage, { now: () => NOW });
  await store.setSettings({ defaults: { side: o.side ?? 'sell', ...(o.haul === true ? { haul: HAULING } : {}) } });
  if (o.home !== undefined) await store.setMarket(o.home === 'jita' ? { v: 1, kind: 'hub', hub: 'jita' } : STATION);
  const read = new Set<number>();
  const prices = {
    request: () => undefined, on: () => () => undefined,
    cell: (typeId: number) => ({ typeId, state: 'depth', pending: false, depth: { ladder: o.oreAtHomeOnly === true && typeId === 34 ? [] : [{ price: SELL, qty: MUCH }], buyLadder: (o.oreAtHomeOnly === true && typeId === 34) || o.bids === false || (o.bids === 'ore' && typeId !== 34) ? [] : [{ price: BID, qty: MUCH }], ...at } }),
    requestMarket: async (_m: unknown, ids: readonly number[]) => { for (const t of ids) read.add(t); },
    marketCell: (_m: unknown, typeId: number) => (o.homeFails === true && read.has(typeId) ? { typeId, pending: false, error: { code: 'http_503', at: NOW } } : read.has(typeId) ? { typeId, pending: false, depth: { ladder: (o.held ?? 0n) > 0n ? [{ price: HOME, qty: heldAt(o, typeId) }] : [], ...at } } : undefined),
  } as unknown as WizardDeps['prices'];
  return rig(ONE, storage, { ...PRICED_FROM_START, more: { prices, volumes: async (ids) => new Map(ids.map((t) => [t, 2] as const)) } });
}

/** What the engine charged for its buy list, and the same list paid from the books above: Home first, then the hub. */
function paid(answer: unknown, o: Case, own: (typeId: number) => bigint | null = () => null): { engine: bigint; books: bigint; home: bigint; hub: bigint; noBid: Set<number>; formulas: Set<number> } {
  const a = answer as { buyList: Array<{ typeId: number; quantity: number }>; totals: { cost: Record<string, unknown> } };
  const out = { engine: BigInt(a.totals.cost.buy as bigint), books: 0n, home: 0n, hub: 0n, noBid: new Set<number>(), formulas: new Set<number>() };
  const bid = (t: number): boolean => o.side === 'buy' && o.bids !== false && (o.bids !== 'ore' || t === 34);
  for (const b of a.buyList) {
    const q = BigInt(b.quantity), mine = own(b.typeId);
    if (mine !== null) { out.books += q * mine; continue; }
    const held = o.home === 'station' ? heldAt(o, b.typeId) : 0n;
    // With no price at the hub the engine takes the Home price for the units Home does not have too.
    const h = q < held || (o.oreAtHomeOnly === true && b.typeId === 34) ? q : held;
    out.home += h; out.hub += q - h;
    out.books += h * HOME + (q - h) * ((bid(b.typeId) ? BID : SELL) + (o.haul === true && o.home !== 'jita' ? HAUL_UNIT : 0n));
    if (h < q && o.side === 'buy' && !bid(b.typeId)) out.noBid.add(b.typeId);
  }
  // One of each reaction formula is bought too: the pilot owns none. The engine does not charge for them. A formula is always priced at the hub's sell
  // orders (also at hub buy), so it is never a "no buy orders" item; Home, when it sells any, fills the one unit first.
  for (const f of formulasOf(answer) ?? []) if (o.side === 'buy' && !(o.home === 'station' && (o.held ?? 0n) > 0n)) out.formulas.add(f.typeId);
  return out;
}
const debug = (answer: unknown): string => JSON.stringify((answer as { totals: unknown }).totals, (_k, v) => (typeof v === 'bigint' ? `${v}` : v));

const REST = ' Fill the hauling fields on Projects › Defaults, then use them for this project.';
const ALL_HUB = `The prices above are Jita prices without the cost of moving them.${REST}`;
const PART_HUB = `The prices above leave out the cost of moving what you buy at Jita.${REST}`;
const CASES: ReadonlyArray<readonly [name: string, o: Case, line: string, notice: string | null, from: 'home' | 'hub' | 'both']> = [
  ['Home sell with the rest from the hub, hauled', { home: 'station', held: 40n, haul: true }, 'Priced at Keepstar Hall sell first, then Jita sell for the rest, with hauling from Jita.', null, 'both'],
  ['Home sell with the rest from the hub, not hauled', { home: 'station', held: 40n }, 'Priced at Keepstar Hall sell first, then Jita sell for the rest.', PART_HUB, 'both'],
  ['Home sell with the rest from hub buy orders, hauled', { home: 'station', held: 40n, side: 'buy', haul: true }, 'Priced at Keepstar Hall sell first, then Jita buy for the rest, with hauling from Jita.', null, 'both'],
  ['Home only, hauling set', { home: 'station', held: MUCH, haul: true }, 'Priced at Keepstar Hall sell.', null, 'home'],
  ['Home only, no hauling', { home: 'station', held: MUCH }, 'Priced at Keepstar Hall sell.', null, 'home'],
  ['a Home that sells nothing', { home: 'station', held: 0n, haul: true }, 'Priced at Jita sell, with hauling from Jita; nothing is bought at Keepstar Hall.', null, 'hub'],
  ['Tritanium that only Home sells, and too little of it', { home: 'station', held: 40n, oreAtHomeOnly: true }, 'Priced at Keepstar Hall sell.', null, 'home'],
  ['a Home whose books could not be read', { home: 'station', homeFails: true, haul: true }, 'Priced at Jita sell, with hauling from Jita.', null, 'hub'],
  ['hub buy, hauled', { side: 'buy', haul: true }, 'Priced at Jita buy, with hauling from Jita.', null, 'hub'],
  ['hub buy, not hauled', { side: 'buy' }, 'Priced at Jita buy.', ALL_HUB, 'hub'],
  ['hub buy where only Tritanium has buy orders', { side: 'buy', haul: true, bids: 'ore' }, 'Priced at Jita buy (Jita sell for N items with no buy orders), with hauling from Jita.', null, 'hub'],
  ['Home first, then a hub with no buy order at all', { home: 'station', held: 40n, side: 'buy', bids: false }, 'Priced at Keepstar Hall sell first, then Jita buy (Jita sell for N items with no buy orders) for the rest.', PART_HUB, 'both'],
  ['hub sell, hauled', { haul: true }, 'Priced at Jita sell, with hauling from Jita.', null, 'hub'],
  ['hub sell, not hauled', {}, 'Priced at Jita sell.', ALL_HUB, 'hub'],
  ['a Home at the hub, hauling set', { home: 'jita', haul: true }, 'Priced at Jita sell, your home market.', null, 'hub'],
];
for (const [name, o, line, notice, from] of CASES) {
  test(`KI-54 (3), real engine: Review names the prices the engine charged: ${name}`, { timeout: 120_000 }, async (t) => {
    const r = await open(o);
    if (r === null) { t.skip('the Industry engine is not built'); return; }
    try {
      await r.add('Ishtar', 1);
      await r.to(7);
      await until(() => byT(r.root, 'price-basis-line').length === 1 && byT(r.root, 'review-summary').length === 1, 'the plan on Review');
      const last = r.calls.filter((c) => c.answer !== null).at(-1)!;
      const p = paid(last.answer, o);
      assert.ok(p.home + p.hub > 0n, 'the plan buys something');
      assert.equal(p.engine, p.books, `the books of this case are what the engine charged: ${debug(last.answer)}`);
      assert.deepEqual([p.home > 0n, p.hub > 0n], [from !== 'hub', from !== 'home'], 'where the units come from');
      // One market takes the age of its books in the same sentence; any longer basis has a sentence of its own for it.
      const aged = /[,;]/.test(line) ? `${line} Order books read 1 min ago.` : `${line.slice(0, -1)}, read 1 min ago.`;
      // At hub buy the formulas the plan charges are said apart: "Jita sell for N items with no buy orders and F formulas", or "Jita buy (Jita sell for F formulas)".
      const nF = p.formulas.size;
      assert.ok(o.side !== 'buy' || o.home === 'station' || nF > 0, 'the plan charges formulas, so the cases below say so');
      const said = nF === 0 ? aged : / with no buy orders\)/.test(aged) ? aged.replace(' with no buy orders)', ` with no buy orders and ${nF} formulas)`) : aged.replace('Jita buy', `Jita buy (Jita sell for ${nF} formulas)`);
      assert.equal(text(one(r.root, 'price-basis-line')), said.replace(' N ', ` ${p.noBid.size} `));
      assert.deepEqual(byT(r.root, 'haul-off-notice').map(text), notice === null ? [] : [`Hauling not included${notice}`]);
    } finally { r.dispose(); }
  });
}

test('KI-54 (3), real engine: an item with an own price names no market, and the rest of the plan names its own', { timeout: 120_000 }, async (t) => {
  const OWN = 12_347n;
  const o: Case = { home: 'station', held: 40n, haul: true };
  const r = await open(o);
  if (r === null) { t.skip('the Industry engine is not built'); return; }
  try {
    await r.add('Ishtar', 1);
    await r.to(7);
    await until(() => byT(r.root, 'price-basis-line').length === 1, 'the plan on Review');
    const s = newState();
    const found = await r.real.search({ text: 'Ishtar', kind: 'buildable', limit: 5 }) as Array<{ typeId: number; name: string }>;
    s.selected = found.find((x) => x.name === 'Ishtar') as never;
    s.profiles = r.store.listFacilities();
    const d = readDefaults(r.store)!;
    s.basis = copyFor(d.defaults, d.market, d.hub).priceBasis;
    const ctx: Ctx = { deps: r.deps, s, icons: new IconLoader(null), changed: () => undefined };
    const planned = async (own: (typeId: number) => boolean): Promise<{ plan: FPlan; books: ReturnType<typeof paid> }> => {
      const base = await fullPlan(ctx);
      const live = (pricedFrom(base) as unknown as { pin: { live: { ownPrices?: Record<string, string> } } }).pin.live;
      live.ownPrices = Object.fromEntries(base.typeIds.filter(own).map((x) => [String(x), String(OWN)]));
      s.fulls.clear();
      const plan = await planLike(ctx, new Set(), base);
      s.fulls.clear();
      return { plan, books: paid(r.calls.filter((c) => c.answer !== null).at(-1)!.answer, o, (x) => (own(x) ? OWN : null)) };
    };
    const some = await planned((x) => x === 34);
    assert.equal(some.books.engine, some.books.books, 'one own price');
    assert.equal(basisText(some.plan, 'Jita', 'sell'), 'Keepstar Hall sell first, then Jita sell for the rest, with hauling from Jita');
    const all = await planned(() => true);
    assert.equal(all.books.engine, all.books.books, 'own prices only');
    assert.equal(all.books.home + all.books.hub, 0n, 'nothing is bought at a market price');
    assert.equal(basisText(all.plan, 'Jita', 'sell'), 'Jita sell', 'no Home and no hauling is claimed');
    assert.equal(unhauledText(all.plan, 'Jita'), null, 'nothing has to be moved');
  } finally { r.dispose(); }
});
