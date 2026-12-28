// Node-only self-test of the window pieces (no Electron): gesture credits, window views, poll plan, geometry, OS settings, host key.
// node dist/selftest-windows.js
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { writeFileAtomic } from './atomicfile';
import type { DisplayInfo } from '@eve-cyno/plugin-api';
import { GESTURE_MS, GestureCredits, GestureSource, MAX_CREDITS, isGesture } from './gesture';
import { emptyGranted } from './grants';
import { installNameGuard } from './nameguard';
import type { Granted } from './grants';
import { OS_DEFAULTS, OsSettings } from './ossettings';
import { LayerSync, PinLayer } from './pinlayer';
import { DRAG_MAX_MS, DRAG_TICK_MS, WindowDrag, dragPosition, topOfDisplayAt } from './windowdrag';
import { canSendOut, characterKey, dipToPxLinux, loadHostKey, pollIntervalMs, pxToDipLinux, toWindowInfo } from './windowsview';
import { WAYLAND_XWAYLAND_MOVE, WindowService, moveSupportFor, windowSession } from './oswindows';
import type { WindowSession } from './oswindows';
import type { PxRect, SnapWindow } from './windowsview';
import { coverLabel, coverPointsOf, describeCover, type CoverProbe } from './testmode-wincover';
import type { Rect, WindowBoundsResult } from '@eve-cyno/plugin-api';
import type { ManifestV1 } from './manifest';
import { Dispatcher } from './hostapi/registry';
import type { CallCtx } from './hostapi/registry';
import { registerOsMethods } from './hostapi/osmethods';
import { FakeCynod } from './hostapi/fakecynod';
import { OsServices } from './os';
import type { HotkeyBackend } from './hotkeys';
import { coded } from './errors';
import { selftest } from './selfcheck';

