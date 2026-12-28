import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snap, placeOnDisplay, fitToDisplays, resizeBy, resizeHandle, zoomRect, slotRect } from '../src/logic/geometry.js';
import { LIMITS } from '../src/logic/limits.js';
import type { Anchor9, DisplayLite, Rect, Size } from '../src/logic/types.js';

const R = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const disp = (id: number, b: Rect, scaleFactor = 1): DisplayLite => ({ id, bounds: b, scaleFactor });
const size = (r: Rect): Size => ({ width: r.width, height: r.height });
const inside = (r: Rect, d: Rect): boolean => r.x >= d.x && r.y >= d.y && r.x + r.width <= d.x + d.width && r.y + r.height <= d.y + d.height;
const finite = (r: Rect): boolean => [r.x, r.y, r.width, r.height].every((v) => Number.isInteger(v));
const D1 = disp(1, R(0, 0, 1920, 1080));
const D2 = disp(2, R(1920, 0, 2560, 1440), 1.5);
const DNEG = disp(3, R(-1920, -200, 1920, 1080));
const r384 = R(500, 400, 384, 216);
const disp1 = R(0, 0, 1920, 1080);
const ANCHORS: Anchor9[] = ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'];

// snap
test('snap pulls an edge within 12 px to a neighbour edge', () => {
  const other = R(500, 100, 320, 180);
  assert.deepEqual(snap(R(830, 105, 320, 180), [other], [D1]), R(820, 100, 320, 180)); // left to other's right, top to top
  assert.deepEqual(snap(R(171, 290, 320, 180), [other], [D1]), R(180, 280, 320, 180)); // right to other's left (500-320=180), top to bottom
  assert.deepEqual(snap(R(830, 105, 320, 180), [other], [D1], 4), R(830, 105, 320, 180)); // 10 px apart, threshold 4
  assert.deepEqual(snap(R(832, 300, 320, 180), [other], [D1]), R(820, 300, 320, 180)); // axes are independent
  assert.deepEqual(snap(R(812, 105, 320, 180), [other], [D1]), R(820, 100, 320, 180)); // 8 px inside the other: still snaps
  assert.deepEqual(snap(R(832, 105, 320, 180), [other], [D1]), R(820, 100, 320, 180)); // exactly at the 12 px limit
  assert.deepEqual(snap(R(833, 105, 320, 180), [other], [D1]), R(833, 100, 320, 180)); // 13 px: x not pulled
});
test('snap takes the nearest of several candidates', () => {
  const a = R(500, 100, 320, 180), b = R(826, 100, 320, 180);
  assert.deepEqual(snap(R(828, 400, 100, 56), [a, b], [D1]), R(826, 400, 100, 56)); // 2 px from b's left, 8 from a's right
});
test('snap pulls to a display edge, also with negative coordinates', () => {
  assert.deepEqual(snap(R(7, 5, 320, 180), [], [D1]), R(0, 0, 320, 180));
  assert.deepEqual(snap(R(1590, 895, 320, 180), [], [D1]), R(1600, 900, 320, 180)); // right/bottom edges
  assert.deepEqual(snap(R(-1915, -190, 320, 180), [], [DNEG]), R(-1920, -200, 320, 180));
  assert.deepEqual(snap(R(-325, 695, 320, 180), [], [DNEG]), R(-320, 700, 320, 180)); // right edge 0, bottom edge 880
  assert.deepEqual(snap(R(1000, 500, 320, 180), [], [D1]), R(1000, 500, 320, 180)); // nothing near
});
test('snap never moves a rect off its display and ignores itself', () => {
  const r = R(10, 10, 320, 180);
  assert.deepEqual(snap(r, [r], [D1]), R(0, 0, 320, 180)); // equal rect in others is ignored, display edge wins
  assert.deepEqual(snap(R(100, 100, 320, 180), [R(100, 100, 320, 180)], [D1]), R(100, 100, 320, 180));
  assert.deepEqual(snap(R(5, 50, 100, 100), [R(-100, 0, 100, 100)], [D1]), R(0, 50, 100, 100)); // neighbour left of the display: 0 either way
  // a neighbour off the display must not pull the rect further over the edge: its left edge (1930) is 4 away, the display edge (1920) 6
  assert.deepEqual(snap(R(1826, 500, 100, 100), [R(1930, 0, 100, 100)], [D1]), R(1820, 500, 100, 100));
});
test('snap output is integer and bad input is returned unchanged', () => {
  const s = snap(R(7.4, 5.6, 320.2, 180.7), [], [D1]);
  assert.ok(finite(s));
  assert.deepEqual(s, R(0, 0, 320, 181)); // Math.round on every field
  const bad = R(NaN, 0, 10, 10);
  assert.deepEqual(snap(bad, [], [D1]), bad);
  const inf = R(0, 0, Infinity, 10);
  assert.deepEqual(snap(inf, [], [D1]), inf);
  const ok = R(5, 5, 100, 100);
  assert.deepEqual(snap(ok, [], []), ok); // no displays: nothing to snap or keep on
  assert.deepEqual(snap(ok, [R(NaN, 0, 1, 1)], [D1]), R(0, 0, 100, 100)); // a broken neighbour is ignored
  assert.deepEqual(snap(ok, [], [disp(9, R(0, 0, 0, 0))]), ok);
  assert.deepEqual(snap(ok, [], [D1], NaN), R(0, 0, 100, 100)); // bad threshold falls back to 12
  assert.deepEqual(snap(ok, [], [D1], -5), ok); // negative threshold snaps nothing
});
test('snap ties go to the smaller edge value whatever the order of others', () => {
  const a = R(100, 300, 20, 20), b = R(150, 600, 20, 20); // x edges 100, 120 and 150, 170
  const r = R(135, 700, 200, 30); // left 135 is 15 from 120 and 150; right 335 is far from everything
  const same = snap(r, [a, b], [D1], 20);
  assert.deepEqual(same, snap(r, [b, a], [D1], 20));
  assert.equal(same.x, 120); // the smallest tied edge value
});
test('snap does not mutate its input', () => {
  const r = R(7, 5, 320, 180), o = R(500, 100, 320, 180);
  snap(r, [o], [D1]);
  assert.deepEqual(r, R(7, 5, 320, 180));
  assert.deepEqual(o, R(500, 100, 320, 180));
});

