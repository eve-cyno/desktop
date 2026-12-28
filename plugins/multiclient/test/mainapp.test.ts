// MainApp against a fake host and a fake channel (no Electron): the bus conversation, layouts per scope, displays, visibility.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MainApp, globalSettings, type ChannelLike } from '../src/app/app.js';
import { defaultProfile } from '../src/logic/profile.js';
import { hotkeyLines } from '../src/logic/settingstext.js';
import { K } from '../src/logic/storekeys.js';
import type { Rect } from '../src/logic/types.js';
import { KEYS } from './fixtures.js';
import { clock } from './clock.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const R = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const disp = (id: number, b: Rect, primary = false) => ({ id, bounds: b, workArea: b, scaleFactor: 1, primary });
const win = (id: number, key: string | null, active = false, kind: 'client' | 'login' = 'client') => ({ id, kind, key, character: key === null ? undefined : `Name${id}`, active, minimized: false, bounds: R(0, 0, 640, 400) });

function rig(opts: { windows?: Any[]; displays?: Any[]; storage?: Record<string, unknown>; settings?: Record<string, unknown>; timers?: Any; gamelog?: Any; notifications?: Any; now?: () => number; refuseBadge?: boolean } = {}) {
  const createParams: Any[] = [];
  const gate = { hold: false, waiters: [] as (() => void)[], release(): void { gate.hold = false; for (const w of gate.waiters.splice(0)) w(); } }; // holds the profile writes (a slow storage)
  const log: string[] = [];
  const posted: Any[] = [];
  const ch: ChannelLike = { postMessage: (m) => { posted.push(m); }, onmessage: null, close() {} };
  const origSet = Object.getOwnPropertyDescriptor(ch, 'onmessage');
  void origSet;
  const store = new Map<string, unknown>(Object.entries(opts.storage ?? {}).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  let windows = opts.windows ?? [];
  let displays = opts.displays ?? [disp(1, R(0, 0, 1920, 1080), true)];
  const h: Record<string, (e: Any) => void> = {};
  let nextId = 50;
  const created: Any[] = [];
  const updates: { id: number; visible: boolean }[] = [];
  const layerUpdates: { id: number; visible: boolean }[] = [];
  const focused: number[] = [];
  const batches: Any[][] = []; // every main-page setBounds batch
  const eve = {
    storage: {
      get: async ({ key }: Any) => (store.has(key) ? JSON.parse(JSON.stringify(store.get(key))) : null),
      set: async ({ key, value }: Any) => { if (gate.hold && key.startsWith('profile:')) await new Promise<void>((res) => gate.waiters.push(res)); store.set(key, JSON.parse(JSON.stringify(value))); return true; },
      keys: async () => [...store.keys()],
      delete: async ({ key }: Any) => store.delete(key),
    },
    settings: { get: async () => opts.settings ?? {}, onChanged: (f: Any) => { h.settings = f; } },
    windows: {
      subscribe: async () => true, list: async () => windows.map((w) => ({ ...w })), displays: async () => displays,
      onChanged: (f: Any) => { h.windows = f; }, onActiveChanged: (f: Any) => { h.active = f; }, onDisplaysChanged: (f: Any) => { h.displays = f; },
      focus: async ({ id }: Any) => { focused.push(id); return true; }, minimize: async () => true,
    },
    overlays: {
      create: async (p: Any) => { log.push('create'); createParams.push(p); if (opts.refuseBadge === true && p.type === 'badge') throw Object.assign(new Error('too_large'), { code: 'too_large' }); const o = { id: nextId++, type: p.type, key: p.key, above: p.above, bounds: p.bounds ?? R(0, 0, 384, 216), visible: true }; created.push(o); return o; },
      close: async () => true, raise: async () => true,
      update: async (p: Any) => { (created.find((o) => o.id === p.id)?.type === 'badge' ? layerUpdates : updates).push({ id: p.id, visible: p.visible }); return true; }, // the frame layers' own updates are kept apart: the tests below count the thumbnails'
      onClosed: (f: Any) => { h.closed = f; },
      onMoved: (f: Any) => { h.moved = f; },
      setBounds: async ({ items }: Any) => { batches.push(items); return true; },
    },
    hotkeys: { register: async ({ bindings }: Any) => bindings.map((b: Any) => ({ id: b.id, chord: b.chord, ok: true })), list: async () => [], clear: async () => true, onPressed: (f: Any) => { h.pressed = f; } },
    ...(opts.gamelog === undefined ? {} : { gamelog: opts.gamelog }),
    ...(opts.notifications === undefined ? {} : { notifications: opts.notifications }),
  };
  // the channel listener must be set before the first overlay is created
  const app = new MainApp(eve as Any, { channel: ch, debounceMs: 10, timers: opts.timers, now: opts.now });
  const listenerUp = ch.onmessage !== null;
  const say = (m: unknown): void => { ch.onmessage?.({ data: m }); };
  const thumbItems = (b: Any[]): Any[] => b.filter((i) => created.find((o) => o.id === i.id)?.type !== 'badge'); // a batch also carries the layers over the thumbnails
  return { gate, batches, thumbItems, layerUpdates, createParams, app, eve, ch, focused, listWindows: () => windows, posted, store, h, created, updates, log, say, listenerUp, setWindows: (w: Any[]) => { windows = w; }, setDisplays: (d: Any[]) => { displays = d; }, ofType: (t: string) => posted.filter((m) => m.t === t) };
}

test('the bus listener is up before the first overlay is created', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true)] });
  assert.equal(r.listenerUp, true);
  await r.app.start();
  assert.equal(r.createParams.filter((p: Any) => p.type !== 'badge').length, 1);
  assert.equal(r.log.findIndex((x) => x === 'create'), 0);
});

test('hello is answered once for several hellos: config, the real active window, the overlay\'s bind and its place', async () => {
  const layout = { [KEYS[0]]: R(100, 100, 320, 180), [KEYS[1]]: R(500, 100, 320, 180) };
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: { [K.layout('p1', 'flat')]: layout } });
  await r.app.start();
  r.posted.length = 0;
  r.say({ t: 'hello', overlayKey: KEYS[0] });
  r.say({ t: 'hello', overlayKey: KEYS[1] });
  assert.equal(r.posted.length, 0); // coalesced, not answered inline
  await sleep(80);
  assert.equal(r.ofType('config').length, 1);
  assert.equal(r.ofType('state').length, 1);
  assert.deepEqual(r.ofType('state')[0], { t: 'state', activeWindowId: 1, hidden: false });
  assert.deepEqual(r.ofType('bind').map((b) => [b.overlayKey, b.windowId, b.name]).sort(), [[KEYS[0], 1, 'Name1'], [KEYS[1], 2, 'Name2']].sort());
  assert.deepEqual(r.ofType('place').map((p) => [p.overlayKey, p.bounds]).sort((a, b) => (a[0] < b[0] ? -1 : 1)), [[KEYS[0], layout[KEYS[0]]], [KEYS[1], layout[KEYS[1]]]]);
});

test('config goes out as migrateProfile(x).profile of the stored profile, with the app settings and the skip set', async () => {
  const p = defaultProfile('p1', 'Mine'); p.opacity = 0.7;
  const r = rig({ windows: [win(1, KEYS[0], true)], storage: { [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: p }, settings: { snap: false, zoomOnHover: true, zoomFactor: 3, hideDelayMs: 200 } });
  await r.app.start();
  r.say({ t: 'hello', overlayKey: KEYS[0] });
  await sleep(80);
  assert.deepEqual(r.ofType('config')[0], { t: 'config', profile: p, settings: { snap: false, zoomOnHover: true, zoomFactor: 3, hideDelayMs: 200 }, skipped: [] });
});

test('a profile of a newer version is sent as a default, never overwritten, and the condition is readable', async () => {
  const newer = { ...defaultProfile('p1', 'Future'), v: 2 };
  const r = rig({ windows: [win(1, KEYS[0], true)], storage: { [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: newer } });
  await r.app.start();
  r.say({ t: 'hello', overlayKey: KEYS[0] });
  await sleep(80);
  assert.equal(r.app.store.status().profile, 'newer');
  assert.equal(r.ofType('config')[0].profile.name, 'Default');
  await r.app.store.flush();
  assert.deepEqual(r.store.get(K.profile('p1')), newer);
});

test('state is sent on every focus change with the window that is active then, never an older one', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])] });
  await r.app.start();
  r.posted.length = 0;
  r.h.active({ id: 2 });
  r.h.active({ id: null });
  r.h.active({ id: 1 });
  assert.deepEqual(r.ofType('state').map((s) => s.activeWindowId), [2, null, 1]);
  await r.app.refresh();
  r.say({ t: 'hello', overlayKey: KEYS[0] });
  await sleep(80);
  assert.equal(r.ofType('state').pop().activeWindowId, 1);
});

test('a window that goes away: bind with windowId null; a login window gets login:1 and comes back as a client', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(5, null, false, 'login')] });
  await r.app.start();
  assert.deepEqual(r.created.filter((o) => o.type !== 'badge').map((o) => o.key).sort(), [KEYS[0], 'login:1'].sort());
  assert.equal(r.created.filter((o) => o.type === 'badge').length, 2, 'a frame layer over each, the login spot too');
  r.posted.length = 0;
  r.setWindows([win(1, KEYS[0], true)]);
  r.h.windows([win(1, KEYS[0], true)]);
  await r.app.refresh();
  assert.equal(r.app.overlayCount(), 1); // the login overlay closed
  r.posted.length = 0;
  r.h.windows([]);
  await r.app.refresh();
  const binds = r.ofType('bind');
  assert.deepEqual(binds.map((b) => [b.overlayKey, b.windowId]), [[KEYS[0], null]]);
  assert.equal(binds[0].name, 'Name1'); // the name is remembered for the closed band
});

test('placed is remembered in the scope in force (debounced), first move writes the whole set; flat mode uses one scope', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])] });
  await r.app.start();
  const before = r.app.store.layout('flat');
  assert.deepEqual(Object.keys(before).sort(), [KEYS[0], KEYS[1]].sort()); // the cascade spots were written down at creation
  r.say({ t: 'placed', overlayKey: KEYS[1], bounds: R(700, 300, 320, 180) });
  assert.deepEqual(r.app.store.layout('flat')[KEYS[1]], R(700, 300, 320, 180));
  assert.deepEqual(r.app.store.layout('flat')[KEYS[0]], before[KEYS[0]]);
  await sleep(60);
  assert.deepEqual((r.store.get(K.layout('p1', 'flat')) as Any)[KEYS[1]], R(700, 300, 320, 180));
});

test('perActive: the layout of the ACTIVE character is applied to every overlay, and a move is written to that scope', async () => {
  const p = defaultProfile('p1', 'Default'); p.layoutMode = 'perActive';
  const A = { [KEYS[0]]: R(100, 100, 320, 180), [KEYS[1]]: R(500, 100, 320, 180) };
  const B = { [KEYS[0]]: R(100, 500, 320, 180), [KEYS[1]]: R(500, 500, 320, 180) };
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: { [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: p, [K.layout('p1', KEYS[0])]: A, [K.layout('p1', KEYS[1])]: B } });
  await r.app.start();
  r.posted.length = 0;
  r.h.active({ id: 2 });
  await r.app.refresh();
  const places = r.ofType('place').map((m) => [m.overlayKey, m.bounds]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  assert.deepEqual(places, [[KEYS[0], B[KEYS[0]]], [KEYS[1], B[KEYS[1]]]]);
  r.say({ t: 'placed', overlayKey: KEYS[0], bounds: R(111, 222, 320, 180) });
  assert.deepEqual(r.app.store.layout(KEYS[1])[KEYS[0]], R(111, 222, 320, 180));
  assert.deepEqual(r.app.store.layout(KEYS[0])[KEYS[0]], A[KEYS[0]]);
});

