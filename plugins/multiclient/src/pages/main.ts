// The main page's entry. It has no static import: the brain and the settings view come in through pages/start.ts by one dynamic import, so a file of
// that graph that is missing or broken (an antivirus removed it by mistake, a damaged install) rejects the import and this page shows the boot pane of
// main.html, with the files it could not fetch, instead of a blank pane (Windows Defender removed app/hostgroups.js of 0.4.0 on 2026-12-10).
// When this file itself is missing, the pane shows by itself after 5 s (the CSS in main.html); this code stops that as soon as it runs. Once the page
// runs, the files of the thumbnail and badge pages (OVERLAY_ENTRIES) are checked too, so a thumbnail that cannot load is named here.
// Only type imports here (erased by tsc): test/mainboot.test.ts checks it.
import type { EveCyno, ThemeInfo } from '@eve-cyno/plugin-api';
import type { MainApp } from '../app/app.js';
import type { SettingsView } from './settings-view.js';
import type { Started } from './start.js';

/** The brain and the view once they run (null before, and for good after a failed boot). The GUI tests read them through `import('./pages/main.js')`. */
export let app: MainApp | null = null;
export let view: SettingsView | null = null;

export interface BootEl {
  textContent: string | null;
  setAttribute(n: string, v: string): void;
  removeAttribute(n: string): void;
  querySelector(sel: string): BootEl | null;
}
export interface BootDoc {
  querySelector(sel: string): BootEl | null;
  getElementById(id: string): HTMLElement | null;
}
export type BootFetch = (url: string) => Promise<{ ok: boolean; text(): Promise<string> }>;
export interface BootDeps {
  /** The injected `eveCyno` global (undefined outside the app). */
  eve: unknown;
  doc: BootDoc;
  /** The URL of this module (import.meta.url): start.js and the plugin folder are resolved against it. */
  base: string;
  /** Loads pages/start.js. */
  load(): Promise<{ start(eve: EveCyno, root: HTMLElement | null): Started }>;
  /** Reads a file of the plugin, for the list of missing files after a failed load. */
  fetch: BootFetch;
  /** Loads the theme mapping for the pane (best effort: without it the pane keeps the page's default colours). */
  loadTheme?: () => Promise<{ themeVars(t: ThemeInfo): Record<string, string> }>;
  setVar?: (k: string, v: string) => void;
}

/** The pane's text when the start itself failed (the module files loaded). The text for missing files is the static text of main.html. */
export const START_FAILED = {
  title: 'Multi-client could not start',
  cause: 'It stopped with an error while starting, so thumbnails and hotkeys may not work.',
  help: 'Restart EVE-Cyno. If this message comes back, reinstall EVE-Cyno; your settings and layouts are kept.',
};
/** The pane's title when this page runs but a file of the thumbnail or badge pages is missing (cause and help: the static text). */
export const PARTS_MISSING_TITLE = 'Multi-client is missing files';
/** The scripts of the overlay pages (static/overlay.html, static/badge.html), relative to the plugin folder. */
export const OVERLAY_ENTRIES: readonly string[] = ['pages/overlay.js', 'pages/badge.js'];
const MAX_FILES = 400; // the walk's bound: the plugin has about 50 module files
const MAX_LISTED = 10;

/** The host's error code, else the error's name and message (cut at 300 characters). */
const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  if (typeof c === 'string' && c !== '') return c;
  return (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, 300);
};

/**
 * Walks the static imports from `entry` (`import ... from './x.js'`, `export ... from './x.js'`, `import './x.js'`; relative ones only) and returns
 * every file it reached and the ones it could not fetch, as paths relative to `root` (`app/app.js`), in the order met. A file that cannot be read is
 * missing; its own imports are unknown. At most MAX_FILES files.
 */
