// --test=tray (test builds only): the product start with `hidden: true`, driven through the tray's test hooks.
// Prints TEST_PASS and then clicks Quit, so the process must exit with code 0 on its own.
import { BaseWindow, webContents } from 'electron';
import type { HostUiServer } from './hostui/server';
import type { MainWindow, OsScreen } from './mainwindow';
import type { HostLayer } from './hostlayer';
import type { PopoutManager } from './popouts';
import type { HostViewWindow } from './hostviewwindow';
import type { PermissionPrompter } from './grants';
import type { PluginHost } from './plugins';
import type { TrayController } from './tray';
import type { GroupsStore } from './groups';
import type { ToastWindows } from './toasts';
import type { ScreenDisplay } from './toastanchor';
import type { HotkeyBackend } from './hotkeys';
import type { StatusModel } from './hostui/notifyui';
import type { ClipboardPort } from './clipboard';
import type { PromptQueue } from './prompts';
import type { PromptUi } from './hostui/prompt';
import type { PromptView } from '../shared/hostui';
import type { EsiGet, PresenceService } from './presence';
import type { CynodCall, VaultService } from './vaultservice';
import type { UninstallFault } from './uninstall';
import type { CharactersModel } from './characters/model';
import type { RoundController } from './characters/rounds';
import type { WindowStateStore } from './windowstate';
import type { AppearanceService } from './themes/service';
import type { ThemePackages } from './themes/packages';
import type { MarketClient } from './market/client';
import type { SourcePlugins } from './market/sourceplugins';
import type { SourceStore } from './market/sources';
import type { FitEngineLike } from './fitengine';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app } from 'electron';
import { allowAll, copyPlugin, done } from './testmodes';
import { sandboxVerdict } from './testmode-sandboxwatch';
import type { UsageStore } from './ai/usage';
import type { AiSettingsStore } from './ai/settings';

export type ProductHandle = {
  host: PluginHost; groups: GroupsStore; tray: TrayController | undefined; pluginWin: BaseWindow;
  openMain(): Promise<BaseWindow>; main(): BaseWindow | undefined; mainWindow: MainWindow; server: HostUiServer;
  popouts: PopoutManager; overview: HostViewWindow; layer: HostLayer; screen: OsScreen; toasts: ToastWindows; toastSnapshots: { real: number; standIn: number }; status: StatusModel;
  prompts: PromptQueue<PromptView>; promptUi: PromptUi; presence: PresenceService;
  vault: VaultService; charactersModel: CharactersModel; portraitDeps: { base?: string }; rounds: RoundController; windowState: WindowStateStore;
  /** The appearance service and the theme packages (they follow `restartAppearance`). */
  readonly appearance: AppearanceService; readonly themes: ThemePackages;
  /** Test only: reads the packages and the settings again from the same files, as a start does, and reloads every host page. */
  restartAppearance(): void;
  /** Test only: the displays changed (the `displays` seam answers differently now): the toast stack and the Notifications page follow. */
  screenChanged(): void;
  /**
   * Test builds: `reopen` makes the first-run wizard show again (the page asks when it reloads); `reread` takes the start's own decision again on the files and the
   * vault as they are now (the function the real start calls: onboarding.json is read, not removed); `done` tells whether it was finished or skipped.
   */
  onboarding: { reopen(): void; reread(): void; done(): boolean };
  /** The AI usage store: the Settings > AI tests record use into it (it feeds the usage cells and the caps). */
  aiUsage: UsageStore;
  /** The AI settings store: a test writes an entry the page cannot make (an address that changed after the save) with `restoreProvider`. */
  aiSettings: AiSettingsStore;
  /** The marketplace index client (a --test= mode has no app updater: its tests tell the client the update-check switch changed; a test counts the checks by wrapping `checkNow`). */
  market: Pick<MarketClient, 'checkChanged' | 'checkNow'>;
  /** The host's fitting engine (ui-esiwrite answers the write dialog's item names from a fake `call` on it; no engine process starts for that run). */
  fitEngine: FitEngineLike;
  /** The private sources' store and their plugins (the GUI test mode adds and removes sources through them). */
  sourceStore: SourceStore; sourcePlugins: SourcePlugins;
};
export type StartProduct = (o: { hidden: boolean; dirs?: string[]; installedDir?: string; prompter?: PermissionPrompter; openExternal?: (url: string) => Promise<void>; clipboardPort?: ClipboardPort; characters?: () => { id: number; name: string }[]; esiGet?: EsiGet; vaultCall?: CynodCall; onboarding?: boolean; themeFile?: () => Promise<string | null>; displays?: () => ScreenDisplay[]; hotkeyBackend?: HotkeyBackend; trayWatcher?: () => Promise<boolean>; portalConfigure?: () => Promise<boolean>; uninstallFault?: UninstallFault; devFolderPick?: () => Promise<string | null> }) => Promise<ProductHandle>;

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function until(ms: number, f: () => boolean): Promise<boolean> {
  for (let t = 0; t < ms; t += 50) { if (f()) return true; await sleep(50); }
  return f();
}
const hostViews = () => webContents.getAllWebContents().filter(w => !w.isDestroyed() && w.getURL().startsWith('eve-host://app/'));
const mainLoaded = (h: ProductHandle) => { const wc = h.mainWindow.hostView()?.webContents; return !!wc && !wc.isLoading() && wc.getURL().startsWith('eve-host://app/'); };

