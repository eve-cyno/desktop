// --test=multiclient-plugin: the bundled multiclient plugin's overlay page in the real host, against the fake EVE clients (tools/fake-eve; test.sh
// exports their X11 ids in FAKE_EVE_IDS). The plugin is the built folder plugins/multiclient/dist/dev.evecyno.multiclient (`node plugins/multiclient/scripts/build.mjs`).
// The main page is the plugin's real one; the first checks speak the page bus (BroadcastChannel) from the main page and read the overlay pages' DOM
// by their data-t / data-state hooks. Input is synthetic (sendInputEvent into the slot views, never OS input); the result is read from the host side
// (overlay bounds, slot view bounds, the X server's active window, the window list). Checks run in order and the first failure ends the run:
// `TEST_FAIL <check>: <why>`. Character names, window titles and file paths are never printed: only ids, counts and codes.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { WebContents, WebContentsView } from 'electron';
import { app, BaseWindow, screen } from 'electron';

/** A spot on the primary display: fixed top-left coordinates fall on no display of a multi-monitor desktop and are relocated on restore. */
const onPrimary = (r: { x: number; y: number; width: number; height: number }): { x: number; y: number; width: number; height: number } => {
  const wa = screen.getPrimaryDisplay().workArea;
  return { ...r, x: wa.x + r.x, y: wa.y + r.y };
};
import type { OverlayInfo, WindowInfo } from '@eve-cyno/plugin-api';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import type { ElectronOverlayWindow } from './overlaywin';
import type { FileDialogs } from './files';
import { sharedPlugin } from './paths';
import { allowAll, copyPlugin, done, mkTemp } from './testmodes';
import { LogFeeder, line } from './testmode-gamelog-gen';
import { runLogLines } from './testmode-helpers';

const ID = 'dev.evecyno.multiclient';
const CH = 'dev.evecyno.multiclient/v1';
type Rect = { x: number; y: number; width: number; height: number };
type Ov = { id: number; win: number; key: string };
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const same = (a: Rect, b: Rect): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const PLACED_WAIT = 500; // the page posts `placed` 350 ms after the last wheel notch
const show = (r: Rect): string => `${r.x},${r.y} ${r.width}x${r.height}`;

