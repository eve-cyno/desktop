// Move mode and the drag loop of the main page: the Move overlay button, click-through off and on, the rect from the pointer
// positions the overlay posts, the rate cap of setBounds (one in flight, at most one per 33 ms), the stale and idle timers, the end that
// saves the display and the corner, and the display a saved spot falls back to. The Opacity control and the Overlay window fields.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DisplayInfo, Rect } from '@eve-cyno/plugin-api';
import { placeOverlay } from '../src/logic/geometry.js';
import { startMain, type MainApp } from '../src/pages/mainapp.js';
import { asDoc, FDoc, FEl } from './fakedom.js';
import { AppClock, FakeChannel, MainFake, settle } from './mainhost.js';

interface Rig { f: MainFake; doc: FDoc; root: FEl; ch: FakeChannel; clk: AppClock; app: MainApp }
async function boot(setup?: (f: MainFake) => void, o: { noOverlays?: boolean } = {}): Promise<Rig> {
  const f = new MainFake();
  setup?.(f);
  const doc = new FDoc(), root = doc.createElement('div');
  root.setAttribute('class', 'ab-pg'); root.setAttribute('data-t', 'page');
  const ch = new FakeChannel(), clk = new AppClock();
  f.stamp = clk.now;
  const host = f.host();
  if (o.noOverlays) delete host.overlays;
  const app = await startMain({ host, doc: asDoc(doc), root: root as never, channel: ch, timers: clk, now: clk.now });
  await settle();
  return { f, doc, root, ch, clk, app };
}
const one = (root: FEl, t: string): FEl => { const x = root.querySelectorAll(`[data-t="${t}"]`)[0]; assert.ok(x, t); return x; };
const drag = (phase: 'start' | 'move' | 'end', sx: number, sy: number, what: 'move' | 'width' = 'move'): unknown => ({ t: 'drag', phase, what, sx, sy });
const moves = (ch: FakeChannel): unknown[] => ch.ofType('move');
const seed = (v: Record<string, unknown>) => (f: MainFake): void => { f.storage.data.set('settings', JSON.stringify({ v: 2, ...v })); };
/** The default rect: top left of the 1920x1040 work area, 24 and 96 px in, 520 wide, the first height guess of 120. */
const R0: Rect = { x: 24, y: 96, width: 520, height: 120 };
const D1: DisplayInfo = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1, primary: true };
const D2: DisplayInfo = { id: 2, bounds: { x: 1920, y: 0, width: 2560, height: 1440 }, workArea: { x: 1920, y: 0, width: 2560, height: 1400 }, scaleFactor: 1, primary: false };

async function moveOn(r: Rig): Promise<void> { one(r.root, 'move-overlay').fire('click'); await settle(); }
const lastBounds = (f: MainFake): Rect | undefined => f.boundsSet().at(-1);

test('Move overlay: overlays.update with clickThrough false comes first, then move on with the grip on the free edge; again ends it', async () => {
  const r = await boot();
  await moveOn(r);
  assert.deepEqual(r.f.clickThrough(), [false]);
  assert.deepEqual(moves(r.ch), [{ t: 'move', on: true, grip: 'right' }], 'top left: the width grip is on the right edge');
  const b = one(r.root, 'move-overlay');
  assert.equal(b.getAttribute('aria-pressed'), 'true');
  assert.equal(b.textContent, 'Done moving');
  b.fire('click'); await settle();
  assert.deepEqual(r.f.clickThrough(), [false, true]);
  assert.deepEqual(moves(r.ch).at(-1), { t: 'move', on: false, grip: 'right' });
  assert.equal(b.getAttribute('aria-pressed'), 'false');
  assert.equal(b.textContent, 'Move overlay');
});

test('a top-right anchor puts the grip on the left edge', async () => {
  const r = await boot(seed({ anchor: 'tr' }));
  await moveOn(r);
  assert.deepEqual(moves(r.ch), [{ t: 'move', on: true, grip: 'left' }]);
});

