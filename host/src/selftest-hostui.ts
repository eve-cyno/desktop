// Node-only self-test of the host page stack: eve-host path guard, CSP, and the typed host IPC server (HostUiServer).
// node dist/selftest-hostui.js. The IPC and the webContents are fakes; the Electron wiring is driven by the ui-* modes.
import { coded } from './errors';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DEFAULT_ATTRS, HOST_CSP, HOST_ORIGIN, hostPageUrl, resolveHostPath, serveHostPages, withRailAttr } from './hostscheme';
import { HostUiServer } from './hostui/server';
import type { IpcEvt } from './hostui/server';
import type { HostReply, PluginRow, PrivacyPlugin, ToastPosView, WindowId } from '../shared/hostui';
import { registerToastPos } from './hostui/settings-notify';
import { OsProbe, portalConfigurer, probePortFor, registerOsUi } from './hostui/settings-os';
import { characterKey } from './windowsview';
import type { HotkeysView, OsView, SavedLayoutView } from '../shared/hostui';
import { OS_DEFAULTS, OsSettings, cleanPatch } from './ossettings';
import { registerPrivacyUi } from './hostui/settings-privacy';
import { registerHome } from './hostui/home';
import type { HomeModel } from './hostui/home';
import { PluginPrefs } from './pluginprefs';
import { registerPluginsUi } from './hostui/settings-plugins';
import type { Tombstone } from './uninstall';
import { emptyGranted } from './grants';
import type { GrantRecord, RevokeKind } from './grants';
import type { ManifestV1 } from './manifest';
import { trySymlink } from './symlinktest';
import { MAX_SELECTED, PromptUi } from './hostui/prompt';
import type { EsiConfirms } from './hostui/esiconfirm';
import { MAX_BATCH, PromptQueue } from './prompts';
import { fromKeys } from './optional';
import type { PermLine, PromptBatch, PromptView, Rect } from '../shared/hostui';
import { selftest } from './selfcheck';

const suite = selftest('hostui');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

