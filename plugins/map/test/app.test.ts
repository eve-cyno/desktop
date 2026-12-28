import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MapApp } from '../src/app/app.js';
import { borderStats } from '../src/logic/borders.js';
import { clock } from './clock.js';
import { indexOf, neighbours } from '../src/data/universe.js';
import { bundled, bundledFiles } from './bundled.js';

// The real bundled pack: committed, so a missing one fails the file.
const pack = bundledFiles();
const JITA = 30000142, T0 = 1_790_000_000_000;

function setup(opts: { fail?: boolean; delayMs?: number; heldCall?: { method: string; params: unknown }; jumpBridges?: unknown; clickShortcuts?: unknown; animateMap?: unknown; settingsFail?: boolean; manualSettings?: boolean; prefs?: unknown } = {}) {
  const pending: { resolve(v: unknown): void; reject(e: unknown): void }[] = [];
  let jb: unknown = opts.jumpBridges ?? ''; let cs: unknown = opts.clickShortcuts; let am: unknown = opts.animateMap; let settingsGets = 0; let settingsFail = !!opts.settingsFail;
  let onSettings: ((c: { key: string }) => void) | null = null;
  let failing = !!opts.fail;
  const handlers = new Map<string, (p: unknown, c: string) => unknown>();
  let changed: ((e: { id: string; version: string }) => void) | null = null;
  let getPacks = 0;
  let held: Promise<unknown> | null = null;
  const api = {
    storage: { get: async () => opts.prefs ?? null, set: async () => {} },
    data: {
      getPack: async () => { getPacks++; if (opts.delayMs) await new Promise<void>(r => setTimeout(r, opts.delayMs)); if (failing) throw { code: 'unavailable', message: 'x' }; return { id: 'sde.universe', version: pack.version, sha256: '', size: pack.bytes.length, bytes: pack.bytes }; },
      packVersion: async () => ({ id: 'sde.universe', version: pack.version, sha256: '', size: 0 }),
      onPackChanged: (h: (e: { id: string; version: string }) => void) => { changed = h; },
    },
    settings: { get: async () => { settingsGets++; if (opts.manualSettings) return new Promise((resolve, reject) => { pending.push({ resolve, reject }); }); if (settingsFail) throw { code: 'unavailable' }; return { jumpBridges: jb, ...(cs === undefined ? {} : { clickShortcuts: cs }), ...(am === undefined ? {} : { animateMap: am }) }; }, onChanged: (h: (c: { key: string }) => void) => { onSettings = h; } },
    services: { call: async () => ({}), handle: (iface: string, method: string, fn: (p: unknown, c: string) => unknown) => {
      handlers.set(`${iface}/${method}`, fn);
      // The preload delivers a call it held while the handler was missing the moment the handler is registered, inside handle().
      if (opts.heldCall && method === opts.heldCall.method) held = Promise.resolve().then(() => undefined).then(() => undefined).then(() => fn(opts.heldCall!.params, 'dev.x.y'));
    } },
  };
  // A real DOMStringMap writes the string "undefined" for an undefined assignment: this fake does the same, so such an assignment shows up in the tests.
  const store = new Map<string, string>();
  const root = { dataset: new Proxy({} as Record<string, string | undefined>, {
    set: (_t, k: string, v) => { store.set(k, String(v)); return true; }, get: (_t, k: string) => store.get(k),
    deleteProperty: (_t, k: string) => { store.delete(k); return true; }, ownKeys: () => [...store.keys()],
    getOwnPropertyDescriptor: (_t, k: string) => (store.has(k) ? { value: store.get(k), enumerable: true, configurable: true, writable: true } : undefined),
  }) };
  const cl = clock(); let now = T0;
  const advance = (ms: number) => { now += ms; cl.advance(ms); };
  const docHandlers = new Map<string, (() => void)[]>();
  const doc = { visibilityState: 'visible', addEventListener: (type: string, fn: () => void) => { docHandlers.set(type, [...(docHandlers.get(type) ?? []), fn]); } };
  const watchFns: { fn: () => void; on: boolean }[] = []; let watchCleared = 0;
  const app = new MapApp({ api: api as never, root: root as never, doc: doc as never, watch: fn => { const w = { fn, on: true }; watchFns.push(w); return () => { watchCleared++; w.on = false; }; }, now: () => now, schedule: (fn, ms) => { const id = cl.set(fn, ms); return () => cl.clear(id); } });
  // jump: the wall clock moves with no timer firing (a machine asleep, a clock set forward); fireDoc: an event on the document.
  const setSetting = (v: unknown, key = 'jumpBridges') => { jb = v; onSettings!({ key }); };
  const setShortcuts = (v: unknown) => { cs = v; onSettings!({ key: 'clickShortcuts' }); };
  const setAnimate = (v: unknown) => { am = v; onSettings!({ key: 'animateMap' }); };
  return { pending, setSetting, setShortcuts, setAnimate, settingsGets: () => settingsGets, failSettings: (f: boolean) => { settingsFail = f; }, app, root, tickWatch: () => { for (const w of watchFns) if (w.on) w.fn(); }, watching: () => watchFns.filter(w => w.on).length, watchCleared: () => watchCleared, jump: (ms: number) => { now += ms; }, fireDoc: (type: string) => { for (const f of docHandlers.get(type) ?? []) f(); }, doc, store, setFail: (f: boolean) => { failing = f; }, handlers, advance, cl, fireChanged: () => changed!({ id: 'sde.universe', version: 'next' }), getPacks: () => getPacks, held: () => held };
}

