import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Follow, boxOrder } from '../src/logic/follow.js';
import type { CharRow } from '../src/app/characters.js';
import { bundled } from './bundled.js';

const u = bundled();
const ix = (id: number): number => u.byId.get(id)!;
const JITA = ix(30000142), AMARR = ix(30002187);
const rJita = u.region[JITA], rAmarr = u.region[AMARR];
let undrawn = -1; for (let i = 0; i < u.count; i++) if (!u.drawn[i]) { undrawn = i; break; }
const mk = () => new Follow(() => u);
const row = (id: number, name: string, o: Partial<CharRow> = {}): CharRow => ({ id, name, online: true, location: { kind: 'unknown' }, systemIdx: null, drawn: false, ...o });

test('FOL-pick-marks-system', () => { const f = mk(); f.pick(1); f.observe(1, JITA, null); assert.deepEqual([f.view().characterId, f.view().systemIdx], [1, JITA]); });
test('FOL-region-switch-on-border', () => {
  const f = mk(); f.pick(1);
  assert.equal(f.observe(1, JITA, rAmarr)?.switchRegion, true);
  assert.equal(f.observe(1, JITA, rJita)?.switchRegion, false);
});
test('FOL-pause-on-manual-pan', () => {
  const f = mk(); f.pick(1); f.manualMove();
  assert.equal(f.observe(1, JITA, null), null);
  assert.equal(f.view().systemIdx, JITA); assert.equal(f.view().paused, true);
});
test('FOL-recenter-resumes', () => {
  const f = mk(); f.pick(1); f.observe(1, JITA, null); f.manualMove();
  const e = f.recenter();
  assert.equal(e?.systemIdx, JITA); assert.equal(f.view().paused, false);
  assert.ok(f.observe(1, AMARR, rJita));
});
test('FOL-link-click-pauses', () => { const f = mk(); f.pick(1); f.linkClick(); assert.equal(f.view().paused, true); });
test('FOL-active-switches', () => { const f = mk(); f.pickActive(7); f.onActive(9); assert.equal(f.view().characterId, 9); });
test('FOL-active-null-keeps', () => { const f = mk(); f.pickActive(9); f.onActive(null); assert.equal(f.view().characterId, 9); assert.equal(f.view().note, 'none'); });
test('FOL-active-no-character', () => {
  const f = mk(); f.pickActive(9); f.onActive(null, true);
  assert.equal(f.view().characterId, 9); assert.equal(f.view().note, 'active-no-character');
  f.onActive(4); assert.equal(f.view().note, 'none');
});
test('FOL-route-from-default', () => { const f = mk(); f.pick(1); f.observe(1, JITA, null); assert.equal(f.routeFrom(), JITA); });
test('FOL-route-from-hand-survives-jump', () => { const f = mk(); f.pick(1); f.observe(1, JITA, null); f.setFromByHand(AMARR); f.observe(1, ix(30000144), null); assert.equal(f.routeFrom(), AMARR); });
test('FOL-recenter-clears-hand', () => { const f = mk(); f.pick(1); f.observe(1, JITA, null); f.setFromByHand(AMARR); f.recenter(); assert.equal(f.routeFrom(), JITA); });
test('FOL-new-pick-clears-hand', () => { const f = mk(); f.pick(1); f.observe(1, JITA, null); f.setFromByHand(AMARR); f.pick(2); f.observe(2, JITA, null); assert.equal(f.routeFrom(), JITA); });
test('FOL-undrawn-no-switch', () => {
  const f = mk(); f.pick(1);
  assert.equal(f.observe(1, null, null), null);
  assert.equal(f.observe(1, undrawn, null), null);
  assert.ok(undrawn >= 0);
});
test('FOL-observe-other-character-ignored', () => { const f = mk(); f.pick(1); assert.equal(f.observe(2, JITA, null), null); assert.equal(f.view().systemIdx, null); });

test('FOL-order-followed-online-offline-reauth', () => {
  const rows = [row(1, 'Zed', { online: false }), row(2, 'Bea', { location: { kind: 'reauth' } }), row(3, 'Cy'), row(4, 'Al', { location: { kind: 'retry', reason: 'server' } }), row(5, 'Di', { online: false }), row(6, 'Ed')];
  assert.deepEqual(boxOrder(rows, 6).map(r => r.id), [6, 4, 3, 5, 1, 2]);
});
test('FOL-order-ties-by-vault', () => {
  const rows = [row(10, 'Aria'), row(11, 'Aria'), row(12, 'Aria')];
  assert.deepEqual(boxOrder(rows, null).map(r => r.id), [10, 11, 12]);
});
test('FOL-order-pure', () => {
  const rows = [row(1, 'B'), row(2, 'A')];
  assert.deepEqual(boxOrder(rows, null).map(r => r.id), [2, 1]);
  assert.deepEqual(boxOrder(rows, null).map(r => r.id), [2, 1]);
  assert.deepEqual(boxOrder(rows, 1).map(r => r.id), [1, 2]);
  assert.deepEqual(rows.map(r => r.id), [1, 2], 'the input is not reordered');
});
