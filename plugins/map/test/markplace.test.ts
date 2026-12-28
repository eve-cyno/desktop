import test from 'node:test';
import assert from 'node:assert/strict';
import { crosses, labelBox, LINK_GAP, LINK_LEN, linkDir, placeLinks } from '../src/logic/markplace.js';
import type { LinkIn, LinkOut, Room } from '../src/logic/markplace.js';
import type { Rect } from '../src/logic/thumbplace.js';
import { buildBorders } from '../src/logic/borders.js';
import { borderMarks } from '../src/logic/linkrows.js';
import type { BorderMark } from '../src/logic/linkrows.js';
import { fit, toScreen } from '../src/render/camera.js';
import type { Camera } from '../src/render/camera.js';
import { drawOverlay, drawStatic, linkRoom, nodeNameBoxes, dotRadiusNow, STUB_LEN, stubKey } from '../src/render/draw.js';
import type { Overlay } from '../src/render/draw.js';
import { LABEL_MIN_PX } from '../src/render/lod.js';
import { readStyle } from '../src/render/style.js';
import { regionScene } from '../src/render/views.js';
import type { Scene } from '../src/render/views.js';
import { bundled } from './bundled.js';
import { GLYPH_PX, recorder } from './recorder.js';

const W = 800, H = 600, w = 70, h = 30;
const NONE: Room = { boxes: [], lines: [] };
const hit = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const boxOf = (p: LinkOut, it: LinkIn): Rect => ({ x: p.x, y: p.y, w: it.w, h: it.h });
const one = (it: LinkIn, room: Room = NONE, width = W, height = H): LinkOut => placeLinks([it], room, width, height)[0];

test('LK-crosses: a segment through a box, beside it, ending short of it', () => {
  const r = { x: 10, y: 10, w: 10, h: 10 };
  assert.ok(crosses(0, 15, 30, 15, r)); assert.ok(crosses(15, 0, 15, 12, r)); assert.ok(crosses(0, 0, 30, 30, r));
  assert.ok(!crosses(0, 25, 30, 25, r)); assert.ok(!crosses(0, 15, 9, 15, r)); assert.ok(!crosses(0, 0, 30, 5, r));
});

test('LK-straight-on: the label stands just past the end dot on the line, its near side LINK_GAP from the dot', () => {
  const right = one({ at: [400, 300], toward: [700, 300], w, h });
  assert.equal(right.len, LINK_LEN); assert.ok(right.free);
  assert.ok(Math.abs(right.x - (400 + LINK_LEN + LINK_GAP)) < 1e-9 && Math.abs(right.y + h / 2 - 300) < 1e-9, JSON.stringify(right));
  const down = one({ at: [400, 300], toward: [400, 500], w, h });
  assert.ok(Math.abs(down.y - (300 + LINK_LEN + LINK_GAP)) < 1e-9 && Math.abs(down.x + w / 2 - 400) < 1e-9, JSON.stringify(down));
  const up = one({ at: [400, 300], toward: [400, 100], w, h });
  assert.ok(Math.abs(up.y + h - (300 - LINK_LEN - LINK_GAP)) < 1e-9, JSON.stringify(up));
  const left = one({ at: [400, 300], toward: [100, 300], w, h });
  assert.ok(Math.abs(left.x + w - (400 - LINK_LEN - LINK_GAP)) < 1e-9, JSON.stringify(left));
  // a diagonal: the near corner faces the dot, the whole label lies in the gate's quadrant
  const d = Math.SQRT1_2, diag = one({ at: [400, 300], toward: [500, 400], w, h });
  assert.ok(Math.abs(diag.x - (diag.ex + LINK_GAP * d)) < 1e-9 && Math.abs(diag.y - (diag.ey + LINK_GAP * d)) < 1e-9, JSON.stringify(diag));
});

test('LK-dot-free: whatever the turn, the label never covers its end dot nor its own line', () => {
  for (let deg = 0; deg < 360; deg += 7) {
    const a = deg * Math.PI / 180, vx = Math.cos(a), vy = Math.sin(a), b = labelBox(100, 100, vx, vy, w, h);
    assert.ok(!hit(b, { x: 98, y: 98, w: 4, h: 4 }), `${deg} deg covers the dot`);
    assert.ok(!crosses(100 - vx * 60, 100 - vy * 60, 100, 100, b), `${deg} deg covers the line`);
  }
});