test('displays changed: an entry that is off every display is placed fitted, the rest exactly (Review Focus 1)', async () => {
  const wide = [disp(1, R(0, 0, 1920, 1080), true), disp(2, R(1920, 0, 1920, 1080))];
  const L = { [KEYS[0]]: R(100, 100, 320, 180), [KEYS[1]]: R(2500, 200, 320, 180) }; // the second lives on the second monitor
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], displays: wide, storage: { [K.layout('p1', 'flat')]: L } });
  await r.app.start();
  assert.deepEqual(r.created.find((o) => o.key === KEYS[1])!.bounds, L[KEYS[1]]);
  r.posted.length = 0;
  r.h.displays([disp(1, R(0, 0, 1920, 1080), true)]); // the monitor is unplugged
  await r.app.refresh();
  const places = r.ofType('place');
  assert.equal(places.length, 1);
  assert.equal(places[0].overlayKey, KEYS[1]);
  const b = places[0].bounds as Rect;
  assert.ok(b.x >= 0 && b.x + b.width <= 1920 && b.y >= 0 && b.y + b.height <= 1080);
  assert.deepEqual(r.app.store.layout('flat')[KEYS[1]], L[KEYS[1]]); // what was saved stays saved
  r.posted.length = 0;
  r.h.displays(wide); // plugged again: back to the saved spot
  await r.app.refresh();
  assert.deepEqual(r.ofType('place').map((m) => [m.overlayKey, m.bounds]), [[KEYS[1], L[KEYS[1]]]]);
});

test('toggleSkip marks and unmarks a character in the config of everyone; login spots are ignored; nothing is stored', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])] });
  await r.app.start();
  r.posted.length = 0;
  r.say({ t: 'toggleSkip', overlayKey: KEYS[1] });
  assert.deepEqual(r.ofType('config').pop().skipped, [KEYS[1]]);
  r.say({ t: 'toggleSkip', overlayKey: 'login:1' });
  assert.equal(r.ofType('config').length, 1);
  r.say({ t: 'toggleSkip', overlayKey: KEYS[1] });
  assert.deepEqual(r.ofType('config').pop().skipped, []);
  r.say({ t: 'toggleSkip', overlayKey: KEYS[1] });
  assert.deepEqual([...r.store.keys()].filter((k) => k.includes('skip')), []);
  const fresh = rig({ windows: [win(1, KEYS[0], true)] });
  await fresh.app.start();
  assert.deepEqual(fresh.app.skippedKeys(), []); // a new page starts with no skips
});

test('garbage on the bus is ignored; overlay errors are counted by code', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true)] });
  await r.app.start();
  r.posted.length = 0;
  r.say({ t: 'hello' });
  r.say({ t: 'placed', overlayKey: KEYS[0], bounds: { x: 'a' } });
  r.say(null);
  r.say({ t: 'error', overlayKey: KEYS[0], code: 'bad_params' });
  r.say({ t: 'error', overlayKey: KEYS[0], code: 'bad_params' });
  await sleep(60);
  assert.deepEqual(r.posted, []);
  assert.deepEqual(r.app.overlayErrors(), { bad_params: 2 });
});

test('hide rules: leaving EVE hides after the hide delay, coming back shows at once; the toggle hides now', async () => {
  const p = defaultProfile('p1', 'Default'); p.hide.onlyWhenEveActive = true;
  const c = clock();
  const r = rig({ windows: [win(1, KEYS[0], true)], storage: { [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: p }, settings: { hideDelayMs: 120 }, timers: c });
  await r.app.start();
  assert.equal(r.updates.length, 0);
  r.h.active({ id: null });
  c.advance(119);
  await r.app.refresh();
  assert.equal(r.updates.length, 0); // inside the delay
  c.advance(1);
  await r.app.refresh();
  assert.deepEqual(r.updates.map((u) => u.visible), [false]);
  r.h.active({ id: 1 });
  await r.app.refresh();
  assert.deepEqual(r.updates.map((u) => u.visible), [false, true]);
  r.posted.length = 0;
  await r.app.hotkeys.press('hide.0');
  await r.app.refresh();
  assert.deepEqual(r.updates.map((u) => u.visible), [false, true, false]);
  assert.deepEqual(r.ofType('state').pop(), { t: 'state', activeWindowId: 1, hidden: true });
});

test('a closed client\'s overlay is hidden after 45 s and shown when the client returns', async () => {
  const c = clock();
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], timers: c });
  await r.app.start();
  r.setWindows([win(1, KEYS[0], true)]);
  r.h.windows([win(1, KEYS[0], true)]);
  await r.app.refresh();
  assert.equal(r.updates.length, 0);
  c.advance(45_000);
  await r.app.refresh();
  assert.deepEqual(r.updates.map((u) => u.visible), [false]);
  r.h.windows([win(1, KEYS[0], true), win(2, KEYS[1])]);
  await r.app.refresh();
  assert.deepEqual(r.updates.map((u) => u.visible), [false, true]);
});

test('a new overlay is created hidden-from-the-start while hide-all is on', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true)] });
  await r.app.start();
  await r.app.hotkeys.press('hide.0');
  await r.app.refresh();
  r.updates.length = 0;
  r.h.windows([win(1, KEYS[0], true), win(2, KEYS[1])]);
  await r.app.refresh();
  assert.deepEqual(r.updates.map((u) => u.visible), [false]); // one update for the new overlay, no show-then-hide
});

test('a new start snapshot does not overwrite a newer event', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true)] });
  const orig = (r.eve.windows as Any).list;
  (r.eve.windows as Any).list = async () => { const old = await orig(); r.h.windows([win(1, KEYS[0], true), win(2, KEYS[1])]); return old; }; // an event arrives while the list is in flight
  await r.app.start();
  assert.equal(r.app.overlayCount(), 2);
});

test('config never carries more than 64 skipped keys or keys of characters the plugin does not know', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])] });
  await r.app.start();
  r.posted.length = 0;
  r.say({ t: 'toggleSkip', overlayKey: KEYS[1] });
  r.say({ t: 'toggleSkip', overlayKey: KEYS[5] }); // no overlay, no window: ignored
  assert.deepEqual(r.ofType('config').pop().skipped, [KEYS[1]]);
  assert.deepEqual(r.app.skippedKeys(), [KEYS[1]]);
});

test('applyProfileSizes: a size edit reaches the open overlays through place', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])] });
  await r.app.start();
  const p = defaultProfile('p1', 'Default');
  p.size = { width: 400, height: 225 };
  p.sizes = { [KEYS[1]]: { width: 256, height: 144 } };
  await r.app.store.setProfile(p);
  r.posted.length = 0;
  await r.app.applyProfileSizes();
  const places = r.ofType('place');
  assert.deepEqual(places.map((m) => [m.overlayKey, m.bounds.width, m.bounds.height]).sort((a, b) => (a[0] < b[0] ? -1 : 1)), [[KEYS[0], 400, 225], [KEYS[1], 256, 144]]);
});

test('a client past the 32nd still takes the activate hotkey and the cycle reaches it', async () => {
  const k = (i: number) => i.toString(16).padStart(32, '0');
  const wins = Array.from({ length: 40 }, (_, i) => win(i + 1, k(i + 1), i === 38));
  const p = defaultProfile('p1', 'Default');
  p.groups = [{ id: 'g1', name: 'All', members: [], forward: ['Control+Alt+Shift+F9'], backward: [], includeLogin: false }];
  p.bindings.activate[k(40)] = ['Control+Alt+Shift+F8'];
  const r = rig({ windows: wins, storage: { [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: p } });
  await r.app.start();
  assert.equal(r.app.overlayCount(), 32);
  assert.equal(r.created.some((o) => o.key === k(40)), false);
  await r.app.hotkeys.press('g0.f0'); // from window 39 the cycle goes to window 40
  await r.app.hotkeys.press(`act.${k(40)}`);
  assert.deepEqual(r.focused, [40, 40]);
});

test('the newly active client\'s overlay is raised (row 44)', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])] });
  const raised: number[] = [];
  (r.eve.overlays as Any).raise = async ({ id }: Any) => { raised.push(id); return true; };
  await r.app.start();
  r.h.active({ id: 2 });
  await sleep(10);
  assert.deepEqual(raised, [r.created.find((o) => o.key === KEYS[1])!.id]);
});

test('first start: storage gets the index, the default profile and the active id; no chord is registered', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true)] });
  let registered = 0;
  (r.eve.hotkeys as Any).register = async () => { registered++; return []; };
  await r.app.start();
  assert.deepEqual(r.store.get(K.index), { v: 1, ids: ['p1'] });
  assert.equal(r.store.get(K.active), 'p1');
  assert.deepEqual(r.store.get(K.profile('p1')), defaultProfile('p1', 'Default'));
  assert.equal(registered, 0);
});

test('globalSettings keeps defaults for anything unreadable and clamps the rest', () => {
  assert.deepEqual(globalSettings({}), { snap: true, zoomOnHover: false, zoomFactor: 2, hideDelayMs: 0 });
  assert.deepEqual(globalSettings({ snap: 'yes', zoomOnHover: 1, zoomFactor: 99, hideDelayMs: -5 }), { snap: true, zoomOnHover: false, zoomFactor: 10, hideDelayMs: 0 });
  assert.deepEqual(globalSettings({ zoomFactor: NaN, hideDelayMs: 1e9 }), { snap: true, zoomOnHover: false, zoomFactor: 2, hideDelayMs: 600000 });
});

test('characters lists remembered names with their online state', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true)], storage: { [K.names]: { [KEYS[3]]: 'Elsewhere' } } });
  await r.app.start();
  assert.deepEqual(r.app.characters(), [{ key: KEYS[0], name: 'Name1', online: true }, { key: KEYS[3], name: 'Elsewhere', online: false }]);
});

test('reload after a storage outage: overlays go to the STORED spots, not to the cascade spots seeded meanwhile', async () => {
  const stored = R(500, 300, 320, 180);
  const r = rig({ windows: [win(1, KEYS[0], true)], storage: { [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: defaultProfile('p1', 'Default'), [K.layout('p1', 'flat')]: { [KEYS[0]]: stored } } });
  const get = (r.eve.storage as Any).get;
  let down = true;
  (r.eve.storage as Any).get = async (a: Any) => { if (down) throw Object.assign(new Error('x'), { code: 'bad_params' }); return get(a); };
  await r.app.start();
  assert.equal(r.app.store.status().error, 'bad_params');
  assert.notDeepEqual(r.created[0].bounds, stored); // the outage: the overlay opened at a cascade spot
  r.say({ t: 'placed', overlayKey: KEYS[0], bounds: R(10, 10, 320, 180) });
  down = false;
  r.posted.length = 0;
  await r.app.reload();
  assert.deepEqual(r.app.store.layout('flat')[KEYS[0]], stored);
  assert.deepEqual(r.ofType('place').map((m) => m.bounds), [stored]);
  await sleep(40);
  assert.deepEqual((r.store.get(K.layout('p1', 'flat')) as Any)[KEYS[0]], stored);
});

// ---- profile switch, new/clone/delete, layout reset, per-active off -------------------------------------------------------------------------------
const two = (extra: Record<string, unknown> = {}) => {
  const pa = defaultProfile('pa', 'Mining'); pa.size = { width: 256, height: 144 };
  return {
    [K.index]: { v: 1, ids: ['p1', 'pa'] }, [K.active]: 'p1', [K.profile('p1')]: defaultProfile('p1', 'Main'), [K.profile('pa')]: pa,
    [K.layout('p1', 'flat')]: { [KEYS[0]]: R(100, 100, 320, 180), [KEYS[1]]: R(500, 100, 320, 180) },
    [K.layout('pa', 'flat')]: { [KEYS[0]]: R(700, 300, 256, 144), [KEYS[1]]: R(900, 300, 256, 144) },
    ...extra,
  };
};
const placed = (r: ReturnType<typeof rig>) => r.ofType('place').map((m) => [m.overlayKey, m.bounds] as const).sort((a, b) => (a[0] < b[0] ? -1 : 1));

test('switching profile: the overlays take the other profile\'s layout and sizes, the config is the other profile, hotkeys are registered for it', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: two() });
  await r.app.start();
  r.posted.length = 0;
  await r.app.switchProfile('pa');
  assert.deepEqual(placed(r), [[KEYS[0], R(700, 300, 256, 144)], [KEYS[1], R(900, 300, 256, 144)]]);
  assert.equal(r.ofType('config').at(-1).profile.name, 'Mining');
  assert.equal(r.store.get(K.active), 'pa');
  r.posted.length = 0;
  await r.app.switchProfile('p1');
  assert.deepEqual(placed(r), [[KEYS[0], R(100, 100, 320, 180)], [KEYS[1], R(500, 100, 320, 180)]]);
});

