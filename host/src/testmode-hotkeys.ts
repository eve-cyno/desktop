// --test=ui-hotkeys (test builds only): Settings > Hotkeys and thumbnails through the real host calls and the real
// main page. The hotkey backend, the tray watcher and the portal's dialog are test seams (a headless run never reaches the session bus or the
// X server's grabs); the plugin is the multiclient fixture, whose hotkeys and saved thumbnail spots the test registers itself. Nothing here prints
// a name or an id. The hotkey path, the desktop portal and the no-tray hint are Linux only: on Windows those checks print SKIP with the
// reason, and the Windows variants (`*-win32`) assert what the Windows page shows instead.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app, screen } from 'electron';
import type { Rect } from '@eve-cyno/plugin-api';
import { loaded, page, reporter, until, booted, clearWindowSpots, click, cursorJs, cursorOk, pressEarly, early, CONFIRM_ARMED_MS, FIXTURE, type CursorReport } from './testmode-ui';
import type { StartProduct } from './testmode-tray';
import { allowAll, copyPlugin, done } from './testmodes';
import { coded } from './errors';
import { keysym, vk } from './chords';
import { OsSettings, OS_DEFAULTS } from './ossettings';
import { ScriptedPrompter, ensureGrant } from './grants';
import type { HotkeyBackend } from './hotkeys';
import type { HotkeysView, OsView } from '../shared/hostui';

const onPrimary = <T extends { x: number; y: number }>(b: T): T => { const wa = screen.getPrimaryDisplay().workArea; return { ...b, x: wa.x + b.x, y: wa.y + b.y }; }; // spots on the primary display, not the empty corner of a multi-monitor desktop
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const MC = 'dev.evecyno.test.multiclient';
const MC_DIR = path.join(__dirname, '..', 'test', 'fixtures', 'plugins', MC);
const RM = 'dev.evecyno.test.ovrm';
const AUTO_TEXT = 'Auto grabs each hotkey directly and puts one on the desktop portal only when its grab fails to register. A hotkey that registers but never fires is not detected: choose Portal to fix it, and every hotkey goes through the portal.';
const PORTAL_TEXT = 'Every hotkey goes through the desktop portal. Use this when a hotkey registers but never fires; Auto cannot detect that.';
const NO_TRAY = 'No tray on this desktop (no StatusNotifierItem host): the icon is invisible, so closing hides EVE-Cyno. Start EVE-Cyno again to bring it back.';
const CFM = 'Forget the saved position and size and return to the default arrangement.';
const OTHER_APP = 'Taken by another app. EVE-Cyno did not take it over: choose another chord.';
const NOT_A_CHORD = 'The system refused it: not a valid chord.';
/** The platform the product runs on (main.ts and the hotkey host read `process.platform` too). */
const WIN = process.platform === 'win32';
const LINUX_ONLY_TRAY = 'Linux only (R14: the no-tray hint follows cynod\'s StatusNotifierItem probe; Windows always has a notification area)';
const LINUX_ONLY_PATH = 'Linux only (R14: the hotkey path and the desktop portal exist on Linux only)';
const skip = (name: string, why: string): void => console.log(`SKIP ${name}: ${why}`);

/**
 * A fake system. A chord with F10 is taken by another app: the x11 grab is refused, and on Windows RegisterHotKey fails with 1409
 * (ERROR_HOTKEY_ALREADY_REGISTERED). The key F14 is not on the X keyboard; Windows has the virtual key VK_F14, so RegisterHotKey takes it there (the
 * real call does too). The portal accepts every chord without a trigger.
 */
export function fakeBackend(): HotkeyBackend {
  const noKey = keysym('F14');
  return {
    x11Register: accel => !accel.includes('F10'),
    x11Unregister: () => {},
    keyDown: ks => (ks === noKey ? Promise.reject(coded('bad_params', 'no such key')) : Promise.resolve(false)),
    portalBind: l => Promise.resolve(l.map(x => ({ id: x.id, trigger: '' }))),
    portalUnbind: () => Promise.resolve(),
    keypadGrabs: l => Promise.resolve(l.map(x => ({ id: x.id, ok: true }))),
    onKeypad: () => {},
    onPortal: () => {}, onSidecarStarted: () => {},
    win32Register: (_id, _mods, key) => (key === vk('F10') ? { ok: false, error: 1409 } : { ok: true }), win32Unregister: () => {}, onWin32: () => {},
  };
}

