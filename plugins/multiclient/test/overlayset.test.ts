// OverlaySet and the hotkey dispatch against a fake `eveCyno` (no host).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock } from './clock.js';
import { OverlaySet, type SyncCtx } from '../src/app/overlays.js';
import { Hotkeys } from '../src/app/hotkeys.js';
import { defaultProfile } from '../src/logic/profile.js';
import { LIMITS } from '../src/logic/limits.js';
import type { ToOverlay } from '../src/bus.js';
import type { DisplayLite, OverlayKey, Rect, WindowLite } from '../src/logic/types.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const R = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const D1: DisplayLite = { id: 1, bounds: R(0, 0, 1920, 1080), scaleFactor: 1 };
const key = (n: number): string => n.toString(16).padStart(32, '0');
const client = (id: number, k: string, active = false): WindowLite => ({ id, kind: 'client', key: k, active, minimized: false, bounds: R(0, 0, 640, 400) });
const login = (id: number): WindowLite => ({ id, kind: 'login', key: null, active: false, minimized: false, bounds: R(0, 0, 640, 400) });

function rig() {
  let nextId = 100;
  const calls: { fn: string; arg: Any }[] = [];
  const open = new Map<number, { key: string; bounds: Rect }>();
  const eve = {
    overlays: {
      create: async (p: Any) => { const id = nextId++; const bounds = p.bounds ?? R(0, 0, 384, 216); calls.push({ fn: 'create', arg: p }); open.set(id, { key: p.key, bounds }); return { id, type: p.type, key: p.key, bounds, visible: true }; },
      close: async (p: Any) => { calls.push({ fn: 'close', arg: p }); open.delete(p.id); return true as const; },
      update: async (p: Any) => { calls.push({ fn: 'update', arg: p }); return true as const; },
      raise: async (p: Any) => { calls.push({ fn: 'raise', arg: p }); return true as const; },
    },
  };
  const sent: ToOverlay[] = [];
  const set = new OverlaySet(eve as Any, (m) => sent.push(m));
  const ctx = (over: Partial<SyncCtx> = {}): SyncCtx => ({ layout: {}, displays: [D1], sizeOf: () => ({ width: 320, height: 180 }), names: {}, ...over });
  const count = (fn: string): number => calls.filter((c) => c.fn === fn).length;
  return { set, eve, calls, open, sent, ctx, count };
}

test('OverlaySet opens at most 32 thumbnails and cycling still reaches the 33rd', async () => {
  const r = rig();
  const wins = Array.from({ length: 33 }, (_, i) => client(i + 1, key(i + 1)));
  await r.set.sync(wins, r.ctx());
  assert.equal(r.count('create'), LIMITS.slots);
  assert.equal(r.set.size, 32);
  assert.equal(r.set.has(key(33)), false); // the 33rd client has no thumbnail ...
  // ... but the cycle still goes there: no group (empty = every client), press until it is focused
  const focused: number[] = [];
  let active = 1;
  const listed = (): Any[] => wins.map((w) => ({ ...w, active: w.id === active }));
  const eve = {
    windows: { list: async () => listed(), focus: async ({ id }: { id: number }) => { focused.push(id); active = id; return true; }, minimize: async () => true },
    hotkeys: { register: async () => [], list: async () => [], clear: async () => true, onPressed() {} },
  };
  const p = defaultProfile('p1', 'Default');
  p.groups = [{ id: 'g1', name: 'All', members: [], forward: ['F9'], backward: [], includeLogin: false }];
  const hk = new Hotkeys(eve as Any, { profile: () => p, names: () => ({}), skipped: () => new Set(), toggleHide: () => {}, urgentKey: () => null });
  for (let i = 0; i < 32; i++) await hk.press('g0.f0');
  assert.equal(focused.length, 32); // one switch per press
  assert.equal(focused[31], 33);
  assert.deepEqual(focused.slice(0, 3), [2, 3, 4]);
});

test('a stale overlay (its window gone) makes room for a new client; a live one is never evicted', async () => {
  const r = rig();
  const wins = Array.from({ length: 32 }, (_, i) => client(i + 1, key(i + 1)));
  await r.set.sync(wins, r.ctx());
  assert.equal(r.set.size, 32);
  const extra = client(99, key(99));
  await r.set.sync([...wins, extra], r.ctx());
  assert.equal(r.set.has(key(99)), false);
  assert.equal(r.count('close'), 0);
  await r.set.sync([...wins.slice(1), extra], r.ctx()); // client 1 left: its overlay is the stale one
  assert.equal(r.set.has(key(99)), true);
  assert.equal(r.set.has(key(1)), false);
  assert.equal(r.count('close'), 1);
  assert.equal(r.set.size, 32);
});

