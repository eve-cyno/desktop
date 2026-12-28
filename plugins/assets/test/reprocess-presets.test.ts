// The yield presets. Every number is re-derived here from the SDE values with an independent formula; the constants themselves are
// pinned one by one, so a wrong constant in reprocess-presets.ts fails twice (as its own value and in the sample yields).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SDE_CONSTANTS, orePresetYield, allOrePresets, matchOrePreset, DEFAULT_YIELDS, GAS_MAX_YIELD, OTHER_MAX_YIELD, parseYieldInput, roundOne,
  type OrePreset,
} from '../src/logic/reprocess-presets.js';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('constants equal the SDE build 3682781 values', () => {
  assert.deepEqual(SDE_CONSTANTS.structureBonusPct, { athanor: 2.0, tatara: 5.5 });
  assert.deepEqual(SDE_CONSTANTS.rigMultiplier, { t1: 0.51, t2: 0.53 });
  assert.deepEqual(SDE_CONSTANTS.securityModifier, { high: 1.0, low: 1.06, null: 1.12 });
  assert.deepEqual(SDE_CONSTANTS.skillPctPerLevel, { reprocessing: 3, efficiency: 2, oreProcessing: 2, scrapmetal: 2 });
  assert.deepEqual(SDE_CONSTANTS.implantPct, { 0: 0, 1: 1, 2: 2, 4: 4 });
  assert.equal(SDE_CONSTANTS.rigBase, 50);
  assert.deepEqual(SDE_CONSTANTS.gas, { basePct: 80, perLevelPct: 1, structurePct: { athanor: 4, tatara: 10 } });
  assert.equal(SDE_CONSTANTS.skillLevel, 5);
});

// An independent reference of the preset formula, written independently of the code.
function reference(p: OrePreset): number {
  const sec = { high: 1.0, low: 1.06, null: 1.12 } as const;
  const bonus = p.place === 'npc' ? 0 : p.structure === 'athanor' ? 0.02 : 0.055;
  const base = p.place === 'npc' || p.rig === 'none' ? 50 : 100 * (p.rig === 't1' ? 0.51 : 0.53) * sec[p.place];
  return base * (1 + bonus) * (1 + 0.03 * 5) * (1 + 0.02 * 5) * (1 + 0.02 * 5) * (1 + p.implant / 100);
}

test('sample yields of the board: NPC 69.6, null-sec Tatara T2 with 4 % 90.6, high-sec Athanor T1 72.4', () => {
  const npc: OrePreset = { place: 'npc', implant: 0 };
  const tat: OrePreset = { place: 'null', structure: 'tatara', rig: 't2', implant: 4 };
  const ath: OrePreset = { place: 'high', structure: 'athanor', rig: 't1', implant: 0 };
  assert.equal(roundOne(orePresetYield(npc)), 69.6);
  assert.equal(roundOne(orePresetYield(tat)), 90.6);
  assert.equal(roundOne(orePresetYield(ath)), 72.4);
  near(orePresetYield(npc), 50 * 1.15 * 1.1 * 1.1);
});

test('every preset equals the formula', () => {
  const all = allOrePresets();
  assert.equal(all.length, 4 + 3 * 2 * 3 * 4, 'NPC x 4 implants, then 3 places x 2 structures x 3 rigs x 4 implants');
  for (const p of all) near(orePresetYield(p), reference(p));
});

test('no rig: the security band changes nothing; a rig makes it count', () => {
  const y = (place: 'high' | 'low' | 'null', rig: 'none' | 't2') => orePresetYield({ place, structure: 'tatara', rig, implant: 0 });
  near(y('high', 'none'), y('null', 'none'));
  assert.ok(y('null', 't2') > y('low', 't2') && y('low', 't2') > y('high', 't2'));
});

test('defaults: best case ore, gas and scrap at skill V, tax 0', () => {
  near(DEFAULT_YIELDS.ore, reference({ place: 'null', structure: 'tatara', rig: 't2', implant: 4 }));
  assert.equal(DEFAULT_YIELDS.gas, 95);
  assert.equal(DEFAULT_YIELDS.other, 55);
  assert.equal(DEFAULT_YIELDS.tax, 0);
  assert.equal(GAS_MAX_YIELD, 95);
  assert.equal(OTHER_MAX_YIELD, 55);
});

test('matchOrePreset is exact (1e-6): every preset resolves to itself, a rounded value is Custom', () => {
  assert.equal(matchOrePreset(DEFAULT_YIELDS.ore)!.rig, 't2');
  assert.equal(matchOrePreset(88.5), null);
  assert.equal(matchOrePreset(12), null);
  assert.equal(matchOrePreset(69.6), null, 'one-decimal 69.6 is no longer the NPC station (69.575)');
  assert.equal(matchOrePreset(72.4), null, 'the one-decimal value is in no preset');
  for (const p of allOrePresets()) assert.ok(Math.abs(orePresetYield(matchOrePreset(orePresetYield(p))!) - orePresetYield(p)) < 1e-6);
});

test('matchOrePreset: 72.358 is the NPC station with 4 %; 72.38583 is shared by the no-rig + 2 % implant row and the high-sec Athanor T1 row, and resolves to the first in picker order (72.358 and 72.38583 collide at one decimal)', () => {
  const npc = matchOrePreset(72.358)!;
  assert.deepEqual([npc.place, npc.implant], ['npc', 4]);
  const ath = matchOrePreset(72.38583)!;
  // Also a value collision at full precision: no rig with the 2 % implant (50 x 1.02) equals the T1 rig (51 x 1.0) without one, so the first of the two in picker order is returned.
  assert.deepEqual([ath.place, ath.structure], ['high', 'athanor']);
  assert.ok(Math.abs(orePresetYield(ath) - orePresetYield({ place: 'high', structure: 'athanor', rig: 't1', implant: 0 })) < 1e-6);
  assert.equal(roundOne(72.358), roundOne(72.38583));
  assert.equal(matchOrePreset(72.386), null, 'the rounded three-decimal value is no preset either');
});

test('matchOrePreset: the no-rig rows of one structure are one yield; the value resolves to the first of them (high-sec), and orePresetYield of every row stays equal', () => {
  const rows = (['high', 'low', 'null'] as const).map(place => ({ place, structure: 'tatara' as const, rig: 'none' as const, implant: 0 as const }));
  const v = orePresetYield(rows[0]!);
  for (const r of rows) assert.equal(orePresetYield(r), v);
  const m = matchOrePreset(v)!;
  assert.deepEqual([m.place, m.structure, m.rig], ['high', 'tatara', 'none']);
});

test('parseYieldInput: 0 to 100, comma as decimal mark, anything else an error', () => {
  assert.deepEqual(parseYieldInput('88,5'), { ok: true, value: 88.5 });
  assert.deepEqual(parseYieldInput(' 50 '), { ok: true, value: 50 });
  assert.deepEqual(parseYieldInput('0'), { ok: true, value: 0 });
  assert.deepEqual(parseYieldInput('100'), { ok: true, value: 100 });
  assert.deepEqual(parseYieldInput('88.25'), { ok: true, value: 88.25 });
  for (const bad of ['88x', '', '   ', '100.1', '-1', '1e2', '8,8,8', '88%', 'NaN', 'Infinity', '1 000']) assert.deepEqual(parseYieldInput(bad), { ok: false }, JSON.stringify(bad));
});
