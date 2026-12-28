// Pointer input mapping: a pure state machine over the host's thumbnail.pointer events. No I/O, no input mutation.
// button: 0 left, 1 middle, 2 right. buttons bits: 1 left, 2 right, 4 middle.
import type { Rect } from './types.js';

export type PointerLite = { type: 'down' | 'up' | 'move' | 'enter' | 'leave' | 'wheel'; button: number; buttons: number; screenX: number; screenY: number; ctrl: boolean; shift: boolean; alt: boolean; deltaY?: number };
// `hold`: a Shift+right press that has not passed SELECT_DIP yet; a release while it holds is a `select`, a move past it turns it into the old Shift drag.
export type InputState = { drag: { sx: number; sy: number; from: Rect; hold?: true } | null; hover: boolean };
export type InputAction = { kind: 'focus' } | { kind: 'minimize' } | { kind: 'lastOther' } | { kind: 'toggleSkip' } | { kind: 'move'; to: Rect; snap: boolean } | { kind: 'moveEnd' } | { kind: 'resize'; factor: number } | { kind: 'hover'; on: boolean } | { kind: 'select' };

const WHEEL_STEP = 1.1;
/** A Shift+right gesture that moves at most this many DIP is a click (selection toggle), not a drag. */
export const SELECT_DIP = 4;
const copyRect = (r: Rect): Rect => ({ x: r.x, y: r.y, width: r.width, height: r.height });
const copy = (s: InputState): InputState => ({ drag: s.drag === null ? null : { sx: s.drag.sx, sy: s.drag.sy, from: copyRect(s.drag.from), ...(s.drag.hold ? { hold: true as const } : {}) }, hover: s.hover });

/** Contract for the page: read `state.hover` after EVERY step (a leave can end a drag and then the action is `moveEnd`, not `hover`), and post `placed`
 *  only if a `move` action was seen since the drag started (a plain right click gives down, then moveEnd, with no move).
 *  Left click: Ctrl+Shift -> lastOther, Ctrl -> minimize, Shift -> toggleSkip, else focus (Alt changes nothing).
 *  Shift+right press and release within SELECT_DIP gives `select` (no move is sent meanwhile); past it the gesture is the Shift drag, for good.
 *  Right down starts a drag unless locked; a right-button `move` moves, right `up` ends (so does a missed up: a `leave`, a move without the button, a new right down). Wheel resizes unless locked. */
export function step(s: InputState, e: PointerLite, ctx: { bounds: Rect; locked: boolean }): { state: InputState; action: InputAction | null } {
  const state = copy(s);
  if ((e.type === 'down' || e.type === 'up' || e.type === 'move') && (!Number.isFinite(e.screenX) || !Number.isFinite(e.screenY))) return { state, action: null };
  switch (e.type) {
    case 'enter': state.hover = true; return { state, action: { kind: 'hover', on: true } };
    case 'leave': {
      // With the right button still held (the cursor got ahead of a moving window) the drag goes on: only hover changes, no action.
      // With it released, a drag ends with moveEnd (so the position is saved); hover is then read from state.hover.
      state.hover = false;
      if ((e.buttons & 2) !== 0 && state.drag !== null) return { state, action: null };
      const was = state.drag !== null;
      state.drag = null;
      return { state, action: was ? { kind: 'moveEnd' } : { kind: 'hover', on: false } };
    }
    case 'down':
      if (e.button === 0) return { state, action: e.ctrl && e.shift ? { kind: 'lastOther' } : e.ctrl ? { kind: 'minimize' } : e.shift ? { kind: 'toggleSkip' } : { kind: 'focus' } };
      if (e.button === 2) {
        const stale = state.drag !== null; // a missed up: end the old drag, start the new one
        state.drag = ctx.locked ? null : { sx: e.screenX, sy: e.screenY, from: copyRect(ctx.bounds), ...(e.shift ? { hold: true as const } : {}) };
        return { state, action: stale ? { kind: 'moveEnd' } : null };
      }
      return { state, action: null };
    case 'move': {
      if ((e.buttons & 2) === 0) { // right button not held: the up was missed, end the drag
        const was = state.drag !== null;
        state.drag = null;
        return { state, action: was ? { kind: 'moveEnd' } : null };
      }
      if (state.drag === null || ctx.locked) return { state, action: null };
      if (state.drag.hold) {
        if (Math.hypot(e.screenX - state.drag.sx, e.screenY - state.drag.sy) <= SELECT_DIP) return { state, action: null };
        delete state.drag.hold;
      }
      const f = state.drag.from;
      const to = { x: Math.round(f.x + e.screenX - state.drag.sx), y: Math.round(f.y + e.screenY - state.drag.sy), width: f.width, height: f.height };
      return { state, action: { kind: 'move', to, snap: !e.shift } };
    }
    case 'up': {
      if (e.button !== 2) return { state, action: null };
      const was = state.drag !== null, click = state.drag?.hold === true;
      state.drag = null;
      return { state, action: click ? { kind: 'select' } : was ? { kind: 'moveEnd' } : null };
    }
    case 'wheel': {
      const dy = e.deltaY;
      if (ctx.locked || typeof dy !== 'number' || !Number.isFinite(dy) || dy === 0) return { state, action: null }; // locked, 0, NaN or missing
      return { state, action: { kind: 'resize', factor: dy < 0 ? WHEEL_STEP : 1 / WHEEL_STEP } };
    }
    default: return { state, action: null };
  }
}
