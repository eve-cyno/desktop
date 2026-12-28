import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEvent, createSession, unitsOf } from '../src/ledger.js';
import { crit, residue, stop, y } from './fixtures.js';

test('a plain yield counts units and sets the session times', () => {
  const s = createSession();
  applyEvent(s, y('a', 100));
  const c = s.characters.get('a')!;
  assert.equal(unitsOf(c), 63);
  assert.equal(unitsOf(c, 'Veldspar'), 63);
  assert.equal(s.firstYieldT, 100_000);
  assert.equal(s.lastEventT, 100_000);
  assert.equal(c.lastYieldT, 100_000);
});

test('a crit adds units and a hit, and leaves lastYieldT alone', () => {
  const s = createSession();
  applyEvent(s, y('a', 100));
  applyEvent(s, crit('a', 101));
  const c = s.characters.get('a')!;
  assert.equal(unitsOf(c), 84);
  const o = c.ores.get('Veldspar')!;
  assert.equal(o.critHits, 1);
  assert.equal(o.critUnits, 21);
  assert.equal(c.lastYieldT, 100_000);
  assert.equal(s.lastEventT, 101_000);
});

test('residue goes to residueUnits, never to unitsOf', () => {
  const s = createSession();
  applyEvent(s, y('a', 100));
  applyEvent(s, residue('a', 101, 7));
  const c = s.characters.get('a')!;
  assert.equal(c.residueUnits, 7);
  assert.equal(unitsOf(c), 63);
  assert.equal(s.lastEventT, 101_000);
});

test('HoldFull stops the character', () => {
  const s = createSession();
  applyEvent(s, y('a', 100));
  applyEvent(s, stop('a', 110, 'HoldFull'));
  const c = s.characters.get('a')!;
  assert.equal(c.state, 'stopped');
  assert.equal(c.stopReason, 'HoldFull');
});

test('two keys make two ledgers; firstYieldT is the earliest yield', () => {
  const s = createSession();
  applyEvent(s, y('a', 200));
  applyEvent(s, y('b', 150));
  assert.equal(s.characters.size, 2);
  assert.equal(s.firstYieldT, 150_000);
});

test('a key with only crit and residue: units from crit, no yield times, no throw', () => {
  const s = createSession();
  applyEvent(s, y('a', 100));
  applyEvent(s, crit('b', 120));
  applyEvent(s, residue('b', 121));
  const b = s.characters.get('b')!;
  assert.equal(unitsOf(b), b.ores.get('Veldspar')!.critUnits);
  assert.equal(b.lastYieldT, null);
  assert.deepEqual(b.intervals, []);
  assert.equal(s.firstYieldT, 100_000);

  const s2 = createSession();
  applyEvent(s2, crit('b', 120));
  applyEvent(s2, residue('b', 121));
  assert.equal(s2.firstYieldT, null);
  assert.equal(s2.lastEventT, 121_000);
});

test('an event before baselineT is ignored', () => {
  const s = createSession();
  s.baselineT = 100_000;
  applyEvent(s, y('a', 99));
  assert.equal(s.characters.size, 0);
  assert.equal(s.lastEventT, null);
  applyEvent(s, y('a', 100));
  assert.equal(unitsOf(s.characters.get('a')!), 63);
});

test('lastYieldT is the latest plain yield, not the last one applied', () => {
  const s = createSession();
  applyEvent(s, y('a', 200));
  applyEvent(s, y('a', 150));
  assert.equal(s.characters.get('a')!.lastYieldT, 200_000);
  assert.equal(s.firstYieldT, 150_000);
});

test('a yield without an ore creates no ledger and leaves lastEventT alone', () => {
  const s = createSession();
  applyEvent(s, { key: 'a', t: 100_000, kind: 'MiningYield', amount: 10 });
  assert.equal(s.characters.size, 0);
  assert.equal(s.lastEventT, null);
  applyEvent(s, y('b', 50));
  applyEvent(s, { key: 'b', t: 200_000, kind: 'MiningYield', amount: 10 });
  assert.equal(s.lastEventT, 50_000);
  assert.equal(unitsOf(s.characters.get('b')!), 63);
});

test('unknown ore is tallied by name; bad amounts are ignored', () => {
  const s = createSession();
  applyEvent(s, y('a', 100, 'Fizzgas', 10));
  const c = s.characters.get('a')!;
  assert.equal(unitsOf(c, 'Fizzgas'), 10);
  assert.equal(unitsOf(c, 'Veldspar'), 0);
  applyEvent(s, { key: 'a', t: 101_000, kind: 'MiningYield', ore: 'Fizzgas' });
  applyEvent(s, y('a', 102, 'Fizzgas', -5));
  assert.equal(unitsOf(c), 10);
  assert.equal(c.lastYieldT, 100_000);
});
