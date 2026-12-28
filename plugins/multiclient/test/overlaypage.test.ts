// The overlay page against a fake host (no DOM, no Electron): the races and refusals that a real host only shows by luck.
import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { EveCyno } from '@eve-cyno/plugin-api';
import { OverlayPage } from '../src/pages/overlay.js';
import { KEYS } from './fixtures.js';
import { defaultProfile } from '../src/logic/profile.js';
import { slotRect } from '../src/logic/geometry.js';
import { slotOpacity } from '../src/logic/overlayview.js';
import type { BusStatus } from '../src/bus.js';
import { CHIP_LEVEL } from '../src/vendor/gamelog-state/index.js';
import type { Chip, ChipId } from '../src/vendor/gamelog-state/index.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type R = { x: number; y: number; width: number; height: number };
const KEY = KEYS[0];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
// A recording DOM: enough of Element for the overlay page's render (attributes, children, text, `[data-t="x"]` lookups).
class FakeEl {
  className = '';
  attrs = new Map<string, string>();
  children: FakeEl[] = [];
  parent: FakeEl | null = null;
  text = '';
  props = new Map<string, string>(); // custom properties set on this element
  style: Any = { setProperty: (k: string, v: string) => { this.props.set(k, v); }, removeProperty: (k: string) => { this.props.delete(k); } };
  listeners = new Map<string, ((e: Any) => void)[]>();
  captured: number[] = [];
  constructor(readonly tag: string) {}
  addEventListener(t: string, f: (e: Any) => void): void { this.listeners.set(t, [...(this.listeners.get(t) ?? []), f]); }
  setPointerCapture(id: number): void { this.captured.push(id); }
  prepend(c: FakeEl): void { c.parent = this; this.children.unshift(c); }
  setAttribute(k: string, v: string): void { this.attrs.set(k, String(v)); }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  hasAttribute(k: string): boolean { return this.attrs.has(k); }
  removeAttribute(k: string): void { this.attrs.delete(k); }
  appendChild(c: FakeEl): FakeEl { c.remove(); c.parent = this; this.children.push(c); return c; }
  get firstElementChild(): FakeEl | null { return this.children[0] ?? null; }
  get nextElementSibling(): FakeEl | null { const s = this.parent?.children ?? []; return s[s.indexOf(this) + 1] ?? null; }
  insertBefore(c: FakeEl, ref: FakeEl | null): FakeEl { c.remove(); c.parent = this; if (ref === null) this.children.push(c); else this.children.splice(this.children.indexOf(ref), 0, c); return c; }
  remove(): void { if (this.parent !== null) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  get textContent(): string { return this.text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v: string) { for (const c of this.children) c.parent = null; this.children = []; this.text = v; }
  all(): FakeEl[] { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelector(sel: string): FakeEl | null { return this.querySelectorAll(sel)[0] ?? null; }
  querySelectorAll(sel: string): FakeEl[] {
    const m = /^\[data-t="([^"]+)"\]$/.exec(sel);
    return m === null ? [] : this.all().filter((e) => e.attrs.get('data-t') === m[1]);
  }
}
const root = new FakeEl('div');
const doc = new Map<string, ((e: Any) => void)[]>(); // document listeners (the overlay's own page handlers)
const docOpts = new Map<string, Any>(); // the options each document listener type was registered with
(globalThis as Any).document = { querySelector: () => root, createElement: (t: string) => new FakeEl(t), createElementNS: (_n: string, t: string) => new FakeEl(t), createTextNode: (t: string) => { const e = new FakeEl('#text'); e.text = t; return e; }, documentElement: { style: { setProperty() {} }, addEventListener: (t: string, f: (e: Any) => void, o?: Any) => { doc.set(t, [...(doc.get(t) ?? []), f]); if (o !== undefined) docOpts.set(t, o); } }, addEventListener: (t: string, f: (e: Any) => void) => { doc.set(t, [...(doc.get(t) ?? []), f]); } };
(globalThis as Any).window = { addEventListener() {} };

const win = (id: number, key: string | null = KEY, kind: 'client' | 'login' = 'client') => ({ id, kind, key, active: false, minimized: false, bounds: { x: 0, y: 0, width: 1000, height: 700 } });
const err = (code: string): Error => Object.assign(new Error(code), { code });

const open: (() => void)[] = []; // a failed assertion must not leave a BroadcastChannel keeping the process alive
afterEach(() => { mock.timers.reset(); for (const c of open.splice(0)) c(); });

function harness(key: string = KEY, motion: 'full' | 'reduced' | 'off' | null = 'off') { // the old tests are about what is drawn: Off removes a chip in the same turn (motion tests pick their level)
  root.attrs.clear(); // the fake page root is shared: every harness starts on a bare one
  root.props.clear(); root.captured = []; doc.clear(); docOpts.clear();
  for (const c of root.children) c.parent = null;
  root.children = [];
  let bounds: R = { x: 100, y: 100, width: 384, height: 216 };
  const calls: { fn: string; arg: Any }[] = [];
  const batches: { id: number; bounds: R }[][] = []; // every setBounds batch, whole
  let next = 1;
  let selfs = 0; // overlays.self() calls (not in `calls`: older tests count those)
  const hooks: { attach?: (p: Any) => Promise<{ slotId: number }>; update?: (p: Any) => Promise<true>; setBounds?: (r: R) => Promise<void>; list?: () => Promise<Any[]>; self?: () => Promise<void> } = {};
  const eve = {
    theme: { get: () => new Promise(() => {}), onChanged() {} },
    overlays: {
      self: async () => { selfs++; if (hooks.self) await hooks.self(); return { id: 1, type: 'thumb', key, bounds: { ...bounds }, visible: true }; },
      setBounds: async ({ items }: Any) => { batches.push(items.map((i: Any) => ({ id: i.id, bounds: { ...i.bounds } }))); calls.push({ fn: 'setBounds', arg: items[0].bounds }); if (hooks.setBounds) await hooks.setBounds(items[0].bounds); bounds = { ...items[0].bounds }; return true; },
      list: async () => (hooks.list ? hooks.list() : []),
    },
    thumbnails: {
      attach: (p: Any) => { calls.push({ fn: 'attach', arg: p }); return hooks.attach ? hooks.attach(p) : Promise.resolve({ slotId: next++ }); },
      update: (p: Any) => { calls.push({ fn: 'update', arg: p }); return hooks.update ? hooks.update(p) : Promise.resolve(true as const); },
      detach: async (p: Any) => { calls.push({ fn: 'detach', arg: p, tile: root.querySelector('[data-t="placeholder"]') !== null } as Any); return true; },
      onPointer() {}, onState() {},
    },
    windows: { focus: async (p: Any) => { calls.push({ fn: 'focus', arg: p }); return true; }, minimize: async (p: Any) => { calls.push({ fn: 'minimize', arg: p }); return true; }, subscribe: async () => true, displays: async () => [], list: async () => [], onChanged() {}, onDisplaysChanged() {} },
  };
  const page = new OverlayPage(eve as unknown as EveCyno);
  const P = page as Any;
  P.setup({ id: 1, type: 'thumb', key, bounds: { ...bounds }, visible: true });
  P.displays = [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, primary: true }];
  open.push(() => P.ch.close());
  if (motion !== null) P.motion = motion; // not applyTheme: that kicks the geometry loop, which the old tests count
  const posted: Any[] = [];
  P.post = (m: Any) => posted.push(m);
  const count = (fn: string): number => calls.filter((c) => c.fn === fn).length;
  const until = async (what: string, ok: () => boolean): Promise<void> => { for (let i = 0; i < 200 && !ok(); i++) await sleep(5); assert.ok(ok(), what); };
  const settle = async (): Promise<void> => { await sleep(20); await P.settle(); await sleep(20); await P.settle(); };
  return { P, calls, batches, hooks, posted, count, until, settle, get bounds() { return bounds; }, get selfs() { return selfs; }, resetSelfs: () => { selfs = 0; }, close: () => P.ch.close() };
}
const pending = <T>(): { p: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } => {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const p = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { p, resolve, reject };
};

test('N1: an attach that resolves after the slot was dropped is detached, not kept', async () => {
  const h = harness(), d = pending<{ slotId: number }>();
  h.hooks.attach = () => d.p;
  h.P.onWindows([win(5)]);
  await h.until('attach started', () => h.count('attach') === 1);
  h.P.onBus({ t: 'bind', overlayKey: KEY, windowId: null, name: null }); // the key left its window while the attach was in flight
  d.resolve({ slotId: 7 });
  await h.settle();
  assert.deepEqual(h.calls.filter((c) => c.fn === 'detach').map((c) => c.arg), [{ slotId: 7 }]);
  assert.equal(h.P.slot, null);
  assert.equal(h.P.windowId, null);
  assert.deepEqual(h.posted, []);
  h.close();
});

test('N1: an update that resolves after the slot was dropped does not touch the dead slot', async () => {
  const h = harness();
  h.P.onWindows([win(5)]);
  await h.settle();
  assert.equal(h.P.slot.id, 1);
  const d = pending<true>();
  h.hooks.update = (p: Any) => ('windowId' in p ? d.p : Promise.resolve(true));
  h.P.onWindows([win(6)]); // a new window with the same key: the slot is pointed at it
  await h.until('update started', () => h.calls.some((c) => c.fn === 'update' && 'windowId' in c.arg));
  h.P.onBus({ t: 'bind', overlayKey: KEY, windowId: null, name: null });
  d.resolve(true);
  await h.settle();
  assert.equal(h.P.slot, null);
  assert.deepEqual(h.posted, []); // no TypeError turned into an error post
  h.close();
});

test('N4: update not_found with the window listed detaches the old slot before attaching a new one', async () => {
  const h = harness();
  h.P.onWindows([win(5)]);
  await h.settle();
  h.hooks.update = (p: Any) => ('windowId' in p ? Promise.reject(err('not_found')) : Promise.resolve(true));
  h.P.onWindows([win(6)]);
  await h.settle();
  const fns = h.calls.map((c) => c.fn + (c.fn === 'detach' ? `:${h.calls.indexOf(c) >= 0 ? c.arg.slotId : ''}` : ''));
  assert.ok(fns.includes('detach:1'), fns.join(','));
  assert.equal(h.P.slot.id, 2);
  assert.ok(fns.lastIndexOf('detach:1') < fns.lastIndexOf('attach'), 'the detach comes first');
  h.close();
});

async function zoomed(h: ReturnType<typeof harness>, factor: number): Promise<R> {
  h.P.settings = { snap: true, zoomOnHover: true, zoomFactor: factor, hideDelayMs: 0 };
  h.P.onWindows([win(5)]);
  await h.settle();
  h.P.windowId = 5;
  const b0 = { ...h.bounds };
  h.P.input = { drag: null, hover: true };
  h.P.kick();
  await h.settle();
  return b0;
}

test('N2: a place the host refuses while zoomed goes back to the last unzoomed base', async () => {
  const h = harness();
  const b0 = await zoomed(h, 2);
  assert.ok(h.bounds.width > b0.width, 'zoomed');
  let refuse = true;
  h.hooks.setBounds = async () => { if (refuse) { refuse = false; throw err('bad_params'); } };
  h.P.onBus({ t: 'place', overlayKey: KEY, bounds: { x: 300, y: 300, width: 384, height: 216 } });
  await h.settle();
  assert.deepEqual(h.bounds, b0);
  assert.deepEqual(h.P.base, b0);
  assert.deepEqual(h.posted.map((m: Any) => m.code), ['bad_params']);
  h.close();
});