test('a new profile has no layout: the open thumbnails go to their starting cascade at the profile size, and the spots are written down', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: two() });
  await r.app.start();
  r.posted.length = 0;
  const id = await r.app.createProfile({});
  const spots = placed(r);
  assert.equal(spots.length, 2);
  assert.ok(spots.every(([, b]) => b.width === 320 && b.height === 180));
  assert.notDeepEqual(spots[0][1], spots[1][1]);
  assert.deepEqual(Object.keys(r.app.store.layout('flat')).sort(), [KEYS[0], KEYS[1]].sort());
  await r.app.store.flush();
  assert.deepEqual(Object.keys(r.store.get(K.layout(id, 'flat')) as object).sort(), [KEYS[0], KEYS[1]].sort());
});

test('a clone keeps the thumbnails where they are (same layout), a delete goes back to the profile that stays', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: two() });
  await r.app.start();
  r.posted.length = 0;
  await r.app.createProfile({ clone: true });
  assert.deepEqual(r.ofType('place'), []); // nothing moved
  assert.equal(r.app.store.profileIds().length, 3);
  await r.app.deleteProfile(r.app.store.activeId());
  assert.equal(r.app.store.profileIds().length, 2);
  assert.equal(r.app.store.activeId(), 'pa'); // the one before the deleted (the clone was last)
  assert.deepEqual(placed(r), [[KEYS[0], R(700, 300, 256, 144)], [KEYS[1], R(900, 300, 256, 144)]]);
});

test('reset layout: the layout in force is deleted and every thumbnail goes back to its cascade spot', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: two() });
  await r.app.start();
  r.posted.length = 0;
  await r.app.resetLayout();
  assert.equal(r.ofType('place').length, 2);
  assert.ok(placed(r).every(([, b]) => b.x !== 100 && b.x !== 500));
  await r.app.store.flush();
  const stored = r.store.get(K.layout('p1', 'flat')) as Record<string, Rect>;
  assert.deepEqual(Object.keys(stored).sort(), [KEYS[0], KEYS[1]].sort());
  assert.ok(stored[KEYS[0]].x !== 100);
  assert.deepEqual(r.store.get(K.layout('pa', 'flat')), two()[K.layout('pa', 'flat')]); // another profile untouched
});

test('turning off the per-active layout deletes the per-character layouts and goes back to the flat one', async () => {
  const p = defaultProfile('p1', 'Main'); p.layoutMode = 'perActive';
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: two({ [K.profile('p1')]: p, [K.layout('p1', KEYS[0])]: { [KEYS[0]]: R(10, 10, 320, 180), [KEYS[1]]: R(20, 20, 320, 180) }, [K.layout('p1', KEYS[1])]: { [KEYS[0]]: R(30, 30, 320, 180) } }) });
  await r.app.start();
  assert.equal(r.app.store.perActiveCount(), 2);
  assert.equal(await r.app.turnOffPerActive(), 2);
  assert.equal(r.app.store.profile().layoutMode, 'flat');
  assert.equal(r.store.has(K.layout('p1', KEYS[0])), false);
  assert.equal(r.store.has(K.layout('p1', KEYS[1])), false);
  assert.equal(r.store.has(K.layout('p1', 'flat')), true);
  assert.equal((r.store.get(K.profile('p1')) as { layoutMode: string }).layoutMode, 'flat');
});

test('import: the imported profiles are stored and the first one is in force with its layout', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: two() });
  await r.app.start();
  r.posted.length = 0;
  const res = await r.app.importProfiles([defaultProfile('pn1', 'Imported')], { [K.layout('pn1', 'flat')]: { [KEYS[0]]: R(40, 40, 320, 180), [KEYS[1]]: R(400, 40, 320, 180) } });
  assert.deepEqual(res, { ids: ['pn1'], layouts: 1, dropped: 0 });
  assert.equal(r.app.store.activeId(), 'pn1');
  assert.deepEqual(placed(r), [[KEYS[0], R(40, 40, 320, 180)], [KEYS[1], R(400, 40, 320, 180)]]);
});

test('toggleSkipKey marks a known character for the session, tells the overlays and the view; an unknown key does nothing', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])] });
  await r.app.start();
  let seen = 0;
  r.app.onChange(() => { seen++; });
  r.posted.length = 0;
  r.app.toggleSkipKey(KEYS[1]);
  assert.deepEqual(r.app.skippedKeys(), [KEYS[1]]);
  assert.deepEqual(r.ofType('config').at(-1).skipped, [KEYS[1]]);
  assert.ok(seen >= 1);
  r.app.toggleSkipKey(KEYS[1]);
  assert.deepEqual(r.app.skippedKeys(), []);
  r.app.toggleSkipKey('nope');
  r.app.toggleSkipKey(KEYS[5]); // a character that is not known to the plugin
  assert.deepEqual(r.app.skippedKeys(), []);
});

test('onChange fires when the window list changes, so the view redraws the online state', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true)] });
  await r.app.start();
  let seen = 0;
  r.app.onChange(() => { seen++; });
  r.h.windows([win(1, KEYS[0], true), win(2, KEYS[1])]);
  assert.ok(seen >= 1);
});

// What one activation by a hotkey costs the main page with ten clients (the overlay pages' share is in overlaypage.test.ts): the press reads the
// window list fresh (the event list comes from polling and lags a focus) and focuses; the active client's overlay is raised. No visibility update without a hide rule.
test('I2: an activation by a hotkey costs the main page 3 host calls with ten clients: list, focus, raise', async () => {
  const p = defaultProfile('p1', 'Default');
  p.groups = [{ id: 'g1', name: 'All', members: [], forward: ['Control+Alt+Shift+F9'], backward: [], includeLogin: false }];
  const listed = (active: number): Any[] => KEYS.map((k, i) => win(i + 1, k, i + 1 === active));
  const r = rig({ windows: listed(1), storage: { [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: p } });
  await r.app.start();
  await r.app.refresh();
  await r.app.store.flush(); // the start's own writes (the seeded layout, the names) are not the activation's
  const calls: string[] = [];
  const count = (ns: Any, names: string[]): void => { for (const n of names) { const f = ns[n]; ns[n] = async (...a: Any[]) => { calls.push(n === 'set' ? `set:${String(a[0]?.key)}` : n); return f(...a); }; } };
  count(r.eve.windows, ['list', 'focus', 'minimize', 'displays', 'subscribe']);
  count(r.eve.overlays, ['create', 'close', 'update', 'raise']);
  count(r.eve.storage, ['get', 'set', 'keys', 'delete']);
  await r.app.hotkeys.press('g0.f0');
  assert.deepEqual(r.focused, [2]);
  r.setWindows(listed(2));
  r.h.windows(listed(2)); // the host's events for the focus
  r.h.active({ id: 2 });
  await r.app.refresh();
  await sleep(20);
  assert.deepEqual(calls.sort(), ['focus', 'list', 'raise']);
});

// The main page's own host calls at the start share the plugin's 100 calls a second with the overlay pages; `rate_limited` is asked again.
const limited = (): Error => Object.assign(new Error('rate_limited'), { code: 'rate_limited' });
const refuseFirst = <A extends unknown[], T>(n: number, f: (...a: A) => Promise<T>): ((...a: A) => Promise<T>) => {
  let left = n;
  return async (...a: A) => { if (left > 0) { left--; throw limited(); } return f(...a); };
};

test('start: subscribe, displays and list refused with rate_limited are asked again and the plugin loads', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])] });
  const w = r.eve.windows as Any;
  w.subscribe = refuseFirst(2, w.subscribe);
  w.displays = refuseFirst(1, w.displays);
  w.list = refuseFirst(1, w.list);
  await r.app.start();
  assert.equal(r.app.overlayCount(), 2);
  r.posted.length = 0;
  r.h.active({ id: 2 });
  assert.deepEqual(r.ofType('state').map((s) => s.activeWindowId), [2], 'the app is loaded: events are handled');
});

test('readSettings asks again on rate_limited before it falls back to the defaults', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true)], settings: { zoomFactor: 3, hideDelayMs: 200 } });
  const s = r.eve.settings as Any;
  s.get = refuseFirst(2, s.get);
  await r.app.start();
  assert.deepEqual(r.app.settings(), { snap: true, zoomOnHover: false, zoomFactor: 3, hideDelayMs: 200 });
});

test('restart with stored chords and ten clients: the first register is refused with rate_limited, a later one lands; no chord is ever shown as refused by the system', async () => {
  const p = defaultProfile('p1', 'Default');
  p.groups = [{ id: 'g1', name: 'All', members: [], forward: ['Control+Alt+Shift+F9'], backward: [], includeLogin: false }];
  KEYS.forEach((k, i) => { p.bindings.activate[k] = [`Control+Alt+Shift+${(i + 1) % 10}`]; });
  const wins = KEYS.map((k, i) => win(i + 1, k, i === 0));
  const r = rig({ windows: wins, storage: { [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: p } });
  (r.app.hotkeys as Any).pauseScale = 0.01;
  const hk = r.eve.hotkeys as Any;
  let tries = 0;
  const orig = hk.register;
  hk.register = async (a: Any) => { tries++; if (tries <= 7) throw limited(); return orig(a); }; // past the first call's backoff: re-armed
  const states = new Set<string>();
  const sample = (): void => {
    for (const l of hotkeyLines(r.app.store.profile(), r.app.store.names(), r.app.hotkeys.results(), { overflow: r.app.hotkeys.overflow(), pending: r.app.hotkeys.busy(), failedWith: r.app.hotkeys.failedWith(), linux: true })) states.add(l.state);
  };
  r.app.hotkeys.onBusy(sample);
  r.app.hotkeys.onResults(sample);
  await r.app.start();
  assert.equal(r.app.overlayCount(), 10);
  sample();
  for (let i = 0; i < 400 && r.app.hotkeys.results().length !== 11; i++) { await sleep(5); sample(); }
  assert.equal(r.app.hotkeys.results().length, 11);
  assert.ok(r.app.hotkeys.results().every((x) => x.ok));
  assert.equal(r.app.hotkeys.failedWith(), null);
  assert.equal(tries, 8);
  assert.ok(!states.has('os_refused'), `states seen: ${[...states].join(',')}`);
  assert.ok(states.has('pending'), 'the waiting line while the register is asked again');
  await r.app.hotkeys.press('g0.f0');
  assert.deepEqual(r.focused, [2]);
});

// ---- the status engine inside the app -----------------------------------------------------------------------------------------------------------
const T_STATUS = 1_000_000_000_000;
function statusRig(extra: { windows?: Any[]; storage?: Record<string, unknown>; refuseBadge?: boolean } = {}) {
  const clk = clock();
  const now = (): number => T_STATUS + clk.now();
  const subs: Any[] = [];
  const shows: Any[] = [];
  let handler: ((b: Any) => void) | null = null;
  const gamelog = {
    subscribe: async (p: Any) => { subs.push(p); return { families: p.families }; },
    characters: async () => [],
    onEvents: (h: (b: Any) => void) => { handler = h; },
  };
  const notifications = { show: async (p: Any) => { shows.push(p); return { id: String(shows.length) }; }, onOpened() {} };
  const r = rig({ windows: extra.windows ?? [win(1, KEYS[0], true), win(2, KEYS[1])], gamelog, notifications, timers: clk, now, ...(extra.storage === undefined ? {} : { storage: extra.storage }), ...(extra.refuseBadge === undefined ? {} : { refuseBadge: extra.refuseBadge }) });
  const scramble = (key: string) => { const rx = now(); handler!({ events: [{ key, t: Math.floor((rx - 800) / 1000) * 1000, rx, kind: 'Ewar', ewar: 'scramble', direction: 'in' }], dropped: 0 }); };
  return { ...r, clk, subs, shows, scramble };
}

test('without a gamelog namespace the app has no status engine and answers hello as before', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true)] });
  assert.equal(r.app.status, null);
  await r.app.start();
  r.say({ t: 'hello', overlayKey: KEYS[0] });
  await sleep(80);
  assert.ok(r.ofType('bind').length >= 1);
  assert.ok(r.ofType('place').length >= 1);
  assert.equal(r.ofType('status').length, 0);
  assert.equal(r.app.overlayCount(), 1, 'thumbnails unaffected');
});

