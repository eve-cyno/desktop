// MapCanvas against a fake canvas: pointer handling (a lost pointerup, the drag threshold) and a lost/restored 2d context. The browser side of the same promises
// is the MPL checks in host/src/testmode-mapplugin.ts; here the events are scripted, so a regression fails in `node --test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MapCanvas } from '../src/render/engine.js';
import { readStyle } from '../src/render/style.js';
import { universeScene } from '../src/render/views.js';
import { indexOf } from '../src/data/universe.js';
import { bundled } from './bundled.js';
import { LayerStore } from '../src/logic/layers.js';
import { Visibility, layerKey } from '../src/logic/visibility.js';
import { clock } from './clock.js';
import type { MapMotion } from '../src/render/motion.js';

const u = bundled(), scene = universeScene(u), JITA = indexOf(u, 30000142);
const style = readStyle(n => (n.startsWith('--map-font') ? 'sans' : '#888888'));

type Handler = (e: Record<string, unknown>) => void;
let paneH = 600;   // a test resizes the pane by changing this and firing the dpr listener
const hooks: { rebuild?: () => void; blit?: () => void } = {};   // tests spend fake time inside a rebuild or a blit
class FakeCanvas {
  width = 0; height = 0;
  readonly attrs = new Map<string, string>();
  readonly handlers = new Map<string, Handler[]>();
  arcs = 0;    // arc calls: the only arcs on a bare overlay are the follow ring's
  fills = 0;   // fillRect calls on this canvas's context: the ground is filled once per frame
  offscreen = false;   // made by document.createElement: a cache or a snapshot
  draws: { src: unknown; alpha: number }[] = [];   // drawImage calls on this canvas's context, with the globalAlpha they ran at
  getContext(): unknown { return new Proxy({ fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: 'start', globalAlpha: 1 } as Record<string, unknown>, { get: (t, k: string) => (k === 'measureText' ? () => ({ width: 6 }) : k === 'fillRect' ? () => { this.fills++; if (this.offscreen) hooks.rebuild?.(); } : k === 'drawImage' ? (src: unknown) => { this.draws.push({ src, alpha: t.globalAlpha as number }); if (!this.offscreen) hooks.blit?.(); } : k === 'arc' ? () => { this.arcs++; } : k === 'createRadialGradient' ? () => ({ addColorStop: () => undefined }) : k in t ? t[k] : () => undefined), set: (t, k: string, v) => { t[k] = v; return true; } }); }
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: paneH }; }
  setAttribute(k: string, v: string): void { this.attrs.set(k, v); }
  hasAttribute(k: string): boolean { return this.attrs.has(k); }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  removeAttribute(k: string): void { this.attrs.delete(k); }
  addEventListener(type: string, fn: Handler): void { const l = this.handlers.get(type) ?? []; l.push(fn); this.handlers.set(type, l); }
  setPointerCapture(): void { /* nothing to capture */ }
  releasePointerCapture(): void { /* nothing captured */ }
  fire(type: string, e: Record<string, unknown> = {}): { prevented: boolean } {
    const ev = { prevented: false, preventDefault() { ev.prevented = true; }, ...e };
    for (const h of this.handlers.get(type) ?? []) h(ev);
    return ev;
  }
}

// The globals the engine reads. Frames run when the test calls `frames()`.
let rafs: (() => void)[] = [];
const g = globalThis as Record<string, unknown>;
g.window = { devicePixelRatio: 1 };
g.ResizeObserver = class { observe(): void { /* fixed size */ } disconnect(): void { /* nothing */ } };
const dprListeners: (() => void)[] = [];
g.matchMedia = () => ({ addEventListener: (_t: string, fn: () => void) => { dprListeners.push(fn); }, removeEventListener: (_t: string, fn: () => void) => { const i = dprListeners.indexOf(fn); if (i >= 0) dprListeners.splice(i, 1); } });
g.requestAnimationFrame = (fn: () => void): number => rafs.push(fn);
g.cancelAnimationFrame = (): void => { rafs = []; };
const made: FakeCanvas[] = [];   // the offscreen canvases the engine made
const docHandlers: (() => void)[] = [];
const fakeDoc = { visibilityState: 'visible', addEventListener: (_t: string, fn: () => void) => { docHandlers.push(fn); }, createElement: () => { const c = new FakeCanvas(); c.offscreen = true; made.push(c); return c; } };
g.document = fakeDoc;
const frames = (): void => { const run = rafs; rafs = []; for (const f of run) f(); };

function make() {
  const canvas = new FakeCanvas();
  const eng = new MapCanvas(canvas as unknown as HTMLCanvasElement, u, style);
  eng.show(scene); frames();
  const cam = (): string => canvas.attrs.get('data-camera')!;
  const rebuilds = (): number => Number(canvas.attrs.get('data-rebuild')?.split(' ')[0] ?? 0);
  const ptr = (type: string, x: number, y: number, buttons: number): void => { canvas.fire(type, { clientX: x, clientY: y, button: 0, buttons, pointerId: 1 }); };
  return { canvas, eng, cam, rebuilds, ptr };
}

test('a drag pans while the button is down; a move with no button down does not (the pointerup was lost)', () => {
  const t = make(); const c0 = t.cam();
  t.ptr('pointerdown', 400, 300, 1);
  t.ptr('pointermove', 410, 300, 1); const c1 = t.cam();
  assert.notEqual(c1, c0, 'the drag pans');
  t.ptr('pointermove', 430, 300, 0);   // the button was released outside the page: no pointerup came
  assert.equal(t.cam(), c1, 'a move with buttons 0 must not pan');
  t.ptr('pointermove', 450, 300, 0);
  assert.equal(t.cam(), c1);
  t.ptr('pointermove', 470, 300, 1);   // a fresh move with a button down but no pointerdown: no drag
  assert.equal(t.cam(), c1, 'the drag is over, a later move does not resume it');
});

test('lostpointercapture ends the drag', () => {
  const t = make();
  t.ptr('pointerdown', 400, 300, 1); t.ptr('pointermove', 410, 300, 1); const c1 = t.cam();
  t.canvas.fire('lostpointercapture', { pointerId: 1 });
  t.ptr('pointermove', 440, 300, 1);
  assert.equal(t.cam(), c1, 'no pan after the capture was lost');
});