test('login windows take login:1.. in window-id order and renumber when one goes', async () => {
  const r = rig();
  await r.set.sync([login(7), login(5)], r.ctx());
  assert.equal(r.set.get('login:1')?.windowId, 5);
  assert.equal(r.set.get('login:2')?.windowId, 7);
  const id2 = r.set.get('login:2')!.id;
  await r.set.sync([login(7)], r.ctx()); // window 5 went away: 7 takes spot 1, spot 2 closes
  assert.equal(r.set.get('login:1')?.windowId, 7);
  assert.equal(r.set.has('login:2'), false);
  assert.ok(r.calls.some((c) => c.fn === 'close' && c.arg.id === id2));
  assert.equal(r.count('create'), 2);
});

test('a login window that logs in swaps its login overlay for the character overlay (row 93)', async () => {
  const r = rig();
  await r.set.sync([login(5)], r.ctx());
  assert.deepEqual([...r.set.keys()], ['login:1']);
  await r.set.sync([client(5, key(1))], r.ctx());
  assert.deepEqual([...r.set.keys()], [key(1)]);
  assert.equal(r.set.get(key(1))?.windowId, 5);
});

test('an overlay whose window left is kept (the band says closed) with a null window', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1)), client(2, key(2))], r.ctx());
  await r.set.sync([client(2, key(2))], r.ctx());
  assert.equal(r.set.get(key(1))?.windowId, null);
  assert.equal(r.set.get(key(2))?.windowId, 2);
  assert.equal(r.count('close'), 0);
});

test('a new overlay opens at its saved spot (fitted), else cascaded on the primary display, and the sync says which', async () => {
  const r = rig();
  const layout = { [key(1)]: R(100, 50, 320, 180), [key(2)]: R(5000, 5000, 320, 180) };
  const out = await r.set.sync([client(1, key(1)), client(2, key(2)), client(3, key(3)), client(4, key(4))], r.ctx({ layout }));
  const at = (k: string): Rect => r.calls.find((c) => c.fn === 'create' && c.arg.key === k)!.arg.bounds;
  assert.deepEqual(at(key(1)), R(100, 50, 320, 180));
  const f = at(key(2));
  assert.ok(f.x + f.width <= 1920 && f.y + f.height <= 1080 && f.x >= 0, 'fitted onto the display');
  assert.deepEqual(at(key(3)), R(2 * 32, 2 * 32, 320, 180)); // cascade index = overlays open before it
  assert.deepEqual(out.created.map((c) => [c.key, c.seeded]), [[key(1), false], [key(2), false], [key(3), true], [key(4), true]]);
});

test('apply: places fitted where the layout is off every display, exact elsewhere, nothing when already there', async () => {
  const r = rig();
  const layout: Record<string, Rect> = { [key(1)]: R(100, 50, 320, 180), [key(2)]: R(9000, 9000, 320, 180) };
  await r.set.sync([client(1, key(1)), client(2, key(2)), client(3, key(3))], r.ctx({ layout }));
  r.sent.length = 0;
  assert.equal(r.set.apply(layout, [D1]), 0); // key 2 was created fitted, so it is already at its target
  layout[key(1)] = R(200, 60, 320, 180);
  layout[key(2)] = R(-9000, -9000, 320, 180); // a monitor went away: this entry is off every display now
  assert.equal(r.set.apply(layout, [D1]), 2); // key 1 moved, key 2 fitted; key 3 has no entry
  const places = r.sent.filter((m) => m.t === 'place') as Extract<ToOverlay, { t: 'place' }>[];
  assert.deepEqual(places.map((m) => m.overlayKey).sort(), [key(1), key(2)].sort());
  assert.deepEqual(places.find((m) => m.overlayKey === key(1))!.bounds, R(200, 60, 320, 180));
  const f = places.find((m) => m.overlayKey === key(2))!.bounds;
  assert.ok(f.x >= 0 && f.y >= 0 && f.x + f.width <= 1920 && f.y + f.height <= 1080);
  r.sent.length = 0;
  assert.equal(r.set.apply(layout, [D1]), 0); // idempotent
  assert.equal(r.set.apply(layout, [D1], { force: true, only: new Set<OverlayKey>([key(1)]) }), 1); // a hello asks again
});

