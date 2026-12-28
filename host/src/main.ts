import { waitVaultUsable } from './vaultwait';
import { app, BaseWindow, dialog, ipcMain, Menu, powerMonitor, session, screen as eScreen, shell, webContents } from 'electron';
import { applyAppMenu } from './appmenu';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fetchBounded } from './fetchbounded';
import { Portraits, type PortraitDeps } from './portraits';
import { Cynod } from './cynod';
import { openAuthorizeUrl, parseCallbackPort, CALLBACK_PORT, CLIENT_ID } from './authurl';
import fs from 'node:fs';
import os from 'node:os';
import { TEST_BUILD } from './buildinfo';
import { LogFile, safeError, teeConsole } from './logfile';
import { installCrashLog } from './crashlog';
import { allowSecondInstance, appListenerPorts, hardenStartup, installSignalQuit } from './hardening';
import { occlusionSwitches } from './pageprefs';
import { appId, ensureDesktopEntry, removeDesktopIntegration } from './desktopentry';
import { EGRESS_SENSORS, PROFILE_ERROR_TITLE, appRoot, bundledThemesDir, cynodBin, datasetsDir, devEnv, egressTestSwitches, iconsDir, installedPluginsDir, isRemovable, pluginDirs, profileErrorText, profileFor, stripProductEnv, themesDir } from './paths';
import type { Profile } from './paths';
import { PluginHost, spawnEgressProc } from './plugins';
import { EgressHost } from './egresshost';
import { firstRunGrants, requested, withProviders } from './grants';
import { optionalKeys, optionalOf } from './optional';
import type { Granted, PermissionPrompter } from './grants';
import { PromptQueue, groupCharacters, productChannelAsk, productPrompter } from './prompts';
import { PromptUi, mainOpenResult } from './hostui/prompt';
import { EsiConfirms, esiWritePrompt } from './hostui/esiconfirm';
import { permLines, permSummary, optionalOnly, capName } from './permtext';
import type { ManifestV1 } from './manifest';
import { onboardingEnabled, OnboardingStore, decideFirstRun } from './onboarding';
import { iconFor, paletteClass } from './appearance';
import { coded } from './errors';
import { HostUiServer } from './hostui/server';
import { MainWindow } from './mainwindow';
import { PinLayer } from './pinlayer';
import { WindowStateStore } from './windowstate';
import { electronScreen, labelledDisplays } from './osscreen';
import { windowSession } from './oswindows';
import { registerSchemes, serveHostPages, lockHostSession, withRailAttr } from './hostscheme';
import { VaultService, grantsForVault, plannedScopes } from './vaultservice';
import type { CynodCall } from './vaultservice';
import { GroupsStore, pruneOnVaultChange } from './groups';
import { wireVaultPause } from './clipboard';
import { disposeStorage, flushAll, forgetStorage, onFlushAll } from './storage';
import { PendingUninstalls, Uninstaller, storeDeps, withFault } from './uninstall';
import type { UninstallFault } from './uninstall';
import { registerPluginsUi } from './hostui/settings-plugins';
import { wireFlushOnExit } from './exitflush';
import { resolveTestMode } from './testmodeflag';
import { TrayController, handleMainClosed, makeQuit } from './tray';
import { registerViewSlot } from './viewslot';
import { HostLayer, registerLayer } from './hostlayer';
import { PopoutManager } from './popouts';
import { HostViewWindow } from './hostviewwindow';
import { restoreGate } from './restoregate';
import { makeWake } from './wake';
import { registerPalette } from './hostui/palette';
import type { NotificationItem, PluginSourceView, PromptView, Rect, WindowId } from '../shared/hostui';
import { ToastWindows, SNAPSHOT_LIMIT_MS } from './toasts';
import { snapshotSource, type ScreenDisplay, type SnapshotCounts } from './toastanchor';
import { registerToastPos } from './hostui/settings-notify';
import { OsProbe, portalConfigurer, probePortFor, registerOsUi } from './hostui/settings-os';
import { registerPrivacyUi } from './hostui/settings-privacy';
import { dbFileBytes } from './storepath';
import { capNotifier, registerAiUi } from './hostui/settings-ai';
import type { HotkeyBackend } from './hotkeys';
import { snapshotWindows } from './windows';
import { StatusModel, registerNotify } from './hostui/notifyui';
import { EsiPauseNotices, GAVE_UP_NOTICE, LOCKED_NOTICE, VAULT_NOTICE, VaultNotice } from './hostnotices';
import { CallGate, HOST_ESI_ID, PresenceService, hostEsiGet, nameEsiGet } from './presence';
import type { EsiGet } from './presence';
import { NameCache } from './presencenames';
import { PresenceSnapshot } from './presencesnap';
import type { ClipboardPort } from './clipboard';
import { DISCORD_URL, HomeModel, registerHome } from './hostui/home';
import { CharactersModel } from './characters/model';
import { CharactersUiPrefs } from './characters/uiprefs';
import { CharacterOrder, byOrder, idsByOrder } from './characters/order';
import { RoundController } from './characters/rounds';
import { ReauthAsks } from './characters/reauthasks';
import { emitToCharacterPages, registerCharacters } from './hostui/characters';
import type { ProductHandle } from './testmode-tray';
import { appearanceFile, lateHtmlAttrs, lateThemesCss, wireAppearance } from './themes/wire';
import { textZoom } from './textzoom';
import { quitInstall, startAppUpdater } from './updater/wire';
import { InstallRecords } from './market/records';
import { MarketClient, MarketStateFile } from './market/client';
import { appInstaller, appMarketDeps, appMarketShots, appPluginUpdates, appUpdateCheck, installRecordsFile, installedPluginRules, marketThemeOf, wireUpdateCheck } from './market/wire';
import type { PluginUpdates } from './market/updates';
import { marketDir, revocationThemes } from './market/wire';
import { Revocations } from './market/revocation';
import { SourcePlugins, firstRunEligible, sourceHoldOf } from './market/sourceplugins';
import { appMarketSources, marketConfig, revocationSources } from './market/wire';
import type { MarketSources, SourceStore } from './market/sources';
import { isSourceHold } from './loader';
import { registerMarket, registerMarketInstall, registerMarketSources, registerMarketUpdates, sourceStatesOf } from './hostui/market';
import type { MarketUiSources } from './hostui/market';
import { addressOf, pluginSourceOf, rowSourceOf, sourceIndexOf } from './hostui/sourceview';
import type { Updater } from './updater/updater';
import { sessionEnv } from './updater/apply';
import { registerUpdatesUi } from './hostui/updates';
import { reattachTrigger } from './thumbmanager';
import { DevFolderStore, DevPluginLoader } from './devfolder';
import { registerDevUi } from './hostui/settings-dev';
import { watchDir } from './loader';
import type { FileDialogs } from './files';
import { AiService } from './ai/service';
import { setClaudeCwd } from './ai/providers/claudecli';
import { AiSettingsStore } from './ai/settings';
import { DATAAPI_ORIGIN, DataApiBroker } from './ai/dataapi';
import { DatasetBroker } from './ai/datasets';
import { FitEngine, realDeps as fitRealDeps } from './fitengine';
import { UsageStore } from './ai/usage';
import { VaultSecrets } from './ai/secrets';

// desktopCapturer hangs on a Wayland session even with --ozone-platform=x11 (it probes the PipeWire portal);
// reporting an X11 session makes it enumerate XWayland windows.
// The original value is kept for the sidecar: its xdg-open must start the browser in the real session type.
const realSessionType = process.env.XDG_SESSION_TYPE;
// The plugin egress proxies run in their own utility process, started by the first plugin start. Every quit ends it for good
// first (quitApp, before-quit, exitApp), so its exit is never taken for a crash (no "network stopped", no restart); the plugins are going anyway.
const egress = new EgressHost(spawnEgressProc);
// The app's own listeners, which no plugin reaches through its proxy: told before any plugin host exists.
const callbackPort = TEST_BUILD ? parseCallbackPort(process.env.EVECYNO_CALLBACK_PORT) : CALLBACK_PORT;
egress.reserve(appListenerPorts({ callbackPort, packaged: app.isPackaged, debugSwitch: app.commandLine.getSwitchValue('remote-debugging-port'), inspectorPort: process.debugPort }));
// app.exit() fires neither before-quit nor the process 'exit' event, so every product exit goes through here: plugin storage
// is written lazily and must reach the disk first.
let aiRef: AiService | undefined; // the AI service: every quit path aborts its open streams, so a claude-cli child does not outlive the app
// The plugin databases' processes (plugins.ts `store`, API 1.12.0): every quit path closes them (graceful, 1 s, then killed) next to the egress process; they also end with main.
let storeStop: (() => Promise<void>) | undefined;
let fitStop: (() => Promise<void>) | undefined;
const exitApp = (code: number): void => { aiRef?.abortEverything(); egress.stopAll(); void storeStop?.(); void fitStop?.(); flushAll(); app.exit(code); };
hardenStartup(app, { argv: process.argv, packaged: app.isPackaged, exit: c => process.exit(c) }); // before any profile, lock, window or sidecar: debugging switches refused, every renderer sandboxed, one renderer per site
// --remove-desktop-integration: only our marked entry and icons go, and the app exits before any profile, lock, window or sidecar.
if (process.argv.includes('--remove-desktop-integration')) { console.log('DESKTOP_INTEGRATION_REMOVED', removeDesktopIntegration({ env: process.env, home: os.homedir(), testBuild: TEST_BUILD })); process.exit(0); }
// shell.openExternal would start the browser with the faked x11 session type of the test modes; on Linux use the real one.
const openInBrowser = async (u: string): Promise<void> => {
  if (process.platform !== 'linux') { await shell.openExternal(u); return; }
  // A failed launch (no xdg-open, a non-zero exit) rejects, so the round ends with `internal`.
  await new Promise<void>((resolve, reject) => {
    const p = spawn('xdg-open', [u], {
      detached: true, stdio: 'ignore',
      env: sessionEnv(process.env, realSessionType),
    });
    // xdg-open normally exits at once; one that waits for the browser is taken as launched after 3 s.
    const t = setTimeout(resolve, 3000);
    p.once('error', e => { clearTimeout(t); reject(e); });
    p.once('exit', code => { clearTimeout(t); if (code === 0 || code === null) resolve(); else reject(new Error('xdg-open failed')); });
    p.unref();
  });
};
if (process.platform === 'linux') process.env.XDG_SESSION_TYPE = 'x11';
// X11 is forced by the Linux launcher wrapper (scripts/after-pack.cjs): Chromium picks the Ozone backend before this
// file runs, so a switch added here would only change the reported value.

// The Electron profile (with it the SingletonLock), cynod's sibling data dir and the keychain service: profileFor (paths.ts) is
// the only way to them. Product: <appData>/eve-cyno-desktop, env and flag ignored. Test build: a --test= run gets a throwaway
// profile under tmp, a plain start <appData>/eve-cyno-desktop-test; never the product's. Must run before anything reads userData.
// The profile, its directory and Electron's switch to it are one step. Any throw in it ends the start at once with exit 1, before any lock,
// window or sidecar: TEST_PROFILE_UNSAFE in a test build (its default would reach the product's), PROFILE_UNUSABLE in the product,
// each with the error's code (a file where the directory should be: EEXIST). Uncaught, the script would stop here and Electron would run on
// with its default userData, <appData>/eve-cyno-desktop: the product's root. app.exit before ready ends the process at once; process.exit
// is the fallback should it ever return.
// A start the user made (no --test= mode: the product always, a test build's plain start) also shows an error box with the code and the
// folder before it exits; a --test= run only prints its line. Electron allows the box before ready: Windows shows it, while on Linux
// Electron writes it to stderr until the app is ready (a known limit, docs/platform-notes.md). A throw from the box still ends the start.
const resolvedMode = resolveTestMode(process.argv, TEST_BUILD);
let profile: Profile;
let profileDir: string | null = null;
try {
  profile = profileFor(TEST_BUILD, resolvedMode, process.env, app.getPath('appData'), os.tmpdir(), appRoot());
  profileDir = profile.userData;
  for (const name of profile.refused) console.error('TEST_PROFILE_REFUSED', name); // the variable's name only, never its value
  fs.mkdirSync(profile.userData, { recursive: true });
  app.setPath('userData', profile.userData);
} catch (e) {
  const code = String((e as { code?: string })?.code ?? 'error');
  console.error(TEST_BUILD ? 'TEST_PROFILE_UNSAFE' : 'PROFILE_UNUSABLE', code);
  if (resolvedMode === null) { try { dialog.showErrorBox(PROFILE_ERROR_TITLE, profileErrorText(code, profileDir)); } catch { /* the start still ends below */ } }
  exitApp(1); process.exit(1);
}
const userData = profile.userData;
for (const k of ['EVECYNO_CLIENT_ID', 'EVECYNO_CALLBACK_PORT']) if (!(k in stripProductEnv(process.env, TEST_BUILD))) delete process.env[k];
const cynodEnv: Record<string, string> = {
  CYNOD_DATA_DIR: profile.cynodData,
  CYNOD_APP_ID: appId(TEST_BUILD),
  CYNOD_HOST_VERSION: app.getVersion(),
  CYNOD_KEYCHAIN_SERVICE: profile.keychainService,
};

