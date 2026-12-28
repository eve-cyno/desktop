// Wires the theme system into the app: builds the package store, the settings and the service, registers `appearance.*`,
// binds the late getters `serveHostPages` reads (it starts before the product does), and on every change recolours the native windows,
// sets `nativeTheme`, and tells every host page (`appearance.applied`). The Electron parts are a thin edge around the pure service.
import { BaseWindow, dialog, nativeTheme, systemPreferences } from 'electron';
import * as path from 'node:path';
import { TEST_BUILD } from '../buildinfo';
import { DEFAULT_ATTRS } from '../hostscheme';
import { registerAppearance } from '../hostui/appearance';
import type { AppearanceParts } from '../hostui/appearance';
import type { HostUiServer } from '../hostui/server';
import { AppearanceStore } from './appearancestore';
import { themesCss } from './css';
import { ThemePackages } from './packages';
import { AppearanceService } from './service';
import { textZoom } from '../textzoom';
import { TEXT_SIZES, applyZoomAction } from '../textsize';
import type { TextSize } from '../textsize';
import { PALETTE } from '../appearance';

let current: AppearanceParts | undefined;

/**
 * Late-bound getters for `serveHostPages`: they answer from the wired service, and with Cyno (an empty sheet) before one exists.
 * `data-css-rev` is the revision of the sheet the page will fetch, so its first `appearance.applied` does not reload the sheet.
 */
export const lateHtmlAttrs = (): Record<string, string> =>
  current ? { ...current.service.attrs(), 'data-css-rev': String(current.service.css().rev) } : DEFAULT_ATTRS;
export const lateThemesCss = (): string => (current ? current.service.css().text : themesCss([]));

export interface WireDeps {
  server: HostUiServer;
  /** `<userData>/themes` (added packages) and `<userData>/appearance.json`. */
  addedDir: string;
  file: string;
  /** The bundled packages' folder. */
  bundledDir: string;
  /** Test builds only: replaces the picker (the path of the theme file, or null). */
  themeFile?: () => Promise<string | null>;
  /** The window the picker is modal to. */
  parent: () => BaseWindow | undefined;
  /** Sends an event to the running plugin pages (main and overlay), with data per plugin (`PluginHost.broadcast`); `theme.changed` goes this way. */
  broadcast?: (event: string, perPlugin: (pluginId: string) => unknown) => void;
  /** The theme as one plugin sees it (`PluginHost.themeOf`, the same source as `theme.get`). */
  themeOf?: (pluginId: string) => unknown;
  /** Whether a text size's scaled main minimum fits the display the main window is on (late-bound: the main window is made after this wiring). */
  textSizeFits?: (size: TextSize) => boolean;
  /** Gives every open native window the new colour. */
  recolor: () => void;
  log: (line: string) => void;
}

export interface Wired {
  /** The current parts (they are replaced by `restart`). */
  parts(): AppearanceParts;
  /** The opaque window colour of the effective theme. */
  background(): string;
  /** Test builds only (absent in the product): reads the packages and the settings again from the same files, as a new start does. The pages must reload afterwards. */
  restart?(): void;
  /**
   * The display the main window is on changed (a move, a change of the displays): when the text size steps that fit differ from what the last `appearance.view`
   * answered, every host page hears
   * `appearance.applied` again (the same attributes and sheet, so nothing else changes) and Settings reads `appearance.view` anew, with the new `fits` flags.
   */
  refitTextSizes(): void;
}

export function wireAppearance(d: WireDeps): Wired {
  const build = (): AppearanceParts => {
    const store = new AppearanceStore(d.file);
    store.load();
    const packages = new ThemePackages({ addedDir: d.addedDir, bundledDir: d.bundledDir, bundledOn: () => store.get().bundled, log: d.log });
    packages.load();
    const service = new AppearanceService({ store, packages });
    // The system's setting at build (Electron has no change event; pages report later changes through `appearance.systemMotion`).
    try { service.setSystemReduce(systemPreferences.getAnimationSettings().prefersReducedMotion === true); } catch { /* the pages report it */ }
    // Test builds: existing GUI modes run at Off, so they stay deterministic under load; motion checks follow the system explicitly
    // (`setTestDefault(null)`). `EVE_CYNO_TEST_MOTION=follow` turns the default off for a whole run.
    if (TEST_BUILD && process.env.EVE_CYNO_TEST_MOTION !== 'follow') service.setTestDefault('off');
    return { store, packages, service };
  };
  // What plugins can see of the theme: a change of the text size alone leaves it as it was, and then no `theme.changed` goes out.
  const themeSig = (s: AppearanceService): string => JSON.stringify(PALETTE.map(p => s.pluginInfo(p.cls)));
  let lastSig = '';
  const apply = (emit: boolean): void => {
    const s = current!.service;
    nativeTheme.themeSource = s.effective().scheme;
    textZoom.set(s.effective().textSize); // the host pages and the plugin main pages zoom (isolated per view); overlay pages stay at 100 %
    try { d.recolor(); } catch { d.log('RECOLOR_FAILED'); } // the pages still hear the change
    const sig = themeSig(s);
    const themeMoved = sig !== lastSig;
    lastSig = sig;
    if (emit) {
      d.server.emit('appearance.applied', { attrs: s.attrs(), cssRev: s.css().rev });
      if (d.themeOf && themeMoved) d.broadcast?.('theme.changed', d.themeOf);
    }
  };
  const bind = (parts: AppearanceParts): void => {
    current = parts;
    parts.service.onChange(() => { if (current === parts) apply(true); });
    apply(false);
  };
  // The zoom keys write the setting like the Settings page does: persisted, one `appearance.applied`. Ctrl+= stops at the largest step that fits the display
  // (Settings greys out the others); a step above it, kept from a larger display, still steps down, and Ctrl+0 always resets.
  textZoom.setKeyStepper(a => {
    const sv = current!.service;
    const next = applyZoomAction(sv.effective().textSize, a);
    if (a === 'up' && d.textSizeFits && !d.textSizeFits(next)) return;
    sv.set({ textSize: next });
  });
  bind(build());

  const pick = d.themeFile ?? (async (): Promise<string | null> => {
    const options = { properties: ['openFile' as const], filters: [{ name: 'EVE-Cyno theme', extensions: ['json'] }] };
    const parent = d.parent();
    const r = parent && !parent.isDestroyed() ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0];
  });
  // What the last `appearance.view` answered for each step: a refit tells the pages only when the display moved one of them. Never read here at wiring time
  // (`textSizeFits` reads the main window, which is made after this wiring).
  const seenFits = new Map<TextSize, boolean>();
  const fits = d.textSizeFits;
  const fitsSeen = fits ? (s: TextSize): boolean => { const f = fits(s); seenFits.set(s, f); return f; } : undefined;
  registerAppearance(d.server, { parts: () => current!, pick, ...(fitsSeen ? { textSizeFits: fitsSeen } : {}) });
  return {
    parts: () => current!,
    background: () => current!.service.windowColor(),
    ...(TEST_BUILD ? { restart: () => { bind(build()); } } : {}),
    refitTextSizes: () => {
      if (!fits || TEXT_SIZES.every(s => seenFits.get(s) === fits(s))) return;
      const s = current!.service;
      d.server.emit('appearance.applied', { attrs: s.attrs(), cssRev: s.css().rev });
    },
  };
}

/** Where the profile keeps the appearance settings: next to the other host files. */
export const appearanceFile = (userData: string): string => path.join(userData, 'appearance.json');