// placeOnDisplay
test('placeOnDisplay moves a straddling rect fully onto the display under the pointer', () => {
  const want = R(1800, 300, 400, 225); // straddles D1 | D2
  assert.deepEqual(placeOnDisplay(want, { x: 1850, y: 400 }, [D1, D2]), R(1520, 300, 400, 225)); // pointer on D1: slides left
  assert.deepEqual(placeOnDisplay(want, { x: 2000, y: 400 }, [D1, D2]), R(1920, 300, 400, 225)); // pointer on D2 (scale 1.5): slides right
  assert.deepEqual(placeOnDisplay(R(1900, 1000, 400, 225), { x: 100, y: 100 }, [D1, D2]), R(1520, 855, 400, 225)); // both axes
  assert.deepEqual(placeOnDisplay(R(100, 100, 400, 225), { x: 100, y: 100 }, [D1, D2]), R(100, 100, 400, 225)); // already inside
  assert.deepEqual(placeOnDisplay(R(-2000, -300, 400, 225), { x: -100, y: 0 }, [D1, DNEG]), R(-1920, -200, 400, 225)); // negative space
});
test('placeOnDisplay refuses a rect larger than the target display', () => {
  assert.equal(placeOnDisplay(R(0, 0, 2000, 500), { x: 10, y: 10 }, [D1, D2]), null);
  assert.equal(placeOnDisplay(R(0, 0, 500, 1100), { x: 10, y: 10 }, [D1]), null);
  assert.deepEqual(placeOnDisplay(R(0, 0, 1920, 1080), { x: 10, y: 10 }, [D1]), R(0, 0, 1920, 1080)); // exactly as large fits
  assert.equal(placeOnDisplay(R(1900, 0, 100, 100), { x: 5000, y: 10 }, [D1]), null); // pointer on no display
  assert.equal(placeOnDisplay(R(1900, 0, 100, 100), { x: 1920, y: 10 }, [D1]), null); // right edge is exclusive
  assert.equal(placeOnDisplay(R(1900, 0, 100, 100), { x: NaN, y: 10 }, [D1]), null);
  assert.equal(placeOnDisplay(R(NaN, 0, 100, 100), { x: 10, y: 10 }, [D1]), null);
  assert.equal(placeOnDisplay(R(0, 0, 100, 100), { x: 10, y: 10 }, []), null);
  assert.equal(placeOnDisplay(R(0, 0, 100, 100), { x: 10, y: 10 }, [disp(9, R(0, 0, 0, 0))]), null);
});
test('placeOnDisplay output is integer', () => {
  const p = placeOnDisplay(R(1800.4, 300.6, 400.2, 225.3), { x: 1850, y: 400 }, [D1, D2]);
  assert.ok(p && finite(p) && inside(p, D1.bounds));
});