test('LK-clear: a taken place moves the label (longer line, or round the dot), never onto what is taken', () => {
  const name = { x: 425, y: 290, w: 60, h: 14 };   // a neighbour's name right where the label would stand
  const p = one({ at: [400, 300], toward: [700, 300], w, h }, { boxes: [], names: [name], lines: [] });
  assert.ok(p.free && !hit({ x: p.x, y: p.y, w, h }, name), JSON.stringify(p));
  assert.ok(p.ex > 400, 'the line still leaves towards the neighbour');
  // a wall across the whole right side and the system's own dot: the label turns round the end (above or below the line), never back onto the system
  const wall = { x: 500, y: 0, w: 400, h: 600 }, dot = { x: 395, y: 295, w: 10, h: 10 };
  const q = one({ at: [400, 300], toward: [700, 300], w, h }, { boxes: [wall, dot], lines: [] });
  assert.ok(q.free, JSON.stringify(q));
  assert.ok(!hit({ x: q.x, y: q.y, w, h }, wall) && !hit({ x: q.x, y: q.y, w, h }, dot));
  assert.ok(!crosses(400, 300, q.ex, q.ey, { x: q.x, y: q.y, w, h }), 'not on its own line');
});

test('LK-longer-line: a line past LINK_LEN never runs through a dot, and through a name only when nothing else is free', () => {
  // dots on both sides of the end and a name beyond them: the line grows past the dots without touching them
  const dots = [{ x: 420, y: 250, w: 12, h: 12 }, { x: 420, y: 338, w: 12, h: 12 }, { x: 440, y: 285, w: 12, h: 12 }];
  const p = one({ at: [400, 300], toward: [400, 100], w, h }, { boxes: dots, lines: [] });
  assert.ok(p.free, JSON.stringify(p));
  for (const d of dots) assert.ok(!crosses(400, 300, p.ex, p.ey, d) && !hit({ x: p.x, y: p.y, w, h }, d), JSON.stringify([p, d]));
  const name = { x: 380, y: 240, w: 60, h: 14 };   // straight up, 46 to 60 px from the system
  const q = one({ at: [400, 300], toward: [400, 100], w, h }, { boxes: [], names: [name], lines: [] });
  assert.ok(q.free && !hit({ x: q.x, y: q.y, w, h }, name), JSON.stringify(q));
  if (q.len > LINK_LEN) assert.ok(!crosses(400, 300 - LINK_LEN, q.ex, q.ey, name), 'a free turn is cheaper than running the line through the name');
});

test('LK-two: two links from neighbouring systems towards the same side do not overlap, nor cover the other line', () => {
  const its: LinkIn[] = [{ at: [400, 300], toward: [400, 500], w, h }, { at: [420, 300], toward: [420, 500], w, h }];
  const [a, b] = placeLinks(its, NONE, W, H);
  assert.ok(a.free && b.free, JSON.stringify([a, b]));
  assert.ok(!hit(boxOf(a, its[0]), boxOf(b, its[1])));
  assert.ok(!crosses(400, 300, a.ex, a.ey, boxOf(b, its[1])) && !crosses(420, 300, b.ex, b.ey, boxOf(a, its[0])));
});

test('LK-edge: a system near the stage edge whose gate leaves through it keeps its label and its end dot on the stage, free of its own line', () => {
  // at the fit padding (24 px) and a little further in: the label turns round the end dot to stay on the stage
  const cases: [[number, number], [number, number]][] = [[[48, 48], [-100, -60]], [[752, 48], [900, -60]], [[48, 552], [-60, 700]], [[752, 552], [900, 700]], [[400, 24], [400, -100]], [[24, 300], [-100, 300]], [[776, 300], [900, 300]], [[400, 576], [400, 700]]];
  for (const [at, toward] of cases) {
    const p = one({ at, toward, w, h }), b = { x: p.x, y: p.y, w, h };
    assert.ok(p.free, JSON.stringify([at, p]));
    assert.ok(p.x >= 2 && p.y >= 2 && p.x + w <= W - 2 && p.y + h <= H - 2, JSON.stringify(p));
    assert.ok(p.ex >= 0 && p.ey >= 0 && p.ex <= W && p.ey <= H, 'the end dot is on the stage');
    assert.ok(!crosses(at[0], at[1], p.ex, p.ey, b), 'off its own line');
  }
  // in the very corner, with the gate leaving into it, there is no free place: at least half of the label stays on the stage
  const c = one({ at: [20, 20], toward: [-100, -60], w, h });
  assert.ok(!c.free && onStage({ x: c.x, y: c.y, w, h }) >= 0.5, JSON.stringify(c));
});

