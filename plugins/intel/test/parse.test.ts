import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLine } from '../src/logic/parse.js';
import { bundled, bundledShips, fixtureLines } from './bundled.js';

const u = bundled();
const ships = bundledShips();
const regionId = (name: string): number => [...u.regionNames].find(([, n]) => n === name)![0];
const DEFAULT = ['Cloud Ring', 'Fountain'];

for (const row of fixtureLines()) {
  const label = `${row.text}${row.lastSystem ? ` (after ${row.lastSystem})` : ''}${row.trusted ? ` [${row.trusted.join()}]` : ''}`;
  test(label, () => {
    const lastSystem = row.lastSystem ? u.byName.get(row.lastSystem.toLowerCase())! : -1;
    const trusted = new Set((row.trusted ?? DEFAULT).map(regionId));
    const p = parseLine(row.text, { u, ships, trusted, lastSystem });
    assert.equal(p.kind, row.kind);
    if (row.system !== undefined) assert.equal(p.system >= 0 ? u.names[p.system] : null, row.system);
    if (row.confidence !== undefined) assert.equal(p.confidence, row.confidence);
    if (row.candidates !== undefined) assert.equal(p.candidates.length, row.candidates);
    if (row.pilots !== undefined) assert.equal(p.pilots.length, row.pilots);
    if (row.plus !== undefined) assert.equal(p.plus, row.plus);
    if (row.ships !== undefined) assert.deepEqual(p.ships.map(s => [s.name, s.count]), row.ships);
    if (row.flags !== undefined) assert.deepEqual([...p.flags].sort(), [...row.flags].sort());
  });
}

const ctx = { u, ships, trusted: new Set<number>(), lastSystem: -1 };

test('real clr shapes close the system beside the word', () => {
  const trusted = new Set<number>();
  for (const [text, name] of [['G95F-H clr', 'g95f-h'], ['G95F-H* clr', 'g95f-h'], ['G95F-H  clr', 'g95f-h'], ['clr G95F-H', 'g95f-h'], ['G95F-H clear', 'g95f-h'], ['G95F-H is clear', 'g95f-h'],
    ['Pilot One  Z30S-A clr', 'z30s-a'], ['Z30S-A clr filamented', 'z30s-a'], ['Z30S-A clr no WH sigs either', 'z30s-a'], ['Pilot1 went to G95F-H, Z30S-A clr', 'z30s-a'], ['Hurricane  Z30S-A clr', 'z30s-a']] as const) {
    const p = parseLine(text, { u, ships, trusted, lastSystem: -1 });
    assert.equal(p.kind, 'clear', text); assert.equal(p.system, u.byName.get(name), text);
  }
});
test('a clear word elsewhere in a line closes nothing', () => {
  const trusted = new Set<number>();
  const G = u.byName.get('g95f-h')!, D = u.byName.get('1dq1-a')!;
  const not = parseLine('1DQ1-A not clear', { u, ships, trusted, lastSystem: -1 });
  assert.equal(not.kind, 'report'); assert.deepEqual(not.pilots, []);
  const skies = parseLine('G95F-H  Clear Skies +5', { u, ships, trusted, lastSystem: -1 });
  assert.equal(skies.kind, 'report'); assert.equal(skies.system, G); assert.equal(skies.plus, 5);
  for (const t of ['G95F-H  Clear Skies nv', 'G95F-H  Clear Skies  Hurricane']) {
    const named = parseLine(t, { u, ships, trusted, lastSystem: -1 });
    assert.equal(named.kind, 'report', t); assert.deepEqual(named.pilots, ['clear skies'], t);
  }
  for (const t of ['G95F-H  clear', 'G95F-H  clear thanks', 'G95F-H  Clear Now', 'G95F-H  clr Thanks']) assert.equal(parseLine(t, { u, ships, trusted, lastSystem: -1 }).kind, 'clear', t);
  const two = parseLine('1DQ1-A  Pilot1 +5 on gate, G95F-H clr', { u, ships, trusted, lastSystem: -1 });
  assert.equal(two.kind, 'report'); assert.equal(two.system, D);
});
test('only a line that is just clr closes the last system', () => {
  const G = u.byName.get('g95f-h')!;
  const ctx = { u, ships, trusted: new Set<number>(), lastSystem: G };
  for (const t of ['clr', 'clear', 'clr.']) { const p = parseLine(t, ctx); assert.equal(p.kind, 'clear', t); assert.equal(p.fromLast, true); }
  for (const t of ['not clear', 'i think its clear now', 'clear skies everyone']) assert.equal(parseLine(t, ctx).kind, 'chatter', t);
});
test('punctuation alone is no pilot, and a bare + still counts', () => {
  const trusted = new Set<number>();
  assert.deepEqual(parseLine('G95F-H -> 1DQ1-A Pilot1', { u, ships, trusted, lastSystem: -1 }).pilots, ['pilot1']);
  assert.equal(parseLine('G95F-H + 7', { u, ships, trusted, lastSystem: -1 }).plus, 7);
});
test('an exact name wins over a word before it', () => {
  const p = parseLine('Pilot1 F7C O-ZXUV', { ...ctx, trusted: new Set([regionId('Fountain')]) });
  assert.equal(u.names[p.system], 'O-ZXUV');
});
test('a many-word system name is found', () => {
  const p = parseLine('Pilot1  Old Man Star', { ...ctx, trusted: new Set([u.region[u.byName.get('old man star')!]]) });
  assert.equal(u.names[p.system], 'Old Man Star');
  assert.equal(p.pilots.length, 1);
});
test('a line with no system or lastSystem carries no system', () => {
  const p = parseLine('sabre', ctx);
  assert.equal(p.system, -1);
  assert.equal(p.confidence, 'none');
});
test('a follow-up takes the speaker\'s system as sure: the caller supplied it', () => assert.equal(parseLine('sabre', { ...ctx, lastSystem: 5 }).confidence, 'exact'));
test('an absurd count is ignored, not taken as hostiles', () => assert.equal(parseLine('G95F-H +99999', ctx).plus, null));
test('hostile text does not throw', () => {
  for (const t of ['', '   ', '‮\u0000<img src=x onerror=1>', '+', '()', '*', 'x'.repeat(5000), '+ +', '  ?']) parseLine(t, ctx);
});
test('a pilot and a system alone are a report, in either order and with one space or two', () => {
  for (const line of ['Pilot1  Y-2ANO', 'Pilot1 Y-2ANO', 'Y-2ANO  Pilot1', 'Y-2ANO Pilot1']) {
    const p = parseLine(line, ctx);
    assert.equal(p.kind, 'report', line); assert.equal(u.names[p.system], 'Y-2ANO', line); assert.deepEqual(p.pilots, ['pilot1'], line);
  }
});
test('the pilot names returned are lower-cased, for counting only', () => assert.deepEqual(parseLine('Pilot1  G95F-H  PILOT1', ctx).pilots, ['pilot1']));