test('placeOnDisplay returns a rect already fully on some display unchanged, whatever the pointer', () => {
  const layout = [disp(1, R(0, 0, 1920, 1080)), disp(2, R(-1920, 0, 1920, 1080))];
  const want = R(404, 214, 1253, 850);
  assert.deepEqual(placeOnDisplay(want, { x: -1801, y: -367 }, layout), want); // pointer on no display
  assert.deepEqual(placeOnDisplay(want, { x: -100, y: 500 }, layout), want); // pointer on another display
  assert.deepEqual(placeOnDisplay(want, { x: NaN, y: 0 }, layout), want);
});

// fitToDisplays
test('fitToDisplays brings an off-display rect to the nearest display', () => {
  assert.deepEqual(fitToDisplays(R(-5000, 100, 320, 180), [D1, D2]), R(0, 100, 320, 180));
  assert.deepEqual(fitToDisplays(R(6000, 5000, 320, 180), [D1, D2]), R(4160, 1260, 320, 180)); // bottom-right of D2
  assert.deepEqual(fitToDisplays(R(2000, -50, 320, 180), [D1, D2]), R(2000, 0, 320, 180)); // straddling above D2
  assert.deepEqual(fitToDisplays(R(1900, 100, 320, 180), [D1, D2]), R(1920, 100, 320, 180)); // straddling: centre 2060 is on D2
  assert.deepEqual(fitToDisplays(R(-3000, 0, 320, 180), [D1, DNEG]), R(-1920, 0, 320, 180));
});
test('fitToDisplays shrinks a rect that is larger than the display, keeping aspect and sizeMin', () => {
  const small = disp(5, R(0, 0, 800, 450));
  assert.deepEqual(fitToDisplays(R(0, 0, 1600, 900), [small]), R(0, 0, 800, 450));
  const narrow = disp(6, R(0, 0, 400, 1000));
  const f = fitToDisplays(R(0, 0, 800, 450), [narrow]);
  assert.deepEqual(size(f), { width: 400, height: 225 });
  assert.ok(inside(f, narrow.bounds));
  const tiny = disp(7, R(0, 0, 100, 60)); // smaller than sizeMin: sizeMin wins, no NaN
  const t = fitToDisplays(R(50, 50, 400, 225), [tiny]);
  assert.deepEqual(size(t), { width: LIMITS.sizeMin.width, height: LIMITS.sizeMin.height });
  assert.ok(finite(t));
});
test('fitToDisplays fits any display that has room for sizeMin, giving up aspect when it must', () => {
  assert.deepEqual(fitToDisplays(R(0, 0, 960, 108), [disp(1, R(0, 0, 800, 600))]), R(0, 0, 800, 108));
  assert.deepEqual(fitToDisplays(R(0, 0, 192, 540), [disp(1, R(0, 0, 1280, 400))]), R(0, 0, 192, 400));
  assert.deepEqual(fitToDisplays(R(0, 0, 2000, 100), [disp(1, R(0, 0, 1920, 1080))]), R(0, 0, 1920, 108));
  assert.deepEqual(fitToDisplays(R(0, 0, 1200, 120), [disp(1, R(0, 0, 1024, 768))]), R(0, 0, 1024, 120));
  assert.deepEqual(fitToDisplays(R(700, 500, 960, 108), [disp(1, R(0, 0, 800, 600))]), R(0, 492, 800, 108)); // and slid inside
});
test('fitToDisplays result is fully inside a display whenever one is at least sizeMin', () => {
  const sizes = [0, 1, 100, 192, 193, 500, 960, 1500, 2500];
  const heights = [0, 1, 50, 108, 109, 400, 540, 1200, 2500];
  const dsp = [[192, 108], [200, 120], [800, 600], [1280, 400], [1024, 768], [1920, 1080], [4000, 3000]];
  const origins = [-5000, -300, 0, 77, 1900, 6000];
  let n = 0;
  for (const [dw, dh] of dsp) for (const w of sizes) for (const h of heights) for (const x of origins) for (const y of origins) {
    if (w < 1 || h < 1) continue;
    const d = disp(1, R(-100, 50, dw, dh));
    const out = fitToDisplays(R(x, y, w, h), [d]);
    assert.ok(finite(out) && inside(out, d.bounds), `${JSON.stringify(R(x, y, w, h))} on ${dw}x${dh} -> ${JSON.stringify(out)}`);
    assert.ok(out.width >= LIMITS.sizeMin.width && out.height >= LIMITS.sizeMin.height || w < LIMITS.sizeMin.width || h < LIMITS.sizeMin.height);
    n++;
  }
  assert.ok(n > 1000);
});
test('fitToDisplays leaves an on-display rect unchanged', () => {
  const r = R(100, 100, 320, 180);
  assert.deepEqual(fitToDisplays(r, [D1, D2]), r);
  assert.deepEqual(fitToDisplays(R(2000, 900, 400, 225), [D1, D2]), R(2000, 900, 400, 225));
  assert.deepEqual(fitToDisplays(R(-1000, 0, 320, 180), [D1, DNEG]), R(-1000, 0, 320, 180));
  assert.deepEqual(fitToDisplays(R(0, 0, 1920, 1080), [D1]), R(0, 0, 1920, 1080)); // exactly the display
});
test('fitToDisplays survives bad input', () => {
  const r = R(10, 10, 320, 180);
  assert.deepEqual(fitToDisplays(r, []), r);
  assert.deepEqual(fitToDisplays(r, [disp(9, R(0, 0, 0, 0))]), r);
  assert.deepEqual(fitToDisplays(r, [disp(9, R(0, 0, NaN, 10))]), r);
  const bad = R(NaN, 0, 1, 1);
  assert.deepEqual(fitToDisplays(bad, [D1]), bad);
  assert.deepEqual(fitToDisplays(R(0, 0, 0, 0), [D1]), R(0, 0, 0, 0));
  assert.ok(finite(fitToDisplays(R(-5000.5, 100.4, 320.6, 180.2), [D1, D2])));
});