let hRef: ProductHandle | undefined;

export async function runTrayTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = (name: string, ok: boolean, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ': ' + extra : ''}`); if (!ok) failed.push(name); };
  const timer = setTimeout(() => done(false, 'timeout'), 60_000);
  try {
    // On a hidden start: a pop-out left open by the last run is not reopened until the main window is first opened.
    const pid = 'dev.evecyno.test.ui';
    const dst = copyPlugin(path.join(__dirname, '..', 'test', 'fixtures', 'plugins', pid), pid);
    const winFile = path.join(app.getPath('userData'), 'windows.json');
    fs.writeFileSync(winFile, JSON.stringify({ version: 1, popouts: { [pid]: { bounds: { x: 100, y: 100, width: 640, height: 480 }, open: true }, 'view:characters': { bounds: { x: 140, y: 120, width: 700, height: 520 }, open: true } } }));
    const h = (hRef = await start({ hidden: true, dirs: [path.dirname(dst)], prompter: allowAll() }));
    await sleep(2000);
    check('TRAY-hidden-no-popout', !h.popouts.isOpen(pid) && !h.overview.isOpen() && BaseWindow.getAllWindows().every(w => !w.getTitle().startsWith('EVE-Cyno - ')));
    check('TRAY-no-main', BaseWindow.getAllWindows().every(w => w.getTitle() !== 'EVE-Cyno') && h.main() === undefined);
    check('TRAY-menu', JSON.stringify(h.tray?.testMenu()) === JSON.stringify(['Open EVE-Cyno', 'Quit']), JSON.stringify(h.tray?.testMenu()));
    check('TRAY-tooltip-test-build', h.tray?.testTooltip() === 'EVE-Cyno Test', String(h.tray?.testTooltip())); // Told apart from the product's on hover
    h.tray?.testClick('Open EVE-Cyno');
    const loaded = await until(10_000, () => mainLoaded(h));
    check('TRAY-open', loaded);
    check('TRAY-restore-after-open', await until(10_000, () => h.popouts.isOpen(pid)));
    check('TRAY-restore-overview-after-open', await until(10_000, () => h.overview.isOpen())); // UI-ovw-spot: the overview window reopens as pop-outs do, deferred on a hidden start
    h.overview.close();
    await until(5_000, () => !h.overview.isOpen());
    h.popouts.close(pid); // a pop-out page would count in the host page checks below, and a leftover flag must not reach the next run
    await until(5_000, () => !h.popouts.isOpen(pid));
    try { const o = JSON.parse(fs.readFileSync(winFile, 'utf8')) as Record<string, unknown>; fs.writeFileSync(winFile, JSON.stringify({ ...o, popouts: {} })); } catch { /* none */ }
    check('TRAY-idle-poll', h.host.os.windows.interval() === 0, String(h.host.os.windows.interval()));
    h.main()?.close();
    await sleep(1000);
    check('TRAY-close-keeps-running', h.main() === undefined && hostViews().length === 0 && !h.pluginWin.isDestroyed());
    // A second open after a close works (the window was destroyed, a new one is made).
    h.tray?.testClick('Open EVE-Cyno');
    check('TRAY-reopen', await until(10_000, () => mainLoaded(h) && hostViews().length === 1));
    // A close during the first load must neither crash the app nor leave a window behind.
    h.main()?.close();
    await sleep(500);
    h.tray?.testClick('Open EVE-Cyno');
    h.main()?.close();
    await sleep(1500);
    check('TRAY-close-during-load', h.main() === undefined && hostViews().length === 0 && !h.pluginWin.isDestroyed());
  } catch (e) { check('TRAY-run', false, String((e as Error)?.message ?? e).slice(0, 200)); }
  clearTimeout(timer);
  if (failed.length > 0) return done(false, failed.join(', '));
  const sb = sandboxVerdict(); // SB-all-sandboxed, as in done()
  if (sb) return done(false, sb);
  console.log('TEST_PASS');
  // The process must end by itself through Quit (exit code 0); the timer is the guard for a Quit that does nothing.
  setTimeout(() => done(false, 'quit did not exit'), 10_000).unref();
  hRef?.tray?.testClick('Quit');
}