const onStage = (b: Rect, width = W, height = H): number => Math.max(0, Math.min(b.x + b.w, width) - Math.max(b.x, 0)) * Math.max(0, Math.min(b.y + b.h, height) - Math.max(b.y, 0)) / (b.w * b.h);

test('LK-crowded: with no free place the label stands where it covers least, at least half of it on the stage', () => {
  const p = one({ at: [400, 300], toward: [700, 300], w, h }, { boxes: [{ x: 0, y: 0, w: W, h: H }], lines: [] });
  assert.ok(!p.free && onStage({ x: p.x, y: p.y, w, h }) >= 0.5, JSON.stringify(p));
});

test('LK-edge-name: a system at the stage edge with no free place reaches past the edge rather than covering its own name', () => {
  // J5A-IX in the reported view: 20 px below the stage's top, the gate leaves up and to the right, its name right of it
  const name = { x: 77, y: 20.4, w: 40, h: 13.2 }, dot = { x: 64, y: 14, w: 12, h: 12 };
  const p = one({ at: [70, 20], toward: [111, -71], w, h }, { boxes: [dot], names: [name], lines: [] });
  const b = { x: p.x, y: p.y, w, h };
  assert.ok(!hit(b, name) && !hit(b, dot), JSON.stringify(p));
  assert.ok(onStage(b) >= 0.5, JSON.stringify(p));
});

test('LK-no-neighbour: without a direction the line goes up', () => {
  assert.deepEqual(linkDir({ at: [1, 1], toward: null }), [0, -1]);
  const p = one({ at: [400, 300], toward: [400, 300], w, h });
  assert.ok(p.ey < 300 && p.y + h <= p.ey, JSON.stringify(p));
});

// ---- the reported cases on the real pack (2026-11-02): Fountain, D4KU-5 -> Hophib (Aridia) and XF-TQL -> 7-692B (Outer Ring) next to YZS5-4 -------------------------------
const u = bundled(), borders = buildBorders(u);
const style = readStyle(n => (n.startsWith('--map-font') ? 'sans' : `tok(${n})`));
const regionOf = (name: string): Scene => regionScene(u, [...u.regions.values()].find(r => r.name === name)!.id);
const idx = (name: string): number => { const i = u.names.indexOf(name); assert.ok(i >= 0, name); return i; };
/** The label as links-view builds it (static/main.css .map-lk): the neighbour (11 px on a 12 px line) over the region (10 px on 11 px, and the count), 1 px by 4 px
 *  padding and a 1 px border; while the map draws no names, the region alone on one line. */
