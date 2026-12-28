import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeOverlay, pickDisplay, toPlace, HOST_SIZE, type DisplayRef, type Place, type Rect } from '../src/logic/geometry.js';

const WA = { x: 0, y: 0, width: 1920, height: 1040 };
const P = (o: Partial<Place> = {}): Place => ({ anchor: 'tl', offsetX: 24, offsetY: 96, widthPx: 440, ...o });

test('four corners: the offset is measured from the chosen corner', () => {
  assert.deepEqual(placeOverlay(P({ anchor: 'tl' }), 200, WA), { x: 24, y: 96, width: 440, height: 200 });
  assert.deepEqual(placeOverlay(P({ anchor: 'tr' }), 200, WA), { x: 1920 - 24 - 440, y: 96, width: 440, height: 200 });
  assert.deepEqual(placeOverlay(P({ anchor: 'bl' }), 200, WA), { x: 24, y: 1040 - 96 - 200, width: 440, height: 200 });
  assert.deepEqual(placeOverlay(P({ anchor: 'br' }), 200, WA), { x: 1920 - 24 - 440, y: 1040 - 96 - 200, width: 440, height: 200 });
});

test('a work area that does not start at the origin shifts the result', () => {
  const wa = { x: -1920, y: 30, width: 1920, height: 1000 };
  assert.deepEqual(placeOverlay(P({ anchor: 'tl' }), 100, wa), { x: -1920 + 24, y: 30 + 96, width: 440, height: 100 });
  assert.deepEqual(placeOverlay(P({ anchor: 'br' }), 100, wa), { x: -24 - 440, y: 30 + 1000 - 96 - 100, width: 440, height: 100 });
});

test('bottom anchors grow upwards: more content moves the top edge up and keeps the bottom edge', () => {
  const a = placeOverlay(P({ anchor: 'bl' }), 100, WA), b = placeOverlay(P({ anchor: 'bl' }), 300, WA);
  assert.equal(a.y + a.height, b.y + b.height);
  assert.equal(b.y, a.y - 200);
  const t1 = placeOverlay(P({ anchor: 'tr' }), 100, WA), t2 = placeOverlay(P({ anchor: 'tr' }), 300, WA);
  assert.equal(t1.y, t2.y);
});

test('the width is clamped to the board range 340-560 and to the work area; the height to the work area', () => {
  assert.equal(placeOverlay(P({ widthPx: 100 }), 200, WA).width, 340);
  assert.equal(placeOverlay(P({ widthPx: 9000 }), 200, WA).width, 560);
  assert.equal(placeOverlay(P(), 200, { x: 0, y: 0, width: 300, height: 1040 }).width, 300);
  assert.equal(placeOverlay(P(), 5000, WA).height, 1040);
});

test('the result stays inside the work area, whatever the offset', () => {
  for (const anchor of ['tl', 'tr', 'bl', 'br'] as const) {
    const r = placeOverlay(P({ anchor, offsetX: 8192, offsetY: 8192 }), 400, WA);
    assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= 1920 && r.y + r.height <= 1040, `${anchor} ${JSON.stringify(r)}`);
  }
  assert.deepEqual(placeOverlay(P({ anchor: 'tl', offsetX: 8192, offsetY: 8192 }), 400, WA), { x: 1920 - 440, y: 1040 - 400, width: 440, height: 400 });
});

test('host size bounds: 32x18 to 4096x4096', () => {
  assert.deepEqual(HOST_SIZE, { minW: 32, minH: 18, maxW: 4096, maxH: 4096 });
  const r = placeOverlay(P(), 3, WA);
  assert.equal(r.height, 18);
  const big = placeOverlay(P({ widthPx: 560 }), 9999, { x: 0, y: 0, width: 8000, height: 9000 });
  assert.equal(big.height, 4096);
  const tiny = placeOverlay(P(), 200, { x: 0, y: 0, width: 10, height: 10 });
  assert.ok(tiny.width >= 32 && tiny.height >= 18);
});

test('a bad content height reads as the minimum; every number is a whole number', () => {
  for (const h of [Number.NaN, Number.POSITIVE_INFINITY, -4, 0]) assert.equal(placeOverlay(P(), h, WA).height, 18, String(h));
  const r = placeOverlay(P(), 123.4, { x: 0.5, y: 0.5, width: 1919.5, height: 1040.5 });
  for (const n of [r.x, r.y, r.width, r.height]) assert.ok(Number.isInteger(n), String(n));
});

// ---- overlay controls: the corner and offsets of a dragged rect, and the display a saved spot belongs to -------

const ANCHORS = ['tl', 'tr', 'bl', 'br'] as const;

test('toPlace is the inverse of placeOverlay for every rect inside the work area with a width of 340-560', () => {
  let n = 0;
  for (const wa of [WA, { x: -1920, y: 30, width: 1920, height: 1000 }, { x: 2560, y: -200, width: 1280, height: 984 }]) {
    for (const width of [340, 341, 440, 559, 560]) {
      for (const height of [18, 77, 400, wa.height]) {
        for (let fx = 0; fx <= 1; fx += 0.125) {
          for (let fy = 0; fy <= 1; fy += 0.125) {
            const r = { x: wa.x + Math.round((wa.width - width) * fx), y: wa.y + Math.round((wa.height - height) * fy), width, height };
            const p = toPlace(r, wa);
            assert.deepEqual(placeOverlay(p, r.height, wa), r, `${JSON.stringify(r)} in ${JSON.stringify(wa)} as ${JSON.stringify(p)}`);
            n++;
          }
        }
      }
    }
  }
  assert.ok(n > 1000, String(n));
});