// The fake pilots' names never reach a log, even in a failure message (test.sh's no-names check reads these logs).
const scrub = (s: string) => s.replace(/Pilot One|Ąśka Test/g, '<name>');
const nameLeaks = installNameGuard();
const suite = selftest('windows');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + scrub(extra) : ''}`);
};
const j = (v: unknown) => JSON.stringify(v);
const g = (over: Partial<Granted> = {}): Granted => ({ ...emptyGranted(), ...over });

// ---- gesture credits --------------------------------------------------------------------------------------------------------
{
  const clock = { t: 0 };
  const mk = () => new GestureCredits(() => clock.t);
  let c = mk();
  c.grant('a');
  check('GC-single', c.consume('a') && !c.consume('a'));
  clock.t = 0; c = mk(); c.grant('a'); clock.t = GESTURE_MS + 1;
  check('GC-expiry', !c.consume('a') && !c.has('a'));
  clock.t = 0; c = mk(); c.grant('a'); clock.t = GESTURE_MS;
  check('GC-expiry-edge', c.consume('a'), 'a credit is still good 1000 ms later');
  clock.t = 0; c = mk();
  for (let i = 0; i < 6; i++) c.grant('a');
  const got = [0, 1, 2, 3, 4].map(() => c.consume('a'));
  check('GC-cap', MAX_CREDITS === 4 && j(got) === j([true, true, true, true, false]), j(got));
  c = mk(); c.grant('a');
  check('GC-per-plugin', !c.consume('b') && c.consume('a'));
  c = mk(); c.grant('a'); c.forget('a');
  check('GC-forget', !c.consume('a'));
  c = mk(); c.grant('a');
  check('GC-has-keeps', c.has('a') && c.has('a') && c.consume('a') && !c.has('a'));
  check('GC-gesture-predicate',
    isGesture({ type: 'mouseDown' }) && isGesture({ type: 'rawKeyDown', modifiers: [] }) && isGesture({ type: 'rawKeyDown', modifiers: ['shift'] }) && !isGesture({ type: 'keyDown', modifiers: ['shift'] }) &&
    !isGesture({ type: 'rawKeyDown', modifiers: ['isautorepeat'] }) && !isGesture({ type: 'rawKeyDown', modifiers: ['shift', 'isAutoRepeat'] }) &&
    !isGesture({ type: 'keyUp' }) && !isGesture({ type: 'mouseMove' }) && !isGesture({ type: 'mouseUp' }) && !isGesture({ type: 'mouseWheel' }) &&
    !isGesture(null) && !isGesture({}));
}

{
  const clock = { t: 1000 };
  const credited = (src: GestureSource, ...evs: { type: string; modifiers?: string[] }[]) => evs.filter(e => src.accept(e)).length;
  let src = new GestureSource(() => clock.t);
  const raw = { type: 'rawKeyDown', modifiers: [] }, kd = { type: 'keyDown', modifiers: [] };
  let n = src.accept(raw) ? 1 : 0; clock.t += 10; n += src.accept(kd) ? 1 : 0;
  check('GC-rawkeydown-keydown-one', n === 1, String(n));
  src = new GestureSource(() => clock.t);
  check('GC-keydown-alone', credited(src, kd) === 1);
  src = new GestureSource(() => clock.t);
  src.accept(raw); clock.t += 80;
  check('GC-keydown-after-window', credited(src, kd) === 1, 'a keyDown more than 50 ms after a rawKeyDown is a new press');
  src = new GestureSource(() => clock.t);
  check('GC-source-autorepeat-none', credited(src, { type: 'rawKeyDown', modifiers: ['isautorepeat'] }, { type: 'keyDown', modifiers: ['isAutoRepeat'] }) === 0);
  src = new GestureSource(() => clock.t);
  check('GC-source-mouse-and-others', credited(src, { type: 'mouseDown' }, { type: 'mouseMove' }, { type: 'keyUp' }, { type: 'mouseUp' }) === 1);
}

// ---- window views -----------------------------------------------------------------------------------------------------------
{
  const hostKey = Buffer.alloc(32, 7);
  const toDip = (r: PxRect) => ({ ...r });
  const win = (over: Partial<SnapWindow> = {}): SnapWindow => ({ id: 10, kind: 'client', title: 'EVE - Pilot One', character: 'Pilot One', x: 1, y: 2, w: 300, h: 200, minimized: false, ...over });
  const ctx = (over: Partial<Parameters<typeof toWindowInfo>[1]> = {}) => ({ pluginId: 'a.b', granted: g(), providesServices: false, hostKey, vault: new Map<string, number>(), active: 10, toDip, ...over });
  const info = toWindowInfo(win(), ctx());
  check('WV-name-no-network', info.character === 'Pilot One' && info.active === true && info.kind === 'client' && j(info.bounds) === j({ x: 1, y: 2, width: 300, height: 200 }), j(info));
  // The map provides a service, so it gets no `character` name, but Active mode and "offline" need `characterId`.
  const mapW = toWindowInfo(win(), ctx({ providesServices: true, granted: g({ characters: 'all', flags: { ...g().flags, windowThumbnails: true } }), vault: new Map([['Pilot One', 90000101]]) }));
  check('WV-map-keeps-characterid', !('character' in mapW) && mapW.characterId === 90000101 && !j(mapW).includes('Pilot'), j(mapW));
  const hidden = toWindowInfo(win(), ctx({ granted: g({ network: ['https://x.example'] }) }));
  check('WV-name-hidden-network', !('character' in hidden) && hidden.key !== null && !j(hidden).includes('Pilot'), j(hidden));
  const aiW = toWindowInfo(win(), ctx({ granted: g({ flags: { ...g().flags, ai: true } }) }));
  const acW = toWindowInfo(win(), ctx({ granted: g({ flags: { ...g().flags, account: true } }) }));
  check('WV-ai-account-no-names', !('character' in aiW) && !('character' in acW) && !j(aiW).includes('Pilot') && !j(acW).includes('Pilot'), j([aiW, acW]));
  // `files` saves where the user picks; it is not a way out, so a plugin with it keeps the names (its prompt line says a saved file can hold them).
  const filesGrant = g({ flags: { ...g().flags, files: true, overlays: true } });
  const filesW = toWindowInfo(win(), ctx({ granted: filesGrant }));
  check('W-files-keeps-names', canSendOut(filesGrant, false) === false && filesW.character === 'Pilot One' &&
    canSendOut(g({ flags: { ...g().flags, files: true }, network: ['https://x.example'] }), false) === true, j(filesW));
  // API 1.2.0 (accounting pin): `gameEvents` is input. It is not a way out, so a plugin with it (and a window feature, and none of network,
  // services, ai, account) keeps WindowInfo.character; with a way out the name is still removed, gameEvents or not.
  const geGrant = g({ gameEvents: ['combat', 'ewar', 'mining', 'notice'], flags: { ...g().flags, windowThumbnails: true } });
  const geW = toWindowInfo(win(), ctx({ granted: geGrant }));
  check('W-gameevents-keeps-names', canSendOut(geGrant, false) === false && geW.character === 'Pilot One' &&
    canSendOut({ ...geGrant, network: ['https://x.example'] }, false) === true && toWindowInfo(win(), ctx({ granted: { ...geGrant, network: ['https://x.example'] } })).character === undefined, j(geW));
  const k1 = toWindowInfo(win(), ctx()).key, k2 = toWindowInfo(win({ id: 11 }), ctx()).key, k3 = toWindowInfo(win(), ctx({ pluginId: 'c.d' })).key;
  check('WV-key-stable-per-plugin', k1 === k2 && k1 !== k3 && /^[0-9a-f]{32}$/.test(k1 ?? '') && /^[0-9a-f]{32}$/.test(k3 ?? '') &&
    k1 === characterKey(hostKey, 'a.b', 'Pilot One') && k1 !== characterKey(Buffer.alloc(32, 8), 'a.b', 'Pilot One'));
  const login = toWindowInfo(win({ kind: 'login', title: 'EVE', character: '' }), ctx());
  check('WV-login', login.key === null && !('character' in login) && login.kind === 'login', j(login));
  const other = toWindowInfo(win({ kind: 'other', title: '', character: 'Leaky Name' }), ctx());
  check('WV-other-blank', other.key === null && !('character' in other) && !j(other).includes('Leaky'), j(other));
  // API 1.29.0: an `other` window names the extra class it matched (cynod's `extra`), only for a plugin that cannot send data out (the rule of
  // `character`); never the title, never on a client or login window, and nothing when cynod gave none.
  {
    const obs = win({ id: 30, kind: 'other', title: 'Secret Title', character: '', extra: 'obs' });
    const quietObs = toWindowInfo(obs, ctx());
    const netObs = toWindowInfo(obs, ctx({ granted: g({ network: ['https://x.example'] }) }));
    const provObs = toWindowInfo(obs, ctx({ providesServices: true }));
    const aiObs = toWindowInfo(obs, ctx({ granted: g({ flags: { ...g().flags, ai: true } }) }));
    const clientX = toWindowInfo(win({ extra: 'obs' } as Partial<SnapWindow>), ctx());
    const loginX = toWindowInfo(win({ kind: 'login', title: 'EVE', character: '', extra: 'obs' } as Partial<SnapWindow>), ctx());
    const bare = toWindowInfo(win({ id: 31, kind: 'other', title: '', character: '' }), ctx());
    check('WV-window-class: an other window carries windowClass for a plugin that cannot send out; never for one that can, never on client or login windows, never the title',
      quietObs.windowClass === 'obs' && !('windowClass' in netObs) && !('windowClass' in provObs) && !('windowClass' in aiObs) &&
      !('windowClass' in clientX) && !('windowClass' in loginX) && !('windowClass' in bare) && !j([quietObs, netObs, provObs, aiObs, clientX, loginX]).includes('Secret'),
      j([quietObs, netObs, clientX, loginX, bare]));
  }
  // the same window (one object, one id) first at the character-selection screen, then logged in
  const same = win({ kind: 'login', title: 'EVE', character: '' });
  const asLogin = toWindowInfo(same, ctx());
  Object.assign(same, { kind: 'client', title: 'EVE - Pilot One', character: 'Pilot One' });
  const asClient = toWindowInfo(same, ctx());
  check('WV-login-to-client', asLogin.key === null && !('character' in asLogin) && typeof asClient.key === 'string' && asLogin.id === asClient.id && asClient.id === 10, j([asLogin.key, asClient.key]));
  const svc = { 'a.b': { range: '^1', provider: 'x.y' } };
  const consumed = toWindowInfo(win(), ctx({ granted: g({ services: svc }) }));
  check('WV-name-services-consumed', !('character' in consumed) && /^[0-9a-f]{32}$/.test(consumed.key ?? ''), j(consumed));
  const provided = toWindowInfo(win(), ctx({ providesServices: true }));
  check('WV-name-services-provided', !('character' in provided) && /^[0-9a-f]{32}$/.test(provided.key ?? ''), j(provided));
  check('WV-name-network', !('character' in toWindowInfo(win(), ctx({ granted: g({ network: ['https://x.example'] }) }))));
  const vault = new Map([['Pilot One', 90000001]]);
  const idOf = (gr: Granted, v: ReadonlyMap<string, number> | null = vault) => toWindowInfo(win(), ctx({ granted: gr, vault: v })).characterId;
  check('WV-character-id', idOf(g({ characters: 'all' })) === 90000001 && idOf(g({ characters: 'none' })) === undefined &&
    idOf(g({ characters: 'selected', selected: [2] })) === undefined && idOf(g({ characters: 'selected', selected: [90000001] })) === 90000001 &&
    idOf(g({ characters: 'all' }), null) === undefined && idOf(g({ characters: 'all' }), new Map()) === undefined);
  check('WV-no-hash-in-view', !j(info).includes('secret'));
}

// The client size (cw/ch) is the host's own: no window a plugin gets carries it, by list() or by onChanged.
const wvClientDone = (async () => {
  const hostKey = Buffer.alloc(32, 7);
  const sized: SnapWindow = { id: 10, kind: 'client', title: 'EVE - Pilot One', character: 'Pilot One', x: 1, y: 2, w: 1936, h: 1119, cw: 1920, ch: 1080, minimized: false };
  const direct = toWindowInfo(sized, { pluginId: 'a.b', granted: g(), providesServices: false, hostKey, vault: null, active: 10, toDip: r => ({ ...r }) });
  const handlers = new Map<string, (d: unknown) => void>();
  const svc = new WindowService({
    cynod: { call: async <T>() => ({ windows: [sized], active: 10 }) as T, on: (ev: string, fn: (d: unknown) => void) => { handlers.set(ev, fn); } },
    screen: { displays: () => [], toDip: r => ({ ...r }), fromDip: r => ({ ...r }), onChange: () => undefined }, settings: () => OS_DEFAULTS, hostKey, platform: 'linux',
  });
  const listed = await svc.listFor('a.b', g(), false);
  const sent: unknown[] = [];
  svc.subscribe('a.b#main', 'a.b', g(), (event, data) => { if (event === 'windows.changed') sent.push(data); }, false);
  handlers.get('windows.snapshot')?.({ windows: [{ ...sized, w: 1000, cw: 984 }], active: 10 });
  const all = j([direct, listed, sent]);
  check('WV-no-client-size-to-plugins: windows carry the outer bounds, never cw/ch',
    !('cw' in direct) && !('ch' in direct) && direct.bounds.width === 1936 && listed.length === 1 && !('cw' in listed[0]) && !('ch' in listed[0]) &&
    sent.length === 1 && !all.includes('"cw"') && !all.includes('"ch"') && !all.includes('1920') && !all.includes('984') && all.includes('1936'), all);
  svc.unsubscribe('a.b#main');
})();

// ---- poll plan --------------------------------------------------------------------------------------------------------------
check('PP-plan', pollIntervalMs(0, 5) === 0 && pollIntervalMs(1, 2) === 250 && pollIntervalMs(1, 0) === 2000 && pollIntervalMs(3, 1) === 250);

// ---- geometry -----------------------------------------------------------------------------------------------------------------
{
  const rect = { x: 0, y: 0, width: 1843, height: 1152 };
  const d1: DisplayInfo = { id: 1, bounds: rect, workArea: rect, scaleFactor: 1.25, primary: true };
  check('GEO-px-dip-125', j(pxToDipLinux({ x: 250, y: 125, width: 500, height: 250 }, [d1])) === j({ x: 200, y: 100, width: 400, height: 200 }));
  // a second display of the same scale to the right: DIP origin 1843, physical origin 2304 (the display's DIP origin times its scale)
  const d2: DisplayInfo = { id: 2, bounds: { x: 1843, y: 0, width: 1843, height: 1152 }, workArea: { x: 1843, y: 0, width: 1843, height: 1152 }, scaleFactor: 1.25, primary: false };
  const on2 = pxToDipLinux({ x: 2404, y: 100, width: 400, height: 300 }, [d1, d2]);
  check('GEO-second-display', j(on2) === j({ x: 1923, y: 80, width: 320, height: 240 }), j(on2));
  check('GEO-no-displays', j(pxToDipLinux({ x: 1, y: 2, width: 3, height: 4 }, [])) === j({ x: 1, y: 2, width: 3, height: 4 }));
  // API 1.29.0: dipToPxLinux is pxToDipLinux's inverse. A whole-DIP rectangle comes back exactly (DIP -> px -> DIP) at any scale of 1 or more; a
  // physical rectangle comes back within 1 px (px -> DIP -> px), on either display of a two-display desktop, and at scale 1 both ways are exact.
  check('GEO-dip-px-125', j(dipToPxLinux({ x: 200, y: 100, width: 400, height: 200 }, [d1])) === j({ x: 250, y: 125, width: 500, height: 250 }),
    j(dipToPxLinux({ x: 200, y: 100, width: 400, height: 200 }, [d1])));
  check('GEO-dip-px-second-display', j(dipToPxLinux({ x: 1923, y: 80, width: 320, height: 240 }, [d1, d2])) === j({ x: 2404, y: 100, width: 400, height: 300 }),
    j(dipToPxLinux({ x: 1923, y: 80, width: 320, height: 240 }, [d1, d2])));
  {
    const bad: string[] = [];
    const s1: DisplayInfo = { ...d1, scaleFactor: 1 };
    for (const [name, ds] of [['1.25', [d1, d2]], ['1', [s1]], ['1.5', [{ ...d1, scaleFactor: 1.5 }]], ['2', [{ ...d1, scaleFactor: 2 }]]] as [string, DisplayInfo[]][]) {
      for (let i = 0; i < 400; i++) {
        const r = { x: (i * 37) % 3500, y: (i * 53) % 1100, width: 1 + (i * 71) % 1900, height: 1 + (i * 29) % 1000 };
        const back = pxToDipLinux(dipToPxLinux(r, ds), ds);
        if (j(back) !== j(r)) bad.push(`${name} dip ${j(r)} -> ${j(back)}`);
        const p = { x: (i * 41) % 4300, y: (i * 47) % 1400, width: 1 + (i * 67) % 2300, height: 1 + (i * 31) % 1300 };
        const pb = dipToPxLinux(pxToDipLinux(p, ds), ds);
        const off = Math.max(Math.abs(pb.x - p.x), Math.abs(pb.y - p.y), Math.abs(pb.width - p.width), Math.abs(pb.height - p.height));
        if (off > (name === '1' ? 0 : 1)) bad.push(`${name} px ${j(p)} -> ${j(pb)}`);
      }
    }
    check('GEO-dip-px-round-trip: DIP -> px -> DIP exact; px -> DIP -> px within 1 px (exact at scale 1)', bad.length === 0, bad.slice(0, 3).join(' | '));
  }
  check('GEO-dip-px-min-size: a 1x1 DIP rectangle is at least 1x1 px at a scale under 1', (() => { const p = dipToPxLinux({ x: 0, y: 0, width: 1, height: 1 }, [{ ...d1, scaleFactor: 0.4 }]); return p.width === 1 && p.height === 1; })());
}

// ---- the session rule and move support (API 1.29.0) -------------------------------------------------------------------------
{
  // scripts/headless.sh:84 runs the product with `env -u SESSION_MANAGER -u WAYLAND_DISPLAY DISPLAY=:N`, so XDG_SESSION_TYPE can still say wayland (inherited
  // from a KDE Wayland shell) while the product runs on Xvfb: that is an X11 session. Only WAYLAND_DISPLAY decides; an empty value counts as unset.
  const headless = windowSession({ XDG_SESSION_TYPE: 'wayland', DISPLAY: ':99', EVECYNO_HEADLESS: '1' });
  const kwin = windowSession({ WAYLAND_DISPLAY: 'wayland-evecyno-1', DISPLAY: ':1', XDG_SESSION_TYPE: 'x11' });
  const empty = windowSession({ WAYLAND_DISPLAY: '', DISPLAY: ':0', XDG_SESSION_TYPE: 'wayland' });
  const noX = windowSession({ WAYLAND_DISPLAY: 'wayland-0' });
  check('SESSION-rule: WAYLAND_DISPLAY set is wayland, unset or empty is x11 whatever XDG_SESSION_TYPE says; DISPLAY tells whether there is an X connection',
    j(headless) === j({ type: 'x11', xDisplay: true }) && j(kwin) === j({ type: 'wayland', xDisplay: true }) && j(empty) === j({ type: 'x11', xDisplay: true }) &&
    j(noX) === j({ type: 'wayland', xDisplay: false }) && windowSession({}).type === 'x11' && windowSession({}).xDisplay === false, j([headless, kwin, empty, noX]));
  const x11: WindowSession = { type: 'x11', xDisplay: true }, wl: WindowSession = { type: 'wayland', xDisplay: true };
  check('MOVE-support: Windows and an X11 session move; a Wayland session moves XWayland windows while the switch is on, says wayland when it is off; no X connection or macOS do not',
    j(moveSupportFor('win32', x11, true)) === j({ supported: true }) && j(moveSupportFor('win32', wl, false)) === j({ supported: true }) &&
    j(moveSupportFor('linux', x11, false)) === j({ supported: true }) && j(moveSupportFor('linux', wl, true)) === j({ supported: true }) &&
    j(moveSupportFor('linux', wl, false)) === j({ supported: false, why: 'wayland' }) &&
    j(moveSupportFor('linux', { type: 'wayland', xDisplay: false }, true)) === j({ supported: false, why: 'wayland' }) &&
    j(moveSupportFor('linux', { type: 'x11', xDisplay: false }, true)) === j({ supported: false, why: 'platform' }) &&
    j(moveSupportFor('darwin', x11, true)) === j({ supported: false, why: 'platform' }) &&
    j(moveSupportFor('linux', wl)) === j(moveSupportFor('linux', wl, WAYLAND_XWAYLAND_MOVE)));
}

// ---- OS settings --------------------------------------------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ossettings-'));
  const file = path.join(dir, 'os-settings.json');
  const s = new OsSettings(file);
  s.load();
  check('OS-defaults', j(s.get()) === j(OS_DEFAULTS) && !fs.existsSync(file));
  const code = (patch: unknown): string => { try { s.set(patch as never); return 'ok'; } catch (e) { return String((e as { code?: string }).code); } };
  check('OS-invalid', code({ hotkeyPath: 'both' }) === 'bad_params' && code({ extraWindowClasses: Array.from({ length: 9 }, (_, i) => `c${i}`) }) === 'bad_params' &&
    code({ extraWindowClasses: ['steam_app_8500'] }) === 'bad_params' && code({ extraWindowClasses: ['EXEFILE.EXE'] }) === 'bad_params' &&
    code({ extraWindowClasses: ['has space'] }) === 'bad_params' && code({ closeToTray: 'yes' }) === 'bad_params' && code(null) === 'bad_params');
  check('OS-invalid-changes-nothing', j(s.get()) === j(OS_DEFAULTS) && !fs.existsSync(file));
  let notified = 0;
  s.onChange(() => notified++);
  s.set({ closeToTray: false, hotkeyPath: 'portal', extraWindowClasses: ['gimp', 'Firefox'] });
  s.set({ closeToTray: false }); // nothing changed: no write, no notification
  const t = new OsSettings(file);
  t.load();
  check('OS-roundtrip', j(t.get()) === j({ ...OS_DEFAULTS, closeToTray: false, hotkeyPath: 'portal', extraWindowClasses: ['gimp', 'Firefox'] }) && notified === 1 &&
    (process.platform === 'win32' || (fs.statSync(file).mode & 0o077) === 0), j(t.get()));
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, '{');
  const c = new OsSettings(bad);
  c.load();
  check('OS-corrupt', j(c.get()) === j(OS_DEFAULTS) && fs.readdirSync(dir).some(f => f.startsWith('bad.json.corrupt-')));
  const wrong = path.join(dir, 'wrong.json');
  fs.writeFileSync(wrong, j({ hotkeyPath: 'both' }));
  const w = new OsSettings(wrong);
  w.load();
  check('OS-invalid-file', j(w.get()) === j(OS_DEFAULTS) && fs.readdirSync(dir).some(f => f.startsWith('wrong.json.corrupt-')));
  // A locked file is not "no file": the user's values are not overwritten by defaults, and a change made meanwhile is saved once the file can be read.
  {
    const lockedFile = path.join(dir, 'locked.json');
    fs.writeFileSync(lockedFile, j({ closeToTray: false, hotkeyPath: 'x11' }));
    const held = { on: true };
    const lockIO = (held: { on: boolean }) => ({ win32: true, sleep: () => {}, readFileSync: (f: string, enc: 'utf8') => { if (held.on) throw Object.assign(new Error('locked'), { code: 'EBUSY' }); return fs.readFileSync(f, enc); } });
    const l = new OsSettings(lockedFile, lockIO(held), () => () => {});
    const bytes = fs.readFileSync(lockedFile);
    l.load();
    l.set({ startHidden: true });
    check('OS-busy-forever-file-untouched', fs.readFileSync(lockedFile).equals(bytes) && l.get().startHidden === true);
    held.on = false;
    l.set({ toastCorner: 'tl' });
    const back = new OsSettings(lockedFile); back.load();
    check('OS-busy-then-free-old-values-plus-changes', j(back.get()) === j({ ...OS_DEFAULTS, closeToTray: false, hotkeyPath: 'x11', startHidden: true, toastCorner: 'tl' }), j(back.get()));
    const eq = path.join(dir, 'eq.json');
    fs.writeFileSync(eq, j({ closeToTray: false }));
    const held2 = { on: true }; const e = new OsSettings(eq, lockIO(held2)); e.load(); held2.on = false;
    e.set({ closeToTray: true }); // the default value, but not the file's
    const e2 = new OsSettings(eq); e2.load();
    check('OS-busy-change-to-default-is-written', e2.get().closeToTray === true);
  }
  // The recheck timer: a lock at start no longer lasts the whole session. Saved values come back and the listeners hear it; a change made
  // meanwhile is written without another set(); a whole list is refused while the saved one is unknown; quit tries once more.
  {
    const f = path.join(dir, 'timer.json');
    const mk = (held: { on: boolean }) => {
      const timers: (() => void)[] = []; const o = { notified: 0 };
      const st = new OsSettings(f, { win32: true, sleep: () => {}, readFileSync: (p: string, enc: 'utf8') => { if (held.on) throw Object.assign(new Error('locked'), { code: 'EBUSY' }); return fs.readFileSync(p, enc); } }, fn => { timers.push(fn); return () => { const i = timers.indexOf(fn); if (i >= 0) timers.splice(i, 1); }; });
      st.onChange(() => { o.notified++; });
      return { st, timers, o };
    };
    fs.writeFileSync(f, j({ closeToTray: false, hotkeyPath: 'x11', extraWindowClasses: ['gimp'] }));
    const held = { on: true };
    const { st, timers, o } = mk(held);
    st.load();
    let refused = '';
    try { st.set({ extraWindowClasses: ['gimp', 'steam'] }); } catch (e) { refused = (e as { code?: string }).code ?? ''; }
    check('OS-busy-whole-list-refused', refused === 'unavailable' && st.get().extraWindowClasses.length === 0 && timers.length === 1, refused);
    st.set({ startHidden: true });
    timers.shift()!(); // still locked: a new timer
    check('OS-recheck-still-locked-arms-again', timers.length === 1 && !fs.readFileSync(f, 'utf8').includes('startHidden'));
    held.on = false;
    const before = o.notified;
    timers.shift()!();
    const disk = JSON.parse(fs.readFileSync(f, 'utf8'));
    check('OS-recheck-recovers-saved-values-and-writes-pending', st.get().closeToTray === false && st.get().hotkeyPath === 'x11' && st.get().startHidden === true && st.get().extraWindowClasses.join() === 'gimp'
      && disk.closeToTray === false && disk.startHidden === true && o.notified > before && timers.length === 0, j(disk));
    // A write that fails once after a busy start: the pending change survives, and the second set() does not write defaults over the file.
    if (process.platform !== 'win32' && process.getuid && process.getuid() !== 0) {
      const g = path.join(dir, 'b1'); fs.mkdirSync(g);
      const f2 = path.join(g, 'os.json'); fs.writeFileSync(f2, j({ closeToTray: false, hotkeyPath: 'portal' }));
      const h2 = { on: true };
      const st2 = new OsSettings(f2, { win32: true, sleep: () => {}, readFileSync: (p: string, enc: 'utf8') => { if (h2.on) throw Object.assign(new Error('locked'), { code: 'EBUSY' }); return fs.readFileSync(p, enc); } }, () => () => {});
      st2.load();
      st2.set({ startHidden: true });
      h2.on = false;
      fs.chmodSync(g, 0o555);
      let threw = false;
      try { st2.set({ toastCorner: 'tl' }); } catch { threw = true; }
      fs.chmodSync(g, 0o755);
      st2.set({ itemImages: false });
      const d2 = JSON.parse(fs.readFileSync(f2, 'utf8'));
      check('OS-busy-then-failed-write-then-set-keeps-old-values', threw && d2.closeToTray === false && d2.hotkeyPath === 'portal' && d2.startHidden === true && d2.itemImages === false, j(d2));
    }
    // The lock ended but the timer has not fired: a whole list is still refused (twice), the saved list stays, and the other pending change is written.
    {
      const h4 = { on: true }; fs.writeFileSync(f, j({ extraWindowClasses: ['aa', 'bb'] }));
      const m4 = mk(h4);
      m4.st.load(); m4.st.set({ startHidden: true }); h4.on = false;
      let code = 'none';
      try { m4.st.set({ extraWindowClasses: ['cc'] }); } catch (e) { code = (e as { code?: string }).code ?? 'x'; }
      const d4 = JSON.parse(fs.readFileSync(f, 'utf8'));
      // The refused edit read the file (tick): the page is told the saved list, and an edit built from it (aa, bb, cc) is accepted.
      const told = m4.st.get().extraWindowClasses.join() === 'aa,bb';
      m4.st.set({ extraWindowClasses: ['aa', 'bb', 'cc'] });
      const d5 = JSON.parse(fs.readFileSync(f, 'utf8'));
      check('OS-whole-list-after-lock-ended-before-timer-keeps-saved-list', code === 'unavailable' && told && d4.extraWindowClasses.join() === 'aa,bb' && d4.startHidden === true && d5.extraWindowClasses.join() === 'aa,bb,cc', j(d4) + code + j(d5));
    }
    // Quit: flush reads the file once more and writes what waits.
    const h3 = { on: true }; fs.writeFileSync(f, j({ hotkeyPath: 'portal' }));
    const q = mk(h3);
    q.st.load(); q.st.set({ closeToTray: false }); h3.on = false; q.st.flush();
    const dq = JSON.parse(fs.readFileSync(f, 'utf8'));
    check('OS-quit-flush-writes-waiting', dq.closeToTray === false && dq.hotkeyPath === 'portal', j(dq));
  }
  const a = s.get();
  a.extraWindowClasses.push('mutated');
  check('OS-get-is-a-copy', s.get().extraWindowClasses.length === 2);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---- host key -----------------------------------------------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oskey-'));
  const file = path.join(dir, 'os-key');
  const a = loadHostKey(file);
  const mode = fs.statSync(file).mode & 0o777;
  const b = loadHostKey(file);
  check('HK-hostkey', a.length === 32 && (process.platform === 'win32' || mode === 0o600) && a.equals(b) && a.some(x => x !== 0));
  fs.writeFileSync(file, Buffer.from([1, 2, 3, 4, 5]));
  const c = loadHostKey(file);
  check('HK-wrong-length-replaced', c.length === 32 && fs.readFileSync(file).length === 32 && loadHostKey(file).equals(c));
  fs.mkdirSync(path.join(dir, 'locked'));
  const warned: string[] = [];
  const realWarn = console.warn;
  console.warn = (...a: unknown[]) => { warned.push(a.join(' ')); };
  let sess: Buffer | null = null, threw = false;
  try { sess = loadHostKey(path.join(dir, 'locked')); } catch { threw = true; } // a directory: the read fails with EISDIR
  console.warn = realWarn;
  check('HK-unreadable-session-key', !threw && sess?.length === 32 && fs.statSync(path.join(dir, 'locked')).isDirectory() && fs.readdirSync(path.join(dir, 'locked')).length === 0 &&
    warned.length === 1 && warned[0].includes('EISDIR') && !warned[0].includes(dir), warned.join('|'));
  if (process.getuid && process.getuid() !== 0) {
    const noread = path.join(dir, 'noread');
    fs.writeFileSync(noread, Buffer.alloc(32, 9));
    fs.chmodSync(noread, 0o000);
    console.warn = () => {};
    const k = loadHostKey(noread);
    console.warn = realWarn;
    fs.chmodSync(noread, 0o600);
    check('HK-eacces-file-untouched', k.length === 32 && fs.readFileSync(noread).equals(Buffer.alloc(32, 9)) && !k.equals(Buffer.alloc(32, 9)));
  }
  fs.writeFileSync(`${file}.tmp`, 'stale', { mode: 0o666 });
  fs.rmSync(file);
  const d = loadHostKey(file);
  check('HK-stale-tmp', d.length === 32 && !fs.existsSync(`${file}.tmp`) && (process.platform === 'win32' || (fs.statSync(file).mode & 0o777) === 0o600));
  if (process.platform !== 'win32') { // a planted symlink at the old fixed tmp name is neither followed nor used
    const victim = path.join(dir, 'victim'); fs.writeFileSync(victim, 'keep');
    fs.symlinkSync(victim, `${file}.tmp`);
    writeFileAtomic(file, 'new');
    check('AF-tmp-symlink-not-followed', fs.readFileSync(victim, 'utf8') === 'keep' && fs.readFileSync(file, 'utf8') === 'new');
    fs.rmSync(`${file}.tmp`);
  }
  { // the error path: a rename onto a non-empty directory throws, and the temp file is removed
    const target = path.join(dir, 'occupied'); fs.mkdirSync(path.join(target, 'inner'), { recursive: true });
    let threw = false;
    try { writeFileAtomic(target, 'x'); } catch { threw = true; }
    check('AF-error-cleans-tmp', threw && !fs.readdirSync(dir).some(x => x.endsWith('.tmp')) && fs.existsSync(path.join(target, 'inner')));
  }
  writeFileAtomic(file, 'again');
  check('AF-no-leftover-tmp', !fs.readdirSync(path.dirname(file)).some(x => x.endsWith('.tmp')));
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---- the window-cover report of a test build's frame wait (testmode-wincover.ts, Windows only; a fake probe here) ----------------
{
  const OURS = 0x10n, TOAST = 0x30n, TERM = 0x20n, ELEV = 0x40n, ODD = 0x50n;
  const wins = new Map<bigint, { cls: string; pid: number }>([
    [OURS, { cls: 'Chrome_WidgetWin_1', pid: 4242 }], [TOAST, { cls: 'Chrome_WidgetWin_1', pid: 4242 }],
    [TERM, { cls: 'CASCADIA_HOSTING_WINDOW_CLASS', pid: 77 }], [ELEV, { cls: 'TaskManagerWindow', pid: 88 }],
    [ODD, { cls: 'Odd\u0007Class\u00e9' + 'x'.repeat(80), pid: 99 }],
  ]);
  const exes = new Map<number, string>([[77, 'C:\\Users\\someone\\AppData\\Local\\Microsoft\\WindowsApps\\WindowsTerminal.exe'], [99, '/opt/odd/odd.exe']]); // 88: elevated, unreadable
  const at = new Map<string, bigint>([['640,400', TERM], ['8,8', OURS], ['1271,8', TOAST], ['8,791', ELEV], ['1271,791', 0n]]);
  const probe: CoverProbe = {
    foreground: () => TERM, rootAt: p => at.get(`${p.x},${p.y}`) ?? 0n, pidOf: h => wins.get(h)?.pid ?? 0, classOf: h => wins.get(h)?.cls ?? '', exeOf: pid => exes.get(pid) ?? null,
  };
  const pts = coverPointsOf({ x: 0, y: 0, width: 1280, height: 800 });
  check('COVER-points: centre and corners 8 px inside the content rect', j(pts) === j({ c: { x: 640, y: 400 }, tl: { x: 8, y: 8 }, tr: { x: 1271, y: 8 }, bl: { x: 8, y: 791 }, br: { x: 1271, y: 791 } }), j(pts));
  const r = describeCover(probe, OURS, 4242, pts);
  check('COVER-report: another app by class and image base name, our window as self, our other windows as own, none, an unreadable process by class',
    j(r) === j({ fg: 'CASCADIA_HOSTING_WINDOW_CLASS (WindowsTerminal.exe)', at: { c: 'CASCADIA_HOSTING_WINDOW_CLASS (WindowsTerminal.exe)', tl: 'self', tr: 'own Chrome_WidgetWin_1', bl: 'TaskManagerWindow', br: 'none' } }), j(r));
  check('COVER-no-path-or-user: the report carries no directory and no user folder', !/[\\/]|someone|Users/.test(j(r)), j(r));
  // Windows sign-extends a handle: our window read as a negative int64 is the same window as the zero-extended value GetForegroundWindow gave
  const neg = BigInt.asIntN(64, 0xffffffff80000010n);
  const fgSelf = describeCover({ ...probe, foreground: () => 0x80000010n }, neg, 4242, pts);
  check('COVER-fg-self: handles compare by their low 32 bits', neg < 0n && fgSelf.fg === 'self' && fgSelf.at.tl === 'own Chrome_WidgetWin_1', j(fgSelf));
  const odd = coverLabel(probe, ODD, OURS, 4242);
  check('COVER-clean: a class name is printable ASCII, cut to 64, and the image is its base name', odd === `Odd?Class?${'x'.repeat(54)} (odd.exe)`, odd);
}

// ---- pin layer and host-driven drag ------------------------------------------------------------------------------------
const pinDone = (async () => {
  const handle = (id: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(id); return b; };
  const mkWin = (id: number, destroyed = false) => ({ getNativeWindowHandle: () => handle(id), isDestroyed: () => destroyed });
  const calls: string[] = [];
  const ok = (answer: boolean) => async (id: number, on: boolean) => { calls.push(`${id}:${on}`); return answer; };
  const w1 = mkWin(0x1234);
  const L = new PinLayer(ok(true), 'linux');
  check('PIN-layer-set-on: the window id is the X id (little endian) and the window is active', await L.set(w1, true) === true && L.active(w1) && calls[0] === `${0x1234}:true`, calls.join());
  check('PIN-layer-set-off', await L.set(w1, false) === false && !L.active(w1) && calls[1] === `${0x1234}:false`, calls.join());
  const n = calls.length;
  await L.set(w1, false);
  check('PIN-layer-idempotent: asking for the state the window has does not call cynod', calls.length === n);
  const W = new PinLayer(ok(true), 'win32');
  const before = calls.length;
  check('PIN-layer-other-platform: Windows and macOS do nothing', await W.set(w1, true) === false && !W.active(w1) && calls.length === before);
  const notKwin = new PinLayer(ok(false), 'linux');
  const c0 = calls.length;
  check('PIN-layer-not-kwin: cynod answers false -> not active', await notKwin.set(w1, true) === false && !notKwin.active(w1));
  await notKwin.set(w1, true);
  check('PIN-layer-not-kwin-cached: a window manager that is not KWin is asked once', calls.length === c0 + 1, String(calls.length - c0));
  const bad = new PinLayer(async () => { throw { code: 'not_permitted' }; }, 'linux');
  check('PIN-layer-error: a refusal leaves the window off and does not throw', await bad.set(w1, true) === false && !bad.active(w1));
  const down = new PinLayer(async () => { throw { code: 'sidecar_down' }; }, 'linux');
  await down.set(w1, true);
  check('PIN-layer-error-retry: a failed call is not cached as "not KWin"', await down.set(w1, true) === false);
  check('PIN-layer-destroyed: a destroyed window is not touched', await new PinLayer(ok(true), 'linux').set(mkWin(7, true), true) === false);
  // two quick calls end in the last one's state, in order
  const order: string[] = [];
  const slow = new PinLayer(async (_id, on) => { order.push('start' + on); await new Promise(r => setTimeout(r, on ? 30 : 1)); order.push('end' + on); return true; }, 'linux');
  const w2 = mkWin(9);
  await Promise.all([slow.set(w2, true), slow.set(w2, false)]);
  check('PIN-layer-serialised: calls for one window run one after the other; the last wins', order.join() === 'starttrue,endtrue,startfalse,endfalse' && !slow.active(w2), order.join());

  check('DRAG-position: start + travel', JSON.stringify(dragPosition({ x: 100, y: 200 }, { x: 500, y: 210 }, { x: 530, y: 190 })) === '{"x":130,"y":180}');
  check('DRAG-position-minY: the title bar does not leave the top of the screen', dragPosition({ x: 100, y: 200 }, { x: 0, y: 0 }, { x: 0, y: -500 }, 24).y === 24);
  check('DRAG-position-no-minY: without a limit the window may go anywhere', dragPosition({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: -50, y: -50 }).x === -50);

  // WS-miny-mixed-scale: display A at scale 1 (DIP x 0..1920), display B to its right at 1.25 (DIP x 1920..3456, physical x from 1920); B's work area starts 40 DIP down
  {
    const disp = [{ x: 0, w: 1920, s: 1, top: 0 }, { x: 1920, w: 1536, s: 1.25, top: 40 }];
    const physX = (d: { x: number; s: number }, dx: number) => 1920 * (d.x ? 1 : 0) + (dx - d.x) * d.s; // physical x of a DIP x on display d
    const byDip = (x: number) => disp.find(d => x >= d.x && x < d.x + d.w) ?? disp[0];
    const fake = {
      screenToDipPoint: (p: { x: number; y: number }) => { const d = p.x >= 1920 ? disp[1] : disp[0]; return { x: d.x + (p.x - (d.x ? 1920 : 0)) / d.s, y: p.y / d.s }; },
      dipToScreenPoint: (p: { x: number; y: number }) => { const d = byDip(p.x); return { x: physX(d, p.x), y: p.y * d.s }; },
      getDisplayNearestPoint: (p: { x: number; y: number }) => ({ workArea: { x: byDip(p.x).x, y: byDip(p.x).top } }),
    };
    check('WS-miny-mixed-scale-b: a cursor on the 1.25 display gets its own top (50 px)', topOfDisplayAt({ x: 2500, y: 300 }, fake) === 50, String(topOfDisplayAt({ x: 2500, y: 300 }, fake)));
    check('WS-miny-mixed-scale-a: a cursor on the scale 1 display gets its top (0 px)', topOfDisplayAt({ x: 800, y: 300 }, fake) === 0, String(topOfDisplayAt({ x: 800, y: 300 }, fake)));
  }

  let cur = { x: 600, y: 300 }; let pos = { x: 100, y: 100 }; let tick: (() => void) | undefined; let stopped = 0; let t = 0; let everyMs = 0;
  const moves: string[] = [];
  const D = new WindowDrag({
    cursor: () => cur, moveTo: p => { pos = p; moves.push(`${p.x},${p.y}`); },
    every: (fn, ms) => { tick = fn; everyMs = ms; return () => { tick = undefined; stopped++; }; }, now: () => t,
  });
  D.start(pos);
  check('DRAG-start: ticks at about 60 Hz', D.active && everyMs === DRAG_TICK_MS && everyMs <= 17);
  cur = { x: 640, y: 320 }; tick?.();
  check('DRAG-follows-cursor: the window moves by the cursor travel', pos.x === 140 && pos.y === 120, JSON.stringify(pos));
  const mv = moves.length; tick?.();
  check('DRAG-no-move-when-still: an unmoved cursor does not move the window again', moves.length === mv);
  D.end();
  check('DRAG-end: the timer stops and the window stays', !D.active && stopped === 1 && tick === undefined && pos.x === 140);
  D.end();
  check('DRAG-end-twice: harmless', stopped === 1);
  D.start(pos); t = DRAG_MAX_MS + 1; tick?.();
  check('DRAG-max: a drag whose end never comes stops by itself', !D.active && stopped === 2);
  t = 0; D.start(pos); D.start(pos);
  check('DRAG-restart: a second start replaces the first (one timer)', stopped === 3 && D.active);
  D.end();
  // Escape: the window goes back to where the drag began, and nothing moves afterwards
  pos = { x: 100, y: 100 }; cur = { x: 600, y: 300 }; D.start(pos); cur = { x: 700, y: 380 }; tick?.();
  check('DRAG-moved-before-cancel', pos.x === 200 && pos.y === 180);
  D.cancel();
  check('DRAG-cancel: back to the start, drag over', !D.active && pos.x === 100 && pos.y === 100 && tick === undefined);
  const nm = moves.length; D.cancel();
  { const E = new WindowDrag({ cursor: () => ({ x: 9, y: 9 }), moveTo: p => { pos = p; }, every: fn => { tick = fn; return () => {}; }, now: () => 0 }); pos = { x: 0, y: 0 }; E.start({ x: 10, y: 10 }, { x: 5, y: 5 }); tick?.();
    check('DRAG-start-cursor: the cursor taken at pointer down is the reference', pos.x === 14 && pos.y === 14, JSON.stringify(pos)); E.end(); }
  check('DRAG-cancel-when-idle: harmless', moves.length === nm);

  // ---- position: the host moves a window by X coordinates, and KWin's re-placement after a size change is undone ----
  {
    const xpos = { x: 640, y: 560 }; const sets: string[] = []; const sent: string[] = [];
    let xw = 500, xh = 300;
    const move = { position: async () => ({ ...xpos, w: xw, h: xh }), moveTo: async (_id: number, p: { x: number; y: number }) => { sent.push(`${p.x},${p.y}`); xpos.x = p.x; xpos.y = p.y; } };
    let size = [500, 300];
    const w = { getNativeWindowHandle: () => handle(5), isDestroyed: () => false, getSize: () => size };
    const P = new PinLayer(async (id, on) => { sets.push(`${id}:${on}`); return true; }, 'linux', move, 10);
    await P.set(w, true);
    check('PIN-anchor: the position at pin time is remembered', true);
    size = [600, 340]; xw = 600; xh = 340; xpos.x = 852; xpos.y = 800; // KWin re-placed the window after a size change
    P.settle(w);
    await new Promise(r => setTimeout(r, 80));
    check('PIN-settle-size-change: the window goes back to where it was', sent.join('|') === '640,560' && xpos.x === 640, sent.join('|'));
    { // a restore from maximised: the anchor was taken before Electron's frame inset (X size 16/10 larger, origin moved out); that size change is adopted, not undone
      const ip = { x: 300, y: 200 }; let iw = 400, ih = 300; const isent: string[] = [];
      const imove = { position: async () => ({ ...ip, w: iw, h: ih }), moveTo: async (_id: number, p: { x: number; y: number }) => { isent.push(`${p.x},${p.y}`); ip.x = p.x; ip.y = p.y; } };
      const iwin = { getNativeWindowHandle: () => handle(6), isDestroyed: () => false, getSize: () => [iw, ih] };
      const I = new PinLayer(async () => true, 'linux', imove, 10);
      await I.set(iwin, true);
      I.expectResize(iwin);
      ip.x = 284; ip.y = 190; iw = 432; ih = 342; // the inset arrives
      I.settle(iwin); await new Promise(r => setTimeout(r, 80));
      check('PIN-settle-inset-after-restore: the frame inset after a restore is adopted, the window is not moved', isent.length === 0 && ip.x === 284, isent.join('|'));
      iw = 500; ih = 400; ip.x = 900; ip.y = 800; I.settle(iwin); await new Promise(r => setTimeout(r, 80));
      check('PIN-settle-inset-once: the next size change is a re-placement again', isent.join('|') === '284,190', isent.join('|'));
    }
    size = [600, 340]; xpos.x = 700; xpos.y = 600; // a plain move at the same size: the new place is kept
    P.settle(w);
    await new Promise(r => setTimeout(r, 80));
    size = [600, 340];
    xpos.x = 701; P.settle(w);
    await new Promise(r => setTimeout(r, 80));
    check('PIN-settle-plain-move: a move at the same size is not undone', sent.length === 1 && xpos.x === 701, sent.join('|'));
    // a pixel-only size change at an unchanged DIP size (a scale-factor change) is a size change too
    xw = 750; xh = 425; xpos.x = 900; xpos.y = 900; P.settle(w);
    await new Promise(r => setTimeout(r, 80));
    check('PIN-settle-pixel-size-change: the X size decides, not the DIP size', xpos.x === 701 && xpos.y === 600, JSON.stringify(xpos));
    // KWin moved AND resized the window (an output went away): back to the anchor only while the anchor is still on some display
    {
      const areas = [{ x: 0, y: 0, width: 1000, height: 800 }];
      for (const [anchor, expectBack] of [[{ x: 100, y: 100 }, true], [{ x: 5000, y: 5000 }, false]] as const) {
        const cur: { x: number; y: number; w: number; h: number } = { x: anchor.x, y: anchor.y, w: 500, h: 300 }; const mv: string[] = [];
        const mover = { position: async () => ({ x: cur.x, y: cur.y, w: cur.w, h: cur.h }), moveTo: async (_id: number, p: { x: number; y: number }) => { mv.push(`${p.x},${p.y}`); cur.x = p.x; cur.y = p.y; } };
        const W = { getNativeWindowHandle: () => handle(21), isDestroyed: () => false };
        const O = new PinLayer(async () => true, 'linux', mover, 10, () => areas);
        await O.set(W, true);
        cur.x = 300; cur.y = 200; cur.w = 600; cur.h = 340; // KWin: re-placed and resized
        O.settle(W); await new Promise(r => setTimeout(r, 80));
        check(`PIN-settle-anchor-${expectBack ? 'on' : 'off'}-display: ${expectBack ? 'goes back' : 'the new place is adopted'}`, expectBack ? mv.join('|') === `${anchor.x},${anchor.y}` : mv.length === 0 && cur.x === 300, mv.join('|'));
      }
    }
    const sent2: string[] = [];
    const slowMove = { position: async () => ({ x: 0, y: 0 }), moveTo: async (_id: number, p: { x: number; y: number }) => { sent2.push(`${p.x}`); await new Promise(r => setTimeout(r, 20)); } };
    const Q = new PinLayer(async () => true, 'linux', slowMove, 10);
    const w3 = { getNativeWindowHandle: () => handle(6), isDestroyed: () => false };
    for (let i = 1; i <= 6; i++) Q.moveTo(w3, { x: i, y: 0 });
    await new Promise(r => setTimeout(r, 120));
    check('PIN-moveTo-coalesced: a call in flight keeps only the newest target', sent2.join() === '1,6', sent2.join());
    check('PIN-position-unavailable: without a move channel nothing is read', await new PinLayer(async () => true, 'linux').position(w3) === undefined);
    // Two opposite layer changes inside one cynod round trip (prompt A answered while prompt B waits): the last type change is re-asserted.
    for (const first of [true, false]) {
      const slowCall = async () => { await new Promise(r => setTimeout(r, 15)); return true; };
      const SP = new PinLayer(slowCall, 'linux');
      const sw = { getNativeWindowHandle: () => handle(11), isDestroyed: () => false };
      if (!first) await SP.set(sw, true); // start on the layer for the reverse order
      let want = first; const log: boolean[] = [];
      const LS = new LayerSync(SP, sw, { wanted: () => want, reassert: () => log.push(SP.active(sw)), changed: () => {} }, 1e9); // no retry: the race itself is under test
      LS.sync(); want = !first; LS.sync();
      await new Promise(r => setTimeout(r, 150));
      check(`PIN-sync-opposite-changes-${first ? 'on-off' : 'off-on'}: the last type change is re-asserted`, log.length > 0 && log[log.length - 1] === !first && SP.active(sw) === !first, JSON.stringify(log));
      LS.sync();
      await new Promise(r => setTimeout(r, 60));
      const n0 = log.length; LS.sync(); await new Promise(r => setTimeout(r, 60));
      check(`PIN-sync-no-change-no-reassert-${first ? 'on-off' : 'off-on'}`, log.length === n0, JSON.stringify(log));
    }
    // a destroyed window (closed to the tray, then a cynod restart) is never touched: wanted() would throw on it
    {
      let dead = false; let touched = 0;
      const dw = { getNativeWindowHandle: () => handle(31), isDestroyed: () => dead };
      const DL = new LayerSync(new PinLayer(async () => true, 'linux'), dw, { wanted: () => { if (dead) throw new Error('Object has been destroyed'); touched++; return true; }, reassert: () => {}, changed: () => {} });
      dead = true;
      let threw = false; try { DL.sync(); } catch { threw = true; }
      check('PIN-sync-destroyed-window: sync() returns early, touches nothing', !threw && touched === 0);
    }
    // leave(): a minimise or maximise takes the window off the layer first. Two clicks inside one cynod round trip act once; a drop that fails clears the flag.
    {
      const slowOff = async (_id: number, _on: boolean) => { await new Promise(r => setTimeout(r, 30)); return true; };
      const LP = new PinLayer(slowOff, 'linux');
      const lw = { getNativeWindowHandle: () => handle(41), isDestroyed: () => false };
      await LP.set(lw, true);
      let flag = false; const acted: boolean[] = [];
      const LL = new LayerSync(LP, lw, { wanted: () => !flag, reassert: () => {}, changed: () => {} }, 1e9);
      const click = () => LL.leave(v => { flag = v; }, () => acted.push(LP.active(lw)));
      click(); click();
      await new Promise(r => setTimeout(r, 120));
      check('PIN-minimise-double-click: two clicks inside one round trip act once, after the layer is off', acted.length === 1 && acted[0] === false && flag, JSON.stringify(acted));
      click(); await new Promise(r => setTimeout(r, 120));
      check('PIN-minimise-after-restore: a later click acts again', acted.length === 2, JSON.stringify(acted));
      // the drop fails (sidecar down): the window stays on the layer, nothing minimises, the flag is cleared
      let down = false;
      const FP = new PinLayer(async (_id, on) => { if (down && !on) throw { code: 'internal' }; return true; }, 'linux');
      const fw = { getNativeWindowHandle: () => handle(42), isDestroyed: () => false };
      await FP.set(fw, true); down = true;
      let fflag = false; let facted = 0;
      const FL = new LayerSync(FP, fw, { wanted: () => !fflag, reassert: () => {}, changed: () => {} }, 1e9);
      FL.leave(v => { fflag = v; }, () => { facted++; });
      await new Promise(r => setTimeout(r, 60));
      check('PIN-drop-fails-clears-flag: the flag is not left set and the window is not acted on', !fflag && facted === 0 && FP.active(fw), `${fflag} ${facted}`);
      down = false; let again = 0;
      FL.leave(v => { fflag = v; }, () => { again++; });
      await new Promise(r => setTimeout(r, 60));
      check('PIN-drop-fails-next-click-works: the next click goes through', again === 1 && !FP.active(fw), String(again));
    }
    // a failed cynod call is not "not KWin": the next pin asks again
    let fail = true; const calls2: boolean[] = [];
    const R = new PinLayer(async (_id, on) => { calls2.push(on); if (fail) throw { code: 'internal' }; return true; }, 'linux');
    await R.set(w3, true); fail = false;
    check('PIN-layer-retry-after-read-error: the next pin is tried again and succeeds', await R.set(w3, true) === true && R.supported() && calls2.length === 2);
  }
})();

// ---- windows.setBounds, extraClasses and moveSupport through the dispatcher (API 1.29.0) -------------------------------------
const movesDone = (async () => {
  type Reply = { result?: unknown; error?: { code: string; message: string } };
  const err = (r: Reply) => r.error ? `${r.error.code}|${r.error.message}` : 'ok';
  const code = (r: Reply) => r.error?.code ?? 'ok';
  const PLUGIN = 'dev.evecyno.multiclient';
  const manifest = (id: string): ManifestV1 => ({ id, version: '1.0.0', esiCompatibilityDate: '2026-05-01' } as unknown as ManifestV1);
  const winGrant = (over: Partial<Granted> = {}) => g({ flags: { ...g().flags, windowThumbnails: true, hotkeys: true, overlays: true }, ...over });
  // A desktop at scale 1.25 (physical 2304x1350): the host converts DIP to px for cynod and reads the windows back in DIP.
  const D1: DisplayInfo = { id: 1, bounds: { x: 0, y: 0, width: 1843, height: 1080 }, workArea: { x: 0, y: 0, width: 1843, height: 1040 }, scaleFactor: 1.25, primary: true };
  const W = (id: number, kind: SnapWindow['kind'], over: Partial<SnapWindow> = {}): SnapWindow =>
    ({ id, kind, title: kind === 'client' ? `EVE - Pilot ${id}` : kind === 'login' ? 'EVE' : '', character: kind === 'client' ? `Pilot ${id}` : '', x: 100, y: 100, w: 500, h: 400, minimized: false, ...over });
  type Mode = 'obey' | 'ignore' | 'elsewhere' | 'off-by-one' | 'late';
  type Rig = ReturnType<typeof rig>;
  const rig = (o: { platform?: NodeJS.Platform; session?: WindowSession; waylandMoves?: boolean; builtIn?: boolean; mode?: Mode; hotkeys?: HotkeyBackend } = {}) => {
    const clock = { t: 1_000_000 };
    const cynod = new FakeCynod([]);
    cynod.desktop = {
      windows: [W(101, 'client'), W(102, 'client', { x: 700 }), W(103, 'login', { x: 1300 }), W(104, 'client', { minimized: true }), W(105, 'client', { x: 200, y: 600 }), { ...W(106, 'other'), extra: 'obs' } as SnapWindow],
      active: 101,
    };
    const maximized = new Set([105]);
    const failing = new Set<number>();
    const st = { mode: o.mode ?? 'obey' as Mode, reads: 0, lateAt: -1, late: [] as { id: number; x: number; y: number; w: number; h: number }[], sleeps: 0 };
    const place = (it: { id: number; x: number; y: number; w: number; h: number }) => { const w = cynod.desktop.windows.find(x => x.id === it.id); if (w) Object.assign(w, { x: it.x, y: it.y, w: it.w, h: it.h }); };
    cynod.handlers['windows.snapshot'] = () => {
      st.reads++;
      if (st.lateAt >= 0 && st.reads >= st.lateAt) { st.late.forEach(place); st.late = []; st.lateAt = -1; }
      return structuredClone(cynod.desktop);
    };
    // As cynod answers (cmd/cynod windows.setBounds): a listed other window refuses the whole call; per item gone, minimized, maximized, failed or moved.
    cynod.handlers['windows.setBounds'] = p => {
      const items = (p as { items: { id: number; x: number; y: number; w: number; h: number }[] }).items;
      if (items.some(it => cynod.desktop.windows.find(w => w.id === it.id)?.kind === 'other')) throw Object.assign(new Error('not a listed EVE window'), { code: 'not_permitted' });
      return items.map(it => {
        const w = cynod.desktop.windows.find(x => x.id === it.id);
        if (!w) return { id: it.id, moved: false, reason: 'gone' };
        if (w.minimized) return { id: it.id, moved: false, reason: 'minimized' };
        if (maximized.has(w.id)) return { id: it.id, moved: false, reason: 'maximized' };
        if (failing.has(w.id)) return { id: it.id, moved: false, reason: 'failed' };
        if (st.mode === 'obey') place(it);
        else if (st.mode === 'elsewhere') place({ ...it, x: 250, y: 125 });
        else if (st.mode === 'off-by-one') place({ ...it, x: it.x + 1, y: it.y - 1, w: it.w + 1 });
        else if (st.mode === 'late') { st.late.push(it); st.lateAt = st.reads + 2; } // the window manager is slow: the second read-back sees it
        return { id: it.id, moved: true };
      });
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h3rig-'));
    const svc = new OsServices({
      cynod, userData: dir, platform: o.platform ?? 'linux', now: () => clock.t, hotkeys: o.hotkeys,
      screen: { displays: () => [D1], toDip: (r, ds) => pxToDipLinux(r, ds ?? [D1]), fromDip: (r, ds) => dipToPxLinux(r, ds ?? [D1]), onChange: () => undefined },
      session: o.session ?? { type: 'x11', xDisplay: true }, sleep: async () => { st.sleeps++; },
      ...(o.waylandMoves === undefined ? {} : { waylandMoves: o.waylandMoves }),
    });
    const dp = new Dispatcher({ now: () => clock.t });
    registerOsMethods(dp, svc, id => (o.builtIn ?? true) && id === PLUGIN);
    let n = 0;
    const ctx = (over: Partial<CallCtx> = {}): CallCtx => ({ manifest: manifest(PLUGIN), granted: winGrant(), cynod, page: { key: 'main' }, emit: () => undefined, ...over });
    const call = (c: CallCtx, method: string, params?: unknown): Promise<Reply> => { clock.t += 20; return dp.dispatch(c, { id: ++n, method, params }); };
    const moves = () => cynod.calls.filter(x => x.method === 'windows.setBounds');
    return { clock, cynod, svc, st, maximized, failing, ctx, call, moves, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
  };
  // DIP on the 1.25 display: 101 sits at px (100,100,500,400) = DIP (80,80,400,320).
  const target = (id: number, x = 400, y = 300, width = 640, height = 360) => ({ id, bounds: { x, y, width, height } });
  const results = (r: Reply) => (r.result ?? []) as WindowBoundsResult[];
  const okAt = (r: WindowBoundsResult | undefined, b: Rect) => r?.ok === true && j(r.bounds) === j(b);
  const press = (t: Rig, main = true) => t.svc.pagePress(PLUGIN, main);

  // No act at all, a thumbnail press (the store thumbnail presses grant: os.credits), an overlay-page press: none of them pays for a move.
  {
    const t = rig();
    const none = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101)] });
    check('MV-no-gesture: without a main-page or hotkey press the call is not_permitted and asks cynod nothing', err(none) === 'not_permitted|no user gesture' && t.cynod.calls.length === 0, err(none));
    t.svc.credits.grant(PLUGIN); // what ThumbnailManager.pointer grants for a slot press (os.ts wires it `credits: this.credits`)
    const thumb = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101)] });
    check('MV-thumbnail-credit-refused: a thumbnail press earns a focus credit, not a move credit', err(thumb) === 'not_permitted|no user gesture' && t.moves().length === 0 && t.svc.credits.has(PLUGIN), err(thumb));
    press(t, false);
    const ovl = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101)] });
    check('MV-overlay-press-no-move-credit: a press in an overlay page earns a focus credit only (no main, no move credit)',
      err(ovl) === 'not_permitted|no user gesture' && t.svc.credits.has(PLUGIN) && !t.svc.mainCredits.has(PLUGIN) && !t.svc.moveCredits.has(PLUGIN) && t.moves().length === 0, err(ovl));
    press(t);
    const fromOverlay = await t.call(t.ctx({ page: { key: 'overlay:1', overlayId: 1 } }), 'windows.setBounds', { items: [target(101)] });
    check('MV-overlay-page-call: a call from an overlay page is not_permitted, sends nothing and keeps the act',
      err(fromOverlay) === 'not_permitted|window moves belong to the main page' && t.moves().length === 0 && t.svc.moveCredits.has(PLUGIN), err(fromOverlay));
    t.done();
  }

  // A main-page press pays for exactly one call, whatever the number of items; the windows are where the host read them back.
  {
    const t = rig();
    press(t);
    const r = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101), target(103, 1000, 300, 640, 360)] });
    const sent = t.moves()[0]?.params as { items: unknown[]; extra: string[] } | undefined;
    check('MV-main-page-credit: a main-page press moves the listed windows; cynod gets physical px (DIP x 1.25) and the extra classes',
      okAt(results(r)[0], { x: 400, y: 300, width: 640, height: 360 }) && okAt(results(r)[1], { x: 1000, y: 300, width: 640, height: 360 }) && results(r).length === 2 &&
      j(sent) === j({ items: [{ id: 101, x: 500, y: 375, w: 800, h: 450 }, { id: 103, x: 1250, y: 375, w: 800, h: 450 }], extra: [] }), `${err(r)} ${j(r.result)} ${j(sent)}`);
    const again = await t.call(t.ctx(), 'windows.setBounds', { items: [target(102)] });
    check('MV-one-act-one-call: the second call of the same press is not_permitted', err(again) === 'not_permitted|no user gesture' && t.moves().length === 1, err(again));
    t.done();
  }

  // A press of one of the plugin's hotkeys pays too (HotkeyService grants the move credit it gets from OsServices); Windows path, WM_HOTKEY.
  {
    let fire: (id: number) => void = () => undefined;
    const winIds: number[] = [];
    const be: HotkeyBackend = {
      x11Register: () => false, x11Unregister: () => undefined, keyDown: () => Promise.resolve(false),
      portalBind: () => Promise.reject(coded('unavailable', 'no portal')), portalUnbind: () => Promise.resolve(),
      keypadGrabs: () => Promise.reject(coded('unavailable', 'no keypad')), onKeypad: () => undefined, onPortal: () => undefined, onSidecarStarted: () => undefined,
      win32Register: id => { winIds.push(id); return { ok: true }; }, win32Unregister: () => undefined, onWin32: f => { fire = f; },
    };
    const t = rig({ platform: 'win32', hotkeys: be });
    const reg = await t.svc.hotkeys.register(PLUGIN, () => undefined, [{ id: 'restore', chord: 'Control+F9' }]);
    const before = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101)] });
    fire(winIds[0]);
    const r = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101)] });
    check('MV-hotkey-credit: a delivered hotkey press grants the move credit (os.ts wires it into HotkeyService); the call then moves the window',
      reg[0]?.ok === true && err(before) === 'not_permitted|no user gesture' && results(r)[0]?.ok === true && t.moves().length === 1, `${j(reg)} ${err(before)} ${err(r)} ${j(r.result)}`);
    t.done();
  }

  // Only the built-in plugins move windows in 1.29.0 (the `db` pattern); the act is kept.
  {
    const t = rig({ builtIn: false });
    press(t);
    const r = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101)] });
    check('MV-not-built-in: a plugin that is not built in is not_permitted, sends nothing and keeps the act',
      err(r) === 'not_permitted|window moves are for built-in plugins' && t.cynod.calls.length === 0 && t.svc.moveCredits.has(PLUGIN), err(r));
    t.done();
  }

  // The whole call fails, before any move and with the act kept, for a listed other window or an id given twice.
  {
    const t = rig();
    press(t);
    const other = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101), target(106)] });
    check('MV-other-window-fails-call: a listed other window among the items is not_permitted; nothing moves and the act is kept',
      err(other) === 'not_permitted|only EVE windows can be moved' && t.moves().length === 0 && t.svc.moveCredits.has(PLUGIN), err(other));
    const twice = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101), target(101, 10, 10, 100, 100)] });
    check('MV-repeated-id: an id given twice is bad_params, before any work', code(twice) === 'bad_params' && t.moves().length === 0 && t.svc.moveCredits.has(PLUGIN), err(twice));
    const huge = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101, 0, 0, 30000, 300)] });
    check('MV-out-of-range: a rectangle beyond the 16-bit range in px is bad_params; nothing moves and the act is kept',
      code(huge) === 'bad_params' && t.moves().length === 0 && t.svc.moveCredits.has(PLUGIN), err(huge));
    t.done();
  }

  // One window's outcome never fails the call: an unlisted id is gone, a rectangle on no display is off_display, a minimized or maximized window is skipped,
  // a system refusal is refused, and the others still move. Items keep their order.
  {
    const t = rig();
    t.failing.add(102);
    press(t);
    const r = await t.call(t.ctx(), 'windows.setBounds', { items: [target(999), target(103, 5000, 5000, 640, 360), target(101), target(104), target(105), target(102)] });
    const rs = results(r);
    const sent = (t.moves()[0]?.params as { items: { id: number }[] } | undefined)?.items.map(x => x.id);
    check('MV-per-item: gone, off_display, ok, minimized, maximized and refused in the items\' order; only listed windows on a display reach cynod',
      j(rs.map(x => x.ok ? 'ok' : x.reason)) === j(['gone', 'off_display', 'ok', 'minimized', 'maximized', 'refused']) && j(rs.map(x => x.id)) === j([999, 103, 101, 104, 105, 102]) &&
      okAt(rs[2], { x: 400, y: 300, width: 640, height: 360 }) && j(sent) === j([101, 104, 105, 102]), `${err(r)} ${j(rs)} ${j(sent)}`);
    t.done();
  }

  // The read-back (fresh snapshots after ~150 ms, at most 3 reads, compared in DIP).
  {
    const t = rig({ mode: 'ignore' });
    press(t);
    const reads0 = t.st.reads;
    const r = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101)] });
    check('MV-refused: a window the system does not move is refused after three reads',
      results(r)[0]?.ok === false && (results(r)[0] as { reason: string }).reason === 'refused' && t.st.reads - reads0 === 4 && t.st.sleeps === 3, `${j(r.result)} reads ${t.st.reads - reads0} sleeps ${t.st.sleeps}`);
    press(t);
    const at = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101, 80, 80, 400, 320)] });
    check('MV-already-at-target: a window already where it was asked to go is ok with its bounds', okAt(results(at)[0], { x: 80, y: 80, width: 400, height: 320 }), j(at.result));
    t.done();
  }
  {
    const t = rig({ mode: 'elsewhere' });
    press(t);
    const r = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101)] });
    check('MV-moved-elsewhere: a window the desktop put elsewhere is ok with the bounds it has (DIP 200,100)', okAt(results(r)[0], { x: 200, y: 100, width: 640, height: 360 }), j(r.result));
    t.done();
  }
  {
    const t = rig({ mode: 'off-by-one' });
    press(t);
    const r = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101, 401, 301, 641, 361)] });
    check('MV-rounding: a window a pixel off its target (the DIP-px rounding) is ok', results(r)[0]?.ok === true && t.st.sleeps === 1, `${j(r.result)} sleeps ${t.st.sleeps}`);
    t.done();
  }
  {
    const t = rig({ mode: 'late' });
    press(t);
    const r = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101)] });
    check('MV-slow-window-manager: a window that gets there by the second read is ok, not refused', okAt(results(r)[0], { x: 400, y: 300, width: 640, height: 360 }), j(r.result));
    t.done();
  }

  // Wayland: the session rule decides, WAYLAND_XWAYLAND_MOVE decides what a Wayland session does (decided 2026-11-18). With the switch off the call is
  // unavailable, sends nothing and keeps the act.
  {
    const on = rig({ session: { type: 'wayland', xDisplay: true }, waylandMoves: true });
    press(on);
    const ms = await on.call(on.ctx(), 'windows.moveSupport');
    const r = await on.call(on.ctx(), 'windows.setBounds', { items: [target(101)] });
    check('MV-wayland-on: a Wayland session with XWayland moves on is supported and the call moves the window', j(ms.result) === j({ supported: true }) && results(r)[0]?.ok === true && on.moves().length === 1, `${j(ms.result)} ${err(r)}`);
    on.done();
    const off = rig({ session: { type: 'wayland', xDisplay: true }, waylandMoves: false });
    press(off);
    const ms2 = await off.call(off.ctx(), 'windows.moveSupport');
    const r2 = await off.call(off.ctx(), 'windows.setBounds', { items: [target(101)] });
    check('MV-wayland-off: with the switch off a Wayland session says wayland, the call is unavailable, nothing is asked of cynod and the act is kept',
      j(ms2.result) === j({ supported: false, why: 'wayland' }) && code(r2) === 'unavailable' && off.cynod.calls.length === 0 && off.svc.moveCredits.has(PLUGIN), `${j(ms2.result)} ${err(r2)}`);
    off.done();
    const product = rig({ session: { type: 'wayland', xDisplay: true } });
    const ms3 = await product.call(product.ctx(), 'windows.moveSupport');
    check('MV-wayland-default: without the test switch a Wayland session follows WAYLAND_XWAYLAND_MOVE', j(ms3.result) === j(moveSupportFor('linux', { type: 'wayland', xDisplay: true }, WAYLAND_XWAYLAND_MOVE)), j(ms3.result));
    product.done();
    const mac = rig({ platform: 'darwin' });
    press(mac);
    const r3 = await mac.call(mac.ctx(), 'windows.setBounds', { items: [target(101)] });
    check('MV-platform: macOS says platform and the call is unavailable with the act kept', code(r3) === 'unavailable' && mac.moves().length === 0 && mac.svc.moveCredits.has(PLUGIN), err(r3));
    mac.done();
  }

  // The plugin's own window closing (Alt+F4 is a key press on that page) and its main page going take the move credit with them.
  {
    const t = rig();
    press(t);
    t.svc.forgetPresses(PLUGIN);
    const r = await t.call(t.ctx(), 'windows.setBounds', { items: [target(101)] });
    check('MV-forget-presses: forgetPresses leaves no move credit (Alt+F4 on the plugin window)', !t.svc.moveCredits.has(PLUGIN) && err(r) === 'not_permitted|no user gesture' && t.moves().length === 0, err(r));
    press(t);
    t.svc.resetPlugin(PLUGIN);
    check('MV-reset-plugin: resetPlugin leaves no move credit', !t.svc.moveCredits.has(PLUGIN));
    t.done();
  }

  // extraClasses: the user's list for a plugin that cannot send out (a copy), not_permitted for one that can.
  {
    const t = rig();
    t.svc.settings.set({ extraWindowClasses: ['obs', 'Discord'] });
    const quiet = await t.call(t.ctx(), 'windows.extraClasses');
    const net = await t.call(t.ctx({ granted: winGrant({ network: ['https://x.example'] }) }), 'windows.extraClasses');
    const listed = await t.call(t.ctx(), 'windows.list');
    const obs = (listed.result as { id: number; windowClass?: string }[]).find(w => w.id === 106);
    const netList = await t.call(t.ctx({ granted: winGrant({ network: ['https://x.example'] }) }), 'windows.list');
    check('MV-extra-classes: the user\'s classes in order for a plugin that cannot send out; not_permitted for one that can; list() carries windowClass the same way',
      j(quiet.result) === j(['obs', 'Discord']) && err(net) === 'not_permitted|window classes go only to a plugin that cannot send data out' &&
      obs?.windowClass === 'obs' && !j(netList.result).includes('windowClass'), `${j(quiet.result)} ${err(net)} ${j(obs)}`);
    t.done();
  }
})();

void Promise.all([pinDone, wvClientDone, movesDone]).then(() => {
  check('NO-NAMES-IN-OUTPUT', nameLeaks().length === 0, nameLeaks().join(' | '));
  suite.end();
});