test('a failed clickThrough update leaves move mode off: no move message, the button not pressed', async () => {
  const r = await boot((f) => { f.failClickThrough = true; });
  await moveOn(r);
  assert.deepEqual(moves(r.ch), []);
  assert.equal(one(r.root, 'move-overlay').getAttribute('aria-pressed'), 'false');
  r.ch.say(drag('start', 100, 150)); r.ch.say(drag('move', 200, 150)); await settle(); r.clk.advance(100); await settle();
  assert.equal(r.f.boundsSet().length, 0, 'a drag outside move mode moves nothing');
});

test('setBounds calls coalesce: never two in flight, the latest want wins', async () => {
  const r = await boot();
  await moveOn(r);
  r.f.holdBounds = true;
  r.ch.say(drag('start', 100, 150)); r.ch.say(drag('move', 110, 150)); await settle();
  assert.deepEqual(r.f.boundsSet(), [{ ...R0, x: 34 }]);
  for (const dx of [20, 30, 40]) { r.clk.advance(40); r.ch.say(drag('move', 100 + dx, 150)); await settle(); }
  r.clk.advance(40); await settle();
  assert.equal(r.f.boundsSet().length, 1, 'nothing queues behind the call in flight');
  r.f.releaseBounds(); await settle();
  assert.deepEqual(r.f.boundsSet().slice(1), [{ ...R0, x: 64 }], 'only the newest want is sent');
  r.f.releaseBounds(); await settle();
  assert.equal(r.f.maxInFlight, 1);
});

test('rate: a 1 s drag with a move every 4 ms makes at most 31 setBounds in any 1000 ms, 32 in all, and 1 displays() call', async () => {
  const r = await boot();
  await moveOn(r);
  const d0 = r.f.displaysCalls, b0 = r.f.boundsAt.length;
  r.ch.say(drag('start', 100, 150));
  for (let i = 0; i < 250; i++) { r.ch.say(drag('move', 100 + i, 150 + (i % 7))); await settle(); r.clk.advance(4); }
  r.ch.say(drag('end', 100 + 249, 150 + (249 % 7))); await settle();
  const at = r.f.boundsAt.slice(b0);
  assert.equal(at.length, 32, `sends: ${at.join(',')}`);
  for (const t of at) assert.ok(at.filter((u) => u >= t && u < t + 1000).length <= 31, `window from ${t}`);
  assert.equal(r.f.displaysCalls - d0, 1, 'one displays() read for the whole drag, its end included');
  assert.deepEqual(lastBounds(r.f), { ...R0, x: 24 + 249, y: 96 + (249 % 7) }, 'the last call carries the last want');
});

test('an onMoved during the drag reads the displays once more and does not place the overlay', async () => {
  const r = await boot();
  await moveOn(r);
  const d0 = r.f.displaysCalls;
  r.ch.say(drag('start', 100, 150)); await settle();
  const n = r.f.boundsSet().length;
  r.f.movedHandler!({ id: 7, bounds: R0 }); await settle();
  assert.equal(r.f.displaysCalls - d0, 2);
  assert.equal(r.f.boundsSet().length, n, 'no place() during the drag');
});

test('the end saves the display, the corner and the offsets in one patch; placing from them gives the same rect', async () => {
  const r = await boot();
  await moveOn(r);
  r.ch.say(drag('start', 100, 150)); r.ch.say(drag('move', 1300, 300)); await settle();
  const w0 = r.f.storage.sets().filter((s) => s.key === 'settings').length;
  r.ch.say(drag('end', 1300, 300)); await settle();
  const want = { x: 1224, y: 246, width: 520, height: 120 };
  assert.deepEqual(lastBounds(r.f), want);
  const s = r.app.store.settings();
  assert.deepEqual({ display: s.display, anchor: s.anchor, offsetX: s.offsetX, offsetY: s.offsetY, widthPx: s.widthPx },
    { display: { id: 1, x: 0, y: 0, width: 1920, height: 1080 }, anchor: 'tr', offsetX: 176, offsetY: 246, widthPx: 520 });
  assert.equal(r.f.storage.sets().filter((x) => x.key === 'settings').length - w0, 1, 'one patch');
  assert.deepEqual(placeOverlay(s, 120, D1.workArea), want);
  assert.deepEqual(moves(r.ch).at(-1), { t: 'move', on: true, grip: 'left' }, 'the new corner moves the grip to the new free edge');
});

