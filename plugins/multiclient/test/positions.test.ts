// Save and restore the positions of the EVE client windows, on a user act only. The host side is a fake: what matters here is WHEN the plugin calls
// windows.setBounds (synchronously in the click or the hotkey press, never anywhere else) and what it shows afterwards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MainApp, type ChannelLike } from '../src/app/app.js';
import { mountSettings } from '../src/pages/settings-view.js';
import { defaultProfile, migrateProfile } from '../src/logic/profile.js';
import { buildBindings, parseBindingId } from '../src/logic/hotkeys.js';
import { K } from '../src/logic/storekeys.js';
import { KEYS } from './fixtures.js';
import { FEl, FRoot } from './fakedom.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const pk = (n: number): string => KEYS[n - 1];
const rect = (n: number) => ({ x: n * 100, y: n * 10, width: 800 + n, height: 600 + n });
const SAVED_AT = new Date(2026, 10, 17, 21, 4).getTime(); // local 21:04

interface Opts {
  support?: Any; // the moveSupport answer; a function throws or hangs
  windows?: Any[]; // the listed windows; default three online clients, ids 1..3 (keys pk(1..3))
  stored?: Any; // the content of the positions key at start
  result?: (items: Any[]) => Any[] | Promise<Any[]>; // the setBounds answer
  profile?: (p: Any) => void;
}
async function rig(o: Opts = {}) {
  const win = (n: number, extra: Any = {}): Any => ({ id: n, kind: 'client', key: pk(n), character: `Test Pilot ${n}`, characterId: 2000 + n, active: false, minimized: false, bounds: rect(n), ...extra });
  let listed: Any[] = o.windows ?? [win(1), win(2), win(3)];
  const p = defaultProfile('p1', 'Main');
  o.profile?.(p);
  const store = new Map<string, unknown>([[K.index, { v: 1, ids: ['p1'] }], [K.active, 'p1'], [K.profile('p1'), JSON.parse(JSON.stringify(p))], [K.names, {}]]);
  if (o.stored !== undefined) store.set(K.positions, o.stored);
  const calls: Any[][] = [];
  const handlers: { changed?: (l: Any[]) => void; pressed?: (e: Any) => void } = {};
  const eve: Any = {
    storage: {
      get: async ({ key }: Any) => (store.has(key) ? JSON.parse(JSON.stringify(store.get(key))) : null),
      set: async ({ key, value }: Any) => { store.set(key, JSON.parse(JSON.stringify(value))); return true; },
      keys: async () => [...store.keys()], delete: async ({ key }: Any) => store.delete(key),
    },
    settings: { get: async () => ({}), onChanged() {} },
    windows: {
      subscribe: async () => true, list: async () => listed, displays: async () => [], onChanged: (h: Any) => { handlers.changed = h; }, onActiveChanged() {}, onDisplaysChanged() {},
      moveSupport: async () => o.support ?? { supported: true },
      setBounds: (params: Any) => { calls.push(params.items); return Promise.resolve((o.result ?? ((items: Any[]) => items.map((i) => ({ id: i.id, ok: true, bounds: i.bounds }))))(params.items)); },
      focus: async () => true, minimize: async () => true,
    },
    overlays: { create: async () => ({ id: 50, type: 'x', key: 'k', bounds: { x: 0, y: 0, width: 384, height: 216 }, visible: true }), close: async () => true, raise: async () => true, update: async () => true, onClosed() {}, onMoved() {}, setBounds: async () => [] },
    hotkeys: { register: async ({ bindings }: Any) => bindings.map((b: Any) => ({ id: b.id, chord: b.chord, ok: true })), list: async () => [], clear: async () => true, onPressed: (h: Any) => { handlers.pressed = h; } },
  };
  const unref: Any = { set: (f: () => void, ms: number) => { const t = setTimeout(f, ms); t.unref(); return t; }, clear: (t: Any) => { clearTimeout(t); } };
  const ch: Any = { postMessage() {}, onmessage: null, close() {} };
  const clock = { t: 5_000 }; // the monotonic clock of the repeat guard; a test moves it with adv()
  const app = new MainApp(eve, { channel: ch as ChannelLike, debounceMs: 10, timers: unref, now: () => SAVED_AT, mono: () => clock.t });
  await app.start();
  const root = new FRoot();
  (globalThis as Any).document = { activeElement: null, addEventListener() {}, documentElement: { style: { setProperty() {} } }, createElement: (tag: string) => new FEl(tag) };
  mountSettings(root as Any, { app, eve: {}, linux: true, now: () => SAVED_AT });
  const settle = (): Promise<void> => sleep(40);
  await settle();
  const find = (t: string, nth = 0): FEl => { const e = root.querySelectorAll(`[data-t="${t}"]`)[nth]; assert.ok(e, `${t} #${nth}`); return e; };
  const all = (t: string): FEl[] => root.querySelectorAll(`[data-t="${t}"]`);
  /** The click is dispatched and NOT awaited: what the fake saw by the time it returns is what the handler did synchronously. */
  const clickNow = (t: string): void => { root.on.click({ target: find(t) }); };
  const click = async (t: string): Promise<void> => { clickNow(t); await settle(); };
  return { adv: (ms: number): void => { clock.t += ms; }, app, root, store, calls, handlers, find, all, clickNow, click, settle, win, setList: (l: Any[]) => { listed = l; }, html: (): string => root.innerHTML };
}
const SAVED = { v: 1, savedAt: SAVED_AT, rects: { [pk(1)]: rect(11), [pk(2)]: rect(12), [pk(3)]: rect(13) } };