test('drag threshold: 2 px then up is a pick and no pan, 4 px then up is a pan and no pick', () => {
  const t = make(); const picks: number[] = [];
  t.eng.onPick(i => picks.push(i));
  const [jx, jy] = t.eng.screenOf(JITA)!; const c0 = t.cam();
  t.ptr('pointerdown', jx, jy, 1); t.ptr('pointermove', jx + 2, jy, 1); t.ptr('pointerup', jx + 2, jy, 0);
  assert.equal(t.cam(), c0, '2 px: no pan'); assert.equal(picks.length, 1, '2 px: one pick'); assert.ok(picks[0] >= 0, 'the pick found a node');
  t.ptr('pointerdown', jx, jy, 1); t.ptr('pointermove', jx + 4, jy, 1); t.ptr('pointerup', jx + 4, jy, 0);
  assert.notEqual(t.cam(), c0, '4 px: pan'); assert.equal(picks.length, 1, '4 px: no second pick');
});

test('the modifiers held at the press reach the pick callback; a drag with modifiers pans and never picks', () => {
  const t = make(); const got: { i: number; mods: unknown }[] = [];
  t.eng.onPick((i, mods) => got.push({ i, mods }));
  const [jx, jy] = t.eng.screenOf(JITA)!; const c0 = t.cam();
  const press = (type: string, x: number, y: number, buttons: number, extra: Record<string, unknown>): void => { t.canvas.fire(type, { clientX: x, clientY: y, button: 0, buttons, pointerId: 1, ...extra }); };
  press('pointerdown', jx, jy, 1, { ctrlKey: true, shiftKey: true }); press('pointerup', jx, jy, 0, {});   // keys are read at the press, not the release
  assert.equal(got.length, 1);
  assert.deepEqual(got[0].mods, { ctrl: true, shift: true, alt: false, meta: false, button: 0 });
  assert.ok(got[0].i >= 0);
  press('pointerdown', jx, jy, 1, { shiftKey: true }); press('pointermove', jx + 6, jy, 1, { shiftKey: true }); press('pointerup', jx + 6, jy, 0, { shiftKey: true });
  assert.equal(got.length, 1, 'a drag with a modifier never picks');
  assert.notEqual(t.cam(), c0, 'and it pans');
  press('pointerdown', 5, 5, 1, {}); press('pointerup', 5, 5, 0, {});
  assert.equal(got.length, 2); assert.ok(got[1].i < 0, 'empty ground is still reported (-1), the decision is the tab view\'s');
  t.canvas.fire('pointerdown', { clientX: jx, clientY: jy, button: 1, buttons: 4, pointerId: 1 }); t.canvas.fire('pointerup', { clientX: jx, clientY: jy, button: 1, buttons: 0, pointerId: 1 });
  assert.equal(got.length, 2, 'a middle press starts nothing');
});

test('a lost 2d context is redrawn when it is restored', () => {
  const t = make(); const n0 = t.rebuilds();
  assert.ok(n0 >= 1);
  const lost = t.canvas.fire('contextlost');
  assert.equal(lost.prevented, false, 'contextlost is not cancelled: for a 2d canvas a cancelled contextlost means "do not restore"');
  frames();
  t.canvas.fire('contextrestored'); frames();
  assert.equal(t.rebuilds(), n0 + 1, 'the cache is rebuilt after the restore');
});

test('the offscreen cache canvas losing its context is redrawn too', () => {
  const t = make(); const n0 = t.rebuilds(), cache = made[made.length - 1];
  assert.equal(cache.fire('contextlost').prevented, false);
  cache.fire('contextrestored'); frames();
  assert.equal(t.rebuilds(), n0 + 1);
});

test('the page becoming visible again draws a frame (a view shown after being hidden repaints)', () => {
  const t = make(); docHandlers.length = 0;
  const t2 = make();   // the handlers of this engine only
  const f0 = t2.canvas.fills;
  fakeDoc.visibilityState = 'hidden'; for (const h of docHandlers) h(); frames();
  assert.equal(t2.canvas.fills, f0, 'no frame while hidden');
  fakeDoc.visibilityState = 'visible'; for (const h of docHandlers) h(); frames();
  assert.ok(t2.canvas.fills > f0, 'a frame after the page is visible');
  void t;
});

test('a dpr change whose media-query event arrives before devicePixelRatio has changed is still picked up', () => {
  const t = make(); const win = g.window as { devicePixelRatio: number };
  assert.equal(t.canvas.width, 800);
  for (const fn of [...dprListeners]) fn();   // the event: devicePixelRatio still reads the old value, so the first measure sees nothing
  assert.equal(t.canvas.width, 800);
  win.devicePixelRatio = 1.25;                // the value lands after the event
  frames();
  assert.equal(t.canvas.width, 1000, 'the backing store follows the new ratio on the next frame');
  win.devicePixelRatio = 1.5;
  for (const fn of [...dprListeners]) fn(); frames();   // and the query was re-armed for the new ratio: the next change is seen too
  assert.equal(t.canvas.width, 1200);
  win.devicePixelRatio = 1; for (const fn of [...dprListeners]) fn(); frames();
});

test('dispose cancels the pending dpr re-read: no media listener is armed after it', () => {
  const t = make(); const win = g.window as { devicePixelRatio: number };
  frames();
  const mine = dprListeners[dprListeners.length - 1], before = dprListeners.length;
  mine();   // a dpr event: a re-read is queued for the next frame
  t.eng.dispose();
  win.devicePixelRatio = 1.5;
  frames();
  assert.equal(dprListeners.length, before - 1, 'dispose removed the listener and the queued re-read did not arm another');
  win.devicePixelRatio = 1;
});

test('hitTest finds the system under a screen point without a prior pointer move (the right press)', () => {
  const t = make();
  const [jx, jy] = t.eng.screenOf(JITA)!;
  assert.equal(t.eng.hitTest(jx, jy), JITA, 'on the system');
  assert.notEqual(t.eng.hitTest(2, 2), JITA, 'the corner is not Jita');
  assert.equal(t.eng.hitTest(jx + 400, jy + 400), -1, 'empty ground gives -1');
});

test('holdHover pins the ring: pointer moves and leaving do not change it; releasing re-reads the pointer', () => {
  const t = make();
  const hover = (): number => (t.eng as unknown as { ov: { hover: number } }).ov.hover;
  const [jx, jy] = t.eng.screenOf(JITA)!;
  t.eng.holdHover(JITA);
  assert.equal(hover(), JITA, 'pinned on the system');
  t.ptr('pointermove', 2, 2, 0);
  assert.equal(hover(), JITA, 'a move elsewhere keeps it');
  t.canvas.fire('pointerleave');
  assert.equal(hover(), JITA, 'leaving the canvas keeps it');
  t.eng.holdHover(null);
  assert.notEqual(hover(), JITA, 'released: the ring follows the pointer again');
  t.ptr('pointermove', jx, jy, 0);
  assert.equal(hover(), JITA, 'and a move over the system sets it');
});