test('a drag never leaves the work area of the display under the pointer', async () => {
  const r = await boot();
  await moveOn(r);
  r.ch.say(drag('start', 100, 150)); r.ch.say(drag('move', 1900, 1070)); await settle();
  assert.deepEqual(lastBounds(r.f), { x: 1400, y: 920, width: 520, height: 120 });
});

test('a size message during the drag is held; a width drag uses its height; the right grip keeps the left edge, 340 to 560', async () => {
  const r = await boot();
  await moveOn(r);
  r.ch.say(drag('start', 544, 150, 'width')); await settle();
  const n = r.f.boundsSet().length;
  r.ch.say({ t: 'size', height: 200 }); await settle();
  assert.equal(r.f.boundsSet().length, n, 'no place() on a size during the drag');
  r.ch.say(drag('move', 504, 150, 'width')); await settle();
  assert.deepEqual(lastBounds(r.f), { x: 24, y: 96, width: 480, height: 200 });
  r.clk.advance(40); r.ch.say(drag('move', 900, 150, 'width')); await settle();
  assert.deepEqual(lastBounds(r.f), { x: 24, y: 96, width: 560, height: 200 }, 'at most 560');
  r.clk.advance(40); r.ch.say(drag('move', 100, 150, 'width')); await settle();
  assert.deepEqual(lastBounds(r.f), { x: 24, y: 96, width: 340, height: 200 }, 'at least 340');
  r.ch.say(drag('end', 100, 150, 'width')); await settle();
  assert.equal(r.app.store.settings().widthPx, 340);
  assert.deepEqual(lastBounds(r.f), { x: 24, y: 96, width: 340, height: 200 });
});

test('the left grip (top-right corner) keeps the right edge', async () => {
  const r = await boot(seed({ anchor: 'tr' }));
  await moveOn(r);
  r.ch.say(drag('start', 1376, 150, 'width')); r.ch.say(drag('move', 1316, 150, 'width')); await settle();
  assert.deepEqual(lastBounds(r.f), { x: 1336, y: 96, width: 560, height: 120 });
});

test('stale: a move with no start starts a drag at that point, its first setBounds is the last rect set', async () => {
  const r = await boot();
  await moveOn(r);
  r.ch.say(drag('move', 700, 700)); await settle();
  assert.deepEqual(lastBounds(r.f), R0);
  r.clk.advance(40); r.ch.say(drag('move', 710, 710)); await settle();
  assert.deepEqual(lastBounds(r.f), { ...R0, x: 34, y: 106 });
});

test('stale: no end at 9.9 s of silence, the end at 10 s', async () => {
  const r = await boot();
  await moveOn(r);
  r.ch.say(drag('start', 100, 150)); r.ch.say(drag('move', 500, 300)); await settle();
  r.clk.advance(9_900); await settle();
  assert.equal(r.app.store.settings().display, null, 'still dragging');
  r.clk.advance(100); await settle();
  assert.deepEqual(r.app.store.settings().display, { id: 1, x: 0, y: 0, width: 1920, height: 1080 });
  assert.equal(r.app.store.settings().anchor, 'tl');
});

test('stale: a move every 5 s for 30 s keeps the drag alive', async () => {
  const r = await boot();
  await moveOn(r);
  r.ch.say(drag('start', 100, 150));
  for (let t = 0; t <= 30_000; t += 5_000) { r.ch.say(drag('move', 100 + t / 100, 150)); await settle(); r.clk.advance(5_000); await settle(); if (t < 30_000) assert.equal(r.app.store.settings().display, null, `alive at ${t}`); }
  assert.deepEqual(lastBounds(r.f), { ...R0, x: 324 });
});

test('idle: 60 s with no drag message ends move mode with clickThrough true', async () => {
  const r = await boot();
  await moveOn(r);
  r.clk.advance(59_999); await settle();
  assert.deepEqual(r.f.clickThrough(), [false]);
  r.clk.advance(1); await settle();
  assert.deepEqual(r.f.clickThrough(), [false, true]);
  assert.deepEqual(moves(r.ch).at(-1), { t: 'move', on: false, grip: 'right' });
  assert.equal(one(r.root, 'move-overlay').getAttribute('aria-pressed'), 'false');
});