test('start decodes the pack, registers the handlers and marks the root ready', async () => {
  const t = setup();
  await t.app.start();
  assert.equal(t.root.dataset.state, 'ready');
  assert.equal(t.root.dataset.systems, '5485'); assert.equal(t.root.dataset.drawn, '5228');
  assert.equal(t.root.dataset.pack, pack.version);
  assert.equal(t.root.dataset.markers, '0'); assert.equal(t.root.dataset.epoch, t.app.store!.epoch);
  assert.ok(t.handlers.has('evecyno.map/setLayer') && t.handlers.has('evecyno.map/system'));
  const r = await t.handlers.get('evecyno.map/system')!({ name: 'Jita' }, 'dev.x.y') as { id: number; epoch: string };
  assert.equal(r.id, JITA); assert.equal(r.epoch, t.app.store!.epoch);
});

test('a failing getPack marks the root error and the handlers answer unavailable', async () => {
  const t = setup({ fail: true });
  await t.app.start();
  assert.equal(t.root.dataset.state, 'error'); assert.equal(t.root.dataset.error, 'unavailable');
  assert.equal(t.app.universe, null); assert.equal(t.app.store, null);
  assert.ok(t.handlers.has('evecyno.map/route'), 'handlers are registered before the pack');
  await assert.rejects(async () => t.handlers.get('evecyno.map/system')!({ name: 'Jita' }, 'dev.x.y'), (e: { code?: string }) => e.code === 'unavailable');
});

test('the expiry timer drops markers when they expire and updates data-markers', async () => {
  const t = setup();
  await t.app.start();
  await t.handlers.get('evecyno.map/setLayer')!({ layerId: 'a', label: 'A', markers: [{ id: 'm1', system: JITA, kind: 'report', expiresAt: T0 + 1500 }, { id: 'm2', system: JITA, kind: 'ping', expiresAt: T0 + 5000 }] }, 'dev.x.y');
  assert.equal(t.root.dataset.markers, '2'); assert.equal(t.cl.pending(), 1, 'one expiry timer');
  t.advance(1400); assert.equal(t.root.dataset.markers, '2');
  t.advance(200); assert.equal(t.root.dataset.markers, '1'); assert.equal(t.cl.pending(), 1);
  t.advance(4000); assert.equal(t.root.dataset.markers, '0'); assert.equal(t.cl.pending(), 0, 'no timer with nothing to expire');
});

test('a pack change starts a new store with a new epoch', async () => {
  const t = setup();
  await t.app.start();
  const before = t.app.store!.epoch;
  await t.handlers.get('evecyno.map/setLayer')!({ layerId: 'a', label: 'A', markers: [{ id: 'm1', system: JITA, kind: 'report' }] }, 'dev.x.y');
  assert.equal(t.root.dataset.markers, '1');
  const next = new Promise<void>(r => t.app.onChange(() => r()));
  t.fireChanged(); await next;
  assert.notEqual(t.app.store!.epoch, before); assert.equal(t.root.dataset.epoch, t.app.store!.epoch);
  assert.equal(t.root.dataset.markers, '0'); assert.equal(t.getPacks(), 2); assert.equal(t.root.dataset.state, 'ready');
});