test('N3: a stepped-down zoom is kept: later rounds do not try the full size again', async () => {
  const h = harness();
  h.hooks.update = async (p: Any) => { if (p.rect && p.rect.width > 800) throw err('bad_params'); return true; };
  await zoomed(h, 10);
  const w = h.bounds.width;
  assert.ok(w > 384, 'zoomed');
  assert.ok(h.posted.length === 0, 'refused steps are not reported when one is accepted');
  const before = h.calls.length;
  for (let i = 0; i < 3; i++) { h.P.onBus({ t: 'state', activeWindowId: null, hidden: false }); await h.settle(); }
  h.P.onWindows([win(5)]); await h.settle();
  assert.equal(h.calls.length, before, `new host calls: ${JSON.stringify(h.calls.slice(before))}`);
  assert.equal(h.bounds.width, w);
  h.P.input = { drag: null, hover: false }; h.P.kick(); await h.settle(); // leaving clears the step
  assert.equal(h.bounds.width, 384);
  h.close();
});

test('(a) a bind that the window list contradicts is held and applied when the list agrees', async () => {
  const h = harness('login:1');
  h.P.onWindows([win(5, KEY, 'client')]);
  h.P.onBus({ t: 'bind', overlayKey: 'login:1', windowId: 5, name: null }); // the main page is ahead of our list
  await h.settle();
  assert.equal(h.count('attach'), 0);
  h.P.onWindows([win(5, null, 'login')]);
  await h.settle();
  assert.equal(h.count('attach'), 1);
  assert.equal(h.P.windowId, 5);
  h.close();
});

test('(a) a newer bind replaces a held one', async () => {
  const h = harness('login:1');
  h.P.onWindows([win(5, KEY, 'client')]);
  h.P.onBus({ t: 'bind', overlayKey: 'login:1', windowId: 5, name: null });
  h.P.onBus({ t: 'bind', overlayKey: 'login:1', windowId: null, name: null });
  h.P.onWindows([win(5, null, 'login')]);
  await h.settle();
  assert.equal(h.count('attach'), 0);
  h.close();
});

test('(b) only a refused slot cut is stepped down: an overlay the host will not place gets one attempt', async () => {
  const h = harness();
  h.hooks.setBounds = async () => { throw err('bad_params'); };
  h.P.settings = { snap: true, zoomOnHover: true, zoomFactor: 2, hideDelayMs: 0 };
  h.P.onWindows([win(5)]);
  await h.settle();
  h.P.input = { drag: null, hover: true };
  h.P.kick();
  await h.settle();
  assert.equal(h.count('setBounds'), 1, 'one attempt');
  assert.deepEqual(h.posted.map((m: Any) => m.code), ['bad_params']);
  h.close();
});

const ev = { slotId: 1, type: 'down', button: 0, buttons: 0, x: 0, y: 0, screenX: 0, screenY: 0, ctrl: false, shift: false, alt: false, meta: false };

test('I-1: a resize the host refuses while zoomed leaves the old base and posts it as placed', async () => {
  const h = harness();
  h.hooks.update = async (p: Any) => { if (p.rect && p.rect.width > 780) throw err('bad_params'); return true; };
  const b0 = await zoomed(h, 2);
  assert.ok(h.bounds.width > b0.width, 'zoomed');
  h.P.act({ kind: 'resize', factor: 3 }, ev);
  await sleep(500);
  await h.settle();
  assert.deepEqual(h.P.base, b0);
  const placed = h.posted.filter((m: Any) => m.t === 'placed');
  assert.ok(placed.length > 0, "a placed message is posted");
  assert.ok(placed.every((m: Any) => m.bounds.width === b0.width && m.bounds.height === b0.height), JSON.stringify(placed));
  assert.deepEqual(h.bounds, b0);
  h.close();
});

test('I-1: a drag move the host refuses while zoomed goes back to the old base', async () => {
  const h = harness();
  const b0 = await zoomed(h, 2);
  h.hooks.setBounds = async (r: R) => { if (r.x !== b0.x || r.y !== b0.y || r.width !== b0.width) throw err('bad_params'); }; // only the old base is accepted
  h.P.input = { drag: { sx: 0, sy: 0, from: { ...b0 } }, hover: true };
  h.P.act({ kind: 'move', to: { x: 300, y: 300, width: b0.width, height: b0.height }, snap: false }, { ...ev, screenX: 400, screenY: 400 });
  await h.settle();
  h.P.input = { drag: null, hover: true };
  h.P.act({ kind: 'moveEnd' }, ev);
  await h.settle();
  assert.deepEqual(h.P.base, b0);
  const placed = h.posted.filter((m: Any) => m.t === 'placed');
  assert.ok(placed.length > 0, "a placed message is posted");
  assert.ok(placed.every((m: Any) => m.bounds.x === b0.x && m.bounds.y === b0.y), JSON.stringify(placed));
  assert.deepEqual(h.bounds, b0);
  h.close();
});

test('M-1: a slot dropped while the overlay grows is not an error', async () => {
  const h = harness();
  h.P.settings = { snap: true, zoomOnHover: true, zoomFactor: 2, hideDelayMs: 0 };
  h.P.onWindows([win(5)]);
  await h.settle();
  const d = pending<void>();
  h.hooks.setBounds = () => d.p;
  h.P.input = { drag: null, hover: true };
  h.P.kick();
  await h.until('the grow started', () => h.count('setBounds') === 1);
  h.P.onBus({ t: 'bind', overlayKey: KEY, windowId: null, name: null });
  d.resolve();
  await h.settle();
  assert.deepEqual(h.posted, []);
  h.close();
});

test('M-2: the state event of a slot that is gone does not revive a closed overlay', async () => {
  const h = harness();
  h.P.slot = null; h.P.windowId = null; h.P.slotState = 'closed'; h.P.attaching = true;
  h.P.onSlotState({ slotId: 99, state: 'unavailable' });
  assert.equal(h.P.slotState, 'closed');
  assert.equal(h.P.retryTimer, null);
  h.close();
});

test('M-2: a failed attach does not leave the overlay saying live', async () => {
  const h = harness();
  h.P.slotState = 'closed';
  h.hooks.attach = () => Promise.reject(err('too_large'));
  h.P.onWindows([win(5)]);
  await h.settle();
  assert.equal(h.P.slot, null);
  assert.equal(h.P.slotState, 'closed');
  h.close();
});

test('M-3: a held bind is dropped when its window is not in the next list', async () => {
  const h = harness('login:1');
  h.P.onWindows([win(5, KEY, 'client')]);
  h.P.onBus({ t: 'bind', overlayKey: 'login:1', windowId: 5, name: null });
  assert.ok(h.P.pendingBind !== null);
  h.P.onWindows([]);
  assert.equal(h.P.pendingBind, null);
  h.P.onWindows([win(5, null, 'login')]);
  await h.settle();
  assert.equal(h.count('attach'), 0);
  h.close();
});

// With ten clients the plugin's pages spend the host's 100 calls a second at start; `rate_limited` is transient, so the page asks again.
test('rate_limited: a place the host rate-limits is applied by a later round, not lost', async () => {
  const h = harness();
  h.P.onWindows([win(5)]);
  await h.settle();
  h.P.limitedPause = 5;
  let refuse = 2;
  h.hooks.setBounds = async () => { if (refuse > 0) { refuse--; throw err('rate_limited'); } };
  const want = { x: 300, y: 300, width: 384, height: 216 };
  h.P.onBus({ t: 'place', overlayKey: KEY, bounds: want });
  await h.until('the place applied after the refusals', () => h.bounds.x === 300 && h.bounds.y === 300);
  assert.deepEqual(h.P.base, want);
  assert.deepEqual(h.posted.map((m: Any) => m.code), ['rate_limited']); // reported once, not per try
  h.close();
});

test('rate_limited: an attach the host rate-limits is tried again', async () => {
  const h = harness();
  h.P.limitedPause = 5;
  let refuse = 1;
  h.hooks.attach = async () => { if (refuse > 0) { refuse--; throw err('rate_limited'); } return { slotId: 9 }; };
  h.P.onWindows([win(5)]);
  await h.until('the slot attached on a later try', () => h.P.slot !== null && h.P.slot.id === 9);
  h.close();
});

test('rate_limited: the rate of asking is capped, the asking does not stop', async () => {
  const h = harness();
  h.P.onWindows([win(5)]);
  await h.settle();
  let n = 0;
  h.hooks.setBounds = async () => { n++; throw err('rate_limited'); };
  h.P.limitedPause = 10; // waits 10, 20, ... up to 160 ms (plus up to as much again)
  h.P.limitedTries = 40; // long past the doublings: the pace must stay at the cap
  h.P.onBus({ t: 'place', overlayKey: KEY, bounds: { x: 300, y: 300, width: 384, height: 216 } });
  await sleep(1200);
  assert.ok(n >= 4 && n <= 20, `asked ${n} times in 1.2 s`);
  const mid = n;
  await sleep(600);
  assert.ok(n > mid, 'still asking');
  h.hooks.setBounds = undefined; // let the next round succeed so that no timer outlives the test
  await h.until('applied', () => h.bounds.x === 300);
  h.close();
});

test('rate_limited: placed is not reported for a rect that was not applied, and is reported once it is', async () => {
  const h = harness();
  h.P.onWindows([win(5)]);
  await h.settle();
  h.P.limitedPause = 5;
  let refuse = 2;
  h.hooks.setBounds = async () => { if (refuse > 0) { refuse--; throw err('rate_limited'); } };
  const want = { x: 300, y: 300, width: 384, height: 216 };
  h.P.onBus({ t: 'place', overlayKey: KEY, bounds: want });
  await h.until('the first refusal', () => h.calls.filter((c) => c.fn === 'setBounds').length >= 1);
  h.P.placed();
  assert.deepEqual(h.posted.filter((m: Any) => m.t === 'placed'), [], 'nothing reported while the rect is not applied');
  await h.until('applied', () => h.bounds.x === 300);
  await h.until('placed after it', () => h.posted.some((m: Any) => m.t === 'placed'));
  assert.deepEqual(h.posted.find((m: Any) => m.t === 'placed').bounds, want);
  h.close();
});

// A crash restarts the main page and its ten overlay pages together: the first overlays.self() of a page can be refused. A page that gave up there never said
// hello and never attached its slot (seen live: 9 of 10 slots); it asks again until the host answers.
test('rate_limited: a start whose overlays.self() is refused asks again and connects', async () => {
  const h = harness();
  const P2 = new OverlayPage(h.P.eve) as Any;
  open.push(() => P2.ch.close());
  P2.limitedPause = 2;
  const posted: Any[] = [];
  P2.post = (m: Any) => posted.push(m);
  P2.bound = true; // no hello loop after the start
  let refuse = 14; // more than connect's own tries: the start never gives up on a refusal of the rate
  h.hooks.self = async () => { if (refuse > 0) { refuse--; throw err('rate_limited'); } };
  await P2.start();
  assert.equal(refuse, 0);
  assert.equal(P2.key, KEY, 'the page took its identity');
  assert.ok(posted.some((m: Any) => m.t === 'hello' && m.overlayKey === KEY), 'the page said hello');
  h.close();
});

test('a start whose overlays.self() fails with another error stops, as before', async () => {
  const h = harness();
  const P2 = new OverlayPage(h.P.eve) as Any;
  open.push(() => P2.ch.close());
  h.resetSelfs();
  h.hooks.self = async () => { throw err('internal'); };
  await assert.rejects(P2.start(), /internal/);
  assert.equal(h.selfs, 1, 'asked once');
  h.close();
});

