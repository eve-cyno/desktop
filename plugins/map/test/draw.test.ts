// drawStatic against a recording context: what the cached layer draws, with which colour, where. The pixel side of the same promises is MPL-region-look and
// MPL-distance-jumps in host/src/testmode-mapplugin.ts; here the calls are checked, so a wrong colour, a dropped stub or a label drawn below label-min fails in `node --test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexOf } from '../src/data/universe.js';
import { fit, toScreen } from '../src/render/camera.js';
import type { Camera } from '../src/render/camera.js';
import { drawStatic, DISC_R, STUB_DASH, STUB_DOT_R, STUB_LEN, nameDy, stubKey } from '../src/render/draw.js';
import { LABEL_MIN_PX } from '../src/render/lod.js';
import { LABEL_SIZE, readStyle } from '../src/render/style.js';
import { distanceScene, regionScene, sceneHas, universeScene } from '../src/render/views.js';
import type { Scene } from '../src/render/views.js';
import { bundled } from './bundled.js';
import { GLYPH_PX, recorder, type Call } from './recorder.js';

const u = bundled();
const JITA = 30000142;
// Distinct colours per token, so a call can be traced to the token it used.
const style = readStyle(n => (n.startsWith('--map-font') ? 'sans' : `tok(${n})`));
/** The camera at which the scene's labels are just past label-min (`k` times the threshold scale), centred on the scene. */
function camAt(s: Scene, k: number, w = 800, h = 600): Camera {
  const c = fit(s.bounds, w, h, 1), scale = k * LABEL_MIN_PX / s.medianNN;
  return { ...c, scale, tx: w / 2 - (s.bounds.minX + s.bounds.maxX) / 2 * scale, ty: h / 2 + (s.bounds.minY + s.bounds.maxY) / 2 * scale };
}
const region = (name: string): Scene => regionScene(u, [...u.regions.values()].find(r => r.name === name)!.id);
const nameSet = new Set(u.names);
/** The fillText calls that draw a system name (not a jump count). */
const nameTexts = (calls: Call[]): Call[] => calls.filter(c => c.op === 'fillText' && nameSet.has(String(c.args[0])));
const IN_VIEW = 24;   // CULL in draw.ts

test('labels are drawn from LABEL_MIN_PX on and not below it', () => {
  const s = region('The Forge');
  const below = recorder(), at = recorder();
  drawStatic(below.ctx, u, s, camAt(s, 0.99), style);
  assert.equal(nameTexts(below.calls).length, 0, 'no name below label-min');
  const cam = camAt(s, 1.01);
  drawStatic(at.ctx, u, s, cam, style);
  const texts = nameTexts(at.calls);
  const want = [...s.nodes].filter(i => { const [x, y] = toScreen(cam, u.x2[i], u.y2[i]); return x >= -IN_VIEW && y >= -IN_VIEW && x <= cam.width + IN_VIEW && y <= cam.height + IN_VIEW; });
  assert.ok(want.length > 20, 'a positive control: the view holds nodes');
  const drawn = texts.filter(c => c.fill === 'tok(--map-label)');   // the node names (a stub's name is the stub colour)
  assert.deepEqual(drawn.map(c => String(c.args[0])).sort(), want.map(i => u.names[i]).sort(), 'every node in view is named, none other');
  assert.ok(drawn.every(c => c.font === `${LABEL_SIZE}px sans`), 'the label font');
  // The name sits right of its node and below its centre line: x = node x + radius + 4, y = node y + nameDy (seen 2026-11-01: a gate leaving east must not cross it).
  const jita = drawn.find(c => c.args[0] === 'Jita')!, [jx, jy] = toScreen(cam, u.x2[indexOf(u, JITA)], u.y2[indexOf(u, JITA)]);
  assert.ok(Math.abs(Number(jita.args[1]) - (jx + style.nodeR + 4)) < 1e-6 && Math.abs(Number(jita.args[2]) - (jy + nameDy(LABEL_SIZE))) < 1e-6);
});

