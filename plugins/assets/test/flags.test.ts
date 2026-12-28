// Flag labels and the capital-split fallback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flagLabel } from '../src/logic/flags.js';

test('fixed labels', () => {
  const table: [string, string][] = [
    ['Hangar', 'Hangar'], ['Cargo', 'Cargo'], ['DroneBay', 'Drone bay'], ['FighterBay', 'Fighter bay'],
    ['ShipHangar', 'Ship hangar'], ['FleetHangar', 'Fleet hangar'], ['Deliveries', 'Deliveries'],
    ['AssetSafety', 'Asset Safety'], ['Implant', 'Implant'], ['OfficeFolder', 'Office'],
  ];
  for (const [flag, label] of table) assert.equal(flagLabel(flag), label, flag);
});

test('Hangar stays neutral and differs from ShipHangar (R4)', () => {
  assert.equal(flagLabel('Hangar'), 'Hangar');
  assert.notEqual(flagLabel('Hangar'), flagLabel('ShipHangar'));
});

test('slots are numbered from 1', () => {
  for (let n = 0; n < 8; n++) {
    assert.equal(flagLabel(`HiSlot${n}`), `High slot ${n + 1}`);
    assert.equal(flagLabel(`MedSlot${n}`), `Mid slot ${n + 1}`);
    assert.equal(flagLabel(`LoSlot${n}`), `Low slot ${n + 1}`);
    assert.equal(flagLabel(`RigSlot${n}`), `Rig slot ${n + 1}`);
    assert.equal(flagLabel(`SubSystemSlot${n}`), `Subsystem ${n + 1}`);
  }
});

test('corporation divisions: the name when known, else Division n', () => {
  for (let n = 1; n <= 7; n++) assert.equal(flagLabel(`CorpSAG${n}`), `Division ${n}`);
  const names = new Map<number, string>([[3, 'Ammo'], [5, '']]);
  assert.equal(flagLabel('CorpSAG3', names), 'Ammo');
  assert.equal(flagLabel('CorpSAG5', names), 'Division 5');
  assert.equal(flagLabel('CorpSAG2', names), 'Division 2');
});

test('fallback splits at capitals', () => {
  assert.equal(flagLabel('SpecializedOreHold'), 'Specialized ore hold');
  assert.equal(flagLabel('QuafeBay'), 'Quafe bay');
  assert.equal(flagLabel('Booster'), 'Booster');
  assert.equal(flagLabel('SomeNewFlag2'), 'Some new flag2');
  assert.equal(flagLabel(''), '');
});

test('out-of-range slot numbers and divisions use the fallback', () => {
  assert.equal(flagLabel('HiSlot8'), 'Hi slot8');
  assert.equal(flagLabel('CorpSAG8'), 'Corp sag8');
});