test('rate_limited: no round is added while the start is still asking by itself', async () => {
  const h = harness();
  h.P.limitedPause = 5;
  let refuse = 3;
  (h.P as Any).w.subscribe = async () => { if (refuse > 0) { refuse--; throw err('rate_limited'); } return true; };
  h.P.bound = true; // no hello loop after the start
  const connecting = h.P.connect();
  await sleep(3);
  assert.equal(h.P.limitedTimer, null, 'no extra round timer during connect');
  await connecting;
  assert.equal(h.P.connecting, false);
  h.close();
});

// With ten clients every activation reaches every overlay page twice (the host's window list, whose active flags changed, and the main page's
// `state`). Only the active highlight and the opacity depend on the active window: such a change costs no overlays.self() and no geometry round.
const tenList = (active: number | null): Any[] => KEYS.map((k, i) => ({ ...win(i + 1, k), active: i + 1 === active }));
async function ten(opacity: number) {
  const hs = KEYS.map((k) => harness(k));
  for (const h of hs) { h.P.profile = { ...h.P.profile, opacity }; h.P.onBus({ t: 'state', activeWindowId: 1, hidden: false }); h.P.onWindows(tenList(1)); }
  for (const h of hs) await h.settle();
  assert.ok(hs.every((h) => h.P.slot !== null), 'ten live slots');
  const marks = hs.map((h) => h.calls.length);
  for (const h of hs) h.resetSelfs();
  const made = (): Any[] => hs.flatMap((h, i) => h.calls.slice(marks[i]).map((c) => ({ page: i, ...c })));
  const selfs = (): number => hs.reduce((n, h) => n + h.selfs, 0);
  return { hs, made, selfs, activate: async (id: number | null): Promise<void> => {
    for (const h of hs) { h.P.onWindows(tenList(id)); h.P.onBus({ t: 'state', activeWindowId: id, hidden: false }); }
    for (const h of hs) await h.settle();
  } };
}

test('I2: an activation across ten overlay pages costs 2 host calls (the opacity of the two overlays whose active state changed) and no self()', async () => {
  const t = await ten(0.7);
  await t.activate(2);
  assert.equal(t.selfs(), 0, 'overlays.self() on a pure change of the active window');
  assert.deepEqual(t.made().map((c) => [c.page, c.fn, c.arg.opacity]), [[0, 'update', 0.7], [1, 'update', 1]]);
  await t.activate(null); // another application in front, then back to client 3
  await t.activate(3);
  assert.equal(t.selfs(), 0);
  assert.equal(t.made().length, 4, JSON.stringify(t.made()));
  for (const h of t.hs) h.close();
});

test('I2: with opacity 1 an activation costs the ten pages nothing; geometry inputs still run a full round', async () => {
  const t = await ten(1);
  await t.activate(2);
  assert.equal(t.selfs(), 0);
  assert.deepEqual(t.made(), []);
  const h = t.hs[4];
  h.P.onBus({ t: 'place', overlayKey: KEYS[4], bounds: { x: 300, y: 300, width: 384, height: 216 } });
  await h.settle();
  assert.equal(h.selfs, 1, 'a place reads self() first');
  assert.equal(h.bounds.x, 300);
  const moved = tenList(2).map((w) => (w.id === 6 ? { ...w, bounds: { x: 0, y: 0, width: 800, height: 600 } } : w)); // client 6 resized: its page may zoom against it
  t.hs[5].P.onWindows(moved);
  await t.hs[5].settle();
  assert.equal(t.hs[5].selfs, 1, 'a change of its own window runs a full round');
  t.hs[5].P.onWindows(tenList(2).map((w) => (w.id === 6 ? { ...w, id: 60 } : w))); // client 6 restarted: a new window with the same key
  await t.hs[5].settle();
  assert.equal(t.hs[5].P.windowId, 60);
  assert.ok(t.hs[5].calls.some((c) => c.fn === 'update' && c.arg.windowId === 60), 'the slot follows the new window');
  for (const x of t.hs) x.close();
});

test('render sets the band background variables from the profile, hover included', async () => {
  const h = harness();
  const set: Record<string, string> = {};
  const orig = root.style.setProperty;
  root.style.setProperty = ((k: string, v: string) => { set[k] = v; }) as Any;
  try {
    const p = defaultProfile('p1', 'P');
    p.label.bg = '#102030'; p.label.bgOpacity = 50; p.label.color = '#123456';
    h.P.profile = p;
    h.P.render();
    assert.equal(set['--mc-ov-band-bg'], 'rgba(16,32,48,0.5)');
    assert.equal(set['--mc-ov-band-bg-hover'], 'rgba(16,32,48,0.58)');
    assert.equal(set['--mc-ov-muted'], '#123456'); // lock, state message and closed name take the label colour
    p.label.bgOpacity = 0;
    h.P.render();
    assert.equal(set['--mc-ov-band-bg'], 'rgba(16,32,48,0)');
    assert.equal(set['--mc-ov-band-bg-hover'], 'rgba(16,32,48,0)');
  } finally { root.style.setProperty = orig; h.close(); }
});

// ---- Group A: per-character zoom anchor and label outline ---------------------------------------------------------------------------------------------------
test('a character with its own zoom anchor zooms from it; another one uses the profile anchor; changing only its anchor re-zooms it', async () => {
  const profileOnly = harness();
  const zRef = await zoomed(profileOnly, 2); // profile anchor 'c'
  const centered = { ...profileOnly.bounds };
  profileOnly.close();
  assert.ok(centered.width > zRef.width);
  const own = harness();
  const p = defaultProfile('p1', 'P');
  p.zoomAnchors = { [KEY]: 'tl' };
  own.P.profile = p;
  await zoomed(own, 2);
  const tl = { ...own.bounds };
  assert.ok(tl.width > 384, 'zoomed');
  assert.ok(tl.x !== centered.x || tl.y !== centered.y, 'the own anchor moves the zoomed rect off the profile-anchor one');
  const other = harness(KEYS[1]);
  other.P.profile = p; // KEYS[1] has no entry: profile anchor 'c'
  other.P.settings = { snap: true, zoomOnHover: true, zoomFactor: 2, hideDelayMs: 0 };
  other.P.onWindows([win(5, KEYS[1])]);
  await other.settle();
  other.P.windowId = 5;
  other.P.input = { drag: null, hover: true };
  other.P.kick();
  await other.settle();
  assert.deepEqual({ ...other.bounds }, centered, 'the other character zooms from the profile anchor');
  other.close();
  const q = defaultProfile('p1', 'P');
  q.zoomAnchors = { [KEY]: 'br' };
  own.P.onBus({ t: 'config', profile: q, settings: own.P.settings, skipped: [] });
  await own.settle();
  assert.ok(own.bounds.x !== tl.x || own.bounds.y !== tl.y, 'the changed anchor re-zooms the hovered overlay');
  own.close();
});

test('the label outline is set as two variables on the root and removed again', () => {
  const h = harness();
  const set: Record<string, string> = {};
  const origS = root.style.setProperty, origR = root.style.removeProperty;
  root.style.setProperty = ((k: string, v: string) => { set[k] = v; }) as Any;
  root.style.removeProperty = ((k: string) => { delete set[k]; }) as Any;
  try {
    const p = defaultProfile('p1', 'P');
    h.P.profile = p;
    h.P.render();
    assert.equal(set['--mc-label-ow'], undefined, 'absent: none');
    assert.equal(set['--mc-label-oc'], undefined);
    p.label.outlineWidth = 2; p.label.outlineColor = '#ff0000';
    h.P.render();
    assert.equal(set['--mc-label-ow'], '2px');
    assert.equal(set['--mc-label-oc'], '#ff0000');
    const q = defaultProfile('p1', 'P');
    q.label.outlineWidth = 0;
    h.P.onBus({ t: 'config', profile: q, settings: h.P.settings, skipped: [] });
    assert.equal(set['--mc-label-ow'], undefined, 'a config update to width 0 removes both');
    assert.equal(set['--mc-label-oc'], undefined);
  } finally { root.style.setProperty = origS; root.style.removeProperty = origR; h.close(); }
});

// ---- the status chip and the frame level --------------------------------------------------------------------------------------------------------------------
const NOW0 = 1_800_000_000_000;
const chipFor = (id: ChipId, extra: Partial<Chip> = {}): Chip => ({ id, level: CHIP_LEVEL[id], since: NOW0 - 5_000, ...extra });
const statusMsg = (c: Chip | null, frame: BusStatus['frame'], more: ChipId[] = [], key: string = KEY): Any => ({ t: 'status', overlayKey: key, view: { level: c ? c.level : 'none', frame, chip: c, more, late: false } });
const strip = (): FakeEl => root.querySelector('[data-t="label"]') as FakeEl;
const chipEl = (): FakeEl | null => root.querySelector('[data-t="chip"]');
const kinds = (): string[] => strip().children.map((c) => c.attrs.get('data-t') ?? '?');
function live(h: ReturnType<typeof harness>, mutate: (p: ReturnType<typeof defaultProfile>) => void = () => {}): void {
  const p = defaultProfile('p1', 'P');
  mutate(p);
  h.P.profile = p;
  h.P.name = 'Test Pilot 1';
  h.P.render();
}

test('status with the band shown: one chip after the name, icon and word, root data-level', () => {
  const h = harness();
  live(h);
  h.P.onBus(statusMsg(chipFor('tackled', { tackle: 'scramble', until: NOW0 + 9_000 }), 'alert', ['attack', 'miningStopped']));
  assert.equal(root.getAttribute('data-level'), 'alert');
  assert.deepEqual(kinds(), ['name', 'chip']);
  const c = chipEl()!;
  assert.equal(root.querySelectorAll('[data-t="chip"]').length, 1);
  assert.equal(c.className, 'mc-ov-chip');
  assert.equal(c.getAttribute('data-chip'), 'tackled');
  assert.equal(c.getAttribute('role'), 'img');
  assert.equal(c.getAttribute('aria-label'), 'Tackled, scramble');
  assert.equal(c.getAttribute('title'), 'Warp scrambled. This ship cannot warp or use a microwarpdrive.\nAlso: Under attack, Mining stopped.');
  assert.equal(c.children[0].tag, 'svg');
  assert.equal(c.children[0].children[0].getAttribute('href'), '#mc-i-tackle');
  assert.deepEqual(c.children.slice(1).map((x) => [x.className, x.textContent]), [['mc-ov-chip-w', 'Tackled'], ['mc-ov-chip-d', 'scramble']]);
  assert.equal(root.getAttribute('title'), null, 'the chip carries the tooltip, the root none');
  h.close();
});

test('mark order in the band: lock, skip, name, chip', () => {
  const h = harness();
  live(h, (p) => { p.locked = true; });
  h.P.onBus({ t: 'config', profile: h.P.profile, settings: h.P.settings, skipped: [KEY] });
  h.P.onBus(statusMsg(chipFor('attack', { dpsIn: 120 }), 'alert'));
  assert.deepEqual(kinds(), ['lock', 'skip', 'name', 'chip']);
  assert.equal(chipEl()!.getAttribute('aria-label'), 'Under attack, 120 in');
  h.close();
});

