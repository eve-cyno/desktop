import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classCounts, shipClass } from '../src/data/shipclass.js';
import type { ShipCount } from '../src/logic/parse.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const rows = (JSON.parse(readFileSync(join(root, 'static', 'ships.json'), 'utf8')) as { ships: [number, string, string][] }).ships;
const groups = [...new Set(rows.map(r => r[2]))];
const svc = JSON.parse(readFileSync(join(root, '..', 'map', 'plugin.json'), 'utf8')).contributes.services[0];
const drawn: string[] = svc.methods.setLayer.params.$defs.Marker.properties.ships.items.properties.class.enum;
const s = (group: string, count: number): ShipCount => ({ typeId: 1, name: 'x', group, count });

test('every ship group but the capsule has a class', () => {
  assert.ok(groups.length > 40);
  assert.deepEqual(groups.filter(g => shipClass(g) === null), ['Capsule']);
});
test('a class the map cannot draw never leaves Intel', () => {
  for (const g of groups) { const c = shipClass(g); if (c !== null) assert.ok(drawn.includes(c), g); }
  assert.deepEqual([...new Set(groups.map(shipClass).filter(c => c !== null))].sort(), [...drawn].sort(), 'all thirteen are in use');
});
test('ships from the game\'s tree land in the class it draws them with', () => {
  const at: Record<string, string> = { 'Combat Battlecruiser': 'battlecruiser', 'Command Ship': 'battlecruiser', Marauder: 'battleship', 'Black Ops': 'battleship', 'Lancer Dreadnought': 'dreadnought', 'Jump Freighter': 'freighter', 'Capital Industrial Ship': 'freighter', Exhumer: 'mining', 'Expedition Frigate': 'mining', Interdictor: 'destroyer', Corvette: 'corvette' };
  for (const [g, c] of Object.entries(at)) assert.equal(shipClass(g), c, g);
});
test('counts add up per class', () => {
  assert.deepEqual(classCounts([s('Combat Battlecruiser', 3), s('Attack Battlecruiser', 1), s('Interdictor', 2)]), [{ class: 'battlecruiser', count: 4 }, { class: 'destroyer', count: 2 }]);
});
test('an unknown group, a capsule and a count of 0 give nothing', () => {
  assert.deepEqual(classCounts([s('g', 3), s('Capsule', 2), s('Cruiser', 0)]), []);
});
test('the count stays inside the map\'s limit', () => {
  assert.deepEqual(classCounts([s('Cruiser', 9000), s('Logistics', 9000)]), [{ class: 'cruiser', count: 9999 }]);
});