test('P53-1 Save writes the key from the window list: clients with a key, not minimized, no login or other windows; the line shows the count and the time', async () => {
  const r = await rig({ windows: [] });
  const w = r.win;
  r.setList([w(1), w(2, { minimized: true }), w(3), { id: 9, kind: 'login', key: null, active: false, minimized: false, bounds: rect(9) }, { id: 10, kind: 'other', key: null, windowClass: 'obs', active: false, minimized: false, bounds: rect(10) }]);
  r.handlers.changed?.([w(1), w(2, { minimized: true }), w(3), { id: 9, kind: 'login', key: null, active: false, minimized: false, bounds: rect(9) }, { id: 10, kind: 'other', key: null, windowClass: 'obs', active: false, minimized: false, bounds: rect(10) }]);
  assert.match(r.find('positions-saved').textContent, /^Nothing saved yet$/);
  await r.click('positions-save');
  assert.deepEqual(r.store.get(K.positions), { v: 1, savedAt: SAVED_AT, rects: { [pk(1)]: rect(1), [pk(3)]: rect(3) } });
  assert.equal(r.find('positions-saved').textContent, '2 clients saved at 21:04');
  assert.equal(r.calls.length, 0, 'Save moves nothing');
});

test('P53-2 Restore makes ONE setBounds call, synchronously in the click handler, with the saved rects of the listed clients only', async () => {
  const r = await rig({ stored: { ...SAVED, rects: { ...SAVED.rects, [pk(5)]: rect(15) } }, windows: [] });
  r.handlers.changed?.([r.win(1), r.win(2), r.win(3)]);
  assert.equal(r.find('positions-restore').disabled, false);
  r.clickNow('positions-restore');
  assert.equal(r.calls.length, 1, 'the fake was called before click() returned (no await or microtask in between)');
  assert.deepEqual(r.calls[0], [{ id: 1, bounds: rect(11) }, { id: 2, bounds: rect(12) }, { id: 3, bounds: rect(13) }]);
  await r.settle();
  assert.equal(r.calls.length, 1);
  // 4 saved, 3 listed and restored, 1 closed
  const lines = r.all('positions-res');
  assert.deepEqual(lines.map((l) => l.textContent), ['Restored 3 of 4.', '1 client is closed.']);
});