test('no data-* attribute ever holds the string "undefined", and a failed reload clears the stale state', async () => {
  const t = setup();
  await t.app.start();
  assert.ok(![...t.store.values()].includes('undefined'));
  assert.equal(t.store.has('error'), false, 'no error attribute while ready');
  await t.handlers.get('evecyno.map/setLayer')!({ layerId: 'a', label: 'A', markers: [{ id: 'm1', system: JITA, kind: 'report' }] }, 'dev.x.y');
  t.setFail(true);
  const next = new Promise<void>(r => t.app.onChange(() => r()));
  t.fireChanged(); await next;
  assert.equal(t.root.dataset.state, 'error'); assert.equal(t.root.dataset.error, 'unavailable');
  for (const k of ['epoch', 'systems', 'drawn', 'markers', 'pack']) assert.equal(t.store.has(k), false, `${k} is cleared after a failed reload`);
  assert.ok(![...t.store.values()].includes('undefined'));
  t.setFail(false);
  const again = new Promise<void>(r => t.app.onChange(() => r()));
  t.fireChanged(); await again;
  assert.equal(t.root.dataset.state, 'ready'); assert.equal(t.store.has('error'), false, 'the error code goes when the pack is back');
  assert.equal(t.root.dataset.drawn, '5228');
});

test('dispose drops the timer, the listeners and a load that is still in flight', async () => {
  const t = setup();
  await t.app.start();
  await t.handlers.get('evecyno.map/setLayer')!({ layerId: 'a', label: 'A', markers: [{ id: 'm1', system: JITA, kind: 'report', expiresAt: T0 + 1500 }] }, 'dev.x.y');
  assert.equal(t.cl.pending(), 1);
  let heard = 0; t.app.onChange(() => { heard++; });
  t.fireChanged();   // a load in flight
  t.app.dispose();
  assert.equal(t.cl.pending(), 0, 'the expiry timer is cancelled');
  await new Promise<void>(r => setTimeout(r, 50));
  assert.equal(heard, 0, 'listeners are gone and the superseded load is dropped'); assert.equal(t.cl.pending(), 0);
  t.advance(5000);
});

test('a call held across a cold start waits for the pack and is answered, not refused', async () => {
  const t = setup({ delayMs: 30, heldCall: { method: 'system', params: { name: 'Jita' } } });
  await t.app.start();
  const r = await t.held() as { id: number; epoch: string };
  assert.equal(r.id, JITA); assert.equal(r.epoch, t.app.store!.epoch);
});

test('a call that arrives while the pack is loading waits for it', async () => {
  const t = setup({ delayMs: 30 });
  const started = t.app.start();
  const r = await t.handlers.get('evecyno.map/system')!({ name: 'Jita' }, 'dev.x.y') as { id: number };
  assert.equal(r.id, JITA);
  await started;
});

test('a call held across a cold start is answered unavailable only when the load failed', async () => {
  const t = setup({ fail: true, delayMs: 30, heldCall: { method: 'system', params: { name: 'Jita' } } });
  await t.app.start();
  await assert.rejects(async () => t.held(), (e: { code?: string }) => e.code === 'unavailable');
});

test('a wall-clock jump past an expiry (sleep) drops the marker when the page is shown again, though the timer never fired', async () => {
  const t = setup(); await t.app.start();
  await t.handlers.get('evecyno.map/setLayer')!({ layerId: 'a', label: 'A', markers: [{ id: 'm1', system: JITA, kind: 'report', expiresAt: T0 + 3000 }] }, 'dev.x.y');
  assert.equal(t.root.dataset.markers, '1');
  t.jump(60_000);   // the machine slept for a minute: the 3 s timer is still pending
  assert.equal(t.cl.pending(), 1, 'the timer did not fire');
  t.fireDoc('visibilitychange');
  assert.equal(t.root.dataset.markers, '0', 'data-markers after the page is visible again');
  assert.equal([...t.app.store!.markers()].length, 0);
  assert.equal(t.app.store!.expire(), 0, 'the refresh already swept the expired marker out of the store');
  assert.equal(t.cl.pending(), 0, 'no timer left with nothing to expire');
});

test('a read after a clock jump never shows an expired marker, even when no event came', async () => {
  const t = setup(); await t.app.start();
  await t.handlers.get('evecyno.map/setLayer')!({ layerId: 'a', label: 'A', markers: [{ id: 'm1', system: JITA, kind: 'report', expiresAt: T0 + 3000 }, { id: 'm2', system: JITA, kind: 'ping', expiresAt: T0 + 600_000 }] }, 'dev.x.y');
  t.jump(60_000);
  assert.deepEqual([...t.app.store!.markers()].map(m => m.id), ['m2'], 'markers()');
  assert.equal(t.app.store!.layers()[0].markers, 1, 'the layer row counts the live marker only');
});

