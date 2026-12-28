// placeFloat for a float that holds a pane or a popover (board-implant-sets-2026-11-10, header): the side is chosen once per open, --h is the room of a float that fits on neither side, the
// scroll positions of the children survive the --h round trip, and a float with no pane is placed as before (test/gui/rowmenu.test.ts keeps pinning that with 400/300/170).
// The fake DOM has no layout: the float's box is computed here from its natural height and its --h, which is how the browser's max-height works.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { clearStyle, el, placeFloat, setStyle, STYLE_PROPS } from '../src/pages/dom.js';
import { makeDom, resetRecord, type FakeNode } from './fakedom.js';
import { asDoc } from './gui/railrig.js';

const proto = FakeNodeProto();
function FakeNodeProto(): { getBoundingClientRect(): unknown } {
  const { doc } = makeDom();
  return Object.getPrototypeOf(doc.createElement('div')) as { getBoundingClientRect(): unknown };
}
const real = proto.getBoundingClientRect;
const box = (left: number, top: number, w: number, h: number) => ({ x: left, y: top, left, top, width: w, height: h, right: left + w, bottom: top + h });

interface Scene { host: FakeNode; anchor: FakeNode; float: FakeNode; menu: FakeNode; pane: FakeNode; natural: { h: number; minContent: number }; anchorBox: { top: number; bottom: number }; hostBox: { w: number; h: number }; status: { top: number } | null }

/** A window 1280 x 800 with a 1 px border (clientTop and clientLeft), an optional status line, an anchor and a float holding a menu and a pane. */
function scene(o: { natural: number; anchorTop: number; hostH?: number; minContent?: number; status?: number | null; pane?: boolean; statusClass?: string }): Scene {
  const { doc, root } = makeDom();
  const host = root; host.clientTop = 1; host.clientLeft = 1;
  const anchor = doc.createElement('button'); host.appendChild(anchor);
  const d = asDoc(doc);
  const menu = el(d, 'div', { cls: 'fm-menu' }) as unknown as FakeNode;
  const pane = el(d, 'div', { cls: 'fm-imppane' }) as unknown as FakeNode;
  const float = el(d, 'div', { cls: 'fm-float' }, menu as unknown as Node, ...(o.pane === false ? [] : [pane as unknown as Node])) as unknown as FakeNode;
  host.appendChild(float);
  const s: Scene = { host, anchor, float, menu, pane, natural: { h: o.natural, minContent: o.minContent ?? 0 }, anchorBox: { top: o.anchorTop, bottom: o.anchorTop + 28 }, hostBox: { w: 1280, h: o.hostH ?? 800 }, status: o.status === undefined || o.status === null ? null : { top: o.status } };
  let statusEl: FakeNode | null = null;
  if (s.status !== null) { statusEl = doc.createElement('footer'); statusEl.className = o.statusClass ?? 'fm-status'; host.appendChild(statusEl); }
  // a flex float with a max-height: its content height is the squeezed height, but never under its min-content
  Object.defineProperty(float, 'scrollHeight', { get: () => Math.max(s.natural.minContent, Math.min(s.natural.h, Number(float.style.props.get('--h') ?? Infinity))) });
  proto.getBoundingClientRect = function (this: FakeNode) {
    if (this === host) return box(0, 0, s.hostBox.w, s.hostBox.h);
    if (this === anchor) return box(100, s.anchorBox.top, 80, 28);
    if (this === statusEl) return box(0, s.status!.top, 1280, 800 - s.status!.top);
    if (this === float) {
      const h = Number(float.style.props.get('--h') ?? Infinity);
      return box(0, 0, 300, Math.max(s.natural.minContent, Math.min(s.natural.h, h)));
    }
    return box(0, 0, 0, 0);
  };
  return s;
}
const y = (s: Scene): number => Number(s.float.style.props.get('--y'));
const place = (s: Scene): void => placeFloat(s.float as unknown as HTMLElement, s.host as unknown as HTMLElement, s.anchor as unknown as HTMLElement);

beforeEach(() => resetRecord());
afterEach(() => { proto.getBoundingClientRect = real; });