test('with gameEvents: one subscribe after the store loaded; a hello also posts the key\'s current status; the foreground client sends no notification', async () => {
  const r = statusRig();
  await r.app.start();
  await sleep(20);
  assert.deepEqual(r.subs, [{ families: ['combat', 'ewar', 'mining', 'notice'], replay: 'none' }]);
  r.scramble(KEYS[1]);
  r.scramble(KEYS[0]);   // the client in the foreground
  assert.deepEqual(r.shows.map((s) => s.title), ['Name2 is tackled']);
  r.posted.length = 0;
  r.say({ t: 'hello', overlayKey: KEYS[1] });
  await sleep(80);
  const st = r.ofType('status').filter((m) => m.overlayKey === KEYS[1]);
  assert.ok(st.length >= 1);
  assert.equal(st.at(-1).view.chip.id, 'tackled');
  assert.equal(r.ofType('status').filter((m) => m.overlayKey === KEYS[0]).length, 0, 'only the overlay that asked');
});

test('a hello from an overlay with no state yet posts an empty status; a login spot gets none', async () => {
  const r = statusRig({ windows: [win(1, KEYS[0], true), win(3, null, false, 'login')] });
  await r.app.start();
  await sleep(20);
  r.posted.length = 0;
  r.say({ t: 'hello', overlayKey: KEYS[0] });
  r.say({ t: 'hello', overlayKey: 'login:1' });
  await sleep(80);
  const st = r.ofType('status');
  assert.deepEqual(st.map((m) => m.overlayKey), [KEYS[0]]);
  assert.deepEqual(st[0].view, { level: 'none', frame: 'none', chip: null, more: [], late: false });
});

test('a change of the status settings in the store reaches the engine and the notification gates', async () => {
  const r = statusRig();
  await r.app.start();
  await sleep(20);
  let calls = 0;
  const orig = r.app.status!.settingsChanged.bind(r.app.status);
  r.app.status!.settingsChanged = () => { calls++; orig(); };
  await r.app.store.setStatusSettings({ ...r.app.store.statusSettings(), muted: [KEYS[1]] });
  assert.equal(calls, 1);
  r.scramble(KEYS[1]);
  assert.equal(r.shows.length, 0, 'muted');
  await r.app.store.setStatusSettings({ ...r.app.store.statusSettings(), muted: [], notify: { ...r.app.store.statusSettings().notify, on: false } });
  r.clk.advance(30_000);
  r.scramble(KEYS[1]);
  assert.equal(r.shows.length, 0, 'master switch off');
});

// ---- status looks: the Badges look inside the app --------------------------------------------------------------------------------------------
const badgesStorage = (look: 'chip' | 'strip' | 'badges'): Record<string, unknown> => {
  const p = defaultProfile('p1', 'P'); p.look = look;
  return { [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: p };
};
// the frame layer over the thumbnail of `key`
const layerOf = (r: { created: Any[] }, key: string): Any => { const t = r.created.find((o) => o.key === key)!; return r.created.find((o) => o.type === 'badge' && o.above === t.id)!; };
const tick = async (r: { clk: { advance(ms: number): void } }): Promise<void> => { r.clk.advance(600); await sleep(30); };

test('every thumbnail gets a click-through frame layer above it, no key, with or without a status; the layout holds no layer', async () => {
  const r = statusRig({ storage: badgesStorage('badges') });
  await r.app.start();
  await sleep(20);
  r.scramble(KEYS[1]);
  await tick(r);
  const badge = r.createParams.filter((p) => p.type === 'badge');
  assert.equal(badge.length, 2, 'one per thumbnail, no second one for the client with a status');
  for (const k of [KEYS[0], KEYS[1]]) {
    const thumb = r.created.find((o) => o.key === k)!;
    assert.deepEqual(badge.find((b) => b.above === thumb.id), { type: 'badge', clickThrough: true, above: thumb.id, bounds: thumb.bounds });
  }
  assert.ok(badge.every((b) => !('key' in b)));
  assert.deepEqual(Object.keys(r.app.store.layout('flat')).filter((k) => k !== KEYS[0] && k !== KEYS[1]), []);
  assert.equal(r.app.badges.has(KEYS[1]), true);
  assert.equal(r.app.badges.has(KEYS[0]), true);
});

test('Badges look: a badge page that says hello gets its own config message, its bind and the status; the badge page crash is forgotten', async () => {
  const r = statusRig({ storage: badgesStorage('badges') });
  await r.app.start();
  await sleep(20);
  r.scramble(KEYS[1]);
  await tick(r);
  const badgeOverlay = layerOf(r, KEYS[1]);
  r.posted.length = 0;
  r.say({ t: 'bhello', overlayId: badgeOverlay.id });
  r.say({ t: 'bhello', overlayId: 9999 }); // not ours: nothing for it
  await sleep(80);
  assert.equal(r.ofType('config').length, 0, 'no full config round for a badge bind');
  assert.equal(r.ofType('bconfig').length, 1);
  assert.deepEqual(r.ofType('bbind'), [{ t: 'bbind', overlayKey: KEYS[1], overlayId: badgeOverlay.id }]);
  assert.equal(r.ofType('bstatus').at(-1).view.chip.id, 'tackled');
  r.h.closed({ id: badgeOverlay.id });
  assert.equal(r.app.badges.has(KEYS[1]), false);
});

test('Chip and Strip look open the same frame layers but send them no chip; switching the look to Badges sends it, switching away takes it back, the layer stays', async () => {
  for (const look of ['chip', 'strip'] as const) {
    const r = statusRig({ storage: badgesStorage(look) });
    await r.app.start();
    await sleep(20);
    r.scramble(KEYS[1]);
    await tick(r);
    assert.equal(r.createParams.filter((p) => p.type === 'badge').length, 2, look);
    assert.equal(r.ofType('bfallback').length, 0, look);
    r.posted.length = 0;
    await r.app.store.setProfile({ ...r.app.store.profile(), look: 'badges' });
    await sleep(30);
    assert.equal(r.createParams.filter((p) => p.type === 'badge').length, 2, `${look} -> badges: no new layer`);
    assert.equal(r.ofType('bstatus').filter((m) => m.overlayKey === KEYS[1]).at(-1).view.chip.id, 'tackled', `${look} -> badges: the chip is sent`);
    await r.app.store.setProfile({ ...r.app.store.profile(), look: look });
    await sleep(30);
    assert.equal(r.app.badges.has(KEYS[1]), true, `badges -> ${look}: the layer stays`);
    assert.equal(r.ofType('bstatus').filter((m) => m.overlayKey === KEYS[1]).at(-1).view.chip, null, `badges -> ${look}: the chip is taken back`);
    assert.equal(r.createParams.filter((p) => p.type === 'badge').length, 2);
  }
});

test('Show statuses off keeps the frame layers and sends them no chip', async () => {
  const r = statusRig({ storage: badgesStorage('badges') });
  await r.app.start();
  await sleep(20);
  r.scramble(KEYS[1]);
  await tick(r);
  assert.equal(r.app.badges.has(KEYS[1]), true);
  r.posted.length = 0;
  await r.app.store.setStatusSettings({ ...r.app.store.statusSettings(), show: false });
  await sleep(30);
  assert.equal(r.app.badges.has(KEYS[1]), true);
  assert.equal(r.ofType('bstatus').filter((m) => m.overlayKey === KEYS[1]).at(-1).view.chip, null);
});

test('a refused badge create tells the thumbnail to draw its Chip, and a reloaded thumbnail page hears it again', async () => {
  const r = statusRig({ storage: badgesStorage('badges'), refuseBadge: true });
  await r.app.start();
  await sleep(20);
  r.scramble(KEYS[1]);
  await tick(r);
  assert.deepEqual(r.ofType('bfallback').filter((m) => m.overlayKey === KEYS[1]), [{ t: 'bfallback', overlayKey: KEYS[1], on: true }]);
  r.posted.length = 0;
  r.say({ t: 'hello', overlayKey: KEYS[1] });
  await sleep(80);
  assert.deepEqual(r.ofType('bfallback'), [{ t: 'bfallback', overlayKey: KEYS[1], on: true }]);
});

test('a refused frame layer under the Chip look: no fallback, no ring, no throw; the thumbnail still shows', async () => {
  const r = statusRig({ storage: badgesStorage('chip'), refuseBadge: true });
  await r.app.start();
  await sleep(20);
  r.scramble(KEYS[1]);
  await tick(r);
  assert.deepEqual(r.ofType('bfallback'), []);
  assert.equal(r.app.badges.size, 0);
  assert.equal(r.app.overlayCount(), 2);
});

// ---- status looks: statuses, hotkey, notifications and the master switch are the same in every look -------------------------------------------
async function lookRun(look: 'chip' | 'strip' | 'badges', refuseBadge = false) {
  const p = defaultProfile('p1', 'P'); p.look = look; p.bindings.focusUrgent = ['F8'];
  const r = statusRig({ storage: { [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: p }, refuseBadge });
  await r.app.start();
  await sleep(20);
  const snap = async (): Promise<Any> => {
    r.focused.length = 0;
    await r.app.hotkeys.press('urgent.0');
    const statuses = r.ofType('status').map((m) => JSON.stringify(m));
    return { statuses, shows: r.shows.map((x) => [x.title, x.body]), urgent: r.app.status!.urgent(), focused: [...r.focused], views: [KEYS[0], KEYS[1]].map((k) => JSON.stringify(r.app.status!.view(k))) };
  };
  r.scramble(KEYS[1]);
  await tick(r);
  const on = await snap();
  await r.app.store.setStatusSettings({ ...r.app.store.statusSettings(), show: false });
  await sleep(30);
  r.clk.advance(60_000);
  r.scramble(KEYS[1]);
  await tick(r);
  const off = await snap();
  const badgesWhileOff = r.app.badges.size;
  await r.app.store.setStatusSettings({ ...r.app.store.statusSettings(), show: true });
  await sleep(30);
  r.clk.advance(60_000);
  r.scramble(KEYS[1]);
  await tick(r);
  const again = await snap();
  return { on, off, again, badgesWhileOff, badgeCreates: r.createParams.filter((q) => q.type === 'badge').length, opened: r.app.badges.size };
}

test('the engine, the urgent hotkey, the notifications and the bus statuses are identical in Chip, Strip and Badges (also when the badge overlay is refused)', async () => {
  const chip = await lookRun('chip');
  assert.ok(chip.on.statuses.length > 0 && chip.on.shows.length === 1 && chip.on.urgent === KEYS[1] && chip.on.focused.length === 1, 'the scenario does something');
  for (const [look, refuse] of [['strip', false], ['badges', false], ['badges', true]] as const) {
    const o = await lookRun(look, refuse);
    assert.deepEqual(o.on, chip.on, `${look}${refuse ? ' refused' : ''}: with statuses on`);
    assert.deepEqual(o.off, chip.off, `${look}${refuse ? ' refused' : ''}: Show statuses off`);
    assert.deepEqual(o.again, chip.again, `${look}${refuse ? ' refused' : ''}: switched on again`);
  }
});

test('Show statuses off, in every look: no status chip (empty status on the bus), no notification, no urgent client, the frame layers stay; on again, new log lines bring them back', async () => {
  for (const look of ['chip', 'strip', 'badges'] as const) {
    const o = await lookRun(look);
    assert.equal(o.off.urgent, null, look);
    assert.deepEqual(o.off.focused, [], look);
    assert.equal(o.off.shows.length, o.on.shows.length, `${look}: no new notification while off`);
    assert.ok(o.off.views.every((v: string) => JSON.parse(v) === null || JSON.parse(v).chip === null), look);
    assert.equal(o.badgesWhileOff, 2, `${look}: the frame layers stay with Show statuses off`);
    assert.equal(o.again.urgent, KEYS[1], look);
    assert.equal(o.again.shows.length, o.on.shows.length + 1, `${look}: a new notification after switching on`);
    assert.equal(o.badgeCreates, 2, `${look}: one frame layer per thumbnail in every look`);
  }
});

// ---- more cases of the status looks --------------------------------------------------------------------------------------------------------------------
async function badgeRig() {
  const r = statusRig({ storage: badgesStorage('badges') });
  await r.app.start();
  await sleep(20);
  r.scramble(KEYS[1]);
  await tick(r);
  const badgeOverlay = layerOf(r, KEYS[1]);
  r.posted.length = 0;
  return { r, badgeOverlay };
}

test('F5: a badge closed right after its hello leaves no id behind; stale ids never keep a real badge page from binding', async () => {
  const { r, badgeOverlay } = await badgeRig();
  const ids = (): Set<number> => (r.app as Any).helloIds;
  r.say({ t: 'bhello', overlayId: 4242 });
  r.h.closed({ id: 4242 }); // not a badge of ours, but a closed overlay is forgotten whatever it was
  assert.equal(ids().has(4242), false);
  for (let i = 0; i < 100; i++) r.say({ t: 'bhello', overlayId: 10_000 + i }); // pages that never get an overlay
  assert.ok(ids().size <= 64, `bounded: ${ids().size}`);
  r.say({ t: 'bhello', overlayId: badgeOverlay.id });
  await sleep(80);
  assert.deepEqual(r.ofType('bbind'), [{ t: 'bbind', overlayKey: KEYS[1], overlayId: badgeOverlay.id }]);
});

test('F5: a badge page that never binds makes the thumbnail draw its Chip; a late bind takes the fallback away', async () => {
  const { r, badgeOverlay } = await badgeRig();
  r.clk.advance(20_000);
  assert.deepEqual(r.ofType('bfallback').filter((m) => m.overlayKey === KEYS[1]), [{ t: 'bfallback', overlayKey: KEYS[1], on: true }]);
  assert.equal(r.app.badges.isFallback(KEYS[1]), true);
  r.say({ t: 'bhello', overlayId: badgeOverlay.id });
  await sleep(80);
  assert.deepEqual(r.ofType('bfallback').filter((m) => m.overlayKey === KEYS[1]).at(-1), { t: 'bfallback', overlayKey: KEYS[1], on: false });
  assert.equal(r.app.badges.isFallback(KEYS[1]), false);
});

test('F5: a badge page that binds in time never triggers the fallback', async () => {
  const { r, badgeOverlay } = await badgeRig();
  r.say({ t: 'bhello', overlayId: badgeOverlay.id });
  await sleep(80);
  r.clk.advance(30_000);
  assert.deepEqual(r.ofType('bfallback').filter((m) => m.overlayKey === KEYS[1]), []);
});

test('F2: opening one badge with ten thumbnail pages listening costs those pages no host call: nothing they act on is posted', async () => {
  const wins = KEYS.slice(0, 10).map((k, i) => win(i + 1, k, i === 0));
  const r = statusRig({ storage: badgesStorage('badges'), windows: wins });
  await r.app.start();
  await sleep(20);
  r.scramble(KEYS[1]);
  await tick(r);
  const badgeOverlay = layerOf(r, KEYS[1]);
  r.posted.length = 0;
  r.say({ t: 'bhello', overlayId: badgeOverlay.id });
  await sleep(80);
  // A thumbnail page answers `config`, `state`, `bind` and `place` with a window-list/self() round (N+3 host calls with N pages); a badge bind needs none of them.
  // The layer needs the state and its own bind, though: the pages ignore a state that did not change and a bind of a key that is not theirs; the one page of that key gets an idempotent bind.
  const forThumbs = r.posted.filter((m) => ['config', 'state', 'bind', 'place'].includes(m.t));
  assert.deepEqual(forThumbs.map((m) => m.t), ['state', 'bind']);
  assert.equal(forThumbs[1].overlayKey, KEYS[1]);
  assert.equal(r.ofType('bbind').length, 1);
});

test('F4: once the badge page has bound, the thumbnail page is told the badge id again (it then resends the slot state and hover the badge page missed)', async () => {
  const { r, badgeOverlay } = await badgeRig();
  r.say({ t: 'bhello', overlayId: badgeOverlay.id });
  await sleep(80);
  assert.deepEqual(r.ofType('bbound').at(-1), { t: 'bbound', overlayKey: KEYS[1], badgeId: badgeOverlay.id });
  assert.ok(r.posted.findIndex((m) => m.t === 'bbound') > r.posted.findIndex((m) => m.t === 'bbind'), 'after the bind, so the badge page is listening');
});

test('F3: a display change that moves a thumbnail (overlays.moved) takes its badge overlay to the thumbnail\'s rect; a move of another overlay does nothing', async () => {
  const { r, badgeOverlay } = await badgeRig();
  const thumb = r.created.find((o) => o.key === KEYS[1])!;
  r.h.moved({ id: 9999, bounds: R(1, 2, 300, 200) });
  await sleep(30);
  assert.deepEqual(r.batches, []);
  r.h.moved({ id: thumb.id, bounds: R(40, 50, 300, 170) });
  await sleep(30);
  assert.deepEqual(r.batches, [[{ id: badgeOverlay.id, bounds: R(40, 50, 300, 170) }]]); // only that layer: the other thumbnail's layer stays
});

// ---- Row 42: undo of the last preview edit ------------------------------------------------------------------------------------------------------------
test('undo: a placed move is taken back to the old rect, in the layout and as a place to the overlay; one step, no redo', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: two() });
  await r.app.start();
  assert.equal(r.app.canUndo(), false);
  assert.equal(r.app.undo(), false);
  r.say({ t: 'placed', overlayKey: KEYS[1], bounds: R(700, 300, 320, 180) });
  assert.equal(r.app.canUndo(), true);
  assert.equal(r.app.undoDescription()?.kind, 'move');
  r.posted.length = 0;
  assert.equal(r.app.undo(), true);
  assert.deepEqual(r.app.store.layout('flat')[KEYS[1]], R(500, 100, 320, 180));
  assert.deepEqual(placed(r), [[KEYS[1], R(500, 100, 320, 180)]]);
  assert.equal(r.app.canUndo(), false);
  assert.equal(r.app.undo(), false);
});