test('label boxes overlap in at most 1 % of the labels at label-min (all regions)', () => {
  let labels = 0, hit = 0;
  for (const r of u.regions.values()) {
    if (!r.drawn) continue;
    const s = regionScene(u, r.id), cam = camAt(s, 1.0);
    const { ctx, calls } = recorder();
    drawStatic(ctx, u, s, cam, style);
    const boxes = nameTexts(calls).filter(c => c.fill === 'tok(--map-label)').map(c => ({ x: Number(c.args[1]), y: Number(c.args[2]) - nameDy(LABEL_SIZE) - LABEL_SIZE * 0.6, w: String(c.args[0]).length * GLYPH_PX, h: LABEL_SIZE * 1.2 }));
    labels += boxes.length;
    for (let a = 0; a < boxes.length; a++) {
      const A = boxes[a];
      if (boxes.some((B, b) => b !== a && A.x < B.x + B.w && B.x < A.x + A.w && A.y < B.y + B.h && B.y < A.y + A.h)) hit++;
    }
  }
  assert.ok(labels > 3000, `${labels} labels measured`);   // a positive control: the loop did draw labels
  assert.ok(hit / labels <= 0.01, `${hit} of ${labels} labels overlap another (${(100 * hit / labels).toFixed(2)} %)`);
});

/** The segments ([x1, y1, x2, y2]) of the stroke in the stub colour and the arcs ([x, y, r]) of the fill in the stub colour, with the dash the stroke saw. */
function stubParts(calls: Call[]): { segs: number[][]; dots: number[][]; dash: unknown } {
  const at = calls.map((c, k) => ({ c, k }));
  const stroke = at.find(x => x.c.op === 'stroke' && x.c.stroke === 'tok(--map-stub)'), fill = at.find(x => x.c.op === 'fill' && x.c.fill === 'tok(--map-stub)');
  const since = (k: number): number => at.filter(x => x.c.op === 'beginPath' && x.k < k).pop()!.k;
  const segs: number[][] = [], dots: number[][] = [];
  if (stroke) for (let k = since(stroke.k); k < stroke.k; k++) if (calls[k].op === 'moveTo') segs.push([...calls[k].args as number[], ...calls[k + 1].args as number[]]);
  if (fill) for (let k = since(fill.k); k < fill.k; k++) if (calls[k].op === 'arc') dots.push((calls[k].args as number[]).slice(0, 3));
  const dash = stroke ? at.filter(x => x.c.op === 'setLineDash' && x.k < stroke.k).pop()?.c.args[0] : undefined;
  return { segs, dots, dash };
}

test('a region view draws each stub as a dashed line of STUB_LEN towards its outside neighbour, ending in a dot, in the stub colour', () => {
  const s = region('Fountain'), cam = fit(s.bounds, 800, 600, 1);
  assert.ok(s.stubs.length >= 8, 'Fountain has gates that leave it');
  const { ctx, calls } = recorder();
  drawStatic(ctx, u, s, cam, style);
  const { segs, dots, dash } = stubParts(calls);
  assert.equal(segs.length, s.stubs.length / 2, 'one segment per stub');
  assert.equal(dots.length, s.stubs.length / 2, 'one end dot per stub');
  assert.equal(STUB_LEN, 24, 'owner test 2026-11-02 (after the Rift map): a stub runs 24 css px to its end dot');
  assert.deepEqual(dash, [...STUB_DASH], 'the stub is dashed');
  const ks = calls.findIndex(c => c.op === 'stroke' && c.stroke === 'tok(--map-stub)'), kr = calls.findIndex((c, j) => j > ks && c.op === 'restore');
  assert.ok(kr > ks && !calls.some((c, j) => j > ks && j < kr && (c.op === 'strokeText' || c.op === 'fill')), 'the dash is undone right after the stubs');
  // The first stub leaves its node (from the edge of its dot) towards its outside neighbour and ends STUB_LEN from the node's centre, in its dot.
  const r = style.nodeR, [a, b] = [s.stubs[0], s.stubs[1]], [pax, pay] = toScreen(cam, u.x2[a], u.y2[a]), [pbx, pby] = toScreen(cam, u.x2[b], u.y2[b]), d = Math.hypot(pbx - pax, pby - pay);
  const ux = (pbx - pax) / d, uy = (pby - pay) / d;
  const g = segs.find(q => Math.abs(q[0] - (pax + ux * (r + 1))) < 1e-9 && Math.abs(q[1] - (pay + uy * (r + 1))) < 1e-9);
  assert.ok(g && Math.abs(g[2] - (pax + ux * STUB_LEN)) < 1e-9 && Math.abs(g[3] - (pay + uy * STUB_LEN)) < 1e-9, 'the stub of the first pair leaves its node towards the neighbour');
  assert.ok(dots.some(([x, y, rr]) => Math.abs(x - g![2]) < 1e-9 && Math.abs(y - g![3]) < 1e-9 && rr === STUB_DOT_R), 'its end dot');
});

