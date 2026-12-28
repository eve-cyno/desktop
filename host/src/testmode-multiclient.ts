// --test=multiclient: the window features against the fake EVE clients (tools/fake-eve; test.sh exports their X11 ids in
// FAKE_EVE_IDS). Two fixture plugins ask for the window list: one without a network host (it sees names) and one with (keys only).
// Checks run in order and the first failure ends the run: `TEST_FAIL <check>: <why>`. Window titles and character names are never
// printed: only ids, counts and codes. Later checks were added before `MC-reload-closes`, which stays last.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BaseWindow, webContents } from 'electron';
import type { OverlayInfo, WindowInfo } from '@eve-cyno/plugin-api';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import { ElectronOverlayWindow } from './overlaywin';
import { displays } from './osscreen';
import { sharedPlugin } from './paths';
import { clampedSize } from './thumbgeom';
import { allowAll, copyPlugin, done } from './testmodes';

const MC = 'dev.evecyno.test.multiclient', NET = 'dev.evecyno.test.netwindows';
const HEX32 = /^[0-9a-f]{32}$/;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// Every xdotool child is async with a timeout: a blocked `windowactivate --sync` must never stall the main thread (the 240 s limit
// has to be able to fire).
const xdotool = (args: string[]): Promise<void> => new Promise((resolve, reject) => {
  execFile('xdotool', args, { timeout: 5000 }, err => err ? reject(new Error(`xdotool ${args[0]} failed`)) : resolve());
});

// Runs a command and returns its stdout; a non-zero exit (xdotool search with no match) gives what was printed, usually ''.
const xout = (cmd: string, args: string[]): Promise<string> => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 5000 }, (err, out) => {
    if (err && (err as { code?: unknown }).code !== 1) reject(new Error(`${cmd} failed`)); else resolve(String(out));
  });
});
const OVERLAY_TITLE = '^EVE-Cyno overlay - Multiclient test$';
const overlayWindows = async (): Promise<number[]> => (await xout('xdotool', ['search', '--name', OVERLAY_TITLE])).split(/\s+/).filter(Boolean).map(Number);

async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await ok()) return; await sleep(50); }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