test('a page that is not visible does not refresh on a visibilitychange to hidden', async () => {
  const t = setup(); await t.app.start();
  await t.handlers.get('evecyno.map/setLayer')!({ layerId: 'a', label: 'A', markers: [{ id: 'm1', system: JITA, kind: 'report', expiresAt: T0 + 3000 }] }, 'dev.x.y');
  t.jump(60_000); t.doc.visibilityState = 'hidden'; t.fireDoc('visibilitychange');
  assert.equal(t.root.dataset.markers, '1', 'a hidden page does no work');
  t.doc.visibilityState = 'visible'; t.fireDoc('visibilitychange');
  assert.equal(t.root.dataset.markers, '0');
});

// Long session: 24 virtual hours of a consumer that renews 4 markers a second. Nothing may accumulate: the store, the timers, the change listeners.
test('24 hours of a 4/s consumer: the store stays bounded, at most one timer is pending, the listener counts do not grow', async () => {
  const t = setup(); await t.app.start();
  const call = t.handlers.get('evecyno.map/updateMarkers')!, set = t.handlers.get('evecyno.map/setLayer')!;
  await set({ layerId: 'a', label: 'A', markers: [] }, 'dev.x.y');
  const appListeners = () => (t.app as unknown as { listeners: unknown[] }).listeners.length;
  const storeListeners = () => (t.app.store as unknown as { listeners: unknown[] }).listeners.length;
  const held = () => { let k = 0; for (const l of (t.app.store as unknown as { byKey: Map<string, { markers: Map<string, unknown> }> }).byKey.values()) k += l.markers.size; return k; };   // stored, expired or not
  const a0 = appListeners(), s0 = storeListeners();
  const STEP = 250, TOTAL = 24 * 3600 * 1000;
  let n = 0, maxMarkers = 0, maxTimers = 0;
  for (let at = 0; at < TOTAL; at += STEP) {
    // Each call: one short-lived report (10 s, a fresh id) and one standing marker renewed in place (100 ids, default ttl).
    await call({ layerId: 'a', markers: [{ id: `r${n}`, system: JITA, kind: 'report', expiresAt: T0 + at + 10_000 }, { id: `s${n % 100}`, system: JITA, kind: 'info' }] }, 'dev.x.y');
    t.advance(STEP); n++;
    if (n % 400 === 0) {   // every 100 s of virtual time
      maxMarkers = Math.max(maxMarkers, held()); maxTimers = Math.max(maxTimers, t.cl.pending());
      assert.equal(appListeners(), a0, `app listeners at ${at} ms`); assert.equal(storeListeners(), s0, `store listeners at ${at} ms`);
    }
  }
  assert.ok(maxMarkers <= 100 + 40 + 2, `stored markers peaked at ${maxMarkers}`);
  assert.ok(maxTimers <= 1, `${maxTimers} timers pending at once`);
  assert.equal(t.app.store!.layers().length, 1);
  t.advance(10_000); assert.equal([...t.app.store!.markers()].length, 100, 'only the standing markers are left');
  assert.equal(Number(t.root.dataset.markers), 100);
});

test('the wall-clock watchdog drops an expired marker with no visibilitychange and a timer that never fired', async () => {
  const t = setup(); await t.app.start();
  await t.handlers.get('evecyno.map/setLayer')!({ layerId: 'a', label: 'A', markers: [{ id: 'm1', system: JITA, kind: 'report', expiresAt: T0 + 3000 }] }, 'dev.x.y');
  t.jump(10_000); t.tickWatch();   // on time: 10 s passed, the marker is past its expiry only by the timer's lateness, no jump seen
  assert.equal(t.root.dataset.markers, '1', 'an on-time tick sweeps nothing');
  t.jump(10_000 + 600_000); t.tickWatch();   // the machine slept ten minutes
  assert.equal(t.root.dataset.markers, '0');
  t.app.dispose(); assert.equal(t.watchCleared(), 1, 'dispose clears the watchdog');
});