test('a linked stub is left to the overlay: no segment, dot or name on the cached layer; the overlay draws it dashed, as long as asked', () => {
  const s = region('Fountain'), d4 = u.names.indexOf('D4KU-5'), hophib = u.names.indexOf('Hophib');
  const c0 = fit(s.bounds, 800, 600, 1), scale = 1.2 * LABEL_MIN_PX / s.medianNN, cam = { ...c0, scale, tx: 400 - u.x2[d4] * scale, ty: 300 + u.y2[d4] * scale };
  const all = recorder(), some = recorder();
  drawStatic(all.ctx, u, s, cam, style);
  drawStatic(some.ctx, u, s, cam, style, new Set([stubKey(d4, hophib)]));
  const A = stubParts(all.calls), B = stubParts(some.calls);
  assert.equal(B.segs.length, A.segs.length - 1, 'one segment fewer'); assert.equal(B.dots.length, A.dots.length - 1, 'one dot fewer');
  const named = (cs: Call[]) => cs.filter(c => c.op === 'fillText' && c.fill === 'tok(--map-stub)').map(c => String(c.args[0]));
  assert.ok(named(all.calls).includes('Hophib') && !named(some.calls).includes('Hophib'), 'the neighbour name goes with it');
  const ov = recorder(), [ax, ay] = toScreen(cam, u.x2[d4], u.y2[d4]);
  drawOverlay(ov.ctx, u, s, cam, style, { badges: new Map(), routes: [], userRoute: null, hover: -1 }, [{ here: d4, there: hophib, len: 44 }]);
  const O = stubParts(ov.calls);
  assert.equal(O.segs.length, 1); assert.equal(O.dots.length, 1); assert.deepEqual(O.dash, [...STUB_DASH]);
  assert.ok(Math.abs(Math.hypot(O.segs[0][2] - ax, O.segs[0][3] - ay) - 44) < 1e-9, 'the line is 44 px from the centre of D4KU-5');
  // the overlay is above the names: the line leaves out the name boxes near it (the gate of D4KU-5 leaves through its own name), as a name's halo cuts a canvas stub
  const clip = ov.calls.findIndex(c => c.op === 'clip'), stroke = ov.calls.findIndex(c => c.op === 'stroke');
  assert.ok(clip >= 0 && clip < stroke && ov.calls[clip].args[0] === 'evenodd', 'the line is drawn through an even-odd clip');
  const holes = ov.calls.slice(0, clip).filter(c => c.op === 'rect').map(c => c.args as number[]);
  assert.ok(holes.some(([x, y]) => Math.abs(x - (ax + style.nodeR + 3)) < 1e-6 && Math.abs(y - (ay + nameDy(LABEL_SIZE) - LABEL_SIZE * 0.6 - 1)) < 1e-6), 'the D4KU-5 name is a hole in the clip');
});

test('gates are one stroke in the gate colour and width', () => {
  const s = region('The Forge'), cam = fit(s.bounds, 800, 600, 1);
  const { ctx, calls } = recorder();
  drawStatic(ctx, u, s, cam, style);
  const gate = calls.find(c => c.op === 'stroke' && c.stroke === 'tok(--map-gate)')!;
  assert.ok(gate && gate.lineWidth === style.gateW, 'the gate stroke');
  assert.ok(calls.filter(c => c.op === 'lineTo').length >= s.edges.length / 2 - 2, 'a line per gate in view');
  assert.equal(calls.filter(c => c.op === 'stroke').length, 2, 'gates and stubs, nothing else strokes');
});