test('undo: a wheel resize is labelled Resize and goes back to the old size', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true)], storage: two() });
  await r.app.start();
  r.say({ t: 'placed', overlayKey: KEYS[0], bounds: R(100, 100, 400, 225) });
  assert.equal(r.app.undoDescription()?.kind, 'resize');
  r.app.undo();
  assert.deepEqual(r.app.store.layout('flat')[KEYS[0]], R(100, 100, 320, 180));
});

test('undo: the first move in a scope with no entry goes back to the overlay\'s pre-edit rect, not just deleted', async () => {
  const p = defaultProfile('p1', 'Default'); p.layoutMode = 'perActive';
  const A = { [KEYS[0]]: R(100, 100, 320, 180), [KEYS[1]]: R(500, 100, 320, 180) };
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: { [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: p, [K.layout('p1', KEYS[0])]: A } });
  await r.app.start();
  r.h.active({ id: 2 });
  await r.app.refresh();
  assert.deepEqual(r.app.store.layout(KEYS[1]), {}); // the scope of the second character is empty
  r.say({ t: 'placed', overlayKey: KEYS[0], bounds: R(900, 700, 320, 180) });
  assert.deepEqual(r.app.store.layout(KEYS[1])[KEYS[0]], R(900, 700, 320, 180));
  r.posted.length = 0;
  assert.equal(r.app.undo(), true);
  assert.deepEqual(r.app.store.layout(KEYS[1])[KEYS[0]], A[KEYS[0]]);
  assert.deepEqual(placed(r), [[KEYS[0], A[KEYS[0]]]]);
});

test('undo: a skip toggle is toggled back, in both directions', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: two() });
  await r.app.start();
  r.say({ t: 'toggleSkip', overlayKey: KEYS[1] });
  assert.deepEqual(r.app.skippedKeys(), [KEYS[1]]);
  assert.equal(r.app.undoDescription()?.kind, 'skip');
  r.app.undo();
  assert.deepEqual(r.app.skippedKeys(), []);
  assert.equal(r.ofType('config').at(-1).skipped.length, 0);
  r.app.toggleSkipKey(KEYS[1]);
  r.app.toggleSkipKey(KEYS[1]);
  assert.equal(r.app.undoDescription()?.kind, 'unskip');
  r.app.undo();
  assert.deepEqual(r.app.skippedKeys(), [KEYS[1]]);
});

test('undo: a profile switch, a layout reset, a layout-mode change and a closing thumbnail each forget the record; onChange tells the view', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: two() });
  await r.app.start();
  let n = 0;
  r.app.onChange(() => { n++; });
  const edit = () => r.say({ t: 'placed', overlayKey: KEYS[0], bounds: R(1, 2, 320, 180) });
  edit();
  assert.ok(n > 0);
  await r.app.switchProfile('pa');
  assert.equal(r.app.canUndo(), false);
  edit();
  await r.app.resetLayout();
  assert.equal(r.app.canUndo(), false);
  edit();
  await r.app.turnOffPerActive();
  assert.equal(r.app.canUndo(), false);
  edit();
  await r.app.store.updateProfile((p) => ({ ...p, layoutMode: 'perActive' }));
  assert.equal(r.app.canUndo(), false);
  edit();
  r.h.closed({ id: r.created[0].id });
  assert.equal(r.app.canUndo(), false);
});

// ---- Row 41: group select, move and resize -----------------------------------------------------------------------------------------------------------
const three = () => ({
  [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: defaultProfile('p1', 'Main'),
  [K.layout('p1', 'flat')]: { [KEYS[0]]: R(100, 100, 320, 180), [KEYS[1]]: R(500, 100, 320, 180), [KEYS[2]]: R(1500, 300, 320, 180) },
});
async function grouped(selectAll = true) {
  const c = clock();
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1]), win(3, KEYS[2])], storage: three(), timers: c });
  await r.app.start();
  if (selectAll) for (const k of KEYS.slice(0, 3)) r.say({ t: 'select', overlayKey: k });
  return { r, c };
}
const ids = (r: ReturnType<typeof rig>) => Object.fromEntries(r.created.map((o: Any) => [o.key, o.id]));

test('group: a drag of a selected tile moves the followers in one batch per 50 ms tick, kept on their display', async () => {
  const { r, c } = await grouped();
  assert.deepEqual(r.app.selection(), [KEYS[0], KEYS[1], KEYS[2]]);
  const id = ids(r);
  for (let i = 1; i <= 5; i++) r.say({ t: 'gmove', overlayKey: KEYS[0], dx: 100 * i, dy: 10 * i }); // 5 steps inside one tick: the offset since the drag began
  assert.equal(r.batches.length, 0);
  c.advance(50);
  await sleep(0);
  assert.equal(r.batches.length, 1); // one batch for both followers, never one per step
  const want = [{ id: id[KEYS[1]], bounds: R(1000, 150, 320, 180) }, { id: id[KEYS[2]], bounds: R(1600, 350, 320, 180) }]; // the far one stops at the display edge (1920 - 320)
  assert.deepEqual([...r.batches[0]].sort((a, b) => a.id - b.id), want.sort((a, b) => a.id - b.id));
  r.say({ t: 'gmove', overlayKey: KEYS[0], dx: 510, dy: 50 });
  c.advance(49);
  assert.equal(r.batches.length, 1); // not before the next tick
  c.advance(1);
  await sleep(0);
  assert.equal(r.batches.length, 2);
});

