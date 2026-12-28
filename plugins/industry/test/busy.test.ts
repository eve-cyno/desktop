// The busy slot's state. Short work never flickers (shown after BUSY_SHOW_MS, then held BUSY_HOLD_MS), one text by priority,
// and the finish-date progress as a note under it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUSY_HOLD_MS, BUSY_SHOW_MS, BUSY_WORDS, busy, finishNote } from '../src/ui/busy.js';

const T = { timeout: 30_000 };

function rig() {
  let t = 1000, n = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const b = busy({
    now: () => t,
    setTimer: (fn, ms) => { timers.set(++n, { at: t + ms, fn }); return n; },
    clearTimer: (h) => { timers.delete(h as number); },
  });
  const seen: string[] = [];
  b.on(() => { const v = b.view(); seen.push(v.text || v.note); });
  const tick = (ms: number): void => {
    const end = t + ms;
    for (;;) {
      const next = [...timers].filter(([, x]) => x.at <= end).sort((a, c) => a[1].at - c[1].at)[0];
      if (!next) break;
      timers.delete(next[0]); t = next[1].at; next[1].fn();
    }
    t = end;
  };
  return { b, tick, seen, timers };
}
const EMPTY = { text: '', note: '', shown: false };
const NOTE = finishNote(3, 12);

test('the words and the times are the approved ones', T, () => {
  assert.equal(BUSY_SHOW_MS, 400);
  assert.equal(BUSY_HOLD_MS, 500);
  assert.deepEqual(BUSY_WORDS, {
    settings: 'Planning with the new setting…', plan: 'Updating the plan…', reprice: 'New prices are in. Updating the plan…', tree: 'Drawing the tree…',
  });
  assert.equal(NOTE, 'Working out finish dates… 3 of 12');
});

test('work shorter than 400 ms never shows', T, () => {
  const { b, tick, seen, timers } = rig();
  b.start('plan'); tick(399); assert.deepEqual(b.view(), EMPTY);
  b.end('plan'); tick(2000);
  assert.deepEqual(seen, []); assert.equal(timers.size, 0);
});

test('longer work shows at 400 ms and clears at its end once 500 ms have passed', T, () => {
  const { b, tick, seen } = rig();
  b.start('plan'); tick(400);
  assert.deepEqual(b.view(), { text: BUSY_WORDS.plan, note: '', shown: true });
  tick(800); b.end('plan');
  assert.deepEqual(b.view(), EMPTY);
  assert.deepEqual(seen, [BUSY_WORDS.plan, '']);
});

test('work that ends just after it showed holds the text for 500 ms', T, () => {
  const { b, tick, timers } = rig();
  b.start('plan'); tick(410); b.end('plan');
  tick(489); assert.equal(b.view().text, BUSY_WORDS.plan);
  tick(1); assert.deepEqual(b.view(), EMPTY);
  assert.equal(timers.size, 0);
});

test('a second start of the same work keeps the first clock and announces nothing', T, () => {
  const { b, tick, seen } = rig();
  b.start('plan'); tick(300); b.start('plan'); tick(100);
  assert.equal(b.view().text, BUSY_WORDS.plan);
  b.start('plan'); tick(1000);
  assert.deepEqual(seen, [BUSY_WORDS.plan]);
});

test('work that starts during the hold keeps the slot shown', T, () => {
  const { b, tick, seen } = rig();
  b.start('plan'); tick(400); b.end('plan'); tick(200); b.start('plan'); tick(2000);
  assert.deepEqual(seen, [BUSY_WORDS.plan]);
  b.end('plan'); assert.deepEqual(b.view(), EMPTY);
});

test('the highest priority wins, and the text falls back as each work ends', T, () => {
  const { b, tick } = rig();
  b.note(NOTE);
  for (const id of ['tree', 'reprice', 'plan', 'settings'] as const) b.start(id);
  tick(400);
  for (const id of ['settings', 'plan', 'reprice', 'tree'] as const) { assert.deepEqual(b.view(), { text: BUSY_WORDS[id], note: '', shown: true }); tick(600); b.end(id); }
  assert.deepEqual(b.view(), { text: '', note: NOTE, shown: true });
});

test('the note waits 400 ms, counts on without a new wait, and holds 500 ms', T, () => {
  const { b, tick } = rig();
  b.note(finishNote(0, 2)); tick(200); b.note(finishNote(1, 2)); tick(199);
  assert.deepEqual(b.view(), EMPTY);
  tick(1); assert.equal(b.view().note, finishNote(1, 2));
  b.note(null); tick(499); assert.equal(b.view().note, finishNote(1, 2));
  tick(1); assert.deepEqual(b.view(), EMPTY);
});

test('a short plan while the note shows does not flash the plan text', T, () => {
  const { b, tick, seen } = rig();
  b.note(NOTE); tick(2000);
  b.start('plan'); b.note(null); tick(100); b.note(finishNote(0, 5)); b.end('plan'); tick(1000);
  assert.deepEqual(seen, [NOTE, finishNote(0, 5)]);
});

test('the note follows shown work at once, so the slot does not blink', T, () => {
  const { b, tick, seen } = rig();
  b.start('plan'); tick(900); b.note(NOTE); b.end('plan');
  assert.equal(b.view().note, NOTE);
  assert.deepEqual(seen, [BUSY_WORDS.plan, NOTE]);
  b.note(null); tick(499); assert.equal(b.view().note, NOTE);
  tick(1); assert.deepEqual(b.view(), EMPTY);
});

test('ending work that never started changes nothing', T, () => {
  const { b, tick, seen } = rig();
  b.end('reprice'); b.start('plan'); b.end('settings'); tick(400);
  assert.deepEqual(seen, [BUSY_WORDS.plan]);
});

test('dispose empties the slot, drops the timers and stays silent afterwards', T, () => {
  const { b, tick, seen, timers } = rig();
  b.start('plan'); b.note(NOTE); tick(450); b.dispose();
  assert.deepEqual(b.view(), EMPTY); assert.equal(timers.size, 0);
  b.start('settings'); b.note(NOTE); tick(2000);
  assert.deepEqual(b.view(), EMPTY); assert.equal(timers.size, 0);
  assert.deepEqual(seen, [BUSY_WORDS.plan]);
});