test('after a clock jump a consumer at its quota can send updateMarkers: expired entries do not count', async () => {
  const t = setup(); await t.app.start();
  const set = t.handlers.get('evecyno.map/setLayer')!, upd = t.handlers.get('evecyno.map/updateMarkers')!;
  const many = (p: string, n: number, expiresAt?: number) => Array.from({ length: n }, (_, k) => ({ id: `${p}${k}`, system: JITA, kind: 'report', ...(expiresAt ? { expiresAt } : {}) }));
  await set({ layerId: 'a', label: 'A', markers: many('o', 1000, T0 + 5000) }, 'dev.x.y');
  await set({ layerId: 'b', label: 'B', markers: many('p', 1000, T0 + 5000) }, 'dev.x.y');   // 2000 = the per-consumer limit
  t.jump(60_000);   // all 2000 are past their expiry, the timer has not run
  const r = await upd({ layerId: 'a', markers: many('n', 10) }, 'dev.x.y') as { accepted: number; skippedCount: number };
  assert.equal(r.skippedCount, 0, 'no quota skips'); assert.equal(r.accepted, 10);
});

test('after a clock jump a single layer full of expired markers takes an update: expired entries of that layer do not count', async () => {
  const t = setup(); await t.app.start();
  const set = t.handlers.get('evecyno.map/setLayer')!, upd = t.handlers.get('evecyno.map/updateMarkers')!;
  const many = (p: string, n: number, expiresAt?: number) => Array.from({ length: n }, (_, k) => ({ id: `${p}${k}`, system: JITA, kind: 'report', ...(expiresAt ? { expiresAt } : {}) }));
  await set({ layerId: 'a', label: 'A', markers: many('o', 2000, T0 + 5000) }, 'dev.x.y');   // the whole per-consumer quota in the one layer
  t.jump(60_000);
  const r = await upd({ layerId: 'a', markers: many('n', 10) }, 'dev.x.y') as { accepted: number; skippedCount: number };
  assert.equal(r.skippedCount, 0); assert.equal(r.accepted, 10);
});

// ---- the jump bridge setting ------------------------------------------------------------------------------------------------------------------------------
const JB_TEXT = 'Jita -> Amarr\nBadName -> Jita\nC-N4OD <-> J5A-IX';
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); await new Promise<void>(r => setImmediate(r)); };
test('the jump bridge setting is read at start and parsed against the universe', async () => {
  const t = setup({ jumpBridges: JB_TEXT });
  assert.equal(t.app.bridges.edges.length, 0, 'nothing before the universe is there');
  await t.app.start(); await settle();
  assert.equal(t.app.bridges.edges.length, 2); assert.equal(t.app.bridges.skipped.length, 1); assert.equal(t.app.bridges.skipped[0].line, 2);
  assert.equal(t.app.bridges.adj.get(t.app.universe!.byName.get('jita')!)!.length, 1);
  assert.equal(t.settingsGets() >= 1, true);
});
test('settings.onChanged for jumpBridges re-reads the text and tells the listeners; other keys are ignored', async () => {
  const t = setup({ jumpBridges: '' });
  await t.app.start(); await settle();
  let told = 0; t.app.onChange(() => { told++; });
  assert.equal(t.app.bridges.edges.length, 0);
  const gets = t.settingsGets();
  t.setSetting(JB_TEXT, 'other'); await settle();
  assert.equal(t.settingsGets(), gets, 'another key is not read'); assert.equal(told, 0);
  t.setSetting(JB_TEXT); await settle();
  assert.equal(t.app.bridges.edges.length, 2); assert.ok(told >= 1);
  t.setSetting('Jita -> Perimeter'); await settle();
  assert.equal(t.app.bridges.edges.length, 1);
  t.setSetting(''); await settle();
  assert.equal(t.app.bridges.edges.length, 0); assert.equal(t.app.bridges.adj.size, 0);
});
test('a setting that is not text, or a settings.get that fails, is no bridges and no crash', async () => {
  for (const bad of [5, null, undefined, {}, ['Jita -> Amarr']]) {
    const t = setup({ jumpBridges: bad }); await t.app.start(); await settle();
    assert.equal(t.app.bridges.edges.length, 0, String(bad));
  }
  const t = setup({ jumpBridges: JB_TEXT, settingsFail: true }); await t.app.start(); await settle();
  assert.equal(t.app.bridges.edges.length, 0); assert.equal(t.root.dataset.state, 'ready');
});
test('a new pack re-parses the text against the new universe', async () => {
  const t = setup({ jumpBridges: JB_TEXT });
  await t.app.start(); await settle();
  const before = t.app.bridges;
  t.fireChanged(); await t.app.loading(); await settle();
  assert.notEqual(t.app.bridges, before, 'parsed again'); assert.equal(t.app.bridges.edges.length, 2);
});
test('the service route uses the bridges only when asked', async () => {
  const t = setup({ jumpBridges: 'Jita -> Amarr' });
  await t.app.start(); await settle();
  const route = t.handlers.get('evecyno.map/route')!;
  const p = { from: 'Jita', to: 'Amarr', type: 'gate' };
  assert.equal(((await route(p, 'dev.x.y')) as { jumps: number }).jumps, 11);
  assert.equal(((await route({ ...p, useJumpBridges: true }, 'dev.x.y')) as { jumps: number }).jumps, 1);
});