test('a Distance node shows its jump count: every node of the scene at 1 to 10 jumps, none missing, the scene never shrinks', () => {
  let before = 0;
  for (let n = 1; n <= 10; n++) {
    const s = distanceScene(u, indexOf(u, JITA), n), cam = fit(s.bounds, 800, 600, 1);
    const { ctx, calls } = recorder();
    drawStatic(ctx, u, s, cam, style);
    const counts = calls.filter(c => c.op === 'fillText' && c.fill === 'tok(--map-label-halo)' && c.align === 'center');
    assert.equal(counts.length, s.nodes.length, `${n} jumps: one count per node`);
    assert.deepEqual(counts.map(c => String(c.args[0])).sort(), [...s.jumps!.values()].map(String).sort(), `${n} jumps: the counts are the nodes' jumps`);
    assert.ok(counts.some(c => c.args[0] === '0') && counts.some(c => c.args[0] === String(n)), `${n} jumps: the centre reads 0 and the far ring ${n}`);
    assert.ok(s.nodes.length >= before, `${n} jumps hold ${s.nodes.length} nodes, ${before} at the step before`);
    before = s.nodes.length;
  }
  assert.ok(before > 300, 'ten jumps from Jita reach 300 or more drawn systems');
  assert.equal(DISC_R, 10);
});

test('the universe at fit draws no labels and every node in the band colours', () => {
  const s = universeScene(u), { ctx, calls } = recorder();
  drawStatic(ctx, u, s, fit(s.bounds, 800, 600, 1), style);
  assert.equal(nameTexts(calls).length, 0);
  assert.ok(calls.filter(c => c.op === 'fill').length >= 2, 'nodes are filled per colour bucket');
});

test('node dots shrink with the zoom: tight at New Eden fit, node-r once the stars are apart, unchanged in a region', () => {
  const s = universeScene(u), c = fit(s.bounds, 900, 600, 1);
  // the node dots: the arcs that are not a stub's end dot (those are in the fill of the stub colour)
  const radii = (cam: Camera, sc: Scene): number[] => { const r = recorder(); drawStatic(r.ctx, u, sc, cam, style); const ends = new Set(stubParts(r.calls).dots.map(d => `${d[0]} ${d[1]}`)); return r.calls.filter(k => k.op === 'arc' && !ends.has(`${k.args[0]} ${k.args[1]}`)).map(k => Number(k.args[2])); };
  const atFit = radii(c, s);
  assert.ok(atFit.length > 5000, 'a positive control: the stars are drawn');
  assert.ok(atFit.every(x => x < 1.5), `at fit on 900 x 600 every dot is under 1.5 px (got up to ${Math.max(...atFit)})`);
  const big = radii({ ...c, scale: c.scale * 8, tx: 450 - u.x2[indexOf(u, JITA)] * c.scale * 8, ty: 300 + u.y2[indexOf(u, JITA)] * c.scale * 8 }, s);
  assert.ok(big.length > 0 && big.every(x => x === style.nodeR), 'zoomed in the dots are node-r');
  const f = region('The Forge');
  assert.ok(radii(fit(f.bounds, 800, 600, 1), f).every(x => x === style.nodeR), 'a region at fit keeps node-r');
  const wide = radii(fit(s.bounds, 1920, 1000, 1), s);
  assert.ok(Math.max(...wide) > Math.max(...atFit), 'a larger window gets larger dots');
});

// ---- the user's route with jump bridge hops ---------------------------------------------------------------------------------------------------------------
import { drawOverlay } from '../src/render/draw.js';
import type { Overlay } from '../src/render/draw.js';
test('a bridge hop of the user route is drawn dashed 6/5 on its arc in the route colour at the route width; gate hops stay solid; no bridges, no change; the network arc of that bridge is left out', () => {
  const s = universeScene(u), cam = fit(s.bounds, 900, 600, 1);
  const path = [0, 1, 2, 3].map(k => [...s.nodes][k * 50]);
  const base: Overlay = { badges: new Map(), routes: [], userRoute: path, hover: -1 };
  const plain = recorder(); drawOverlay(plain.ctx, u, s, cam, style, base);
  const strokes = (calls: Call[]) => calls.filter(c => c.op === 'stroke');
  const none = recorder(); drawOverlay(none.ctx, u, s, cam, style, { ...base, userBridges: [false, false, false] });
  assert.deepEqual(none.calls.map(c => c.op), plain.calls.map(c => c.op), 'all gate hops draw as before');
  const r = recorder(); drawOverlay(r.ctx, u, s, cam, style, { ...base, userBridges: [false, true, false] });
  const user = strokes(r.calls).filter(c => c.stroke === 'tok(--map-route-user)');
  assert.ok(!strokes(r.calls).some(c => c.stroke === 'tok(--map-jb)'), 'the route bridge is not in the network colour');
  assert.equal(user.length, 2, 'the gate hops and the bridge hop'); assert.ok(user.every(c => c.lineWidth === 3.5), 'the route width');
  assert.ok(r.calls.some(c => c.op === 'setLineDash' && JSON.stringify(c.args[0]) === '[6,5]'), 'dash 6/5');
  assert.equal(r.calls.filter(c => c.op === 'quadraticCurveTo').length, 1, 'the bridge hop is an arc');
  assert.equal(r.calls.filter(c => c.op === 'lineTo').length, 2, 'two gate hops');
  // the network draws that bridge too: with it listed, the arc is the route's, not a second thin one (either direction)
  const net = recorder(); drawOverlay(net.ctx, u, s, cam, style, { ...base, userBridges: [false, true, false], bridges: [[path[2], path[1]]] });
  assert.equal(net.calls.filter(c => c.op === 'quadraticCurveTo').length, 1, 'no second arc over the route bridge');
  const other = recorder(); drawOverlay(other.ctx, u, s, cam, style, { ...base, userBridges: [false, true, false], bridges: [[path[0], path[3]]] });
  assert.equal(other.calls.filter(c => c.op === 'quadraticCurveTo').length, 2, 'a bridge the route does not use keeps its arc');
});

