import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexOf } from '../src/data/universe.js';
import { findRoute } from '../src/logic/route.js';
import { LIMITS } from '../src/logic/limits.js';
import { addAvoid, bridgeNote, bridgeSummary, drawnPath, routeRows } from '../src/logic/routerows.js';
import { bundled } from './bundled.js';

const u = bundled();
const J = indexOf(u, 30000142), A = indexOf(u, 30002187);

test('routeRows numbers the systems and formats security', () => {
  const path = findRoute(u, J, A, 'fastest', new Set())!;
  const rows = routeRows(u, path);
  assert.equal(rows.length, 12);
  assert.deepEqual(rows.map(r => r.n), Array.from({ length: 12 }, (_, i) => i));
  assert.deepEqual(rows[0], { n: 0, pi: 0, id: 30000142, name: 'Jita', security: '0.9', band: 'high', bridge: false });
  assert.equal(rows[11].id, 30002187);
  assert.ok(rows.every(r => /^-?\d\.\d$/.test(r.security)));
  assert.deepEqual(routeRows(u, []), []);
});

test('addAvoid dedupes, caps and refuses from and to', () => {
  assert.deepEqual(addAvoid([], 5), [5]);
  assert.deepEqual(addAvoid([5], 5), [5], 'no duplicate');
  assert.deepEqual(addAvoid([5], 6), [5, 6]);
  assert.deepEqual(addAvoid([5], 30000142, [30000142, 30002187]), [5], 'from is refused');
  assert.deepEqual(addAvoid([5], 30002187, [30000142, 30002187]), [5], 'to is refused');
  const full = Array.from({ length: LIMITS.avoid }, (_, i) => i + 1);
  assert.equal(addAvoid(full, 99999).length, LIMITS.avoid, 'the cap holds');
  assert.equal(addAvoid(full.slice(1), 99999).length, LIMITS.avoid, 'one below the cap still adds');
  const before = [1, 2]; addAvoid(before, 3); assert.deepEqual(before, [1, 2], 'the input list is not changed');
});

test('routeRows marks the system entered by a bridge hop', () => {
  const rows = routeRows(u, [J, A, J], [true, false]);
  assert.deepEqual(rows.map(r => r.bridge), [false, true, false]);
  assert.equal(routeRows(u, [J, A]).every(r => !r.bridge), true, 'no hops given: no bridge');
  assert.deepEqual(bridgeSummary([false, true, true, false]), { jumps: 4, bridges: 2 });
  assert.deepEqual(bridgeSummary([]), { jumps: 0, bridges: 0 });
});
test('bridgeNote: N loaded, the hint when none, and N lines skipped with the first five in the tooltip', () => {
  assert.deepEqual(bridgeNote(0, []), { loaded: '0 loaded', hint: 'Add bridges in Settings \u2192 Map', skipped: null });
  assert.deepEqual(bridgeNote(3, []), { loaded: '3 loaded', hint: null, skipped: null });
  const sk = (line: number, reason: 'format' | 'unknown_system' | 'not_drawn' | 'same_system' | 'too_many') => ({ line, text: `L${line}`, reason });
  const one = bridgeNote(3, [sk(4, 'unknown_system')]);
  assert.equal(one.skipped!.text, '1 line skipped'); assert.equal(one.skipped!.title, 'line 4: L4 (unknown system)');
  const many = bridgeNote(1, [1, 2, 3, 4, 5, 6, 7].map(n => sk(n, 'format')));
  assert.equal(many.skipped!.text, '7 lines skipped');
  assert.equal(many.skipped!.title.split('\n').length, 6, 'five lines and a "and 2 more"');
  assert.ok(many.skipped!.title.endsWith('and 2 more'));
  assert.ok(['format', 'not_drawn', 'same_system', 'too_many'].every(r => bridgeNote(1, [sk(1, r as 'format')]).skipped!.title.includes('(')));
});

test('drawnPath folds the two hops through Thera into one via hop and keeps the flags per hop', () => {
  const T = u.count;
  const d = drawnPath([5, 6, T, 9, 10], [false, true, true, false], [false, true, true, false], u.count);
  assert.deepEqual(d.path, [5, 6, 9, 10]);
  assert.deepEqual(d.wormholes, [false, true, false]);
  assert.deepEqual(d.bridges, [false, false, false]);
  assert.deepEqual(d.vias, [[6, 9]]);
  const direct = drawnPath([5, 6, 7], [false, false], [false, true], u.count);   // a hop straight to Turnur: a wormhole hop, no via
  assert.deepEqual(direct, { path: [5, 6, 7], bridges: [false, false], wormholes: [false, true], vias: [] });
  assert.deepEqual(drawnPath([5, 6], [true], undefined, u.count), { path: [5, 6], bridges: [true], wormholes: [false], vias: [] });
});