test('group: the end of the drag places every follower, writes the layout, and makes ONE undo record that restores every rect', async () => {
  const { r, c } = await grouped();
  r.say({ t: 'gmove', overlayKey: KEYS[0], dx: 200, dy: 40 });
  c.advance(50);
  await sleep(0);
  r.posted.length = 0;
  r.say({ t: 'placed', overlayKey: KEYS[0], bounds: R(300, 140, 320, 180) });
  await sleep(0);
  assert.deepEqual(placed(r), [[KEYS[1], R(700, 140, 320, 180)], [KEYS[2], R(1600, 340, 320, 180)]]); // a place to each follower, none to the dragged tile
  const lay = r.app.store.layout('flat');
  assert.deepEqual([lay[KEYS[0]], lay[KEYS[1]], lay[KEYS[2]]], [R(300, 140, 320, 180), R(700, 140, 320, 180), R(1600, 340, 320, 180)]);
  assert.equal(r.app.undoDescription()?.kind, 'move');
  assert.deepEqual(r.app.undoDescription(), { kind: 'move', count: 3 });
  r.posted.length = 0;
  assert.equal(r.app.undo(), true);
  assert.deepEqual(placed(r), [[KEYS[0], R(100, 100, 320, 180)], [KEYS[1], R(500, 100, 320, 180)], [KEYS[2], R(1500, 300, 320, 180)]]);
  assert.deepEqual(r.app.store.layout('flat')[KEYS[2]], R(1500, 300, 320, 180));
  assert.equal(r.app.canUndo(), false); // one step: nothing is left
});

test('group: a wheel resize of a selected tile scales every selected tile from its own top-left, one undo record', async () => {
  const { r, c } = await grouped();
  r.say({ t: 'gresize', overlayKey: KEYS[1], factor: 1.25 });
  r.say({ t: 'gresize', overlayKey: KEYS[1], factor: 1.25 });
  c.advance(50);
  await sleep(0);
  assert.equal(r.batches.length, 1);
  assert.equal(r.thumbItems(r.batches[0]).length, 2);
  r.posted.length = 0;
  r.say({ t: 'placed', overlayKey: KEYS[1], bounds: R(500, 100, 500, 281) });
  await sleep(0);
  const f = placed(r);
  assert.deepEqual(f.map(([k]) => k), [KEYS[0], KEYS[2]]);
  assert.deepEqual(f[0][1], R(100, 100, 500, 281));
  assert.deepEqual(f[1][1], R(1420, 300, 500, 281)); // 320 x 1.5625 = 500 would pass the display edge at x 1500: slid back onto the display
  assert.deepEqual(r.app.undoDescription(), { kind: 'resize', count: 3 });
  r.app.undo();
  assert.deepEqual(r.app.store.layout('flat')[KEYS[0]], R(100, 100, 320, 180));
  assert.equal(r.app.canUndo(), false);
});

test('group: a single move keeps one key and names the thumbnail; a lone selected tile or an unselected tile never moves others', async () => {
  const { r, c } = await grouped(false);
  r.say({ t: 'gmove', overlayKey: KEYS[0], dx: 50, dy: 0 }); // nothing selected
  r.say({ t: 'select', overlayKey: KEYS[0] });
  r.say({ t: 'gmove', overlayKey: KEYS[0], dx: 50, dy: 0 }); // a selection of one
  c.advance(100);
  await sleep(0);
  assert.equal(r.batches.length, 0);
  r.say({ t: 'placed', overlayKey: KEYS[1], bounds: R(520, 100, 320, 180) });
  assert.deepEqual(r.app.undoDescription(), { kind: 'move', name: 'Name2' });
});

test('group: select toggles, tells the page, and refuses a locked profile or a key that is not an overlay', async () => {
  const { r } = await grouped(false);
  r.say({ t: 'select', overlayKey: KEYS[1] });
  assert.deepEqual(r.ofType('selection').at(-1), { t: 'selection', overlayKey: KEYS[1], selected: true });
  r.say({ t: 'select', overlayKey: KEYS[1] });
  assert.deepEqual(r.ofType('selection').at(-1), { t: 'selection', overlayKey: KEYS[1], selected: false });
  r.say({ t: 'select', overlayKey: KEYS[5] }); // no overlay
  assert.deepEqual(r.app.selection(), []);
  await r.app.store.updateProfile((p) => ({ ...p, locked: true }));
  r.say({ t: 'select', overlayKey: KEYS[0] });
  assert.deepEqual(r.app.selection(), []);
});

test('group: a select fires onChange, so the settings count redraws', async () => {
  const { r } = await grouped(false);
  let n = 0;
  r.app.onChange(() => { n++; });
  r.say({ t: 'select', overlayKey: KEYS[1] });
  assert.equal(n, 1);
  r.say({ t: 'select', overlayKey: KEYS[1] });
  assert.equal(n, 2);
  r.say({ t: 'select', overlayKey: KEYS[5] }); // no overlay: nothing changed
  assert.equal(n, 2);
});

test('group: the selection is cleared (selected:false to each) on profile switch, reset layout, layout-mode change, a locked profile and an overlay closing', async () => {
  const events: [string, (r: ReturnType<typeof rig>) => Promise<void>][] = [
    ['switch', (r) => r.app.switchProfile('p1')],
    ['reset', (r) => r.app.resetLayout()],
    ['mode', async (r) => { await r.app.store.updateProfile((p) => ({ ...p, layoutMode: 'perActive' })); }],
    ['lock', async (r) => { await r.app.store.updateProfile((p) => ({ ...p, locked: true })); }],
    ['import', async (r) => { await r.app.importProfiles([defaultProfile('pn1', 'Imported')], {}); }],
  ];
  for (const [name, act] of events) {
    const { r } = await grouped();
    r.posted.length = 0;
    await act(r);
    assert.deepEqual(r.app.selection(), [], name);
    assert.deepEqual(r.ofType('selection').filter((m) => m.selected === false).map((m) => m.overlayKey).sort(), [KEYS[0], KEYS[1], KEYS[2]], name);
  }
});

// ---- Row 40: regions apply, dock and undock ----------------------------------------------------------------------------------------------------------
const MINING = { id: 'r1', name: 'Mining', rect: R(1000, 100, 800, 450) };
const regioned = (regionOf: Record<string, string> = {}, over: Record<string, unknown> = {}, regions: unknown[] = [MINING]) => {
  const p = { ...defaultProfile('p1', 'Main'), regions, ...(Object.keys(regionOf).length > 0 ? { regionOf } : {}), ...over };
  return { ...three(), [K.profile('p1')]: p };
};
async function docked(regionOf: Record<string, string> = {}, over: Record<string, unknown> = {}, regions: unknown[] = [MINING], timers?: Any) {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1]), win(3, KEYS[2])], storage: regioned(regionOf, over, regions), timers });
  await r.app.start();
  return r;
}
/** The rect the page of `key` was last told to be at. */
const lastPlace = (r: ReturnType<typeof rig>, key: string): Rect => r.ofType('place').filter((m) => m.overlayKey === key).at(-1)?.bounds;
/** A drag end: the overlay moves to (x, y) and keeps the size it is at now (the last place sent, else its stored rect). */
const dragTo = (r: ReturnType<typeof rig>, key: string, x: number, y: number): void => { const c = lastPlace(r, key) ?? r.app.store.layout('flat')[key]; r.say({ t: 'placed', overlayKey: key, bounds: R(x, y, c.width, c.height) }); };
const inRect = (a: Rect, b: Rect): boolean => a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height;
const apart = (a: Rect, b: Rect): boolean => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;

test('regions: a docked overlay is shown at the tile of its region; its stored layout rect stays the spot it had', async () => {
  const r = await docked({ [KEYS[0]]: 'r1' });
  assert.deepEqual(lastPlace(r, KEYS[0]), MINING.rect);
  assert.deepEqual(r.app.store.layout('flat')[KEYS[0]], R(100, 100, 320, 180)); // not overwritten: it is where the overlay goes when it undocks
  assert.deepEqual(r.app.store.layout('flat')[KEYS[1]], R(500, 100, 320, 180)); // not docked: untouched
  assert.equal(r.ofType('place').some((m) => m.overlayKey === KEYS[1]), false);
});

test('regions: several members are tiled inside the region without overlap, in DOCK order (the order of regionOf), not key order', async () => {
  const r = await docked({ [KEYS[1]]: 'r1', [KEYS[0]]: 'r1' });
  const a = lastPlace(r, KEYS[1]), b = lastPlace(r, KEYS[0]);
  assert.ok(inRect(a, MINING.rect) && inRect(b, MINING.rect) && apart(a, b));
  assert.ok(a.x < b.x || a.y < b.y); // KEYS[1] was docked first: first tile
  assert.deepEqual(r.app.regionInfo('r1'), { members: [KEYS[1], KEYS[0]], capacity: r.app.regionInfo('r1')?.capacity, fits: 2, unplaced: [] });
  assert.ok((r.app.regionInfo('r1')?.capacity ?? 0) >= 2);
});

test('regions: a drop whose centre is inside a region docks the overlay; one undo record, labelled Dock with the region name; the stored rect is the pre-drag one', async () => {
  const r = await docked();
  r.say({ t: 'placed', overlayKey: KEYS[1], bounds: R(1100, 150, 320, 180) });
  await sleep(40);
  assert.equal(r.app.store.profile().regionOf?.[KEYS[1]], 'r1');
  assert.deepEqual(r.app.store.layout('flat')[KEYS[1]], R(500, 100, 320, 180));
  assert.deepEqual(r.ofType('place').at(-1), { t: 'place', overlayKey: KEYS[1], bounds: MINING.rect });
  assert.equal(r.app.undoDescription()?.kind, 'dock');
  assert.deepEqual(r.app.undoDescription(), { kind: 'dock', name: 'Name2', region: 'Mining' });
});

test('regions: a drop outside every region undocks and keeps the dropped spot; the others re-tile', async () => {
  const r = await docked({ [KEYS[0]]: 'r1', [KEYS[1]]: 'r1' });
  const size = lastPlace(r, KEYS[0]);
  dragTo(r, KEYS[0], 100, 600);
  await sleep(40);
  assert.equal(r.app.store.profile().regionOf?.[KEYS[0]], undefined);
  assert.equal(r.app.store.profile().regionOf?.[KEYS[1]], 'r1');
  assert.deepEqual(r.app.store.layout('flat')[KEYS[0]], R(100, 600, size.width, size.height));
  assert.deepEqual(lastPlace(r, KEYS[1]), MINING.rect); // the one left fills the region
  assert.deepEqual(r.app.undoDescription(), { kind: 'undock', name: 'Name1', region: 'Mining' });
});

test('regions: a drop inside the own region snaps back to the tile, keeps the assignment, and leaves the last real undo step alone (a no-op never replaces it)', async () => {
  const r = await docked({ [KEYS[0]]: 'r1' });
  r.say({ t: 'placed', overlayKey: KEYS[2], bounds: R(1500, 800, 320, 180) }); // a real move
  const before = r.app.undoDescription();
  dragTo(r, KEYS[0], 1050, 120);
  await sleep(40);
  assert.equal(r.app.store.profile().regionOf?.[KEYS[0]], 'r1');
  assert.deepEqual(lastPlace(r, KEYS[0]), MINING.rect);
  assert.deepEqual(r.app.store.layout('flat')[KEYS[0]], R(100, 100, 320, 180));
  assert.deepEqual(r.app.undoDescription(), before);
  // a wheel resize of the docked tile snaps back and does not touch the step either
  r.say({ t: 'placed', overlayKey: KEYS[0], bounds: R(1000, 100, 400, 225) });
  await sleep(40);
  assert.deepEqual(lastPlace(r, KEYS[0]), MINING.rect);
  assert.deepEqual(r.app.undoDescription(), before);
});