const xdotool = (args: string[]): Promise<void> => new Promise((resolve, reject) => {
  execFile('xdotool', args, { timeout: 5000 }, err => err ? reject(new Error(`xdotool ${args[0]} failed`)) : resolve());
});
const xout = (cmd: string, args: string[]): Promise<string> => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 5000 }, (err, out) => {
    if (err && (err as { code?: unknown }).code !== 1) reject(new Error(`${cmd} failed`)); else resolve(String(out));
  });
});
async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>, every = 50): Promise<void> {
  const end = Date.now() + ms;
  for (;;) { // checked at least once, also when the time is already (nearly) used up
    if (await ok()) return;
    if (Date.now() >= end) break;
    await sleep(every);
  }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

export async function runMcPluginTest(cynod: Cynod) {
  // EVECYNO_MCP_CLIENTS=10 (test.sh, step multiclient-e2e10): the ten-client end-to-end checks instead of the two-client ones.
  const many = process.env.EVECYNO_MCP_CLIENTS;
  if (many !== undefined && many !== '10') return done(false, 'EVECYNO_MCP_CLIENTS is 10 or unset');
  const e2e10 = many === '10';
  // The two-client run ends with the status phase and the live checks (MCP-live-*): synthetic Gamelogs with 3 to 4 s mining cycles, so every wait is seconds.
  setTimeout(() => done(false, 'timeout'), e2e10 ? 480_000 : 600_000); // armed first: nothing below may hang the run
  // Everything this run writes to stdout and stderr is kept, for MC10-no-names.
  const runStart = new Date().toISOString();
  const written: string[] = [];
  for (const stream of [process.stdout, process.stderr]) {
    const orig = stream.write.bind(stream) as (...a: unknown[]) => boolean;
    stream.write = ((chunk: unknown, ...rest: unknown[]) => { written.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8')); return orig(chunk, ...rest); }) as typeof stream.write;
  }
  const ids = (process.env.FAKE_EVE_IDS ?? '').split(/\s+/).filter(Boolean).map(Number).filter(n => Number.isSafeInteger(n));
  if (ids.length < (e2e10 ? 10 : 2)) return done(false, e2e10 ? `${ids.length} fake EVE ids, want 10` : 'no fake EVE ids');
  const src = path.resolve(__dirname, '..', '..', 'plugins', 'multiclient', 'dist', ID);
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, 'plugin not built (node plugins/multiclient/scripts/build.mjs)');
  const [s1, s2] = [...ids].sort((a, b) => a - b).slice(0, 2);
  // Scripted file dialogs (no OS dialog opens): the next dialog answers `dialogPath` (a file in a temp folder). The settings view is in the main page, which is
  // 1000 x 700 here so that its controls can be clicked with real input events.
  let dialogPath: string | null = null;
  const dialogLog: { kind: 'save' | 'open'; title: string }[] = [];
  const dialogs: FileDialogs = {
    async save(o) { dialogLog.push({ kind: 'save', title: o.title }); return dialogPath; },
    async open(o) { dialogLog.push({ kind: 'open', title: o.title }); return dialogPath; },
  };
  const win = new BaseWindow({ width: 1000, height: 700, title: 'EVE-Cyno multiclient plugin' });
  const host = new PluginHost(win, cynod, () => {}, { prompter: allowAll(), fileDialogs: dialogs, isBuiltIn: id => id === ID }); // built-in as in the product: windows.setBounds is for built-in plugins only (API 1.29.0)
  if ((await host.open(copyPlugin(src, ID), { x: 0, y: 0, width: 1000, height: 700 })) === null) return done(false, 'the plugin did not load');
  await waitFor('the main page', 15_000, () => host.isReady(ID));

  const call = (expr: string): Promise<unknown> =>
    host.evalIn(ID, `(async () => { try { return await (${expr}); } catch (e) { return 'ERR ' + (e && e.code) + ': ' + (e && e.message); } })()`);
  // The host gives a plugin 100 calls a second; with ten clients the plugin's own pages can spend them, so a check's read waits and asks again (bounded: 6 s).
  let limited = 0;
  const readList = async (expr: string, what: string): Promise<unknown[]> => {
    for (let n = 0; ; n++) {
      const r = await call(expr);
      if (Array.isArray(r)) return r;
      if (String(r).includes('rate_limited') && n < 30) { limited++; await sleep(200); continue; }
      throw new Error(`${what} failed: ${String(r).slice(0, 80)}`);
    }
  };
  // The plugin's overlays of type 'thumb' (one per client). host.os.overlays.count(ID) also counts the click-through frame layers ('badge', one above each shown
  // thumbnail, created on their own timing since mc-asks), so the checks count the thumbnails only.
  const thumbCount = async (): Promise<number> => (await readList('eveCyno.overlays.list()', 'overlays.list') as OverlayInfo[]).filter(o => o.type === 'thumb').length;
  const windows = async (): Promise<WindowInfo[]> => await readList('eveCyno.windows.list()', 'windows.list') as WindowInfo[];
  // The main page listens on the bus from here on and keeps what it hears (hello, placed, toggleSkip, error) for the checks.
  await host.evalIn(ID, `window.__bus = []; window.__rec = new BroadcastChannel('${CH}'); window.__rec.onmessage = e => window.__bus.push(e.data); true`);
  const bus = async (t: string): Promise<{ t: string; overlayKey?: string; bounds?: Rect; code?: string }[]> =>
    ((await host.evalIn(ID, 'window.__bus')) as { t: string }[]).filter(m => m.t === t);
  const busClear = (): Promise<unknown> => host.evalIn(ID, 'window.__bus.length = 0; true');
  // A config from "main": the default profile changed by `mutate` (source of a function), plus global settings and skipped keys.
  const config = (mutate: string, settings: Record<string, unknown> = {}, skipped: string[] = []): Promise<unknown> => host.evalIn(ID, `(async () => {
    const { defaultProfile } = await import('./logic/profile.js');
    const p = defaultProfile('p1', 'Default'); (${mutate})(p);
    const ch = new BroadcastChannel('${CH}');
    ch.postMessage({ t: 'config', profile: p, settings: Object.assign({ snap: true, zoomOnHover: false, zoomFactor: 2, hideDelayMs: 0 }, ${JSON.stringify(settings)}), skipped: ${JSON.stringify(skipped)} });
    await new Promise(r => setTimeout(r, 60)); ch.close(); return true; })()`);

  let ovs: Ov[] = [];
  const dom = (o: Ov, expr: string): Promise<unknown> => host.evalInOverlay(o.id, `(() => { const r = document.querySelector('[data-t="overlay"]'); return (${expr}); })()`);
  const attr = (o: Ov, name: string): Promise<unknown> => dom(o, `r.getAttribute('${name}')`);
  const bounds = (o: Ov): Rect => host.os.overlays.windowOf(o.id)!.getBounds();
  const base = (o: Ov) => (host.os.overlays.windowOf(o.id) as ElectronOverlayWindow).base;
  const slotView = (o: Ov): WebContentsView => {
    const wcs = new Set(host.os.thumbnails.slotWcIds(ID));
    const v = base(o).contentView.children.find(c => wcs.has((c as WebContentsView).webContents?.id)) as WebContentsView | undefined;
    if (!v) throw new Error(`overlay ${o.id} has no slot view`);
    return v;
  };
  const slotViews = (o: Ov): WebContentsView[] => {
    const wcs = new Set(host.os.thumbnails.slotWcIds(ID));
    return base(o).contentView.children.filter(c => wcs.has((c as WebContentsView).webContents?.id)) as WebContentsView[];
  };
  const slotRectOf = (o: Ov): Rect => slotView(o).getBounds();
  const slotIdOf = (o: Ov): number => {
    const wc = slotView(o).webContents.id;
    for (let i = 1; i < 2000; i++) if (host.os.thumbnails.wcIdOf(i) === wc) return i;
    throw new Error('no slot id');
  };
  const active = async (): Promise<number> => Number((await xout('xdotool', ['getactivewindow'])).trim());
  const geometry = async (id: number): Promise<Rect> => {
    const m = Object.fromEntries((await xout('xdotool', ['getwindowgeometry', '--shell', String(id)])).split('\n').filter(Boolean).map(l => l.split('=') as [string, string]));
    return { x: Number(m.X), y: Number(m.Y), width: Number(m.WIDTH), height: Number(m.HEIGHT) };
  };
  const waitActive2 = (id: number, what: string): Promise<void> => waitFor(what, 4000, async () => (await active()) === id);
  const activate = async (id: number): Promise<void> => { await xdotool(['windowactivate', '--sync', String(id)]); await waitFor(`window ${id} active`, 3000, async () => (await active()) === id); };

  // Synthetic pointer input into a slot view, at SCREEN point (gx, gy): the view-local point follows the overlay as it moves (as a real pointer would).
  type Mods = 'shift' | 'control' | 'rightbuttondown' | 'leftbuttondown';
  const ptr = (o: Ov, type: 'mouseDown' | 'mouseUp' | 'mouseMove' | 'mouseEnter' | 'mouseLeave', gx: number, gy: number, button?: 'left' | 'right', modifiers: Mods[] = []): void => {
    const ob = bounds(o), sb = slotRectOf(o), wc: WebContents = slotView(o).webContents;
    wc.sendInputEvent({ type, x: gx - ob.x - sb.x, y: gy - ob.y - sb.y, globalX: gx, globalY: gy, button, clickCount: type === 'mouseMove' || type === 'mouseEnter' || type === 'mouseLeave' ? 0 : 1, modifiers });
  };
  const centre = (o: Ov): { x: number; y: number } => { const ob = bounds(o), sb = slotRectOf(o); return { x: ob.x + sb.x + Math.floor(sb.width / 2), y: ob.y + sb.y + Math.floor(sb.height / 2) }; };
  const click = (o: Ov, button: 'left' | 'right', modifiers: Mods[] = []): void => {
    const c = centre(o);
    ptr(o, 'mouseEnter', c.x, c.y);
    ptr(o, 'mouseDown', c.x, c.y, button, modifiers);
    ptr(o, 'mouseUp', c.x, c.y, button, modifiers);
  };
  const leave = (o: Ov): void => { const c = centre(o); ptr(o, 'mouseLeave', c.x, c.y); };
  const post = (m: unknown): Promise<unknown> => host.evalIn(ID, `(async () => { const ch = new BroadcastChannel('${CH}'); ch.postMessage(${JSON.stringify(m)}); await new Promise(r => setTimeout(r, 60)); ch.close(); return true; })()`);
  const reset = async (): Promise<void> => { await config('() => {}'); await sleep(150); await busClear(); };


  // ---- Helpers: seeding the plugin's storage, reloading the plugin, and the synthetic hotkey presses -----------------------------------------------------------
  const OFFLINE = 'f'.repeat(32);
  const CHORD_F9 = 'ctrl+alt+shift+F9', CHORD_F8 = 'ctrl+alt+shift+F8', CHORD_F7 = 'ctrl+alt+shift+F7';
  const press = (chord: string): Promise<void> => xdotool(['key', '--clearmodifiers', chord]);
  const charKeys = async (): Promise<[string, string]> => {
    const wl = await windows();
    const k = [s1, s2].map(w => wl.find(x => x.id === w)?.key ?? null);
    if (k[0] === null || k[1] === null) throw new Error('a fake client has no character key');
    return [k[0], k[1]];
  };
  const installRec = (): Promise<unknown> => host.evalIn(ID, `window.__bus = []; window.__rec = new BroadcastChannel('${CH}'); window.__rec.onmessage = e => window.__bus.push(e.data); true`);
  // The main page's renderer goes away and the host starts the plugin again: its overlays and chords go with it, as at a plugin reload. (A fresh crash budget first.)
  const reloadPlugin = async (): Promise<void> => {
    // What the Store still holds back (a debounced layout write, a write asked for again) must have landed before the page goes.
    await waitFor('the Store with no write pending', 15_000, async () => (await host.evalIn(ID, `import('./pages/main.js').then(m => m.app === null || m.app.store.pendingWrites() === 0, () => true)`)) === true, 100);
    await host.restart(ID);
    await host.crash(ID);
    await waitFor('the main page', 20_000, () => host.isReady(ID));
    await installRec();
  };
  const wipeStorage = async (): Promise<void> => {
    for (let n = 0; ; n++) {
      const r = await call(`(async () => { for (const k of await eveCyno.storage.keys()) await eveCyno.storage.delete({ key: k }); return true; })()`);
      if (r === true) return;
      if (n >= 8 || !String(r).includes('rate_limited')) throw new Error(`the storage was not wiped: ${String(r).slice(0, 60)}`);
      await sleep(400);
    }
  };
  // Clears the storage, then stores the default profile changed by `mutate` (source of a function of the profile) and some more keys. The plugin reads it on its next start.
  const seedProfile = async (mutate: string, extra: Record<string, unknown> = {}): Promise<void> => {
    await wipeStorage();
    await host.evalIn(ID, `(async () => {
      const { defaultProfile } = await import('./logic/profile.js');
      const p = defaultProfile('p1', 'Default'); (${mutate})(p);
      await eveCyno.storage.set({ key: 'profiles:index', value: { v: 1, ids: ['p1'] } });
      await eveCyno.storage.set({ key: 'active-profile', value: 'p1' });
      await eveCyno.storage.set({ key: 'profile:p1', value: p });
      for (const [k, v] of Object.entries(${JSON.stringify(extra)})) await eveCyno.storage.set({ key: k, value: v });
      return true; })()`);
  };
  // After a start: waits for one live overlay per fake client and points `ovs` at them (host overlay ids change with every start).
  const remap = async (boxed = false): Promise<void> => {
    await waitFor('an overlay per client', 25_000, async () => {
      const l = await call('eveCyno.overlays.list()');
      return Array.isArray(l) && l.length >= 2;
    });
    const wl = await windows(), l = await call('eveCyno.overlays.list()') as OverlayInfo[];
    ovs = [s1, s2].map(w => {
      const key = wl.find(x => x.id === w)?.key ?? '', o = l.find(x => x.key === key);
      if (!o) throw new Error(`no overlay for window ${w}`);
      return { id: o.id, win: w, key };
    });
    for (const o of ovs) await waitFor(`overlay ${o.id} live`, 20_000, async () => (await attr(o, 'data-state')) === 'live' && (boxed || slotViews(o).length === 1));
    await sleep(400); // the main page answers each hello about 30 ms after it
  };
  const hotkeysReady = (n: number): Promise<void> => waitFor(`${n} chords registered`, 10_000, async () => {
    const r = await call('eveCyno.hotkeys.list()') as { ok: boolean }[] | string;
    return Array.isArray(r) && r.length === n && r.every(x => x.ok);
  });
  // A right-button drag of an overlay by (dx, dy), as a user would do it (see MCP-drag-places-and-reports).
  const dragBy = async (o: Ov, dx: number, dy: number): Promise<void> => {
    const c = centre(o);
    ptr(o, 'mouseEnter', c.x, c.y);
    ptr(o, 'mouseDown', c.x, c.y, 'right', ['rightbuttondown']);
    for (let i = 1; i <= 6; i++) { ptr(o, 'mouseMove', c.x + Math.round(dx * i / 6), c.y + Math.round(dy * i / 6), undefined, ['rightbuttondown']); await sleep(40); }
    ptr(o, 'mouseUp', c.x + dx, c.y + dy, 'right');
    leave(o);
  };

  // ---- Helpers: the settings view (main page), driven with real input events ------------------------------------------------------------------------------
  const ui = (expr: string): Promise<unknown> => host.evalIn(ID, `(() => { try { return (${expr}); } catch (e) { return 'ERR ' + (e && e.message); } })()`);
  const one = (sel: string, i = 0): string => `document.querySelectorAll(${JSON.stringify(sel)})[${i}]`;
  // A real left click (mouse press + release into the page, the path a user's click takes): earns the page's gesture credit for `files`.
  const uiClick = async (sel: string, i = 0): Promise<void> => {
    const at = await ui(`(() => { const el = ${one(sel, i)}; if (!el) return null; el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }; })()`) as { x: number; y: number } | null;
    if (at === null || typeof at !== 'object') throw new Error(`nothing to click at ${sel}`);
    host.inputIn(ID, { type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: 1 });
    host.inputIn(ID, { type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: 1 });
    await sleep(120);
  };
  const uiPoint = async (sel: string, i = 0): Promise<{ x: number; y: number }> => {
    const at = await ui(`(() => { const el = ${one(sel, i)}; if (!el) return null; el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }; })()`) as { x: number; y: number } | null;
    if (at === null || typeof at !== 'object') throw new Error(`nothing at ${sel}`);
    return at;
  };
  const uiKey = async (keyCode: string, modifiers: ('control' | 'alt' | 'shift')[] = []): Promise<void> => {
    host.inputIn(ID, { type: 'keyDown', keyCode, modifiers });
    host.inputIn(ID, { type: 'keyUp', keyCode, modifiers });
    await sleep(120);
  };
  // Sets a field and tells the page it changed (what leaving the field does).
  const uiSet = async (sel: string, value: string | number, i = 0): Promise<void> => {
    await ui(`(() => { const el = ${one(sel, i)}; el.value = ${JSON.stringify(String(value))}; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await sleep(120);
  };
  // A read the host's rate limit refused comes back as a text naming rate_limited, not as the value (the export/import check read it as a 29-entry layout): retry like readList.
  const stored = async (key: string): Promise<unknown> => {
    for (let n = 0; ; n++) {
      const r = await call(`eveCyno.storage.get({ key: ${JSON.stringify(key)} })`);
      if (typeof r === 'string' && r.includes('rate_limited') && n < 30) { limited++; await sleep(200); continue; }
      return r;
    }
  };
  const profileIds = async (): Promise<string[]> => ((await stored('profiles:index')) as { ids: string[] }).ids;
  const activeId = async (): Promise<string> => (await stored('active-profile')) as string;
  const hotkeyList = async (): Promise<{ id: string; chord: string; ok: boolean; reason?: string }[]> => {
    const r = await call('eveCyno.hotkeys.list()');
    if (!Array.isArray(r)) throw new Error(`hotkeys.list gave ${String(r).slice(0, 60)}`);
    return r as { id: string; chord: string; ok: boolean; reason?: string }[];
  };
  const text = (sel: string, i = 0): Promise<unknown> => ui(`(${one(sel, i)} || {}).textContent`);
  const exists = async (sel: string): Promise<boolean> => (await ui(`${one(sel)} !== undefined`)) === true;
  const viewUp = (): Promise<void> => waitFor('the settings view', 10_000, () => exists('[data-t="profile-bar"]'));
  const group = (k1: string, k2: string, extra = ''): string => `{ id: 'g1', name: 'Miners', members: ['${k1}', '${k2}'], forward: [], backward: [], includeLogin: false${extra} }`;
  const rects = (k1: string, k2: string): Record<string, Rect> => ({ [k1]: onPrimary({ x: 100, y: 100, width: 256, height: 144 }), [k2]: onPrimary({ x: 500, y: 100, width: 256, height: 144 }) });
  // Every class, data-t, data-state and data attribute the view draws must be one of the design's lists (the snapshot's comment block).
  // The snapshot of the Artifact (2026-11-11) holds the whole view; the Hold times hooks are listed in their design (board-status-hold-2026-11-11), whose lists are added; so are the two group A delta boards (2026-11-14: colour box, zoom anchor per character, outline). The two mc-rest delta boards (2026-11-17) list the Undo, selection and Regions hooks.
  const designDir = path.resolve(__dirname, '..', '..', 'plugins', 'multiclient', 'design');
  const boards = ['plugin-multiclient-settings-html-2026-11-11.html', 'board-status-hold-2026-11-11.html', 'board-status-frame-2026-11-26.html', 'board-group-a-settings-2026-11-14.html', 'board-group-a-overlay-2026-11-14.html', 'board-mc-rest-settings-2026-11-17.html', 'board-mc-rest-overlay-2026-11-17.html', 'board-inset-frame-2026-11-26.html'].map(f => fs.readFileSync(path.join(designDir, f), 'utf8'));
  const listed = (label: string): Set<string> => new Set(boards.flatMap(b => (new RegExp(`^${label}: (.*)$`, 'm').exec(b)?.[1] ?? '').trim().split(/\s+/)));
  // The host groups board (board-host-groups-2026-11-06) has no comment lists: its classes, data-t hooks and data-state values are read from its markup.
  const hostBoard = fs.readFileSync(path.join(designDir, 'board-host-groups-2026-11-06.html'), 'utf8');
  const markup = (re: RegExp, split: boolean): string[] => [...hostBoard.matchAll(re)].flatMap(m => (split ? m[1].trim().split(/\s+/) : [m[1]]));
  const hostClasses = new Set(markup(/\bclass="([^"]*)"/g, true)), hostHooks = new Set(markup(/\bdata-t="([^"]*)"/g, false)), hostStates = new Set(markup(/\bdata-state="([^"]*)"/g, false));
  const assertVocabulary = async (): Promise<void> => {
    const got = await ui(`(() => { const classes = new Set(), hooks = new Set(), states = new Set(), attrs = new Set(); const root = document.getElementById('mc-root');
      for (const el of [root, ...root.querySelectorAll('*')]) { for (const c of el.classList) classes.add(c); if (el.hasAttribute('data-t')) hooks.add(el.getAttribute('data-t')); if (el.hasAttribute('data-state')) states.add(el.getAttribute('data-state'));
        for (const a of el.attributes) if (a.name.startsWith('data-')) attrs.add(a.name); if (el.id && el !== root) classes.add('id:' + el.id); }
      return { classes: [...classes], hooks: [...hooks], states: [...states], attrs: [...attrs] }; })()`) as { classes: string[]; hooks: string[]; states: string[]; attrs: string[] };
    const okClass = new Set([...listed('Classes used \\(mc-\\*\\)'), ...hostClasses, 'mc-legal']), // mc-legal: the FC disclaimer footer of board-legal-footers-2026-11-10 (a local board, not in this snapshot)
     okHook = new Set([...listed('data-t hooks(?: \\(tests select these\\))?'), ...hostHooks]), okState = new Set([...listed('data-state values'), ...hostStates]);
    const okAttr = new Set(['data-t', 'data-state', 'data-anchor', 'data-bid', 'data-code', 'data-density', 'data-op', 'data-chip', 'data-look', 'data-corner']); // data-chip: the status chips (board 2026-10-30); data-look, data-corner: the Status look cards (board 2026-11-03)
    const bad = [...got.classes.filter(c => !okClass.has(c)).map(c => `class ${c}`), ...got.hooks.filter(h => !okHook.has(h)).map(h => `data-t ${h}`),
      ...got.states.filter(x => !okState.has(x)).map(x => `data-state ${x}`), ...got.attrs.filter(a => !okAttr.has(a)).map(a => a)];
    if (bad.length > 0) throw new Error(`the view draws what the board does not have: ${bad.join(', ')}`);
    if (got.hooks.includes('group-login')) throw new Error('the dead includeLogin control is drawn');
  };
  // Both fake clients with a stored layout in the middle of the display (room for a 2x hover zoom about any anchor), plugin restarted, overlays live.
  const t5Start = async (mutate = 'p => {}', boxed = false): Promise<void> => {
    const [k1, k2] = await charKeys();
    await seedProfile(`p => { p.size = { width: 256, height: 144 }; (${mutate})(p); }`, { 'layout:p1:flat': { [k1]: onPrimary({ x: 600, y: 500, width: 256, height: 144 }), [k2]: onPrimary({ x: 1300, y: 500, width: 256, height: 144 }) } });
    await reloadPlugin();
    await remap(boxed);
    if (!boxed) await config(`p => {}`); // a boxed start keeps the stored profile: the overlays opened later (a login window) hear only the main page
    await sleep(200);
    await busClear();
  };
  // mc-rest group B: both clients with a stored layout in the middle of the display, snap off, plugin restarted, overlays live.
  const seedRects: Rect[] = [onPrimary({ x: 600, y: 300, width: 256, height: 144 }), onPrimary({ x: 1300, y: 300, width: 256, height: 144 })];
  const rcStart = async (extra: Record<string, unknown> = {}): Promise<void> => {
    const [k1, k2] = await charKeys();
    await seedProfile(`p => { p.size = { width: 256, height: 144 }; }`, { 'layout:p1:flat': { [k1]: seedRects[0], [k2]: seedRects[1] }, ...extra });
    await reloadPlugin();
    await remap();
    await config(`p => {}`, { snap: false });
    await sleep(300);
    await busClear();
    for (let i = 0; i < 2; i++) await waitFor(`overlay ${i} at its stored place`, 5000, () => same(bounds(ovs[i]), seedRects[i]));
  };
  const layoutOf = async (key: string): Promise<Rect> => ((await stored('layout:p1:flat')) as Record<string, Rect> | null)?.[key] ?? { x: -1, y: -1, width: -1, height: -1 };
  const dockOf = async (key: string): Promise<string | null> => ((await stored('profile:p1')) as { regionOf?: Record<string, string> } | null)?.regionOf?.[key] ?? null;
  const FIXTURE = 'dev.evecyno.test.multiclient';
  const exportFile = path.join(mkTemp('evecyno-mc-backup-'), 'layout.json');

  const checks: [string, () => Promise<void>][] = [
    // a message posted in the main page reaches every overlay page (the plugin origin and partition are shared). Evidence: each page's own
    // CSS variable changes. The names are in the pages before the post, so every page has attached its listener (it does that before it asks the window list).
    ['MCP-bus', async () => {
      await waitFor('two overlays from the main page', 20_000, async () => {
        const l = await call('eveCyno.overlays.list()');
        return Array.isArray(l) && (l as OverlayInfo[]).filter(o => o.type === 'thumb').length === 2; // the click-through frame layers ('badge') come and go on their own timing
      });
      const wl = await windows(), l = (await call('eveCyno.overlays.list()') as OverlayInfo[]).filter(o => o.type === 'thumb');
      ovs = [s1, s2].map(w => {
        const key = wl.find(x => x.id === w)?.key ?? '', o = l.find(x => x.key === key);
        if (!o) throw new Error(`no overlay for window ${w}`);
        return { id: o.id, win: w, key };
      });
      for (const o of ovs) await waitFor(`overlay ${o.id} drawn with a name`, 15_000, async () => (await dom(o, `(r.querySelector('[data-t="name"]') || {}).textContent || ''`)) !== '');
      // The real main page answers each overlay's hello with its own config (about 30 ms after the hello): let those answers pass before this check speaks as "main".
      for (const o of ovs) await waitFor(`overlay ${o.id} live`, 15_000, async () => (await attr(o, 'data-state')) === 'live');
      await sleep(500);
      await config(`p => { p.label.color = '#123456'; }`);
      for (const o of ovs) {
        await waitFor(`overlay ${o.id} hearing the main page`, 3000, async () => (await dom(o, `r.style.getPropertyValue('--mc-label-color')`)) === '#123456')
          .catch(() => { throw new Error('BLOCKED: a BroadcastChannel message of the main page did not reach an overlay page (P5)'); });
      }
    }],
    // One overlay and one live slot per fake client: the slot is the host's (a transparent view with video), the page draws a band around it.
    ['MCP-ready', async () => {
      await reset();
      await waitFor('two thumbnail overlay windows and two slots', 15_000, async () => (await thumbCount()) === 2 && host.os.thumbnails.count(ID) === 2);
      for (const o of ovs) {
        await waitFor(`overlay ${o.id} live`, 15_000, async () => (await attr(o, 'data-state')) === 'live' && (await host.os.thumbnails.testState(slotIdOf(o))).videoWidth > 0);
        if ((await dom(o, `document.querySelector('video, canvas') === null`)) !== true) throw new Error('the overlay page holds a video or canvas');
      }
      if (new Set(ovs.map(slotIdOf)).size !== 2) throw new Error('the slots share an id');
      if ((await bus('error')).length > 0) throw new Error(`an overlay reported ${String((await bus('error'))[0].code)}`);
    }],
    // The band around the slot is the chrome the logic computed: the slot view lies exactly inside border and band, whether the band is above or below, and
    // a skipped character keeps its marker (and its band) with the label off (row 43).
    ['MCP-band-geometry', async () => {
      const o = ovs[0];
      const expect = async (what: string, mk: (ob: Rect, border: number, band: number, top: boolean) => Rect): Promise<void> => {
        let last = '';
        await waitFor(`${what}: the slot view matching the band`, 4000, async () => {
          const info = await dom(o, `(() => { const s = r.querySelector('[data-t="label"]'); return { border: 0, band: s ? s.offsetHeight : 0, top: s ? s.getAttribute('data-anchor').startsWith('t') : false }; })()`) as { border: number; band: number; top: boolean };
          const want = mk(bounds(o), info.border, info.band, info.top), got = slotRectOf(o);
          last = `want ${show(want)} got ${show(got)}`;
          return same(want, got);
        }).catch((e: Error) => { throw new Error(`${e.message} (${last})`); });
      };
      const inner = (ob: Rect, b: number, band: number, top: boolean): Rect => ({ x: b, y: b + (top ? band : 0), width: ob.width - 2 * b, height: ob.height - 2 * b - band });
      await config(`p => {}`); // default: label on, anchor tl (a top band)
      await expect('top band', inner);
      await config(`p => { p.label.anchor = 'b'; p.label.px = 20; }`);
      await expect('bottom band', inner);
      await config(`p => { p.label.show = false; p.highlight.width = 5; }`);
      await expect('no band', inner);
      if ((await dom(o, `r.querySelector('[data-t="label"]') === null`)) !== true) throw new Error('a band is drawn with the label off');
      await config(`p => { p.label.show = false; }`, {}, [o.key]);
      await waitFor('the skip marker with the label off', 3000, async () => (await dom(o, `r.querySelector('[data-t="skip"]') !== null && r.getAttribute('data-skip') === '1'`)) === true);
      await expect('skip band', inner);
      if ((await dom(o, `r.querySelector('[data-t="name"]') === null`)) !== true) throw new Error('a skipped overlay with the label off shows the name'); // board: the marker only
      if ((await dom(ovs[1], `r.querySelector('[data-t="skip"]') === null`)) !== true) throw new Error('the other overlay shows a skip marker');
      await reset();
      await expect('default again', inner);
    }],
    ['MCP-click-focuses', async () => {
      await reset();
      await activate(s1);
      click(ovs[1], 'left');
      await waitFor(`window ${s2} becoming active`, 3000, async () => (await active()) === s2);
      if (host.os.credits.has(ID)) throw new Error('a credit was left over');
      if ((await bus('error')).length > 0) throw new Error(`an overlay reported ${String((await bus('error'))[0].code)}`);
      leave(ovs[1]);
    }],
    ['MCP-ctrl-click-minimizes', async () => {
      await activate(s1);
      click(ovs[1], 'left', ['control']);
      await waitFor(`window ${s2} minimized`, 3000, async () => (await windows()).find(w => w.id === s2)?.minimized === true);
      if ((await active()) !== s1) throw new Error('the active window changed');
      await xdotool(['windowactivate', String(s2)]).catch(() => undefined);
      await waitFor(`window ${s2} back`, 5000, async () => (await windows()).find(w => w.id === s2)?.minimized === false);
      leave(ovs[1]);
    }],
    // Shift+click toggles the skip mark: the page tells the main page and focuses nothing.
    ['MCP-shift-click-toggles-skip', async () => {
      await activate(s1);
      await busClear();
      click(ovs[1], 'left', ['shift']);
      await waitFor('toggleSkip on the bus', 3000, async () => (await bus('toggleSkip')).some(m => m.overlayKey === ovs[1].key));
      await sleep(200);
      if ((await active()) !== s1) throw new Error('the shift click focused a window');
      leave(ovs[1]);
    }],
    // A right-drag moves the overlay (the slot with it), no snap here; the main page hears `placed` with the final bounds. A plain right click is no drag.
    ['MCP-drag-places-and-reports', async () => {
      await config(`p => {}`, { snap: false });
      await sleep(200);
      await busClear();
      const o = ovs[0], b0 = bounds(o), s0 = slotRectOf(o), c = centre(o);
      const dx = 60, dy = 40;
      ptr(o, 'mouseEnter', c.x, c.y);
      ptr(o, 'mouseDown', c.x, c.y, 'right', ['rightbuttondown']);
      for (let i = 1; i <= 6; i++) { ptr(o, 'mouseMove', c.x + Math.round(dx * i / 6), c.y + Math.round(dy * i / 6), undefined, ['rightbuttondown']); await sleep(40); }
      ptr(o, 'mouseUp', c.x + dx, c.y + dy, 'right');
      const want = { x: b0.x + dx, y: b0.y + dy, width: b0.width, height: b0.height };
      await waitFor('the overlay at its new place', 3000, () => same(bounds(o), want)).catch(() => { throw new Error(`overlay is at ${show(bounds(o))}, wanted ${show(want)}`); });
      await waitFor('placed on the bus', 3000, async () => (await bus('placed')).length > 0);
      const placed = await bus('placed');
      if (placed.length !== 1 || placed[0].overlayKey !== o.key || !same(placed[0].bounds!, want)) throw new Error(`placed: ${JSON.stringify(placed.map(p => p.bounds))}`);
      if (!same(slotRectOf(o), s0)) throw new Error('the slot moved inside its overlay');
      if (!same(bounds(o), want)) throw new Error('the overlay moved after the drag ended');
      leave(o);
      // back, so the next checks start where this one did
      await host.evalIn(ID, `eveCyno.overlays.setBounds({ items: [{ id: ${o.id}, bounds: ${JSON.stringify(b0)} }] })`);
    }],
    ['MCP-right-click-is-no-drag', async () => {
      await busClear();
      const o = ovs[0], b0 = bounds(o);
      click(o, 'right', ['rightbuttondown']);
      await sleep(600);
      if ((await bus('placed')).length > 0) throw new Error('a plain right click posted placed');
      if (!same(bounds(o), b0)) throw new Error('a plain right click moved the overlay');
      leave(o);
    }],
    // The right button is released outside the window and no event arrives any more: the page ends the drag itself when it sees a blur or a mouse release of
    // its own (the timer for a cursor off the slot is pure logic, pinned in overlayview.test.ts) and reports `placed` once.
    ['MCP-stale-drag-ends', async () => {
      await config(`p => {}`, { snap: false });
      await sleep(200);
      await busClear();
      const o = ovs[0], b0 = bounds(o), c = centre(o);
      ptr(o, 'mouseEnter', c.x, c.y);
      ptr(o, 'mouseDown', c.x, c.y, 'right', ['rightbuttondown']);
      ptr(o, 'mouseMove', c.x + 20, c.y + 10, undefined, ['rightbuttondown']);
      await waitFor('the overlay following the drag', 3000, () => bounds(o).x === b0.x + 20);
      await sleep(300);
      if ((await bus('placed')).length > 0) throw new Error('placed came while the drag was still on');
      await host.evalInOverlay(o.id, `window.dispatchEvent(new Event('blur'))`);
      await waitFor('placed from the stale drag', 3000, async () => (await bus('placed')).length > 0);
      await sleep(300);
      const placed = await bus('placed');
      if (placed.length !== 1 || !same(placed[0].bounds!, bounds(o))) throw new Error(`placed: ${JSON.stringify(placed.map(p => p.bounds))}`);
      // the drag is over: a later move without the button moves nothing
      const at = bounds(o);
      ptr(o, 'mouseMove', c.x + 80, c.y + 50, undefined, []);
      await sleep(300);
      if (!same(bounds(o), at)) throw new Error('the overlay kept following after the drag was ended');
      leave(o);
      await host.evalIn(ID, `eveCyno.overlays.setBounds({ items: [{ id: ${o.id}, bounds: ${JSON.stringify(b0)} }] })`);
    }],
    // A wheel notch away from the user (sendInputEvent deltaY +, the page's wheel deltaY -) resizes by 10 %, the slot with it; the main page hears `placed` once the notches stop.
    ['MCP-wheel-resizes', async () => {
      await busClear();
      const o = ovs[0], b0 = bounds(o), c = centre(o);
      ptr(o, 'mouseEnter', c.x, c.y);
      slotView(o).webContents.sendInputEvent({ type: 'mouseWheel', x: 5, y: 5, globalX: c.x, globalY: c.y, deltaX: 0, deltaY: 120, wheelTicksY: 1 });
      await waitFor('the overlay larger', 3000, () => bounds(o).width > b0.width).catch((e: Error) => { throw new Error(`${e.message} (now ${show(bounds(o))}, was ${show(b0)})`); });
      const b1 = bounds(o);
      if (b1.x !== b0.x || b1.y !== b0.y) throw new Error('the resize moved the top-left corner');
      await waitFor('placed after the wheel', 3000, async () => (await bus('placed')).length > 0);
      const placed = (await bus('placed'))[0];
      if (!same(placed.bounds!, bounds(o))) throw new Error('placed does not carry the new size');
      const sb = slotRectOf(o);
      if (sb.x + sb.width > b1.width || sb.y + sb.height > b1.height) throw new Error('the slot lies outside its overlay');
      slotView(o).webContents.sendInputEvent({ type: 'mouseWheel', x: 5, y: 5, globalX: c.x, globalY: c.y, deltaX: 0, deltaY: -120, wheelTicksY: -1 });
      await waitFor('the overlay smaller again', 3000, () => bounds(o).width < b1.width);
      if (!(await bus('error')).every(m => m.code !== 'error')) throw new Error('an overlay reported a failure');
      leave(o);
      await sleep(PLACED_WAIT);
    }],
    // Hover zoom grows the overlay, then the slot; leaving puts both back.
    ['MCP-zoom-grows-and-returns', async () => {
      const o = ovs[1];
      await xdotool(['windowsize', '--sync', String(s2), '1000', '700']);
      await waitFor('the window list showing the larger window', 5000, async () => ((await windows()).find(w => w.id === s2)?.bounds.width ?? 0) >= 900);
      await config(`p => {}`, { zoomOnHover: true, zoomFactor: 2 });
      await sleep(200);
      const b0 = bounds(o), s0 = slotRectOf(o), c = centre(o);
      ptr(o, 'mouseEnter', c.x, c.y);
      ptr(o, 'mouseMove', c.x, c.y, undefined, []);
      await waitFor('the overlay grown', 4000, () => bounds(o).width > b0.width);
      await waitFor('the slot grown with it', 4000, () => slotRectOf(o).width > s0.width);
      const z = bounds(o), zs = slotRectOf(o);
      if (zs.x + zs.width > z.width || zs.y + zs.height > z.height) throw new Error('the zoomed slot lies outside the zoomed overlay');
      leave(o);
      await waitFor('the overlay back at its size', 4000, () => same(bounds(o), b0));
      await waitFor('the slot back', 4000, () => same(slotRectOf(o), s0));
      if ((await bus('error')).length > 0) throw new Error(`an overlay reported ${String((await bus('error'))[0].code)}`);
    }],
    // The host refuses a slot larger than the client; the page steps the slot down (x0.9, up to 3 tries) before it gives the zoom up. The client size the
    // host sees is faked (a test hook), so the result does not depend on window decorations: 800x500 is honoured after the steps.
    ['MCP-zoom-steps-down', async () => {
      await busClear();
      await config(`p => {}`, { zoomOnHover: true, zoomFactor: 10 });
      await sleep(200);
      const o = ovs[1], b0 = bounds(o), s0 = slotRectOf(o), c = centre(o);
      host.os.thumbnails.testClientSize(s2, { w: 800, h: 500 });
      try {
        ptr(o, 'mouseEnter', c.x, c.y);
        ptr(o, 'mouseMove', c.x, c.y, undefined, []);
        await waitFor('the zoom after the steps', 5000, () => slotRectOf(o).width > s0.width);
        await sleep(400);
        const z = slotRectOf(o);
        if (z.width > 800 || z.height > 500) throw new Error(`the slot ${show(z)} is larger than the faked client`);
        if (z.width <= s0.width) throw new Error('no zoom');
        if ((await bus('error')).length > 0) throw new Error(`a step that was refused was reported: ${String((await bus('error'))[0].code)}`);
        // Every kick of the page (a bus message, a repeated state) keeps the accepted step; the overlay never goes back to the full size and the host never sees it.
        const stepped = bounds(o), seen = new Set<string>([show(stepped)]);
        const ow = host.os.overlays.windowOf(o.id)!, orig = ow.setBounds.bind(ow), history: Rect[] = []; // every placement the host is asked for, flicker included
        ow.setBounds = (r: Rect) => { history.push({ ...r }); orig(r); };
        const now = await active(); // the same state the stub main page holds, so nothing else changes
        try {
          for (let i = 0; i < 4; i++) {
            void post({ t: 'state', activeWindowId: ids.includes(now) ? now : null, hidden: false });
            for (let k = 0; k < 8; k++) { seen.add(show(bounds(o))); await sleep(40); }
          }
        } finally { ow.setBounds = orig; }
        if (history.length > 0 || seen.size !== 1) throw new Error(`the overlay left the stepped size while zoomed: ${history.length} placements, ${[...seen].join(' | ')}`);
        if ((await bus('error')).length > 0) throw new Error('a later round reported a refusal');
        leave(o);
        await waitFor('back at the base size', 4000, () => same(bounds(o), b0) && same(slotRectOf(o), s0));
      } finally { host.os.thumbnails.testClientSize(s2, null); }
    }],
    // Zoom 10 on a window the host cannot honour (faked client 700x420 under an outer size of 1000x700: even three steps down stay too large) is
    // refused; the overlay is back at its size, no stuck frame, the main page hears bad_params once, and the page does not retry while the pointer stays.
    ['MCP-zoom-refused-reverts', async () => {
      await busClear();
      await config(`p => {}`, { zoomOnHover: true, zoomFactor: 10 });
      await sleep(200);
      const o = ovs[1], b0 = bounds(o), s0 = slotRectOf(o), c = centre(o);
      host.os.thumbnails.testClientSize(s2, { w: 700, h: 420 });
      try {
        ptr(o, 'mouseEnter', c.x, c.y);
        ptr(o, 'mouseMove', c.x, c.y, undefined, []);
        await waitFor('the refusal reported', 5000, async () => (await bus('error')).some(m => m.overlayKey === o.key));
        const codes = (await bus('error')).map(m => m.code);
        if (!codes.every(x => x === 'bad_params')) throw new Error(`error codes ${codes.join(',')}`);
        await sleep(700);
        if (!same(bounds(o), b0)) throw new Error(`stuck frame: overlay at ${show(bounds(o))}, was ${show(b0)}`);
        if (!same(slotRectOf(o), s0)) throw new Error('the slot changed');
        const n = (await bus('error')).length;
        if (n !== 1) throw new Error(`${n} error posts: refusals are posted once`);
        ptr(o, 'mouseMove', c.x + 1, c.y + 1, undefined, []); // pointer events do not retry the zoom while the pointer stays
        await sleep(500);
        if ((await bus('error')).length !== 1 || !same(bounds(o), b0)) throw new Error('the page retried the refused zoom');
        leave(o);
        await sleep(300);
        if (!same(bounds(o), b0)) throw new Error('the overlay moved on leave');
      } finally { host.os.thumbnails.testClientSize(s2, null); }
      await xdotool(['windowsize', '--sync', String(s2), '640', '400']).catch(() => undefined);
      await reset();
    }],
    // The main page places an overlay through its page (`place`). A hover-zoomed overlay goes back to its base place and size, no refusal.
    ['MCP-place-while-zoomed', async () => {
      await xdotool(['windowsize', '--sync', String(s2), '1000', '700']);
      await waitFor('the window list showing the larger window', 5000, async () => ((await windows()).find(w => w.id === s2)?.bounds.width ?? 0) >= 900);
      await config(`p => {}`, { zoomOnHover: true, zoomFactor: 2 });
      await sleep(200);
      await busClear();
      const o = ovs[1], b0 = bounds(o), s0 = slotRectOf(o), c = centre(o);
      ptr(o, 'mouseEnter', c.x, c.y);
      ptr(o, 'mouseMove', c.x, c.y, undefined, []);
      await waitFor('the overlay zoomed', 4000, () => bounds(o).width > b0.width);
      // a smaller place first (the shrink order), then the zoomed one back to the base while the pointer is still on the slot
      await post({ t: 'place', overlayKey: o.key, bounds: b0 });
      await waitFor('the overlay at its base place', 4000, () => same(bounds(o), b0));
      await waitFor('the slot at its base rect', 4000, () => same(slotRectOf(o), s0));
      await sleep(400);
      if (!same(bounds(o), b0)) throw new Error('the overlay zoomed again under the pointer');
      leave(o);
      await sleep(300);
      // a place of another size and spot (a grow, then a shrink back)
      const big = { x: b0.x + 10, y: b0.y + 10, width: b0.width + 40, height: b0.height + 24 };
      await post({ t: 'place', overlayKey: o.key, bounds: big });
      await waitFor('the grown place', 4000, () => same(bounds(o), big));
      await post({ t: 'place', overlayKey: o.key, bounds: b0 });
      await waitFor('back at the base', 4000, () => same(bounds(o), b0) && same(slotRectOf(o), s0));
      const errs = (await bus('error')).map(m => m.code);
      if (errs.length > 0) throw new Error(`an overlay reported ${errs.join(',')}`);
      await xdotool(['windowsize', '--sync', String(s2), '640', '400']).catch(() => undefined);
      await reset();
    }],
    // Row 16: the slot is dimmed to the profile opacity while its client is inactive and not hovered; active or hovered it is 1.
    ['MCP-opacity', async () => {
      await config(`p => { p.opacity = 0.5; }`);
      await activate(s1);
      const slotOf = (o: Ov): number => slotIdOf(o);
      const op = (o: Ov): number | undefined => host.os.thumbnails.testOpacity(slotOf(o));
      await waitFor('the inactive slot dimmed and the active one full', 4000, () => op(ovs[1]) === 0.5 && op(ovs[0]) === 1).catch(async (e: Error) => { throw new Error(`${e.message} (op0=${String(op(ovs[0]))} op1=${String(op(ovs[1]))} active=${await active()} s1=${s1} a0=${String(await attr(ovs[0], 'data-active'))} a1=${String(await attr(ovs[1], 'data-active'))})`); });
      const c = centre(ovs[1]);
      ptr(ovs[1], 'mouseEnter', c.x, c.y);
      ptr(ovs[1], 'mouseMove', c.x, c.y, undefined, []);
      await waitFor('the hovered slot full', 3000, () => op(ovs[1]) === 1);
      leave(ovs[1]);
      await waitFor('dimmed again after the pointer left', 3000, () => op(ovs[1]) === 0.5);
      await activate(s2);
      await waitFor('the opacities swapped with the active client', 4000, () => op(ovs[0]) === 0.5 && op(ovs[1]) === 1);
      await reset();
    }],
    // A slot whose capture stops reports unavailable: the band says so (the slot area stays empty, the host view is transparent); the page points it at
    // its window again 2 s later and it is live within 5 s.
    ['MCP-unavailable-recovers', async () => {
      const o = ovs[1];
      if ((await host.os.thumbnails.testEndTrack(slotIdOf(o))) !== true) throw new Error('no live track to end');
      await waitFor('the unavailable state in the page', 3000, async () => (await attr(o, 'data-state')) === 'unavailable');
      if ((await dom(o, `r.querySelector('[data-t="label"] [data-t="state-msg"]') !== null`)) !== true) throw new Error('the message is not in the band');
      await waitFor('live again', 6000, async () => (await attr(o, 'data-state')) === 'live');
      if ((await dom(o, `r.querySelector('[data-t="state-msg"]') === null`)) !== true) throw new Error('the message stayed');
      if (host.os.thumbnails.count(ID) !== 2) throw new Error('a slot was added or lost');
    }],
    // A client that goes away and comes back: the overlay ends with one live slot on it again (the main page may have said "no window" meanwhile, which drops the slot).
    ['MCP-rebind-after-restart', async () => {
      const o = ovs[0];
      await xdotool(['windowunmap', '--sync', String(s1)]);
      await waitFor('the closed state in the page', 4000, async () => (await attr(o, 'data-state')) === 'closed');
      if ((await dom(o, `r.querySelector('[data-t="state-msg"]') !== null`)) !== true) throw new Error('no message for a closed window');
      await xdotool(['windowmap', '--sync', String(s1)]);
      await waitFor('live again', 8000, async () => (await attr(o, 'data-state')) === 'live' && slotViews(o).length === 1);
      if (host.os.thumbnails.count(ID) !== 2) throw new Error(`${host.os.thumbnails.count(ID)} slots in the host`);
      await waitFor('frames', 8000, async () => (await host.os.thumbnails.testState(slotIdOf(o))).videoWidth > 0);
      const bad = (await bus('error')).map(m => m.code).filter(x => x !== 'bad_params');
      if (bad.length > 0) throw new Error(`an overlay reported ${bad[0]}`);
    }],
    // Fix 8: a restarted client is a NEW window with the same key. Here: window 1 goes away and window 2 takes its title, so the key of overlay 1 now lives in
    // window 2. Overlay 1 is live on it; overlay 2 (whose window now holds another key) drops its slot and says closed. Then everything comes back.
    ['MCP-rebind-new-window-same-key', async () => {
      const name = async (id: number): Promise<string> => (await xout('xdotool', ['getwindowname', String(id)])).replace(/\r?\n$/, '');
      const [n1, n2] = [await name(s1), await name(s2)];
      try {
        await xdotool(['windowunmap', '--sync', String(s1)]);
        await xdotool(['set_window', '--name', n1, String(s2)]);
        await waitFor('overlay 1 live on the new window', 8000, async () => (await attr(ovs[0], 'data-state')) === 'live' && slotViews(ovs[0]).length === 1);
        await waitFor('overlay 2 closed and without a slot', 8000, async () => (await attr(ovs[1], 'data-state')) === 'closed' && slotViews(ovs[1]).length === 0);
        await waitFor('frames from the new window', 8000, async () => (await host.os.thumbnails.testState(slotIdOf(ovs[0]))).videoWidth > 0);
      } finally {
        await xdotool(['set_window', '--name', n2, String(s2)]).catch(() => undefined);
        await xdotool(['windowmap', '--sync', String(s1)]).catch(() => undefined);
      }
      for (const o of ovs) await waitFor(`overlay ${o.id} live again`, 10_000, async () => (await attr(o, 'data-state')) === 'live' && slotViews(o).length === 1);
      if (host.os.thumbnails.count(ID) !== 2) throw new Error(`${host.os.thumbnails.count(ID)} slots in the host`);
    }],
    // The character logs out; the same window now shows the character screen (kind login, no key). The overlay of that key drops its slot and says
    // closed (the window is NOT gone from the list, so the host would never say so); the stub main page opens the login spot for it. Back to the character: live again.
    // Last: the stub's login overlay stays.
    ['MCP-logout-to-login', async () => {
      const o = ovs[0];
      const orig = (await xout('xdotool', ['getwindowname', String(s1)])).replace(/\r?\n$/, '');
      try {
        await xdotool(['set_window', '--name', 'EVE', String(s1)]);
        await waitFor('the overlay of the key closed with no slot', 6000, async () => (await attr(o, 'data-state')) === 'closed' && slotViews(o).length === 0);
      } finally { await xdotool(['set_window', '--name', orig, String(s1)]).catch(() => undefined); }
      await waitFor('the overlay live again on the character', 10_000, async () => (await attr(o, 'data-state')) === 'live' && slotViews(o).length === 1);
      await waitFor('frames', 8000, async () => (await host.os.thumbnails.testState(slotIdOf(o))).videoWidth > 0);
    }],

    // ---- The main page's brain (the real one: overlays per client, layouts, cycle groups, hotkeys, hide rules) --------------------------------------------
    // Nothing configured, nothing stored: the first start writes the three storage keys and registers no chord.
    ['MCP-first-run-registers-nothing', async () => {
      await wipeStorage();
      await reloadPlugin();
      await remap();
      const l = await call('eveCyno.hotkeys.list()');
      if (!Array.isArray(l) || l.length !== 0) throw new Error(`hotkeys.list() is ${JSON.stringify(l).slice(0, 80)}`);
      const idx = await call(`eveCyno.storage.get({ key: 'profiles:index' })`), act = await call(`eveCyno.storage.get({ key: 'active-profile' })`);
      const prof = await call(`eveCyno.storage.get({ key: 'profile:p1' })`) as { v?: number; id?: string; name?: string; groups?: unknown[] } | null;
      if (JSON.stringify(idx) !== '{"v":1,"ids":["p1"]}' || act !== 'p1') throw new Error(`index ${JSON.stringify(idx)} active ${String(act)}`);
      if (!prof || prof.v !== 1 || prof.id !== 'p1' || prof.name !== 'Default' || prof.groups?.length !== 0) throw new Error('the default profile is not stored');
      if (host.os.hotkeys.count(ID) !== 0) throw new Error('the host holds a chord');
    }],
    // A group of three members (one offline) on Control+Alt+Shift+F9: three presses follow the members, one switch per press, the offline member is passed over.
    ['MCP-cycle', async () => {
      const [k1, k2] = await charKeys();
      await seedProfile(`p => { p.groups = [{ id: 'g1', name: 'Fleet', members: ['${k2}', '${OFFLINE}', '${k1}'], forward: ['${CHORD_F9}'], backward: [], includeLogin: false }]; }`);
      await reloadPlugin();
      await remap();
      await hotkeysReady(1);
      await activate(s1);
      const seen: number[] = [];
      for (const want of [s2, s1, s2]) {
        await press(CHORD_F9);
        await waitFor(`window ${want} active after a press`, 4000, async () => (await active()) === want);
        seen.push(await active());
        await sleep(500); // the host drops a repeat of the same chord inside 250 ms; the next press is a new press
        if ((await active()) !== want) throw new Error('a press switched more than once');
      }
      if (seen.join() !== [s2, s1, s2].join()) throw new Error(`order ${seen.join()}`);
    }],
    // Shift+click marks a member skipped (this session only): the cycle passes it over; a plugin reload forgets the mark.
    ['MCP-cycle-skips-skipped', async () => {
      await activate(s1);
      await busClear();
      click(ovs[1], 'left', ['shift']);
      await waitFor('toggleSkip on the bus', 3000, async () => (await bus('toggleSkip')).some(m => m.overlayKey === ovs[1].key));
      leave(ovs[1]);
      await waitFor('the skip marker on the overlay', 3000, async () => (await dom(ovs[1], `r.getAttribute('data-skip')`)) === '1');
      await sleep(300);
      await press(CHORD_F9);
      await sleep(1000);
      if ((await active()) !== s1) throw new Error('the cycle went to the skipped member');
      await reloadPlugin();
      await remap();
      await hotkeysReady(1);
      if ((await dom(ovs[1], `r.getAttribute('data-skip')`)) === '1') throw new Error('the skip mark survived a reload');
      await activate(s1);
      await press(CHORD_F9);
      await waitFor('the cycle reaching the member again', 4000, async () => (await active()) === s2);
    }],
    // A client at the character screen: its window becomes the login spot `login:1`; the character's own overlay is left where it was. Back on the character: the
    // login overlay is gone and the character's overlay is live again. The login spot is fixed (same place the second time).
    ['MCP-login-overlay', async () => {
      const orig = (await xout('xdotool', ['getwindowname', String(s1)])).replace(/\r?\n$/, '');
      const own = ovs[0], at = bounds(own);
      const loginOv = async (): Promise<OverlayInfo | undefined> => ((await call('eveCyno.overlays.list()')) as OverlayInfo[]).find(o => o.key === 'login:1');
      const spots: Rect[] = [];
      try {
        for (let round = 0; round < 2; round++) {
          await xdotool(['set_window', '--name', 'EVE', String(s1)]);
          await waitFor('an overlay with the key login:1', 8000, async () => (await loginOv()) !== undefined);
          const lo = (await loginOv())!;
          await waitFor('the login overlay live', 8000, async () => (await host.evalInOverlay(lo.id, `document.querySelector('[data-t="overlay"]').getAttribute('data-state')`)) === 'live');
          spots.push(bounds({ id: lo.id, win: s1, key: 'login:1' }));
          await xdotool(['set_window', '--name', orig, String(s1)]);
          await waitFor('the login overlay gone', 8000, async () => (await loginOv()) === undefined);
          await waitFor('the character overlay live again', 8000, async () => (await attr(own, 'data-state')) === 'live' && slotViews(own).length === 1);
          if (!same(bounds(own), at)) throw new Error(`the character overlay moved: ${show(bounds(own))}, was ${show(at)}`);
        }
      } finally { await xdotool(['set_window', '--name', orig, String(s1)]).catch(() => undefined); }
      if (!same(spots[0], spots[1])) throw new Error(`the login spot moved: ${show(spots[0])} then ${show(spots[1])}`);
    }],
    // Row 95: another character logs into the same window. Its overlay opens where ITS layout says (the plugin's stored layout beats the host's memory of the key).
    ['MCP-char-switch', async () => {
      const orig = (await xout('xdotool', ['getwindowname', String(s1)])).replace(/\r?\n$/, '');
      const third = 'EVE - Third Pilot';
      const keyOfS1 = async (): Promise<string | null> => (await windows()).find(w => w.id === s1)?.key ?? null;
      try {
        await xdotool(['set_window', '--name', third, String(s1)]);
        await waitFor('a third character key', 8000, async () => { const k = await keyOfS1(); return k !== null && k !== ovs[0].key; });
        const k3 = (await keyOfS1())!;
        const ov3 = async (): Promise<Ov | undefined> => { const o = ((await call('eveCyno.overlays.list()')) as OverlayInfo[]).find(x => x.key === k3); return o ? { id: o.id, win: s1, key: k3 } : undefined; };
        await waitFor('the third character overlay', 8000, async () => (await ov3()) !== undefined);
        const o3 = (await ov3())!;
        await waitFor('its slot', 8000, async () => slotViews(o3).length === 1);
        await config(`p => {}`, { snap: false });
        await sleep(200);
        await busClear();
        await dragBy(o3, 70, 50);
        await waitFor('placed from the third overlay', 3000, async () => (await bus('placed')).some(m => m.overlayKey === k3));
        const placed = (await bus('placed')).filter(m => m.overlayKey === k3).pop()!.bounds!;
        await sleep(700);
        const stored = ((await call(`eveCyno.storage.get({ key: 'layout:p1:flat' })`)) as Record<string, Rect> | null)?.[k3];
        if (!stored || !same(stored, placed)) throw new Error(`stored layout ${stored ? show(stored) : 'none'}, placed ${show(placed)}`);
        await xdotool(['set_window', '--name', orig, String(s1)]);
        await waitFor('the first character back', 8000, async () => (await keyOfS1()) === ovs[0].key);
        // The layout of the third character is moved in storage (the host remembers the OLD spot under the key); a reload; the character logs in again.
        const wa = screen.getPrimaryDisplay().workArea; // a saved spot off every display is relocated on restore; the primary display's own area is never empty
        const want: Rect = { x: wa.x + 1200, y: wa.y + 700, width: 320, height: 180 };
        await call(`(async () => { const l = (await eveCyno.storage.get({ key: 'layout:p1:flat' })) || {}; l['${k3}'] = ${JSON.stringify(want)}; await eveCyno.storage.set({ key: 'layout:p1:flat', value: l }); return true; })()`);
        await sleep(500);
        await reloadPlugin();
        await remap();
        if (((await call('eveCyno.overlays.list()')) as OverlayInfo[]).some(x => x.key === k3)) throw new Error('an overlay of an absent character was opened');
        await xdotool(['set_window', '--name', third, String(s1)]);
        await waitFor('the overlay of the third character', 8000, async () => (await ov3()) !== undefined);
        const again = (await ov3())!;
        await waitFor('the overlay at its layout', 8000, () => same(bounds(again), want)).catch((e: Error) => { throw new Error(`${e.message} (at ${show(bounds(again))})`); });
      } finally { await xdotool(['set_window', '--name', orig, String(s1)]).catch(() => undefined); }
      await waitFor('everything back', 8000, async () => (await windows()).find(w => w.id === s1)?.key === ovs[0].key);
    }],
    // layoutMode perActive: each character has its own set; activating a client moves ALL overlays to that set.
    ['MCP-layout-per-active', async () => {
      const [k1, k2] = await charKeys();
      const A: Record<string, Rect> = { [k1]: onPrimary({ x: 100, y: 100, width: 320, height: 180 }), [k2]: onPrimary({ x: 500, y: 100, width: 320, height: 180 }) };
      const B: Record<string, Rect> = { [k1]: onPrimary({ x: 100, y: 500, width: 320, height: 180 }), [k2]: onPrimary({ x: 500, y: 500, width: 320, height: 180 }) };
      await seedProfile(`p => { p.layoutMode = 'perActive'; }`, { [`layout:p1:${k1}`]: A, [`layout:p1:${k2}`]: B });
      await reloadPlugin();
      await remap();
      const at = (set: Record<string, Rect>) => ovs.every(o => same(bounds(o), set[o.key]));
      const now = (): string => ovs.map(o => show(bounds(o))).join(' | ');
      await activate(s1);
      await waitFor('all overlays at the set of client 1', 8000, () => at(A)).catch((e: Error) => { throw new Error(`${e.message} (${now()})`); });
      await activate(s2);
      await waitFor('all overlays at the set of client 2', 8000, () => at(B)).catch((e: Error) => { throw new Error(`${e.message} (${now()})`); });
      await activate(s1);
      await waitFor('back at the set of client 1', 8000, () => at(A));
    }],
    // A stored entry that is off every display is applied fitted (and left as stored); the others exactly.
    ['MCP-displays-gone', async () => {
      const [k1, k2] = await charKeys();
      const exact: Rect = onPrimary({ x: 150, y: 120, width: 320, height: 180 }), away: Rect = { x: 9000, y: 9000, width: 320, height: 180 };
      await seedProfile(`p => {}`, { 'layout:p1:flat': { [k1]: exact, [k2]: away } });
      await reloadPlugin();
      await remap();
      const d = ((await call('eveCyno.windows.displays()')) as { bounds: Rect }[]).map(x => x.bounds);
      const onDisplay = (r: Rect): boolean => d.some(b => r.x >= b.x && r.y >= b.y && r.x + r.width <= b.x + b.width && r.y + r.height <= b.y + b.height);
      await waitFor('the exact entry in place', 6000, () => same(bounds(ovs[0]), exact));
      // fitted = slid to the nearest display edge (here the one display, so the bottom-right corner), not the host's default spot
      const fitted: Rect | null = d.length === 1 ? { x: d[0].x + d[0].width - away.width, y: d[0].y + d[0].height - away.height, width: away.width, height: away.height } : null;
      await waitFor('the off-display entry fitted onto a display', 6000, () => onDisplay(bounds(ovs[1])) && !same(bounds(ovs[1]), away) && (fitted === null || same(bounds(ovs[1]), fitted)))
        .catch((e: Error) => { throw new Error(`${e.message} (at ${show(bounds(ovs[1]))}, wanted ${fitted ? show(fitted) : 'on a display'})`); });
      await sleep(600);
      const stored = ((await call(`eveCyno.storage.get({ key: 'layout:p1:flat' })`)) as Record<string, Rect>)[k2];
      if (!stored || !same(stored, away)) throw new Error('the stored entry was changed');
      if ((await bus('error')).length > 0) throw new Error(`an overlay reported ${String((await bus('error'))[0].code)}`);
    }],
    // A reload of the plugin puts every overlay back where the user left it.
    ['MCP-restart-keeps-layout', async () => {
      await wipeStorage();
      await reloadPlugin();
      await remap();
      await config(`p => {}`, { snap: false });
      await sleep(300);
      await busClear();
      await dragBy(ovs[0], 140, 90);
      await dragBy(ovs[1], -30, 160);
      await waitFor('both placed', 3000, async () => { const k = new Set((await bus('placed')).map(m => m.overlayKey)); return ovs.every(o => k.has(o.key)); });
      await sleep(700);
      const before = ovs.map(bounds);
      await reloadPlugin();
      await remap();
      for (let i = 0; i < 2; i++) await waitFor(`overlay ${i + 1} where it was`, 8000, () => same(bounds(ovs[i]), before[i])).catch((e: Error) => { throw new Error(`${e.message} (at ${show(bounds(ovs[i]))}, was ${show(before[i])})`); });
      await sleep(500);
      for (let i = 0; i < 2; i++) if (!same(bounds(ovs[i]), before[i])) throw new Error(`overlay ${i + 1} moved after the restart`);
    }],
    // Rows 69 and 70: minimize all (the active window goes last) and the hide-all toggle.
    ['MCP-minimize-all-and-hide-all', async () => {
      await seedProfile(`p => { p.bindings.minimizeAll = ['${CHORD_F8}']; p.bindings.toggleHide = ['${CHORD_F7}']; }`);
      await reloadPlugin();
      await remap();
      await hotkeysReady(2);
      const visible = async (): Promise<boolean[]> => ((await call('eveCyno.overlays.list()')) as OverlayInfo[]).map(o => o.visible);
      if (!(await visible()).every(Boolean)) throw new Error('an overlay starts hidden');
      await press(CHORD_F7);
      await waitFor('every overlay hidden', 4000, async () => (await visible()).every(v => !v));
      await sleep(500);
      await press(CHORD_F7);
      await waitFor('every overlay shown again', 4000, async () => (await visible()).every(Boolean));
      await activate(s1);
      await sleep(300);
      await press(CHORD_F8);
      await waitFor('both clients minimized', 5000, async () => (await windows()).filter(w => w.kind === 'client').every(w => w.minimized));
      for (const w of [s2, s1]) {
        await xdotool(['windowactivate', String(w)]).catch(() => undefined);
        await waitFor(`window ${w} back`, 5000, async () => (await windows()).find(x => x.id === w)?.minimized === false);
      }
    }],

    // ---- The settings view ----------------------------------------------------------------------------------------------------------------------
    // The chip offers a pair; it registers Shift+X / Shift+Z only when it is clicked (never a first-run prompt). Headless display only: the grab takes Shift+X from a real desktop.
    ['MCP-accept-suggested-pair', async () => {
      if (process.env.EVECYNO_HEADLESS !== '1') { console.log('INFO MCP-accept-suggested-pair skipped: not a private display (Shift+X would be taken from the desktop)'); return; }
      const [k1, k2] = await charKeys();
      await seedProfile(`p => { p.groups = [${group(k1, k2)}]; }`);
      await reloadPlugin();
      await remap();
      await viewUp();
      await waitFor('the chip', 5000, () => exists('[data-t="group-suggest"]'));
      await sleep(600);
      if ((await hotkeyList()).length !== 0) throw new Error('chords were registered before the chip was clicked');
      await uiClick('[data-t="group-suggest"]');
      await waitFor('Shift+X and Shift+Z registered', 8000, async () => { const r = await hotkeyList(); return r.length === 2 && r.every(x => x.ok); });
      const r = await hotkeyList();
      if (r.find(x => x.id === 'g0.f0')?.chord !== 'Shift+X' || r.find(x => x.id === 'g0.b0')?.chord !== 'Shift+Z') throw new Error(`registered ${JSON.stringify(r.map(x => [x.id, x.chord]))}`);
      await waitFor('both chips drawn', 3000, async () => (await text('[data-t="group-forward"] [data-t="chord"]')) !== undefined && (await exists('[data-t="group-backward"] [data-t="chord"]')));
      if ((await exists('[data-t="group-suggest"]'))) throw new Error('the chip stays after it was used');
    }],
    // A key pressed while a chord field records becomes the canonical chord, is stored, registered, and drawn; Esc cancels.
    ['MCP-hotkey-capture', async () => {
      await seedProfile('p => {}');
      await reloadPlugin();
      await remap();
      await viewUp();
      await uiClick('[data-t="hk-minall"] [data-t="chord-record"]');
      await waitFor('the capture chip', 3000, () => exists('[data-t="hk-minall"] [data-t="chord-capture"][data-state="recording"]'));
      await uiKey('Escape');
      await waitFor('the capture cancelled', 3000, async () => !(await exists('[data-t="chord-capture"]')));
      if ((await hotkeyList()).length !== 0) throw new Error('Esc registered something');
      await uiClick('[data-t="hk-minall"] [data-t="chord-record"]');
      await waitFor('the capture chip again', 3000, () => exists('[data-t="chord-capture"]'));
      await uiKey('F10', ['control', 'alt', 'shift']);
      await waitFor('the chord stored', 5000, async () => JSON.stringify(((await stored('profile:p1')) as { bindings: { minimizeAll: string[] } }).bindings.minimizeAll) === '["Control+Alt+Shift+F10"]');
      await waitFor('the chord registered', 8000, async () => { const r = await hotkeyList(); return r.length === 1 && r[0].ok && r[0].chord === 'Control+Alt+Shift+F10' && r[0].id === 'minall.0'; });
      await waitFor('the chip drawn', 3000, async () => (await text('[data-t="hk-minall"] [data-t="chord"][data-bid="minall.0"]')) === 'Control+Alt+Shift+F10');
      if (await exists('[data-t="chord-capture"]')) throw new Error('the capture chip stays');
    }],
    // A chord another plugin holds is shown as refused on its own binding (by id), the other chord works. The fixture holds Control+Alt+Shift+F9.
    ['MCP-hotkey-refused-shown', async () => {
      const opened = await host.open(copyPlugin(sharedPlugin(FIXTURE), FIXTURE), { x: 0, y: 0, width: 10, height: 10 });
      if (opened === null) throw new Error('the fixture plugin did not load');
      await waitFor('the fixture', 10_000, () => host.isReady(FIXTURE));
      const held = await host.evalIn(FIXTURE, `(async () => { try { return await eveCyno.hotkeys.register({ bindings: [{ id: 'held', chord: 'Control+Alt+Shift+F9' }] }); } catch (e) { return 'ERR ' + (e && e.code); } })()`);
      if (!Array.isArray(held) || !(held as { ok: boolean }[])[0]?.ok) throw new Error(`the fixture could not hold the chord: ${JSON.stringify(held)?.slice(0, 80)}`);
      try {
        const [k1, k2] = await charKeys();
        await seedProfile(`p => { p.groups = [${group(k1, k2)}]; p.bindings.minimizeAll = ['Control+Alt+Shift+F9']; p.bindings.toggleHide = ['Control+Alt+Shift+F8']; }`);
        await reloadPlugin();
        await remap();
        await viewUp();
        await waitFor('the refusal line', 10_000, async () => (await ui(`(${one('[data-t="hotkey-res"][data-bid="minall.0"]')} || {}).getAttribute?.('data-state')`)) === 'taken');
        if ((await ui(`${one('[data-t="chord"][data-bid="minall.0"]')}.getAttribute('data-state')`)) !== 'taken') throw new Error('the chip does not show the refusal');
        const r = await hotkeyList();
        const a = r.find(x => x.id === 'minall.0'), b = r.find(x => x.id === 'hide.0');
        if (a?.ok !== false || a.reason !== 'taken') throw new Error(`the host said ${JSON.stringify(a)}`);
        if (b?.ok !== true) throw new Error(`the other chord did not work: ${JSON.stringify(b)}`);
        if (await exists('[data-t="hotkey-res"][data-bid="hide.0"]')) throw new Error('the working chord has a line');
        if ((await ui(`document.querySelectorAll('[data-t="hotkey-res"]').length`)) !== 1) throw new Error('more than the one refusal line');
        await assertVocabulary();
      } finally { await host.stop(FIXTURE); }
    }],
    // Clone, edit the clone's size, switch back and forth: the overlays take the layout and sizes of the profile in force.
    ['MCP-profile-clone-switch', async () => {
      const [k1, k2] = await charKeys();
      const lay = rects(k1, k2);
      await seedProfile(`p => { p.size = { width: 256, height: 144 }; }`, { 'layout:p1:flat': lay });
      await reloadPlugin();
      await remap();
      await viewUp();
      const atLay = (w: number, h: number) => ovs.every(o => same(bounds(o), { x: lay[o.key].x, y: lay[o.key].y, width: w, height: h }));
      await waitFor('the overlays at the seeded layout', 8000, () => atLay(256, 144));
      await uiClick('[data-t="profile-clone"]');
      await waitFor('two profiles', 5000, async () => (await profileIds()).length === 2);
      const clone = await activeId();
      if (clone === 'p1') throw new Error('the clone did not become active');
      if ((await ui(`${one('[data-t="profile-select"]')}.options.length`)) !== 2) throw new Error('the select does not list both profiles');
      await uiSet('[data-t="size-w"]', 480);
      await uiSet('[data-t="size-h"]', 270);
      await waitFor('the overlays at the clone size', 8000, () => atLay(480, 270)).catch((e: Error) => { throw new Error(`${e.message} (${ovs.map(o => show(bounds(o))).join(' | ')})`); });
      await uiSet('[data-t="profile-select"]', 'p1');
      await waitFor('the original profile in force', 5000, async () => (await activeId()) === 'p1');
      await waitFor('the overlays at the original size', 8000, () => atLay(256, 144)).catch((e: Error) => { throw new Error(`${e.message} (${ovs.map(o => show(bounds(o))).join(' | ')})`); });
      if (((await stored('profile:p1')) as { size: { width: number } }).size.width !== 256) throw new Error('the original profile changed');
      await uiSet('[data-t="profile-select"]', clone);
      await waitFor('the overlays at the clone size again', 8000, () => atLay(480, 270));
      await assertVocabulary();
    }],
    // Export, make another profile, import the file: the imported profile has the exported groups and layout, and becomes the active one.
    ['MCP-export-import', async () => {
      const [k1, k2] = await charKeys();
      const lay = rects(k1, k2);
      await seedProfile(`p => { p.size = { width: 256, height: 144 }; p.groups = [${group(k1, k2)}]; p.bindings.toggleHide = ['Control+Alt+Shift+F6']; }`, { 'layout:p1:flat': lay });
      await reloadPlugin();
      await remap();
      await viewUp();
      fs.rmSync(exportFile, { force: true });
      dialogPath = exportFile;
      const before = dialogLog.length;
      await uiClick('[data-t="export"]');
      await waitFor('the file written', 8000, () => fs.existsSync(exportFile));
      await waitFor('the export line', 3000, async () => (await ui(`${one('[data-t="backup-res"]')}.getAttribute('data-op') + ':' + ${one('[data-t="backup-res"]')}.getAttribute('data-state')`)) === 'export:ok');
      if (dialogLog.length !== before + 1 || dialogLog.at(-1)?.kind !== 'save') throw new Error('the export did not open one save dialog');
      const doc = JSON.parse(fs.readFileSync(exportFile, 'utf8')) as { format: string; version: number; profiles: { name: string; groups: unknown[] }[]; layouts: Record<string, unknown> };
      if (doc.format !== 'eve-cyno.multiclient.layout' || doc.version !== 1 || doc.profiles.length !== 1 || doc.profiles[0].groups.length !== 1) throw new Error('the exported file is not the layout of the profile');
      await uiClick('[data-t="profile-new"]');
      await waitFor('a new profile in force', 5000, async () => (await profileIds()).length === 2 && (await activeId()) !== 'p1');
      const fresh = await activeId();
      if (((await stored(`profile:${fresh}`)) as { groups: unknown[] }).groups.length !== 0) throw new Error('the new profile is not empty');
      await uiClick('[data-t="import"]');
      await waitFor('the imported profile in force', 8000, async () => (await profileIds()).length === 3 && (await activeId()) !== fresh);
      const imported = await activeId();
      const p = (await stored(`profile:${imported}`)) as { groups: { name: string; members: string[] }[]; bindings: { toggleHide: string[] }; size: { width: number } };
      if (p.groups.length !== 1 || p.groups[0].name !== 'Miners' || JSON.stringify(p.groups[0].members) !== JSON.stringify([k1, k2]) || p.bindings.toggleHide[0] !== 'Control+Alt+Shift+F6' || p.size.width !== 256) throw new Error('the imported profile is not the exported one');
      if (JSON.stringify(await stored(`layout:${imported}:flat`)) !== JSON.stringify(lay)) throw new Error('the imported layout is not the exported one');
      await waitFor('the overlays at the imported layout', 8000, () => ovs.every(o => same(bounds(o), lay[o.key])));
      await waitFor('the import line', 3000, async () => (await ui(`${one('[data-t="backup-res"]')}.getAttribute('data-op') + ':' + ${one('[data-t="backup-res"]')}.getAttribute('data-state')`)) === 'import:ok');
      if ((await text('[data-t="backup-res"]')) === undefined) throw new Error('no import text');
      await assertVocabulary();
    }],
    // A file of a newer version and a file that is not JSON each leave the profiles as they were and say why.
    ['MCP-import-refused-keeps-profile', async () => {
      const before = JSON.stringify([await profileIds(), await activeId(), await stored(`profile:${await activeId()}`)]);
      const refuse = async (body: string, code: string): Promise<void> => {
        fs.writeFileSync(exportFile, body);
        dialogPath = exportFile;
        await uiClick('[data-t="import"]');
        await waitFor(`the ${code} line`, 5000, async () => (await ui(`(${one('[data-t="backup-res"]')} || {}).getAttribute?.('data-code')`)) === code);
        if ((await ui(`${one('[data-t="backup-res"]')}.getAttribute('data-state')`)) !== 'err') throw new Error(`${code} is not an error line`);
        await sleep(300);
        if (JSON.stringify([await profileIds(), await activeId(), await stored(`profile:${await activeId()}`)]) !== before) throw new Error(`a refused ${code} file changed the profiles`);
      };
      await refuse(JSON.stringify({ format: 'eve-cyno.multiclient.layout', version: 2, profiles: [], layouts: {}, names: {} }), 'newer_version');
      await refuse('{ not json', 'not_json');
      await refuse(JSON.stringify({ format: 'something else' }), 'wrong_format');
      dialogPath = null; // the user cancels the dialog: no line, nothing changes
      await uiClick('[data-t="import"]');
      await waitFor('the line cleared on cancel', 3000, async () => !(await exists('[data-t="backup-res"]')));
    }],
    // Without the files grant there is no namespace: Export and Import are disabled and the view says why. (The same view mounted without `files`, next to the real one.)
    ['MCP-no-files-namespace', async () => {
      const r = await ui(`(() => { return typeof eveCyno.files; })()`);
      if (r !== 'object') throw new Error(`the granted plugin has files: ${String(r)}`);
      const res = await host.evalIn(ID, `(async () => {
        const m = await import('./pages/main.js'); const v = await import('./pages/settings-view.js');
        const box = document.createElement('div'); box.id = 'nofiles-test'; document.body.append(box);
        const root = document.createElement('div'); box.append(root);
        v.mountSettings(root, { app: m.app, eve: { theme: eveCyno.theme } });
        await new Promise(r => setTimeout(r, 200));
        const out = { exp: root.querySelector('[data-t="export"]').disabled, imp: root.querySelector('[data-t="import"]').disabled, note: (root.querySelector('[data-t="backup-nofiles"]') || {}).textContent || '' };
        box.remove(); return out; })()`) as { exp: boolean; imp: boolean; note: string } | string;
      if (typeof res === 'string') throw new Error(`the extra view failed: ${res.slice(0, 80)}`);
      if (!res.exp || !res.imp) throw new Error('Export or Import is enabled without files');
      if (!res.note.includes('File access was not granted')) throw new Error('the reason is not shown');
      if ((await exists('[data-t="backup-nofiles"]'))) throw new Error('the real view shows the no-files line');
    }],
    // Turning off "layout per active character" asks first (Keep changes nothing) and then deletes the per-character layouts (row 10).
    ['MCP-per-active-off-clears', async () => {
      const [k1, k2] = await charKeys();
      await seedProfile(`p => { p.layoutMode = 'perActive'; }`, { [`layout:p1:${k1}`]: rects(k1, k2), [`layout:p1:${k2}`]: rects(k2, k1), 'layout:p1:flat': rects(k1, k2) });
      await reloadPlugin();
      await remap();
      await viewUp();
      await uiClick('[data-t="layout-per-active"]');
      await waitFor('the confirm', 3000, () => exists('[data-t="layout-off-confirm"]'));
      if (!String(await text('[data-t="layout-off-confirm"]')).includes('Delete the layouts of 2 characters?')) throw new Error('the confirm does not name the count');
      if ((await ui(`document.activeElement && document.activeElement.getAttribute('data-t')`)) !== 'layout-off-cancel') throw new Error('the focus is not on Keep');
      await uiKey('Escape');
      await waitFor('Esc keeps', 3000, async () => !(await exists('[data-t="layout-off-confirm"]')));
      if (((await stored('profile:p1')) as { layoutMode: string }).layoutMode !== 'perActive' || (await stored(`layout:p1:${k1}`)) === null) throw new Error('Esc changed something');
      await uiClick('[data-t="layout-per-active"]');
      await waitFor('the confirm again', 3000, () => exists('[data-t="layout-off-ok"]'));
      await uiClick('[data-t="layout-off-ok"]');
      await waitFor('the profile is flat', 5000, async () => ((await stored('profile:p1')) as { layoutMode: string }).layoutMode === 'flat');
      await waitFor('the per-character layouts are gone', 5000, async () => (await stored(`layout:p1:${k1}`)) === null && (await stored(`layout:p1:${k2}`)) === null);
      if ((await stored('layout:p1:flat')) === null) throw new Error('the flat layout went too');
    }],
    // A profile saved by a newer plugin version stays as it is: the view is read only, says so, and a press on a control changes nothing in storage.
    ['MCP-newer-profile-readonly', async () => {
      await wipeStorage();
      await host.evalIn(ID, `(async () => {
        const { defaultProfile } = await import('./logic/profile.js');
        const p = Object.assign(defaultProfile('p1', 'Future'), { v: 2, shiny: true });
        await eveCyno.storage.set({ key: 'profiles:index', value: { v: 1, ids: ['p1'] } });
        await eveCyno.storage.set({ key: 'active-profile', value: 'p1' });
        await eveCyno.storage.set({ key: 'profile:p1', value: p }); return true; })()`);
      const was = JSON.stringify(await stored('profile:p1'));
      await reloadPlugin();
      await remap();
      await viewUp();
      if ((await ui(`document.getElementById('mc-root').getAttribute('data-state')`)) !== 'readonly') throw new Error('the view is not read only');
      if ((await ui(`${one('[data-t="profile-res"]')}.getAttribute('data-state')`)) !== 'newer') throw new Error('no newer line');
      if ((await ui(`${one('[data-t="profile-clone"]')}.disabled`)) !== true) throw new Error('Clone is enabled');
      if ((await ui(`${one('[data-t="profile-new"]')}.disabled`)) !== false) throw new Error('New is off: a corrupt or newer-only profile has no way out');
      await uiClick('[data-t="lock"]').catch(() => undefined); // inert: the click goes nowhere
      await sleep(400);
      if (JSON.stringify(await stored('profile:p1')) !== was) throw new Error('the newer profile was overwritten');
      await assertVocabulary();
      await uiClick('[data-t="profile-new"]');
      await waitFor('a new profile in force', 5000, async () => (await profileIds()).length === 2 && (await activeId()) !== 'p1');
      if (JSON.stringify(await stored('profile:p1')) !== was) throw new Error('New changed the newer profile');
      await waitFor('the view editable again', 3000, async () => (await ui(`document.getElementById('mc-root').getAttribute('data-state')`)) === null);
    }],

    // A member and a chord are found in THEIR group and field, not by their place on the page. Also: the last profile cannot be deleted (button off, line shown).
    ['MCP-group-ops-by-group', async () => {
      const [k1, k2] = await charKeys();
      const [c3, c4, c5] = ['c', 'd', 'e'].map(c => c.repeat(32));
      await seedProfile(`p => { p.groups = [{ id: 'g1', name: 'Miners', members: ['${k1}', '${k2}'], forward: [], backward: [], includeLogin: false },
        { id: 'g2', name: 'Scouts', members: ['${c3}', '${c4}', '${c5}'], forward: ['Control+Alt+Shift+F5', 'Control+Alt+Shift+F4'], backward: [], includeLogin: false }]; }`);
      await reloadPlugin();
      await remap();
      await viewUp();
      const groups = async () => ((await stored('profile:p1')) as { groups: { members: string[]; forward: string[] }[] }).groups;
      await uiClick('[data-t="member-remove"]', 2); // the first member of the second group
      await waitFor('the member removed from the second group', 5000, async () => JSON.stringify((await groups())[1].members) === JSON.stringify([c4, c5]));
      if (JSON.stringify((await groups())[0].members) !== JSON.stringify([k1, k2])) throw new Error('the first group changed');
      await uiClick('[data-t="member-up"]', 3); // the second member of the second group
      await waitFor('the member moved up in the second group', 5000, async () => JSON.stringify((await groups())[1].members) === JSON.stringify([c5, c4]));
      await uiClick('[data-t="chord-remove"]', 1); // the second Next chord of the second group
      await waitFor('the second chord removed', 5000, async () => JSON.stringify((await groups())[1].forward) === JSON.stringify(['Control+Alt+Shift+F5']));
      if ((await ui(`${one('[data-t="profile-delete"]')}.disabled`)) !== true) throw new Error('Delete is enabled with one profile');
      if ((await ui(`(${one('[data-t="profile-res"]')} || {}).getAttribute?.('data-state')`)) !== 'last') throw new Error('no line about the last profile');
    }],
    // An export made after a thumbnail was moved holds the new place, even when the pointer was over the button before the move.
    ['MCP-export-after-drag', async () => {
      const [k1, k2] = await charKeys();
      await seedProfile(`p => { p.size = { width: 256, height: 144 }; }`, { 'layout:p1:flat': rects(k1, k2) });
      await reloadPlugin();
      await remap();
      await viewUp();
      const at = await uiPoint('[data-t="export"]');
      host.inputIn(ID, { type: 'mouseMove', x: at.x, y: at.y });
      await sleep(700); // the text is prepared for the layout as it is now
      await busClear();
      await dragBy(ovs[0], 140, 90);
      await waitFor('placed', 3000, async () => (await bus('placed')).some(m => m.overlayKey === ovs[0].key));
      await sleep(600);
      const now = bounds(ovs[0]);
      fs.rmSync(exportFile, { force: true });
      dialogPath = exportFile;
      await uiClick('[data-t="export"]');
      await waitFor('the file written', 8000, () => fs.existsSync(exportFile));
      const doc = JSON.parse(fs.readFileSync(exportFile, 'utf8')) as { layouts: Record<string, Record<string, Rect>> };
      const got = doc.layouts['layout:p1:flat']?.[ovs[0].key];
      if (!got || !same(got, now)) throw new Error(`the file holds ${got ? show(got) : 'nothing'}, the thumbnail is at ${show(now)}`);
    }],
    // a double click on the delete confirm deletes one profile, not two.
    ['MCP-delete-double-click', async () => {
      await viewUp();
      await waitFor('storage read', 10_000, async () => (await stored('profiles:index')) !== null);
      await sleep(300);
      await uiClick('[data-t="profile-clone"]');
      await waitFor('two profiles', 5000, async () => (await profileIds()).length === 2);
      await uiClick('[data-t="profile-clone"]');
      await waitFor('three profiles', 5000, async () => (await profileIds()).length === 3);
      await uiClick('[data-t="profile-delete"]');
      await waitFor('the confirm', 3000, () => exists('[data-t="profile-delete-ok"]'));
      const at = await uiPoint('[data-t="profile-delete-ok"]');
      for (let i = 0; i < 2; i++) { host.inputIn(ID, { type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: i + 1 }); host.inputIn(ID, { type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: i + 1 }); }
      await waitFor('one profile deleted', 5000, async () => (await profileIds()).length === 2);
      await sleep(800);
      if ((await profileIds()).length !== 2) throw new Error(`${(await profileIds()).length} profiles are left after one confirm`);
    }],
    ['MCP-delete-confirm-ends-on-switch', async () => {
      await viewUp();
      await waitFor('storage read', 10_000, async () => (await stored('profiles:index')) !== null);
      await sleep(300);
      await uiClick('[data-t="profile-clone"]');
      await waitFor('two profiles', 5000, async () => (await profileIds()).length >= 2);
      await uiClick('[data-t="profile-delete"]');
      await waitFor('the confirm', 3000, () => exists('[data-t="profile-delete-ok"]'));
      await host.evalIn(ID, `import('./pages/main.js').then(m => { const a = m.app.store.activeId(); const o = m.app.store.profileIds().find((i) => i !== a); return m.app.switchProfile(o); })`);
      await waitFor('the confirm gone after the switch', 5000, async () => !(await exists('[data-t="profile-delete-ok"]')));
    }],
    // A storage error is read only with a Retry that reads storage again (app.reload()); the view is live again after it.
    ['MCP-retry-after-storage-error', async () => {
      await host.evalIn(ID, `(async () => { const m = await import('./pages/main.js'); m.app.store.st.error = 'unavailable'; m.app.store.emit('status'); return true; })()`);
      await waitFor('the read only view with Retry', 5000, async () => (await ui(`document.getElementById('mc-root').getAttribute('data-state')`)) === 'readonly' && (await exists('[data-t="profile-res"] button')));
      if ((await ui(`${one('[data-t="profile-new"]')}.disabled`)) !== true) throw new Error('New is enabled while storage was not read');
      await uiClick('[data-t="profile-res"] button');
      await waitFor('the view live again', 8000, async () => (await ui(`document.getElementById('mc-root').getAttribute('data-state')`)) === null && !(await exists('[data-t="profile-res"] button')));
      if ((await host.evalIn(ID, `import('./pages/main.js').then(m => m.app.store.status().error)`)) !== null) throw new Error('the error stays');
    }],

    // ---- The colour box, its click path and the per-character zoom anchor (real input through the X server where a user's input is the point) ----------
    // The colour box detaches the live slot (the host holds one slot less), draws the tile in the plugin page, and attaches again when it goes off. The changes come
    // as a config from "main" (the way this mode changes every other setting); the slot count is the host's own.
    ['MCP-placeholder-detach-reattach', async () => {
      await t5Start();
      const COL = '#2a7f62', RGB = 'rgb(42, 127, 98)';
      const n = host.os.thumbnails.count(ID);
      if (n !== 2) throw new Error(`${n} slots in the host before the box, want 2`);
      const tile = (o: Ov): Promise<unknown> => dom(o, `(() => { const t = r.querySelector('[data-t="placeholder"]'); return t === null ? null : { colour: r.style.getPropertyValue('--mc-ph-color'), bg: getComputedStyle(t).backgroundColor, cls: t.className }; })()`);
      const noTile = async (o: Ov): Promise<boolean> => (await tile(o)) === null;
      const backLive = async (os: Ov[]): Promise<void> => {
        for (const o of os) {
          await waitFor(`overlay ${o.id} live with a slot`, 10_000, async () => (await attr(o, 'data-state')) === 'live' && slotViews(o).length === 1 && await noTile(o));
          await waitFor(`frames on overlay ${o.id}`, 8000, async () => (await host.os.thumbnails.testState(slotIdOf(o))).videoWidth > 0);
        }
      };
      // one character boxed
      await config(`p => { p.placeholder = { all: false, color: '#111111', chars: { '${ovs[0].key}': '${COL}' } }; }`);
      await waitFor('one slot less in the host', 8000, () => host.os.thumbnails.count(ID) === n - 1)
        .catch((e: Error) => { throw new Error(`${e.message} (${host.os.thumbnails.count(ID)} slots)`); });
      await waitFor('the tile on the boxed overlay', 5000, async () => (await tile(ovs[0])) !== null);
      const t = await tile(ovs[0]) as { colour: string; bg: string; cls: string };
      if (t.colour !== COL || t.bg !== RGB || !t.cls.split(/\s+/).includes('mc-ov-ph')) throw new Error(`the tile is ${JSON.stringify(t)}, want ${COL} / ${RGB}`);
      if (slotViews(ovs[0]).length !== 0) throw new Error('the boxed overlay still holds a slot view');
      if ((await attr(ovs[0], 'data-state')) !== 'live') throw new Error(`the boxed overlay says ${String(await attr(ovs[0], 'data-state'))}`);
      if (slotViews(ovs[1]).length !== 1 || !(await noTile(ovs[1]))) throw new Error('the other overlay lost its live slot or shows a tile');
      await sleep(600);
      if (host.os.thumbnails.count(ID) !== n - 1) throw new Error(`${host.os.thumbnails.count(ID)} slots after a pause, want ${n - 1}`);
      // off again
      await config(`p => {}`);
      await waitFor('the slot count back', 8000, () => host.os.thumbnails.count(ID) === n);
      await backLive(ovs);
      // "all": no slot for a character window nor for a login window, a tile on every overlay
      // "all" is stored in the profile (an overlay opened later, for a login window, hears the real main page, not a test's message from "main")
      await t5Start(`p => { p.placeholder = { all: true, color: '${COL}', chars: {} }; }`, true);
      await waitFor('no slot at all', 8000, () => host.os.thumbnails.count(ID) === 0).catch((e: Error) => { throw new Error(`${e.message} (${host.os.thumbnails.count(ID)} slots)`); });
      for (const o of ovs) await waitFor(`a tile on overlay ${o.id}`, 5000, async () => (await tile(o)) !== null);
      const orig = (await xout('xdotool', ['getwindowname', String(s1)])).replace(/\r?\n$/, '');
      try {
        await xdotool(['set_window', '--name', 'EVE', String(s1)]);
        let lo: OverlayInfo | undefined;
        await waitFor('the login overlay', 10_000, async () => { lo = ((await call('eveCyno.overlays.list()')) as OverlayInfo[]).find(o => o.key === 'login:1'); return lo !== undefined; });
        const lov: Ov = { id: lo!.id, win: s1, key: 'login:1' };
        await waitFor('a tile on the login overlay', 8000, async () => (await tile(lov)) !== null)
          .catch(async (e: Error) => { throw new Error(`${e.message} (state ${String(await attr(lov, 'data-state'))}, slot views ${slotViews(lov).length}, host slots ${host.os.thumbnails.count(ID)}, ph colour '${String(await dom(lov, `r.style.getPropertyValue('--mc-ph-color')`))}')`); });
        const lt = await tile(lov) as { colour: string };
        if (lt.colour !== COL) throw new Error(`the login tile is ${lt.colour}`);
        await sleep(500);
        if (host.os.thumbnails.count(ID) !== 0) throw new Error(`${host.os.thumbnails.count(ID)} slots with a login window boxed`);
      } finally { await xdotool(['set_window', '--name', orig, String(s1)]).catch(() => undefined); }
      await waitFor('the login overlay gone', 10_000, async () => ((await call('eveCyno.overlays.list()')) as OverlayInfo[]).every(o => o.key !== 'login:1'));
      await waitFor('both characters boxed after the login', 8000, async () => (await tile(ovs[0])) !== null && (await tile(ovs[1])) !== null && host.os.thumbnails.count(ID) === 0);
      await config(`p => {}`);
      await waitFor('the slot count back after all off', 10_000, () => host.os.thumbnails.count(ID) === n);
      await backLive(ovs);
      await sleep(500);
      if (host.os.thumbnails.count(ID) !== n) throw new Error(`${host.os.thumbnails.count(ID)} slots at the end, want ${n}: a slot leaked`);
      if ((await bus('error')).some(m => m.code !== 'bad_params')) throw new Error(`an overlay reported ${String((await bus('error'))[0].code)}`);
    }],
    // A boxed tile has no slot: real OS input reaches the page's DOM. A left click focuses the client, a right-drag moves the overlay; nothing is minimized.
    ['MCP-placeholder-click-focuses', async () => {
      await t5Start();
      await config(`p => { p.placeholder = { all: false, color: '#111111', chars: { '${ovs[1].key}': '#2a7f62' } }; }`, { snap: false });
      const o = ovs[1];
      await waitFor('the box on the second overlay', 8000, async () => slotViews(o).length === 0 && (await dom(o, `r.querySelector('[data-t="placeholder"]') !== null`)) === true);
      const noneMinimized = async (what: string): Promise<void> => {
        const bad = (await windows()).filter(w => ids.includes(w.id) && w.minimized).map(w => w.id);
        if (bad.length > 0) throw new Error(`${what}: ${bad.length} fake client window(s) minimized`);
      };
      const tileAt = async (): Promise<{ x: number; y: number }> => {
        const r = await dom(o, `(() => { const b = r.querySelector('[data-t="placeholder"]').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`) as { x: number; y: number };
        const ob = bounds(o);
        return { x: Math.round(ob.x + r.x), y: Math.round(ob.y + r.y) };
      };
      await activate(s1);
      const c = await tileAt();
      await xdotool(['mousemove', '--sync', String(c.x), String(c.y)]);
      await sleep(200);
      await xdotool(['click', '1']);
      await waitFor(`window ${s2} becoming active from a real click on the tile`, 4000, async () => (await active()) === s2);
      await noneMinimized('after the click');
      // right-drag by (dx, dy): real button 3 down, moves, up
      await busClear();
      const b0 = bounds(o), dx = 70, dy = 45;
      await xdotool(['mousemove', '--sync', String(c.x), String(c.y)]);
      await xdotool(['mousedown', '3']);
      for (let i = 1; i <= 8; i++) { await xdotool(['mousemove', '--sync', String(c.x + Math.round(dx * i / 8)), String(c.y + Math.round(dy * i / 8))]); await sleep(50); }
      await xdotool(['mouseup', '3']);
      await sleep(PLACED_WAIT);
      const b1 = bounds(o), got = { x: b1.x - b0.x, y: b1.y - b0.y };
      if (Math.abs(got.x - dx) > 2 || Math.abs(got.y - dy) > 2 || b1.width !== b0.width || b1.height !== b0.height) throw new Error(`the overlay moved by ${got.x},${got.y} (${show(b1)}), wanted ${dx},${dy} from ${show(b0)}`);
      await waitFor('placed on the bus after the drag', 3000, async () => (await bus('placed')).some(m => m.overlayKey === o.key));
      if (slotViews(o).length !== 0) throw new Error('a slot appeared during the drag');
      await noneMinimized('after the drag');
      await xdotool(['mousemove', '5', '5']) // no --sync: (5,5) can be empty desktop, where the pointer never reports arriving;
      await host.evalIn(ID, `eveCyno.overlays.setBounds({ items: [{ id: ${o.id}, bounds: ${JSON.stringify(b0)} }] })`);
      if ((await bus('error')).some(m => m.code !== 'bad_params')) throw new Error(`an overlay reported ${String((await bus('error'))[0].code)}`);
    }],
    // Hover zoom grows about the character's own anchor, else the profile's; a boxed tile never zooms.
    ['MCP-zoom-anchor-per-char', async () => {
      await t5Start();
      for (const w of [s1, s2]) await xdotool(['windowsize', '--sync', String(w), '1000', '700']);
      await waitFor('the window list showing the larger windows', 5000, async () => (await windows()).filter(w => ids.includes(w.id)).every(w => w.bounds.width >= 900));
      try {
        await config(`p => { p.zoomAnchor = 'c'; p.zoomAnchors = { '${ovs[0].key}': 'br' }; }`, { zoomOnHover: true, zoomFactor: 2 });
        await sleep(300);
        const abs = (o: Ov): Rect => { const b = bounds(o), s = slotRectOf(o); return { x: b.x + s.x, y: b.y + s.y, width: s.width, height: s.height }; };
        const pt = (r: Rect, a: 'br' | 'c'): { x: number; y: number } => a === 'br' ? { x: r.x + r.width, y: r.y + r.height } : { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        const hover = async (o: Ov, want: 'br' | 'c', other: 'br' | 'c'): Promise<void> => {
          const b0 = bounds(o), s0 = abs(o), c = centre(o);
          ptr(o, 'mouseEnter', c.x, c.y);
          ptr(o, 'mouseMove', c.x, c.y, undefined, []);
          await waitFor('the overlay grown', 4000, () => bounds(o).width > b0.width && slotRectOf(o).width > s0.width);
          await sleep(300);
          const s1r = abs(o);
          const a0 = pt(s0, want), a1 = pt(s1r, want), x0 = pt(s0, other), x1 = pt(s1r, other);
          if (Math.abs(a0.x - a1.x) > 2 || Math.abs(a0.y - a1.y) > 2) throw new Error(`${want} point moved from ${a0.x},${a0.y} to ${a1.x},${a1.y} (slot ${show(s0)} -> ${show(s1r)})`);
          if (Math.abs(x0.x - x1.x) <= 2 && Math.abs(x0.y - x1.y) <= 2) throw new Error(`the ${other} point stayed too: the anchor is not ${want}`);
          leave(o);
          await waitFor('the overlay back at its size', 4000, () => same(bounds(o), b0));
        };
        await hover(ovs[0], 'br', 'c'); // its own anchor
        await hover(ovs[1], 'c', 'br'); // the profile's
        // box the second character: its tile never zooms under a real pointer
        await config(`p => { p.zoomAnchor = 'c'; p.zoomAnchors = { '${ovs[0].key}': 'br' }; p.placeholder = { all: false, color: '#111111', chars: { '${ovs[1].key}': '#2a7f62' } }; }`, { zoomOnHover: true, zoomFactor: 2 });
        const o = ovs[1];
        await waitFor('the box on the second overlay', 8000, async () => slotViews(o).length === 0 && (await dom(o, `r.querySelector('[data-t="placeholder"]') !== null`)) === true);
        const b0 = bounds(o);
        const r = await dom(o, `(() => { const b = r.querySelector('[data-t="placeholder"]').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`) as { x: number; y: number };
        await xdotool(['mousemove', '--sync', String(Math.round(b0.x + r.x)), String(Math.round(b0.y + r.y))]);
        await sleep(1200);
        if ((await dom(o, `r.getAttribute('data-hover')`)) !== '1') throw new Error('the real pointer is not over the tile (no hover)');
        if (!same(bounds(o), b0)) throw new Error(`a boxed tile zoomed: ${show(b0)} -> ${show(bounds(o))}`);
        await xdotool(['mousemove', '5', '5']) // no --sync: (5,5) can be empty desktop, where the pointer never reports arriving;
      } finally {
        for (const w of [s1, s2]) await xdotool(['windowsize', '--sync', String(w), '640', '400']).catch(() => undefined);
      }
      if ((await bus('error')).some(m => m.code !== 'bad_params')) throw new Error(`an overlay reported ${String((await bus('error'))[0].code)}`);
    }],

    // ---- mc-rest group B (rows 40 to 42): undo, group move and regions, with the real input path of the other drag checks (right-button drag into the slot view) and a real click on the settings view's Undo ----
    // Both thumbnails start in the middle of the display (room to move every way), snap off so a drag lands exactly where the pointer goes.
    // (a) A move by drag, then the Undo button: the overlay and the stored layout return to the place before the drag, and the Undo row has nothing more to undo.
    ['MCP-undo-move', async () => {
      await rcStart();
      await viewUp();
      const o = ovs[0], b0 = bounds(o);
      await busClear();
      await dragBy(o, 150, 90);
      const moved = { ...b0, x: b0.x + 150, y: b0.y + 90 };
      await waitFor('the overlay at its new place', 3000, () => same(bounds(o), moved)).catch(() => { throw new Error(`overlay is at ${show(bounds(o))}, wanted ${show(moved)}`); });
      await waitFor('the layout holding the new place', 5000, async () => same(await layoutOf(o.key), moved));
      await waitFor('the Undo button enabled', 5000, async () => (await ui(`${one('[data-t="undo"]')}.disabled`)) === false);
      await uiClick('[data-t="undo"]');
      await waitFor('the overlay back at its first place', 5000, () => same(bounds(o), b0)).catch(() => { throw new Error(`after Undo the overlay is at ${show(bounds(o))}, wanted ${show(b0)}`); });
      await waitFor('the layout holding the first place', 5000, async () => same(await layoutOf(o.key), b0));
      await waitFor('nothing left to undo', 5000, async () => (await ui(`${one('[data-t="undo"]')}.disabled`)) === true);
      if (!same(bounds(ovs[1]), seedRects[1])) throw new Error(`the other overlay moved to ${show(bounds(ovs[1]))}`);
    }],
    // (b) Shift+right-click selects two thumbnails (the count reads 2), a drag of one moves both by the same offset, one Undo puts both back.
    ['MCP-group-move', async () => {
      await rcStart();
      await viewUp();
      const [a, b] = ovs, a0 = bounds(a), b0 = bounds(b);
      for (const o of [a, b]) { click(o, 'right', ['shift', 'rightbuttondown']); await sleep(150); }
      for (const o of [a, b]) await waitFor('the overlay marked selected', 4000, async () => (await attr(o, 'data-selected')) === '1');
      await waitFor('the settings count reading 2', 4000, async () => (await text('[data-t="selection-count"]')) === '2 selected');
      await dragBy(a, 120, 70);
      const aw = { ...a0, x: a0.x + 120, y: a0.y + 70 }, bw = { ...b0, x: b0.x + 120, y: b0.y + 70 };
      await waitFor('both overlays moved by the same offset', 6000, () => same(bounds(a), aw) && same(bounds(b), bw)).catch(() => { throw new Error(`overlays are at ${show(bounds(a))} and ${show(bounds(b))}, wanted ${show(aw)} and ${show(bw)}`); });
      await waitFor('both layouts holding the new places', 5000, async () => same(await layoutOf(a.key), aw) && same(await layoutOf(b.key), bw));
      await waitFor('the Undo row naming two thumbnails', 5000, async () => (await ui(`${one('[data-t="undo"]')}.disabled`)) === false);
      await uiClick('[data-t="undo"]');
      await waitFor('both overlays back', 6000, () => same(bounds(a), a0) && same(bounds(b), b0)).catch(() => { throw new Error(`after one Undo the overlays are at ${show(bounds(a))} and ${show(bounds(b))}, wanted ${show(a0)} and ${show(b0)}`); });
      await waitFor('both layouts back', 5000, async () => same(await layoutOf(a.key), a0) && same(await layoutOf(b.key), b0));
      await waitFor('nothing left to undo', 5000, async () => (await ui(`${one('[data-t="undo"]')}.disabled`)) === true);
      await uiClick('[data-t="selection-clear"]');
      await waitFor('the selection cleared', 4000, async () => (await text('[data-t="selection-count"]')) === 'None selected');
    }],
    // (c) A region under the first thumbnail's row: dropped with its centre inside, the thumbnail's window takes the tile the tiling gives it and the profile docks it, while the
    // stored layout keeps the rect from before the dock; dropped with its centre outside, it is undocked and the layout holds the drop spot.
    ['MCP-region-dock', async () => {
      await rcStart();
      const o = ovs[0];
      const area = { x: 600, y: 760, width: 520, height: 300 };
      const added = await host.evalIn(ID, `import('./pages/main.js').then(m => m.app.addRegion('Dock', ${JSON.stringify(area)}))`) as { ok: boolean; id?: string; error?: string };
      if (!added.ok) throw new Error(`the region was refused: ${String(added.error)}`);
      const tile = await host.evalIn(ID, `import('./logic/regions.js').then(m => m.regionRects({ id: ${JSON.stringify(added.id)}, name: 'Dock', rect: ${JSON.stringify(area)} }, [${JSON.stringify(o.key)}]).rects[${JSON.stringify(o.key)}])`) as Rect;
      const b0 = bounds(o), cx = b0.x + b0.width / 2, cy = b0.y + b0.height / 2;
      const dx = Math.round(area.x + area.width / 2 - cx), dy = Math.round(area.y + area.height / 2 - cy);
      await dragBy(o, dx, dy);
      await waitFor('the overlay on its tile', 6000, () => same(bounds(o), tile)).catch(() => { throw new Error(`overlay is at ${show(bounds(o))}, wanted the tile ${show(tile)}`); });
      await waitFor('the thumbnail docked in the profile', 5000, async () => (await dockOf(o.key)) === added.id);
      // a dock never writes the tile into the stored layout: it keeps the rect from before the dock
      await sleep(400);
      if (!same(await layoutOf(o.key), b0)) throw new Error(`the layout holds ${show(await layoutOf(o.key))}, the pre-dock rect is ${show(b0)}`);
      if (!same(bounds(o), tile)) throw new Error(`the overlay left its tile: ${show(bounds(o))}`);
      // out again: a drag far above the region; the thumbnail stays where it is dropped, no tile pulls it back
      const t = bounds(o), out = { ...t, y: t.y - 500 };
      await dragBy(o, 0, -500);
      await waitFor('the overlay at the drop spot', 6000, () => same(bounds(o), out)).catch(() => { throw new Error(`overlay is at ${show(bounds(o))}, wanted ${show(out)}`); });
      await waitFor('the thumbnail undocked', 5000, async () => (await dockOf(o.key)) === null);
      await sleep(600);
      if (!same(bounds(o), out)) throw new Error(`the overlay left the drop spot: ${show(bounds(o))}`);
      if (!same(await layoutOf(o.key), out)) throw new Error(`the layout holds ${show(await layoutOf(o.key))}, the drop spot is ${show(out)}`);
    }],

    // ---- mc-rest group C (rows 53, 73, 2): restore positions, key release and previews of other programs, through the real host path (windows.setBounds -> cynod -> X11, `testPress`, the host's extra classes) ----
    // Save with a real click, the fake EVE windows moved elsewhere with xdotool, Restore with a real click: openbox puts each window back where Save saw it.
    ['MCP-restore-positions', async () => {
      await rcStart();
      await viewUp();
      const [k1, k2] = await charKeys();
      await xdotool(['windowmove', '--sync', String(s1), '80', '90']);
      await xdotool(['windowmove', '--sync', String(s2), '820', '120']);
      await waitFor('the window list showing the first places', 5000, async () => { const l = await windows(); return [s1, s2].every(w => { const b = l.find(x => x.id === w)?.bounds; return b !== undefined && Math.abs(b.y - (w === s1 ? 90 : 120)) < 200 && b.x < 900; }); });
      await waitFor('the Restore button disabled before a Save', 5000, async () => (await ui(`${one('[data-t="positions-restore"]')}.disabled`)) === true).catch(() => { throw new Error('Restore is enabled with nothing saved, or moveSupport said no (the host must say supported on this display)'); });
      // the plugin's list is the host's poll: Save reads it, so wait until it shows the real places (the outer frame is a little above and left of the client xdotool moves)
      await waitFor('the window list at the real places', 8000, async () => { const l = await windows(); return (await Promise.all([s1, s2].map(async w => { const b = l.find(x => x.id === w)?.bounds, g = await geometry(w); return b !== undefined && Math.abs(b.x - g.x) <= 3 && g.y - b.y >= 0 && g.y - b.y <= 40; }))).every(Boolean); });
      await sleep(600); // and the plugin has heard it
      await uiClick('[data-t="positions-save"]');
      await waitFor('the positions saved', 5000, async () => { const v = await stored('client-positions') as { rects?: Record<string, Rect> } | null; return v !== null && typeof v === 'object' && Object.keys(v.rects ?? {}).length === 2; });
      const saved = ((await stored('client-positions')) as { rects: Record<string, Rect> }).rects;
      const geo0 = [await geometry(s1), await geometry(s2)];
      await xdotool(['windowmove', '--sync', String(s1), '900', '500']);
      await xdotool(['windowmove', '--sync', String(s2), '300', '520']);
      await waitFor('the windows away from their saved places', 5000, async () => { const [a, b] = [await geometry(s1), await geometry(s2)]; return a.x !== geo0[0].x && b.x !== geo0[1].x; });
      await waitFor('the Restore button enabled', 5000, async () => (await ui(`${one('[data-t="positions-restore"]')}.disabled`)) === false);
      await uiClick('[data-t="positions-restore"]');
      await waitFor('the results line', 8000, async () => (await text('[data-t="positions-res"]')) === 'Restored 2 clients.')
        .catch(async () => { throw new Error(`the results line reads "${String(await text('[data-t="positions-res"]')).slice(0, 80)}", wanted "Restored 2 clients."`); });
      for (const [i, w] of [s1, s2].entries()) {
        await waitFor(`window ${w} back at its saved place`, 5000, async () => { const g = await geometry(w); return g.x === geo0[i].x && g.y === geo0[i].y && g.width === geo0[i].width && g.height === geo0[i].height; })
          .catch(async () => { const g = await geometry(w); throw new Error(`window ${w} is at ${g.x},${g.y} ${g.width}x${g.height}, saved ${geo0[i].x},${geo0[i].y} ${geo0[i].width}x${geo0[i].height} (list rect ${show(saved[[k1, k2][i]])})`); });
      }
      const l = await windows();
      for (const [w, k] of [[s1, k1], [s2, k2]] as [number, string][]) { const b = l.find(x => x.id === w)!.bounds; if (Math.abs(b.x - saved[k].x) > 2 || Math.abs(b.y - saved[k].y) > 2) throw new Error(`the list shows window ${w} at ${b.x},${b.y}, saved ${saved[k].x},${saved[k].y}`); }
    }],
    // A saved set that differs from where the windows are is never applied by anything but the Restore click: start, window events, a profile switch, an import and a plugin restart leave the windows alone.
    ['MCP-restore-never-alone', async () => {
      const [k1, k2] = await charKeys();
      await xdotool(['windowmove', '--sync', String(s1), '150', '100']);
      await xdotool(['windowmove', '--sync', String(s2), '760', '140']);
      await sleep(400);
      const at = await windows();
      const away = (w: number, k: string): Rect => { const b = at.find(x => x.id === w)!.bounds; return { x: b.x + 320, y: b.y + 240, width: b.width, height: b.height }; };
      const poised = { 'client-positions': { v: 1, savedAt: Date.now(), rects: { [k1]: away(s1, k1), [k2]: away(s2, k2) } } };
      const geo0 = [await geometry(s1), await geometry(s2)];
      const still = async (what: string): Promise<void> => {
        await sleep(1500);
        for (const [i, w] of [s1, s2].entries()) { const g = await geometry(w); if (g.x !== geo0[i].x || g.y !== geo0[i].y) throw new Error(`${what}: window ${w} moved to ${g.x},${g.y} from ${geo0[i].x},${geo0[i].y}`); }
      };
      await rcStart(poised);
      await viewUp();
      await still('a plugin start');
      // window events: the active window changes, one is minimized and shown again
      await activate(s2); await activate(s1);
      await xdotool(['windowminimize', String(s2)]); await sleep(500); await activate(s2);
      await still('window events');
      // a profile switch (a clone, then the first profile again), an export and an import
      await uiClick('[data-t="profile-clone"]');
      await waitFor('two profiles', 5000, async () => (await profileIds()).length === 2);
      await uiSet('[data-t="profile-select"]', 'p1');
      await waitFor('the first profile in force', 5000, async () => (await activeId()) === 'p1');
      await still('a profile switch');
      fs.rmSync(exportFile, { force: true });
      dialogPath = exportFile;
      await uiClick('[data-t="export"]');
      await waitFor('the file written', 8000, () => fs.existsSync(exportFile));
      await uiClick('[data-t="import"]');
      await waitFor('the imported profiles added', 8000, async () => (await profileIds()).length > 2);
      await still('an import');
      await reloadPlugin();
      await remap();
      await still('a plugin restart');
      const kept = await stored('client-positions') as { rects?: Record<string, Rect> } | null;
      if (kept === null || Object.keys(kept.rects ?? {}).length !== 2) throw new Error('the saved positions did not survive the events');
    }],
    // The gesture rule: a press on a thumbnail or an overlay is no act of the main page, so it earns no move credit. After the click's credit has run out (1 s), a thumbnail click and an overlay drag
    // move no window, and a setBounds call from the page right after them is refused.
    ['MCP-restore-gesture', async () => {
      await rcStart();
      await viewUp();
      await uiClick('[data-t="positions-save"]');
      await waitFor('the positions saved', 5000, async () => { const v = await stored('client-positions') as { rects?: Record<string, Rect> } | null; return v !== null && Object.keys(v.rects ?? {}).length === 2; });
      await xdotool(['windowmove', '--sync', String(s1), '700', '420']);
      await sleep(1400); // the Save click's credit is gone
      const g0 = await geometry(s1);
      const o = ovs[0];
      click(o, 'left'); await sleep(200);
      click(o, 'right'); await sleep(200);
      await dragBy(o, 40, 30);
      await sleep(300);
      const r = await call(`eveCyno.windows.setBounds({ items: [{ id: ${s1}, bounds: { x: 100, y: 100, width: 640, height: 400 } }] })`);
      if (!String(r).startsWith('ERR')) throw new Error(`a setBounds right after a thumbnail press was answered ${JSON.stringify(r)?.slice(0, 80)}`);
      if (!/not_permitted|gesture/.test(String(r))) throw new Error(`the refusal is not the gesture one: ${String(r).slice(0, 100)}`);
      await sleep(500);
      const g1 = await geometry(s1);
      if (g1.x !== g0.x || g1.y !== g0.y) throw new Error(`a window moved to ${g1.x},${g1.y} from ${g0.x},${g0.y} without a main page press`);
    }],
    // Fire hotkeys on key release: with the setting on, a held chord does nothing at the press, one thing at the release, and one event for a long hold (the host's `testPress`, which runs the real release watch).
    ['MCP-key-release', async () => {
      const [k1, k2] = await charKeys();
      await seedProfile(`p => { p.size = { width: 256, height: 144 }; p.hotkeyTrigger = 'release'; p.bindings.activate = { '${k2}': ['${CHORD_F8}'] }; }`, { 'layout:p1:flat': { [k1]: seedRects[0], [k2]: seedRects[1] } });
      await reloadPlugin();
      await remap();
      await hotkeysReady(1);
      const r = (await hotkeyList())[0] as { trigger?: string };
      if (r.trigger !== 'release') throw new Error(`the host answers the trigger ${String(r.trigger)}, wanted release`);
      await activate(s1);
      const held = host.os.hotkeys.testPress(CHORD_F8, 'x11', 1600);
      await sleep(900);
      if ((await active()) !== s1) throw new Error('the action happened at the press, while the key was still held');
      const n = await held;
      if (n !== 1) throw new Error(`${n} events for one long hold, wanted 1`);
      await waitActive2(s2, 'the action after the release');
      await sleep(500);
      if ((await active()) !== s2) throw new Error('the active window changed again after the release');
      // a short press fires once too, at its release
      await activate(s1);
      if ((await host.os.hotkeys.testPress(CHORD_F8, 'x11', 120)) !== 1) throw new Error('a short press was not delivered once');
      await waitActive2(s2, 'the action of a short press');
    }],
    // Previews of other programs: off by default (no thumbnail for a window of a listed class), on shows one labelled with the class only, never the window title; off again closes it.
    ['MCP-other-program', async () => {
      const [k1] = await charKeys();
      const pilot = (await winName(s2)).replace(/^EVE - /, '');
      const CLS = 'evecyno-other';
      try {
        await xdotool(['set_window', '--class', CLS, '--classname', CLS, String(s2)]);
        host.os.settings.set({ extraWindowClasses: [CLS] });
        await seedProfile(`p => { p.size = { width: 256, height: 144 }; }`, { 'layout:p1:flat': { [k1]: seedRects[0] } });
        await reloadPlugin();
        await waitFor('the window of the listed class seen as another program', 10_000, async () => (await windows()).some(w => w.id === s2 && w.kind === 'other' && w.windowClass === CLS));
        await waitFor('an overlay for the client', 15_000, async () => { const l = await call('eveCyno.overlays.list()'); return Array.isArray(l) && l.length >= 1; });
        await sleep(1500);
        const others = async (): Promise<OverlayInfo[]> => ((await call('eveCyno.overlays.list()')) as OverlayInfo[]).filter(x => typeof x.key === 'string' && x.key.startsWith('other:'));
        if ((await others()).length !== 0) throw new Error('a thumbnail of another program is shown with the setting off');
        await viewUp();
        if ((await exists('[data-t="other-class"]'))) throw new Error('the listed programs show while the setting is off');
        await uiClick('[data-t="other-show"]');
        await waitFor('the thumbnail of the other program', 15_000, async () => (await others()).length === 1);
        const ov = (await others())[0];
        if (!/^other:[^:]+:\d+$/.test(ov.key as string)) throw new Error('the overlay key is not other:<hash>:<n>');
        const o: Ov = { id: ov.id, win: s2, key: ov.key as string };
        await waitFor('the other overlay drawn with its label', 15_000, async () => (await dom(o, `(r.querySelector('[data-t="name"]') || {}).textContent || ''`)) !== '');
        const label = String(await dom(o, `r.querySelector('[data-t="name"]').textContent`));
        if (label !== CLS) throw new Error(`the label reads ${JSON.stringify(label.length > 40 ? label.slice(0, 40) : label)}, wanted the class only`);
        const whole = String(await dom(o, `r.textContent + ' ' + r.outerHTML`)) + JSON.stringify(ov);
        if (pilot !== '' && whole.includes(pilot)) throw new Error('the overlay carries the window title');
        await waitFor('the listed class shown in the settings', 5000, () => exists('[data-t="other-class"]'));
        await uiClick('[data-t="other-show"]');
        await waitFor('the thumbnail closed with the setting off', 15_000, async () => (await others()).length === 0);
      } finally {
        await xdotool(['set_window', '--class', 'steam_app_8500', '--classname', 'steam_app_8500', String(s2)]).catch(() => undefined);
        host.os.settings.set({ extraWindowClasses: [] });
      }
    }],
  ];

  // ---- Ten clients (EVECYNO_MCP_CLIENTS=10, test.sh step multiclient-e2e10) ------------------------------------------------------------------------------
  // Ten fake clients (P01..P10) with their own control file (EVECYNO_MCP_CONTROL: `restart <pilot>` closes a window and opens a new one with the same title).
  // Pilot names are read from the windows once, kept in this process only and never printed; failures carry indexes, ids and counts.
  let ids10 = [...ids].sort((a, b) => a - b).slice(0, 10); // X window ids, one per client; a restarted client takes its place in the list
  let keys10: string[] = [], pilots10: string[] = [], ovs10: Ov[] = [];
  let seeded10 = ''; // signature of the stored state the plugin was started with; '' = unknown
  let lastPress = 0;
  const CONTROL = process.env.EVECYNO_MCP_CONTROL ?? '';
  // A control line is written to a temp file and renamed into place (the fake EVE never reads half a line), once the last one was consumed.
  const sendControl = async (text: string): Promise<void> => {
    await waitFor('the control file free', 3000, () => !fs.existsSync(CONTROL), 50);
    fs.writeFileSync(`${CONTROL}.tmp`, text);
    fs.renameSync(`${CONTROL}.tmp`, CONTROL);
  };
  const digitChord = (i: number): string => `ctrl+alt+shift+${(i + 1) % 10}`; // client 1..9 on 1..9, client 10 on 0
  const winName = async (id: number): Promise<string> => (await xout('xdotool', ['getwindowname', String(id)])).replace(/\r?\n$/, '');
  const loadClients = async (): Promise<void> => {
    if (pilots10.length === 0) pilots10 = (await Promise.all(ids10.map(winName))).map(t => t.replace(/^EVE - /, ''));
    const wl = await windows();
    keys10 = ids10.map(w => wl.find(x => x.id === w)?.key ?? '');
    if (keys10.some(k => k === '') || new Set(keys10).size !== 10) throw new Error(`${keys10.filter(k => k !== '').length} of 10 clients have a key, ${new Set(keys10).size} distinct`);
  };
  const live10 = async (o: Ov): Promise<boolean> => { try { return (await attr(o, 'data-state')) === 'live' && slotViews(o).length === 1; } catch { return false; } };
  // Waits until the ten overlays hold their bounds for 300 ms (the main page answers each hello with a `place`).
  // The host gives a plugin 100 calls a second and ten overlay pages spend a share of them on every change (an activation costs the plugin about 5, a start, a reload
  // or a profile switch dozens): before a check starts something big, wait until 50 cheap calls in a row pass, i.e. the pages are done with the last change.
  const calm = async (): Promise<void> => {
    await waitFor('the plugin quiet (its call budget back)', 15_000, async () => (await host.evalIn(ID, `(async () => { for (let n = 0; n < 50; n++) { try { await eveCyno.windows.displays(); } catch (e) { return false; } } return true; })()`)) === true, 1200);
  };
  const settled10 = async (): Promise<void> => {
    let prev = '', since = Date.now();
    await waitFor('the overlays at rest', 10_000, () => {
      const s = ovs10.map(o => { try { return show(bounds(o)); } catch { return '?'; } }).join('|');
      if (s !== prev) { prev = s; since = Date.now(); }
      return Date.now() - since >= 300;
    });
  };
  const remap10 = async (deadline = Date.now() + 40_000): Promise<void> => {
    const left = (): number => Math.max(deadline - Date.now(), 1); // one deadline for the whole call, loadClients included
    await loadClients();
    let n = 0, lv = 0;
    await waitFor('an overlay per client', left(), async () => {
      n = (await ovList()).filter(o => o.key !== null && keys10.includes(o.key)).length;
      return n === 10;
    }, 250).catch((e: Error) => { throw new Error(`${e.message} (${n} of 10)`); });
    const l = await ovList();
    ovs10 = ids10.map((w, i) => ({ id: l.find(x => x.key === keys10[i])!.id, win: w, key: keys10[i] }));
    await waitFor('every overlay live with one slot', left(), async () => { lv = 0; for (const o of ovs10) if (await live10(o)) lv++; return lv === 10; })
      .catch((e: Error) => { throw new Error(`${e.message} (${lv} of 10 live)`); });
    await settled10();
    await calm();
  };
  // Starts the plugin on the stored state `make` describes (once per signature): the default profile with `mutate`, plus the extra storage keys.
  const ensure10 = async (sig: string, make: (keys: string[]) => { mutate: string; extra?: Record<string, unknown> }, chords: number): Promise<void> => {
    await loadClients();
    if (seeded10 === sig) return;
    seeded10 = '';
    const m = make(keys10);
    await seed10(m.mutate, m.extra ?? {});
    await reloadPlugin();
    await remap10();
    await hotkeysReady(chords);
    seeded10 = sig;
  };
  // seedProfile again while the host refuses a call (a plugin gets 100 calls a second and ten overlay pages spend them after a change); bounded, and counted for the report.
  let seedRetries = 0;
  const seed10 = async (mutate: string, extra: Record<string, unknown> = {}): Promise<void> => {
    for (let n = 0; ; n++) {
      try { await seedProfile(mutate, extra); return; } catch (e) {
        if (n >= 6) throw e;
        seedRetries++;
        await sleep(500);
      }
    }
  };
  // A real click, again (at most 3 times) when its effect is not seen within 3 s: the view redraws as a whole, and a click into a redraw can be lost.
  let reclicks = 0;
  const clickUntil = async (sel: string, effect: () => boolean | Promise<boolean>): Promise<void> => {
    for (let n = 0; ; n++) {
      await uiClick(sel);
      try { await waitFor(`the effect of a click on ${sel}`, 3000, effect, 100); return; } catch (e) {
        if (n >= 2) throw new Error(`${(e as Error).message} (button ${String(await ui(`(${one(sel)} || {}).disabled`))}, view ${String(await ui(`document.getElementById('mc-root').getAttribute('data-state')`))}, line ${String(await ui(`${one('[data-t="backup-res"]')}.getAttribute('data-op') + ':' + ${one('[data-t="backup-res"]')}.getAttribute('data-state')`))})`);
        reclicks++;
      }
    }
  };
  const BASE = (keys: string[]) => ({
    mutate: `p => { p.groups = [{ id: 'g1', name: 'All', members: [], forward: ['${CHORD_F9}'], backward: [], includeLogin: false }]; p.bindings.activate = ${JSON.stringify(Object.fromEntries(keys.map((k, i) => [k, [digitChord(i)]])))}; }`,
  });
  const pressSpaced = async (chord: string): Promise<void> => { // the host drops a repeat of one chord inside 250 ms
    const wait = lastPress + 320 - Date.now();
    if (wait > 0) await sleep(wait);
    await press(chord);
    lastPress = Date.now();
  };
  const display0 = async (): Promise<Rect> => ((await call('eveCyno.windows.displays()')) as { bounds: Rect }[])[0].bounds;
  // Ten rects in two rows of five on the primary display; row0 shifts the block down by that many rows.
  const grid10 = async (keys: string[], row0: number): Promise<Record<string, Rect>> => {
    const d = await display0(), step = Math.min(300, Math.floor((d.width - 60 - 256) / 4)), out: Record<string, Rect> = {};
    keys.forEach((k, i) => { out[k] = { x: d.x + 20 + (i % 5) * step, y: d.y + 40 + (row0 + Math.floor(i / 5)) * 170, width: 256, height: 144 }; });
    return out;
  };
  const ovList = async (): Promise<OverlayInfo[]> => {
    return await readList('eveCyno.overlays.list()', 'overlays.list') as OverlayInfo[];
  };
  const xidsNamed = async (pilot: string): Promise<number[]> => (await xout('xdotool', ['search', '--name', `^EVE - ${pilot}$`])).split('\n').map(Number).filter(n => n > 0);

  const checks10: [string, () => Promise<void>][] = [
    // Exactly 10 overlays and 10 live slots (one per client) within 20 s of the plugin being up.
    ['MC10-ready', async () => {
      const ready0 = Date.now();
      let o = 0, t = 0;
      await waitFor('10 thumbnail overlays and 10 slots', 20_000, async () => { o = await thumbCount(); t = host.os.thumbnails.count(ID); return o === 10 && t === 10; })
        .catch((e: Error) => { throw new Error(`${e.message} (${o} overlays, ${t} slots)`); });
      await remap10(ready0 + 20_000); // the same 20 s cover the ten overlays being live, each with its slot
      { const n = await thumbCount(); if (n !== 10 || host.os.thumbnails.count(ID) !== 10) throw new Error(`${n} thumbnail overlays, ${host.os.thumbnails.count(ID)} slots after the overlays settled`); }
      if (new Set(ovs10.map(slotIdOf)).size !== 10) throw new Error('the slots share an id');
    }],
    // An empty group is every client: ten presses of its chord visit the ten clients once each, in window-id order, one switch per press.
    ['MC10-cycle-all', async () => {
      await ensure10('base', BASE, 11);
      await activate(ids10[0]);
      const seen: number[] = [];
      for (let i = 1; i <= 10; i++) {
        const want = ids10[i % 10];
        await pressSpaced(CHORD_F9);
        await waitFor(`window ${want} active after press ${i}`, 4000, async () => (await active()) === want);
        seen.push(want);
      }
      await sleep(350); // a negative check: the last press must not have switched twice
      if ((await active()) !== ids10[0]) throw new Error('the last press switched more than once');
      const want = [...ids10.slice(1), ids10[0]];
      if (seen.join() !== want.join()) throw new Error(`order ${seen.join()}`);
    }],
    // Control+Alt+Shift+1..9 and 0 focus the matching client (each target is a window other than the active one).
    ['MC10-activate-each', async () => {
      await ensure10('base', BASE, 11);
      for (let i = 0; i < 10; i++) {
        if ((await active()) === ids10[i]) await activate(ids10[(i + 1) % 10]);
        await pressSpaced(digitChord(i));
        await waitFor(`client ${i + 1} active after its chord`, 4000, async () => (await active()) === ids10[i]);
      }
    }],
    // The fake EVE closes client 7 and opens a new window with the same title: a new window id, the same key; the overlay is live again on it at its spot, its chord works.
    ['MC10-restart-rebinds', async () => {
      if (CONTROL === '') throw new Error('EVECYNO_MCP_CONTROL names no control file');
      await ensure10('base', BASE, 11);
      const i = 6, oldId = ids10[i], key = keys10[i], pilot = pilots10[i];
      const o = ovs10[i], spot = bounds(o);
      await sendControl(`restart ${pilot}\n`);
      await waitFor('the control file consumed', 3000, () => !fs.existsSync(CONTROL));
      await waitFor('client 7 gone from the window list', 10_000, async () => !(await windows()).some(w => w.id === oldId), 200);
      let fresh = 0;
      await waitFor('a new window of client 7', 10_000, async () => { fresh = (await xidsNamed(pilot)).find(n => n !== oldId) ?? 0; return fresh > 0; });
      await xdotool(['set_window', '--class', 'steam_app_8500', '--classname', 'steam_app_8500', String(fresh)]); // as test.sh does for every fake window
      await waitFor('the new window listed under the same key', 10_000, async () => (await windows()).some(w => w.id === fresh && w.key === key), 200);
      ids10 = ids10.map((w, n) => n === i ? fresh : w);
      let st = '';
      await waitFor('overlay 7 live on the new window', 15_000, async () => {
        const l = await ovList();
        const now = l.find(x => x.key === key);
        if (!now) { st = 'no overlay'; return false; }
        ovs10[i] = { id: now.id, win: fresh, key };
        st = `${(await attr(ovs10[i], 'data-state')) ?? '?'}, ${slotViews(ovs10[i]).length} slot views, at ${show(bounds(ovs10[i]))}`;
        return (await live10(ovs10[i])) && same(bounds(ovs10[i]), spot);
      }, 200).catch((e: Error) => { throw new Error(`${e.message} (${st}; wanted ${show(spot)})`); });
      { const n = await thumbCount(); if (n !== 10 || host.os.thumbnails.count(ID) !== 10) throw new Error(`${n} thumbnail overlays, ${host.os.thumbnails.count(ID)} slots after the restart`); }
      await activate(ids10[0]);
      await pressSpaced(digitChord(i));
      await waitFor('the chord of client 7 reaching the new window', 4000, async () => (await active()) === fresh);
      // Unknown lines (and a restart of nobody) change nothing and leave the file consumed.
      await sendControl('dance\nrestart nobody\n');
      await waitFor('the control file consumed again', 3000, () => !fs.existsSync(CONTROL));
      await sleep(800); // a negative check: a wrongly obeyed line would have closed a window by now
      const wl = await windows();
      if (wl.filter(w => ids10.includes(w.id)).length !== 10) throw new Error('an unknown control line changed the windows');
    }],
    // Row 95: client 3 logs in as another character (P11, whose layout is stored): P11's overlay opens at its spot, client 3's overlay is closed (no slot).
    ['MC10-char-switch', async () => {
      await ensure10('base', BASE, 11);
      const i = 2, w3 = ids10[i], k3 = keys10[i], orig = await winName(w3);
      const keyOf = async (): Promise<string | null> => (await windows()).find(w => w.id === w3)?.key ?? null;
      seeded10 = '';
      try {
        await xdotool(['set_window', '--name', 'EVE - P11', String(w3)]);
        await waitFor('another key on the renamed window', 8000, async () => { const k = await keyOf(); return k !== null && k !== k3; }, 200);
        const k11 = (await keyOf())!;
        await xdotool(['set_window', '--name', orig, String(w3)]);
        await waitFor('the first key back', 8000, async () => (await keyOf()) === k3, 200);
        await remap10(); // the plugin is busy with the key changes: seed its storage once it is at rest (the host rate-limits a plugin's calls)
        const d = await display0(), want: Rect = { x: d.x + Math.floor(d.width / 2), y: d.y + Math.floor(d.height / 2), width: 320, height: 180 };
        await seed10(BASE(keys10).mutate, { 'layout:p1:flat': { [k11]: want } });
        await reloadPlugin();
        await remap10();
        if ((await ovList()).some(x => x.key === k11)) throw new Error('an overlay of an absent character was opened');
        await xdotool(['set_window', '--name', 'EVE - P11', String(w3)]);
        const ov = async (k: string): Promise<Ov | undefined> => { const x = (await ovList()).find(y => y.key === k); return x ? { id: x.id, win: w3, key: k } : undefined; };
        let st = '';
        await waitFor('the overlay of the new character at its spot', 10_000, async () => {
          const o = await ov(k11);
          if (!o) { st = 'no overlay'; return false; }
          st = `at ${show(bounds(o))}, ${slotViews(o).length} slot views`;
          return same(bounds(o), want) && (await live10(o));
        }, 200).catch((e: Error) => { throw new Error(`${e.message} (${st}; wanted ${show(want)})`); });
        await waitFor('the overlay of the old character closed', 8000, async () => {
          const o = await ov(k3);
          return o === undefined || ((await attr(o, 'data-state')) === 'closed' && slotViews(o).length === 0);
        }, 200);
        if (host.os.thumbnails.count(ID) !== 10) throw new Error(`${host.os.thumbnails.count(ID)} slots, want 10`);
      } finally { await xdotool(['set_window', '--name', orig, String(w3)]).catch(() => undefined); }
      await waitFor('client 3 back under its key', 8000, async () => (await keyOf()) === k3, 200);
      seeded10 = '';
    }],
    // layoutMode perActive: activating client 1 and then client 5 moves all ten overlays to the stored layout of that client (each overlay's final bounds, from the host).
    ['MC10-layout-per-active', async () => {
      await loadClients();
      const A = await grid10(keys10, 0), B = await grid10(keys10, 2);
      seeded10 = '';
      await seed10(`p => { p.layoutMode = 'perActive'; }`, { [`layout:p1:${keys10[0]}`]: A, [`layout:p1:${keys10[4]}`]: B });
      await reloadPlugin();
      await remap10();
      const hits = (set: Record<string, Rect>): number => ovs10.filter(o => same(bounds(o), set[o.key])).length;
      for (const [what, win, set] of [['client 1', ids10[0], A], ['client 5', ids10[4], B], ['client 1 again', ids10[0], A]] as [string, number, Record<string, Rect>][]) {
        await activate(win);
        await waitFor(`all overlays at the layout of ${what}`, 10_000, () => hits(set) === 10).catch((e: Error) => { throw new Error(`${e.message} (${hits(set)} of 10)`); });
        { const n = await thumbCount(); if (n !== 10) throw new Error(`${n} thumbnail overlays after ${what}`); }
      }
    }],
    // Export, another profile, import: the imported profile holds the same ten layout entries.
    ['MC10-export-import-other-profile', async () => {
      await loadClients();
      const lay = await grid10(keys10, 0);
      seeded10 = '';
      await seed10(`p => { p.size = { width: 256, height: 144 }; }`, { 'layout:p1:flat': lay });
      await reloadPlugin();
      await remap10();
      await viewUp();
      fs.rmSync(exportFile, { force: true });
      dialogPath = exportFile;
      const dialogsBefore = dialogLog.length;
      await clickUntil('[data-t="export"]', () => dialogLog.length > dialogsBefore);
      await waitFor('the file written', 10_000, () => fs.existsSync(exportFile)).catch(async (e: Error) => { throw new Error(`${e.message} (line ${String(await ui(`${one('[data-t="backup-res"]')}.getAttribute('data-op') + ':' + ${one('[data-t="backup-res"]')}.getAttribute('data-state') + ':' + ${one('[data-t="backup-res"]')}.getAttribute('data-code')`))}; dialogs ${dialogLog.length})`); });
      await waitFor('the export line', 5000, async () => (await ui(`${one('[data-t="backup-res"]')}.getAttribute('data-op') + ':' + ${one('[data-t="backup-res"]')}.getAttribute('data-state')`)) === 'export:ok');
      await calm();
      await clickUntil('[data-t="profile-new"]', async () => (await profileIds()).length === 2);
      await waitFor('a new profile in force', 8000, async () => (await profileIds()).length === 2 && (await activeId()) !== 'p1');
      const fresh = await activeId();
      await calm();
      const dialogsAfterExport = dialogLog.length;
      await clickUntil('[data-t="import"]', () => dialogLog.length > dialogsAfterExport);
      await waitFor('the imported profile in force', 10_000, async () => (await profileIds()).length === 3 && (await activeId()) !== fresh).catch(async (e: Error) => { throw new Error(`${e.message} (${String(await ui(`${one('[data-t="backup-res"]')}.getAttribute('data-op') + ':' + ${one('[data-t="backup-res"]')}.getAttribute('data-state') + ':' + ${one('[data-t="backup-res"]')}.getAttribute('data-code')`))}; ${(await profileIds()).length} profiles; dialogs ${dialogLog.length})`); });
      const imported = await activeId();
      const got = (await stored(`layout:${imported}:flat`)) as Record<string, Rect> | null;
      const eq = keys10.filter(k => got !== null && got[k] !== undefined && same(got[k], lay[k])).length;
      if (eq !== 10 || Object.keys(got ?? {}).length !== 10) throw new Error(`${eq} of 10 layout entries equal, ${Object.keys(got ?? {}).length} entries`);
      const atLayout = (): number => ovs10.filter(o => same(bounds(o), lay[o.key])).length;
      await waitFor('the overlays at the imported layout', 10_000, () => atLayout() === 10).catch(async (e: Error) => { throw new Error(`${e.message} (${atLayout()} of 10; ${ovs10.map(o => show(bounds(o))).join(' | ')} wanted ${keys10.map(k => show(lay[k])).join(' | ')}; imported=${imported} flat=${JSON.stringify(await stored('layout:p1:flat')).length} imp=${JSON.stringify(await stored('layout:' + imported + ':flat')).length} errs=${[...new Set((await bus('error')).map(m => m.code))].join()}/${(await bus('error')).length} active=${await activeId()} ids=${(await profileIds()).join()})`); });
      seeded10 = '';
    }],
    // Neither the run's stdout and stderr nor the app's log file hold a pilot name (P01..P10 and the character the switch check logs in).
    ['MC10-no-names', async () => {
      await loadClients();
      const out = written.join('');
      const logText = runLogLines(path.join(app.getPath('userData'), 'logs'), runStart); // this run's lines only
      const all = [...pilots10, 'P11'];
      if (all.length !== 11 || all.some(n => n.length < 2) || out.length === 0) throw new Error(`nothing to scan (${all.length} names, ${out.length} bytes of output)`);
      const hits = all.flatMap((n, i) => [out.includes(n) ? `name ${i + 1} in the output` : '', logText.includes(n) ? `name ${i + 1} in the log file` : ''].filter(Boolean));
      console.log(`INFO storage writes retried ${seedRetries} times, reads retried ${limited} times (rate_limited), clicks repeated ${reclicks} times`);
      console.log(`INFO scanned ${out.length} bytes of output and ${logText.length} bytes of log file`);
      if (hits.length > 0) throw new Error(hits.join(', '));
    }],
  ];

  // ---- statuses, notifications and the urgent hotkey (two clients, test.sh step multiclient-plugin) --------------------------------------------------------------
  // The fake EVE of the step has a control file (EVECYNO_MCP_CONTROL) and writes Gamelogs into the folder cynod tails (EVE_LOGS_DIR): `log <pilot> <body>` appends one game
  // line. The plugin runs unchanged (the real engine and thresholds): a check writes the lines a game would and reads the overlay pages' DOM and the host's notification
  // list. Pilot names are read from the windows once and never printed; failures carry counts, codes and times. The stall checks (MCP-live-stall, MCP-live-stall-extra-wait) wait for real: the deadline is the last mining cycle + P + max(tolerance x P, 5 s) + the extra wait setting + max(3 s, 2 x lag).
  const HIT = '(combat) 120 from Anchoring Testbug - Hits';
  const SCRAM = '(combat) Warp scramble attempt from Anchoring Testbug to you!';
  let pilotNames: string[] = [];
  const pilotOf = async (i: 0 | 1): Promise<string> => {
    if (pilotNames.length === 0) pilotNames = (await Promise.all([s1, s2].map(winName))).map(t => t.replace(/^EVE - /, ''));
    if (pilotNames.some(n => n.length < 2)) throw new Error('a fake client has no pilot name');
    return pilotNames[i];
  };
  const gl = async (i: 0 | 1, body: string): Promise<void> => {
    if (CONTROL === '') throw new Error('EVECYNO_MCP_CONTROL names no control file (the status checks need the fake EVE of test.sh)');
    await sendControl(`log ${await pilotOf(i)} ${body}\n`);
  };
  // Writes `body` for a client every second until stopped (a fight goes on); a write that failed shows at stop().
  const feed = (i: 0 | 1, body: string): { stop(): Promise<void> } => {
    let on = true, err: Error | null = null;
    const run = (async () => { while (on) { try { await gl(i, body); } catch (e) { err = e as Error; return; } await sleep(1000); } })();
    return { stop: async () => { on = false; await run; if (err !== null) throw err; } };
  };
  let hit: { stop(): Promise<void> } | null = null;
  const chipOf = (o: Ov): Promise<unknown> => dom(o, `(() => { const c = r.querySelector('[data-t="chip"]:not(.mo-leave)'); return c === null ? null : c.getAttribute('data-chip'); })()`);
  const ours = () => host.notifications.list().filter(n => n.source !== 'host' && n.source.pluginId === ID);
  // The host keeps only the newest 50 notifications (MAX_ITEMS): counting by list length breaks at the cap, so a check marks the ids it has seen and reads what is new.
  const mark = (): Set<string> => new Set(host.notifications.list().map(n => n.id));
  const fresh = (m: Set<string>) => ours().filter(n => !m.has(n.id));   // newest first
  // Seeds the stored state, starts the plugin on it and waits for the overlays; `settings` is the source of a function of the default status settings.
  const putStatusSettings = async (settings: string): Promise<void> => {
    if (settings === '') return;
    for (let n = 0; ; n++) {
      try { await host.evalIn(ID, `(async () => { const m = await import('./logic/statussettings.js'); const s = m.defaultStatusSettings(); (${settings})(s); await eveCyno.storage.set({ key: 'status-settings', value: s }); return true; })()`); break; }
      catch (e) { if (n >= 6) throw e; await sleep(500); }
    }
  };
  const statusStart = async (mutate: string, settings = ''): Promise<void> => {
    await seed10(mutate);
    await putStatusSettings(settings);
    await reloadPlugin();
    await remap();
    await calm();
  };
  // Dev aid: EVECYNO_MCP_SHOTS=<folder> keeps PNGs of the overlay pages and the settings page (nothing is checked from them).
  const SHOTS = process.env.EVECYNO_MCP_SHOTS ?? '';
  const shot = async (name: string, wc: WebContents | undefined): Promise<void> => {
    if (SHOTS === '' || wc === undefined || wc.isDestroyed()) return;
    try { fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, `${name}.png`), (await wc.capturePage()).toPNG()); } catch { /* a dev aid */ }
  };
  const pageView = (o: Ov): WebContentsView | undefined => {
    const wcs = new Set(host.os.thumbnails.slotWcIds(ID));
    return base(o).contentView.children.find(c => !wcs.has((c as WebContentsView).webContents?.id)) as WebContentsView | undefined;
  };

  // Real keystrokes into the settings page (press, character, release), the way a user types.
  const typeKey = async (ch: string): Promise<void> => {
    for (const type of ['keyDown', 'char', 'keyUp'] as const) host.inputIn(ID, { type, keyCode: ch });
    await sleep(40);
  };
  const numberState = (t: string): Promise<{ focus: string | null; value: string; invalid: string | null }> => ui(`(() => { const i = ${one(`[data-t="${t}"]`)}; const a = document.activeElement; return { focus: a && a.getAttribute ? a.getAttribute('data-t') : null, value: i.value, invalid: i.getAttribute('aria-invalid') }; })()`) as Promise<{ focus: string | null; value: string; invalid: string | null }>;
  const statusChecks: [string, () => Promise<void>][] = [
    // A fight: 120 HP/s of NPC damage on the first client. Its overlay shows the attack chip and the alert frame; the other client's does not.
    ['MCP-status-attack', async () => {
      await statusStart('p => {}');
      await activate(s2);
      const [a, b] = ovs;
      hit = feed(0, HIT);
      await waitFor('the attack chip and the alert frame on the first client', 25_000, async () => (await chipOf(a)) === 'attack' && (await attr(a, 'data-level')) === 'alert', 250);
      if ((await dom(a, `r.querySelector('[data-t="chip"] .mc-ov-chip-w').textContent`)) !== 'Under attack') throw new Error('the chip has another word than "Under attack"');
      if ((await chipOf(b)) !== null || (await attr(b, 'data-level')) !== null) throw new Error('the other client shows a status');
      await shot('overlay-attack', pageView(a)?.webContents);
    }],
    // The chip node is kept while the fight goes on (a render with the same chip plays no fade again) and the board's fade is on it. The alert ring lives on the frame layer (ask 2), where the design and badge-page tests pin its pulse.
    ['MCP-status-chip-kept', async () => {
      const o = ovs[0];
      if (hit === null) throw new Error('needs MCP-status-attack (the fight goes on)');
      await dom(o, `(r.querySelector('[data-t="chip"]').__kept = 1, true)`);
      await config(`p => {}`);   // a config message: the page renders again
      await sleep(1500);         // and the fight's own status updates
      if ((await dom(o, `r.querySelector('[data-t="chip"]').__kept === 1`)) !== true) throw new Error('a render replaced the chip node: its fade would play again');
      const anim = await dom(o, `({ chip: getComputedStyle(r.querySelector('[data-t="chip"]')).animationName, reduce: matchMedia('(prefers-reduced-motion: reduce)').matches })`) as { chip: string; reduce: boolean };
      if (anim.chip !== 'mc-in') throw new Error(`the chip animation is ${anim.chip}, want mc-in`);
    }],
    // Label off: no chip, the border still shows the level, and the slot lies where it lies without a band (the status does not move the thumbnail).
    ['MCP-status-band-off', async () => {
      const o = ovs[0];
      if (hit === null) throw new Error('needs MCP-status-attack (the fight goes on)');
      const before = bounds(o);
      await config(`p => { p.label.show = false; }`);
      try {
        await waitFor('no chip with the label off', 5000, async () => (await chipOf(o)) === null && (await dom(o, `r.querySelector('[data-t="label"]') === null`)) === true, 100);
        await waitFor('the level set with the label off', 5000, async () => (await attr(o, 'data-level')) === 'alert', 100);
        if (!same(bounds(o), before)) throw new Error('the overlay changed size');
        const border = 0; // inset ring: no border around the slot
        const want = { x: border, y: border, width: before.width - 2 * border, height: before.height - 2 * border };
        if (!same(slotRectOf(o), want)) throw new Error(`the slot is ${show(slotRectOf(o))}, want ${show(want)}`);
        await shot('overlay-band-off', pageView(o)?.webContents);
      } finally { await config(`p => {}`); }
      await waitFor('the chip back with the label on', 8000, async () => (await chipOf(o)) === 'attack', 100); // the fight is still on
      await hit.stop(); hit = null;
    }],
    // A scramble: tackled at once on the overlay, and ONE notification when the client is not the foreground one; a scramble at the foreground client sends none.
    ['MCP-notify-tackled', async () => {
      await statusStart(`p => { p.bindings.focusUrgent = ['Control+Alt+Shift+F11']; }`, 's => { s.holdS.tackled = 12; }');   // the waits below count on a 12 s tackle
      await hotkeysReady(1);
      const [a, b] = ovs;
      await activate(s1);
      const n0 = mark();
      await gl(1, SCRAM);
      await waitFor('the tackled chip on the second client', 15_000, async () => (await chipOf(b)) === 'tackled' && (await attr(b, 'data-level')) === 'alert', 250);
      await waitFor('one notification', 10_000, () => fresh(n0).length === 1, 100);
      const n = ours()[0];
      if (n.title !== `${await pilotOf(1)} is tackled`) throw new Error('the notification is not "<second pilot> is tackled"');
      if (n.severity !== 'alert') throw new Error(`severity ${n.severity}`);
      await shot('overlay-tackled', pageView(b)?.webContents);
      // The same on the foreground client: its chip shows, no notification follows.
      await gl(0, SCRAM);
      await waitFor('the tackled chip on the foreground client', 15_000, async () => (await chipOf(a)) === 'tackled', 250);
      await sleep(2500);
      if (fresh(n0).length !== 1) throw new Error(`${fresh(n0).length} notifications, want 1 (the foreground client sent one)`);
    }],
    // The urgent hotkey: the second client is tackled, the first is in front and has nothing urgent: one press brings the second forward.
    ['MCP-urgent-hotkey', async () => {
      const [a, b] = ovs;
      await waitFor('the first client with no status left (its scramble ran out)', 40_000, async () => (await chipOf(a)) === null, 500);
      await gl(1, SCRAM);
      await waitFor('the tackled chip on the second client', 15_000, async () => (await chipOf(b)) === 'tackled', 250);
      await activate(s1);
      await pressSpaced('ctrl+alt+shift+F11');
      await waitFor('the second client in front after the chord', 5000, async () => (await active()) === s2, 100);
    }],
    // A number field that shows its error line is redrawn; the caret must stay at the end of what was typed (a recreated number input has no selection to restore):
    // 5000 is out of range (10 to 2000), one more key makes 50009 (not 95000), and a valid number is stored. Real keystrokes; no name is read or printed.
    ['MCP-status-number-caret', async () => {
      await viewUp();
      await waitFor('the sensitivity field', 10_000, () => exists('[data-t="thot"]'));
      await sleep(500);
      await clickUntil('[data-t="thot"]', async () => (await numberState('thot')).focus === 'thot');
      await uiKey('a', ['control']);
      for (const ch of '5000') await typeKey(ch);
      await waitFor('the error line after 5000', 5000, async () => (await numberState('thot')).invalid === 'true' && await exists('[data-t="status-res"]'), 100)
        .catch(async (e: Error) => { throw new Error(`${e.message} (${JSON.stringify(await numberState('thot'))}, line ${String(await exists('[data-t="status-res"]'))})`); });
      await sleep(600); // past the redraw
      let st = await numberState('thot');
      if (st.focus !== 'thot' || st.value !== '5000') throw new Error(`after the error redraw the field has focus on ${String(st.focus)} and value length ${st.value.length}`);
      await typeKey('9');
      await sleep(900);
      st = await numberState('thot');
      if (st.value !== '50009') throw new Error(`one more key gave ${st.value.length === 5 && st.value[0] === '9' ? 'the key at the start (the caret jumped)' : 'another value'}`);
      await uiKey('a', ['control']);
      for (const ch of '60') await typeKey(ch);
      await waitFor('60 stored', 5000, async () => ((await stored('status-settings')) as { tHot?: number } | null)?.tHot === 60, 100);
      st = await numberState('thot');
      if (st.invalid !== null || st.focus !== 'thot') throw new Error('the error mark stays after a valid number');
    }],
    // Dev aid, only with EVECYNO_MCP_SHOTS: looks at the Statuses section of the settings page (PNGs) and types an out-of-range number, to see where the caret goes after the
    // error redraw. It prints INFO lines and never fails.
    ['MCP-status-settings-look', async () => {
      if (SHOTS === '') return;
      await viewUp();
      // The test host has no theme to push (themeFor is the app's): a dark palette by hand, so the picture shows the layout with tokens.
      await ui(`(() => { const v = { '--mc-window': '#0e1116', '--mc-bg': '#141a22', '--mc-surface': '#1a222c', '--mc-raised': '#222c38', '--mc-line': '#2c3744', '--mc-text': '#e6edf3', '--mc-text-muted': '#9aa7b4', '--mc-text-dim': '#6e7b88',
        '--mc-ok': '#4cc38a', '--mc-warn': '#e0a030', '--mc-bad': '#ef5b5b', '--mc-own': '#5aa8ff', '--mc-radius': '4px', '--mc-font-display': 'sans-serif', '--mc-font-body': 'sans-serif', '--mc-font-mono': 'monospace', '--mc-pri-ink': '#0e1116' };
        for (const [k, x] of Object.entries(v)) document.documentElement.style.setProperty(k, x); return true; })()`);
      await sleep(300);
      await ui(`${one('[data-t="sec-statuses"]')}.scrollIntoView()`);
      await sleep(300);
      await shot('settings-statuses-top', host.viewOf(ID)?.webContents);
      await ui(`${one('[data-t="thot"]')}.scrollIntoView({ block: 'center' })`);
      await sleep(300);
      await shot('settings-statuses-sensitivity', host.viewOf(ID)?.webContents);
      // Compact density cannot be set (the test host pushes no theme): the main page tells the first overlay "Log not readable" (the longest word), a 240 x 135 spot,
      // and the page's own compact rules are switched on by hand (`data-density`, the same attribute the page sets from a compact theme).
      if (ovs.length === 0) await remap(); // a run of this check alone
      const o = ovs[0];
      await post({ t: 'place', overlayKey: o.key, bounds: { x: bounds(o).x, y: bounds(o).y, width: 240, height: 135 } });
      await post({ t: 'status', overlayKey: o.key, view: { level: 'none', frame: 'none', chip: { id: 'unsupported', level: 'info', since: Date.now() }, more: [], late: false } });
      await waitFor('the chip "Log not readable" on the first overlay', 8000, async () => (await chipOf(o)) === 'unsupported', 100);
      await dom(o, `r.setAttribute('data-density', 'compact')`);
      await sleep(300);
      const clip = await dom(o, `(() => { const s = r.querySelector('[data-t="label"]').getBoundingClientRect(), c = r.querySelector('[data-t="chip"]').getBoundingClientRect(); return { stripW: Math.round(s.width), chipRight: Math.round(c.right - s.left), chipW: Math.round(c.width) }; })()`);
      console.log(`INFO settings-look compact chip at ${show(bounds(o))}: ${JSON.stringify(clip)}`);
      await shot('overlay-compact-unsupported', pageView(o)?.webContents);
    }],
    // A copy of the plugin without the gameEvents grant: the thumbnails and names work, no status is drawn, and the Statuses section says why.
    ['MCP-no-gameevents', async () => {
      await host.stop(ID);
      const dir = copyPlugin(src, ID);
      const mf = path.join(dir, 'plugin.json');
      const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
      delete m.permissions.gameEvents;
      fs.writeFileSync(mf, JSON.stringify(m, null, 2));
      if ((await host.open(dir, { x: 0, y: 0, width: 1000, height: 700 })) === null) throw new Error('the copy did not load');
      await waitFor('the main page of the copy', 15_000, () => host.isReady(ID));
      if ((await call(`typeof eveCyno.gamelog`)) !== 'undefined') throw new Error('the copy has eveCyno.gamelog');
      await remap();
      for (const o of ovs) {
        await waitFor(`overlay ${o.id} drawn with a name`, 15_000, async () => (await dom(o, `(r.querySelector('[data-t="name"]') || {}).textContent || ''`)) !== '');
        if ((await chipOf(o)) !== null || (await attr(o, 'data-level')) !== null) throw new Error('an overlay of the copy shows a status');
      }
      await viewUp();
      await waitFor('the Statuses section with its note', 10_000, () => exists('[data-t="sec-statuses"] [data-t="statuses-nopermission"]'));
      if ((await ui(`document.querySelectorAll('[data-t="chip-row"]').length`)) !== 0) throw new Error('the Statuses section draws chip rows without the permission');
      await ui(`${one('[data-t="sec-statuses"]')}.scrollIntoView()`);
      await shot('settings-no-gameevents', host.viewOf(ID)?.webContents);
    }],
    // Neither the run's output nor the app's log file holds a pilot name.
    ['MCP-status-no-names', async () => {
      const out = written.join('');
      const logText = runLogLines(path.join(app.getPath('userData'), 'logs'), runStart); // this run's lines only
      const names = [await pilotOf(0), await pilotOf(1)];
      if (names.length !== 2 || names[0] === names[1] || out.length === 0) throw new Error(`nothing to scan (${names.length} names, ${out.length} bytes of output)`);
      const hits = names.flatMap((n, i) => [out.includes(n) ? `name ${i + 1} in the output` : '', logText.includes(n) ? `name ${i + 1} in the log file` : ''].filter(Boolean));
      console.log(`INFO status scanned ${out.length} bytes of output and ${logText.length} bytes of log file`);
      if (hits.length > 0) throw new Error(hits.join(', '));
    }],
  ];

  // ---- MCP-live-*: the statuses against synthetic Gamelogs --------------------------------------------------------------------------------------------------------
  // The log generator (testmode-gamelog-gen.ts) writes the lines a game would through the fake EVE's control file; the plugin runs unchanged (real engine, real
  // thresholds, real cynod and host). A check reads the overlay pages' DOM and the host's notification list, and times what it sees against the moment its last line
  // was written (the fake EVE stamps a line with the EVE time when it appends it, within 0.2 s of the write; the engine counts in whole log seconds, ticks once a
  // second and posts at most every 250 ms). Pilot names are the fake windows' own and are never printed.
  const liveFeeder = async (): Promise<LogFeeder> => { await pilotOf(0); await pilotOf(1); return new LogFeeder(sendControl, (i) => pilotNames[i]); };
  const levelOf = (o: Ov): Promise<unknown> => attr(o, 'data-level');
  const chipTextOf = (o: Ov): Promise<unknown> => dom(o, `(() => { const c = r.querySelector('[data-t="chip"]'); return c === null ? null : c.textContent; })()`);
  // Watches the overlays for `ms`; returns a description of the first sample for which `bad` holds, else null.
  const watchBad = async (os: Ov[], ms: number, bad: (chip: unknown, level: unknown) => boolean): Promise<string | null> => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      for (const [i, o] of os.entries()) {
        const c = await chipOf(o), l = await levelOf(o);
        if (bad(c, l)) return `overlay ${i + 1} shows chip ${String(c)} level ${String(l)} after ${Date.now() - t0} ms`;
      }
      await sleep(250);
    }
    return null;
  };
  // Milliseconds from `since` until `ok` holds (polled every 100 ms); throws when it does not within `limitMs`.
  const timeTo = async (what: string, limitMs: number, since: number, ok: () => boolean | Promise<boolean>): Promise<number> => {
    await waitFor(what, limitMs, ok, 100);
    return Date.now() - since;
  };
  const inRange = (what: string, ms: number, lo: number, hi: number): void => {
    console.log(`INFO live ${what} ${(ms / 1000).toFixed(1)} s (expected ${lo / 1000} to ${hi / 1000} s)`);
    if (ms < lo || ms > hi) throw new Error(`${what} took ${(ms / 1000).toFixed(1)} s, expected ${lo / 1000} to ${hi / 1000} s`);
  };
  const titlesSince = (n0: Set<string>): string[] => fresh(n0).map(n => n.title);

  const liveChecks: [string, () => Promise<void>][] = [
    // Damage: 20 HP/s is below the threshold (50): the amber frame and no chip; 200 HP/s is the attack chip with an incoming rate, which clears after the last line; single
    // 120 HP volleys 3 s apart never raise it; another player's damage raises it at once.
    ['MCP-live-damage', async () => {
      await statusStart('p => {}');
      await activate(s2);
      const a = ovs[0];
      const f = await liveFeeder();
      try {
        const low = f.dps(0, 20);
        await waitFor('the amber frame at 20 HP/s', 20_000, async () => (await levelOf(a)) === 'attention', 250);
        const bad = await watchBad([a], 8000, (c, l) => c !== null || l !== 'attention');
        if (bad !== null) throw new Error(`at 20 HP/s ${bad}`);
        low.stop();
        await f.stopAll();

        f.dps(0, 200);
        await waitFor('the attack chip at 200 HP/s', 25_000, async () => (await chipOf(a)) === 'attack' && (await levelOf(a)) === 'alert', 250);
        const text = String(await chipTextOf(a));
        const rate = /(\d+) in/.exec(text);
        if (rate === null || Number(rate[1]) < 100) throw new Error(`the attack chip reads "${text}", want an incoming rate of at least 100`);
        await f.stopAll();
        const last = Date.now();
        inRange('the attack chip clears after the last line', await timeTo('the attack chip gone', 40_000, last, async () => (await chipOf(a)) === null), 3000, 12_000);   // EWMA alpha 1/3 from 200 HP/s to below the 50 HP/s threshold (about 5 s) + the 1 s grace; measured 5-7 s

        f.every(0, () => 3000, () => [line.npcHit(120)]);
        const slow = await watchBad([a], 24_000, (c) => c === 'attack');
        await f.stopAll();
        if (slow !== null) throw new Error(`single volleys every 3 s: ${slow}`);

        const t0 = Date.now();
        f.put(0, line.playerHit(40));
        const ms = await timeTo('the attack chip after player damage', 8000, t0, async () => (await chipOf(a)) === 'attack');
        console.log(`INFO live player damage raised the chip after ${(ms / 1000).toFixed(1)} s`);
        if (ms > 4000) throw new Error(`player damage raised the chip only after ${(ms / 1000).toFixed(1)} s`);
      } finally { await f.stopAll().catch(() => undefined); }
    }],
    // Tackle: scramble lines raise Tackled at once on the client behind, with one notification; the chip clears about 20 s (the hold seeded below) after the last line. A disruption on the
    // foreground client shows its chip and sends nothing.
    ['MCP-live-tackle', async () => {
      await statusStart('p => {}', 's => { s.holdS.tackled = 20; }');
      await activate(s1);
      const [a, b] = ovs;
      const n0 = mark();
      const f = await liveFeeder();
      try {
        const t0 = Date.now();
        f.tackle(1, { everyMs: 3000, count: 3 });
        const ms = await timeTo('the tackled chip on the second client', 10_000, t0, async () => (await chipOf(b)) === 'tackled' && (await levelOf(b)) === 'alert');
        console.log(`INFO live tackled chip after ${(ms / 1000).toFixed(1)} s`);
        if (ms > 4000) throw new Error(`the tackled chip came after ${(ms / 1000).toFixed(1)} s`);
        await waitFor('one notification', 10_000, () => fresh(n0).length === 1, 100);
        if (titlesSince(n0)[0] !== `${await pilotOf(1)} is tackled`) throw new Error('the notification is not "<second pilot> is tackled"');
        await sleep(6500);   // the third scramble line is out
        await f.stopAll();
        const last = Date.now();
        inRange('the tackled chip clears after the last scramble line', await timeTo('the tackled chip gone', 40_000, last, async () => (await chipOf(b)) === null), 17_000, 24_500);
        f.tackle(0, { everyMs: 3000, count: 2, disruption: true });
        await waitFor('the tackled chip on the foreground client', 10_000, async () => (await chipOf(a)) === 'tackled', 100);
        if (!String(await chipTextOf(a)).includes('disruption')) throw new Error(`the foreground chip reads "${String(await chipTextOf(a))}", want the disruption`);
        await sleep(3000);
        if (fresh(n0).length !== 1) throw new Error(`${fresh(n0).length} notifications, want 1 (the foreground client sent one)`);
        await f.stopAll();
      } finally { await f.stopAll().catch(() => undefined); }
    }],
    // Mining: a 4 s cycle with critical and residue lines on one client, a boost-like shortened cycle (4 s, 4 s, 4 s, then 3 s) on the other, for 25 s: neither is ever
    // Mining stalled or stopped while the lines keep coming, both read Mining; a cargo-full line then makes Mining stopped within 2 s. (The cycle is short on purpose: a
    // volley is the yields within 1 s, so 3 s is about the smallest the learner reads as a cycle.)
    ['MCP-live-mining', async () => {
      await statusStart('p => {}');
      await activate(s2);
      const [a, b] = ovs;
      const f = await liveFeeder();
      try {
        f.mining(0, 4000, { extras: true });
        f.mining(1, 4000, { shorten: { after: 4, periodMs: 3000 }, extras: true });
        await waitFor('both clients read Mining', 20_000, async () => (await chipOf(a)) === 'miningActive' && (await chipOf(b)) === 'miningActive', 250);
        const bad = await watchBad([a, b], 25_000, (c) => c === 'miningStalled' || c === 'miningStopped' || c === null);
        if (bad !== null) throw new Error(`while the lines keep coming ${bad}`);
        const t0 = Date.now();
        f.put(0, line.cargoFull());
        const ms = await timeTo('Mining stopped after a cargo-full line', 8000, t0, async () => (await chipOf(a)) === 'miningStopped');
        console.log(`INFO live cargo-full line to Mining stopped ${(ms / 1000).toFixed(1)} s`);
        if (ms > 2000) throw new Error(`Mining stopped came ${(ms / 1000).toFixed(1)} s after the cargo-full line`);
      } finally { await f.stopAll().catch(() => undefined); }
    }],
  ];
  // Stalled: four 3 s cycles on both clients, then nothing. The first is behind (a), the second in front (b). Mining stalled shows no earlier than the cycle plus the
  // tolerance (max(10 % x 3 s, 5 s)) plus the extra wait after the last yield, and within 10 s (the 3 s lag part, the 1 s tick and the post throttle) after that, so about 11 s after the last yield with no extra wait; exactly one
  // notification (a); none for b. Real wall-clock waits of seconds.
  for (const extraS of [0, 5]) {
    liveChecks.push([extraS === 0 ? 'MCP-live-stall' : 'MCP-live-stall-extra-wait', async () => {
      await statusStart('p => {}', `s => { s.tolerancePct = 10; s.stallExtraWaitS = ${extraS}; }`);
      await activate(s2);
      const [a, b] = ovs;
      const n0 = mark();
      const f = await liveFeeder();
      try {
        f.mining(0, 3000, { cycles: 4 });
        f.mining(1, 3000, { cycles: 4 });
        await sleep(9_400);   // the last yields are put at 9 s
        const lastPut = Date.now() - 400;
        const floor = (3 + 5 + extraS) * 1000;
        let seenA = 0, seenB = 0;
        for (;;) {
          const now = Date.now() - lastPut;
          if (seenA === 0 && (await chipOf(a)) === 'miningStalled') seenA = now;
          if (seenB === 0 && (await chipOf(b)) === 'miningStalled') seenB = now;
          if (seenA > 0 && seenB > 0) break;
          if (now > floor + 20_000) throw new Error(`no stalled chip ${(now / 1000).toFixed(0)} s after the last yield (${seenA > 0 ? 'first' : 'neither'} client had it)`);
          await sleep(250);
        }
        console.log(`INFO live stall extra wait ${extraS} s: chip ${(seenA / 1000).toFixed(1)} s and ${(seenB / 1000).toFixed(1)} s after the last yield (not before ${floor / 1000} s)`);
        for (const ms of [seenA, seenB]) if (ms < floor) throw new Error(`Mining stalled after ${(ms / 1000).toFixed(1)} s, before the cycle plus tolerance plus extra wait (${floor / 1000} s)`);
        for (const ms of [seenA, seenB]) if (ms > floor + 10_000) throw new Error(`Mining stalled only after ${(ms / 1000).toFixed(1)} s, more than 10 s past ${floor / 1000} s`);
        await waitFor('the stalled notification', 25_000, () => fresh(n0).length === 1, 250);
        if (titlesSince(n0)[0] !== `${await pilotOf(0)} may have stopped mining`) throw new Error('the notification is not "<first pilot> may have stopped mining"');
        await sleep(5000);
        if (fresh(n0).length !== 1) throw new Error(`${fresh(n0).length} notifications, want exactly 1 (none for the client in front)`);
      } finally { await f.stopAll().catch(() => undefined); }
    }]);
  }
  liveChecks.push(
    // Label off: no chip, the frame stays, and the thumbnail keeps its size and slot.
    ['MCP-live-band-off', async () => {
      await statusStart('p => {}');
      await activate(s1);
      const b = ovs[1];
      const f = await liveFeeder();
      try {
        f.tackle(1, { everyMs: 2000 });
        await waitFor('the tackled chip', 15_000, async () => (await chipOf(b)) === 'tackled', 250);
        const before = bounds(b);
        await config(`p => { p.label.show = false; }`);
        try {
          await waitFor('no chip with the label off', 8000, async () => (await chipOf(b)) === null && (await dom(b, `r.querySelector('[data-t="label"]') === null`)) === true, 100);
          const bad = await watchBad([b], 6000, (c, l) => c !== null || l !== 'alert');
          if (bad !== null) throw new Error(`with the label off ${bad}`);
          if (!same(bounds(b), before)) throw new Error(`the thumbnail changed from ${show(before)} to ${show(bounds(b))}`);
        } finally { await config(`p => {}`); }
        await waitFor('the chip back with the label on', 10_000, async () => (await chipOf(b)) === 'tackled', 100);
      } finally { await f.stopAll().catch(() => undefined); }
    }],
    // Game events revoked while a status shows: the statuses go, the thumbnails, names and hotkeys stay; allowed again, they work.
    ['MCP-live-revoked', async () => {
      await statusStart(`p => { p.bindings.focusUrgent = ['Control+Alt+Shift+F11']; }`);
      await hotkeysReady(1);
      await activate(s1);
      const f = await liveFeeder();
      try {
        f.tackle(1, { everyMs: 2000 });
        await waitFor('the tackled chip before the revoke', 15_000, async () => (await chipOf(ovs[1])) === 'tackled', 250);
        await host.registry.revoke(ID, 'gameEvents');
        await waitFor('the main page again', 20_000, () => host.isReady(ID));
        await remap();
        await hotkeysReady(1);
        if ((await call('typeof eveCyno.gamelog')) !== 'undefined') throw new Error('eveCyno.gamelog is still there after the revoke');
        const bad = await watchBad(ovs, 6000, (c, l) => c !== null || l !== null);
        if (bad !== null) throw new Error(`after the revoke ${bad}`);
        for (const o of ovs) if ((await dom(o, `(r.querySelector('[data-t="name"]') || {}).textContent || ''`)) === '') throw new Error('an overlay has no name after the revoke');
        await f.stopAll();
        await host.registry.allow(ID, ['gameEvents']);
        await waitFor('the main page again', 20_000, () => host.isReady(ID));
        await remap();
        await calm();
        if ((await call('typeof eveCyno.gamelog')) !== 'object') throw new Error('eveCyno.gamelog is missing after allowing Game events again');
        f.tackle(1, { everyMs: 2000, count: 3 });
        await waitFor('the tackled chip after allowing again', 20_000, async () => (await chipOf(ovs[1])) === 'tackled', 250);
      } finally { await f.stopAll().catch(() => undefined); }
    }],
    // Show statuses off: no chip, no frame, no notification, the permission stays granted; switched on in the settings, it works; switched off again, the chip goes.
    ['MCP-live-show-off', async () => {
      await statusStart('p => {}', 's => { s.show = false; }');
      await activate(s1);
      const [a, b] = ovs;
      const n0 = mark();
      const f = await liveFeeder();
      try {
        if ((await call('typeof eveCyno.gamelog')) !== 'object') throw new Error('Show statuses off must keep the Game events permission');
        f.tackle(1, { everyMs: 2000 });
        f.dps(0, 200);
        const bad = await watchBad([a, b], 12_000, (c, l) => c !== null || l !== null);
        if (bad !== null) throw new Error(`with Show statuses off ${bad}`);
        if (fresh(n0).length !== 0) throw new Error(`${fresh(n0).length} notifications with Show statuses off`);
        await f.stopAll();
        await viewUp();
        await waitFor('the master switch', 10_000, () => exists('[data-t="statuses-on"]'));
        await clickUntil('[data-t="statuses-on"]', async () => ((await stored('status-settings')) as { show?: boolean } | null)?.show === true);
        f.tackle(1, { everyMs: 2000 });
        await waitFor('the tackled chip with Show statuses on', 20_000, async () => (await chipOf(b)) === 'tackled', 250);
        await waitFor('one notification with Show statuses on', 10_000, () => fresh(n0).length === 1, 100);
        await clickUntil('[data-t="statuses-on"]', async () => ((await stored('status-settings')) as { show?: boolean } | null)?.show === false);
        await waitFor('no chip after switching off', 5000, async () => (await chipOf(b)) === null && (await levelOf(b)) === null, 100);
        await f.stopAll();
      } finally { await f.stopAll().catch(() => undefined); }
    }],
  );

  // ---- ten clients (test.sh step multiclient-e2e10): the urgent hotkey among three clients in different states ---------------------------------------------------------
  const feeder10 = async (): Promise<LogFeeder> => { await loadClients(); return new LogFeeder(sendControl, (i) => pilots10[i]); };
  const statusStart10 = async (mutate: string, settings = ''): Promise<void> => {
    await loadClients();
    seeded10 = '';
    await seed10(mutate);
    await putStatusSettings(settings);
    await reloadPlugin();
    await remap10();
    await calm();
  };
  // CPU of the whole app process tree (host, renderers, cynod) in percent of one core, from /proc: jiffies of every descendant of this process, summed.
  const CLK_TCK = 100;
  const treeJiffies = (): number => {
    const kids = new Map<number, number[]>(), ticks = new Map<number, number>();
    for (const d of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const st = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
        const f = st.slice(st.lastIndexOf(')') + 2).split(' ');   // state ppid ... utime(12) stime(13) after the comm
        const pid = Number(d), ppid = Number(f[1]);
        ticks.set(pid, Number(f[11]) + Number(f[12]));
        kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
      } catch { /* the process ended */ }
    }
    let sum = 0;
    const walk = (p: number): void => { sum += ticks.get(p) ?? 0; for (const k of kids.get(p) ?? []) walk(k); };
    walk(process.pid);
    return sum;
  };
  // Samples the CPU every `everyMs` while `run` is going; returns the samples (percent of one core).
  const cpuWhile = async (everyMs: number, run: () => Promise<void>): Promise<number[]> => {
    const out: number[] = [];
    let on = true;
    const p = run().finally(() => { on = false; });
    let j0 = treeJiffies(), t0 = Date.now();
    while (on) {
      await sleep(everyMs);
      const j1 = treeJiffies(), t1 = Date.now();
      out.push(((j1 - j0) / CLK_TCK) / ((t1 - t0) / 1000) * 100);
      j0 = j1; t0 = t1;
    }
    await p;
    return out;
  };
  const stats = (xs: number[]): { mean: number; p95: number; max: number } => {
    const s = [...xs].sort((x, y) => x - y);
    return { mean: xs.reduce((x, y) => x + y, 0) / Math.max(xs.length, 1), p95: s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] ?? 0, max: s.at(-1) ?? 0 };
  };

  const liveTen: [string, () => Promise<void>][] = [
    // Client 1 tackled, client 2 under attack, client 3 quiet and in front: the chord brings forward the tackled one; with that stopped the attacked one is next; with
    // nothing urgent the chord changes nothing.
    ['MCP-live-urgent-3clients', async () => {
      await statusStart10(`p => { p.bindings.focusUrgent = ['Control+Alt+Shift+F11']; }`, 's => { s.holdS.tackled = 12; }');   // the waits below count on a 12 s tackle
      await hotkeysReady(1);
      const [o1, o2, o3] = ovs10;
      const f = await feeder10();
      try {
        await activate(ids10[2]);
        const tackle = f.tackle(0, { everyMs: 3000 });
        f.dps(1, 200);
        await waitFor('client 1 tackled, client 2 under attack, client 3 quiet', 30_000, async () => (await chipOf(o1)) === 'tackled' && (await chipOf(o2)) === 'attack' && (await chipOf(o3)) === null, 250);
        await pressSpaced('ctrl+alt+shift+F11');
        await waitFor('the tackled client in front', 6000, async () => (await active()) === ids10[0], 100);
        tackle.stop();
        await waitFor('client 1 no longer tackled', 40_000, async () => (await chipOf(o1)) === null, 250);
        await activate(ids10[2]);
        await pressSpaced('ctrl+alt+shift+F11');
        await waitFor('the attacked client in front', 6000, async () => (await active()) === ids10[1], 100);
        await f.stopAll();
        await waitFor('no status on any of the three', 70_000, async () => (await chipOf(o1)) === null && (await chipOf(o2)) === null && (await chipOf(o3)) === null && (await levelOf(o2)) === null, 500);
        await activate(ids10[2]);
        await pressSpaced('ctrl+alt+shift+F11');
        await sleep(1500);
        if ((await active()) !== ids10[2]) throw new Error('the chord moved the focus with nothing urgent');
      } finally { await f.stopAll().catch(() => undefined); }
    }],
    // Ten clients, synthetic logs: every client mines on a 3 s cycle with critical and residue lines, three get a light NPC volley every 2 s. CPU of the app tree is sampled every
    // second, first for 6 s with Show statuses off (the same lines are written, nothing reads them), then with it on: 8 s to learn the cycles, a tackle wave on five clients (3 s of
    // scrambles), then all miners stop within 3 s (a fleet stop). The mean CPU with statuses must stay under a ceiling derived from the baseline, and the notifications inside what the
    // rules allow: the wave (3 at once, one more per 10 s) and no stalled notification (three or more stalls within 10 s of each other are a fleet stop).
    ['MCP-live-fleet', async () => {
      await statusStart10('p => {}', 's => { s.show = false; s.holdS.tackled = 12; }');   // the notification count counts on a 12 s tackle
      const f = await feeder10();
      const n0 = mark();
      const miners: { stop(): void }[] = [];
      try {
        for (let i = 0; i < 10; i++) { miners.push(f.mining(i, 3000, { extras: true })); if (i < 3) f.every(i, () => 2000, () => [line.npcHit(20)]); await sleep(200); }
        const base = stats(await cpuWhile(1000, () => sleep(6000)));
        await viewUp();
        await waitFor('the master switch', 10_000, () => exists('[data-t="statuses-on"]'));
        await clickUntil('[data-t="statuses-on"]', async () => ((await stored('status-settings')) as { show?: boolean } | null)?.show === true);
        const s = stats(await cpuWhile(1000, async () => {
          await waitFor('at least 8 clients read Mining', 20_000, async () => { let n = 0; for (const o of ovs10) if ((await chipOf(o)) === 'miningActive') n++; return n >= 8; }, 250);
          for (let i = 0; i < 5; i++) f.tackle(i, { everyMs: 1000, count: 3 });
          await sleep(5000);
          for (const m of miners) { m.stop(); await sleep(300); }
          await sleep(1000);
        }));
        await waitFor('the miners read Mining stalled', 40_000, async () => { let n = 0; for (const o of ovs10) if ((await chipOf(o)) === 'miningStalled') n++; return n >= 9; }, 500);
        await sleep(12_000);   // past the 10 s the stalled notifications would wait for company
        const mine = fresh(n0);
        const tackled = mine.filter(n => n.title.endsWith(' is tackled')).length;
        const stall = mine.filter(n => n.title.endsWith(' may have stopped mining')).length;
        const ceiling = Math.max(1.5 * base.mean, base.mean + 10);
        console.log(`INFO live fleet CPU (percent of one core): baseline mean ${base.mean.toFixed(1)} p95 ${base.p95.toFixed(1)}; with statuses mean ${s.mean.toFixed(1)} p95 ${s.p95.toFixed(1)} max ${s.max.toFixed(1)}; ceiling for the mean ${ceiling.toFixed(1)} = max(1.5 x baseline mean, baseline mean + 10); ${mine.length} notifications (${tackled} tackled, ${stall} stalled)`);
        if (stall !== 0) throw new Error(`${stall} stalled notifications after a fleet stop (the rule sends none)`);
        if (tackled > 3 || mine.length !== tackled) throw new Error(`${mine.length} notifications (${tackled} tackled): one wave sends at most 3 (the burst) and nothing else is allowed`);
        // five clients are tackled and at most one is the client in front: at least four are candidates and the burst is 3, so 3 are expected; one is the floor that still proves the path works
        if (tackled < 1) throw new Error('no tackled notification arrived for five tackled clients (the burst of 3 should have sent some)');
        if (s.mean > ceiling) throw new Error(`CPU with statuses averaged ${s.mean.toFixed(1)} %, ceiling ${ceiling.toFixed(1)} % (baseline mean ${base.mean.toFixed(1)} %)`);
      } finally { await f.stopAll().catch(() => undefined); }
    }],
  ];

  try {
    const LAST = ['MCP-no-gameevents', 'MCP-status-no-names']; // these two leave the plugin copy without the grant running, and scan the whole output: they close the run
    const only = (process.env.EVECYNO_MCP_ONLY ?? '').split(',').filter(Boolean); // dev aid: run just these checks (each seeds its own state; a check that needs the one before it says so)
    const list = e2e10 ? [...checks10.filter(([n]) => n !== 'MC10-no-names'), ...liveTen, ...checks10.filter(([n]) => n === 'MC10-no-names')] :[...checks, ...statusChecks.filter(([n]) => !LAST.includes(n)), ...liveChecks, ...statusChecks.filter(([n]) => LAST.includes(n))];
    const unknown = only.filter((n) => !list.some(([name]) => name === n));
    if (unknown.length > 0) return done(false, `EVECYNO_MCP_ONLY names no such check: ${unknown.join(', ')}`);
    // The display is shared by every step of a run: a step before this one may leave the real pointer over a thumbnail's place (badges-probe ends at 50,50,
    // inside the first overlays), where its crossing events race the synthetic pointer of the checks (a hover zoom flips on and off and never holds). The checks
    // that move the real pointer park it at (5,5) when they end; the step starts the same way.
    await xdotool(['mousemove', '5', '5']); // no --sync: (5,5) can be empty desktop, where the pointer never reports arriving
    await sleep(300);
    let ran = 0;
    for (const [name, run] of list) {
      if (only.length > 0 && !only.includes(name)) continue;
      const t0 = Date.now();
      try { await run(); } catch (e) { return done(false, `${name}: ${(e as Error).message}`); }
      ran++;
      console.log(`PASS ${name}`);
      console.log(`INFO ${name} ${Date.now() - t0} ms`);
    }
    if (only.length > 0) { console.log(`TEST_PARTIAL ${ran}/${list.length}`); return done(false, 'filtered run (EVECYNO_MCP_ONLY): not a pass'); } // a filtered run proves nothing about the rest
  } catch (e) { return done(false, `unexpected: ${(e as Error).message}`); }
  done(true);
}
