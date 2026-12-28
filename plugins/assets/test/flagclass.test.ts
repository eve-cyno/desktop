// flagClass, the coarse class of a stock row. The `FC` rows are the main table; the rest pin the order of the rules
// (deliveries first, then a corporation division, then a container flag, then "has a parent", else hangar) and the fitted-slot exclusion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flagClass, type FlagRow } from '../src/logic/flagclass.js';
import { FITTED_FLAG } from '../src/logic/stockpile.js';

const char = (flag: string, parentFlag: string | null = null): FlagRow => ({ flag, parentFlag, hasParent: parentFlag !== null, holderKind: 'char' });
const corp = (flag: string, parentFlag: string | null = null): FlagRow => ({ flag, parentFlag, hasParent: parentFlag !== null, holderKind: 'corp' });

const TABLE: readonly [string, FlagRow, ReturnType<typeof flagClass>][] = [
  ['FC1 Hangar, top level', char('Hangar'), 'hangar'],
  ['FC2 Unlocked with a parent', char('Unlocked', 'Hangar'), 'container'],
  ['FC3 Cargo with a parent', char('Cargo', 'Hangar'), 'ship'],
  ['FC4 DroneBay with a parent', char('DroneBay', 'Hangar'), 'ship'],
  ['FC5 Deliveries', char('Deliveries'), 'deliveries'],
  ['FC6 corp CorpSAG3', corp('CorpSAG3'), 'corp-division-3'],
  ['FC7 corp Locked under a CorpSAG5 parent', corp('Locked', 'CorpSAG5'), 'corp-division-5'],
  ['FC8 HiSlot0 (fitted)', char('HiSlot0', 'Hangar'), null],
];

for (const [name, row, want] of TABLE) test(`${name} -> ${String(want)}`, () => { assert.equal(flagClass(row), want); });

test('the order of the rules: deliveries before a division, a division before a container, a container before a ship', () => {
  assert.equal(flagClass(corp('CorpDeliveries')), 'deliveries');
  assert.equal(flagClass(corp('CorpDeliveries', 'CorpSAG2')), 'deliveries');
  assert.equal(flagClass(corp('Unlocked', 'CorpSAG7')), 'corp-division-7');
  assert.equal(flagClass(corp('CorpSAG1', 'Hangar')), 'corp-division-1');
  assert.equal(flagClass(char('Locked', 'Hangar')), 'container');
  assert.equal(flagClass(char('AutoFit', 'Hangar')), 'container');
  assert.equal(flagClass(char('Locked')), 'container');
  assert.equal(flagClass(char('SpecializedOreHold', 'Hangar')), 'ship');
  assert.equal(flagClass(char('AssetSafety')), 'hangar');
});

test('a CorpSAG flag on a character row is no division (rule 2 is for corporation rows only)', () => {
  assert.equal(flagClass(char('CorpSAG3')), 'hangar');
  assert.equal(flagClass(char('Unlocked', 'CorpSAG5')), 'container');
  assert.equal(flagClass(char('Cargo', 'CorpSAG5')), 'ship');
});

test('only CorpSAG1 to CorpSAG7 name a division; any other suffix is no division', () => {
  assert.equal(flagClass(corp('CorpSAG0')), 'hangar');
  assert.equal(flagClass(corp('CorpSAG8')), 'hangar');
  assert.equal(flagClass(corp('CorpSAG12')), 'hangar');
  assert.equal(flagClass(corp('Cargo', 'CorpSAGx')), 'ship');
});

test('every fitted slot is null, whatever the holder or parent; a slot-like flag without digits is not fitted', () => {
  for (const f of ['HiSlot0', 'MedSlot3', 'LoSlot7', 'RigSlot2', 'SubSystemSlot1']) {
    assert.ok(FITTED_FLAG.test(f));
    assert.equal(flagClass(char(f, 'Hangar')), null, f);
    assert.equal(flagClass(corp(f, 'CorpSAG1')), null, f);
  }
  assert.equal(flagClass(char('HiSlot', 'Hangar')), 'ship');
});