test('the static cache is rebuilt for a changed set of areas, and only then (identity of the store\'s per-sub-layer object)', () => {
  const t = make(), store = new LayerStore(u, () => 0);
  const call = { layerId: 'x', label: 'X', areas: { legend: 'L', scale: 'heat' as const, items: [{ id: 'a', scope: 'system' as const, ids: [30000142], value: 1 }] } };
  const send = (hidden: string[] = []): void => { t.eng.setOverlay(new Visibility({ hidden, kinds: null, tags: null }).overlay(store, -1)); frames(); };
  const n0 = t.rebuilds();
  store.setLayer('a.b.c', call); send();
  assert.equal(t.rebuilds(), n0 + 1, 'a new area rebuilds once');
  send(); send();
  assert.equal(t.rebuilds(), n0 + 1, 'the same areas object (same store state) does not rebuild');
  store.setLayer('a.b.c', { ...call, areas: { ...call.areas, items: [{ ...call.areas.items[0], value: 2 }] } }); send();
  assert.equal(t.rebuilds(), n0 + 2, 'a replace by setLayer rebuilds once');
  send([layerKey('a.b.c', 'x')]);
  assert.equal(t.rebuilds(), n0 + 3, 'hiding the sub-layer rebuilds once');
  send([layerKey('a.b.c', 'x')]);
  assert.equal(t.rebuilds(), n0 + 3, 'a hidden layer seen again does not rebuild');
  send();
  assert.equal(t.rebuilds(), n0 + 4, 'showing it again rebuilds once');
  store.clearLayer('a.b.c', { layerId: 'x' }); send();
  assert.equal(t.rebuilds(), n0 + 5, 'clearLayer rebuilds once');
});

// ---- the follow ring (a fake rAF and a fake clock) ----------------------------------------------------------------------------------------------------------------
const HZ = 1000 / 60;
function ringRig(animate: boolean) {
  const t = make();
  let now = 0;
  t.eng.setMotion(() => (animate ? 'full' : 'off'), () => now);
  /** Runs frames at 60 Hz while one is asked for. Returns the frames run and how many drew the ring. */
  const play = (limit = 200): { frames: number; ring: number } => {
    let frames = 0, ring = 0;
    while (rafs.length && frames < limit) { const a = t.canvas.arcs; frames++; frames_(); if (t.canvas.arcs > a) ring++; now += HZ; }
    return { frames, ring };
  };
  const frames_ = frames;
  return { ...t, play, tick: (ms: number) => { now += ms; } };
}

test('M15 one follow ring: about 29 frames at 60 Hz, then no frame is asked for', () => {
  const t = ringRig(true);
  t.eng.followRing(JITA);
  const r = t.play();
  assert.equal(r.ring, 29, 'the ring is drawn on 29 frames of 480 ms');
  assert.equal(r.frames, 30, 'one frame more clears it');
  assert.equal(rafs.length, 0, 'no frame is asked for after the end');
});
test('M15 a wheel step or a drag ends the ring in the same frame', () => {
  // The control: the same input with no ring running draws the hover ring or nothing; the ring adds no arc and asks for no frame.
  const input: [string, (t: ReturnType<typeof ringRig>) => void][] = [
    ['wheel', t => { t.canvas.fire('wheel', { clientX: 400, clientY: 300, deltaY: -100, deltaMode: 0 }); }],
    ['drag', t => { t.ptr('pointerdown', 400, 300, 1); t.ptr('pointermove', 420, 300, 1); }],
  ];
  for (const [name, act] of input) {
    const c = ringRig(true); act(c); frames(); const control = c.canvas.arcs; rafs = [];
    const t = ringRig(true);
    t.eng.followRing(JITA); t.play(5);
    const a = t.canvas.arcs;
    act(t); frames();
    assert.equal(t.canvas.arcs - a, control, `${name}: the frame of the input draws no ring`);
    assert.equal(rafs.length, 0, `${name}: and asks for no more`);
  }
});
test('M15 a suspended or hidden map plays no ring', () => {
  const t = ringRig(true);
  t.eng.suspend(); t.eng.followRing(JITA);
  assert.equal(rafs.length, 0, 'suspended: no frame'); 
  t.eng.resume(); frames();
  const a = t.canvas.arcs; (fakeDoc as { visibilityState: string }).visibilityState = 'hidden';
  try { t.eng.followRing(JITA); } finally { (fakeDoc as { visibilityState: string }).visibilityState = 'visible'; }
  assert.equal(t.play().ring, 0); assert.equal(t.canvas.arcs, a);
});
test('M15 Reduced, Off and the switch off (animate false) draw today\'s frames: no ring, no extra frame', () => {
  const t = ringRig(false);
  t.eng.followRing(JITA);
  assert.equal(rafs.length, 0, 'no frame was asked for');
  assert.equal(t.canvas.arcs, 0);
});
test('M15 the ring plays at Full only: Reduced draws none (its cross-fades carry no ring)', () => {
  const t = make(); let now = 0;
  t.eng.setMotion(() => 'reduced', () => now);
  t.eng.followRing(JITA);
  assert.equal(rafs.length, 0, 'no frame was asked for'); assert.equal(t.canvas.arcs, 0);
});
test('M15 the ring is in the overlay pass: it never rebuilds the static cache', () => {
  const t = ringRig(true), before = t.rebuilds();
  t.eng.followRing(JITA); t.play();
  assert.equal(t.rebuilds(), before);
});

// ---- the camera ease and cross-fade, the layer cross-fade (a fake rAF and a fake clock; no rate is assumed: frames run every `step` ms) ----------------------------------------------------------------------------------------------------------------
const camOfAttr = (t: { canvas: FakeCanvas }): { scale: number; tx: number; ty: number } => { const [scale, tx, ty] = t.canvas.attrs.get('data-camera')!.split(' ').map(Number); return { scale, tx, ty }; };
function motionRig(level: MapMotion = 'full') {
  rafs = [];   // frames other tests left pending belong to engines with frozen clocks: they would never stop
  const t = make();
  let now = 0, mode: MapMotion = 'off';
  t.eng.setMotion(() => mode, () => now);
  /** Runs frames every `step` ms while one is asked for. Returns how many ran. */
  const run = (step = 1000 / 60, limit = 400): number => { let n = 0; while (rafs.length && n < limit) { n++; frames(); now += step; } return n; };
  const rig = { ...t, run, level: (m: MapMotion) => { mode = m; }, tick: (ms: number) => { now += ms; }, now: () => now,
    /** The camera at Jita's label scale (a cut), then the level the test asks for. */
    start: (at = JITA) => { mode = 'off'; t.eng.centreOn(at); run(); t.canvas.draws = []; t.canvas.arcs = 0; mode = level; },
    /** A system `lo`..`hi` css px right of the centre and within `dy` px of it vertically, at the camera now. */
    target: (lo: number, hi: number, dy = 100): number => {
      const c = camOfAttr(t); const cx = (800 - 0) / 2, cy = 600 / 2;
      for (let i = 0; i < u.count; i++) { if (!Number.isFinite(u.x2[i])) continue; const sx = u.x2[i] * c.scale + c.tx - cx, sy = -u.y2[i] * c.scale + c.ty - cy; if (sx >= lo && sx <= hi && Math.abs(sy) <= dy) return i; }
      throw new Error('no such system');
    } };
  return rig;
}
const finalCam = (pick: (r: ReturnType<typeof motionRig>) => number): { scale: number; tx: number; ty: number } => { const r = motionRig('off'); r.start(); r.eng.centreOn(pick(r)); r.run(); return camOfAttr(r); };

