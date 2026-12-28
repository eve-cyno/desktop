// The typed read of the engine 2.3.0 Track answer fields: schedule.finishUnknownBy, which makes
// makespan a lower bound when it is not empty, and replanBase, the pools a re-plan starts from. The typed read only parses them; the re-plan uses them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atLeastText, readReplanBase, shownFinish, shownMakespan } from '../src/track/result.js';

const base = { stock: { '1040000000002': { '4312': 760 } }, stockPlaces: [1040000000002], wip: { '4312:1:1': { done: 19, delivered: 0, place: 1040000000001, readyAt: 600 } },
  rows: { '4312:1:1': 19 }, facts: ['f1'] };

test('R6 B shownMakespan: the makespan every reader shows, "at least" while finishUnknownBy is not empty', () => {
  assert.deepEqual(shownMakespan({ schedule: { makespan: 3600, criticalPath: ['a'], finishUnknownBy: ['4312:1:1'] } }), { seconds: 3600, atLeast: true });
  assert.deepEqual(shownMakespan({ schedule: { makespan: 3600, criticalPath: ['a'], finishUnknownBy: [] } }), { seconds: 3600, atLeast: false });
  assert.deepEqual(shownMakespan({ schedule: { makespan: 981884, criticalPath: ['a', 'b'], finishUnknownBy: ['4312:1:1'] } }), { seconds: 981884, atLeast: true });
  assert.deepEqual(shownMakespan({ schedule: { makespan: 10, finishUnknownBy: 'a' } }), { seconds: 10, atLeast: false }, 'a malformed list is no unknown');
  assert.deepEqual(shownMakespan({ schedule: { makespan: 3600 } }), { seconds: 3600, atLeast: false }, 'a 2.2.0 answer is exact');
  assert.deepEqual(shownMakespan({ schedule: { makespan: 59.6, finishUnknownBy: ['x'] } }), { seconds: 60, atLeast: true }, 'whole seconds; no criticalPath needed');
  for (const bad of [undefined, null, {}, { schedule: null }, { schedule: {} }, { schedule: { makespan: '1' } }, { schedule: { makespan: -1 } },
    { schedule: { makespan: Number.POSITIVE_INFINITY } }, { schedule: { makespan: Number.NaN } }, { schedule: { criticalPath: [] } }, 1]) {
    assert.equal(shownMakespan(bad), null, JSON.stringify(bad));
  }
  assert.equal(atLeastText(true), 'at least ');
  assert.equal(atLeastText(false), '');
  assert.equal(atLeastText(undefined), '');
});

test('one finish: shownFinish is the live plan\'s end from now, never before a running job\'s, "at least" while Track\'s is; Track\'s own without a plan', () => {
  const NOW = 1_000_000_000;
  const track = (jobs: unknown[] = [], by: string[] = []): unknown => ({ schedule: { makespan: 9000, finishUnknownBy: by }, jobs });
  const live = { plan: { makespan: 3600.4 }, at: NOW - 600_000 };
  assert.deepEqual(shownFinish(track(), live, NOW), { seconds: 3000, atLeast: false }, 'counted from the plan\'s own time');
  assert.deepEqual(shownFinish(track(), live, NOW, NOW - 60_000), { seconds: 3000, atLeast: false }, 'the run\'s time does not move it');
  assert.deepEqual(shownFinish(track([], ['a']), live, NOW), { seconds: 3000, atLeast: true });
  for (const state of ['running', 'ready']) assert.equal(shownFinish(track([{ id: 'a', state, endAt: NOW + 5_000_000 }]), live, NOW)?.seconds, 5000, state);
  assert.equal(shownFinish(track([{ id: 'a', state: 'delivered', endAt: NOW + 5_000_000 }, { id: 'b', state: 'running' }, null]), live, NOW)?.seconds, 3000);
  assert.deepEqual(shownFinish({}, live, NOW), { seconds: 3000, atLeast: false }, 'the plan alone gives it');
  for (const none of [null, { plan: null, at: NOW }, { plan: {}, at: NOW }, { plan: { makespan: -1 }, at: NOW }, { plan: { makespan: Number.NaN }, at: NOW }]) {
    assert.deepEqual(shownFinish(track([], ['a']), none, NOW, NOW - 600_000), { seconds: 8400, atLeast: true }, JSON.stringify(none));
    assert.equal(shownFinish({}, none, NOW), null);
  }
});

test('K2.1 readReplanBase reads stock, stockPlaces, wip, rows and facts', () => {
  assert.deepEqual(readReplanBase({ replanBase: base }), base);
  const empty = { stock: {}, stockPlaces: [], wip: {}, rows: {}, facts: [] };
  assert.deepEqual(readReplanBase({ replanBase: empty }), empty);
  assert.deepEqual(readReplanBase({ replanBase: { ...base, wip: { k: { done: 1, delivered: 1 } } } })?.wip, { k: { done: 1, delivered: 1 } });
});

test('K2.1 readReplanBase is null when the answer has none (a 2.2.0 answer) or it is malformed', () => {
  const bad: unknown[] = [undefined, {}, { replanBase: null }, { replanBase: [] },
    { replanBase: { ...base, stock: { x: { '1': 1 } } } }, { replanBase: { ...base, stock: { '1': { y: 1 } } } }, { replanBase: { ...base, stock: { '1': { '2': -1 } } } },
    { replanBase: { ...base, stock: { '1': 3 } } }, { replanBase: { ...base, stockPlaces: ['1'] } }, { replanBase: { ...base, stockPlaces: undefined } },
    { replanBase: { ...base, wip: { k: { done: 1 } } } }, { replanBase: { ...base, wip: { k: { done: 1, delivered: 0, readyAt: 'x' } } } },
    { replanBase: { ...base, wip: { k: { done: 1, delivered: 0, place: -2 } } } }, { replanBase: { ...base, wip: { k: 1 } } },
    { replanBase: { ...base, rows: { k: 1.5 } } }, { replanBase: { ...base, rows: [] } }, { replanBase: { ...base, facts: [1] } }, { replanBase: { ...base, facts: undefined } }];
  for (const b of bad) assert.equal(readReplanBase(b), null, JSON.stringify(b));
});