test('an older settings.get answer that arrives after a newer one does not win', async () => {
  const t = setup({ manualSettings: true });
  const started = t.app.start(); await settle();
  assert.equal(t.pending.length, 1, 'the read at start');
  t.setSetting('', 'jumpBridges'); await settle();
  assert.equal(t.pending.length, 2, 'the read after onChanged');
  t.pending[1].resolve({ jumpBridges: 'Jita -> Perimeter' }); await settle();
  assert.equal(t.app.bridges.edges.length, 1);
  t.pending[0].resolve({ jumpBridges: 'Jita -> Amarr\nJita -> Perimeter\nAmarr -> Perimeter' }); await settle();   // the older answer, late
  assert.equal(t.app.bridges.edges.length, 1, 'the newer text stays');
  await started;
});
test('a settings.get that fails after a change keeps the network that was loaded', async () => {
  const t = setup({ jumpBridges: JB_TEXT });
  await t.app.start(); await settle();
  assert.equal(t.app.bridges.edges.length, 2);
  t.failSettings(true); t.setSetting(JB_TEXT); await settle();
  assert.equal(t.app.bridges.edges.length, 2, 'a transient error is not an empty list');
});

test('a failed settings read is tried again later and does not drop an older read still in flight', async () => {
  const t = setup({ manualSettings: true });
  const started = t.app.start(); await settle();
  t.setSetting('', 'jumpBridges'); await settle();            // read 2 starts while read 1 is in flight
  t.pending[1].reject({ code: 'unavailable' }); await settle(); // read 2 fails
  t.pending[0].resolve({ jumpBridges: 'Jita -> Perimeter' }); await settle();
  assert.equal(t.app.bridges.edges.length, 1, 'the older answer applies: nothing newer was applied');
  t.advance(1000); await settle();                              // the retry of read 2
  assert.equal(t.pending.length, 3, 'a retry read was made after 1 s');
  t.pending[2].resolve({ jumpBridges: 'Jita -> Perimeter\nJita -> Amarr' }); await settle();
  assert.equal(t.app.bridges.edges.length, 2);
  await started;
});
test('a settings read that keeps failing is tried 3 times more and then left alone', async () => {
  const t = setup({ manualSettings: true });
  const started = t.app.start(); await settle();
  t.pending[0].reject({}); await settle();
  for (const ms of [1000, 3000, 10_000]) { t.advance(ms); await settle(); t.pending[t.pending.length - 1].reject({}); await settle(); }
  assert.equal(t.pending.length, 4); t.advance(60_000); await settle(); assert.equal(t.pending.length, 4, 'no fifth read');
  assert.equal(t.app.bridges.edges.length, 0); await started;
});

// ---- idle suspension keeps the layers (2026-10-31) ---------- ----
import { DrawSuspender, SUSPEND_MS, wireSuspend } from '../src/app/suspend.js';

test('DrawSuspender: hidden for 30 min suspends once, shown resumes, at most one timer, none while shown', () => {
  const cl = clock(); const handlers: (() => void)[] = [];
  const doc = { visibilityState: 'visible', addEventListener: (_t: string, fn: () => void) => { handlers.push(fn); } };
  const calls: string[] = [];
  const s = new DrawSuspender(doc as never, { onSuspend: () => calls.push('suspend'), onResume: () => calls.push('resume') }, (fn, ms) => { const id = cl.set(fn, ms); return () => cl.clear(id); });
  const fire = (v: string) => { doc.visibilityState = v; for (const h of handlers) h(); };
  assert.equal(cl.pending(), 0, 'a shown page has no timer');
  fire('hidden'); fire('hidden'); assert.equal(cl.pending(), 1, 'one timer however often the event comes');
  cl.advance(SUSPEND_MS - 1); assert.deepEqual(calls, []); assert.equal(s.suspended, false);
  fire('visible'); assert.equal(cl.pending(), 0, 'shown before the end: the timer goes'); assert.deepEqual(calls, []);
  fire('hidden'); cl.advance(SUSPEND_MS - 1); assert.deepEqual(calls, [], 'the count restarts at each hide');
  cl.advance(1); assert.deepEqual(calls, ['suspend']); assert.equal(s.suspended, true); assert.equal(cl.pending(), 0);
  fire('hidden'); assert.equal(cl.pending(), 0, 'already suspended: no second timer'); assert.deepEqual(calls, ['suspend']);
  fire('visible'); assert.deepEqual(calls, ['suspend', 'resume']); assert.equal(s.suspended, false);
});