test('M14 a near pick at Full eases: the camera ends on the cut camera exactly, frames stop after the end, a ring waits for the landing', () => {
  const r = motionRig(); r.start();
  const to = r.target(150, 300), want = finalCam(x => x.target(150, 300));
  const n0 = r.rebuilds();
  r.eng.centreOn(to, { ring: true });
  const mid: number[] = []; let n = 0;
  while (rafs.length && n++ < 100) { frames(); mid.push(camOfAttr(r).tx); r.tick(1000 / 60); if (r.now() > 120) break; }   // 120 ms into the 240 ms ease
  assert.ok(mid.length >= 3 && new Set(mid).size >= 3, 'the camera moves over several frames');
  assert.equal(r.canvas.arcs, 0, 'no ring before the camera lands');
  r.run();
  assert.deepEqual(camOfAttr(r), want, 'the end camera equals the cut camera');
  assert.equal(rafs.length, 0, 'no frame is asked for after the end (the ring is over too)');
  assert.ok(r.canvas.arcs > 0, 'the ring left at the landing');
  assert.equal(r.rebuilds() - n0, 2, 'one widened cache before the first frame, one exact rebuild at the landing');
});
test('M14 the ease lasts 240 ms on the page clock at 30 Hz and 144 Hz alike', () => {
  for (const step of [1000 / 30, 1000 / 144]) {
    const r = motionRig(); r.start(); const t0 = r.now();
    r.eng.centreOn(r.target(150, 300)); const n = r.run(step);
    assert.ok(n >= 2, `${step.toFixed(1)} ms frames: at least 2 frames`);
    assert.ok(r.now() - t0 >= 240 && r.now() - t0 < 240 + 2 * step + 40, `the last frame is drawn about 240 ms after the first (${r.now() - t0})`);
  }
});
test('M14 a pick inside the cache margin eases on the cache we have: one rebuild (the exact one at the landing)', () => {
  const r = motionRig(); r.start(); const sc = camOfAttr(r).scale;
  let from = -1, to = -1;   // two systems within 60 px of each other at this scale
  for (let i = 0; i < u.count && to < 0; i++) { if (!Number.isFinite(u.x2[i])) continue; for (let j = i + 1; j < u.count; j++) { if (Number.isFinite(u.x2[j]) && Math.hypot(u.x2[i] - u.x2[j], u.y2[i] - u.y2[j]) * sc <= 60) { from = i; to = j; break; } } }
  assert.ok(to >= 0, 'two systems inside the 64 px margin of each other');
  r.start(from); const n0 = r.rebuilds();
  r.eng.centreOn(to); r.run();
  assert.equal(r.rebuilds() - n0, 1);
});
test('M14 no frame of an ease rebuilds, even when 120+ ms pass between frames (the settle timer stays off) and a pan crosses the 64 px margin', () => {
  const cl = clock(), g2 = globalThis as { setTimeout: unknown; clearTimeout: unknown }, st = g2.setTimeout, ct = g2.clearTimeout;
  g2.setTimeout = (fn: () => void, ms: number) => cl.set(fn, ms); g2.clearTimeout = (id: number) => cl.clear(id);
  try {
    const r = motionRig(); r.start(); const n0 = r.rebuilds();
    r.eng.centreOn(r.target(150, 300));
    let n = 0;
    while (rafs.length && n++ < 50) { frames(); r.tick(70); cl.advance(70); }   // 70 ms frames: the 120 ms settle time passes mid-ease
    assert.equal(rafs.length, 0);
    assert.equal(r.rebuilds() - n0, 2, 'at most the widened cache and the landing rebuild');
    assert.equal(cl.pending(), 0, 'no settle timer is left armed');
  } finally { g2.setTimeout = st; g2.clearTimeout = ct; }
});
test('data-frame under the probe is: count, draw ms, rings, then the readback ms on its own; without the probe there is none', () => {
  const quiet = motionRig(); quiet.start();
  quiet.eng.centreOn(quiet.target(150, 300)); quiet.run();
  assert.equal(quiet.canvas.attrs.has('data-frame'), false, 'no data-frame without data-probe');
  const real = performance.now.bind(performance); let t = 0;
  const r = motionRig(); r.start(); r.canvas.attrs.set('data-probe', '1'); r.canvas.attrs.set('data-probe-rebuild-ms', '0');
  performance.now = () => (t += 20);   // every reading costs 20 ms: the readback is the span between its two readings
  try {
    r.eng.centreOn(r.target(150, 300));
    for (let n = 0; rafs.length && n < 4; n++) { frames(); r.tick(1000 / 60); }
  } finally { performance.now = real; }
  const f = r.canvas.attrs.get('data-frame')!.split(' ');
  assert.ok(f.length >= 4, `data-frame has a field for the readback: ${f.join(' ')}`);
  assert.equal(Number(f[3]), 20, 'the readback is its own 20 ms span');
  assert.ok(Number(f[1]) > Number(f[3]), 'draw ms still includes the readback, so field 2 minus field 4 is the draw work without it');
});
test('M14 a widened cache over twice the normal area is a cross-fade, never an ease', () => {
  const r = motionRig(); r.start(); const c = camOfAttr(r);
  let diag = -1; for (let i = 0; i < u.count && diag < 0; i++) { if (!Number.isFinite(u.x2[i])) continue; const sx = Math.abs(u.x2[i] * c.scale + c.tx - 400), sy = Math.abs(-u.y2[i] * c.scale + c.ty - 300); if (sx > 500 && sx < 780 && sy > 350 && sy < 580) diag = i; }
  assert.ok(diag >= 0, 'a system diagonally near but wide');
  r.canvas.attrs.set('data-probe', '1');
  r.eng.centreOn(diag); frames();
  assert.match(r.canvas.attrs.get('data-anim')!, /^\d+ fade 180 near=1 /, 'near, but the widened cache would be too big');
});
test('M14 a far pick, a scene change and a slow rebuild cross-fade 180 ms; the fade clock starts after the rebuild', () => {
  const r = motionRig(); r.start(); r.canvas.attrs.set('data-probe', '1');
  r.eng.centreOn(r.target(1500, 100000, 100000));
  r.tick(250);   // a rebuild of 250 ms (fake): the user must still see the whole fade after it
  frames();
  const first = r.canvas.draws.filter(d => d.alpha < 1 || d.src !== undefined).slice(-2);
  assert.equal(first.length, 2, 'the new picture and the old one over it');
  assert.equal(first[1].alpha, 1, 'on the first frame after the rebuild the old picture is still fully there');
  assert.match(r.canvas.attrs.get('data-anim')!, /^\d+ fade 180 near=0 /);
  const t0 = r.now(); r.tick(1000 / 60); let alphas = 0;
  const seen: number[] = [first[1].alpha];
  for (let n = 0; rafs.length && n < 100; n++) { const before = r.canvas.draws.length; frames(); if (r.canvas.draws.length - before > 1) { alphas++; seen.push(r.canvas.draws[r.canvas.draws.length - 1].alpha); } r.tick(1000 / 60); }
  assert.ok(seen.every((x, k) => k === 0 || x < seen[k - 1]) && seen[seen.length - 1] < 0.2, `the old picture's alpha falls from 1 to near 0: ${seen.map(x => x.toFixed(2)).join(' ')}`);
  assert.equal(rafs.length, 0, 'the fade ends');
  assert.ok(alphas >= 8 && alphas <= 12, `about 180 ms of fade frames at 60 Hz (${alphas})`);
  assert.ok(r.now() - t0 >= 180 && r.now() - t0 < 180 + 40);
});
test('M14 a rebuild over 32 ms (the probe seam) or the bridge network on screen is a cross-fade, even for a near pick', () => {
  const r = motionRig(); r.start(); r.canvas.attrs.set('data-probe', '1');
  r.canvas.attrs.set('data-probe-rebuild-ms', '40');
  r.eng.centreOn(r.target(150, 300)); frames();
  assert.match(r.canvas.attrs.get('data-anim')!, /^\d+ fade 180 near=1 zoom=1 bridges=0 rebuild=40 /);
  r.run();
  const k = motionRig(); k.start(); k.canvas.attrs.set('data-probe', '1'); k.canvas.attrs.set('data-probe-rebuild-ms', '0');
  k.eng.centreOn(k.target(150, 300)); frames();
  assert.match(k.canvas.attrs.get('data-anim')!, /^\d+ ease 240 near=1 zoom=1 bridges=0 rebuild=0 /, 'the same pick at 0 ms eases');
  k.run();
  const b = motionRig(); b.start(); b.canvas.attrs.set('data-probe', '1'); b.canvas.attrs.set('data-probe-rebuild-ms', '0');
  b.eng.setOverlay({ badges: new Map(), routes: [], userRoute: null, hover: -1, bridges: [[JITA, b.target(150, 300)]] });
  b.eng.centreOn(b.target(150, 300)); frames();
  assert.match(b.canvas.attrs.get('data-anim')!, /^\d+ fade 180 near=1 zoom=1 bridges=1 /);
});
test('M14 Q6: the rebuild time that counts is the larger of the rebuild itself and the frame that rebuilt (the recording time alone reads low)', () => {
  const r = motionRig(); r.start(); r.canvas.attrs.set('data-probe', '1');
  const real = performance.now.bind(performance); let t = 0;
  performance.now = () => (t += 20);   // every reading costs 20 ms: a rebuild measures 20 ms by itself, the frame that rebuilt about 60 ms
  try {
    r.eng.restyle(readStyle(n => (n.startsWith('--map-font') ? 'sans' : '#777777'))); r.run();   // a rebuild under the fake time
    r.eng.centreOn(r.target(150, 300)); frames();
  } finally { performance.now = real; }
  assert.match(r.canvas.attrs.get('data-anim')!, /^\d+ fade 180 near=1 zoom=1 bridges=0 rebuild=(?:[4-9]\d|\d{3})/, 'the frame that rebuilt took over 32 ms: a cross-fade');
});
test('M14 a pick while a cross-fade runs is a cross-fade again (never an ease under a fading picture)', () => {
  const r = motionRig(); r.start(); r.canvas.attrs.set('data-probe', '1'); r.canvas.attrs.set('data-probe-rebuild-ms', '0');
  r.eng.restyle(readStyle(n => (n.startsWith('--map-font') ? 'sans' : '#777777'))); frames(); r.tick(40); frames();   // a 240 ms colour fade is running
  r.eng.centreOn(r.target(150, 300));
  assert.match(r.canvas.attrs.get('data-anim')!, /^\d+ fade 180 /); r.run();
  assert.equal(rafs.length, 0);
});
test('M14 Reduced: a 120 ms cross-fade for every pick, no ring; Off: a cut that draws no extra frame', () => {
  const r = motionRig('reduced'); r.start(); r.canvas.attrs.set('data-probe', '1');
  r.eng.centreOn(r.target(150, 300), { ring: true }); frames();
  assert.match(r.canvas.attrs.get('data-anim')!, /^\d+ fade 120 /);
  r.run(); assert.equal(r.canvas.arcs, 0, 'no ring at Reduced');
  const o = motionRig('off'); o.start(); o.canvas.attrs.set('data-probe', '1');
  o.eng.centreOn(o.target(150, 300), { ring: true });
  assert.match(o.canvas.attrs.get('data-anim')!, /^\d+ cut 0 /);
  assert.equal(o.run(), 1, 'one frame, as a cut always drew'); assert.equal(o.canvas.arcs, 0);
});
test('M14 a wheel step or a drag ends an ease in the same frame where it stands', () => {
  for (const [name, act] of [['wheel', (r: ReturnType<typeof motionRig>) => { r.canvas.fire('wheel', { clientX: 400, clientY: 300, deltaY: 0, deltaMode: 0 }); }], ['drag', (r: ReturnType<typeof motionRig>) => { r.ptr('pointerdown', 400, 300, 1); r.ptr('pointermove', 420, 300, 1); }]] as const) {
    const r = motionRig(); r.start(); r.canvas.attrs.set('data-probe', '1');
    r.eng.centreOn(r.target(150, 300), { ring: true });
    for (let i = 0; i < 3; i++) { frames(); r.tick(1000 / 60); }
    const at = camOfAttr(r).tx;
    act(r); frames();
    assert.equal(rafs.length, 0, `${name}: no more ease frames`);
    assert.match(r.canvas.attrs.get('data-anim')!, /^\d+ idle$/);
    assert.ok(name === 'drag' ? camOfAttr(r).tx !== at : Math.abs(camOfAttr(r).tx - at) < 1e-6, `${name}: the camera stands where it was (a drag then pans it)`);
  }
});
test('M14 a suspended or hidden map plays nothing and shows the end state', () => {
  for (const how of ['suspend', 'hidden'] as const) {
    const r = motionRig(); r.start(); const want = finalCam(x => x.target(150, 300));
    r.eng.centreOn(r.target(150, 300), { ring: true }); frames(); r.tick(40);
    if (how === 'suspend') r.eng.suspend(); else { (fakeDoc as { visibilityState: string }).visibilityState = 'hidden'; for (const h of docHandlers) h(); }
    try {
      assert.deepEqual(camOfAttr(r), want, `${how}: the end camera`);
      if (how === 'suspend') assert.equal(rafs.length, 0, 'suspend: no frame is asked for'); else assert.ok(rafs.length <= 1, 'hidden: at most the one repaint of the end state');
    } finally { (fakeDoc as { visibilityState: string }).visibilityState = 'visible'; }
    if (how === 'suspend') r.eng.resume(); else for (const h of docHandlers) h();
    assert.ok(r.run() <= 3, `${how}: the end state is drawn in a frame or two, no animation`); assert.deepEqual(camOfAttr(r), want); assert.equal(r.canvas.arcs, 0, `${how}: no ring`);
  }
});
test('M14 a pick of the system already centred runs nothing (a resent location), a restyle during an ease keeps the ease', () => {
  const r = motionRig(); r.start();
  r.eng.centreOn(JITA, { ring: false });
  assert.equal(r.run(), 1, 'one frame, no ease and no fade');
  const to = r.target(150, 300); r.eng.centreOn(to); frames(); r.tick(40); frames();
  const before = camOfAttr(r).tx; r.eng.restyle(style); frames(); r.tick(40);
  assert.ok(rafs.length > 0, 'the ease goes on after a restyle'); r.run();
  assert.notEqual(camOfAttr(r).tx, before);
});