export async function walkImports(entry: string, root: string, get: BootFetch): Promise<{ files: string[]; missing: string[] }> {
  const rel = (u: string): string => (u.startsWith(root) ? u.slice(root.length) : u);
  const seen = new Set<string>([entry]), queue = [entry], files: string[] = [], missing: string[] = [];
  const re = /^[ \t]*(?:(?:import|export)\b[^;'"`]*?\bfrom[ \t]*|import[ \t]*)['"](\.{1,2}\/[^'"]+)['"]/gm;
  while (queue.length > 0) {
    const url = queue.shift()!;
    files.push(rel(url));
    let text: string | null = null;
    try { const r = await get(url); if (r.ok) text = await r.text(); } catch { /* not readable: missing */ }
    if (text === null) { missing.push(rel(url)); continue; }
    for (const m of text.matchAll(re)) {
      const next = new URL(m[1], url).href;
      if (!seen.has(next) && seen.size < MAX_FILES) { seen.add(next); queue.push(next); }
    }
  }
  return { files, missing };
}

/** The static cause sentence of main.html, sent to the Home tile when a file of the module graph cannot be loaded. */
const LOAD_FAILED_LINE = 'A file of the plugin is missing or damaged. An antivirus program may have removed it by mistake.';

/** Fire and forget: a tile call that is missing, throws or rejects changes nothing else. */
function tileSummary(d: BootDeps, s: { title?: string; lines?: string[]; severity?: 'alert' }): void {
  try { Promise.resolve((d.eve as Partial<EveCyno> | undefined)?.tile?.setSummary(s)).catch(() => undefined); } catch { /* no tile */ }
}

const missingLine = (missing: readonly string[]): string => `Missing: ${missing.slice(0, MAX_LISTED).join(', ')}${missing.length > MAX_LISTED ? ` and ${missing.length - MAX_LISTED} more` : ''}`;

/**
 * Shows the pane. `load`: the import of start.js failed; the static text of main.html stays and the missing files of its graph are listed (else the
 * error). `parts`: this page runs but files of the overlay pages are missing (`missing`); the title says so. `start`: START_FAILED and the error. Never throws.
 */
async function showFailure(d: BootDeps, pane: BootEl | null, kind: 'load' | 'parts' | 'start', e: unknown, missing: readonly string[] = []): Promise<void> {
  console.warn(kind === 'start' ? `multiclient: start failed (${codeOf(e)})` : 'multiclient: a module file is missing');
  // The host shows its own notice for a missing file unless this alert arrives within 5 s of its first miss: send it before anything is awaited.
  tileSummary(d, { title: kind === 'parts' ? PARTS_MISSING_TITLE : START_FAILED.title, lines: [kind === 'parts' ? missingLine(missing) : kind === 'start' ? `Error: ${codeOf(e)}` : LOAD_FAILED_LINE], severity: 'alert' });
  if (pane === null) return;
  try {
    let detail = `Error: ${codeOf(e)}`;
    if (kind === 'load') {
      const found = (await walkImports(new URL('./start.js', d.base).href, new URL('../', d.base).href, d.fetch)).missing;
      if (found.length > 0) detail = missingLine(found);
    } else if (kind === 'parts') {
      detail = missingLine(missing);
      const title = pane.querySelector('[data-t="boot-title"]');
      if (title !== null) title.textContent = PARTS_MISSING_TITLE;
    } else {
      for (const k of ['title', 'cause', 'help'] as const) { const el = pane.querySelector(`[data-t="boot-${k}"]`); if (el !== null) el.textContent = START_FAILED[k]; }
    }
    const line = pane.querySelector('[data-t="boot-detail"]');
    if (line !== null) { line.textContent = detail; line.removeAttribute('hidden'); }
  } catch { /* the static text stays */ }
  pane.removeAttribute('hidden');
  pane.setAttribute('data-state', 'failed');
  await theme(d);
}

/** Best effort: the app's colours on the pane. */
async function theme(d: BootDeps): Promise<void> {
  try {
    const ns = (d.eve as Partial<EveCyno> | undefined)?.theme;
    if (ns === undefined || d.loadTheme === undefined || d.setVar === undefined) return;
    const [t, m] = await Promise.all([ns.get(), d.loadTheme()]);
    for (const [k, v] of Object.entries(m.themeVars(t))) d.setVar(k, v);
  } catch { /* the default colours stay */ }
}

/** The files of the overlay pages' module graphs that cannot be fetched (each named once). */
async function overlayGaps(d: BootDeps): Promise<string[]> {
  const root = new URL('../', d.base).href, out: string[] = [];
  for (const entry of OVERLAY_ENTRIES) for (const f of (await walkImports(new URL(entry, root).href, root, d.fetch)).missing) if (!out.includes(f)) out.push(f);
  return out;
}

/** Starts the page: loads start.js, runs it, and shows the boot pane when the load, the start or MainApp.start() fails, or when a file of the overlay
 *  pages is missing (checked once the page runs; a failed start shows over it). Never rejects. */
export async function boot(d: BootDeps): Promise<void> {
  const pane = d.doc.querySelector('[data-t="boot"]');
  pane?.setAttribute('data-state', 'loading'); // this code runs: the pane's own reveal stops, it shows only from here
  const eve = d.eve as Partial<EveCyno> | undefined;
  if (eve?.windows === undefined || eve.overlays === undefined) { pane?.setAttribute('hidden', ''); return; } // no brain without these namespaces, as before
  let mod: Awaited<ReturnType<BootDeps['load']>>;
  try { mod = await d.load(); } catch (e) { await showFailure(d, pane, 'load', e); return; }
  let s: Started;
  try { s = mod.start(eve as EveCyno, d.doc.getElementById('mc-root')); } catch (e) { await showFailure(d, pane, 'start', e); return; }
  app = s.app;
  view = s.view;
  pane?.setAttribute('data-state', 'ok');
  pane?.setAttribute('hidden', '');
  const done = s.started.then(() => null, (e: unknown) => ({ e })); // handled at once: no unhandled rejection while the files are checked
  const gaps = await overlayGaps(d).catch(() => []);
  if (gaps.length > 0) await showFailure(d, pane, 'parts', null, gaps);
  else tileSummary(d, {}); // a clean boot: the alert of an earlier failed boot is persisted by the host and would stay on the Home tile
  const failed = await done;
  if (failed !== null) await showFailure(d, pane, 'start', failed.e); // the view stays below the pane
}

if (typeof document !== 'undefined') {
  void boot({
    eve: (globalThis as { eveCyno?: unknown }).eveCyno,
    doc: document,
    base: import.meta.url,
    load: () => import('./start.js'),
    fetch: (url) => fetch(url),
    loadTheme: () => import('../logic/overlayview.js'),
    setVar: (k, v) => { document.documentElement.style.setProperty(k, v); },
  });
}