test('band hidden (label off, not skipped, live): no chip, data-level set, the root carries the tooltip', () => {
  const h = harness();
  live(h, (p) => { p.label.show = false; });
  h.P.onBus(statusMsg(chipFor('tackled', { tackle: 'disruption', until: NOW0 + 9_000 }), 'alert'));
  assert.equal(root.querySelector('[data-t="label"]'), null);
  assert.equal(chipEl(), null);
  assert.equal(root.getAttribute('data-level'), 'alert');
  assert.equal(root.getAttribute('title'), 'Warp disrupted. This ship cannot warp.');
  h.close();
});

test('a band kept only for the skip marker has no chip', () => {
  const h = harness();
  live(h, (p) => { p.label.show = false; });
  h.P.onBus({ t: 'config', profile: h.P.profile, settings: h.P.settings, skipped: [KEY] });
  h.P.onBus(statusMsg(chipFor('miningStopped', { reason: 'HoldFull' }), 'attention'));
  assert.deepEqual(kinds(), ['skip']);
  assert.equal(chipEl(), null);
  assert.equal(root.getAttribute('data-level'), 'attention');
  assert.equal(root.getAttribute('title'), 'Mining stopped: the ore hold is full.');
  h.close();
});

test('engaged combat without a chip: frame attention and the title says why', () => {
  const h = harness();
  live(h);
  h.P.onBus(statusMsg(null, 'attention'));
  assert.equal(chipEl(), null);
  assert.equal(root.getAttribute('data-level'), 'attention');
  assert.equal(root.getAttribute('title'), 'Taking damage below the Under attack threshold.');
  h.close();
});

test('unavailable keeps the level and the title with no chip; closed removes both; a clean status removes the level', () => {
  const h = harness();
  live(h);
  h.P.onBus(statusMsg(chipFor('attack', { dpsIn: 120 }), 'alert'));
  h.P.slotState = 'unavailable'; h.P.render();
  assert.equal(chipEl(), null);
  assert.equal(root.getAttribute('data-level'), 'alert');
  assert.equal(root.getAttribute('title'), 'Taking 120 HP/s of damage.');
  h.P.slotState = 'closed'; h.P.render();
  assert.equal(chipEl(), null);
  assert.equal(root.hasAttribute('data-level'), false);
  assert.equal(root.hasAttribute('title'), false);
  h.P.slotState = 'live'; h.P.render();
  assert.equal(chipEl()!.getAttribute('data-chip'), 'attack');
  h.P.onBus(statusMsg(null, 'none'));
  assert.equal(chipEl(), null);
  assert.equal(root.hasAttribute('data-level'), false);
  assert.equal(root.hasAttribute('title'), false);
  h.close();
});

test('a status changes no geometry: the chrome is the same with and without it and no host call is made', async () => {
  const h = harness();
  live(h);
  h.P.onWindows([win(5)]);
  await h.settle();
  const before = JSON.stringify(h.P.chrome()), calls = h.calls.length, selfs = h.selfs;
  h.P.onBus(statusMsg(chipFor('tackled', { tackle: 'scramble', until: NOW0 + 9_000 }), 'alert'));
  await h.settle();
  assert.equal(JSON.stringify(h.P.chrome()), before);
  assert.equal(h.calls.length, calls);
  assert.equal(h.selfs, selfs);
  assert.equal(h.P.loop, null);
  h.close();
});

test('compact: one chip, the word only, the rest of the chips in the title', () => {
  const h = harness();
  h.P.density = 'compact';
  live(h);
  h.P.onBus(statusMsg(chipFor('attack', { dpsIn: 120, repIn: 80 }), 'alert', ['jammed', 'miningStopped']));
  assert.equal(root.querySelectorAll('[data-t="chip"]').length, 1);
  const c = chipEl()!;
  assert.equal(c.textContent, 'Under attack');
  assert.deepEqual(c.children.slice(1).map((x) => x.className), ['mc-ov-chip-w']);
  assert.equal(c.getAttribute('title'), 'Taking 120 HP/s of damage and receiving 80 HP/s of remote repairs.\nAlso: Jammed, Mining stopped.');
  h.close();
});

test('a status for another key is ignored', () => {
  const h = harness();
  live(h);
  h.P.onBus(statusMsg(chipFor('tackled', { tackle: 'scramble', until: NOW0 + 9_000 }), 'alert', [], KEYS[1]));
  assert.equal(chipEl(), null);
  assert.equal(root.hasAttribute('data-level'), false);
  h.close();
});

test('stalled clock ticks once a second, text only; no tick without a clock', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: NOW0 });
  const h = harness();
  live(h);
  let renders = 0, kicks = 0;
  const render = h.P.render.bind(h.P), kick = h.P.kick.bind(h.P);
  h.P.render = () => { renders++; render(); };
  h.P.kick = (...a: unknown[]) => { kicks++; return kick(...a); };
  h.P.onBus(statusMsg(chipFor('tackled', { tackle: 'scramble', until: NOW0 + 9_000 }), 'alert'));
  assert.equal(h.P.clockTimer, null, 'tackled has no clock');
  h.P.onBus(statusMsg(chipFor('miningStalled', { since: NOW0 - 100_000, lastVolley: NOW0 - 400_000, expectedMs: 94_000 }), 'attention'));
  const clock = root.querySelector('[data-t="chip-clock"]')!;
  assert.equal(clock.className, 'mc-ov-chip-d');
  assert.equal(clock.textContent, '6:40');
  assert.equal(clock.getAttribute('data-since'), String(NOW0 - 400_000), 'an absolute start on the PC clock');
  assert.notEqual(h.P.clockTimer, null);
  const label = chipEl()!.getAttribute('aria-label');
  assert.equal(label, 'Mining stalled');
  const r0 = renders, k0 = kicks;
  t.mock.timers.tick(1000);
  assert.equal(clock.textContent, '6:41');
  t.mock.timers.tick(4000);
  assert.equal(clock.textContent, '6:45');
  assert.equal(chipEl()!.getAttribute('aria-label'), 'Mining stalled', 'the ticking clock is never in the aria-label');
  assert.match(chipEl()!.getAttribute('title')!, /^No mining cycle for 6:45; the usual cycle is 94 s\./);
  assert.equal(renders, r0, 'a tick never renders');
  assert.equal(kicks, k0, 'a tick never kicks');
  // the clock goes: no timer any more
  h.P.onBus(statusMsg(chipFor('miningActive', { expectedMs: 94_000 }), 'none'));
  assert.equal(h.P.clockTimer, null);
  // band hidden: a stalled status has no chip, so no clock and no timer
  h.P.onBus(statusMsg(chipFor('miningStalled', { since: NOW0 - 100_000, lastVolley: NOW0 - 400_000 }), 'attention'));
  assert.notEqual(h.P.clockTimer, null);
  const p2 = defaultProfile('p2', 'P2'); p2.label.show = false;
  h.P.onBus({ t: 'config', profile: p2, settings: h.P.settings, skipped: [] });
  assert.equal(h.P.clockTimer, null);
  h.close();
});

// ---- status looks: Chip and Strip on the overlay page ---------------------------------------------------------------------------------------
const segEl = (): FakeEl | null => root.querySelector('[data-t="seg"]');
const html = (e: FakeEl): string => `${e.tag}.${e.className}[${[...e.attrs].map(([k, v]) => `${k}=${v}`).join(' ')}]{${e.text}${e.children.map(html).join('')}}`;

test('Chip look: no data-look attribute and the markup is unchanged', () => {
  const h = harness();
  live(h);
  h.P.onBus(statusMsg(chipFor('attack', { dpsIn: 120 }), 'alert'));
  assert.equal(root.hasAttribute('data-look'), false);
  assert.deepEqual(kinds(), ['name', 'chip']);
  assert.equal(segEl(), null);
  h.close();
});

test('Strip: data-look, and the band holds lock, skip, name, then the segment with icon, word, detail and +N', () => {
  const h = harness();
  live(h, (p) => { p.look = 'strip'; p.locked = true; });
  h.P.onBus({ t: 'config', profile: h.P.profile, settings: h.P.settings, skipped: [KEY] });
  h.P.onBus(statusMsg(chipFor('attack', { dpsIn: 120 }), 'alert', ['jammed', 'miningStopped']));
  assert.equal(root.getAttribute('data-look'), 'strip');
  assert.equal(root.getAttribute('data-level'), 'alert');
  assert.deepEqual(kinds(), ['lock', 'skip', 'name', 'seg']);
  assert.equal(root.querySelectorAll('[data-t="chip"]').length, 0);
  const s = segEl()!;
  assert.equal(s.className, 'mc-ov-seg');
  assert.equal(s.getAttribute('data-chip'), 'attack');
  assert.equal(s.getAttribute('role'), 'img');
  assert.equal(s.getAttribute('aria-label'), 'Under attack, 120 in, 2 more');
  assert.equal(s.getAttribute('title'), 'Taking 120 HP/s of damage.\nAlso: Jammed, Mining stopped.');
  assert.equal(s.children[0].tag, 'svg');
  assert.equal(s.children[0].children[0].getAttribute('href'), '#mc-i-attack');
  assert.deepEqual(s.children.slice(1).map((x) => [x.className, x.textContent, x.getAttribute('data-t')]),
    [['mc-ov-seg-w', 'Under attack', null], ['mc-ov-seg-d', '120 in', null], ['mc-ov-seg-n', '+2', 'seg-more']]);
  assert.equal(root.getAttribute('title'), null, 'the segment carries the tooltip, the root none');
  h.close();
});

test('Strip: no "+N" without other chips; compact has no detail; the name hidden leaves the segment alone in the band', () => {
  const h = harness();
  live(h, (p) => { p.look = 'strip'; p.label.show = false; });
  h.P.onBus(statusMsg(chipFor('tackled', { tackle: 'scramble' }), 'alert'));
  assert.deepEqual(kinds(), ['seg']);
  assert.equal(segEl()!.getAttribute('aria-label'), 'Tackled, scramble');
  assert.equal(root.querySelector('[data-t="seg-more"]'), null);
  h.P.density = 'compact'; h.P.render();
  assert.deepEqual(segEl()!.children.slice(1).map((x) => x.className), ['mc-ov-seg-w']);
  h.close();
});

test('Strip: no status shows the name, or an empty band when the name is hidden', () => {
  const h = harness();
  live(h, (p) => { p.look = 'strip'; });
  assert.deepEqual(kinds(), ['name']);
  const p2 = defaultProfile('p2', 'P2'); p2.look = 'strip'; p2.label.show = false;
  h.P.onBus({ t: 'config', profile: p2, settings: h.P.settings, skipped: [] });
  assert.deepEqual(kinds(), []);
  assert.notEqual(strip(), null, 'the band exists, empty');
  h.close();
});

test('Strip: unavailable and closed draw no segment, the band carries the state message, the root title carries the status', () => {
  const h = harness();
  live(h, (p) => { p.look = 'strip'; });
  h.P.onBus(statusMsg(chipFor('attack', { dpsIn: 120 }), 'alert'));
  h.P.slotState = 'unavailable'; h.P.render();
  assert.equal(segEl(), null);
  assert.deepEqual(kinds(), ['name', 'state-msg']);
  assert.equal(root.getAttribute('title'), 'Taking 120 HP/s of damage.');
  assert.equal(root.getAttribute('data-level'), 'alert');
  h.P.slotState = 'closed'; h.P.render();
  assert.equal(segEl(), null);
  assert.equal(root.hasAttribute('data-level'), false);
  h.close();
});