export async function runMulticlientTest(cynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), 240_000); // armed first: nothing below may hang the run
  const ids = (process.env.FAKE_EVE_IDS ?? '').split(/\s+/).filter(Boolean).map(Number).filter(n => Number.isSafeInteger(n));
  if (ids.length < 2) return done(false, 'no fake EVE ids');
  const [id1, id2] = ids;
  const win = new BaseWindow({ width: 400, height: 200, title: 'EVE-Cyno multiclient' });
  const host = new PluginHost(win, cynod, () => {}, { prompter: allowAll() });
  const dirs = [MC, NET].map(id => copyPlugin(sharedPlugin(id), id));
  const opened = await Promise.all(dirs.map(d => host.open(d, { x: 0, y: 0, width: 400, height: 200 })));
  if (opened.some(o => o === null)) return done(false, 'fixture plugin did not load');

  // Runs `expr` in the plugin's page; a rejected API call comes back as `<code>: <message>` text.
  const call = (id: string, expr: string): Promise<unknown> =>
    host.evalIn(id, `(async () => { try { return await (${expr}); } catch (e) { return 'ERR ' + (e && e.code) + ': ' + (e && e.message); } })()`);
  const list = async (id: string): Promise<WindowInfo[]> => {
    const r = await call(id, 'eveCyno.windows.list()');
    if (!Array.isArray(r)) throw new Error(`list failed: ${String(r).slice(0, 80)}`);
    return r as WindowInfo[];
  };
  const [s1, s2] = [...ids].sort((a, b) => a - b); // the fixture's cycle goes by id
  const HK = { cycle: 'Control+Alt+Shift+F9', char1: 'Control+Alt+Shift+1', char2: 'Control+Alt+Shift+2' };
  const HK_BINDINGS = [{ id: 'cycle', chord: HK.cycle }, { id: 'char1', chord: HK.char1 }, { id: 'char2', chord: HK.char2 }];
  const active = async (): Promise<number> => Number((await xout('xdotool', ['getactivewindow'])).trim());
  const activate = async (id: number): Promise<void> => { await xdotool(['windowactivate', '--sync', String(id)]); await waitFor(`window ${id} active`, 3000, async () => (await active()) === id); };
  const waitActive = (id: number, what: string) => waitFor(`${what}: window ${id} becoming active`, 3000, async () => (await active()) === id);
  const ovs: OverlayInfo[] = [];
  const slots: { id: number; ov: OverlayInfo; slotId: number }[] = [];
  const th = (overlayId: number, expr: string) => host.evalInOverlay(overlayId, expr);
  const events = (id: string) => host.evalIn(id, 'window.__ev') as Promise<{ type: string; data: { id?: number | null } }[]>;
  type StateEv = { slotId: number; state: string; clamped?: { width: number; height: number } };
  const statesOf = (overlayId: number) => th(overlayId, 'window.__th.states') as Promise<StateEv[]>;
  const xsize = async (id: number): Promise<{ w: number; h: number }> => { // the X window's own size (the client, without a frame)
    const m = /Geometry: (\d+)x(\d+)/.exec(await xout('xdotool', ['getwindowgeometry', String(id)]));
    if (!m) throw new Error(`no geometry for window ${id}`);
    return { w: Number(m[1]), h: Number(m[2]) };
  };

  const checks: [string, () => Promise<void>][] = [
    ['MC-list', async () => {
      const l = await list(MC);
      for (const id of ids) {
        const w = l.find(x => x.id === id);
        if (!w) throw new Error(`window ${id} is not listed`);
        if (w.kind !== 'client') throw new Error(`window ${id} has kind ${w.kind}`);
        if (!HEX32.test(w.key ?? '')) throw new Error(`window ${id} has no 32-hex key`);
        if (typeof w.character !== 'string' || w.character.length === 0) throw new Error(`window ${id} has no character`);
        if (!(w.bounds.width > 0)) throw new Error(`window ${id} has no width`);
      }
      console.log(`MC-list windows=${l.length}`);
    }],
    ['MC-main-unthrottled', async () => {
      for (const id of [MC, NET]) if (host.viewOf(id)?.webContents.getBackgroundThrottling() !== false) throw new Error(`${id}: the main page is throttled in the background`);
    }],
    ['MC-net-hidden', async () => {
      const mc = await list(MC), net = await list(NET);
      for (const id of ids) {
        const w = net.find(x => x.id === id), m = mc.find(x => x.id === id);
        if (!w || !m) throw new Error(`window ${id} is not listed`);
        if ('character' in w || 'characterId' in w) throw new Error(`window ${id} shows a character to a plugin with network access`);
        if (!HEX32.test(w.key ?? '')) throw new Error(`window ${id} has no 32-hex key`);
        if (w.key === m.key) throw new Error(`window ${id} has the same key for both plugins`);
      }
    }],
    // A title change is seen within 1 s: "EVE" is the login screen (kind login, no key), "EVE - <name>" is a client again with the key its
    // name had before, another name gets another key. The names are set from here and never printed; the original title comes back at the end.
    ['MC-title-change', async () => {
      const one = async (): Promise<WindowInfo | undefined> => (await list(MC)).find(w => w.id === id1);
      const settle = async (what: string, ok: (w: WindowInfo | undefined) => boolean): Promise<WindowInfo | undefined> => {
        let seen: WindowInfo | undefined;
        await waitFor(`${what} within 1 s`, 1000, async () => { seen = await one(); return ok(seen); });
        return seen;
      };
      const orig = (await xout('xdotool', ['getwindowname', String(id1)])).replace(/\r?\n$/, '');
      const setName = (n: string) => xdotool(['set_window', '--name', n, String(id1)]);
      try {
        await setName('EVE - Pilot One');
        const first = await settle('the client title', w => w?.kind === 'client' && HEX32.test(w.key ?? ''));
        await setName('EVE');
        await settle('the login title', w => w?.kind === 'login');
        await setName('EVE - Pilot One');
        const back = await settle('the client title again', w => w?.kind === 'client');
        if (back?.key !== first?.key) throw new Error('the same name came back with another key');
        await setName('EVE - \u0104\u015bka Test');
        const other = await settle('the other name', w => w?.kind === 'client' && w.key !== first?.key);
        if (!HEX32.test(other?.key ?? '')) throw new Error('the other name has no 32-hex key');
      } finally {
        await xdotool(['set_window', '--name', orig, String(id1)]).catch(() => undefined);
      }
    }],
    ['MC-focus-needs-gesture', async () => {
      const r = await call(MC, `eveCyno.windows.focus({ id: ${id1} })`);
      if (r !== 'ERR not_permitted: no user gesture') throw new Error(`got ${String(r).slice(0, 80)}`);
    }],
    // A click on the plugin's page (synthetic input into its view: no OS input) earns one credit, which one focus call spends.
    ['MC-gesture-credit', async () => {
      host.inputIn(MC, { type: 'mouseDown', x: 5, y: 5, button: 'left', clickCount: 1 });
      await waitFor('the click granting a credit', 2000, () => host.os.credits.has(MC));
      const r = await call(MC, `eveCyno.windows.focus({ id: ${id1} })`);
      if (r !== true) throw new Error(`focus with a gesture gave ${String(r).slice(0, 80)}`);
      const again = await call(MC, `eveCyno.windows.focus({ id: ${id1} })`);
      if (again !== 'ERR not_permitted: no user gesture') throw new Error('one click paid for two focus calls');
    }],
    // Events a page makes itself are not user input: they never reach `input-event`, so they earn no credit.
    ['MC-synthetic-no-credit', async () => {
      if (host.os.credits.has(MC)) throw new Error('a credit was left over from the click');
      await host.evalIn(MC, `document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', repeat: true })); true`);
      await sleep(400);
      if (host.os.credits.has(MC)) throw new Error('a page-made event earned a credit');
      const r = await call(MC, `eveCyno.windows.focus({ id: ${id1} })`);
      if (r !== 'ERR not_permitted: no user gesture') throw new Error(`focus after synthetic events gave ${String(r).slice(0, 80)}`);
    }],
    ['MC-active-event', async () => {
      await xdotool(['windowactivate', '--sync', String(id1)]);
      await host.evalIn(MC, 'window.__ev.length = 0');
      const sub = await call(MC, 'eveCyno.windows.subscribe()');
      if (sub !== true) throw new Error(`subscribe gave ${String(sub).slice(0, 80)}`);
      await xdotool(['windowactivate', '--sync', String(id2)]);
      await waitFor(`activeChanged for ${id2}`, 3000, async () => (await events(MC)).some(e => e.type === 'activeChanged' && e.data?.id === id2));
    }],
    // Overlay windows: one per fake EVE window, always on top, never focused, positions kept per key.
    ['MC-overlays-create', async () => {
      await xdotool(['windowactivate', '--sync', String(id1)]);
      const l = await list(MC);
      for (const id of ids) {
        const w = l.find(x => x.id === id);
        if (!w || !HEX32.test(w.key ?? '')) throw new Error(`window ${id} has no key`);
        const r = await call(MC, `eveCyno.overlays.create({ type: 'thumb', key: '${w.key}' })`);
        if (typeof r !== 'object' || r === null) throw new Error(`create gave ${String(r).slice(0, 80)}`);
        ovs.push(r as OverlayInfo);
      }
      await waitFor('two overlay windows', 5000, async () => (await overlayWindows()).length === 2);
      if (host.os.overlays.count(MC) !== 2) throw new Error('the host does not count two overlays');
    }],
    // Unmanaged windows (focusable: false): no WM_STATE, so no window manager can lower them below a game window.
    ['MC-overlays-above', async () => {
      const found = await overlayWindows();
      if (found.length !== 2) throw new Error(`${found.length} overlay windows`);
      for (const w of found) {
        const out = await xout('xprop', ['-id', String(w), 'WM_STATE']);
        if (!/WM_STATE:\s+not found\./.test(out)) throw new Error(`window ${w} has a WM_STATE`);
      }
    }],
    ['MC-no-focus-steal', async () => {
      await sleep(500);
      const active = Number((await xout('xdotool', ['getactivewindow'])).trim());
      if (active !== id1) throw new Error(`the active window is ${active}, not ${id1}`);
      const known = new Set<BaseWindow>([win, ...ovs.map(o => (host.os.overlays.windowOf(o.id) as ElectronOverlayWindow).base)]);
      const all = BaseWindow.getAllWindows();
      if (all.length !== known.size || !all.every(w => known.has(w))) throw new Error(`${all.length} windows, ${known.size} expected`);
    }],
    // The overlay page is the plugin's own page: it has the API and knows which overlay it is. The main page is not an overlay.
    ['MC-overlay-self', async () => {
      const me = await host.evalInOverlay(ovs[0].id, `eveCyno.overlays.self()`) as OverlayInfo | null;
      if (!me || me.id !== ovs[0].id || me.key !== ovs[0].key || me.type !== 'thumb') throw new Error(`self gave ${JSON.stringify(me)?.slice(0, 80)}`);
      const none = await call(MC, 'eveCyno.overlays.self()');
      if (none !== null) throw new Error('the main page has a self');
      const w = await host.evalInOverlay(ovs[0].id, `eveCyno.windows.list().then(l => l.length)`);
      if (w !== 2) throw new Error(`the overlay page sees ${String(w)} windows`);
    }],
    // A click in an overlay page is a user gesture of the plugin; synthetic input, no OS input.
    ['MC-overlay-credit', async () => {
      if (host.os.credits.has(MC)) throw new Error('a credit was left over');
      host.inputInOverlay(ovs[0].id, { type: 'mouseDown', x: 5, y: 5, button: 'left', clickCount: 1 });
      await waitFor('the overlay click granting a credit', 2000, () => host.os.credits.has(MC));
      host.os.credits.consume(MC);
    }],
    // The host's own geometry decides (a fractional display scale rounds Electron's report outward): getBounds() is exact, Electron's report is within 1 DIP.
    ['MC-overlay-bounds-exact', async () => {
      const win = host.os.overlays.windowOf(ovs[0].id) as ElectronOverlayWindow;
      const check = (what: string, want: OverlayInfo['bounds']): void => {
        if (JSON.stringify(win.getBounds()) !== JSON.stringify(want)) throw new Error(`${what}: getBounds is ${JSON.stringify(win.getBounds())}`);
        const e = win.base.getBounds();
        if (Math.abs(e.x - want.x) > 1 || Math.abs(e.y - want.y) > 1 || Math.abs(e.x + e.width - want.x - want.width) > 1 || Math.abs(e.y + e.height - want.y - want.height) > 1) {
          throw new Error(`${what}: Electron reports ${JSON.stringify(e)}, asked ${JSON.stringify(want)}`);
        }
      };
      check('after creation', ovs[0].bounds);
      const next = { x: ovs[0].bounds.x + 10, y: ovs[0].bounds.y + 10, width: 385, height: 217 };
      win.setBounds(next);
      check('after setBounds', next);
      win.setBounds(ovs[0].bounds); // back where the overlay manager placed it
    }],
    ['MC-overlay-restore', async () => {
      // 300,300 sits on no monitor of a multi-monitor desktop with an empty corner; take the spot from the primary display's work area
      const wa = (displays().find(d => d.primary) ?? displays()[0]).workArea;
      const want = { x: wa.x + 300, y: wa.y + 300, width: 384, height: 216 };
      const r = await call(MC, `eveCyno.overlays.setBounds({ items: [{ id: ${ovs[0].id}, bounds: ${JSON.stringify(want)} }] })`);
      if (r !== true) throw new Error(`setBounds gave ${String(r).slice(0, 80)}`);
      const real = (host.os.overlays.windowOf(ovs[0].id) as ElectronOverlayWindow).getBounds();
      if (JSON.stringify(real) !== JSON.stringify(want)) throw new Error(`the window is at ${JSON.stringify(real)}`);
      const geo = await xout('xdotool', ['getwindowgeometry', String((host.os.overlays.windowOf(ovs[0].id) as ElectronOverlayWindow).nativeId())]);
      if (!geo.includes(`Position: ${want.x},${want.y}`) || !/Geometry: 384x216/.test(geo)) throw new Error(`the X11 window is at ${geo.replace(/\s+/g, ' ').slice(0, 80)}`);
      await host.evalIn(MC, 'window.__ov.length = 0');
      const closed = await call(MC, `eveCyno.overlays.close({ id: ${ovs[0].id} })`);
      if (closed !== true) throw new Error(`close gave ${String(closed).slice(0, 80)}`);
      await sleep(600);
      const again = await call(MC, `eveCyno.overlays.create({ type: 'thumb', key: '${ovs[0].key}' })`) as OverlayInfo;
      if (JSON.stringify(again.bounds) !== JSON.stringify(want)) throw new Error(`restored to ${JSON.stringify(again.bounds)}`);
      const ev = await host.evalIn(MC, 'window.__ov') as { type: string; data: { id: number; reason: string } }[];
      if (!ev.some(e => e.type === 'closed' && e.data.id === ovs[0].id && e.data.reason === 'closed')) throw new Error('the main page heard no overlays.closed');
      ovs[0] = again;
      await waitFor('two overlay windows again', 5000, async () => (await overlayWindows()).length === 2);
      const active = Number((await xout('xdotool', ['getactivewindow'])).trim());
      if (active !== id1) throw new Error(`the active window is ${active}, not ${id1}`);
    }],
    // An overlay page runs in its plugin's renderer (process per site): a crash of that renderer is a crash of the main page too.
    // Every overlay closes, the plugin restarts in a new renderer, and nothing of the old pages is left (the rule "a crashed overlay
    // page closes that overlay only" needed a renderer per overlay). One fresh overlay then stands in for the checks below.
    ['MC-overlay-crash', async () => {
      const target = ovs[1];
      const pid = host.overlayPid(target.id), mainPid = host.pids().get(MC);
      if (pid === undefined || !(pid > 0) || pid !== mainPid) throw new Error(`the overlay's renderer ${pid} is not the main page's ${mainPid}`);
      await host.crashOverlay(target.id); // the event, or the kill when forcefullyCrashRenderer was not delivered (docs/platform-notes.md)
      await waitFor('the crash closing every overlay', 5000, () => host.os.overlays.count(MC) === 0 && host.os.thumbnails.count(MC) === 0);
      await waitFor('no overlay window left', 5000, async () => (await overlayWindows()).length === 0);
      await waitFor('the plugin restarting in a new renderer', 10_000, () => host.isReady(MC) && (host.pids().get(MC) ?? pid) !== pid);
      ovs.length = 0;
      const again = await call(MC, `eveCyno.overlays.create({ type: 'thumb', key: '${target.key}' })`);
      if (typeof again !== 'object' || again === null) throw new Error(`create after the restart gave ${String(again).slice(0, 80)}`);
      ovs.push(again as OverlayInfo);
      if ((await call(MC, 'eveCyno.windows.subscribe()')) !== true) throw new Error('the restarted page could not subscribe');
      await waitFor('one overlay window again', 5000, async () => (await overlayWindows()).length === 1);
    }],
    // A stopped plugin loses its subscription and credits (stop() -> resetPlugin).
    ['MC-stop-resets', async () => {
      const sub = await call(NET, 'eveCyno.windows.subscribe()');
      if (sub !== true) throw new Error(`subscribe gave ${String(sub).slice(0, 80)}`);
      host.os.credits.grant(NET);
      if (!host.os.holds(NET) || !host.os.credits.has(NET)) throw new Error('nothing was held before the stop');
      host.unload(NET);
      if (host.os.holds(NET) || host.os.credits.has(NET)) throw new Error('the stopped plugin still holds a subscription or a credit');
    }],
    // A crashed renderer loses its subscription and credits (render-process-gone -> resetPlugin); the plugin restarts.
    ['MC-crash-resets', async () => {
      host.os.credits.grant(MC);
      if (host.os.windows.interval() === 0 || !host.os.holds(MC) || host.os.overlays.count(MC) === 0) throw new Error('nothing was held before the crash');
      await waitFor('a slot before the crash', 8000, () => host.os.thumbnails.count(MC) > 0);
      const views = host.os.thumbnails.slotWcIds(MC);
      await host.crash(MC);
      await waitFor('the crash clearing the plugin', 5000, () => !host.os.holds(MC) && !host.os.credits.has(MC) && host.os.windows.interval() === 0)
        .catch(e => { throw new Error(`${(e as Error).message} (holds=${host.os.holds(MC)} credit=${host.os.credits.has(MC)} interval=${host.os.windows.interval()} overlays=${host.os.overlays.count(MC)})`); });
      await waitFor('the crash closing the overlay windows', 3000, async () => host.os.overlays.count(MC) === 0 && (await overlayWindows()).length === 0);
      await waitFor('the crash releasing the slots and their views', 3000, () => host.os.thumbnails.count(MC) === 0 && views.every(id => { const w = webContents.fromId(id); return !w || w.isDestroyed(); }));
      await waitFor('the plugin restarting', 10_000, () => host.isReady(MC));
    }],
    // Thumbnail slots: the overlay pages of two fresh overlays each attach one slot over the fake EVE window whose key they carry.
    ['MC-slots-attach', async () => {
      const l = await list(MC);
      for (const id of [id1, id2]) {
        const w = l.find(x => x.id === id);
        if (!w || !HEX32.test(w.key ?? '')) throw new Error(`window ${id} has no key`);
        const ov = await call(MC, `eveCyno.overlays.create({ type: 'thumb', key: '${w.key}' })`);
        if (typeof ov !== 'object' || ov === null) throw new Error(`create gave ${String(ov).slice(0, 80)}`);
        slots.push({ id, ov: ov as OverlayInfo, slotId: -1 });
      }
      for (const s of slots) {
        await waitFor(`the slot of window ${s.id}`, 8000, async () => {
          const e = await th(s.ov.id, 'window.__th.err'); if (e) throw new Error(String(e));
          return (await th(s.ov.id, 'window.__th.slotId')) !== null;
        });
        s.slotId = await th(s.ov.id, 'window.__th.slotId') as number;
      }
      if (host.os.thumbnails.count(MC) !== 2) throw new Error('the host does not count two slots');
      if (new Set(slots.map(s => s.slotId)).size !== 2) throw new Error('the slots share an id');
    }],
    // Pixels flow in each slot's host view (never in a plugin page), and the plugin hears `live`.
    ['MC-slot-live', async () => {
      for (const s of slots) {
        await waitFor(`slot ${s.slotId} showing video`, 15_000, async () => (await host.os.thumbnails.testState(s.slotId)).videoWidth > 0);
        const a = await host.os.thumbnails.testState(s.slotId);
        await sleep(1000);
        const b = await host.os.thumbnails.testState(s.slotId);
        if (!(b.frames > a.frames)) throw new Error(`slot ${s.slotId}: frames ${a.frames} -> ${b.frames}`);
        if (a.tracks < 1) throw new Error(`slot ${s.slotId}: no live track`);
        await waitFor(`slot ${s.slotId} reporting live`, 3000, async () => ((await th(s.ov.id, 'window.__th.states')) as { state: string }[]).some(e => e.state === 'live'));
        const plugin = await host.evalInOverlay(s.ov.id, 'document.querySelector("video, canvas") === null');
        if (plugin !== true) throw new Error('the plugin page holds a video or canvas');
      }
    }],
    // A press on the slot's host view is a gesture: the fixture focuses the slot's window. No OS input.
    ['MC-slot-click-focus', async () => {
      await xdotool(['windowactivate', '--sync', String(id1)]);
      const active = Number((await xout('xdotool', ['getactivewindow'])).trim());
      if (active !== id1) throw new Error(`the active window is ${active}, not ${id1}`);
      const s2 = slots[1], wc = webContents.fromId(host.os.thumbnails.wcIdOf(s2.slotId) ?? -1);
      if (!wc) throw new Error('no slot view');
      const rect = await th(s2.ov.id, 'window.__th.rect') as { width: number; height: number };
      const at = { x: Math.round(rect.width / 2), y: Math.round(rect.height / 2) };
      wc.sendInputEvent({ type: 'mouseDown', ...at, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', ...at, button: 'left', clickCount: 1 });
      await waitFor(`window ${s2.id} becoming active`, 3000, async () => Number((await xout('xdotool', ['getactivewindow'])).trim()) === s2.id);
      const downs = await th(s2.ov.id, 'window.__th.downs'), err = await th(s2.ov.id, 'window.__th.err');
      if (downs !== 1) throw new Error(`the fixture saw ${String(downs)} downs`);
      if (err) throw new Error(String(err));
      if (host.os.credits.has(MC)) throw new Error('a credit was left over');
    }],
    // The slot view has no network: a fetch of an outside host and one of a thumbs-scheme path outside the two page files are both refused
    // (the page CSP and the session's request filter). The view itself is host-owned and has no plugin code in it.
    ['MC-slot-egress', async () => {
      const wc = webContents.fromId(host.os.thumbnails.wcIdOf(slots[0].slotId) ?? -1);
      if (!wc) throw new Error('no slot view');
      for (const u of ['https://example.invalid/', 'eve-host://thumbs/x']) {
        const r = await wc.executeJavaScript(`fetch(${JSON.stringify(u)}).then(r => 'LOADED ' + r.status, () => 'REFUSED')`);
        if (r !== 'REFUSED') throw new Error(`the slot view fetched ${u}: ${String(r)}`);
      }
    }],
    // On X11: the client size cynod reports is the client window's own size (openbox puts a frame around it), which is what the
    // capture shows. The outer size stays what plugins get as bounds.
    ['MC-client-size', async () => {
      for (const s of slots) {
        const w = host.os.windows.latest()?.windows.find(x => x.id === s.id);
        if (!w || typeof w.cw !== 'number' || typeof w.ch !== 'number') throw new Error(`window ${s.id} has no client size`);
        const x = await xsize(s.id);
        if (x.w !== w.cw || x.h !== w.ch) throw new Error(`window ${s.id}: client ${w.cw}x${w.ch}, X11 ${x.w}x${x.h}`);
        await waitFor(`slot ${s.slotId} capturing ${w.cw}x${w.ch}`, 5000, async () => { const v = await host.os.thumbnails.testState(s.slotId); return v.videoWidth === w.cw && v.videoHeight === w.ch; })
          .catch(async e => { const v = await host.os.thumbnails.testState(s.slotId); throw new Error(`${(e as Error).message} (capture ${v.videoWidth}x${v.videoHeight})`); });
        if (w.w < w.cw || w.h < w.ch) throw new Error(`window ${s.id}: outer ${w.w}x${w.h} smaller than its client ${w.cw}x${w.ch}`);
        console.log(`MC-client-size window=${s.id} outer=${w.w}x${w.h} client=${w.cw}x${w.ch}`);
      }
    }],
    // On Linux: a client that shrinks below its slot is drawn at most 1:1, centred, and the plugin hears live with clamped once; grown
    // back, live without clamped, and the picture fills the slot again. The input area stays the whole slot.
    ['MC-clamp', async () => {
      const s = slots[0];
      const rect = await th(s.ov.id, 'window.__th.rect') as { x: number; y: number; width: number; height: number };
      const orig = await xsize(s.id);
      const small = { w: rect.width - 80, h: rect.height - 60 };
      const scale = host.os.overlays.windowOf(s.ov.id)?.scaleFactor() ?? 1;
      const want = clampedSize(rect, scale, small);
      if (!want) throw new Error('the test window would not clamp');
      const before = (await statesOf(s.ov.id)).length;
      await xdotool(['windowsize', '--sync', String(s.id), String(small.w), String(small.h)]);
      await waitFor(`slot ${s.slotId} reporting clamped ${want.width}x${want.height}`, 5000, async () =>
        (await statesOf(s.ov.id)).slice(before).some(e => e.state === 'live' && e.clamped?.width === want.width && e.clamped?.height === want.height));
      await waitFor('the picture drawn at the clamp, centred', 3000, async () => {
        const d = (await host.os.thumbnails.testState(s.slotId)).drawn;
        return d.width === want.width && d.height === want.height && d.x === Math.floor((rect.width - want.width) / 2) && d.y === Math.floor((rect.height - want.height) / 2);
      }).catch(async e => { throw new Error(`${(e as Error).message} (drawn ${JSON.stringify((await host.os.thumbnails.testState(s.slotId)).drawn)})`); });
      const wc = webContents.fromId(host.os.thumbnails.wcIdOf(s.slotId) ?? -1);
      const view = wc ? await wc.executeJavaScript('[innerWidth, innerHeight]') as number[] : [];
      if (view[0] !== rect.width || view[1] !== rect.height) throw new Error(`the slot view is ${view.join('x')}, not the slot`);
      await xdotool(['windowsize', '--sync', String(s.id), String(orig.w), String(orig.h)]);
      await waitFor(`slot ${s.slotId} live without clamped`, 5000, async () => {
        const st = (await statesOf(s.ov.id)).slice(before), last = st[st.length - 1];
        return st.every(e => e.state === 'live') && last !== undefined && !('clamped' in last);
      }).catch(async e => { throw new Error(`${(e as Error).message} (${JSON.stringify((await statesOf(s.ov.id)).slice(before))})`); });
      await waitFor('the picture over the whole slot', 3000, async () => {
        const d = (await host.os.thumbnails.testState(s.slotId)).drawn;
        return d.x === 0 && d.y === 0 && d.width === rect.width && d.height === rect.height;
      });
      const err = await th(s.ov.id, 'window.__th.err');
      if (err) throw new Error(String(err));
    }],
    // A window that goes away reports closed once; when it is listed again the same slot is pointed at it and reports live.
    ['MC-unmap', async () => {
      const s1 = slots[0];
      await xdotool(['windowunmap', '--sync', String(s1.id)]);
      await waitFor(`slot ${s1.slotId} closed`, 3000, async () => ((await th(s1.ov.id, 'window.__th.states')) as { state: string }[]).some(e => e.state === 'closed'));
      await sleep(600);
      const closed = ((await th(s1.ov.id, 'window.__th.states')) as { slotId: number; state: string }[]).filter(e => e.state === 'closed');
      if (closed.length !== 1 || closed[0].slotId !== s1.slotId) throw new Error(`${closed.length} closed events`);
      if ((await host.os.thumbnails.testState(s1.slotId)).tracks !== 0) throw new Error('capture did not stop');
      await xdotool(['windowmap', '--sync', String(s1.id)]);
      const before = ((await th(s1.ov.id, 'window.__th.states')) as unknown[]).length;
      await waitFor(`slot ${s1.slotId} live again`, 5000, async () => {
        const st = (await th(s1.ov.id, 'window.__th.states')) as { slotId: number; state: string }[];
        return st.slice(before).some(e => e.state === 'live' && e.slotId === s1.slotId);
      });
      if (await th(s1.ov.id, 'window.__th.slotId') !== s1.slotId) throw new Error('the slot id changed');
      if (host.os.thumbnails.count(MC) !== 2) throw new Error('a slot was added or lost');
      const err = await th(s1.ov.id, 'window.__th.err');
      if (err) throw new Error(String(err));
    }],
    // A hidden overlay captures nothing (every track stopped); shown again, frames flow.
    ['MC-hidden-zero', async () => {
      const s = slots[1];
      if ((await call(MC, `eveCyno.overlays.update({ id: ${s.ov.id}, visible: false })`)) !== true) throw new Error('hide failed');
      await waitFor('no tracks while hidden', 3000, async () => (await host.os.thumbnails.testState(s.slotId)).tracks === 0);
      if ((await call(MC, `eveCyno.overlays.update({ id: ${s.ov.id}, visible: true })`)) !== true) throw new Error('show failed');
      await waitFor('a track again', 8000, async () => (await host.os.thumbnails.testState(s.slotId)).tracks > 0);
      const a = await host.os.thumbnails.testState(s.slotId);
      await waitFor('frames growing again', 5000, async () => (await host.os.thumbnails.testState(s.slotId)).frames > a.frames);
    }],
    // a capture track that stops reports unavailable; the fixture points the slot at its window again 2 s later, and it is live within 5 s.
    ['MC-unavailable-recovers', async () => {
      const s = slots[1];
      const before = (await statesOf(s.ov.id)).length;
      if ((await host.os.thumbnails.testEndTrack(s.slotId)) !== true) throw new Error('no live track to end');
      await waitFor(`slot ${s.slotId} unavailable`, 3000, async () => (await statesOf(s.ov.id)).slice(before).some(e => e.state === 'unavailable' && e.slotId === s.slotId));
      const at = Date.now();
      await waitFor(`slot ${s.slotId} live again`, 5000, async () => {
        const st = (await statesOf(s.ov.id)).slice(before);
        const u = st.findIndex(e => e.state === 'unavailable');
        return u >= 0 && st.slice(u + 1).some(e => e.state === 'live' && e.slotId === s.slotId);
      });
      console.log(`MC-unavailable-recovers ms=${Date.now() - at}`);
      const a = await host.os.thumbnails.testState(s.slotId);
      if (a.tracks < 1) throw new Error('no live track after the retry');
      await waitFor('frames growing after the retry', 5000, async () => (await host.os.thumbnails.testState(s.slotId)).frames > a.frames);
      if (await th(s.ov.id, 'window.__th.slotId') !== s.slotId) throw new Error('the slot id changed');
      if (host.os.thumbnails.count(MC) !== 2) throw new Error('a slot was added or lost');
      const err = await th(s.ov.id, 'window.__th.err');
      if (err) throw new Error(String(err));
    }],
    // The slots' overlays close: their slots and views go with them (the next check expects exactly one overlay window).
    ['MC-slots-close', async () => {
      for (const s of slots) if ((await call(MC, `eveCyno.overlays.close({ id: ${s.ov.id} })`)) !== true) throw new Error('close failed');
      if (host.os.thumbnails.count(MC) !== 0) throw new Error('slots outlived their overlays');
      await waitFor('the overlay windows closing', 3000, async () => host.os.overlays.count(MC) === 0 && (await overlayWindows()).length === 0);
    }],
    // Hotkeys. Keys that exist on every layout: F13 to F24 often have no keysym on Linux. The presses come through the host's
    // `testPress`, which runs the real repeat gate and router (never XTEST as a gate); the grab itself is registered with the X server.
    ['MC-x11-registered', async () => {
      host.os.settings.set({ hotkeyPath: 'x11' }); // the portal's system dialog cannot be answered unattended
      const r = await call(MC, `window.__hkRegister(${JSON.stringify(HK_BINDINGS)})`) as { ok?: boolean; path?: string }[] | string;
      if (!Array.isArray(r) || r.length !== 3 || !r.every(x => x.ok === true && x.path === 'x11')) throw new Error(`register gave ${JSON.stringify(r)?.slice(0, 160)}`);
      if (host.os.hotkeys.count(MC) !== 3) throw new Error('the host does not count three chords');
    }],
    // Each press focuses the client after the active one, in id order (the plugin's logic); a window activated by EWMH, not by a key.
    ['MC-hotkey-cycle', async () => {
      await activate(s1);
      if (await host.os.hotkeys.testPress(HK.cycle, 'x11', 0) !== 1) throw new Error('the first press was not delivered once');
      await waitActive(s2, 'cycle from the first');
      if (await host.os.hotkeys.testPress(HK.cycle, 'x11', 0) !== 1) throw new Error('the second press was not delivered once');
      await waitActive(s1, 'cycle wrapping');
      await activate(s2);
      if (await host.os.hotkeys.testPress(HK.cycle, 'x11', 0) !== 1) throw new Error('the third press was not delivered once');
      await waitActive(s1, 'cycle from the second');
      if ((await host.evalIn(MC, 'window.__hk.err')) !== null) throw new Error(String(await host.evalIn(MC, 'window.__hk.err')));
    }],
    ['MC-hotkey-char', async () => {
      await activate(s1);
      if (await host.os.hotkeys.testPress(HK.char2, 'x11', 0) !== 1) throw new Error('the press was not delivered once');
      await waitActive(s2, 'char2');
      if (host.os.credits.has(MC)) throw new Error('a credit was left over');
    }],
    // A key held for 1.5 s (auto-repeat on top) is one press and one focus change.
    ['MC-hold', async () => {
      await activate(s1);
      const pressed = (await host.evalIn(MC, 'window.__hk.pressed.length')) as number, focuses = (await host.evalIn(MC, 'window.__hk.focuses')) as number;
      const n = await host.os.hotkeys.testPress(HK.cycle, 'x11', 1500);
      if (n !== 1) throw new Error(`${n} presses were delivered`);
      await waitActive(s2, 'hold');
      await sleep(400);
      const after = [(await host.evalIn(MC, 'window.__hk.pressed.length')) as number, (await host.evalIn(MC, 'window.__hk.focuses')) as number];
      if (after[0] - pressed !== 1 || after[1] - focuses !== 1) throw new Error(`pressed +${after[0] - pressed}, focus calls +${after[1] - focuses}`);
      if ((await active()) !== s2) throw new Error('the active window changed again');
    }],
    // Info only and opt-in: XTEST into XWayland may prompt the user, so test.sh never sets EVECYNO_XTEST_SMOKE. Only n > 1 fails.
    ['MC-xtest-smoke', async () => {
      if (process.env.EVECYNO_XTEST_SMOKE !== '1') { console.log('TEST_PARTIAL x11-grab-xtest skipped (opt-in)'); return; }
      const before = (await host.evalIn(MC, 'window.__hk.pressed.length')) as number;
      await xdotool(['key', '--clearmodifiers', 'ctrl+alt+shift+F9']);
      await sleep(800);
      const n = ((await host.evalIn(MC, 'window.__hk.pressed.length')) as number) - before;
      console.log(`TEST_PARTIAL x11-grab-xtest pressed=${n}`);
      if (n > 1) throw new Error(`one physical press gave ${n} presses`);
    }],
    // Last: a reload ends what the page held: the subscription (the poll stops) and every overlay (the windows are gone within 3 s).
    ['MC-reload-closes', async () => {
      const sub = await call(MC, 'eveCyno.windows.subscribe()');
      if (sub !== true) throw new Error(`subscribe gave ${String(sub).slice(0, 80)}`);
      const key = (await list(MC)).find(x => x.id === id1)?.key; // the overlay page attaches a slot to the window whose key it carries
      const o = await call(MC, `eveCyno.overlays.create({ type: 'thumb', key: '${key}' })`);
      if (typeof o !== 'object' || o === null) throw new Error(`create gave ${String(o).slice(0, 80)}`);
      await waitFor('the overlay window', 5000, async () => (await overlayWindows()).length === 1);
      await waitFor('the overlay page attaching its slot', 8000, () => host.os.thumbnails.count(MC) === 1);
      const views = host.os.thumbnails.slotWcIds(MC);
      if (host.os.windows.interval() === 0) throw new Error('no poll was running before the reload');
      void host.evalIn(MC, 'location.reload()').catch(() => undefined);
      await waitFor('the poll stopping', 3000, () => host.os.windows.interval() === 0);
      await waitFor('the overlay windows closing', 3000, async () => host.os.overlays.count(MC) === 0 && (await overlayWindows()).length === 0);
      await waitFor('the slot and its view going', 3000, () => host.os.thumbnails.count(MC) === 0 && views.every(id => { const w = webContents.fromId(id); return !w || w.isDestroyed(); }));
      // The chords went with the page, and the same chords can be registered again by the fresh page.
      if (host.os.hotkeys.count(MC) !== 0) throw new Error('the reload left chords registered');
      let again: unknown = null;
      await waitFor('the fresh page registering the chords', 10_000, async () => { again = await call(MC, `window.__hkRegister(${JSON.stringify(HK_BINDINGS)})`); return Array.isArray(again); });
      if (!(again as { ok?: boolean }[]).every(x => x.ok === true)) throw new Error(`register after the reload gave ${JSON.stringify(again)?.slice(0, 160)}`);
    }],
  ];

  try {
    for (const [name, run] of checks) {
      try { await run(); } catch (e) { return done(false, `${name}: ${(e as Error).message}`); }
      console.log(`PASS ${name}`);
    }
  } catch (e) { return done(false, `unexpected: ${(e as Error).message}`); }
  done(true);
}

// --test=multiclient-demo: the fixture with an overlay, a slot and a chord per client, left running for the memory measurement.
// EVECYNO_BUDGET_BADGES=1 (with EVECYNO_DEMO_PLUGIN=multiclient) stores the Badges look first and waits for a badge overlay per client too.
// Prints MAIN_PID, DEMO_BASELINE (nothing opened yet), and after 10 s DEMO_READY, then DEMO_REFUSED per refused chord, DEMO_SLOT_ERR
// per failed slot and, with EVECYNO_DEMO_OPACITY, DEMO_OPACITY. It runs until it is killed. No names are printed.
// It needs no FAKE_EVE_IDS: the clients are whatever the window list holds (TEST_FAIL no EVE clients when it stays empty).
export async function runMulticlientDemo(cynod: Cynod) {
  // Works with whatever windows.list returns (the fake EVE, real EVE, Windows); it fails only when the list stays empty.
  // The holder window stays hidden: a shown window would take the focus from the EVE client in use.
  const win = new BaseWindow({ show: false, width: 400, height: 200, title: 'EVE-Cyno multiclient' });
  const host = new PluginHost(win, cynod, () => {}, { prompter: allowAll() });
  // EVECYNO_DEMO_PLUGIN=multiclient: the built plugin (plugins/multiclient/dist, `node plugins/multiclient/scripts/build.mjs`) instead of the fixture. Its own
  // profile decides what it registers (nothing on a first start), so only the overlay and slot counts are the same kind of number as the fixture's.
  const which = process.env.EVECYNO_DEMO_PLUGIN;
  if (which !== undefined && which !== '' && which !== 'multiclient') return done(false, 'EVECYNO_DEMO_PLUGIN is multiclient or unset');
  const real = which === 'multiclient';
  const RID = 'dev.evecyno.multiclient';
  const built = path.resolve(__dirname, '..', '..', 'plugins', 'multiclient', 'dist', RID);
  if (real && !fs.existsSync(path.join(built, 'plugin.json'))) return done(false, 'plugin not built');
  // EVECYNO_BUDGET_BADGES=1 (the `budget-badges` step): the built plugin with the Badges look stored, so the real badge page (one more renderer) opens for every client that has a status;
  // test.sh's step writes mining volleys for the ten fake clients, so DEMO_READY must say 2 x clients overlays (a thumbnail and a badge each).
  const badges = process.env.EVECYNO_BUDGET_BADGES === '1';
  if (badges && !real) return done(false, 'EVECYNO_BUDGET_BADGES needs EVECYNO_DEMO_PLUGIN=multiclient');
  const dir = real ? copyPlugin(built, RID) : copyPlugin(sharedPlugin(MC), MC);
  if ((await host.open(dir, { x: 0, y: 0, width: 400, height: 200 })) === null) return done(false, real ? 'the plugin did not load' : 'fixture plugin did not load');
  if (badges) {
    // Store the default profile with look 'badges', then start the plugin again (the same steps as the multiclient-plugin mode's seedProfile and reloadPlugin).
    const ev = (expr: string): Promise<unknown> => host.evalIn(RID, `(async () => { try { return await (${expr}); } catch (e) { return 'ERR ' + (e && e.code); } })()`);
    await waitFor('the Store with no write pending', 15_000, async () => (await host.evalIn(RID, `import('./pages/main.js').then(m => m.app === null || m.app.store.pendingWrites() === 0, () => true)`)) === true);
    for (let n = 0; ; n++) {
      const r = await ev(`(async () => { for (const k of await eveCyno.storage.keys()) await eveCyno.storage.delete({ key: k }); return true; })()`);
      if (r === true) break;
      if (n >= 8 || !String(r).includes('rate_limited')) return done(false, `the storage was not wiped: ${String(r).slice(0, 40)}`);
      await sleep(400);
    }
    const seeded = await ev(`(async () => {
      const { defaultProfile } = await import('./logic/profile.js');
      const p = defaultProfile('p1', 'Default'); p.look = 'badges';
      await eveCyno.storage.set({ key: 'profiles:index', value: { v: 1, ids: ['p1'] } });
      await eveCyno.storage.set({ key: 'active-profile', value: 'p1' });
      await eveCyno.storage.set({ key: 'profile:p1', value: p });
      return true; })()`);
    if (seeded !== true) return done(false, `the Badges profile was not stored: ${String(seeded).slice(0, 40)}`);
    await host.restart(RID);
    await host.crash(RID);
    await waitFor('the main page', 20_000, () => host.isReady(RID));
  }
  // Unattended runs stay on x11 so the portal's system dialog never opens; a manual portal check opts in.
  host.os.settings.set({ hotkeyPath: process.env.EVECYNO_DEMO_HOTKEY_PATH === 'portal' ? 'portal' : 'x11' });
  console.log('MAIN_PID', process.pid);
  console.log('DEMO_BASELINE');
  await sleep(10_000);
  if (real) {
    const wl = await host.evalIn(RID, `eveCyno.windows.list().then(l => l.filter(w => w.kind === 'client' || w.kind === 'login').length, e => 'ERR ' + (e && e.code))`);
    if (typeof wl !== 'number') return done(false, `demo: ${String(wl).slice(0, 40)}`);
    if (wl === 0) return done(false, 'no EVE clients');
    // Badges: a badge overlay opens once its client has a status (three mining volleys make Mining active), so it gets longer.
    const want = badges ? 2 * wl : wl;
    // budget.sh waits 60 s for DEMO_READY after its baseline sample (about 7 s into the 10 s sleep above): 10 s + this wait must stay under 67 s, so Badges waits 45 s, not 60.
    await waitFor('an overlay and a slot per client', badges ? 45_000 : 20_000, () => host.os.overlays.count(RID) >= want && host.os.thumbnails.count(RID) >= wl).catch(() => undefined);
    console.log(`DEMO_READY overlays=${host.os.overlays.count(RID)} slots=${host.os.thumbnails.count(RID)} hotkeys=${host.os.hotkeys.count(RID)}`);
    await new Promise<void>(() => undefined); // until killed
    return;
  }
  const r = await host.evalIn(MC, `(async () => { try { return await window.demo(); } catch (e) { return 'ERR ' + (e && e.code); } })()`) as { overlays: number; hotkeys: number } | string;
  if (typeof r === 'string') return done(false, r === 'ERR no_clients' ? 'no EVE clients' : `demo: ${r.slice(0, 80)}`);
  await waitFor('the slots', 20_000, () => host.os.thumbnails.count(MC) >= r.overlays).catch(() => undefined);
  console.log(`DEMO_READY overlays=${host.os.overlays.count(MC)} slots=${host.os.thumbnails.count(MC)} hotkeys=${host.os.hotkeys.count(MC)}`);
  // A refused chord prints only its binding id (cycle, charN) and reason, for a manual check of a chord another app holds.
  for (const x of (await host.evalIn(MC, 'window.__hk.results')) as { id: string; ok: boolean; reason?: string }[]) {
    if (!x.ok) console.log(`DEMO_REFUSED ${x.id} ${x.reason ?? '?'}`);
  }
  // An overlay whose slot failed prints the fixture's error (a host code and message, never a name), the overlay's asked and real
  // bounds, and the displays.
  let failedSlots = 0;
  for (const id of (await host.evalIn(MC, 'window.__demoOverlays')) as number[]) {
    const err = await host.evalInOverlay(id, 'window.__th.err');
    if (!err) continue;
    failedSlots++;
    const self = await host.evalInOverlay(id, 'window.__self && window.__self.bounds');
    console.log(`DEMO_SLOT_ERR overlay=${id} ${String(err).slice(0, 120)} asked=${JSON.stringify(self)} placed=${JSON.stringify(host.os.overlays.windowOf(id)?.getBounds())} electron=${JSON.stringify((host.os.overlays.windowOf(id) as ElectronOverlayWindow | undefined)?.base.getBounds())}`);
  }
  if (failedSlots > 0) console.log(`DEMO_DISPLAYS ${JSON.stringify(displays())}`);
  // EVECYNO_DEMO_BOUNDS=1: every overlay's asked, placed and Electron bounds, and Electron's bounds after the asked ones are set once more.
  if (process.env.EVECYNO_DEMO_BOUNDS === '1') {
    for (const id of (await host.evalIn(MC, 'window.__demoOverlays')) as number[]) {
      const win = host.os.overlays.windowOf(id), asked = await host.evalInOverlay(id, 'window.__self && window.__self.bounds') as OverlayInfo['bounds'] | null;
      if (!win || !asked) continue;
      const base = (win as ElectronOverlayWindow).base;
      const real = base.getBounds();
      win.setBounds(asked);
      console.log(`DEMO_BOUNDS overlay=${id} asked=${JSON.stringify(asked)} placed=${JSON.stringify(win.getBounds())} electron=${JSON.stringify(real)} reset=${JSON.stringify(base.getBounds())}`);
    }
  }
  // EVECYNO_DEMO_OPACITY=0.5 sets every slot's opacity, for a manual opacity check.
  if (process.env.EVECYNO_DEMO_OPACITY !== undefined) {
    const opacity = Number(process.env.EVECYNO_DEMO_OPACITY);
    let n = 0;
    for (const id of (await host.evalIn(MC, 'window.__demoOverlays')) as number[]) {
      const u = await host.evalInOverlay(id, `eveCyno.thumbnails.update({ slotId: window.__th.slotId, opacity: ${JSON.stringify(opacity)} }).then(() => true, e => 'ERR ' + (e && e.code))`);
      if (u === true) n++; else console.log(`DEMO_OPACITY_FAIL ${String(u).slice(0, 40)}`);
    }
    console.log(`DEMO_OPACITY ${opacity} slots=${n}`);
  }
  await new Promise<void>(() => undefined); // until killed
}
