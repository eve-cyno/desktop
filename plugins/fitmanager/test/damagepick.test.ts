// The pure part of the damage pattern picker: which tab holds a pick, the items of a tab, the button label, the custom split checks.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DAMAGE_PATTERNS } from '../src/app/prefs.js';
import {
  buttonLabel, checkCustom, DAMAGE_CATEGORY, DAMAGE_TABS, DEFAULT_CUSTOM, itemsOf, previewOf, shortName, tabOf, validShares, weightsOf,
} from '../src/logic/damagepick.js';
import { t } from '../src/logic/strings.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fixture = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'damagepattern-ids.json'), 'utf8')) as { ids: string[]; categories: Record<string, string> };

describe('the data contract', () => {
  test('DAMAGE_PATTERNS is the 29 ids of the data repo, in its order', () => {
    assert.equal(fixture.ids.length, 29);
    assert.deepEqual([...DAMAGE_PATTERNS], fixture.ids);
  });
  test('the category table equals the data repo categories', () => assert.deepEqual({ ...DAMAGE_CATEGORY }, fixture.categories));
});

describe('tabs', () => {
  test('five tabs in board order', () => assert.deepEqual([...DAMAGE_TABS], ['general', 'pve', 'abyss', 'pvp', 'custom']));
  test('tabOf: the tab that holds a pick', () => {
    assert.equal(tabOf('uniform'), 'general'); assert.equal(tabOf('explosive'), 'general');
    assert.equal(tabOf('guristas'), 'pve'); assert.equal(tabOf('rogueDrones'), 'pve');
    assert.equal(tabOf('abyssOvermind'), 'abyss'); assert.equal(tabOf('pvpEmp'), 'pvp'); assert.equal(tabOf('custom'), 'custom');
  });
  test('itemsOf: the items of a tab, in the board order', () => {
    assert.deepEqual([...itemsOf('general')], ['uniform', 'em', 'thermal', 'kinetic', 'explosive']);
    assert.deepEqual([...itemsOf('pve')], ['angel', 'blood', 'guristas', 'sansha', 'serpentis', 'rogueDrones']);
    assert.deepEqual([...itemsOf('abyss')], ['abyssTriglavian', 'abyssDrifters', 'abyssSleepers', 'abyssRogueDrones', 'abyssOvermind', 'abyssSansha', 'abyssAngel', 'abyssConcord', 'abyssEdencom']);
    assert.deepEqual([...itemsOf('pvp')], ['pvpMultifrequency', 'pvpScorch', 'pvpAntimatter', 'pvpVoid', 'pvpEmp', 'pvpPhasedPlasma', 'pvpFusion', 'pvpBarrage', 'pvpBaryon']);
    assert.deepEqual([...itemsOf('custom')], ['custom']);
  });
  test('every id is in exactly one tab', () => {
    const all = DAMAGE_TABS.flatMap((x) => [...itemsOf(x)]).filter((i) => i !== 'custom');
    assert.deepEqual([...all].sort(), [...DAMAGE_PATTERNS].sort());
  });
});

describe('the button label (DP-5)', () => {
  const c = DEFAULT_CUSTOM;
  test('General picks keep their plain name', () => { assert.equal(buttonLabel('uniform', c), 'Uniform damage'); assert.equal(buttonLabel('em', c), 'EM damage'); });
  test('every other pick is "{tab} · {name}"', () => {
    assert.equal(buttonLabel('guristas', c), 'PvE · Guristas');
    assert.equal(buttonLabel('abyssTriglavian', c), 'Abyss · Triglavian');
    assert.equal(buttonLabel('abyssOvermind', c), 'Abyss · Abyssal Overmind');
  });
  test('PvP names drop the bracket', () => {
    assert.equal(buttonLabel('pvpEmp', c), 'PvP · EMP'); assert.equal(buttonLabel('pvpPhasedPlasma', c), 'PvP · Phased Plasma');
    assert.equal(shortName('pvpEmp'), 'EMP'); assert.equal(t('fm.rail.dp.pvpEmp'), 'EMP (projectiles)');
  });
  test('Custom shows its four numbers', () => assert.equal(buttonLabel('custom', [40, 30, 20, 10]), 'Custom · 40/30/20/10'));
});

describe('the custom split', () => {
  test('the default is 25/25/25/25', () => assert.deepEqual([...DEFAULT_CUSTOM], [25, 25, 25, 25]));
  test('validShares: four whole numbers 0 to 100 that sum to 100', () => {
    assert.ok(validShares([40, 30, 20, 10])); assert.ok(validShares([100, 0, 0, 0]));
    for (const bad of [[40, 30, 20, 20], [40, 30, 20], [40, 30, 20, 10, 0], [-10, 60, 30, 20], [50.5, 49.5, 0, 0], [101, -1, 0, 0], [NaN, 50, 50, 0], 'x', null, undefined, [40, 30, 20, '10']]) {
      assert.equal(validShares(bad), false, JSON.stringify(bad));
    }
  });
  test('checkCustom: valid values pass; an invalid edit says its reason, the sum and the field range', () => {
    assert.deepEqual(checkCustom([40, 30, 20, 10]), { ok: true, shares: [40, 30, 20, 10] });
    assert.deepEqual(checkCustom([40, 30, 20, 20]), { ok: false, sum: 110, reason: 'sum' });
    assert.deepEqual(checkCustom([0, 0, 0, 0]), { ok: false, sum: 0, reason: 'sum' });
    assert.deepEqual(checkCustom([50, 50, NaN, 0]), { ok: false, sum: 100, reason: 'sum' }, 'a field that is not a number counts as 0, a sum problem');
    assert.deepEqual(checkCustom([101, 0, 0, -1]), { ok: false, sum: 100, reason: 'range' });
    assert.deepEqual(checkCustom([150, -50, 0, 0]), { ok: false, sum: 100, reason: 'range' }, 'a sum of 100 with a field out of range is a range problem');
    assert.deepEqual(checkCustom([-1, 51, 50, 0]), { ok: false, sum: 100, reason: 'range' });
    assert.deepEqual(checkCustom([50.5, 49.5, 0, 0]), { ok: false, sum: 100, reason: 'range' }, 'a fraction is not a whole number');
    assert.deepEqual(checkCustom([33.5, 33.5, 33, 0]), { ok: false, sum: 100, reason: 'range' });
    assert.deepEqual(checkCustom([40, 30, 20, 10.5]), { ok: false, sum: 100.5, reason: 'range' });
    assert.deepEqual(checkCustom([NaN, 101, 0, 0]), { ok: false, sum: 101, reason: 'range' }, 'range wins when another field is not a number');
    assert.deepEqual(checkCustom([100, 100, 0, 0]), { ok: false, sum: 200, reason: 'sum' }, 'a field of 100 is in range');
  });
  test('previewOf: the shares normalised by their sum and rounded; a sum of 0 is all 0', () => {
    assert.deepEqual(previewOf([40, 30, 20, 10]), [40, 30, 20, 10]);
    assert.deepEqual(previewOf([40, 30, 20, 20]), [36, 27, 18, 18]);
    assert.deepEqual(previewOf([0, 0, 0, 0]), [0, 0, 0, 0]);
    assert.deepEqual(previewOf([NaN, 50, 50, 0]), [0, 50, 50, 0]);
    assert.deepEqual(previewOf([150, -50, 0, 0]), [100, 0, 0, 0], 'a negative share is 0 in the preview, never a negative bar width');
  });
  test('weightsOf: the engine form of a split', () => assert.deepEqual(weightsOf([40, 30, 20, 10]), { em: 40, thermal: 30, kinetic: 20, explosive: 10 }));
});
