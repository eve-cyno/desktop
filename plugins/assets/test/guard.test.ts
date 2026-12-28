// The own error guard and the plugin-wide pause.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ErrorGuard, PluginPause } from '../src/logic/guard.js';
import { classify } from '../src/logic/backoff.js';

const T0 = 1_800_000_000_000;

test('9 failures in 60 s: calls go on; the 10th stops non-user calls for 60 s, a user-asked call starts', () => {
  const g = new ErrorGuard();
  for (let i = 0; i < 9; i++) g.recordFailure(T0 + i * 1000);
  assert.equal(g.allows(T0 + 9000, false), true);
  assert.equal(g.blockedUntil() <= T0 + 9000, true);
  g.recordFailure(T0 + 9000);
  assert.equal(g.allows(T0 + 9000, false), false);
  assert.equal(g.allows(T0 + 9000, true), true, 'what the user asked for is not stopped');
  assert.equal(g.blockedUntil(), T0 + 9000 + 60_000);
  assert.equal(g.allows(T0 + 9000 + 59_999, false), false);
  assert.equal(g.allows(T0 + 9000 + 59_999, true), true);
  assert.equal(g.allows(T0 + 9000 + 60_000, false), true, 'after 60 s calls resume');
});

test('failures spread wider than 60 s never trip the guard', () => {
  const g = new ErrorGuard();
  for (let i = 0; i < 30; i++) {
    g.recordFailure(T0 + i * 7000); // 9 in any 60 s window
    assert.equal(g.allows(T0 + i * 7000, false), true, `failure ${i + 1}`);
  }
});

test('after the pause the guard trips again on 10 new failures only', () => {
  const g = new ErrorGuard();
  for (let i = 0; i < 10; i++) g.recordFailure(T0);
  assert.equal(g.allows(T0 + 1, false), false);
  const t1 = T0 + 60_000;
  assert.equal(g.allows(t1, false), true);
  for (let i = 0; i < 9; i++) g.recordFailure(t1);
  assert.equal(g.allows(t1, false), true, 'the 10 old failures do not count again');
  g.recordFailure(t1);
  assert.equal(g.allows(t1, false), false);
  assert.equal(g.blockedUntil(), t1 + 60_000);
});

test('structure 403 and 404 are not failures for the guard (P1-D9); other 4xx, 5xx and timeouts are', () => {
  const g = new ErrorGuard();
  const env = { now: T0, rand: () => 0 };
  const job = { kind: 'structures' as const, timerS: 3600 };
  for (let i = 0; i < 40; i++) {
    const status = i % 2 ? 403 : 404;
    if (classify({ kind: 'http', status, structure: true }, job, 0, env).guard) g.recordFailure(T0 + i);
  }
  assert.equal(g.allows(T0 + 40, false), true);
  for (let i = 0; i < 10; i++) {
    const o = i % 3 === 0 ? { kind: 'http' as const, status: 503 } : i % 3 === 1 ? { kind: 'reject' as const, code: 'timeout' as const } : { kind: 'http' as const, status: 400 };
    assert.equal(classify(o, job, 0, env).guard, true);
    g.recordFailure(T0 + 100 + i);
  }
  assert.equal(g.allows(T0 + 110, false), false);
});

test('plugin pause: 420 pauses 60 s', () => {
  const p = new PluginPause();
  assert.equal(p.active(T0), false);
  assert.equal(p.on420(T0), T0 + 60_000);
  assert.equal(p.until, T0 + 60_000);
  assert.equal(p.active(T0 + 59_999), true);
  assert.equal(p.active(T0 + 60_000), false);
});

test('plugin pause: consecutive rate_limited answers climb the ladder, any 2xx resets it', () => {
  const p = new PluginPause();
  const half = () => 0.5;
  let t = T0;
  const ends: number[] = [];
  for (let i = 0; i < 7; i++) { ends.push(p.onRateLimited(t, half) - t); t += 5_000_000; }
  assert.deepEqual(ends, [60, 60, 120, 240, 480, 900, 900].map(s => s * 1000));
  assert.equal(p.consecutive, 7);
  p.onSuccess();
  assert.equal(p.consecutive, 0);
  assert.equal(p.onRateLimited(t, half) - t, 60_000);
});
