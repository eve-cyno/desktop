import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadShips } from '../src/data/ships.js';
import { bundledShips } from './bundled.js';

const t = bundledShips();

test('a ship has its group', () => assert.equal(t.byWord.get('hurricane')?.group, 'Combat Battlecruiser'));
test('a many-word ship name is one key', () => {
  assert.equal(t.byWord.get('caldari navy hookbill')?.name, 'Caldari Navy Hookbill');
  assert.ok(t.longest >= 3);
});
test('aliases give the ship', () => {
  assert.equal(t.byWord.get('retri')?.name, 'Retribution');
  assert.equal(t.byWord.get('retributions')?.name, 'Retribution');
  assert.equal(t.byWord.get('augor')?.name, 'Augoror');
  assert.equal(t.byWord.get('exeq')?.name, 'Exequror');
});
test('a group alias gives a stand-in of that group', () => {
  assert.equal(t.byWord.get('shuttles')?.group, 'Shuttle');
  assert.equal(t.byWord.get('shuttle')?.typeId, t.byWord.get('shuttles')?.typeId);
});
test('non-ships are absent', () => assert.equal(t.byWord.get('tritanium'), undefined));
test('an alias to an unknown ship or group is an error', () => {
  const table = { format: 1, build: '1_20260101', ships: [[1, 'Rifter', 'Frigate']] };
  assert.throws(() => loadShips(table, { format: 1, aliases: { x: 'Nothing' } }), /ship alias/);
  assert.throws(() => loadShips(table, { format: 1, aliases: { x: 'group:Nothing' } }), /ship alias/);
});
test('a bad table throws', () => assert.throws(() => loadShips({ format: 2 }, { format: 1, aliases: {} }), /ship table/));