test('apply sends the place to the overlay page, never a setBounds batch of the main page', async () => {
  const r = rig();
  assert.equal((r.eve.overlays as Any).setBounds, undefined);
  await r.set.sync([client(1, key(1))], r.ctx({ layout: { [key(1)]: R(0, 0, 320, 180) } }));
  r.set.apply({ [key(1)]: R(10, 10, 320, 180) }, [D1]);
  assert.equal(r.sent.filter((m) => m.t === 'place').length, 1);
});

test('a layout entry the overlay page would refuse (too small) is not sent', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  assert.equal(r.set.apply({ [key(1)]: R(0, 0, 10, 10) }, [D1]), 0);
});

test('binds: windowId and name per overlay, sent once and again only when they change (or forced)', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1)), login(2)], r.ctx());
  r.set.sendBinds({ [key(1)]: 'Alpha' });
  const binds = () => r.sent.filter((m) => m.t === 'bind') as Extract<ToOverlay, { t: 'bind' }>[];
  assert.deepEqual(binds().map((b) => [b.overlayKey, b.windowId, b.name]).sort(), [[key(1), 1, 'Alpha'], ['login:1', 2, null]].sort());
  r.set.sendBinds({ [key(1)]: 'Alpha' });
  assert.equal(binds().length, 2);
  await r.set.sync([client(5, key(1)), login(2)], r.ctx());
  r.set.sendBinds({ [key(1)]: 'Alpha' });
  assert.equal(binds().length, 3);
  assert.equal(binds()[2].windowId, 5);
  r.set.sendBinds({ [key(1)]: 'Alpha' }, true);
  assert.equal(binds().length, 5);
});

test('setVisible updates only the overlays whose visibility changes', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1)), client(2, key(2))], r.ctx());
  await r.set.setVisible(new Set<OverlayKey>([key(1)]));
  assert.equal(r.calls.filter((c) => c.fn === 'update').length, 1);
  assert.equal(r.calls.find((c) => c.fn === 'update')!.arg.visible, false);
  await r.set.setVisible(new Set<OverlayKey>([key(1)]));
  assert.equal(r.calls.filter((c) => c.fn === 'update').length, 1);
  await r.set.setVisible(new Set<OverlayKey>([key(1), key(2)]));
  assert.equal(r.calls.filter((c) => c.fn === 'update').length, 2);
});

// A create refused with rate_limited (a restart with ten clients) is asked again, not left for the next window event.
test('I1: a create the host refuses with rate_limited is asked again and the overlay opens', async () => {
  const r = rig();
  const create = r.eve.overlays.create;
  let refuse = 2;
  (r.eve.overlays as Any).create = async (p: Any) => { if (refuse > 0) { refuse--; throw Object.assign(new Error('rate_limited'), { code: 'rate_limited' }); } return create(p); };
  const res = await r.set.sync([client(1, key(1)), client(2, key(2))], r.ctx());
  assert.equal(r.set.size, 2);
  assert.deepEqual(res.created.map((c) => c.key), [key(1), key(2)]);
  assert.equal(r.count('create'), 2);
});

// Hide-all during a burst. A visibility update the host refuses with rate_limited is asked again by a later pass (bounded backoff), so no thumbnail stays shown.
test('M3: a visibility update refused with rate_limited arms a later pass; the next pass hides it', async () => {
  const c = clock();
  const r = rig();
  let passes = 0;
  const show = new Set<OverlayKey>();
  const set: OverlaySet = new OverlaySet(r.eve as Any, () => {}, { timers: c, onChange: () => { passes++; void set.setVisible(show); } });
  await set.sync([client(1, key(1)), client(2, key(2)), client(3, key(3))], r.ctx());
  let refuse = 2;
  const upd = r.eve.overlays.update;
  (r.eve.overlays as Any).update = async (p: Any) => { if (refuse > 0) { refuse--; throw Object.assign(new Error('rate_limited'), { code: 'rate_limited' }); } return upd(p); };
  await set.setVisible(show); // hide all: two of the three updates are refused
  assert.equal(set.entries().filter((e) => e.visible).length, 2);
  assert.equal(c.pending(), 1, 'a later pass is armed');
  c.advance(400);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await new Promise((res) => setTimeout(res, 0));
  assert.equal(passes, 1);
  assert.equal(set.entries().filter((e) => e.visible).length, 0, 'every thumbnail hidden after the later pass');
  assert.equal(c.pending(), 0);
});

