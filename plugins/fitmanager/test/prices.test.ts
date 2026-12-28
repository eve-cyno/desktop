// Board-prices: the price of the open fit. The request holds `Name xN` lines of that fit's items and nothing else; the answer is page memory.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EngineFit } from '../src/engine/types.js';
import type { AppraiseOutcome } from '../src/adapters/dataapi.js';
import { createPrices, priceItems, priceLines, PRICE_DEBOUNCE_MS } from '../src/logic/prices.js';
import { manualClock } from './clock.js';

const NAMES: Record<number, string> = { 1: 'Fixture Hull', 2: 'Fixture Module High', 3: 'Fixture Charge', 4: 'Fixture Drone', 5: 'Fixture Cargo Thing', 6: 'Fixture Implant' };
const fit = (over: Partial<EngineFit> = {}): EngineFit => ({
  hullTypeId: 1,
  modules: [
    { group: 'high', index: 0, typeId: 2, chargeTypeId: 3, state: 'online' }, { group: 'high', index: 1, typeId: 2, chargeTypeId: 3, state: 'online' },
    { group: 'high', index: 2, typeId: 2, state: 'online' }, { group: 'high', index: null, typeId: 2, state: 'offline' },
  ],
  drones: [{ typeId: 4, quantity: 5, active: 2 }], cargo: [{ typeId: 5, quantity: 1200 }], implants: [6], ...over,
});

describe('what is asked for (privacy: the open fit\'s items, names and counts only)', () => {
  test('hull once, each module type counted, a charge once per loaded module, drones and cargo by quantity, implants once; a type id once', () => {
    const items = priceItems(fit());
    assert.deepEqual(items, [{ typeId: 1, qty: 1 }, { typeId: 2, qty: 4 }, { typeId: 3, qty: 2 }, { typeId: 4, qty: 5 }, { typeId: 5, qty: 1200 }, { typeId: 6, qty: 1 }]);
    assert.equal(new Set(items.map((i) => i.typeId)).size, items.length);
  });
  test('lines are `Name xN` and every line matches that and nothing more', () => {
    const lines = priceLines(priceItems(fit()), new Map(Object.entries(NAMES).map(([k, v]) => [Number(k), v])));
    assert.deepEqual(lines, ['Fixture Hull x1', 'Fixture Module High x4', 'Fixture Charge x2', 'Fixture Drone x5', 'Fixture Cargo Thing x1200', 'Fixture Implant x1']);
    for (const l of lines) assert.match(l, /^[^\n]+ x\d+$/);
  });
  test('an item without a name is left out of the request, not sent as an id', () => {
    const lines = priceLines([{ typeId: 1, qty: 1 }, { typeId: 99, qty: 3 }], new Map([[1, 'Fixture Hull']]));
    assert.deepEqual(lines, ['Fixture Hull x1']);
  });
  test('a name with a line break or control character cannot add a line to the request', () => {
    const lines = priceLines([{ typeId: 1, qty: 1 }], new Map([[1, 'Bad\nName\u0000 x9\nOther']]));
    assert.equal(lines.length, 1);
    assert.equal(/[\n\r\u0000]/.test(lines[0]!), false);
  });
});

function rig(o: { enabled?: boolean; answer?: AppraiseOutcome | ((lines: string[]) => AppraiseOutcome) } = {}) {
  const clock = manualClock();
  const sent: string[][] = [];
  let enabled = o.enabled ?? true;
  const ok: AppraiseOutcome = { kind: 'priced', total: 412_600_000, unpriced: 0, units: [{ name: 'Fixture Hull', unit: 300_000_000 }, { name: 'Fixture Module High', unit: 25_000_000 }, { name: 'Fixture Charge', unit: 100 }] };
  const prices = createPrices({
    clock, enabled: () => enabled,
    async appraise(lines) { sent.push(lines); const a = o.answer ?? ok; return typeof a === 'function' ? a(lines) : a; },
    async itemInfo(ids) { return new Map(ids.filter((i) => NAMES[i] !== undefined).map((i) => [i, { typeId: i, name: NAMES[i]! }] as const)) as never; },
  });
  let changes = 0; prices.onChange(() => { changes++; });
  return { clock, prices, sent, changes: () => changes, enable(v: boolean) { enabled = v; } };
}

