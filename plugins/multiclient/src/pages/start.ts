// The main page's wiring: the background brain (app/app.ts) and the home of the settings view (pages/settings-view.ts, drawn into #mc-root).
// pages/main.ts loads this module with one dynamic import, so that a file of this graph that is missing or broken shows the boot pane, not a blank page.
import type { EveCyno } from '@eve-cyno/plugin-api';
import { MainApp, type MainApi } from '../app/app.js';
import { mountSettings, type SettingsView } from './settings-view.js';

export interface Started {
  app: MainApp;
  /** Null without #mc-root. */
  view: SettingsView | null;
  /** MainApp.start(): settles when the start is done; a rejection is the boot pane's (pages/main.ts). */
  started: Promise<void>;
}

/** Builds the brain, draws the view into `root` and starts the brain. Call once, with the `windows` and `overlays` namespaces present. */
export function start(eve: EveCyno, root: HTMLElement | null): Started {
  const app = new MainApp(eve as unknown as MainApi);
  const view = root !== null ? mountSettings(root, { app, eve }) : null;
  // Best effort: a layout is written 250 ms after the last move. When the plugin is stopped the host closes the page's port right after the page goes, so a write that was
  // still waiting can be lost (up to 250 ms of the latest move); `visibilitychange` flushes a little earlier than `pagehide` when the page is hidden first.
  window.addEventListener('pagehide', () => { void app.store.flush(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void app.store.flush(); else app.noteVisible(); }); // visible again: the host groups are read again
  return { app, view, started: app.start() };
}