test('regions: undo of a dock restores the assignment and the layout; undo of an undock docks again', async () => {
  const r = await docked({ [KEYS[0]]: 'r1' });
  const tiled = lastPlace(r, KEYS[0]);
  r.say({ t: 'placed', overlayKey: KEYS[1], bounds: R(1100, 150, 320, 180) });
  await sleep(40);
  assert.notDeepEqual(lastPlace(r, KEYS[0]), tiled); // two members share the region now
  assert.equal(r.app.undo(), true);
  await sleep(40);
  assert.equal(r.app.store.profile().regionOf?.[KEYS[1]], undefined);
  assert.deepEqual(r.app.store.layout('flat')[KEYS[1]], R(500, 100, 320, 180));
  assert.deepEqual(lastPlace(r, KEYS[1]), R(500, 100, 320, 180));
  assert.deepEqual(lastPlace(r, KEYS[0]), tiled);
  assert.equal(r.app.canUndo(), false);
  dragTo(r, KEYS[0], 100, 600);
  await sleep(40);
  assert.equal(r.app.store.profile().regionOf, undefined);
  assert.equal(r.app.undo(), true);
  await sleep(40);
  assert.equal(r.app.store.profile().regionOf?.[KEYS[0]], 'r1');
  assert.deepEqual(lastPlace(r, KEYS[0]), tiled);
  assert.deepEqual(r.app.store.layout('flat')[KEYS[0]], R(100, 100, 320, 180));
});

test('regions: a pass while the dock write is in flight does not put the overlay back (undock by drop keeps the spot)', async () => {
  const r = await docked({ [KEYS[0]]: 'r1' });
  const size = lastPlace(r, KEYS[0]);
  r.gate.hold = true;
  dragTo(r, KEYS[0], 100, 600);
  const n = r.posted.length;
  await sleep(5);
  r.h.active({ id: 2 }); // any event that runs a pass while the profile write is still waiting
  await sleep(20);
  assert.deepEqual(r.app.store.layout('flat')[KEYS[0]], R(100, 600, size.width, size.height));
  r.gate.release();
  await sleep(40);
  assert.equal(r.app.store.profile().regionOf, undefined);
  assert.deepEqual(r.app.store.layout('flat')[KEYS[0]], R(100, 600, size.width, size.height));
  assert.deepEqual(r.posted.slice(n).filter((m: Any) => m.t === 'place' && m.overlayKey === KEYS[0]), []); // the page was never sent back to the tile
});

test('regions: Ctrl+Z before the dock write has landed leaves the overlay undocked at its old spot, whichever way the writes finish', async () => {
  const r = await docked();
  r.gate.hold = true;
  r.say({ t: 'placed', overlayKey: KEYS[1], bounds: R(1100, 150, 320, 180) });
  await sleep(5);
  r.app.undo();
  r.gate.release();
  await sleep(10);
  r.gate.release();
  await sleep(40);
  assert.equal(r.app.store.profile().regionOf, undefined);
  assert.deepEqual(lastPlace(r, KEYS[1]), R(500, 100, 320, 180));
});

test('regions: a dock whose write fails is forgotten again, the overlay goes back to its spot', async () => {
  const r = await docked();
  const origSet = r.eve.storage.set;
  r.eve.storage.set = async () => { throw new Error('disk'); };
  r.say({ t: 'placed', overlayKey: KEYS[1], bounds: R(1100, 150, 320, 180) });
  await sleep(40);
  r.eve.storage.set = origSet;
  assert.equal(r.app.regionInfo('r1')?.members.length, 0);
  assert.deepEqual(lastPlace(r, KEYS[1]), R(500, 100, 320, 180));
});

test('regions: a member that does not fit keeps its own spot and never sits on another tile; the newest member is the one left out', async () => {
  const small = { id: 'r1', name: 'Mining', rect: R(1000, 100, 200, 120) }; // one 192x108 tile
  const r = await docked({ [KEYS[1]]: 'r1' }, {}, [small]);
  assert.deepEqual(await r.app.assign(KEYS[0], 'r1'), { ok: true });
  await sleep(40);
  const t = lastPlace(r, KEYS[1]);
  assert.ok(inRect(t, small.rect));
  assert.deepEqual(r.app.store.layout('flat')[KEYS[0]], R(100, 100, 320, 180));
  assert.equal(r.ofType('place').some((m) => m.overlayKey === KEYS[0] && !apart(m.bounds, t)), false); // never sent onto the tile
  assert.ok(apart(t, r.app.store.layout('flat')[KEYS[0]]));
  assert.deepEqual(r.app.regionInfo('r1'), { members: [KEYS[1], KEYS[0]], capacity: 1, fits: 1, unplaced: [KEYS[0]] });
});

test('regions: capacity is how many thumbnails the region can hold, whatever the members', async () => {
  const r = await docked();
  const one = (await r.app.addRegion('One', R(10, 10, 200, 120))) as Any;
  assert.equal(r.app.regionInfo(one.id)?.capacity, 1);
  assert.ok((r.app.regionInfo('r1')?.capacity ?? 0) > 1);
});

test('regions: a group move of a docked tile snaps it back, the free ones are placed, one record for the free ones', async () => {
  const c = clock();
  const r = await docked({ [KEYS[0]]: 'r1' }, {}, [MINING], c);
  const tile = lastPlace(r, KEYS[0]);
  r.say({ t: 'select', overlayKey: KEYS[0] });
  r.say({ t: 'select', overlayKey: KEYS[1] });
  r.say({ t: 'gmove', overlayKey: KEYS[1], dx: 0, dy: 500 });
  c.advance(50); await sleep(0);
  r.say({ t: 'placed', overlayKey: KEYS[1], bounds: R(500, 600, 320, 180) });
  await sleep(10);
  assert.deepEqual(lastPlace(r, KEYS[0]), tile);
  assert.deepEqual(r.app.store.layout('flat')[KEYS[0]], R(100, 100, 320, 180));
  assert.deepEqual(r.app.store.layout('flat')[KEYS[1]], R(500, 600, 320, 180));
  assert.equal(r.app.store.profile().regionOf?.[KEYS[0]], 'r1');
});

test('regions: a locked profile does not dock or undock by drop', async () => {
  const r = await docked({ [KEYS[0]]: 'r1' }, { locked: true });
  r.say({ t: 'placed', overlayKey: KEYS[1], bounds: R(1100, 150, 320, 180) });
  r.say({ t: 'placed', overlayKey: KEYS[0], bounds: R(100, 600, 320, 180) });
  await sleep(40);
  assert.deepEqual(r.app.store.profile().regionOf, { [KEYS[0]]: 'r1' });
});

test('regions: removing a region undocks its members; they go back to their stored spots', async () => {
  const r = await docked({ [KEYS[0]]: 'r1' });
  assert.deepEqual(await r.app.removeRegion('r1'), { ok: true });
  assert.equal(r.app.store.profile().regions, undefined);
  assert.equal(r.app.store.profile().regionOf, undefined);
  assert.deepEqual(lastPlace(r, KEYS[0]), R(100, 100, 320, 180));
  assert.deepEqual(await r.app.removeRegion('nope'), { ok: false, error: 'unknown' });
});

test('regions: the cap is enforced and a bad rect or name is refused with a reason; update and assign are validated too', async () => {
  const r = await docked();
  for (let i = 1; i < 8; i++) assert.equal((await r.app.addRegion(`R${i}`, R(10 * i, 10, 400, 300))).ok, true);
  assert.equal(r.app.regions().length, 8);
  assert.deepEqual(await r.app.addRegion('Nine', R(10, 10, 400, 300)), { ok: false, error: 'limit' });
  await r.app.removeRegion('r1');
  assert.deepEqual(await r.app.addRegion('Bad', R(10, 10, 0, 300)), { ok: false, error: 'rect' });
  assert.deepEqual(await r.app.addRegion('  ', R(10, 10, 400, 300)), { ok: false, error: 'name' });
  const added = await r.app.addRegion('Ok', R(10, 10, 400, 300));
  assert.ok(added.ok);
  const id = added.ok ? added.id : '';
  assert.deepEqual(await r.app.updateRegion(id, { rect: R(10, 10, -5, 300) }), { ok: false, error: 'rect' });
  assert.deepEqual(await r.app.updateRegion('nope', { name: 'x' }), { ok: false, error: 'unknown' });
  assert.deepEqual(await r.app.updateRegion(id, { name: 'Renamed', rect: R(20, 20, 500, 300) }), { ok: true });
  assert.deepEqual(r.app.regions().find((x) => x.id === id), { id, name: 'Renamed', rect: R(20, 20, 500, 300) });
  assert.deepEqual(await r.app.assign(KEYS[2], 'nope'), { ok: false, error: 'unknown' });
  assert.deepEqual(await r.app.assign('zz', id), { ok: false, error: 'key' });
  assert.deepEqual(await r.app.assign(KEYS[2], id), { ok: true });
  assert.equal(r.app.store.profile().regionOf?.[KEYS[2]], id);
  assert.deepEqual(await r.app.assign(KEYS[2], null), { ok: true });
  assert.equal(r.app.store.profile().regionOf, undefined);
});

test('regions: moving a region retiles its members; fit info says how many fit and which do not', async () => {
  const r = await docked({ [KEYS[0]]: 'r1', [KEYS[1]]: 'r1', [KEYS[2]]: 'r1' });
  assert.deepEqual(await r.app.updateRegion('r1', { rect: R(100, 700, 200, 120) }), { ok: true });
  await sleep(40);
  assert.deepEqual(r.app.regionInfo('r1'), { members: [KEYS[0], KEYS[1], KEYS[2]], capacity: 1, fits: 1, unplaced: [KEYS[1], KEYS[2]] });
  assert.ok(inRect(lastPlace(r, KEYS[0]), R(100, 700, 200, 120)));
  assert.deepEqual(lastPlace(r, KEYS[1]), R(500, 100, 320, 180)); // left out: its own spot
  assert.equal(r.app.regionInfo('nope'), null);
});

test('regions: moveMember reorders the tiles (clamped), the dock order is the new order, and it is not an undo step', async () => {
  const r = await docked({ [KEYS[0]]: 'r1', [KEYS[1]]: 'r1', [KEYS[2]]: 'r1' });
  dragTo(r, KEYS[2], 1000, 700); // dragged out of the region: it is undocked
  await sleep(40);
  assert.deepEqual(r.app.regionInfo('r1')?.members, [KEYS[0], KEYS[1]]);
  const step = r.app.undoDescription();
  assert.deepEqual(await r.app.moveMember('r1', KEYS[1], 0), { ok: true });
  assert.deepEqual(r.app.regionInfo('r1')?.members, [KEYS[1], KEYS[0]]);
  assert.deepEqual(r.app.store.profile().regionOf && Object.keys(r.app.store.profile().regionOf!), [KEYS[1], KEYS[0]]);
  assert.ok(lastPlace(r, KEYS[1]).x < lastPlace(r, KEYS[0]).x || lastPlace(r, KEYS[1]).y < lastPlace(r, KEYS[0]).y);
  assert.deepEqual(await r.app.moveMember('r1', KEYS[1], 99), { ok: true });
  assert.deepEqual(r.app.regionInfo('r1')?.members, [KEYS[0], KEYS[1]]);
  assert.deepEqual(await r.app.moveMember('r1', KEYS[0], -4), { ok: true });
  assert.deepEqual(r.app.regionInfo('r1')?.members, [KEYS[0], KEYS[1]]);
  assert.deepEqual(r.app.undoDescription(), step);
  assert.deepEqual(await r.app.moveMember('nope', KEYS[0], 0), { ok: false, error: 'unknown' });
  assert.deepEqual(await r.app.moveMember('r1', KEYS[2], 0), { ok: false, error: 'key' }); // not docked there
  assert.deepEqual(await r.app.moveMember('r1', 'zz', 0), { ok: false, error: 'key' });
});

test('regions: a login spot is named "Login N" in the member data and the undo text, not left unnamed', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(5, null, false, 'login')], storage: regioned() });
  await r.app.start();
  assert.equal(r.app.memberName('login:1'), 'Login 1');
  assert.equal(r.app.memberName(KEYS[0]), 'Name1');
  r.say({ t: 'placed', overlayKey: 'login:1', bounds: R(1100, 150, 320, 180) });
  await sleep(40);
  assert.deepEqual(r.app.regionInfo('r1')?.members, ['login:1']);
  assert.deepEqual(r.app.undoDescription(), { kind: 'dock', name: 'Login 1', region: 'Mining' });
});

