// The tick loop must survive a tick() call that lands in the microtask gap between the end of a tick and the release of its single-flight
// slot. Found by the seeded property test: under the fake clock (advance() flushes only 20 microtask hops) the 10 s timer could
// fire in that gap, take the `again` branch with nobody left to read it, and the timer chain ended for good.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Clock } from '../src/ports.js';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { EventBus, type EngineEvent } from '../src/sync/events.js';
import { fakeHost } from './fakes/host.js';
import { T0 } from './helpers/rig.js';

test('tick: a timer firing in the gap right after a tick re-arms the timer chain', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'A' }] });
  const real = await openStore(h.db);
  const b = bound();
  const store = { ...real, all: (q: Parameters<typeof real.all>[0]) => (b.count(), real.all(q)) };
  let sets = 0;
  const clock: Clock = {
    now: () => h.clock.now(),
    clearTimeout: () => undefined,
    // The first timer fires in a microtask: after the tick has called schedule(), before its single-flight slot is released.
    setTimeout(f) { sets++; if (sets === 1) queueMicrotask(() => f()); return sets; },
  };
  const engine = new Engine({ store, esi: h.esi, characters: h.characters, settings: h.settings, clock, rand: h.rand, runners: [] });
  b.arm(engine);
  await engine.start();
  for (let i = 0; i < 20; i++) await new Promise<void>(r => setImmediate(r));
  b.check();
  assert.ok(sets >= 2, `the second tick armed the next timer (${sets} timers set)`);
  b.check();
  engine.stop();
});

/** The engine's store bound (the rig of engine.test.ts: LOOP_CALLS): a tick loop that never yields to a timer ends the engine and check() fails the test, instead of the file hanging. */
const LOOP_CALLS = 20_000;
function bound(): { count(): void; arm(e: Engine): void; check(): void } {
  let n = 0, engine: Engine | null = null, stuck: string | null = null;
  return {
    count() { if (++n === LOOP_CALLS) { stuck = `${LOOP_CALLS} store calls: an engine loop`; engine?.stop(); } },
    arm(e) { engine = e; },
    check() { if (stuck !== null) assert.fail(stuck); },
  };
}
async function settle(): Promise<void> { for (let i = 0; i < 20; i++) await new Promise<void>(r => setImmediate(r)); }

test('tick: a non-store error writes one log line per distinct name, and the timer chain stays alive (AC-M1)', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'A' }] });
  const real = await openStore(h.db);
  const b = bound();
  let err: Error | null = null;
  const store = { ...real, all: (q: Parameters<typeof real.all>[0]) => (b.count(), err ? Promise.reject(err) : real.all(q)) };
  let sets = 0;
  let fire: (() => void) | null = null;
  const clock: Clock = { now: () => h.clock.now(), clearTimeout: () => undefined, setTimeout(f) { sets++; fire = f; return sets; } };
  const events = new EventBus();
  let attention = 0;
  events.on(e => { if (e.type === 'attention') attention++; });
  const lines: string[] = [];
  const engine = new Engine({ store, esi: h.esi, characters: h.characters, settings: h.settings, clock, rand: h.rand, runners: [], events, log: l => lines.push(l) });
  b.arm(engine);
  await engine.start();
  await settle();
  b.check();
  err = new TypeError('row 7 of Secret Name is odd');
  fire!();
  await settle();
  assert.deepEqual(lines, ['assets sync: tick failed (TypeError); the next tick tries again']);
  const before = sets;
  fire!();
  await settle();
  assert.ok(sets > before, 'the timer fired again and re-armed');
  assert.equal(lines.length, 1, 'the same error name is not repeated');
  err = new RangeError('x 42');
  fire!();
  await settle();
  assert.equal(lines.length, 2);
  assert.equal(lines[1], 'assets sync: tick failed (RangeError); the next tick tries again');
  assert.ok(!lines.join().match(/Secret|\d/), 'no message text, no digits');
  assert.equal(attention, 0, 'no attention event');
  b.check();
  engine.stop();
});

test('tick: store errors stay silent (AC-M1)', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'A' }] });
  const real = await openStore(h.db);
  const b = bound();
  let fail = false;
  const store = { ...real, all: (q: Parameters<typeof real.all>[0]) => (b.count(), fail ? Promise.reject(Object.assign(new Error('gone'), { code: 'unavailable' })) : real.all(q)) };
  let fire: (() => void) | null = null;
  const events = new EventBus();
  let n = 0;
  const lines: string[] = [];
  events.on(e => { if (e.type === 'attention') n++; });
  const clock: Clock = { now: () => h.clock.now(), clearTimeout: () => undefined, setTimeout(f) { fire = f; return 1; } };
  const engine = new Engine({ store, esi: h.esi, characters: h.characters, settings: h.settings, clock, rand: h.rand, runners: [], events, log: l => lines.push(l) });
  b.arm(engine);
  await engine.start();
  await settle();
  b.check();
  fail = true;
  fire!();
  await settle();
  assert.equal(n, 0);
  assert.deepEqual(lines, []);
  b.check();
  engine.stop();
});

// ---- an odd error or a failing log must not end the timer chain ------------------------------------------------------------------
async function chainSurvives(reject: () => unknown, log: (l: string) => void): Promise<boolean> {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'A' }] });
  const real = await openStore(h.db);
  const b = bound();
  let bad = false;
  const store = { ...real, all: (q: Parameters<typeof real.all>[0]) => (b.count(), bad ? Promise.reject(reject()) : real.all(q)) };
  let sets = 0;
  let fire: (() => void) | null = null;
  const clock: Clock = { now: () => h.clock.now(), clearTimeout: () => undefined, setTimeout(f) { sets++; fire = f; return sets; } };
  const engine = new Engine({ store, esi: h.esi, characters: h.characters, settings: h.settings, clock, rand: h.rand, runners: [], log });
  b.arm(engine);
  await engine.start();
  await settle();
  b.check();
  bad = true;
  let ok = true;
  for (let i = 0; i < 3; i++) {
    const before = sets;
    fire!();
    await settle();
    ok = ok && sets > before;
  }
  b.check();
  engine.stop();
  return ok;
}
test('tick: a store rejecting with null keeps the timer chain (AC-M1 review)', async () => {
  assert.ok(await chainSurvives(() => null, () => undefined));
});
test('tick: an error whose name is a number keeps the timer chain (AC-M1 review)', async () => {
  assert.ok(await chainSurvives(() => Object.assign(new Error('x'), { name: 42 }), () => undefined));
});
test('tick: a log that throws keeps the timer chain (AC-M1 review)', async () => {
  assert.ok(await chainSurvives(() => new TypeError('x'), () => { throw new Error('log down'); }));
});

test('bound: LOOP_CALLS store calls stop the armed engine and check() fails with the reason (A-4)', () => {
  const b = bound();
  let stopped = 0;
  b.arm({ stop: () => { stopped++; } } as unknown as Engine);
  for (let i = 0; i < LOOP_CALLS - 1; i++) b.count();
  b.check();
  assert.equal(stopped, 0);
  b.count();
  assert.equal(stopped, 1);
  assert.throws(() => b.check(), /an engine loop/);
});