test('result lines: all restored; one minimized and one closed; counts per reason', async () => {
  const r = await rig({ stored: SAVED });
  await r.click('positions-restore');
  assert.deepEqual(r.all('positions-res').map((l) => [l.getAttribute('data-state'), l.textContent]), [['ok', 'Restored 3 clients.']]);
  const m = await rig({ stored: SAVED, result: (items) => items.map((i) => (i.id === 2 ? { id: 2, ok: false, reason: 'minimized' } : { id: i.id, ok: true, bounds: i.bounds })) });
  await m.click('positions-restore');
  assert.deepEqual(m.all('positions-res').map((l) => [l.getAttribute('data-state'), l.textContent]), [['partial', 'Restored 2 of 3: 1 is minimized.']]);
  const g = await rig({ stored: SAVED, result: (items) => items.map((i) => (i.id === 1 ? { id: 1, ok: false, reason: 'gone' } : i.id === 2 ? { id: 2, ok: false, reason: 'minimized' } : { id: i.id, ok: true, bounds: i.bounds })) });
  await g.click('positions-restore');
  assert.deepEqual(g.all('positions-res').map((l) => [l.getAttribute('data-state'), l.textContent]), [['partial', 'Restored 1 of 3: 1 is minimized.'], ['partial', '1 client is closed.']]);
  const x = await rig({ stored: SAVED, result: (items) => items.map((i) => ({ id: i.id, ok: false, reason: (['maximized', 'refused', 'off_display'] as const)[i.id - 1] })) });
  await x.click('positions-restore');
  assert.deepEqual(x.all('positions-res').map((l) => l.textContent), ['Restored 0 of 3: 1 is maximized, 1 was not moved, 1 is off every screen.']);
});

test('a held Enter (repeats under 1000 ms apart) makes one call; the guard opens after 1 s of quiet', async () => {
  const r = await rig({ stored: SAVED });
  r.clickNow('positions-restore'); // t = 0
  assert.equal(r.calls.length, 1);
  await r.settle(); // the call is answered: not in flight any more
  for (const _ of [400, 800, 1200]) { r.adv(400); r.clickNow('positions-restore'); }
  assert.equal(r.calls.length, 1, 'repeats at 400, 800 and 1200 ms make no call (each is within 1 s of the previous one)');
  assert.deepEqual(r.all('positions-res').map((l) => l.textContent), ['Restored 3 clients.']);
  r.adv(1100); // t = 2300
  r.clickNow('positions-restore');
  assert.equal(r.calls.length, 2, '1100 ms after the last repeat it runs again');
});

test('the repeat guard rule: an activation exactly 1000 ms after the previous one is allowed, 999 ms is not', async () => {
  for (const [gap, calls] of [[999, 1], [1000, 2], [1001, 2]] as const) {
    const r = await rig({ stored: SAVED });
    r.clickNow('positions-restore');
    await r.settle();
    r.adv(gap);
    r.clickNow('positions-restore');
    assert.equal(r.calls.length, calls, `${gap} ms after the previous call`);
  }
});

test('the repeat guard ignores the wall clock: a wall-clock step makes no difference', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const r = await rig({ stored: SAVED });
  r.clickNow('positions-restore');
  await r.settle();
  t.mock.timers.tick(5_000); // the wall clock jumps; the monotonic one does not move
  r.clickNow('positions-restore');
  assert.equal(r.calls.length, 1);
});

test('a whole call that fails shows one line and the plugin carries on', async () => {
  const r = await rig({ stored: SAVED, result: () => Promise.reject(Object.assign(new Error('x'), { code: 'not_permitted' })) });
  await r.click('positions-restore');
  assert.deepEqual(r.all('positions-res').map((l) => [l.getAttribute('data-state'), l.textContent]), [['partial', 'Positions could not be restored.']]);
  assert.equal(r.find('positions-restore').disabled, false);
});

test('nothing saved: Restore is disabled and makes no call', async () => {
  const r = await rig();
  assert.equal(r.find('positions-restore').disabled, true);
  assert.equal(r.find('positions-restore-row').getAttribute('data-state'), 'disabled');
  await r.click('positions-restore');
  assert.equal(r.calls.length, 0);
});