registerSchemes(); // both custom schemes, one call, before app is ready

export const testMode = resolvedMode ?? '';

// DNS is an egress channel the proxy cannot see: a plugin's <link rel=dns-prefetch href=https://<data>.attacker.example>
// makes Chromium's network service resolve the name itself (getaddrinfo), around CSP, webRequest and the proxy.
// Allowed plugin hosts are resolved by the proxy (CONNECT), so no renderer-side name needs a local lookup. Everything
// the host's own windows load is listed here; every other name fails to resolve without a lookup.
// Dev-only: EVECYNO_DEV_DNS_BLOCK=0 switches the rule off (the egress test's DNS leak control). The egress test of a test build (packaged
// too) excludes its sensors, the sensor domain and the TEST-NET-1 remote target, so the same run shows that each channel is live.
if (app.isPackaged || devEnv('DNS_BLOCK') !== '0') {
  const keep = ['localhost', '127.0.0.1', '[::1]', ...(egressTestSwitches(TEST_BUILD, testMode).sensorExclusion ? EGRESS_SENSORS : [])];
  app.commandLine.appendSwitch('host-resolver-rules', ['MAP * ~NOTFOUND', ...keep.map(h => `EXCLUDE ${h}`)].join(' , '));
}

// A window that other windows cover must still draw where pageprefs says so (Linux: the multiclient frame layer; a Windows test build: test.ps1's map steps).
for (const [n, v] of occlusionSwitches(process.platform, TEST_BUILD)) app.commandLine.appendSwitch(n, v);

// Single instance: a second launch shows the running instance's main window.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  console.error('SINGLE_INSTANCE_LOCKED');
  app.quit();
}
// Every console line, and the sidecar's stderr, into <userData>/logs. Opened only with the lock held: a second launch must not rotate the running instance's file.
const appLog = new LogFile(path.join(userData, 'logs'));
const rawError = console.error; // the sidecar echo keeps console's stream-error safety and does not reach the file twice
if (gotLock) teeConsole(appLog); else appLog.close();
// An error nobody caught reaches the log file (Electron prints it, or shows its dialog, and keeps running; so does this).
installCrashLog(process, l => appLog.line(l), dialog.showErrorBox.bind(dialog)); // (a bound reference, not a call: selftest-paths counts the error boxes main.ts opens)
let cynodRef: Cynod | undefined;
let updaterRef: Updater | undefined; // the product's updater: installs at quit, after the sidecar exited
let marketUiStop: (() => void) | undefined; // removes the Marketplace page's listener on the index client (the quit path)
let marketRef: MarketClient | undefined; // the marketplace index client: stopped first in the quit path, so no check runs or writes during the exit
let prefsRef: { railOpen(): boolean } | undefined; // the plugin preferences, for the served pages' data-rail; undefined until the plugin host exists
let openMainRef: (() => Promise<boolean>) | undefined; // false: the main window could not be opened (mainOpenResult); never rejects
// Quit (the tray entry, or a closed main window with closeToTray off) ends the app: plugins stop, the sidecar stops, storage is flushed.
let quitting = false;
app.on('second-instance', (_e, argv) => {
  if (!allowSecondInstance(argv, app.isPackaged)) return; // a debugging switch of a packaged build: the running instance does not act on it
  if (quitting) return; // the app is on its way out (the wait for the sidecar's exit included): a second start brings nothing back
  if (!argv.includes('--hidden')) void openMainRef?.(); // a second --hidden start has nothing to show
});
let productMode = false;
let trayRef: TrayController | undefined;
// The quit's wait for the sidecar (quitInstall: up to CYNOD_STOP_WAIT_MS on Windows) hides every window first, so the app looks gone at once.
// A hidden window still counts as open: window-all-closed does not fire.
const hideAllWindows = (): void => { for (const w of BaseWindow.getAllWindows()) { try { w.hide(); } catch { /* destroyed meanwhile */ } } };
const quitApp = makeQuit({ onQuit: () => { quitting = true; marketUiStop?.(); marketRef?.stop(); aiRef?.abortEverything(); egress.stopAll(); void storeStop?.(); void fitStop?.(); }, stopCynod: () => cynodRef?.stop(), destroyTray: () => trayRef?.destroy(), flush: () => {}, exit: quitInstall({ updater: () => updaterRef, cynod: () => cynodRef, exit: exitApp, waitExit: process.platform === 'win32', onWait: hideAllWindows }) });
// Logout and app.quit() end the app too: closing the main window then must not look like a user close.
app.on('before-quit', () => { quitting = true; aiRef?.abortEverything(); egress.stopAll(); void storeStop?.(); void fitStop?.(); });
app.on('before-quit', () => { marketUiStop?.(); marketRef?.stop(); });

app.whenReady().then(async () => {
  if (!gotLock) return;
  // SIGTERM, SIGINT, SIGHUP: the one quit path, once. Only after ready: Electron puts its own handlers (app.quit) in place after main.js's first run. A test mode keeps that (clipboard restores the desktop's).
  if (testMode === '') installSignalQuit(process, quitApp, l => console.log(l));
  applyAppMenu(TEST_BUILD, Menu); // no application menu in a product build: its accelerators must not act on host and plugin windows
  lockHostSession(session.defaultSession);
  // eve-host://app/ pages (the privileged scheme is registered above); the theme getters are late-bound: the service exists once the product starts
  serveHostPages(path.join(__dirname, 'renderer', 'host'), { htmlAttrs: () => withRailAttr(lateHtmlAttrs(), () => prefsRef?.railOpen()), virtual: { '/themes.css': lateThemesCss } });
  if (process.platform === 'linux') {
    try { ensureDesktopEntry({ env: process.env, home: os.homedir(), execPath: process.execPath, testBuild: TEST_BUILD, iconDir: iconsDir() }); }
    catch (e) { console.error('DESKTOP_ENTRY_FAILED', String((e as { code?: string })?.code ?? 'error')); } // the portal bind degrades; the app still runs
  }
  if (TEST_BUILD && testMode === 'ozone') return (await import('./testmode-dispatch')).runOzone();
  // The step writes its own Chatlogs folder (testmode-intel.ts), and cynod reads the root from its environment once.
  if (TEST_BUILD && testMode === 'intel-plugin') process.env.EVE_LOGS_DIR ||= path.join(app.getPath('userData'), 'intel-evelogs');
  const cynod = new Cynod(cynodBin(), { ...cynodEnv, ...(realSessionType === undefined ? {} : { XDG_SESSION_TYPE: realSessionType }) }, { testBuild: TEST_BUILD, onStderr: l => { appLog.line('cynod: ' + l); rawError('[cynod]', l); } });
  // Plugin storage is written lazily: flush it before exit. A test mode's SIGTERM fires before-quit on Linux, so powerMonitor's
  // shutdown is a backup; session-end (Windows) is attached to every window the host creates.
  wireFlushOnExit(app, powerMonitor, () => BaseWindow.getAllWindows(), flushAll, () => updaterRef?.sessionEnding()); // a session end: no install
  app.on('before-quit', () => cynod.stop());
  cynodRef = cynod; // before the await: a quit signal during the start still stops the spawned sidecar
  await cynod.start();
  // Test modes load lazily: a product build never resolves (or ships) the modules that script the app (testmode-dispatch.ts).
  if (TEST_BUILD && testMode !== '') {
    const run = (await import('./testmode-dispatch')).dispatchCynodMode(testMode, cynod);
    if (run) return run.run as Promise<void> | void;
  }
  if (testMode === 'add') {
    // cynod probes the keychain after `serve` starts (up to 5 s): beginAdd before that answers keychain_unavailable.
    const usable = await waitVaultUsable((m) => cynod.call(m), Date.now, (ms) => new Promise<void>(r => setTimeout(r, ms)), 20000);
    if (!usable.ok) {
      console.log('ADD_RESULT', JSON.stringify({ code: usable.reason, duplicate: false }));
      exitApp(1);
      return;
    }
    const { attemptId, authorizeUrl } = await cynod.call<{ attemptId: string; authorizeUrl: string }>('vault.beginAdd', {});
    try {
      await openAuthorizeUrl(authorizeUrl, {
        clientId: (TEST_BUILD && process.env.EVECYNO_CLIENT_ID) || CLIENT_ID,
        port: callbackPort,
        open: openInBrowser,
      });
    } catch {
      console.log('ADD_RESULT', JSON.stringify({ code: 'internal', duplicate: false }));
      exitApp(1);
      return;
    }
    // Only the outcome is printed: never a name, an id or an owner hash.
    const r = await cynod.call<{ code?: string; duplicate?: boolean }>('vault.wait', { attemptId });
    console.log('ADD_RESULT', JSON.stringify({ code: r.code ?? '', duplicate: r.duplicate === true }));
    exitApp(0);
    return;
  }
  if (TEST_BUILD && testMode !== '') {
    const run = (await import('./testmode-dispatch')).dispatchProductMode(testMode, startProduct, cynod);
    if (run) return run.run as Promise<void> | void;
  }
  await startProduct({ hidden: process.argv.includes('--hidden') });
  if (TEST_BUILD) console.log('PRODUCT_READY'); // test builds only: the quit tests wait for the product to be up
}).catch(e => {
  try { console.error('FATAL', safeError(e)); } // the home directory is scrubbed from name, message and stack
  finally { exitApp(1); }
});

// The plugin window lives until quit, so this fires only for the other modes (a test mode closing its windows) and while quitting.
app.on('window-all-closed', () => { if (!productMode || quitting) app.quit(); });

// files.saveText / files.openText (API 1.1.0): Electron's own dialogs. The parent is the main window while it is shown (the dialog is modal
// to it and, on Windows, owned by it: it stays in front of the app). A hidden, minimised or closed main window is no parent, because on
// Windows a dialog owned by a minimised window is hidden with it. The title is the host's ("<plugin name>: Save file" / "Open file", files.ts)
// and the folder the user's Documents. The picked path stays in the host (files.ts); nothing here logs it.
function electronFileDialogs(main: () => BaseWindow | undefined): FileDialogs {
  const parent = (): BaseWindow | undefined => { const w = main(); return w && !w.isDestroyed() && w.isVisible() && !w.isMinimized() ? w : undefined; };
  const docs = (): string | undefined => { try { return app.getPath('documents'); } catch { return undefined; } };
  const filters = (extensions: string[]) => [{ name: extensions.map(e => `*.${e}`).join(', '), extensions }];
  return {
    async save(o) {
      const dir = docs();
      const options: Electron.SaveDialogOptions = { title: o.title, defaultPath: dir ? path.join(dir, o.defaultName) : o.defaultName, filters: filters(o.extensions), properties: ['showOverwriteConfirmation'] };
      const w = parent();
      const r = w ? await dialog.showSaveDialog(w, options) : await dialog.showSaveDialog(options);
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    async open(o) {
      const dir = docs();
      const options: Electron.OpenDialogOptions = { title: o.title, ...(dir ? { defaultPath: dir } : {}), filters: filters(o.extensions), properties: ['openFile'] };
      const w = parent();
      const r = w ? await dialog.showOpenDialog(w, options) : await dialog.showOpenDialog(options);
      return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0];
    },
    async confirm(o) {
      const options: Electron.MessageBoxOptions = { type: 'warning', title: o.title, message: o.message, detail: o.detail, buttons: [o.ok, 'Cancel'], defaultId: 1, cancelId: 1, noLink: true };
      const w = parent();
      const r = w ? await dialog.showMessageBox(w, options) : await dialog.showMessageBox(options);
      return r.response === 0;
    },
  };
}