test('M16 a layer fades in over 240 ms, one rebuild; a resend with new values and a level-only restyle start no fade', () => {
  const r = motionRig(); r.start(); r.canvas.attrs.set('data-probe', '1');
  const store = new LayerStore(u, () => 0);
  const call = { layerId: 'x', label: 'X', areas: { legend: 'L', scale: 'heat' as const, items: [{ id: 'a', scope: 'system' as const, ids: [30000142], value: 1 }] } };
  const send = (hidden: string[] = []): void => { r.eng.setOverlay(new Visibility({ hidden, kinds: null, tags: null }).overlay(store, -1)); };
  const anim = (): string => r.canvas.attrs.get('data-anim') ?? '';
  const n0 = r.rebuilds();
  store.setLayer('a.b.c', call); send(); r.run();
  assert.match(anim(), /^1 idle$/, 'ran one fade and ended'); assert.equal(r.rebuilds() - n0, 1, 'one rebuild');
  r.tick(1);
  for (let k = 0; k < 20; k++) { store.setLayer('a.b.c', { ...call, areas: { ...call.areas, items: [{ ...call.areas.items[0], value: k + 2 }] } }); send(); r.tick(250); r.run(); }
  assert.match(anim(), /^1 idle$/, '20 resends of the same layer id: the fade counter does not move');
  r.eng.restyle(style); r.run();
  assert.match(anim(), /^1 idle$/, 'a style with the same colours (a new motion level) starts no fade');
  send([layerKey('a.b.c', 'x')]);
  assert.match(anim(), /^2 fade 240 /, 'the eye toggle fades 240 ms'); r.run();
  r.eng.restyle(readStyle(n => (n.startsWith('--map-font') ? 'sans' : '#777777')));
  assert.match(anim(), /^3 fade 240 /, 'other colours fade'); r.run();
});
test('M16 a tab change (a new scene) fades; Reduced 120 ms; Off and the switch off cut; the bitmap is released at the end', () => {
  const r = motionRig(); r.start(); r.canvas.attrs.set('data-probe', '1');
  const made0 = made.length;
  r.eng.show(universeScene(u));
  assert.match(r.canvas.attrs.get('data-anim')!, /^\d+ fade 240 /);
  const bmp = made.slice(made0).filter(c => c.width > 0);
  assert.equal(bmp.length, 1, 'one snapshot bitmap');
  r.run();
  assert.match(r.canvas.attrs.get('data-anim')!, /^\d+ idle$/); assert.equal(bmp[0].width, 0); assert.equal(bmp[0].height, 0, 'released');
  r.level('reduced'); r.eng.show(universeScene(u)); assert.match(r.canvas.attrs.get('data-anim')!, /^\d+ fade 120 /); r.run();
  const a = r.canvas.attrs.get('data-anim'); r.level('off'); r.eng.show(universeScene(u)); assert.equal(r.canvas.attrs.get('data-anim'), a, 'Off: no new run'); r.run();
});
test('M14 + M16 one fade covers a scene change and the move that follows it; the ring starts with the fade', () => {
  const r = motionRig(); r.start(); r.canvas.attrs.set('data-probe', '1');
  r.eng.show(universeScene(u)); r.eng.centreOn(JITA, { ring: true });
  assert.match(r.canvas.attrs.get('data-anim')!, /^1 fade 180 /, 'one run, not two, at the move\'s length');
  frames(); r.tick(30); frames();
  assert.ok(r.canvas.arcs > 0, 'the ring leaves with the fade');
  r.run(); assert.equal(rafs.length, 0);
});
test('M16 during an ease a layer or colour change cuts and keeps the ease; a new scene replaces the ease with a fade; the order of two layers is no change', () => {
  const r = motionRig(); r.start(); r.canvas.attrs.set('data-probe', '1'); r.canvas.attrs.set('data-probe-rebuild-ms', '0');
  const store = new LayerStore(u, () => 0);
  const mk = (id: string) => ({ layerId: id, label: id, areas: { legend: 'L', scale: 'heat' as const, items: [{ id: 'a', scope: 'system' as const, ids: [30000142], value: 1 }] } });
  r.eng.centreOn(r.target(150, 300)); frames(); r.tick(40); frames();
  assert.match(r.canvas.attrs.get('data-anim')!, /^1 ease 240 /);
  store.setLayer('a.b.c', mk('x')); r.eng.setOverlay(new Visibility({ hidden: [], kinds: null, tags: null }).overlay(store, -1)); r.eng.restyle(readStyle(n => (n.startsWith('--map-font') ? 'sans' : '#777777')));
  assert.match(r.canvas.attrs.get('data-anim')!, /^1 ease 240 /, 'no fade started inside the ease');
  r.run(); assert.match(r.canvas.attrs.get('data-anim')!, /^1 idle$/, 'the ease ran to its end');
  r.eng.centreOn(r.target(150, 300)); frames(); r.tick(40); frames();
  r.eng.show(universeScene(u));
  assert.match(r.canvas.attrs.get('data-anim')!, /^3 fade 240 /, 'a new scene fades over the ease');
  r.run();
  store.setLayer('a.b.c', mk('y'));
  const both = new Visibility({ hidden: [], kinds: null, tags: null }).overlay(store, -1);
  r.eng.setOverlay(both); r.run(); const n = r.canvas.attrs.get('data-anim');
  r.eng.setOverlay({ ...both, areas: [...(both.areas ?? [])].reverse() }); r.run();
  assert.equal(r.canvas.attrs.get('data-anim'), n, 'the same two layers in another order: no fade');
});