test('P53-3 start, window events, profile switch and import never call setBounds, however much is saved', async () => {
  const r = await rig({ stored: SAVED, windows: [] });
  assert.equal(r.calls.length, 0, 'start');
  r.handlers.changed?.([r.win(1), r.win(2), r.win(3)]);
  r.handlers.changed?.([r.win(1), r.win(2)]);
  r.handlers.changed?.([r.win(1), r.win(2), r.win(3, { active: true })]);
  await r.settle();
  const id2 = await r.app.createProfile({ clone: true });
  await r.app.switchProfile(id2);
  await r.app.switchProfile('p1');
  const p = JSON.parse(JSON.stringify(r.app.store.profile())); p.id = 'p9'; p.name = 'Imported';
  await r.app.importProfiles([p], {});
  await r.settle();
  assert.equal(r.calls.length, 0, 'profile switch and import');
  assert.deepEqual(r.store.get(K.positions), SAVED, 'the saved key is not part of a profile and is not touched');
});

test('P53-4 a Restore hotkey press makes one setBounds call; the binding is registered as restore.<i>', async () => {
  const r = await rig({ stored: SAVED, profile: (p) => { p.bindings.restorePositions = ['F7']; } });
  assert.deepEqual(parseBindingId('restore.0'), { kind: 'restore' });
  assert.equal(parseBindingId('restore.x'), null);
  r.handlers.changed?.([r.win(1), r.win(2), r.win(3)]);
  assert.equal(r.calls.length, 0);
  r.handlers.pressed?.({ id: 'restore.0' });
  await r.settle();
  assert.equal(r.calls.length, 1);
  assert.deepEqual(r.calls[0].map((i: Any) => i.id), [1, 2, 3]);
  assert.deepEqual(r.all('positions-res').map((l) => l.textContent), ['Restored 3 clients.'], 'the same result display');
});

test('the Restore binding: label, order after undo, chord shown in the Other hotkeys row hk-restore', async () => {
  const p = defaultProfile('p1', 'Main'); p.bindings.undo = ['F9']; p.bindings.restorePositions = ['F7'];
  const b = buildBindings(p, {}).bindings;
  assert.deepEqual(b.map((x) => [x.id, x.chord, x.label]), [['undo.0', 'F9', 'Undo the last thumbnail edit'], ['restore.0', 'F7', 'Restore EVE window positions']]);
  const r = await rig({ profile: (q) => { q.bindings.restorePositions = ['F7']; } });
  assert.match(r.html(), /data-t="hk-restore"><span class="mc-chord" data-t="chord" data-bid="restore\.0">F7</);
  assert.match(r.html(), /<b>Restore EVE window positions<\/b><span class="mc-sub">Same as the Restore positions button\. A window moves only when you press this key\.<\/span>/);
});

test('the profile reads and keeps bindings.restorePositions; an absent key is none and not written', () => {
  const p = defaultProfile('p1', 'Main');
  assert.equal('restorePositions' in p.bindings, false);
  const q = JSON.parse(JSON.stringify(p)); q.bindings.restorePositions = ['F7'];
  const r = migrateProfile(q) as Any;
  assert.deepEqual(r.profile.bindings.restorePositions, ['F7']);
  const e = JSON.parse(JSON.stringify(p)); e.bindings.restorePositions = [];
  assert.equal('restorePositions' in (migrateProfile(e) as Any).profile.bindings, false);
});

test('P53-5 unsupported (Wayland): Restore is disabled with the board line, Save still works, a hotkey press does nothing', async () => {
  const r = await rig({ stored: SAVED, support: { supported: false, why: 'wayland' }, profile: (p) => { p.bindings.restorePositions = ['F7']; } });
  assert.equal(r.find('positions-restore').disabled, true);
  assert.equal(r.find('positions-restore-row').getAttribute('data-state'), 'disabled');
  const line = r.find('positions-res');
  assert.equal(line.getAttribute('data-state'), 'unavail');
  assert.equal(line.textContent, 'Restoring positions is not available on a Wayland session. You can still save positions.');
  assert.equal(r.find('positions-save').disabled, false);
  await r.click('positions-save');
  assert.equal((r.store.get(K.positions) as Any).savedAt, SAVED_AT);
  r.handlers.pressed?.({ id: 'restore.0' });
  await r.settle();
  assert.equal(r.calls.length, 0);
});