test('DrawSuspender: a page that starts hidden counts from its start', () => {
  const cl = clock(); const calls: string[] = [];
  new DrawSuspender({ visibilityState: 'hidden', addEventListener: () => undefined } as never, { onSuspend: () => calls.push('s'), onResume: () => calls.push('r') }, (fn, ms) => { const id = cl.set(fn, ms); return () => cl.clear(id); });
  cl.advance(SUSPEND_MS); assert.deepEqual(calls, ['s']);
});

test('the store and the expiry survive a long hidden time: same epoch, layerKnown true, a marker that expired meanwhile is gone, one timer', async () => {
  const t = setup();
  await t.app.start();
  const call = (m: string, p: unknown) => t.handlers.get(`evecyno.map/${m}`)!(p, 'dev.x.y') as Promise<Record<string, unknown>>;
  const set = await call('setLayer', { layerId: 'a', label: 'A', markers: [{ id: 'short', system: JITA, kind: 'report', expiresAt: T0 + 40 * 60_000 }, { id: 'long', system: JITA, kind: 'ping', expiresAt: T0 + 3_000_000 }] });
  const epoch = set.epoch;
  t.advance(31 * 60_000);   // hidden 31 min: the page is suspended (drawing only); nothing here touches the store
  assert.equal(t.root.dataset.markers, '2'); assert.equal(t.cl.pending(), 1, 'one expiry timer while suspended');
  const up = await call('updateMarkers', { layerId: 'a', markers: [{ id: 'new', system: JITA, kind: 'hostile' }] });
  assert.equal(up.layerKnown, true); assert.equal(up.epoch, epoch, 'the same epoch'); assert.equal(t.root.dataset.markers, '3');
  const rm = await call('removeMarkers', { layerId: 'a', ids: ['new'] });
  assert.equal(rm.layerKnown, true); assert.equal(rm.epoch, epoch);
  t.advance(10 * 60_000);   // 41 min: "short" has expired by its own timer, with no page work in between
  assert.equal(t.root.dataset.markers, '1'); assert.equal(t.cl.pending(), 1, 'one timer for the next expiry, at most');
  t.advance(20 * 60_000);
  assert.equal(t.root.dataset.markers, '0'); assert.equal(t.cl.pending(), 0);
  const again = await call('setLayer', { layerId: 'a', label: 'A', markers: [{ id: 'z', system: JITA, kind: 'info' }] });
  assert.equal(again.epoch, epoch, 'the epoch changes only with the store, never with the drawing');
});

test('the clock watchdog is stopped while the page is hidden and re-armed on show (no wake-up every 10 s while suspended)', async () => {
  const t = setup();
  await t.app.start();
  assert.equal(t.watching(), 1);
  t.doc.visibilityState = 'hidden'; t.fireDoc('visibilitychange');
  assert.equal(t.watching(), 0, 'no watchdog interval while hidden');
  t.doc.visibilityState = 'hidden'; t.fireDoc('visibilitychange'); assert.equal(t.watching(), 0);
  t.advance(31 * 60_000);
  t.doc.visibilityState = 'visible'; t.fireDoc('visibilitychange');
  assert.equal(t.watching(), 1, 'one watchdog again after the show');
  t.doc.visibilityState = 'visible'; t.fireDoc('visibilitychange'); assert.equal(t.watching(), 1, 'a second show event does not add another');
  t.app.dispose(); assert.equal(t.watching(), 0);
});

