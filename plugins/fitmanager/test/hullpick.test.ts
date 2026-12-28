// The hull picker's groups and class letters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classLetters, groupHulls } from '../src/logic/hullpick.js';

const H = (typeId: number, name: string, hullClass: string) => ({ typeId, name, hullClass });
const ALL = [H(1, 'Rokh', 'Battleship'), H(2, 'Gila', 'Cruiser'), H(3, 'Rifter', 'Frigate'), H(4, 'Drake', 'Battlecruiser'), H(5, 'Tengu', 'Strategic Cruiser'), H(6, 'Catalyst', 'Destroyer'),
  H(7, 'Kestrel', 'Frigate'), H(8, 'Hawk', 'Assault Frigate')];

test('groups: Frigate, Destroyer, Cruiser, Battlecruiser, Battleship, then other classes by name; ships by name', () => {
  const g = groupHulls(ALL, '');
  assert.deepEqual(g.map((x) => x.hullClass), ['Frigate', 'Destroyer', 'Cruiser', 'Battlecruiser', 'Battleship', 'Assault Frigate', 'Strategic Cruiser']);
  assert.deepEqual(g[0]!.hulls.map((h) => h.name), ['Kestrel', 'Rifter']);
});
test('the query keeps the ships whose name contains it, in any case, and drops groups with no match', () => {
  const g = groupHulls(ALL, ' R ');
  assert.deepEqual(g.map((x) => [x.hullClass, x.hulls.map((h) => h.name)]), [['Frigate', ['Kestrel', 'Rifter']], ['Battlecruiser', ['Drake']], ['Battleship', ['Rokh']]]);
  assert.deepEqual(groupHulls(ALL, 'zzz'), []);
});
test('letters: F D C BC BS as on the board; another class takes its initials', () => {
  assert.deepEqual(['Frigate', 'Destroyer', 'Cruiser', 'Battlecruiser', 'Battleship'].map(classLetters), ['F', 'D', 'C', 'BC', 'BS']);
  assert.equal(classLetters('Heavy Assault Cruiser'), 'HAC');
  assert.equal(classLetters('Strategic Cruiser'), 'SC');
});