const LABEL_H = 27, COMPACT_H = 15;
const regionW = (m: BorderMark): number => (m.name.length + (m.count > 1 ? 3 : 0)) * GLYPH_PX * 10 / 11;
const labelW = (m: BorderMark, two: boolean): number => (two ? Math.max(u.names[m.there].length * GLYPH_PX, regionW(m)) : regionW(m)) + 10;
/** The camera of the reported view: past label-min (k times its scale), centred on system `i`. */
function camOn(s: Scene, i: number, k: number, width = 900, height = 650): Camera {
  const c = fit(s.bounds, width, height, 1), scale = k * LABEL_MIN_PX / s.medianNN;
  return { ...c, scale, tx: width / 2 - u.x2[i] * scale, ty: height / 2 + u.y2[i] * scale };
}
/** Places the labels of a region as pages/links-view.ts does (marks of systems on the stage, the room from the canvas) and returns them with the room. */
function layout(regionName: string, cam: Camera, ov: Overlay | null = null) {
  const s = regionOf(regionName), { marks } = borderMarks(u, borders, s.regionId!, 6);
  const linked = new Set(marks.map(m => stubKey(m.here, m.there)));
  const { ctx } = recorder();
  const room = linkRoom(ctx, u, s, cam, style, ov, linked);
  const shown = marks.filter(m => { const [x, y] = toScreen(cam, u.x2[m.here], u.y2[m.here]); return x >= 0 && y >= 0 && x <= cam.width && y <= cam.height; });
  const two = room.labels;
  const items: LinkIn[] = shown.map(m => ({ at: toScreen(cam, u.x2[m.here], u.y2[m.here]), toward: toScreen(cam, u.x2[m.there], u.y2[m.there]), w: labelW(m, two), h: two ? LABEL_H : COMPACT_H }));
  const R = (bs: [number, number, number, number][]): Rect[] => bs.map(([x, y, bw, bh]) => ({ x, y, w: bw, h: bh }));
  const placed = placeLinks(items, { boxes: R(room.boxes), names: R(room.names), lines: room.lines }, cam.width, cam.height);
  // the names drawn on the canvas: none while labels are off
  const names = two ? R(nodeNameBoxes(ctx, u, s, cam, style, dotRadiusNow(s, cam, style))) : [];
  return { s, marks: shown, items, placed, room, names, linked, two };
}
/** Everything a placed label must hold to: free, on the stage, on the gate's side of its system, clear of names, dots and the other labels, off its own line. */
function assertGood(L: ReturnType<typeof layout>, cam: Camera, what: string): void {
  L.placed.forEach((p, k) => {
    const it = L.items[k], b = boxOf(p, it), m = L.marks[k], tag = `${what}: ${u.names[m.here]} -> ${u.names[m.there]} (${m.name}) ${JSON.stringify(p)}`;
    assert.ok(p.free, `${tag} found no free place`);
    assert.ok(b.x >= 2 && b.y >= 2 && b.x + b.w <= cam.width - 2 && b.y + b.h <= cam.height - 2, `${tag} leaves the stage`);
    const [dx, dy] = linkDir(it);
    assert.ok((p.ex - it.at[0]) * dx + (p.ey - it.at[1]) * dy > 0, `${tag}: the line leaves towards the neighbour`);
    assert.ok(!crosses(it.at[0], it.at[1], p.ex, p.ey, b), `${tag} covers its own line`);
    for (const n of L.names) assert.ok(!hit(b, n), `${tag} covers a system name`);
    for (const [x, y, bw, bh] of [...L.room.boxes, ...L.room.names]) assert.ok(!hit(b, { x, y, w: bw, h: bh }), `${tag} covers a dot, a ring, a badge or a stub name`);
    L.placed.forEach((q, j) => { if (j !== k) assert.ok(!hit(b, boxOf(q, L.items[j])), `${tag} covers another label`); });
  });
}

test('LK-hophib: D4KU-5 in Fountain names Hophib in Aridia on one label past the end of its line, clear of the D4KU-5 name, at fit and zoomed in', () => {
  const d4 = idx('D4KU-5'), hophib = idx('Hophib');
  const s = regionOf('Fountain');
  const mark = borderMarks(u, borders, s.regionId!, 6).marks.find(m => m.here === d4)!;
  assert.ok(mark && mark.there === hophib && mark.name === 'Aridia', 'the D4KU-5 mark leads to Hophib in Aridia');
  for (const [cam, what] of [[fit(s.bounds, 900, 650, 1), 'fit 900x650'], [camOn(s, d4, 1.15), 'label-min x1.15'], [camOn(s, d4, 2), 'label-min x2'], [camOn(s, d4, 1.15, 420, 360), 'narrow, label-min x1.15']] as [Camera, string][]) {
    const L = layout('Fountain', cam), k = L.marks.findIndex(m => m.here === d4);
    assert.ok(k >= 0, `${what}: the D4KU-5 label is shown`);
    assertGood(L, cam, what);
    // the gate leaves down and to the right: the label is below-right of D4KU-5, past the end dot
    const p = L.placed[k], it = L.items[k];
    assert.ok(p.y + it.h / 2 > it.at[1] && p.x + it.w / 2 > it.at[0], `${what}: the label stands on the gate's side ${JSON.stringify(p)}`);
    if (what !== 'fit 900x650') assert.ok(L.two, `${what}: names are on, so the label shows Hophib over Aridia`);
  }
  // The canvas no longer writes Hophib nor draws that stub (the label names it, the overlay draws the line); without the label it does.
  const cam = camOn(s, d4, 1.15), linked = layout('Fountain', cam).linked;
  const texts = (set?: ReadonlySet<number>) => { const r = recorder(); drawStatic(r.ctx, u, s, cam, style, set); return r.calls.filter(c => c.op === 'fillText').map(c => String(c.args[0])); };
  assert.ok(texts().includes('Hophib'), 'a positive control: the canvas names an unlabelled stub');
  assert.ok(!texts(linked).includes('Hophib'), 'with the label, Hophib is written once, on the label');
  const ov = recorder(), [ax, ay] = toScreen(cam, u.x2[d4], u.y2[d4]);
  drawOverlay(ov.ctx, u, s, cam, style, { badges: new Map(), routes: [], userRoute: null, hover: -1 }, [{ here: d4, there: hophib, len: 34 }]);
  const lines = ov.calls.filter(c => c.op === 'lineTo').map(c => c.args as number[]);
  assert.ok(lines.some(([x, y]) => Math.abs(Math.hypot(x - ax, y - ay) - 34) < 1e-6), 'the overlay draws the D4KU-5 line 34 px long');
  assert.ok(ov.calls.some(c => c.op === 'setLineDash' && (c.args[0] as number[]).length === 2), 'dashed');
});

