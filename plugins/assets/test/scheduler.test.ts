// The pure parts of the scheduler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CallGate, SLEEP_GAP_MS, TIMER_S, applyStartSpread, applyWakeSpread, isDue, jitterMs, nextDueAfterSuccess, priorityClass, selectDue,
  type JobKind, type JobView, type Stops,
} from '../src/logic/scheduler.js';
import { mulberry32 } from './helpers/rng.js';

const GO: Stops = { firstRunDone: true, syncPaused: false, pluginPausedUntil: 0, guardUntil: 0 };
const job = (o: Partial<JobView> & { kind: JobKind; ownerCharId?: number }): JobView =>
  ({ ownerCharId: 1, subjectId: 1, nextDueAt: 0, notBefore: 0, running: false, userAsked: false, stoppedThisSession: false, ...o });

test('jitter is floor(rand * 60001) and uses one random draw', () => {
  for (const [r, j] of [[0, 0], [0.5, 30000], [0.9999999, 60000]] as const) {
    let calls = 0;
    assert.equal(jitterMs(() => { calls++; return r; }), j);
    assert.equal(calls, 1);
  }
});

test('next due = max(fetchedAt + timer, expiresAt ?? 0) + jitter over 1000 seeds, never before fetchedAt + timer', () => {
  assert.deepEqual([TIMER_S.assets, TIMER_S.prices, TIMER_S.wallet, TIMER_S.asset_names], [3600, 3600, 120, null], 'the documented cache ages');
  const f = 1_700_000_000_000;
  for (const timerS of [120, 3600]) {
    const base = f + timerS * 1000;
    const expiresCases: (number | null)[] = [f + 30_000, base - 1, base, base + 1, base + 600_000, null];
    for (let seed = 1; seed <= 1000; seed++) {
      const rng = mulberry32(seed);
      const expiresAt = expiresCases[seed % expiresCases.length]!;
      let last = -1;
      const next = nextDueAfterSuccess({ fetchedAt: f, timerS, expiresAt, rand: () => (last = rng()) });
      const j = Math.floor(last * 60_001);
      assert.ok(last >= 0, 'rand was used');
      assert.equal(next, Math.max(base, expiresAt ?? 0) + j, `seed ${seed} timer ${timerS} expires ${expiresAt}`);
      assert.ok(next >= base, 'never before fetchedAt + timer');
      assert.ok(next - Math.max(base, expiresAt ?? 0) <= 60_000);
    }
  }
});

test('priority classes: user 1, business 2, prices 3, names and structures 4, assets 5, contract items 6', () => {
  assert.equal(priorityClass('assets', true), 1);
  assert.equal(priorityClass('prices', true), 1);
  for (const k of ['wallet', 'orders', 'orders_history', 'jobs', 'contracts', 'journal', 'transactions'] as const) assert.equal(priorityClass(k, false), 2);
  assert.equal(priorityClass('contract_items', false), 6, 'spec 6.2: contract items come last');
  assert.equal(priorityClass('prices', false), 3);
  assert.equal(priorityClass('asset_names', false), 4);
  assert.equal(priorityClass('structures', false), 4);
  assert.equal(priorityClass('assets', false), 5);
});

test('isDue: time, notBefore, running, stopped; a user-asked job is due whatever its time', () => {
  const now = 1000;
  assert.equal(isDue(job({ kind: 'assets', nextDueAt: 1000 }), now), true);
  assert.equal(isDue(job({ kind: 'assets', nextDueAt: 1001 }), now), false);
  assert.equal(isDue(job({ kind: 'assets', nextDueAt: 0, notBefore: 1001 }), now), false);
  assert.equal(isDue(job({ kind: 'assets', nextDueAt: 0, running: true }), now), false);
  assert.equal(isDue(job({ kind: 'assets', nextDueAt: 0, stoppedThisSession: true }), now), false);
  assert.equal(isDue(job({ kind: 'assets', nextDueAt: 5000, notBefore: 5000, userAsked: true, stoppedThisSession: true }), now), true);
});

test('selectDue orders by class (1 > 2 > 3 > 4 > 5), then nextDueAt, then the character position', () => {
  const now = 10_000;
  const jobs: JobView[] = [
    job({ kind: 'assets', ownerCharId: 1, nextDueAt: 1 }),
    job({ kind: 'structures', ownerCharId: 1, nextDueAt: 9 }),
    job({ kind: 'asset_names', ownerCharId: 3, nextDueAt: 5 }),
    job({ kind: 'asset_names', ownerCharId: 2, nextDueAt: 5 }),
    job({ kind: 'prices', ownerCharId: 1, nextDueAt: 8 }),
    job({ kind: 'wallet', ownerCharId: 1, nextDueAt: 9000 }),
    job({ kind: 'assets', ownerCharId: 2, nextDueAt: 0, userAsked: true }),
    job({ kind: 'assets', ownerCharId: 4, nextDueAt: now + 1 }), // not due
  ];
  const out = selectDue({ jobs, now, stops: GO, charOrder: [3, 2, 1, 4] });
  assert.deepEqual(out.map(j => `${j.kind}:${j.ownerCharId}`), [
    'assets:2',        // class 1 (user asked)
    'wallet:1',        // class 2
    'prices:1',        // class 3
    'asset_names:3',   // class 4, same nextDueAt: character 3 is first in charOrder
    'asset_names:2',
    'structures:1',    // class 4, later nextDueAt
    'assets:1',        // class 5
  ]);
});