test('Done ends move mode', async () => {
  const r = await boot();
  await moveOn(r);
  r.ch.say({ t: 'done' }); await settle();
  assert.deepEqual(r.f.clickThrough(), [false, true]);
  assert.deepEqual(moves(r.ch).at(-1), { t: 'move', on: false, grip: 'right' });
});

test('Done during a drag ends the drag (saved) and the mode', async () => {
  const r = await boot();
  await moveOn(r);
  r.ch.say(drag('start', 100, 150)); r.ch.say(drag('move', 1300, 300)); await settle();
  r.ch.say({ t: 'done' }); await settle();
  assert.equal(r.app.store.settings().anchor, 'tr');
  assert.deepEqual(r.f.clickThrough(), [false, true]);
});

test('hiding the overlay ends move mode and disables the button', async () => {
  const r = await boot();
  await moveOn(r);
  const v = one(r.root, 'toggle-visible');
  v.checked = false; v.fire('change'); await settle();
  assert.deepEqual(r.f.clickThrough(), [false, true]);
  assert.deepEqual(moves(r.ch).at(-1), { t: 'move', on: false, grip: 'right' });
  assert.equal(one(r.root, 'move-overlay').disabled, true);
});

test('the overlay closed ends move mode (no update to a closed window) and disables the button', async () => {
  const r = await boot();
  await moveOn(r);
  r.f.closedHandler!({ id: 7, reason: 'closed' }); await settle();
  assert.deepEqual(r.f.clickThrough(), [false]);
  assert.deepEqual(moves(r.ch).at(-1), { t: 'move', on: false, grip: 'right' });
  assert.equal(one(r.root, 'move-overlay').disabled, true);
});

test('a drop on display 2 stores its id and bounds; with display 2 gone the next place() goes to the primary, settings unchanged', async () => {
  const r = await boot((f) => { f.displayList = [D1, D2]; });
  await moveOn(r);
  r.ch.say(drag('start', 100, 150)); r.ch.say(drag('move', 3500, 700)); await settle();
  assert.deepEqual(lastBounds(r.f), { x: 3424, y: 646, width: 520, height: 120 });
  r.ch.say(drag('end', 3500, 700)); await settle();
  const s = r.app.store.settings();
  assert.deepEqual(s.display, { id: 2, x: 1920, y: 0, width: 2560, height: 1440 });
  assert.deepEqual({ anchor: s.anchor, offsetX: s.offsetX, offsetY: s.offsetY }, { anchor: 'br', offsetX: 536, offsetY: 634 });
  r.f.displayList = [D1];
  r.ch.say({ t: 'size', height: 130 }); await settle();
  assert.deepEqual(lastBounds(r.f), placeOverlay(s, 130, D1.workArea));
  assert.deepEqual(lastBounds(r.f), { x: 864, y: 276, width: 520, height: 130 });
  assert.equal(r.app.store.settings(), s, 'the settings are not touched');
  r.f.displayList = [D2, D1];
  r.ch.say({ t: 'size', height: 120 }); await settle();
  assert.deepEqual(lastBounds(r.f), { x: 3424, y: 646, width: 520, height: 120 }, 'display 2 back: the spot is on it again');
});

test('Opacity: the range sets the setting and the config carries it; its readout follows', async () => {
  const r = await boot();
  const rng = one(r.root, 'opacity');
  assert.equal(rng.value, '100');
  assert.equal(one(r.root, 'opacity-val').textContent, '100 %');
  rng.value = '60'; rng.fire('input'); await settle();
  assert.equal(r.app.store.settings().opacity, 60);
  assert.equal(r.ch.ofType('config').at(-1)!['opacity'], 60);
  assert.equal(one(r.root, 'opacity-val').textContent, '60 %');
});