test('Q5 strict: the rebuild time that counts is the draw time of the WHOLE frame that rebuilt: a slow blit alone makes the next near pick a cross-fade', () => {
  const r = motionRig(); r.start(); r.canvas.attrs.set('data-probe', '1');
  const real = performance.now.bind(performance); let t = 0;
  performance.now = () => t; hooks.blit = () => { t += 50; };
  try {
    r.eng.restyle(readStyle(n => (n.startsWith('--map-font') ? 'sans' : '#777777'))); r.run();   // a frame rebuilds, its blit takes 50 ms
    r.eng.centreOn(r.target(150, 300)); frames();
  } finally { performance.now = real; hooks.blit = undefined; }
  assert.match(r.canvas.attrs.get('data-anim')!, /^\d+ fade 180 near=1 zoom=1 bridges=0 rebuild=\d+(?:\.\d)? area=\d+ side=\d+ fading=0 src=move$/);
  assert.ok(Number(/rebuild=(\d+)/.exec(r.canvas.attrs.get('data-anim')!)![1]) >= 50);
});
test('data-probe-rebuild-ms empty is no value (not 0); fading=1 while a fade runs; area is the widened cache', () => {
  const r = motionRig(); r.start(); r.canvas.attrs.set('data-probe', '1'); r.canvas.attrs.set('data-probe-rebuild-ms', '');
  const real = performance.now.bind(performance); let t = 0;
  performance.now = () => t; hooks.blit = () => { t += 50; };
  try { r.eng.restyle(readStyle(n => (n.startsWith('--map-font') ? 'sans' : '#777777'))); r.run(); r.eng.centreOn(r.target(150, 300)); frames(); }
  finally { performance.now = real; hooks.blit = undefined; }
  assert.match(r.canvas.attrs.get('data-anim')!, /^\d+ fade 180 .* fading=0 /, 'the measured time counts, the empty seam does not read as 0');
  r.run(); r.canvas.attrs.set('data-probe-rebuild-ms', '0');
  r.eng.restyle(readStyle(n => (n.startsWith('--map-font') ? 'sans' : '#555555'))); frames(); r.tick(30); frames();
  r.eng.centreOn(r.target(150, 300));
  assert.match(r.canvas.attrs.get('data-anim')!, /^\d+ fade 180 near=1 .* area=(\d+) side=\d+ fading=1 src=move$/);
  r.run();
  const w = 800 + 128, h = 600 + 128;
  r.canvas.attrs.set('data-probe-rebuild-ms', '0'); r.eng.centreOn(r.target(150, 300));
  const area = Number(/area=(\d+)/.exec(r.canvas.attrs.get('data-anim')!)![1]);
  assert.ok(area > w * h, 'the widened area is reported even when the move is an ease on a bigger cache');
});
test('M14 a settle timer armed by input just before a pick does not mark the cache stale mid-ease (2 rebuilds, no timer left)', () => {
  const cl = clock(), g2 = globalThis as { setTimeout: unknown; clearTimeout: unknown }, st = g2.setTimeout, ct = g2.clearTimeout;
  g2.setTimeout = (fn: () => void, ms: number) => cl.set(fn, ms); g2.clearTimeout = (id: number) => cl.clear(id);
  try {
    const r = motionRig(); r.start();
    r.canvas.fire('wheel', { clientX: 400, clientY: 300, deltaY: 0, deltaMode: 0 }); frames(); r.tick(16);
    const n0 = r.rebuilds(); r.eng.centreOn(r.target(150, 300));
    let n = 0; while (rafs.length && n++ < 50) { frames(); r.tick(30); cl.advance(30); }
    assert.equal(r.rebuilds() - n0, 2); assert.equal(cl.pending(), 0);
  } finally { g2.setTimeout = st; g2.clearTimeout = ct; }
});
test('M14 + M16 the fade that covers a scene change and a follow move lasts the move\'s 180 ms (Reduced 120), not the layer fade\'s 240', () => {
  for (const [lvl, want] of [['full', 180], ['reduced', 120]] as const) {
    const r = motionRig(lvl); r.start();
    r.eng.show(universeScene(u)); r.eng.centreOn(JITA, { ring: false });
    frames(); const t0 = r.now(); r.tick(1000 / 60);
    for (let n = 0; rafs.length && n < 100; n++) { frames(); r.tick(1000 / 60); }
    assert.ok(r.now() - t0 >= want && r.now() - t0 < want + 40, `${lvl}: ${r.now() - t0} ms`);
  }
});
test('M14 the landing ring starts after the landing\'s exact rebuild, as the fade\'s ring does', () => {
  const r = motionRig(); r.start();
  r.eng.centreOn(r.target(150, 300), { ring: true });
  let after = 0; hooks.rebuild = () => { r.tick(100); after = r.now(); };   // every rebuild now takes 100 ms of fake time
  let last = 0, n = 0, landed = false;
  try {
    while (rafs.length && n++ < 200) { const a = r.canvas.arcs; frames(); if (r.canvas.arcs > a) { last = r.now(); landed = true; } r.tick(1000 / 60); }
  } finally { hooks.rebuild = undefined; }
  assert.ok(landed);
  assert.ok(last >= after + 480 - 40, `the ring runs its 480 ms from after the rebuild (last ring frame ${last}, rebuild ended ${after})`);
});
test('M14 a widened cache with a longest side over 8192 device px is a cross-fade (dpr 10 here; the real check is the dpr 2 --perf rerun)', () => {
  const w = (globalThis as { window: { devicePixelRatio: number } }).window; w.devicePixelRatio = 10;
  try {
    const r = motionRig(); r.start(); r.canvas.attrs.set('data-probe', '1'); r.canvas.attrs.set('data-probe-rebuild-ms', '0');
    r.eng.centreOn(r.target(150, 300)); frames();
    assert.match(r.canvas.attrs.get('data-anim')!, /^\d+ fade 180 near=1 /);
  } finally { w.devicePixelRatio = 1; }
});

