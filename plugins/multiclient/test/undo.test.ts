// The undo record (row 42): pure, one step deep, built from the rect before an edit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dockRecord, groupRecord, layoutRecord, skipRecord, undoDescription, undoInvolves } from '../src/logic/undo.js';
import type { Rect } from '../src/logic/types.js';
import { KEYS } from './fixtures.js';

const R = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });

test('a recorded move keeps the old rect under its key and is labelled Move', () => {
  const rec = layoutRecord('flat', KEYS[0], R(10, 10, 320, 180), R(50, 60, 320, 180));
  assert.ok(rec !== null && rec.kind === 'layout');
  assert.deepEqual(rec.before, { [KEYS[0]]: R(10, 10, 320, 180) });
  assert.equal(rec.scope, 'flat');
  assert.equal(undoDescription(rec).kind, 'move');
});

test('a change of size is labelled Resize; a size and position change too', () => {
  assert.equal(undoDescription(layoutRecord('flat', KEYS[0], R(10, 10, 320, 180), R(10, 10, 400, 225))!).kind, 'resize');
  assert.equal(undoDescription(layoutRecord('flat', KEYS[0], R(10, 10, 320, 180), R(30, 10, 400, 225))!).kind, 'resize');
});

test('the old rect is copied, never shared', () => {
  const old = R(1, 2, 320, 180);
  const rec = layoutRecord('flat', KEYS[0], old, R(5, 5, 320, 180));
  old.x = 99;
  assert.ok(rec !== null && rec.kind === 'layout');
  assert.equal(rec.before[KEYS[0]]?.x, 1);
});

test('an unknown old rect is null (the key is deleted on undo); an unchanged rect records nothing', () => {
  const rec = layoutRecord(KEYS[1], KEYS[0], null, R(5, 5, 320, 180));
  assert.ok(rec !== null && rec.kind === 'layout');
  assert.deepEqual(rec.before, { [KEYS[0]]: null });
  assert.equal(layoutRecord('flat', KEYS[0], R(5, 5, 320, 180), R(5, 5, 320, 180)), null);
});

test('a skip record names the direction', () => {
  assert.equal(undoDescription(skipRecord(KEYS[0], true)).kind, 'skip');
  assert.equal(undoDescription(skipRecord(KEYS[0], false)).kind, 'unskip');
  assert.deepEqual(skipRecord(KEYS[0], true), { kind: 'skip', key: KEYS[0], label: 'Skip' });
});

test('a group record keeps every changed key once; an unchanged key is left out; null when nothing changed', () => {
  const before = new Map<string, Rect | null>([[KEYS[0], R(1, 1, 320, 180)], [KEYS[1], R(5, 5, 320, 180)], [KEYS[2], null]]);
  const after = new Map<string, Rect>([[KEYS[0], R(9, 9, 320, 180)], [KEYS[1], R(5, 5, 320, 180)], [KEYS[2], R(7, 7, 320, 180)]]);
  const rec = groupRecord('flat', before, after);
  assert.ok(rec !== null && rec.kind === 'layout');
  assert.deepEqual(rec.before, { [KEYS[0]]: R(1, 1, 320, 180), [KEYS[2]]: null });
  assert.equal(rec.count, 2);
  assert.equal(undoDescription(rec).kind, 'move');
  assert.equal(groupRecord('flat', new Map([[KEYS[0], R(1, 1, 320, 180)]]), new Map([[KEYS[0], R(1, 1, 320, 180)]])), null);
});

test('undoDescription: kind, the name of a single edit, the count of a group edit', () => {
  assert.deepEqual(undoDescription(layoutRecord('flat', KEYS[0], R(1, 1, 320, 180), R(2, 2, 320, 180), 'Test Pilot 2')!), { kind: 'move', name: 'Test Pilot 2' });
  assert.deepEqual(undoDescription(layoutRecord('flat', KEYS[0], R(1, 1, 320, 180), R(2, 2, 400, 225))!), { kind: 'resize' });
  assert.deepEqual(undoDescription(skipRecord(KEYS[0], true, 'A')), { kind: 'skip', name: 'A' });
  assert.deepEqual(undoDescription(skipRecord(KEYS[0], false)), { kind: 'unskip' });
  const g = groupRecord('flat', new Map([[KEYS[0], R(1, 1, 320, 180)], [KEYS[1], R(1, 1, 320, 180)]]), new Map([[KEYS[0], R(2, 1, 320, 180)], [KEYS[1], R(2, 1, 320, 180)]]));
  assert.deepEqual(undoDescription(g!), { kind: 'move', count: 2 });
});

test('a dock record keeps the rects before, the region id before and the region name; labels Dock and Undock; the description names the region', () => {
  const before = new Map<string, Rect | null>([[KEYS[0], R(1, 2, 320, 180)], [KEYS[1], null]]);
  const d = dockRecord('flat', before, KEYS[0], null, true, 'Mining', 'Test Pilot 2');
  assert.ok(d.kind === 'layout');
  assert.deepEqual(d.before, { [KEYS[0]]: R(1, 2, 320, 180), [KEYS[1]]: null });
  assert.deepEqual(d.regionBefore, { [KEYS[0]]: null });
  assert.equal(undoDescription(d).kind, 'dock');
  assert.deepEqual(undoDescription(d), { kind: 'dock', name: 'Test Pilot 2', region: 'Mining' });
  const u = dockRecord('flat', before, KEYS[0], 'r1', false, 'Mining');
  assert.equal(undoDescription(u).kind, 'undock');
  assert.deepEqual(undoDescription(u), { kind: 'undock', region: 'Mining' });
  assert.deepEqual(u.kind === 'layout' && u.regionBefore, { [KEYS[0]]: 'r1' });
});

test('a dock record is kept although no rect changed, and copies the rects', () => {
  const old = R(1, 2, 320, 180);
  const d = dockRecord('flat', new Map([[KEYS[0], old]]), KEYS[0], null, true);
  old.x = 99;
  assert.ok(d.kind === 'layout' && d.before[KEYS[0]]?.x === 1);
  assert.deepEqual(undoDescription(d), { kind: 'dock' });
});

test('undoInvolves: a layout record has its keys, a skip record its key', () => {
  const rec = groupRecord('flat', new Map([[KEYS[0], R(1, 1, 320, 180)], [KEYS[1], R(1, 1, 320, 180)]]), new Map([[KEYS[0], R(2, 1, 320, 180)], [KEYS[1], R(2, 1, 320, 180)]]))!;
  assert.equal(undoInvolves(rec, KEYS[1]), true);
  assert.equal(undoInvolves(rec, KEYS[2]), false);
  assert.equal(undoInvolves(skipRecord(KEYS[0], true), KEYS[0]), true);
  assert.equal(undoInvolves(skipRecord(KEYS[0], true), KEYS[1]), false);
});
