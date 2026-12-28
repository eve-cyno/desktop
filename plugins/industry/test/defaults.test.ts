import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFor, readDefaults } from '../src/plan/defaults.js';
import type { MyMarket, Settings, SettingsDefaults } from '../src/store/schema.js';

const HOME: MyMarket = { v: 1, kind: 'station', stationId: 60099999, systemId: 30000001, regionId: 10000001, name: 'Home' };
const HAUL = { rateH: 100_000, feeE4: 200, maxM3E4: 3_000_000, minRewardH: 5_000 };

test('copyFor builds a v2 basis with every from flag true', () => {
  const none = copyFor({}, null, 'jita');
  assert.deepEqual(none.priceBasis, { v: 2, side: 'sell', hub: 'jita', from: { side: true, home: true, haul: true } });
  assert.equal(copyFor({ side: 'buy' }, null, 'amarr').priceBasis.side, 'buy');
  assert.equal(copyFor({ side: 'sell' }, null, 'amarr').priceBasis.side, 'sell');
  assert.equal(copyFor({ side: 'buy' }, null, 'amarr').priceBasis.hub, 'amarr', 'the hub is passed through');
  assert.equal('home' in none.priceBasis, false, 'no market, no home key');
  const full = copyFor({ side: 'buy', haul: HAUL }, HOME, 'jita');
  assert.deepEqual(full.priceBasis, { v: 2, side: 'buy', hub: 'jita', home: HOME, haul: HAUL, from: { side: true, home: true, haul: true } });
  assert.deepEqual(full.assume, { longestJobS: 2_592_000, fromSlots: true });
});

test('haul is copied only when all four values are set and the max volume is above 0', () => {
  assert.deepEqual(copyFor({ haul: HAUL }, null, 'jita').priceBasis.haul, HAUL);
  for (const k of Object.keys(HAUL) as Array<keyof typeof HAUL>) {
    const part: Record<string, number> = { ...HAUL };
    delete part[k];
    assert.equal(copyFor({ haul: part }, null, 'jita').priceBasis.haul, undefined, `${k} missing`);
  }
  assert.equal(copyFor({ haul: { ...HAUL, maxM3E4: 0 } }, null, 'jita').priceBasis.haul, undefined, 'max volume 0');
  assert.equal(copyFor({ haul: { ...HAUL, minRewardH: 0, feeE4: 0 } }, null, 'jita').priceBasis.haul?.minRewardH, 0, 'zero is a value');
});

test('readDefaults gives null without getSettings, and the hub defaults to jita', () => {
  assert.equal(readDefaults({}), null);
  const d: SettingsDefaults = { side: 'buy' };
  const r = readDefaults({ getSettings: (): Settings => ({ defaults: d }) });
  assert.deepEqual(r, { defaults: d, market: null, hub: 'jita' });
  const r2 = readDefaults({ getSettings: (): Settings => ({ hub: 'amarr' }), getMarket: () => HOME });
  assert.deepEqual(r2, { defaults: {}, market: HOME, hub: 'amarr' });
});

test('copyFor deep-copies slotLimits and the market', () => {
  const defaults: SettingsDefaults = { slotLimits: { '90000001': { manufacturing: 2 } } as never, haul: { ...HAUL } };
  const market: MyMarket = structuredClone(HOME);
  const c = copyFor(defaults, market, 'jita');
  assert.deepEqual(c.assume.slotLimits, defaults.slotLimits);
  (c.assume.slotLimits!['90000001'] as Record<string, number>).manufacturing = 9;
  (c.priceBasis.home as { name: string }).name = 'Changed';
  c.priceBasis.haul!.rateH = 1;
  assert.deepEqual(defaults.slotLimits, { '90000001': { manufacturing: 2 } });
  assert.equal(market.kind === 'station' && market.name, 'Home');
  assert.equal(defaults.haul?.rateH, HAUL.rateH);
  assert.equal('slotLimits' in copyFor({}, null, 'jita').assume, false, 'absent when not set');
});
