// The rail effect of implants: deltaRows on hand-made evaluations. Numbers are invented.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Evaluation } from '../src/engine/types.js';
import { rowsOf } from '../src/pages/rail-view.js';
import { deltaRows, TABLE } from '../src/logic/implantdelta.js';
import { t } from '../src/logic/strings.js';

const base = () => ({
  dps: { total: 500, weapons: 400, drones: 100 }, volley: 1,
  tank: { ehp: 50000.9, repair: { shield: 10, armor: 0, hull: 0 }, shield: { hp: 1 }, armor: { hp: 1 }, hull: { hp: 1 } },
  capacitor: { capacity: 1000.4, rechargeSec: 400, stable: true, stablePct: 60, secondsToEmpty: null as number | null },
  navigation: { speed: 300, alignTime: 5.625, signatureRadius: 120 },
  targeting: { lockRange: 50000, scanResolution: 400.7, maxLockedTargets: 5 },
  drones: { dps: 100, inBay: 5, active: 5, maxActive: 5 }, range: [],
});
const ev = (patch: (s: ReturnType<typeof base>) => void = () => {}): Evaluation => { const s = base(); patch(s); return { stats: s } as unknown as Evaluation; };

describe('deltaRows', () => {
  test('equal evaluations give no row', () => assert.deepEqual(deltaRows(ev(), ev()), []));
  test('big values and rows, signed, with the rail units', () => {
    const rows = deltaRows(ev((s) => { s.navigation.speed = 312.5; s.tank.ehp = 51240.2; s.dps.total = 470; s.capacitor.stablePct = 62.5; }), ev());
    assert.deepEqual(rows.map((r) => r.text), ['DPS −30', 'EHP +1,240', 'Stable at +2.5 %', 'Max velocity +12.5 m/s']);
    assert.deepEqual(rows.map((r) => r.dir), ['down', 'up', 'up', 'up']);
  });
  test('a change under the rail rounding is no row', () => {
    assert.deepEqual(deltaRows(ev((s) => { s.tank.ehp = 50000.2; s.navigation.alignTime = 5.629; }), ev()), []);
  });
  test('each side is rounded, not the difference: 300.004 against 299.996 is 300 against 300, no row', () => {
    assert.deepEqual(deltaRows(ev((s) => { s.navigation.speed = 300.004; }), ev((s) => { s.navigation.speed = 299.996; })), []);
    assert.deepEqual(deltaRows(ev((s) => { s.navigation.speed = 300.006; }), ev((s) => { s.navigation.speed = 299.996; })).map((r) => r.text), ['Max velocity +0.01 m/s']);
  });
  test('delta-only repair rows', () => {
    const rows = deltaRows(ev((s) => { s.tank.repair.shield = 95.04; s.tank.repair.armor = 20; }), ev());
    assert.deepEqual(rows.map((r) => r.text), ['Shield repair +85 HP/s', 'Armor repair +20 HP/s']);
  });
  test('a stat missing on either side gives no row; stable and unstable capacitor rows do not mix', () => {
    const noNav = ev(); delete (noNav.stats as unknown as Record<string, unknown>)['navigation'];
    assert.deepEqual(deltaRows(ev((s) => { s.navigation.speed = 999; }), noNav), []);
    assert.deepEqual(deltaRows(ev((s) => { s.capacitor.stable = false; s.capacitor.stablePct = 10; s.capacitor.secondsToEmpty = 90; }), ev()), []);
  });
  test('the rail order and the label texts', () => {
    const rows = deltaRows(ev((s) => { s.targeting.maxLockedTargets = 7; s.drones.dps = 120; s.navigation.signatureRadius = 100; s.dps.total = 510; }), ev());
    assert.deepEqual(rows.map((r) => r.key), ['dps.total', 'navigation.signatureRadius', 'targeting.maxLockedTargets', 'drones.dps']);
    assert.equal(rows[3]!.text, `${t('fm.rail.k.droneDps')} +20 DPS`);
  });
});

describe('the table follows the rail', () => {
  test('every rail entry names a row (or the big value) that rowsOf draws for its block', () => {
    const stable = ev(); const dry = ev((s) => { s.capacitor.stable = false; s.capacitor.secondsToEmpty = 90; });   // rowsOf draws "Stable at" or "Runs dry in", never both
    for (const e of TABLE) {
      if (e.rail === undefined) continue;
      const outs = [rowsOf(e.rail.block, stable), rowsOf(e.rail.block, dry)];
      if (e.rail.label === 'big') assert.ok(outs[0]!.big !== undefined, `${e.key}: rowsOf(${e.rail.block}) has a big value`);
      else assert.ok(outs.some((o) => o.rows.some((r) => r.k === t(e.rail!.label as never))), `${e.key}: rowsOf(${e.rail.block}) draws "${e.rail.label}"`);
    }
  });
  test('the entries without a rail are exactly the repair rows', () => {
    assert.deepEqual(TABLE.filter((e) => e.rail === undefined).map((e) => e.key), ['tank.repair.shield', 'tank.repair.armor', 'tank.repair.hull']);
  });
});