describe('the price service', () => {
  test('the source name of the answer reaches the ready state; an answer without one has none', async () => {
    const withSource = rig({ answer: { kind: 'priced', total: 5, unpriced: 0, units: [{ name: 'Fixture Hull', unit: 5 }], source: 'ESI average prices' } });
    const a = await withSource.prices.get(fit());
    assert.equal(a.kind === 'ready' && a.source, 'ESI average prices');
    const without = rig();
    const b = await without.prices.get(fit());
    assert.equal(b.kind === 'ready' && 'source' in b, false);
  });
  test('off: no request, state off', async () => {
    const r = rig({ enabled: false });
    assert.deepEqual(r.prices.state(fit()), { kind: 'off' });
    await r.clock.advance(60_000);
    assert.equal(r.sent.length, 0);
  });
  test('on: loading at once, one request after the debounce, then ready with the total, the left-out count and the pairs', async () => {
    const r = rig();
    assert.deepEqual(r.prices.state(fit()), { kind: 'loading' });
    assert.equal(r.sent.length, 0, 'not before the debounce');
    await r.clock.advance(PRICE_DEBOUNCE_MS);
    assert.equal(r.sent.length, 1);
    assert.deepEqual(r.sent[0], ['Fixture Hull x1', 'Fixture Module High x4', 'Fixture Charge x2', 'Fixture Drone x5', 'Fixture Cargo Thing x1200', 'Fixture Implant x1']);
    assert.deepEqual(r.prices.state(fit()), { kind: 'ready', total: 412_600_000, unpriced: 0, pairs: [[1, 300_000_000], [2, 25_000_000], [3, 100]] });
    assert.ok(r.changes() >= 1);
  });
  test('edits inside the debounce send only the last fit', async () => {
    const r = rig();
    r.prices.state(fit());
    await r.clock.advance(PRICE_DEBOUNCE_MS - 100);
    r.prices.state(fit({ cargo: [] }));
    await r.clock.advance(PRICE_DEBOUNCE_MS - 100);
    assert.equal(r.sent.length, 0);
    await r.clock.advance(200);
    assert.equal(r.sent.length, 1);
    assert.equal(r.sent[0]!.some((l) => l.startsWith('Fixture Cargo Thing')), false);
  });
  test('the same fit is asked once; an unavailable answer is shown, and asked again only after a minute', async () => {
    const r = rig({ answer: { kind: 'unavailable' } });
    r.prices.state(fit()); await r.clock.advance(PRICE_DEBOUNCE_MS);
    assert.deepEqual(r.prices.state(fit()), { kind: 'unavailable' });
    r.prices.state(fit()); await r.clock.advance(PRICE_DEBOUNCE_MS + 1000);
    assert.equal(r.sent.length, 1);
    await r.clock.advance(60_000);
    r.prices.state(fit()); await r.clock.advance(PRICE_DEBOUNCE_MS);
    assert.equal(r.sent.length, 2);
  });
  test('get() answers for a fit at once (Compare columns), sharing the cache with state()', async () => {
    const r = rig();
    const a = await r.prices.get(fit());
    assert.equal(a.kind, 'ready');
    assert.equal(r.sent.length, 1);
    assert.equal((await r.prices.get(fit())).kind, 'ready');
    assert.equal(r.sent.length, 1);
  });
  test('get() with the setting off is off and sends nothing', async () => {
    const r = rig({ enabled: false });
    assert.deepEqual(await r.prices.get(fit()), { kind: 'off' });
    assert.equal(r.sent.length, 0);
  });
  test('pairs for solve: [typeId, price] 2-entry pairs, a type id once, at most 512, open fit only', async () => {
    const many: EngineFit = fit({ cargo: Array.from({ length: 600 }, (_, i) => ({ typeId: 1000 + i, quantity: 1 })) });
    const r = rig({ answer: (lines) => ({ kind: 'priced', total: 1, unpriced: 0, units: lines.map((l) => ({ name: l.replace(/ x\d+$/, ''), unit: 5 })) }) });
    const names = { ...NAMES }; for (let i = 0; i < 600; i++) names[1000 + i] = `Cargo ${i}`;
    const r2 = createPrices({ clock: r.clock, enabled: () => true, appraise: async (lines) => ({ kind: 'priced', total: 1, unpriced: 0, units: lines.map((l) => ({ name: l.replace(/ x\d+$/, ''), unit: 5 })) }),
      itemInfo: async (ids) => new Map(ids.map((i) => [i, { typeId: i, name: names[i]! }] as const)) as never });
    const pairs = await r2.pairs(many);
    assert.ok(pairs.length <= 512);
    assert.ok(pairs.every((p) => p.length === 2 && Number.isInteger(p[0]) && typeof p[1] === 'number'));
    assert.equal(new Set(pairs.map((p) => p[0])).size, pairs.length);
    assert.equal(pairs[0]![0], 1, 'the hull first');
    void r;
  });
  test('turning the setting off drops the state: nothing is shown or kept', async () => {
    const r = rig();
    r.prices.state(fit()); await r.clock.advance(PRICE_DEBOUNCE_MS);
    r.enable(false);
    assert.deepEqual(r.prices.state(fit()), { kind: 'off' });
  });
});