test('Strip: the stalled clock is data-t chip-clock in the segment and ticks once a second', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: NOW0 });
  const h = harness();
  live(h, (p) => { p.look = 'strip'; });
  h.P.onBus(statusMsg(chipFor('miningStalled', { since: NOW0 - 100_000, lastVolley: NOW0 - 400_000, expectedMs: 94_000 }), 'attention'));
  const clock = root.querySelector('[data-t="chip-clock"]')!;
  assert.equal(clock.className, 'mc-ov-seg-d');
  assert.equal(clock.textContent, '6:40');
  assert.equal(segEl()!.getAttribute('aria-label'), 'Mining stalled');
  assert.notEqual(h.P.clockTimer, null);
  t.mock.timers.tick(5000);
  assert.equal(clock.textContent, '6:45');
  assert.match(segEl()!.getAttribute('title')!, /^No mining cycle for 6:45; the usual cycle is 94 s\./);
  assert.equal(segEl()!.getAttribute('aria-label'), 'Mining stalled', 'the ticking clock is never in the aria-label');
  h.P.onBus(statusMsg(null, 'none'));
  assert.equal(h.P.clockTimer, null);
  h.close();
});

test('Badges: data-look badges, no chip in the band, the root title carries the status', () => {
  const h = harness();
  live(h, (p) => { p.look = 'badges'; });
  h.P.onBus(statusMsg(chipFor('tackled', { tackle: 'scramble' }), 'alert', ['attack']));
  assert.equal(root.getAttribute('data-look'), 'badges');
  assert.deepEqual(kinds(), ['name']);
  assert.equal(chipEl(), null); assert.equal(segEl(), null);
  assert.equal(root.getAttribute('title'), 'Warp scrambled. This ship cannot warp or use a microwarpdrive.\nAlso: Under attack.');
  assert.equal(root.getAttribute('data-level'), 'alert');
  h.close();
});

test('switching look live re-renders without a reload (config message) and Chip restores the old markup', () => {
  const h = harness();
  live(h);
  h.P.onBus(statusMsg(chipFor('attack', { dpsIn: 120 }), 'alert', ['jammed']));
  const chipHtml = html(strip());
  for (const look of ['strip', 'badges', 'chip'] as const) {
    const p = defaultProfile('p1', 'P'); p.look = look;
    h.P.onBus({ t: 'config', profile: p, settings: h.P.settings, skipped: [] });
    assert.equal(root.getAttribute('data-look'), look === 'chip' ? null : look, look);
    assert.equal(segEl() !== null, look === 'strip', look);
    assert.equal(chipEl() !== null, look === 'chip', look);
  }
  assert.equal(html(strip()), chipHtml, 'back on Chip the band is byte-identical');
  h.close();
});

test('Badges look: the band carries no chip; a bfallback makes the thumbnail draw its Chip (data-look stays badges) and its end takes it away', () => {
  const h = harness();
  live(h, (p) => { p.look = 'badges'; });
  h.P.onBus(statusMsg(chipFor('attack', { dpsIn: 120 }), 'alert', ['jammed']));
  assert.equal(root.getAttribute('data-look'), 'badges');
  assert.equal(chipEl(), null);
  assert.equal(root.getAttribute('title'), 'Taking 120 HP/s of damage.\nAlso: Jammed.');
  h.P.onBus({ t: 'bfallback', overlayKey: KEYS[1], on: true }); // another thumbnail's
  assert.equal(chipEl(), null);
  h.P.onBus({ t: 'bfallback', overlayKey: KEY, on: true });
  assert.equal(root.getAttribute('data-look'), 'badges');
  assert.equal(chipEl()!.getAttribute('data-chip'), 'attack');
  assert.equal(root.getAttribute('title'), null);
  h.P.onBus({ t: 'bfallback', overlayKey: KEY, on: false });
  assert.equal(chipEl(), null);
  assert.equal(root.getAttribute('title'), 'Taking 120 HP/s of damage.\nAlso: Jammed.');
  h.close();
});

test('row 41: a selection message sets data-selected for this key only and removes it again', () => {
  const h = harness();
  live(h);
  assert.equal(root.getAttribute('data-selected'), null);
  h.P.onBus({ t: 'selection', overlayKey: KEYS[1], selected: true }); // another thumbnail's
  assert.equal(root.getAttribute('data-selected'), null);
  h.P.onBus({ t: 'selection', overlayKey: KEY, selected: true });
  assert.equal(root.getAttribute('data-selected'), '1');
  h.P.onBus({ t: 'selection', overlayKey: KEY, selected: false });
  assert.equal(root.getAttribute('data-selected'), null);
  h.close();
});

test('row 41: Shift+right click posts select once, a Shift drag past 4 DIP posts none', async () => {
  const h = harness();
  live(h);
  const ptr = (type: string, o: Any = {}): Any => ({ slotId: 0, type, button: 2, buttons: 2, x: 0, y: 0, screenX: 500, screenY: 400, ctrl: false, shift: true, alt: false, meta: false, ...o });
  h.P.onPointer(ptr('enter', { button: 0, buttons: 0 }));
  h.P.onPointer(ptr('down'));
  h.P.onPointer(ptr('up', { buttons: 0, screenX: 502 }));
  assert.deepEqual(h.posted.filter((m: Any) => m.t === 'select'), [{ t: 'select', overlayKey: KEY }]);
  h.P.onPointer(ptr('down'));
  h.P.onPointer(ptr('move', { screenX: 540 }));
  h.P.onPointer(ptr('up', { buttons: 0, screenX: 540 }));
  assert.equal(h.posted.filter((m: Any) => m.t === 'select').length, 1);
  h.close();
});

// ---- status looks: the badge overlay follows zoom, resize and reverts --------------------------------------------------------------------------
const BADGE = 200;
const ptr = (type: string, extra: Any = {}): Any => ({ slotId: 1, type, button: 0, buttons: 0, x: 0, y: 0, screenX: 10, screenY: 10, ctrl: false, shift: false, alt: false, meta: false, ...extra });
const ids = (b: { id: number }[]): number[] => b.map((i) => i.id);

test('a hover zoom and its end put the thumbnail and the badge overlay into ONE setBounds batch each, the badge getting the thumbnail\'s rect', async () => {
  const h = harness();
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  const b0 = await zoomed(h, 2);
  assert.ok(h.bounds.width > b0.width);
  assert.equal(h.batches.length, 1, 'one call for the zoom');
  assert.deepEqual(ids(h.batches[0]), [1, BADGE]);
  assert.deepEqual(h.batches[0][1].bounds, h.batches[0][0].bounds);
  h.P.input = { drag: null, hover: false };
  h.P.kick();
  await h.settle();
  assert.equal(h.batches.length, 2, 'one call for the un-zoom');
  assert.deepEqual(ids(h.batches[1]), [1, BADGE]);
  assert.deepEqual(h.batches[1][1].bounds, b0);
  assert.deepEqual(h.batches[1][0].bounds, b0);
  h.close();
});

test('a wheel resize moves both in one batch; a place that only moves (same size) and a drag step ask for the thumbnail alone (the host moves the child)', async () => {
  const h = harness();
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  h.P.onWindows([win(5)]);
  await h.settle();
  h.P.act({ kind: 'resize', factor: 1.25 }, ev);
  await sleep(500);
  await h.settle();
  const resized = h.batches.filter((b) => b.length === 2);
  assert.ok(resized.length >= 1, JSON.stringify(h.batches));
  assert.deepEqual(resized[0][1].bounds, resized[0][0].bounds);
  const n = h.batches.length;
  const cur = h.bounds;
  h.P.onBus({ t: 'place', overlayKey: KEY, bounds: { x: cur.x + 50, y: cur.y + 20, width: cur.width, height: cur.height } });
  await h.settle();
  assert.equal(h.batches.length, n + 1);
  assert.deepEqual(ids(h.batches[n]), [1], 'a move: no extra item');
  h.close();
});

test('without a badge overlay every batch has the thumbnail alone, as before; bbound null takes the badge away again', async () => {
  const h = harness();
  await zoomed(h, 2);
  assert.ok(h.batches.length >= 1 && h.batches.every((b) => b.length === 1));
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: null });
  h.P.onBus({ t: 'bbound', overlayKey: KEYS[1], badgeId: BADGE }); // another thumbnail's
  h.P.input = { drag: null, hover: false };
  h.P.kick();
  await h.settle();
  assert.ok(h.batches.every((b) => b.length === 1));
  h.close();
});

test('a refused zoom batch (bad_params) changes nothing for either overlay and asks for nothing more; a slot refusal after a grown batch reverts BOTH in one batch', async () => {
  const h = harness();
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  h.hooks.setBounds = async () => { throw err('bad_params'); };
  h.P.settings = { snap: true, zoomOnHover: true, zoomFactor: 2, hideDelayMs: 0 };
  h.P.onWindows([win(5)]);
  await h.settle();
  h.P.input = { drag: null, hover: true };
  h.P.kick();
  await h.settle();
  assert.equal(h.batches.length, 1, 'one attempt');
  assert.deepEqual(ids(h.batches[0]), [1, BADGE]);
  assert.deepEqual(h.bounds, { x: 100, y: 100, width: 384, height: 216 });
  assert.deepEqual(h.posted.filter((m: Any) => m.t === 'error').map((m: Any) => m.code), ['bad_params']);
  h.close();
  // the slot refuses the grown size: the overlay is put back, and the badge with it
  const g = harness();
  g.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  g.hooks.update = async (p: Any) => { if (p.rect && p.rect.width > 380) throw err('bad_params'); return true; };
  await zoomed(g, 2);
  const grown = g.batches.filter((b) => b[0].bounds.width > 384);
  assert.ok(grown.length >= 1);
  assert.ok(g.batches.every((b) => b.length === 2 && b[1].bounds.width === b[0].bounds.width && b[1].bounds.height === b[0].bounds.height), JSON.stringify(g.batches));
  assert.equal(g.bounds.width, 384, 'back at the base');
  g.close();
});

test('a badge overlay the host no longer knows (not_found) is dropped from the batch and the thumbnail still moves', async () => {
  const h = harness();
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  h.hooks.setBounds = async () => { if (h.batches[h.batches.length - 1].length === 2) throw err('not_found'); };
  const b0 = await zoomed(h, 2);
  assert.ok(h.bounds.width > b0.width, 'the thumbnail zoomed');
  assert.deepEqual(h.batches.map(ids), [[1, BADGE], [1]]);
  assert.equal(h.P.badgeId, null);
  assert.deepEqual(h.posted.filter((m: Any) => m.t === 'error'), [], 'not reported');
  h.close();
});

test('the pointer entering and leaving the slot is told to the badge page (bhover), only while a badge overlay exists; bbound tells it the hover that is now', () => {
  const h = harness();
  h.P.onPointer(ptr('enter'));
  h.P.onPointer(ptr('leave'));
  assert.deepEqual(h.posted, [], 'no badge overlay: nothing posted');
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  assert.deepEqual(h.posted, [{ t: 'bhover', overlayKey: KEY, hover: false }]);
  h.posted.length = 0;
  h.P.onPointer(ptr('enter'));
  h.P.onPointer(ptr('move'));
  h.P.onPointer(ptr('leave'));
  assert.deepEqual(h.posted, [{ t: 'bhover', overlayKey: KEY, hover: true }, { t: 'bhover', overlayKey: KEY, hover: false }]);
  h.close();
});