test('M3: the later passes are bounded: refused for ever, they stop after the backoff; a pass that works starts over', async () => {
  const c = clock();
  const r = rig();
  let passes = 0;
  const show = new Set<OverlayKey>();
  const set: OverlaySet = new OverlaySet(r.eve as Any, () => {}, { timers: c, onChange: () => { passes++; void set.setVisible(show); } });
  await set.sync([client(1, key(1))], r.ctx());
  let refuse = true;
  const upd = r.eve.overlays.update;
  (r.eve.overlays as Any).update = async (p: Any) => { if (refuse) throw Object.assign(new Error('rate_limited'), { code: 'rate_limited' }); return upd(p); };
  await set.setVisible(show);
  for (let i = 0; i < 10 && c.pending() > 0; i++) { c.advance(5000); await new Promise((res) => setTimeout(res, 0)); }
  assert.equal(passes, 5, 'one later pass per backoff step');
  assert.equal(c.pending(), 0);
  assert.equal(set.entries()[0].visible, true);
  refuse = false;
  await set.setVisible(show); // the next event's pass
  assert.equal(set.entries()[0].visible, false);
});

test('raiseFor raises the overlay of that window; closed by the host drops the entry', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1)), client(2, key(2))], r.ctx());
  await r.set.raiseFor(2);
  assert.equal(r.calls.find((c) => c.fn === 'raise')!.arg.id, r.set.get(key(2))!.id);
  assert.equal(r.set.dropById(r.set.get(key(2))!.id), key(2));
  assert.equal(r.set.has(key(2)), false);
  assert.equal(r.set.dropById(12345), null);
});

test('a create the host refuses leaves no entry and the next sync tries again', async () => {
  const r = rig();
  let fail = true;
  const orig = r.eve.overlays.create;
  r.eve.overlays.create = (async (p: Any) => { if (fail) throw Object.assign(new Error('x'), { code: 'too_large' }); return orig(p); }) as Any;
  await r.set.sync([client(1, key(1))], r.ctx());
  assert.equal(r.set.size, 0);
  fail = false;
  await r.set.sync([client(1, key(1))], r.ctx());
  assert.equal(r.set.size, 1);
});

test('an overlay whose window is gone is hidden after 45 s (and shown again when the window returns); the entry stays and can be evicted', async () => {
  const c = clock();
  let changed = 0;
  let n = 0;
  const eve = { overlays: { create: async (p: Any) => ({ id: ++n, type: 'thumb', key: p.key, bounds: p.bounds ?? R(0, 0, 384, 216), visible: true }), close: async () => true, update: async () => true, raise: async () => true } };
  const set = new OverlaySet(eve as Any, () => {}, { timers: c, graceMs: 45_000, onChange: () => { changed++; } });
  const ctx = { layout: {}, displays: [D1], sizeOf: () => ({ width: 320, height: 180 }), names: {} };
  await set.sync([client(1, key(1)), client(2, key(2))], ctx);
  await set.sync([client(2, key(2))], ctx);
  assert.equal(set.get(key(1))!.hidden, false);
  c.advance(44_999); assert.equal(changed, 0);
  c.advance(1);
  assert.equal(changed, 1);
  assert.equal(set.get(key(1))!.hidden, true);
  assert.equal(set.get(key(2))!.hidden, false);
  await set.sync([client(1, key(1)), client(2, key(2))], ctx); // it came back
  assert.equal(set.get(key(1))!.hidden, false);
  await set.sync([client(2, key(2))], ctx);
  await set.sync([client(2, key(2))], ctx); // a second sync does not restart the timer
  c.advance(45_000);
  assert.equal(set.get(key(1))!.hidden, true);
  assert.equal(c.pending(), 0);
});

test('a new overlay is made hidden at once when the rules say so (no flash)', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1)), client(2, key(2))], r.ctx({ visible: (k) => k !== key(2) }));
  const upd = r.calls.filter((c) => c.fn === 'update');
  assert.equal(upd.length, 1);
  assert.deepEqual(upd[0].arg, { id: r.set.get(key(2))!.id, visible: false });
  assert.equal(r.set.get(key(2))!.visible, false);
  assert.equal(r.set.get(key(1))!.visible, true);
});

