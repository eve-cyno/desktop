import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SENT, forgetSent, parseSent, recordSent, type SentRoute } from '../src/logic/sentroutes.js';

const r = (at: number, to = 30002187): SentRoute => ({ from: 30000142, to, mode: 'fastest', avoid: [], useJb: false, hops: 'destination', at });

test('recordSent stores one entry per character and overwrites', () => {
  const a = recordSent({}, [1, 2], r(10));
  assert.deepEqual(Object.keys(a).sort(), ['1', '2']);
  const b = recordSent(a, [2], r(20, 30000144));
  assert.equal(b['2'].to, 30000144);
  assert.equal(b['1'].at, 10, 'the other character is untouched');
  assert.equal(a['2'].to, 30002187, 'the input is not changed');
});

test('recordSent caps at MAX_SENT and drops the oldest', () => {
  assert.equal(MAX_SENT, 100);
  let s = {};
  for (let i = 1; i <= 101; i++) s = recordSent(s, [i], r(i));
  assert.equal(Object.keys(s).length, 100);
  assert.equal('1' in s, false, 'the oldest is gone');
  assert.equal('101' in s, true);
});

test('forgetSent keeps only visible characters', () => {
  const s = recordSent({}, [1, 2, 3], r(1));
  assert.deepEqual(Object.keys(forgetSent(s, new Set([2]))), ['2']);
});

test('parseSent ignores anything malformed and never throws', () => {
  assert.deepEqual(parseSent(null), {});
  assert.deepEqual(parseSent('x'), {});
  assert.deepEqual(parseSent([1, 2]), {});
  const good = r(5);
  const out = parseSent({ '1': good, '2': { ...good, mode: 'quick' }, '3': { ...good, avoid: 'no' }, '4': null, 'x': good, '5': { ...good, from: 1.5 }, '6': { ...good, hops: 'some' } });
  assert.deepEqual(out, { '1': good });
});