// resizeBy
test('resizeBy keeps aspect and the 192x108..960x540 limits', () => {
  assert.deepEqual(resizeBy(R(100, 100, 320, 180), 1.5, 'tl'), R(100, 100, 480, 270));
  assert.deepEqual(resizeBy(R(100, 100, 320, 180), 10, 'tl'), R(100, 100, 960, 540));
  assert.deepEqual(resizeBy(R(100, 100, 320, 180), 0.01, 'tl'), R(100, 100, 192, 108));
  assert.deepEqual(resizeBy(R(100, 100, 960, 540), 2, 'br'), R(100, 100, 960, 540)); // at the limit, anchor br keeps the corner
  const s = resizeBy(R(0, 0, 333, 187), 1.37, 'c');
  assert.ok(Math.abs(s.width / s.height - 333 / 187) < 0.02);
  assert.ok(finite(s));
});
test('resizeBy keeps the anchor point fixed', () => {
  assert.deepEqual(resizeBy(R(100, 100, 320, 180), 2, 'br'), R(-220, -80, 640, 360));
  assert.deepEqual(resizeBy(R(100, 100, 320, 180), 2, 'c'), R(-60, 10, 640, 360));
  assert.deepEqual(resizeBy(R(100, 100, 320, 180), 2, 'tr'), R(-220, 100, 640, 360));
  assert.deepEqual(resizeBy(R(100, 100, 320, 180), 2, 't'), R(-60, 100, 640, 360));
  assert.deepEqual(resizeBy(R(100, 100, 320, 180), 2, 'l'), R(100, 10, 640, 360));
  assert.deepEqual(resizeBy(R(100, 100, 320, 180), 2, 'bl'), R(100, -80, 640, 360));
  for (const a of ANCHORS) assert.ok(finite(resizeBy(R(101, 99, 321, 181), 1.3, a)));
});
test('resizeBy survives bad input', () => {
  const r = R(100, 100, 320, 180);
  for (const f of [NaN, Infinity, 0, -2]) assert.deepEqual(resizeBy(r, f, 'c'), r);
  assert.deepEqual(resizeBy(R(0, 0, 0, 0), 2, 'c'), R(0, 0, 0, 0));
  const bad = R(NaN, 0, 10, 10);
  assert.deepEqual(resizeBy(bad, 2, 'c'), bad);
});