test('toPlace: the anchor is the quadrant of the rect centre, the offsets are measured from that corner', () => {
  assert.deepEqual(toPlace({ x: 24, y: 96, width: 440, height: 200 }, WA), { anchor: 'tl', offsetX: 24, offsetY: 96, widthPx: 440 });
  assert.deepEqual(toPlace({ x: 1920 - 24 - 440, y: 96, width: 440, height: 200 }, WA), { anchor: 'tr', offsetX: 24, offsetY: 96, widthPx: 440 });
  assert.deepEqual(toPlace({ x: 24, y: 1040 - 96 - 200, width: 440, height: 200 }, WA), { anchor: 'bl', offsetX: 24, offsetY: 96, widthPx: 440 });
  assert.deepEqual(toPlace({ x: 1920 - 24 - 440, y: 1040 - 96 - 200, width: 440, height: 200 }, WA), { anchor: 'br', offsetX: 24, offsetY: 96, widthPx: 440 });
  const wa = { x: -1920, y: 30, width: 1920, height: 1000 };
  assert.deepEqual(toPlace({ x: -1920 + 10, y: 30 + 5, width: 400, height: 100 }, wa), { anchor: 'tl', offsetX: 10, offsetY: 5, widthPx: 400 });
  for (const a of ANCHORS) assert.equal(toPlace(placeOverlay({ anchor: a, offsetX: 0, offsetY: 0, widthPx: 440 }, 100, WA), WA).anchor, a, a);
});

test('toPlace: offsets are whole numbers clamped to 0-8192, outside the work area too', () => {
  const big = { x: 0, y: 0, width: 20_000, height: 20_000 };
  const p = toPlace({ x: 19_000, y: 19_000, width: 440, height: 200 }, big);
  assert.deepEqual(p, { anchor: 'br', offsetX: 20_000 - 19_000 - 440, offsetY: 20_000 - 19_000 - 200, widthPx: 440 });
  const far = toPlace({ x: 10_000, y: 10_000, width: 440, height: 200 }, big);
  assert.equal(far.offsetX, 8192);
  assert.equal(far.offsetY, 8192);
  const off = toPlace({ x: -50, y: -60, width: 440, height: 200 }, WA);
  assert.deepEqual(off, { anchor: 'tl', offsetX: 0, offsetY: 0, widthPx: 440 });
  const frac = toPlace({ x: 24.4, y: 95.6, width: 440.2, height: 200 }, WA);
  for (const n of [frac.offsetX, frac.offsetY, frac.widthPx]) assert.ok(Number.isInteger(n), String(n));
});

const D = (id: number, x: number, y: number, width: number, height: number, primary = false): { id: number; bounds: Rect; workArea: Rect; primary: boolean } =>
  ({ id, bounds: { x, y, width, height }, workArea: { x, y, width, height: height - 40 }, primary });

test('pickDisplay: same id and bounds, then same id, then same bounds, then the primary, then the first display', () => {
  const a = D(1, 0, 0, 1920, 1080, true), b = D(2, 1920, 0, 2560, 1440), c = D(3, -1280, 0, 1280, 1024), b2 = D(2, 1920, 0, 2560, 1440);
  const ref = (d: { id: number; bounds: Rect }): DisplayRef => ({ id: d.id, ...d.bounds });
  // 1. id and bounds: the exact match wins over an earlier entry with the same id only.
  const moved = D(2, 0, 2000, 1024, 768);
  assert.equal(pickDisplay(ref(b), [a, moved, b]), b);
  // 2. the same id with other bounds (a resolution change).
  assert.equal(pickDisplay({ ...ref(b), width: 3840, height: 2160 }, [a, b, c]), b);
  // 3. the same bounds under a new id (a reboot renumbered the displays).
  assert.equal(pickDisplay({ ...ref(b2), id: 99 }, [a, c, b2]), b2);
  // 1 beats 3: id and bounds over bounds only.
  const sameBounds = D(7, 1920, 0, 2560, 1440);
  assert.equal(pickDisplay(ref(b), [sameBounds, b]), b);
  // 2 beats 3: id over bounds.
  assert.equal(pickDisplay({ ...ref(b), x: -1280, width: 1280, height: 1024 }, [c, b]), b);
  // 4. a monitor that is no longer there: the primary, else the first.
  assert.equal(pickDisplay({ id: 42, x: 9000, y: 0, width: 800, height: 600 }, [c, a, b]), a);
  assert.equal(pickDisplay({ id: 42, x: 9000, y: 0, width: 800, height: 600 }, [c, b]), c);
  // null is the primary display (a v1 setting); an empty list is no display.
  assert.equal(pickDisplay(null, [c, a, b]), a);
  assert.equal(pickDisplay(null, [c, b]), c);
  assert.equal(pickDisplay(null, []), undefined);
  assert.equal(pickDisplay(ref(a), []), undefined);
});

test('a missing monitor puts the overlay on the primary display, in the same corner with the same offsets', () => {
  const primary = D(1, 0, 0, 1920, 1080, true), gone: DisplayRef = { id: 2, x: 1920, y: 0, width: 2560, height: 1440 };
  const d = pickDisplay(gone, [primary])!;
  const p = { anchor: 'br', offsetX: 24, offsetY: 96, widthPx: 440 } as const;
  assert.deepEqual(placeOverlay(p, 200, d.workArea), placeOverlay(p, 200, primary.workArea));
  assert.deepEqual(placeOverlay(p, 200, d.workArea), { x: 1920 - 24 - 440, y: 1040 - 96 - 200, width: 440, height: 200 });
});