test('Overlay window is the first section: Visible, Position, Offset, Move, Size, Opacity, Density; the board\'s two controls; no Display or Reset element', async () => {
  const r = await boot();
  const secs = r.root.querySelectorAll('.ab-sec');
  assert.deepEqual(secs.map((s) => s.querySelectorAll('.ab-h')[0]?.textContent), ['Overlay window', 'Your run', 'Rooms', 'Current room', 'About the numbers', 'Abyss community']);
  const labels = secs[0]!.querySelectorAll('.ab-lbl').map((l) => l.firstChild?.textContent);
  assert.deepEqual(labels, ['Visible', 'Position', 'Offset', 'Move', 'Size', 'Opacity', 'Density']);
  const b = one(r.root, 'move-overlay');
  assert.deepEqual([b.tag, b.getAttribute('class'), b.getAttribute('type'), b.getAttribute('aria-pressed'), b.textContent, b.disabled],
    ['button', 'ab-btn', 'button', 'false', 'Move overlay', false]);
  const rng = one(r.root, 'opacity');
  assert.deepEqual(['class', 'type', 'min', 'max', 'step', 'aria-label'].map((a) => rng.getAttribute(a)), ['ab-rng', 'range', '20', '100', '1', 'Opacity']);
  assert.equal(one(r.root, 'opacity-val').getAttribute('class'), 'ab-unit');
  const help = secs[0]!.querySelectorAll('.ab-help').map((h) => h.textContent);
  assert.ok(help.includes('Drag the overlay where you want it, on any screen. Done, or this button again, ends it.'));
  assert.ok(help.includes('20 to 100 %. The panel background lets the game show through; text, bars and borders stay solid.'));
  for (const t of ['display', 'reset-position', 'reset-overlay']) assert.equal(r.root.querySelectorAll(`[data-t="${t}"]`).length, 0, t);
});

test('the Move button is disabled while the overlay is hidden or not available', async () => {
  const hidden = await boot(seed({ visible: false }));
  assert.equal(one(hidden.root, 'move-overlay').disabled, true);
  one(hidden.root, 'move-overlay').fire('click'); await settle();
  assert.deepEqual(hidden.f.clickThrough(), []);
  const none = await boot(undefined, { noOverlays: true });
  assert.equal(one(none.root, 'move-overlay').disabled, true);
});

// ---- the click-through restore, hello in move mode, a stale place(), the newest height -----------------------------------

const MOVE_ERR = 'The overlay did not respond. Press the button again to retry.';
const MOVE_HELP = 'Drag the overlay where you want it, on any screen. Done, or this button again, ends it.';
const moveHelp = (root: FEl): FEl => { const l = root.querySelectorAll('.ab-lbl').find((x) => x.firstChild?.textContent === 'Move'); const h = l?.querySelectorAll('.ab-help')[0]; assert.ok(h); return h; };
async function run(r: Rig, ms: number): Promise<void> { for (let t = 0; t < ms; t += 250) { r.clk.advance(250); await settle(); } }

test('a failed first clickThrough restore is retried with a backoff and then succeeds; no error line', async () => {
  const r = await boot();
  await moveOn(r);
  r.f.clickThroughFails = 1;
  r.ch.say({ t: 'done' }); await settle();
  assert.deepEqual(r.f.clickThrough(), [false, true], 'the first restore went out and failed');
  await run(r, 1000);
  assert.deepEqual(r.f.clickThrough(), [false, true, true], 'the retry went out and worked');
  assert.equal(moveHelp(r.root).textContent, MOVE_HELP);
  assert.equal(one(r.root, 'move-overlay').textContent, 'Move overlay');
});

test('a permanent restore failure shows the error, keeps Done moving, and the button retries', async () => {
  const r = await boot();
  await moveOn(r);
  r.f.clickThroughFails = 99;
  r.ch.say({ t: 'done' }); await settle();
  await run(r, 10_000);
  assert.equal(r.f.clickThrough().length, 5, 'one try and three retries after the start call');
  assert.equal(moveHelp(r.root).textContent, MOVE_ERR);
  assert.equal(one(r.root, 'move-overlay').textContent, 'Done moving');
  assert.equal(one(r.root, 'move-overlay').getAttribute('aria-pressed'), 'true');
  r.f.clickThroughFails = 0;
  one(r.root, 'move-overlay').fire('click'); await settle();
  assert.equal(r.f.clickThrough().at(-1), true);
  assert.equal(r.f.clickThrough().length, 6);
  assert.equal(moveHelp(r.root).textContent, MOVE_HELP);
  assert.equal(one(r.root, 'move-overlay').textContent, 'Move overlay');
});