test('the user\'s jump bridges are dashed arcs in --map-jb between two systems the scene shows; an end the scene leaves out draws nothing', () => {
  const s = universeScene(u), cam = fit(s.bounds, 900, 600, 1);
  const ids = [...s.nodes], a = ids[10], b = ids[300], c2 = ids[600];
  const base: Overlay = { badges: new Map(), routes: [], userRoute: null, hover: -1 };
  const none = recorder(); drawOverlay(none.ctx, u, s, cam, style, base);
  assert.ok(!none.calls.some(c => c.op === 'quadraticCurveTo'), 'no bridges, no arcs');
  const r = recorder(); drawOverlay(r.ctx, u, s, cam, style, { ...base, bridges: [[a, b], [b, c2]] });
  assert.equal(r.calls.filter(c => c.op === 'quadraticCurveTo').length, 2);
  assert.ok(r.calls.some(c => c.op === 'stroke' && c.stroke === 'tok(--map-jb)'), 'in the bridge colour');
  const region1 = region('The Forge'), rs = region1, rc = fit(rs.bounds, 900, 600, 1);
  const inside = [...rs.nodes][0], outside = [...s.nodes].find(i => !sceneHas(rs, i))!;
  const one = recorder(); drawOverlay(one.ctx, u, rs, rc, style, { ...base, bridges: [[inside, outside]] });
  assert.ok(!one.calls.some(c => c.op === 'quadraticCurveTo'), 'a bridge to a system outside the view is not drawn');
});

test('a stub name never sits on a node name or another stub name (owner test 2026-11-01)', () => {
  let stubNames = 0;
  for (const name of ['Fountain', 'The Forge', 'Delve']) {
    const s = region(name), cam = camAt(s, 1.15);
    const { ctx, calls } = recorder();
    drawStatic(ctx, u, s, cam, style);
    const box = (c: Call, dy: number) => ({ x: Number(c.args[1]), y: Number(c.args[2]) - dy - LABEL_SIZE * 0.6, w: String(c.args[0]).length * GLYPH_PX, h: LABEL_SIZE * 1.2 });
    const nodes = nameTexts(calls).filter(c => c.fill === 'tok(--map-label)').map(c => box(c, 0));
    const stubs = calls.filter(c => c.op === 'fillText' && c.fill === 'tok(--map-stub)').map(c => box(c, 0));
    stubNames += stubs.length;
    const hit = (A: typeof nodes[0], B: typeof nodes[0]) => A.x < B.x + B.w && B.x < A.x + A.w && A.y < B.y + B.h && B.y < A.y + A.h;
    for (let a = 0; a < stubs.length; a++) {
      assert.ok(!nodes.some(n => hit(stubs[a], n)), `${name}: stub name ${a} sits on a node name`);
      assert.ok(!stubs.some((b, k) => k !== a && hit(stubs[a], b)), `${name}: stub name ${a} sits on another stub name`);
    }
  }
  assert.ok(stubNames > 0, 'a positive control: some stub names are drawn');
});

