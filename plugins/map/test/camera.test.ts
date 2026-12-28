import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fit, isDrawable, toScreen, toWorld, zoomAt, pan, resize, ZOOM_MIN, ZOOM_MAX, FIT_PAD, type Bounds } from '../src/render/camera.js';
import { universeScene } from '../src/render/views.js';
import { decodePack } from '../src/data/pack.js';
import { tinyPack } from './fixtures.js';
import { bundled } from './bundled.js';

const b: Bounds = { minX: -100, minY: -50, maxX: 300, maxY: 150 };
const near = (a: number, e: number, eps = 1e-9) => assert.ok(Math.abs(a - e) < eps, `${a} vs ${e}`);

test('fit puts every node inside the pane with 24 px padding', () => {
  const c = fit(b, 800, 600, 2);
  for (const [x, y] of [[b.minX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY], [b.maxX, b.minY]]) {
    const [sx, sy] = toScreen(c, x, y);
    assert.ok(sx >= FIT_PAD - 1e-9 && sx <= 800 - FIT_PAD + 1e-9 && sy >= FIT_PAD - 1e-9 && sy <= 600 - FIT_PAD + 1e-9);
  }
  assert.equal(c.fitScale, c.scale); assert.equal(c.dpr, 2);
});
test('fit on a zero-size pane is not drawable', () => assert.equal(isDrawable(fit(b, 0, 0, 1)), false));
test('fit on a pane inside the padding is not drawable and has scale 0', () => {
  for (const [w, h] of [[47, 300], [300, 47], [48, 48], [10, 10]]) { const c = fit(b, w, h, 1); assert.equal(c.scale, 0); assert.equal(c.fitScale, 0); assert.equal(isDrawable(c), false); }
  assert.equal(isDrawable(fit(b, 49, 49, 1)), true);
});
test('fit on a degenerate box is drawable', () => assert.equal(isDrawable(fit({ minX: 5, minY: 5, maxX: 5, maxY: 5 }, 400, 300, 1)), true));
test('north is up', () => {
  const c = fit(b, 800, 600, 1);
  assert.ok(toScreen(c, 0, 100)[1] < toScreen(c, 0, -100)[1]);
});
test('toWorld inverts toScreen', () => {
  const c = fit(b, 800, 600, 1);
  const [sx, sy] = toScreen(c, 12.5, -7.25); const [wx, wy] = toWorld(c, sx, sy);
  near(wx, 12.5); near(wy, -7.25);
});
test('zoomAt keeps the world point under the cursor fixed', () => {
  const c = fit(b, 800, 600, 1);
  const [wx, wy] = toWorld(c, 123, 456);
  const z = zoomAt(c, 123, 456, 3);
  const [sx, sy] = toScreen(z, wx, wy);
  near(sx, 123, 1e-6); near(sy, 456, 1e-6); near(z.scale, c.scale * 3);
});
test('zoom is clamped between 0.8 and 64 times the fit scale', () => {
  const c = fit(b, 800, 600, 1);
  assert.equal(ZOOM_MIN, 0.8); assert.equal(ZOOM_MAX, 64);
  near(zoomAt(c, 0, 0, 1e6).scale, c.fitScale * 64);
  near(zoomAt(c, 0, 0, 1e-6).scale, c.fitScale * 0.8);
});
test('pan moves the screen position by the delta', () => {
  const c = fit(b, 800, 600, 1); const p = pan(c, 10, -5);
  const [a1, a2] = toScreen(c, 1, 1); const [b1, b2] = toScreen(p, 1, 1);
  near(b1 - a1, 10); near(b2 - a2, -5);
});
test('resize keeps the world centre and the scale', () => {
  const c = zoomAt(fit(b, 800, 600, 1), 100, 100, 2);
  const [cx, cy] = toWorld(c, 400, 300);
  const r = resize(c, 1000, 400, 2);
  near(r.scale, c.scale); assert.equal(r.dpr, 2); assert.equal(r.fitScale, c.fitScale);
  const [rx, ry] = toWorld(r, 500, 200);
  near(rx, cx, 1e-6); near(ry, cy, 1e-6);
});
test('resize of a zero-scale camera only takes the new size; the caller refits', () => {
  const r = resize(fit(b, 0, 0, 1), 800, 600, 1);
  assert.equal(isDrawable(r), false); assert.equal(r.width, 800);
  assert.equal(isDrawable(fit(b, r.width, r.height, 1)), true);
});

test('north is up on a tiny universe: the higher y2 is higher on screen', () => {
  const u = decodePack(tinyPack({ systems: [
    { id: 1, name: 'N', x2: 0, y2: 10 }, { id: 2, name: 'S', x2: 0, y2: -10 }, { id: 3, name: 'E', x2: 10, y2: 0 }, { id: 4, name: 'W', x2: -10, y2: 0 }],
    gates: [[0, 1], [1, 2], [2, 3]] }), 'x');
  const sc = universeScene(u); const c = fit(sc.bounds, 800, 600, 1);
  const s = (i: number) => toScreen(c, u.x2[i], u.y2[i]);
  assert.ok(s(0)[1] < s(1)[1]); assert.ok(s(2)[0] > s(3)[0]);
});

const real = bundled();
test('north is up: Venal above The Forge, Fountain left of it, Heimatar right, Catch below', () => {
  const u = real!; const sc = universeScene(u); const c = fit(sc.bounds, 1200, 800, 1);
  const mean = (name: string) => {
    const r = [...u.regions.values()].find(x => x.name === name)!;
    const pts = r.systems.filter(i => u.drawn[i]).map(i => toScreen(c, u.x2[i], u.y2[i]));
    return [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
  };
  const forge = mean('The Forge');
  assert.ok(mean('Venal')[1] < forge[1]); assert.ok(mean('Fountain')[0] < forge[0]);
  assert.ok(mean('Heimatar')[0] > forge[0]); assert.ok(mean('Catch')[1] > forge[1]);
});