test('LK-7-692B: the XF-TQL label (7-692B in Outer Ring) keeps clear of YZS5-4, its count badge and the XF-TQL name', () => {
  const xf = idx('XF-TQL'), yz = idx('YZS5-4'), s = regionOf('Fountain');
  const mark = borderMarks(u, borders, s.regionId!, 6).marks.find(m => m.here === xf)!;
  assert.ok(mark && u.names[mark.there] === '7-692B' && mark.name === 'Outer Ring', 'the XF-TQL mark leads to 7-692B in Outer Ring');
  const ov: Overlay = { badges: new Map([[yz, 1]]), routes: [], userRoute: null, hover: -1 };   // the reported screenshot: one report in YZS5-4
  for (const [cam, what] of [[fit(s.bounds, 900, 650, 1), 'fit 900x650'], [camOn(s, xf, 1.15), 'label-min x1.15'], [camOn(s, xf, 2), 'label-min x2'], [camOn(s, xf, 1.15, 420, 360), 'narrow, label-min x1.15']] as [Camera, string][]) {
    const L = layout('Fountain', cam, ov), k = L.marks.findIndex(m => m.here === xf);
    assert.ok(k >= 0, `${what}: the XF-TQL label is shown`);
    assertGood(L, cam, what);
    const b = boxOf(L.placed[k], L.items[k]), [yx, yy] = toScreen(cam, u.x2[yz], u.y2[yz]);
    assert.ok(!hit(b, { x: yx - 12, y: yy - 12, w: 24, h: 24 }), `${what}: the label is off YZS5-4 and its ring`);
    assert.ok(!hit(b, { x: yx + 7, y: yy - 17, w: 14, h: 13 }), `${what}: the label is off the YZS5-4 badge`);
    assert.ok(L.placed[k].ey < L.items[k].at[1], `${what}: the gate leaves upwards and so does the line`);
  }
});

// Measured 2026-11-02: 23 of 482 labels away from the edge (4.8 %) find no free place, in the densest regions at fit (no gap between the dots is as tall as a label).
test('LK-all-regions: every label of every region keeps at least half on the stage and off its own line; away from the stage edge 94 % find a free place (fit and past label-min, 900 x 650)', () => {
  let n = 0, inner = 0, crowded = 0;
  for (const r of u.regions.values()) {
    if (!r.drawn) continue;
    const s = regionScene(u, r.id);
    if (!(s.medianNN > 0)) continue;   // Yasna Zakh: every system on one point
    for (const cam of [fit(s.bounds, 900, 650, 1), camOn(s, s.nodes[0], 1.15), camOn(s, s.nodes[s.nodes.length >> 1], 1.6)]) {
      const L = layout(r.name, cam);
      L.placed.forEach((p, k) => {
        const it = L.items[k], b = boxOf(p, it);
        n++;
        assert.ok(onStage(b, cam.width, cam.height) >= 0.5, `${r.name}: a label is more than half off the stage`);
        if (p.free) assert.ok(b.x >= 2 && b.y >= 2 && b.x + it.w <= cam.width - 2 && b.y + it.h <= cam.height - 2, `${r.name}: a free label leaves the stage`);
        if (p.free) assert.ok(!crosses(it.at[0], it.at[1], p.ex, p.ey, b), `${r.name}: a label covers its own line`);
        // a system at the very edge whose gate leaves through it has no free place by construction; it is counted apart
        if (Math.min(it.at[0], it.at[1], cam.width - it.at[0], cam.height - it.at[1]) >= 48) { inner++; if (!p.free) crowded++; }
      });
    }
  }
  assert.ok(n > 500 && inner > 400, `${n} labels placed, ${inner} away from the edge`);
  assert.ok(crowded / inner <= 0.06, `${crowded} of ${inner} labels away from the edge found no free place`);
});

test('LK-stub-len: the canvas stub ends where the shortest link line ends', () => assert.equal(STUB_LEN, LINK_LEN));