test('badge overlay: zoomed when it opens, it is put at the zoomed rect (not the base) in one batch of its own', async () => {
  const h = harness();
  const b0 = await zoomed(h, 2);
  const zr = { ...h.bounds };
  assert.ok(zr.width > b0.width);
  const n = h.batches.length;
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  await h.settle();
  const sync = h.batches.slice(n);
  assert.equal(sync.length, 1, JSON.stringify(sync));
  assert.deepEqual(sync[0], [{ id: BADGE, bounds: zr }]);
  h.P.input = { drag: null, hover: false };
  h.P.kick();
  await h.settle();
  const last = h.batches[h.batches.length - 1];
  assert.deepEqual(ids(last), [1, BADGE], 'the un-zoom takes it back with the thumbnail');
  h.close();
});

test('badge overlay: idle and unzoomed when it opens, no extra batch; bslot goes out only for a non-live slot and when the state changes', async () => {
  const h = harness();
  h.P.onWindows([win(5)]);
  await h.settle();
  const n = h.batches.length;
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  await h.settle();
  assert.equal(h.batches.length, n);
  assert.deepEqual(h.posted.filter((m: Any) => m.t === 'bslot'), []);
  h.P.slotState = 'unavailable'; h.P.render(); h.P.render();
  assert.deepEqual(h.posted.filter((m: Any) => m.t === 'bslot'), [{ t: 'bslot', overlayKey: KEY, state: 'unavailable' }]);
  h.P.slotState = 'live'; h.P.render();
  assert.deepEqual(h.posted.filter((m: Any) => m.t === 'bslot').pop(), { t: 'bslot', overlayKey: KEY, state: 'live' });
  h.close();
});

// ---- more cases of the status looks --------------------------------------------------------------------------------------------------------------------
test('F1: snap targets are thumbnails only: this thumbnail\'s own badge overlay (same rect) is not a target', async () => {
  const h = harness();
  const r = { x: 100, y: 100, width: 384, height: 216 };
  h.hooks.list = async () => [
    { id: 1, type: 'thumb', key: KEY, bounds: { ...r }, visible: true },
    { id: BADGE, type: 'badge', key: null, bounds: { ...r }, visible: true },
    { id: 7, type: 'thumb', key: KEYS[1], bounds: { x: 900, y: 100, width: 384, height: 216 }, visible: true },
  ];
  await h.P.loadOthers();
  assert.deepEqual(h.P.others, [{ x: 900, y: 100, width: 384, height: 216 }]);
  h.close();
});

test('F6: a not_found for an old badge id does not clear a newer badge id that arrived while the batch was in flight', async () => {
  const h = harness();
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  const d = pending<void>();
  h.hooks.setBounds = () => d.p;
  h.P.settings = { snap: true, zoomOnHover: true, zoomFactor: 2, hideDelayMs: 0 };
  h.P.onWindows([win(5)]);
  await h.until('slot', () => h.count('attach') === 1);
  await sleep(20);
  h.P.input = { drag: null, hover: true };
  h.P.kick();
  await h.until('batch in flight', () => h.batches.length >= 1 && h.batches[h.batches.length - 1].some((i) => i.id === BADGE));
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE + 1 }); // reopened under a new id
  d.reject(err('not_found'));
  await h.settle();
  assert.equal(h.P.badgeId, BADGE + 1);
  h.close();
});

test('F4: a repeated bbound (the badge page has bound) resends the non-live slot state and the hover', () => {
  const h = harness();
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  h.P.slotState = 'unavailable'; h.P.render();
  h.P.input = { drag: null, hover: true };
  h.posted.length = 0;
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  assert.deepEqual(h.posted, [{ t: 'bslot', overlayKey: KEY, state: 'unavailable' }, { t: 'bhover', overlayKey: KEY, hover: true }]);
  h.close();
});

test('F3: a badge overlay that opens during a drag is put at the thumbnail\'s applied rect (it was created at the older rect)', async () => {
  const h = harness();
  h.P.onWindows([win(5)]);
  await h.settle();
  const n = h.batches.length;
  h.P.input = { drag: { sx: 0, sy: 0, from: { ...h.bounds } }, hover: true };
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  await h.settle();
  assert.deepEqual(h.batches.slice(n), [[{ id: BADGE, bounds: { ...h.bounds } }]]);
  h.close();
});

test('F3: a badge overlay that opens within 350 ms of a wheel resize is put at the resized rect', async () => {
  const h = harness();
  h.P.onWindows([win(5)]);
  await h.settle();
  h.P.act({ kind: 'resize', factor: 1.25 }, ev);
  await h.settle();
  const n = h.batches.length;
  assert.ok(h.bounds.width > 384, 'resized');
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  await h.settle();
  assert.deepEqual(h.batches.slice(n), [[{ id: BADGE, bounds: { ...h.bounds } }]]);
  await sleep(450);
  h.close();
});

test('badge sync at open: a not_found for the synced id does not clear a newer badge id that arrived while the sync call was in flight', async () => {
  const h = harness();
  h.P.onWindows([win(5)]);
  await h.settle();
  const d = pending<void>();
  let first = true;
  h.hooks.setBounds = async () => { if (first) { first = false; await d.p; } }; // only the first call (the old id's) is held and refused
  h.P.input = { drag: { sx: 0, sy: 0, from: { ...h.bounds } }, hover: true };
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  await h.until('the sync call is in flight', () => h.batches.some((b) => b.length === 1 && b[0].id === BADGE));
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE + 1 }); // reopened under a new id meanwhile
  d.reject(err('not_found'));
  await h.settle();
  assert.equal(h.P.badgeId, BADGE + 1);
  h.close();
});

test('badge sync at open: a refused sync call (rate_limited) is asked again on the next round, and a not_found drops the id without asking again', async () => {
  const h = harness();
  h.P.onWindows([win(5)]);
  await h.settle();
  let refuse = 1;
  h.hooks.setBounds = async () => { if (refuse > 0) { refuse--; throw err('rate_limited'); } };
  h.P.input = { drag: { sx: 0, sy: 0, from: { ...h.bounds } }, hover: true };
  h.P.onBus({ t: 'bbound', overlayKey: KEY, badgeId: BADGE });
  await h.settle();
  const syncs = (): number => h.batches.filter((b) => b.length === 1 && b[0].id === BADGE).length;
  assert.equal(syncs(), 1, 'refused once');
  h.P.kick();
  await h.settle();
  assert.equal(syncs(), 2, 'asked again');
  h.P.kick();
  await h.settle();
  assert.equal(syncs(), 2, 'and then done');
  h.close();
});

// ---- the colour box ---------------------------------------------------------------------------------------------------------------------------
const tileOf = (): FakeEl | null => root.querySelector('[data-t="placeholder"]');
const cfg = (h: ReturnType<typeof harness>, ph: { all: boolean; color: string; chars: Record<string, string> } | undefined): void => {
  const q = { ...h.P.profile, placeholder: ph };
  h.P.onBus({ t: 'config', profile: q, settings: h.P.settings, skipped: [] });
};
const BOX = { all: false, color: '#0b0f16', chars: { [KEY]: '#112233' } };
const fire = (type: string, e: Any): Any => {
  const ev = { target: root, pointerId: 3, button: 0, buttons: 0, screenX: 500, screenY: 400, ctrlKey: false, shiftKey: false, altKey: false, deltaY: 0, preventDefault() { (this as Any).prevented = true; }, ...e };
  for (const f of doc.get(type) ?? []) f(ev);
  return ev;
};

test('PH1: box on draws the tile first, then detaches the slot (data-state stays live)', async () => {
  const h = harness();
  h.P.onWindows([win(5)]);
  await h.settle();
  assert.equal(h.P.slot.id, 1);
  cfg(h, BOX);
  await h.settle();
  const t = tileOf();
  assert.ok(t !== null);
  assert.equal(root.children[0], t, 'first child of the root');
  const d = h.calls.filter((c) => c.fn === 'detach') as Any[];
  assert.deepEqual(d.map((c) => c.arg), [{ slotId: 1 }]);
  assert.equal(d[0].tile, true, 'the tile was there when detach was called');
  assert.equal(h.P.slot, null);
  assert.equal(h.P.slotRectApplied, null);
  assert.equal(h.count('attach'), 1);
  const r = slotRect(h.P.applied, h.P.chrome());
  assert.deepEqual([t.style.left, t.style.top, t.style.width, t.style.height], [`${r.x}px`, `${r.y}px`, `${r.width}px`, `${r.height}px`]);
  assert.equal(t.style.opacity, String(slotOpacity(h.P.profile.opacity, false, false)));
  assert.equal(root.props.get('--mc-ph-color'), '#112233');
  assert.equal(root.getAttribute('data-state'), 'live');
  assert.equal(t.textContent, '');
  h.close();
});

test('PH2: box off attaches again and removes the tile only after the attach resolved', async () => {
  const h = harness();
  cfg(h, BOX);
  h.P.onWindows([win(5)]);
  await h.settle();
  assert.ok(tileOf() !== null);
  assert.equal(h.count('attach'), 0);
  const d = pending<{ slotId: number }>();
  h.hooks.attach = () => d.p;
  cfg(h, undefined);
  await h.until('attach started', () => h.count('attach') === 1);
  assert.ok(tileOf() !== null, 'the tile stays while the attach is in flight');
  d.resolve({ slotId: 9 });
  await h.settle();
  assert.equal(h.P.slot.id, 9);
  assert.equal(tileOf(), null);
  assert.equal(root.props.has('--mc-ph-color'), false);
  h.close();
});

test('PH2: a failed attach after box off keeps the tile and the failure path of a live slot', async () => {
  const h = harness();
  cfg(h, BOX);
  h.P.onWindows([win(5)]);
  await h.settle();
  h.hooks.attach = () => Promise.reject(err('not_available'));
  cfg(h, undefined);
  await h.settle();
  assert.ok(tileOf() !== null);
  assert.equal(h.P.slot, null);
  assert.deepEqual(h.posted.map((m: Any) => m.code), ['not_available']);
  h.close();
});

test('PH3: an attach in flight when the box goes on is detached as soon as it resolves', async () => {
  const h = harness(), d = pending<{ slotId: number }>();
  h.hooks.attach = () => d.p;
  h.P.onWindows([win(5)]);
  await h.until('attach started', () => h.count('attach') === 1);
  cfg(h, BOX);
  const next = pending<void>();
  h.hooks.self = () => next.p; // hold the next round's self(): its syncBox must not be what detaches the slot
  const selfs0 = h.selfs;
  d.resolve({ slotId: 7 });
  await h.until('the next round started', () => h.selfs > selfs0);
  assert.equal(h.P.slot, null, 'the late slot is never kept');
  assert.equal(h.calls.filter((c) => c.fn === 'detach').length, 1, 'detached by the attach path itself');
  next.resolve();
  h.hooks.self = undefined;
  await h.settle();
  const dd = h.calls.filter((c) => c.fn === 'detach') as Any[];
  assert.deepEqual(dd.map((c) => c.arg), [{ slotId: 7 }]);
  assert.equal(dd[0].tile, true, 'box first, then detach');
  assert.equal(h.P.slot, null);
  assert.ok(tileOf() !== null);
  assert.equal(h.count('attach'), 1);
  assert.equal(root.getAttribute('data-state'), 'live');
  h.close();
});