// resizeHandle
test('resizeHandle keeps aspect only with keepAspect', () => {
  const r = R(100, 100, 320, 180);
  assert.deepEqual(resizeHandle(r, 80, 0, true), R(100, 100, 400, 225));
  assert.deepEqual(resizeHandle(r, 0, 45, true), R(100, 100, 400, 225));
  assert.deepEqual(resizeHandle(r, 80, 10, true), R(100, 100, 400, 225)); // the larger relative change leads
  assert.deepEqual(resizeHandle(r, 80, 10, false), R(100, 100, 400, 190));
  assert.deepEqual(resizeHandle(r, -100, -50, false), R(100, 100, 220, 130));
});
test('resizeHandle clamps to the limits', () => {
  const r = R(100, 100, 320, 180);
  assert.deepEqual(resizeHandle(r, 5000, 5000, false), R(100, 100, 960, 540));
  assert.deepEqual(resizeHandle(r, 5000, 0, true), R(100, 100, 960, 540));
  assert.deepEqual(resizeHandle(r, -5000, -5000, false), R(100, 100, 192, 108));
  assert.deepEqual(resizeHandle(r, -5000, 0, true), R(100, 100, 192, 108));
  assert.deepEqual(resizeHandle(r, 0, 5000, false), R(100, 100, 320, 540));
});
test('resizeHandle survives bad input', () => {
  const r = R(100, 100, 320, 180);
  assert.deepEqual(resizeHandle(r, NaN, 5, true), r);
  assert.deepEqual(resizeHandle(r, 5, Infinity, false), r);
  assert.ok(finite(resizeHandle(r, 3.4, 1.6, true)));
  assert.deepEqual(resizeHandle(R(0, 0, 0, 0), 5, 5, true), R(0, 0, 0, 0));
});