test('the follow mark is four corner brackets in --map-label (the board text colour); paused uses --map-text-muted, offline --map-text-dim; none without a mark', () => {
  const s = universeScene(u), cam = fit(s.bounds, 900, 600, 1);
  const idx = [...s.nodes][100];
  const base: Overlay = { badges: new Map(), routes: [], userRoute: null, hover: -1 };
  const strokes = (o: Overlay) => { const r = recorder(); drawOverlay(r.ctx, u, s, cam, style, o); return r.calls.filter(c => c.op === 'stroke'); };
  const n0 = strokes(base).length;
  for (const [state, token] of [['online', '--map-label'], ['paused', '--map-text-muted'], ['offline', '--map-text-dim']] as const) {
    const st = strokes({ ...base, follow: { idx, state } });
    assert.equal(st.length, n0 + 1, `${state} ${st.length} ${n0}`); const m = st[0]; assert.equal(m.stroke, `tok(${token})`, `${state} stroke ${m.stroke}`); assert.equal(m.lineWidth, 2, `${state} width ${m.lineWidth}`);
  }
  const r = recorder(); drawOverlay(r.ctx, u, s, cam, style, { ...base, follow: { idx, state: 'online' } });
  const plainMoves = (() => { const q = recorder(); drawOverlay(q.ctx, u, s, cam, style, base); return q.calls.filter(c => c.op === 'moveTo').length; })();
  assert.equal(r.calls.filter(c => c.op === 'moveTo').length, plainMoves + 4, 'four corners');
  const other = region('Fountain');
  const none = recorder(); drawOverlay(none.ctx, u, other, fit(other.bounds, 900, 600, 1), style, { ...base, follow: { idx: [...s.nodes].find(i => !sceneHas(other, i))!, state: 'online' } });
  const noneBase = recorder(); drawOverlay(noneBase.ctx, u, other, fit(other.bounds, 900, 600, 1), style, base);
  assert.equal(none.calls.filter(c => c.op === 'stroke').length, noneBase.calls.filter(c => c.op === 'stroke').length, 'a system the scene does not show gets no mark');
});

// ---- areas under the gates (board-map-areas: ground, areas, gate lines, stubs, nodes) --------------------------------------------------------------------------
import type { StoredAreas } from '../src/logic/layers.js';
test('areas are drawn after the ground and before the gates; a shaded node gets a ground ring of 1 px first', () => {
  const s = region('The Forge'), cam = camAt(s, 1.01);
  const a: StoredAreas = { owner: 'a.b.c', layerId: 'x', legend: 'L', scale: 'heat', items: [{ id: 'i', scope: 'system', ids: [JITA], value: 1 }], ignored: 0 };
  const plain = recorder(), shaded = recorder();
  drawStatic(plain.ctx, u, s, cam, style);
  drawStatic(shaded.ctx, u, s, cam, style, new Set(), [a]);
  assert.equal(plain.calls.filter(c => c.op === 'createRadialGradient').length, 0, 'no areas: nothing drawn for them');
  const g = shaded.calls.findIndex(c => c.op === 'createRadialGradient'), firstStroke = shaded.calls.findIndex(c => c.op === 'stroke');
  assert.ok(g > 0 && g < firstStroke, 'the disc is drawn before the first gate stroke');
  assert.ok(shaded.calls.findIndex(c => c.op === 'fillRect') < g, 'the ground comes first');
  const jita = indexOf(u, JITA), [jx, jy] = toScreen(cam, u.x2[jita], u.y2[jita]);
  const ringArcs = shaded.calls.filter(c => c.op === 'arc' && Math.abs(Number(c.args[2]) - (style.nodeR + 1)) < 1e-9);
  assert.equal(ringArcs.length, 1, 'one ground ring, at the shaded node');
  assert.deepEqual([Number(ringArcs[0].args[0]), Number(ringArcs[0].args[1])], [jx, jy]); assert.equal(shaded.calls.slice(shaded.calls.indexOf(ringArcs[0])).find(c => c.op === 'fill')!.fill, 'tok(--map-ground)', 'filled in the ground colour');
});