test('selectDue: nothing starts before Start, while paused, in a plugin pause or in the own guard, except what the user asked for in the guard', () => {
  const now = 10_000;
  const jobs = [job({ kind: 'assets', ownerCharId: 1 }), job({ kind: 'prices', ownerCharId: 1, userAsked: true })];
  const names = (s: Partial<Stops>) => selectDue({ jobs, now, stops: { ...GO, ...s }, charOrder: [1] }).map(j => j.kind);
  assert.deepEqual(names({}), ['prices', 'assets']);
  assert.deepEqual(names({ firstRunDone: false }), []);
  assert.deepEqual(names({ syncPaused: true }), []);
  assert.deepEqual(names({ pluginPausedUntil: now + 1 }), []);
  assert.deepEqual(names({ pluginPausedUntil: now }), ['prices', 'assets'], 'a pause that ends now is over');
  assert.deepEqual(names({ guardUntil: now + 1 }), ['prices'], 'the own guard blocks only what the user did not ask for');
});

test('start spread: 36 due jobs get notBefore within 60 s of now, spread over at least 30 s; jobs not due are untouched', () => {
  const now = 8 * 3_600_000;
  const jobs: JobView[] = [];
  for (let c = 1; c <= 12; c++) for (const kind of ['assets', 'asset_names', 'structures'] as const) jobs.push(job({ kind, ownerCharId: c, nextDueAt: now - 1000 }));
  const later = job({ kind: 'prices', nextDueAt: now + 5000 });
  const out = applyStartSpread([...jobs, later], now, mulberry32(42));
  const spread = out.slice(0, 36).map(j => j.notBefore - now);
  assert.ok(spread.every(x => x >= 0 && x <= 60_000), `all within 0..60 s: ${spread.join(',')}`);
  assert.ok(Math.max(...spread) - Math.min(...spread) >= 30_000, 'spread over at least 30 s');
  assert.equal(out[36]!.notBefore, 0);
  assert.equal(jobs[0]!.notBefore, 0, 'input not mutated');
  // The job becomes due at its notBefore, not earlier.
  const first = out[0]!;
  assert.equal(isDue(first, first.notBefore - 1), false);
  assert.equal(isDue(first, first.notBefore), true);
});

test('start-up spread: a job that never synced is not spread, a job with a finished snapshot is (owner 2026-11-05)', () => {
  const now = 100 * 3_600_000;
  const never = job({ kind: 'assets', ownerCharId: 1, nextDueAt: now - 1, neverSynced: true });
  const synced = job({ kind: 'assets', ownerCharId: 2, nextDueAt: now - 1, neverSynced: false });
  const out = applyStartSpread([never, synced], now, () => 0.5);
  assert.equal(out[0]!.notBefore, 0, 'never synced: starts on the first tick');
  assert.equal(isDue(out[0]!, now), true);
  assert.equal(out[1]!.notBefore, now + 30_000, 'synced: keeps the jitter');
  assert.equal(applyStartSpread([job({ kind: 'assets', nextDueAt: now - 1 })], now, () => 0.5)[0]!.notBefore, now + 30_000, 'unknown counts as synced');
  const woke = applyWakeSpread([never], now - SLEEP_GAP_MS - 1, now, () => 0.5);
  assert.equal(woke[0]!.notBefore, now + 30_000, 'the wake spread is unchanged');
});

test('wake spread: only a gap above 5 min counts as a sleep', () => {
  const now = 100 * 3_600_000;
  const jobs = [job({ kind: 'assets', nextDueAt: now - 1 }), job({ kind: 'wallet', nextDueAt: now + 1 })];
  assert.deepEqual(applyWakeSpread(jobs, now - 10_000, now, () => 0.5), jobs);
  assert.deepEqual(applyWakeSpread(jobs, now - SLEEP_GAP_MS, now, () => 0.5), jobs, 'exactly 5 min is not a sleep');
  const woke = applyWakeSpread(jobs, now - SLEEP_GAP_MS - 1, now, () => 0.5);
  assert.equal(woke[0]!.notBefore, now + 30_000);
  assert.equal(woke[1]!.notBefore, 0, 'a job that is not due keeps its time');
});

test('call gate: 4 calls in flight, 3 asset pages, one asset run', () => {
  const g = new CallGate();
  const page = { assetPage: true }, small = { assetPage: false };
  assert.equal(g.tryAcquire(page), true);
  assert.equal(g.tryAcquire(page), true);
  assert.equal(g.tryAcquire(page), true);
  assert.equal(g.tryAcquire(page), false, 'a 4th asset page waits');
  assert.equal(g.tryAcquire(small), true, 'the 4th permit is left for a small call');
  assert.equal(g.tryAcquire(small), false, 'total 4');
  assert.equal(g.inFlight, 4);
  assert.equal(g.assetInFlight, 3);
  g.release(page);
  assert.equal(g.tryAcquire(page), true);
  g.release(small);
  g.release(page); g.release(page); g.release(page);
  assert.equal(g.inFlight, 0);
  assert.equal(g.assetInFlight, 0);
  assert.equal(g.tryStartAssetRun(), true);
  assert.equal(g.tryStartAssetRun(), false, 'one asset run across all characters');
  assert.equal(g.assetRuns, 1);
  g.endAssetRun();
  assert.equal(g.assetRuns, 0);
  assert.equal(g.tryStartAssetRun(), true);
});
