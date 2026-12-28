// One case per row of the backoff table. `fails` = failures recorded before the outcome.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RATE_SHARE_MESSAGE, SHARE_RETRY_MS, classify, isShareWait, rateLimitDelayMs, type Decision, type Outcome } from '../src/logic/backoff.js';

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const TIMER = 3600;
const job = { kind: 'assets' as const, timerS: TIMER };
const half = () => 0.5; // jitter 30 000 ms, rate factor 1.0
const c = (o: Outcome, fails = 0, rand: () => number = half): Decision => classify(o, job, fails, { now: NOW, rand });
const http = (status: number, structure = false): Outcome => ({ kind: 'http', status, structure });
const rej = (code: Extract<Outcome, { kind: 'reject' }>['code'], message?: string): Outcome => ({ kind: 'reject', code, message });
const timerRule = NOW + TIMER * 1000 + 30_000;

test('2xx: ok, timer rule from fetchedAt and expiresAt, job scope, no guard', () => {
  const d = c({ kind: 'ok', fetchedAt: NOW - 2000, expiresAt: null });
  assert.deepEqual(d, { state: 'ok', nextDueAt: NOW - 2000 + TIMER * 1000 + 30_000, scope: 'job', guard: false, stopSession: false, checkCharacters: false });
  const late = c({ kind: 'ok', fetchedAt: NOW, expiresAt: NOW + 2 * 3_600_000 });
  assert.equal(late.nextDueAt, NOW + 2 * 3_600_000 + 30_000);
});

test('403 and 404 on a structure: no job state, no timer, no guard (P1-D9)', () => {
  for (const s of [403, 404]) {
    assert.deepEqual(c(http(s, true)), { state: null, nextDueAt: null, scope: 'job', guard: false, stopSession: false, checkCharacters: false });
  }
});

test('420: paused, plugin pause 60 s, plugin scope, counts for the guard', () => {
  assert.deepEqual(c(http(420)), { state: 'paused', nextDueAt: NOW + MIN, scope: 'plugin', guard: true, stopSession: false, checkCharacters: false });
});

test('other 4xx: error, last try + timer + jitter, guard', () => {
  for (const s of [400, 401, 403, 404, 422]) {
    assert.deepEqual(c(http(s)), { state: 'error', nextDueAt: timerRule, scope: 'job', guard: true, stopSession: false, checkCharacters: false }, String(s));
  }
  assert.equal(c(http(404, true) ).guard, false);
  // a 403 that is not from a structure counts
  assert.equal(c(http(403, false)).guard, true);
});

test('5xx ladder by fails: 60 s, 5 min, 15 min, then the timer rule; guard', () => {
  const next = (fails: number) => c(http(503), fails).nextDueAt;
  assert.equal(next(0), NOW + MIN);
  assert.equal(next(1), NOW + 5 * MIN);
  assert.equal(next(2), NOW + 15 * MIN);
  assert.equal(next(3), timerRule);
  assert.equal(next(9), timerRule);
  assert.deepEqual({ ...c(http(500), 0), nextDueAt: 0 }, { state: 'error', nextDueAt: 0, scope: 'job', guard: true, stopSession: false, checkCharacters: false });
  assert.equal(c(http(599), 0, () => 0.99).nextDueAt, NOW + MIN, 'the ladder steps carry no jitter');
});

test('timeout ladder: 30 s, 60 s, 5 min, 15 min, then the timer rule; guard', () => {
  const next = (fails: number) => c(rej('timeout'), fails).nextDueAt;
  assert.deepEqual([0, 1, 2, 3].map(next), [NOW + 30_000, NOW + MIN, NOW + 5 * MIN, NOW + 15 * MIN]);
  assert.equal(next(4), timerRule);
  assert.deepEqual({ ...c(rej('timeout')), nextDueAt: 0 }, { state: 'error', nextDueAt: 0, scope: 'job', guard: true, stopSession: false, checkCharacters: false });
});

test('rate_limited: paused, plugin scope, ladder 60 s, 1, 2, 4, 8, 15 min with plus or minus 20 % jitter, no guard', () => {
  const base = [60, 60, 120, 240, 480, 900, 900, 900].map(s => s * 1000);
  base.forEach((b, fails) => {
    const d = c(rej('rate_limited'), fails);
    assert.equal(d.nextDueAt, NOW + b, `fails ${fails}`);
    assert.deepEqual({ ...d, nextDueAt: 0 }, { state: 'paused', nextDueAt: 0, scope: 'plugin', guard: false, stopSession: false, checkCharacters: false });
    assert.equal(rateLimitDelayMs(fails, half), b);
    const lo = rateLimitDelayMs(fails, () => 0), hi = rateLimitDelayMs(fails, () => 0.9999999);
    assert.equal(lo, Math.round(b * 0.8));
    assert.ok(hi >= b * 1.19 && hi <= b * 1.2, `hi ${hi}`);
  });
});

test('not_permitted "has not granted": scope_missing, every 15 min, no guard; other text: stop this session', () => {
  const granted = c(rej('not_permitted', 'character 7 has not granted esi-assets.read_assets.v1; re-authorise it'));
  assert.deepEqual(granted, { state: 'scope_missing', nextDueAt: NOW + 15 * MIN, scope: 'job', guard: false, stopSession: false, checkCharacters: false });
  assert.deepEqual(c(rej('not_permitted', 'plugin may not call this')), { state: 'error', nextDueAt: null, scope: 'job', guard: false, stopSession: true, checkCharacters: false });
});

test('unavailable "re-authorization needed": reauth for every kind of the character, every 15 min; other text: 60 s, 5 min, 15 min, 15 min', () => {
  assert.deepEqual(c(rej('unavailable', 're-authorization needed')), { state: 'reauth', nextDueAt: NOW + 15 * MIN, scope: 'character', guard: false, stopSession: false, checkCharacters: false });
  const next = (fails: number) => c(rej('unavailable', 'host is starting'), fails).nextDueAt;
  assert.deepEqual([0, 1, 2, 3, 8].map(next), [NOW + MIN, NOW + 5 * MIN, NOW + 15 * MIN, NOW + 15 * MIN, NOW + 15 * MIN]);
  assert.deepEqual({ ...c(rej('unavailable', 'host is starting')), nextDueAt: 0 }, { state: 'error', nextDueAt: 0, scope: 'job', guard: false, stopSession: false, checkCharacters: false });
});

test('not_found: state unchanged, stop this session, check the characters now; bad_params and internal: error, stop this session', () => {
  assert.deepEqual(c(rej('not_found')), { state: null, nextDueAt: null, scope: 'job', guard: false, stopSession: true, checkCharacters: true });
  for (const code of ['bad_params', 'internal'] as const) {
    assert.deepEqual(c(rej(code)), { state: 'error', nextDueAt: null, scope: 'job', guard: false, stopSession: true, checkCharacters: false }, code);
  }
});

test('the broker share refusal is told from the plugin pause by its message', () => {
  assert.equal(isShareWait(rej('rate_limited', RATE_SHARE_MESSAGE)), true);
  assert.equal(isShareWait(rej('rate_limited', 'plugin paused after too many ESI errors')), false);
  assert.equal(isShareWait(rej('timeout', RATE_SHARE_MESSAGE)), false);
  assert.equal(isShareWait(http(420)), false);
  assert.ok(SHARE_RETRY_MS >= 1000, 'the share refills one credit a second');
});