test('idle follow: a poll that repeats the follow mark requests no frame; a changed mark or state draws', () => {
  const t = make(); const base = { badges: new Map(), routes: [], userRoute: null, hover: -1 };
  const ov = (idx: number, state: 'online' | 'paused' | 'offline') => ({ ...base, follow: { idx, state } });
  t.eng.setOverlay(ov(JITA, 'online')); frames(); rafs = [];
  for (let n = 0; n < 10; n++) t.eng.setOverlay(ov(JITA, 'online'));   // ten polls of an unchanged location
  assert.equal(rafs.length, 0, 'no draw requested');
  t.eng.setOverlay(ov(JITA, 'paused')); assert.equal(rafs.length, 1, 'a changed state draws'); frames();
  t.eng.setOverlay(ov(JITA + 1, 'paused')); assert.equal(rafs.length, 1, 'another system draws');
});
test('M16 a resize (the legend bar of the first area layer) keeps a running layer fade to its full 240 ms; it still ends a scene fade', () => {
  for (const [src, keeps] of [['layer', true], ['scene', false]] as const) {
    const r = motionRig(); r.start(); r.canvas.attrs.set('data-probe', '1');
    if (src === 'layer') {
      const store = new LayerStore(u, () => 0);
      store.setLayer('a.b.c', { layerId: 'x', label: 'X', areas: { legend: 'L', scale: 'heat' as const, items: [{ id: 'a', scope: 'system' as const, ids: [30000142], value: 1 }] } });
      r.eng.setOverlay(new Visibility({ hidden: [], kinds: null, tags: null }).overlay(store, -1));
    } else r.eng.show(universeScene(u));
    frames(); r.tick(1000 / 60); frames();
    const t0 = r.now(); paneH = 488;
    try { for (const f of [...dprListeners]) f(); } finally { /* restored below */ }
    let n = 0; while (rafs.length && n++ < 100) { frames(); r.tick(1000 / 60); }
    paneH = 600; for (const f of [...dprListeners]) f();
    const span = r.now() - t0;
    if (keeps) assert.ok(span >= 240 - 40, `the layer fade lasts on after the resize (${span} ms)`); else assert.ok(span < 120, `a scene fade ends at once (${span} ms)`);
  }
});

