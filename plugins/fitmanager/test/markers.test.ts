// The ring slot marker (src/logic/markers.ts): short, stable, and distinct for distinct modules of one fit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initials, markersOf } from '../src/logic/markers.js';

const NAMES = [
  'Rapid Light Missile Launcher II', 'Heavy Assault Missile Launcher II', '1MN Afterburner II', '10MN Afterburner II', '200mm AutoCannon II', '250mm Light Artillery Cannon I',
  'Large Shield Extender I', 'Large Shield Extender II', 'Medium Shield Extender II', 'Small Capacitor Booster II', 'Small Capacitor Battery II', '50MN Y-T8 Compact Microwarpdrive',
  'Ballistic Control System II', 'Warp Scrambler II', 'Small Core Defense Field Extender I', 'Gyrostabilizer II', 'Damage Control II', 'Stasis Webifier II', 'Shield Hardener II',
  'Large Cap Battery II', 'Caldari Navy Large Shield Extender', 'Enduring 500MN Microwarpdrive', 'Scoped Cargo Scanner',
];

test('distinct module names give distinct markers, whatever the fit holds', () => {
  const m = markersOf(NAMES);
  assert.equal(m.size, NAMES.length);
  assert.equal(new Set(m.values()).size, NAMES.length, JSON.stringify([...m]));
});
test('the collisions of the review are told apart', () => {
  const m = markersOf(['1MN Afterburner II', '200mm AutoCannon II', 'Large Shield Extender I', 'Large Shield Extender II', 'Small Capacitor Booster II', 'Small Capacitor Battery II']);
  assert.equal(m.get('1MN Afterburner II'), '1A');
  assert.equal(m.get('200mm AutoCannon II'), '20A');
  assert.equal(m.get('Large Shield Extender I'), 'LS1');
  assert.equal(m.get('Large Shield Extender II'), 'LS2');
  assert.notEqual(m.get('Small Capacitor Booster II'), m.get('Small Capacitor Battery II'));
});
test('a marker is at most four characters, three unless two modules would look alike', () => {
  for (const [, v] of markersOf(NAMES)) assert.ok(v.length >= 1 && v.length <= 4, v);
  for (const n of NAMES) assert.ok(initials(n).length <= 3, n);
});
test('meta and faction words are not part of a marker, a size digit is', () => {
  assert.equal(initials('50MN Y-T8 Compact Microwarpdrive'), '50M');
  assert.equal(initials('Rapid Light Missile Launcher II'), 'RLM');
  assert.equal(initials('Gyrostabilizer II'), 'GYR');
  assert.equal(initials('Caldari Navy Large Shield Extender'), 'LSE');
});
test('the same name always gets the same marker in one fit', () => {
  const m = markersOf(['Warp Scrambler II', 'Warp Scrambler II', 'Stasis Webifier II']);
  assert.equal(m.size, 2);
  assert.equal(m.get('Warp Scrambler II'), 'WS');
});
test('a size digit keeps two autocannon tiers apart, and a faction prefix gives way to the plain name', () => {
  const m = markersOf(['200mm AutoCannon I', '200mm AutoCannon II']);
  assert.equal(m.get('200mm AutoCannon I'), '20A1');
  assert.equal(m.get('200mm AutoCannon II'), '20A2');
  const f = markersOf(['Large Shield Extender II', 'Caldari Navy Large Shield Extender']);
  assert.equal(f.get('Caldari Navy Large Shield Extender'), 'LSC');
});
test('20,000 random fits of 8 modules never give two modules one marker, and four characters stay rare', () => {
  let seed = 12345; const rnd = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  let total = 0, long = 0;
  for (let i = 0; i < 20000; i++) {
    const pick = new Set<string>();
    while (pick.size < 8) pick.add(NAMES[Math.floor(rnd() * NAMES.length)]);
    const m = markersOf([...pick]);
    assert.equal(new Set(m.values()).size, pick.size, JSON.stringify([...m]));
    for (const v of m.values()) { total++; if (v.length >= 4) long++; }
  }
  assert.ok(long / total < 0.25, String(long / total));
});