test('PH4: bind and window updates never attach while boxed', async () => {
  const h = harness();
  cfg(h, BOX);
  h.P.onWindows([win(5)]);
  await h.settle();
  h.P.onBus({ t: 'bind', overlayKey: KEY, windowId: 5, name: 'Pilot' });
  await h.settle();
  h.P.onWindows([win(6)]);
  h.P.onBus({ t: 'bind', overlayKey: KEY, windowId: 6, name: 'Pilot' });
  await h.settle();
  assert.equal(h.count('attach'), 0);
  assert.equal(h.count('update'), 0);
  assert.equal(h.P.windowId, 6);
  assert.ok(tileOf() !== null);
  h.close();
});

test('a colour change while boxed touches no slot call and keeps the tile', async () => {
  const h = harness();
  cfg(h, BOX);
  h.P.onWindows([win(5)]);
  await h.settle();
  const t = tileOf(), n = h.calls.length;
  cfg(h, { all: false, color: '#0b0f16', chars: { [KEY]: '#abcdef' } });
  await h.settle();
  assert.equal(root.props.get('--mc-ph-color'), '#abcdef');
  assert.equal(tileOf(), t);
  assert.equal(h.calls.length, n);
  h.close();
});

test('a geometry change while boxed moves the tile (no hover zoom on it)', async () => {
  const h = harness();
  h.P.settings = { snap: true, zoomOnHover: true, zoomFactor: 2, hideDelayMs: 0 };
  cfg(h, BOX);
  h.P.onWindows([win(5)]);
  await h.settle();
  h.P.input = { drag: null, hover: true };
  h.P.kick();
  await h.settle();
  assert.equal(h.bounds.width, 384, 'no zoom');
  h.P.onBus({ t: 'place', overlayKey: KEY, bounds: { x: 300, y: 300, width: 500, height: 300 } });
  await h.settle();
  const t = tileOf()!, r = slotRect(h.P.applied, h.P.chrome());
  assert.equal(h.P.applied.width, 500);
  assert.deepEqual([t.style.width, t.style.height], [`${r.width}px`, `${r.height}px`]);
  assert.equal(t.style.opacity, '1', 'hovered: full opacity');
  h.close();
});

test('a window that closes while boxed removes the tile and shows Window closed', async () => {
  for (const how of ['bind', 'list'] as const) {
    const h = harness();
    cfg(h, BOX);
    h.P.onWindows([win(5)]);
    await h.settle();
    assert.ok(tileOf() !== null);
    if (how === 'bind') h.P.onBus({ t: 'bind', overlayKey: KEY, windowId: null, name: null }); else h.P.onWindows([]);
    await h.settle();
    assert.equal(tileOf(), null, how);
    assert.equal(root.getAttribute('data-state'), 'closed', how);
    assert.equal(root.querySelector('[data-t="state-msg"]')?.textContent, 'Window closed', how);
    assert.equal(h.count('attach'), 0);
    h.close();
  }
});

test('a returning window is boxed again, not attached', async () => {
  const h = harness();
  cfg(h, BOX);
  h.P.onWindows([win(5)]);
  await h.settle();
  h.P.onWindows([]);
  await h.settle();
  h.P.onWindows([win(8)]);
  await h.settle();
  assert.ok(tileOf() !== null);
  assert.equal(root.getAttribute('data-state'), 'live');
  assert.equal(h.count('attach'), 0);
  h.close();
});

test('"all" boxes a login window too', async () => {
  const h = harness('login:1');
  h.P.onBus({ t: 'config', profile: { ...h.P.profile, placeholder: { all: true, color: '#334455', chars: {} } }, settings: h.P.settings, skipped: [] });
  h.P.onBus({ t: 'bind', overlayKey: 'login:1', windowId: 5, name: null });
  h.P.onWindows([win(5, null, 'login')]);
  await h.settle();
  assert.ok(tileOf() !== null);
  assert.equal(root.props.get('--mc-ph-color'), '#334455');
  assert.equal(h.count('attach'), 0);
  h.close();
});

test('PH5: DOM pointer on a boxed tile focuses on left-down, moves on right-drag with capture, resizes on the wheel', async () => {
  const h = harness();
  cfg(h, BOX);
  h.P.onWindows([win(5)]);
  await h.settle();
  const f = fire('pointerenter', {});
  void f;
  assert.equal(h.P.input.hover, true);
  fire('pointerdown', { button: 0, buttons: 1 });
  assert.deepEqual(h.calls.filter((c) => c.fn === 'focus').map((c) => c.arg), [{ id: 5 }]);
  fire('pointerdown', { button: 0, buttons: 1, ctrlKey: true });
  assert.equal(h.count('minimize'), 1, 'ctrl+click is the user press');
  const ctx = fire('contextmenu', {});
  assert.equal(ctx.prevented, true);
  const b0 = { ...h.P.base };
  fire('pointerdown', { button: 2, buttons: 2, screenX: 500, screenY: 400 });
  assert.deepEqual(root.captured, [3]);
  fire('pointermove', { button: -1, buttons: 2, screenX: 540, screenY: 430 });
  await h.settle();
  assert.equal(h.P.base.x, b0.x + 40);
  assert.equal(h.P.base.y, b0.y + 30);
  fire('pointerup', { button: 2, buttons: 0, screenX: 540, screenY: 430 });
  assert.equal(h.P.input.drag, null);
  const w0 = h.P.base.width;
  fire('wheel', { deltaY: -100 });
  await h.settle();
  assert.ok(h.P.base.width > w0);
  fire('pointerleave', {});
  assert.equal(h.P.input.hover, false);
  h.close();
});

test('PH5: a stale drag ends on lostpointercapture', async () => {
  const h = harness();
  cfg(h, BOX);
  h.P.onWindows([win(5)]);
  await h.settle();
  fire('pointerenter', {});
  fire('pointerdown', { button: 2, buttons: 2 });
  assert.notEqual(h.P.input.drag, null);
  fire('lostpointercapture', {});
  assert.equal(h.P.input.drag, null);
  h.close();
});

test('PH5: the DOM handlers do nothing while a live slot exists (no double input)', async () => {
  const h = harness();
  h.P.onWindows([win(5)]);
  await h.settle();
  assert.ok(h.P.slot !== null);
  fire('pointerenter', {});
  fire('pointerdown', { button: 0, buttons: 1 });
  fire('pointerdown', { button: 2, buttons: 2 });
  fire('wheel', { deltaY: -100 });
  assert.equal(h.count('focus'), 0);
  assert.equal(h.P.input.hover, false);
  assert.equal(h.P.input.drag, null);
  assert.deepEqual(root.captured, []);
  h.close();
});

test('PH5: a box-off attach in flight (tile shown, no slot) takes the DOM pointer; once the slot is there the DOM does nothing', async () => {
  const h = harness();
  cfg(h, BOX);
  h.P.onWindows([win(5)]);
  await h.settle();
  const d = pending<{ slotId: number }>();
  h.hooks.attach = () => d.p;
  cfg(h, undefined);
  await h.until('attach started', () => h.count('attach') === 1);
  assert.ok(tileOf() !== null && h.P.slot === null);
  fire('pointerenter', {});
  assert.equal(h.P.input.hover, true, 'the tile acts');
  fire('pointerdown', { button: 0, buttons: 1 });
  assert.equal(h.count('focus'), 1);
  fire('pointerleave', {});
  h.P.slot = { id: 9, windowId: 5 }; // the slot is there, the tile may still be (the gap before it goes)
  fire('pointerenter', {});
  fire('pointerdown', { button: 0, buttons: 1 });
  fire('pointerdown', { button: 2, buttons: 2 });
  assert.equal(h.count('focus'), 1, 'no double input');
  assert.equal(h.P.input.hover, false);
  assert.equal(h.P.input.drag, null);
  h.P.slot = null;
  d.resolve({ slotId: 9 });
  await h.settle();
  h.close();
});

test('PH5: the wheel handler is registered non-passive and cancels the page scroll only while the tile carries the pointer', async () => {
  const h = harness();
  h.P.onWindows([win(5)]);
  await h.settle();
  assert.deepEqual(docOpts.get('wheel'), { passive: false });
  assert.equal(fire('wheel', { deltaY: -100 }).prevented, undefined, 'a live slot: not ours');
  cfg(h, BOX);
  await h.settle();
  assert.equal(fire('wheel', { deltaY: -100 }).prevented, true, 'boxed: ours');
  h.close();
});

test('a window the list dropped while live is never drawn as a box: box on shows "Window closed"', async () => {
  const h = harness();
  h.P.onWindows([win(5)]);
  await h.settle();
  h.P.onWindows([]); // gone; the host's slot closed event has not arrived
  assert.equal(h.P.slotState, 'live');
  const attaches = h.count('attach');
  cfg(h, BOX);
  await h.settle();
  assert.equal(tileOf(), null);
  assert.equal(root.getAttribute('data-state'), 'closed');
  assert.equal(h.P.slotState, 'closed');
  assert.equal(h.count('attach'), attaches);
  h.close();
});

// ---- the selected tile reports its group move and resize ---------------------------------------------------------------------------------------
test('row 41: a selected tile posts the offset since the drag began (gmove); an unselected one posts nothing', async () => {
  for (const sel of [true, false]) {
    const h = harness();
    live(h);
    if (sel) h.P.onBus({ t: 'selection', overlayKey: KEY, selected: true });
    h.P.input = { drag: { sx: 0, sy: 0, from: { ...h.bounds } }, hover: true };
    const b = h.P.base;
    h.P.act({ kind: 'move', to: { ...b, x: b.x + 10, y: b.y + 5 }, snap: false }, { ...ev, screenX: 300, screenY: 300 });
    h.P.act({ kind: 'move', to: { ...b, x: b.x + 30, y: b.y + 5 }, snap: false }, { ...ev, screenX: 320, screenY: 300 });
    const g = h.posted.filter((m: Any) => m.t === 'gmove');
    assert.deepEqual(g, sel ? [{ t: 'gmove', overlayKey: KEY, dx: 10, dy: 5 }, { t: 'gmove', overlayKey: KEY, dx: 30, dy: 5 }] : []);
    h.P.input = { drag: null, hover: true };
    h.P.act({ kind: 'moveEnd' }, ev);
    await h.settle();
    h.close();
  }
});

test('row 41: a wheel resize of a selected tile posts the size factor (gresize); an unselected tile posts none', async () => {
  for (const sel of [true, false]) {
    const h = harness();
    live(h);
    if (sel) h.P.onBus({ t: 'selection', overlayKey: KEY, selected: true });
    const w0 = h.P.base.width;
    h.P.act({ kind: 'resize', factor: 1.25 }, ev);
    const g = h.posted.filter((m: Any) => m.t === 'gresize');
    if (sel) { assert.equal(g.length, 1); assert.equal(g[0].factor, h.P.base.width / w0); assert.ok(g[0].factor > 1.2 && g[0].factor < 1.3); }
    else assert.deepEqual(g, []);
    await sleep(500);
    await h.settle();
    h.close();
  }
});

test('row 41: a place after the window was moved from outside makes the place rect the base', async () => {
  const h = harness();
  live(h);
  await h.settle();
  const want = { x: 640, y: 320, width: h.P.base.width, height: h.P.base.height };
  h.P.onBus({ t: 'place', overlayKey: KEY, bounds: want });
  await h.settle();
  assert.deepEqual(h.P.base, want);
  assert.deepEqual(h.bounds, want);
  h.close();
});

// ---- a tile of another program ---------------------------------------------------------------------------------------------------------------------
const OKEY = 'other:e40c292c:1';
const owin = (id: number, extra: Record<string, unknown> = {}) => ({ ...win(id, null, 'client'), kind: 'other', ...extra });