test('a re-bind clears the grace timer; an eviction clears it too', async () => {
  const c = clock();
  let n = 0;
  const eve = { overlays: { create: async (p: Any) => ({ id: ++n, type: 'thumb', key: p.key, bounds: p.bounds ?? R(0, 0, 384, 216), visible: true }), close: async () => true, update: async () => true, raise: async () => true } };
  const set = new OverlaySet(eve as Any, () => {}, { timers: c, graceMs: 45_000 });
  const ctx = { layout: {}, displays: [D1], sizeOf: () => ({ width: 320, height: 180 }), names: {} };
  await set.sync([client(1, key(1)), client(2, key(2))], ctx);
  await set.sync([client(2, key(2))], ctx);
  assert.equal(c.pending(), 1);
  c.advance(30_000);
  await set.sync([client(1, key(1)), client(2, key(2))], ctx); // back inside the grace
  assert.equal(c.pending(), 0);
  c.advance(60_000);
  assert.equal(set.get(key(1))!.hidden, false);
  // eviction: a gone overlay with a running timer is closed to make room
  const many = Array.from({ length: 32 }, (_, i) => client(i + 1, key(i + 1)));
  const set2 = new OverlaySet(eve as Any, () => {}, { timers: c, graceMs: 45_000 });
  await set2.sync(many, ctx);
  await set2.sync([...many.slice(1), client(99, key(99))], ctx);
  assert.equal(set2.has(key(1)), false);
  assert.equal(c.pending(), 0);
});

// ---- status looks: the serial chain and the gone hook the badge overlays use --------------------------------------------------------------
test('OverlaySet.serial runs jobs one after another, with sync on the same chain, and a failing job does not stop the chain', async () => {
  const r = rig();
  const order: string[] = [];
  const slow = r.set.sync([client(1, key(1))], r.ctx()).then(() => order.push('sync'));
  const a = r.set.serial(async () => { await Promise.resolve(); order.push('a'); });
  const bad = r.set.serial(async () => { throw new Error('x'); });
  const b = r.set.serial(async () => { order.push('b'); });
  await assert.rejects(bad);
  await Promise.all([slow, a, b]);
  assert.deepEqual(order, ['sync', 'a', 'b']);
});

test('OverlaySet.onGone names the key of a thumbnail the host closed (dropById), one we closed (an eviction, a login spot) and none other', async () => {
  const gone: string[] = [];
  const calls: Any[] = [];
  let id = 100;
  const eve = { overlays: { create: async (p: Any) => ({ id: id++, type: p.type, key: p.key, bounds: R(0, 0, 384, 216), visible: true }), close: async (p: Any) => { calls.push(p); return true as const; }, update: async () => true as const, raise: async () => true as const } };
  const set = new OverlaySet(eve as Any, () => {}, { onGone: (k) => gone.push(k) });
  const ctx = (): SyncCtx => ({ layout: {}, displays: [D1], sizeOf: () => ({ width: 320, height: 180 }), names: {} });
  await set.sync([client(1, key(1)), login(2)], ctx());
  assert.deepEqual(gone, []);
  await set.sync([client(1, key(1))], ctx()); // the login window went: its overlay is closed
  assert.deepEqual(gone, ['login:1']);
  assert.equal(set.dropById(set.get(key(1))!.id), key(1));
  assert.deepEqual(gone, ['login:1', key(1)]);
  assert.equal(set.dropById(9999), null);
  assert.deepEqual(gone, ['login:1', key(1)]);
});

test('follow moves the listed overlays with ONE setBounds batch, updates their rects, and survives a refused batch', async () => {
  const r = rig();
  const batches: Any[] = [];
  let refuse = false;
  (r.eve.overlays as Any).setBounds = async (p: Any) => { batches.push(p.items); if (refuse) throw new Error('refused'); return true; };
  await r.set.sync([client(1, key(1)), client(2, key(2))], r.ctx({ layout: { [key(1)]: R(0, 0, 320, 180), [key(2)]: R(400, 0, 320, 180) } }));
  const id1 = r.set.get(key(1))!.id, id2 = r.set.get(key(2))!.id;
  assert.equal(await r.set.follow(new Map([[key(1), R(5, 5, 320, 180)], [key(2), R(405, 5, 320, 180)], [key(9), R(0, 0, 320, 180)]])), true); // an unknown key is skipped
  assert.deepEqual(batches, [[{ id: id1, bounds: R(5, 5, 320, 180) }, { id: id2, bounds: R(405, 5, 320, 180) }]]);
  assert.deepEqual(r.set.get(key(2))!.bounds, R(405, 5, 320, 180));
  refuse = true;
  assert.equal(await r.set.follow(new Map([[key(1), R(9, 9, 320, 180)]])), false);
  assert.equal(await r.set.follow(new Map()), true); // nothing to move: no call
  assert.equal(batches.length, 2);
});

