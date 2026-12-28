import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loginKeys, layoutScope, planApply, cascadeSpot, visibleKeys, targetRect } from '../src/logic/layout.js';
import { defaultProfile } from '../src/logic/profile.js';
import { LIMITS } from '../src/logic/limits.js';
import { hex, KEYS } from './fixtures.js';
import type { DisplayLite, OverlayKey, Profile, Rect, WindowLite } from '../src/logic/types.js';

const R = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const D1: DisplayLite = { id: 1, bounds: R(0, 0, 1920, 1080), scaleFactor: 1 };
const D2: DisplayLite = { id: 2, bounds: R(1920, 0, 1280, 720), scaleFactor: 1 };
const win = (id: number, kind: WindowLite['kind']): WindowLite => ({ id, kind, key: null, active: false, minimized: false, bounds: R(0, 0, 100, 100) });
const inside = (r: Rect, d: Rect): boolean => r.x >= d.x && r.y >= d.y && r.x + r.width <= d.x + d.width && r.y + r.height <= d.y + d.height;

test('loginKeys renumbers in id order', () => {
  const ws = [win(9, 'login'), win(4, 'login'), win(2, 'client'), win(7, 'other')];
  assert.deepEqual([...loginKeys(ws)], [[4, 'login:1'], [9, 'login:2']]);
  assert.deepEqual([...loginKeys(ws.filter((w) => w.id !== 4))], [[9, 'login:1']]);
  assert.equal(loginKeys([]).size, 0);
  const before = JSON.stringify(ws);
  loginKeys(ws);
  assert.equal(JSON.stringify(ws), before);
});

test('planApply fits off-display entries and keeps the rest', () => {
  const plan = planApply({
    overlays: [
      { id: 5, key: KEYS[1], bounds: R(0, 0, 320, 180) },
      { id: 3, key: KEYS[0], bounds: R(0, 0, 320, 180) },
      { id: 8, key: 'login:1', bounds: R(0, 0, 320, 180) },
    ],
    layout: { [KEYS[0]]: R(5000, 4000, 320, 180), [KEYS[1]]: R(100, 100, 320, 180), 'login:1': R(-300, 50, 320, 180) },
    displays: [D1, D2],
  });
  assert.equal(plan.length, 1);
  assert.deepEqual(plan[0].map((e) => e.id), [3, 5, 8]); // by overlay id
  for (const e of plan[0]) assert.ok(inside(e.bounds, D1.bounds) || inside(e.bounds, D2.bounds), `off display: ${JSON.stringify(e)}`);
  assert.deepEqual(plan[0][1].bounds, R(100, 100, 320, 180)); // already on a display: untouched
  assert.equal(plan[0][0].bounds.x >= 1920, true); // nearest display is D2
  assert.equal(plan[0][2].bounds.x, 0);
});

test('planApply drops unchanged entries', () => {
  const same = R(10, 20, 320, 180);
  const plan = planApply({
    overlays: [
      { id: 1, key: KEYS[0], bounds: same },
      { id: 2, key: KEYS[1], bounds: R(0, 0, 320, 180) },
      { id: 3, key: KEYS[2], bounds: R(0, 0, 320, 180) }, // no layout entry: nothing to apply
    ],
    layout: { [KEYS[0]]: { ...same }, [KEYS[1]]: R(50, 50, 320, 180) },
    displays: [D1],
  });
  assert.deepEqual(plan, [[{ id: 2, bounds: R(50, 50, 320, 180) }]]);
  assert.deepEqual(planApply({ overlays: [{ id: 1, key: KEYS[0], bounds: same }], layout: { [KEYS[0]]: same }, displays: [D1] }), []);
  assert.deepEqual(planApply({ overlays: [], layout: {}, displays: [] }), []);
});

