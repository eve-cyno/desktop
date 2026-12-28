// The pace of the contract items reads. Pure rules: 100 per 900 s window, 20 per run, wanted first, the owner's worth contracts next.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PACE_MAX, PACE_WINDOW_MS, RETRY_MS, RUN_MAX, pickContracts, type ContractCand } from '../src/logic/contractpace.js';

const MIN = 60_000;
const T0 = 1_800_000_000_000;
const cand = (id: number, o: Partial<ContractCand> = {}): ContractCand => ({
  contractId: id, holderId: 9001, type: 'item_exchange', status: 'outstanding', issuedByOwner: false, issuedAt: T0 - id * 1000, ...o,
});
const many = (n: number, from = 1): ContractCand[] => Array.from({ length: n }, (_, i) => cand(from + i));

test('the constants are the plan values', () => {
  assert.equal(PACE_MAX, 100);
  assert.equal(PACE_WINDOW_MS, 900_000);
  assert.equal(RUN_MAX, 20);
  assert.equal(RETRY_MS, 900_000);
});

test('250 candidates over 1 h on a fake clock: no 900 s window ever holds more than 100 tries, and the reads go on', () => {
  const done = new Set<number>();
  const tries: number[] = [];
  let calls = 0;
  for (let now = T0; now < T0 + 60 * MIN; now += 10_000) {
    const left = many(250).filter(c => !done.has(c.contractId));
    const { ids } = pickContracts({ candidates: left, triedAt: tries, wanted: [], now });
    assert.ok(ids.length <= RUN_MAX);
    for (const id of ids) { done.add(id); tries.push(now); calls++; }
    const inWindow = tries.filter(t => t > now - PACE_WINDOW_MS).length;
    assert.ok(inWindow <= PACE_MAX, `window at ${now - T0} ms holds ${inWindow}`);
  }
  assert.equal(done.size, 250, 'all 250 are read within the hour');
  assert.equal(calls, 250);
  // every 900 s window anywhere in the hour, not only the ones ending on a pick
  for (let end = T0; end <= T0 + 60 * MIN; end += 1000) assert.ok(tries.filter(t => t > end - PACE_WINDOW_MS && t <= end).length <= PACE_MAX);
});

test('at most 20 per run, and nextDueAt is now while the window has room', () => {
  const r = pickContracts({ candidates: many(250), triedAt: [], wanted: [], now: T0 });
  assert.equal(r.ids.length, 20);
  assert.equal(r.nextDueAt, T0);
});

test('wanted ids come first, in the order asked, then the outstanding worth contracts the owner issued, then the newest', () => {
  const candidates = [
    cand(1, { issuedAt: T0 - 5000 }), cand(2, { issuedAt: T0 - 1000 }), cand(3, { issuedByOwner: true, issuedAt: T0 - 9000 }),
    cand(4, { issuedByOwner: true, type: 'courier', issuedAt: T0 - 8000 }), cand(5, { issuedByOwner: true, status: 'finished', issuedAt: T0 - 7000 }),
    cand(6, { issuedByOwner: true, type: 'auction', issuedAt: T0 - 6000 }), cand(7, { issuedAt: null }),
  ];
  assert.deepEqual(pickContracts({ candidates, triedAt: [], wanted: [], now: T0 }).ids, [6, 3, 2, 1, 5, 4, 7]);
  assert.deepEqual(pickContracts({ candidates, triedAt: [], wanted: [7, 4], now: T0 }).ids, [7, 4, 6, 3, 2, 1, 5]);
  assert.deepEqual(pickContracts({ candidates, triedAt: [], wanted: [99], now: T0 }).ids, [6, 3, 2, 1, 5, 4, 7], 'a wanted id that is no candidate is ignored');
});

test('wanted ids are read first even when the window leaves room for one only', () => {
  const triedAt = Array.from({ length: 99 }, (_, i) => T0 - i * 1000);
  assert.deepEqual(pickContracts({ candidates: many(30), triedAt, wanted: [30], now: T0 }).ids, [30]);
});

test('a full window gives no id; nextDueAt is when the oldest try leaves it', () => {
  const triedAt = Array.from({ length: 100 }, (_, i) => T0 - 10 * MIN + i * 1000); // the oldest is 10 min old
  const r = pickContracts({ candidates: many(5), triedAt, wanted: [1], now: T0 });
  assert.deepEqual(r.ids, []);
  assert.equal(r.nextDueAt, T0 - 10 * MIN + PACE_WINDOW_MS);
  // the moment it leaves, one place is open
  const later = pickContracts({ candidates: many(5), triedAt, wanted: [], now: T0 - 10 * MIN + PACE_WINDOW_MS });
  assert.equal(later.ids.length, 1);
});

test('a try exactly one window old no longer counts', () => {
  const r = pickContracts({ candidates: many(3), triedAt: [T0 - PACE_WINDOW_MS], wanted: [], now: T0 });
  assert.equal(r.ids.length, 3);
});

test('a run that uses the last places gives the time the oldest counted try leaves', () => {
  const triedAt = Array.from({ length: 90 }, (_, i) => T0 - 12 * MIN + i * 1000);
  const r = pickContracts({ candidates: many(40), triedAt, wanted: [], now: T0 });
  assert.equal(r.ids.length, 10);
  assert.equal(r.nextDueAt, T0 - 12 * MIN + PACE_WINDOW_MS);
});

test('no candidate: no ids and nextDueAt null', () => {
  assert.deepEqual(pickContracts({ candidates: [], triedAt: [T0], wanted: [], now: T0 }), { ids: [], nextDueAt: null });
  assert.deepEqual(pickContracts({ candidates: many(3), triedAt: [], wanted: [], now: T0 }), { ids: [1, 2, 3], nextDueAt: null });
});

test('OQ5: a corporation contract the owner issued does not rank as one that counts in Worth, but is still read', () => {
  const cands = [cand(1, { issuedByOwner: true, forCorporation: true, issuedAt: T0 - 1000 }), cand(2, { issuedByOwner: true, issuedAt: T0 - 9000 })];
  assert.deepEqual(pickContracts({ candidates: cands, triedAt: [], wanted: [], now: T0 }).ids, [2, 1]);
  assert.deepEqual(pickContracts({ candidates: cands, triedAt: [], wanted: [1], now: T0 }).ids, [1, 2], 'wanted first');
});
