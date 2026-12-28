import { test } from 'node:test';
import assert from 'node:assert/strict';
import { step } from '../src/logic/input.js';
import type { InputState, PointerLite, InputAction } from '../src/logic/input.js';
import type { Rect } from '../src/logic/types.js';

const B: Rect = { x: 100, y: 200, width: 320, height: 180 };
const ctx = { bounds: B, locked: false };
const lockedCtx = { bounds: B, locked: true };
const S0: InputState = { drag: null, hover: false };
const ev = (type: PointerLite['type'], o: Partial<PointerLite> = {}): PointerLite => ({ type, button: 0, buttons: 0, screenX: 0, screenY: 0, ctrl: false, shift: false, alt: false, ...o });
const click = (o: Partial<PointerLite>, c = ctx): InputAction | null => step(S0, ev('down', { button: 0, buttons: 1, ...o }), c).action;
const rdown = (x: number, y: number, o: Partial<PointerLite> = {}): PointerLite => ev('down', { button: 2, buttons: 2, screenX: x, screenY: y, ...o });

test('left click focuses', () => {
  assert.deepEqual(click({}), { kind: 'focus' });
  assert.deepEqual(click({ alt: true }), { kind: 'focus' }); // Alt does nothing special
  assert.deepEqual(click({}, lockedCtx), { kind: 'focus' });
  assert.equal(step(S0, ev('down', { button: 0, buttons: 1 }), ctx).state.drag, null);
});

test('Ctrl+click minimizes (row 48)', () => {
  assert.deepEqual(click({ ctrl: true }), { kind: 'minimize' });
  assert.deepEqual(click({ ctrl: true, alt: true }), { kind: 'minimize' });
});

test('Ctrl+Shift+click focuses the last other client (row 49)', () => {
  assert.deepEqual(click({ ctrl: true, shift: true }), { kind: 'lastOther' });
  assert.deepEqual(click({ ctrl: true, shift: true, alt: true }), { kind: 'lastOther' });
});

test('Shift+click toggles skip (row 50)', () => {
  assert.deepEqual(click({ shift: true }), { kind: 'toggleSkip' });
  assert.deepEqual(click({ shift: true, alt: true }), { kind: 'toggleSkip' });
  assert.deepEqual(click({ shift: true }, lockedCtx), { kind: 'toggleSkip' });
});

test('middle button and a left up do nothing', () => {
  assert.equal(step(S0, ev('down', { button: 1, buttons: 4 }), ctx).action, null);
  assert.equal(step(S0, ev('up', { button: 0 }), ctx).action, null);
  assert.equal(step(S0, ev('up', { button: 1 }), ctx).action, null);
});

test('right-button drag moves the overlay and ends on release', () => {
  const a = step(S0, rdown(500, 500), ctx);
  assert.equal(a.action, null);
  assert.deepEqual(a.state.drag, { sx: 500, sy: 500, from: B });
  const b = step(a.state, ev('move', { buttons: 2, screenX: 510, screenY: 495 }), ctx);
  assert.deepEqual(b.action, { kind: 'move', to: { x: 110, y: 195, width: 320, height: 180 }, snap: true });
  assert.deepEqual(b.state.drag, a.state.drag); // the delta is from the start point each time
  const c = step(b.state, ev('move', { buttons: 2, screenX: 560, screenY: 600, shift: true }), { ...ctx, bounds: { ...B, x: 110, y: 195 } });
  assert.deepEqual(c.action, { kind: 'move', to: { x: 160, y: 300, width: 320, height: 180 }, snap: false });
  const d = step(c.state, ev('up', { button: 2, buttons: 0, screenX: 560, screenY: 600 }), ctx);
  assert.deepEqual(d.action, { kind: 'moveEnd' });
  assert.equal(d.state.drag, null);
  assert.equal(step(d.state, ev('move', { buttons: 0, screenX: 700, screenY: 700 }), ctx).action, null);
});

test('a move without a held right button is no drag', () => {
  assert.equal(step(S0, ev('move', { buttons: 0, screenX: 5, screenY: 5 }), ctx).action, null);
  assert.equal(step(S0, ev('move', { buttons: 2, screenX: 5, screenY: 5 }), ctx).action, null); // right held but no down seen
  assert.equal(step(S0, ev('move', { buttons: 1, screenX: 5, screenY: 5 }), ctx).action, null);
  const stale = step(S0, rdown(0, 0), ctx).state;
  const r = step(stale, ev('move', { buttons: 0, screenX: 40, screenY: 40 }), ctx);
  assert.deepEqual(r.action, { kind: 'moveEnd' });
  assert.equal(r.state.drag, null); // the missed up ends the stale drag
  assert.equal(step(r.state, ev('move', { buttons: 2, screenX: 50, screenY: 50 }), ctx).action, null);
  // other buttons held together with the right one still drag
  assert.equal(step(stale, ev('move', { buttons: 3, screenX: 40, screenY: 40 }), ctx).action?.kind, 'move');
});