test('group: a follower that closes mid-drag leaves the edit; the others go on from the same offset', async () => {
  const { r, c } = await grouped();
  r.say({ t: 'gmove', overlayKey: KEYS[0], dx: 100, dy: 0 });
  c.advance(50); await sleep(0);
  const closing = r.created.find((o: Any) => o.key === KEYS[2]);
  r.h.closed({ id: closing.id });
  await sleep(0);
  r.say({ t: 'gmove', overlayKey: KEYS[0], dx: 200, dy: 0 });
  c.advance(50); await sleep(0);
  const last = r.batches.at(-1) ?? [];
  assert.deepEqual(last.map((i: Any) => i.bounds), [R(700, 100, 320, 180)]); // KEYS[1] moved ONCE by 200 from its start, not by 100 + 200
});

// ---- dock order across regions, rest rects in a fresh scope, the dock cap -------------------------------------------------------------
const ONE = { id: 'r2', name: 'One', rect: R(100, 600, 200, 120) }; // holds one 192x108 tile
const twoRegions = (regionOf: Record<string, string>, over: Record<string, unknown> = {}) => ({
  ...three(), [K.profile('p1')]: { ...defaultProfile('p1', 'Main'), regions: [MINING, ONE], regionOf, ...over },
});
async function twoDocked(regionOf: Record<string, string>, over: Record<string, unknown> = {}) {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1]), win(3, KEYS[2])], storage: twoRegions(regionOf, over) });
  await r.app.start();
  return r;
}

test('regions: assign into another region makes the overlay the NEWEST member there, not the slot it had in the dock list', async () => {
  const r = await twoDocked({ [KEYS[0]]: 'r1', [KEYS[1]]: 'r2' });
  assert.deepEqual(await r.app.assign(KEYS[0], 'r2'), { ok: true });
  await sleep(30);
  assert.deepEqual(r.app.regionInfo('r2')?.members, [KEYS[1], KEYS[0]]);
  assert.deepEqual(r.app.regionInfo('r2')?.unplaced, [KEYS[0]]);
});

test('regions: dropping a docked tile on a full region docks it as the leftover; the old member keeps its tile; undo puts both back in their old order', async () => {
  const r = await twoDocked({ [KEYS[0]]: 'r1', [KEYS[1]]: 'r2' });
  const t = lastPlace(r, KEYS[0]);
  const oneTile = lastPlace(r, KEYS[1]);
  r.say({ t: 'placed', overlayKey: KEYS[0], bounds: R(200 - t.width / 2, 660 - t.height / 2, t.width, t.height) });
  await sleep(30);
  assert.deepEqual(r.app.regionInfo('r2')?.unplaced, [KEYS[0]]);
  assert.deepEqual(lastPlace(r, KEYS[1]), oneTile);
  assert.equal(r.app.undo(), true);
  await sleep(30);
  assert.deepEqual(r.app.regionInfo('r1')?.members, [KEYS[0]]);
  assert.deepEqual(r.app.regionInfo('r2')?.members, [KEYS[1]]);
  assert.deepEqual(Object.keys(r.app.store.profile().regionOf ?? {}), [KEYS[0], KEYS[1]]); // the dock order is as it was
});

test('regions: undo of a re-dock out of a full region puts the overlay back on its tile, not the leftover slot', async () => {
  const r = await twoDocked({ [KEYS[0]]: 'r2', [KEYS[1]]: 'r2' }); // r2 holds one: KEYS[0] has the tile
  assert.deepEqual(r.app.regionInfo('r2')?.unplaced, [KEYS[1]]);
  dragTo(r, KEYS[0], 1200, 200); // into Mining
  await sleep(30);
  assert.deepEqual(r.app.regionInfo('r1')?.members, [KEYS[0]]);
  assert.deepEqual(r.app.regionInfo('r2')?.unplaced, []); // KEYS[1] has the tile now
  r.app.undo();
  await sleep(30);
  assert.deepEqual(r.app.regionInfo('r2')?.members, [KEYS[0], KEYS[1]]);
  assert.deepEqual(r.app.regionInfo('r2')?.unplaced, [KEYS[1]]);
  assert.deepEqual(r.app.regionInfo('r1')?.members, []);
});

const freshScope = async (regionOf: Record<string, string>) => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1]), win(3, KEYS[2])], storage: regioned(regionOf, { layoutMode: 'perActive' }) });
  await r.app.start();
  r.h.active({ id: 2 }); // the scope of KEYS[1]: nothing stored in it yet
  await r.app.refresh();
  return r;
};

test('regions: per-active scope with no stored layout: Remove from a region puts the overlay back at a rest rect, off the tile', async () => {
  const r = await freshScope({ [KEYS[1]]: 'r1', [KEYS[2]]: 'r1' });
  assert.deepEqual(await r.app.assign(KEYS[1], null), { ok: true });
  await sleep(30);
  await r.app.refresh();
  const a = lastPlace(r, KEYS[1]), b = lastPlace(r, KEYS[2]);
  assert.ok(apart(a, b), 'the removed overlay does not sit on the tile of the remaining member');
  assert.deepEqual(a, R(500, 100, 320, 180)); // the flat layout's spot for it
});

test('regions: the first move in a fresh scope never writes a docked overlay\'s tile down as its rest rect', async () => {
  const r = await freshScope({ [KEYS[1]]: 'r1', [KEYS[2]]: 'r1' });
  const tile = lastPlace(r, KEYS[2]);
  r.say({ t: 'placed', overlayKey: KEYS[0], bounds: R(50, 50, 320, 180) });
  assert.notDeepEqual(r.app.store.layout(KEYS[1])[KEYS[2]], tile);
  assert.deepEqual(r.app.store.layout(KEYS[1])[KEYS[2]], R(1500, 300, 320, 180));
});

test('regions: a dock that would be the 65th entry is not made, no Dock step is recorded, and an assign says limit', async () => {
  const many: Record<string, string> = {};
  for (let i = 0; i < 64; i++) many[(i + 16).toString(16).padStart(2, '0').repeat(16)] = 'r1';
  const r = await docked(many);
  r.say({ t: 'placed', overlayKey: KEYS[0], bounds: R(1300, 250, 320, 180) });
  await sleep(50);
  assert.equal(Object.hasOwn(r.app.store.profile().regionOf ?? {}, KEYS[0]), false);
  assert.notEqual(r.app.undoDescription()?.kind, 'dock');
  assert.deepEqual(r.app.store.layout('flat')[KEYS[0]], R(1300, 250, 320, 180)); // it was a move
  assert.deepEqual(await r.app.assign(KEYS[0], 'r1'), { ok: false, error: 'limit' });
});

test('regions: a dock whose write fails leaves no Dock step to undo', async () => {
  const r = await docked();
  r.eve.storage.set = async () => { throw new Error('disk'); };
  r.say({ t: 'placed', overlayKey: KEYS[1], bounds: R(1100, 150, 320, 180) });
  await sleep(40);
  assert.equal(r.app.canUndo(), false);
});

// ---- undo while locked, release state re-read when the view is shown ---------------------------------------------------------------
test('MM-1: undo refused while locked (the record stays untouched, no layout write, no overlay place)', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: two() });
  await r.app.start();
  r.say({ t: 'placed', overlayKey: KEYS[1], bounds: R(700, 300, 320, 180) });
  // the lock is set underneath the record (the order a stale call could meet it in)
  (r.app.store.profile() as Any).locked = true;
  r.posted.length = 0;
  assert.equal(r.app.undo(), false);
  assert.deepEqual(r.app.store.layout('flat')[KEYS[1]], R(700, 300, 320, 180));
  assert.deepEqual(placed(r), []);
});

test('MM-1: lock clears the undo record', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: two() });
  await r.app.start();
  r.say({ t: 'placed', overlayKey: KEYS[1], bounds: R(700, 300, 320, 180) });
  assert.equal(r.app.canUndo(), true);
  await r.app.store.updateProfile((p) => ({ ...p, locked: true }));
  assert.equal(r.app.canUndo(), false);
  assert.equal(r.app.undoDescription(), null);
});

test('MM-2: release state re-read when the view is shown (the host path changed to the portal under a registered set)', async () => {
  const p = defaultProfile('p1', 'Mine'); p.bindings.minimizeAll = ['F10']; p.hotkeyTrigger = 'release';
  const r = rig({ windows: [win(1, KEYS[0], true)], storage: { [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: p } });
  await r.app.start();
  await r.app.hotkeys.register();
  assert.equal(r.app.hotkeys.results().length > 0, true);
  assert.equal(r.app.hotkeys.results()[0].trigger, undefined);
  let seen = 0; r.app.hotkeys.onResults(() => { seen++; });
  (r.eve as Any).hotkeys.list = async () => [{ id: 'minall.0', chord: 'F10', ok: true, trigger: 'press' }];
  r.app.noteVisible();
  await sleep(40);
  assert.equal(r.app.hotkeys.results()[0].trigger, 'press');
  assert.equal(seen, 1);
});

test('MM-1: a skip recorded while locked can be undone, and the lock does not wipe it', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: two() });
  await r.app.start();
  await r.app.store.updateProfile((p) => ({ ...p, locked: true }));
  r.app.toggleSkipKey(KEYS[1]);
  assert.equal(r.app.canUndo(), true);
  assert.deepEqual(r.app.skippedKeys(), [KEYS[1]], 'the skip was recorded while locked');
  await r.app.store.updateProfile((p) => ({ ...p, locked: true, name: 'again' })); // another profile event while locked
  assert.equal(r.app.canUndo(), true);
  assert.equal(r.app.undo(), true);
  assert.equal(r.app.canUndo(), false);
  assert.equal(r.app.skippedKeys().includes(KEYS[1]), false, 'the undo toggled the skip back');
});

test('MM-2: a register that finished during the re-read list() is not overwritten by the stale answer', async () => {
  const p = defaultProfile('p1', 'Mine'); p.bindings.minimizeAll = ['F10']; p.hotkeyTrigger = 'release';
  const r = rig({ windows: [win(1, KEYS[0], true)], storage: { [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: p } });
  await r.app.start();
  await r.app.hotkeys.register();
  let seen = 0; r.app.hotkeys.onResults(() => { seen++; });
  (r.eve as Any).hotkeys.list = async () => {
    await r.app.store.updateProfile((q) => ({ ...q, bindings: { ...q.bindings, minimizeAll: ['F11'] } }));
    await r.app.hotkeys.register();
    return [{ id: 'minall.0', chord: 'F10', ok: true, trigger: 'press' }]; // stale: asked before the new register
  };
  const before = JSON.stringify(r.app.hotkeys.results());
  r.app.noteVisible();
  await sleep(80);
  const after = r.app.hotkeys.results();
  assert.equal(after.some((x: Any) => x.trigger === 'press' && x.chord === 'F10'), false);
  assert.notEqual(JSON.stringify(after), before);
});

test('a refused frame layer is not asked again by a window-list change; a config change asks once', async () => {
  const r = rig({ windows: [win(1, KEYS[0], true), win(2, KEYS[1])], storage: badgesStorage('chip'), refuseBadge: true });
  await r.app.start();
  await sleep(40);
  const creates = (): number => r.createParams.filter((p) => p.type === 'badge').length;
  const c0 = creates();
  assert.equal(c0, 2, 'one refused create per key');
  r.setWindows([win(1, KEYS[0]), win(2, KEYS[1], true)]); // a focus switch and a title change
  r.h.active(2);
  r.h.windows([win(1, KEYS[0]), { ...win(2, KEYS[1], true), title: 'EVE - changed' }]);
  await sleep(60);
  assert.equal(creates(), c0, 'a window-list change does not retry');
  await r.app.store.setProfile({ ...r.app.store.profile(), look: 'badges' }); // a config change
  await sleep(60);
  assert.equal(creates(), c0 + 2, 'a profile change retries once per key, not twice');
});