test('moveSupport that fails or answers platform: Restore disabled with a plain line', async () => {
  const r = await rig({ stored: SAVED, support: { supported: false, why: 'platform' } });
  assert.equal(r.find('positions-restore').disabled, true);
  assert.equal(r.find('positions-res').textContent, 'Restoring positions is not available on this system. You can still save positions.');
});

test('a stored key that is not valid reads as nothing saved', async () => {
  for (const bad of [{ v: 2, savedAt: 1, rects: {} }, { v: 1, savedAt: 'x', rects: {} }, { v: 1, savedAt: 1, rects: { nope: rect(1) } }, { v: 1, savedAt: 1, rects: { [pk(1)]: { x: 0, y: 0, width: 0, height: 5 } } }, 'x']) {
    const r = await rig({ stored: bad });
    assert.equal(r.find('positions-saved').textContent, 'Nothing saved yet');
    assert.equal(r.find('positions-restore').disabled, true);
  }
});

// ---- the section is the board's frames (dark): nothing saved, saved, the Wayland line ---------------------------------------------------------------
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const boardFrames = (): string[] => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'design', 'board-mc-rest-settings-2026-11-17.html'), 'utf8').split('\n')
  .find((l) => l.includes('S5 EVE window positions, dark'))!.match(/<section class="mc-sec" data-t="sec-positions">.*?<\/section>/gs)!;
const same = (a: string, b: string): void => { let i = 0; while (i < a.length && a[i] === b[i]) i++; assert.equal(a === b, true, `first difference at ${i}: ours ...${a.slice(Math.max(0, i - 40), i + 80)} board ...${b.slice(Math.max(0, i - 40), i + 80)}`); };
const ours = (html: string): string => html.match(/<section class="mc-sec" data-t="sec-positions">.*?<\/section>/s)![0];
test('S5 frames byte for byte: nothing saved, saved, Wayland', async () => {
  const f = boardFrames();
  assert.equal(f.length, 5);
  same(ours((await rig()).html()), f[0]);
  same(ours((await rig({ stored: SAVED })).html()), f[1]);
  same(ours((await rig({ stored: SAVED, support: { supported: false, why: 'wayland' } })).html()), f[4]);
});
test('S5 result frames byte for byte: all restored; one minimized and one closed', async () => {
  const f = boardFrames();
  const a = await rig({ stored: SAVED }); await a.click('positions-restore');
  same(ours(a.html()), f[2]);
  const b = await rig({ stored: SAVED, result: (items) => items.map((i) => (i.id === 1 ? { id: 1, ok: false, reason: 'gone' } : i.id === 2 ? { id: 2, ok: false, reason: 'minimized' } : { id: i.id, ok: true, bounds: i.bounds })) });
  await b.click('positions-restore');
  same(ours(b.html()), f[3]);
});

// ---- one transient moveSupport() error must not disable Restore for the session --------------------------------------------------------------
test('MM-5: a failed moveSupport is asked again when the view opens', async () => {
  const r = await rig({ stored: { v: 1, savedAt: SAVED_AT, rects: { [pk(1)]: rect(1) } } });
  let fail = true; let asked = 0;
  (r.app as Any).positions.d.eve.windows.moveSupport = async () => { asked++; if (fail) throw Object.assign(new Error('x'), { code: 'internal' }); return { supported: true }; };
  await r.app.positions.load();
  assert.equal(r.app.positions.support(), 'platform');
  assert.equal(r.app.positions.canRestore(), false);
  fail = false;
  r.app.noteVisible();
  await sleep(40);
  assert.equal(asked, 2);
  assert.equal(r.app.positions.support(), 'yes');
  assert.equal(r.app.positions.canRestore(), true);
  r.app.noteVisible(); // a real answer is never asked twice
  await sleep(40);
  assert.equal(asked, 2);
});