test('wheel resizes by 1.1 and 1/1.1', () => {
  assert.deepEqual(step(S0, ev('wheel', { deltaY: -100 }), ctx).action, { kind: 'resize', factor: 1.1 });
  assert.deepEqual(step(S0, ev('wheel', { deltaY: 3 }), ctx).action, { kind: 'resize', factor: 1 / 1.1 });
  assert.equal(step(S0, ev('wheel', { deltaY: 0 }), ctx).action, null);
  assert.equal(step(S0, ev('wheel'), ctx).action, null);
  assert.equal(step(S0, ev('wheel', { deltaY: NaN }), ctx).action, null);
});

test('locked blocks move and resize but not focus', () => {
  assert.deepEqual(click({}, lockedCtx), { kind: 'focus' });
  assert.deepEqual(click({ ctrl: true }, lockedCtx), { kind: 'minimize' });
  assert.deepEqual(click({ ctrl: true, shift: true }, lockedCtx), { kind: 'lastOther' });
  assert.equal(step(S0, ev('wheel', { deltaY: -100 }), lockedCtx).action, null);
  assert.equal(step(S0, ev('wheel', { deltaY: 100 }), lockedCtx).action, null);
  const d = step(S0, rdown(10, 10), lockedCtx);
  assert.equal(d.state.drag, null);
  assert.equal(step(d.state, ev('move', { buttons: 2, screenX: 50, screenY: 50 }), lockedCtx).action, null);
  // locking in the middle of a drag stops the movement
  const mid = step(S0, rdown(10, 10), ctx).state;
  assert.equal(step(mid, ev('move', { buttons: 2, screenX: 50, screenY: 50 }), lockedCtx).action, null);
  assert.deepEqual(step(S0, ev('enter'), lockedCtx).action, { kind: 'hover', on: true });
});

test('enter and leave report hover', () => {
  const e = step(S0, ev('enter'), ctx);
  assert.deepEqual(e.action, { kind: 'hover', on: true });
  assert.equal(e.state.hover, true);
  const l = step(e.state, ev('leave'), ctx);
  assert.deepEqual(l.action, { kind: 'hover', on: false });
  assert.equal(l.state.hover, false);
});

test('step never aliases or mutates its input state', () => {
  const s: InputState = { drag: { sx: 1, sy: 2, from: { ...B } }, hover: true };
  const frozen = JSON.stringify(s);
  Object.freeze(s); Object.freeze(s.drag); Object.freeze(s.drag!.from);
  for (const e of [ev('move', { buttons: 2, screenX: 9, screenY: 9 }), ev('move'), ev('enter'), ev('leave'), ev('wheel', { deltaY: 1 }), ev('up', { button: 2 }), ev('down', { button: 0, buttons: 1 }), rdown(3, 3)]) {
    const r = step(s, e, ctx);
    assert.equal(JSON.stringify(s), frozen);
    if (r.state.drag !== null) { assert.notEqual(r.state.drag, s.drag); assert.notEqual(r.state.drag.from, s.drag!.from); }
    if (r.action?.kind === 'move') assert.notEqual(r.action.to, s.drag!.from);
  }
  const start = step(S0, rdown(1, 1), ctx);
  assert.notEqual(start.state.drag!.from, B); // a copy of the bounds
  assert.notEqual(start.state, S0);
});

test('a missed right up still ends the drag with moveEnd', () => {
  let r = step(S0, rdown(0, 0), ctx);
  r = step(r.state, ev('move', { buttons: 2, screenX: 40, screenY: 40 }), ctx);
  assert.equal(r.action?.kind, 'move');
  const l = step(r.state, ev('leave'), ctx);
  assert.deepEqual(l.action, { kind: 'moveEnd' }); // a leave that ends a drag reports moveEnd; hover is read from the state
  assert.equal(l.state.hover, false);
  assert.equal(l.state.drag, null);
  const e = step(l.state, ev('enter'), ctx);
  assert.deepEqual(e.action, { kind: 'hover', on: true });
  assert.equal(step(e.state, ev('move', { buttons: 0, screenX: 50, screenY: 50 }), ctx).action, null);
  // the up lands outside: the next move without the button ends the drag
  const m = step(step(S0, rdown(0, 0), ctx).state, ev('move', { buttons: 0, screenX: 9, screenY: 9 }), ctx);
  assert.deepEqual(m.action, { kind: 'moveEnd' });
  assert.equal(m.state.drag, null);
  // a second right down over a stale drag ends it and starts the new one
  const n = step(step(S0, rdown(0, 0), ctx).state, rdown(7, 7), ctx);
  assert.deepEqual(n.action, { kind: 'moveEnd' });
  assert.deepEqual(n.state.drag, { sx: 7, sy: 7, from: B });
});