test('the page wiring: a suspend calls only views.suspend, the app and its store stay; the show calls views.resume', async () => {
  const t = setup();
  await t.app.start();
  const cl = clock(); const handlers: (() => void)[] = []; const calls: string[] = [];
  const doc = { visibilityState: 'visible', addEventListener: (_t: string, fn: () => void) => { handlers.push(fn); } };
  const dataset: Record<string, string | undefined> = {};
  wireSuspend(doc as never, { dataset }, { suspend: () => calls.push('suspend'), resume: () => calls.push('resume') }, (fn, ms) => { const id = cl.set(fn, ms); return () => cl.clear(id); });
  assert.equal(dataset.draw, 'on');
  const store = t.app.store, epoch = store!.epoch;
  doc.visibilityState = 'hidden'; for (const h of handlers) h(); cl.advance(SUSPEND_MS);
  assert.deepEqual(calls, ['suspend']); assert.equal(dataset.draw, 'suspended');
  assert.equal(t.app.store, store, 'the same store object'); assert.equal(t.app.store!.epoch, epoch); assert.equal(t.root.dataset.state, 'ready');
  doc.visibilityState = 'visible'; for (const h of handlers) h();
  assert.deepEqual(calls, ['suspend', 'resume']); assert.equal(dataset.draw, 'on');
});

test('APP-borders-built-once: one build per decoded universe, none per region opened, one more after a pack change', async () => {
  const t = setup();
  const b0 = borderStats.builds;
  assert.equal(t.app.borders, null);
  await t.app.start();
  assert.equal(borderStats.builds, b0 + 1);
  const b = t.app.borders!;
  for (const r of t.app.universe!.regions.values()) b.of(r.id);
  assert.equal(borderStats.builds, b0 + 1);
  const next = new Promise<void>(r => t.app.onChange(() => r()));
  t.fireChanged(); await next;
  assert.equal(borderStats.builds, b0 + 2);
  assert.notEqual(t.app.borders, b);
});

test('clickShortcuts: on without a value, off when the setting is false, a changed value applies without a reload, an odd value or a failed read keeps it on', async () => {
  const a = setup(); await a.app.start(); await settle();
  assert.equal(a.app.shortcutsOn(), true, 'no value: the default is on');
  const b = setup({ clickShortcuts: false }); await b.app.start(); await settle();
  assert.equal(b.app.shortcutsOn(), false);
  b.setShortcuts(true); await settle();
  assert.equal(b.app.shortcutsOn(), true);
  b.setShortcuts(false); await settle();
  assert.equal(b.app.shortcutsOn(), false);
  b.setShortcuts('no'); await settle();
  assert.equal(b.app.shortcutsOn(), true, 'not a boolean: the default');
  const c = setup({ clickShortcuts: false, settingsFail: true }); await c.app.start(); await settle();
  assert.equal(c.app.shortcutsOn(), true, 'read failure keeps the default');
});
test('animateMap: on without a value, a saved false is read at the first load, a changed value applies without a reload, an odd value or a failed read keeps it on', async () => {
  const a = setup(); await a.app.start(); await settle();
  assert.equal(a.app.animateMapOn(), true, 'no value: the default is on');
  const b = setup({ animateMap: false }); await b.app.start(); await settle();
  assert.equal(b.app.animateMapOn(), false, 'a saved false counts from the first read, not only after a change');
  b.setAnimate(true); await settle();
  assert.equal(b.app.animateMapOn(), true);
  b.setAnimate(false); await settle();
  assert.equal(b.app.animateMapOn(), false);
  b.setAnimate('no'); await settle();
  assert.equal(b.app.animateMapOn(), true, 'not a boolean: the default');
  b.setAnimate(false); await settle(); b.setAnimate(0); await settle();
  assert.equal(b.app.animateMapOn(), true, 'only the boolean false turns it off');
  const c = setup({ animateMap: false, settingsFail: true }); await c.app.start(); await settle();
  assert.equal(c.app.animateMapOn(), true, 'read failure keeps the default');
});
test('clickShortcuts: a change of the setting does not re-read the bridge text', async () => {
  const t = setup({ jumpBridges: JB_TEXT }); await t.app.start(); await settle();
  const edges = t.app.bridges;
  t.setShortcuts(false); await settle();
  assert.equal(t.app.bridges, edges);
});

test('the route service follows the saved avoid list of the Map', async () => {
  const found = async (prefs?: unknown): Promise<unknown> => {
    const t = setup({ prefs });
    await t.app.start();
    return ((await t.handlers.get('evecyno.map/route')!({ type: 'gate', from: JITA, to: 30002187 }, 'dev.x.y')) as { found: boolean }).found;
  };
  assert.equal(await found(), true);
  const u = bundled(), wall = Array.from(neighbours(u, indexOf(u, JITA)), i => u.ids[i]);   // every way out of Jita
  assert.equal(await found({ v: 1, route: { avoid: wall } }), false);
});
