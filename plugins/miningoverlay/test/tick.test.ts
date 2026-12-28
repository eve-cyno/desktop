import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Feed, Tick, wantsTick, type Timers } from '../src/logic/tick.js';
import type { ToOverlay } from '../src/logic/bus.js';

class FakeTimers implements Timers {
  private next = 1;
  intervals = new Map<number, { fn: () => void; ms: number }>();
  setInterval(fn: () => void, ms: number): number { const id = this.next++; this.intervals.set(id, { fn, ms }); return id; }
  clearInterval(id: number): void { this.intervals.delete(id); }
  advance(ms: number, step = 1000): void { for (let t = 0; t < ms; t += step) for (const i of [...this.intervals.values()]) i.fn(); }
}

test('wantsTick: only a seconds counter (mining, learning, stalled) on a visible overlay', () => {
  for (const s of ['mining', 'learning', 'stalled'] as const) assert.equal(wantsTick([{ state: s }], true), true, s);
  for (const s of ['stopped', 'full', 'nodata'] as const) assert.equal(wantsTick([{ state: s }], true), false, s);
  assert.equal(wantsTick([], true), false);
  assert.equal(wantsTick([{ state: 'stopped' }, { state: 'mining' }], true), true);
  assert.equal(wantsTick([{ state: 'mining' }], false), false, 'hidden overlay');
});

test('Tick runs one 1 s timer while wanted, none otherwise, and never a second one', () => {
  const t = new FakeTimers(); let fired = 0;
  const tick = new Tick(t, () => { fired++; });
  assert.equal(t.intervals.size, 0);
  tick.set(false); assert.equal(t.intervals.size, 0);
  tick.set(true); tick.set(true); tick.set(true);
  assert.equal(t.intervals.size, 1);
  assert.equal([...t.intervals.values()][0]!.ms, 1000);
  t.advance(5000);
  assert.equal(fired, 5, 'at most one post a second');
  tick.set(false); tick.set(false);
  assert.equal(t.intervals.size, 0);
  t.advance(5000);
  assert.equal(fired, 5, 'no post once it is off');
  tick.set(true); assert.equal(t.intervals.size, 1);
});

test('Feed: nothing is posted while the overlay is not visible; state always goes through', () => {
  const sent: ToOverlay[] = [];
  const feed = new Feed((m) => sent.push(m));
  const rows: ToOverlay = { t: 'rows', logFound: true, rows: [] };
  const config: ToOverlay = { t: 'config', density: 'normal', unit: 'h', scheme: 'dark', opacity: 100 };
  feed.post(rows); assert.equal(sent.length, 1);
  feed.setVisible(false);
  assert.deepEqual(sent.at(-1), { t: 'state', hidden: true });
  const n = sent.length;
  feed.post(rows); feed.post(config); feed.post(rows);
  assert.equal(sent.length, n, 'R4: nothing while hidden');
  feed.setVisible(false); assert.equal(sent.length, n, 'no repeat of the same state');
  feed.setVisible(true);
  assert.deepEqual(sent.at(-1), { t: 'state', hidden: false });
  feed.post(rows); assert.equal(sent.length, n + 2);
});
