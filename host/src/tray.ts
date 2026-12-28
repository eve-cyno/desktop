// Tray mode: closing the main window keeps the app (and its plugins) running behind a tray icon.
// mainClosedAction and handleMainClosed are pure; TrayController needs Electron and loads it only when constructed.
import { TEST_BUILD } from './buildinfo';
import type { OsSettingsData } from './ossettings';

/** What closing the main window does: stay in the tray, or end the app. Quitting (the user chose Quit) always ends it. */
export const mainClosedAction = (s: OsSettingsData, quitting: boolean): 'tray' | 'quit' => (s.closeToTray && !quitting ? 'tray' : 'quit');

/** The main window's `closed` handler: applies the action, calling `quit` when it is 'quit'. */
export function handleMainClosed(s: OsSettingsData, quitting: boolean, quit: () => void): 'tray' | 'quit' {
  const a = mainClosedAction(s, quitting);
  if (a === 'quit') quit();
  return a;
}

// An error's code when it is a plain token (EPIPE, ERR_X), else 'error': never its message, which can carry a path.
const errorCode = (e: unknown): string => {
  try {
    const c = (e as { code?: unknown } | null)?.code;
    return typeof c === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(c) ? c : 'error';
  } catch { return 'error'; } // a throwing getter
};

/**
 * The app's one way out: stops the sidecar, destroys the tray, flushes storage, exits. A second call (app.exit() emits the main window's
 * `closed`) does nothing. A failing step logs `QUIT_STEP_FAILED <step> <code>` (`log`, default console.error) and the rest still runs.
 */
export function makeQuit(deps: { stopCynod: () => void; destroyTray: () => void; flush: () => void; exit: (code: number) => void; onQuit?: () => void; log?: (line: string) => void }): () => void {
  let done = false;
  const log = deps.log ?? ((l: string) => console.error(l));
  return () => {
    if (done) return;
    done = true;
    // A step that throws must not keep the app from ending (a signal-driven quit has nobody to retry): the exit always runs, once.
    const step = (name: string, f: (() => void) | undefined): void => {
      try { f?.(); } catch (e) { try { log(`QUIT_STEP_FAILED ${name} ${errorCode(e)}`); } catch { /* the rest still runs */ } }
    };
    step('onQuit', deps.onQuit);
    step('stopCynod', deps.stopCynod);
    step('destroyTray', deps.destroyTray);
    step('flush', deps.flush); // exit() is the app's only exit and flushes too; callers pass exit without a second flush
    deps.exit(0);
  };
}

const OPEN = 'Open EVE-Cyno';
const QUIT = 'Quit';

/** The tray icon's hover text: `EVE-Cyno Test` in a test build, so a test build running beside the product can be told apart. */
export const trayTooltip = (testBuild: boolean): string => (testBuild ? 'EVE-Cyno Test' : 'EVE-Cyno');

export class TrayController {
  private tray: Electron.Tray | undefined;
  private handlers = new Map<string, () => void>();
  private tooltip = '';

  /** `icon`: path of the tray image (the brand mark). The menu is exactly Open EVE-Cyno and Quit; a click on the icon opens the main window. */
  constructor(deps: { openMain: () => void; quit: () => void; icon: string }) {
    const { Tray, Menu, nativeImage } = require('electron') as typeof import('electron');
    this.handlers.set(OPEN, deps.openMain);
    this.handlers.set(QUIT, deps.quit);
    this.tray = new Tray(nativeImage.createFromPath(deps.icon));
    this.tooltip = trayTooltip(TEST_BUILD);
    this.tray.setToolTip(this.tooltip);
    this.tray.setContextMenu(Menu.buildFromTemplate([{ label: OPEN, click: deps.openMain }, { label: QUIT, click: deps.quit }]));
    this.tray.on('click', deps.openMain);
  }

  destroy(): void { this.tray?.destroy(); this.tray = undefined; }

  /** Test builds only. */
  testMenu(): string[] { return TEST_BUILD ? [...this.handlers.keys()] : []; }
  testTooltip(): string { return TEST_BUILD ? this.tooltip : ''; }
  testClick(label: string): void { if (TEST_BUILD) this.handlers.get(label)?.(); }
}