test('O2: an other tile shows the label the main page bound (the class), never a window title, whatever the window object carries', async () => {
  const h = harness(OKEY);
  h.P.onWindows([owin(5, { windowClass: 'obs', title: 'My secret title', name: 'Also secret', character: 'Not a pilot' })]);
  h.P.onBus({ t: 'bind', overlayKey: OKEY, windowId: 5, name: 'obs' });
  await h.settle();
  assert.equal(root.querySelector('[data-t="name"]')?.textContent, 'obs');
  assert.equal(h.count('attach'), 1);
  assert.ok(!root.textContent.includes('secret') && !root.textContent.includes('Not a pilot'));
  assert.equal(root.querySelector('[data-t="chip"]'), null);
  assert.equal(root.querySelector('[data-t="skip"]'), null);
  h.close();
});
test('O2: an unbound other tile takes no name from a listed window (no title, no character); the numbered label comes from the bind', async () => {
  const h = harness(OKEY);
  h.P.onWindows([owin(5, { windowClass: 'obs', title: 'My secret title', character: 'Not a pilot', key: OKEY })]);
  await h.settle();
  assert.equal(root.querySelector('[data-t="name"]'), null);
  h.P.onBus({ t: 'bind', overlayKey: OKEY, windowId: 5, name: 'obs 2' });
  await h.settle();
  assert.equal(root.querySelector('[data-t="name"]')?.textContent, 'obs 2');
  h.close();
});
test('O2: an other tile follows an other window only; a client or login window listed under its id is foreign, and a closed one says Window closed', async () => {
  const h = harness(OKEY);
  h.P.onWindows([owin(5, { windowClass: 'obs' })]);
  h.P.onBus({ t: 'bind', overlayKey: OKEY, windowId: 5, name: 'obs' });
  await h.settle();
  assert.equal(h.P.windowId, 5);
  h.P.onWindows([win(5, KEY)]); // the id is now a client window
  await h.settle();
  assert.equal(h.P.windowId, null);
  assert.equal(root.querySelector('[data-t="state-msg"]')?.textContent, 'Window closed');
  h.close();
});
test('O2: the profile colour box covers an other tile (no character colour), and the band keeps the class label', async () => {
  const h = harness(OKEY);
  cfg(h, { all: true, color: '#0b0f16', chars: { [KEY]: '#112233' } });
  h.P.onWindows([owin(5, { windowClass: 'obs' })]);
  h.P.onBus({ t: 'bind', overlayKey: OKEY, windowId: 5, name: 'obs' });
  await h.settle();
  assert.ok(root.querySelector('[data-t="placeholder"]') !== null);
  assert.equal(h.count('attach'), 0);
  assert.equal(root.props.get('--mc-ph-color'), '#0b0f16');
  assert.equal(root.querySelector('[data-t="name"]')?.textContent, 'obs');
  h.close();
});

// ---- motion: the strip and its chip are kept across renders; a chip that goes takes .mo-leave for --mc-dur-1 + 30 ms (at once at Off); the frame level and highlight stay instant ----
const THEME = (motion: 'full' | 'reduced' | 'off'): Any => ({ id: 't', name: 'T', scheme: 'dark', density: 'normal', motion, radius: 2,
  colors: { window: '#010101', background: '#020202', surface: '#030303', raised: '#040404', line: '#050505', text: '#060606', textMuted: '#070707', textDim: '#080808', ok: '#090909', warn: '#0a0a0a', bad: '#0b0b0b', own: '#4aa3ff' }, fonts: { display: 'D', body: 'B', mono: 'M' } });
const tick = (ms: number): void => mock.timers.tick(ms); // the leave timers run on the mock clock: 149 ms is still there, 150 is gone
const chipsNow = (): FakeEl[] => root.querySelectorAll('[data-t="chip"]');
const goneChips = (): FakeEl[] => chipsNow().filter((c) => c.className.split(' ').includes('mo-leave'));

test('M13: the theme level is written to the root as data-motion', () => {
  const h = harness(KEY, null);
  assert.equal(root.hasAttribute('data-motion'), false);
  h.P.applyTheme(THEME('reduced'));
  assert.equal(root.getAttribute('data-motion'), 'reduced');
  h.P.applyTheme(THEME('off'));
  assert.equal(root.getAttribute('data-motion'), 'off');
  h.close();
});

test('M13: a render with the same chip keeps the strip and the chip node (the fade does not replay) and updates the chip in place', () => {
  const h = harness();
  h.P.applyTheme(THEME('full'));
  live(h);
  h.P.onBus(statusMsg(chipFor('tackled', { tackle: 'scramble', until: NOW0 + 9_000 }), 'alert'));
  const s0 = strip(), c0 = chipEl()!;
  h.P.render();
  h.P.onBus({ t: 'state', activeWindowId: null, hidden: false });
  h.P.onBus(statusMsg(chipFor('tackled', { tackle: 'disruption', until: NOW0 + 9_000 }), 'alert', ['attack']));
  assert.equal(strip(), s0, 'the strip is the same node');
  assert.equal(chipEl(), c0, 'the chip is the same node');
  assert.equal(c0.getAttribute('aria-label'), 'Tackled, disruption');
  assert.deepEqual(kinds(), ['name', 'chip']);
  assert.equal(c0.children[0].tag, 'svg');
  assert.equal(goneChips().length, 0);
  h.close();
});

test('M13: a chip that goes takes .mo-leave, stays 150 ms, and is then removed; a chip of another id comes in beside it', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  h.P.applyTheme(THEME('full'));
  live(h);
  h.P.onBus(statusMsg(chipFor('tackled', { tackle: 'scramble', until: NOW0 + 9_000 }), 'alert'));
  const c0 = chipEl()!;
  h.P.onBus(statusMsg(chipFor('miningStopped', { reason: 'HoldFull' }), 'attention'));
  assert.equal(c0.className, 'mc-ov-chip mo-leave');
  assert.equal(c0.getAttribute('aria-hidden'), 'true');
  assert.equal(root.getAttribute('data-level'), 'attention', 'the frame level changes at once');
  const fresh = chipsNow().filter((c) => c !== c0);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].getAttribute('data-chip'), 'miningStopped');
  assert.equal(fresh[0].className, 'mc-ov-chip');
  tick(149);
  assert.equal(c0.parent !== null, true, 'still there at 149 ms');
  h.P.render();
  assert.equal(c0.parent !== null, true, 'a render does not drop a leaving chip');
  tick(1);
  assert.equal(c0.parent, null, 'gone at 150 ms');
  assert.deepEqual(chipsNow(), fresh);
  h.close();
});

test('M13: the status clearing leaves the chip the same way; Off removes it at once', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  h.P.applyTheme(THEME('reduced'));
  live(h);
  h.P.onBus(statusMsg(chipFor('attack', { dpsIn: 120 }), 'alert'));
  const c0 = chipEl()!;
  h.P.onBus(statusMsg(null, 'none'));
  assert.equal(goneChips().length, 1);
  assert.equal(root.getAttribute('data-level'), null, 'the frame level is instant');
  tick(149);
  assert.equal(c0.parent !== null, true);
  tick(1);
  assert.equal(c0.parent, null);
  h.P.applyTheme(THEME('off'));
  h.P.onBus(statusMsg(chipFor('attack', { dpsIn: 120 }), 'alert'));
  const c1 = chipEl()!;
  h.P.onBus(statusMsg(null, 'none'));
  assert.equal(c1.parent, null, 'Off: removed in the same turn');
  assert.deepEqual(chipsNow(), []);
  h.close();
});

test('M13: the Strip look keys the segment the same way; switching look swaps the node', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  h.P.applyTheme(THEME('full'));
  live(h, (p) => { p.look = 'strip'; });
  h.P.onBus(statusMsg(chipFor('miningStopped', { reason: 'HoldFull' }), 'attention'));
  const s0 = root.querySelector('[data-t="seg"]')!;
  h.P.onBus(statusMsg(chipFor('miningStopped', { reason: 'HoldFull' }), 'attention', ['attack']));
  assert.equal(root.querySelector('[data-t="seg"]'), s0);
  assert.equal(root.querySelector('[data-t="seg-more"]')!.textContent, '+1');
  h.P.onBus(statusMsg(null, 'none'));
  assert.equal(s0.className, 'mc-ov-seg mo-leave');
  tick(150);
  assert.equal(s0.parent, null);
  h.close();
});

test('M13: a band that is hidden takes the strip and the leaving chips with it, at once', () => {
  const h = harness();
  h.P.applyTheme(THEME('full'));
  live(h);
  h.P.onBus(statusMsg(chipFor('attack', { dpsIn: 120 }), 'alert'));
  h.P.onBus(statusMsg(null, 'none'));
  assert.equal(goneChips().length, 1);
  live(h, (p) => { p.label.show = false; });
  assert.equal(root.querySelector('[data-t="label"]'), null);
  assert.deepEqual(chipsNow(), []);
  h.close();
});

test('M13: a leaving chip keeps its place: lock and name stay in front, a swapped chip enters after the leaver', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  h.P.applyTheme(THEME('full'));
  live(h, (p) => { p.locked = true; });
  h.P.onBus(statusMsg(chipFor('tackled', { tackle: 'scramble', until: NOW0 + 9_000 }), 'alert'));
  const [lock, name] = strip().children;
  h.P.onBus(statusMsg(null, 'none'));
  assert.deepEqual(kinds(), ['lock', 'name', 'chip']);
  assert.equal(strip().children[2].className, 'mc-ov-chip mo-leave');
  assert.equal(strip().children[0], lock, 'the lock node is the same');
  assert.equal(strip().children[1], name, 'the name node is the same');
  h.P.onBus(statusMsg(chipFor('miningStopped', { reason: 'HoldFull' }), 'attention'));
  assert.deepEqual(kinds(), ['lock', 'name', 'chip', 'chip']);
  assert.deepEqual(strip().children.map((c) => c.className), ['mc-ov-lock', 'mc-ov-name', 'mc-ov-chip mo-leave', 'mc-ov-chip']);
  tick(150);
  assert.deepEqual(kinds(), ['lock', 'name', 'chip']);
  h.close();
});

test('M13: a render with the same order moves nothing (a moved node would replay its fade)', () => {
  const h = harness();
  h.P.applyTheme(THEME('full'));
  live(h, (p) => { p.locked = true; });
  h.P.onBus(statusMsg(chipFor('attack', { dpsIn: 120 }), 'alert'));
  const moves: string[] = [];
  const orig = FakeEl.prototype.insertBefore;
  FakeEl.prototype.insertBefore = function (this: FakeEl, c: FakeEl, ref: FakeEl | null) { moves.push(c.attrs.get('data-t') ?? '?'); return orig.call(this, c, ref); };
  try {
    h.P.render();
    h.P.onBus(statusMsg(chipFor('attack', { dpsIn: 130 }), 'alert'));
    h.P.onBus({ t: 'state', activeWindowId: null, hidden: false });
  } finally { FakeEl.prototype.insertBefore = orig; }
  assert.deepEqual(moves, []);
  h.close();
});

test('ask 2: the thumbnail page draws no ring and sets no highlight variable (the ring lives on the frame layer)', () => {
  const h = harness();
  try {
    live(h);
    assert.equal(root.props.has('--mc-hl-color'), false);
    assert.equal(root.props.has('--mc-hl-width'), false);
    assert.equal(root.children.some((c: Any) => c.className === 'mc-ov-frame'), false);
  } finally { h.close(); }
});