describe('placeFloat for a float that holds a pane', () => {
  test('--h is a style property the views may write, and clearStyle removes it (setStyle cannot)', () => {
    assert.ok(STYLE_PROPS.has('--h'));
    const { doc } = makeDom();
    const e = doc.createElement('div') as unknown as HTMLElement;
    setStyle(e, { '--h': '200' });
    assert.equal(e.style.getPropertyValue('--h'), '200');
    clearStyle(e, ['--h']);
    assert.equal(e.style.getPropertyValue('--h'), '');
    assert.throws(() => clearStyle(e, ['color']), /not on the boards/);
  });

  test('room below: it opens under the anchor, from the origin that counts the window border, with no --h and no is-up', () => {
    const s = scene({ natural: 300, anchorTop: 50 });
    place(s);
    assert.equal(y(s), 50 + 28 - 1, 'ay - (host top + clientTop)');
    assert.equal(s.float.style.props.has('--h'), false);
    assert.equal(s.float.classList.contains('is-up'), false);
    assert.equal(s.float.style.props.get('--x'), String(100 - 1), 'x counts the clientLeft too');
  });

  test('no room below but room above: it opens upwards (is-up), the bottom edge at the anchor top, no --h', () => {
    const s = scene({ natural: 300, anchorTop: 600 });
    place(s);
    assert.equal(s.float.classList.contains('is-up'), true);
    assert.equal(y(s), 600 - 300 - 1);
    assert.equal(s.float.style.props.has('--h'), false);
  });

  test('the status line is the bottom edge (4 px above it): a float that fits only above the anchor goes there', () => {
    const s = scene({ natural: 300, anchorTop: 400, status: 640 });          // below: 640 - 4 - 428 = 208 < 300; above: 400 - 5 = 395
    place(s);
    assert.equal(s.float.classList.contains('is-up'), true);
    assert.equal(y(s), 400 - 300 - 1);
  });

  test('the ask bar is a bottom edge too (T16): a float that fits only above the anchor goes there', () => {
    const s = scene({ natural: 300, anchorTop: 400, status: 640, statusClass: 'fm-ask' });
    place(s);
    assert.equal(s.float.classList.contains('is-up'), true);
    assert.equal(y(s), 400 - 300 - 1);
  });

  test('neither side fits: the larger side, --h is that room, is-up on the upper side, the float ends at the anchor', () => {
    const s = scene({ natural: 900, anchorTop: 400, minContent: 100 });      // below: 796 - 428 = 368; above: 400 - 5 = 395
    place(s);
    assert.equal(s.float.style.props.get('--h'), '395');
    assert.equal(s.float.classList.contains('is-up'), true);
    assert.equal(y(s), 400 - 395 - 1);
    const lower = scene({ natural: 900, anchorTop: 300, minContent: 100 });  // below: 796 - 328 = 468; above: 295
    place(lower);
    assert.equal(lower.float.style.props.get('--h'), '468');
    assert.equal(lower.float.classList.contains('is-up'), false);
    assert.equal(y(lower), 300 + 28 - 1);
  });

  test('the side is chosen once per open: when the pane shrinks or grows on redraw the float keeps its side', () => {
    const s = scene({ natural: 900, anchorTop: 400, minContent: 100 });
    place(s);                                                               // larger side = above
    assert.equal(s.float.classList.contains('is-up'), true);
    s.natural.h = 200; place(s);                                            // it now fits below as well: it stays above
    assert.equal(s.float.classList.contains('is-up'), true);
    assert.equal(y(s), 400 - 200 - 1);
    assert.equal(s.float.style.props.has('--h'), false);
    s.natural.h = 450; place(s);                                            // grows again: still above, 395 high
    assert.equal(s.float.classList.contains('is-up'), true);
    assert.equal(s.float.style.props.get('--h'), '395');
    assert.equal(y(s), 400 - 395 - 1);
  });

  test('a float that fitted below keeps below when it grows: --h is the room below', () => {
    const s = scene({ natural: 200, anchorTop: 100 });
    place(s);
    assert.equal(s.float.classList.contains('is-up'), false);
    s.natural.h = 2000; place(s);
    assert.equal(s.float.classList.contains('is-up'), false);
    assert.equal(s.float.style.props.get('--h'), String(796 - 128));
  });

  test('the scroll position of each child survives the --h round trip', () => {
    const s = scene({ natural: 900, anchorTop: 400, minContent: 100 });
    s.menu.scrollTop = 12; s.pane.scrollTop = 77;
    // the browser resets a scroller when its max-height goes away: the fake does the same
    const remove = s.float.style.removeProperty;
    s.float.style.removeProperty = (k: string): void => { remove(k); for (const c of s.float.children) c.scrollTop = 0; };
    place(s);
    assert.equal(s.menu.scrollTop, 12);
    assert.equal(s.pane.scrollTop, 77);
    place(s);                                                               // and again on the next redraw
    assert.equal(s.pane.scrollTop, 77);
  });

  test('both sides under 142 px: --h is the larger room (floor 96, window minus 8 at most), the float stays inside the root', () => {
    const s = scene({ natural: 400, anchorTop: 130, hostH: 300, minContent: 50 });      // below: 296 - 158 = 138; above: 125; larger 138
    place(s);
    assert.equal(s.float.style.props.get('--h'), '138');
    assert.ok(y(s) + 1 >= 4 && y(s) + 1 + 138 <= 296, 'inside the root, above the bottom edge');
    const t = scene({ natural: 400, anchorTop: 60, hostH: 200, minContent: 50 });       // below: 196 - 88 = 108; above: 55 -> 108
    place(t);
    assert.equal(t.float.style.props.get('--h'), '108');
    const u = scene({ natural: 400, anchorTop: 100, hostH: 200, minContent: 50 });      // below: 196 - 128 = 68; above 95 -> 95 is under the floor: 96
    place(u);
    assert.equal(u.float.style.props.get('--h'), '96');
    assert.ok(y(u) + 1 >= 4 && y(u) + 1 + 96 <= 196);
    const v = scene({ natural: 400, anchorTop: 40, hostH: 100, minContent: 50 });       // a window of 100: never taller than 91 (100 - border 1 - 8)
    place(v);
    assert.equal(v.float.style.props.get('--h'), '91');
  });

  test('a room under the smallest the menu and the pane need (142 px), or a bottom edge set by the status line: a float that fits natural is clamped as a plain one, never over the status line', () => {
    const s = scene({ natural: 120, anchorTop: 130, hostH: 300, minContent: 120 });      // below: 138; above: 125; natural 120 fits below
    place(s);
    assert.equal(s.float.style.props.has('--h'), false);
    const t2 = scene({ natural: 120, anchorTop: 200, hostH: 300, status: 250, minContent: 120 });   // bottom = 246; 120 does not fit below (228 + 120 > 246) nor above (195 >= 120: it does)
    place(t2);
    assert.equal(y(t2), 200 - 120 - 1);
  });

  test('a squeezed float that is still taller than its room (min-content): --h is removed and the old clamp runs with the larger of its height and scrollHeight', () => {
    const s = scene({ natural: 500, anchorTop: 300, hostH: 480, minContent: 200 });      // bottom 476; below: 476 - 328 = 148 (>= 142); above: 295 -> larger above
    place(s);
    // above is larger (295): --h 295 gives a float of 295, which fits: no fallback
    assert.equal(s.float.style.props.get('--h'), '295');
    const t2 = scene({ natural: 500, anchorTop: 175, hostH: 480, minContent: 200 });     // below: 476 - 203 = 273; above: 170; larger = below 273 >= 142: min-content 200 fits 273
    place(t2);
    assert.equal(t2.float.style.props.get('--h'), '273');
    const t3 = scene({ natural: 500, anchorTop: 250, hostH: 480, minContent: 160 });     // below: 476 - 278 = 198; above: 245; larger above 245
    place(t3);
    assert.equal(t3.float.style.props.get('--h'), '245');
    const t4 = scene({ natural: 500, anchorTop: 200, hostH: 440, minContent: 180 });     // bottom 436; below 436 - 228 = 208; above 195; larger below, 208 >= 142, g = max(180, 208) = 208 fits
    place(t4);
    assert.equal(t4.float.style.props.get('--h'), '208');
    const t5 = scene({ natural: 500, anchorTop: 220, hostH: 430, minContent: 215 });     // bottom 426; below 426 - 248 = 178; above 215: above is larger; 215 fits exactly
    place(t5);
    assert.equal(t5.float.style.props.get('--h'), '215');
    const t6 = scene({ natural: 500, anchorTop: 100, hostH: 330, minContent: 300 });     // bottom 326; below 326 - 128 = 198; above 95; larger below 198 >= 142 but min-content 300 > 198
    place(t6);
    assert.equal(t6.float.style.props.has('--h'), false, 'the squeeze did not fit: the room is not used');
    assert.equal(y(t6), 5 - 1, 'old clamp lines with the natural height: the top edge + 4');
  });

  test('a float with no pane is placed as before (no --h, no is-up, the origin is the window rect)', () => {
    const s = scene({ natural: 300, anchorTop: 600, pane: false });
    place(s);
    assert.equal(s.float.style.props.has('--h'), false);
    assert.equal(s.float.classList.contains('is-up'), false);
    assert.equal(y(s), 600 - 300, 'flipped up from the anchor top, origin = the host rect (no clientTop)');
  });

  test('without a layout (a test DOM) the first placement stands and the scroll positions are untouched', () => {
    const { doc, root } = makeDom();
    const d = asDoc(doc);
    const pane = el(d, 'div', { cls: 'fm-imppane' }) as unknown as FakeNode;
    const float = el(d, 'div', { cls: 'fm-float' }, pane as unknown as Node) as unknown as FakeNode;
    root.appendChild(float);
    pane.scrollTop = 40;
    proto.getBoundingClientRect = function () { return box(0, 0, 0, 0); };
    placeFloat(float as unknown as HTMLElement, root as unknown as HTMLElement, root as unknown as HTMLElement);
    assert.equal(pane.scrollTop, 40);
    assert.ok(float.style.props.has('--x') && float.style.props.has('--y'));
    assert.equal(float.style.props.has('--h'), false);
  });

  test('a float that held a pane and now holds a plain menu keeps neither the squeeze (--h) nor the side (is-up)', () => {
    const s = scene({ natural: 200, anchorTop: 100, pane: false });
    s.float.style.props.set('--h', '90'); s.float.classList.add('is-up');                 // left by the placement it had with a pane
    place(s);
    assert.equal(s.float.style.props.has('--h'), false);
    assert.equal(s.float.classList.contains('is-up'), false);
    assert.equal(y(s), 128, 'below the anchor, as a plain menu');
  });
});