test('follow adds the badge overlay with the same rect only when the size changes', async () => {
  const r = rig();
  const batches: Any[] = [];
  (r.eve.overlays as Any).setBounds = async (p: Any) => { batches.push(p.items); return true; };
  await r.set.sync([client(1, key(1))], r.ctx({ layout: { [key(1)]: R(0, 0, 320, 180) } }));
  const id = r.set.get(key(1))!.id;
  await r.set.follow(new Map([[key(1), R(10, 0, 320, 180)]]), () => 777); // a move
  await r.set.follow(new Map([[key(1), R(10, 0, 400, 225)]]), () => 777); // a resize
  await r.set.follow(new Map([[key(1), R(10, 0, 500, 281)]]), () => null); // a resize, no badge
  assert.deepEqual(batches, [
    [{ id, bounds: R(10, 0, 320, 180) }],
    [{ id, bounds: R(10, 0, 400, 225) }, { id: 777, bounds: R(10, 0, 400, 225) }],
    [{ id, bounds: R(10, 0, 500, 281) }],
  ]);
});

// ---- previews of other programs ----------------------------------------------------------------------------------------------------------
import { keyedWindows, otherLabels } from '../src/app/overlays.js';
import { otherKey } from '../src/logic/ids.js';
const other = (id: number, windowClass: string | undefined, title?: string): WindowLite => ({ id, kind: 'other', key: null, ...(windowClass !== undefined ? { windowClass } : {}), ...(title !== undefined ? { title } : {}), active: false, minimized: false, bounds: R(0, 0, 640, 400) } as WindowLite);