test('idle follow: N polls that set the same region links request no frame; a changed link or length draws', () => {
  const t = make(); t.eng.setLinks([{ here: JITA, there: JITA + 1, len: 30 }]); frames(); rafs = [];
  for (let n = 0; n < 10; n++) t.eng.setLinks([{ here: JITA, there: JITA + 1, len: 30 }]);
  assert.equal(rafs.length, 0);
  t.eng.setLinks([{ here: JITA, there: JITA + 1, len: 40 }]); assert.equal(rafs.length, 1, 'a new length draws'); frames();
  t.eng.setLinks([]); assert.equal(rafs.length, 1, 'no links any more draws');
});
test('M16 a layer fade is kept over a resize only while the dpr is the same and the pane does not grow; a dpr change or a bigger pane ends it at once', () => {
  const w = (globalThis as { window: { devicePixelRatio: number } }).window;
  for (const [what, grow, dpr] of [['shrinks', 488, 1], ['grows', 700, 1], ['dpr change', 600, 2]] as const) {
    const r = motionRig(); r.start();
    const store = new LayerStore(u, () => 0);
    store.setLayer('a.b.c', { layerId: 'x', label: 'X', areas: { legend: 'L', scale: 'heat' as const, items: [{ id: 'a', scope: 'system' as const, ids: [30000142], value: 1 }] } });
    r.eng.setOverlay(new Visibility({ hidden: [], kinds: null, tags: null }).overlay(store, -1));
    frames(); r.tick(1000 / 60); frames();
    const t0 = r.now(); paneH = grow; w.devicePixelRatio = dpr;
    try { for (const f of [...dprListeners]) f(); let n = 0; while (rafs.length && n++ < 100) { frames(); r.tick(1000 / 60); } }
    finally { paneH = 600; w.devicePixelRatio = 1; for (const f of [...dprListeners]) f(); }
    const span = r.now() - t0;
    if (what === 'shrinks') assert.ok(span >= 200, `${what}: the fade goes on (${span} ms)`); else assert.ok(span < 120, `${what}: the fade ends at once (${span} ms)`);
  }
});
test('data-anim reports side=<longest side of the widened cache in device px>', () => {
  const r = motionRig(); r.start(); r.canvas.attrs.set('data-probe', '1'); r.canvas.attrs.set('data-probe-rebuild-ms', '0');
  r.eng.centreOn(r.target(150, 300));
  const m = /area=(\d+) side=(\d+) fading=0 src=move$/.exec(r.canvas.attrs.get('data-anim')!)!;
  assert.ok(m, 'format'); const side = Number(m[2]), area = Number(m[1]);
  assert.ok(side * side >= area && side > 800 && side < 2000, `side ${side}, area ${area}`);
});
test('a scene change plus a follow move: data-anim keeps its count and now says the move\'s 180 ms (Reduced 120)', () => {
  for (const [lvl, ms] of [['full', 180], ['reduced', 120]] as const) {
    const r = motionRig(lvl); r.start(); r.canvas.attrs.set('data-probe', '1');
    r.eng.show(universeScene(u));
    const first = r.canvas.attrs.get('data-anim')!; const n = first.split(' ')[0];
    assert.equal(first.split(' ')[2], lvl === 'full' ? '240' : '120');
    r.eng.centreOn(JITA, { ring: false });
    assert.match(r.canvas.attrs.get('data-anim')!, new RegExp(`^${n} fade ${ms} `));
  }
});
test('setLinks compares every field of a Link (a field added later is not ignored)', () => {
  const t = make(); const l = { here: JITA, there: JITA + 1, len: 30 }; t.eng.setLinks([l]); frames(); rafs = [];
  t.eng.setLinks([{ ...l, extra: 1 } as typeof l]); assert.equal(rafs.length, 1, 'a changed extra field draws');
});
