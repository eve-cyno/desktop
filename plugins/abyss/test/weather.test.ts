// Weather: the five weathers with both tier ranges, the chip texts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TIER_NAMES, chipText, tierRange, weatherLine, weatherRow } from '../src/tables/weather.js';
import { FAMILY_NOTES, familyNotes } from '../src/tables/families.js';
import { WEATHERS } from '../src/logic/settings.js';

test('tier names 0 to 6 and the three ranges', () => {
  assert.deepEqual(TIER_NAMES, ['Tranquil', 'Calm', 'Agitated', 'Fierce', 'Raging', 'Chaotic', 'Cataclysmic']);
  for (const t of [0, 1, 2, 3]) assert.equal(tierRange(t), '30 or 50');
  for (const t of [4, 5, 6]) assert.equal(tierRange(t), '50 or 70');
  assert.equal(tierRange(null), '30 to 70');
});

test('weather line: the board text for every weather and range', () => {
  const res: Record<string, string> = { electrical: 'EM', exotic: 'kinetic', firestorm: 'thermal', gamma: 'explosive' };
  for (const [w, r] of Object.entries(res)) {
    const name = w[0]!.toUpperCase() + w.slice(1);
    assert.equal(weatherLine(w as 'gamma', 2), `${name}: ${r} resist -30 or 50 % for everyone. Deal ${r} damage.`);
    assert.equal(weatherLine(w as 'gamma', 4), `${name}: ${r} resist -50 or 70 % for everyone. Deal ${r} damage.`);
    assert.equal(weatherLine(w as 'gamma', null), `${name}: ${r} resist -30 to 70 % for everyone. Deal ${r} damage.`);
  }
  assert.equal(weatherLine('dark', 0), "Dark: turret range -30 or 50 % for everyone. No resist hole: hit each NPC's weak type.");
  assert.equal(weatherLine('dark', 6), "Dark: turret range -50 or 70 % for everyone. No resist hole: hit each NPC's weak type.");
  assert.equal(weatherLine('dark', null), "Dark: turret range -30 to 70 % for everyone. No resist hole: hit each NPC's weak type.");
  assert.equal(WEATHERS.length, 5);
});

test('weather table rows: the board main-page text', () => {
  assert.equal(weatherRow('electrical', 4), 'Electrical: EM resist -50 or 70 %; -50 % capacitor recharge time; deal: EM');
  assert.equal(weatherRow('exotic', 1), 'Exotic: kinetic resist -30 or 50 %; +50 % scan resolution; deal: kinetic');
  assert.equal(weatherRow('firestorm', null), 'Firestorm: thermal resist -30 to 70 %; +50 % armor HP; deal: thermal');
  assert.equal(weatherRow('gamma', 5), 'Gamma: explosive resist -50 or 70 %; +50 % shield HP; deal: explosive');
  assert.equal(weatherRow('dark', 4), "Dark: turret optimal and falloff -50 or 70 %; +50 % maximum velocity; deal: the NPC's weak type");
});

test('chip text: tier and weather, tier only, weather only, neither', () => {
  assert.deepEqual(chipText(4, 'firestorm'), { text: 'T4 Raging, Firestorm', set: true });
  assert.deepEqual(chipText(0, 'dark'), { text: 'T0 Tranquil, Dark', set: true });
  assert.deepEqual(chipText(3, null), { text: 'T3 Fierce, weather not set', set: true });
  assert.deepEqual(chipText(null, 'exotic'), { text: 'Tier not set, Exotic', set: true });
  assert.deepEqual(chipText(null, null), { text: 'Tier and weather not set', set: false });
  assert.deepEqual(chipText(6, 'gamma'), { text: 'T6 Cataclysmic, Gamma', set: true });
});

test('family notes: the four board texts, each within 280 characters; a family with no text shows no block; a filled table shows the block with its link', () => {
  assert.deepEqual(Object.keys(FAMILY_NOTES).sort(), ['Abyssal Overmind', 'Devoted', 'Leshak', 'Tessella']);
  for (const [f, t] of Object.entries(FAMILY_NOTES)) assert.ok(t.length > 0 && t.length <= 280, f);
  assert.equal(FAMILY_NOTES['Leshak']!.length, 222);
  assert.equal(FAMILY_NOTES['Tessella']!.length, 185);
  assert.equal(FAMILY_NOTES['Devoted']!.length, 184);
  assert.equal(FAMILY_NOTES['Abyssal Overmind']!.length, 163);
  assert.deepEqual(familyNotes(['Leshak', 'Tessella', 'Leshak']).map((n) => n.family), ['Leshak', 'Tessella']);
  assert.deepEqual(familyNotes(['Nope']), []);
  const t = { Leshak: 'A note.', Tessella: '' };
  assert.deepEqual(familyNotes(['Tessella', 'Leshak', 'Leshak', 'Nope'], t), [{ family: 'Leshak', text: 'A note.', url: 'https://wiki.eveuniversity.org/Abyssal_Deadspace' }]);
});
