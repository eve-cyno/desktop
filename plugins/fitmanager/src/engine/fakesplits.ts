// The damage splits of the fake engine: the 29 presets of FitDamagePatternId as the design lists them (percent of EM, thermal, kinetic, explosive), and the
// check of `options.damagePattern` / `options.damageWeights` as the real engine answers it. Numbers mean nothing outside the fake: they only make a pick visible.
import type { FitDamagePatternId, FitDamageWeights } from '@eve-cyno/plugin-api';

type Split = readonly [number, number, number, number];
export const FAKE_SPLITS: Readonly<Record<FitDamagePatternId, Split>> = {
  uniform: [25, 25, 25, 25], em: [100, 0, 0, 0], thermal: [0, 100, 0, 0], kinetic: [0, 0, 100, 0], explosive: [0, 0, 0, 100],
  angel: [6, 10, 25, 59], blood: [52, 48, 0, 0], guristas: [0, 24, 76, 0], sansha: [57, 42, 1, 0], serpentis: [0, 62, 38, 0], rogueDrones: [10, 24, 29, 37],
  abyssTriglavian: [0, 62, 0, 38], abyssDrifters: [26, 26, 24, 24], abyssSleepers: [31, 31, 19, 19], abyssRogueDrones: [25, 25, 25, 25], abyssOvermind: [0, 41, 59, 0],
  abyssSansha: [57, 43, 0, 0], abyssAngel: [45, 7, 8, 40], abyssConcord: [0, 66, 0, 34], abyssEdencom: [36, 0, 64, 0],
  pvpMultifrequency: [58, 42, 0, 0], pvpScorch: [82, 18, 0, 0], pvpAntimatter: [0, 42, 58, 0], pvpVoid: [0, 50, 50, 0], pvpEmp: [75, 0, 8, 17],
  pvpPhasedPlasma: [0, 83, 17, 0], pvpFusion: [0, 0, 17, 83], pvpBarrage: [0, 0, 45, 55], pvpBaryon: [0, 60, 0, 40],
};

/** The four shares of a request as fractions that add up to 1. `bad_params` (the `at` of the message names the field) for an unknown id, a negative or non-finite weight, a sum of 0, or both fields. */
export function damageShares(o: { damagePattern?: FitDamagePatternId; damageWeights?: FitDamageWeights } | undefined, fail: (message: string) => Error): Split {
  if (o?.damageWeights !== undefined) {
    if (o.damagePattern !== undefined) throw fail('options.damageWeights: give damagePattern or damageWeights, not both');
    const w = o.damageWeights;
    const v = [w.em, w.thermal, w.kinetic, w.explosive];
    const names = ['em', 'thermal', 'kinetic', 'explosive'];
    v.forEach((x, i) => { if (typeof x !== 'number' || !Number.isFinite(x) || x < 0) throw fail(`options.damageWeights.${names[i]}: a non-negative finite number`); });
    const sum = v.reduce((a, b) => a + b, 0);
    if (!(sum > 0)) throw fail('options.damageWeights: the sum must be above 0');
    return [v[0]! / sum, v[1]! / sum, v[2]! / sum, v[3]! / sum];
  }
  const id = o?.damagePattern ?? 'uniform';
  const s = Object.hasOwn(FAKE_SPLITS, id) ? FAKE_SPLITS[id] : undefined;
  if (s === undefined) throw fail(`options.damagePattern: unknown id ${String(id)}`);
  return [s[0] / 100, s[1] / 100, s[2] / 100, s[3] / 100];
}

/** The fake has no resists: a made-up resist per type stands in, so a split changes the EHP. At the uniform split the factor is exactly 1 (the numbers of every older test hold). */
const STAND_IN_RESIST: Split = [0, 0.25, 0.5, 0.75];
const mean = (s: Split): number => s[0] * STAND_IN_RESIST[0] + s[1] * STAND_IN_RESIST[1] + s[2] * STAND_IN_RESIST[2] + s[3] * STAND_IN_RESIST[3];
export const UNIFORM_SHARES: Split = [0.25, 0.25, 0.25, 0.25];
export const ehpFactor = (s: Split): number => (1 - mean(UNIFORM_SHARES)) / (1 - mean(s));