async function main(): Promise<void> {
  // ---- path guard ------------------------------------------------------------------------------------------------
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hostui-'));
  const root = path.join(tmp, 'root');
  fs.mkdirSync(path.join(root, 'js'), { recursive: true });
  fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html>');
  fs.writeFileSync(path.join(root, 'js', 'a.js'), '');
  fs.writeFileSync(path.join(tmp, 'x'), 'outside');
  const linked = trySymlink(path.join(tmp, 'x'), path.join(root, 'link'), 'HS-path-guard symlink');
  const realRoot = fs.realpathSync(root);
  const inside = resolveHostPath(root, '/index.html');
  check('HS-path-guard: index.html resolves inside the root', inside === path.join(realRoot, 'index.html'), String(inside));
  check('HS-path-guard: nested file resolves', resolveHostPath(root, '/js/a.js') === path.join(realRoot, 'js', 'a.js'));
  check('HS-path-guard: / is the index', resolveHostPath(root, '/') === path.join(realRoot, 'index.html'));
  for (const bad of ['/../x', '/%2e%2e/x', '//etc/passwd', ...(linked ? ['/link'] : []), '/js/../../x', '/nope.html', '/js', '/a\\b', '/%00', '/%zz', 'index.html'])
    check(`HS-path-guard: ${JSON.stringify(bad)} refused`, resolveHostPath(root, bad) === null);

  // ---- CSP and URLs ----------------------------------------------------------------------------------------------
  check('HS-csp: HOST_CSP is the R2 string', HOST_CSP === "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
  check('HS-url: origin and page url', HOST_ORIGIN === 'eve-host://app' && hostPageUrl('index.html') === 'eve-host://app/index.html' && hostPageUrl('/index.html') === 'eve-host://app/index.html');

  // ---- HostUiServer ----------------------------------------------------------------------------------------------
  type Fn = (e: IpcEvt, ...a: unknown[]) => unknown;
  const handlers = new Map<string, Fn>();
  const logs: string[] = [];
  const srv = new HostUiServer({ handle: (ch, fn) => { handlers.set(ch, fn); } }, { log: s => logs.push(s) });
  const sent: { wc: number; ch: string; args: unknown[] }[] = [];
  const wcOf = (id: number) => ({ id, send: (ch: string, ...args: unknown[]) => { sent.push({ wc: id, ch, args }); } });
  srv.attach(wcOf(1), 'main');
  srv.attach(wcOf(2), 'popout:a' as WindowId);
  let ran = 0;
  const reg = srv.register as unknown as (m: string, fn: (p: unknown, from: WindowId) => unknown) => void;
  reg.call(srv, 'test.echo', (p, from) => { ran++; return { p, from }; });
  reg.call(srv, 'test.badparams', () => { throw Object.assign(new Error('x must be a string'), { code: 'bad_params' }); });
  reg.call(srv, 'test.boom', () => { throw new Error('secret path /home/pilot/Name'); });
  reg.call(srv, 'test.async', async () => 7);
  const call = (e: IpcEvt, method: unknown, params?: unknown, gesture?: unknown) => handlers.get('host:call')!(e, method, params, gesture) as Promise<HostReply>;
  const good = (id: number, url = 'eve-host://app/index.html'): IpcEvt => ({ sender: { id }, senderFrame: { url, parent: null } });

  check('SRV-channel: host:call is registered', handlers.has('host:call'));
  const ok = await call(good(1), 'test.echo', { a: 1 });
  check('SRV-call: result and window id reach the handler', ok.ok && JSON.stringify(ok.result) === '{"p":{"a":1},"from":"main"}');
  const okAsync = await call(good(2), 'test.async');
  check('SRV-call: async handler awaited', okAsync.ok && okAsync.result === 7);

  const before = ran;
  const refusals: [string, IpcEvt][] = [
    ['unattached wc', good(99)],
    ['foreign url', good(1, 'https://evil.example/index.html')],
    ['plugin scheme', good(1, 'eve-plugin://intel/index.html')],
    ['prefix trick', good(1, 'eve-host://app.evil/index.html')],
    ['sub frame', { sender: { id: 1 }, senderFrame: { url: 'eve-host://app/index.html', parent: {} } }],
    ['no frame', { sender: { id: 1 }, senderFrame: null }],
  ];
  for (const [what, e] of refusals) {
    const r = await call(e, 'test.echo', {});
    check(`SRV-sender-check: ${what} answers not_permitted`, !r.ok && r.error.code === 'not_permitted');
  }
  check('SRV-sender-check: handler never ran', ran === before);
  srv.detach(1);
  const afterDetach = await call(good(1), 'test.echo');
  check('SRV-sender-check: detached page refused', !afterDetach.ok && afterDetach.error.code === 'not_permitted');
  srv.attach(wcOf(1), 'main');

  const unk = await call(good(1), 'no.such');
  check('SRV-unknown: unknown method answers not_found', !unk.ok && unk.error.code === 'not_found');
  const nonStr = await call(good(1), 42);
  check('SRV-unknown: non-string method answers not_found', !nonStr.ok && nonStr.error.code === 'not_found');

  sent.length = 0;
  srv.emit('e' as never, { n: 1 } as never, 'main');
  check('SRV-emit-target: emit to main reaches only main', sent.length === 1 && sent[0].wc === 1 && sent[0].ch === 'host:event' && sent[0].args[0] === 'e');
  sent.length = 0;
  srv.emit('e' as never, { n: 2 } as never);
  check('SRV-emit-target: emit without target reaches all', sent.map(s => s.wc).sort().join() === '1,2');
  sent.length = 0;
  srv.emit('e' as never, {} as never, 'toast');
  check('SRV-emit-target: emit to an absent window reaches nobody', sent.length === 0);

  // a destroyed webContents: send throws; the others still get the event and the broken page is dropped
  const bad = { id: 3, send: () => { throw new Error('Object has been destroyed'); } };
  srv.attach(bad, 'toast');
  srv.attach(wcOf(4), 'popout:b' as WindowId); // iterated after the throwing page
  sent.length = 0;
  srv.emit('e' as never, {} as never);
  check('SRV-emit-throw: pages before and after the failing one still receive', sent.map(s => s.wc).sort().join() === '1,2,4');
  const afterBad = await call(good(3), 'test.echo');
  check('SRV-emit-throw: the failing page is detached', !afterBad.ok && afterBad.error.code === 'not_permitted');
  // a live page whose send throws (it is reloading) is kept
  const reloading = { id: 5, send: () => { throw new Error('navigating'); }, isDestroyed: () => false };
  srv.attach(reloading, 'popout:c' as WindowId);
  srv.emit('e' as never, {} as never);
  const stillThere = await call(good(5), 'test.echo');
  check('SRV-emit-throw: a live page that only failed to receive stays attached', stillThere.ok);
  let dup = '';
  try { reg.call(srv, 'test.echo', () => 1); } catch (e) { dup = String((e as Error).message); }
  check('SRV-register-duplicate: second registration throws', dup.includes('test.echo'));
  check('SRV-register-duplicate: first handler kept', JSON.stringify(await call(good(1), 'test.echo', 5)) === '{"ok":true,"result":{"p":5,"from":"main"}}');

  // the host pages' own code: a second sign-in round answers `busy`; it reaches the page with its message
  reg.call(srv, 'test.busy', () => { throw Object.assign(new Error('a sign-in round is already open'), { code: 'busy' }); });
  const busy = await call(good(1), 'test.busy');
  check('SRV-error-shape: busy reaches the page', !busy.ok && busy.error.code === 'busy' && busy.error.message === 'a sign-in round is already open');
  const bp = await call(good(1), 'test.badparams');
  check('SRV-error-shape: coded error keeps code and message', !bp.ok && bp.error.code === 'bad_params' && bp.error.message === 'x must be a string');
  const boom = await call(good(1), 'test.boom');
  check('SRV-error-shape: plain Error is internal with a fixed message', !boom.ok && boom.error.code === 'internal' && !JSON.stringify(boom).includes('pilot'));
  check('SRV-error-shape: the log names the method only', logs.every(l => !l.includes('pilot')));

  // The gesture flag the page reports reaches the handler as `meta.gesture`; anything but `true` reads as false.
  (srv as unknown as { register(m: string, fn: (p: unknown, from: string, wc: number, meta: { gesture: boolean }) => unknown): void })
    .register('test.gesture', (_p, _f, _w, meta) => meta.gesture);
  const gs = [await call(good(1), 'test.gesture', {}, true), await call(good(1), 'test.gesture', {}, false), await call(good(1), 'test.gesture', {}), await call(good(1), 'test.gesture', {}, 'yes'), await call(good(1), 'test.gesture', {}, 1)];
  check('SRV-gesture-meta: true only for the boolean true', JSON.stringify(gs.map(r => r.ok && r.result)) === '[true,false,false,false,false]', JSON.stringify(gs));

  // ---- toastpos.*: main window only, picked fields, a monitor that is not there is not_found --------------------------------------------------
  {
    const hs = new Map<string, Fn>();
    const s2 = new HostUiServer({ handle: (ch, fn) => { hs.set(ch, fn); } });
    const evs: { ch: string; args: unknown[] }[] = [];
    s2.attach({ id: 11, send: (ch, ...args) => { evs.push({ ch, args }); } }, 'main');
    s2.attach({ id: 12, send: () => {} }, 'view:characters');
    const disp = (id: number, x: number, primary = false, label = '') => ({ id, label, bounds: { x, y: 0, width: 1920, height: 1080 }, workArea: { x, y: 0, width: 1920, height: 1040 }, scaleFactor: 1, primary });
    let ds = [disp(5, 0, true, 'DP-1'), disp(9, 1920, false, 'DP-2')];
    const st = new OsSettings(path.join(tmp, 'toast-os.json'));
    let relayouts = 0, sampled = 0;
    const screenFns: (() => void)[] = [];
    registerToastPos(s2, {
      settings: st, displays: () => ds, onDisplays: fn => { screenFns.push(fn); }, relayout: () => { relayouts++; },
      sample: async () => { sampled++; return disp(5, 0, true, 'DP-1').workArea; },
    });
    const c2 = (id: number, m: string, p?: unknown) => hs.get('host:call')!({ sender: { id }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, p, false) as Promise<HostReply>;
    const code = (r: HostReply) => (r.ok ? 'ok' : r.error.code);
    check('HU-toastpos-gating: set from a view window is not_permitted', code(await c2(12, 'toastpos.set', { corner: 'tl' })) === 'not_permitted' && st.get().toastCorner === 'br');
    check('HU-toastpos-gating: get and test are main only too', code(await c2(12, 'toastpos.get', {})) === 'not_permitted' && code(await c2(12, 'toastpos.test', {})) === 'not_permitted' && sampled === 0);
    check('HU-toastpos-gating: a bad corner, screen or monitor type is bad_params', code(await c2(11, 'toastpos.set', { corner: 'x' })) === 'bad_params'
      && code(await c2(11, 'toastpos.set', { screen: 'tv' })) === 'bad_params' && code(await c2(11, 'toastpos.set', { monitor: 'a' })) === 'bad_params' && code(await c2(11, 'toastpos.set', 5)) === 'bad_params');
    check('HU-toastpos-gating: a monitor that is not there is not_found', code(await c2(11, 'toastpos.set', { monitor: 9 })) === 'not_found' && st.get().toastMonitor === null);
    const g1 = await c2(11, 'toastpos.get', {});
    const v1 = (g1.ok ? g1.result : null) as ToastPosView | null;
    check('HU-toastpos-get: the defaults and the numbered monitors', !!v1 && v1.screen === 'game' && v1.corner === 'br' && v1.chosen === null && v1.missing === null && v1.monitors.map(m => `${m.n} ${m.name}`).join() === '1 DP-1,2 DP-2');
    // a whole patch is applied together: one bad field changes nothing
    check('HU-toastpos-atomic: a good corner with a bad screen changes nothing', code(await c2(11, 'toastpos.set', { corner: 'tl', screen: 'tv' })) === 'bad_params' && st.get().toastCorner === 'br');
    const ok1 = await c2(11, 'toastpos.set', { screen: 'monitor', corner: 'tr', monitor: 2 });
    check('HU-toastpos-set: screen, corner and monitor are stored; the stack is placed again and the page hears it',
      code(ok1) === 'ok' && st.get().toastScreen === 'monitor' && st.get().toastCorner === 'tr' && st.get().toastMonitor?.id === 9 && relayouts === 1
      && evs.filter(e => e.ch === 'host:event' && e.args[0] === 'toastpos.changed').length === 1, JSON.stringify(st.get().toastMonitor));
    const g2 = await c2(11, 'toastpos.get', {});
    check('HU-toastpos-chosen: the chosen monitor is its number', g2.ok && (g2.result as ToastPosView).chosen === 2 && (g2.result as ToastPosView).missing === null);
    ds = [ds[0]]; // the second monitor is unplugged
    for (const f of screenFns) f();
    const g3 = await c2(11, 'toastpos.get', {});
    check('HU-toastpos-missing: an unplugged monitor reads as missing, by name; the display change is pushed', g3.ok && (g3.result as ToastPosView).chosen === null && (g3.result as ToastPosView).missing?.name === 'DP-2'
      && (g3.result as ToastPosView).missing?.n === 2 && relayouts === 2 && evs.filter(e => e.args[0] === 'toastpos.changed').length === 2);
    st.set({ closeToTray: false });
    check('HU-toastpos-quiet: another setting says nothing', relayouts === 2);
    const t1 = await c2(11, 'toastpos.test', {});
    check('HU-toastpos-test: the sample shows and the answer names the monitor and the corner', t1.ok && sampled === 1 && JSON.stringify(t1.result).includes('"corner":"tr"'), JSON.stringify(t1));
    // "A chosen monitor" with none picked starts on the primary one
    const st2 = new OsSettings(path.join(tmp, 'toast-os2.json'));
    const hs2 = new Map<string, Fn>();
    const s3 = new HostUiServer({ handle: (ch, fn) => { hs2.set(ch, fn); } });
    s3.attach({ id: 21, send: () => {} }, 'main');
    registerToastPos(s3, { settings: st2, displays: () => [disp(5, 0, true, 'DP-1')], onDisplays: () => {}, relayout: () => {}, sample: async () => ds[0].workArea });
    await (hs2.get('host:call')!({ sender: { id: 21 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, 'toastpos.set', { screen: 'monitor' }, false) as Promise<HostReply>);
    check('HU-toastpos-default-monitor: screen monitor alone picks the primary', st2.get().toastScreen === 'monitor' && st2.get().toastMonitor?.id === 5 && st2.get().toastMonitor?.label === 'DP-1');
  }

  // ---- os.* and hotkeys.*: main window only, picked fields, x11 is never set from the page ----------------------------------------------------
  {
    const hs = new Map<string, Fn>();
    const s4 = new HostUiServer({ handle: (ch, fn) => { hs.set(ch, fn); } });
    const evs: { ch: string; args: unknown[] }[] = [];
    s4.attach({ id: 31, send: (ch, ...args) => { evs.push({ ch, args }); } }, 'main');
    s4.attach({ id: 32, send: () => {} }, 'view:characters');
    const st = new OsSettings(path.join(tmp, 'os-ui.json'));
    const calls: string[] = [];
    const hkFns: (() => void)[] = [];
    let rows: { ok: boolean; id: string }[] = [];
    const cynodFake = { async call<T>(m: string): Promise<T> { calls.push(m); if (m === 'tray.watcher') return { present: false } as T; if (m === 'hotkeys.portalInfo') return { version: 2 } as T; throw new Error('unexpected'); } };
    const probe = new OsProbe(cynodFake, 'linux');
    let configured = 0;
    registerOsUi(s4, {
      settings: st, platform: 'linux', probe, names: () => new Map(), configurePortal: async () => { configured++; },
      hotkeys: { onChange: fn => { hkFns.push(fn); }, all: () => rows.map(r => ({ id: r.id, chord: 'Control+F9', ok: r.ok, path: 'x11' as const, pluginId: 'p', label: r.id })) },
    });
    const code = (r: HostReply) => (r.ok ? 'ok' : r.error.code);
    const c4 = (id: number, m: string, p?: unknown) => (hs.get('host:call')!({ sender: { id }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, p ?? {}, false) as Promise<HostReply>);
    check('HU-os-set: from a view window every call is not_permitted', code(await c4(32, 'os.set', { closeToTray: false })) === 'not_permitted' && code(await c4(32, 'os.get')) === 'not_permitted'
      && code(await c4(32, 'hotkeys.list')) === 'not_permitted' && code(await c4(32, 'hotkeys.configurePortal')) === 'not_permitted' && st.get().closeToTray === true && configured === 0);
    check('HU-os-set: x11 is bad_params, a bad type is bad_params, nothing changes', code(await c4(31, 'os.set', { hotkeyPath: 'x11' })) === 'bad_params' && code(await c4(31, 'os.set', { closeToTray: 'no' })) === 'bad_params'
      && code(await c4(31, 'os.set', { extraWindowClasses: ['steam_app_8500'] })) === 'bad_params' && code(await c4(31, 'os.set', 5)) === 'bad_params' && st.get().hotkeyPath === 'auto' && st.get().closeToTray === true);
    const r1 = await c4(31, 'os.set', { closeToTray: false, foo: 1, startHidden: undefined });
    check('HU-os-set: an unknown field is dropped; only closeToTray is stored', r1.ok && st.get().closeToTray === false && st.get().startHidden === false && JSON.stringify(Object.keys(st.get()).sort()) === JSON.stringify(Object.keys(new OsSettings(path.join(tmp, 'os-ui2.json')).get()).sort()));
    check('HU-os-set: portal and extra classes are stored', (await c4(31, 'os.set', { hotkeyPath: 'portal', extraWindowClasses: ['my-app'] })).ok && st.get().hotkeyPath === 'portal' && st.get().extraWindowClasses.join() === 'my-app');
    // "Item images": a host-UI switch in the global settings, default on; the main window only, a boolean only, and never from a
    // frame that is not the host's own page (a plugin page posts to the dispatcher, which has no such method: selftest-namespaces N-images-switch-*).
    const imgEvs = () => evs.filter(e => e.args[0] === 'itemImages.changed').map(e => JSON.stringify(e.args[1]));
    const fromPlugin = (m: string, p: unknown) => (hs.get('host:call')!({ sender: { id: 31 }, senderFrame: { url: 'eve-plugin://acme.none/index.html', parent: null } }, m, p, false) as Promise<HostReply>);
    const ig = await c4(31, 'itemImages.get');
    check('HU-itemImages-default-on: the setting starts on', ig.ok && JSON.stringify(ig.result) === '{"on":true}' && st.get().itemImages === true, JSON.stringify(ig));
    check('HU-itemImages-view-refused: from a view window get and set are not_permitted', code(await c4(32, 'itemImages.set', { on: false })) === 'not_permitted'
      && code(await c4(32, 'itemImages.get')) === 'not_permitted' && st.get().itemImages === true);
    check('HU-itemImages-plugin-frame-refused: a plugin frame cannot set it', code(await fromPlugin('itemImages.set', { on: false })) === 'not_permitted' && st.get().itemImages === true);
    const bads = await Promise.all([{ on: 'no' }, { on: 0 }, { on: null }, {}, 'false', false, ['on'], { on: 'false' }].map(p => c4(31, 'itemImages.set', p)));
    check('HU-itemImages-boolean-only: anything but {on: boolean} is bad_params and nothing changes', bads.every(r => code(r) === 'bad_params') && st.get().itemImages === true && imgEvs().length === 0,
      bads.map(code).join());
    check('HU-os-set-ignores-itemImages: os.set does not carry the switch', (await c4(31, 'os.set', { itemImages: false })).ok && st.get().itemImages === true);
    const off = await c4(31, 'itemImages.set', { on: false });
    check('HU-itemImages-off: stored off and pushed to the main window', off.ok && st.get().itemImages === false && imgEvs().join('|') === '{"on":false}', imgEvs().join('|'));
    await c4(31, 'itemImages.set', { on: false });
    await c4(31, 'itemImages.set', { on: true });
    const ig2 = await c4(31, 'itemImages.get');
    check('HU-itemImages-on: stored on; an unchanged value pushes nothing', st.get().itemImages === true && imgEvs().join('|') === '{"on":false}|{"on":true}' && ig2.ok && JSON.stringify(ig2.result) === '{"on":true}', imgEvs().join('|'));
    let cpErr = '';
    try { cleanPatch({ itemImages: 'yes' }); } catch (e) { cpErr = (e as { code?: string }).code ?? ''; }
    check('HU-itemImages-file-check: the settings file accepts only a boolean; the default is on', cpErr === 'bad_params' && OS_DEFAULTS.itemImages === true && cleanPatch({ itemImages: false }).itemImages === false);
    const g = await c4(31, 'os.get'); // asks the sidecar again
    const v = (g.ok ? g.result : null) as OsView | null;
    check('HU-os-get: the view carries the platform, the tray and the portal dialog', !!v && v.platform === 'linux' && v.trayVisible === false && v.portalConfigure && v.closeToTray === false && v.hotkeyPath === 'portal', JSON.stringify(v));
    check('HU-os-changed: a set and the tray probe push os.changed (main window only)', evs.filter(e => e.args[0] === 'os.changed').length >= 2, String(evs.filter(e => e.args[0] === 'os.changed').length));
    rows = [{ id: 'a', ok: true }];
    hkFns.forEach(f => f());
    const l = await c4(31, 'hotkeys.list');
    const lv = (l.ok ? l.result : null) as HotkeysView | null;
    check('HU-hotkeys-list: the host row first, then the plugin row; the change is pushed once', !!lv && lv.rows.length === 2 && lv.rows[0].pluginId === null && lv.direct === 1 && evs.filter(e => e.args[0] === 'hotkeys.changed').length === 1);
    hkFns.forEach(f => f());
    check('HU-hotkeys-quiet: nothing changed, nothing pushed', evs.filter(e => e.args[0] === 'hotkeys.changed').length === 1);
    check('HU-hotkeys-configure: opens the dialog when the portal has version 2', (await c4(31, 'hotkeys.configurePortal')).ok && configured === 1);
    const old = new OsProbe({ async call<T>(m: string): Promise<T> { return (m === 'tray.watcher' ? { present: true } : { version: 1 }) as T; } }, 'linux');
    await old.refresh();
    const hs2 = new Map<string, Fn>();
    const s5 = new HostUiServer({ handle: (ch, fn) => { hs2.set(ch, fn); } });
    s5.attach({ id: 41, send: () => {} }, 'main');
    registerOsUi(s5, { settings: st, platform: 'linux', probe: old, names: () => new Map(), configurePortal: async () => { configured++; }, hotkeys: { onChange: () => {}, all: () => [] } });
    const un = await (hs2.get('host:call')!({ sender: { id: 41 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, 'hotkeys.configurePortal', {}, false) as Promise<HostReply>);
    check('HU-hotkeys-configure: a portal older than version 2 is unavailable', code(un) === 'unavailable' && configured === 1);
    // a tray host that registers later shows on the next os.get
    let present = false;
    const late = new OsProbe({ async call<T>(m: string): Promise<T> { return (m === 'tray.watcher' ? { present } : { version: 2 }) as T; } }, 'linux');
    const hs3 = new Map<string, Fn>();
    const s6 = new HostUiServer({ handle: (ch, fn) => { hs3.set(ch, fn); } });
    s6.attach({ id: 51, send: () => {} }, 'main');
    registerOsUi(s6, { settings: st, platform: 'linux', probe: late, names: () => new Map(), configurePortal: async () => {}, hotkeys: { onChange: () => {}, all: () => [] } });
    const c6 = (m: string) => (hs3.get('host:call')!({ sender: { id: 51 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, {}, false) as Promise<HostReply>);
    const t1 = await c6('os.get'); present = true; const t2 = await c6('os.get');
    check('HU-os-get-reprobe: os.get asks the tray again', t1.ok && (t1.result as OsView).trayVisible === false && t2.ok && (t2.result as OsView).trayVisible === true, JSON.stringify([t1, t2]));
    // overlapping refreshes: the one started last decides, even when an older one finishes after it
    {
      let release: () => void = () => {};
      const gate = new Promise<void>(r => { release = r; });
      let n = 0;
      const racy = new OsProbe({ async call<T>(m: string): Promise<T> {
        if (m === 'tray.watcher') return { present: ++n === 1 ? false : true } as T;
        if (n === 1) await gate; // the first refresh stalls on the portal
        return { version: 2 } as T;
      } }, 'linux');
      const first = racy.refresh();
      await new Promise(r => setTimeout(r, 10));
      await racy.refresh(); // the second finishes first and reads the tray as present
      release();
      await first;
      check('HU-probe-latest: an older refresh finishing last does not overwrite the newer one', racy.trayVisible === true && racy.portalVersion === 2, String(racy.trayVisible));
    }
    // test seams answer alone while a --test= mode runs: without a seam the real sidecar (and the owner's session bus) is never asked
    {
      const asked: string[] = [];
      const real = { call: async <T>(m: string): Promise<T> => { asked.push(m); return ({ present: true, version: 2 }) as T; } };
      const bare = probePortFor(real, {}, true, 'ui-hotkeys');
      const a = await bare.call<{ present: boolean }>('tray.watcher').catch(() => 'unknown');
      const b = await bare.call<{ version: number }>('hotkeys.portalInfo');
      check('HU-probe-seams-closed: a test mode without seams has an unknown tray and no portal, asking nobody', asked.length === 0 && a === 'unknown' && b.version === 0, asked.join());
      let cfg = 0;
      const seamed = probePortFor(real, { trayWatcher: async () => true, portalConfigure: async () => { cfg++; return true; } }, true, 'ui-hotkeys');
      const c = await seamed.call<{ present: boolean }>('tray.watcher');
      const d = await seamed.call<{ version: number }>('hotkeys.portalInfo');
      const other = await seamed.call<{ present: boolean }>('vault.state');
      check('HU-probe-seams-open: the seams answer the tray and a portal of version 2; other methods go to the sidecar', c.present === true && d.version === 2 && asked.join() === 'vault.state' && !!other && cfg === 0, asked.join());
      const prod = probePortFor(real, { trayWatcher: async () => false, portalConfigure: async () => true }, false, '');
      await prod.call('tray.watcher');
      check('HU-probe-seams-product: a product build ignores the seams', asked.join() === 'vault.state,tray.watcher', asked.join());
      // A test build started without a mode asks cynod, as the product does, so the no-tray hint and the portal's
      // "Set trigger in system settings" can show there; seams passed without a mode are ignored too
      asked.length = 0;
      const plain = probePortFor(real, {}, true, '');
      const e = await plain.call<{ present: boolean | string }>('tray.watcher').catch(() => ({ present: 'rejected' }));
      const f = await plain.call<{ version: number }>('hotkeys.portalInfo');
      check('HU-probe-plain-test-build: a test build without a mode asks the sidecar for the tray and the portal', asked.join() === 'tray.watcher,hotkeys.portalInfo' && e.present === true && f.version === 2, `${asked.join()} ${String(e.present)} ${f.version}`);
      asked.length = 0;
      const plainSeamed = probePortFor(real, { trayWatcher: async () => false, portalConfigure: async () => false }, true, '');
      const g = await plainSeamed.call<{ present: boolean | string }>('tray.watcher').catch(() => ({ present: 'rejected' }));
      check('HU-probe-plain-test-build-seams-ignored: without a mode the seams do not answer', asked.join() === 'tray.watcher' && g.present === true, asked.join());
      // end to end through the probe: the plain start reads what cynod says (no tray: the hint's state), a test mode reads the seam's unknown
      const noTray = { call: async <T>(m: string): Promise<T> => (m === 'tray.watcher' ? { present: false } : { version: 2 }) as T };
      const pPlain = new OsProbe(probePortFor(noTray, {}, true, ''), 'linux'), pMode = new OsProbe(probePortFor(noTray, {}, true, 'ui-hotkeys'), 'linux');
      await pPlain.refresh(); await pMode.refresh();
      check('HU-probe-plain-test-build-reads-cynod: the probe of a plain test-build start sees no tray and a portal of version 2; a test mode sees unknown and 0',
        pPlain.trayVisible === false && pPlain.portalVersion === 2 && pMode.trayVisible === null && pMode.portalVersion === 0, JSON.stringify([pPlain.trayVisible, pPlain.portalVersion, pMode.trayVisible, pMode.portalVersion]));
      // main.ts hands the running mode to the probe port (an active statement, not a comment)
      const srcDir = __dirname.endsWith('dist') ? path.resolve(__dirname, '../src') : __dirname;
      const mainSrc = fs.readFileSync(path.join(srcDir, 'main.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      check('HU-probe-main-passes-mode: main.ts builds the probe port with TEST_BUILD and testMode', /probePortFor\(cynod, o, TEST_BUILD, testMode\)/.test(mainSrc) && (mainSrc.match(/probePortFor\(/g) ?? []).length === 1);
    }
    // Settings > Thumbnails: the saved spots of the plugins granted overlays
    {
      const hostKey = Buffer.from('k'.repeat(32));
      const pilot = 'Aerion Volk'; // a fake pilot name
      const saved = new Map<string, { key: string; rect: { x: number; y: number; width: number; height: number } }[]>([
        ['p.one', [{ key: characterKey(hostKey, 'p.one', pilot), rect: { x: 10, y: 20, width: 384, height: 216 } }, { key: 'free-key', rect: { x: 5, y: 6, width: 100, height: 50 } }]],
        ['p.two', [{ key: characterKey(hostKey, 'p.one', pilot), rect: { x: 1, y: 2, width: 40, height: 30 } }]],
      ]);
      const forgets: [string, string | undefined][] = [];
      const ovFns: (() => void)[] = [];
      const hs5 = new Map<string, Fn>();
      const s8 = new HostUiServer({ handle: (ch, fn) => { hs5.set(ch, fn); } });
      const evs2: { id: number; args: unknown[] }[] = [];
      s8.attach({ id: 71, send: (...a: unknown[]) => { evs2.push({ id: 71, args: a }); } }, 'main');
      s8.attach({ id: 72, send: () => {} }, 'view:characters');
      let failForget = false;
      registerOsUi(s8, {
        settings: st, platform: 'linux', probe: new OsProbe(cynodFake, 'linux'), configurePortal: async () => {}, hotkeys: { onChange: () => {}, all: () => [] },
        names: () => new Map([['p.one', { name: 'Plugin One', colorClass: 'c-a' }], ['p.two', { name: 'Plugin Two', colorClass: 'c-b' }], ['p.none', { name: 'No Overlays', colorClass: 'c-c' }]]),
        overlays: {
          plugins: () => ['p.one', 'p.two'], saved: id => saved.get(id) ?? [], onChange: fn => { ovFns.push(fn); }, hostKey, characterNames: () => [pilot],
          forget: (id, key) => { if (failForget) throw coded('internal', 'disk'); forgets.push([id, key]); const l = saved.get(id) ?? []; const n = key === undefined ? l.length : l.filter(e => e.key === key).length; saved.set(id, l.filter(e => key !== undefined && e.key !== key)); return n; },
        },
      });
      const c8 = (id: number, m: string, p?: unknown) => (hs5.get('host:call')!({ sender: { id }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, p ?? {}, false) as Promise<HostReply>);
      const logs: string[] = [];
      const realLog = console.log, realInfo = console.info, realWarn = console.warn;
      console.log = console.info = console.warn = (...a: unknown[]) => { logs.push(a.join(' ')); };
      let list: HostReply, rs: HostReply;
      try { list = await c8(71, 'overlays.saved'); rs = await c8(71, 'overlays.reset', { pluginId: 'p.one' }); } finally { console.log = realLog; console.info = realInfo; console.warn = realWarn; }
      const lv = (list.ok ? list.result : []) as SavedLayoutView[];
      check('HU-overlay-labels: the vault pilot key gets the name, other keys stay, only granted plugins list',
        lv.length === 2 && lv[0].pluginId === 'p.one' && lv[0].name === 'Plugin One' && lv[0].colorClass === 'c-a'
        && lv[0].items[0].label === pilot && lv[0].items[0].width === 384 && lv[0].items[0].height === 216 && lv[0].items[0].x === 10 && lv[0].items[0].y === 20
        && lv[0].items[1].label === 'free-key' && lv[1].items[0].label === characterKey(hostKey, 'p.one', pilot), JSON.stringify(lv));
      check('HU-overlay-labels: the log lines carry counts only', rs.ok && (rs.result as { forgotten: number }).forgotten === 2 && !logs.join('\n').includes(pilot) && !logs.join('\n').includes('free-key') && !logs.join('\n').includes('Plugin One')
        && logs.join('\n').includes('2'), logs.join('|'));
      const one = await c8(71, 'overlays.reset', { pluginId: 'p.two', key: characterKey(hostKey, 'p.one', pilot) });
      check('HU-overlay-reset-one: a key resets one spot', one.ok && (one.result as { forgotten: number }).forgotten === 1 && forgets[forgets.length - 1][1] === characterKey(hostKey, 'p.one', pilot));
      check('HU-overlays-gating: an unknown plugin is not_found, a bad shape is bad_params, a view window is not_permitted',
        code(await c8(71, 'overlays.reset', { pluginId: 'nope' })) === 'not_found' && code(await c8(71, 'overlays.reset', {})) === 'bad_params' && code(await c8(71, 'overlays.reset', { pluginId: 'p.one', key: 5 })) === 'bad_params'
        && code(await c8(71, 'overlays.reset', { pluginId: 'p.none' })) === 'not_found' && code(await c8(71, 'overlays.reset', { pluginId: 'p.one', key: 'never-saved' })) === 'not_found'
        && code(await c8(72, 'overlays.reset', { pluginId: 'p.one' })) === 'not_permitted' && code(await c8(72, 'overlays.saved')) === 'not_permitted' && forgets.length === 3,
        JSON.stringify(forgets));
      // A write failure of the host (forget throws `internal`) reaches the page as `internal`, never as not_found or a success
      failForget = true;
      check('HU-overlay-reset-write-failure: internal reaches the page', code(await c8(71, 'overlays.reset', { pluginId: 'p.one' })) === 'internal' && code(await c8(71, 'overlays.reset', { pluginId: 'p.one', key: 'free-key' })) === 'internal');
      failForget = false;
      const pushed = () => evs2.filter(e => e.args[1] === 'overlays.changed').length;
      const was = pushed();
      ovFns.forEach(f => f());
      const mid = pushed();
      ovFns.forEach(f => f());
      check('HU-overlays-changed: a change is pushed to the main window once, an identical state is not', mid === was + 1 && pushed() === mid, `${was} ${mid} ${pushed()}`);
    }
    // plugin.review clears a stored denial and plugin.enable {on:true} may open a consent prompt, so both need a user gesture; plugin.enable {on:false} needs none
    {
      const hh = new Map<string, Fn>();
      const sh = new HostUiServer({ handle: (ch, fn) => { hh.set(ch, fn); } });
      sh.attach({ id: 61, send: () => {} }, 'main');
      const log: string[] = [], front: string[] = [];
      registerHome(sh, { items: () => [], onChange: () => {}, permissions: () => ({}) } as unknown as HomeModel, {
        registry: { state: (id: string) => (id === 'p.a' ? 'running' : undefined), setEnabled: async (id: string, on: boolean) => { log.push(`enable:${id}:${on}`); }, reconsider: async (id: string) => { log.push(`reconsider:${id}`); } },
        prompts: { has: (id: string) => id === 'p.open', front: (id: string) => { front.push(id); } },
      } as never);
      const ch = (m: string, p: unknown, g: boolean) => (hh.get('host:call')!({ sender: { id: 61 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, p, g) as Promise<HostReply>);
      const noG = [await ch('plugin.review', { id: 'p.a' }, false), await ch('plugin.enable', { id: 'p.a', on: true }, false)];
      await new Promise(r => setTimeout(r, 5));
      check('HU-home-gesture: plugin.review and plugin.enable on without a gesture are not_permitted and change nothing', noG.every(x => !x.ok && x.error.code === 'not_permitted') && log.length === 0, `${noG.map(x => (x.ok ? 'ok' : x.error.code)).join()} ${log.join()}`);
      const withG = [await ch('plugin.review', { id: 'p.a' }, true), await ch('plugin.enable', { id: 'p.a', on: true }, true)];
      await new Promise(r => setTimeout(r, 5));
      check('HU-home-gesture: with a gesture both go through', withG.every(x => x.ok) && log.join() === 'reconsider:p.a,enable:p.a:true', log.join());
      log.length = 0;
      const off = await ch('plugin.enable', { id: 'p.a', on: false }, false);
      await new Promise(r => setTimeout(r, 5));
      check('HU-home-gesture: plugin.enable off needs no gesture', off.ok && log.join() === 'enable:p.a:false', log.join());
    }

    // home.rail: the wide or narrow plugin rail, a real prefs file behind the real handler. The main window only.
    {
      const hr = new Map<string, Fn>();
      const sr = new HostUiServer({ handle: (ch, fn) => { hr.set(ch, fn); } });
      const windows: [number, WindowId][] = [[81, 'main'], [82, 'popout:p.a'], [83, 'view:characters'], [84, 'view:p.a'], [85, 'toast']];
      for (const [id, w] of windows) sr.attach({ id, send: () => {} }, w);
      const file = path.join(tmp, 'rail-prefs.json');
      const prefs = new PluginPrefs(file);
      registerHome(sr, { items: () => [], onChange: () => {}, permissions: () => ({}) } as unknown as HomeModel, { prefs } as never);
      const rail = (id: number, p: unknown, url = 'eve-host://app/index.html') => (hr.get('host:call')!({ sender: { id }, senderFrame: { url, parent: null } }, 'home.rail', p, true) as Promise<HostReply>);
      const stored = () => new PluginPrefs(file).railOpen();
      const refusedAll = async (open: boolean): Promise<string> => {
        const r = [await rail(82, { open }), await rail(83, { open }), await rail(84, { open }), await rail(85, { open }), await rail(99, { open }), await rail(81, { open }, 'eve-plugin://acme.none/index.html')];
        return r.map(code).join();
      };
      const NO = Array(6).fill('not_permitted').join();
      const on = await rail(81, { open: true });
      check('HU-home-rail: the main window opens the rail, the answer holds the choice and the file keeps it', on.ok && JSON.stringify(on.result) === '{"open":true}' && prefs.railOpen() && stored(), JSON.stringify(on));
      const r1 = await refusedAll(false);
      check('HU-home-rail-main-only: a pop-out, the Characters window, another view window, the toast, an unattached page and a plugin frame are refused and the rail stays open', r1 === NO && prefs.railOpen() && stored(), r1);
      const bad = await Promise.all([undefined, null, 5, 'true', true, [true], [], {}, { open: 'true' }, { open: 1 }, { open: null }, { on: false }].map(p => rail(81, p)));
      check('HU-home-rail-bad-params: anything but {open: boolean} is bad_params and changes nothing', bad.every(r => code(r) === 'bad_params') && prefs.railOpen() && stored(), bad.map(code).join());
      const off = await rail(81, { open: false });
      check('HU-home-rail: the main window closes it again', off.ok && JSON.stringify(off.result) === '{"open":false}' && !prefs.railOpen() && !stored(), JSON.stringify(off));
      const r2 = await refusedAll(true);
      check('HU-home-rail-main-only: the same callers cannot open it', r2 === NO && !prefs.railOpen() && !stored(), r2);
    }

    // data-rail on the served <html>: the first paint has the right width. Through the real scheme handler over a fake protocol.
    {
      const served: ((req: Request) => Promise<Response>)[] = [];
      const pages = path.join(tmp, 'rail-pages');
      fs.mkdirSync(pages);
      fs.writeFileSync(path.join(pages, 'index.html'), '<!doctype html><html lang="en"><head></head></html>');
      const THEME = { 'data-theme': 'pkg:a.b/c', 'data-density': 'compact' };
      let ref: { railOpen(): boolean } | undefined;
      serveHostPages(pages, { htmlAttrs: () => withRailAttr(THEME, () => ref?.railOpen()) }, { handle: (_s, h) => { served.push(h); } });
      const errs: string[] = [];
      const tag = async (): Promise<string> => {
        const real = console.error;
        console.error = (...a: unknown[]) => { errs.push(a.join(' ')); };
        try { return /<html[^>]*>/.exec(await (await served[0](new Request('eve-host://app/index.html'))).text())?.[0] ?? ''; } finally { console.error = real; }
      };
      const closed = '<html lang="en" data-theme="pkg:a.b/c" data-density="compact">';
      const open = '<html lang="en" data-theme="pkg:a.b/c" data-density="compact" data-rail="open">';
      const t0 = await tag();
      check('HU-rail-attr-no-prefs: before the prefs exist the page keeps its theme and has no data-rail', t0 === closed && errs.length === 0, `${t0} ${errs.join()}`);
      const prefs = new PluginPrefs(path.join(tmp, 'rail-attr.json'));
      ref = prefs;
      const t1 = await tag();
      check('HU-rail-attr-closed: a closed rail has no attribute', t1 === closed, t1);
      prefs.setRailOpen(true);
      const t2 = await tag();
      check('HU-rail-attr-open: an open rail is data-rail="open", read on each request', t2 === open, t2);
      prefs.setRailOpen(false);
      const t3 = await tag();
      check('HU-rail-attr-follows: closed again on the next request', t3 === closed, t3);
      ref = { railOpen: () => { throw new Error('boom'); } };
      const t4 = await tag();
      check('HU-rail-attr-throws: a failing getter costs the page neither its theme nor a log line', t4 === closed && errs.length === 0, `${t4} ${errs.join()}`);
      const shared = withRailAttr(DEFAULT_ATTRS, () => true);
      check('HU-rail-attr-pure: the shared default attributes are not changed', shared['data-rail'] === 'open' && !('data-rail' in DEFAULT_ATTRS));
    }

    // Settings > Privacy: the calls, their gating and the push
    {
      const pilot = 'Kara Vex'; // a fake pilot name
      const mk = (id: string, name: string, permissions: ManifestV1['permissions']): ManifestV1 => ({ id, name, version: '1.0.0', engines: { 'eve-cyno-api': '^1.0.0' }, main: 'index.html', activationEvents: [], permissions, contributes: {} });
      const mans = new Map<string, ManifestV1>([
        ['p.net', mk('p.net', 'Net Plugin', { characters: 'all', network: ['https://x.example'], clipboard: ['read'] })],
        ['p.clip', mk('p.clip', 'Clip Plugin', { clipboard: ['read'] })],
      ]);
      const recs = new Map<string, GrantRecord>([
        ['p.net', { pluginId: 'p.net', version: '1.0.0', decidedAt: 'x', granted: { ...emptyGranted(), characters: 'selected', selected: [7], network: ['https://x.example'] } }],
        ['p.clip', { pluginId: 'p.clip', version: '1.0.0', decidedAt: 'x', granted: emptyGranted() }], // clipboard declared but not granted
      ]);
      const calls: string[] = [];
      const open = new Set<string>(), fronted: string[] = [];
      let homeOrder = ['p.net', 'p.clip'];
      const orderFns: (() => void)[] = [];
      const enabled = new Set<string>();
      let paused = false;
      const grantFns: (() => void)[] = [], watchFns: (() => void)[] = [], charFns: (() => void)[] = [];
      let answer: 'granted' | 'kept' = 'granted';
      const hs6 = new Map<string, Fn>();
      const s9 = new HostUiServer({ handle: (ch, fn) => { hs6.set(ch, fn); } });
      const evs3: { args: unknown[] }[] = [];
      s9.attach({ id: 81, send: (...a: unknown[]) => { evs3.push({ args: a }); } }, 'main');
      s9.attach({ id: 82, send: () => {} }, 'view:characters');
      registerPrivacyUi(s9, {
        registry: {
          list: () => [...mans.keys()].map(id => ({ id })), manifestOf: id => mans.get(id),
          revoke: async (id, kind) => { calls.push(`revoke:${id}:${kind}`); if (kind === 'ai') throw coded('bad_params', 'kind'); },
          allow: async (id: string, kinds: RevokeKind[]) => { calls.push(`allow:${id}:${kinds.join('+')}`); return answer; },
          allowOptional: async id => { calls.push(`allowOpt:${id}`); return answer; }, declineOptional: async id => { calls.push(`declineOpt:${id}`); },
          reconsider: async id => { calls.push(`reconsider:${id}`); }, onState: () => {}, onDropped: () => {},
        },
        grants: { get: id => recs.get(id), onChange: fn => { grantFns.push(fn); } },
        prompts: { has: id => open.has(id), front: id => { fronted.push(id); } },
        order: { ids: () => homeOrder, onChange: fn => { orderFns.push(fn); } },
        clipboard: { isEnabled: id => enabled.has(id), setEnabled: (id, on) => { calls.push(`watch:${id}:${on}`); if (on) enabled.add(id); else enabled.delete(id); }, paused: () => paused, onWatchingChange: fn => { watchFns.push(fn); } },
        colorClass: () => 'c-x', characters: () => [{ id: 7, name: pilot }], onCharacters: fn => { charFns.push(fn); },
      });
      const c9 = (id: number, m: string, p?: unknown, gesture = true) => (hs6.get('host:call')!({ sender: { id }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, p ?? {}, gesture) as Promise<HostReply>);
      const lst = await c9(81, 'privacy.list');
      const pv = (lst.ok ? lst.result : []) as PrivacyPlugin[];
      check('HU-privacy-list: the declared rows, with the pilot name for the main window', lst.ok && pv.length === 2 && pv[0].id === 'p.net' && pv[0].colorClass === 'c-x' && pv[0].rows.map(r => r.kind).join() === 'characters,network,clipboard'
        && pv[0].rows[0].values.join() === pilot && pv[0].rows[2].state === 'not_granted' && pv[1].rows.length === 1, JSON.stringify(pv));
      check('HU-privacy-order: the plugins come in home order, and a move of it is pushed', pv.map(x => x.id).join() === 'p.net,p.clip' && (() => {
        const n0 = evs3.filter(e => e.args[1] === 'privacy.changed').length;
        homeOrder = ['p.clip', 'p.net']; orderFns.forEach(f => f());
        const pushed = evs3.filter(e => e.args[1] === 'privacy.changed');
        const ok = pushed.length === n0 + 1 && ((pushed.at(-1)?.args[2] ?? []) as PrivacyPlugin[]).map(x => x.id).join() === 'p.clip,p.net';
        homeOrder = ['p.net', 'p.clip']; orderFns.forEach(f => f()); // back, announced once
        return ok;
      })(), pv.map(x => x.id).join());
      check('HU-privacy-gating: kind x is bad_params, an unknown plugin is not_found',
        code(await c9(81, 'privacy.revoke', { pluginId: 'p.net', kind: 'x' })) === 'bad_params' && code(await c9(81, 'privacy.revoke', { pluginId: 'p.net' })) === 'bad_params' && code(await c9(81, 'privacy.revoke', 5)) === 'bad_params'
        && code(await c9(81, 'privacy.revoke', { pluginId: 'nope', kind: 'esi' })) === 'not_found' && code(await c9(81, 'privacy.revoke', {})) === 'bad_params'
        && code(await c9(81, 'privacy.allow', { pluginId: 'p.net', kinds: ['x'] })) === 'bad_params' && code(await c9(81, 'privacy.allow', { pluginId: 'p.net', kinds: [] })) === 'bad_params' && code(await c9(81, 'privacy.allow', { pluginId: 'p.net', kinds: 'esi' })) === 'bad_params'
        && code(await c9(81, 'privacy.allow', { pluginId: 'nope', kinds: ['esi'] })) === 'not_found' && code(await c9(81, 'privacy.edit', { pluginId: 'nope' })) === 'not_found' && code(await c9(81, 'privacy.edit', {})) === 'bad_params'
        && code(await c9(81, 'clipboard.setWatch', { pluginId: 'p.net', on: 'yes' })) === 'bad_params' && code(await c9(81, 'clipboard.setWatch', { pluginId: 'nope', on: true })) === 'not_found' && calls.length === 0, calls.join());
      check('HU-privacy-gating: a kind the plugin does not declare reaches the page as bad_params', code(await c9(81, 'privacy.revoke', { pluginId: 'p.net', kind: 'ai' })) === 'bad_params' && calls.join() === 'revoke:p.net:ai');
      calls.length = 0;
      check('HU-privacy-gating: clipboard.setWatch without the grant is not_permitted', code(await c9(81, 'clipboard.setWatch', { pluginId: 'p.clip', on: true })) === 'not_permitted' && code(await c9(81, 'clipboard.setWatch', { pluginId: 'p.net', on: true })) === 'not_permitted' && calls.length === 0);
      recs.get('p.net')!.granted.clipboard = ['read'];
      // Require a click: watching the clipboard for a plugin that holds the grant needs a user gesture, as privacy.allow; off needs none
      const watchNoG = await c9(81, 'clipboard.setWatch', { pluginId: 'p.net', on: true }, false);
      check('HU-privacy-gesture: clipboard.setWatch on without a gesture is not_permitted and changes nothing', code(watchNoG) === 'not_permitted' && calls.length === 0 && !enabled.has('p.net'), `${code(watchNoG)} ${calls.join()}`);
      check('HU-privacy-watch: with the grant the switch reaches the service', (await c9(81, 'clipboard.setWatch', { pluginId: 'p.net', on: true })).ok && calls.join() === 'watch:p.net:true' && enabled.has('p.net'));
      const watchOffNoG = await c9(81, 'clipboard.setWatch', { pluginId: 'p.net', on: false }, false);
      check('HU-privacy-gesture: clipboard.setWatch off needs no gesture', code(watchOffNoG) === 'ok' && calls.join() === 'watch:p.net:true,watch:p.net:false' && !enabled.has('p.net'), `${code(watchOffNoG)} ${calls.join()}`);
      calls.length = 0;
      await c9(81, 'clipboard.setWatch', { pluginId: 'p.net', on: true }); // back on, for the checks below
      const viewCalls = await Promise.all([c9(82, 'privacy.list'), c9(82, 'privacy.revoke', { pluginId: 'p.net', kind: 'esi' }), c9(82, 'privacy.allow', { pluginId: 'p.net', kinds: ['esi'] }), c9(82, 'privacy.edit', { pluginId: 'p.net' }), c9(82, 'clipboard.setWatch', { pluginId: 'p.net', on: false })]);
      check('HU-privacy-gating: every call from view:characters is not_permitted', viewCalls.every(r => code(r) === 'not_permitted') && calls.join() === 'watch:p.net:true' && enabled.has('p.net'), viewCalls.map(code).join());
      // A plugin that is not subscribed fires no watch change when its switch moves; the switch still pushes the new row
      grantFns.forEach(f => f());
      const pw0 = evs3.filter(e => e.args[1] === 'privacy.changed').length;
      await c9(81, 'clipboard.setWatch', { pluginId: 'p.net', on: false });
      const pushedW = evs3.filter(e => e.args[1] === 'privacy.changed');
      const watchOf = ((pushedW.at(-1)?.args[2] ?? []) as PrivacyPlugin[]).find(x => x.id === 'p.net')?.rows.find(r => r.kind === 'clipboard')?.watch;
      check('HU-privacy-changed: the clipboard switch pushes without a watch change', pushedW.length === pw0 + 1 && watchOf === 'off', `${pushedW.length - pw0} ${watchOf} ${JSON.stringify(pushedW.at(-1)?.args)}`);
      await c9(81, 'clipboard.setWatch', { pluginId: 'p.net', on: true });
      calls.length = 0;
      check('HU-privacy-revoke-allow: the picked fields reach the registry, duplicates are dropped', (await c9(81, 'privacy.revoke', { pluginId: 'p.net', kind: 'network', extra: 1 })).ok && (await c9(81, 'privacy.allow', { pluginId: 'p.net', kinds: ['network', 'network', 'esi'] })).ok
        && (await new Promise(r => setTimeout(r, 5)), calls.join()) === 'revoke:p.net:network,allow:p.net:network+esi', calls.join());
      // edit: the revoked parts first, then the denied update; a No stops the walk
      recs.get('p.net')!.revoked = ['network'];
      recs.get('p.net')!.granted.network = [];
      recs.get('p.net')!.granted.clipboard = []; // a declared part the grant lacks: the review
      calls.length = 0;
      await c9(81, 'privacy.edit', { pluginId: 'p.net' });
      await new Promise(r => setTimeout(r, 5));
      check('HU-privacy-edit: allows the revoked kinds, then reviews', calls.join() === 'allow:p.net:network,reconsider:p.net', calls.join());
      calls.length = 0; answer = 'kept';
      await c9(81, 'privacy.edit', { pluginId: 'p.net' });
      await new Promise(r => setTimeout(r, 5));
      check('HU-privacy-edit: a No stops there', calls.join() === 'allow:p.net:network');
      // An Allow answered No pushes privacy.changed anyway, so the page learns the question ended
      grantFns.forEach(f => f());
      const m6 = evs3.filter(e => e.args[1] === 'privacy.changed').length;
      answer = 'kept';
      await c9(81, 'privacy.allow', { pluginId: 'p.net', kinds: ['network'] });
      await new Promise(r => setTimeout(r, 5));
      check('HU-privacy-allow-no-pushes: an unchanged state is pushed once the question is answered', evs3.filter(e => e.args[1] === 'privacy.changed').length === m6 + 1, `${evs3.filter(e => e.args[1] === 'privacy.changed').length - m6}`);
      // privacy.allow and privacy.edit open the permission prompt, so they need a user gesture; privacy.revoke needs none
      calls.length = 0;
      const noG = [await c9(81, 'privacy.allow', { pluginId: 'p.net', kinds: ['network'] }, false), await c9(81, 'privacy.edit', { pluginId: 'p.net' }, false)];
      await new Promise(r => setTimeout(r, 5));
      check('HU-privacy-gesture: allow and edit without a gesture are not_permitted and ask nothing', noG.every(x => !x.ok && x.error.code === 'not_permitted') && calls.length === 0, `${noG.map(x => (x.ok ? 'ok' : x.error.code)).join()} ${calls.join()}`);
      check('HU-privacy-gesture: revoke needs no gesture', (await c9(81, 'privacy.revoke', { pluginId: 'p.net', kind: 'network' }, false)).ok);
      calls.length = 0;
      // A question already open for the plugin comes to the front, nothing new is asked
      calls.length = 0; open.add('p.net');
      await c9(81, 'privacy.allow', { pluginId: 'p.net', kinds: ['network'] });
      await c9(81, 'privacy.edit', { pluginId: 'p.net' });
      await new Promise(r => setTimeout(r, 5));
      check('HU-privacy-prompt-front: an open question is brought forward, not asked twice', calls.length === 0 && fronted.join() === 'p.net,p.net', `${calls.join()} ${fronted.join()}`);
      open.clear();
      // the push: once per real change, never for an identical state; the pause and the pilot list move it too
      const pushedP = () => evs3.filter(e => e.args[1] === 'privacy.changed').length;
      grantFns.forEach(f => f()); // the state the calls above left is announced once
      const p0 = pushedP();
      grantFns.forEach(f => f());
      check('HU-privacy-changed: an identical state is not pushed', pushedP() === p0);
      recs.get('p.net')!.granted.clipboard = ['read']; grantFns.forEach(f => f());
      const p05 = pushedP();
      paused = true; watchFns.forEach(f => f());
      const p1 = pushedP();
      grantFns.forEach(f => f());
      recs.get('p.net')!.revoked = undefined; grantFns.forEach(f => f());
      const p2 = pushedP();
      check('HU-privacy-changed: the pause and a grant change are pushed once each', p05 === p0 + 1 && p1 === p05 + 1 && p2 === p1 + 1, `${p0} ${p05} ${p1} ${p2}`);
    }
    // Settings > Privacy, optional items: privacy.setOptional
    {
      const SC = 'esi-skills.read_skills.v1', REQ = 'https://req.example', IM = 'https://images.evetech.net';
      const man = { id: 'o.fit', name: 'Opt Plugin', version: '1.0.0', engines: { 'eve-cyno-api': '^1.0.0' }, main: 'index.html', activationEvents: [], contributes: {},
        permissions: { network: [REQ], optional: { esi: [SC], network: [IM], notifications: true } } } as unknown as ManifestV1;
      const rec: GrantRecord = { pluginId: 'o.fit', version: '1.0.0', decidedAt: 'x', granted: { ...emptyGranted(), network: [REQ, IM] } };
      const calls: string[] = [];
      const open = new Set<string>(), fronted: string[] = [];
      let answer: 'granted' | 'kept' = 'granted';
      let failOff: 'unavailable' | undefined;
      const grantFns: (() => void)[] = [];
      const mkServer = (id: number) => {
        const hs = new Map<string, Fn>();
        const sv = new HostUiServer({ handle: (ch, fn) => { hs.set(ch, fn); } });
        const evs: { args: unknown[] }[] = [];
        sv.attach({ id, send: (...a: unknown[]) => { evs.push({ args: a }); } }, 'main');
        sv.attach({ id: id + 1, send: () => {} }, 'view:characters');
        registerPrivacyUi(sv, {
          registry: {
            list: () => [{ id: 'o.fit' }], manifestOf: x => (x === 'o.fit' ? man : undefined),
            revoke: async () => {}, allow: async () => 'granted', reconsider: async () => {}, onState: () => {}, onDropped: () => {},
            allowOptional: async (x: string, items: unknown, by: unknown) => { calls.push(`allowOpt:${x}:${JSON.stringify(items)}:${String(by)}`); return answer; },
            declineOptional: async (x: string, items: unknown) => { calls.push(`declineOpt:${x}:${JSON.stringify(items)}`); if (failOff) throw coded(failOff, 'x'); },
          },
          grants: { get: x => (x === 'o.fit' ? rec : undefined), onChange: fn => { grantFns.push(fn); } },
          prompts: { has: x => open.has(x), front: x => { fronted.push(x); } },
          clipboard: { isEnabled: () => false, setEnabled: () => {}, paused: () => false, onWatchingChange: () => {} },
          colorClass: () => 'c-x', characters: () => [], onCharacters: () => {},
        });
        const c = (from: number, m: string, p?: unknown, gesture = true) => (hs.get('host:call')!({ sender: { id: from }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, p ?? {}, gesture) as Promise<HostReply>);
        return { c, evs };
      };
      const A = mkServer(101);
      const code = (r: HostReply): string => (r.ok ? 'ok' : r.error.code);
      const key = `network:${IM}`;
      const tick = () => new Promise(r => setTimeout(r, 5));

      // Switching an item on opens the permission prompt, so it needs a user gesture; the question is the registry's
      const noG = await A.c(101, 'privacy.setOptional', { pluginId: 'o.fit', key, on: true }, false);
      await tick();
      check('HU-privacy-opt-on-gesture: on without a gesture is not_permitted and asks nothing', code(noG) === 'not_permitted' && calls.length === 0, `${code(noG)} ${calls.join()}`);
      const withG = await A.c(101, 'privacy.setOptional', { pluginId: 'o.fit', key, on: true }, true);
      await tick();
      check('HU-privacy-opt-on-gesture: with a gesture the item reaches allowOptional as a set of that one item, asked by the user (L1: the host names who asked, never the page)', code(withG) === 'ok' && calls.join() === `allowOpt:o.fit:${JSON.stringify({ network: [IM] })}:user`, calls.join());
      calls.length = 0;
      open.add('o.fit');
      await A.c(101, 'privacy.setOptional', { pluginId: 'o.fit', key, on: true });
      await tick();
      check('HU-privacy-opt-on-front: an open question of the plugin is brought forward, not asked twice', calls.length === 0 && fronted.join() === 'o.fit', `${calls.join()} ${fronted.join()}`);
      open.clear();

      // off needs no gesture and no question; the call answers after the item is off the grant (the registry's call settled)
      const off = await A.c(101, 'privacy.setOptional', { pluginId: 'o.fit', key: `esi:${SC}`, on: false }, false);
      check('HU-privacy-opt-off: no gesture needed; the registry declines that one item', code(off) === 'ok' && calls.join() === `declineOpt:o.fit:${JSON.stringify({ esi: [SC] })}`, calls.join());
      calls.length = 0;
      failOff = 'unavailable';
      const offFail = await A.c(101, 'privacy.setOptional', { pluginId: 'o.fit', key: 'notifications', on: false }, false);
      failOff = undefined;
      check('HU-privacy-opt-off-must-reach-disk: a registry that cannot save fails the call (the switch is not shown off)', code(offFail) === 'unavailable', code(offFail));
      calls.length = 0;

      // the key: only an item of the manifest's optional set; the plugin must exist
      const bads = [
        await A.c(101, 'privacy.setOptional', { pluginId: 'o.fit', key: `network:${REQ}`, on: true }), await A.c(101, 'privacy.setOptional', { pluginId: 'o.fit', key: 'network:https://evil.example', on: false }),
        await A.c(101, 'privacy.setOptional', { pluginId: 'o.fit', key: 'clipboard:read', on: false }), await A.c(101, 'privacy.setOptional', { pluginId: 'o.fit', key: 'esi:x', on: true }),
        await A.c(101, 'privacy.setOptional', { pluginId: 'o.fit', key: 5, on: false }), await A.c(101, 'privacy.setOptional', { pluginId: 'o.fit', key, on: 'yes' }),
        await A.c(101, 'privacy.setOptional', { pluginId: 'o.fit', on: false }), await A.c(101, 'privacy.setOptional', { pluginId: 7, key, on: false }),
        await A.c(101, 'privacy.setOptional', { pluginId: 'o.fit', key: `${key}/`, on: false }), await A.c(101, 'privacy.setOptional', 'o.fit'),
      ];
      check('HU-privacy-opt-key: a required, foreign, undeclared or malformed key and a bad shape are bad_params, and nothing is called', bads.every(r => code(r) === 'bad_params') && calls.length === 0, bads.map(code).join());
      check('HU-privacy-opt-key-unknown-plugin: an unknown plugin is not_found', code(await A.c(101, 'privacy.setOptional', { pluginId: 'nope', key, on: false })) === 'not_found' && code(await A.c(101, 'privacy.setOptional', { pluginId: 'nope', key, on: true })) === 'not_found');
      check('HU-privacy-opt-key-window: only the main window', code(await A.c(102, 'privacy.setOptional', { pluginId: 'o.fit', key, on: false })) === 'not_permitted' && calls.length === 0);

      // announce: a No (kept) sends the rows again so the page sees the question ended
      answer = 'kept';
      const n0 = A.evs.filter(e => e.args[1] === 'privacy.changed').length;
      await A.c(101, 'privacy.setOptional', { pluginId: 'o.fit', key, on: true });
      await tick();
      const pushed = A.evs.filter(e => e.args[1] === 'privacy.changed');
      const sent = (pushed.at(-1)?.args[2] ?? []) as PrivacyPlugin[];
      check('HU-privacy-opt-announce: the rows are sent again after a No, with the optional rows', pushed.length === n0 + 1 && sent[0]?.rows.some(r => r.optional?.key === key), `${pushed.length - n0} ${JSON.stringify(sent[0]?.rows.map(r => r.optional?.key))}`);
      const n1 = A.evs.filter(e => e.args[1] === 'privacy.changed').length;
      await A.c(101, 'privacy.setOptional', { pluginId: 'o.fit', key, on: false });
      check('HU-privacy-opt-announce-off: after an off the rows are sent as well', A.evs.filter(e => e.args[1] === 'privacy.changed').length === n1 + 1);
    }
    // Settings > Privacy, services: the Services row names each provider by its plugin name (hostui/settings-privacy.ts
    // `pluginName`), never by its id while it is installed; revoking it reaches the registry as the kind `services`. The page side (confirm, template, aria, focus) is ui-privacy
    // UI-pv-services-*.
    {
      const mkM = (id: string, name: string, extra: Record<string, unknown>): ManifestV1 => ({ id, name, version: '1.0.0', engines: { 'eve-cyno-api': '^1.0.0' }, main: 'index.html', activationEvents: [],
        permissions: {}, contributes: {}, ...extra }) as unknown as ManifestV1;
      const mans = new Map<string, ManifestV1>([
        ['s.fit', mkM('s.fit', 'Svc Consumer', { permissions: { services: { 'x.chat': '^1', 'x.chat2': '^1', 'x.gone': '^1', 'x.none': '^1' } } })],
        ['s.chat', mkM('s.chat', 'AI Chat', {})],
      ]);
      const rec: GrantRecord = { pluginId: 's.fit', version: '1.0.0', decidedAt: 'x', granted: { ...emptyGranted(), services: { 'x.chat': { range: '^1', provider: 's.chat' } } } };
      const calls: string[] = [];
      const hs = new Map<string, Fn>();
      const sv = new HostUiServer({ handle: (ch, fn) => { hs.set(ch, fn); } });
      sv.attach({ id: 111, send: () => {} }, 'main');
      registerPrivacyUi(sv, {
        registry: {
          list: () => [...mans.keys()].map(id => ({ id })), manifestOf: x => mans.get(x),
          revoke: async (x, kind) => { calls.push(`revoke:${x}:${kind}`); }, allow: async () => 'granted', reconsider: async () => {}, onState: () => {}, onDropped: () => {},
          allowOptional: async () => 'granted', declineOptional: async () => {},
        },
        grants: { get: x => (x === 's.fit' ? rec : undefined), onChange: () => {} },
        prompts: { has: () => false, front: () => {} },
        clipboard: { isEnabled: () => false, setEnabled: () => {}, paused: () => false, onWatchingChange: () => {} },
        colorClass: () => 'c-x', characters: () => [], onCharacters: () => {},
      });
      const c = (m: string, p?: unknown) => (hs.get('host:call')!({ sender: { id: 111 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, p ?? {}, true) as Promise<HostReply>);
      const svcRow = async () => { const r = await c('privacy.list'); return (r.ok ? (r.result as PrivacyPlugin[]) : []).find(x => x.id === 's.fit')?.rows.find(x => x.kind === 'services'); };
      const r1 = await svcRow();
      check('HU-privacy-services-name: the Services row names the provider by its plugin name, not its id, with Revoke',
        r1?.state === 'granted' && r1.revocable === true && r1.label === 'Services' && JSON.stringify(r1.values) === JSON.stringify(['AI Chat']), JSON.stringify(r1));
      // two services of one provider name it once; a provider that is no longer installed keeps its id (no approved wording yet: an open text question); no provider, no name
      rec.granted = { ...rec.granted, services: { 'x.chat': { range: '^1', provider: 's.chat' }, 'x.chat2': { range: '^1', provider: 's.chat' }, 'x.gone': { range: '^1', provider: 's.gone' }, 'x.none': { range: '^1', provider: null } } };
      const r2 = await svcRow();
      check('HU-privacy-services-names-once: one name per provider; an uninstalled provider shows its id', JSON.stringify(r2?.values) === JSON.stringify(['AI Chat', 's.gone']), JSON.stringify(r2?.values));
      const rv = await c('privacy.revoke', { pluginId: 's.fit', kind: 'services' });
      check('HU-privacy-services-revoke: Revoke reaches the registry as the kind services', rv.ok && calls.join() === 'revoke:s.fit:services', calls.join());
    }
    // Settings > Plugins: the rows and the uninstall gating
    {
      const mk = (id: string, name: string, extra: Partial<ManifestV1> = {}): ManifestV1 => ({ id, name, version: '2.1.0', engines: { 'eve-cyno-api': '^1.0.0' }, main: 'index.html', activationEvents: [], permissions: {}, contributes: {}, ...extra });
      const mans = new Map<string, ManifestV1>([
        ['pl.a', mk('pl.a', 'Alpha', { contributes: { settings: { type: 'object', properties: {} } } })],
        ['pl.b', mk('pl.b', 'Bravo')], ['pl.c', mk('pl.c', 'Charlie')], ['pl.d', mk('pl.d', 'Delta')],
      ]);
      const dirs = new Map([['pl.a', '/inst/pl.a'], ['pl.b', '/fixtures/pl.b'], ['pl.c', '/inst/pl.c'], ['pl.d', '/inst/pl.d']]);
      const st = new Map<string, 'running' | 'disabled' | 'needsConsent' | 'crashed'>([['pl.a', 'running'], ['pl.b', 'disabled'], ['pl.c', 'needsConsent'], ['pl.d', 'crashed']]);
      let homeOrder = ['pl.c', 'pl.a', 'pl.d', 'pl.b'];
      const fns: (() => void)[] = [];
      const ran: string[] = [];
      const readied: string[] = [];
      const previews: unknown[][] = [];
      const saved: [string, Record<string, unknown>][] = [];
      const tomb: Tombstone[] = [];
      const hs = new Map<string, Fn>();
      const sv = new HostUiServer({ handle: (ch, fn) => { hs.set(ch, fn); } });
      const evs: { args: unknown[] }[] = [];
      sv.attach({ id: 91, send: (...a: unknown[]) => { evs.push({ args: a }); } }, 'main');
      sv.attach({ id: 92, send: () => {} }, 'view:characters');
      registerPluginsUi(sv, {
        registry: { manifestOf: id => mans.get(id), dirOf: id => dirs.get(id) }, order: { ids: () => homeOrder, onChange: fn => { fns.push(fn); } },
        prefs: { isDisabled: id => id === 'pl.b', isMuted: id => id === 'pl.a' }, grants: { get: id => (id === 'pl.a' ? { granted: { flags: { notifications: true } } } : undefined) },
        stateOf: id => st.get(id) ?? 'stopped', popped: id => id === 'pl.d', colorClass: () => 'c-x', removable: dir => dir.startsWith('/inst/'),
        uninstaller: {
          run: async id => { ran.push(id); return { id, phase: 'done', step: 4, label: 'Removing its files' }; }, has: id => id === 'pl.gone' || tomb.some(t => t.id === id),
          tombstones: () => tomb, onChange: fn => { fns.push(fn); },
        }, onDropped: () => {},
        settings: {
          preview: (id, key, values) => { previews.push([id, key, values]); return id !== 'pl.off'; },
          schema: id => (id === 'pl.a' ? { type: 'object', properties: { n: { type: 'integer', minimum: 1, maximum: 10, default: 5 } } } : id === 'pl.c' ? { type: 'object', properties: { s: { type: 'string', enum: ['x', 'y'], 'x-preview': true, default: 'x' }, t: { type: 'string', enum: ['p', 'q'], default: 'p' }, v: { type: 'integer', default: 1 } } } : undefined), get: () => (readied.length > 0 ? { n: 3 } : { n: 5 }), ready: async () => { await Promise.resolve(); readied.push('r'); },
          set: async (id, patch) => { saved.push([id, patch]); return { errors: (patch.n === 99 ? { n: 'Must be between 1 and 10.' } : {}) as Record<string, string> }; },
        },
      });
      const cp = (id: number, m: string, p?: unknown) => (hs.get('host:call')!({ sender: { id }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, m, p ?? {}, false) as Promise<HostReply>);
      const lst = await cp(91, 'plugins.list');
      const rows = (lst.ok ? lst.result : []) as PluginRow[];
      check('PL-list: rows in home order with the tags, removable and hasSettings', lst.ok && rows.map(r => r.id).join() === 'pl.c,pl.a,pl.d,pl.b'
        && rows.map(r => r.tag).join() === 'needsConsent,,crashed,disabled' && rows.map(r => r.removable).join() === 'true,true,true,false' && rows.map(r => r.hasSettings).join() === 'false,true,false,false'
        && rows[1].name === 'Alpha' && rows[1].version === '2.1.0' && rows[1].muted === true && rows[1].canNotify === true && rows[0].canNotify === false && rows[3].on === false && rows[1].on === true && rows[2].popped === true && rows[1].colorClass === 'c-x' && typeof rows[1].icon === 'string', JSON.stringify(rows));
      const n0 = evs.filter(e => e.args[1] === 'plugins.changed').length;
      homeOrder = ['pl.a', 'pl.c', 'pl.d', 'pl.b']; fns.forEach(f => f());
      const pushed = evs.filter(e => e.args[1] === 'plugins.changed');
      fns.forEach(f => f());
      check('PL-changed: a change of the rows is pushed to the main window once, an identical state is not', pushed.length === n0 + 1 && evs.filter(e => e.args[1] === 'plugins.changed').length === n0 + 1 && ((pushed.at(-1)?.args[2] ?? []) as PluginRow[])[0].id === 'pl.a');
      check('HU-uninstall-gating: an unknown id is not_found, a bad id is bad_params', code(await cp(91, 'plugins.uninstall', { id: 'nope' })) === 'not_found' && code(await cp(91, 'plugins.uninstall', {})) === 'bad_params' && code(await cp(91, 'plugins.uninstall', { id: 5 })) === 'bad_params' && code(await cp(91, 'plugins.uninstall', 'pl.a')) === 'bad_params' && ran.length === 0);
      check('HU-uninstall-gating: a non-removable plugin is not_permitted', code(await cp(91, 'plugins.uninstall', { id: 'pl.b' })) === 'not_permitted' && ran.length === 0);
      const bad = await Promise.all([cp(92, 'plugins.list'), cp(92, 'plugins.uninstall', { id: 'pl.a' })]);
      check('HU-uninstall-gating: a call from view:characters is not_permitted', bad.every(r => code(r) === 'not_permitted') && ran.length === 0, bad.map(code).join());
      // a run that has not finished stays listed after the plugin left the registry, and the push follows the run
      const failedState = { id: 'pl.x', phase: 'failed' as const, step: 2 as const, label: 'Removing its storage', error: 'Uninstall failed: its storage could not be removed. Xray is still installed and stopped.' };
      const n1 = evs.filter(e => e.args[1] === 'plugins.changed').length;
      tomb.push({ id: 'pl.x', name: 'Xray', version: '0.3.0', colorClass: 'c-y', icon: 'plugin', state: failedState });
      fns.forEach(f => f());
      const after = ((await cp(91, 'plugins.list')) as { ok: true; result: PluginRow[] }).result;
      const last = after.at(-1);
      check('PL-tombstone: an unfinished uninstall keeps a row (name, version, state) at the end of the list and is pushed', after.length === 5 && last?.id === 'pl.x' && last.name === 'Xray' && last.version === '0.3.0' && last.removable === true && last.on === false
        && JSON.stringify(last.uninstall) === JSON.stringify(failedState) && evs.filter(e => e.args[1] === 'plugins.changed').length === n1 + 1);
      check('HU-uninstall-gating: Retry on a tombstone reaches the uninstaller although the plugin is not registered', (await cp(91, 'plugins.uninstall', { id: 'pl.x' })).ok && ran.includes('pl.x'));
      tomb.push({ id: 'pl.a', name: 'Alpha', version: '2.1.0', colorClass: 'c-x', icon: 'plugin', state: failedState });
      const reg2 = ((await cp(91, 'plugins.list')) as { ok: true; result: PluginRow[] }).result.find(r => r.id === 'pl.a');
      check('PL-tombstone: a run whose plugin is still registered (step 1 failed) keeps its state on the registered row', JSON.stringify(reg2?.uninstall) === JSON.stringify(failedState) && reg2?.name === 'Alpha');
      tomb.length = 0; ran.length = 0;
      const ok = await cp(91, 'plugins.uninstall', { id: 'pl.a' });
      check('HU-uninstall-gating: an installed plugin reaches the uninstaller, and a failed run is retried although it is no longer registered', ok.ok && (ok.result as { phase: string }).phase === 'done' && (await cp(91, 'plugins.uninstall', { id: 'pl.gone' })).ok && ran.join() === 'pl.a,pl.gone');
      // The form's Play: a declared key with Play and a value of its enum; the plugin hears the declared keys only
      const pv = await cp(91, 'plugin.previewSetting', { id: 'pl.c', key: 's', values: JSON.parse('{"s": "y", "v": 7, "t": "q", "stray": 1, "__proto__": {"x": 1}}') });
      check('HU-preview: the plugin hears the form, declared keys only', pv.ok && JSON.stringify(pv.result) === '{"heard":true}' && JSON.stringify(previews) === JSON.stringify([['pl.c', 's', { s: 'y', t: 'q', v: 7 }]]), JSON.stringify(previews));
      const badp = await Promise.all([cp(91, 'plugin.previewSetting', { id: 'pl.c', key: 't', values: { t: 'q' } }), cp(91, 'plugin.previewSetting', { id: 'pl.c', key: 's', values: { s: 'nope' } }), cp(91, 'plugin.previewSetting', { id: 'pl.c', key: 's', values: 'x' }), cp(91, 'plugin.previewSetting', { id: 'pl.a', key: 'n', values: { n: 1 } })]);
      check('HU-preview: a key without Play, a value outside the enum and a bad form are bad_params', badp.every(r => code(r) === 'bad_params') && previews.length === 1, JSON.stringify(badp));
      check('HU-preview: a call from view:characters is not_permitted', code(await cp(92, 'plugin.previewSetting', { id: 'pl.c', key: 's', values: { s: 'y' } })) === 'not_permitted');
      check('HU-preview: an unknown plugin is not_found', code(await cp(91, 'plugin.previewSetting', { id: 'no.such', key: 's', values: { s: 'y' } })) === 'not_found');
      // The schema form calls
      const fm = await cp(91, 'plugin.settingsForm', { id: 'pl.a' });
      const v = (fm.ok ? fm.result : {}) as { kind?: string; pluginId?: string; name?: string; version?: string; colorClass?: string; fields?: { key: string; value: unknown; widget: string }[] };
      check('HU-settings-form: the form view carries the plugin, its colour class and the fields with their values', fm.ok && v.kind === 'form' && v.pluginId === 'pl.a' && v.name === 'Alpha' && v.version === '2.1.0' && v.colorClass === 'c-x' && v.fields?.[0].key === 'n' && v.fields[0].value === 3 && v.fields[0].widget === 'number', JSON.stringify(fm).slice(0, 200));
      check('HU-settings-form: the form waits for the stored-value check', readied.length === 1);
      const nn = await cp(91, 'plugin.settingsForm', { id: 'pl.b' });
      check('HU-settings-form: a plugin with no schema is kind none, an unknown id is not_found, a bad id is bad_params, another window is not_permitted',
        nn.ok && (nn.result as { kind: string }).kind === 'none' && code(await cp(91, 'plugin.settingsForm', { id: 'nope' })) === 'not_found' && code(await cp(91, 'plugin.settingsForm', {})) === 'bad_params' && code(await cp(91, 'plugin.settingsForm', { id: 5 })) === 'bad_params' && code(await cp(92, 'plugin.settingsForm', { id: 'pl.a' })) === 'not_permitted');
      const badv = await Promise.all([cp(91, 'plugin.saveSettings', { id: 'pl.a', values: 'x' }), cp(91, 'plugin.saveSettings', { id: 'pl.a', values: [1] }), cp(91, 'plugin.saveSettings', { id: 'pl.a', values: null }), cp(91, 'plugin.saveSettings', { id: 'pl.a' }), cp(91, 'plugin.saveSettings', { id: 7, values: {} })]);
      check('HU-save-settings-picks: values that are not an object are bad_params and nothing is saved', badv.every(r => code(r) === 'bad_params') && saved.length === 0, badv.map(code).join());
      check('HU-save-settings-picks: a call from view:characters is not_permitted', code(await cp(92, 'plugin.saveSettings', { id: 'pl.a', values: { n: 1 } })) === 'not_permitted' && saved.length === 0);
      check('HU-save-settings-picks: an unknown plugin is not_found', code(await cp(91, 'plugin.saveSettings', { id: 'nope', values: { n: 1 } })) === 'not_found' && saved.length === 0);
      const okr = await cp(91, 'plugin.saveSettings', { id: 'pl.a', values: JSON.parse('{"n": 4, "__proto__": {"x": 1}}') });
      check('HU-save-settings-picks: the values reach setSettings without __proto__, and its errors come back', okr.ok && JSON.stringify((okr.result as { errors: object }).errors) === '{}' && saved.length === 1 && JSON.stringify(saved[0]) === '["pl.a",{"n":4}]' && !Object.hasOwn(saved[0][1], '__proto__'), JSON.stringify(saved));
      const er = await cp(91, 'plugin.saveSettings', { id: 'pl.a', values: { n: 99 } });
      check('HU-save-settings-picks: field errors are returned as data', er.ok && JSON.stringify((er.result as { errors: object }).errors) === '{"n":"Must be between 1 and 10."}');
      const many = await cp(91, 'plugin.saveSettings', { id: 'pl.a', values: Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`k${i}`, 1])) });
      check('HU-save-settings-picks: a patch with more than 64 keys is bad_params', code(many) === 'bad_params');
    }
    // HU-settings-unknown: a key getSettings leaves out (unknown) shows its stored value when the form's rules accept it, else
    // its default, and says the value is not confirmed; `ready` resolving nothing means no unknown key.
    {
      const SENTENCE = 'Saved value not confirmed: the plugin treats this setting as unset until you change it and save.';
      const hs = new Map<string, Fn>();
      const sv = new HostUiServer({ handle: (ch, fn) => { hs.set(ch, fn); } });
      sv.attach({ id: 95, send: () => {} }, 'main');
      const man = { name: 'Unk', version: '1.0.0', contributes: {} } as unknown as ManifestV1;
      let unknown: { keys: string[]; stored: Record<string, unknown> } | void = undefined;
      registerPluginsUi(sv, {
        registry: { manifestOf: id => (id === 'pl.u' ? man : undefined), dirOf: () => undefined }, order: { ids: () => [], onChange: () => {} },
        prefs: { isDisabled: () => false, isMuted: () => false }, grants: { get: () => undefined }, stateOf: () => 'stopped', popped: () => false, colorClass: () => 'c-u', removable: () => false,
        uninstaller: { run: async id => ({ id, phase: 'done', step: 4, label: '' }), has: () => false, tombstones: () => [], onChange: () => {} }, onDropped: () => {},
        settings: {
          preview: () => false, get: () => ({ other: false }), ready: async () => unknown, set: async () => ({ errors: {} }),
          schema: () => ({ type: 'object', properties: {
            flag: { type: 'boolean', default: true, description: 'Share the stock.' }, miss: { type: 'boolean', default: true }, str: { type: 'boolean', default: true },
            long: { type: 'boolean', default: true, description: 'x'.repeat(400) }, other: { type: 'boolean', default: true, description: 'Other.' },
            mode: { type: 'string', enum: ['a', 'b'], default: 'a' }, n: { type: 'integer', minimum: 1, maximum: 10, default: 5 }, t: { type: 'string', default: 'd' },
            empty: { type: 'string', default: 'd' }, nul: { type: 'string', default: 'd' },
            fit: { type: 'boolean', default: true, description: 'y'.repeat(203) }, sur: { type: 'boolean', default: true, description: '\u{1D538}'.repeat(250) },
          } }),
        },
      });
      const call = async (): Promise<Record<string, { value: unknown; help?: string }>> => {
        const r = await (hs.get('host:call')!({ sender: { id: 95 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, 'plugin.settingsForm', { id: 'pl.u' }, false) as Promise<HostReply>);
        const fields = (r.ok ? (r.result as { fields?: { key: string; value: unknown; help?: string }[] }).fields : undefined) ?? [];
        return Object.fromEntries(fields.map(f => [f.key, f]));
      };
      const none = await call();
      check('HU-settings-unknown: ready resolving nothing shows the values and defaults with no sentence', none.flag?.value === true && none.other?.value === false && Object.values(none).every(f => !(f.help ?? '').includes(SENTENCE)), JSON.stringify(none).slice(0, 300));
      unknown = { keys: ['flag', 'miss', 'str', 'long', 'mode', 'n', 't', 'empty', 'nul', 'fit', 'sur'], stored: { flag: false, str: 'yes', long: false, mode: 'zzz', n: 99, t: 'kept', empty: '', nul: null } };
      const f = await call();
      const ends = (k: string): boolean => (f[k]?.help ?? '').endsWith(SENTENCE);
      check('HU-settings-unknown: a stored false of an unknown key is shown as false, with the sentence after its description', f.flag?.value === false && f.flag.help === `Share the stock. ${SENTENCE}`, JSON.stringify(f.flag));
      check('HU-settings-unknown: an unknown key with no stored value shows its default and the sentence as its help', f.miss?.value === true && f.miss.help === SENTENCE, JSON.stringify(f.miss));
      check('HU-settings-unknown: a stored value the form refuses shows the default, with the sentence', f.str?.value === true && ends('str') && f.mode?.value === 'a' && ends('mode') && f.n?.value === 5 && ends('n'), JSON.stringify([f.str, f.mode, f.n]));
      check('HU-settings-unknown: an accepted stored text is shown', f.t?.value === 'kept' && ends('t'), JSON.stringify(f.t));
      check('HU-settings-unknown: a long description is cut first; the help ends with the whole sentence within 300 characters', f.long?.value === false && ends('long') && Array.from(f.long.help ?? '').length <= 300 && (f.long.help ?? '').startsWith('xxx'), String(f.long?.help?.length));
      // HU-settings-unknown-edges: an empty and a null stored text of an optional text field; the help cut at its exact edge and
      // on surrogate pairs.
      check('HU-settings-unknown-edges: an optional text field shows a stored empty text as empty, with the sentence', f.empty?.value === '' && ends('empty'), JSON.stringify(f.empty));
      // The host cannot store a null (applySettings deletes it, the worker check refuses it), so a stored null is no real value: the default stays.
      check('HU-settings-unknown-edges: a stored null of an optional text field keeps the default, with the sentence', f.nul?.value === 'd' && ends('nul'), JSON.stringify(f.nul));
      const cps = (k: string): string[] => Array.from(f[k]?.help ?? '');
      check('HU-settings-unknown-edges: a description of exactly 203 code points is not cut and the help is exactly 300 code points',
        f.fit?.help === `${'y'.repeat(203)} ${SENTENCE}` && cps('fit').length === 300, String(cps('fit').length));
      const sur = f.sur?.help ?? '';
      check('HU-settings-unknown-edges: a description of surrogate pairs is cut without splitting a pair, within 300 code points, ending with the sentence',
        ends('sur') && cps('sur').length <= 300 && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(sur) && sur.startsWith('\u{1D538}'.repeat(202) + '\u2026 '), `${cps('sur').length} ${sur.slice(0, 8)}`);
      check('HU-settings-unknown: a key not in keys has no sentence', f.other?.value === false && f.other.help === 'Other.', JSON.stringify(f.other));
    }
    // an unsupported platform is unavailable
    const hs4 = new Map<string, Fn>();
    const s7 = new HostUiServer({ handle: (ch, fn) => { hs4.set(ch, fn); } });
    s7.attach({ id: 61, send: () => {} }, 'main');
    registerOsUi(s7, { settings: st, platform: 'darwin', probe: new OsProbe(cynodFake, 'darwin'), names: () => new Map(), configurePortal: async () => {}, hotkeys: { onChange: () => {}, all: () => [] } });
    const dl = await (hs4.get('host:call')!({ sender: { id: 61 }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, 'hotkeys.list', {}, false) as Promise<HostReply>);
    check('HU-hotkeys-darwin: an unsupported platform reads unavailable', code(dl) === 'unavailable', code(dl));
    // the portal dialog call: cynod `unsupported` reads unavailable, anything else internal
    const errs: string[] = [];
    for (const e of [{ code: 'unsupported' }, { code: 'sidecar_down' }, new Error('x')]) {
      try { await portalConfigurer({ call: () => Promise.reject(e) })(); errs.push('ok'); } catch (x) { errs.push(String((x as { code?: unknown }).code)); }
    }
    let called = '';
    await portalConfigurer({ call: async (m: string) => { called = m; } })();
    check('HU-portal-configure-map: unsupported -> unavailable, others -> internal, success calls hotkeys.portalConfigure', errs.join() === 'unavailable,internal,internal' && called === 'hotkeys.portalConfigure', errs.join() + called);
    const down = new OsProbe({ async call<T>(): Promise<T> { throw new Error('down'); } }, 'linux');
    await down.refresh();
    const win = new OsProbe(cynodFake, 'win32');
    await win.refresh();
    check('HU-os-probe: cynod down gives an unknown tray; Windows asks nothing', down.trayVisible === null && down.portalVersion === 0 && win.trayVisible === null && calls.length === 2 + 0, calls.join());
  }

  // ---- the permissions window: prompt.answerBatch rules 1-9 and PromptUi under a batch --------------------------
  {
    let pcall!: (e: IpcEvt, m: unknown, p: unknown, g?: unknown) => Promise<HostReply>;
    const server = new HostUiServer({ handle: (_c, fn) => { pcall = fn as typeof pcall; } });
    const events: string[] = [];
    const wcs: Record<string, number> = { main: 71, 'popout:a': 72, 'popout:b': 73 };
    for (const [win, id] of Object.entries(wcs)) server.attach({ id, send: (_ch: string, ev: unknown, data: unknown) => { events.push(`${win}:${String(ev)}:${data === null ? 'null' : typeof data === 'boolean' ? String(data) : (data as { id: string }).id}`); } }, win as WindowId);
    const from = (win: string): IpcEvt => ({ sender: { id: wcs[win] }, senderFrame: { url: 'eve-host://app/index.html', parent: null } });
    let windows: WindowId[] = ['main', 'popout:a', 'popout:b'];
    const focused = new Set<string>(['main']);
    const log: string[] = [];
    const esiLog: string[] = [];
    let avoid: Rect | null = null;
    // main 0..1000 x 0..700; a is on a second monitor; b overlaps the main window's lower right
    const bounds: Record<string, Rect> = { main: { x: 0, y: 0, width: 1000, height: 700 }, 'popout:a': { x: 3000, y: 0, width: 600, height: 500 }, 'popout:b': { x: 900, y: 500, width: 600, height: 500 } };
    const deferred: (() => void)[] = [];
    const flush = () => { while (deferred.length > 0) deferred.shift()!(); };
    const q = new PromptQueue<PromptView>({ defer: fn => { deferred.push(fn); } });
    const esi = {
      has: () => true, drawn: (id: string) => esiLog.push(`drawn:${id}`), focused: () => {}, blurred: () => {}, input: () => {},
      cancel: (id: string) => esiLog.push(`cancel:${id}`), fail: (id: string) => esiLog.push(`fail:${id}`), answer: () => false,
    } as unknown as EsiConfirms;
    const ui = new PromptUi({
      server, queue: q, windows: () => windows, isFocused: w => focused.has(w), flash: w => log.push(`flash:${w}`), unflash: w => log.push(`unflash:${w}`),
      minimized: () => false, mainPlugin: () => null, bounds: w => (windows.includes(w) ? bounds[w] : undefined), pinned: () => false,
      setShieldPin: (w, on) => log.push(`pin:${w}:${on}`), setRequest: (w, t) => log.push(`request:${w}:${t ?? '-'}`),
      hideView: (id, r) => log.push(`hide:${id}:${r}`), unhideView: (id, r) => log.push(`unhide:${id}:${r}`),
      overlays: { hideAll: r => log.push(`hideAll:${r}`), restoreAll: r => log.push(`restoreAll:${r}`), setAvoid: r => { avoid = r; } },
      characters: () => ({ groups: [], locked: false }), known: ids => ids.every(i => i === 7001), size: () => ({ width: 1280, height: 800 }),
      showMain: () => { log.push('showMain'); }, esi,
    });
    ui.refresh();
    const line = (kind: PermLine['kind'], key: string): PermLine => ({ kind, title: kind, detail: '', mono: [], optional: { key } });
    const view = (id: string, pluginId: string, over: Partial<PromptView> = {}): PromptView => ({
      id, pluginId, name: pluginId.toUpperCase(), version: '1', colorClass: 'c-fit', kind: 'install', lines: [], unchanged: [], charactersAsked: false, source: 'bundled', ...over,
    });
    // One window of three: `one` (bundled, asks characters, an optional notifications line), `two` (Marketplace: needs its tick, an optional network line),
    // `three` (bundled). Every round cancels the last window and opens a fresh one with new ids.
    const answered = new Map<string, unknown>();
    let round = 0;
    const tick = () => new Promise<void>(r => { setImmediate(r); });
    const reopen = async (noSource = false): Promise<{ bid: string; a: string; b: string; c: string }> => {
      for (const p of ['one', 'two', 'three']) q.cancel(p);
      round++;
      const [a, b, c] = [`a${round}`, `b${round}`, `c${round}`];
      const vs = [view(a, 'one', { charactersAsked: true, charactersLevel: 'all', lines: [line('notifications', 'notifications')] }),
        view(b, 'two', { source: 'market', lines: [line('network', 'network:https://two.example')] }), view(c, 'three')];
      if (noSource) delete (vs[2] as { source?: string }).source;
      for (const v of vs) void q.enqueue(v.pluginId, v, v.id, { batchable: true }).then(x => { answered.set(v.id, x); }, () => { answered.set(v.id, 'cancelled'); });
      flush();
      await tick();
      return { bid: q.currentBatch()?.id ?? '', a, b, c };
    };
    const ab = async (win: string, params: unknown, gesture = true): Promise<string> => {
      const r = await pcall(from(win), 'prompt.answerBatch', params, gesture);
      await tick();
      return r.ok ? 'ok' : String(r.error?.code);
    };
    // A refused answer resolves nothing and leaves the window as it was.
    const refused = async (label: string, mk: (w: { bid: string; a: string; b: string; c: string }) => { win?: string; params: unknown; gesture?: boolean }, code: string) => {
      const w = await reopen();
      const { win = 'main', params, gesture = true } = mk(w);
      const got = await ab(win, params, gesture);
      const none = [w.a, w.b, w.c].every(i => !answered.has(i)) && q.currentBatch()?.id === w.bid;
      check(label, w.bid !== '' && got === code && none, `${got} ${[w.a, w.b, w.c].map(i => JSON.stringify(answered.get(i) ?? null)).join(' ')} ${q.currentBatch()?.id}`);
    };
    type W = { bid: string; a: string; b: string; c: string };
    const all = (w: W, over: Record<string, Record<string, unknown>> = {}): Record<string, unknown>[] =>
      [{ id: w.a, decision: 'allow', ...over.a }, { id: w.b, decision: 'allow', ticked: true, ...over.b }, { id: w.c, decision: 'allow', ...over.c }];

    // rule 1: only the window that shows the batch answers it
    await refused('PW-R1-wrong-window', w => ({ win: 'popout:a', params: { id: w.bid, entries: all(w) } }), 'not_permitted');
    // rule 2: the batch id is the open window's
    await refused('PW-R2-stale-id', w => ({ params: { id: 'b-0', entries: all(w) } }), 'not_permitted');
    await refused('PW-R2-id-not-a-string', w => ({ params: { id: 7, entries: all(w) } }), 'not_permitted');
    await refused('PW-R2-id-missing', w => ({ params: { entries: all(w) } }), 'not_permitted');
    // rule 3: the entries are exactly the batch's members, each once
    await refused('PW-R3-params-not-an-object', () => ({ params: null }), 'bad_params');
    await refused('PW-R3-entries-not-an-array', w => ({ params: { id: w.bid, entries: { [w.a]: 'allow' } } }), 'bad_params');
    await refused('PW-R3-entries-empty', w => ({ params: { id: w.bid, entries: [] } }), 'bad_params');
    await refused('PW-R3-missing-id', w => ({ params: { id: w.bid, entries: all(w).slice(0, 2) } }), 'bad_params');
    await refused('PW-R3-extra-id', w => ({ params: { id: w.bid, entries: [...all(w), { id: 'z9', decision: 'allow' }] } }), 'bad_params');
    await refused('PW-R3-duplicate-id', w => ({ params: { id: w.bid, entries: [...all(w), { id: w.c, decision: 'deny' }] } }), 'bad_params');
    await refused('PW-R3-entry-id-not-a-string', w => ({ params: { id: w.bid, entries: [...all(w).slice(0, 2), { id: 3, decision: 'allow' }] } }), 'bad_params');
    await refused('PW-R3-entry-not-an-object', w => ({ params: { id: w.bid, entries: [...all(w), null] } }), 'bad_params');
    await refused('PW-R3-max-batch-plus-one', w => ({ params: { id: w.bid, entries: [...all(w), ...Array.from({ length: MAX_BATCH - 2 }, (_, i) => ({ id: `x${i}`, decision: 'deny' }))] } }), 'bad_params');
    await refused('PW-R3-unknown-top-level-key', w => ({ params: { id: w.bid, entries: all(w), all: true } }), 'bad_params');
    // rule 4: allow or deny; channels and trusted never batch; no other key
    await refused('PW-R4-decision', w => ({ params: { id: w.bid, entries: all(w, { c: { decision: 'maybe' } }) } }), 'bad_params');
    await refused('PW-R4-channels', w => ({ params: { id: w.bid, entries: all(w, { c: { channels: ['Local'] } }) } }), 'bad_params');
    await refused('PW-R4-trusted', w => ({ params: { id: w.bid, entries: all(w, { c: { trusted: true } }) } }), 'bad_params');
    await refused('PW-R4-unknown-key', w => ({ params: { id: w.bid, entries: all(w, { c: { source: 'bundled' } }) } }), 'bad_params');
    // rule 5: declined, allow only, the entry's own optional keys
    await refused('PW-R5-declined-not-optional', w => ({ params: { id: w.bid, entries: all(w, { a: { declined: ['esi:esi-skills.read_skills.v1'] } }) } }), 'bad_params');
    await refused('PW-R5-declined-other-entrys-key', w => ({ params: { id: w.bid, entries: all(w, { a: { declined: ['network:https://two.example'] } }) } }), 'bad_params');
    await refused('PW-R5-declined-on-deny', w => ({ params: { id: w.bid, entries: all(w, { a: { decision: 'deny', declined: ['notifications'] } }) } }), 'bad_params');
    await refused('PW-R5-declined-not-an-array', w => ({ params: { id: w.bid, entries: all(w, { a: { declined: 'notifications' } }) } }), 'bad_params');
    await refused('PW-R5-declined-too-many', w => ({ params: { id: w.bid, entries: all(w, { a: { declined: Array.from({ length: 129 }, () => 'notifications') } }) } }), 'bad_params');
    // rule 6: selected, as prompt.answer checks it
    await refused('PW-R6-selected-empty', w => ({ params: { id: w.bid, entries: all(w, { a: { selected: [] } }) } }), 'bad_params');
    for (const bad of [0, -1, 1.5])
      await refused(`PW-R6-selected-${bad}`, w => ({ params: { id: w.bid, entries: all(w, { a: { selected: [bad] } }) } }), 'bad_params');
    await refused('PW-R6-selected-unknown-character', w => ({ params: { id: w.bid, entries: all(w, { a: { selected: [9999] } }) } }), 'bad_params');
    await refused('PW-R6-selected-without-charactersAsked', w => ({ params: { id: w.bid, entries: all(w, { c: { selected: [7001] } }) } }), 'bad_params');
    await refused('PW-R6-selected-on-deny', w => ({ params: { id: w.bid, entries: all(w, { a: { decision: 'deny', selected: [7001] } }) } }), 'bad_params');
    await refused('PW-R6-selected-too-many', w => ({ params: { id: w.bid, entries: all(w, { a: { selected: Array.from({ length: MAX_SELECTED + 1 }, () => 7001) } }) } }), 'bad_params');
    // rule 7: a plugin that is not bundled is allowed only with its tick
    await refused('PW-R7-non-bundled-allow-without-tick', w => ({ params: { id: w.bid, entries: all(w, { b: { ticked: undefined } }) } }), 'not_permitted');
    await refused('PW-R7-ticked-not-true', w => ({ params: { id: w.bid, entries: all(w, { b: { ticked: 'yes' } }) } }), 'bad_params');
    // keys that are only special to a careless object walk: an own `__proto__` (JSON.parse makes it own) and `constructor` are unknown keys, so the whole answer is refused
    await refused('PW-R4-own-proto-key', w => ({ params: { id: w.bid, entries: all(w).map((e, i) => (i === 2 ? JSON.parse(`{"id":${JSON.stringify(e.id)},"decision":"allow","__proto__":{"ticked":true}}`) as Record<string, unknown> : e)) } }), 'bad_params');
    await refused('PW-R4-constructor-key', w => ({ params: { id: w.bid, entries: all(w, { c: { constructor: { name: 'x' } } }) } }), 'bad_params');
    await refused('PW-R5-declined-proto-name', w => ({ params: { id: w.bid, entries: all(w, { a: { declined: ['__proto__'] } }) } }), 'bad_params');
    // an entry with no source is not bundled: it needs its tick like a Marketplace plugin
    {
      const w = await reopen(true);
      const noTick = await ab('main', { id: w.bid, entries: [{ id: w.a, decision: 'allow' }, { id: w.b, decision: 'allow', ticked: true }, { id: w.c, decision: 'allow' }] });
      const none = !answered.has(w.c) && q.currentBatch()?.id === w.bid;
      const ticked = await ab('main', { id: w.bid, entries: [{ id: w.a, decision: 'allow' }, { id: w.b, decision: 'allow', ticked: true }, { id: w.c, decision: 'allow', ticked: true }] });
      check('PW-R7-no-source-needs-tick', w.bid !== '' && noTick === 'not_permitted' && none && ticked === 'ok' && JSON.stringify(answered.get(w.c)) === '{"decision":"allow"}', `${noTick} ${ticked} ${JSON.stringify(answered.get(w.c) ?? null)}`);
    }
    // rule 9: any Allow needs a user gesture
    await refused('PW-R9-allow-without-gesture', w => ({ params: { id: w.bid, entries: all(w, { a: { decision: 'deny' }, b: { decision: 'deny', ticked: undefined } }) }, gesture: false }), 'not_permitted');
    {
      const w = await reopen();
      const got = await ab('main', { id: w.bid, entries: [{ id: w.a, decision: 'deny' }, { id: w.b, decision: 'deny' }, { id: w.c, decision: 'deny' }] }, false);
      check('PW-R9-deny-only-without-gesture', got === 'ok' && [w.a, w.b, w.c].every(i => JSON.stringify(answered.get(i)) === '{"decision":"deny"}') && q.currentBatch() === null,
        `${got} ${[w.a, w.b, w.c].map(i => JSON.stringify(answered.get(i) ?? null)).join(' ')}`);
    }
    // rule 8: each member gets its own answer; a Deny is only { decision: 'deny' }; selected is de-duplicated, declined becomes the optional set
    {
      const w = await reopen();
      const got = await ab('main', { id: w.bid, entries: [{ id: w.a, decision: 'allow', selected: [7001, 7001], declined: ['notifications'] }, { id: w.b, decision: 'allow', ticked: true }, { id: w.c, decision: 'deny', ticked: true }] });
      const [ra, rb, rc] = [w.a, w.b, w.c].map(i => JSON.stringify(answered.get(i) ?? null));
      check('PW-R8-answers-per-entry', got === 'ok' && ra === JSON.stringify({ decision: 'allow', selected: [7001], declined: fromKeys(['notifications']) }) && rb === '{"decision":"allow"}' && rc === '{"decision":"deny"}', `${got} ${ra} ${rb} ${rc}`);
    }

    // ---- PromptUi under a batch
    events.length = 0; log.length = 0;
    focused.delete('main');
    const flashed = ui.flashes;
    const w = await reopen();
    check('PW-5a-batch-to-main-only', w.bid !== '' && events.includes(`main:prompt.batch:${w.bid}`) && !events.some(e => e.startsWith('popout:') && e.includes(':prompt.batch:')) &&
      !events.some(e => /prompt\.show:[abc]\d/.test(e)), events.join());
    const cbMain = (await pcall(from('main'), 'prompt.currentBatch', {})) as HostReply & { result?: PromptBatch | null };
    const cbPop = (await pcall(from('popout:a'), 'prompt.currentBatch', {})) as HostReply & { result?: PromptBatch | null };
    check('PW-5a-currentBatch-only-main', cbMain.ok && cbMain.result?.id === w.bid && cbMain.result.entries.map(e => e.id).join() === [w.a, w.b, w.c].join() && cbPop.ok && cbPop.result === null);
    check('PW-5a-request-and-one-flash', log.filter(x => x === 'request:main:Permission request · 3 plugins').length === 1 && log.filter(x => x === 'flash:main').length === 1 && ui.flashes === flashed + 1, log.join());
    check('PW-5a-avoid-main-bounds', JSON.stringify(avoid) === JSON.stringify(bounds.main));
    check('PW-5a-shields-under-batch-id', log.includes(`pin:popout:b:true`) && log.includes(`hide:b:shield:${w.bid}`) && !log.includes('pin:popout:a:true') && ui.showing(), log.join());
    focused.add('main');
    const toMain = await pcall(from('popout:a'), 'prompt.toMain', { id: w.a });
    const single = await pcall(from('main'), 'prompt.answer', { id: w.a, decision: 'allow' });
    await tick();
    check('PW-5a-showInMain-and-answer-refused', !toMain.ok && !single.ok && single.error?.code === 'bad_params' && !answered.has(w.a) && q.currentBatch()?.id === w.bid);
    // an ESI write confirmation behind the window is not drawn and opens nothing
    log.length = 0; events.length = 0;
    void q.enqueue('e', view('e1', 'e', { kind: 'esiWrite', source: undefined }), 'e1').catch(() => {});
    await tick();
    check('PW-5a-esi-behind-batch-waits', !esiLog.some(x => x.endsWith(':e1')) && !log.includes('showMain') && !events.some(e => e.includes('prompt.show:e1')) && q.currentBatch()?.id === w.bid, `${esiLog.join()} | ${log.join()} | ${events.join()}`);
    q.cancel('e');
    // main closed, a pop-out open: the window does not form; the head shows alone there
    log.length = 0; events.length = 0;
    windows = ['popout:a'];
    ui.refresh();
    await tick();
    check('PW-5a-main-closed-single-in-popout', q.currentBatch() === null && q.current()?.id === w.a && events.includes(`popout:a:prompt.show:${w.a}`) && !events.some(e => e.startsWith('popout:') && e.includes(':prompt.batch:')), events.join());
    // main opens again: the single prompt on screen stays single (recheck forms nothing while a single prompt is current) and moves to main, the pop-out
    // is cleared; once it is answered the two left form a new window (a new id) in main
    log.length = 0; events.length = 0;
    windows = ['main', 'popout:a', 'popout:b'];
    ui.refresh();
    await tick();
    const stays = q.currentBatch() === null && q.current()?.id === w.a && events.includes(`main:prompt.show:${w.a}`) && events.includes('popout:a:prompt.show:null');
    const okA = await pcall(from('main'), 'prompt.answer', { id: w.a, decision: 'deny' });
    await tick();
    const again = q.currentBatch();
    check('PW-5a-main-reopens-forms-batch', stays && okA.ok && again !== null && again.id !== w.bid && again.ids.join() === [w.b, w.c].join() && events.includes(`main:prompt.batch:${again.id}`), events.join());
    // answered: the window closes in main, the title bar and the flash go back
    log.length = 0; events.length = 0;
    const done = await ab('main', { id: again?.id, entries: [{ id: w.b, decision: 'deny' }, { id: w.c, decision: 'deny' }] }, false);
    check('PW-5a-teardown', done === 'ok' && events.includes('main:prompt.batch:null') && log.includes('request:main:-') && log.includes('unflash:main') && !ui.showing(), `${done} ${log.join()} | ${events.join()}`);
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  suite.end();
  process.exit();
}
main().catch(e => { console.log('FAIL selftest crashed', String((e as Error)?.message ?? e)); process.exit(1); });