test('other windows get a key only with the switch, and only when the host gave a class', () => {
  const wins = [client(1, key(1)), other(2, 'obs'), other(3, undefined), other(4, '')];
  assert.deepEqual([...keyedWindows(wins)].map(([k]) => k), [key(1)]);
  assert.deepEqual([...keyedWindows(wins, true)].map(([k]) => k), [key(1), otherKey('obs', 1)]);
});
test('two windows of one class are numbered by window id, the class is case-folded, labels are the class only', () => {
  const wins = [other(9, 'OBS'), other(5, 'obs'), other(7, 'discord', 'secret title')];
  const m = keyedWindows(wins, true);
  assert.equal(m.get(otherKey('obs', 1))?.id, 5);
  assert.equal(m.get(otherKey('obs', 2))?.id, 9);
  const labels = otherLabels(wins);
  assert.equal(labels.get(otherKey('obs', 1)), 'obs');
  assert.equal(labels.get(otherKey('obs', 2)), 'OBS 2');
  assert.equal(labels.get(otherKey('discord', 1)), 'discord');
  assert.ok(![...labels.values()].some((l) => l.includes('secret')));
});
test('sync: others only with the switch; the bind carries the class label, never a title; switching off closes them', async () => {
  const r = rig();
  const wins = [client(1, key(1)), other(2, 'obs', 'My secret title'), other(3, 'obs')];
  await r.set.sync(wins, r.ctx());
  assert.equal(r.set.size, 1);
  await r.set.sync(wins, r.ctx({ others: true }));
  assert.equal(r.set.size, 3);
  r.set.sendBinds({});
  const binds = r.sent.filter((m) => m.t === 'bind') as Any[];
  assert.deepEqual(binds.filter((b) => b.overlayKey.startsWith('other:')).map((b) => [b.name, b.windowId]).sort(), [['obs 2', 3], ['obs', 2]]);
  assert.ok(!JSON.stringify(r.sent).includes('secret'));
  const res = await r.set.sync(wins, r.ctx({ others: false }));
  assert.equal(r.set.size, 1);
  assert.equal(res.closed.length, 2);
});
test('sync: other windows share the 32 slots, characters first, then login, then others', async () => {
  const r = rig();
  const wins = [other(1, 'obs'), login(2), ...Array.from({ length: 31 }, (_, i) => client(10 + i, key(i + 1))), other(3, 'discord')];
  await r.set.sync(wins, r.ctx({ others: true }));
  assert.equal(r.count('create'), LIMITS.slots);
  assert.equal(r.set.has('login:1'), true);
  assert.equal(r.set.has(otherKey('obs', 1)), false);
  assert.equal(r.set.has(otherKey('discord', 1)), false);
  const few = rig();
  await few.set.sync([other(1, 'obs'), login(2), client(10, key(1)), other(3, 'discord')], few.ctx({ others: true }));
  assert.deepEqual(few.calls.filter((c) => c.fn === 'create').map((c) => c.arg.key), [key(1), 'login:1', otherKey('obs', 1), otherKey('discord', 1)]);
});
test('sync: a new character or login evicts the newest live other-program tile when all 32 slots show windows', async () => {
  const r = rig();
  const first = [other(1, 'obs'), other(3, 'discord'), ...Array.from({ length: 30 }, (_, i) => client(10 + i, key(i + 1)))];
  await r.set.sync(first, r.ctx({ others: true }));
  assert.equal(r.set.size, LIMITS.slots);
  const res = await r.set.sync([...first, client(60, key(99)), login(61)], r.ctx({ others: true }));
  assert.equal(r.set.has(key(99)), true, 'the new client gets a tile');
  assert.equal(r.set.has('login:1'), true, 'the login spot gets a tile');
  assert.equal(r.set.has(otherKey('discord', 1)), false, 'the newest other tile went first');
  assert.equal(r.set.has(otherKey('obs', 1)), false);
  assert.deepEqual(res.closed.sort(), [otherKey('discord', 1), otherKey('obs', 1)].sort());
  assert.equal(r.set.size, LIMITS.slots);
  // other programs never evict a character
  const c = rig();
  const chars = Array.from({ length: 32 }, (_, i) => client(10 + i, key(i + 1)));
  await c.set.sync(chars, c.ctx({ others: true }));
  await c.set.sync([...chars, other(1, 'obs')], c.ctx({ others: true }));
  assert.equal(c.set.has(otherKey('obs', 1)), false);
  assert.equal(c.set.size, LIMITS.slots);
});
test('sync: with 31 characters and one other-program tile, a second other program gets no tile and evicts nothing', async () => {
  const r = rig();
  const chars = Array.from({ length: 31 }, (_, i) => client(10 + i, key(i + 1)));
  await r.set.sync([...chars, other(1, 'obs')], r.ctx({ others: true }));
  assert.equal(r.set.size, LIMITS.slots);
  const res = await r.set.sync([...chars, other(1, 'obs'), other(3, 'discord')], r.ctx({ others: true }));
  assert.equal(r.set.has(otherKey('obs', 1)), true, 'the earlier other tile is kept');
  assert.equal(r.set.has(otherKey('discord', 1)), false, 'the new other window gets no tile');
  assert.deepEqual(res.closed, []);
  assert.deepEqual(res.created, []);
});
test('sync: one new character on a full set closes exactly the newest other-program tile', async () => {
  const r = rig();
  const first = [other(1, 'obs'), other(3, 'discord'), ...Array.from({ length: 30 }, (_, i) => client(10 + i, key(i + 1)))];
  await r.set.sync(first, r.ctx({ others: true }));
  const res = await r.set.sync([...first, client(60, key(99))], r.ctx({ others: true }));
  assert.deepEqual(res.closed, [otherKey('discord', 1)]);
  assert.equal(r.set.has(otherKey('obs', 1)), true);
  assert.equal(r.set.has(key(99)), true);
});
test('sync: an other window that left keeps its tile (the page says Window closed) and a plugin without the class draws nothing', async () => {
  const r = rig();
  await r.set.sync([other(1, 'obs')], r.ctx({ others: true }));
  const k = otherKey('obs', 1);
  assert.equal(r.set.get(k)?.windowId, 1);
  await r.set.sync([], r.ctx({ others: true }));
  assert.equal(r.set.has(k), true);
  assert.equal(r.set.get(k)?.windowId, null);
  const n = rig();
  await n.set.sync([other(1, undefined)], n.ctx({ others: true }));
  assert.equal(n.set.size, 0);
});