// zoomRect
const win800 = { width: 800, height: 450 };
test('zoomRect never exceeds the window size', () => assert.deepEqual(size(zoomRect(r384, 4, 'c', { width: 800, height: 450 }, disp1)), { width: 800, height: 450 }));
test('zoomRect zooms by the factor when the window allows it', () => {
  const z = zoomRect(R(500, 400, 200, 112), 2, 'c', win800, disp1);
  assert.deepEqual(z, R(400, 344, 400, 224));
  assert.deepEqual(zoomRect(R(500, 400, 200, 112), 2, 'tl', win800, disp1), R(500, 400, 400, 224));
  assert.deepEqual(zoomRect(R(500, 400, 200, 112), 2, 'br', win800, disp1), R(300, 288, 400, 224));
});
test('zoomRect keeps aspect when the window caps one axis first', () => {
  const z = zoomRect(R(500, 400, 200, 100), 4, 'c', { width: 800, height: 300 }, disp1); // 2:1 rect, height caps at 3x
  assert.deepEqual(size(z), { width: 600, height: 300 });
  const tall = zoomRect(R(500, 400, 100, 200), 4, 'c', { width: 1000, height: 1000 }, disp1);
  assert.deepEqual(size(tall), { width: 400, height: 800 });
});
test('zoomRect stays on its display at a corner anchor', () => {
  for (const a of ANCHORS) for (const at of [R(0, 0, 384, 216), R(1536, 864, 384, 216), R(0, 864, 384, 216), R(1536, 0, 384, 216), R(900, 500, 384, 216)]) {
    const z = zoomRect(at, 2, a, { width: 1000, height: 600 }, disp1);
    assert.ok(inside(z, disp1), `${a} ${JSON.stringify(at)} -> ${JSON.stringify(z)}`);
    assert.ok(z.width <= 1000 && z.height <= 600);
    assert.deepEqual(size(z), { width: 768, height: 432 });
    assert.ok(finite(z));
  }
  assert.deepEqual(zoomRect(R(1536, 864, 384, 216), 2, 'tl', win800, disp1), R(1152, 648, 768, 432)); // slid back from the corner
  assert.deepEqual(zoomRect(R(0, 0, 384, 216), 2, 'br', win800, disp1), R(0, 0, 768, 432)); // br anchor would leave at -384
  // negative-coordinate display
  const z = zoomRect(R(-1900, -190, 384, 216), 2, 'c', win800, DNEG.bounds);
  assert.ok(inside(z, DNEG.bounds));
  assert.deepEqual(z, R(-1920, -200, 768, 432));
});
test('zoomRect is also limited by a display smaller than the window', () => {
  const small = R(0, 0, 500, 300);
  const z = zoomRect(R(10, 10, 384, 216), 4, 'c', { width: 1920, height: 1080 }, small);
  assert.ok(inside(z, small));
  assert.ok(Math.abs(z.width / z.height - 384 / 216) < 0.02);
  assert.deepEqual(size(z), { width: 500, height: 281 });
});
test('zoomRect never exceeds the window size for any input', () => {
  for (const f of [0.5, 1, 1.7, 2, 3.3, 10, 1e9]) for (const a of ANCHORS) {
    const z = zoomRect(R(1500.5, 900.5, 383.7, 215.9), f, a, { width: 801, height: 451 }, disp1);
    assert.ok(z.width <= 801 && z.height <= 451, `${f} ${a} ${JSON.stringify(z)}`);
    assert.ok(inside(z, disp1));
    assert.ok(finite(z));
  }
});
test('zoomRect survives bad input', () => {
  const r = R(10, 10, 384, 216);
  for (const f of [NaN, Infinity, 0, -1]) assert.deepEqual(zoomRect(r, f, 'c', win800, disp1), r);
  assert.deepEqual(zoomRect(r, 2, 'c', { width: 0, height: 450 }, disp1), r);
  assert.deepEqual(zoomRect(r, 2, 'c', { width: NaN, height: 450 }, disp1), r);
  assert.deepEqual(zoomRect(r, 2, 'c', win800, R(0, 0, 0, 0)), r);
  assert.deepEqual(zoomRect(r, 2, 'c', win800, R(0, 0, NaN, 1080)), r);
  assert.deepEqual(zoomRect(R(0, 0, 0, 0), 2, 'c', win800, disp1), R(0, 0, 0, 0));
});

// slotRect
test('slotRect is the overlay minus the bottom label strip', () => {
  assert.deepEqual(slotRect({ width: 320, height: 180 }, { label: 20 }), R(0, 0, 320, 160));
  assert.deepEqual(slotRect({ width: 320, height: 180 }, { label: 0 }), R(0, 0, 320, 180));
  assert.deepEqual(slotRect({ width: 10, height: 10 }, { label: 20 }), R(0, 0, 10, 0)); // never negative
  assert.deepEqual(slotRect({ width: 100, height: 10 }, { label: 20 }), R(0, 0, 100, 0)); // label strip taller than the overlay
  assert.deepEqual(slotRect({ width: NaN, height: 180 }, { label: 2 }), R(0, 0, 0, 0));
  assert.ok(finite(slotRect({ width: 320.5, height: 180.5 }, { label: 20.4 })));
});

test('slotRect with a top band moves the slot down by the band', () => {
  assert.deepEqual(slotRect({ width: 320, height: 180 }, { label: 23, at: 'top' }), R(0, 23, 320, 157));
  assert.deepEqual(slotRect({ width: 320, height: 180 }, { label: 23, at: 'bottom' }), slotRect({ width: 320, height: 180 }, { label: 23 }));
  assert.deepEqual(slotRect({ width: 320, height: 180 }, { label: 0, at: 'top' }), R(0, 0, 320, 180)); // no band: same as the bottom
  assert.deepEqual(slotRect({ width: 100, height: 10 }, { label: 20, at: 'top' }), R(0, 10, 100, 0)); // band taller than the overlay: never past the bottom edge
  assert.deepEqual(slotRect({ width: 320, height: 180 }, { label: NaN, at: 'top' }), R(0, 0, 320, 180));
  assert.ok(finite(slotRect({ width: 320.5, height: 180.5 }, { label: 20.4, at: 'top' })));
});