test('planApply splits more than 64 into batches of 64', () => {
  const overlays = [];
  const layout: Record<string, Rect> = {};
  for (let i = 0; i < 130; i++) {
    const key = `login:${i + 1}`;
    overlays.push({ id: 1000 - i, key: key as OverlayKey, bounds: R(0, 0, 200, 120) });
    layout[key] = R(i, 10, 200, 120);
  }
  const plan = planApply({ overlays, layout, displays: [D1] });
  assert.deepEqual(plan.map((b) => b.length), [LIMITS.batch, LIMITS.batch, 2]);
  const ids = plan.flat().map((e) => e.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
  assert.equal(new Set(ids).size, 130);
  const exact = planApply({ overlays: overlays.slice(0, 64), layout, displays: [D1] });
  assert.deepEqual(exact.map((b) => b.length), [64]);
});

test('planApply is deterministic for duplicate ids and empty displays', () => {
  const a = { overlays: [{ id: 2, key: KEYS[0], bounds: R(0, 0, 200, 120) }, { id: 2, key: KEYS[1], bounds: R(0, 0, 200, 120) }, { id: 1, key: KEYS[2], bounds: R(0, 0, 200, 120) }], layout: { [KEYS[0]]: R(9, 9, 200, 120), [KEYS[1]]: R(8, 8, 200, 120), [KEYS[2]]: R(7, 7, 200, 120) }, displays: [D1] };
  const p = planApply(a);
  assert.deepEqual(p[0].map((e) => e.id), [1, 2]);
  assert.deepEqual(planApply({ ...a, overlays: [...a.overlays].reverse() })[0].map((e) => e.id), [1, 2]);
  assert.deepEqual(planApply({ ...a, displays: [] }), []); // no display: nothing the host would accept
  const before = JSON.stringify(a);
  planApply(a);
  assert.equal(JSON.stringify(a), before);
});

test('layoutScope keeps the last scope while no EVE window is active', () => {
  assert.equal(layoutScope('flat', KEYS[0], KEYS[1]), 'flat');
  assert.equal(layoutScope('flat', null, KEYS[1]), 'flat');
  assert.equal(layoutScope('perActive', KEYS[0], 'flat'), KEYS[0]);
  assert.equal(layoutScope('perActive', null, KEYS[1]), KEYS[1]);
  assert.equal(layoutScope('perActive', null, 'flat'), 'flat');
});

test('cascadeSpot steps 32 DIP and wraps on the display', () => {
  const size = { width: 320, height: 180 };
  assert.deepEqual(cascadeSpot(0, D1, size), R(0, 0, 320, 180));
  assert.deepEqual(cascadeSpot(1, D1, size), R(32, 32, 320, 180));
  assert.deepEqual(cascadeSpot(3, D2, size), R(1920 + 96, 96, 320, 180));
  for (let i = 0; i < 200; i++) assert.ok(inside(cascadeSpot(i, D1, size), D1.bounds) && inside(cascadeSpot(i, D2, size), D2.bounds), `index ${i}`);
  assert.notDeepEqual(cascadeSpot(40, D1, size), cascadeSpot(41, D1, size));
  assert.deepEqual(cascadeSpot(5, D1, { width: 5000, height: 5000 }), R(0, 0, 5000, 5000)); // larger than the display: top-left
  const neg: DisplayLite = { id: 3, bounds: R(-1920, -200, 800, 600), scaleFactor: 1 };
  assert.deepEqual(cascadeSpot(2, neg, size), R(-1920 + 64, -200 + 64, 320, 180));
  assert.ok(Number.isInteger(cascadeSpot(1, D1, { width: 320.4, height: 180.6 }).width));
});

const ov = (key: OverlayKey, windowId: number | null) => ({ key, windowId });
const prof = (f: (p: Profile) => void): Profile => { const p = defaultProfile('p1', 'P'); p.hide = { activeClient: false, onlyWhenEveActive: false, login: false, chars: [] }; f(p); return p; };
const base = (profile: Profile, over: Partial<Parameters<typeof visibleKeys>[0]> = {}) => visibleKeys({ profile, overlays: [ov(KEYS[0], 10), ov(KEYS[1], 11), ov('login:1', 12)], activeWindowId: 10, eveActive: true, hiddenAll: false, ...over });

test('visibleKeys hides the active client only when asked', () => {
  assert.deepEqual([...base(prof(() => {}))].sort(), [KEYS[0], KEYS[1], 'login:1'].sort());
  assert.deepEqual([...base(prof((p) => { p.hide.activeClient = true; }))].sort(), [KEYS[1], 'login:1'].sort());
  assert.equal(base(prof((p) => { p.hide.activeClient = true; }), { activeWindowId: null }).size, 3);
  assert.equal(base(prof((p) => { p.hide.activeClient = true; }), { overlays: [ov(KEYS[0], null)], activeWindowId: null }).size, 1);
});

test('visibleKeys hides everything while no EVE window is active when asked', () => {
  const p = prof((q) => { q.hide.onlyWhenEveActive = true; });
  assert.equal(base(p, { eveActive: false }).size, 0);
  assert.equal(base(p, { eveActive: true }).size, 3);
  assert.equal(base(prof(() => {}), { eveActive: false }).size, 3);
  assert.equal(base(prof(() => {}), { hiddenAll: true }).size, 0);
});

test('visibleKeys honours per-character hide and login hide', () => {
  assert.deepEqual([...base(prof((p) => { p.hide.chars = [KEYS[1]]; }))].sort(), [KEYS[0], 'login:1'].sort());
  assert.deepEqual([...base(prof((p) => { p.hide.login = true; }))].sort(), [KEYS[0], KEYS[1]].sort());
  assert.equal(base(prof((p) => { p.hide.login = true; p.hide.chars = [KEYS[0], KEYS[1]]; })).size, 0);
  assert.equal(base(prof((p) => { p.hide.chars = [hex('f')]; })).size, 3);
  const p = prof((q) => { q.hide.chars = [KEYS[0]]; });
  const before = JSON.stringify(p);
  base(p);
  assert.equal(JSON.stringify(p), before);
});

test('planApply never emits a rect the host would refuse', () => {
  const o = (id: number, key: OverlayKey) => ({ id, key, bounds: R(0, 0, 200, 120) });
  const bad = planApply({
    overlays: [o(1, KEYS[0]), o(2, KEYS[1]), o(3, KEYS[2]), o(4, KEYS[3]), o(5, KEYS[4]), o(6, KEYS[5])],
    layout: { [KEYS[0]]: R(10, 10, 0, 120), [KEYS[1]]: R(10, 10, NaN, 120), [KEYS[2]]: R(10, 10, -5, 120), [KEYS[3]]: R(Infinity, 0, 200, 120), [KEYS[4]]: R(20, 20, 200, 120), [KEYS[5]]: R(0, 0, 200, 0) },
    displays: [D1],
  });
  assert.deepEqual(bad, [[{ id: 5, bounds: R(20, 20, 200, 120) }]]);
  const lay = { [KEYS[0]]: R(20, 20, 200, 120) };
  assert.deepEqual(planApply({ overlays: [o(1, KEYS[0])], layout: lay, displays: [] }), []);
  const tiny: DisplayLite = { id: 9, bounds: R(0, 0, 100, 60), scaleFactor: 1 }; // smaller than sizeMin: nothing fits
  assert.deepEqual(planApply({ overlays: [o(1, KEYS[0])], layout: lay, displays: [tiny] }), []);
  assert.deepEqual(planApply({ overlays: [o(1, KEYS[0])], layout: lay, displays: [{ id: 8, bounds: R(0, 0, NaN, 5), scaleFactor: 1 }] }), []);
  // every emitted rect lies on one display
  for (const e of planApply({ overlays: [o(1, KEYS[0])], layout: { [KEYS[0]]: R(9000, 9000, 5000, 5000) }, displays: [D1, D2] }).flat()) assert.ok(inside(e.bounds, D1.bounds) || inside(e.bounds, D2.bounds));
});

test('targetRect fits an off-display rect, keeps an exact one, and is null when nothing fits', () => {
  assert.deepEqual(targetRect(R(100, 50, 320, 180), [D1]), R(100, 50, 320, 180));
  const f = targetRect(R(5000, 5000, 320, 180), [D1]);
  assert.ok(f !== null && f.x + f.width <= 1920 && f.y + f.height <= 1080);
  assert.equal(targetRect(R(0, 0, 320, 180), []), null);
  assert.equal(targetRect(R(0, 0, 0, 180), [D1]), null);
});