test('a setBounds that never settles does not block the click-through restore (Done and the idle end)', async () => {
  const r = await boot();
  await moveOn(r);
  r.f.holdBounds = true;
  r.ch.say(drag('start', R0.x + 50, 100)); r.ch.say(drag('move', R0.x + 40, 100)); await settle();
  assert.equal(r.f.inFlight, 1);
  r.ch.say({ t: 'done' }); await settle();
  await run(r, 6_000);
  assert.deepEqual(r.f.clickThrough(), [false, true]);
  assert.equal(one(r.root, 'move-overlay').textContent, 'Move overlay');
  assert.deepEqual((moves(r.ch).at(-1) as { on: boolean }).on, false);
});

test('hello during move mode posts move on again', async () => {
  const r = await boot();
  await moveOn(r);
  const n = moves(r.ch).length;
  r.ch.say({ t: 'hello' }); await settle();
  assert.equal(moves(r.ch).length, n + 1);
  assert.equal((moves(r.ch).at(-1) as { on: boolean }).on, true);
  r.ch.say({ t: 'done' }); await settle();
  const m = moves(r.ch).length;
  r.ch.say({ t: 'hello' }); await settle();
  assert.equal(moves(r.ch).length, m, 'no move message outside move mode');
});

test('a place() started just before a drag does not set the old rect once the drag has begun', async () => {
  const r = await boot();
  await moveOn(r);
  const n = r.f.boundsSet().length;
  r.ch.say({ t: 'size', height: 200 });
  r.ch.say(drag('start', R0.x + 10, R0.y + 10)); await settle();
  assert.equal(r.f.boundsSet().length, n, 'no setBounds from the place() that began before the drag');
});

test('the newest content height is used by a move drag too', async () => {
  const r = await boot();
  await moveOn(r);
  r.ch.say(drag('start', R0.x + 50, 150)); await settle();
  r.ch.say({ t: 'size', height: 200 }); await settle();
  r.ch.say(drag('move', R0.x + 40, 150)); await settle();
  assert.deepEqual(lastBounds(r.f), { ...R0, x: R0.x - 10, height: 200 });
});

test('a failed clickThrough false shows the error line; the next press works and clears it', async () => {
  const r = await boot((f) => { f.failClickThrough = true; });
  await moveOn(r);
  assert.equal(moveHelp(r.root).textContent, MOVE_ERR);
  assert.equal(one(r.root, 'move-overlay').textContent, 'Move overlay');
  await moveOn(r);
  assert.equal(moveHelp(r.root).textContent, MOVE_HELP);
  assert.equal(one(r.root, 'move-overlay').textContent, 'Done moving');
});

test('pressing the button while Done waits for a held setBounds does not start move mode again', async () => {
  const r = await boot();
  await moveOn(r);
  r.f.holdBounds = true;
  r.ch.say(drag('start', R0.x + 50, 100)); r.ch.say(drag('move', R0.x + 40, 100)); await settle();
  one(r.root, 'move-overlay').fire('click'); await settle();
  one(r.root, 'move-overlay').fire('click'); await settle();
  await run(r, 6_000);
  assert.deepEqual(r.f.clickThrough(), [false, true], 'no second clickThrough false');
  assert.equal((moves(r.ch).at(-1) as { on: boolean }).on, false);
  assert.equal(one(r.root, 'move-overlay').textContent, 'Move overlay');
});

test('the overlay closing clears the click-through error line', async () => {
  const r = await boot((f) => { f.failClickThrough = true; });
  await moveOn(r);
  assert.equal(moveHelp(r.root).textContent, MOVE_ERR);
  r.f.closedHandler!({ id: 7, reason: 'closed' }); await settle();
  assert.equal(moveHelp(r.root).textContent, MOVE_HELP);
  assert.equal(one(r.root, 'move-overlay').textContent, 'Move overlay');
});
