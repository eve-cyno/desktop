import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { floorTo, gamePct, layersOf, rowsOf } from '../src/pages/rail-view.js';

// Reference fit 6 (Myrmidon, all skills V), checked in the game 2026-11-10: the engine's armor resists are
// 72.28 / 63.96 / 63.96 / 50.10 percent and the game prints 73 / 64 / 64 / 51 (whole percent, the resist
// rounded up). Shield 4,375 HP, armor 5,625 HP, hull 5,937 HP.
const MYRMIDON = { stats: { tank: {
  ehp: 36697.98,
  shield: { hp: 4375, resists: { em: 0.125, therm: 0.3, kin: 0.475, exp: 0.5625 } },
  armor: { hp: 5625, resists: { em: 0.7228, therm: 0.6396, kin: 0.6396, exp: 0.501 } },
  hull: { hp: 5937, resists: { em: 0.598, therm: 0.598, kin: 0.598, exp: 0.598 } },
} } } as never;

describe('rail: Tank layers (TK-1)', () => {
  test('the armor shows what the game prints for reference fit 6', () => {
    const armor = layersOf(MYRMIDON).find((l) => l.layer === 'armor')!;
    assert.deepEqual(armor.resists.map((r) => r.shown), [73, 64, 64, 51]);
    assert.equal(armor.hp, 5625);
  });
  test('shield and hull keep their layer order and whole percent (rounded up)', () => {
    const ls = layersOf(MYRMIDON);
    assert.deepEqual(ls.map((l) => l.layer), ['shield', 'armor', 'hull']);
    assert.deepEqual(ls[0]!.resists.map((r) => r.shown), [13, 30, 48, 57]);
    assert.deepEqual(ls[2]!.resists.map((r) => r.shown), [60, 60, 60, 60]);
    assert.deepEqual(ls.map((l) => l.hp), [4375, 5625, 5937]);
  });
  test('gamePct: exact whole numbers stay, float noise does not tip them, bounds hold', () => {
    assert.equal(gamePct(0.3), 30);
    assert.equal(gamePct(0.30000000000000004), 30);
    assert.equal(gamePct(0), 0);
    assert.equal(gamePct(1), 100);
    assert.equal(gamePct(0.7228), 73);
  });
  test('an engine without resists keeps the HP rows and draws no gauges (TK-4)', () => {
    const ls = layersOf({ stats: { tank: { ehp: 1, shield: { hp: 10 }, armor: { hp: 20 }, hull: { hp: 30 } } } } as never);
    assert.deepEqual(ls.map((l) => [l.hp, l.resists.length]), [[10, 0], [20, 0], [30, 0]]);
  });
  test('no tank stats, no layers', () => assert.deepEqual(layersOf({ stats: {} } as never), []));
});

describe('rail: volley rows', () => {
  test('weapon volley and drone volley are separate rows; no drone volley without launched drones', () => {
    const withDrones = rowsOf('dps', { stats: { dps: { total: 100 }, volley: 4288, drones: { active: 5, volley: 301 } } } as never).rows.map((r) => r.k);
    assert.deepEqual(withDrones, ['Volley', 'Drone volley']);
    const none = rowsOf('dps', { stats: { dps: { total: 100 }, volley: 4288, drones: { active: 0, volley: 0 } } } as never).rows.map((r) => r.k);
    assert.deepEqual(none, ['Volley']);
  });
});

describe('rail: resists round up like the game (ceil)', () => {
  test('exact integers stay, whatever the float noise', () => {
    assert.equal(gamePct(0.5), 50);
    assert.equal(gamePct(0.6), 60);
    assert.equal(gamePct(0.6000000000000001), 60);   // 60.00000000000001 must not become 61
    assert.equal(gamePct(1 - 0.67), 33);             // resonance 0.67 -> 0.32999999999999996
  });
  test('a fraction rounds up: 86.25 shows 87, 62.5 shows 63, 72.28 shows 73', () => {
    assert.equal(gamePct(0.8625), 87);
    assert.equal(gamePct(0.625), 63);
    assert.equal(gamePct(0.7228), 73);
  });
});

describe('rail: numbers the game floors (Hawk screenshot, owner check 2026-11-10)', () => {
  test('floorTo keeps whole values and does not lose a hundredth to float noise', () => {
    assert.equal(floorTo(1168.8), 1168);
    assert.equal(floorTo(5.625, 2), 5.62);
    assert.equal(floorTo(5.62, 2), 5.62);
    assert.equal(floorTo(0.29 + 0.01, 2), 0.3);
  });
  test('EHP and the layer HP are floored: 5,174.9 shows 5,174 and 1,168.8 shows 1,168', () => {
    const ev = { stats: { tank: { ehp: 5174.9, shield: { hp: 1168.8 }, armor: { hp: 483.8 }, hull: { hp: 632.5 } } } } as never;
    assert.equal(rowsOf('tank', ev).big, '5,174 EHP');
    assert.deepEqual(layersOf(ev).map((l) => l.hp), [1168.8, 483.8, 632.5]);   // exact in the model, floored where drawn
  });
  test('capacitor GJ is floored: 507.875 shows 507', () => {
    const rows = rowsOf('capacitor', { stats: { capacitor: { capacity: 507.875, rechargeSec: 140.625, stable: false, secondsToEmpty: 0 } } } as never).rows;
    assert.equal(rows[0]!.v, '507 GJ');
  });
  test('scan resolution is floored (718.8 shows 718) and align time keeps two decimals floored (5.625 shows 5.62)', () => {
    assert.equal(rowsOf('targeting', { stats: { targeting: { scanResolution: 718.8 } } } as never).rows[0]!.v, '718 mm');
    assert.equal(rowsOf('navigation', { stats: { navigation: { alignTime: 5.625 } } } as never).rows[0]!.v, '5.62 s');
  });
  test('other numbers stay as they were: speed 937.68 and signature 42.73', () => {
    const rows = rowsOf('navigation', { stats: { navigation: { speed: 937.68, signatureRadius: 42.73 } } } as never).rows;
    assert.deepEqual(rows.map((r) => r.v), ['937.68 m/s', '42.73 m']);
  });
});