test('down, up and move with a non-finite screen point are ignored; enter, leave and wheel are not', () => {
  const s = step(S0, rdown(1, 1), ctx).state;
  for (const bad of [NaN, Infinity, -Infinity]) {
    for (const t of ['down', 'move', 'up'] as const) {
      const r = step(s, ev(t, { button: 2, buttons: 2, screenX: bad, screenY: 3 }), ctx);
      assert.equal(r.action, null, t);
      assert.deepEqual(r.state, s);
    }
    assert.deepEqual(step(S0, ev('enter', { screenX: bad }), ctx), { state: { drag: null, hover: true }, action: { kind: 'hover', on: true } });
    assert.deepEqual(step({ drag: null, hover: true }, ev('leave', { screenX: bad }), ctx), { state: { drag: null, hover: false }, action: { kind: 'hover', on: false } });
    assert.deepEqual(step(S0, ev('wheel', { screenX: bad, deltaY: -1 }), ctx).action, { kind: 'resize', factor: 1.1 });
  }
});

test('a leave with the right button held keeps the drag', () => {
  let r = step({ drag: null, hover: true }, rdown(0, 0), ctx);
  const a = step(r.state, ev('move', { buttons: 2, screenX: 30, screenY: 30 }), ctx);
  assert.equal(a.action?.kind, 'move');
  const l = step(a.state, ev('leave', { buttons: 2, screenX: 31, screenY: 31 }), ctx);
  assert.equal(l.action, null);
  assert.equal(l.state.hover, false);
  assert.notEqual(l.state.drag, null);
  const b = step(l.state, ev('move', { buttons: 2, screenX: 60, screenY: 60 }), ctx);
  assert.deepEqual(b.action, { kind: 'move', to: { x: 160, y: 260, width: 320, height: 180 }, snap: true });
  const e = step(b.state, ev('enter', { buttons: 2 }), ctx);
  assert.equal(e.state.hover, true);
  assert.deepEqual(e.state.drag, b.state.drag);
  assert.deepEqual(step(e.state, ev('up', { button: 2, buttons: 0, screenX: 60, screenY: 60 }), ctx).action, { kind: 'moveEnd' });
  // button not held: the leave ends the drag
  const d = step(l.state, ev('leave', { buttons: 0 }), ctx);
  assert.deepEqual(d.action, { kind: 'moveEnd' });
  assert.equal(d.state.drag, null);
  assert.equal(d.state.hover, false);
  // an up missed while the button was held on a leave: the next move without the button ends it
  assert.deepEqual(step(l.state, ev('move', { buttons: 0, screenX: 5, screenY: 5 }), ctx).action, { kind: 'moveEnd' });
  assert.equal(step(S0, ev('leave', { buttons: 2 }), ctx).action?.kind, 'hover'); // no drag: plain hover action
});

test('Shift+right click under 4 DIP of movement gives select (row 41)', () => {
  const a = step(S0, rdown(500, 500, { shift: true }), ctx);
  assert.equal(a.action, null);
  const b = step(a.state, ev('move', { buttons: 2, shift: true, screenX: 503, screenY: 504 }), ctx); // 5 DIP away (3-4-5)
  assert.deepEqual(b.action, { kind: 'move', to: { x: 103, y: 204, width: 320, height: 180 }, snap: false });
  const c = step(a.state, ev('move', { buttons: 2, shift: true, screenX: 502, screenY: 503 }), ctx); // 3.6 DIP: still held back
  assert.equal(c.action, null);
  const d = step(c.state, ev('up', { button: 2, buttons: 0, shift: true, screenX: 502, screenY: 503 }), ctx);
  assert.deepEqual(d.action, { kind: 'select' });
  assert.equal(d.state.drag, null);
  const e = step(a.state, ev('move', { buttons: 2, shift: true, screenX: 504, screenY: 500 }), ctx); // exactly 4 DIP is still a click
  assert.equal(e.action, null);
  assert.deepEqual(step(e.state, ev('up', { button: 2, buttons: 0, screenX: 504, screenY: 500 }), ctx).action, { kind: 'select' });
});

test('a Shift drag past 4 DIP still moves without snap and ends with moveEnd, never select', () => {
  let r = step(S0, rdown(500, 500, { shift: true }), ctx);
  r = step(r.state, ev('move', { buttons: 2, shift: true, screenX: 520, screenY: 500 }), ctx);
  assert.deepEqual(r.action, { kind: 'move', to: { x: 120, y: 200, width: 320, height: 180 }, snap: false });
  r = step(r.state, ev('move', { buttons: 2, shift: true, screenX: 501, screenY: 500 }), ctx); // back near the start: the gesture is already a drag
  assert.deepEqual(r.action, { kind: 'move', to: { x: 101, y: 200, width: 320, height: 180 }, snap: false });
  r = step(r.state, ev('up', { button: 2, buttons: 0, screenX: 501, screenY: 500 }), ctx);
  assert.deepEqual(r.action, { kind: 'moveEnd' });
});

test('a plain right click and a right click without Shift never give select; a locked profile ignores Shift+right click', () => {
  const a = step(S0, rdown(500, 500), ctx);
  assert.deepEqual(step(a.state, ev('up', { button: 2, buttons: 0 }), ctx).action, { kind: 'moveEnd' });
  const l = step(S0, rdown(500, 500, { shift: true }), lockedCtx);
  assert.equal(step(l.state, ev('up', { button: 2, buttons: 0, shift: true }), lockedCtx).action, null);
});
