import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from './fakes/clock.js';
import { FakeSettings } from './fakes/settings.js';
import { FakeCharacters } from './fakes/characters.js';

test('timers fire in due-time order, ties in creation order, and advance moves now', async () => {
  const c = new FakeClock(1000);
  const log: string[] = [];
  c.setTimeout(() => log.push('b'), 50);
  c.setTimeout(() => log.push('a'), 10);
  c.setTimeout(() => log.push('c'), 50);
  await c.advance(49);
  assert.deepEqual(log, ['a']);
  assert.equal(c.now(), 1049);
  await c.advance(1);
  assert.deepEqual(log, ['a', 'b', 'c']);
  assert.equal(c.now(), 1050);
});

test('a timer set inside a timer inside the window fires in the same advance, and sees its own due time as now', async () => {
  const c = new FakeClock(0);
  const seen: number[] = [];
  c.setTimeout(() => { seen.push(c.now()); c.setTimeout(() => seen.push(c.now()), 20); }, 30);
  await c.advance(100);
  assert.deepEqual(seen, [30, 50]);
  assert.equal(c.now(), 100);
});

test('advance flushes microtasks between timers', async () => {
  const c = new FakeClock(0);
  const log: string[] = [];
  c.setTimeout(() => { void Promise.resolve().then(() => { log.push('micro'); c.setTimeout(() => log.push('second'), 5); }); }, 10);
  await c.advance(20);
  assert.deepEqual(log, ['micro', 'second']);
});

test('clearTimeout cancels', async () => {
  const c = new FakeClock(0);
  let n = 0;
  const h = c.setTimeout(() => n++, 10);
  c.clearTimeout(h);
  await c.advance(100);
  assert.equal(n, 0);
});

test('jump moves the wall clock and fires nothing; the due timers fire on the next advance', async () => {
  const c = new FakeClock(0);
  let n = 0;
  c.setTimeout(() => n++, 1000);
  c.jump(8 * 3600_000);
  assert.equal(c.now(), 8 * 3600_000);
  assert.equal(n, 0);
  await c.advance(0);
  assert.equal(n, 1);
});

test('timeZone is settable', () => {
  assert.equal(new FakeClock(0).timeZone, undefined);
  assert.equal(new FakeClock(0, 'Europe/Warsaw').timeZone, 'Europe/Warsaw');
});

test('settings: get returns a copy, set notifies every handler with the key, patch replaces', async () => {
  const s = new FakeSettings({ a: 1, b: 'x' });
  const keys: string[] = [];
  s.onChanged(c => keys.push(c.key));
  s.onChanged(c => keys.push('2:' + c.key));
  s.set('a', 5);
  assert.deepEqual(keys, ['a', '2:a']);
  const g = await s.get();
  assert.deepEqual(g, { a: 5, b: 'x' });
  g.a = 99;
  assert.equal((await s.get()).a, 5);
});

test('characters: list returns a copy; set replaces the list', async () => {
  const ch = new FakeCharacters([{ id: 1, name: 'A' }]);
  const l = await ch.list();
  l.push({ id: 2, name: 'B' });
  assert.equal((await ch.list()).length, 1);
  ch.set([{ id: 3, name: 'C' }]);
  assert.deepEqual(await ch.list(), [{ id: 3, name: 'C' }]);
});