/**
 * The product: the hidden plugin window and the plugin host, the tray, and the main window unless the start is hidden (`--hidden`
 * or the startHidden setting). Closing the main window destroys it and keeps the app in the tray, or quits (mainClosedAction).
 * `dirs` (the plugin directories), `prompter` (who decides new permissions; without it the permission prompt of the host UI does),
 * `openExternal` (the browser launch), `clipboardPort` (the clipboard the watch service polls) and `characters` (the permission prompt's
 * picker: fake vault characters, since the test vault is empty), `esiGet` (the presence service's ESI call) and `vaultCall` (the vault service's
 * and the group pruning's RPC: a scripted `hostapi/fakecynod.ts`; the sidecar's `vault.state` and `vault.changed` events are then not followed, a
 * test drives them through `ProductHandle.vault`), `onboarding` (the first-run wizard: off in test builds unless the mode asks for it) and `themeFile` (the theme file picker's answer) and `displays` (the displays the toast position and the monitor list see), `hotkeyBackend` (the hotkey backend), `trayWatcher` (whether a tray host is there; without it a --test= mode reads "unknown") and `portalConfigure` (stands for the portal's shortcut dialog and for a portal of version 2; without it a --test= mode has no portal dialog; a test build started without a mode asks cynod for both) and `uninstallFault` (a throw in an uninstall step, see `withFault`) are honoured in test builds only.
 */