// ---- wormhole connections (board-map-connections-2026-12-19.html, frame 1) -----------------------------------------------------------------------------------
test('a wormhole leg is drawn: Thera exits as badges, a dashed "via Thera" line, a Turnur diamond with solid hub lines (EOL in warn), the route dashed 6/4 over the wormhole hop', () => {
  const s = universeScene(u), cam = fit(s.bounds, 900, 600, 1);
  const [p0, p1, p2, p3] = [0, 1, 2, 3].map(k => [...s.nodes][k * 50]);
  const base: Overlay = { badges: new Map(), routes: [], userRoute: [p0, p1, p2], hover: -1 };
  const plain = recorder(); drawOverlay(plain.ctx, u, s, cam, style, base);
  const withLeg: Overlay = { ...base, userWormholes: [false, true],
    connections: { turnur: p3, exits: [{ idx: p0, hub: 'thera', size: 'XL', eol: false }, { idx: p1, hub: 'thera', size: 'XL', eol: false }, { idx: p2, hub: 'turnur', size: 'L', eol: true }],
      lines: [{ a: p2, b: p3, eol: true }, { a: p0, b: p3, eol: false }], vias: [[p0, p1]] } };
  const r = recorder(); drawOverlay(r.ctx, u, s, cam, style, withLeg);
  const strokes = r.calls.filter(c => c.op === 'stroke');
  const dashes = (): string[] => r.calls.filter(c => c.op === 'setLineDash').map(c => JSON.stringify(c.args[0]));
  assert.ok(strokes.some(c => c.stroke === 'tok(--map-conn)'), 'the via line is in --map-conn');
  assert.ok(dashes().includes('[5,4]'), 'the Thera jump is dashed 5/4');
  assert.ok(r.calls.some(c => c.op === 'fillText' && c.args[0] === 'via Thera'), 'labelled via Thera');
  assert.ok(strokes.some(c => c.stroke === 'tok(--map-conn-hub)' && c.lineWidth === 1.5), 'a Turnur hub line is solid in --map-conn-hub, 1.5 px');
  assert.ok(strokes.some(c => c.stroke === 'tok(--map-warn)' && c.lineWidth === 2.5), 'an EOL line is --map-warn, 2.5 px');
  const texts = r.calls.filter(c => c.op === 'fillText').map(c => String(c.args[0]));
  for (const t of ['Thera XL', 'Turnur L \u00b7 EOL', 'Turnur']) assert.ok(texts.includes(t), t);
  assert.equal(r.calls.filter(c => c.op === 'closePath').length >= 1, true, 'the Turnur hub is a closed diamond');
  assert.ok(dashes().includes('[6,4]'), 'the route over the wormhole hop is dashed 6/4');
  assert.equal(strokes.filter(c => c.stroke === 'tok(--map-route-user)').length, 2, 'the gate hop and the wormhole hop');
  assert.ok(plain.calls.length < r.calls.length);
  // a connection whose ends the scene does not show draws nothing; no connections, no change
  const off = recorder(); drawOverlay(off.ctx, u, s, cam, style, { ...base, connections: { turnur: null, exits: [{ idx: 999999, hub: 'thera', size: 'XL', eol: false }], lines: [], vias: [] } });
  assert.deepEqual(off.calls.map(c => c.op), plain.calls.map(c => c.op));
});

test('a barred system has a ring of node radius + 4 with one diagonal bar, 1.5 px in --map-text-dim; one the scene leaves out has none', () => {
  const s = universeScene(u), cam = fit(s.bounds, 900, 600, 1);
  const i = [...s.nodes][100], base: Overlay = { badges: new Map(), routes: [], userRoute: null, hover: -1 };
  const [x, y] = toScreen(cam, u.x2[i], u.y2[i]), R = style.nodeR + 4, d = R * Math.SQRT1_2;
  const r = recorder(); drawOverlay(r.ctx, u, s, cam, style, { ...base, barred: [i] });
  const args = (op: string) => r.calls.filter(c => c.op === op).map(c => c.args);
  assert.deepEqual(args('arc'), [[x, y, R, 0, Math.PI * 2]]);
  assert.deepEqual(args('moveTo').at(-1), [x - d, y + d]); assert.deepEqual(args('lineTo'), [[x + d, y - d]]);
  const dim = r.calls.filter(c => c.op === 'stroke' && c.stroke === 'tok(--map-text-dim)');
  assert.equal(dim.length, 1); assert.equal(dim[0].lineWidth, 1.5);
  const region_ = region('The Forge'), out = [...s.nodes].find(n => !sceneHas(region_, n))!;
  const gone = recorder(); drawOverlay(gone.ctx, u, region_, fit(region_.bounds, 900, 600, 1), style, { ...base, barred: [out] });
  assert.equal(gone.calls.filter(c => c.op === 'arc').length, 0);
});
