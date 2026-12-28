import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LagTracker, LAG_WINDOW_MS } from '../src/time.js';

test('lag is 0 before any observation', () => { const l = new LagTracker(); assert.equal(l.lag(), 0); assert.equal(l.logNow(5000), 5000); });

test('lag is the minimum of rx - t over the last 60 s', () => {
  const l = new LagTracker();
  l.observe(1000, 1900);   // 900
  l.observe(2000, 2300);   // 300
  l.observe(3000, 4000);   // 1000
  assert.equal(l.lag(), 300);
  assert.equal(l.logNow(10_000), 9700);
  // The last of these arrived at rx 4000; once the newest arrival is more than 60 s later none of them counts.
  const rx = 4000 + LAG_WINDOW_MS + 1;
  l.observe(rx - 1500, rx);   // 1500
  assert.equal(l.lag(), 1500);
  l.observe(rx - 690, rx + 10);   // 700
  assert.equal(l.lag(), 700);
});

test('negative lag (PC clock behind EVE) gives logNow ahead of Date.now', () => {
  const l = new LagTracker();
  l.observe(10_000, 8_500);   // -1500
  l.observe(11_000, 10_200);  // -800
  assert.equal(l.lag(), -1500);
  assert.equal(l.logNow(20_000), 21_500);
});