export async function startProduct(o: { hidden: boolean; dirs?: string[]; installedDir?: string; prompter?: PermissionPrompter; openExternal?: (url: string) => Promise<void>; clipboardPort?: ClipboardPort; characters?: () => { id: number; name: string }[]; esiGet?: EsiGet; vaultCall?: CynodCall; onboarding?: boolean; themeFile?: () => Promise<string | null>; displays?: () => ScreenDisplay[]; hotkeyBackend?: HotkeyBackend; trayWatcher?: () => Promise<boolean>; portalConfigure?: () => Promise<boolean>; uninstallFault?: UninstallFault; devFolderPick?: () => Promise<string | null> }): Promise<ProductHandle> {
  const cynod = cynodRef;
  if (!cynod) throw new Error('startProduct: cynod is not running');
  productMode = true;
  // Plugins run in their own windowless host window: their views are background pages until the UI places them. It lives until quit
  // (a hidden window still counts as open, so the main window's `closed` handler, not window-all-closed, decides the app's end).
  const pluginWin = new BaseWindow({ show: false, width: 400, height: 300, title: 'EVE-Cyno plugins' });
  // New permissions are asked in the host UI: the request goes into the queue and the prompt page answers it. Test modes may bring their own prompter.
  let hostRef: PluginHost | undefined;
  const prompts = new PromptQueue<PromptView>();
  // An ESI fitting write waits for the user's press in the host's confirmation, an entry of the same queue. The view names the plugin by
  // its registered manifest (an unregistered plugin cannot write: the confirmation throws and the call is unavailable).
  const esiConfirms = new EsiConfirms({
    queue: prompts,
    view: (req, id) => {
      const m = hostRef?.registry.manifestOf(req.pluginId);
      if (!m) throw coded('unavailable', 'plugin is not registered');
      return esiWritePrompt(id, req, { version: m.version, colorClass: paletteClass(m) });
    },
  });
  // A confirmation is no permission question: "a prompt of the plugin is open" (permissions.request, the tile's Review, Settings > Privacy) leaves it out.
  const isQuestion = (v: PromptView): boolean => v.kind !== 'esiWrite';
  const questions = { has: (id: string): boolean => prompts.has(id, isQuestion), front: (id: string): void => prompts.front(id, isQuestion) };
  // An install's or a staged update's ask carries its staged manifest: the view is built from it, as the registry does not hold it yet. The Developer
  // folder (made after the prompter, read at each ask) names its plugin's route in the WebAssembly line.
  let devFolderRef: { isFolderPlugin(id: string): boolean } | undefined;
  const uiPrompter = productPrompter(prompts, () => hostRef, id => devFolderRef?.isFolderPlugin(id) === true);
  const vaultCall: CynodCall = (TEST_BUILD && o.vaultCall) || ((m, p, t) => cynod.call(m, p, t));
  const fakeVault = TEST_BUILD && o.vaultCall !== undefined;
  // The first-run wizard's step-4 sign-in also asks the scopes of the plugins still on; set once onboardingOpen exists.
  let firstRunAsks: () => Granted[] = () => [];
  const vault = new VaultService({
    call: vaultCall, open: (TEST_BUILD && o.openExternal) || openInBrowser, // a test build's `openExternal` also stands in for the sign-in browser
    clientId: (TEST_BUILD && process.env.EVECYNO_CLIENT_ID) || CLIENT_ID,
    port: callbackPort,
    // A granted scope the registry marks is asked per character, a required one too (grantsForVault).
    grants: () => grantsForVault(hostRef?.grants.all() ?? [], id => hostRef?.registry.state(id) !== undefined, id => hostRef?.registry.manifestOf(id)),
    planned: () => plannedScopes(firstRunAsks()),
    file: path.join(app.getPath('userData'), 'vault-queue.json'),
    ...(fakeVault ? {} : { events: cynod }), // cynod.started: a restarted sidecar is probed again
  });
  if (!fakeVault) {
    cynod.on('vault.state', (s: { available: boolean; reason?: string }) => {
      vault.setState(s); void vault.ensureScopes().catch(() => {}); // ensureScopes gates itself
      if (s.available || s.reason === 'sso_unavailable') void hostRef?.ownerDeletes.sweepOnce().catch(() => console.warn('STORE_SWEEP_FAILED')); // the list is real now; the start sweep may have been skipped while it was not
    });
    cynod.on('vault.changed', () => void vault.ensureScopes().catch(() => {}));
  }
  // Character groups are host data (groups.json); the UI reads and writes the store. A vault removal drops the id from every group.
  const groups = new GroupsStore(path.join(app.getPath('userData'), 'groups.json'));
  if (!fakeVault) pruneOnVaultChange(cynod, (m) => cynod.call(m), groups);
  const installedDir = (TEST_BUILD && o.installedDir) || installedPluginsDir(); // the seam: a test mode points it at a temp profile
  const pluginRoots = (TEST_BUILD && o.dirs) || pluginDirs(TEST_BUILD, undefined, testMode);
  const pendingUninstalls = new PendingUninstalls(path.join(app.getPath('userData'), 'uninstall-pending.json')); // a half-removed plugin is never loaded again
  const installRecords = new InstallRecords(installRecordsFile(app.getPath('userData')));
  const installedRules = installedPluginRules({ records: installRecords, installedDir,
    // Test builds only: a fixture (plugins.ts isFixture: `dev.evecyno.*`, added from a temp folder outside every scanned root) keeps reading as bundled, as it did before the built-in rule joined the source.
    isBuiltIn: id => isBuiltInPlugin(id) || (TEST_BUILD && id.startsWith('dev.evecyno.')) });
  let revocationsRef: Revocations | undefined; // made with the index client below, before any plugin is registered (startAll)
  let sourcePluginsRef: SourcePlugins | undefined; // made with the private sources below, before any plugin is registered (startAll)
  let sourceStoreRef: SourceStore | undefined; // the store the prompts' Source row reads, made with the private sources below
  let marketSourcesRef: MarketSources | undefined; // the private sources' index clients; the palette's "Browse the marketplace" reads them
  let pluginSourceRef: ((id: string) => PluginSourceView | undefined) | undefined; // the home tiles and the Plugins rows name a plugin's private source
  let pluginRowSourceRef: ((id: string) => PluginSourceView | undefined) | undefined; // every Plugins row's source line (also the official, file and folder lines)
  let updatesRef: PluginUpdates | undefined; // made with the installer below; the home tiles and the Plugins rows read its offers
  // The one rule for "a built-in plugin": its id is in a scanned root that is not the installed one. The installer, the updater, the market page and
  // the host's `data` namespace (API 1.3.0, which also asks the registry where the plugin was loaded from) all use it.
  const isBuiltInPlugin = (id: string): boolean => pluginRoots.some(r => r !== installedDir && fs.existsSync(path.join(r, id)));
  const aiBuiltIn = (id: string): boolean => isBuiltInPlugin(id) || (TEST_BUILD && id.startsWith('dev.evecyno.')); // the one rule for who may use Claude Code, shared by AiService and Settings > AI (a test build also counts its `dev.evecyno.*` fixtures, as installedRules does)

  // The AI chat host (API 1.4.0): settings and usage under <userData>/ai/ (saved at each change), the provider keys in the keychain through cynod.
  // The 80 % warning is a host notice (posted below, once the notification center exists; `aiNotice` is bound there).
  let aiNotice: (pluginId: string) => void = () => {};
  const aiDir = path.join(app.getPath('userData'), 'ai');
  const aiSettings = new AiSettingsStore(path.join(aiDir, 'settings.json'));
  // The keychain calls go the way the vault's do: cynod, or in a test build the scripted `vaultCall` (ui-settings scripts the secret calls).
  const aiSecrets = new VaultSecrets({ call: <T>(method: string, params?: unknown) => vaultCall(method, params) as Promise<T> });
  const aiUsage = new UsageStore(path.join(aiDir, 'usage.json'));
  const ai = new AiService({
    settings: aiSettings, usage: aiUsage, secrets: aiSecrets,
    log: l => console.log(l), notify: id => aiNotice(id),
    // Claude Code answers only a built-in plugin, by the host's one rule (a test build also counts its `dev.evecyno.*` fixtures, as installedRules does)
    builtIn: aiBuiltIn,
  });
  aiRef = ai;
  setClaudeCwd(path.join(app.getPath('userData'), 'claude-cli-cwd')); // the one empty folder every Claude Code turn runs in
  // Product A (the `dataapi` namespace): the user's data key is read from the keychain per request. Only a test build takes another base (the fake server).
  const fitEngine = new FitEngine(fitRealDeps(cynodBin(), l => appLog.line(l)));
  const dataApi = new DataApiBroker({ base: (TEST_BUILD && process.env.EVECYNO_TEST_DATAAPI_BASE) || DATAAPI_ORIGIN, secrets: aiSecrets, settings: aiSettings, log: l => console.log(l) });
  // The published datasets (`dataapi.dataset`, API 1.25.0): keyless, the same base; nothing is written under the profile before the first download.
  const datasets = new DatasetBroker({ base: (TEST_BUILD && process.env.EVECYNO_TEST_DATAAPI_BASE) || DATAAPI_ORIGIN, dir: datasetsDir(), userAgent: `EVE-Cyno/${app.getVersion()}`, log: l => console.log(l) });
  // A test build never reaches the real image server: the base is a closed loopback port until a test points it at its own server.
  const portraitDeps: PortraitDeps = { fetch: fetchBounded, dir: path.join(app.getPath('userData'), 'portraits'), now: Date.now, userAgent: `EVE-Cyno/${app.getVersion()}`, ...(TEST_BUILD ? { base: 'http://127.0.0.1:9', allowLoopbackHttp: true } : {}) };
  // The user's order of the characters, kept beside the other host settings: the picker, the palette, the chips, the Characters page and the plugins' lists follow it.
  const characterOrder = new CharacterOrder(path.join(app.getPath('userData'), 'character-order.json'));
  const portraits = new Portraits(portraitDeps);   // characters.portrait (API 1.7.0)
  // images.typeIcon (API 1.34.0): the same rules as the portraits; PluginHost adds the sde.types ids and the "Item images" switch.
  const typeIcons = { fetch: fetchBounded, dir: path.join(app.getPath('userData'), 'type-icons'), now: Date.now, userAgent: `EVE-Cyno/${app.getVersion()}`, ...(TEST_BUILD ? { base: 'http://127.0.0.1:9', allowLoopbackHttp: true } : {}) };
  const host = new PluginHost(pluginWin, cynod, () => {}, {
    windowSession: windowSession(process.env), // API 1.29.0 window moves: WAYLAND_DISPLAY decides (XDG_SESSION_TYPE is overwritten above and ignored)
    openLink: (TEST_BUILD && o.openExternal) || openInBrowser,
    // characters.open (API 1.17.0): the main window comes up, then the re-authorisation dialog of that character (as a hover card's button) or the Characters page
    // focused on it (as a chip). Called only after the method's checks; askWizard, nameOf, openMain and server are set below, before any plugin starts (startAll).
    openCharacters: (c, by) => {
      // the dialog names the plugin that asked, and its round is not pinned as the user's own
      // The host records which plugin asked: that round adds the plugin's per-character scopes; the page only passes byPlugin back.
      if (c.reauth !== undefined) { askWizard({ mode: 'reauth', characterId: c.reauth, by: capName(nameOf(by)), ask: reauthAsks.record(c.reauth, by) }); return; }
      void openMain().then(() => server.emit('characters.show', c.focus === undefined ? {} : { focus: c.focus }, 'main')).catch(() => {});
    },
    promptOpen: id => questions.has(id), // permissions.request (API 1.17.0): a prompt of the plugin up or queued is an open question
    dirs: pluginRoots, installedDir, isBuiltIn: isBuiltInPlugin, skipPlugin: id => pendingUninstalls.has(id), vault, groups, egress, portraits, typeIcons, characterOrder: () => characterOrder.ids(),
    // A plugin of the installed root named or authored like the host is not registered unless it is a first-party marketplace
    // install (its record matches its folder); the same source names it in its grant requests (the prompt's "signed" marker).
    admitPlugin: installedRules.admit, sourceOfPlugin: installedRules.sourceOf,
    originOfPlugin: installedRules.originOf, // the install record's facts for the registry's first-party verdict (firstpartyallow.ts)
    // The index those requests name (the prompt's Source row), from the install record and the source store (made below; until then, a
    // bound plugin's source is not known: never the official index).
    sourceIndexOfPlugin: id => sourceIndexOf(id, { records: installRecords, ...(sourceStoreRef !== undefined ? { store: sourceStoreRef } : {}) }),
    revokedPlugin: (id, v) => revocationsRef !== undefined && revocationsRef.revocationOf(id, v) !== null, // a revoked version is registered disabled
    // a plugin of a private source that is not live (removed, not known, held) is registered disabled; before the sources are made, held.
    sourceHeldPlugin: id => (sourcePluginsRef !== undefined ? sourcePluginsRef.holdOf(id) : sourceHoldOf(id, { records: installRecords })),
    prompter: (TEST_BUILD && o.prompter) || uiPrompter, channelAsk: productChannelAsk(prompts, () => hostRef),
    ...(TEST_BUILD && o.clipboardPort ? { clipboardPort: o.clipboardPort } : {}),
    ...(TEST_BUILD && o.hotkeyBackend ? { hotkeyBackend: o.hotkeyBackend } : {}),
    fileDialogs: electronFileDialogs(() => mainWindow.window()), // files.* (API 1.1.0); --test=files passes scripted dialogs to its own PluginHost
    ai, // ai.* (API 1.4.0); --test=ai passes a service over a fake provider to its own PluginHost
    fit: fitEngine, // fit.* (API 1.14.0); one engine child for every plugin, stopped in exitApp and on quit
    dataApi, // dataapi.* (API 1.4.0); --test=ai passes a broker over a fake Product A server
    datasets, // dataapi.dataset (API 1.25.0)
    esiConfirm: esiConfirms, // esi.saveFitting / esi.deleteFitting (API 1.24.0): the host's confirmation
  });
  hostRef = host;
  prefsRef = host.prefs;
  // A gesture grant pays for its holder's "Turns per ask" (Settings > AI), read once at each mint; wired before any plugin starts (startAll).
  host.os.grants.useTurns(id => aiSettings.askTurnsOf(id));
  storeStop = () => { host.ownerDeletes.stopRetries(); return host.store.stopAll(); };
  fitStop = () => fitEngine.stopAll();
  // A sleep or a display change can leave a DWM thumbnail dead; every live one is made again (after the overlays moved: OsServices
  // listens to the screen first). Capture slots (Linux) are left alone: a lost track reports unavailable, which the plugin retries.
  // One re-attach per burst (a resume brings display events too); a change of the work area alone moves nothing (reattachTrigger).
  const reattach = reattachTrigger(reason => host.os.thumbnails.reattachAll(reason));
  powerMonitor.on('resume', () => reattach.resume());
  eScreen.on('display-metrics-changed', (_e, _d, changed) => reattach.display(changed));
  host.grants.onChange((id, kind) => void vault.ensureScopes(kind === 'set' ? { pluginId: id } : undefined).catch(() => {})); // a grant change may queue re-auth; the call names the plugin of a set, a revoke names none
  host.grants.onChange(id => esiConfirms.cancelPlugin(id)); // any grant change of a plugin (a character or a scope may have left it) answers its open ESI write confirmations cancel
  wireVaultPause(vault, host.clipboard); // nothing on the clipboard is delivered while a sign-in round is pending
  const vaultInit = vault.init();
  void vaultInit.then(() => vault.ensureScopes()).catch(() => {});
  // The first-run wizard: shown once, to a profile with no file and no character. The permission prompts wait from the start (a plugin asks
  // as soon as it starts, long before the page is up) and come one by one when the wizard ends. A vault that cannot be read shows nothing (never nag).
  const onboardingFile = path.join(app.getPath('userData'), 'onboarding.json');
  const onboardingOn = onboardingEnabled(TEST_BUILD, o.onboarding, process.env);
  let onboardingOpen = false;
  let onboardingShow: Promise<boolean> = Promise.resolve(false);
  // The start's decision, one function for the start and the test-only onboardingTest.reread(), in this order: the file is read; a wizard that may show holds
  // the prompts at once, before the vault settles; the settled vault decides (characters: marked done); anything but `show` releases the hold. A profile that
  // must not see it releases at once (no hold at the start: nothing; a re-read ends the one an earlier wizard left). Returns the store it read.
  let decisions = 0; // a decision that a newer one has replaced (the test hook can start several) must not release the newer one's hold
  const decideOnboarding = (vaultReady: Promise<unknown>): OnboardingStore => {
    const mine = ++decisions;
    const store = new OnboardingStore(onboardingFile);
    onboardingOpen = onboardingOn && store.shouldShow(false);
    if (!onboardingOpen) { prompts.release('onboarding'); onboardingShow = Promise.resolve(false); return store; }
    prompts.hold('onboarding');
    onboardingShow = vaultReady.then(() => decideFirstRun({
      refresh: () => vault.init(), state: () => vault.state(), characterCount: () => vault.characters().length,
      now: Date.now, sleep: ms => new Promise<void>(r => setTimeout(r, ms)), timeoutMs: 20_000, // bounded like waitVaultUsable
    }).then(d => {
      if (d === 'done') store.markDone();
      return d === 'show';
    }), () => false).then(show => {
      if (!show && mine === decisions) { onboardingOpen = false; prompts.release('onboarding'); }
      return show;
    });
    return store;
  };
  let onboardingStore = decideOnboarding(vaultInit);
  // The required part only (firstRunGrants; optional items never join the first sign-in, selftest-vault VS-planned-optional).
  firstRunAsks = () => !onboardingOpen ? [] : firstRunGrants(host.registry.list().map(e => e.id), {
    eligible: id => firstRunEligible({ userOff: host.prefs.isDisabled(id), disabledBy: host.registry.disabledBy(id), granted: !!host.grants.get(id) }), // not a plugin held off by its source either
    manifestOf: id => host.registry.manifestOf(id), builtIn: isBuiltInPlugin,
  });
  let tray: TrayController | undefined;
  try { tray = new TrayController({ openMain: () => void openMain(), quit: quitApp, icon: path.join(__dirname, 'renderer', 'tray.png') }); }
  catch { console.error('TRAY_FAILED'); }
  trayRef = tray; // without a tray, closing the main window must end the app: nobody could reach it again
  // The host UI: typed IPC for the host pages, and the main window on top of it (window spots live in windows.json).
  const server = new HostUiServer(ipcMain, { log: m => console.warn(m) });
  // Appearance: packages, settings and the service; the native windows below take their colour from it. The windows do not exist yet,
  // so the recolour goes through a reference set once they do.
  let recolorWindows: () => void = () => {};
  const appearance = wireAppearance({
    server, addedDir: themesDir(), file: appearanceFile(app.getPath('userData')), bundledDir: bundledThemesDir(),
    ...(TEST_BUILD && o.themeFile ? { themeFile: o.themeFile } : {}),
    parent: () => mainWindow.window(), recolor: () => recolorWindows(), log: m => console.warn(m),
    broadcast: (event, perPlugin) => host.broadcast(event, perPlugin),
    themeOf: id => host.themeOf(id),
    textSizeFits: size => mainWindow.fitsSize(size),
  });
  host.themeFor = cls => appearance.parts().service.pluginInfo(cls); // `theme.get` (the late binding: the host is made before the service)
  const pinLayer = new PinLayer((id, on) => cynod.call<boolean>('windows.setPinLayer', { id, on }), process.platform, {
    position: id => cynod.call<{ x: number; y: number }>('windows.position', { id }),
    moveTo: (id, p) => cynod.call('windows.moveTo', { id, x: p.x, y: p.y }),
  }, undefined, () => eScreen.getAllDisplays().map(d => {
    const a = eScreen.dipToScreenPoint({ x: d.workArea.x, y: d.workArea.y });
    // The size is scaled by the display's own factor: the exclusive far corner can resolve to the next display, which may have another scale.
    return { x: a.x, y: a.y, width: Math.round(d.workArea.width * d.scaleFactor), height: Math.round(d.workArea.height * d.scaleFactor) };
  })); // physical pixels, as the X positions
  const windowState = new WindowStateStore(path.join(app.getPath('userData'), 'windows.json'));
  onFlushAll(() => windowState.flush());
  // Presence: polls only while a consumer is visible: the main window shown and not minimised, or the overview window open.
  const syncPresence = (): void => {
    const p = presenceRef;
    if (!p) return;
    if (mainWindow.boundsOf() !== undefined || overviewRef?.isOpen() === true) p.start(); else p.stop();
  };
  // Overlays never cover an active EVE-Cyno window. The three window kinds report every move, resize, focus, blur, show, hide, minimise and restore
  // through onVisibility; the bounds of the focused, visible, non-minimised ones go to the overlay manager (assigned once the windows exist).
  let syncHostRects = (): void => {};
  let overviewRef: HostViewWindow | undefined; // the overview's own window; the main window and the prompt queue need it before it exists
  let presenceRef: PresenceService | undefined;
  let pageGone: () => void = () => {}; // the main page was reset, crashed or closed: a dialog it showed is gone (set below)
  let resetWindow: (win: WindowId) => void = () => {}; // set below, once the view slots and the layer exist
  const mainWindow = new MainWindow({
    server, background: appearance.background, state: windowState, screen: electronScreen(process.platform), quitting: () => quitting, onVisibility: () => { promptUi?.refresh(); syncPresence(); syncHostRects(); }, hasTray: () => tray !== undefined, pinLayer,
    onDisplay: () => appearance.refitTextSizes(), // the window is on another work area: Settings greys out the text sizes that do not fit it
    // closing to the tray never destroys a plugin view; the window's slot and popups are forgotten, so a reopened page starts clean
    beforeClose: win => { host.parkWindow(win); resetWindow('main'); },
    onPageReset: () => { const w = mainWindow.window(); if (w) host.parkWindow(w); resetWindow('main'); pageGone(); },
    onClosed: () => {
      pageGone(); // the dialog went with the page: the overlays and the overview window's pin come back
      const s = host.os.settings.get();
      handleMainClosed(tray ? s : { ...s, closeToTray: false }, quitting, quitApp);
    },
  });
  let layerRef: HostLayer | undefined; // the layer needs the slots (shownIn) and the slots need the layer (onSlot)
  let toastsRef: ToastWindows | undefined; // the toasts need the main window, the pop-outs need the toasts
  let promptUi: PromptUi | undefined; // the windows tell it when they open, close or hide; it needs the windows
  textZoom.onChange(() => promptUi?.refresh()); // the compact prompt rule reads the CSS size, which a text size change moves
  let popoutsRef: PopoutManager | undefined; // the slots need the pop-out windows, the pop-outs need the slots (forget)
  // Ctrl+K in a plugin view opens the palette in the window that shows the view; when the last popup closes the view gets the keyboard back.
  let chordFrom: string | null = null;
  let keyboardView: string | null = null;
  const slots = registerViewSlot(server, host, id => (id === 'main' ? mainWindow.placeable() : popoutsRef?.windowOf(id)),
    {
      onSlot: (win, id) => layerRef?.onSlot(win, id),
      // The main window shows another plugin (or none) now: focus must not go back to the view that was parked.
      onChange: win => { if (win === 'main' && chordFrom !== null && slots.currentIn('main') !== chordFrom) chordFrom = null; if (win === 'main') promptUi?.refresh(); }, // a shielded main window hides what it shows next
    });
  const layer = new HostLayer({ host, shownIn: win => slots.currentIn(win) });
  layerRef = layer;
  resetWindow = win => { slots.forget(win); layer.reset(win); };
  // The host page takes the keyboard when a popup opens over a plugin view, but only in a window the user is in: a permission prompt that
  // rises in an unfocused window must not pull it to the front (webContents.focus() activates the window).
  registerLayer(server, layer, win => {
    if (win === 'main') { if (mainWindow.window()?.isFocused()) mainWindow.hostView()?.webContents.focus(); return; }
    const pid = win.startsWith('popout:') ? win.slice('popout:'.length) : null; // a pop-out the user is in takes the keyboard the same way (a prompt shows there)
    if (pid !== null && popoutsRef?.window(pid)?.isFocused()) popoutsRef.hostView(pid)?.webContents.focus();
    if (win === overviewRef?.id && overviewRef.window()?.isFocused()) overviewRef.hostView()?.webContents.focus(); // the overview window's card or dialog takes the keyboard the same way
  }, (win, refocus) => {
    // The keyboard goes back to the view the palette was opened over, but only in a window the user is in (webContents.focus() activates the
    // window) and not when the closing popup is about to show another view ("Open B").
    const had = keyboardView; // the view that had the keyboard when the first popup rose (a hover card nobody asked for; hiding the view dropped its focus)
    keyboardView = null;
    // The recorded view gets the keyboard back only if the host page does not hold it now: a click on a chip or in the card, a prompt answered, or a
    // palette opened by a click moved it to the host page since, and the user has moved on (the view may be about to go).
    const id = chordFrom ?? (win === 'main' && !mainWindow.hostView()?.webContents.isFocused() ? had : null);
    chordFrom = null;
    if (win === 'main' && refocus && id !== null && mainWindow.window()?.isFocused() && slots.currentIn('main') === id && host.isViewShown(id)) host.focusView(id);
  }, win => {
    const id = win === 'main' ? slots.currentIn('main') : null;
    keyboardView = id !== null && host.isViewShown(id) && host.isViewFocused(id) ? id : null;
  });
  // A window shows a suspended or stopped plugin: it is started; a failed start is logged by code only and shows the crash panel.
  const wake = makeWake({ restart: id => host.restart(id), state: id => host.registry.state(id), fail: id => home.fail(id), log: c => console.warn('PLUGIN_WAKE_FAILED', c) });
  const popouts = new PopoutManager({
    server, background: appearance.background, host, state: windowState, screen: electronScreen(process.platform), main: mainWindow, layer, forgetSlot: win => slots.forget(win),
    quitting: () => quitting, wake: id => wake(id), onTop: () => toastsRef?.raise(), onVisibility: () => { promptUi?.refresh(); syncHostRects(); }, pinLayer,
  });
  popoutsRef = popouts;
  // The character overview in its own window: a host window `view:characters`; its page holds no plugin view.
  const overview = new HostViewWindow({
    name: 'characters', title: 'EVE-Cyno - Characters', page: 'characters.html', server, background: appearance.background, state: windowState, screen: electronScreen(process.platform), main: mainWindow, layer,
    forgetSlot: win => slots.forget(win), quitting: () => quitting, onTop: () => toastsRef?.raise(), onVisibility: () => { promptUi?.refresh(); syncPresence(); syncHostRects(); }, backEvent: 'overview.show', pinLayer,
  });
  overviewRef = overview;
  const winOf = (win: WindowId): BaseWindow | undefined => (win === 'main' ? mainWindow.window() : win === overview.id ? overview.window() : popouts.windowOf(win));
  // Only an active (focused) EVE-Cyno window hides the overlays over it: focus leaving the host windows shows them again. A shown permission prompt
  // hides them always (the prompt's own avoid rect).
  syncHostRects = (): void => {
    host.noteShown();   // a window was shown, restored or moved: a view on screen restarts its memory-pressure clock
    const active = (win: WindowId, b: Rect | undefined): Rect[] => (b !== undefined && winOf(win)?.isFocused() ? [b] : []);
    host.os.overlays.setHostRects([
      ...active('main', mainWindow.boundsOf()), ...active(overview.id, overview.boundsOf()),
      ...popouts.openIds().flatMap(id => active(`popout:${id}` as WindowId, popouts.boundsOf(id))),
    ]);
    host.os.overlays.raiseAll(); // a host window took the focus or moved: the thumbnails stay above it
  };
  syncHostRects();
  overview.onChange(() => syncPresence());
  cynod.on('cynod.started', () => { for (const f of [() => mainWindow.resyncLayer(), () => popouts.resyncLayer(), () => overview.resyncLayer()]) { try { f(); } catch (e) { console.warn('PIN_RESYNC_FAILED', String((e as Error)?.name ?? 'error')); } } }); // a restarted sidecar: windows whose layer call failed meanwhile are put right
  host.registry.onState((id, st) => { if (st === 'disabled') popouts.close(id, { keepOpen: true }); }); // a switched-off or consent-denied plugin has no window, but keeps its "reopen at start" flag
  // A prompt whose plugin is switched off or replaced while it waits is moot; the asker gets `unavailable` and is asked again at the next start.
  host.registry.onState((id, st) => { const by = host.registry.disabledBy(id); if (st === 'disabled' && (by === 'user' || by === 'revoked')) prompts.cancel(id); }); // a revoked plugin's prompt too
  host.registry.onState((id, st) => { if (st === 'disabled' && isSourceHold(host.registry.disabledBy(id))) prompts.cancel(id); }); // a plugin whose source went too
  host.registry.onDropped(id => prompts.cancel(id));
  host.onHostChord(pluginId => {
    // Ctrl+K in a popped-out view: the main window comes to the front (the user asked) and opens the palette there.
    const pw = popouts.window(pluginId);
    if (pw && host.placedWindow(pluginId) === pw) { void openMain().then(() => server.emit('palette.open', {}, 'main')).catch(() => {}); return; }
    const w = mainWindow.window();
    if (!w || host.placedWindow(pluginId) !== w) return;
    chordFrom = pluginId;
    mainWindow.hostView()?.webContents.focus();
    server.emit('palette.open', {}, 'main');
  });
  host.onView(e => server.emit('view.state', e));
  // The home grid, the rail and the full view: the prompt queue replaces the interim `consentPending` answer.
  const home = new HomeModel({
    registry: host.registry, host, tiles: host.tiles, prefs: host.prefs, contributions: host.contributions,
    popped: id => popouts.isOpen(id),
    // A prompt waits in the queue, or the plugin's consent was denied (its tile offers Review, which asks again).
    consentPending: id => questions.has(id) || (host.registry.state(id) === 'disabled' && host.registry.disabledBy(id) === 'consent'),
    updateOf: id => updatesRef?.updateOf(id) ?? null, sourceOf: id => pluginSourceRef?.(id),
    // A revoked tile names the private source that revoked it (Revocations, made below; it calls `changed()` when the revocations change)
    revokedBy: id => { const m = host.registry.manifestOf(id); return m && revocationsRef ? revocationsRef.revokedBy(id, m.version) : undefined; },
  });
  prompts.onChange(() => home.changed());
  popouts.onChange(() => home.changed());
  registerHome(server, home, {
    registry: host.registry, host, prefs: host.prefs, contributions: host.contributions, popouts, wake,
    openExternal: (TEST_BUILD && o.openExternal) || openInBrowser, log: m => console.warn(m), prompts: questions,
  });
  // The permission prompt: which window shows it, the shields over the other pop-outs, the title bar's request state. The picker's
  // characters are the vault's (test builds: the fake ones the mode brings), grouped by the user's groups.
  const shown = (w: BaseWindow | undefined): boolean => !!w && !w.isDestroyed() && (w.isVisible() || w.isMinimized());
  const vaultChars = (): { id: number; name: string }[] => (TEST_BUILD && o.characters ? o.characters() : vault.characters().map(c => ({ id: c.id, name: c.name })));
  const pickerGroups = (): ReturnType<typeof groupCharacters> => {
    const order = characterOrder.ids();
    return groupCharacters(byOrder(vaultChars(), c => c.id, order), (host.groupsStore?.list() ?? []).map(g => ({ ...g, characterIds: idsByOrder(g.characterIds, order) })));
  };
  // "Add characters" in a permission prompt that needs a character while the vault has none: the queue holds while the add dialog is up (the dialog cannot rise
  // over a prompt), and the prompt comes back when the dialog closes. If the dialog never opens the hold ends after a while, so a prompt is never lost.
  let addHold: { seen: boolean; timer: ReturnType<typeof setTimeout> } | null = null;
  const endAddHold = (): void => { if (!addHold) return; clearTimeout(addHold.timer); addHold = null; prompts.release('add-characters'); };
  promptUi = new PromptUi({
    server, queue: prompts,
    addCharacters: () => {
      if (!addHold) { prompts.hold('add-characters'); addHold = { seen: false, timer: setTimeout(endAddHold, 20_000) }; }
      askWizard({ mode: 'add' });
    },
    windows: () => [...(shown(mainWindow.window()) ? ['main' as const] : []), ...popouts.openIds().filter(id => shown(popouts.window(id))).map(id => `popout:${id}` as const), ...(shown(overview.window()) ? [overview.id] : [])],
    isFocused: win => winOf(win)?.isFocused() ?? false,
    flash: win => { try { winOf(win)?.flashFrame(true); } catch { /* a window that cannot flash is no failure */ } },
    unflash: win => { try { winOf(win)?.flashFrame(false); } catch { /* idem */ } },
    minimized: win => winOf(win)?.isMinimized() ?? false,
    bounds: win => (win === 'main' ? mainWindow.boundsOf() : win === overview.id ? overview.boundsOf() : popouts.boundsOf(win.slice('popout:'.length))),
    pinned: win => (win === 'main' ? mainWindow.pinned() : win === overview.id ? overview.pinned() : popouts.pinned(win.slice('popout:'.length))),
    setShieldPin: (win, on) => { if (win === 'main') mainWindow.setShieldPin(on); else if (win === overview.id) overview.setShieldPin(on); else popouts.setShieldPin(win.slice('popout:'.length), on); },
    changed: () => toastsRef?.relayout(),
    mainPlugin: () => slots.currentIn('main'),
    setRequest: (win, text) => { if (win === 'main') mainWindow.setRequest(text); else if (win === overview.id) overview.setRequest(text); else popouts.setRequest(win.slice('popout:'.length), text); },
    hideView: (id, reason) => host.hideView(id, reason), unhideView: (id, reason) => host.unhideView(id, reason),
    overlays: host.os.overlays,
    characters: () => ({ groups: pickerGroups(), locked: !(TEST_BUILD && o.characters) && !vault.state().available }),
    known: ids => { const have = new Set(vaultChars().map(c => c.id)); return ids.every(i => have.has(i)); },
    // A window's content size (frameless: the window's), so a pop-out or the overview window under 480x400 draws the notice; "Show request" shows the main
    // window (openMain is made later)
    // The size is the CSS size the host page sees (DIP / text-size factor): 480x400 are CSS px.
    size: win => { const w = winOf(win); if (!w || w.isDestroyed()) return undefined; const b = w.getContentBounds(); return { width: Math.round(textZoom.cssWidth(b.width)), height: Math.round(textZoom.cssWidth(b.height)) }; },
    showMain: () => openMainRef?.(),
    // An ESI write confirmation with no own pop-out and no main window opens the main window; while quitting it is cancelled instead, and an
    // open that fails (showMain's result false) ends it with an error
    mainAvailable: () => !quitting && openMainRef !== undefined,
    // The confirmations, and the input events of the host page that draws one (a press counts only from a real input event of that page)
    esi: esiConfirms,
    watchInput: (win, fn) => {
      const view = win === 'main' ? mainWindow.hostView() : win === overview.id ? overview.hostView() : win.startsWith('popout:') ? popouts.hostView(win.slice('popout:'.length)) : undefined;
      const wc = view?.webContents;
      if (!wc || wc.isDestroyed()) return () => {};
      const onInput = (_e: unknown, input: { type?: unknown; modifiers?: unknown }): void => fn(input);
      wc.on('input-event', onInput);
      return () => { if (!wc.isDestroyed()) wc.off('input-event', onInput); };
    },
  });
  promptUi.refresh(); // no host window is open yet: the queue waits for one
  registerPalette(server, {
    registry: host.registry, contributions: host.contributions, log: m => console.warn(m), marketVisible: () => (marketSourcesRef ?? marketRef)?.visible() === true, // any source holding a verified catalog
    characters: {
      list: () => charactersModel.paletteList(), pending: () => vault.reauthCount(),
      open: id => void openMain().then(() => charactersModel.focus(id)).catch(() => {}), // the overview page itself comes with the overview
    },
  });
  // Notifications, toasts and the top bar's status area. Notices and rows are host-made; nothing here logs a name or a text.
  const center = host.notifications;
  let sidecarDown = false;
  const nameOf = (id: string): string => host.registry.manifestOf(id)?.name ?? 'A plugin';
  // The 80 % notice (once a month per plugin: UsageStore.takeWarning decided) is a host notice with fixed words, shown by the existing host toast.
  aiNotice = capNotifier({ settings: aiSettings, usage: aiUsage, nameOf, post: n => { center.post({ kind: 'host' }, n); } });
  const status: StatusModel = new StatusModel({
    registry: host.registry, contributions: host.contributions, esiPaused: () => esiNotices.count(), esiFailing: () => presence.failing(), vault: () => vault.state(),
    running: id => home.stateOf(id) === 'running', sidecarDown: () => sidecarDown, watching: () => host.clipboard.watching().map(nameOf), clipboardPaused: () => host.clipboard.paused(), log: m => console.warn(m),
    reauth: () => vault.reauthCount(), openReauth: () => askWizard({ mode: 'reauth' }),
  });
  vault.onList(() => status.changed()); // the queue moved: the `vault.reauth` row
  vault.onPending(() => status.changed()); // a round starts or ends: the row's count moves
  const esiNotices = new EsiPauseNotices({
    now: Date.now, names: nameOf,
    post: n => { const r = center.post({ kind: 'host' }, { ...n, severity: 'attention' }); return 'id' in r ? r.id : ''; },
    update: (id, n) => center.update(id, n) !== undefined,
  });
  // The host's own ESI identity: `eve-cyno.host.presence` with the five presence scopes. Public paths carry no character.
  const cynodEsiGet = hostEsiGet((m, p) => cynod.call(m, p), app.getVersion());
  const esiGet = (TEST_BUILD && o.esiGet) || cynodEsiGet;
  const presenceTimers = { set: (fn: () => void, ms: number) => { const t = setTimeout(fn, ms); t.unref(); return t; }, clear: (t: unknown) => clearTimeout(t as NodeJS.Timeout) };
  const presenceGate = new CallGate(Date.now, presenceTimers); // the name lookups and the presence calls share one pace
  const presenceNames = new NameCache(path.join(app.getPath('userData'), 'esi-names.json'), nameEsiGet(presenceGate, esiGet, () => presenceRef?.allowsCalls() ?? false), Date.now);
  const presenceSnapshot = new PresenceSnapshot(path.join(app.getPath('userData'), 'presence.json'), Date.now);
  const presence = new PresenceService({
    esiGet, characters: () => vault.characters(), names: presenceNames, now: Date.now, timers: presenceTimers, snapshot: presenceSnapshot,
    onList: fn => vault.onList(fn), gate: presenceGate, onChange: () => { charactersModel.changed(); status.changed(); }, // only called after the constructor, long after the model exists
    log: m => console.warn(m), // the field and the reason only
  });
  presenceRef = presence;
  // The characters view: the vault, the groups, the presence data and the user's UI choices as one view for the main window and the
  // overview window; the sign-in rounds with their chain and outcomes.
  const charactersUi = new CharactersUiPrefs(path.join(app.getPath('userData'), 'characters-ui.json'));
  const charactersModel = new CharactersModel({
    vault, groups, presence, names: presenceNames.view(), prefs: charactersUi, order: characterOrder, pluginName: nameOf, now: Date.now, timers: presenceTimers,
    portraits, emit: v => emitToCharacterPages(server, 'characters.changed', v), log: m => console.warn(m),
  });
  // The add-characters / re-authorisation dialog hides the plugin overlays while it is up; a page that reloads says closed.
  // A pinned overview window that overlaps the main window drops its always-on-top meanwhile, so the dialog is never under it.
  let wizardUp = false, wizardShieldedOverview = false;
  // A request for the dialog (status row, overview window, palette) is delivered as an event once the page has subscribed; one made while
  // the page is still loading waits and the page asks for it at start (`wizard.pending`).
  let wizardReady = false, wizardAsked: { mode: 'add' | 'reauth'; characterId?: number; by?: string; ask?: number } | null = null;
  // characters.open reauth: the plugin of each ask, by the number the dialog sends back, until the dialog closes (or the page goes).
  const reauthAsks = new ReauthAsks();
  const askWizard = (r: { mode: 'add' | 'reauth'; characterId?: number; by?: string; ask?: number }): void => {
    wizardAsked = r;
    void openMain().then(() => { if (wizardReady && wizardAsked) { const w = wizardAsked; wizardAsked = null; server.emit('wizard.open', w, 'main'); } }).catch(() => {});
  };
  const wizardOverlays = (open: boolean): void => {
    if (open === wizardUp) return;
    wizardUp = open;
    if (open) {
      host.os.overlays.hideAll('wizard');
      const o = overview.boundsOf(), m = mainWindow.boundsOf();
      if (overview.pinned() && o && m && o.x < m.x + m.width && m.x < o.x + o.width && o.y < m.y + m.height && m.y < o.y + o.height) { overview.setShieldPin(true, 'wizard'); wizardShieldedOverview = true; }
    } else {
      host.os.overlays.restoreAll('wizard');
      if (wizardShieldedOverview) { wizardShieldedOverview = false; overview.setShieldPin(false, 'wizard'); }
    }
  };
  pageGone = () => { wizardReady = false; rounds.stopChain(); wizardOverlays(false); endAddHold(); reauthAsks.clear(); };
  const rounds = new RoundController({ vault, emit: s => emitToCharacterPages(server, 'round.state', s), log: m => console.warn(m) });
  registerCharacters(server, {
    model: charactersModel, vault, groups, rounds, ownerDeletes: host.ownerDeletes, log: m => console.warn(m),
    view: { open: () => void overview.open().catch(() => {}), back: () => overview.back(), focus: () => overview.focus() },
    showMain: () => void openMain().catch(() => {}),
    addCharacters: () => askWizard({ mode: 'add' }),
    reauthInMain: characterId => askWizard({ mode: 'reauth', ...(characterId !== undefined ? { characterId } : {}) }),
    reauthAsker: (characterId, ask) => reauthAsks.asker(characterId, ask), pluginName: id => capName(nameOf(id)),
    about: { version: app.getVersion(), openDiscord: () => { void ((TEST_BUILD && o.openExternal) || openInBrowser)(DISCORD_URL).catch(() => {}); } },
    wizard: { setOpen: open => { if (!open && wizardUp) reauthAsks.clear(); wizardOverlays(open); if (addHold) { if (open) { addHold.seen = true; clearTimeout(addHold.timer); } else if (addHold.seen) endAddHold(); } }, pending: () => { wizardReady = true; const w = wizardAsked; wizardAsked = null; return w; } },
    onboarding: {
      state: async () => {
        if (!(await onboardingShow) || !onboardingOpen) return false;
        if (vault.characters().length > 0) { onboardingStore.markDone(); onboardingOpen = false; prompts.release('onboarding'); return false; } // a character was added meanwhile
        return true;
      },
      plugins: () => host.registry.list().map(e => e.id).flatMap(id => {
        const m = host.registry.manifestOf(id);
        if (!m) return [];
        const lines = permLines(withProviders(requested(m, isBuiltInPlugin(id), host.registry.firstPartyExempt(id)), host.services.providersFor(m)), {
          background: m.background === true, wasm: m.wasm === true, providers: host.services.providersFor(m), provides: (m.contributes.services?.length ?? 0) > 0,
          providerNames: pid => host.registry.manifestOf(pid)?.name ?? pid, characterCount: () => null,
        });
        return [{ id, name: m.name, colorClass: paletteClass(m), description: m.description ?? '', summary: permSummary(lines), ...(optionalOnly(lines, optionalKeys(optionalOf(m)).length) ? { optionalOnly: true } : {}), on: host.registry.disabledBy(id) !== 'user' }];
      }),
      setPlugin: (id, on) => {
        if (on && !onboardingOpen) throw coded('not_permitted', 'the first-run wizard is closed'); // after it, turning a plugin on goes through plugin.enable (Home); off stays free
        if (host.registry.state(id) === undefined) throw coded('not_found', 'plugin');
        host.registry.setEnabled(id, on).catch(e => console.warn(`onboarding.setPlugin failed: ${String((e as { code?: unknown })?.code ?? 'error')}`)); // enabling waits for a consent prompt: not awaited
      },
      finish: (_skipped, later) => { if (!later) onboardingStore.markDone(); onboardingOpen = false; prompts.release('onboarding'); },
    },
  });
  // Test builds: `reopen` shows the wizard again, as on a first start (the file is removed); `reread` takes the start's own decision again on the file and the
  // vault as they are (decideOnboarding, the function the start calls). Either way the page asks again when it reloads.
  const onboardingTest = {
    reopen: (): void => { if (!TEST_BUILD) throw coded('unavailable', 'test builds only'); fs.rmSync(onboardingFile, { force: true }); onboardingStore = new OnboardingStore(onboardingFile); onboardingOpen = true; onboardingShow = Promise.resolve(true); prompts.hold('onboarding'); },
    reread: (): void => { if (!TEST_BUILD) throw coded('unavailable', 'test builds only'); onboardingStore = decideOnboarding(vault.init()); },
    done: (): boolean => !onboardingStore.shouldShow(false),
  };
  onFlushAll(() => { presenceSnapshot.flush(); presenceNames.flush(); });
  syncPresence();
  const vaultNotice = new VaultNotice({
    later: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); },
    post: () => { center.post({ kind: 'host' }, { ...VAULT_NOTICE, severity: 'attention' }); },
  });
  vault.onChange(s => { vaultNotice.state(s); status.changed(); });
  host.clipboard.onWatchingChange(() => status.changed());
  home.onChange(() => status.changed()); // a crash or a restart moves a plugin's rows in or out
  cynod.on('esi.paused', (e: unknown) => {
    const pluginId = (e as { pluginId?: unknown } | null)?.pluginId, until = (e as { until?: unknown } | null)?.until;
    if (typeof pluginId !== 'string' || typeof until !== 'number' || !Number.isFinite(until)) return;
    esiNotices.paused({ pluginId, until });
    if (pluginId === HOST_ESI_ID) presence.paused(until);
    status.changed();
    const end = setTimeout(() => status.changed(), Math.max(0, until - Date.now()) + 100); // the row goes back to "ESI ok" when the pause ends
    end.unref();
  });
  cynod.on('cynod.gave_up', (reason?: string) => {
    sidecarDown = true;
    center.post({ kind: 'host' }, { ...(reason === 'locked' ? LOCKED_NOTICE : GAVE_UP_NOTICE), severity: 'alert' });
    status.changed();
  });
  const toastSnapshots: SnapshotCounts = { real: 0, standIn: 0 };
  // The displays with their labels (the `displays` seam stands in for the real screen in a test build); `screenListeners` hear every change.
  const screens = (): ScreenDisplay[] => (TEST_BUILD && o.displays ? o.displays() : labelledDisplays());
  const screenListeners: (() => void)[] = [];
  const screenChanged = (): void => { for (const f of [...screenListeners]) f(); };
  electronScreen(process.platform).onChange(screenChanged);
  const toasts = new ToastWindows({
    server, background: appearance.background, screen: electronScreen(process.platform), displays: screens, get: id => center.get(id), log: m => console.warn(m),
    motion: () => appearance.parts().service.motion(),
    pos: () => { const s = host.os.settings.get(); return { screen: s.toastScreen, corner: s.toastCorner, monitor: s.toastMonitor }; },
    // Where the active EVE client is; a test run never reads the real window list (a stand-in answers).
    snapshot: snapshotSource({ down: () => sidecarDown, standIn: testMode !== '', real: () => snapshotWindows(cynod, [], SNAPSHOT_LIMIT_MS), counts: toastSnapshots }),
    anchor: (): Rect | null => { const w = mainWindow.window(); return w && w.isVisible() && !w.isMinimized() ? w.getBounds() : windowState.main()?.bounds ?? null; }, // hidden to the tray: where it was
    focusedHost: (): Rect | null => {
      const f = BaseWindow.getAllWindows().find(w => !w.isDestroyed() && w.isFocused());
      // A focused pop-out (pinned over the game) counts like an active client. The main window needs no rule: its own corner is the fallback.
      const popout = f && (popouts.openIds().some(pid => popouts.window(pid) === f) || overview.window() === f); // the overview window counts like a pop-out
      return f && popout && !f.isMinimized() ? f.getBounds() : null;
    },
    avoid: (): Rect | null => promptUi?.promptBounds() ?? null, // never over the dialog of a permission prompt
  });
  toastsRef = toasts;
  // One window group that fails to recolour must not skip the others (a code is logged, never a value).
  recolorWindows = () => {
    for (const [name, f] of [['main', () => mainWindow.recolor()], ['popouts', () => popouts.recolor()], ['overview', () => overview.recolor()], ['toasts', () => toasts.recolor()]] as const) {
      try { f(); } catch { console.warn('RECOLOR_FAILED', name); }
    }
  };
  host.onOverlayTop = () => toasts.raise();
  // A plugin's toast waits while a permission prompt shows (it must not pull the eye or sit over the dialog); it stays in the panel as unread.
  // A notice of EVE-Cyno itself still toasts.
  // Only while the prompt is in front of the user (its window visible, not minimised, focused): a consent pending behind the game must not
  // silence alerts. The newest held toast shows once when the prompt is no longer in front (one toast, not a burst).
  let heldToast: NotificationItem | undefined;
  const releaseHeld = (): void => { const n = heldToast; if (n && !promptUi?.inFront()) { heldToast = undefined; toasts.show(n); } };
  center.onAdded((n, toast) => {
    if (!toast) return;
    if (n.source !== 'host' && promptUi?.inFront()) heldToast = n; else toasts.show(n);
  });
  prompts.onChange(releaseHeld);
  // The sample toast of Settings > Notifications is shown by the toast windows only: no panel, no bell, no mute.
  center.onSample(n => toasts.show(n));
  registerToastPos(server, {
    settings: host.os.settings, displays: screens, onDisplays: fn => { screenListeners.push(fn); }, relayout: () => toasts.relayout(),
    sample: async () => { center.sample(); await toasts.settled(); return toasts.area().area; },
  });
  // Settings > Hotkeys and thumbnails: the tray and the portal are asked once now and again whenever the sidecar starts.
  // Test seams (test builds): `trayWatcher` answers the tray question and `portalConfigure` stands for the portal's dialog (and a portal of version 2);
  // while a --test= mode runs both questions are answered from the seams alone (unknown tray, no portal without them), so a test never reaches the
  // real session bus. A test build started without a mode asks cynod, as the product does.
  const probePort = probePortFor(cynod, o, TEST_BUILD, testMode);
  const osProbe = new OsProbe(probePort, process.platform);
  registerOsUi(server, {
    settings: host.os.settings, platform: process.platform, hotkeys: host.os.hotkeys, probe: osProbe,
    names: () => new Map(host.registry.list().flatMap(e => { const m = host.registry.manifestOf(e.id); return m ? [[e.id, { name: m.name, colorClass: paletteClass(m) }] as const] : []; })),
    overlays: {
      plugins: () => host.registry.list().filter(e => host.grants.get(e.id)?.granted.flags.overlays === true).map(e => e.id),
      saved: id => host.os.overlays.savedLayout(id), forget: (id, key) => host.os.overlays.forgetSaved(id, key), onChange: fn => { host.os.onOverlaysSaved(fn); host.grants.onChange(() => fn()); host.registry.onState(() => fn()); host.registry.onDropped(() => queueMicrotask(fn)); vault.onList(() => fn()); }, // spots, grants, installs, starts and stops, removals (after the entry is gone), pilot names
      hostKey: host.os.hostKey, characterNames: () => vaultChars().map(c => c.name),
    },
    configurePortal: TEST_BUILD && o.portalConfigure ? async () => { if (!(await o.portalConfigure!())) throw coded('unavailable', 'the desktop portal did not open its shortcut settings'); } : portalConfigurer(cynod),
  });
  // Settings > Privacy: the rows, Revoke, Allow and the clipboard switch. The rows follow grants, the clipboard and the vault's characters.
  registerPrivacyUi(server, {
    registry: host.registry, grants: host.grants, clipboard: host.clipboard, colorClass: paletteClass, prompts: questions, order: { ids: () => home.items().map(i => i.id), onChange: fn => home.onChange(fn) },
    builtIn: isBuiltInPlugin, characters: () => vaultChars(), characterOrder: () => characterOrder.ids(), onCharacters: fn => vault.onList(() => fn()), log: m => console.warn(m),
    firstPartyExempt: id => host.registry.firstPartyExempt(id), // the Chat logs row of the official first-party installs of the allowlisted ids (the same verdict feeds the service attestation)
    // The Database row: the files' size against the granted quota. Only a plugin whose database is granted has one; the plugin is not started for it.
    database: id => { const q = host.grants.get(id)?.granted.databaseMB ?? 0; return q > 0 ? { usedBytes: dbFileBytes(app.getPath('userData'), id), quotaMB: q } : undefined; },
  });
  // Settings > AI: the providers, their keys (write-only), the default, each AI plugin's provider and cap, the prices and the EVE data key.
  registerAiUi(server, {
    settings: aiSettings, usage: aiUsage, secrets: aiSecrets, service: ai, gestureGrants: host.os.grants, registry: host.registry, grants: host.grants, colorClass: paletteClass,
    builtIn: aiBuiltIn,
    order: { ids: () => home.items().map(i => i.id), onChange: fn => home.onChange(fn) }, log: m => console.warn(m),
  });
  // Settings > Plugins: the rows and the uninstall (four steps, resumable). The rows follow the home model, which hears the registry, prefs, tiles and pop-outs.
  const uninstaller = new Uninstaller(withFault(storeDeps({
    userData: app.getPath('userData'), registry: host.registry, removable: dir => isRemovable(dir, installedDir), bundled: isBuiltInPlugin, pluginDir: id => path.join(installedDir, id), popouts, windowState, clipboard: host.clipboard,
    tiles: host.tiles, contributions: host.contributions, notifications: host.notifications, prefs: host.prefs, ai, grants: host.grants, issuedKeys: host.issuedKeys,
    storage: { forget: forgetStorage, dispose: disposeStorage },
    removeDatabase: id => host.ownerDeletes.uninstallData(id), // the database file goes through the delete record, after step 1 closed the store and before the data dir
    clearPartition: async id => { const ses = session.fromPartition(`persist:plugin-${id}`); await ses.clearStorageData(); await ses.clearCache(); },
    esi: { forget: id => host.esiForgets.send(id, 'all') }, // the whole partition; best effort, the Uninstaller logs a failure
    describe: id => { const m = host.registry.manifestOf(id)!; return { colorClass: paletteClass(m), icon: iconFor(m) }; },
    onState: s => server.emit('uninstall.state', s, 'main'), afterRemove: id => installRecords.delete(id),
  }), TEST_BUILD ? o.uninstallFault : undefined, TEST_BUILD), pendingUninstalls); // the fault seam exists in test builds only
  // Settings > Plugins > Developer loads one plugin from a folder the user picked, behind one setting that is off by default. The folder is
  // watched in every build while the setting is on (watchDir's `enabled`); it starts after the first scan (below), so every other id is taken first.
  // A test build's `devFolderPick` stands in for the folder dialog.
  const devFolder = new DevPluginLoader({
    store: new DevFolderStore(path.join(app.getPath('userData'), 'dev-folder.json')), registry: host.registry, ownerDeletes: host.ownerDeletes,
    pick: (TEST_BUILD && o.devFolderPick) || (async (): Promise<string | null> => {
      const w = mainWindow.window();
      const options = { properties: ['openDirectory' as const] };
      const r = w && !w.isDestroyed() ? await dialog.showOpenDialog(w, options) : await dialog.showOpenDialog(options);
      return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0];
    }),
    watch: (dir, fn) => watchDir(dir, fn, undefined, true), log: c => console.warn(c),
  });
  devFolderRef = devFolder;
  registerDevUi(server, devFolder);
  devFolder.onChange(() => home.changed()); // the Plugins rows follow the home model: the "From folder" marker moves with the folder
  registerPluginsUi(server, {
    registry: host.registry, order: { ids: () => home.items().map(i => i.id), onChange: fn => home.onChange(fn) }, prefs: host.prefs, grants: host.grants,
    stateOf: id => home.stateOf(id), popped: id => popouts.isOpen(id), colorClass: paletteClass, removable: dir => isRemovable(dir, installedDir), uninstaller,
    onDropped: fn => host.registry.onDropped(fn), updateOf: id => updatesRef?.updateOf(id) ?? null, sourceOf: id => pluginRowSourceRef?.(id),
    settings: { preview: (id, key, values) => host.contributions.previewSetting(id, key, values), schema: id => host.contributions.settingsSchema(id), get: id => host.contributions.getSettings(id), ready: id => host.contributions.ready(id), set: (id, patch) => host.contributions.setSettings(id, patch) },
    fromFolder: id => devFolder.isFolderPlugin(id), onFolderChange: fn => devFolder.onChange(fn),
  });
  host.registry.onDropped(() => home.changed()); // an uninstalled plugin leaves the grid, the rail and the palette
  void osProbe.refresh();
  cynod.on('cynod.started', () => { void osProbe.refresh(); });
  // "Open" on a notification: a plugin's view comes forward (its pop-out is focused, else the main window shows it) and the plugin hears
  // `notifications.onOpened`; a host notice opens the main window.
  const openNotice = (n: NotificationItem): void => {
    const quiet = (p: Promise<unknown>) => { p.catch(() => {}); };
    if (n.source === 'host') { quiet(openMain()); return; }
    const id = n.source.pluginId;
    const st = host.registry.state(id);
    if (st === undefined || st === 'disabled') return;
    if (popouts.isOpen(id)) quiet(popouts.open(id));
    else quiet(openMain().then(() => server.emit('view.show', { pluginId: id }, 'main')));
    quiet(host.registry.activate(id).then(s => s.send({ event: 'notifications.opened', data: { id: n.id } })));
  };
  registerNotify(server, { center, prefs: host.prefs, registry: host.registry, status, open: openNotice });
  // The pop-outs of the last run reopen once the main window is first opened (not on a hidden start); the plugins are registered by then.
  const gate = restoreGate(() => {
    void popouts.restoreAtStart().catch(e => console.error('POPOUT_RESTORE_FAILED', String((e as { code?: string })?.code ?? 'error')));
    void overview.restoreAtStart().catch(e => console.error('POPOUT_RESTORE_FAILED', String((e as { code?: string })?.code ?? 'error')));
  });
  const openMain = async (): Promise<BaseWindow> => { const w = await mainWindow.open(); gate.mainOpened(); return w; };
  openMainRef = () => mainOpenResult(openMain());
  // The window is created first (its load starts, so READY is not delayed by the plugins); plugins start whether or not it loads: consent
  // can wait, and the main window does not depend on it.
  if ((!o.hidden && !host.os.settings.get().startHidden) || !tray) void openMain();
  // The marketplace index: its cache is verified again before any plugin starts (a cached revocation is known first), and the
  // first check runs right after discovery. Without EVECYNO_TEST_INDEX_URL a test build's client is unconfigured and sends nothing.
  // It and the plugin updates follow the app updater's one "Check for updates" switch (wireUpdateCheck below; until then, and in a
  // --test= mode, the value updates.json keeps).
  const updateCheck = appUpdateCheck(app.getPath('userData'), TEST_BUILD);
  const market = new MarketClient(appMarketDeps({ version: app.getVersion(), userData: app.getPath('userData'), testBuild: TEST_BUILD, env: process.env, checkOn: () => updateCheck.on() }));
  marketRef = market;
  const marketShots = appMarketShots({ version: app.getVersion(), userData: app.getPath('userData'), testBuild: TEST_BUILD, env: process.env, check: updateCheck, catalog: () => market.catalog() });
  // The private sources, one index client each (verified with the official one below, before any plugin starts),
  // and the holds of their plugins: a removed, unknown or held source keeps its plugins off, never uninstalled; adding it again brings them
  // back. A damaged sources.json is set aside with one host notice.
  const { store: sourceStore, sources: ms } = appMarketSources({ version: app.getVersion(), userData: app.getPath('userData'), testBuild: TEST_BUILD, env: process.env,
    official: market, checkOn: () => updateCheck.on(), records: installRecords, onDamaged: n => { center.post({ kind: 'host' }, { ...n, severity: 'attention' }); } });
  sourceStoreRef = sourceStore;
  sourcePluginsRef = new SourcePlugins({ store: sourceStore, records: installRecords, sources: ms,
    adopt: (from, to, ids) => revocationsRef !== undefined && revocationsRef.adopt(from, to, ids), apply: () => { revocationsRef?.apply(); } });
  marketSourcesRef = ms;
  pluginSourceRef = id => pluginSourceOf(id, { records: installRecords, store: sourceStore });
  pluginRowSourceRef = id => rowSourceOf(id, { records: installRecords, store: sourceStore, kind: x => host.registry.sourceOf(x), fromFolder: x => devFolder.isFolderPlugin(x) });
  // What the Marketplace page and the Updates page read of the private sources (hostui/market.ts MarketUiSources).
  const marketSourcesUi: MarketUiSources = {
    sourceIds: () => ms.sourceIds(), client: sid => ms.client(sid), source: sid => sourceStore.get(sid), onChange: fn => ms.onChange(() => fn()),
    boundSource: id => installRecords.boundSource(id),
  };
  // Revocation: from the cached catalog (or the revocations recorded in market/state.json) before any plugin starts, then on every index
  // change: the plugin is disabled at once (its proxy first), one notice per id and version; an added theme package goes. Its data stays.
  const revocations = new Revocations({
    client: market, registry: host.registry, themes: revocationThemes(() => appearance.parts()), state: new MarketStateFile(path.join(marketDir(app.getPath('userData')), 'state.json')),
    notice: n => { center.post({ kind: 'host' }, { ...n, severity: 'attention' }); }, nameOf,
    sources: revocationSources(ms, installRecords), // each source's revocations reach only its own plugins
  });
  revocationsRef = revocations;
  revocations.onChange(() => home.changed()); // a tile names the index that revokes it now
  // The Marketplace page: the cards, a listing's page and "check now" for the main window; `update` and `revoked` join later.
  const marketPageStop = registerMarket(server, {
    client: market, installedVersion: id => host.registry.manifestOf(id)?.version ?? null,
    // the installer's built_in rule: a bundled plugin, or a theme listing of a bundled theme package
    builtIn: (id, type) => isBuiltInPlugin(id) || (type === 'theme' && appearance.parts().packages.hasBundled(id)),
    revocationOf: (id, v, from) => revocations.revocationOf(id, v, from), updateFor: id => updatesRef?.updateOf(id)?.version ?? null, // `from`: the index of a listing not installed
    themePackage: marketThemeOf(() => appearance.parts()), // a theme listing is installed when its package was added
    // the page's permission lines name the installed provider of a service, as the install prompt does
    providersFor: p => host.services.providersFor({ permissions: p } as ManifestV1), providerName: pid => host.registry.manifestOf(pid)?.name ?? pid,
    sources: marketSourcesUi, // the private sources' cards, pages and lines
    shots: marketShots,
  });
  marketUiStop = marketPageStop;
  // The archive installer. Before any plugin is registered, a journaled swap is finished and the staging leftovers go.
  const installer = appInstaller({
    version: app.getVersion(), userData: app.getPath('userData'), testBuild: TEST_BUILD, env: process.env, client: market, installedDir,
    registry: host.registry, grants: host.grants, prompter: (TEST_BUILD && o.prompter) || uiPrompter, providersFor: m => host.services.providersFor(m),
    resetPlugin: (m, prompted) => host.resetStaged(m, prompted), ownerDeletes: host.ownerDeletes,
    themes: {
      addBytes: (json, license) => appearance.parts().packages.addBytes(json, license), hasRoomFor: id => appearance.parts().packages.hasRoomFor(id),
      hasBundled: id => appearance.parts().packages.hasBundled(id),
    },
    records: installRecords, isBuiltIn: isBuiltInPlugin, pendingUninstall: id => pendingUninstalls.has(id),
    revocationOf: (id, v, from) => revocations.revocationOf(id, v, from), // the rule the registry applies (the recorded revocations included; `from`: the index installed from)
    sources: ms, // an install from a private source
  });
  // `market.install` and `market.openSource` (a user gesture, the main window); the source page opens only from the catalog's https: URL.
  const marketInstallStop = registerMarketInstall(server, { client: market, sources: ms, installer, open: (TEST_BUILD && o.openExternal) || openInBrowser });
  // Plugin updates: staged by themselves when plain, applied while the plugin is not running (or below, before any plugin starts);
  // one that asks for more waits for the user's Review.
  const updates = appPluginUpdates({
    userData: app.getPath('userData'), checkOn: () => updateCheck.on(), client: market, installer, registry: host.registry, grants: host.grants,
    prompter: (TEST_BUILD && o.prompter) || uiPrompter, providersFor: m => host.services.providersFor(m),
    reset: async (id, prompted) => { const m = host.registry.manifestOf(id); if (!m) throw coded('not_found', 'plugin'); await host.resetStaged(m, prompted); }, ownerDeletes: host.ownerDeletes,
    themes: { addBytes: (json, license) => appearance.parts().packages.addBytes(json, license), list: () => appearance.parts().packages.list() },
    revocationOf: (id, v) => revocations.revocationOf(id, v), records: installRecords, installedDir,
    isBuiltIn: id => isBuiltInPlugin(id) || appearance.parts().packages.hasBundled(id),
    pendingUninstall: id => pendingUninstalls.has(id), notice: n => { center.post({ kind: 'host' }, { ...n, severity: 'normal' }); }, nameOf,
    colorClass: id => { const m = host.registry.manifestOf(id); return m ? paletteClass(m) : ''; },
    sources: ms, // a plugin bound to a private source updates from it
  });
  updatesRef = updates;
  updates.onChange(() => home.changed());
  const marketUpdatesStop = registerMarketUpdates(server, { updates, sources: {
    sourceOf: id => { const s = pluginSourceRef?.(id); return s !== undefined && 'id' in s ? s : undefined; }, states: () => sourceStatesOf({ sources: marketSourcesUi }),
  } });
  // Settings > Plugins > Plugin sources: the list, the trial, add, Change key and remove; the removal's notice is a host notice.
  registerMarketSources(server, {
    store: sourceStore, sources: ms, plugins: sourcePluginsRef, official: { client: market, address: addressOf(marketConfig({ testBuild: TEST_BUILD, env: process.env }).prefix) },
    checksOn: () => updateCheck.on(), nameOf: id => host.registry.manifestOf(id)?.name ?? id, notice: n => { center.post({ kind: 'host' }, { ...n, severity: 'attention' }); },
    changed: () => home.changed(),
  });
  marketUiStop = () => { marketPageStop(); marketInstallStop(); marketUpdatesStop(); };
  const marketUiStopAll = marketUiStop;
  marketUiStop = () => { marketUiStopAll(); ms.stop(); sourcePluginsRef?.stop(); revocations.stop(); }; // the quit path: every private source's schedule ends, a check in flight writes nothing, the holds' and the revocations' retries end
  market.load();
  ms.load(); // every private source's cache verified too, before the staged updates and before any plugin starts
  installer.recover();
  await updates.applyStaged(); // before any plugin is registered, so only the new version of a staged plain update ever starts
  void host.registry.startAll().catch(e => console.error('PLUGINS_START_FAILED', String((e as { code?: string })?.code ?? 'error')));
  updates.confirmStarted(); // startAll registered every plugin synchronously: an update applied above that the registry refused goes back to the old version
  void devFolder.start().catch(e => console.warn('DEV_FOLDER_START_FAILED', String((e as { code?: string })?.code ?? 'error'))); // after the first scan (startAll's discover, synchronous): built-in, installed and fixture ids are registered first
  revocations.apply(); // startAll registered every plugin synchronously (a cached revocation already held each revoked one back): the notices
  void vault.ensureScopes().catch(() => {}); // startAll has registered every plugin synchronously by now; the first ensureScopes (after vault.init) may have run before that
  market.start(); // after discovery (startAll registers synchronously); then every 4 h while "Check for updates" is on
  ms.start(); // each private source's first check and its schedule, as the official one's
  // A held sources.json or installed.json is tried again on a timer until it reads, "Check for updates" off too. The records are
  // rewritten against the store here too, after applyStaged() and confirmStarted() above: the first refresh fired from
  // market.load(), before a rollback or a crash repair could write back a record with the keys from before a Change key.
  sourcePluginsRef.start();
  // The app updater, in a plain product start only (no test mode): checks 60 s after start, installs at quit (quitInstall above).
  if (testMode === '') updaterRef = startAppUpdater({ version: app.getVersion(), userData: app.getPath('userData'), execPath: process.execPath, testBuild: TEST_BUILD, env: process.env, platform: process.platform, arch: process.arch, notice: n => { center.post({ kind: 'host' }, { ...n, severity: 'normal' }); }, cynodUp: () => cynod.running, sessionType: realSessionType });
  onFlushAll(() => updaterRef?.flushWaiting()); // the quit: one more try to write the switches a locked updates.json could not take
  registerUpdatesUi(server, { updater: updaterRef ?? null, quit: quitApp }); // Settings > Updates: Restart now quits as the tray's Quit does; a --test= mode has no updater (`unavailable`)
  // "Check for updates" off ends the index check and the automatic plugin download in flight at once; on runs one index check.
  wireUpdateCheck({ check: updateCheck, updater: updaterRef ?? null, market: ms, updates, shots: marketShots }); // ms.checkChanged reaches the official client and every source's
  return { portraitDeps, host, groups, tray, pluginWin, openMain, main: () => mainWindow.window(), mainWindow, server, popouts, layer, screen: electronScreen(process.platform), toasts, toastSnapshots, status, prompts, promptUi, presence, vault, charactersModel, rounds, windowState, overview, onboarding: onboardingTest,
    screenChanged, aiUsage, aiSettings, fitEngine, get appearance() { return appearance.parts().service; }, get themes() { return appearance.parts().packages; }, market,
    sourceStore, sourcePlugins: sourcePluginsRef, // the private sources' store and their plugins (a GUI test mode reads them)
    // Test only: the packages and the settings are read again from the same files, as at a start; every host page reloads.
    restartAppearance() {
      if (!TEST_BUILD || !appearance.restart) throw new Error('restartAppearance exists only in test builds');
      appearance.restart();
      for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed() && wc.getURL().startsWith('eve-host://app/')) wc.reloadIgnoringCache();
    },
  };
}