export async function runUiHotkeysTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 240_000);
  try {
    clearWindowSpots();
    const uiDst = copyPlugin(FIXTURE, 'dev.evecyno.test.ui');
    const mcDst = copyPlugin(MC_DIR, MC);
    let tray = false;
    // The Windows checks count RegisterHotKey calls: a re-placement of the chords shows as a new call (the refused one is tried again).
    const backend = fakeBackend();
    let win32Calls = 0;
    const win32Register = backend.win32Register;
    backend.win32Register = (id, mods, key) => { win32Calls++; return win32Register(id, mods, key); };
    const opts: Parameters<StartProduct>[0] = {
      hidden: false, dirs: [path.dirname(uiDst), path.dirname(mcDst)], prompter: allowAll(),
      hotkeyBackend: backend, trayWatcher: async () => tray, portalConfigure: async () => { portalCalls++; return true; },
    };
    let portalCalls = 0;
    const h = await start(opts);
    const host = h.host;
    const J = JSON.stringify;
    const q = <T>(js: string) => page<T>(h, js);
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
    const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
    const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
    const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
    const call = <T>(m: string, p: unknown = {}) => q<{ ok: boolean; v: T; code?: string }>(`window.evecyno.call(${J(m)}, ${J(p)}).then(v => ({ ok: true, v }), e => ({ ok: false, code: e.code }))`);
    check('UI-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    host.os.settings.set({ ...OS_DEFAULTS, extraWindowClasses: [] }); // the test profile outlives a run
    const sizeTo = async (w: number, mode: string): Promise<boolean> => {
      h.main()!.setBounds({ ...h.main()!.getBounds(), width: w, height: 760 });
      return until(5_000, async () => (await q<string | undefined>(`document.querySelector('.win').dataset.mode`)) === mode);
    };
    await sizeTo(1280, 'g3');

    // ---- the fixture: five scripted bindings, and saved thumbnail spots -------------------------------------------------------------------
    check('UI-hk-fixture-grants', host.registry.list().some(e => e.id === MC) && host.grants.get(MC)?.granted.flags.overlays === true);
    host.os.settings.set({ hotkeyPath: 'x11' }); // an old file's value: a refused grab or a missing key is then not moved to the portal (the page cannot set it)
    const reg = await host.os.hotkeys.register(MC, () => undefined, [
      { id: 'alpha', chord: 'Control+Shift+F9', label: 'Cycle group Alpha' },
      { id: 'beta', chord: 'Control+Alt+F10', label: 'Cycle group Beta' },
      { id: 'gamma', chord: 'Control+Shift+F9', label: 'Cycle group Gamma' }, // the same chord as Alpha in one call: taken by its own plugin
      { id: 'delta', chord: 'Control+F14', label: 'Cycle group Delta' },
      { id: 'eps', chord: 'Control+Shift', label: 'Cycle group Epsilon' },
    ]);
    // Linux (the x11 path): only alpha is held. Windows (one path, win32): beta is refused (1409) and delta registers, because no_key is a
    // state of the X keyboard; gamma (taken) and epsilon (not a chord) are refused before any system call on both.
    check('UI-hk-fixture-bindings', WIN
      ? reg.length === 5 && J(reg.map(r => r.ok)) === J([true, false, false, true, false]) && reg[0].path === 'win32' && reg[3].path === 'win32'
      : reg.length === 5 && reg[0].ok === true && reg.slice(1).every(r => r.ok === false), J(reg));
    const ovm = host.os.overlays;
    const spot = (key: string, y: number): Promise<void> => (async () => {
      const bounds: Rect = onPrimary({ x: 1610, y, width: 412, height: 232 });
      const o = await ovm.create(MC, { type: 'thumb', key, bounds });
      await ovm.setBounds(MC, [{ id: o.id, bounds }]);
    })();
    // A leftover of an earlier mode (the gate's multiclient step saves a host-keyed spot for this plugin in the shared test profile): forgotten first.
    await spot('stray', 540);
    ovm.closeAll(MC);
    ovm.forgetSaved(MC);
    await spot('k1', 40);
    await spot('k2', 290);
    ovm.closeAll(MC); // the spots are saved with the plugin's store
    check('UI-hk-fixture-spots', ovm.savedLayout(MC).length === 2, J(ovm.savedLayout(MC)));

    const openPage = async (): Promise<boolean> => (await click(h, '.rail .ri.host[title="Settings"]')) && (await until(5_000, () => exists('.snav .si[data-page="hotkeys"]')))
      && (await click(h, '.snav .si[data-page="hotkeys"]')) && (await until(5_000, () => exists('.spage .slab .tog')));
    const backAndForth = async (): Promise<boolean> => (await click(h, '.snav .si[data-page="characters"]')) && (await until(5_000, async () => (await text1('.snav .si.on')) === 'Characters')) && (await click(h, '.snav .si[data-page="hotkeys"]')) && (await until(5_000, () => exists('.spage .slab .tog')));
    const slabOf = (h4: string) => `[...document.querySelectorAll('.spage .slab')].find(s => s.querySelector('h4')?.textContent.trim().startsWith(${J(h4)}))`;
    const inSlab = <T>(h4: string, expr: string) => q<T>(`(() => { const s = ${slabOf(h4)}; return s ? (${expr}) : null; })()`);
    const pathBox = (expr: string) => inSlab<string>('Hotkey path', expr);
    const osFile = path.join(app.getPath('userData'), 'os-settings.json');
    const persisted = () => { const s = new OsSettings(osFile); s.load(); return s.get(); };

    check('UI-hk-open', await openPage() && (await text1('.snav .si.on')) === 'Hotkeys and thumbnails' && (await text1('.spage h1')) === 'Hotkeys and thumbnails'
      && (await text1('.spage > p')) === 'Host-wide parts; plugins add their own rows.');

    // ---- app behaviour --------------------------------------------------------------------------------------------------------------------------
    const togs = () => q<string>(`[...document.querySelectorAll('.spage .slab:first-child .tog, .spage .g2c > .slab:first-child .tog')].map(t => t.classList.contains('on')).join()`);
    check('UI-hk-behaviour', (await togs()) === 'true,false' && (await inSlab<string>('App behaviour', `[...s.querySelectorAll('.hr .gr b')].map(b => b.textContent).join('|')`)) === 'Close to tray|Start hidden'
      && (await inSlab<string>('App behaviour', `s.querySelectorAll('.hr .sub')[1].textContent`)) === 'Starts without a main window; open it from the tray or by starting EVE-Cyno again');
    check('UI-hk-behaviour-click', await inSlab<boolean>('App behaviour', `(s.querySelector('.tog').click(), true)`) && await until(3_000, async () => host.os.settings.get().closeToTray === false && (await togs()) === 'false,false')
      && persisted().closeToTray === false, J(persisted()));
    if (WIN) skip('UI-hk-no-tray-needs-close-to-tray', LINUX_ONLY_TRAY);
    else check('UI-hk-no-tray-needs-close-to-tray', (await inSlab<number>('App behaviour', `s.querySelectorAll('.stl').length`)) === 0); // with Close to tray off, closing quits: no hint
    await h.mainWindow.hostView()!.webContents.reload();
    check('UI-hk-behaviour-reload', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)) && await openPage() && await until(3_000, async () => (await togs()) === 'false,false'));
    check('UI-hk-behaviour-start-hidden', await inSlab<boolean>('App behaviour', `(s.querySelectorAll('.tog')[1].click(), true)`) && await until(3_000, async () => host.os.settings.get().startHidden === true && persisted().startHidden === true));
    await inSlab<boolean>('App behaviour', `(s.querySelectorAll('.tog')[1].click(), true)`);
    await inSlab<boolean>('App behaviour', `(s.querySelector('.tog').click(), true)`);
    check('UI-hk-behaviour-restored', await until(3_000, async () => (await togs()) === 'true,false' && persisted().closeToTray === true && persisted().startHidden === false));

    // ---- no tray ----------------------------------------------------------------------------------------------------------------------------------
    if (WIN) {
      for (const n of ['UI-hk-no-tray', 'UI-hk-tray-present', 'UI-hk-tray-gone-again']) skip(n, LINUX_ONLY_TRAY);
      // Windows: the host never asks the tray watcher (its view says unknown), so even a watcher that reports no tray leaves App behaviour without a hint.
      const hint = () => inSlab<number>('App behaviour', `s.querySelectorAll('.stl').length`);
      const ov = (await call<OsView>('os.get')).v;
      const first = await hint();
      check('UI-hk-no-tray-hint-win32', !tray && ov.platform === 'win32' && ov.trayVisible === null && first === 0 && await backAndForth() && (await hint()) === 0,
        J({ platform: ov.platform, trayVisible: ov.trayVisible, hint: first }));
    } else {
      check('UI-hk-no-tray', (await count('.spage .stl.warn')) >= 1 && (await inSlab<string>('App behaviour', `s.querySelector('.stl.warn')?.textContent.trim()`)) === NO_TRAY, await inSlab<string>('App behaviour', `s.querySelector('.stl.warn')?.textContent.trim() ?? ''`));
      tray = true;
      check('UI-hk-tray-present', await backAndForth() && await until(5_000, async () => (await inSlab<number>('App behaviour', `s.querySelectorAll('.stl').length`)) === 0));
      tray = false;
      await backAndForth();
      check('UI-hk-tray-gone-again', await until(5_000, async () => (await inSlab<number>('App behaviour', `s.querySelectorAll('.stl.warn').length`)) === 1));
    }

    // ---- host-wide row ---------------------------------------------------------------------------------------------------------------------------------
    check('UI-hk-host-row', (await inSlab<number>('Host-wide hotkeys', `s.querySelectorAll('.hr').length`)) === 1 && (await inSlab<string>('Host-wide hotkeys', `s.querySelector('.hr .gr b').textContent`)) === 'Search or run command'
      && (await inSlab<string>('Host-wide hotkeys', `[...s.querySelectorAll('.hr .kbd')].map(k => k.textContent).join(' ')`)) === 'Ctrl K' && (await inSlab<boolean>('Host-wide hotkeys', `!!s.querySelector('.hr .hk-ok')`)));

    // ---- the five states -------------------------------------------------------------------------------------------------------------------------------
    const plug = `.spage .slab[data-plugin="${MC}"]`;
    const rows = await q<{ state: string; label: string; line: string; x: boolean; ok: boolean; keys: string }[]>(`[...document.querySelectorAll(${J(plug + ' .hr')})].map(r => ({ state: r.dataset.state, label: r.querySelector('.gr b').textContent, line: r.querySelector('.gr .stl')?.textContent.trim() ?? '', x: !!r.querySelector('.kbdrow.x'), ok: !!r.querySelector('.hk-ok'), keys: [...r.querySelectorAll('.kbd')].map(k => k.textContent).join('+') }))`);
    // Windows: delta (Ctrl+F14) works (see UI-hk-fixture-bindings), so four rows differ from working on Linux and three on Windows.
    check('UI-hk-states', WIN
      ? rows.length === 5 && J(rows.map(r => r.state)) === J(['working', 'other_app', 'taken', 'working', 'invalid'])
        && [0, 3].every(i => rows[i].ok && !rows[i].x && rows[i].line === '') && [1, 2, 4].every(i => rows[i].x && !rows[i].ok)
        && rows[0].keys === 'Ctrl+Shift+F9' && rows[3].keys === 'Ctrl+F14' && rows[1].line === OTHER_APP && rows[4].line === NOT_A_CHORD
      : rows.length === 5 && J(rows.map(r => r.state)) === J(['working', 'other_app', 'taken', 'no_key', 'invalid'])
      && rows[0].ok && !rows[0].x && rows[0].line === '' && rows.slice(1).every(r => r.x && !r.ok) && rows[0].keys === 'Ctrl+Shift+F9'
      && rows[1].line === OTHER_APP
      && rows[3].line === 'The system refused it: this keyboard has no F14.' && rows[4].line === NOT_A_CHORD, J(rows));
    check('UI-hk-taken-names-the-other-binding', rows[2]?.line === 'Cycle group Alpha already uses it.', rows[2]?.line);
    check('UI-hk-plugin-head', (await text1(plug + ' h4')) === 'Contributed by Multiclient test' && (await texts(plug + ' .hr .gr b')).join('|') === 'Cycle group Alpha|Cycle group Beta|Cycle group Gamma|Cycle group Delta|Cycle group Epsilon');
    check('UI-hk-change-hidden', (await q<boolean>(`(() => { const b = [...document.querySelectorAll('.spage .hr .btn')].filter(x => x.textContent.trim() === 'Change'); return b.length >= 6 && b.every(x => x.hidden); })()`)));
    check('UI-hk-defaults-hidden', await inSlab<boolean>('Thumbnail windows, host defaults', `s.hidden === true`) === true);

    // ---- hotkey path ------------------------------------------------------------------------------------------------------------------------------
    const hkv = async (): Promise<HotkeysView> => (await call<HotkeysView>('hotkeys.list')).v;
    if (WIN) {
      for (const n of ['UI-hk-path', 'UI-hk-path-portal', 'UI-hk-path-portal-counts', 'UI-hk-portal-trigger', 'UI-hk-portal-trigger-refused',
        'UI-hk-portal-trigger-refused-clears', 'UI-hk-portal-trigger-hidden', 'UI-hk-path-auto']) skip(n, LINUX_ONLY_PATH);
      // Windows has one path (win32): the page draws no path slab, no Auto/Portal switch and no portal row or trigger, and every working chord is direct.
      // Positive first: the open page is still Hotkeys and thumbnails with the plugin's five rows (a page that went elsewhere has no path slab either).
      const onPage = async (): Promise<boolean> => (await text1('.snav .si.on')) === 'Hotkeys and thumbnails' && (await count(plug + ' .hr[data-state]')) === 5;
      const noPath = async (): Promise<boolean> => await onPage() && !(await q<boolean>(`!!${slabOf('Hotkey path')}`)) && !(await exists('.spage .seg2')) && !(await exists('.spage [data-path]'))
        && !(await exists('.spage .hr[data-state^="portal"]')) && !(await exists(`.spage .hr .gr .btn`));
      const w0 = await hkv();
      check('UI-hk-path-absent-win32', await noPath() && w0.direct === 2 && w0.portal === 0, J({ direct: w0.direct, portal: w0.portal }));
      // A stored Portal (an old settings file, or a profile copied from Linux) changes nothing on Windows: the chords stay on win32 and the page stays the same.
      const statesNow = () => q<string>(`[...document.querySelectorAll(${J(plug + ' .hr')})].map(r => r.dataset.state).join()`);
      const hostStates = async (): Promise<string> => (await hkv()).rows.filter(r => r.pluginId === MC).map(r => r.state).join();
      const before = await statesNow();
      const calls0 = win32Calls;
      await q(`(document.querySelector('.spage .slab').dataset.probe = '1', true)`); // a redraw replaces the slabs: the mark goes with them
      host.os.settings.set({ hotkeyPath: 'portal' });
      // Settled: the chords were placed again (a new RegisterHotKey call), the page redrew, and it shows what the host now reports.
      const settled = await until(5_000, async () => win32Calls > calls0 && !(await exists('.spage .slab[data-probe]')) && await onPage() && (await statesNow()) === (await hostStates()));
      const w1 = await hkv();
      check('UI-hk-path-portal-ignored-win32', settled && host.os.settings.get().hotkeyPath === 'portal' && w1.direct === 2 && w1.portal === 0 && await noPath() && (await statesNow()) === before,
        J({ settled, calls: win32Calls - calls0, direct: w1.direct, portal: w1.portal, states: await statesNow() }));
      host.os.settings.set({ hotkeyPath: 'auto' });
    } else {
      host.os.settings.set({ hotkeyPath: 'auto' });
      await until(5_000, async () => (await pathBox(`s.querySelector('.seg2 span.on')?.textContent ?? ''`)) === 'Auto');
      const v0 = await hkv();
      check('UI-hk-path', (await pathBox(`s.querySelector('.seg2 span.on').textContent`)) === 'Auto' && (await pathBox(`s.querySelectorAll('.hr .gr')[0].textContent`)) === AUTO_TEXT
        && (await pathBox(`s.querySelector('.tag').textContent`)) === 'Linux'
        && (await pathBox(`s.querySelectorAll('.hr .gr')[1].textContent`)) === `Now: ${v0.direct} ${v0.direct === 1 ? 'hotkey' : 'hotkeys'} grabbed directly, ${v0.portal} on the portal.`, await pathBox(`s.querySelectorAll('.hr .gr')[1].textContent`));
      check('UI-hk-path-portal', await pathBox(`(s.querySelectorAll('.seg2 span')[1].click(), 'ok')`) === 'ok' && await until(5_000, async () => host.os.settings.get().hotkeyPath === 'portal' && (await pathBox(`s.querySelector('.seg2 span.on')?.textContent ?? ''`)) === 'Portal')
        && await until(5_000, async () => (await pathBox(`s.querySelectorAll('.hr .gr')[0].textContent`)) === PORTAL_TEXT), await pathBox(`s.querySelectorAll('.hr .gr')[1].textContent`));
      const vp = await hkv();
      check('UI-hk-path-portal-counts', await until(5_000, async () => (await pathBox(`s.querySelectorAll('.hr .gr')[1].textContent`)) === `Now: ${(await hkv()).portal} ${(await hkv()).portal === 1 ? 'hotkey' : 'hotkeys'} on the portal, of at most 32.`) && vp.portal > 0, await pathBox(`s.querySelectorAll('.hr .gr')[1].textContent`));

      // ---- the portal's dialog (rows are now on the portal with no trigger) -------------------------------------------------------------------------------
      const trigger = `.spage .hr .gr .btn`;
      check('UI-hk-portal-trigger', await until(5_000, () => exists(trigger)) && (await q<boolean>(`document.querySelector(${J(trigger)}).hidden === false`)) && (await text1(trigger)) === 'Set trigger in system settings'
        && (await click(h, trigger)) && await until(3_000, () => Promise.resolve(portalCalls === 1)), String(portalCalls));
      // A portal that does not open its dialog says so under the button, until the next press
      const portalOk = opts.portalConfigure;
      opts.portalConfigure = async () => { portalCalls++; return false; };
      const triggerErr = '.spage .hr .gr .err';
      check('UI-hk-portal-trigger-refused', (await click(h, trigger)) && await until(3_000, async () => portalCalls === 2 && (await text1(triggerErr)) === 'The system settings did not open. Try again.') && (await count(triggerErr)) === 1,
        `${portalCalls} ${await text1(triggerErr)}`);
      opts.portalConfigure = portalOk;
      check('UI-hk-portal-trigger-refused-clears', (await click(h, trigger)) && await until(3_000, async () => portalCalls === 3 && (await count(triggerErr)) === 0), String(portalCalls));
      const seam = opts.portalConfigure;
      opts.portalConfigure = undefined; // no portal dialog on this desktop
      check('UI-hk-portal-trigger-hidden', await backAndForth() && await until(5_000, async () => (await count(trigger)) >= 1 && (await q<boolean>(`[...document.querySelectorAll(${J(trigger)})].every(b => b.hidden)`))));
      opts.portalConfigure = seam;
      check('UI-hk-path-auto', await inSlab<string>('Hotkey path', `(s.querySelectorAll('.seg2 span')[0].click(), 'ok')`) === 'ok' && await until(5_000, async () => host.os.settings.get().hotkeyPath === 'auto' && (await pathBox(`s.querySelector('.seg2 span.on')?.textContent ?? ''`)) === 'Auto'));
    }

    // ---- window classes ---------------------------------------------------------------------------------------------------------------------------------
    const addClass = (v: string) => q<boolean>(`(() => { const i = document.querySelector('.spage input[data-focus="class-input"]'); i.value = ${J(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.spage [data-focus="class-add"]').click(); return true; })()`);
    const errLine = () => text1('.spage .err');
    const rowsOf = () => texts('.spage .cls:not(.none)');
    check('UI-hk-classes-empty', (await text1('.spage .cls.none')) === 'No extra classes' && (await rowsOf()).length === 0);
    check('UI-hk-classes-placeholder', (await q<string>(`document.querySelector('.spage input[data-focus="class-input"]').placeholder`)) === 'Window class, for example eve-singularity');
    check('UI-hk-classes-order', await addClass('order-one') && await until(3_000, async () => (await count('.spage .cls:not(.none)')) === 1) && await q<boolean>(`(() => { const r = document.querySelector('.spage .cls:not(.none)'); return r.firstChild.nodeType === 3 && r.firstChild.textContent === 'order-one' && r.firstElementChild.classList.contains('ib') && r.childNodes.length === 2; })()`));
    host.os.settings.set({ extraWindowClasses: [] });
    await until(3_000, async () => (await count('.spage .cls:not(.none)')) === 0);
    check('UI-hk-classes-add', await addClass('eve-singularity') && await until(3_000, async () => J(await rowsOf()) === J(['eve-singularity']) && J(host.os.settings.get().extraWindowClasses) === J(['eve-singularity'])) && !(await exists('.spage .cls.none')) && !(await exists('.spage .err')));
    check('UI-hk-classes-bad', await addClass('a b') && await until(3_000, async () => (await errLine()) === 'Use letters, digits, dot, dash or underscore, at most 64.') && J(host.os.settings.get().extraWindowClasses) === J(['eve-singularity']));
    check('UI-hk-classes-eve', await addClass('steam_app_8500') && await until(3_000, async () => (await errLine()) === 'EVE\'s own window classes are always recognised.') && host.os.settings.get().extraWindowClasses.length === 1);
    for (let i = 1; i <= 7; i++) await addClass(`extra${i}`);
    await until(3_000, async () => (await rowsOf()).length === 8);
    check('UI-hk-classes-limit', (await rowsOf()).length === 8 && await addClass('one-more') && await until(3_000, async () => (await errLine()) === 'At most 8 extra classes.') && host.os.settings.get().extraWindowClasses.length === 8);
    check('UI-hk-classes-error-clears-on-typing', await q<boolean>(`(() => { const i = document.querySelector('.spage input[data-focus="class-input"]'); i.value = 'x'; i.dispatchEvent(new Event('input', { bubbles: true })); return !document.querySelector('.spage .err'); })()`));
    check('UI-hk-classes-remove', await click(h, '.spage .cls:not(.none) .ib') && await until(3_000, async () => (await rowsOf()).length === 7 && !(await rowsOf()).includes('eve-singularity') && host.os.settings.get().extraWindowClasses.length === 7));
    host.os.settings.set({ extraWindowClasses: [] });
    check('UI-hk-classes-empty-again', await until(3_000, async () => (await text1('.spage .cls.none')) === 'No extra classes'));

    // ---- thumbnails -------------------------------------------------------------------------------------------------------------------------------------
    const prow = `.spage .hr[data-plugin="${MC}"]`;
    const spots = ovm.savedLayout(MC);
    const line = (r: Rect) => `${r.width} x ${r.height} at ${r.x}, ${r.y}`;
    check('UI-hk-thumbs', (await text1(prow + ' .num')) === '2 saved' && (await text1(prow + ' .pn2')) === 'Multiclient test' && (await text1(prow + ' .btn')) === 'Reset all thumbnails of Multiclient test' && (await count('.spage .ov')) === 0);
    check('UI-hk-thumbs-expand', await click(h, prow + ' .ib') && await until(3_000, async () => (await count('.spage .ov')) === 2) && J(await q<string[]>(`[...document.querySelectorAll('.spage .ov .num')].map(e => e.textContent)`)) === J(spots.map(s => line(s.rect))) && (await text1(prow + ' .ib').then(() => q<string>(`document.querySelector(${J(prow + ' .ib')}).title`))) === 'Collapse');
    check('UI-hk-thumbs-order', await q<boolean>(`[...document.querySelectorAll('.spage .ov')].every((r, i) => r.firstChild.nodeType === 3 && r.firstChild.textContent === ${J(spots.map(x => x.key))}[i] && r.firstElementChild.classList.contains('sp'))`), J(spots.map(x => x.key)));
    check('UI-hk-thumbs-confirm', await click(h, '.spage .ov .btn') && await until(3_000, () => exists('.spage .cfm-in')) && (await text1('.spage .cfm-in .gr')) === CFM && (await texts('.spage .cfm-in .btn')).join() === 'Cancel,Reset' && (await count('.spage .cfm-in')) === 1
      && (await q<boolean>(`document.querySelector('.spage .ov .btn').classList.contains('g') && document.querySelectorAll('.spage .ov .btn.g').length === 1`)));
    check('UI-hk-thumbs-cancel', await click(h, '.spage .cfm-in .btn') && await until(3_000, async () => !(await exists('.spage .cfm-in'))) && ovm.savedLayout(MC).length === 2 && (await count('.spage .ov .btn.g')) === 0);
    // Cancel works at once; Reset is armed 500 ms after the confirm opens (a click, Enter or Space before that does nothing), then it resets
    const openSpot = `document.querySelector('.spage .ov .btn').click()`;
    const hkCancelAt = await pressEarly(h, openSpot, '.spage .cfm-in .btn:not(.g)', 'b.click();');
    check('UI-hk-thumbs-cancel-at-once', early(hkCancelAt) && await until(3_000, async () => !(await exists('.spage .cfm-in'))) && ovm.savedLayout(MC).length === 2, String(hkCancelAt));
    // Escape closes it at once too, as on the other pages, and the focus goes back to the Reset that opened it 
    const hkEscAt = await pressEarly(h, openSpot, '.spage .cfm-in .btn:not(.g)', `b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));`);
    check('UI-hk-thumbs-escape-at-once', early(hkEscAt) && await until(3_000, async () => !(await exists('.spage .cfm-in'))) && ovm.savedLayout(MC).length === 2 && (await count('.spage .ov .btn.g')) === 0, String(hkEscAt));
    check('UI-hk-thumbs-escape-focus', await until(3_000, async () => (await q<string>(`document.activeElement?.dataset?.focus ?? ''`)) === `reset-${MC}-${spots[0].key}`), await q<string>(`document.activeElement?.dataset?.focus ?? ''`));
    const hkEarly = await pressEarly(h, openSpot, '.spage .cfm-in .btn.g');
    await sleep(150);
    check('UI-hk-thumbs-reset-armed-early', early(hkEarly) && (await count('.spage .cfm-in')) === 1 && ovm.savedLayout(MC).length === 2 && !(await exists(prow + ' .tag.ok')), String(hkEarly));
    await sleep(CONFIRM_ARMED_MS);
    const t0 = Date.now();
    check('UI-hk-thumbs-reset', await q<boolean>(`(document.querySelectorAll('.spage .cfm-in .btn')[1].click(), true)`)
      && await until(5_000, async () => ovm.savedLayout(MC).length === 1 && (await text1(prow + ' .tag.ok')) === 'Reset' && !(await exists('.spage .cfm-in'))) && ovm.savedLayout(MC)[0].key === spots[1].key, J(ovm.savedLayout(MC)));
    check('UI-hk-thumbs-done-line', (await text1(prow + ' .sub')) === 'Back to the default arrangement');
    check('UI-hk-thumbs-done-ends', await until(6_000, async () => !(await exists(prow + ' .tag.ok'))) && Date.now() - t0 >= 2_500 && (await text1(prow + ' .num')) === '1 saved' && (await count('.spage .ov')) === 1, String(Date.now() - t0));

    await spot('k3', 540); // two saved again
    ovm.closeAll(MC);
    // a Reset all confirm that is open survives collapsing the row (only a per-spot confirm closes with its list); the row stays collapsed 
    check('UI-hk-thumbs-all-survives-collapse', await click(h, prow + ' .btn') && await until(3_000, () => exists('.spage .cfm-in')) && await click(h, prow + ' .ib')
      && await until(3_000, async () => (await count('.spage .ov')) === 0) && (await count('.spage .cfm-in')) === 1);
    check('UI-hk-thumbs-all-survives-cancel', await click(h, '.spage .cfm-in .btn') && await until(3_000, async () => !(await exists('.spage .cfm-in'))));
    check('UI-hk-thumbs-all-collapsed', await until(3_000, async () => (await count('.spage .ov')) === 0 && (await q<string>(`document.querySelector(${J(prow + ' .ib')}).title`)) === 'Expand'));
    check('UI-hk-thumbs-all-confirm', await until(3_000, async () => (await text1(prow + ' .num')) === '2 saved') && await click(h, prow + ' .btn') && await until(3_000, () => exists('.spage .cfm-in'))
      && (await text1('.spage .cfm-in .gr')) === `${CFM} All 2 thumbnails of Multiclient test.` && (await texts('.spage .cfm-in .btn')).join() === 'Cancel,Reset all' && (await q<boolean>(`document.querySelector(${J(prow + ' .btn')}).classList.contains('g')`))
      && (await count('.spage .ov')) === 0 && (await q<string>(`document.querySelector(${J(prow + ' .ib')}).title`)) === 'Expand' && (await q<boolean>(`document.querySelector(${J(prow)}).nextElementSibling.classList.contains('cfm-in')`)), await text1('.spage .cfm-in .gr'));
    // a write failure of the host reaches the page as a line, and nothing is forgotten
    const realForget = ovm.forgetSaved.bind(ovm);
    ovm.forgetSaved = () => { throw coded('internal', 'disk'); };
    await sleep(CONFIRM_ARMED_MS); // Reset all is armed 500 ms after the confirm opened
    check('UI-hk-thumbs-reset-error', await q<boolean>(`(document.querySelectorAll('.spage .cfm-in .btn')[1].click(), true)`) && await until(5_000, async () => (await text1('.spage .err')) === 'The saved spots could not be reset. Try again.')
      && ovm.savedLayout(MC).length === 2 && !(await exists('.spage .cfm-in')) && !(await exists(prow + ' .tag.ok')) && (await text1(prow + ' .num')) === '2 saved');
    ovm.forgetSaved = realForget;
    // Reset all is armed the same way
    const allEarly = await pressEarly(h, `document.querySelector(${J(prow + ' .btn')}).click()`, '.spage .cfm-in .btn.g');
    await sleep(150);
    check('UI-hk-thumbs-reset-error-clears', allEarly !== -1 && await until(3_000, async () => (await exists('.spage .cfm-in')) && !(await exists('.spage .err'))));
    check('UI-hk-thumbs-all-armed-early', early(allEarly) && (await count('.spage .cfm-in')) === 1 && ovm.savedLayout(MC).length === 2, String(allEarly));
    await sleep(CONFIRM_ARMED_MS);
    check('UI-hk-thumbs-all', await q<boolean>(`(document.querySelectorAll('.spage .cfm-in .btn')[1].click(), true)`) && await until(5_000, async () => ovm.savedLayout(MC).length === 0 && (await text1(prow + ' .tag.ok')) === 'Reset')
      && await until(6_000, async () => (await text1(prow + ' .num')) === 'Nothing saved') && (await q<boolean>(`document.querySelector(${J(prow + ' .btn')}).classList.contains('dis')`)) && (await count('.spage .ov')) === 0);
    check('UI-hk-thumbs-all-inert', await click(h, prow + ' .btn') && (await sleep(300), !(await exists('.spage .cfm-in'))));

    // a plugin removed while the page is open leaves the list
    const rmDst = copyPlugin(MC_DIR, RM);
    check('UI-hk-removal-added', host.registry.addPluginDir(rmDst).ok === true);
    await ensureGrant(host.grants, new ScriptedPrompter([{ decision: 'allow' }]), host.registry.manifestOf(RM)!, {});
    await host.registry.activate(RM);
    const rb: Rect = onPrimary({ x: 1610, y: 800, width: 300, height: 100 });
    const ro = await ovm.create(RM, { type: 'thumb', key: 'r1', bounds: rb });
    await ovm.setBounds(RM, [{ id: ro.id, bounds: rb }]);
    ovm.closeAll(RM);
    check('UI-hk-removal-row', await until(5_000, () => exists(`.spage .hr[data-plugin="${RM}"]`)) && (await text1(`.spage .hr[data-plugin="${RM}"] .num`)) === '1 saved');
    fs.writeFileSync(path.join(rmDst, 'plugin.json'), '{ not json');
    await host.registry.reload(RM).catch(() => {});
    check('UI-hk-removal-push', await until(5_000, async () => !(await exists(`.spage .hr[data-plugin="${RM}"]`))) && (await exists(prow)));

    // ---- narrow ------------------------------------------------------------------------------------------------------------------------------------------
    // every row but a working one gets .kbdrow.x: four on Linux, three on Windows (delta works there, see UI-hk-states)
    check('UI-hk-narrow', await sizeTo(960, 'narrow') && await until(5_000, async () => (await text1('.stabs span.on')) === 'Hotkeys') && await until(5_000, () => exists('.spage.n1 .slab')) && !(await exists('.spage .g2c'))
      && (await count('.spage .slab[data-plugin] .hr[data-state]')) === 5 && (await count('.spage .slab[data-plugin] .kbdrow.x')) === (WIN ? 3 : 4),
      `${await count('.spage .slab[data-plugin] .hr[data-state]')} rows, ${await count('.spage .slab[data-plugin] .kbdrow.x')} crossed`);
    await sizeTo(1280, 'g3');
    check('UI-cursor', await until(5_000, () => exists('.spage .slab .tog')) && await (async () => { const r = await q<CursorReport>(cursorJs(['.snav .si', '.spage .tog', '.spage .btn'])); return cursorOk(r); })());

    ovm.forgetSaved(MC); ovm.forgetSaved(RM); // the saved spots live in the shared test profile: none is left for the next mode
    host.os.settings.set({ ...OS_DEFAULTS, extraWindowClasses: [] });
    clearTimeout(timer);
    done(failed.length === 0, failed.join(', '));
  } catch (e) {
    clearTimeout(timer);
    console.log('FAIL UI-hotkeys-run:', String((e as Error)?.stack ?? e).slice(0, 400));
    done(false, 'crashed');
  }
}
