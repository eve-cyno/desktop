// --test=ui-* modes (test builds only): the host UI driven through its own window. Later tasks add their modes here.
// Every mode starts the product with only the fixture dirs it names (none here) and a permissive prompter.
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { app, nativeTheme, screen, session } from 'electron';
import { execFile, spawn } from 'node:child_process';
import type { Rect } from '@eve-cyno/plugin-api';
import type { WebContents } from 'electron';
import { paletteClass } from './appearance';
import { DISCORD_URL } from './hostui/home';
import type { PluginHost } from './plugins';
import type { PromptView, UpdateIdentity, ViewState } from '../shared/hostui';
import { IdleTracker } from './idle';
import { slotBounds } from './slotgeom';
import { FULL_VIEW_SLOTS, SLOT_TOLERANCE, slotName } from './testslots';
import { textZoom } from './textzoom';
import type { TextSize } from './textsize';
import type { WindowState } from '../shared/hostui';
import { allowAll, copyPlugin, done, mkTemp } from './testmodes';
import { crashRenderer } from './testmode-helpers';
import { ScriptedPrompter, emptyGranted, ensureGrant } from './grants';
import { storageFor } from './storage';
import { PopoutManager } from './popouts';
import { HostViewWindow } from './hostviewwindow';
import { WindowStateStore } from './windowstate';
import type { ProductHandle, StartProduct } from './testmode-tray';
import type { ScreenDisplay } from './toastanchor';
import { BaseWindow, BrowserWindow, WebContentsView } from 'electron';
import type { EventEmitter } from 'node:events';
import { GRAB_SELECTOR, NOT_ALLOWED_SELECTOR, POINTER_SELECTOR } from './cursorsel';
import esiScopes from './schemas/esi-scopes.json';
import { FakeCynod } from './hostapi/fakecynod';
import type { EsiGet } from './presence';
import { installNameGuard } from './nameguard';
import { scriptBeginAdd } from './testmode-characters';
import { HOST_CSP } from './hostscheme';
import { scopeLabel } from './permtext';
import { appearancePageChecks } from './testmode-appearance';
import { motionChecks } from './testmode-motion';
import { b4cShots } from './testmode-shots-b4c';
import { b5bShots } from './testmode-shots-b5b';
import { promptSourcesChecks } from './testmode-prompt-sources';
import { NOTICE_JS, NOTICE_LEAD, NOTICE_STATE_JS, optPromptChecks, optPromptLatteChecks, optPromptNoticePopout, optPromptPopoutShot, optPromptShots } from './testmode-optprompt';
import { optPrivacyShots } from './testmode-optprivacy';
import { optLivePrivacyShots, optLivePromptChecks, optLivePromptShots } from './testmode-optlive';
import { productChannelAsk } from './prompts';
import { fakeBackend } from './testmode-hotkeys';
import { coverPointsOf, describeCover, win32CoverProbe, type CoverPoints } from './testmode-wincover';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
export async function until(ms: number, f: () => boolean | Promise<boolean>): Promise<boolean> {
  for (let t = 0; t < ms; t += 50) { if (await f()) return true; await sleep(50); }
  return await f();
}

/** A run must not inherit another mode's window spots (an open pop-out, a narrow main window): windows.json loses them before the product starts. */
export function clearWindowSpots(): void {
  const file = path.join(app.getPath('userData'), 'windows.json');
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    // The main window's saved spot goes too: a width below 1200 left by an earlier run (ui-shell's own UI-bounds-persist writes 1100)
    // opens the narrow layout, which changes the status labels.
    const { main: _main, ...rest } = o;
    fs.writeFileSync(file, JSON.stringify({ ...rest, popouts: {} }));
  } catch { /* no file yet */ }
}

/** A run must not inherit a stale uninstall record of an earlier run (a run that stopped between a failed step and its Retry): it would add a row to `plugins.list`. Test code only; a product start keeps the records (they are the resume state). Call it before `start()`. */
export function clearUninstallRecords(): void {
  fs.rmSync(path.join(app.getPath('userData'), 'uninstall-pending.json'), { force: true });
}

export function reporter(failed: string[]) {
  return (name: string, ok: boolean, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ': ' + extra : ''}`); if (!ok) failed.push(name); };
}

/** Evaluates a script in the host page of the main window. */
export const page = <T>(h: ProductHandle, js: string): Promise<T> => {
  const wc = h.mainWindow.hostView()?.webContents;
  if (!wc) return Promise.reject(new Error('no host page'));
  return wc.executeJavaScript(js) as Promise<T>;
};
/** `page` with a user activation (`executeJavaScript(js, true)`): what a real click carries, so the host's `meta.gesture` checks (dev.*, key and trust saves, privacy Allow, market) pass. A script click through plain `page` carries none. */
export const pageG = <T>(h: ProductHandle, js: string): Promise<T> => {
  const wc = h.mainWindow.hostView()?.webContents;
  if (!wc) return Promise.reject(new Error('no host page'));
  return wc.executeJavaScript(js, true) as Promise<T>;
};
/** `p`, or a rejection after `ms`: a page that never runs a script (a covered window draws no frame) fails its check instead of holding the run. */
export function bounded<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => { t = setTimeout(() => reject(new Error(`${what}: no answer in ${ms} ms`)), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(t));
}

/**
 * Presses the real footer button (the first of `labels` found) of the prompt dialog in a page, once the dialog is past its arming (`data-prompt-armed`, prompt.ts),
 * then waits up to `wait` ms for `done`. A press the dialog swallowed (a window that gains the focus arms it again) is pressed again, three presses at most.
 * Returns 'pressed' once a press went in, else what the last try found ('no button', 'no dialog' or the script's error).
 */
export async function pressArmed(run: (js: string) => Promise<unknown>, labels: string[], done: () => boolean, wait = 1_500): Promise<string> {
  let res = 'no dialog';
  for (let i = 0; i < 3 && !done(); i++) {
    const r = String(await run(`(async () => {
      for (let i = 0; i < 60; i++) {
        const d = document.querySelector('.scrim .dlg');
        if (d && performance.now() >= Number(document.body.dataset.promptArmed ?? 0)) {
          const b = [...d.querySelectorAll('.dlg-f .btn')].find(b => ${JSON.stringify(labels)}.includes(b.textContent.trim()));
          if (!b) return 'no button';
          b.click();
          return 'pressed';
        }
        await new Promise(r => setTimeout(r, 50));
      }
      return 'no dialog';
    })()`).catch((e: unknown) => `error ${String((e as Error)?.message ?? e)}`));
    if (r !== 'pressed') { if (res !== 'pressed') res = r; break; } // gone after a press: answered
    res = r;
    await until(wait, done);
  }
  return res;
}

/** Real mouse input into the main page (webContents.sendInputEvent): the pointer events and the pointer capture are the browser's own. */
export const mouse = {
  move: async (h: ProductHandle, x: number, y: number, pressed = false): Promise<void> => { h.mainWindow.hostView()!.webContents.sendInputEvent(pressed ? { type: 'mouseMove', x: Math.round(x), y: Math.round(y), button: 'left', modifiers: ['leftbuttondown'] } : { type: 'mouseMove', x: Math.round(x), y: Math.round(y) }); await new Promise(r => setTimeout(r, 40)); },
  down: async (h: ProductHandle, x: number, y: number): Promise<void> => { h.mainWindow.hostView()!.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 }); await new Promise(r => setTimeout(r, 40)); },
  up: async (h: ProductHandle, x: number, y: number): Promise<void> => { h.mainWindow.hostView()!.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 }); await new Promise(r => setTimeout(r, 80)); },
  /** Moves to (x, y) in small steps from (fx, fy) with the left button down, so the page sees a drag and not a jump. */
  glide: async (h: ProductHandle, fx: number, fy: number, x: number, y: number): Promise<void> => {
    for (let i = 1; i <= 6; i++) await mouse.move(h, fx + ((x - fx) * i) / 6, fy + ((y - fy) * i) / 6, true);
  },
};
/** `mouse` under another name, for a test whose scope has a `mouse` of its own (ui-characters clicks through one). */
export const pointerInput = mouse;
/** The centre of the first element matching `selector` in the page, in the page's coordinates (null: none). */
export const centerOf = (h: ProductHandle, selector: string) => page<{ x: number; y: number } | null>(h, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
export const click = (h: ProductHandle, selector: string) => page<boolean>(h, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; e.click(); return true; })()`);
/** `click` with a user activation (see `pageG`). */
export const clickG = (h: ProductHandle, selector: string) => pageG<boolean>(h, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; e.click(); return true; })()`);
/** A destructive confirm's primary button is armed 500 ms after the question shows (CONFIRM_ARM_MS, renderer-src/common.ts): a check that confirms waits this long first. */
export const CONFIRM_ARMED_MS = 600;
/** What `pressEarly` does to the element by default: a click, then Enter and Space on it. */
export const EARLY_PRESS = `b.click(); for (const key of ['Enter', ' ']) b.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));`;
/**
 * The arming check of a confirm: runs `openJs` in the main page, waits for `sel` to appear (a MutationObserver, so no poll gap) and 60 ms later
 * (its listeners are on by then, far inside the 500 ms) runs `actJs` on it as `b` (default: EARLY_PRESS). Answers the ms between `sel` appearing
 * and the act: -1 when it never appeared within 5 s, -2 when it was gone by the act. A caller checks the answer is well under 500.
 */
export const pressEarly = (h: ProductHandle, openJs: string, sel: string, actJs: string = EARLY_PRESS) => page<number>(h, `new Promise(res => {
  const sel = ${JSON.stringify(sel)};
  let seen = -1;
  const act = () => { const b = document.querySelector(sel); if (!b) { res(-2); return; } const at = performance.now(); ${actJs} res(Math.round(at - seen)); };
  const mo = new MutationObserver(() => { if (seen < 0 && document.querySelector(sel)) { seen = performance.now(); mo.disconnect(); clearTimeout(to); setTimeout(act, 60); } });
  const to = setTimeout(() => { mo.disconnect(); res(-1); }, 5000);
  mo.observe(document.documentElement, { childList: true, subtree: true });
  ${openJs};
})`);
/** Clicks a destructive confirm's primary button once it is armed: CONFIRM_ARMED_MS from now (the caller has just seen the question open). */
export const clickArmed = async (h: ProductHandle, selector: string): Promise<boolean> => { await sleep(CONFIRM_ARMED_MS); return click(h, selector); };
/** `clickArmed` with a user activation (see `pageG`). */
export const clickArmedG = async (h: ProductHandle, selector: string): Promise<boolean> => { await sleep(CONFIRM_ARMED_MS); return clickG(h, selector); };
/** `pressEarly`'s answer for a check: the act came inside the arming window (with room for a slow page). */
export const early = (ms: number): boolean => ms >= 0 && ms < 400;
export const loaded = (h: ProductHandle) => { const wc = h.mainWindow.hostView()?.webContents; return !!wc && !wc.isLoading() && wc.getURL().startsWith('eve-host://app/') && !!h.main()?.isVisible(); };
export const booted = async (h: ProductHandle) => { try { return (await page<string | undefined>(h, 'document.body.dataset.booted')) === 'true'; } catch { return false; } };

/**
 * What the main window and its host page report about rendering: printed when a check of a frame-dispatched event needs it. On Windows it
 * also names what covers the window (`cover`, testmode-wincover.ts): `focused` there is activation within the window's own thread, not its
 * place on top, so the foreground window and the top-level window at five points of the content rect tell a covered window from one on top.
 */
export async function frameState(h: ProductHandle): Promise<Record<string, unknown>> {
  const w = h.main();
  const pg = await page<Record<string, unknown>>(h, `({ vis: document.visibilityState, pageFocus: document.hasFocus(), inner: [innerWidth, innerHeight] })`).catch(() => ({ page: 'unreachable' }));
  const c = h.mainWindow.contentRect();
  const out: Record<string, unknown> = { ...pg, content: [c.width, c.height], shown: !!w?.isVisible(), focused: !!w?.isFocused(), minimized: !!w?.isMinimized() };
  if (process.platform === 'win32' && w && !w.isDestroyed()) {
    try {
      const dip = coverPointsOf(w.getContentBounds());
      const px = Object.fromEntries(Object.entries(dip).map(([k, p]) => [k, screen.dipToScreenPoint(p)])) as CoverPoints;
      const ours = (require('./win32') as typeof import('./win32')).hwndOf(w.getNativeWindowHandle());
      out.cover = describeCover(win32CoverProbe(), ours, process.pid, px);
    } catch { out.cover = 'unavailable'; } // never an error text here: it could carry a path
  }
  return out;
}

/**
 * Waits until the main window's host page renders frames (a requestAnimationFrame callback runs). ResizeObserver callbacks and the resize and
 * scroll events are dispatched in a rendered frame only, so a check of them needs one. Chromium stops rendering a page it considers hidden: on
 * Windows its native occlusion marks a covered window so, and a display that went to sleep does the same. A window that is shown and not
 * minimised but renders nothing is brought to the front once (moveTop and focus). A window the product left hidden or minimised is never
 * shown or restored here: the wait then fails and the check fails with the state in its detail. Each fallback prints INFO lines with what was
 * seen; the runners echo them to the console.
 */
export async function framesRunning(h: ProductHandle, label: string): Promise<boolean> {
  const tick = () => page<boolean>(h, `new Promise(r => { requestAnimationFrame(() => r(true)); setTimeout(() => r(false), 400); })`).catch(() => false);
  const wait = async (ms: number): Promise<boolean> => {
    const end = Date.now() + ms;
    do { const t = Date.now(); if (await tick()) return true; if (Date.now() - t < 100) await sleep(100); } while (Date.now() < end); // a page that cannot answer is not asked in a tight loop
    return false;
  };
  const t0 = Date.now();
  if (await wait(3_000)) return true;
  const w = h.main();
  const raisable = !!w && !w.isDestroyed() && w.isVisible() && !w.isMinimized();
  console.log(`INFO ${label}: the host page rendered no frame in ${Date.now() - t0} ms ${JSON.stringify(await frameState(h))}; ${raisable ? 'bringing the test window to the front' : 'not raised: the window is hidden or minimised'}`);
  if (!raisable) return false;
  w.moveTop(); w.focus();
  const ok = await wait(3_000);
  console.log(`INFO ${label}: ${ok ? 'frames run' : 'still no frame'} after the window came to the front ${JSON.stringify(await frameState(h))}`);
  return ok;
}

/**
 * UI-cursor: every interactive element of a host page shows the pointer, a disabled one not-allowed, and the page's
 * `color-scheme` (native scrollbars) follows the active theme's `--scheme`. The selector sets are shared with glue.css through cursorsel.ts; `need` names elements that must be on screen
 * (menu items, palette rows), `inert` names elements that must NOT show the pointer (read-only rows, a tile whose body does nothing).
 * A page with a title bar must have its drag area.
 */
export const cursorJs = (need: string[] = [], inert: string[] = []): string => `(() => {
  const els = [...document.querySelectorAll(${JSON.stringify(POINTER_SELECTOR + ', ' + NOT_ALLOWED_SELECTOR)})];
  const off = e => e.matches(${JSON.stringify(NOT_ALLOWED_SELECTOR)});
  const cur = e => getComputedStyle(e).cursor;
  // R5 (desktop-host.css): a disabled button that carries its reason as a title keeps the default cursor and takes the pointer, so the title shows on hover
  // R7: a reorder grip that is also a button (the character grip, owner N4: role button for the keyboard) shows the grab cursor, the later rule
  const want = e => (off(e) ? (e.matches('.btn.dis[title]') ? 'default' : 'not-allowed') : e.matches(${JSON.stringify(GRAB_SELECTOR)}) ? 'grab' : 'pointer');
  const bad = els.filter(e => cur(e) !== want(e)).map(e => e.className + '=' + cur(e)).slice(0, 5);
  const inert = ${JSON.stringify(inert)}.flatMap(q => [...document.querySelectorAll(q)].map(e => ({ q, e }))).filter(x => cur(x.e) === 'pointer').map(x => x.q).slice(0, 5);
  const missing = ${JSON.stringify(need)}.filter(q => !document.querySelector(q));
  const none = ${JSON.stringify(inert)}.filter(q => !document.querySelector(q));
  const drag = document.querySelector('.tb .drag');
  return { n: els.length, off: els.filter(off).length, bad, inert, missing: missing.concat(none), drag: drag ? cur(drag) : document.querySelector('.tb') ? 'none' : 'n/a', scheme: getComputedStyle(document.documentElement).colorScheme, want: getComputedStyle(document.documentElement).getPropertyValue('--scheme').trim() };
})()`;
export type CursorReport = { n: number; off: number; bad: string[]; inert: string[]; missing: string[]; drag: string; scheme: string; want: string };
export const cursorOk = (r: CursorReport, needDisabled = false): boolean => r.n > 0 && r.bad.length === 0 && r.inert.length === 0 && r.missing.length === 0
  && r.drag !== 'pointer' && r.drag !== 'none' && (r.want === 'dark' || r.want === 'light') && r.scheme === r.want && (!needDisabled || r.off > 0);

/**
 * Window geometry facts of one of the test's own windows. The Electron half is read everywhere; the X11 half (X geometry and
 * `_GTK_FRAME_EXTENTS` of the window's XID, via the read-only xdotool and xprop) only on Linux with both tools, else `x` is undefined.
 */
type WinProbe = {
  scale: number; bounds: Rect; content: Rect; work: Rect; maximized: boolean; view: Rect | undefined; inner: { w: number; h: number } | undefined;
  x: { x: number; y: number; w: number; h: number; ext: number[] | undefined } | undefined;
  /** Why this probe has no X half: not Linux, or the tools are missing (decided once per run). */
  xSkip: string | undefined;
  /** The X half should exist (Linux, both tools) but this probe's xdotool or xprop call failed: counts as "not good", the step retries. */
  xFailed: boolean;
};
const X11_TIMEOUT = 5_000;
/** A window size within 2 px: at a fractional display scale (125 %, 150 %) Windows rounds the window's minimum size (960x600) up by a pixel or two, so the content is 961x601. */
const near = (got: number, want: number): boolean => Math.abs(got - want) <= 2;
const execOut = (cmd: string, args: string[]) => new Promise<string | undefined>(r => execFile(cmd, args, { timeout: X11_TIMEOUT }, (e, out) => r(e ? undefined : String(out))));
/** Decided once per run: platform and tool presence only, never the outcome of a single probe. */
let x11Support: Promise<string | undefined> | undefined;
const x11SkipReason = (): Promise<string | undefined> => x11Support ??= (async () => {
  if (process.platform !== 'linux') return `not Linux (${process.platform})`;
  return (await execOut('xdotool', ['version'])) === undefined || (await execOut('xprop', ['-version'])) === undefined ? 'xdotool or xprop not installed' : undefined;
})();
async function probeWindow(win: BaseWindow, wc: WebContents | undefined, view: WebContentsView | undefined): Promise<WinProbe> {
  const disp = screen.getDisplayMatching(win.getBounds());
  const k = disp.scaleFactor; // the X geometry is in device pixels, Electron's bounds in DIP
  let x: WinProbe['x'];
  const xSkip = await x11SkipReason();
  let xFailed = false;
  if (xSkip === undefined) {
    const buf = win.getNativeWindowHandle();
    const xid = String(buf.length >= 8 ? buf.readBigUInt64LE(0) : buf.readUInt32LE(0));
    const g = await execOut('xdotool', ['getwindowgeometry', '--shell', xid]);
    const prop = await execOut('xprop', ['-id', xid, '_GTK_FRAME_EXTENTS']);
    if (g === undefined || prop === undefined) xFailed = true;
    else {
      const geo = Object.fromEntries(g.split('\n').map(l => l.split('=')).filter(a => a.length === 2).map(([n, v]) => [n, Number(v) / k]));
      const m = /=\s*([\d, -]+)/.exec(prop);
      x = { x: geo.X, y: geo.Y, w: geo.WIDTH, h: geo.HEIGHT, ext: m ? m[1].split(',').map(n => Number(n.trim()) / k) : undefined };
    }
  }
  const inner = wc ? await wc.executeJavaScript('({ w: window.innerWidth, h: window.innerHeight })') as { w: number; h: number } : undefined;
  return { scale: k, bounds: win.getBounds(), content: win.getContentBounds(), work: disp.workArea, maximized: win.isMaximized(), view: view?.getBounds(), inner, x, xSkip, xFailed };
}
const fmtProbe = (label: string, p: WinProbe) => `PROBE ${label} scale=${p.scale} max=${p.maximized} x=${JSON.stringify(p.x)} bounds=${JSON.stringify(p.bounds)} content=${JSON.stringify(p.content)} work=${JSON.stringify(p.work)} view=${JSON.stringify(p.view)} inner=${JSON.stringify(p.inner)}`;

/** A window spot offset onto the primary display's work area: fixed 100,100-style spots fall in the empty corner of a multi-monitor desktop, where the host relocates them. */
const onPrimary = <T extends { x: number; y: number }>(b: T): T => { const wa = screen.getPrimaryDisplay().workArea; return { ...b, x: wa.x + b.x, y: wa.y + b.y }; };
/**
 * UI-geometry: normal, maximise, restore, maximise, restore of one frameless host window. Each step first waits until the state change
 * has landed (isMaximized and, on Linux, the client area equal to the work area, elsewhere each client edge within max(2, tol) px of it; restored: the bounds
 * at the spot), then requires that the page fills the client area exactly (no white band,
 * nothing clipped at the right or bottom) and, maximised, that the window lies inside the work area. On Linux the X window minus its
 * `_GTK_FRAME_EXTENTS` must also equal the window bounds and the page; elsewhere that half is skipped with a logged reason.
 */
async function geometryChecks(check: (name: string, ok: boolean, extra?: string) => void, prefix: string, win: BaseWindow, view: WebContentsView, spot: Rect): Promise<void> {
  const wc = view.webContents;
  const tolFor = (p: WinProbe) => (p.scale === 1 ? 0 : 2); // fractional scale: device pixels round to DIP
  const step = async (label: string, maximized: boolean): Promise<void> => {
    let p: WinProbe | undefined; let why = 'unsettled';
    const good = async (): Promise<boolean> => {
      p = await probeWindow(win, wc, view);
      const tol = tolFor(p);
      const near = (a: number, b: number) => Math.abs(a - b) <= tol;
      const sameRect = (a: Rect, b: Rect) => near(a.width, b.width) && near(a.height, b.height) && near(a.x, b.x) && near(a.y, b.y);
      // Linux: the client area is exactly the work area. Elsewhere (Windows, measured: the invisible frame overhang is in getBounds(), the client is
      // inset 2 px at the bottom, an auto-hide taskbar edge) each client edge must lie within max(2, tol) px of the work area; `inWork` keeps it inside.
      const slack = Math.max(2, tol);
      const edgesNear = (a: Rect, b: Rect, sl = slack) => Math.abs(a.x - b.x) <= sl && Math.abs(a.y - b.y) <= sl
        && Math.abs(a.x + a.width - (b.x + b.width)) <= sl && Math.abs(a.y + a.height - (b.y + b.height)) <= sl;
      // Linux: exact on Xvfb (no panel). On a real desktop Electron's workArea may ignore a shell panel (KDE Plasma under Xwayland: a 36 px strip
      // at the top of the primary display, measured 2026-12-08), so the client area may sit up to 40 px inside the reported work area.
      const maxLanded = process.platform === 'linux' ? (process.env.EVECYNO_HEADLESS === '1' ? sameRect(p.content, p.work) : edgesNear(p.content, p.work, 40)) : edgesNear(p.content, p.work);
      const landed = p.maximized === maximized && (maximized ? maxLanded : sameRect(p.bounds, spot));
      const filled = near(p.inner?.w ?? -99, p.content.width) && near(p.inner?.h ?? -99, p.content.height) && wc.getZoomFactor() === 1
        && !!p.view && near(p.view.width, p.content.width) && near(p.view.height, p.content.height);
      const inWork = p.content.x >= p.work.x - 1 && p.content.y >= p.work.y - 1 && p.content.x + p.content.width <= p.work.x + p.work.width + 1 && p.content.y + p.content.height <= p.work.y + p.work.height + 1;
      let xok = !p.xFailed;
      if (p.x) {
        const e = p.x.ext ?? [0, 0, 0, 0]; // left, right, top, bottom
        const inner = { x: p.x.x + e[0], y: p.x.y + e[2], width: p.x.w - e[0] - e[1], height: p.x.h - e[2] - e[3] };
        xok = sameRect(inner, p.bounds) && near(p.inner?.w ?? -99, inner.width) && near(p.inner?.h ?? -99, inner.height)
          && (!maximized || (inner.x >= p.work.x - 1 && inner.y >= p.work.y - 1 && inner.x + inner.width <= p.work.x + p.work.width + 1 && inner.y + inner.height <= p.work.y + p.work.height + 1));
      }
      why = JSON.stringify({ landed, filled, inWork, xok, xFailed: p.xFailed, bounds: p.bounds, content: p.content, work: p.work, view: p.view });
      return landed && filled && (!maximized || inWork) && xok;
    };
    const ok = await until(5_000, good);
    console.log(fmtProbe(label, p!));
    if (p!.xSkip) console.log(`SKIP ${prefix}-geometry-${label} X11 half: ${p!.xSkip}`);
    check(`${prefix}-geometry-${label}`, ok, why);
  };
  win.setBounds(spot); await step('normal', false);
  win.maximize(); await step('max1', true);
  win.unmaximize(); await step('restore1', false);
  win.maximize(); await step('max2', true);
  win.unmaximize(); await step('restore2', false);
}

export async function runUiShellTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 90_000);
  try {
    // UI-no-remote: every request the host session makes goes to eve-host://app (devtools aside).
    const seen: string[] = [];
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (d, cb) => { seen.push(d.url); cb({}); });

    clearWindowSpots();
    const h = await start({ hidden: false, dirs: [], prompter: allowAll() });
    check('UI-load', await until(15_000, () => loaded(h)));
    const win = h.main();
    check('UI-frameless', !!win && win.getTitle() === 'EVE-Cyno' && JSON.stringify(win.getBounds()) === JSON.stringify(win.getContentBounds())
      && (h.mainWindow.hostView()?.webContents.getURL() ?? '').startsWith('eve-host://app/'));
    // The ES module on eve-host:// really ran: page-main.js fetched window.state through the bridge and set its marker.
    check('UI-module-ran', await until(10_000, () => booted(h)));
    check('UI-legal-foot-home: on Home the FC disclaimer footer is the last child of .win, has the exact text and is visible', await page<boolean>(h, `(() => { const w = document.querySelector('.win'), f = w && w.lastElementChild; return !!f && f.matches('footer.legal-foot[role="contentinfo"]') && document.querySelectorAll('.legal-foot').length === 1 && f.textContent === 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.' && !f.hidden && f.getBoundingClientRect().height > 0 && getComputedStyle(f).display !== 'none' && f.getBoundingClientRect().bottom <= w.getBoundingClientRect().bottom && document.querySelector('.shell').getBoundingClientRect().bottom <= f.getBoundingClientRect().top + 0.5; })()`));
    check('UI-titlebar-markup', await page<boolean>(h, `!!document.querySelector('.win > .tb .tb-b[title="Minimise"]') && !!document.querySelector('.win .rail .ri.host.on')`));

    check('UI-permissions-denied', await page<string>(h, `Notification.requestPermission()`) === 'denied');
    // The status area holds the host's own rows only (no plugin is loaded here): ESI first, drawn from the design's .sti markup.
    check('UI-empty-state-copy', await until(5_000, () => page<boolean>(h, `(() => { const e = document.querySelector('.main .empty'); return !!e && e.querySelector('h2').textContent === 'No plugins installed yet.' && e.querySelector('p').hidden && [...e.querySelectorAll('.btn')].every(b => b.hidden); })()`)));
    // UI-entry-hidden: with no verified index every Marketplace entry point is out of sight: the top bar button, the rail item,
    // the Add plugin tile's twin (the empty Home button, asserted above), the palette's Marketplace row and its "Browse the marketplace" link.
    check('UI-entry-hidden', await page<boolean>(h, `(() => {
      const gone = e => !e || e.hidden || e.getBoundingClientRect().width === 0;
      return gone(document.querySelector('.top .ib[title="Marketplace"]')) && gone(document.querySelector('.rail .ri.host[title="Marketplace"]'));
    })()`));
    await page(h, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true })); true`);
    check('UI-entry-hidden-palette', await until(5_000, () => page<boolean>(h, `(() => {
      const pal = document.querySelector('.pal'); if (!pal) return false;
      const link = pal.querySelector('.pf').lastElementChild;
      return link.hidden && link.getBoundingClientRect().width === 0 && ![...pal.querySelectorAll('.pr')].some(r => /Marketplace/.test(r.textContent));
    })()`)));
    await page(h, `document.querySelector('.pal input').value = 'market'; document.querySelector('.pal input').dispatchEvent(new Event('input', { bubbles: true })); true`);
    await sleep(300);
    check('UI-entry-hidden-palette-search', await page<boolean>(h, `![...document.querySelectorAll('.pal .pr')].some(r => /Marketplace/.test(r.textContent))`));
    await page(h, `document.querySelector('.scrim').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); true`); // closes the palette
    await until(3_000, async () => !(await page<boolean>(h, `!!document.querySelector('.pal')`)));
    const statusRows = `[...document.querySelectorAll('.top .st .sti')].map(e => e.dataset.row + '=' + e.textContent.trim()).join()`;
    const statusOk = await until(5_000, () => page<boolean>(h, `${statusRows} === 'host:esi=ESI ok'`));
    // On failure print the row ids (and the host rows' text); a plugin row shows only its id, never its text.
    check('UI-status-host-only', statusOk, statusOk ? undefined : await page<string>(h, `[...document.querySelectorAll('.top .st .sti')].map(e => e.dataset.row + (e.dataset.row.startsWith('host:') ? '=' + e.textContent.trim() : '')).join(' | ')`));

    // UI-min-size
    win?.setBounds(onPrimary({ x: 100, y: 100, width: 800, height: 500 }));
    check('UI-min-size', await until(5_000, () => { const b = win?.getBounds(); return !!b && Math.abs(b.width - 960) <= 1 && Math.abs(b.height - 600) <= 1; }), JSON.stringify(win?.getBounds())); // +-1 px at a non-integer scale

    // UI-mode
    const stateAt = async (width: number): Promise<WindowState | undefined> => {
      win?.setBounds(onPrimary({ x: 100, y: 100, width, height: 700 }));
      if (!(await until(5_000, () => win?.getContentBounds().width === width))) return undefined;
      return page<WindowState>(h, `window.evecyno.call('window.state', {})`);
    };
    const s1000 = await stateAt(1000), s1280 = await stateAt(1280);
    check('UI-mode', s1000?.mode === 'narrow' && s1280?.mode === 'g3', JSON.stringify([s1000?.mode, s1280?.mode]));
    // The page follows the window width through the bounds-changed push: narrow at 1000, g3 again at 1280 (every run starts wide, so g3 alone proves nothing).
    const pageMode = () => page<string>(h, `document.querySelector('.win').dataset.mode`);
    await stateAt(1000);
    const pageNarrow = await until(5_000, async () => (await pageMode()) === 'narrow');
    await stateAt(1280);
    check('UI-mode-page', pageNarrow && await until(5_000, async () => (await pageMode()) === 'g3'));

    // UI-geometry
    await geometryChecks(check, 'UI', win!, h.mainWindow.hostView()!, onPrimary({ x: 100, y: 100, width: 1280, height: 800 }));

    // UI-controls
    await click(h, '.tb-b[title="Minimise"]');
    check('UI-controls-minimise', await until(5_000, () => !!win?.isMinimized()));
    win?.restore();
    await until(5_000, () => !win?.isMinimized());
    const wasMax = !!win?.isMaximized();
    await click(h, '.tb-b[title="Maximise"]');
    check('UI-controls-maximise', await until(5_000, () => win?.isMaximized() === !wasMax));
    await click(h, '.tb-b[title="Maximise"]');
    await until(5_000, () => win?.isMaximized() === wasMax);
    await click(h, '.tb-b[title="Always on top"]');
    check('UI-controls-pin', await until(5_000, async () => !!win?.isAlwaysOnTop() && await page<boolean>(h, `document.querySelector('.tb-b[title="Always on top"]').classList.contains('on')`)));
    await click(h, '.tb-b[title="Always on top"]');
    check('UI-controls-unpin', await until(5_000, async () => !win?.isAlwaysOnTop() && !(await page<boolean>(h, `document.querySelector('.tb-b[title="Always on top"]').classList.contains('on')`))));

    // window.control with no usable params is a bad request, not an internal error
    const ctl = await page<string>(h, `Promise.all([null, {}, { action: 7 }, { action: 'nope' }].map(p => window.evecyno.call('window.control', p).then(() => 'ok', e => e.code))).then(r => r.join())`);
    check('UI-window-control-bad-params', ctl === 'bad_params,bad_params,bad_params,bad_params', ctl);

    // UI-bounds-persist, then Close with closeToTray: the window goes, the app and its plugin window stay.
    const want = onPrimary({ x: 120, y: 90, width: 1100, height: 700 });
    win?.setBounds(want);
    await until(5_000, () => { const b = win?.getBounds(); return !!b && Math.abs(b.width - want.width) <= 1 && Math.abs(b.height - want.height) <= 1; });
    const before = win?.getBounds();
    await click(h, '.tb-b[title="Close"]');
    check('UI-controls-close', await until(5_000, () => h.main() === undefined) && !h.pluginWin.isDestroyed());
    await h.openMain();
    await until(15_000, () => loaded(h));
    const after = h.main()?.getBounds();
    const near = (a: number | undefined, b: number | undefined) => a !== undefined && b !== undefined && Math.abs(a - b) <= 1;
    check('UI-bounds-persist', !!before && !!after && near(before.x, after.x) && near(before.y, after.y) && near(before.width, after.width) && near(before.height, after.height), JSON.stringify([before, after]));

    const hosts = [...new Set(seen.filter(u => !u.startsWith('devtools:')).map(u => { try { const x = new URL(u); return `${x.protocol}//${x.host}`; } catch { return 'invalid'; } }))];
    check('UI-no-remote', hosts.length > 0 && hosts.every(x => x === 'eve-host://app'), hosts.join(' '));
  } catch (e) { check('UI-run', false, String((e as Error)?.message ?? e).slice(0, 300)); }
  clearTimeout(timer);
  if (failed.length > 0) return done(false, failed.join(', '));
  done(true); // prints TEST_PASS
}

// ---- ui-views: placing a plugin view in the main window ---------------------------------------------------------------------

export const FIXTURE = path.join(__dirname, '..', 'test', 'fixtures', 'plugins', 'dev.evecyno.test.ui');
export const FIXTURE2 = path.join(__dirname, '..', 'test', 'fixtures', 'plugins', 'dev.evecyno.test.ui2');
const SLOT_CSS = 'position:fixed;left:40px;top:100px;right:20px;bottom:20px;border:2px solid transparent;padding:3px;box-sizing:border-box';

export async function runUiViewsTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 120_000);
  try {
    const id = 'dev.evecyno.test.ui';
    const id2 = 'dev.evecyno.test.ui2';
    const dst = copyPlugin(FIXTURE, id);
    const dst2 = copyPlugin(FIXTURE2, id2);
    // Only this step's copy of ui2 declares a setting (UI-palette-plugin-settings); the fixture itself stays without settings (ui-plugins UI-pf-none).
    const mf2 = path.join(dst2, 'plugin.json');
    const m2 = JSON.parse(fs.readFileSync(mf2, 'utf8'));
    m2.contributes.settings = { type: 'object', title: 'Fixture UI two', properties: { snapGap: { type: 'integer', title: 'Snap gap of two', default: 4, minimum: 0, maximum: 20 } } };
    fs.writeFileSync(mf2, JSON.stringify(m2, null, 2));
    const opened: string[] = []; // the browser is never started: the launch is a stub that records the address
    clearWindowSpots();
    const h = await start({ hidden: false, dirs: [path.dirname(dst), path.dirname(dst2)], prompter: allowAll(), openExternal: async u => { opened.push(u); } });
    const host = h.host;
    check('UI-load', await until(15_000, () => loaded(h)));
    const states: ViewState[] = [];
    host.onView(e => { if (e.pluginId === id) states.push(e.state); });
    let chords = 0;
    host.onHostChord((pid, chord) => { if (pid === id && chord === 'Ctrl+K') chords++; });
    await page(h, `window.__vs = []; window.evecyno.on('view.state', d => window.__vs.push(d)); true`);

    await host.registry.activate(id);
    check('UI-ready', await until(10_000, () => host.isReady(id)));
    const view = host.viewOf(id)!;
    check('UI-parked', h.pluginWin.contentView.children.includes(view) && !host.isViewShown(id));
    let loads = 0;
    view.webContents.on('did-finish-load', () => { loads++; });

    // The real code path: slot.js's watchSlot on a test-only element in `.main`, reporting through view.slot.
    const attach = () => page<boolean>(h, `(async () => {
      const el = document.createElement('div'); el.id = 'tslot'; el.style.cssText = ${JSON.stringify(SLOT_CSS)};
      document.body.appendChild(el);
      const m = await import('./js/slot.js');
      window.__unwatch = m.watchSlot(el, ${JSON.stringify(id)});
      return true;
    })()`);
    const wantBounds = () => page<{ x: number; y: number; width: number; height: number }>(h, `(() => {
      const r = document.getElementById('tslot').getBoundingClientRect();
      return { left: r.left + 2, top: r.top + 2, right: r.right - 2, bottom: r.bottom - 2 };
    })()`).then(r => slotBounds(r as unknown as { left: number; top: number; right: number; bottom: number }));
    const boundsMatch = async () => { const w = await wantBounds(); return JSON.stringify(view.getBounds()) === JSON.stringify(w); };

    await attach();
    const main = h.main()!;
    check('UI-place-bounds', await until(5_000, boundsMatch) && main.contentView.children.indexOf(view) > main.contentView.children.indexOf(h.mainWindow.hostView()!), JSON.stringify(view.getBounds()));
    check('UI-shown', host.isViewShown(id));
    // The slot follows a resize through the page's ResizeObserver and resize event, which a page delivers in a rendered frame only (framesRunning).
    const placeDetail = async () => JSON.stringify({ view: view.getBounds(), want: await wantBounds(), ...await frameState(h) });
    await framesRunning(h, 'UI-place-resize');
    const placed0 = JSON.stringify(view.getBounds());
    main.setSize(1200, 780);
    // the view moved with the slot: a page that never took the new size would leave both at the first slot and match vacuously
    const resized = await until(1_000, async () => (await boundsMatch()) && view.getBounds().width > 1000 && JSON.stringify(view.getBounds()) !== placed0);
    check('UI-place-resize', resized, resized ? JSON.stringify(view.getBounds()) : await placeDetail());

    // UI-hide-keeps-state
    await host.evalIn(id, 'window.__n = 7');
    loads = 0;
    host.setViewVisible(id, false);
    const hiddenOk = !host.isViewShown(id) && (await host.capture(id)) === null;
    host.setViewVisible(id, true);
    check('UI-hide-keeps-state', hiddenOk && host.isViewShown(id) && (await host.evalIn(id, 'window.__n')) === 7 && loads === 0);

    // A hidden view stays hidden when the slot changes (host popups hide it; a resize must not put it back over the popup)
    host.setViewVisible(id, false);
    await framesRunning(h, 'UI-hidden-stays-hidden');
    const before = view.getBounds();
    main.setSize(1100, 740);
    await until(1_000, async () => JSON.stringify(view.getBounds()) !== JSON.stringify(before) && (await boundsMatch()));
    const stayed = !host.isViewShown(id) && JSON.stringify(view.getBounds()) !== JSON.stringify(before);
    check('UI-hidden-stays-hidden', stayed, stayed ? JSON.stringify(view.getBounds()) : await placeDetail());
    host.setViewVisible(id, true);

    // capture
    let shot: string | null = null;
    for (let i = 0; i < 5 && shot === null; i++) { shot = await host.capture(id); if (shot === null) await sleep(200); }
    check('UI-capture', !!shot && shot.startsWith('data:image/png;base64,'));

    // Palette chord
    await host.evalIn(id, 'window.__keys.length = 0; true');
    host.inputIn(id, { type: 'keyDown', keyCode: 'k', modifiers: ['control'] });
    host.inputIn(id, { type: 'keyDown', keyCode: 'j', modifiers: ['control'] });
    host.inputIn(id, { type: 'keyDown', keyCode: 'k', modifiers: ['control', 'shift'] });
    await until(3_000, async () => ((await host.evalIn(id, 'window.__keys.length')) as number) >= 2);
    const keys = (await host.evalIn(id, 'window.__keys.map(k => (k.shift ? "shift+" : "") + k.key.toLowerCase())')) as string[];
    check('UI-chord-swallowed', chords === 1 && keys.length === 2 && keys.includes('j') && keys.includes('shift+k'), JSON.stringify([chords, keys]));

    // UI-visible-not-suspended: a shown plugin is no idle candidate and no memory victim
    let t = 1_000;
    const tracker = new IdleTracker(() => t);
    tracker.touch(id);
    t += 31 * 60_000;
    const tick = host.idleTick(tracker, 0.05); // the real tick body: idle for 31 min and low memory, but the view is shown
    check('UI-visible-not-suspended', tick.idle.length === 0 && tick.pressure === 0 && host.isReady(id), JSON.stringify(tick));

    // UI-close-keeps-views
    const win0 = h.main()!;
    await click(h, '.tb-b[title="Close"]');
    check('UI-close-keeps-views', await until(5_000, () => h.main() === undefined) && host.isReady(id) && h.pluginWin.contentView.children.includes(view)
      && (await host.evalIn(id, 'window.__n')) === 7 && !host.isViewShown(id) && win0.isDestroyed() && !view.webContents.isDestroyed());
    await h.openMain();
    await until(15_000, () => loaded(h));
    await page(h, `window.__vs = []; window.evecyno.on('view.state', d => window.__vs.push(d)); true`);
    await attach();
    check('UI-reopen-places', await until(5_000, boundsMatch) && h.main()!.contentView.children.includes(view) && host.isViewShown(id) && loads === 0);

    // UI-view-events: three automatic restarts, then `crashed` sticks; restart() brings it back, still placed
    states.length = 0;
    const crashIt = () => crashPlugin(host, id, states);
    const settled = (last: ViewState, n: number) => until(15_000, () => states.filter(s => s === last).length >= n && states[states.length - 1] === 'ready' && host.isReady(id));
    for (let i = 1; i <= 3; i++) { await crashIt(); await settled('ready', i); }
    const seq = states.join(',');
    check('UI-view-events', seq === 'crashed,restarting,ready,crashed,restarting,ready,crashed,restarting,ready', seq);
    states.length = 0;
    await crashIt();
    await sleep(1_500);
    check('UI-crash-limit', states.join(',') === 'crashed' && !host.isReady(id), states.join(','));
    await host.restart(id);
    check('UI-restart-ready', await until(10_000, () => host.isReady(id)) && states[states.length - 1] === 'ready');
    check('UI-placement-survives', await until(5_000, async () => JSON.stringify(host.viewOf(id)!.getBounds()) === JSON.stringify(await wantBounds())) && host.isViewShown(id));
    const vs = await page<{ pluginId: string; state: string }[]>(h, 'window.__vs');
    check('UI-view-state-event', vs.some(e => e.pluginId === id && e.state === 'crashed') && vs.some(e => e.pluginId === id && e.state === 'ready'));

    // Hidden under memory pressure: suspended; a slot report with null parks it
    host.setViewVisible(id, false);
    states.length = 0;
    const calm = host.suspendUnderPressure(0.2), low = host.suspendUnderPressure(0.05);
    check('UI-pressure-suspends-hidden', calm === 0 && low === 1 && states.join(',') === 'suspended' && !host.isReady(id), JSON.stringify([calm, low, states]));
    // The idle path on the same tick: hidden and idle for 31 min suspends with the single event `suspended`
    await host.restart(id);
    await until(10_000, () => host.isReady(id));
    states.length = 0;
    const t2 = new IdleTracker(() => t);
    t2.touch(id);
    t += 31 * 60_000;
    const hiddenTick = host.idleTick(t2, 0.5);
    check('UI-idle-suspends-hidden', hiddenTick.idle.length === 1 && states.join(',') === 'suspended' && !host.isReady(id), JSON.stringify([hiddenTick, states]));
    await page(h, 'window.__unwatch(); document.getElementById("tslot").remove(); true');

    await homeChecks(h, check, { id, id2, opened });
    await layerChecks(h, check, { id, id2 });

    // A host page whose renderer died is loaded again; its view is placed again when the plugin is opened
    const hwc = h.mainWindow.hostView()!.webContents;
    const osPid = hwc.getOSProcessId();
    check('UI-host-crash-seen', await crashRenderer(hwc).then(() => true, () => false));
    check('UI-host-crash-reloaded', await until(15_000, async () => loaded(h) && await booted(h)) && h.mainWindow.hostView()!.webContents.getOSProcessId() !== osPid);
    await page(h, `document.querySelector('.tile[data-id="${id}"]').click(); true`);
    check('UI-host-crash-views-placed', await until(10_000, async () => host.isViewShown(id) && host.placedWindow(id) === h.main() && (await page<boolean>(h, `!!document.querySelector('.fh')`))));
  } catch (e) { check('UI-run', false, String((e as Error)?.message ?? e).slice(0, 300)); }
  clearTimeout(timer);
  if (failed.length > 0) return done(false, failed.join(', '));
  done(true); // prints TEST_PASS
}

// crashRenderer kills the renderer process when forcefullyCrashRenderer was not delivered (docs/platform-notes.md).
export async function crashPlugin(host: PluginHost, id: string, states: ViewState[]): Promise<void> {
  const n = states.filter(x => x === 'crashed').length;
  await host.crash(id).catch(() => undefined);
  await until(5_000, () => states.filter(x => x === 'crashed').length > n);
}

// ---- the home grid, the rail and the full view -------------------------------------------------------------------------------

async function homeChecks(h: ProductHandle, check: (name: string, ok: boolean, extra?: string) => void, o: { id: string; id2: string; opened: string[] }): Promise<void> {
  const { id, id2, opened } = o;
  const host = h.host;
  const win = h.main()!;
  const states: ViewState[] = [];
  host.onView(e => { if (e.pluginId === id) states.push(e.state); });
  let lastSet = 0;
  const setSummary = (p: { title?: string; lines?: string[]; severity?: string; badge?: string }) => { host.contributions.setSummary(id, p); lastSet = Date.now(); };
  const settle = () => sleep(Math.max(0, lastSet + 2_100 - Date.now())); // the tile applies one update per 2 s
  const tile = (pid: string, sel = '') => `document.querySelector('.tile[data-id="${pid}"]${sel ? ' ' + sel : ''}')`;
  const order = () => page<string[]>(h, `[...document.querySelectorAll('.tile[data-id]')].map(t => t.dataset.id)`);
  const label = (sel: string) => page<string | null>(h, `(document.querySelector(${JSON.stringify(sel)})?.textContent ?? '').trim() || null`);
  const w = async (width: number): Promise<boolean> => {
    win.setBounds(onPrimary({ x: 100, y: 100, width, height: 740 }));
    return until(5_000, () => win.getContentBounds().width === width);
  };

  const pageErrors: string[] = [];
  h.mainWindow.hostView()!.webContents.on('console-message', (_e: unknown, ...a: unknown[]) => { if (JSON.stringify(a).includes('render failed')) pageErrors.push('x'); });
  host.prefs.setOrder([]); // the test profile outlives a run: start from the default order
  host.tiles.forget(id); // ... and from no summaries (tiles.json outlives it too)
  host.tiles.forget(id2);
  await w(1280);
  await host.restart(id);
  await until(10_000, () => host.isReady(id));
  check('UI-home-two-tiles', await until(5_000, async () => (await order()).length === 2), JSON.stringify(await order()));
  { const r = await page<CursorReport>(h, cursorJs()); check('UI-cursor', cursorOk(r), JSON.stringify(r)); }

  // A plugin with a quick action and no summary: a normal tile without rows, and the action button (a once-throwing render left the grid blank)
  check('UI-tile-no-summary', await until(3_000, () => page<boolean>(h, `(() => { const t = ${tile(id)}; return !!t && !t.querySelector('.tl, .skel') && !!t.querySelector('.tt')?.textContent.trim() && t.querySelector('.qa')?.textContent.trim() === 'Ping'; })()`)),
    await page<string>(h, `${tile(id)}?.outerHTML.slice(0, 500) ?? 'none'`));
  // The skeleton tile only while the first start runs (a stopped plugin without a summary shows the normal tile)
  check('UI-tile-first-start', await page<boolean>(h, `import('./js/home.js').then(m => {
    const it = { id: 'x.y', name: 'X', version: '1', colorClass: 'c-fit', icon: 'layers', quickAction: 'Go', popped: false, permCount: 0 };
    const starting = m.buildTile({ ...it, state: 'starting' }, { open() {} }), stopped = m.buildTile({ ...it, state: 'stopped' }, { open() {} });
    return !!starting.querySelector('.skel') && starting.querySelector('.qa')?.textContent.trim() === 'Go' && !stopped.querySelector('.skel') && stopped.querySelector('.qa')?.textContent.trim() === 'Go';
  })`));

  // UI-home-tiles
  setSummary({ title: 'Hostile x3', lines: ['1DQ1-A, 4 Loki', 'Watching Delve'], severity: 'alert', badge: '3 alerts' });
  await settle();
  check('UI-home-order', JSON.stringify(await order()) === JSON.stringify([id, id2]), JSON.stringify(await order()));
  const classes = await page<string[]>(h, `[...document.querySelectorAll('.tile[data-id]')].map(t => t.className)`);
  check('UI-home-colors', classes[0].split(' ').includes('c-intel') && classes[1].split(' ').includes(paletteClass({ id: id2 })), JSON.stringify(classes));
  check('UI-home-summary', await label(`.tile[data-id="${id}"] .tt`) === 'Hostile x3'
    && await page<number>(h, `${tile(id, '.tl')}.children.length`) === 2
    && await label(`.tile[data-id="${id}"] .bdg`) === '3 alerts' && classes[0].split(' ').includes('alert'), await page<string>(h, `${tile(id)}?.outerHTML.slice(0, 600) ?? 'none'`));
  check('UI-home-quick-label', await label(`.tile[data-id="${id}"] .qa`) === 'Ping');
  await host.evalIn(id, 'window.__events.length = 0; true');
  await page(h, `${tile(id, '.qa')}.click(); true`);
  check('UI-home-quick-runs', await until(5_000, async () => ((await host.evalIn(id, 'window.__events.map(e => e.event + " " + e.data.id)')) as string[]).includes('command ui.ping')));
  check('UI-home-head', await label('.ph .meta span') === '2 enabled' && await label('.ph .tag.bad') === '1 alert');
  check('UI-rail-items', JSON.stringify(await page(h, `[...document.querySelectorAll('.rail .ri:not(.host)')].map(r => r.dataset.id)`)) === JSON.stringify([id, id2])
    && await page<boolean>(h, `!!document.querySelector('.rail .ri.c-intel .pip.alert') && document.querySelector('.rail .ri.host.on').title === 'Home'`));

  // UI-tile-states: disabled, crashed
  await host.registry.setEnabled(id2, false);
  check('UI-tile-disabled', await until(5_000, async () => await page<boolean>(h, `!!${tile(id2)}?.classList.contains('dis')`)) && await label(`.tile[data-id="${id2}"] .sbox .btn`) === 'Enable');
  { const r = await page<CursorReport>(h, cursorJs([], ['.tile.dis'])); check('UI-cursor-disabled-tile', cursorOk(r), JSON.stringify(r)); }
  check('UI-rail-hides-disabled', await page<boolean>(h, `!document.querySelector('.rail .ri[data-id="${id2}"]')`));
  await page(h, `${tile(id2)}.click(); true`); // a disabled tile does nothing
  await sleep(200);
  check('UI-disabled-click-nothing', await page<boolean>(h, `!document.querySelector('.fh')`));
  await pageG(h, `${tile(id2, '.sbox .btn')}.click(); true`); // Enable asks for a user gesture 
  check('UI-tile-enable', await until(5_000, async () => await page<boolean>(h, `!${tile(id2)}?.classList.contains('dis')`)) && host.registry.state(id2) !== 'disabled');

  for (let i = 1; i <= 3; i++) {
    await crashPlugin(host, id, states);
    await until(15_000, () => states[states.length - 1] === 'ready' && host.isReady(id));
  }
  await crashPlugin(host, id, states);
  check('UI-tile-crashed', await until(8_000, async () => await label(`.tile[data-id="${id}"] .sbox.bad .btn`) === 'Restart') && await page<boolean>(h, `!!document.querySelector('.rail .ri[data-id="${id}"] .pip.crashed')`));

  // The crashed tile opens a view with the crash panel: Restart and the Discord link (the browser launch is the stub).
  await page(h, `${tile(id)}.click(); true`);
  check('UI-crashed-panel', await until(5_000, async () => await label('.hp.bad .hp-t') === 'Fixture UI stopped')
    && await page<boolean>(h, `[...document.querySelectorAll('.hp.bad .hp-b .btn')].map(b => b.textContent.trim()).join('|') === 'Restart|Report on Discord'`));
  await page(h, `[...document.querySelectorAll('.hp.bad .hp-b .btn')][1].click(); true`);
  check('UI-report-discord', await until(5_000, () => opened.length === 1) && opened[0] === DISCORD_URL, JSON.stringify(opened));
  await sleep(1_800); // opening a crashed view must not restart it: only the user's Restart does
  check('UI-crashed-stays', !host.isReady(id) && await page<boolean>(h, `!!document.querySelector('.hp.bad')`));
  await page(h, `[...document.querySelectorAll('.hp.bad .hp-b .btn')][0].click(); true`);
  check('UI-panel-restart', await until(15_000, () => host.isReady(id)) && await until(5_000, async () => await page<boolean>(h, `!document.querySelector('.hp') && document.querySelector('.pv').children.length === 0`)));

  // UI-open-view: the view sits at the .pv rect; the rail item is on; Back parks the view
  const pvRect = () => page<{ left: number; top: number; right: number; bottom: number }>(h, `(() => {
    const pv = document.querySelector('.pv'), r = pv.getBoundingClientRect(), cs = getComputedStyle(pv);
    return { left: r.left + parseFloat(cs.borderLeftWidth), top: r.top + parseFloat(cs.borderTopWidth), right: r.right - parseFloat(cs.borderRightWidth), bottom: r.bottom - parseFloat(cs.borderBottomWidth) };
  })()`).then(slotBounds);
  const matches = async () => JSON.stringify(host.viewOf(id)!.getBounds()) === JSON.stringify(await pvRect());
  check('UI-open-view', await until(5_000, async () => host.isViewShown(id) && await matches())
    && await label('.fh .pname') === 'Fixture UI' && (await label('.fh .psub'))?.startsWith('v0.0.1') === true && await label('.fh .perm') === '1 permission',
    JSON.stringify(host.viewOf(id)?.getBounds()));
  check('UI-open-rail-on', await page<boolean>(h, `!!document.querySelector('.rail .ri.c-intel.on[data-id="${id}"]') && !document.querySelector('.rail .ri.host.on')`));
  check('UI-view-above-host', h.main()!.contentView.children.indexOf(host.viewOf(id)!) > h.main()!.contentView.children.indexOf(h.mainWindow.hostView()!));
  win.setSize(1200, 780);
  check('UI-open-resize', await until(2_000, matches));
  await page(h, `document.querySelector('.fh .btn').click(); true`);
  check('UI-back-hides-view', await until(5_000, async () => !host.isViewShown(id) && await page<boolean>(h, `!!document.querySelector('.tiles') && !document.querySelector('.fh')`))
    && h.pluginWin.contentView.children.includes(host.viewOf(id)!) && host.isReady(id));

  // A lazy plugin opens with the loading panel until its page is up.
  await page(h, `window.__hp = false; new MutationObserver(() => { if (document.querySelector('.hp')) window.__hp = true; }).observe(document.body, { childList: true, subtree: true }); true`);
  const stopped = host.registry.state(id2) === 'stopped';
  await page(h, `${tile(id2)}.click(); true`);
  check('UI-loading-panel', stopped && await until(15_000, () => host.isReady(id2)) && await page<boolean>(h, 'window.__hp === true'));
  check('UI-lazy-view-live', await until(5_000, async () => host.isViewShown(id2) && await page<boolean>(h, `!document.querySelector('.hp') && !!document.querySelector('.rail .ri.on[data-id="${id2}"]')`)));
  await page(h, `document.querySelector('.rail .ri.host[title="Home"]').click(); true`);
  check('UI-rail-home', await until(5_000, async () => !host.isViewShown(id2) && await page<boolean>(h, `!!document.querySelector('.tiles') && !!document.querySelector('.rail .ri.host.on')`)));

  // Context changes: an unrelated update keeps the tile nodes; a flood of setContext leaves tiles clickable; the header shows the context
  await page(h, `document.querySelectorAll('.tile[data-id]').forEach(t => { t.__mark = 1; }); true`);
  host.contributions.setContext(id, 'ctx-one');
  await sleep(500);
  check('UI-tile-identity', await page<boolean>(h, `[...document.querySelectorAll('.tile[data-id]')].length === 2 && [...document.querySelectorAll('.tile[data-id]')].every(t => t.__mark === 1)`));
  const flood = (async () => { for (let i = 0; i < 100; i++) { host.contributions.setContext(id, `c${i}`); await sleep(10); } })();
  await sleep(300);
  await page(h, `${tile(id)}.click(); true`);
  check('UI-click-during-context-flood', await until(3_000, async () => await label('.fh .pname') === 'Fixture UI'));
  await flood;
  await sleep(2_300);
  check('UI-context-header', await label('.fh .psub') === 'v0.0.1 \u00b7 c99', String(await label('.fh .psub')));
  await page(h, `document.querySelector('.fh .btn').click(); true`);
  await until(3_000, async () => await page<boolean>(h, `!!document.querySelector('.tiles')`));

  // Calls with bad arguments are refused with a code
  const code = (m: string, p: unknown) => page<string>(h, `window.evecyno.call(${JSON.stringify(m)}, ${JSON.stringify(p)}).then(() => 'ok', e => e.code)`);
  check('UI-ipc-refuses', await code('plugin.open', { id: 'dev.nope' }) === 'not_found' && await code('plugin.open', { id: 5 }) === 'bad_params'
    && await code('home.reorder', { ids: [id, 'dev.nope'] }) === 'bad_params' && await code('home.reorder', { ids: [id, 7] }) === 'bad_params'
    && await code('plugin.enable', { id, on: 'yes' }) === 'bad_params' && await code('plugin.quick', { id: 'dev.nope' }) === 'not_found');

  // The tile age: "now" right after the update, the other forms from the page's own formatter
  check('UI-asof-format', await label(`.tile[data-id="${id}"] .asof`) === 'now' && await page<boolean>(h, `import('./js/time.js').then(m => {
    const t = Date.parse('2026-10-19T12:00:00Z'), at = ms => m.relTime('2026-10-19T12:00:00Z', t + ms);
    return at(0) === 'now' && at(59_000) === 'now' && at(60_000) === '1 min ago' && at(59 * 60_000) === '59 min ago' && at(60 * 60_000) === '1 h ago'
      && at(23 * 3_600_000) === '23 h ago' && at(48 * 3_600_000) === '2 d ago' && at(-5_000) === 'now' && m.relTime('x', t) === '';
  })`));

  // UI-tile-flood: 200 updates; the newest wins within 2.5 s of the last one and the page stays responsive
  await settle();
  await page(h, `window.__gap = 0; (() => { let last = performance.now(); const loop = () => { const n = performance.now(); window.__gap = Math.max(window.__gap, n - last); last = n; requestAnimationFrame(loop); }; requestAnimationFrame(loop); })(); true`);
  for (let i = 0; i < 200; i++) { setSummary({ title: `v${i}`, lines: [`n${i}`] }); await sleep(5); }
  let t0 = lastSet; // timed from the last update (the loop itself takes ~3 s with a 15.6 ms timer tick on Windows)
  const done199 = await until(4_000, async () => await label(`.tile[data-id="${id}"] .tt`) === 'v199');
  const took = Date.now() - t0;
  // worst phase: an update right after an apply waits a whole 2 s window
  setSummary({ title: 'vEnd', lines: ['n'] }); t0 = lastSet;
  const doneEnd = await until(2_400, async () => await label(`.tile[data-id="${id}"] .tt`) === 'vEnd');
  const tookEnd = Date.now() - t0;
  check('UI-tile-flood', done199 && took < 2_500 && doneEnd && tookEnd < 2_500, `${took} ms, worst phase ${tookEnd} ms`);
  const gap = await page<number>(h, 'window.__gap');
  check('UI-tile-flood-responsive', gap < 100, `${Math.round(gap)} ms`);

  // UI-text-only: markup in a summary is text
  await settle();
  setSummary({ title: '<b>x</b>', lines: ['<i>y</i>'] });
  check('UI-text-only', await until(4_000, async () => await label(`.tile[data-id="${id}"] .tt`) === '<b>x</b>')
    && await page<boolean>(h, `!${tile(id)}.querySelector('b, i') && ${tile(id)}.querySelector('.tl li').textContent === '<i>y</i>'`));

  // UI-reorder: drag ui2 by its grip before ui (real mouse); plugin-prefs.json and a reloaded page agree
  {
    const g = await centerOf(h, `.tile[data-id="${id2}"] .tgrip`);
    const left = await page<{ x: number; y: number }>(h, `(() => { const r = document.querySelector('.tile[data-id="${id}"]').getBoundingClientRect(); return { x: r.left + 8, y: r.top + r.height / 2 }; })()`);
    if (g) { await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y); await mouse.glide(h, g.x, g.y, left.x, left.y); await mouse.up(h, left.x, left.y); }
  }
  const prefsFile = path.join(app.getPath('userData'), 'plugin-prefs.json');
  const savedOrder = (): string => { try { return JSON.stringify((JSON.parse(fs.readFileSync(prefsFile, 'utf8')) as { order: string[] }).order); } catch { return ''; } };
  check('UI-reorder-saved', await until(5_000, () => savedOrder() === JSON.stringify([id2, id])), savedOrder());
  check('UI-reorder-page', await until(5_000, async () => JSON.stringify(await order()) === JSON.stringify([id2, id])));
  const wc = h.mainWindow.hostView()!.webContents;
  const reloaded = new Promise<void>(r => wc.once('did-finish-load', () => r()));
  wc.reload();
  await reloaded;
  check('UI-reorder-reload', await until(10_000, async () => (await booted(h)) && JSON.stringify(await order()) === JSON.stringify([id2, id])), JSON.stringify(await order()));

  // UI-narrow: below 1200 two columns and the compact header
  check('UI-narrow', await w(1000) && await until(5_000, async () => await page<boolean>(h, `!!document.querySelector('.tiles.g2.cmp') && !!document.querySelector('.ph.c') && !document.querySelector('.ph .hint')`)));
  check('UI-no-render-errors', pageErrors.length === 0, String(pageErrors.length));
  check('UI-wide', await w(1280) && await until(5_000, async () => await page<boolean>(h, `!!document.querySelector('.tiles.g3') && !document.querySelector('.ph.c') && !!document.querySelector('.ph .hint')`)));
}

// ---- the host layer, the menus and the palette ----------------------------------------------------------------------------------

async function layerChecks(h: ProductHandle, check: (name: string, ok: boolean, extra?: string) => void, o: { id: string; id2: string }): Promise<void> {
  const { id, id2 } = o;
  const host = h.host;
  const wc = () => h.mainWindow.hostView()!.webContents;
  /** A real key press in the host page. */
  const press = (keyCode: string, modifiers: ('control' | 'shift')[] = []) => {
    wc().focus();
    wc().sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    wc().sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  };
  const exists = (sel: string) => page<boolean>(h, `!!document.querySelector(${JSON.stringify(sel)})`);
  const gone = (sel: string) => page<boolean>(h, `!document.querySelector(${JSON.stringify(sel)})`);
  const tile = (pid: string) => `document.querySelector('.tile[data-id="${pid}"]')`;
  const states: ViewState[] = [];
  host.onView(e => { if (e.pluginId === id) states.push(e.state); });
  h.main()!.setBounds(onPrimary({ x: 100, y: 100, width: 1280, height: 740 }));
  if (!host.isReady(id)) { await host.restart(id); await until(10_000, () => host.isReady(id)); }
  const openView = async () => {
    await click(h, '.rail .ri.host[title="Home"]');
    await until(3_000, () => exists('.tiles'));
    await page(h, `${tile(id)}.click(); true`);
    return until(5_000, async () => host.isViewShown(id) && await exists('.fh'));
  };
  const layered = () => until(5_000, async () => !host.isViewShown(id) && await exists('.pv > img[data-repo-only="true"]'));
  const unlayered = () => until(5_000, async () => host.isViewShown(id) && await gone('.pv > img'));
  const setQuery = (q: string) => page(h, `(() => { const i = document.querySelector('.pal input'); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const selTitle = () => page<string | null>(h, `document.querySelector('.pal .pr.sel b')?.textContent ?? null`);

  check('UI-layer-open-view', await openView());
  // The FC disclaimer footer is hidden while a plugin full view is open (the plugin shows its own) and back on Home
  check('UI-legal-foot-full-view-hidden', await page<boolean>(h, `(() => { const f = document.querySelector('.legal-foot'); return !!f && f.hidden && getComputedStyle(f).display === 'none' && f.getBoundingClientRect().height === 0; })()`));
  // UI-slot-<w>x<h>-t<text>: the plugin page's real CSS viewport in the full view, against the shared table FULL_VIEW_SLOTS (testslots.ts)
  {
    const mw = h.main()!, oldSize = mw.getContentSize(), oldText = textZoom.get();
    const pvDip = () => page<{ left: number; top: number; right: number; bottom: number }>(h, `(() => {
      const pv = document.querySelector('.pv'), r = pv.getBoundingClientRect(), cs = getComputedStyle(pv);
      return { left: r.left + parseFloat(cs.borderLeftWidth), top: r.top + parseFloat(cs.borderTopWidth), right: r.right - parseFloat(cs.borderRightWidth), bottom: r.bottom - parseFloat(cs.borderBottomWidth) };
    })()`).then(r => { const f = textZoom.factor(); return slotBounds({ left: r.left * f, top: r.top * f, right: r.right * f, bottom: r.bottom * f }); });
    const at = async () => JSON.stringify(host.viewOf(id)!.getBounds()) === JSON.stringify(await pvDip());
    const railIsOpen = () => page<boolean>(h, `document.querySelector('.rail').classList.contains('open')`);
    const setRail = async (open: boolean) => { if (await railIsOpen() !== open) await click(h, '.rail .ri.rail-toggle'); await until(5_000, async () => (await railIsOpen()) === open); };
    try {
      for (const s of FULL_VIEW_SLOTS) {
        const name = `UI-slot-${slotName(s)}`;
        textZoom.set(s.text as TextSize);
        mw.setContentSize(s.win[0], s.win[1]);
        await setRail(s.rail === true);
        const settled = await until(8_000, async () => host.isViewShown(id) && await at());
        await sleep(500);
        const pv = await page<{ w: number; h: number }>(h, `(() => { const r = document.querySelector('.pv').getBoundingClientRect(); return { w: r.width, h: r.height }; })()`);
        const dip = host.viewOf(id)!.getBounds();
        const inner = JSON.parse(String(await host.evalIn(id, 'JSON.stringify([innerWidth, innerHeight])'))) as [number, number];
        console.log(`INFO ${name}: window content=${JSON.stringify(mw.getContentSize())} .pv css=${pv.w.toFixed(1)}x${pv.h.toFixed(1)} view dip=${dip.width}x${dip.height} plugin viewport=${inner[0]}x${inner[1]} table=${s.css[0]}x${s.css[1]}`);
        check(name, settled && Math.abs(inner[0] - s.css[0]) <= SLOT_TOLERANCE && Math.abs(inner[1] - s.css[1]) <= SLOT_TOLERANCE, `${inner[0]}x${inner[1]} want ${s.css[0]}x${s.css[1]}`);
      }
    } finally { await setRail(false); textZoom.set(oldText); mw.setContentSize(oldSize[0], oldSize[1]); await until(5_000, at); }
  }
  await click(h, '.rail .ri.host[title="Home"]');
  check('UI-legal-foot-home-after-view', await until(3_000, () => page<boolean>(h, `(() => { const w = document.querySelector('.win'), f = w && w.lastElementChild; return !!f && f.matches('footer.legal-foot[role="contentinfo"]') && document.querySelectorAll('.legal-foot').length === 1 && f.textContent === 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.' && !f.hidden && f.getBoundingClientRect().height > 0; })()`)));
  await openView();

  // UI-menu-over-view: the header menu hides the live view, shows its snapshot in .pv, and lies within the window; Reload closes it
  await click(h, '.fh .ib[title="Menu"]');
  const over = await layered() && await until(3_000, () => exists('.menu')); // the menu is appended just after the layer rose
  const geo = await page<{ inside: boolean; snap: boolean; items: string }>(h, `(() => {
    const r = document.querySelector('.menu').getBoundingClientRect(), img = document.querySelector('.pv > img');
    return { inside: r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
      snap: img.src.startsWith('data:image/png') && !img.className, items: [...document.querySelectorAll('.menu .mi')].filter(m => !m.hidden).map(m => m.textContent.trim()).join('|') };
  })()`);
  check('UI-menu-over-view', over && geo.inside && geo.snap && geo.items === 'Plugin settings|Permissions|Reload|Disable', JSON.stringify(geo));
  { const r = await page<CursorReport>(h, cursorJs(['.menu .mi'])); check('UI-cursor-menu', cursorOk(r), JSON.stringify(r)); }
  states.length = 0;
  await click(h, '.menu .mi[data-act="reload"]');
  check('UI-menu-reload', await until(3_000, () => gone('.menu')) && await until(15_000, () => states.includes('ready') && host.isViewShown(id)) && await unlayered(), states.join());

  // A layered view still counts as shown: neither idle nor memory suspension takes the plugin the user is looking at
  await click(h, '.fh .ib[title="Menu"]');
  const lay2 = await layered();
  await host.registry.suspend(id2); // the other fixture is a legitimate victim of the pressure check: park it first
  let t = 1_000;
  const tracker = new IdleTracker(() => t);
  tracker.touch(id);
  t += 31 * 60_000;
  const tick = host.idleTick(tracker, 0.05);
  check('UI-layered-not-suspended', lay2 && tick.idle.length === 0 && tick.pressure === 0 && host.isReady(id), JSON.stringify(tick));
  // UI-escape-closes (header menu): the menu goes, the layer lowers, focus returns to the opener
  press('Escape');
  check('UI-escape-closes', await until(3_000, () => gone('.menu')) && await unlayered()
    && await page<boolean>(h, `document.activeElement === document.querySelector('.fh .ib[title="Menu"]')`));

  // UI-layer-refcount: badge list, then the palette over it; closing the palette keeps the view hidden, closing the list shows it
  await click(h, '.fh .perm');
  const listed = await layered() && await until(3_000, () => exists('.menu.pop2'));
  check('UI-badge-list', listed && (await page<string>(h, `document.querySelector('.menu.pop2 .mh').textContent.trim()`)) === 'What Fixture UI can see'
    && await page<boolean>(h, `[...document.querySelectorAll('.menu.pop2 .pr .lbl')].map(l => l.textContent).join() === 'Characters,Permissions,Hosts,AI,Other'
      && [...document.querySelectorAll('.menu.pop2 .btn')].map(b => b.textContent.trim() + b.parentElement.hidden).join() === 'Manage in Settingsfalse'`),
    await page<string>(h, `[...document.querySelectorAll('.menu.pop2 .pr .lbl')].map(l => l.textContent).join() + '|' + [...document.querySelectorAll('.menu.pop2 .btn')].map(b => b.textContent.trim()).join()`));
  press('k', ['control']);
  const both = await until(3_000, () => exists('.pal')) && !host.isViewShown(id);
  { const r = await page<CursorReport>(h, cursorJs(['.pal .pr'], ['.menu.pop2 .pr'])); check('UI-cursor-palette', cursorOk(r), JSON.stringify(r)); }
  press('Escape');
  const paletteGone = await until(3_000, () => gone('.pal'));
  check('UI-layer-refcount', listed && both && paletteGone && await exists('.menu.pop2') && !host.isViewShown(id) && await exists('.pv > img'));
  press('Escape');
  check('UI-layer-refcount-last', await until(3_000, () => gone('.menu')) && await unlayered());

  // a view reported into the slot while a popup is open stays hidden until the last popup closes (then it is the window's current plugin)
  if (!host.isReady(id2)) { await host.registry.activate(id2); await until(10_000, () => host.isReady(id2)); }
  await click(h, '.fh .perm');
  await until(5_000, async () => !host.isViewShown(id) && await exists('.menu.pop2'));
  await page(h, `window.evecyno.call('view.slot', { pluginId: ${JSON.stringify(id2)}, rect: { left: 300, top: 200, right: 700, bottom: 500 } }).then(() => true)`);
  await sleep(400);
  const hiddenUnder = !host.isViewShown(id2) && await exists('.menu.pop2');
  press('Escape');
  check('UI-slot-under-popup', hiddenUnder && await until(3_000, () => host.isViewShown(id2)));
  // Path A: badge list, Ctrl+K, "Open <other plugin>": every popup closes before the page switches, the other view is shown
  await openView();
  await click(h, '.fh .perm');
  await until(5_000, async () => !host.isViewShown(id) && await exists('.menu.pop2'));
  press('k', ['control']);
  await until(3_000, () => exists('.pal'));
  await setQuery('open fixture ui two');
  await until(3_000, async () => (await selTitle()) === 'Open Fixture UI two');
  press('Enter');
  check('UI-open-other-closes-popups', await until(5_000, async () => host.isViewShown(id2) && await exists('.fh') && await gone('.menu') && await gone('.pal') && await gone('.pv > img'))
    && !host.isViewShown(id), String(host.isViewShown(id2)));
  // Path B: Tab stays inside an open menu
  await click(h, '.fh .ib[title="Menu"]');
  await until(5_000, () => exists('.menu'));
  press('Tab');
  await sleep(150);
  check('UI-menu-tab-trapped', await page<boolean>(h, `!!document.querySelector('.menu') && document.activeElement === document.querySelector('.menu')`));
  press('Escape');
  await until(3_000, () => gone('.menu'));
  // Path C: a reload while a menu is open does not show the view over it
  await openView();
  await click(h, '.fh .ib[title="Menu"]');
  await layered();
  states.length = 0;
  await page(h, `window.evecyno.call('plugin.reload', { id: ${JSON.stringify(id)} }).then(() => true)`);
  const ready = await until(15_000, () => states.includes('ready') && host.isReady(id));
  await sleep(300);
  const stillHidden = !host.isViewShown(id) && await exists('.menu');
  press('Escape');
  check('UI-reload-under-menu', ready && stillHidden && await until(5_000, () => host.isViewShown(id)));
  // Double activation of one opener opens one menu, and the layer stays balanced
  await page(h, `(() => { const b = document.querySelector('.fh .ib[title="Menu"]'); b.click(); b.click(); return true; })()`);
  await layered();
  await sleep(300);
  check('UI-menu-double-open', await page<boolean>(h, `document.querySelectorAll('.menu').length === 1`));
  press('Escape');
  check('UI-menu-double-open-lowers', await until(3_000, () => gone('.menu')) && await unlayered());
  // The host page's own chord: Ctrl+Shift+K and a held key do not open the palette
  await click(h, '.rail .ri.host[title="Home"]');
  await until(3_000, () => exists('.tiles'));
  await page(h, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true, bubbles: true })); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, repeat: true, bubbles: true })); true`);
  await sleep(400);
  check('UI-host-chord-strict', await gone('.pal'));
  // a tile that needs permission offers Review in its menu
  const consentMenu = await page<string>(h, `import('./js/menus.js').then(async m => {
    const it = { id: 'x.y', name: 'X', version: '1', colorClass: 'c-fit', icon: 'layers', popped: false, permCount: 0, state: 'needsConsent' };
    m.openTileMenu(it, 300, 300, document.body);
    await new Promise(r => setTimeout(r, 800));
    const mi = [...document.querySelectorAll('.menu .mi')].filter(x => !x.hidden).map(x => x.textContent.trim() + ':' + x.dataset.act).join('|');
    return mi;
  })`);
  press('Escape');
  check('UI-menu-consent-review', consentMenu === 'Plugin settings:settings|Permissions:permissions|Review:review', consentMenu);
  await until(3_000, () => gone('.menu'));

  await openView();
  // UI-ctrlk-in-view: Ctrl+K in the focused plugin view opens the palette and the plugin never sees the key
  await host.evalIn(id, 'window.__keys.length = 0; true');
  host.inputIn(id, { type: 'keyDown', keyCode: 'k', modifiers: ['control'] });
  const opened = await until(5_000, () => exists('.pal'));
  const seen = (await host.evalIn(id, 'window.__keys.map(k => k.key.toLowerCase())')) as string[];
  check('UI-ctrlk-in-view', opened && !seen.includes('k') && await layered() && await until(3_000, () => page<boolean>(h, `document.activeElement === document.querySelector('.pal input')`)), JSON.stringify(seen));

  // UI-palette-run: type "ping", Enter: the command reaches the plugin, the palette closes, the view is back
  await host.evalIn(id, 'window.__events.length = 0; true');
  await setQuery('ping');
  const row = await until(3_000, async () => (await selTitle()) === 'Ping');
  press('Enter');
  check('UI-palette-run', row && await until(5_000, async () => ((await host.evalIn(id, 'window.__events.map(e => e.event + " " + e.data.id)')) as string[]).includes('command ui.ping'))
    && await until(3_000, () => gone('.pal')) && await unlayered());
  check('UI-palette-focus-back', await until(3_000, () => host.viewOf(id)!.webContents.isFocused()));

  // "Open <other plugin>" from the palette opened with Ctrl+K in a view: the old view does not get the keyboard back on its way out
  await openView();
  host.inputIn(id, { type: 'keyDown', keyCode: 'k', modifiers: ['control'] });
  await until(5_000, () => exists('.pal'));
  await setQuery('open fixture ui two');
  await until(3_000, async () => (await selTitle()) === 'Open Fixture UI two');
  const focusView = host.focusView.bind(host);
  let refocused = 0;
  host.focusView = pid => { if (pid === id) refocused++; focusView(pid); };
  press('Enter');
  const switched = await until(5_000, async () => host.isViewShown(id2) && await exists('.fh') && await gone('.pal'));
  await sleep(600);
  host.focusView = focusView;
  check('UI-palette-open-other-no-refocus', switched && refocused === 0 && !host.viewOf(id)!.webContents.isFocused(), `switched ${switched}, refocused ${refocused}`);
  // "Open <the plugin already shown>" leaves the view in place: it gets the keyboard back
  await openView();
  host.inputIn(id, { type: 'keyDown', keyCode: 'k', modifiers: ['control'] });
  await until(5_000, () => exists('.pal'));
  await setQuery('open fixture ui');
  await until(3_000, async () => (await selTitle()) === 'Open Fixture UI');
  let same = 0;
  host.focusView = pid => { if (pid === id) same++; focusView(pid); };
  press('Enter');
  await until(5_000, async () => await gone('.pal') && host.isViewShown(id));
  await sleep(600);
  host.focusView = focusView;
  check('UI-palette-open-same-refocuses', same === 1, `refocused ${same}`);
  // The palette closes in a window the user has left: the view is not focused (the window would come to the front)
  await openView();
  const stray = new BrowserWindow({ width: 300, height: 200, show: true });
  try {
    host.inputIn(id, { type: 'keyDown', keyCode: 'k', modifiers: ['control'] });
    await until(5_000, () => exists('.pal'));
    stray.focus();
    h.main()!.blur();
    const away = await until(5_000, () => !h.main()!.isFocused());
    await page(h, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
    await until(3_000, () => gone('.pal'));
    await sleep(600);
    check('UI-palette-close-unfocused-no-steal', away && !h.main()!.isFocused() && !host.viewOf(id)!.webContents.isFocused(), `away ${away}`);
  } finally { stray.destroy(); }
  await sleep(200);

  // The palette's own rows and keys: Host rows for Home and each enabled plugin, Tab to the next group, Down/Up, host row runs locally
  await click(h, '.rail .ri.host[title="Home"]');
  await until(3_000, () => exists('.tiles'));
  press('k', ['control']);
  await until(3_000, () => exists('.pal'));
  const hostRows = await page<string>(h, `[...document.querySelectorAll('.pal .pr b')].map(b => b.textContent).join('|')`);
  check('UI-palette-host-rows', hostRows.startsWith('Home|Add characters|Characters|Settings, Updates|Open Fixture UI') && await page<boolean>(h, `document.querySelector('.pal .pg').textContent === 'EVE-Cyno'`), hostRows);
  await setQuery('i');
  await until(3_000, async () => (await selTitle()) !== null);
  const selGroup = () => page<string>(h, `(() => { let e = document.querySelector('.pal .pr.sel'); while (e && !e.classList.contains('pg')) e = e.previousElementSibling; return e ? e.textContent : ''; })()`);
  const g0 = await selGroup();
  press('Tab');
  const gMid = await until(2_000, async () => (await selGroup()) !== g0) ? await selGroup() : g0; // The settings group sits between the commands and the Host rows ("i" also matches the fixture's setting row)
  press('Tab');
  const g1 = await until(2_000, async () => (await selGroup()) !== gMid) ? await selGroup() : gMid;
  press('Down');
  press('Up');
  check('UI-palette-keys', g0 === 'Plugin commands' && gMid === 'Plugin settings' && g1 === 'EVE-Cyno' && await page<boolean>(h, `document.querySelectorAll('.pal .pr.sel').length === 1`), `${g0} / ${g1}`);
  await setQuery('open fixture');
  await until(3_000, async () => (await selTitle()) === 'Open Fixture UI');
  press('Enter');
  check('UI-palette-open-plugin', await until(5_000, async () => host.isViewShown(id) && await exists('.fh') && (await page<string>(h, `document.querySelector('.fh .pname').textContent`)) === 'Fixture UI'));
  press('k', ['control']);
  await until(3_000, () => exists('.pal'));
  await setQuery('zzzz-nothing');
  await sleep(300);
  check('UI-palette-no-match', await page<boolean>(h, `!document.querySelector('.pal .pr') && !!document.querySelector('.pal input')`));
  press('Escape');
  check('UI-palette-escape', await until(3_000, () => gone('.pal')) && await unlayered());

  // UI-palette-plugin-settings: a plugin setting's title is a row in the group "Plugin settings"; Enter opens that plugin's settings form
  const routeNow = () => page<string | null>(h, `document.querySelector('.main')?.dataset.route ?? null`);
  press('k', ['control']);
  await until(3_000, () => exists('.pal'));
  await setQuery('snap gap');
  const setRow = await until(3_000, async () => (await selTitle()) === 'Snap gap of two');
  const setShape = await page<string>(h, `(() => { const r = document.querySelector('.pal .pr.sel'); const g = [...document.querySelectorAll('.pal .pg')].map(x => x.textContent).join('|'); return g + '#' + (r.querySelector('.pc2')?.textContent ?? '') + '#' + (r.querySelector('.rt')?.textContent ?? ''); })()`);
  press('Enter');
  check('UI-palette-plugin-settings', setRow && setShape.startsWith('Plugin settings#') && setShape.endsWith('#Enter, open')
    && await until(5_000, async () => (await routeNow()) === `settings:plugins/${id2}` && await exists('.spage .sph .pname') && (await page<string>(h, `document.querySelector('.spage .sph .pname').textContent`)) === 'Fixture UI two'), `${setRow} ${setShape} ${await routeNow()}`);

  // UI-menu-disable: the tile menu (right-click) on Home; hidden entries stay hidden; Disable turns the plugin off
  await click(h, '.rail .ri.host[title="Home"]');
  await until(3_000, () => exists('.tiles'));
  const ctx = () => page(h, `${tile(id2)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 1100, clientY: 640 })); true`);
  await ctx();
  const menuItems = await until(3_000, () => exists('.menu')) ? await page<string>(h, `[...document.querySelectorAll('.menu .mi')].filter(m => !m.hidden).map(m => m.textContent.trim()).join('|')`) : '';
  check('UI-menu-tile-entries', menuItems === 'Open in its own window|Plugin settings|Permissions|Disable' && (await page<string>(h, `document.querySelector('.menu .mh').textContent.trim()`)).length > 0, menuItems);
  press('Escape');
  check('UI-escape-closes-tile-menu', await until(3_000, () => gone('.menu')) && await page<boolean>(h, `document.activeElement === ${tile(id2)}`));
  await ctx();
  await until(3_000, () => exists('.menu'));
  // a click outside closes the menu and does not reach what is under it (a tile would open)
  const tr = await page<{ x: number; y: number }>(h, `(() => { const r = ${tile(id)}.getBoundingClientRect(); return { x: Math.round(r.left + 12), y: Math.round(r.top + 12) }; })()`);
  wc().sendInputEvent({ type: 'mouseDown', x: tr.x, y: tr.y, button: 'left', clickCount: 1 });
  wc().sendInputEvent({ type: 'mouseUp', x: tr.x, y: tr.y, button: 'left', clickCount: 1 });
  await sleep(300);
  check('UI-click-outside-closes', await until(3_000, () => gone('.menu')) && await gone('.fh'));
  await ctx();
  await until(3_000, () => exists('.menu'));
  await click(h, '.menu .mi[data-act="disable"]');
  check('UI-menu-disable', await until(5_000, async () => host.registry.state(id2) === 'disabled' && await page<boolean>(h, `!!${tile(id2)}?.classList.contains('dis')`)) && await gone('.menu'));
  await host.registry.setEnabled(id2, true);
  await until(5_000, async () => await page<boolean>(h, `!${tile(id2)}?.classList.contains('dis')`));

  // UI-close-resets-layer: a menu open when the window closes to the tray leaves nothing hidden; a reopened page starts a fresh layer
  check('UI-layer-open-again', await openView());
  await click(h, '.fh .ib[title="Menu"]');
  const before = await layered();
  await click(h, '.tb-b[title="Close"]');
  const closed = await until(5_000, () => h.main() === undefined);
  await h.openMain();
  await until(15_000, () => loaded(h));
  await until(10_000, () => booted(h));
  const reopened = await openView();
  check('UI-close-resets-layer', before && closed && reopened && host.isViewShown(id) && await gone('.menu'));
  await click(h, '.fh .ib[title="Menu"]');
  check('UI-layer-after-reopen', await layered());
  press('Escape');
  check('UI-layer-after-reopen-lowers', await until(3_000, () => gone('.menu')) && await unlayered());

  // Reloading the host page parks the views placed in its window
  check('UI-reload-parks-views-open', await openView());
  const reloaded = new Promise<void>(r => wc().once('did-finish-load', () => r()));
  wc().reload();
  await reloaded;
  check('UI-reload-parks-views', await until(10_000, () => booted(h)) && host.placedWindow(id) === undefined && !host.isViewShown(id));
}

// ---- ui-popout: a plugin's view in its own frameless window ----------------------------------------------------------------------

export async function runUiPopoutTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 180_000);
  try {
    const id = 'dev.evecyno.test.ui';
    const winId = `popout:${id}` as const;
    const dst = copyPlugin(FIXTURE, id);
    const opened: string[] = [];
    clearWindowSpots();
    const h = await start({ hidden: false, dirs: [path.dirname(dst)], prompter: allowAll(), openExternal: async u => { opened.push(u); } });
    const host = h.host;
    check('UI-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    const main = h.main()!;
    const states: ViewState[] = [];
    host.onView(e => { if (e.pluginId === id) states.push(e.state); });
    await host.registry.activate(id);
    check('UI-ready', await until(10_000, () => host.isReady(id)));
    let view = host.viewOf(id)!;
    let loads = 0;
    const count = () => { view = host.viewOf(id)!; loads = 0; view.webContents.on('did-finish-load', () => { loads++; }); };
    count();
    host.contributions.setContext(id, 'Delve');
    await host.evalIn(id, 'window.__n = 7');

    const tile = `document.querySelector('.tile[data-id="${id}"]')`;
    const mexists = (sel: string) => page<boolean>(h, `!!document.querySelector(${JSON.stringify(sel)})`);
    const mgone = (sel: string) => page<boolean>(h, `!document.querySelector(${JSON.stringify(sel)})`);
    const mtext = (sel: string) => page<string>(h, `(document.querySelector(${JSON.stringify(sel)})?.textContent ?? '').trim()`);
    const popWc = () => h.popouts.hostView(id)?.webContents;
    const pop = <T>(js: string): Promise<T> => { const wc = popWc(); return wc ? wc.executeJavaScript(js) as Promise<T> : Promise.reject(new Error('no pop-out page')); };
    const popUp = () => { const wc = popWc(); return !!wc && !wc.isLoading() && wc.getURL().startsWith('eve-host://app/popout.html'); };
    const popBooted = async () => { try { return await pop<string | undefined>('document.body.dataset.booted') === 'true'; } catch { return false; } };
    const popClick = (sel: string) => pop<boolean>(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`);
    const popSlot = () => pop<{ left: number; top: number; right: number; bottom: number }>(`(() => {
      const el = document.querySelector('.pv'), r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      return { left: r.left + parseFloat(cs.borderLeftWidth), top: r.top + parseFloat(cs.borderTopWidth), right: r.right - parseFloat(cs.borderRightWidth), bottom: r.bottom - parseFloat(cs.borderBottomWidth) };
    })()`).then(slotBounds);
    const slotMatches = async () => { view = host.viewOf(id) ?? view; const w = h.popouts.window(id); return !!w && host.placedWindow(id) === w && JSON.stringify(view.getBounds()) === JSON.stringify(await popSlot()); };
    const popOpen = async (how: () => Promise<unknown>) => {
      await how();
      return await until(10_000, () => h.popouts.isOpen(id)) && await until(10_000, popUp) && await until(10_000, popBooted);
    };
    const near = (a: number | undefined, b: number | undefined) => a !== undefined && b !== undefined && Math.abs(a - b) <= 1;

    // The main window shows the plugin's full view first (the view starts in the main window).
    await click(h, `.tile[data-id="${id}"]`);
    check('PO-main-shows-view', await until(8_000, () => host.isViewShown(id) && host.placedWindow(id) === main) && await mexists('.fh'));

    // N-carry: a popup open over a plugin that is turned off closes with it, and the layer is lowered
    await click(h, '.fh .ib[title="Menu"]');
    await until(3_000, () => mexists('.menu'));
    const raised = h.layer.isRaised('main');
    await host.registry.setEnabled(id, false);
    check('PO-popups-close-when-plugin-leaves', raised && await until(5_000, () => mgone('.menu')) && await until(5_000, () => !h.layer.isRaised('main')) && await mgone('.fh'));
    await host.registry.setEnabled(id, true);
    await host.registry.activate(id);
    await until(10_000, () => host.isReady(id));
    count(); // the plugin restarted: a new view, its page state starts again
    await host.evalIn(id, 'window.__n = 7');
    host.contributions.setContext(id, 'Delve');
    await until(8_000, () => page<boolean>(h, `!!${tile} && !${tile}.classList.contains('dis') && !${tile}.classList.contains('stale')`));
    await click(h, `.tile[data-id="${id}"]`);
    check('PO-main-shows-view-again', await until(8_000, () => host.isViewShown(id) && host.placedWindow(id) === main) && await mexists('.fh'));

    // PO-open: the header button
    check('PO-header-button-visible', await page<boolean>(h, `(() => { const b = document.querySelector('.fh .ib[title="Open in its own window"]'); return !!b && !b.hidden && b.getClientRects().length > 0; })()`));
    const opens = await popOpen(() => click(h, '.fh .ib[title="Open in its own window"]'));
    const pw = h.popouts.window(id);
    // a pop-out has no Maximise button, but the window manager can maximise it (double-click on the drag area, Meta+Up, Aero Snap)
    if (pw) await geometryChecks(check, 'PO', pw, h.popouts.hostView(id)!, onPrimary({ x: 150, y: 150, width: 900, height: 640 }));
    { const r = await pop<CursorReport>(cursorJs()); check('UI-cursor-popout', cursorOk(r), JSON.stringify(r)); }
    check('PO-open-window', opens && !!pw && pw !== main && pw.getTitle() === 'EVE-Cyno - Fixture UI'
      && JSON.stringify(pw.getBounds()) === JSON.stringify(pw.getContentBounds()) && popWc()?.getURL().startsWith('eve-host://app/popout.html') === true,
      JSON.stringify([opens, pw?.getTitle(), popWc()?.getURL()]));
    check('PO-open-chrome', await until(5_000, async () => (await pop<string>(`document.querySelector('.tb .nm').textContent`)) === 'Fixture UI'
      && (await pop<string>(`document.querySelector('.tb .ctx').textContent`)) === 'Delve') && await pop<boolean>(`!!document.querySelector('.tb .pd') && !!document.querySelector('.tb-b[title="Back to main window"]') && !document.querySelector('.tb-b[title="Maximise"]')`));
    check('PO-open-view-at-slot', await until(8_000, slotMatches) && !!pw && pw.contentView.children.includes(view) && host.isViewShown(id), JSON.stringify(view.getBounds()));
    // PO-reload-places-view: a reloaded pop-out page reports its slot again; the view comes back at the slot, shown
    popWc()?.reload();
    await sleep(600);
    check('PO-reload-places-view', await until(10_000, popUp) && await until(10_000, popBooted) && await until(10_000, async () => await slotMatches() && host.isViewShown(id)), JSON.stringify(host.viewOf(id)?.getBounds()));
    // a navigation the page guard cancels leaves the pop-out page, its slot and the placed view alone; a dropped file does not navigate
    void popWc()?.executeJavaScript(`location.href = 'eve-host://app/elsewhere.html'; true`).catch(() => {});
    await sleep(800);
    check('PO-cancelled-nav-keeps-view', popUp() && host.placedWindow(id) === pw && host.isViewShown(id) && await slotMatches(), String(host.placedWindow(id) === pw));
    check('PO-drop-guard', await pop<string>(`(() => ['dragover', 'drop'].map(t => { const e = new Event(t, { bubbles: true, cancelable: true }); document.body.dispatchEvent(e); return e.defaultPrevented; }).join())()`) === 'true,true');
    // A pop-out page whose renderer died is loaded again and places its view again
    {
      const wc = popWc()!;
      const osPid = wc.getOSProcessId();
      check('PO-crash-reloads-page', await crashRenderer(wc).then(() => true, () => false) && await until(15_000, async () => popUp() && await popBooted()) && popWc()!.getOSProcessId() !== osPid);
      check('PO-crash-places-view', await until(10_000, async () => await slotMatches() && host.isViewShown(id) && host.placedWindow(id) === pw));
    }
    check('PO-open-main-left-view', await until(5_000, async () => await mgone('.fh') && await mexists('.tiles')));
    check('PO-open-own-tile', await until(5_000, () => mexists(`.tile[data-id="${id}"] .sbox.own`)) && await mexists(`.rail .ri[data-id="${id}"] .pip.pop`));
    check('PO-state-kept', (await host.evalIn(id, 'window.__n')) === 7 && loads === 0, String(loads));
    // a wrong plugin in the slot report is refused
    const other = await pop<string>(`window.evecyno.call('view.slot', { pluginId: 'dev.other.plugin', rect: { left: 0, top: 0, right: 10, bottom: 10 } }).then(() => 'ok', e => e.code)`);
    check('PO-slot-own-plugin-only', other === 'bad_params' && host.placedWindow(id) === pw);

    // a tile click on a popped-out plugin focuses its pop-out; the main window keeps its view
    pw!.minimize();
    await until(3_000, () => pw!.isMinimized());
    await click(h, `.tile[data-id="${id}"]`);
    check('PO-focus-from-tile', await until(5_000, () => !pw!.isMinimized()) && await mexists('.tiles') && await mgone('.fh'));
    pw!.minimize();
    await until(3_000, () => pw!.isMinimized());
    await click(h, `.tile[data-id="${id}"] .sbox.own .btn`);
    check('PO-focus-button', await until(5_000, () => !pw!.isMinimized()));
    check('PO-min-size', await (async () => { pw!.setBounds(onPrimary({ x: 100, y: 100, width: 200, height: 100 })); return await until(3_000, () => { const b = pw!.getBounds(); return b.width === 360 && b.height === 240; }); })());

    // PO-pin
    await popClick('.tb-b[title="Always on top"]');
    check('PO-pin', await until(5_000, async () => pw!.isAlwaysOnTop() && await pop<boolean>(`document.querySelector('.tb-b[title="Always on top"]').classList.contains('on')`)));
    await popClick('.tb-b[title="Always on top"]');
    check('PO-unpin', await until(5_000, async () => !pw!.isAlwaysOnTop() && !(await pop<boolean>(`document.querySelector('.tb-b[title="Always on top"]').classList.contains('on')`))));
    await popClick('.tb-b[title="Always on top"]'); // pinned again: the spot below keeps it
    await until(5_000, () => pw!.isAlwaysOnTop());

    // The host layer works in a pop-out, and closing the pop-out resets it
    const l = await h.layer.raise(winId);
    h.layer.hide(winId);
    const hiddenUnder = !host.isViewShown(id) && h.layer.isRaised(winId);
    check('PO-layer-hides-view', hiddenUnder && l.snapshot !== undefined);

    // PO-spot-persists
    const want = onPrimary({ x: 180, y: 140, width: 700, height: 520 });
    pw!.setBounds(want);
    await until(5_000, () => { const b = pw!.getBounds(); return b.width === want.width && b.height === want.height; });
    const before = pw!.getBounds();
    // PO-close-returns-view
    await popClick('.tb-b[title="Close"]');
    check('PO-close-returns-view', await until(5_000, () => !h.popouts.isOpen(id)) && main.contentView.children.includes(view) && host.placedWindow(id) === main
      && !host.isViewShown(id) && host.isReady(id) && (await host.evalIn(id, 'window.__n')) === 7 && loads === 0 && !view.webContents.isDestroyed());
    check('PO-close-main-unchanged', await mexists('.tiles') && await mgone('.fh') && await until(5_000, () => mgone(`.tile[data-id="${id}"] .sbox.own`)) && await mgone(`.rail .ri[data-id="${id}"] .pip.pop`));
    check('PO-close-resets-layer', !h.layer.isRaised(winId) && h.popouts.window(id) === undefined);

    // reopen from the tile menu: same spot, still pinned
    await page(h, `${tile}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 600, clientY: 400 })); true`);
    await until(3_000, () => mexists('.menu'));
    const entries = await page<string>(h, `[...document.querySelectorAll('.menu .mi')].filter(m => !m.hidden).map(m => m.textContent.trim()).join('|')`);
    check('PO-menu-entry', entries.split('|')[0] === 'Open in its own window', entries);
    const again = await popOpen(() => click(h, '.menu .mi[data-act="popout"]'));
    const pw2 = h.popouts.window(id);
    const b2 = pw2?.getBounds();
    check('PO-spot-persists', again && !!b2 && near(b2.x, before.x) && near(b2.y, before.y) && near(b2.width, before.width) && near(b2.height, before.height), JSON.stringify([before, b2]));
    check('PO-pin-persists', !!pw2 && await until(5_000, async () => pw2.isAlwaysOnTop() && await pop<boolean>(`document.querySelector('.tb-b[title="Always on top"]').classList.contains('on')`)), JSON.stringify([pw2?.isAlwaysOnTop(), await pop<unknown>(`window.evecyno.call('window.state', {}).then(s => [s.pinned, document.querySelector('.tb-b[title="Always on top"]').className])`)]));
    check('PO-reopen-view-shown', await until(8_000, slotMatches) && host.isViewShown(id) && (await host.evalIn(id, 'window.__n')) === 7 && loads === 0);
    await popClick('.tb-b[title="Always on top"]');
    await until(3_000, () => !pw2!.isAlwaysOnTop());
    // A pop-out under 480x400 draws the notice instead of the prompt (the edges, the resize swap, Show request, one answer): the behaviour here, the look in ui-shots
    await optPromptNoticePopout({ h, check, pluginId: id, pop });
    // The Source line in the pop-out's install prompt, the window sized past the notice (480x400)
    for (let i = 0; i < 10; i++) { // as the gallery's popSize: X11 may ignore a resize that comes while the window is being mapped
      h.popouts.window(id)?.setBounds(onPrimary({ x: 60, y: 60, width: 641, height: 561 }));
      h.popouts.window(id)?.setBounds(onPrimary({ x: 60, y: 60, width: 640, height: 560 }));
      if (await until(1_500, async () => (await pop<string>('innerWidth + "x" + innerHeight')) === '640x560')) break;
    }
    await promptSourcesChecks({ h, check, pluginId: id, setSize: async () => true, popped: async () => ({ id, run: pop }), popOnly: true });

    // PO-back-shows
    await popClick('.tb-b[title="Back to main window"]');
    check('PO-back-closes', await until(5_000, () => !h.popouts.isOpen(id)));
    const mainPv = () => page<{ left: number; top: number; right: number; bottom: number }>(h, `(() => {
      const el = document.querySelector('.pv'), r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      return { left: r.left + parseFloat(cs.borderLeftWidth), top: r.top + parseFloat(cs.borderTopWidth), right: r.right - parseFloat(cs.borderRightWidth), bottom: r.bottom - parseFloat(cs.borderBottomWidth) };
    })()`).then(slotBounds);
    check('PO-back-shows', await until(8_000, async () => await mexists('.fh') && host.isViewShown(id) && host.placedWindow(id) === main && JSON.stringify(view.getBounds()) === JSON.stringify(await mainPv()))
      && (await mtext('.fh .pname')) === 'Fixture UI');
    check('PO-state-kept-back', (await host.evalIn(id, 'window.__n')) === 7 && loads === 0, String(loads));

    // PO-crash-in-popout
    await popOpen(() => click(h, '.fh .ib[title="Open in its own window"]'));
    await until(8_000, slotMatches);
    const settled = (n: number) => until(15_000, () => states.filter(x => x === 'ready').length >= n && states[states.length - 1] === 'ready' && host.isReady(id));
    const crashes0 = states.filter(x => x === 'crashed').length;
    for (let i = 1; i <= 3; i++) { await crashPlugin(host, id, states); await settled(i); }
    await crashPlugin(host, id, states);
    check('PO-crash-limit', states.filter(x => x === 'crashed').length >= crashes0 + 4 && !host.isReady(id));
    check('PO-crash-panel', await until(8_000, async () => (await pop<string>(`(document.querySelector('.hp.bad .hp-t')?.textContent ?? '').trim()`)) === 'Fixture UI stopped')
      && await pop<boolean>(`[...document.querySelectorAll('.hp.bad .hp-b .btn')].map(b => b.textContent.trim()).join('|') === 'Restart|Report on Discord'`));
    await popClick('.hp.bad .hp-b .btn');
    check('PO-crash-restart', await until(15_000, () => host.isReady(id)) && await until(8_000, async () => await pop<boolean>(`!document.querySelector('.hp') && document.querySelector('.pv').children.length === 0`))
      && await until(8_000, slotMatches));
    check('PO-no-browser', opened.length === 0);

    // A plugin suspended while its window is minimised starts again when the window is shown (pop-out, then the main window)
    const wakes = async (win: BaseWindow, ok: () => Promise<boolean>) => {
      win.minimize();
      await until(3_000, () => win.isMinimized());
      host.registry.suspend(id);
      const susp = await until(5_000, () => host.registry.state(id) === 'suspended');
      await sleep(1_500);
      const still = host.registry.state(id) === 'suspended'; // a minimised window does not wake it
      win.restore();
      return susp && still && await until(15_000, () => host.registry.state(id) === 'running' && host.isReady(id)) && await until(8_000, ok);
    };
    check('PO-suspended-wakes-in-popout', await wakes(h.popouts.window(id)!, slotMatches));

    // Started by another path while the window is hidden: the next suspension must still wake it on show (no stale "asked" mark)
    const pwin = h.popouts.window(id)!;
    pwin.minimize();
    await until(3_000, () => pwin.isMinimized());
    host.registry.suspend(id);
    await until(5_000, () => host.registry.state(id) === 'suspended');
    await host.registry.activate(id);
    await until(10_000, () => host.registry.state(id) === 'running' && host.isReady(id));
    pwin.restore();
    await sleep(500);
    check('PO-wake-after-other-start', await wakes(pwin, slotMatches));

    // A failed start shows the crash panel with Restart (the start is stubbed to reject); Restart then works
    const realRestart = host.restart.bind(host);
    host.restart = async () => { throw Object.assign(new Error('stub'), { code: 'unavailable' }); };
    pwin.minimize();
    await until(3_000, () => pwin.isMinimized());
    host.registry.suspend(id);
    await until(5_000, () => host.registry.state(id) === 'suspended');
    pwin.restore();
    check('PO-failed-wake-crash-panel', await until(8_000, async () => (await pop<string>(`(document.querySelector('.hp.bad .hp-t')?.textContent ?? '').trim()`)) === 'Fixture UI stopped')
      && await page<boolean>(h, `window.evecyno.call('home.list', {}).then(l => l.find(i => i.id === ${JSON.stringify(id)}).state === 'crashed')`));
    host.restart = realRestart;
    await popClick('.hp.bad .hp-b .btn');
    check('PO-failed-wake-restart', await until(15_000, () => host.registry.state(id) === 'running' && host.isReady(id)) && await until(8_000, slotMatches));
    await popClick('.tb-b[title="Back to main window"]');
    await until(8_000, async () => await mexists('.fh') && host.placedWindow(id) === main);
    const mainMatches = async () => { view = host.viewOf(id) ?? view; return host.isViewShown(id) && JSON.stringify(view.getBounds()) === JSON.stringify(await mainPv()); };
    check('PO-suspended-wakes-in-main', await wakes(main, mainMatches));

    // Ctrl+K in a popped-out view: the main window comes to the front and opens the palette
    await popOpen(() => click(h, '.fh .ib[title="Open in its own window"]'));
    await until(8_000, slotMatches);
    main.minimize();
    await until(3_000, () => main.isMinimized());
    host.inputIn(id, { type: 'keyDown', keyCode: 'k', modifiers: ['control'] });
    check('PO-chord-opens-palette-in-main', await until(8_000, async () => !main.isMinimized() && await mexists('.pal')));
    await page(h, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
    await until(3_000, () => mgone('.pal'));

    // A switched-off plugin has no window
    await host.registry.setEnabled(id, false);
    check('PO-disable-closes', await until(8_000, () => !h.popouts.isOpen(id)) && !h.layer.isRaised(winId));
    await host.registry.setEnabled(id, true);
    await host.registry.activate(id).catch(() => {});
    await until(10_000, () => host.isReady(id));

    // PO-reopen-at-start: a fresh manager over a prepared windows.json reopens the pop-out and starts the plugin
    const dir = mkTemp('evecyno-po-');
    const file = path.join(dir, 'windows.json');
    const spot = onPrimary({ x: 220, y: 160, width: 600, height: 440 });
    fs.writeFileSync(file, JSON.stringify({ version: 1, popouts: { [id]: { bounds: spot, open: true, pinned: false }, 'dev.gone.plugin': { bounds: spot, open: true } } }));
    host.registry.suspend(id);
    check('PO-restore-plugin-stopped', await until(5_000, () => host.registry.state(id) === 'suspended'));
    let quitting = false;
    const store = new WindowStateStore(file);
    const fresh = new PopoutManager({ server: h.server, background: () => h.appearance.windowColor(), host, state: store, screen: h.screen, main: h.mainWindow, layer: h.layer, forgetSlot: () => {}, quitting: () => quitting, wake: pid => host.restart(pid) });
    await fresh.restoreAtStart();
    const fw = fresh.window(id);
    check('PO-reopen-at-start', fresh.isOpen(id) && !!fw && await until(10_000, () => host.registry.state(id) === 'running' && host.isReady(id)));
    const fb = fw?.getBounds();
    check('PO-restore-spot', !!fb && near(fb.x, spot.x) && near(fb.y, spot.y) && near(fb.width, spot.width) && near(fb.height, spot.height), JSON.stringify(fb));
    check('PO-restore-gone-plugin', store.popout('dev.gone.plugin')?.open === false && !fresh.isOpen('dev.gone.plugin'));
    // closing because the app quits keeps the flag; closing by hand clears it
    quitting = true;
    fresh.close(id);
    await until(5_000, () => !fresh.isOpen(id));
    check('PO-quit-keeps-open', store.popout(id)?.open === true);
    quitting = false;
    await fresh.open(id);
    fresh.close(id);
    await until(5_000, () => !fresh.isOpen(id));
    check('PO-close-clears-open', store.popout(id)?.open === false);
  } catch (e) { check('PO-run', false, String((e as Error)?.message ?? e).slice(0, 300)); }
  clearTimeout(timer);
  if (failed.length > 0) return done(false, failed.join(', '));
  done(true); // prints TEST_PASS
}

// ---- ui-notify: notifications, toasts, the bell, status items and host notices ----------------------------------------------

const FIXTURE_CLIP = path.join(__dirname, '..', 'test', 'fixtures', 'plugins', 'dev.evecyno.test.clipboard');

export async function runUiNotifyTest(start: StartProduct, cynod: EventEmitter): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 150_000);
  try {
    const id = 'dev.evecyno.test.ui';
    const cid = 'dev.evecyno.test.clipboard';
    const dst = copyPlugin(FIXTURE, id);
    const dstClip = copyPlugin(FIXTURE_CLIP, cid);
    clearWindowSpots();
    const logged: string[] = []; // everything this process logs: no notification text may be in it
    for (const k of ['log', 'warn', 'error', 'info'] as const) { const orig = console[k].bind(console); console[k] = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); orig(...a); }; }
    // The clipboard watch service reads this stub, never the real clipboard.
    let stubReads = 0;
    const clipboardPort = { readText: async () => { stubReads++; return ''; }, hasHint: async () => false };
    // The toast stack sits in the work area of a display. The where-checks below split the one display into two fake ones (same screen, so every window stays on it).
    let fakeDisplays: ScreenDisplay[] | null = null;
    let hRef: ProductHandle | undefined;
    const h = (hRef = await start({ hidden: false, dirs: [path.dirname(dst), path.dirname(dstClip)], prompter: allowAll(), clipboardPort, displays: () => fakeDisplays ?? hRef?.screen.displays() ?? [] }));
    const host = h.host;
    const center = host.notifications;
    host.prefs.setMuted(id, false); // the test profile outlives a run
    h.toasts.setSnapshot(async () => null); // never read real EVE windows: each placement check below stands in its own snapshot
    try { host.clipboard.setEnabled(cid, false); } catch { /* nothing to clear */ }
    check('UI-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    await host.registry.activate(id);
    check('UI-ready', await until(10_000, () => host.isReady(id)));

    const exists = (sel: string) => page<boolean>(h, `!!document.querySelector(${JSON.stringify(sel)})`);
    const gone = (sel: string) => page<boolean>(h, `!document.querySelector(${JSON.stringify(sel)})`);
    const bellCount = () => page<string>(h, `(() => { const n = document.querySelector('.top .ib[title="Notifications"] .n'); return !n || n.hidden ? '0' : n.textContent; })()`);
    const statusTexts = () => page<string[]>(h, `[...document.querySelectorAll('.top .st .sti')].map(e => e.textContent.trim())`);
    const toasts = () => h.toasts.open();
    const toastPage = <T>(i: number, js: string): Promise<T> => {
      const t = toasts()[i];
      return t ? t.view.webContents.executeJavaScript(js) as Promise<T> : Promise.reject(new Error('no toast'));
    };
    const toastUp = (i: number) => until(8_000, async () => {
      const t = toasts()[i];
      if (!t || !t.shown) return false;
      try { return (await toastPage<string | undefined>(i, 'document.body.dataset.booted')) === 'true'; } catch { return false; }
    });
    const toastText = (i: number, sel: string) => toastPage<string>(i, `(document.querySelector(${JSON.stringify(sel)})?.textContent ?? '').trim()`);
    const toastClick = (i: number, sel: string, nth = 0) => toastPage<boolean>(i, `(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${nth}]; if (!e) return false; e.click(); return true; })()`);
    const closeToasts = async () => { h.toasts.closeAll(); await until(5_000, () => toasts().length === 0); };
    const focused = () => BaseWindow.getAllWindows().filter(w => w.isFocused()).map(w => w.id).sort().join();
    const show = (js: string) => host.evalIn(id, `eveCyno.notifications.show(${js})`) as Promise<{ id: string }>;
    const events = () => host.evalIn(id, 'window.__events') as Promise<{ event: string; data: { id?: string } }[]>;
    h.main()!.setBounds(onPrimary({ x: 100, y: 100, width: 1280, height: 740 }));

    // UI-notify-toast: the plugin's notice becomes a toast window with the plugin's name chip; no focus moves.
    // The window manager may still be moving the focus after the start and the setBounds above: measure only a focus that has stayed put for 400 ms.
    { let prev = '', same = 0; await until(8_000, async () => { const cur = focused(); same = cur === prev ? same + 1 : 0; prev = cur; if (same < 4) await sleep(100); return same >= 4; }); }
    const before = focused();
    const a = await show(`{ title: 'Hostile Loki x3 in 1DQ1-A', body: '2 jumps out', severity: 'alert' }`);
    await toastUp(0);
    { const r = await toastPage<CursorReport>(0, cursorJs()); check('UI-cursor-toast', cursorOk(r), JSON.stringify(r)); const m = await page<CursorReport>(h, cursorJs()); check('UI-cursor-notify-main', cursorOk(m), JSON.stringify(m)); }
    check('UI-notify-toast', await toastUp(0) && toasts().length === 1 && typeof a.id === 'string'
      && await toastText(0, '.from') === 'Fixture UI' && await toastText(0, '.bd > b') === 'Hostile Loki x3 in 1DQ1-A' && (await toastText(0, '.th3')).startsWith('Notification from a plugin')
      && await toastPage<boolean>(0, `document.querySelector('.toast').classList.contains('c-intel')`));
    const t0 = toasts()[0]?.win;
    check('UI-notify-no-focus', !!t0 && !t0.isFocused() && focused() === before, `${before}|${focused()}`); // no global getFocusedWindow() term: it fails whenever any window holds the focus
    check('UI-drop-guard-toast', await toastPage<string>(0, `(() => ['dragover', 'drop'].map(t => { const e = new Event(t, { bubbles: true, cancelable: true }); document.body.dispatchEvent(e); return e.defaultPrevented; }).join())()`) === 'true,true');
    check('UI-notify-on-top', !!t0 && t0.isAlwaysOnTop() && t0.isVisible(), String(t0?.isAlwaysOnTop()));
    const mb = h.main()!.getBounds(), tb = t0?.getBounds();
    const pwa = (h.screen.displays().find(d => d.primary) ?? h.screen.displays()[0]).workArea; // the default is the game's display, else the main window's: here the only display, bottom right (40 from the side, 50 from the bottom)
    check('UI-toast-anchor', !!tb && Math.abs(tb.x + tb.width - (pwa.x + pwa.width - 40)) <= 2 && Math.abs(tb.y + tb.height - (pwa.y + pwa.height - 50)) <= 2, JSON.stringify([tb, mb, pwa]));
    // UI-toast-geometry: the toast window's X size equals its content size, the view fills it, and the page neither scrolls nor overflows.
    {
      const t = toasts()[0];
      let p: WinProbe | undefined; let sc: { sh: number; ih: number; sy: number; sw: number; iw: number; top: number } | undefined; let why = 'unsettled';
      const good = async (): Promise<boolean> => {
        if (!t) return false;
        p = await probeWindow(t.win, t.view.webContents, t.view);
        sc = await toastPage<NonNullable<typeof sc>>(0, `({ sh: document.documentElement.scrollHeight, ih: window.innerHeight, sy: window.scrollY, sw: document.documentElement.scrollWidth, iw: window.innerWidth, top: document.querySelector('.toast').getBoundingClientRect().top })`);
        const tol = p.scale === 1 ? 0 : 2;
        const near = (a: number, b: number) => Math.abs(a - b) <= tol;
        const e = p.x?.ext ?? [0, 0, 0, 0];
        const xok = !p.xFailed && (!p.x || (near(p.x.w - e[0] - e[1], p.content.width) && near(p.x.h - e[2] - e[3], p.content.height)));
        const viewOk = !!p.view && near(p.view.width, p.content.width) && near(p.view.height, p.content.height);
        const pageOk = near(sc.ih, p.content.height) && near(sc.iw, p.content.width) && sc.sh <= sc.ih + tol && sc.sw <= sc.iw + tol && sc.sy === 0 && sc.top >= 0;
        why = JSON.stringify({ xok, viewOk, pageOk });
        return xok && viewOk && pageOk;
      };
      const ok = await until(4_000, good);
      if (p) console.log(fmtProbe('toast', p), `scroll=${JSON.stringify(sc)}`);
      check('UI-toast-geometry', ok, ok ? '' : why);
      if (p?.xSkip) console.log(`SKIP UI-toast-geometry X11 half: ${p.xSkip}`);
    }
    check('UI-bell-count-1', await until(3_000, async () => (await bellCount()) === '1'));
    // Open: the plugin's view is shown in the main window and the plugin got `notifications.opened` with the id.
    await toastClick(0, '.btn', 0);
    check('UI-notify-open', await until(8_000, async () => host.isViewShown(id) && await exists('.fh')) && await until(5_000, async () => (await events()).some(e => e.event === 'notifications.opened' && e.data.id === a.id))
      && await until(3_000, () => toasts().length === 0) && center.get(a.id)?.read === true);

    // UI-notify-mute: Mute <plugin> on a toast; the next post makes no toast and the bell does not grow.
    const b = await show(`{ title: 'Second notice', body: 'x' }`);
    await toastUp(0);
    const countBefore = await bellCount();
    check('UI-toast-mute-label', await toastText(0, '.bd > div .btn:nth-child(2)') === 'Mute Fixture UI');
    await toastClick(0, '.bd > div .btn', 1);
    check('UI-notify-mute', await until(5_000, () => host.prefs.isMuted(id)) && await until(3_000, () => toasts().length === 0));
    const c = await show(`{ title: 'Third notice' }`);
    await sleep(800);
    check('UI-notify-muted-quiet', toasts().length === 0 && center.get(c.id)?.read === true && center.get(b.id)?.read === false && (await bellCount()) === countBefore, `${countBefore} ${await bellCount()}`);
    host.prefs.setMuted(id, false);

    // UI-tile-mute: the tile menu's "Mute notifications" toggles the same switch.
    await click(h, '.rail .ri.host[title="Home"]');
    await until(3_000, () => exists('.tiles'));
    await sleep(500); // home.changed (the unmute above) redraws the tiles once
    const ctx = () => page(h, `document.querySelector('.tile[data-id="${id}"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 600, clientY: 400 })); true`);
    const muteItem = () => page<{ text: string; hidden: boolean } | null>(h, `(() => { const m = [...document.querySelectorAll('.menu .mi')].find(x => x.dataset.act === 'mute'); return m ? { text: m.textContent.trim(), hidden: m.hidden } : null; })()`);
    await ctx();
    await until(3_000, () => exists('.menu'));
    const m1 = await muteItem();
    await click(h, '.menu .mi[data-act="mute"]');
    const muted1 = await until(3_000, () => host.prefs.isMuted(id));
    await until(3_000, () => gone('.menu'));
    await sleep(500); // the tiles are redrawn with the new switch
    await ctx();
    await until(3_000, () => exists('.menu'));
    await until(3_000, async () => (await muteItem())?.text === 'Unmute notifications');
    const m2 = await muteItem();
    await click(h, '.menu .mi[data-act="mute"]');
    check('UI-tile-mute', m1?.text === 'Mute notifications' && m1.hidden === false && muted1 && m2?.text === 'Unmute notifications' && await until(3_000, () => !host.prefs.isMuted(id)), JSON.stringify([m1, muted1, m2]));
    await until(3_000, () => gone('.menu'));

    // UI-bell-list: newest first, the host item carries the ice tag, Mark all read clears the count.
    center.post({ kind: 'host' }, { title: 'Intel updated to 1.3.2', body: 'No new permissions.' });
    await closeToasts();
    await click(h, '.tile[data-id="' + id + '"]');
    await until(5_000, async () => host.isViewShown(id) && await exists('.fh'));
    await until(3_000, async () => (await bellCount()) === '2');
    await click(h, '.top .ib[title="Notifications"]');
    check('UI-bell-open', await until(5_000, () => exists('.npanel')) && h.layer.isRaised('main') && await until(3_000, () => Promise.resolve(!host.isViewShown(id))));
    const titles = await page<string[]>(h, `[...document.querySelectorAll('.npanel .ni b')].map(b => b.textContent)`);
    check('UI-bell-list', JSON.stringify(titles) === JSON.stringify(['Intel updated to 1.3.2', 'Third notice', 'Second notice', 'Hostile Loki x3 in 1DQ1-A']), JSON.stringify(titles));
    check('UI-bell-host-tag', await page<boolean>(h, `(() => { const first = document.querySelector('.npanel .ni'); return !!first && first.querySelector('.tag.ice')?.textContent.trim() === 'EVE-Cyno' && first.classList.contains('un'); })()`)
      && await page<boolean>(h, `document.querySelectorAll('.npanel .ni')[1].querySelector('.from').textContent.trim() === 'Fixture UI'`));
    check('UI-bell-unread-header', await page<string>(h, `document.querySelector('.npanel .nh span:last-child').textContent`) === '2 unread');
    await click(h, '.npanel .ni:last-child .btn');
    check('UI-bell-mark-read', await until(3_000, async () => (await bellCount()) === '0') && center.unread() === 0 && await page<boolean>(h, `!document.querySelector('.npanel .ni.un')`));
    // Escape closes the panel and the live view comes back; a click on a plugin item opens its view.
    const wc = h.mainWindow.hostView()!.webContents;
    wc.focus();
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    check('UI-bell-escape', await until(3_000, () => gone('.npanel')) && await until(3_000, () => Promise.resolve(host.isViewShown(id))) && !h.layer.isRaised('main'));

    // Toasts: at most 3 stack; each lasts about 6 s; the pointer over one pauses its timer.
    for (let i = 0; i < 4; i++) center.post({ kind: 'host' }, { title: `Notice ${i}` });
    await until(8_000, () => toasts().filter(t => t.shown).length >= 3);
    await sleep(500);
    check('UI-toast-max3', toasts().length === 3, String(toasts().length));
    const ys = toasts().map(t => t.win.getBounds().y).sort((x, y) => x - y);
    check('UI-toast-stack', ys[0] < ys[1] && ys[1] < ys[2]);
    await closeToasts();
    center.post({ kind: 'host' }, { title: 'Timed' });
    await toastUp(0);
    const t1 = Date.now();
    await toastPage(0, `window.evecyno.call('toast.hover', { id: ${JSON.stringify(center.list()[0].id)}, on: true }).then(() => true)`);
    await sleep(7_000);
    const heldOpen = toasts().length === 1;
    await toastPage(0, `window.evecyno.call('toast.hover', { id: ${JSON.stringify(center.list()[0].id)}, on: false }).then(() => true)`);
    const closedAfter = await until(9_000, () => toasts().length === 0);
    check('UI-toast-hover-pauses', heldOpen && closedAfter);
    center.post({ kind: 'host' }, { title: 'Untouched' });
    const t2 = Date.now();
    await until(10_000, () => toasts().length === 1);
    await until(10_000, () => toasts().length === 0);
    const life = Date.now() - t2;
    check('UI-toast-timeout', life >= 5_000 && life <= 8_500, String(life));
    void t1;
    // Dismiss, and Open on a host notice (the main window comes forward; nothing is sent to a plugin).
    center.post({ kind: 'host' }, { title: 'To dismiss', body: 'b' });
    await toastUp(0);
    check('UI-toast-host-markup', await toastText(0, '.bd > .tag.ice') === 'EVE-Cyno' && (await toastText(0, '.th3')).startsWith('Notice from EVE-Cyno')
      && await toastPage<boolean>(0, `[...document.querySelectorAll('.bd .btn')][1].hidden === true`));
    await toastClick(0, '.bd .btn', 2);
    check('UI-toast-dismiss', await until(3_000, () => toasts().length === 0));
    h.main()!.minimize();
    center.post({ kind: 'host' }, { title: 'Open me' });
    await toastUp(0);
    await toastClick(0, '.bd .btn', 0);
    check('UI-toast-host-open', await until(5_000, () => toasts().length === 0) && await until(5_000, () => !h.main()?.isMinimized() && !!h.main()?.isVisible()));

    // UI-esi-paused: the sidecar's esi.paused event: one neutral host toast and an `ESI paused` status item; it goes back to `ESI ok`.
    const sofar = center.list().length;
    cynod.emit('esi.paused', { pluginId: id, until: Date.now() + 3_000 });
    check('UI-esi-paused', await toastUp(0) && center.list().length === sofar + 1 && (await toastText(0, '.bd > b')) === 'ESI requests paused'
      && (await toastText(0, '.bd > span:nth-of-type(2)')).includes('counts against every plugin') && !/caused|broke/i.test(await toastText(0, '.bd > span:nth-of-type(2)'))
      && await until(3_000, async () => (await statusTexts()).includes('ESI paused · 1')), JSON.stringify([center.list().length - sofar, await toastText(0, '.bd > b').catch(() => '?')]));
    check('UI-esi-ok-again', await until(8_000, async () => (await statusTexts()).includes('ESI ok')));
    await closeToasts();

    // UI-gave-up
    cynod.emit('cynod.gave_up');
    check('UI-gave-up', await until(3_000, async () => (await statusTexts()).includes('Service stopped')) && await toastUp(0)
      && (await toastText(0, '.bd > b')) === "EVE-Cyno's background service stopped"
      && await page<boolean>(h, `[...document.querySelectorAll('.top .st .sti')].find(e => e.textContent.trim() === 'Service stopped').style.getPropertyValue('--sc') === 'var(--c-bad)'`));
    await closeToasts();

    // a toast page whose renderer dies closes its window (no blank always-on-top frame for the rest of the timer)
    center.post({ kind: 'host' }, { title: 'Crash test notice', severity: 'normal' });
    if (await toastUp(0)) {
      const twc = h.toasts.open()[0].view.webContents;
      void crashRenderer(twc).catch(() => undefined);
      check('UI-toast-crash-closes-window', await until(5_000, () => Promise.resolve(h.toasts.open().length === 0)));
    } else check('UI-toast-crash-closes-window', false, 'no toast');
    await closeToasts();

    // UI-clipboard-indicator: a stub port stands in for the system clipboard.
    await host.registry.activate(cid);
    await until(10_000, () => host.isReady(cid));
    await until(10_000, () => host.clipboard.holds(cid)); // the fixture subscribed
    const readsBefore = stubReads;
    host.clipboard.setEnabled(cid, true);
    check('UI-clipboard-indicator', await until(5_000, async () => (await statusTexts()).includes('Clipboard')) && await until(3_000, () => Promise.resolve(stubReads > readsBefore)));
    host.clipboard.pendingRound(true); // a sign-in round holds the clipboard
    check('UI-clipboard-indicator-paused', await until(5_000, async () => (await statusTexts()).includes('Clipboard paused')));
    host.clipboard.pendingRound(false);
    check('UI-clipboard-indicator-resumed', await until(5_000, async () => (await statusTexts()).includes('Clipboard') && !(await statusTexts()).includes('Clipboard paused')));
    host.clipboard.setEnabled(cid, false);
    check('UI-clipboard-indicator-off', await until(5_000, async () => !(await statusTexts()).some(t => t.startsWith('Clipboard'))));

    // UI-status-plugin: a plugin's status item is a `.sti` with its text; one with a command runs it on click.
    await host.evalIn(id, `eveCyno.status.set({ id: 'live', text: 'Intel live', tooltip: 'Live feed', command: 'ui.ping' })`);
    check('UI-status-plugin', await until(3_000, async () => (await statusTexts()).includes('Intel live'))
      && await page<boolean>(h, `(() => { const e = [...document.querySelectorAll('.top .st .sti')].find(x => x.textContent.trim() === 'Intel live'); return !!e && e.title === 'Live feed' && e.classList.contains('c-intel') && e.style.getPropertyValue('--sc') === 'var(--pc)'; })()`));
    await host.evalIn(id, 'window.__events.length = 0; true');
    await page(h, `[...document.querySelectorAll('.top .st .sti')].find(x => x.textContent.trim() === 'Intel live').click(); true`);
    check('UI-status-command', await until(5_000, async () => (await events()).some(e => e.event === 'command')));
    await host.registry.setEnabled(id, false);
    check('UI-status-plugin-off', await until(3_000, async () => !(await statusTexts()).includes('Intel live')));
    await host.registry.setEnabled(id, true);

    // Narrow mode (below 1200 DIP): host rows only, in short form (the plugin's item and the long texts are gone).
    h.main()!.setBounds(onPrimary({ x: 100, y: 100, width: 1000, height: 700 }));
    check('UI-status-narrow', await until(5_000, async () => (await statusTexts()).join() === 'ESI,Service'), (await statusTexts()).join());
    h.main()!.setBounds(onPrimary({ x: 100, y: 100, width: 1280, height: 740 }));
    check('UI-status-wide-again', await until(5_000, async () => (await statusTexts()).includes('Intel live') && (await statusTexts()).includes('Service stopped')));

    // The rows of a plugin that is not running (suspended, crashed) are not shown
    const stV: ViewState[] = [];
    host.onView(e => { if (e.pluginId === id) stV.push(e.state); });
    host.registry.suspend(id);
    check('UI-status-not-running-suspended', await until(5_000, () => Promise.resolve(host.registry.state(id) === 'suspended')) && await until(3_000, async () => !(await statusTexts()).includes('Intel live')), host.registry.state(id));
    await host.registry.activate(id);
    check('UI-status-running-again', await until(10_000, () => host.isReady(id)) && await until(5_000, async () => (await statusTexts()).includes('Intel live')));
    let rowAtCrash: boolean | undefined;
    host.onView(e => { if (e.pluginId === id && e.state === 'crashed') rowAtCrash = h.status.rows().some(r => r.id.startsWith(`p:${id}:`)); });
    await crashPlugin(host, id, stV);
    check('UI-status-not-running-crashed', rowAtCrash === false, String(rowAtCrash));
    await host.restart(id);
    check('UI-status-after-crash-restart', await until(10_000, () => host.isReady(id)) && await until(5_000, async () => (await statusTexts()).includes('Intel live')));

    // a pop-out that is opened or focused later sits at the toasts' level, so the toasts are raised again (z-order is not readable: the calls are).
    const c0 = center.post({ kind: 'host' }, { title: 'Stay on top' });
    await toastUp(0);
    const tw = toasts()[0].win;
    let tops = 0;
    const origTop = tw.moveTop.bind(tw);
    tw.moveTop = () => { tops++; origTop(); };
    await h.popouts.open(id);
    await h.popouts.open(id); // focuses the open one
    check('UI-toast-reraised-popout', tops >= 1 && !tw.isDestroyed() && tw.isAlwaysOnTop(), String(tops));
    void c0;
    h.popouts.close(id);
    await closeToasts();

    // UI-toast-where: the stack goes to the corner of the display the active EVE client is on; without one, the main window's corner.
    {
      const pd = h.screen.displays().find(d => d.primary) ?? h.screen.displays()[0];
      const k = process.platform === 'win32' ? pd.scaleFactor : 1; // Windows converts the snapshot's pixels with the real screen; Linux with the fake displays (scale 1)
      let lastShownMs = -1;
      const corner = async (src: Parameters<typeof h.toasts.setSnapshot>[0], title: string, wait = 8_000): Promise<{ x: number; y: number } | undefined> => {
        await closeToasts();
        h.toasts.setSnapshot(src);
        const t0 = Date.now();
        center.post({ kind: 'host' }, { title });
        if (!(await until(wait, async () => !!toasts()[0]?.shown))) return undefined;
        lastShownMs = Date.now() - t0;
        await toastUp(0);
        await sleep(300);
        const b = toasts()[0]?.win.getBounds();
        return b ? { x: b.x + b.width, y: b.y + b.height } : undefined;
      };
      // Two fake displays side by side on the real screen: the left half is the primary (the main window mostly sits on it), the client goes on the right one.
      const half = Math.floor(pd.bounds.width / 2), full = pd.bounds.height, bar = Math.min(40, Math.floor(full / 20));
      const fakeDisp = (id: number, x: number, w: number, primary: boolean): ScreenDisplay => ({ id, label: `Fake-${id}`, bounds: { x, y: pd.bounds.y, width: w, height: full }, workArea: { x, y: pd.bounds.y, width: w, height: full - bar }, scaleFactor: 1, primary });
      const d1 = fakeDisp(901, pd.bounds.x, half, true), d2 = fakeDisp(902, pd.bounds.x + half, pd.bounds.width - half, false);
      fakeDisplays = [d1, d2];
      const px2 = { x: Math.round((d2.bounds.x + 50) * k), y: Math.round((pd.bounds.y + 50) * k), w: Math.round(400 * k), h: Math.round(300 * k) };
      const snap = (kind: 'client' | 'login') => ({ windows: [{ id: 5, kind, title: '', character: '', ...px2, minimized: false }], active: 5 });
      const wa = d2.workArea, mbd = d1.workArea; // the game's display; the main window's display
      const near = (c: { x: number; y: number } | undefined, r: Rect) => !!c && Math.abs(c.x - (r.x + r.width - 40)) <= 2 && Math.abs(c.y - (r.y + r.height - 50)) <= 2;
      const game = await corner(async () => snap('client'), 'Where game');
      check('UI-toast-where-game', near(game, wa) && !near(game, mbd), JSON.stringify([game, wa]));
      const login = await corner(async () => snap('login'), 'Where login');
      check('UI-toast-where-login-ignored', near(login, mbd), JSON.stringify([login, mbd]));
      const failedSnap = await corner(() => Promise.reject(new Error('sidecar down')), 'Where failed');
      check('UI-toast-where-fallback-failure', near(failedSnap, mbd), JSON.stringify([failedSnap, mbd]));
      const hung = await corner(() => new Promise<never>(() => {}), 'Where hung', 3_000);
      const lag = lastShownMs; // post to shown: the 300 ms limit plus the page's own first paint
      check('UI-toast-where-fallback-timeout', near(hung, mbd) && lag >= 250 && lag < 1_500, JSON.stringify([hung, mbd, lag]));
      // Placements keep post order even when the first answer is the slow one; closeAll() cancels placements that still wait.
      await closeToasts();
      let calls = 0;
      h.toasts.setSnapshot(() => (++calls === 1 ? new Promise(r => setTimeout(() => r(null), 250)) : Promise.resolve(snap('client'))));
      const pa = center.post({ kind: 'host' }, { title: 'Order A' }), pb = center.post({ kind: 'host' }, { title: 'Order B' });
      const ids = [pa, pb].map(x => ('id' in x ? x.id : ''));
      await until(8_000, async () => toasts().filter(t => t.shown).length === 2);
      const nb = toasts()[1]?.win.getBounds();
      check('UI-toast-where-order', JSON.stringify(toasts().map(t => t.id)) === JSON.stringify(ids) && !!nb && near({ x: nb.x + nb.width, y: nb.y + nb.height }, wa), JSON.stringify([toasts().map(t => t.id), ids, nb]));
      await closeToasts();
      h.toasts.setSnapshot(() => new Promise(r => setTimeout(() => r(null), 200)));
      center.post({ kind: 'host' }, { title: 'Cancelled' });
      h.toasts.closeAll();
      await sleep(900);
      check('UI-toast-closeall-cancels-pending', toasts().length === 0, String(toasts().length));
      h.toasts.setSnapshot(async () => null);
      fakeDisplays = null;
      await closeToasts();
    }

    // a toast call is answered for a toast page only
    check('UI-toast-calls-guarded', await page<string>(h, `window.evecyno.call('toast.dismiss', { id: 'n1' }).then(() => 'ok', e => e.code)`) === 'not_permitted');

    // Privacy: no notification text reached this process's logs.
    check('UI-notify-not-logged', !logged.filter(l => !/^(PASS|FAIL) /.test(l)).some(l => /Hostile Loki|Second notice|Third notice|Stay on top|Intel updated/.test(l)));
    host.prefs.setMuted(id, false);
  } catch (e) { check('UI-notify-run', false, String((e as Error)?.message ?? e).slice(0, 300)); }
  clearTimeout(timer);
  if (failed.length > 0) return done(false, failed.join(', '));
  done(true); // prints TEST_PASS
}

// ---- ui-prompt: the permission prompt, the queue and the plugin reset ---------------------------------------------------
// The product starts with the real UiPrompter. Plugins are temp copies of the ui fixtures with the permissions each case needs. The picker's
// characters are two fake pilots (the test vault is empty); their names are the ones the no-names check knows, and nothing here prints a name or an id.

const FAKE_PILOTS = [{ id: 7001, name: 'Pilot One' }, { id: 7002, name: 'Ąśka Test' }];
const ESI_SCOPE = 'esi-location.read_location.v1';
const NET = ['https://data.eve-cyno.dev'];

export async function runUiPromptTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 420_000);
  const strays: BrowserWindow[] = [];
  try {
    clearWindowSpots();
    // The test profile persists between runs (grants.json, issued-keys.json): every run uses plugin ids of its own.
    const run = Date.now().toString(36);
    const pid = (tag: string): string => `dev.evecyno.test.${tag}${run}`;
    let pilots = FAKE_PILOTS; // the picker's vault; a case may empty it
    const h = await start({ hidden: false, dirs: [], characters: () => pilots });
    const host = h.host;
    const userData = app.getPath('userData');
    check('UI-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    const main = h.main()!;

    // Overlays: the prompt hides every plugin overlay while it shows (OverlayManager.hideAll / restoreAll, reason `prompt`).
    const hides: string[] = [], restores: string[] = [];
    const ov = host.os.overlays;
    const hideAll = ov.hideAll.bind(ov), restoreAll = ov.restoreAll.bind(ov);
    ov.hideAll = r => { hides.push(r); hideAll(r); };
    ov.restoreAll = r => { restores.push(r); restoreAll(r); };

    // Plugins: temp copies of the fixtures with the permissions the case needs.
    const rewrite = (dir: string, id: string, perms: Record<string, unknown>, o: { version?: string; background?: boolean; color?: string } = {}): void => {
      const f = path.join(dir, 'plugin.json');
      const m = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
      m.id = id; m.name = `Plugin ${id.split('.').pop()!.replace(run, '')}`; m.version = o.version ?? '0.0.1'; m.permissions = perms;
      if (o.background) m.background = true; else delete m.background;
      if (o.color) m.color = o.color;
      fs.writeFileSync(f, JSON.stringify(m, null, 2));
    };
    const dirs = new Map<string, string>();
    const add = (id: string, perms: Record<string, unknown>, o: { version?: string; background?: boolean; src?: string; color?: string } = {}): boolean => {
      const dir = copyPlugin(o.src ?? FIXTURE, id);
      rewrite(dir, id, perms, o);
      dirs.set(id, dir);
      return host.registry.addPluginDir(dir).ok;
    };
    const update = (id: string, perms: Record<string, unknown>, version: string): void => rewrite(dirs.get(id)!, id, perms, { version });
    const preGrant = async (id: string): Promise<void> => { await ensureGrant(host.grants, new ScriptedPrompter([{ decision: 'allow' }]), host.registry.manifestOf(id)!, {}); };
    const ask = (id: string): void => { void host.registry.activate(id).catch(() => {}); };

    const cur = () => h.prompts.current();
    const mexists = (sel: string) => page<boolean>(h, `!!document.querySelector(${JSON.stringify(sel)})`);
    const mtext = (sel: string) => page<string>(h, `(document.querySelector(${JSON.stringify(sel)})?.textContent ?? '').trim()`);
    const count = (sel: string) => page<number>(h, `document.querySelectorAll(${JSON.stringify(sel)}).length`);
    const btnJs = (label: string) => `[...document.querySelectorAll('.dlg-f .btn')].find(b => b.textContent.trim() === ${JSON.stringify(label)})`;
    const hasBtn = (label: string) => page<boolean>(h, `!!${btnJs(label)}`);
    const btnDis = (label: string) => page<boolean>(h, `!!${btnJs(label)}?.classList.contains('dis')`);
    const clickBtn = (label: string) => pageG<boolean>(h, `(() => { const b = ${btnJs(label)}; if (!b) return false; b.click(); return true; })()`);
    const labels = () => page<string[]>(h, `[...document.querySelectorAll('.dlg-f .btn')].map(b => b.textContent.trim())`);
    const shown = async (id: string) => { const ok = await until(10_000, () => cur()?.pluginId === id) && await until(5_000, () => mexists('.scrim .dlg')); await sleep(650); return ok; }; // a new dialog ignores its buttons for 500 ms
    const quiet = async () => await until(10_000, async () => cur() === null && await page<boolean>(h, `!document.querySelector('.scrim')`));
    const setSize = async (width: number, height: number): Promise<boolean> => {
      main.setBounds(onPrimary({ x: 100, y: 100, width, height }));
      return until(5_000, () => near(main.getContentBounds().width, width) && near(main.getContentBounds().height, height));
    };
    const popPage = (id: string) => h.popouts.hostView(id)?.webContents;
    const pop = <T>(id: string, js: string): Promise<T> => { const wc = popPage(id); return wc ? wc.executeJavaScript(js) as Promise<T> : Promise.reject(new Error('no pop-out page')); };
    const popUp = (id: string) => { const wc = popPage(id); return !!wc && !wc.isLoading() && wc.getURL().startsWith('eve-host://app/popout.html'); };
    const popBooted = async (id: string) => { try { return await pop<string | undefined>(id, 'document.body.dataset.booted') === 'true'; } catch { return false; } };
    const popOpen = async (id: string) => { void h.popouts.open(id); return await until(10_000, () => h.popouts.isOpen(id)) && await until(10_000, () => popUp(id)) && await until(10_000, () => popBooted(id)); };
    const crashWc = (wc: WebContents): Promise<boolean> => crashRenderer(wc).then(() => true, () => false);
    // The pop-out spot as windows.json keeps it (the manager flushes it when a pop-out closes).
    const popSpot = (id: string): { open?: boolean; pinned?: boolean } | undefined => {
      try { return (JSON.parse(fs.readFileSync(path.join(userData, 'windows.json'), 'utf8')) as { popouts?: Record<string, { open?: boolean; pinned?: boolean }> }).popouts?.[id]; } catch { return undefined; }
    };

    // ---- UI-prompt-install: the main window shows the dialog; the title bar is ice; overlays hide; Allow starts the plugin ----------------
    const pi = pid('pi');
    check('UI-prompt-add', add(pi, { characters: 'all', network: NET }));
    main.focus();
    await until(5_000, () => Promise.resolve(main.isFocused()));
    ask(pi);
    check('UI-prompt-install-shown', await shown(pi) && cur()?.item.kind === 'install');
    check('UI-prompt-install-titlebar', await mexists('.win.wrq > .tb.rqs .ctx.rq') && await mtext('.tb .ctx.rq') === 'Permission request · Plugin pi' && await mtext('.tb .nm') === 'EVE-CYNO');
    const sum = await mtext('.dlg .sum');
    check('UI-prompt-install-summary', sum.includes('See all your characters') && sum.includes('Contact 1 server') && await mtext('.dlg .sum .sl') === 'Asks for', `sum=${JSON.stringify(sum)} sl=${JSON.stringify(await mtext('.dlg .sum .sl'))}`);
    check('UI-prompt-install-parts', await mexists('.dlg .pbox') && await count('.dlg .req') === 2 && (await mtext('.dlg .pbox b')) === 'Plugin pi' && (await mtext('.dlg-h')).startsWith('Permission request'));
    check('UI-prompt-install-buttons', JSON.stringify(await labels()) === JSON.stringify(['Deny', 'Allow for selected characters only', 'Allow']), JSON.stringify(await labels()));
    // Under the scrim the keyboard cannot reach the search, the rail or the tiles (the scrim stops only the pointer)
    check('UI-prompt-scrim-keyboard-inert', await page<boolean>(h, `['.top', '.shell'].every(s => document.querySelector(s).inert === true) && (() => { const t = document.querySelector('.top [tabindex="0"]'); if (!t) return true; t.focus(); return document.activeElement !== t; })()`));
    check('UI-prompt-install-overlays-hidden', hides.join() === 'prompt' && restores.length === 0, `${hides.join()} / ${restores.join()}`);
    await clickBtn('Allow');
    check('UI-prompt-install-allow', await until(10_000, () => host.registry.state(pi) === 'running') && host.grants.get(pi)?.granted.characters === 'all' && host.grants.get(pi)?.granted.network.length === 1);
    check('UI-prompt-scrim-inert-removed', await quiet() && await page<boolean>(h, `!document.querySelector('.shell').inert && !document.querySelector('.top').inert`));
    check('UI-prompt-install-restored', await quiet() && await mexists('.win.wrq') === false && await mexists('.tb.rqs') === false && await mexists('.tb .ctx.rq') === false && await mtext('.tb .nm') === 'EVE-CYNO' && restores.join() === 'prompt', restores.join());

    // ---- UI-prompt-update: only the new row, "Unchanged since", "Don't allow" turns it off for good --------------------------------------
    const pu = pid('pu');
    add(pu, { overlays: true });
    await preGrant(pu);
    update(pu, { overlays: true, hotkeys: true }, '0.0.2');
    void host.registry.reload(pu).catch(() => {});
    check('UI-prompt-update-shown', await shown(pu) && cur()?.item.kind === 'update');
    check('UI-prompt-update-rows', await count('.dlg .req.new') === 1 && (await mtext('.dlg .req.new b')).startsWith('NEW:') && (await mtext('.dlg')).includes('Unchanged since 0.0.1') && (await mtext('.dlg-h')).startsWith('Permission update'));
    check('UI-prompt-update-titlebar', await mtext('.tb .ctx.rq') === 'Permission update · Plugin pu');
    check('UI-prompt-update-buttons', JSON.stringify(await labels()) === JSON.stringify(["Don't allow", 'Allow update']), JSON.stringify(await labels()));
    await clickBtn("Don't allow");
    check('UI-prompt-update-denied', await until(10_000, () => host.registry.state(pu) === 'disabled') && host.grants.get(pu)?.deniedVersion === '0.0.2' && await quiet());
    await host.registry.startAll(); // a restart of the host: the denied version is not asked again
    await until(5_000, () => host.registry.state(pu) === 'disabled' && host.registry.disabledBy(pu) === 'consent');
    await sleep(500);
    check('UI-prompt-update-not-asked-again', cur() === null && !h.prompts.has(pu) && host.registry.state(pu) === 'disabled');

    // ---- UI-prompt markers: "Keep <version>" only when the host names an old version to keep, "signed" only for a marketplace
    // install, the "Not signed" row and the identity row. Crafted views go through the queue; the host's own builder is covered by selftest-prompts.
    const pm = pid('pm');
    const mview = (o: Partial<PromptView>): PromptView => ({
      id: h.prompts.reserve(), pluginId: pm, name: 'Plugin pm', author: 'Vael Industries', version: '1.1.0', colorClass: 'c-intel', kind: 'update',
      lines: [{ kind: 'hotkeys', title: 'Register hotkeys', detail: 'Keys that work while EVE is in front.', mono: [], new: true }], unchanged: [], previousVersion: '1.0.3',
      charactersAsked: false, ...o,
    });
    const sub = () => mtext('.dlg .pbox .sub');
    const mark = async (o: Partial<PromptView>): Promise<void> => {
      const v = mview(o);
      void h.prompts.enqueue(pm, v, v.id).catch(() => {});
      await shown(pm);
    };
    const answer = async (label: string): Promise<boolean> => (await clickBtn(label)) && await quiet();

    await mark({ source: 'market', keepVersion: '1.0.3' });
    check('UI-prompt-keep', JSON.stringify(await labels()) === JSON.stringify(['Keep 1.0.3', 'Allow update'])
      && (await mtext('.dlg .lead')) === 'Only what is new is listed. Keep 1.0.3 runs the old version with its old permissions.', JSON.stringify(await labels()));
    check('UI-prompt-signed', (await sub()) === 'by Vael Industries · v1.1.0 (update from v1.0.3) · signed' && !(await mexists('.dlg .sum.bad')), await sub());
    check('UI-prompt-keep-answers', await answer('Keep 1.0.3'));

    await mark({ source: 'manual', previousVersion: undefined, kind: 'install', keepVersion: undefined, lines: mview({}).lines.map(l => ({ ...l, new: undefined })) });
    check('UI-prompt-not-signed', (await sub()) === 'by Vael Industries · unverified · v1.1.0 · not signed'
      && await page<boolean>(h, `(() => { const r = document.querySelector('.dlg .sum.bad'); return !!r && r.querySelector('.sl').textContent === 'Not signed' && r.nextElementSibling?.classList.contains('sum') && r.nextElementSibling.querySelector('.sl').textContent === 'Asks for'; })()`), await sub());
    // nowhere in the dialog does "signed" stand without "not" before it (the "Not signed" row and "· not signed" only)
    check('UI-prompt-not-signed-no-signed-word', await page<boolean>(h, `!/(?<!not )\\bsigned/i.test(document.querySelector('.dlg').textContent)`), await mtext('.dlg'));
    check('UI-prompt-not-signed-answers', await answer('Deny'));

    for (const [tag, src] of [['bundled', 'bundled'], ['none', undefined]] as const) {
      await mark({ ...(src ? { source: src } : {}), keepVersion: undefined });
      check(`UI-prompt-no-marker-${tag}`, (await sub()) === 'by Vael Industries · v1.1.0 (update from v1.0.3)' && !(await mexists('.dlg .sum.bad')), await sub());
      check(`UI-prompt-no-keep-${tag}`, JSON.stringify(await labels()) === JSON.stringify(["Don't allow", 'Allow update'])
        && (await mtext('.dlg .lead')).includes('stays off until you do'), JSON.stringify(await labels()));
      await answer("Don't allow");
    }
    // An in-place escalation of a marketplace plugin (the host sends no keepVersion): "signed" stays, "Keep" never appears.
    await mark({ source: 'market', keepVersion: undefined });
    check('UI-prompt-escalation-in-place', (await sub()).endsWith('signed') && !(await hasBtn('Keep 1.0.3')) && await hasBtn("Don't allow"), JSON.stringify(await labels()));
    await answer("Don't allow");

    const idc = (i: UpdateIdentity): Partial<PromptView> => ({ source: 'market', keepVersion: '1.0.3', identity: i });
    await mark(idc({ manual: true }));
    check('UI-prompt-identity-manual', await page<boolean>(h, `(() => { const r = [...document.querySelectorAll('.dlg .sum.bad')].find(x => x.querySelector('.sl').textContent === 'Changed'); return !!r && r.textContent.includes('did not come from the marketplace'); })()`));
    await answer('Keep 1.0.3');
    const idText = (label: string) => page<string>(h, `[...document.querySelectorAll('.dlg .sum.bad')].find(x => x.querySelector('.sl').textContent === ${JSON.stringify(label)})?.querySelector(':scope > span:not(.sl)').textContent ?? ''`);
    await mark(idc({ manual: false, author: { from: 'Vael Industries', to: 'Brin Works' } }));
    check('UI-prompt-identity-author', (await idText('Changed')) === 'Author changes from “Vael Industries” to “Brin Works”.', await idText('Changed'));
    await answer('Keep 1.0.3');
    // A look-alike author (Cyrillic a in "Vael") is flagged and spelled with its code points; the text goes in as text, never markup.
    await mark(idc({ manual: false, author: { from: 'Vael Industries', to: 'Vаel Industries', lookalike: true } }));
    check('UI-prompt-identity-lookalike', (await idText('Looks alike')) === 'Author changes from “Vael Industries” to “Vаel Industries” (U+0061 becomes U+0430). The new text looks like the old one but is spelled differently.', await idText('Looks alike'));
    await answer('Keep 1.0.3');
    // A look-alike in plain ASCII (l and I, rn and m) is spelled out too: the characters that differ, with their code points
    await mark(idc({ manual: false, author: { from: 'Vael Industries', to: 'VaeI Industries', lookalike: true }, name: { from: 'Modern Intel', to: 'Modem Intel', lookalike: true } }));
    check('UI-prompt-identity-lookalike-ascii', (await idText('Looks alike')) === 'Author changes from “Vael Industries” to “VaeI Industries” (U+006C becomes U+0049). Name changes from “Modern Intel” to “Modem Intel” (U+0072 U+006E becomes U+006D). The new text looks like the old one but is spelled differently.', await idText('Looks alike'));
    await answer('Keep 1.0.3');
    // A curly quote in a name cannot fake where the quoted text ends: it is shown by its code point
    await mark(idc({ manual: false, name: { from: 'Market Watch', to: 'Market Watch” to “Market Watch' } }));
    check('UI-prompt-identity-quotes', (await idText('Changed')) === 'Name changes from “Market Watch” to “Market Watch[U+201D] to [U+201C]Market Watch”.', await idText('Changed'));
    await answer('Keep 1.0.3');
    // final-fix-B 6: the marks that only print like a double quote are shown by their code points too (modifier letters U+02BA, U+02DD, U+02EE, Hebrew gershayim U+05F4,
    // the reversed low quote U+2E42, the ornamental quotes U+1F676 to U+1F678), whichever of them a name holds
    await mark(idc({ manual: false, name: { from: 'Market Watch', to: 'Market Watch\u02EE to \u02BAMarket\u05F4 Watch\u02DD\u2E42\u{1F676}\u{1F678}' } }));
    check('UI-prompt-identity-quotes-more', (await idText('Changed')) === 'Name changes from “Market Watch” to “Market Watch[U+02EE] to [U+02BA]Market[U+05F4] Watch[U+02DD][U+2E42][U+1F676][U+1F678]”.', await idText('Changed'));
    await answer('Keep 1.0.3');
    await mark({ ...idc({ manual: false, name: { from: 'Market Watch', to: '<img src=x onerror=window.__xss=1>' } }) });
    check('UI-prompt-identity-text-only', await page<boolean>(h, `!document.querySelector('.dlg img') && window.__xss === undefined && document.querySelector('.dlg').textContent.includes('<img src=x onerror=window.__xss=1>')`));
    await answer('Keep 1.0.3');

    // ---- UI-prompt-selected: the picker lists the vault's characters; the grant is the chosen ones --------------------------------
    const ps = pid('ps');
    add(ps, { characters: 'all' });
    ask(ps);
    check('UI-prompt-selected-shown', await shown(ps));
    await clickBtn('Allow for selected characters only');
    await sleep(650);
    check('UI-prompt-picker', await until(5_000, () => mexists('.dlg .g2c')) && await count('.dlg .g2c .hr') === FAKE_PILOTS.length && (await mtext('.dlg h2')) === 'Which characters can Plugin ps see?' && (await mtext('.dlg .g2c h4')) === 'CHARACTERS · 2');
    check('UI-prompt-picker-zero-disabled', await hasBtn('Allow for 0 characters') && await btnDis('Allow for 0 characters'));
    check('UI-prompt-picker-chk-empty', await page<boolean>(h, `(() => { const c = [...document.querySelectorAll('.dlg .g2c .hr .chk')]; return c.length > 0 && c.every(x => !x.classList.contains('on') && !x.querySelector('svg')); })()`));
    { const r = await page<CursorReport>(h, cursorJs()); check('UI-cursor-prompt', cursorOk(r, true), JSON.stringify(r)); }
    const first = await page<string>(h, `(() => { const r = document.querySelector('.dlg .g2c .hr'); r.click(); return r.dataset.id; })()`);
    check('UI-prompt-picker-count', await hasBtn('Allow for 1 character') && !(await btnDis('Allow for 1 character')));
    check('UI-prompt-picker-chk-on', await page<boolean>(h, `(() => { const c = document.querySelector('.dlg .g2c .hr .chk'); return c.classList.contains('on') && !!c.querySelector('svg'); })()`));
    await clickBtn('Allow for 1 character');
    const g = await until(10_000, () => host.grants.get(ps)?.granted.characters === 'selected') ? host.grants.get(ps)!.granted : undefined;
    check('UI-prompt-selected', !!g && g.selected.length === 1 && String(g.selected[0]) === first && await quiet());
    // the page cannot name a character the vault does not have, nor answer a prompt that is not on screen
    const bad = await page<string>(h, `window.evecyno.call('prompt.answer', { id: 'p999', decision: 'allow', selected: [1] }).then(() => 'ok', e => e.code)`);
    check('UI-prompt-answer-validated-idle', bad === 'bad_params', bad);

    // A usable vault with no character in it: the picker says so and offers Allow for all (the plugin asks for all), Back and Deny
    pilots = [];
    const pz = pid('pz');
    add(pz, { characters: 'all' });
    ask(pz);
    check('UI-prompt-empty-shown', await shown(pz));
    await clickBtn('Allow for selected characters only');
    await sleep(650);
    check('UI-prompt-picker-empty', await until(5_000, async () => (await mtext('.dlg .lead')) === 'No characters yet. Use Add characters to sign one in, or choose Allow for all.')
      && !(await mexists('.dlg .g2c')) && JSON.stringify(await labels()) === JSON.stringify(['Back', 'Deny', 'Add characters', 'Allow for all']), `${await mtext('.dlg .lead')} | ${JSON.stringify(await labels())}`);
    await clickBtn('Deny');
    await quiet();
    pilots = FAKE_PILOTS;

    // ---- UI-prompt-gate: a long list is read to its end before Allow unlocks; a short one is allowed at once --------------------------
    const pg = pid('pg');
    const twelve = { characters: 'all', esi: [ESI_SCOPE], network: NET, logs: ['gamelogs'], clipboard: ['read'], windowThumbnails: true, overlays: true, hotkeys: true, notifications: true, ai: true, account: true, storage: { quotaMB: 9 } };
    add(pg, twelve);
    check('UI-prompt-gate-size', await setSize(960, 600));
    ask(pg);
    // a dev.evecyno.* fixture counts as bundled in a test build, and its notifications kind is pre-granted: the prompt draws 11 of the 12 lines
    check('UI-prompt-gate-shown', await shown(pg) && cur()?.item.lines.length === 11, String(cur()?.item.lines.length));
    check('UI-prompt-gate-locked', await mexists('.dlg.cmp .dlg-l') && await hasBtn('Review all to allow') && await btnDis('Review all to allow') && await btnDis('Allow for selected characters only'));
    {
      // The scrollbar thumb drags with a real mouse: the list is moved by `.in` (inline top), not natively scrolled.
      const innerTop = () => page<number>(h, `(() => { const i = document.querySelector('.dlg-l .in'); return i ? parseFloat(i.style.top || '0') : NaN; })()`);
      const t0 = (await centerOf(h, '.dlg-l .thumb'))!;
      await pointerInput.move(h, t0.x, t0.y); await pointerInput.down(h, t0.x, t0.y);
      await pointerInput.glide(h, t0.x, t0.y, t0.x, t0.y + 24); await pointerInput.up(h, t0.x, t0.y + 24);
      const moved = await innerTop();
      check('UI-prompt-gate-thumb-drag', moved < 0 && !(await mexists('.dlg-l.end')) && await btnDis('Review all to allow'), String(moved));
      const t1 = (await centerOf(h, '.dlg-l .thumb'))!;
      await pointerInput.move(h, t1.x, t1.y); await pointerInput.down(h, t1.x, t1.y);
      await pointerInput.glide(h, t1.x, t1.y, t1.x, t1.y - 200); await pointerInput.up(h, t1.x, t1.y - 200);
      check('UI-prompt-gate-thumb-drag-back', (await innerTop()) === 0, String(await innerTop()));
    }
    const key = (k: string) => page<boolean>(h, `(() => { const l = document.querySelector('.dlg-l'); l.focus(); l.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true })); return true; })()`);
    await key('PageDown');
    check('UI-prompt-gate-pagedown-still-locked', await hasBtn('Review all to allow') && await btnDis('Review all to allow') && !(await mexists('.dlg-l.end')));
    await key('End');
    check('UI-prompt-gate-end-unlocks', await until(3_000, async () => await hasBtn('Allow') && !(await btnDis('Allow'))) && await mexists('.dlg-l.end') && !(await btnDis('Allow for selected characters only')));
    check('UI-prompt-gate-lead', (await mtext('.dlg .lead')) === 'Read the whole list. Allow unlocks at the end.');
    await setSize(1100, 600);
    check('UI-prompt-gate-resize-relocks', await until(5_000, async () => await hasBtn('Review all to allow') && await btnDis('Review all to allow')));
    await sleep(650);
    await clickBtn('Deny');
    await quiet();
    check('UI-prompt-gate-wide-size', await setSize(1280, 800));
    const p3 = pid('p3');
    add(p3, { characters: 'all', network: NET, notifications: true });
    ask(p3);
    check('UI-prompt-gate-fits', await shown(p3) && cur()?.item.lines.length === 2 && !(await mexists('.dlg.cmp')) && await hasBtn('Allow') && !(await btnDis('Allow')) && !(await hasBtn('Review all to allow')));
    await clickBtn('Deny');
    await quiet();

    // ---- UI-prompt-review-fronts: three plugins ask at once, one prompt shows; "Review" on a tile moves that plugin's prompt next --------
    const [q1, q2, q3] = [pid('q1'), pid('q2'), pid('q3')];
    for (const id of [q1, q2, q3]) add(id, { network: NET });
    ask(q1); ask(q2); ask(q3);
    check('UI-prompt-queue-one-at-a-time', await shown(q1) && h.prompts.has(q2) && h.prompts.has(q3) && await count('.scrim .dlg') === 1);
    const states = await page<string[]>(h, `window.evecyno.call('home.list', {}).then(l => ${JSON.stringify([q1, q2, q3])}.map(id => l.find(i => i.id === id)?.state))`);
    check('UI-prompt-needs-consent-state', states.every(x => x === 'needsConsent'), states.join());
    await pageG<boolean>(h, `window.evecyno.call('plugin.review', { id: ${JSON.stringify(q3)} }).then(() => true)`);
    check('UI-prompt-review-keeps-current', cur()?.pluginId === q1);
    await clickBtn('Deny');
    check('UI-prompt-review-fronts', await until(5_000, () => cur()?.pluginId === q3) && await mtext('.tb .ctx.rq') === 'Permission request · Plugin q3');
    await sleep(650);
    await clickBtn('Deny');
    check('UI-prompt-fifo-rest', await until(5_000, () => cur()?.pluginId === q2));
    // a plugin switched off while its prompt waits drops it (the asker is not given a decision)
    await host.registry.setEnabled(q2, false);
    check('UI-prompt-disabled-drops', await quiet() && !h.prompts.has(q2) && host.grants.get(q2)?.deniedVersion === undefined);

    // ---- UI-prompt-shields-popouts: another plugin's pinned pop-out is covered, and its live view is hidden -----------------------------
    const p2 = pid('p2');
    add(p2, {}, { src: FIXTURE2 });
    await host.registry.activate(p2);
    check('UI-prompt-shield-popout-open', await popOpen(p2) && await until(10_000, () => host.isViewShown(p2)));
    await pop<boolean>(p2, `(() => { document.querySelector('.tb-b[title="Always on top"]').click(); return true; })()`);
    check('UI-prompt-shield-pinned', await until(5_000, () => !!h.popouts.window(p2)?.isAlwaysOnTop()));
    const pa = pid('pa');
    add(pa, { network: NET });
    ask(pa);
    check('UI-prompt-shield-prompt-in-main', await shown(pa) && !(await pop<boolean>(p2, `!!document.querySelector('.dlg')`)));
    check('UI-prompt-shields-popouts', await until(5_000, () => pop<boolean>(p2, `!!document.querySelector('.win > .shield')`)) && (await pop<string>(p2, `document.querySelector('.shield').textContent.trim()`)) === 'Answer the request in EVE-Cyno'
      && !host.isViewShown(p2) && !(await pop<boolean>(p2, `!!document.querySelector('.tb.rqs')`)));
    // The shielded pop-out drops its always-on-top (the prompt's window can come to the front), keeps the user's pin, and its title bar still works
    {
      const w2 = h.popouts.window(p2)!;
      const pinState = await pop<boolean>(p2, `window.evecyno.call('window.state', {}).then(s => s.pinned)`);
      check('UI-prompt-shield-drops-pin', await until(5_000, () => Promise.resolve(!w2.isAlwaysOnTop())) && h.popouts.pinned(p2) && pinState === true, `aot ${w2.isAlwaysOnTop()} pinned ${h.popouts.pinned(p2)} state ${pinState}`);
      const reach = `(() => { const b = document.querySelector('.tb-b[title="Minimise"]'); const r = b.getBoundingClientRect(); const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); const sh = document.querySelector('.shield').getBoundingClientRect(); return !!el && b.contains(el) && Math.round(sh.top) === Math.round(document.querySelector('.tb').getBoundingClientRect().bottom); })()`;
      check('UI-prompt-shield-below-title-bar', await pop<boolean>(p2, reach), await pop<string>(p2, `JSON.stringify([document.querySelector('.shield').getBoundingClientRect().top, document.querySelector('.tb').getBoundingClientRect().bottom, document.querySelector('.win').getBoundingClientRect().top])`));
      await pop<boolean>(p2, `(document.querySelector('.tb-b[title="Minimise"]').click(), true)`);
      check('UI-prompt-shielded-minimise-by-click', await until(5_000, () => Promise.resolve(w2.isMinimized())));
      w2.restore();
      check('UI-prompt-shielded-restore', await until(5_000, () => Promise.resolve(!w2.isMinimized())) && await pop<boolean>(p2, `!!document.querySelector('.win > .shield')`) && !host.isViewShown(p2));
    }
    await sleep(650); // a window that gained the focus re-armed the dialog
    await clickBtn('Deny');
    check('UI-prompt-pin-restored', await until(5_000, () => Promise.resolve(!!h.popouts.window(p2)?.isAlwaysOnTop())) && h.popouts.pinned(p2));
    check('UI-prompt-shields-removed', await quiet() && await until(5_000, async () => !(await pop<boolean>(p2, `!!document.querySelector('.shield')`))) && await until(5_000, () => host.isViewShown(p2)));
    // UI-ovw-shield: the pinned overview window is covered like a pop-out; its pin is dropped meanwhile and comes back
    {
      await h.overview.open();
      const ow = () => h.overview.hostView()!.webContents;
      await until(15_000, async () => { try { return (await ow().executeJavaScript('document.body.dataset.booted')) === 'true'; } catch { return false; } });
      await ow().executeJavaScript(`document.querySelector('.tb-b[title="Always on top"]').click(); true`);
      check('UI-ovw-shield-pinned', await until(5_000, () => Promise.resolve(!!h.overview.window()?.isAlwaysOnTop())) && h.overview.pinned());
      const pb = pid('pb');
      add(pb, { network: NET });
      ask(pb);
      check('UI-ovw-shield', await shown(pb) && await until(5_000, () => ow().executeJavaScript(`!!document.querySelector('.win > .shield') && document.querySelector('[data-shield-inert]').inert === true`) as Promise<boolean>)
        && !h.overview.window()!.isAlwaysOnTop() && h.overview.pinned());
      await sleep(650);
      h.overview.setShieldPin(true, 'wizard'); // a second owner (the add dialog): the prompt letting go must not give the pin back
      await clickBtn('Deny');
      check('UI-ovw-shield-second-owner-keeps-it', await quiet() && await until(5_000, async () => !(await ow().executeJavaScript(`!!document.querySelector('.shield')`))) && (await sleep(400), !h.overview.window()!.isAlwaysOnTop()) && h.overview.pinned());
      h.overview.setShieldPin(false, 'wizard');
      check('UI-ovw-shield-removed', await quiet() && await until(5_000, async () => !(await ow().executeJavaScript(`!!document.querySelector('.shield')`)))
        && await until(5_000, () => Promise.resolve(!!h.overview.window()?.isAlwaysOnTop())) && h.overview.pinned());
      h.overview.close();
      await until(5_000, () => !h.overview.isOpen());
    }
    // UI-ovw-prompt-icons: the main window in the tray and no pop-out: a prompt shows inside the overview window, whose sprite
    // must hold every icon the prompt names (the page sets i-eye, i-link, i-server and i-power from code)
    {
      h.popouts.close(p2);
      await until(5_000, () => !h.popouts.isOpen(p2));
      await h.overview.open();
      const ow = () => h.overview.hostView()!.webContents;
      await until(15_000, async () => { try { return (await ow().executeJavaScript('document.body.dataset.booted')) === 'true'; } catch { return false; } });
      main.hide();
      await until(5_000, () => Promise.resolve(h.mainWindow.boundsOf() === undefined));
      const pm = pid('pm');
      add(pm, { windowThumbnails: true, storage: { quotaMB: 9 }, network: NET }, { background: true });
      ask(pm);
      const inOverview = await until(10_000, async () => cur()?.pluginId === pm && (await ow().executeJavaScript(`!!document.querySelector('.scrim .dlg')`) as boolean));
      const hrefs = await ow().executeJavaScript(`[...document.querySelectorAll('.scrim .dlg .req svg use')].map(u => u.getAttribute('href'))`) as string[];
      const resolved = await ow().executeJavaScript(`[...document.querySelectorAll('.scrim .dlg .req svg use')].every(u => !!document.querySelector(u.getAttribute('href')))`) as boolean;
      const four = await ow().executeJavaScript(`['i-eye', 'i-link', 'i-server', 'i-power'].every(i => !!document.getElementById(i))`) as boolean;
      check('UI-ovw-prompt-icons', inOverview && hrefs.length >= 3 && hrefs.includes('#i-eye') && hrefs.includes('#i-server') && hrefs.includes('#i-power') && resolved && four, hrefs.join(' '));
      await pressArmed(js => ow().executeJavaScript(js), ['Deny'], () => cur() === null);
      check('UI-ovw-prompt-answered', await until(8_000, () => Promise.resolve(cur() === null)));
      // The real channel picker of a plugin with no pop-out, while the main window is hidden, goes to the overview window too: drawn there, and Cancel answers
      const chBox: { got?: unknown; err?: string } = {};
      void new Promise(r => r(productChannelAsk(h.prompts, () => host)(pm, ['Alpha Intel'], []))).then(a => { chBox.got = a; }, (e: unknown) => { chBox.err = String((e as Error)?.message ?? e); });
      const chUp = await until(10_000, async () => cur()?.item.kind === 'channels' && (await ow().executeJavaScript(`!!document.querySelector('.scrim .dlg .ch-list') && !!document.querySelector('.scrim .dlg-f .btn.lg.g')`) as boolean));
      const chPressed = (await pressArmed(js => ow().executeJavaScript(js), ['Cancel'], () => chBox.got !== undefined)) === 'pressed';
      const chDone = await until(8_000, () => Promise.resolve(chBox.got !== undefined && cur() === null));
      if (!chDone) h.prompts.cancel(pm);
      check('UI-ovw-prompt-channels: with the main window hidden and no pop-out, the real channel picker is drawn in the overview window and Cancel answers', chUp && chPressed && chDone && JSON.stringify(chBox.got) === JSON.stringify({ decision: 'deny' }), JSON.stringify([chUp, chPressed, chBox.got, chBox.err]));
      // Since 2026-11-10 the small-window rule holds for every window other than the main one. The overview window at its 560x320 minimum, the main window hidden:
      // the overview draws the notice; Show request shows the main window, which draws the prompt, and Deny there answers
      {
        const J = JSON.stringify;
        const owin = h.overview.window()!;
        let sized = false;
        for (let i = 0; i < 10 && !sized; i++) { // X11 drops a first or same-size resize: nudge by one pixel, then check the content size
          owin.setBounds(onPrimary({ x: 200, y: 200, width: 561, height: 321 }));
          owin.setBounds(onPrimary({ x: 200, y: 200, width: 560, height: 320 }));
          await sleep(300);
          const b = owin.getContentBounds();
          sized = b.width === 560 && b.height === 320;
        }
        const po = pid('ovs');
        add(po, { windowThumbnails: true, network: NET }, { background: true });
        ask(po);
        const notice = await until(10_000, () => Promise.resolve(cur()?.pluginId === po)) && await until(5_000, async () => (await ow().executeJavaScript(NOTICE_STATE_JS) as string) === 'notice');
        const n = await ow().executeJavaScript(NOTICE_JS) as { head: string; btns: string[]; inside: boolean; hit: boolean; list: boolean; win: string } | null;
        const hiddenMain = h.mainWindow.boundsOf() === undefined;
        check('UI-ovw-prompt-small-notice: the overview window at 560x320 with the main window hidden draws the notice (Show request alone, inside and hit), not the prompt',
          sized && notice && hiddenMain && n !== null && n.head === 'Permission request' && J(n.btns) === J(['Show request']) && n.inside && n.hit && !n.list, J([sized, notice, hiddenMain, n]));
        const pressed = await pressArmed(js => ow().executeJavaScript(js), ['Show request'], () => h.mainWindow.boundsOf() !== undefined);
        const opened = await until(5_000, () => Promise.resolve(h.mainWindow.boundsOf() !== undefined && main.isVisible()));
        const drawn = await until(8_000, async () => (await page<string>(h, NOTICE_STATE_JS)) === 'prompt');
        check('UI-ovw-prompt-small-show-request: Show request in the small overview window shows the main window, which draws the prompt',
          pressed === 'pressed' && opened && drawn && (await labels()).includes('Deny'), J([pressed, opened, drawn, await labels()]));
        await pressArmed(js => page(h, js), ['Deny'], () => cur() === null);
        check('UI-ovw-prompt-small-answered: Deny in the main window answers, and the overview window\'s notice closes',
          await until(8_000, () => Promise.resolve(cur() === null)) && await until(5_000, async () => (await ow().executeJavaScript(NOTICE_STATE_JS) as string) === 'none'));
      }
      h.overview.close();
      await until(5_000, () => !h.overview.isOpen());
      main.show();
      await until(5_000, () => Promise.resolve(h.mainWindow.boundsOf() !== undefined));
      h.popouts.close(p2);
    }
    h.popouts.close(p2);
    await until(5_000, () => !h.popouts.isOpen(p2));

    // ---- Only a pop-out that is pinned or overlaps the prompt's window is shielded; overlays hide only while the prompt is in front ----
    {
      main.setBounds(onPrimary({ x: 50, y: 50, width: 1280, height: 800 }));
      await until(5_000, () => main.getBounds().width === 1280 && main.getBounds().height === 800);
      const [cf, ci, cp] = [pid('cf'), pid('ci'), pid('cq')];
      for (const id of [cf, ci, cp]) { add(id, {}, { src: FIXTURE2 }); await host.registry.activate(id); }
      const up = [await popOpen(cf), await popOpen(ci), await popOpen(cp)];
      const place = async (id: string, b: { x: number; y: number; width: number; height: number }): Promise<boolean> => {
        h.popouts.window(id)!.setBounds(b);
        return until(5_000, () => { const x = h.popouts.window(id)!.getBounds(); return x.x === b.x && x.y === b.y && x.width === b.width; });
      };
      const far = onPrimary({ x: 1500, y: 100, width: 640, height: 480 });
      const placed = [await place(cf, far), await place(ci, onPrimary({ x: 300, y: 200, width: 640, height: 480 })), await place(cp, onPrimary({ x: 1500, y: 700, width: 640, height: 480 }))];
      await pop<boolean>(cp, `(document.querySelector('.tb-b[title="Always on top"]').click(), true)`);
      const pinnedUp = await until(5_000, () => Promise.resolve(!!h.popouts.window(cp)?.isAlwaysOnTop()));
      check('UI-prompt-collide-setup', up.every(Boolean) && placed.every(Boolean) && pinnedUp && await until(10_000, () => Promise.resolve([cf, ci, cp].every(id => host.isViewShown(id)))), `${up} ${placed} ${pinnedUp}`);
      main.focus();
      await until(5_000, () => Promise.resolve(main.isFocused()));
      const net0 = hides.length - restores.length;
      const px = pid('px');
      add(px, { network: NET });
      ask(px);
      check('UI-prompt-collide-shown', await shown(px));
      const shielded = (id: string) => pop<boolean>(id, `!!document.querySelector('.win > .shield')`);
      await sleep(500);
      check('UI-prompt-nonintersecting-keeps-live-view', host.isViewShown(cf) && !(await shielded(cf)));
      check('UI-prompt-intersecting-shielded', await until(5_000, () => shielded(ci)) && !host.isViewShown(ci));
      check('UI-prompt-pinned-shielded', await until(5_000, () => shielded(cp)) && !host.isViewShown(cp) && !h.popouts.window(cp)!.isAlwaysOnTop() && h.popouts.pinned(cp));
      // a window that moves follows the rule: onto the main window it is shielded, away from it the shield goes
      await place(cf, onPrimary({ x: 400, y: 300, width: 640, height: 480 }));
      const onto = await until(5_000, () => shielded(cf)) && !host.isViewShown(cf);
      await place(cf, far);
      check('UI-prompt-move-follows-intersection', onto && await until(5_000, async () => !(await shielded(cf))) && await until(5_000, () => Promise.resolve(host.isViewShown(cf))));
      // the overlays hide only while the prompt is in front: unfocused they stay, focused they hide
      const front = await until(5_000, () => Promise.resolve(main.isFocused() && h.promptUi.inFront()));
      const hiddenFront = hides.length - restores.length === net0 + 1;
      // a real overlay window lying over the shown prompt stays hidden while the prompt window is not focused (the prompt's own avoid rect)
      const opid = pid('ovp');
      const odir = copyPlugin(FIXTURE, opid);
      rewrite(odir, opid, { overlays: true });
      const omf = path.join(odir, 'plugin.json');
      const oj = JSON.parse(fs.readFileSync(omf, 'utf8')) as Record<string, unknown>;
      oj.contributes = { overlays: [{ id: 'badge', entry: 'index.html' }] };
      fs.writeFileSync(omf, JSON.stringify(oj, null, 2));
      host.registry.addPluginDir(odir);
      await preGrant(opid);
      await host.registry.activate(opid).catch(() => {});
      const mbp = main.getBounds();
      let ovErr = '';
      const oinfo = await ov.create(opid, { type: 'badge', bounds: { x: mbp.x + 80, y: mbp.y + 80, width: 384, height: 216 } }).catch((e: { code?: string; message?: string }) => { ovErr = `${e.code} ${e.message}`; return null; });
      const ovShown = (): boolean => !!oinfo && (((ov as unknown as { items: Map<number, { win: { base: { isVisible(): boolean } } }> }).items.get(oinfo.id))?.win.base.isVisible() ?? false);
      const away = new BrowserWindow({ width: 300, height: 200, show: true, ...onPrimary({ x: 2000, y: 1200 }) });
      strays.push(away);
      away.focus();
      const blurred = await until(5_000, () => Promise.resolve(!main.isFocused() && !h.promptUi.inFront()));
      await sleep(200);
      const shownBlur = hides.length - restores.length === net0;
      check('UI-prompt-avoid-hides-unfocused', oinfo !== null && !ovShown() && !main.isFocused(), `${oinfo !== null} ${ovShown()} ${main.isFocused()} ${ovErr}`);
      // positive control: moved off the prompt window, the same overlay shows
      const offBounds = onPrimary({ x: 2000, y: 1100, width: 384, height: 216 });
      const moved = !!oinfo && await ov.setBounds(opid, [{ id: oinfo.id, bounds: offBounds }]).catch(() => false);
      check('UI-prompt-avoid-shows-when-clear', moved && await until(5_000, () => Promise.resolve(ovShown())));
      main.focus();
      const refocus = await until(5_000, () => Promise.resolve(main.isFocused() && h.promptUi.inFront()));
      await sleep(200);
      check('UI-prompt-overlays-only-when-in-front', front && hiddenFront && blurred && shownBlur && refocus && hides.length - restores.length === net0 + 1, `${front} ${hiddenFront} ${blurred} ${shownBlur} ${refocus} net ${hides.length - restores.length - net0}`);
      ov.closeAll(opid);
      away.destroy();
      // The covered pop-out is closed by its own button
      check('UI-prompt-shielded-close-by-click', await pop<boolean>(ci, `(() => { const b = document.querySelector('.tb-b.x'); const r = b.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (!e || !b.contains(e)) return false; b.click(); return true; })()`) && await until(5_000, () => Promise.resolve(!h.popouts.isOpen(ci))));
      await sleep(650);
      await clickBtn('Deny');
      const back = [await quiet(), await until(5_000, () => Promise.resolve(!!h.popouts.window(cp)?.isAlwaysOnTop())), await until(5_000, () => Promise.resolve(host.isViewShown(cp))), await until(5_000, async () => !(await shielded(cp)))];
      check('UI-prompt-collide-restored', back.every(Boolean) && h.popouts.pinned(cp) && host.isViewShown(cf), back.join());
      h.popouts.close(cf); h.popouts.close(cp);
      await until(5_000, () => Promise.resolve(!h.popouts.isOpen(cf) && !h.popouts.isOpen(cp)));
    }

    // ---- a pop-out that opens while a prompt shows is shielded at once; an install prompt stays in the main window even when its plugin is popped out; Ctrl+K opens nothing ----
    const pn = pid('pn'), po = pid('po');
    add(pn, {}, { src: FIXTURE2 });
    add(po, { network: NET });
    ask(po);
    check('UI-prompt-late-popout-prompt-shown', await shown(po) && await mexists('.scrim .dlg'));
    await host.registry.activate(pn);
    check('UI-prompt-late-popout-open', await popOpen(pn) && await until(10_000, () => !host.isViewShown(pn)));
    h.popouts.window(pn)?.setBounds(onPrimary({ x: 300, y: 200, width: 640, height: 480 })); // over the main window: only a window that overlaps the dialog's is shielded
    check('UI-prompt-late-popout-shielded', await until(5_000, () => pop<boolean>(pn, `!!document.querySelector('.win > .shield')`)) && !host.isViewShown(pn));
    popPage(pn)?.reload();
    await sleep(600);
    check('UI-prompt-shield-survives-reload', await until(10_000, () => popBooted(pn)) && await until(5_000, () => pop<boolean>(pn, `!!document.querySelector('.win > .shield')`)));
    await sleep(800);
    check('UI-prompt-reload-view-stays-hidden', host.placedWindow(pn) === h.popouts.window(pn) && !host.isViewShown(pn));
    await page<boolean>(h, `(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true })), true)`);
    await sleep(500);
    check('UI-prompt-blocks-palette', !(await mexists('.pal')) && await count('.scrim') === 1);
    void h.popouts.open(po); // the prompting plugin gets its own window while its install prompt shows: the prompt stays in the main window (only a request from the plugin's own view shows there)
    await until(10_000, () => Promise.resolve(h.popouts.isOpen(po)));
    h.popouts.window(po)?.setBounds(onPrimary({ x: 350, y: 250, width: 640, height: 480 }));
    check('UI-prompt-install-stays-in-main', await until(10_000, () => h.popouts.isOpen(po) && popUp(po)) && await until(10_000, () => popBooted(po)) && await mexists('.scrim .dlg') && !(await pop<boolean>(po, `!!document.querySelector('.scrim .dlg')`))
      && await until(5_000, () => pop<boolean>(po, `!!document.querySelector('.win > .shield')`)));
    // The pop-out of a plugin that waits for the user's answer does not say it is starting
    {
      const t = await pop<string>(po, `((document.querySelector('.hp-t')?.textContent ?? '') + '|' + (document.querySelector('.hp p')?.textContent ?? ''))`);
      check('UI-prompt-consent-popout-text', t.includes('needs permission') && !t.includes('Loading') && !t.includes('is starting'), t);
    }
    await sleep(650);
    await clickBtn('Deny');
    const lu = [await until(5_000, () => cur() === null), await until(5_000, async () => !(await pop<boolean>(pn, `!!document.querySelector('.shield')`))), await until(5_000, () => host.isViewShown(pn))];
    check('UI-prompt-late-popout-unshielded', lu.every(Boolean), lu.join());
    h.popouts.close(pn); h.popouts.close(po);
    await until(5_000, () => !h.popouts.isOpen(pn) && !h.popouts.isOpen(po));

    // ---- a click right after the next prompt appears answers nothing ------------------------------------------------------------------
    const [d1, d2] = [pid('d1'), pid('d2')];
    add(d1, { network: NET }); add(d2, { network: NET });
    ask(d1); ask(d2);
    check('UI-prompt-double-click-first', await shown(d1));
    // The window gaining the focus re-arms the dialog, so the click that activates the window never answers it
    await page<boolean>(h, `(window.dispatchEvent(new Event('focus')), true)`);
    await clickBtn('Deny');
    await sleep(300);
    check('UI-prompt-focus-rearms-no-answer', cur()?.pluginId === d1);
    await sleep(500);
    await clickBtn('Deny');
    check('UI-prompt-double-click-next-shown', await until(5_000, async () => (await mtext('.dlg .pbox b')) === 'Plugin d2'));
    await clickBtn('Deny'); // the second click of a double-click
    await sleep(300);
    check('UI-prompt-double-click-ignored', cur()?.pluginId === d2);
    check('UI-prompt-one-resize-listener', await mtext('body') !== undefined && await page<string>(h, `document.body.dataset.promptResize`) === '1');
    await sleep(500);
    await clickBtn('Deny');
    check('UI-prompt-double-click-later-ok', await quiet() && await page<string>(h, `document.body.dataset.promptResize`) === '0');

    // ---- a refused layer.raise is tried again after a growing pause, not in a tight loop ----------------------------------------------
    {
      const reg = (h.server as unknown as { handlers: Map<string, unknown> }).handlers;
      const real = reg.get('layer.raise')!;
      let calls = 0;
      reg.set('layer.raise', () => { calls++; throw new Error('refused'); });
      const pm = pid('pm9');
      add(pm, { network: NET });
      ask(pm);
      await sleep(1_500);
      const during = calls;
      check('UI-prompt-raise-refused-backs-off', during >= 2 && during <= 8, String(during));
      reg.set('layer.raise', real);
      check('UI-prompt-raise-refused-then-shown', await shown(pm));
      await clickBtn('Deny');
      await quiet();
    }

    // ---- UI-prompt-in-popout: a plugin that asks while its view is shown in its own window gets the dialog there -------------------------
    const pp = pid('pp');
    const pvv = pid('pv');
    add(pvv, {}, { src: FIXTURE2 });
    await host.registry.activate(pvv);
    await until(10_000, () => host.isReady(pvv));
    add(pp, { hotkeys: true });
    await preGrant(pp);
    await host.registry.activate(pp);
    check('UI-prompt-popout-open', await popOpen(pp) && await until(10_000, () => host.isViewShown(pp)));
    h.popouts.window(pp)?.focus();
    const popFocused = await until(5_000, () => Promise.resolve(!!h.popouts.window(pp)?.isFocused()));
    host.grants.set({ ...host.grants.get(pp)!, granted: emptyGranted() }); // the permission was revoked: the running plugin asks again
    void host.registry.reconsider(pp).catch(() => {});
    check('UI-prompt-in-popout', await until(10_000, () => cur()?.pluginId === pp) && await until(5_000, () => pop<boolean>(pp, `!!document.querySelector('.scrim .dlg')`)) && cur()?.item.kind === 'runtime'
      && (await pop<string>(pp, `document.querySelector('.lead').textContent`)).startsWith('It asked while you were using it') && !(await mexists('.dlg')));
    { // A pop-out at its 640x480 default is at or above the notice threshold and draws the full prompt as before
      const b = h.popouts.window(pp)?.getContentBounds();
      const st = await pop<string>(pp, NOTICE_STATE_JS);
      const btns = await pop<string[]>(pp, `[...document.querySelectorAll('.scrim .dlg .dlg-f .btn')].map(b => b.textContent.trim())`);
      check('UI-prompt-in-popout-640-unchanged', b?.width === 640 && b?.height === 480 && st === 'prompt' && btns.includes('Allow') && btns.includes('Deny'), JSON.stringify([b, st, btns]));
    }
    {
      const pw = h.popouts.window(pp), hv = popPage(pp);
      const inFocus = await until(5_000, () => Promise.resolve(!!hv?.isFocused()));
      check('UI-prompt-in-popout-host-focus', popFocused && inFocus && !!pw?.isFocused(), `window focused ${pw?.isFocused()}, page focused ${hv?.isFocused()}`);
    }
    check('UI-prompt-in-popout-titlebar', await pop<boolean>(pp, `!!document.querySelector('.win.wrq > .tb.rqs .ctx.rq')`) && await pop<string>(pp, `document.querySelector('.tb .ctx.rq').textContent`) === 'Permission request · Plugin pp'
      && await pop<string>(pp, `document.querySelector('.tb .nm').textContent`) === 'EVE-CYNO' && !host.isViewShown(pp));
    check('UI-prompt-main-shielded-when-prompt-in-popout', await mexists('.win > .shield') && (await mtext('.shield')) === 'Answer the request in EVE-Cyno');
    // what the shielded main window shows next stays hidden, and the keyboard cannot reach its tiles
    check('UI-prompt-main-keyboard-inert', await page<boolean>(h, `document.querySelector('.shell').inert === true && (() => { const t = document.querySelector('.tile, .rail .ri'); t.focus(); return document.activeElement !== t; })()`));
    h.server.emit('view.show', { pluginId: pvv }, 'main');
    check('UI-prompt-main-next-view-hidden', await until(8_000, () => mexists('.fh')) && await until(8_000, () => host.placedWindow(pvv) === main) && (await sleep(800), !host.isViewShown(pvv)));
    // an answer from the main window is refused: the prompt is not there
    const wrong = await page<string>(h, `window.evecyno.call('prompt.answer', { id: ${JSON.stringify(cur()?.id ?? '')}, decision: 'allow' }).then(() => 'ok', e => e.code)`);
    check('UI-prompt-answer-other-window', wrong === 'not_permitted' && cur()?.pluginId === pp, wrong);
    await sleep(650);
    await pop<boolean>(pp, `(() => { [...document.querySelectorAll('.dlg-f .btn')].find(b => b.textContent.trim() === 'Allow').click(); return true; })()`);
    check('UI-prompt-main-unshielded', await until(5_000, async () => !(await mexists('.shield'))) && await page<boolean>(h, `!document.querySelector('.shell').inert`) && await until(5_000, () => host.isViewShown(pvv)));
    check('UI-prompt-in-popout-allow', await until(10_000, () => cur() === null) && host.grants.get(pp)?.granted.flags.hotkeys === true && await until(5_000, () => host.isViewShown(pp)));
    h.popouts.close(pp);
    await until(5_000, () => !h.popouts.isOpen(pp));

    // ---- Small window (2026-11-10) with motion: a runtime prompt of a 360x271 pop-out draws the notice there and nothing in the main window;
    // "Show request" restores and focuses the minimised main window, which draws the full prompt with its rows in view; Deny there answers, closes the notice (the
    // denied plugin's pop-out closes) and keeps the pop-out's "reopen at start" flag ----
    {
      const J = JSON.stringify;
      const ps = pid('ps');
      add(ps, { hotkeys: true });
      await preGrant(ps);
      await host.registry.activate(ps);
      check('UI-prompt-small-popout-open', await popOpen(ps) && await until(10_000, () => host.isViewShown(ps)));
      const pw = h.popouts.window(ps)!;
      let sized = false;
      for (let i = 0; i < 10 && !sized; i++) { // X11 drops a first or same-size resize: nudge by one pixel, then check the page's own width
        pw.setBounds(onPrimary({ x: 200, y: 200, width: 361, height: 272 }));
        pw.setBounds(onPrimary({ x: 200, y: 200, width: 360, height: 271 }));
        await sleep(300);
        sized = pw.getContentBounds().width === 360 && await pop<number>(ps, 'innerWidth') === 360 && await pop<number>(ps, 'innerHeight') === 271;
      }
      check('UI-prompt-small-popout-sized', sized);
      main.minimize();
      const minimised = await until(5_000, () => Promise.resolve(main.isMinimized()));
      pw.focus();
      host.grants.set({ ...host.grants.get(ps)!, granted: emptyGranted() }); // the permission was revoked: the running plugin asks again
      void host.registry.reconsider(ps).catch(() => {});
      check('UI-prompt-small-popout-notice', await until(10_000, () => cur()?.pluginId === ps) && await until(5_000, async () => (await pop<string>(ps, NOTICE_STATE_JS)) === 'notice') && cur()?.item.kind === 'runtime');
      const n = await pop<{ head: string; mark: string; lead: string; btns: string[]; inside: boolean; hit: boolean; list: boolean; win: string } | null>(ps, NOTICE_JS);
      check('UI-prompt-small-popout-notice-drawn: "Permission request", "Drawn by EVE-Cyno", the board\'s words, one button (Show request) inside the window and hit; no list, no Allow or Deny',
        n !== null && n.head === 'Permission request' && n.mark === 'Drawn by EVE-Cyno' && n.lead === NOTICE_LEAD && J(n.btns) === J(['Show request']) && n.inside && n.hit && !n.list && n.win === '360x271', J(n));
      const bar = await pop<string>(ps, `document.querySelector('.tb .ctx.rq')?.textContent ?? ''`);
      check('UI-prompt-small-popout-titlebar: the pop-out\'s title bar keeps the request state (the host\'s words whole or their short form at 360 px, then the name)', ['Permission request · Plugin ps', 'Request · Plugin ps'].includes(bar), bar);
      check('UI-prompt-small-popout-not-in-main', minimised && main.isMinimized() && !(await mexists('.scrim .dlg')), String(minimised));
      const wrong = await pop<string>(ps, `window.evecyno.call('prompt.answer', { id: ${JSON.stringify(cur()?.id ?? '')}, decision: 'allow' }).then(() => 'ok', e => e.code)`);
      check('UI-prompt-small-popout-cannot-answer', wrong === 'not_permitted' && cur()?.pluginId === ps, wrong);
      const pressed = await pressArmed(t => pop(ps, t), ['Show request'], () => !main.isMinimized());
      const restored = await until(5_000, () => Promise.resolve(!main.isMinimized() && main.isVisible()));
      const focusedMain = await until(5_000, () => Promise.resolve(main.isFocused()));
      const drawn = await until(8_000, async () => (await page<string>(h, NOTICE_STATE_JS)) === 'prompt');
      const rows = await page<number>(h, `[...document.querySelectorAll('.scrim .dlg .req')].filter(r => { const x = r.getBoundingClientRect(); return x.height > 0 && x.top >= 0 && x.bottom <= innerHeight; }).length`);
      check('UI-prompt-show-request-main: Show request restores and focuses the main window, which draws the full prompt with its rows in view',
        pressed === 'pressed' && restored && focusedMain && drawn && rows > 0 && (await labels()).includes('Deny'), J([pressed, restored, focusedMain, drawn, rows, await labels()]));
      check('UI-prompt-show-request-notice-stays', await pop<string>(ps, NOTICE_STATE_JS) === 'notice');
      await sleep(650);
      await clickBtn('Deny');
      check('UI-prompt-denied-popout-closes', await until(10_000, () => Promise.resolve(!h.popouts.isOpen(ps))) && await until(10_000, () => cur() === null));
      check('UI-prompt-denied-keeps-reopen-flag', popSpot(ps)?.open === true, JSON.stringify(popSpot(ps)));
      await quiet();
    }

    // ---- One answer closes the notice; Allow in the main window lets the plugin run on in its pop-out ----
    {
      const J = JSON.stringify;
      const pn = pid('pk');
      add(pn, { hotkeys: true });
      await preGrant(pn);
      await host.registry.activate(pn);
      const open = await popOpen(pn) && await until(10_000, () => host.isViewShown(pn));
      const pw = h.popouts.window(pn)!;
      let sized = false;
      for (let i = 0; i < 10 && !sized; i++) {
        pw.setBounds(onPrimary({ x: 200, y: 200, width: 361, height: 272 }));
        pw.setBounds(onPrimary({ x: 200, y: 200, width: 360, height: 271 }));
        await sleep(300);
        sized = pw.getContentBounds().width === 360 && await pop<number>(pn, 'innerHeight') === 271;
      }
      pw.focus();
      host.grants.set({ ...host.grants.get(pn)!, granted: emptyGranted() });
      void host.registry.reconsider(pn).catch(() => {});
      const notice = await until(10_000, () => cur()?.pluginId === pn) && await until(5_000, async () => (await pop<string>(pn, NOTICE_STATE_JS)) === 'notice');
      const pressed = await pressArmed(t => pop(pn, t), ['Show request'], () => main.isFocused());
      const drawn = await until(8_000, async () => (await page<string>(h, NOTICE_STATE_JS)) === 'prompt');
      await sleep(650);
      await clickBtn('Allow');
      const gone = await until(10_000, () => cur() === null) && await until(5_000, async () => (await pop<string>(pn, NOTICE_STATE_JS)) === 'none');
      check('UI-prompt-answer-closes-notice: Allow in the main window answers once; the notice in the pop-out closes and the plugin runs on there',
        open && sized && notice && pressed === 'pressed' && drawn && gone && host.grants.get(pn)?.granted.flags.hotkeys === true && h.popouts.isOpen(pn) && await until(5_000, () => host.isViewShown(pn)),
        J([open, sized, notice, pressed, drawn, gone, h.popouts.isOpen(pn)]));
      h.popouts.close(pn);
      await until(5_000, () => !h.popouts.isOpen(pn));
      await quiet();
    }

    // ---- UI-prompt-no-focus-steal: a new prompt flashes an unfocused window and does not focus it ---------------------------------------
    const other = new BrowserWindow({ width: 300, height: 200, show: true });
    strays.push(other);
    other.focus();
    main.blur();
    const unfocused = await until(5_000, () => !main.isFocused());
    const flashes = h.promptUi.flashes;
    const pf = pid('pf');
    add(pf, { network: NET });
    ask(pf);
    check('UI-prompt-no-focus-steal-shown', await shown(pf));
    await sleep(1_200);
    check('UI-prompt-no-focus-steal', unfocused && !main.isFocused() && h.promptUi.flashes === flashes + 1, `unfocused ${unfocused}, focused ${main.isFocused()}, flashes ${h.promptUi.flashes - flashes}`);
    // A plugin's toast waits only while the prompt is in front (its window visible, not minimised, focused); a notice of EVE-Cyno always toasts.
    // The main window is unfocused here: a pending prompt behind other windows silences nothing.
    const plug = { kind: 'plugin' as const, pluginId: pf, name: 'Plugin pf', colorClass: 'c-fit' };
    const toastsBefore = h.toasts.open().length;
    host.notifications.post(plug, { title: 'Shown unfocused' });
    check('UI-prompt-toast-shows-when-unfocused', await until(5_000, () => Promise.resolve(h.toasts.open().length === toastsBefore + 1)));
    h.toasts.closeAll();
    await until(5_000, () => Promise.resolve(h.toasts.open().length === 0));
    main.focus();
    const front = await until(5_000, () => Promise.resolve(main.isFocused() && h.promptUi.inFront()));
    const unreadBefore = host.notifications.unread();
    host.notifications.post(plug, { title: 'Held one' });
    host.notifications.post(plug, { title: 'Held two' });
    await sleep(900);
    check('UI-prompt-plugin-toast-held', front && h.toasts.open().length === 0 && host.notifications.unread() === unreadBefore + 2, `front ${front}, toasts ${h.toasts.open().length}`);
    host.notifications.post({ kind: 'host' }, { title: 'Host notice' });
    check('UI-prompt-host-notice-toasts', await until(5_000, () => Promise.resolve(h.toasts.open().length === 1)));
    // While a prompt shows in the main window, a toast sits clear of that window (a work-area corner), never over the dialog's footer
    {
      const clear = (): boolean => { const t = h.toasts.open()[0]; if (!t || !t.shown) return false; const a = t.win.getBounds(), b = main.getBounds(); return a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height; };
      check('UI-prompt-toast-clear-of-prompt-window', await until(5_000, () => Promise.resolve(clear())), JSON.stringify([h.toasts.open()[0]?.win.getBounds(), main.getBounds()]));
    }
    { const c = h.toastSnapshots; check('UI-prompt-toast-no-real-snapshot', c.real === 0 && c.standIn > 0, JSON.stringify(c)); } // a test run never reads the real window list
    h.toasts.closeAll();
    await until(5_000, () => Promise.resolve(h.toasts.open().length === 0));
    await sleep(650);
    await clickBtn('Deny');
    await quiet();
    // the newest held item toasts once when the prompt is no longer in front
    const tx = (): Promise<string> => h.toasts.open()[0]?.view.webContents.executeJavaScript(`(document.querySelector('.bd > b')?.textContent ?? '').trim()`) ?? Promise.resolve('');
    check('UI-prompt-held-toast-released-once', await until(5_000, () => Promise.resolve(h.toasts.open().length === 1)) && await until(5_000, async () => (await tx()) === 'Held two'));
    await sleep(600);
    check('UI-prompt-held-toast-not-a-burst', h.toasts.open().length === 1);
    h.toasts.closeAll();
    other.destroy();

    // ---- UI-prompt-reset-copy: the overlays-to-network update shows the reset row first; Allow clears the data except what the host issued ----
    const pr = pid('pr');
    add(pr, { overlays: true });
    await preGrant(pr);
    const rect = { x: 1, y: 2, width: 3, height: 4 };
    const store = storageFor(userData, host.registry.manifestOf(pr)!, emptyGranted());
    store.set('layout', { a: 1 });
    store.setInternal('__settings', { theme: 'ice' });
    store.setInternal('__overlays', [['k1', rect], ['bob', rect]]);
    store.flush();
    host.issuedKeys.record(pr, 'k1');
    const ses = session.fromPartition(`persist:plugin-${pr}`);
    await ses.cookies.set({ url: 'https://data.eve-cyno.dev/', name: 'a', value: '1' });
    const cookiesBefore = (await ses.cookies.get({})).length;
    // The host-held texts of the plugin (tile summary, its notifications) go with the stored data
    host.tiles.set(pr, { title: 'Docked at Jita' });
    host.notifications.post({ kind: 'plugin', pluginId: pr, name: 'Plugin pr', colorClass: 'c-fit' }, { title: 'Docked at Jita' });
    h.toasts.closeAll();
    const heldBefore = host.tiles.get(pr) !== undefined && host.notifications.list().some(n => n.source !== 'host' && n.source.pluginId === pr);
    update(pr, { overlays: true, network: NET }, '0.0.2');
    void host.registry.reload(pr).catch(() => {});
    check('UI-prompt-reset-shown', await shown(pr) && cur()?.item.kind === 'update');
    const firstRow = await page<string>(h, `(document.querySelector('.dlg .req:not([style]):not([data-unchanged])')?.textContent ?? '').trim()`);
    check('UI-prompt-reset-copy', cur()?.item.lines[0].kind === 'reset' && firstRow.startsWith('Its stored data is cleared') && !firstRow.includes('NEW:') && !(await mtext('.dlg .sum')).includes('stored data') &&
      // The fixture is a bundled plugin and Hosts is a kind it never held, so a Deny would keep it running and clear nothing (option e, `denyRuns`): the row says "if you allow it".
      cur()?.item.denyRuns === true &&
      firstRow.includes('Plugin pr could see names from your EVE windows or game logs. It can now send data out, so its stored data is cleared if you allow it. Its thumbnail layout is kept where it used EVE-Cyno\'s character keys.'), firstRow.slice(0, 60));
    await clickBtn('Allow update');
    check('UI-prompt-reset-allowed', await until(10_000, () => host.grants.get(pr)?.version === '0.0.2') && await quiet());
    const after = storageFor(userData, host.registry.manifestOf(pr)!, emptyGranted()).snapshot();
    check('UI-prompt-reset-storage', JSON.stringify(after) === JSON.stringify({ __settings: { theme: 'ice' }, __overlays: [['k1', rect]] }), Object.keys(after).join());
    check('UI-prompt-reset-host-texts', heldBefore && host.tiles.get(pr) === undefined && !host.notifications.list().some(n => n.source !== 'host' && n.source.pluginId === pr));
    check('UI-prompt-reset-partition', cookiesBefore === 1 && (await ses.cookies.get({})).length === 0, String(cookiesBefore));

    // ---- a navigation the page guard cancels (a file or link dropped on the page) resets nothing: the dialog stays and no live view comes back over it ----
    const pcv = pid('cv');
    add(pcv, {}, { src: FIXTURE2 });
    await host.registry.activate(pcv);
    await until(10_000, () => host.isReady(pcv));
    await page(h, `(document.querySelector('.rail .ri.host[title="Home"]').click(), true)`);
    await until(5_000, () => mexists(`.tile[data-id="${pcv}"]`));
    await page(h, `(document.querySelector('.tile[data-id="${pcv}"]').click(), true)`);
    check('UI-cancelled-nav-view-shown', await until(8_000, async () => host.isViewShown(pcv) && await mexists('.fh')), `state ${host.registry.state(pcv)} placed ${host.placedWindow(pcv) === main} fh ${await mexists('.fh')} name ${await page<string>(h, `document.querySelector('.fh .pname')?.textContent ?? '-'`)} item ${await page<string>(h, `window.evecyno.call('home.list', {}).then(l => JSON.stringify(l.filter(i => i.id === ${JSON.stringify(pcv)}).map(i => [i.state, i.popped])))`)} tiles ${await count('.tile')}`);
    const pcn = pid('cn');
    add(pcn, { network: NET });
    ask(pcn);
    check('UI-cancelled-nav-prompt', await shown(pcn) && !host.isViewShown(pcv));
    const hostWc = h.mainWindow.hostView()!.webContents;
    void hostWc.executeJavaScript(`location.href = 'eve-host://app/elsewhere.html'; true`).catch(() => {});
    await sleep(800);
    check('UI-cancelled-nav-stays', hostWc.getURL() === 'eve-host://app/index.html' && !hostWc.isLoading() && await mexists('.scrim .dlg'), hostWc.getURL());
    await setSize(1200, 700);
    await sleep(800);
    await setSize(1280, 800);
    await sleep(800);
    check('UI-cancelled-nav-resize-keeps-view-hidden', await mexists('.scrim .dlg') && !host.isViewShown(pcv) && h.layer.isRaised('main'));
    check('UI-drop-guard-main', await page<string>(h, `(() => ['dragover', 'drop'].map(t => { const e = new Event(t, { bubbles: true, cancelable: true }); document.body.dispatchEvent(e); return e.defaultPrevented; }).join())()`) === 'true,true');
    await sleep(650);
    await clickBtn('Deny');
    await quiet();
    check('UI-cancelled-nav-view-back', await until(5_000, () => Promise.resolve(host.isViewShown(pcv))));

    // ---- UI-prompt-waits-for-window: with no host window the prompt waits; the window shows it when it opens -----------------------------
    const pw = pid('pw');
    add(pw, { network: NET });
    await click(h, '.tb-b[title="Close"]');
    check('UI-prompt-waits-closed', await until(5_000, () => h.main() === undefined));
    ask(pw);
    await sleep(800);
    check('UI-prompt-waits-for-window', cur() === null && h.prompts.has(pw));
    await h.openMain();
    check('UI-prompt-waits-then-shows', await until(15_000, () => cur()?.pluginId === pw) && await until(10_000, () => mexists('.scrim .dlg')) && await mtext('.tb .ctx.rq') === 'Permission request · Plugin pw');
    await sleep(650);
    await clickBtn('Deny');
    check('UI-prompt-waits-done', await quiet() && h.main() !== undefined);

    // ---- UI-prompt-channels: the channel picker in the real window: rows, filter, a tick, a typed name, and what comes back -----------------
    const pickerOpen = (seen: string[], picked: string[]): Promise<{ decision: string; channels?: string[] }> => {
      const v = mview({ kind: 'channels', lines: [], channels: { seen, picked } });
      return h.prompts.enqueue(pm, v, v.id) as Promise<{ decision: string; channels?: string[] }>;
    };
    const rowNames = () => page<string>(h, `[...document.querySelectorAll('.ch-list .hr')].map(r => r.textContent.trim()).join('|')`);
    const typeIn = (sel: string, value: string) => page<boolean>(h, `(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const picking = pickerOpen(['Beta Intel', 'Alpha Intel'], ['Home Intel']);
    await shown(pm);
    check('UI-prompt-channels-shown', await mexists('.dlg .ch-list') && (await mtext('.dlg h2')) === 'Which channels can Plugin pm read?', await mtext('.dlg h2'));
    check('UI-prompt-channels-titlebar', (await mtext('.tb .ctx.rq')) === 'Chat channels · Plugin pm', await mtext('.tb .ctx.rq'));
    check('UI-prompt-channels-rows', (await rowNames()) === 'Home Intel|Alpha Intel|Beta Intel' && (await count('.ch-list .chk.on')) === 1, await rowNames());
    await typeIn('.ch-filter', 'alp');
    check('UI-prompt-channels-filter', (await rowNames()) === 'Alpha Intel', await rowNames());
    await typeIn('.ch-filter', '');
    await page(h, `[...document.querySelectorAll('.ch-list .hr')].find(r => r.textContent.includes('Alpha Intel')).click()`);
    check('UI-prompt-channels-tick', (await count('.ch-list .chk.on')) === 2);
    await typeIn('.ch-typed', 'Typed Intel');
    await page(h, `document.querySelector('.ch-add').click()`);
    check('UI-prompt-channels-typed', (await count('.ch-list .chk.on')) === 3 && (await mtext('.ch-count')).startsWith('3 of 32'), await mtext('.ch-count'));
    await clickBtn('Save');
    const gave = await picking;
    check('UI-prompt-channels-answer', gave.decision === 'allow' && JSON.stringify([...(gave.channels ?? [])].sort()) === JSON.stringify(['Alpha Intel', 'Home Intel', 'Typed Intel']), JSON.stringify(gave));
    check('UI-prompt-channels-closed', await quiet());
    const none = pickerOpen([], []);
    await shown(pm);
    check('UI-prompt-channels-none', (await mtext('.ch-list')).includes('Turn on Log Chat to File'), await mtext('.ch-list'));
    await page(h, `document.querySelector('.dlg-f .btn.lg.n').click()`);
    const cancelled = await none;
    check('UI-prompt-channels-cancel', cancelled.decision !== 'allow' && cancelled.channels === undefined && await quiet(), JSON.stringify(cancelled));

    // ---- When the crash gate gives up, the dead window is closed, not left as a black frame -----------------------------------------
    // One renderer serves every host page (process per site): the pop-out's renderer is the main page's, so a crash reloads both, and
    // the fourth within a minute gives up both (each window's gate counted it): the pop-out closes and the main window is destroyed, and
    // the tray opens a fresh one. The main window's own gate then runs with the pop-out closed.
    {
      const pg3 = pid('pg3');
      add(pg3, {}, { src: FIXTURE2 });
      await host.registry.activate(pg3);
      check('UI-gave-up-popout-open', await popOpen(pg3));
      const m0 = h.main();
      const hostPid = h.mainWindow.hostView()?.webContents.getOSProcessId();
      check('UI-gave-up-one-host-renderer', hostPid !== undefined && hostPid > 0 && popPage(pg3)?.getOSProcessId() === hostPid, `${hostPid} ${popPage(pg3)?.getOSProcessId()}`);
      let ok = true;
      for (let i = 0; i < 3; i++) { ok = ok && await crashWc(popPage(pg3)!); ok = ok && await until(15_000, async () => popUp(pg3) && await popBooted(pg3) && loaded(h) && await booted(h)); }
      check('UI-gave-up-popout-reloads-three-times', ok && h.popouts.isOpen(pg3) && h.main() === m0);
      await crashWc(popPage(pg3)!); // the fourth within a minute: the gates refuse
      check('UI-gave-up-popout-closed', await until(10_000, () => Promise.resolve(!h.popouts.isOpen(pg3))) && popSpot(pg3)?.open === false && !host.isViewShown(pg3), JSON.stringify(popSpot(pg3)));
      check('UI-gave-up-popout-takes-main', await until(10_000, () => Promise.resolve(h.main() === undefined)));
      await h.openMain();
      check('UI-gave-up-popout-main-reopens', await until(15_000, () => Promise.resolve(loaded(h))) && await until(10_000, () => booted(h)) && h.main() !== m0);
      check('UI-gave-up-popout-reopens', await popOpen(pg3));
      h.popouts.close(pg3);
      await until(5_000, () => Promise.resolve(!h.popouts.isOpen(pg3)));
      const m1 = h.main();
      let mok = true;
      for (let i = 0; i < 3; i++) { mok = mok && await crashWc(h.mainWindow.hostView()!.webContents); mok = mok && await until(15_000, async () => loaded(h) && await booted(h)); }
      check('UI-gave-up-main-reloads-three-times', mok && h.main() === m1);
      await crashWc(h.mainWindow.hostView()!.webContents);
      check('UI-gave-up-main-destroyed', await until(10_000, () => Promise.resolve(h.main() === undefined)));
      await h.openMain();
      check('UI-gave-up-main-reopens-fresh', await until(15_000, () => Promise.resolve(loaded(h))) && await until(10_000, () => booted(h)) && h.main() !== m1);
    }

    // ---- optional permissions: switches, the Optional tag, the optional-only footers, the gate and the reset row --------------------
    {
      const op = pid('op');
      add(op, {});
      // the main window was made again by the blocks above: size the current one
      const sizeNow = async (width: number, height: number): Promise<boolean> => {
        const m = h.main()!;
        m.setBounds(onPrimary({ x: 100, y: 100, width, height }));
        return until(5_000, () => near(m.getContentBounds().width, width) && near(m.getContentBounds().height, height));
      };
      await optPromptChecks({ h, check, pluginId: op, setSize: sizeNow });
      // The Source line of the install and update prompts
      await promptSourcesChecks({ h, check, pluginId: op, setSize: sizeNow });
      // seen in Latte (2026-11-09): every text of the optional dialogs reaches WCAG AA under Latte
      await optPromptLatteChecks({ h, check, pluginId: op, setSize: sizeNow });
      // The same states end to end, from the live fixture plugin (dev.evecyno.optional) through the loader, the grant store, the CSP and the real prompter
      await optLivePromptChecks({ h, check, run });
    }

    // ---- The permission request under Latte: the title bar is 16 % mauve over mantle, and the accent differs from bad and from the plugin colour ----
    {
      const CAT = 'dev.evecyno.theme.catppuccin';
      await h.appearance.addBundled(CAT);
      await h.appearance.set({ theme: `pkg:${CAT}/latte` });
      await until(3_000, async () => (await page<string | null>(h, `document.documentElement.getAttribute('data-theme')`)) === `pkg:${CAT}/latte`);
      const lp = pid('lm');
      add(lp, { characters: 'all', network: ['https://data.eve-cyno.dev'] }, { color: '#bc98f9' }); // the palette's violet: Latte's default accent (mauve) moves it to sky
      ask(lp);
      const up = await shown(lp);
      const rd = await page<{ bar: number[]; mantle: number[]; mauve: number[]; ice: string; bad: string; pc: string }>(h, `(() => {
        const px = c => { const k = document.createElement('canvas'); k.width = k.height = 1; const g = k.getContext('2d'); g.fillStyle = c; g.fillRect(0, 0, 1, 1); return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3); };
        const v = n => getComputedStyle(document.querySelector('.scrim .dlg')).getPropertyValue(n).trim().toLowerCase();
        return { bar: px(getComputedStyle(document.querySelector('.tb.rqs')).backgroundColor), mantle: px('#e6e9ef'), mauve: px('#8839ef'), ice: v('--c-ice'), bad: v('--c-bad'), pc: getComputedStyle(document.querySelector('.scrim .dlg .pbox')).getPropertyValue('--pc').trim().toLowerCase() };
      })()`);
      const want = rd.mantle.map((m, i) => 0.84 * m + 0.16 * rd.mauve[i]);
      check('UI-lm-prompt', up && rd.bar.every((c, i) => Math.abs(c - want[i]) <= 1), JSON.stringify(rd));
      check('UI-lm-prompt-accent', rd.ice === '#8839ef' && rd.ice !== rd.bad && rd.pc === '#04a5e5', JSON.stringify([rd.ice, rd.bad, rd.pc]));
      await clickBtn('Deny');
      await quiet();
      await h.appearance.set({ theme: 'cyno' });
      await h.appearance.remove(CAT);
    }

    // Keep this the LAST check of ui-prompt: it replaces the page's prompt blocker (setBlocker) and the page's real one is not restored.
    // A popup whose layer rose while a prompt came on screen opens nothing and releases the layer (the page's blocker is replaced for this last case)
    const recheck = await page<string>(h, `import('./js/layer.js').then(async m => { let n = 0; m.setBlocker(() => n++ >= 1); try { await m.withLayer(() => 'opened'); return 'opened'; } catch (e) { return String(e.message); } })`);
    check('UI-layer-recheck-blocker', recheck === 'blocked by a permission prompt' && await until(3_000, () => Promise.resolve(!h.layer.isRaised('main'))), recheck);
  } catch (e) { check('UI-prompt-run', false, String((e as Error)?.message ?? e).slice(0, 300)); }
  for (const w of strays) { try { w.destroy(); } catch { /* already gone */ } }
  clearTimeout(timer);
  if (failed.length > 0) return done(false, failed.join(', '));
  done(true); // prints TEST_PASS
}

// ---- ui-shots: the gallery ---------------------------------------------------------------------------------------------------
// Writes one PNG per state to tmp/ui-shots/ (git-ignored), at 1280x800 and 960x600 where the state exists at both sizes. A shot is a
// capture of the host page; the plugin's view is a sibling above the page, so the plugin slot is filled with the host layer's snapshot
// (the page does it for a popup; the gallery does it for a plain full view and a pop-out). Fixture plugins only; nothing is opened
// outside the app (openExternal is a stub) and nothing reads or writes the clipboard.

const SHOT_SIZES: [number, number][] = [[1280, 800], [960, 600]];
const SHOT_EXPECT = 193; // (+ 12 gallery shots: six states x 2 sizes) (firstrun-step1..4 now, one more shot: the Text size step) (+ prompt-opt-m4-ask x 2 sizes) 18 live optional-permission shots from the fixture plugin (install, one switch off, only optional new, required and optional new, the runtime ask, reset row on and off x 2 sizes; Privacy rows, Notifications and Clipboard, Characters revoked, narrow) + 9 pop-out dialog shots (the channel picker's notice at 360x240, 360x320 and 360x400 and the picker at 480x400, the notice for a runtime ask with characters at 360x271 in Cyno and in Latte, that ask at 480x400 (the notice threshold), who asks kept in sight at 480x450, the notice for an update with the main window hidden) + 5 optional-permission Privacy shots (rows, declined, clipboard, Characters revoked, narrow) + 26 optional-permission prompt shots (install, one switch off, only optional items new, the plugin asks now, the user asks from Privacy, staged update, reset row on, reset row off, the six per-character corporation rows with their note, the update that adds blueprint details and corporation blueprints, every switch off x 2 sizes; the compact list before and after at 960x600; the notice at the pop-out minimum, and the bar with a 60-character name) + 29 Marketplace shots (Updates available with What's new open, marketplace list x2, plugin page x2, not reachable, not verified, installing, install failed, revoked x2, Updates current x2, ready, problems, plugins block, Plugins with update rows x2, update tile x2, revoked tile x2, the prompt with Keep x2 and with not signed x2, Latte: marketplace list, Updates page, prompt) + 27 settings shots (Hotkeys x3, Notifications x3, Privacy x3, Plugins x3, the plugin form x3, Home with 12 plugins x2, reorder x2, icons x2, light mode: the undrawable-settings slab with a focused button x3 and the palette x3 in Cyno, Latte, Mocha) + 11 themes shots (Latte Home with chips, Latte toast, Latte prompt, Mocha red prompt and alert tile, Latte red alert tile, Appearance x4, package details) + 33 (14 states x 2 sizes + 1 toast + 2 narrow-only prompt shots + the shielded pop-out x 2) + 20 characters (chips x 2, overview rows x 2 and cards x 2, the overview window, re-auth 1 of 2, fatigue, add wizard x 4, Settings Characters x 2, About x 2, first-run wizard x 3)

/**
 * The gallery's base theme (opt-in, never a test.sh step): `EVECYNO_SHOT_THEME=latte` draws every shot of ui-shots under the bundled Catppuccin Latte, into
 * tmp/ui-shots-latte/ (the dark gallery in tmp/ui-shots/ stays as it was), so a visual pass can read each frame in the light theme. Unset or any other
 * value: Cyno, as before. The parts that switch themes for their own shots put this one back (`shotBaseTheme`), not Cyno.
 */
export const SHOT_THEME: 'latte' | null = process.env.EVECYNO_SHOT_THEME === 'latte' ? 'latte' : null;
const SHOT_CAT = 'dev.evecyno.theme.catppuccin';
/** Puts the gallery's base theme back (Cyno, or Latte under `EVECYNO_SHOT_THEME=latte`, its package added again when a part removed it) and waits until the main page has it. */
export async function shotBaseTheme(h: ProductHandle): Promise<boolean> {
  const t = SHOT_THEME === 'latte' ? `pkg:${SHOT_CAT}/latte` : 'cyno';
  if (SHOT_THEME === 'latte' && !h.themes.list().some(p => p.id === SHOT_CAT)) await h.appearance.addBundled(SHOT_CAT);
  await h.appearance.set({ theme: t });
  return until(3_000, async () => (await page<string | null>(h, `document.documentElement.getAttribute('data-theme')`)) === t);
}
/** A part that added the Catppuccin package for its own shots removes it again, except under the Latte gallery, which needs it. */
export async function shotRemoveCatppuccin(h: ProductHandle): Promise<void> {
  if (SHOT_THEME !== 'latte') await h.appearance.remove(SHOT_CAT);
}

export async function runUiShotsTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const leaks = installNameGuard();
  // below test.sh's 300 s step limit, so a hang ends as this mode's own timeout; the opt-in Latte gallery (not a test.sh step) adds its theme switches and gets more
  const timer = setTimeout(() => done(false, 'timeout'), SHOT_THEME ? 540_000 : 270_000);
  const out = path.join(__dirname, '..', '..', 'tmp', SHOT_THEME ? `ui-shots-${SHOT_THEME}` : 'ui-shots');
  const files: string[] = [];
  try {
    fs.mkdirSync(out, { recursive: true });
    for (const f of fs.readdirSync(out)) if (f.endsWith('.png')) fs.rmSync(path.join(out, f));
    clearWindowSpots();
    const run = Date.now().toString(36);
    const opened: string[] = [];
    const fake = new FakeCynod(); // the characters shots run on the scripted vault and a fake ESI (empty until that part)
    fake.vaultFull = [];
    scriptBeginAdd(fake);
    const t0 = Date.now();
    const iso = (agoMs: number) => new Date(t0 - agoMs).toISOString();
    const okBody = (body: unknown) => ({ status: 200, body });
    const esiGet: EsiGet = async (_c, p) => {
      const m = /^\/characters\/(\d+)\/(\w+)$/.exec(p);
      if (m) {
        const n = Number(m[1]) - 90_000_000;
        switch (m[2]) {
          case 'online': return okBody({ online: [1, 2, 3, 5].includes(n), last_login: iso((3 * 3600 + 12 * 60 + 5) * 1000), last_logout: iso((2 * 86400 + 3 * 3600 + 60) * 1000) });
          case 'location': return okBody({ solar_system_id: 30001000 });
          case 'ship': return okBody({ ship_type_id: 11978 });
          case 'wallet': return okBody(12_345_678.9);
          case 'skillqueue': return okBody([]);
        }
      }
      if (p === '/universe/systems/30001000') return okBody({ name: 'Test System', constellation_id: 20000100, security_status: -0.4 });
      if (p === '/universe/constellations/20000100') return okBody({ name: 'Test Constellation', region_id: 10000100 });
      if (p === '/universe/regions/10000100') return okBody({ name: 'Test Region' });
      if (p === '/universe/types/11978') return okBody({ name: 'Paladin' });
      return { status: 404, body: null };
    };
    // The settings part (Hotkeys, Notifications, Privacy, Plugins shots) runs on these seams: a scripted hotkey backend and tray watcher, a display list the part
    // replaces for one shot, a temp directory for plugins that can be uninstalled and a stub clipboard port (nothing here reads the system clipboard).
    let fakeDisplays: ScreenDisplay[] | null = null;
    let hRef: ProductHandle | undefined;
    const installedDir = mkTemp('evecyno-shots-installed-');
    const h = (hRef = await start({
      hidden: false, dirs: [], characters: () => FAKE_PILOTS, esiGet, vaultCall: (m, p) => fake.call(m, p), openExternal: async u => { opened.push(u); },
      installedDir, hotkeyBackend: fakeBackend(), trayWatcher: async () => false, portalConfigure: async () => true,
      clipboardPort: { readText: async () => '', hasHint: async () => false }, displays: () => fakeDisplays ?? hRef?.screen.displays() ?? [],
    }));
    const host = h.host;
    check('SHOT-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    if (SHOT_THEME) check(`SHOT-theme-${SHOT_THEME}`, await shotBaseTheme(h));
    const main = h.main()!;
    const wc = () => h.mainWindow.hostView()!.webContents;
    const mexists = (sel: string) => page<boolean>(h, `!!document.querySelector(${JSON.stringify(sel)})`);
    const mgone = (sel: string) => page<boolean>(h, `!document.querySelector(${JSON.stringify(sel)})`);
    const press = (keyCode: string, modifiers: ('control' | 'shift')[] = []) => {
      wc().focus();
      wc().sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      wc().sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    };
    const setSize = async (w: number, hh: number): Promise<boolean> => {
      main.setBounds(onPrimary({ x: 40, y: 40, width: w, height: hh }));
      const ok = await until(5_000, () => near(main.getContentBounds().width, w) && near(main.getContentBounds().height, hh));
      await sleep(500);
      return ok;
    };

    // ---- plugins -----------------------------------------------------------------------------------------------------------
    const dirs = new Map<string, string>();
    const add = (id: string, o: { src?: string; name: string; color: string; icon: string; perms?: Record<string, unknown>; version?: string }): void => {
      const dir = copyPlugin(o.src ?? FIXTURE, id);
      const f = path.join(dir, 'plugin.json');
      const m = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
      m.name = o.name; m.color = o.color; m.icon = o.icon; m.version = o.version ?? '0.0.1';
      if (o.perms) m.permissions = o.perms;
      fs.writeFileSync(f, JSON.stringify(m, null, 2));
      dirs.set(id, dir);
      if (!host.registry.addPluginDir(dir).ok) throw new Error(`cannot add ${id}`);
    };
    const preGrant = async (id: string): Promise<void> => { await ensureGrant(host.grants, new ScriptedPrompter([{ decision: 'allow' }]), host.registry.manifestOf(id)!, {}); };
    const A = 'dev.evecyno.test.shota', B = 'dev.evecyno.test.shotb', C = 'dev.evecyno.test.shotc', D = 'dev.evecyno.test.shotd', E = 'dev.evecyno.test.shote';
    add(A, { name: 'Intel Watch', color: '#ff8000', icon: 'radar', perms: { notifications: true } });
    add(B, { name: 'Route Planner', color: '#4aa3ff', icon: 'truck', perms: {} });
    add(C, { src: FIXTURE2, name: 'Fit Checker', color: '#8f6bff', icon: 'grid' });
    add(D, { name: 'Market Watch', color: '#2fbf9b', icon: 'spark', perms: {} });
    add(E, { src: FIXTURE2, name: 'Wormhole Log', color: '#e0b030', icon: 'vortex' });
    for (const id of [A, B, C, D, E]) await preGrant(id);
    host.prefs.setOrder([]); host.prefs.setMuted(A, false);
    for (const id of [A, B, C, D, E]) host.tiles.forget(id);
    for (const id of [A, B, D]) { await host.registry.activate(id); await until(10_000, () => host.isReady(id)); }
    await host.registry.setEnabled(C, false);
    const crashStates: ViewState[] = [];
    host.onView(e => { if (e.pluginId === D) crashStates.push(e.state); });
    for (let i = 1; i <= 4; i++) { await crashPlugin(host, D, crashStates); if (i < 4) await until(15_000, () => crashStates[crashStates.length - 1] === 'ready' && host.isReady(D)); }
    host.contributions.setSummary(A, { title: 'Hostile x3', lines: ['1DQ1-A, 4 Loki', 'Watching Delve'], severity: 'alert', badge: '3 alerts' });
    host.contributions.setSummary(B, { title: 'Jita to Amarr', lines: ['9 jumps, all safe', 'Updated 2 min ago'] });
    await sleep(2_300);
    check('SHOT-tiles', await until(10_000, async () => (await page<number>(h, `document.querySelectorAll('.tile[data-id]').length`)) === 5));

    // ---- shot helpers ------------------------------------------------------------------------------------------------------
    const save = (name: string, png: Buffer): void => { fs.writeFileSync(path.join(out, `${name}.png`), png); files.push(`${name}.png`); };
    const sizeTag = (): string => { const b = main.getContentBounds(); return `${b.width}x${b.height}`; };
    /** Fills the `.pv` slot of a page with the plugin's snapshot (when the page has not done it already) so the plugin appears in the shot. */
    const withSlot = async (target: WebContents, id: string): Promise<void> => {
      let snap: string | null = null;
      for (let i = 0; i < 10 && snap === null; i++) { snap = await host.capture(id); if (snap === null) await sleep(200); }
      if (!snap) return;
      await target.executeJavaScript(`(async () => {
        const pv = document.querySelector('.pv');
        if (!pv || pv.querySelector(':scope > img')) return true;
        const el = document.createElement('img'); el.setAttribute('data-shot', 'true'); el.alt = ''; el.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;display:block';
        el.src = ${JSON.stringify(snap)}; pv.append(el); await el.decode().catch(() => {}); return true; })()`);
    };
    const unslot = (target: WebContents) => target.executeJavaScript(`document.querySelectorAll('.pv > img[data-shot]').forEach(e => e.remove()); true`);
    const grab = async (target: WebContents, name: string, id?: string): Promise<void> => {
      try {
        if (id) await withSlot(target, id);
        await sleep(350);
        const img = await target.capturePage();
        if (img.isEmpty()) { check(`SHOT-${name}`, false, 'empty capture'); return; }
        save(name, img.toPNG());
      } finally {
        if (id) await unslot(target).catch(() => undefined);
      }
    };
    const mainShot = (name: string, id?: string) => grab(wc(), `${name}-${sizeTag()}`, id);
    const tile = (pid: string) => `document.querySelector('.tile[data-id="${pid}"]')`;
    const home = async (): Promise<void> => {
      await click(h, '.rail .ri.host[title="Home"]');
      await until(5_000, () => mexists('.tiles'));
    };
    const homeReady = async (): Promise<boolean> => {
      await home();
      const narrow = main.getContentBounds().width < 1200;
      return until(5_000, () => mexists(narrow ? '.tiles.g2.cmp' : '.tiles.g3'));
    };
    const openFull = async (id: string): Promise<boolean> => {
      await home();
      await page(h, `${tile(id)}.click(); true`);
      return until(8_000, async () => host.isViewShown(id) && await mexists('.fh'));
    };
    const unlayered = () => until(5_000, async () => await mgone('.pv > img'));
    const each = async (name: string, drive: () => Promise<boolean>, id?: string): Promise<void> => {
      for (const [w, hh] of SHOT_SIZES) {
        await setSize(w, hh);
        const ok = await drive();
        check(`SHOT-${name}-${w}x${hh}`, ok);
        if (ok) await mainShot(name, id);
        press('Escape');
        await sleep(200);
        await until(3_000, async () => await mgone('.menu') && await mgone('.pal') && await mgone('.npanel'));
        await unlayered();
      }
    };

    // ---- home, empty home, tile menu --------------------------------------------------------------------------------------
    // Home shows a tile in every state: the real ones, plus a needs-consent tile and a first-start tile drawn by the page's own renderer
    // (a real needs-consent plugin would put its prompt over every shot).
    await each('home', async () => {
      if (!await homeReady()) return false;
      return page<boolean>(h, `window.evecyno.call('home.list', {}).then(list => import('./js/home.js').then(m => {
        const win = document.querySelector('.win'), main = win.querySelector('.main');
        const base = { version: '0.0.1', colorClass: 'c-fleets', icon: 'flag', popped: false, permCount: 2 };
        const extra = [{ ...base, id: 'x.review', name: 'Fleet Helper', state: 'needsConsent' }, { ...base, id: 'x.first', name: 'Doctrine Check', colorClass: 'c-abyss', icon: 'cpu', state: 'starting', quickAction: 'Check' }];
        m.renderHome(main, [...list, ...extra], win.dataset.mode ?? 'g3', { open() {} });
        return !!document.querySelector('.tile[data-id="x.review"]') && !!document.querySelector('.tile[data-id="x.first"] .skel');
      }))`);
    });
    for (const [w, hh] of SHOT_SIZES) {
      await setSize(w, hh);
      await homeReady();
      const ok = await page<boolean>(h, `import('./js/home.js').then(m => {
        const win = document.querySelector('.win'), main = win.querySelector('.main');
        m.renderHome(main, [], win.dataset.mode ?? 'g3', { open() {} });
        return !!document.querySelector('.empty');
      })`);
      check(`SHOT-home-empty-${w}x${hh}`, ok);
      if (ok) await mainShot('home-empty');
      const reloaded = new Promise<void>(r => wc().once('did-finish-load', () => r()));
      wc().reload();
      await reloaded;
      await until(10_000, () => booted(h));
      await until(10_000, async () => (await page<number>(h, `document.querySelectorAll('.tile[data-id]').length`)) === 5);
    }
    await each('tile-menu', async () => {
      if (!await homeReady()) return false;
      await page(h, `${tile(A)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 250 })); true`);
      return until(3_000, () => mexists('.menu'));
    });

    // ---- full view, menus, palette, badge list ------------------------------------------------------------------------------
    await each('full-view', () => openFull(A), A);
    await each('header-menu', async () => {
      if (!await openFull(A)) return false;
      await click(h, '.fh .ib[title="Menu"]');
      return until(5_000, async () => await mexists('.menu') && await mexists('.pv > img') && !host.isViewShown(A));
    });
    await each('palette', async () => {
      if (!await openFull(A)) return false;
      press('k', ['control']);
      return until(5_000, async () => await mexists('.pal') && await mexists('.pv > img') && !host.isViewShown(A));
    });
    await each('badge-list', async () => {
      if (!await openFull(A)) return false;
      await click(h, '.fh .perm');
      return until(5_000, async () => await mexists('.menu.pop2') && await mexists('.pv > img') && !host.isViewShown(A));
    });

    // ---- loading and crashed panels -----------------------------------------------------------------------------------------
    for (const [w, hh] of SHOT_SIZES) {
      await setSize(w, hh);
      host.registry.suspend(E);
      await until(5_000, () => host.registry.state(E) !== 'running');
      const orig = host.restart.bind(host);
      let release: () => void = () => {};
      const gate = new Promise<void>(r => { release = r; });
      host.restart = async (pid: string) => { if (pid === E) await gate; return orig(pid); };
      await home();
      await page(h, `${tile(E)}.click(); true`);
      const ok = await until(8_000, () => mexists('.hp'));
      check(`SHOT-loading-panel-${w}x${hh}`, ok);
      if (ok) await mainShot('loading-panel');
      release();
      host.restart = orig;
      await until(15_000, () => host.isReady(E));
      await home();
    }
    await each('crashed-panel', async () => {
      await home();
      await page(h, `${tile(D)}.click(); true`);
      return until(8_000, () => mexists('.hp.bad'));
    });
    await home();

    // ---- pop-out ------------------------------------------------------------------------------------------------------------
    const popWc = (id: string) => h.popouts.hostView(id)?.webContents;
    const popUp = (id: string) => { const p = popWc(id); return !!p && !p.isLoading() && p.getURL().startsWith('eve-host://app/popout.html'); };
    const popBooted = async (id: string) => { try { return await popWc(id)!.executeJavaScript('document.body.dataset.booted') === 'true'; } catch { return false; } };
    const popOpen = async (id: string): Promise<boolean> => { void h.popouts.open(id); return await until(10_000, () => h.popouts.isOpen(id)) && await until(10_000, () => popUp(id)) && await until(10_000, () => popBooted(id)); };
    const popSize = async (id: string, w: number, hh: number): Promise<boolean> => {
      // X11 may ignore a resize that comes while the window is still being mapped: ask again until it holds.
      for (let i = 0; i < 10; i++) {
        const pw = h.popouts.window(id);
        pw?.setBounds(onPrimary({ x: 60, y: 60, width: w + 1, height: hh + 1 })); // a same-size request is a no-op to X11: nudge first
        pw?.setBounds(onPrimary({ x: 60, y: 60, width: w, height: hh }));
        await sleep(300);
        const b = h.popouts.window(id)?.getContentBounds();
        if (b && b.width === w && b.height === hh && await until(2_000, async () => (await popWc(id)?.executeJavaScript('innerWidth').catch(() => 0)) === w)) { await sleep(500); return true; }
      }
      return false;
    };
    // The optional-permission checks size the pop-out between their prompts (a check that resizes under an open dialog waits for its refit itself): the window and its
    // page at the size and two frames drawn are enough there, without popSize's fixed 0.8 s of settling per size
    const popSizeQuick = async (id: string, w: number, hh: number): Promise<boolean> => {
      const at = async (): Promise<boolean> => { const b = h.popouts.window(id)?.getContentBounds(); return !!b && b.width === w && b.height === hh && (await popWc(id)?.executeJavaScript('innerWidth + "x" + innerHeight').catch(() => '')) === `${w}x${hh}`; };
      for (let i = 0; i < 10; i++) {
        const pw = h.popouts.window(id);
        pw?.setBounds(onPrimary({ x: 60, y: 60, width: w + 1, height: hh + 1 })); // a same-size request is a no-op to X11: nudge first
        pw?.setBounds(onPrimary({ x: 60, y: 60, width: w, height: hh }));
        if (await until(1_500, at)) { await popWc(id)?.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))').catch(() => false); return true; }
      }
      return false;
    };
    check('SHOT-popout-open', await popOpen(A) && await until(10_000, () => host.isViewShown(A)));
    for (const [w, hh] of SHOT_SIZES) {
      check(`SHOT-popout-size-${w}x${hh}`, await popSize(A, w, hh));
      await until(5_000, () => host.placedWindow(A) === h.popouts.window(A));
      await grab(popWc(A)!, `pop-out-${w}x${hh}`, A);
    }

    // ---- notifications: the toast (once) and the panel --------------------------------------------------------------------
    h.popouts.close(A);
    await until(5_000, () => !h.popouts.isOpen(A));
    await setSize(1280, 800);
    await openFull(A);
    const show = (js: string) => host.evalIn(A, `eveCyno.notifications.show(${js})`) as Promise<{ id: string }>;
    await show(`{ title: 'Hostile Loki x3 in 1DQ1-A', body: '2 jumps out', severity: 'alert' }`);
    const toastOk = await until(8_000, async () => { const t = h.toasts.open()[0]; if (!t || !t.shown) return false; try { return (await t.view.webContents.executeJavaScript('document.body.dataset.booted')) === 'true'; } catch { return false; } });
    check('SHOT-toast-up', toastOk);
    { const c = h.toastSnapshots; check('SHOT-toast-no-real-snapshot', c.real === 0 && c.standIn > 0, JSON.stringify(c)); }
    if (toastOk) await grab(h.toasts.open()[0].view.webContents, 'toast-420');
    await show(`{ title: 'Gate camp cleared', body: 'Delve is quiet again', severity: 'normal' }`);
    await show(`{ title: 'Route recalculated', body: '9 jumps' }`);
    h.toasts.closeAll();
    await until(5_000, () => h.toasts.open().length === 0);
    await each('notification-panel', async () => {
      if (!await openFull(A)) return false;
      await click(h, '.top .ib[title="Notifications"]');
      return until(5_000, async () => await mexists('.npanel') && await mexists('.pv > img'));
    });

    // ---- permission prompts -------------------------------------------------------------------------------------------------
    const cur = () => h.prompts.current();
    const mtext = (sel: string) => page<string>(h, `(document.querySelector(${JSON.stringify(sel)})?.textContent ?? '').trim()`);
    const btnJs = (label: string) => `[...document.querySelectorAll('.dlg-f .btn')].find(b => b.textContent.trim() === ${JSON.stringify(label)})`;
    const hasBtn = (label: string) => page<boolean>(h, `!!${btnJs(label)}`);
    const clickBtn = (label: string) => pageG<boolean>(h, `(() => { const b = ${btnJs(label)}; if (!b) return false; b.click(); return true; })()`);
    const shown = async (id: string, target: () => WebContents = wc): Promise<boolean> => {
      const ok = await until(10_000, () => cur()?.pluginId === id) && await until(5_000, () => target().executeJavaScript(`!!document.querySelector('.scrim .dlg')`) as Promise<boolean>);
      await sleep(650); // a new dialog ignores its buttons for 500 ms
      return ok;
    };
    const quiet = () => until(10_000, async () => cur() === null && await mgone('.scrim'));
    const addAsk = async (id: string, perms: Record<string, unknown>, name: string): Promise<void> => {
      add(id, { name, color: '#4aa3ff', icon: 'cpu', perms });
      void host.registry.activate(id).catch(() => {});
    };
    const NET2 = ['https://data.eve-cyno.dev'];
    let n = 0;
    const pid = (tag: string): string => `dev.evecyno.test.${tag}${run}${n}`;
    for (const [w, hh] of SHOT_SIZES) {
      n++;
      await setSize(w, hh);
      // install
      const pi = pid('pi');
      await openFull(A);
      await addAsk(pi, { characters: 'all', network: NET2, notifications: true }, 'Fleet Helper');
      const okI = await shown(pi) && cur()?.item.kind === 'install';
      check(`SHOT-prompt-install-${w}x${hh}`, okI);
      if (okI) await mainShot('prompt-install');
      await clickBtn('Deny');
      await quiet();
      // update
      const pu = pid('pu');
      add(pu, { name: 'Fleet Helper', color: '#4aa3ff', icon: 'cpu', perms: { overlays: true } });
      await preGrant(pu);
      const f = path.join(dirs.get(pu)!, 'plugin.json');
      const m = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
      m.version = '0.0.2'; m.permissions = { overlays: true, hotkeys: true };
      fs.writeFileSync(f, JSON.stringify(m, null, 2));
      void host.registry.reload(pu).catch(() => {});
      const okU = await shown(pu) && cur()?.item.kind === 'update';
      check(`SHOT-prompt-update-${w}x${hh}`, okU);
      if (okU) await mainShot('prompt-update');
      await clickBtn("Don't allow");
      await quiet();
      // picker
      const ps = pid('ps');
      await addAsk(ps, { characters: 'all' }, 'Fleet Helper');
      await shown(ps);
      await clickBtn('Allow for selected characters only');
      await sleep(650);
      const okP = await until(5_000, () => mexists('.dlg .g2c'));
      check(`SHOT-picker-${w}x${hh}`, okP);
      if (okP) await mainShot('picker');
      await page(h, `document.querySelector('.dlg .g2c .hr')?.click(); true`);
      await clickBtn('Allow for 1 character');
      await quiet();
      // narrow, long list: before and after scrolling to the end (compact dialog only)
      if (w < 1200) {
        const pg = pid('pg');
        await addAsk(pg, { characters: 'all', esi: [ESI_SCOPE], network: NET2, logs: ['gamelogs'], clipboard: ['read'], windowThumbnails: true, overlays: true, hotkeys: true, notifications: true, ai: true, account: true, storage: { quotaMB: 9 } }, 'Fleet Helper');
        const okG = await shown(pg) && await mexists('.dlg.cmp .dlg-l') && await hasBtn('Review all to allow');
        check('SHOT-prompt-narrow-before', okG);
        if (okG) await mainShot('prompt-narrow-before');
        await page(h, `(() => { const l = document.querySelector('.dlg-l'); l.focus(); l.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })); return true; })()`);
        const okE = await until(3_000, () => mexists('.dlg-l.end'));
        check('SHOT-prompt-narrow-after', okE);
        if (okE) await mainShot('prompt-narrow-after');
        await clickBtn('Deny');
        await quiet();
      }
      // optional permissions: the install, one switch off, only optional items new, the plugin asks now, a staged update, the reset row, and the compact list
      await optPromptShots({ h, check, pluginId: A, setSize, mainShot, narrow: w < 1200 });
      // The prompt frames from the live fixture plugin
      await optLivePromptShots({ h, check, run, mainShot, narrow: w < 1200 });
      // a pinned pop-out of another plugin, covered by a prompt that shows in the main window
      const po = pid('po');
      add(po, { src: FIXTURE2, name: 'Wormhole Log', color: '#e0b030', icon: 'vortex' });
      await preGrant(po);
      await host.registry.activate(po);
      const popOk = await popOpen(po) && await until(10_000, () => host.isViewShown(po));
      const sizedPo = await popSize(po, w, hh);
      await popWc(po)!.executeJavaScript(`(() => { document.querySelector('.tb-b[title="Always on top"]')?.click(); return true; })()`);
      const px = pid('px');
      await addAsk(px, { network: NET2 }, 'Fleet Helper');
      const okS = popOk && sizedPo && await shown(px) && await until(5_000, () => popWc(po)!.executeJavaScript(`!!document.querySelector('.win > .shield')`) as Promise<boolean>) && !host.isViewShown(po);
      check(`SHOT-prompt-popout-shield-${w}x${hh}`, okS);
      if (okS) await grab(popWc(po)!, `prompt-popout-shield-${w}x${hh}`);
      await clickBtn('Deny');
      await quiet();
      h.popouts.close(po);
      await until(5_000, () => !h.popouts.isOpen(po));
    }

    // ---- a request in a pop-out: the notice at the 360x240 minimum and at 360x271, the picker, the prompt from 480x400 up, an update with the main window hidden ----
    {
      await setSize(1280, 800);
      await host.registry.activate(A);
      const okPo = await popOpen(A) && await until(10_000, () => host.isViewShown(A)) && await popSize(A, 360, 240);
      check('SHOT-prompt-opt-popout-min-open', okPo);
      if (okPo) {
        await optPromptPopoutShot({
          h, check, pluginId: A, setSize, pop: <T>(js: string) => bounded(popWc(A)!.executeJavaScript(js) as Promise<T>, 10_000, 'pop-out script'),
          grabPop: name => grab(popWc(A)!, name), popSize: (w, hh) => popSizeQuick(A, w, hh),
          popBounds: () => { const b = h.popouts.window(A)?.getContentBounds(); return b ? { width: b.width, height: b.height } : undefined; },
        });
      }
      h.popouts.close(A);
      await until(5_000, () => !h.popouts.isOpen(A));
    }

    // ---- characters: chips, overview, overview window, re-authorisation, add wizard, Settings, About, first-run wizard -------
    // The vault is the scripted one (FakeCynod) and ESI the fake one; the fake pilots are names nameguard knows. No sign-in, no browser.
    {
      const std = esiScopes.standard as string[];
      const stamp = { addedAt: '2026-01-01T00:00:00Z', refreshedAt: '2026-02-03T04:05:06Z' };
      const mk = (n: number, o: { scopes?: string[]; needsReauth?: boolean } = {}) =>
        ({ id: CID(n), name: `Pilot ${PILOT_NUMBERS[n - 1]}`, scopes: o.scopes ?? std, ...(o.needsReauth ? { needsReauth: true } : {}), ...stamp });
      // 1 to 3 online, 4 offline, 5 online without the location scope, 6 offline, 7 offline with a dead sign-in
      const SEVEN = [mk(1), mk(2), mk(3), mk(4), mk(5, { scopes: std.filter(s => s !== LOCATION_SCOPE) }), mk(6), mk(7, { needsReauth: true })];
      fake.vaultFull = [...SEVEN];
      await h.vault.init();
      for (const g of h.groups.list()) h.groups.remove(g.id);
      const gMain = h.groups.create('Main'), gMiners = h.groups.create('Miners');
      h.groups.setMembers(gMain.id, [1, 2, 3, 4, 5].map(CID)); h.groups.setMembers(gMiners.id, [6, 7].map(CID));
      h.charactersModel.collapse(gMain.id, 'chips', false); h.charactersModel.collapse(gMiners.id, 'chips', true);
      h.charactersModel.collapse(gMain.id, 'overview', false); h.charactersModel.collapse(gMiners.id, 'overview', false);
      const J = JSON.stringify;
      const cq = <T>(js: string) => page<T>(h, js);
      const ccount = (sel: string) => cq<number>(`document.querySelectorAll(${J(sel)}).length`);
      const ctexts = (sel: string) => cq<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
      const route = () => cq<string | undefined>(`document.querySelector('.main')?.dataset.route`);
      const away = (): void => { wc().sendInputEvent({ type: 'mouseMove', x: 640, y: 560 }); };
      const hover = async (sel: string): Promise<boolean> => {
        const r = await cq<{ x: number; y: number; w: number; h: number } | null>(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
        if (!r) return false;
        wc().sendInputEvent({ type: 'mouseMove', x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2) });
        return until(4_000, () => mexists('.hcard'));
      };
      const hasPresence = (): boolean => {
        const v = h.charactersModel.view();
        const one = v.characters.find(c => c.id === CID(1)), four = v.characters.find(c => c.id === CID(4));
        const whole = (c: typeof one): boolean => !!c && !!c.presence.ship && /Test System, Test Region/.test(c.presence.location ?? '');
        return v.characters.length === 7 && one?.presence.online === true && whole(one) && !!one.presence.onlineFor && four?.presence.online === false && !!four.presence.lastSeen && whole(four);
      };
      const dlgUp = () => mexists('.scrim.below > .dlg');
      const dlgGone = () => until(8_000, async () => (await mgone('.scrim')) && !h.layer.isRaised('main'));
      const h2 = () => cq<string>(`document.querySelector('.scrim .dlg h2')?.textContent ?? ''`);
      const hdr = () => cq<string>(`document.querySelector('.scrim .dlg-h .r')?.textContent ?? ''`);
      const dlgBtn = (label: string) => cq<boolean>(`(() => { const b = [...document.querySelectorAll('.scrim .dlg-f .btn')].find(x => x.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
      const stepIs = (n: number) => until(8_000, async () => (await hdr()).endsWith(`step ${n} of 3`));
      const sinceWaits = (n: number) => until(8_000, () => Promise.resolve(fake.waits().length === n + 1 && h.rounds.currentView() !== null));
      const showOverview = async (): Promise<boolean> => { await click(h, '.rail .ri.host[title="Characters"]'); return until(5_000, async () => (await route()) === 'characters' && (await mexists('.fh .pname'))); };
      const rowsDrawn = (n: number) => until(8_000, async () => (await ccount('.orow[data-id]')) === n);
      const closeDialogs = async (): Promise<void> => { for (const b of ['Cancel', 'Later', 'Done']) if (await dlgBtn(b)) break; await dlgGone(); };
      check('SHOT-ch-presence', await until(120_000, () => Promise.resolve(hasPresence())));

      // chips with a hover card, wide and narrow
      for (const [w, hh] of SHOT_SIZES) {
        await setSize(w, hh);
        await home();
        const drawn = await until(8_000, async () => (await ccount('.top .grp .chip[data-id]')) === 5 || (w < 1200 && (await ccount('.top .grp > .av')) === 4));
        const card = drawn && await hover(w >= 1200 ? '.top .chip[data-id="90000001"]' : '.top .grp > .av');
        check(`SHOT-chips-hovercard-${w}x${hh}`, card);
        if (card) await mainShot('chips-hovercard');
        away();
        await until(3_000, async () => await mgone('.hcard'));
      }

      // themes: Latte with chips and a toast, the Latte prompt, Mocha with accent red (prompt and alert tile), the Appearance page, package details
      {
        const CAT = 'dev.evecyno.theme.catppuccin';
        const keyOf = (f: string): string => `pkg:${CAT}/${f}`;
        const theme = async (t: string, accent?: string): Promise<boolean> => {
          await h.appearance.set({ theme: t });
          if (accent) await h.appearance.set({ accent });
          const ok = await until(3_000, async () => (await page<string | null>(h, `document.documentElement.getAttribute('data-theme')`)) === t);
          await sleep(500);
          return ok;
        };
        const promptShot = async (tag: string, name: string): Promise<void> => {
          const id = pid(tag);
          await addAsk(id, { characters: 'all', network: NET2, notifications: true }, 'Fleet Helper');
          const ok = await shown(id) && cur()?.item.kind === 'install';
          check(`SHOT-${name}`, ok);
          if (ok) await mainShot(name);
          await clickBtn('Deny');
          await quiet();
        };
        const appearance = async (): Promise<boolean> => {
          if ((await route()) !== 'settings:appearance') {
            await click(h, '.rail .ri.host[title="Settings"]');
            await until(5_000, () => mexists('.snav .si[data-page="appearance"], .stabs span[data-page="appearance"]'));
            await click(h, '.snav .si[data-page="appearance"], .stabs span[data-page="appearance"]');
          }
          return until(5_000, () => mexists('.spage .thm-grid .thm'));
        };
        if (!h.themes.list().some(p => p.id === CAT)) await h.appearance.addBundled(CAT); // the Latte gallery added it already
        await setSize(1280, 800);
        // Latte: Home with the chips, and a toast
        const latte = await theme(keyOf('latte'));
        await home();
        const chipsUp = await until(8_000, async () => (await ccount('.top .grp .chip[data-id]')) === 5);
        check('SHOT-lm-home-latte', latte && chipsUp && await homeReady());
        await show(`{ title: 'Hostile Loki x3 in 1DQ1-A', body: '2 jumps out', severity: 'alert' }`);
        const lt = await until(8_000, async () => { const t = h.toasts.open()[0]; if (!t || !t.shown) return false; try { return (await t.view.webContents.executeJavaScript('document.body.dataset.booted')) === 'true'; } catch { return false; } });
        check('SHOT-lm-toast-latte', lt);
        await mainShot('lm-home-latte-chips');
        if (lt) await grab(h.toasts.open()[0].view.webContents, 'lm-toast-latte-420');
        h.toasts.closeAll();
        await until(5_000, () => h.toasts.open().length === 0);
        await promptShot('lp', 'lm-prompt-latte');
        // Mocha with accent red: the prompt and the alert tile
        check('SHOT-lm-mocha-red', await theme(keyOf('mocha'), 'red'));
        await promptShot('mp', 'lm-prompt-mocha-red');
        await homeReady();
        await page(h, `${tile(A)}.scrollIntoView({ block: 'center' }); true`);
        await sleep(300);
        await mainShot('lm-home-mocha-red-alert-tile');
        // Latte with accent red (light mode, 2026-10-22): the alert moved from red to peach, apart from the crimson accent; then Latte's default accent again
        check('SHOT-lm-latte-red', await theme(keyOf('latte'), 'red'));
        await homeReady();
        await page(h, `${tile(A)}.scrollIntoView({ block: 'center' }); true`);
        await sleep(300);
        await mainShot('lm-home-latte-red-alert-tile');
        await h.appearance.set({ accent: 'mauve' });
        // Appearance: Mocha with mauve, the fonts menu, Latte (dashed low-contrast accents), Cyno narrow
        check('SHOT-lm-mocha-mauve', await theme(keyOf('mocha'), 'mauve') && await appearance());
        await mainShot('lm-appearance-mocha-mauve');
        const menu = await click(h, '.spage [data-role="display"] .sel') && await until(5_000, () => mexists('.menu .mi'));
        check('SHOT-lm-fonts-menu', menu);
        if (menu) await mainShot('lm-appearance-fonts-menu');
        press('Escape');
        await until(3_000, () => mgone('.menu'));
        check('SHOT-lm-latte-dashed', await theme(keyOf('latte')) && await until(5_000, async () => (await ccount('.spage .acc.lc')) === 9));
        await mainShot('lm-appearance-latte-dashed');
        check('SHOT-lm-cyno-narrow', await theme('cyno') && await setSize(960, 600) && await appearance());
        await mainShot('lm-appearance-cyno-narrow');
        await setSize(1280, 800);
        // package details (the Licence view of the bundled package)
        const det = await appearance() && await click(h, `.spage [data-pkg="${CAT}"] .lk`) && await until(5_000, () => mexists('.scrim .dlg'));
        check('SHOT-lm-package-details', det);
        if (det) await mainShot('lm-package-details');
        press('Escape');
        await until(5_000, () => mgone('.scrim'));
        await shotBaseTheme(h);
        await shotRemoveCatppuccin(h);
        await home();
      }

      // the overview: rows and cards, wide and narrow
      await setSize(1280, 800);
      check('SHOT-overview-open', await showOverview() && await rowsDrawn(7));
      for (const [mode, label] of [['Rows', 'overview-rows'], ['Cards', 'overview-cards']] as const) {
        await click(h, `.fh .seg2 span[title="${mode}"]`);
        for (const [w, hh] of SHOT_SIZES) {
          await setSize(w, hh);
          away();
          const ok = await until(5_000, async () => mode === 'Rows' ? (await ccount('.orow[data-id]')) === 7 : (await ccount('.card[data-id]')) === 7);
          check(`SHOT-${label}-${w}x${hh}`, ok);
          if (ok) await mainShot(label);
        }
      }
      await click(h, '.fh .seg2 span[title="Rows"]');
      await setSize(1280, 800);

      // the overview in its own window
      {
        await h.overview.open();
        const ow = h.overview.window()!;
        ow.setBounds(onPrimary({ x: 120, y: 90, width: 900, height: 700 }));
        const wcOv = () => h.overview.hostView()?.webContents;
        const ready = await until(15_000, async () => { try { return !!wcOv() && (await wcOv()!.executeJavaScript(`document.body.dataset.booted`)) === 'true' && (await wcOv()!.executeJavaScript(`document.querySelectorAll('.orow[data-id]').length`)) === 7; } catch { return false; } });
        await sleep(500);
        check('SHOT-overview-window', ready);
        if (ready) await grab(wcOv()!, 'overview-window-900x700');
        h.overview.close();
        await until(5_000, () => !h.overview.isOpen());
        await home();
      }

      // Settings > Characters (wide, narrow) and About (wide, narrow)
      for (const [page_, label] of [['characters', 'settings-characters'], ['about', 'settings-about']] as const) {
        for (const [w, hh] of SHOT_SIZES) {
          await setSize(w, hh);
          const opened2 = await click(h, '.rail .ri.host[title="Settings"]') && await until(5_000, async () => (await route())?.startsWith('settings:') === true);
          if (opened2 && page_ === 'about') await click(h, w >= 1200 ? '.snav .si[data-page="about"]' : '.stabs span[data-page="about"]');
          const ok = opened2 && await until(5_000, async () => (await route()) === `settings:${page_}`) && (page_ === 'about' || (await ccount('.spage .hr[data-id]')) === 7);
          check(`SHOT-${label}-${w}x${hh}`, ok, String(await route()));
          if (ok) await mainShot(label);
          await home();
        }
      }
      await setSize(1280, 800);

      // the re-authorisation dialog "1 of 2" and the fatigue screen
      {
        if (!(await until(5_000, () => Promise.resolve(h.status.rows().some(r => r.id === 'vault.reauth'))))) await h.vault.ensureScopes();
        const w0 = fake.waits().length;
        const rowUp = await until(5_000, async () => (await ctexts('.top .st .sti[data-row="vault.reauth"]')).length === 1);
        const opened1 = rowUp && await click(h, '.top .st .sti[data-row="vault.reauth"]') && await sinceWaits(w0) && await until(8_000, async () => (await h2()).startsWith('Pick Pilot '));
        check('SHOT-reauth-1of2', opened1 && (await hdr()) === 'EVE-Cyno host · 1 of 2', `${rowUp} ${opened1} ${await hdr()} q=${h.vault.queue().length}`);
        if (opened1) await mainShot('reauth-1of2');
        await dlgBtn('Cancel');
        await dlgGone();
        await h.rounds.cancel().catch(() => {});
        await until(8_000, () => h.rounds.currentView() === null);

        const fid = `dev.evecyno.test.shotfat${run}`;
        const fdir = copyPlugin(FIXTURE, fid);
        const mf = path.join(fdir, 'plugin.json');
        const mj = JSON.parse(fs.readFileSync(mf, 'utf8')) as Record<string, unknown>;
        mj.id = fid; mj.name = 'Fleet Helper'; mj.permissions = { characters: 'all', esi: ['esi-mail.read_mail.v1'] }; delete mj.background;
        fs.writeFileSync(mf, JSON.stringify(mj, null, 2));
        check('SHOT-fatigue-plugin', host.registry.addPluginDir(fdir).ok);
        await ensureGrant(host.grants, new ScriptedPrompter([{ decision: 'allow' }]), host.registry.manifestOf(fid)!, {});
        const cause = await until(8_000, () => Promise.resolve(h.charactersModel.view().vault.queue.cause?.plugin === 'Fleet Helper'));
        await click(h, '.top .st .sti[data-row="vault.reauth"]');
        const fat = cause && await until(8_000, () => mexists('.scrim .pbox'));
        check('SHOT-reauth-fatigue', fat);
        if (fat) await mainShot('reauth-fatigue');
        await dlgBtn('Later');
        await dlgGone();
        host.grants.revoke(fid); // the profile outlives the run: no grant stays behind
        await h.vault.setBundle('standard');
      }

      // the add-characters wizard: steps 1 to 4 wide, step 3 narrow
      {
        await setSize(1280, 800);
        check('SHOT-wz-open', await showOverview() && await rowsDrawn(7) && await click(h, '.fh .btn.g') && await until(8_000, dlgUp));
        await stepIs(1);
        await mainShot('wizard-step1');
        const w0 = fake.waits().length;
        check('SHOT-wz-step2', await dlgBtn('Sign in') && await sinceWaits(w0) && await stepIs(2));
        await mainShot('wizard-step2');
        await setSize(960, 600);
        check('SHOT-wz-step2-narrow', await until(5_000, () => dlgUp()) && (await h2()) === 'Waiting for the browser');
        await mainShot('wizard-step2');
        await setSize(1280, 800);
        fake.vaultFull = [...SEVEN, mk(8)];
        fake.finishWait(fake.waits()[0], { character: { id: CID(8) } });
        check('SHOT-wz-step3', await until(8_000, async () => (await h2()) === 'Result') && await stepIs(3));
        await mainShot('wizard-step3');
        await dlgBtn('Done');
        await dlgGone();
        fake.vaultFull = [...SEVEN];
        await h.vault.init();
        await home();
      }

      // the first-run wizard: steps 1 to 4 (the access choice) on an empty vault
      {
        fake.vaultFull = [];
        await h.vault.init();
        h.onboarding.reopen();
        const reloaded = new Promise<void>(r => wc().once('did-finish-load', () => r()));
        wc().reload();
        await reloaded;
        await until(10_000, () => booted(h));
        check('SHOT-ob-open', await until(15_000, () => dlgUp()));
        for (const n of [1, 2, 3, 4]) { // Text size, Welcome, Plugins, ESI access (the sign-in is step 5)
          await sleep(600);
          if (n > 1) check(`SHOT-ob-step${n}`, await dlgBtn('Continue') && await until(8_000, async () => (await hdr()).endsWith(`step ${n} of 5`)));
          else check('SHOT-ob-step1', (await h2()) === 'Text size', await h2());
          await mainShot(`firstrun-step${n}`);
        }
        await dlgBtn('Skip setup');
        await dlgGone();
        const q = await cq<number>(`document.querySelectorAll('.scrim').length`);
        check('SHOT-ob-closed', q === 0);
      }
      for (const g of h.groups.list()) h.groups.remove(g.id); // the profile outlives the run: the next mode starts without these groups
      if (leaks().length > 0) { failed.push('name guard'); console.log('FAIL name guard'); }
    }

    // ---- Hotkeys, Notifications, Privacy, Plugins, the form, Home with twelve plugins, reorder, icons --------------------------------------
    await b4cShots({
      h, check, installedDir, setDisplays: d => { fakeDisplays = d; }, setSize, mainShot, add, preGrant, wc,
    });
    if (leaks().length > 0) { failed.push('name guard (B4c)'); console.log('FAIL name guard (B4c)'); }

    // ---- the Marketplace, Settings > Updates, the update rows and tiles, the update prompts ----------------------------------------------
    await b5bShots({ h, check, setSize, mainShot });
    if (leaks().length > 0) { failed.push('name guard (B5b)'); console.log('FAIL name guard (B5b)'); }

    // ---- optional permissions: Settings > Privacy rows on synthetic views ---------------------------------------------------------
    await optPrivacyShots({ h, check, setSize, mainShot });
    // The Privacy frames from copies of the live fixture plugin
    await optLivePrivacyShots({ h, check, run, setSize, mainShot });

    // ---- result -------------------------------------------------------------------------------------------------------------
    check('SHOT-count', files.length === SHOT_EXPECT, `${files.length} of ${SHOT_EXPECT}`);
    console.log(`SHOTS ${files.length} in tmp/ui-shots/: ${files.sort().join(' ')}`);
    // The stub only, and exactly the rounds the characters shots open: the re-authorisation "1 of 2" and the add wizard's (the fatigue "Later" and the first-run steps start none).
    const scripted = (u: string): boolean => { try { const x = new URL(u); return x.origin === 'https://login.eveonline.com' && x.pathname === '/v2/oauth/authorize' && x.searchParams.get('state') === 's' && x.searchParams.get('response_type') === 'code'; } catch { return false; } };
    check('SHOT-no-browser', opened.length === 2 && opened.every(scripted), `${opened.length} ${opened.filter(u => !scripted(u)).length}`);
  } catch (e) { check('SHOT-run', false, String((e as Error)?.message ?? e).slice(0, 300)); }
  clearTimeout(timer);
  if (failed.length > 0) return done(false, failed.join(', '));
  done(true);
}

// ---- ui-pin: a pinned window stays above an active fullscreen client under KWin -------------------------------------------
//
// Linux under KWin only (elsewhere the mode logs why it skips and passes). The test makes its own stand-in "game": a fullscreen window
// of this app, focused. It never reads, focuses, moves or restacks any other window; stacking is read from _NET_CLIENT_LIST_STACKING and
// only ids are printed.

export async function runUiPinTest(start: StartProduct, cynod: { call<T>(method: string, params?: unknown): Promise<T> }): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 120_000);
  let stand: BrowserWindow | undefined;
  let pointerDown = false;
  try {
    const skip = await (async (): Promise<string | undefined> => {
      if (process.platform !== 'linux') return `not Linux (${process.platform})`;
      if (process.env.EVECYNO_HEADLESS === '1') return 'headless run (Xvfb + openbox): the pin layer needs KWin';
      const why = await x11SkipReason();
      if (why) return why;
      const chk = /# (0x[0-9a-f]+)/i.exec(await execOut('xprop', ['-root', '_NET_SUPPORTING_WM_CHECK']) ?? '');
      const name = chk ? await execOut('xprop', ['-id', chk[1], '_NET_WM_NAME']) ?? '' : '';
      return /"KWin"/i.test(name) ? undefined : 'the window manager is not KWin';
    })();
    if (skip) { console.log(`SKIP ui-pin: ${skip}`); clearTimeout(timer); return done(true); }

    const id = 'dev.evecyno.test.ui';
    const dst = copyPlugin(FIXTURE, id);
    clearWindowSpots();
    const h = await start({ hidden: false, dirs: [path.dirname(dst)], prompter: allowAll(), openExternal: async () => {} });
    const host = h.host;
    check('PIN-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    await host.registry.activate(id);
    await until(10_000, () => host.isReady(id));

    const xidOf = (w: BaseWindow) => { const b = w.getNativeWindowHandle(); return '0x' + (b.length >= 8 ? Number(b.readBigUInt64LE(0)) : b.readUInt32LE(0)).toString(16); };
    const typesOf = async (w: BaseWindow): Promise<string> => ((await execOut('xprop', ['-id', xidOf(w), '_NET_WM_WINDOW_TYPE'])) ?? '').replace(/^.*?=\s*/, '').trim();
    const OSD = '_KDE_NET_WM_WINDOW_TYPE_ON_SCREEN_DISPLAY';
    const isLayered = async (w: BaseWindow) => (await typesOf(w)) === OSD;
    const isPlain = async (w: BaseWindow) => (await typesOf(w)) === '_NET_WM_WINDOW_TYPE_NORMAL';
    const stacking = async (): Promise<string[]> => ((await execOut('xprop', ['-root', '_NET_CLIENT_LIST_STACKING'])) ?? '').split('#')[1]?.split(',').map(s => s.trim()).filter(Boolean) ?? [];
    const activeId = async () => /# (0x[0-9a-f]+)/i.exec(await execOut('xprop', ['-root', '_NET_ACTIVE_WINDOW']) ?? '')?.[1];
    /** Whether `w` is stacked above `than` in the window manager's stacking order (each id is compared as a number). */
    const above = async (w: BaseWindow, than: BaseWindow): Promise<boolean | undefined> => {
      const s = (await stacking()).map(Number);
      const a = s.indexOf(Number(xidOf(w))), b = s.indexOf(Number(xidOf(than)));
      return a < 0 || b < 0 ? undefined : a > b;
    };
    const wins = h.popouts;
    await wins.open(id);
    const pw = wins.window(id)!;
    const pop = <T>(js: string): Promise<T> => { const wc = wins.hostView(id)?.webContents; return wc ? wc.executeJavaScript(js) as Promise<T> : Promise.reject(new Error('no pop-out page')); };
    const popClick = (sel: string) => pop<boolean>(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`);
    await until(10_000, async () => { try { return await pop<string | undefined>('document.body.dataset.booted') === 'true'; } catch { return false; } });
    const hostDrag = () => pop<boolean>(`!!document.querySelector('[data-host-drag="1"]')`);

    // The type follows the pin (Always on top button), live on the mapped window; the first value is the normal type.
    check('PIN-unpinned-normal-type', await isPlain(pw), await typesOf(pw));
    const b0 = pw.getBounds();
    await popClick('.tb-b[title="Always on top"]');
    check('PIN-type-on', await until(5_000, () => isLayered(pw)) && pw.isAlwaysOnTop(), await typesOf(pw));
    check('PIN-page-knows', await until(5_000, hostDrag));
    await sleep(500);
    check('PIN-keeps-position', JSON.stringify(pw.getBounds()) === JSON.stringify(b0) && b0.width > 0, JSON.stringify([b0, pw.getBounds()]));

    // Title bar drag: the window manager does not move a window of this layer, the host does (real pointer, over this app's own window).
    const k = screen.getDisplayMatching(pw.getBounds()).scaleFactor;
    const area = await pop<{ x: number; y: number }>(`(() => { const r = document.querySelector('.tb .drag').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    // The real pointer is pressed only while the window under it is this test's own pop-out, and always released (finally, see below).
    const underPointer = async (): Promise<string | undefined> => /WINDOW=(\d+)/.exec(await execOut('xdotool', ['getmouselocation', '--shell']) ?? '')?.[1];
    const dragBy = async (w: BaseWindow, dx: number, dy: number, escape = false): Promise<{ dx: number; dy: number } | undefined> => {
      const from = w.getBounds();
      const px = Math.round((from.x + area.x) * k), py = Math.round((from.y + area.y) * k);
      await execOut('xdotool', ['mousemove', String(px), String(py)]); await sleep(250);
      if ((await underPointer()) !== String(parseInt(xidOf(w), 16))) return undefined; // not our window under the pointer: nothing is pressed
      pointerDown = true;
      await execOut('xdotool', ['mousedown', '1']);
      for (let i = 1; i <= 10; i++) { await execOut('xdotool', ['mousemove', String(px + Math.round(dx * k * i / 10)), String(py + Math.round(dy * k * i / 10))]); await sleep(40); }
      await sleep(150);
      if (escape && (await activeId()) === xidOf(w)) { await execOut('xdotool', ['key', 'Escape']); await sleep(300); }
      await execOut('xdotool', ['mouseup', '1']); pointerDown = false; await sleep(500);
      const to = w.getBounds();
      return { dx: to.x - from.x, dy: to.y - from.y };
    };
    const near2 = (v: { dx: number; dy: number } | undefined, dx: number, dy: number, tol = 2) => !!v && Math.abs(v.dx - dx) <= tol && Math.abs(v.dy - dy) <= tol;
    const xsize = async (w: BaseWindow): Promise<string> => (await execOut('xdotool', ['getwindowgeometry', '--shell', String(parseInt(xidOf(w), 16))]) ?? '').split('\n').filter(l => /^(WIDTH|HEIGHT)=/.test(l)).join(' ');
    const bp = pw.getBounds();
    const xs0 = await xsize(pw);
    const d1 = await dragBy(pw, 90, 60);
    check('PIN-drag-title-bar', near2(d1, 90, 60), JSON.stringify(d1));
    const d2 = await dragBy(pw, 0, 0);
    check('PIN-click-does-not-move', near2(d2, 0, 0, 1), JSON.stringify(d2));
    const afterDrag = pw.getBounds();
    check('PIN-drag-keeps-size', await xsize(pw) === xs0 && xs0 !== '', `${xs0} -> ${await xsize(pw)}`);
    const d3 = await dragBy(pw, -60, 40);
    check('PIN-drag-many-ticks-keep-size', near2(d3, -60, 40) && await xsize(pw) === xs0, JSON.stringify(d3));
    const d4 = await dragBy(pw, 70, 50, true);
    check('PIN-drag-escape-cancels', near2(d4, 0, 0), JSON.stringify(d4));
    // KWin re-places a window of this layer when its size changes; the host puts it back where it was.
    const beforeSize = pw.getBounds();
    pw.setSize(beforeSize.width + 100, beforeSize.height + 40);
    await sleep(900);
    const afterSize = pw.getBounds();
    check('PIN-size-change-keeps-position', Math.abs(afterSize.x - beforeSize.x) <= 2 && Math.abs(afterSize.y - beforeSize.y) <= 2 && afterSize.width >= beforeSize.width + 98, JSON.stringify([beforeSize, afterSize]));
    // Keyboard reaches the plugin view in a pinned window (keys are sent only while this window is the active one).
    pw.focus(); wins.hostView(id) && host.focusView(id);
    await sleep(500);
    await host.evalIn(id, `window.__k = 0; addEventListener('keydown', () => { window.__k++; }); true`);
    const mine = await until(5_000, async () => (await activeId()) === xidOf(pw));
    if (mine) { await execOut('xdotool', ['key', 'a']); await sleep(100); await execOut('xdotool', ['key', 'b']); await sleep(300); }
    check('PIN-keyboard-reaches-view', mine && (await host.evalIn(id, 'window.__k')) === 2, String(mine));

    // Minimise: the window manager ignores it for a window of this layer, so the host takes it off the layer first and puts it back on restore.
    await popClick('.tb-b[title="Minimise"]');
    check('PIN-minimise', await until(5_000, () => pw.isMinimized()) && await isPlain(pw), await typesOf(pw));
    pw.restore();
    check('PIN-restore-relayers', await until(5_000, () => !pw.isMinimized()) && await until(5_000, () => isLayered(pw)) && pw.isAlwaysOnTop(), await typesOf(pw));
    // The permission-prompt shield drops the pin and the layer, and restores both.
    wins.setShieldPin(id, true);
    check('PIN-shield-drops', await until(5_000, () => isPlain(pw)) && !pw.isAlwaysOnTop());
    check('PIN-shield-state-still-pinned', await pop<boolean>(`window.evecyno.call('window.state', {}).then(s => s.pinned && !s.hostDrag)`));
    wins.setShieldPin(id, false);
    check('PIN-shield-restores', await until(5_000, () => isLayered(pw)) && pw.isAlwaysOnTop());

    // The stand-in game: fullscreen on the pop-out's display and focused.
    const disp = screen.getDisplayMatching(pw.getBounds());
    stand = new BrowserWindow({ x: disp.bounds.x, y: disp.bounds.y, width: 800, height: 600, show: false, title: 'ui-pin stand-in', backgroundColor: '#202020' });
    stand.show(); stand.setFullScreen(true);
    const sx = xidOf(stand as unknown as BaseWindow);
    check('PIN-standin-fullscreen', await until(8_000, async () => /_NET_WM_STATE_FULLSCREEN/.test(await execOut('xprop', ['-id', sx, '_NET_WM_STATE']) ?? '')) && stand.isFullScreen());
    const standIn = stand as unknown as BaseWindow;
    const sample = async (n: number, target: () => BaseWindow = () => popWin()): Promise<string> => {
      let out = '';
      for (let i = 0; i < n; i++) { const ab = (await activeId()) === sx ? await above(target(), standIn) : undefined; out += (await activeId()) !== sx ? '?' : ab === true ? 'A' : ab === false ? 'b' : 'n'; await sleep(250); }
      return out;
    };
    // KWin lays a window out when its own activation or keep-above changes, not when its type changes: every sample
    // below is taken with the STAND-IN active and the pop-out never activated since the change under test.
    const popWin = () => wins.window(id)!;
    stand.focus();
    await until(5_000, async () => (await activeId()) === sx);
    await sleep(400);
    const step = async (name: string, want: string, how: () => Promise<unknown> | unknown, target?: () => BaseWindow) => {
      await how(); await sleep(500);
      const got = await sample(4, target);
      console.log(`PROBE ${name} samples=${got}`);
      check(name, got === want, got);
    };
    await step('PIN-below-after-unpin', 'bbbb', () => popClick('.tb-b[title="Always on top"]'));
    check('PIN-type-off', await until(5_000, () => isPlain(pw)) && !pw.isAlwaysOnTop(), await typesOf(pw));
    await step('PIN-above-active-fullscreen', 'AAAA', () => popClick('.tb-b[title="Always on top"]'));
    check('PIN-type-on-again', await until(5_000, () => isLayered(pw)));
    await step('PIN-shield-drop-below', 'bbbb', () => wins.setShieldPin(id, true));
    // Prompt A is answered while prompt B waits: every shielded window gets an unshield and a shield at once (prompt.ts). The window must stay down.
    await step('PIN-shield-reshield-below', 'bbbb', () => { wins.setShieldPin(id, false); wins.setShieldPin(id, true); });
    await step('PIN-shield-restore-above', 'AAAA', () => wins.setShieldPin(id, false));
    // A double toggle of the pin button (two clicks inside one cynod round trip): off then on ends pinned, and above.
    await step('PIN-double-toggle-ends-pinned-above', 'AAAA', () => { void popClick('.tb-b[title="Always on top"]'); void popClick('.tb-b[title="Always on top"]'); });
    // Control: a plain keep-above pin (no layer) loses to the active fullscreen stand-in, so the samples above prove the layer. It is a window of
    // its own, not the pop-out: the pop-out's code treats a keep-above change within KEEP_ECHO_MS of its own as an echo and later ones as the window
    // manager's, so a check on the pop-out would depend on the time since the last stamp.
    await popClick('.tb-b[title="Always on top"]');
    await until(5_000, () => isPlain(pw));
    const plainCtl = new BaseWindow({ x: disp.bounds.x + 60, y: disp.bounds.y + 60, width: 320, height: 200, show: false, title: 'ui-pin control' });
    try {
      plainCtl.setAlwaysOnTop(true, 'screen-saver');
      plainCtl.showInactive();
      // The control proves that keep-above alone loses to the fullscreen stand-in, so the keep-above must really be set first (else it is just below).
      check('PIN-control-has-above', await until(5_000, async () => /_NET_WM_STATE_ABOVE/.test(await execOut('xprop', ['-id', xidOf(plainCtl), '_NET_WM_STATE']) ?? '')));
      stand.focus();
      await until(5_000, async () => (await activeId()) === sx);
      await step('PIN-control-plain-keep-above-loses', 'bbbb', () => {}, () => plainCtl);
    } finally { if (!plainCtl.isDestroyed()) plainCtl.destroy(); }
    // ... and on then off from the unpinned state ends unpinned, and below.
    await step('PIN-double-toggle-ends-unpinned-below', 'bbbb', () => { void popClick('.tb-b[title="Always on top"]'); void popClick('.tb-b[title="Always on top"]'); });
    // A pinned pop-out restored quietly at start while the game is active is above it without ever being activated.
    await popClick('.tb-b[title="Always on top"]');
    await until(5_000, () => isLayered(pw));
    const spotBefore = pw.getBounds();
    pw.close();
    await until(5_000, () => !wins.isOpen(id));
    await step('PIN-restore-at-start-above', 'AAAA', async () => { await wins.open(id, { quiet: true }); await until(5_000, () => isLayered(popWin())); });
    const pw2 = popWin();
    check('PIN-restore-at-start-pinned', pw2.isAlwaysOnTop() && await isLayered(pw2));
    await sleep(600);
    { const b = pw2.getBounds(); check('PIN-restore-at-start-spot', Math.abs(b.x - spotBefore.x) <= 2 && Math.abs(b.y - spotBefore.y) <= 2, JSON.stringify([spotBefore, b])); }
    // Minimise (host-driven: off the layer first) and restore while the stand-in stays the active window: the layer is back and above.
    await step('PIN-minimise-restore-above', 'AAAA', async () => {
      await wins.hostView(id)?.webContents.executeJavaScript(`document.querySelector('.tb-b[title="Minimise"]').click(); true`);
      await until(5_000, () => popWin().isMinimized());
      stand!.focus(); await until(5_000, async () => (await activeId()) === sx); await sleep(300);
      popWin().restore();
      await until(5_000, () => !popWin().isMinimized());
      await until(5_000, () => isLayered(popWin()));
      await sleep(400);
      if ((await activeId()) !== sx) console.log('PROBE restore activated the window; the stand-in is activated again for the sample');
      stand!.focus(); await until(5_000, async () => (await activeId()) === sx);
    });
    // A maximised pop-out is not on the layer (KWin cannot restore a special window): maximised unpinned (as the window manager does), then pinned.
    await popClick('.tb-b[title="Always on top"]');
    await until(5_000, () => isPlain(popWin()));
    popWin().maximize();
    await until(8_000, () => popWin().isMaximized());
    await popClick('.tb-b[title="Always on top"]');
    await sleep(1_000);
    check('PIN-popout-maximised-off-layer', popWin().isMaximized() && popWin().isAlwaysOnTop() && await isPlain(popWin()), `${popWin().isMaximized()} ${await typesOf(popWin())}`);
    popWin().unmaximize();
    check('PIN-popout-unmaximise-relayers', await until(8_000, () => !popWin().isMaximized()) && await until(5_000, () => isLayered(popWin())), await typesOf(popWin()));
    // A keep-above the window manager sets (not the host) is followed: pin button, layer, saved pin.
    await sleep(1_800);
    popWin().setAlwaysOnTop(false, 'screen-saver');
    check('PIN-wm-unpin-followed', await until(5_000, async () => !(await pop<boolean>(`window.evecyno.call('window.state', {}).then(s => s.pinned)`))) && await until(5_000, () => isPlain(popWin())));
    await sleep(1_800);
    popWin().setAlwaysOnTop(true, 'screen-saver');
    check('PIN-wm-pin-followed', await until(5_000, async () => await pop<boolean>(`window.evecyno.call('window.state', {}).then(s => s.pinned)`)) && await until(5_000, () => isLayered(popWin())));
    // The pop-out keeps its keyboard focus path while above the fullscreen client (focus it, type).
    popWin().focus(); host.focusView(id);
    const mine2 = await until(5_000, async () => (await activeId()) === xidOf(popWin()));
    await sleep(300);
    if (mine2) { await host.evalIn(id, 'window.__k = 0; true'); await execOut('xdotool', ['key', 'a']); await sleep(300); }
    check('PIN-keyboard-over-fullscreen', mine2 && (await host.evalIn(id, 'window.__k')) === 1, String(mine2));
    // PIN-overview-window: the overview's own window takes part in the pin layer like a pop-out: pinned it stays above the stand-in
    {
      await h.overview.open();
      const ow = h.overview.window()!;
      const ovq = <T>(js: string): Promise<T> => h.overview.hostView()!.webContents.executeJavaScript(js) as Promise<T>;
      await until(10_000, async () => { try { return (await ovq<string | undefined>('document.body.dataset.booted')) === 'true'; } catch { return false; } });
      const ovSample = async (n: number): Promise<string> => {
        let out = '';
        for (let i = 0; i < n; i++) { const ab = (await activeId()) === sx ? await above(ow, standIn) : undefined; out += (await activeId()) !== sx ? '?' : ab === true ? 'A' : ab === false ? 'b' : 'n'; await sleep(250); }
        return out;
      };
      check('PIN-overview-window-normal-type', await isPlain(ow), await typesOf(ow));
      await ovq(`document.querySelector('.tb-b[title="Always on top"]').click(); true`);
      check('PIN-overview-window-type-on', await until(5_000, () => isLayered(ow)) && ow.isAlwaysOnTop() && await until(5_000, () => ovq<boolean>(`!!document.querySelector('[data-host-drag="1"]')`)), await typesOf(ow));
      stand.focus();
      await until(5_000, async () => (await activeId()) === sx);
      await sleep(900);
      const got = await ovSample(4);
      console.log(`PROBE PIN-overview-window samples=${got}`);
      check('PIN-overview-window', got === 'AAAA', got);
      h.overview.setShieldPin(true);
      await sleep(500);
      check('PIN-overview-window-shield-drops', await ovSample(4) === 'bbbb' && h.overview.pinned());
      h.overview.setShieldPin(false);
      await sleep(500);
      check('PIN-overview-window-shield-restores', await ovSample(4) === 'AAAA');
      await ovq(`document.querySelector('.tb-b[title="Always on top"]').click(); true`);
      check('PIN-overview-window-unpin', await until(5_000, () => isPlain(ow)) && !ow.isAlwaysOnTop());
      h.overview.close();
      await until(5_000, () => !h.overview.isOpen());
    }

    stand.destroy(); stand = undefined;

    // The main window pins the same way.
    const main = h.main()!;
    check('PIN-main-normal', await isPlain(main), await typesOf(main));
    await click(h, '.tb-b[title="Always on top"]');
    check('PIN-main-layered', await until(5_000, () => isLayered(main)) && main.isAlwaysOnTop(), await typesOf(main));
    // Maximise on a pinned main window: KWin treats a window of the layer as unresizable, so the host takes it off the layer while maximised (the pin stays).
    const mainSpot = main.getBounds();
    await click(h, '.tb-b[title="Maximise"]');
    check('PIN-main-maximise', await until(8_000, () => main.isMaximized()) && await until(5_000, () => isPlain(main)) && main.isAlwaysOnTop(), `${main.isMaximized()} ${await typesOf(main)}`);
    await click(h, '.tb-b[title="Maximise"]');
    check('PIN-main-unmaximise-relayers', await until(8_000, () => !main.isMaximized()) && await until(5_000, () => isLayered(main)) && main.isAlwaysOnTop(), `${main.isMaximized()} ${await typesOf(main)}`);
    await sleep(800);
    { const b = main.getBounds(); check('PIN-main-restore-spot', Math.abs(b.x - mainSpot.x) <= 2 && Math.abs(b.y - mainSpot.y) <= 2 && Math.abs(b.width - mainSpot.width) <= 2, JSON.stringify([mainSpot, b])); }
    await click(h, '.tb-b[title="Maximise"]');
    await until(8_000, () => main.isMaximized());
    await sleep(500);
    await click(h, '.tb-b[title="Maximise"]');
    await until(8_000, () => !main.isMaximized() && isLayered(main));
    await sleep(800);
    { const b = main.getBounds(); check('PIN-main-restore-spot-again', Math.abs(b.x - mainSpot.x) <= 2 && Math.abs(b.y - mainSpot.y) <= 2 && Math.abs(b.width - mainSpot.width) <= 2, JSON.stringify([mainSpot, b])); }
    // A window saved pinned and maximised starts that way: maximised, pinned, off the layer; restoring it puts it on the layer.
    await click(h, '.tb-b[title="Maximise"]');
    await until(8_000, () => main.isMaximized());
    await sleep(500);
    main.close();
    await until(5_000, () => h.main() === undefined);
    let resyncOk = true; try { h.mainWindow.resyncLayer(); } catch { resyncOk = false; }
    check('PIN-resync-after-close: a cynod restart with the pinned main window closed does not throw', resyncOk);
    const main2 = await h.openMain();
    check('PIN-main-start-maximised-pinned', await until(8_000, () => main2.isMaximized()) && main2.isAlwaysOnTop() && await isPlain(main2), `${main2.isMaximized()} ${await typesOf(main2)}`);
    await until(10_000, () => loaded(h));
    await click(h, '.tb-b[title="Maximise"]');
    check('PIN-main-start-restore-relayers', await until(8_000, () => !main2.isMaximized()) && await until(5_000, () => isLayered(main2)), await typesOf(main2));
    await click(h, '.tb-b[title="Always on top"]');
    check('PIN-main-unpinned', await until(5_000, () => isPlain(main2)) && !main2.isAlwaysOnTop(), await typesOf(main2));
    await popClick('.tb-b[title="Always on top"]');
    await until(5_000, () => isPlain(popWin()));

    // cynod refuses a window that is not this app's: a window of a separate child process (never a real foreign window).
    const code = (p: unknown) => cynod.call('windows.setPinLayer', p).then(() => 'ok', (e: { code?: string }) => e.code ?? 'error');
    const childDir = mkTemp('ui-pin-child');
    const childScript = path.join(childDir, 'child.js');
    fs.writeFileSync(childScript, `const { app, BrowserWindow } = require('electron');
app.whenReady().then(() => { const w = new BrowserWindow({ width: 200, height: 100, show: true, focusable: false });
  console.log('XID ' + w.getNativeWindowHandle().readUInt32LE(0)); });
process.stdin.resume(); process.stdin.on('end', () => app.quit());`);
    const child = spawn(process.execPath, [childScript, '--ozone-platform=x11', '--no-sandbox', `--user-data-dir=${path.join(childDir, 'profile')}`], { stdio: ['pipe', 'pipe', 'ignore'] });
    try {
      const childId = await new Promise<number | undefined>(resolve => {
        const t = setTimeout(() => resolve(undefined), 15_000);
        child.stdout!.on('data', d => { const m = /XID (\d+)/.exec(String(d)); if (m) { clearTimeout(t); resolve(Number(m[1])); } });
      });
      check('PIN-cynod-refuses-foreign-window', childId !== undefined && await code({ id: childId, on: true }) === 'not_permitted', String(childId !== undefined));
    } finally { child.stdin!.end(); setTimeout(() => child.kill(), 3_000).unref(); }
    check('PIN-cynod-refuses-bad-id', await code({ id: 0, on: true }) === 'bad_params');
    check('PIN-cynod-accepts-own-window', await code({ id: Number(xidOf(popWin())), on: false }) === 'ok');
  } catch (e) { check('PIN-run', false, String((e as Error)?.message ?? e).slice(0, 300)); }
  finally {
    if (stand && !stand.isDestroyed()) stand.destroy();
    if (pointerDown) await execOut('xdotool', ['mouseup', '1']); // never leave button 1 pressed on the desktop
  }
  clearTimeout(timer);
  if (failed.length > 0) return done(false, failed.join(', '));
  done(true); // prints TEST_PASS
}

// ---- ui-characters: the top bar's character chips and hover cards ---------------------------------------------------
// The product starts on the test seams: a scripted vault (FakeCynod) and a fake ESI. The fake pilots are the ones nameguard knows; no name
// reaches the console (the guard checks the main process, the checks below never print a name).

export const PILOT_NUMBERS = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen'];
export const LOCATION_SCOPE = 'esi-location.read_location.v1';
export const CID = (n: number): number => 90_000_000 + n;

export async function runUiCharactersTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const report = reporter(failed);
  const check = (name: string, ok: boolean, extra = ''): void => report(name, ok, extra.replace(/Pilot [A-Z][a-z]+|Ąśka Test|90{6}\d\d/g, '#')); // the output carries neither a fake pilot's name nor an id
  const leaks = installNameGuard();
  const timer = setTimeout(() => done(false, 'timeout'), 300_000);
  try {
    const std = esiScopes.standard as string[];
    const stamp = { addedAt: '2026-01-01T00:00:00Z', refreshedAt: '2026-02-03T04:05:06Z' };
    const mk = (n: number, o: { scopes?: string[]; needsReauth?: boolean } = {}) =>
      ({ id: CID(n), name: `Pilot ${PILOT_NUMBERS[n - 1]}`, scopes: o.scopes ?? std, ...(o.needsReauth ? { needsReauth: true } : {}), ...stamp });
    // 1 to 3 online, 4 offline, 5 online without the location scope (re-authorise), 6 offline, 7 offline with a dead sign-in
    const SEVEN = [mk(1), mk(2), mk(3), mk(4), mk(5, { scopes: std.filter(s => s !== LOCATION_SCOPE) }), mk(6), mk(7, { needsReauth: true })];
    const FOURTEEN = Array.from({ length: 14 }, (_, i) => mk(i + 1));
    const fake = new FakeCynod();
    fake.vaultFull = SEVEN;
    scriptBeginAdd(fake);
    // portraits: a loopback image server; pilot 3 has none (404), so its chip shows the failed look
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
    const imgSrv = http.createServer((rq, rs) => { if ((rq.url ?? '').includes(`/${CID(3)}/`)) { rs.statusCode = 404; rs.end(); } else { rs.setHeader('content-type', 'image/png'); rs.end(PNG); } });
    await new Promise<void>(r => imgSrv.listen(0, '127.0.0.1', () => r()));
    const onlineNow = new Set([1, 2, 3, 5]);
    const t0 = Date.now();
    const iso = (agoMs: number) => new Date(t0 - agoMs).toISOString();
    const ok = (body: unknown) => ({ status: 200, body });
    const failing404 = new Set<number>(); // pilots whose presence routes answer 404
    const esiGet: EsiGet = async (_c, p) => {
      const m = /^\/characters\/(\d+)\/(\w+)$/.exec(p);
      if (m) {
        const n = Number(m[1]) - 90_000_000;
        if (failing404.has(n)) return { status: 404, body: { error: 'Not found' } };
        switch (m[2]) {
          case 'online': return ok({ online: onlineNow.has(n), last_login: iso((3 * 3600 + 12 * 60 + 5) * 1000), last_logout: iso((2 * 86400 + 3 * 3600 + 60) * 1000) });
          case 'location': return ok({ solar_system_id: 30001000 });
          case 'ship': return ok({ ship_type_id: 11978 });
          case 'wallet': return ok(12_345_678.9);
          case 'skillqueue': return ok([]);
        }
      }
      if (p === '/universe/systems/30001000') return ok({ name: 'Test System', constellation_id: 20000100, security_status: -0.4 });
      if (p === '/universe/constellations/20000100') return ok({ name: 'Test Constellation', region_id: 10000100 });
      if (p === '/universe/regions/10000100') return ok({ name: 'Test Region' });
      if (p === '/universe/types/11978') return ok({ name: 'Paladin' });
      return { status: 404, body: null };
    };

    const pid = 'dev.evecyno.test.ui';
    const dst = copyPlugin(FIXTURE, pid);
    const opened: string[] = [];
    clearWindowSpots();
    const h = await start({ hidden: false, dirs: [path.dirname(dst)], prompter: allowAll(), esiGet, vaultCall: (m, p) => fake.call(m, p), openExternal: async u => { opened.push(u); }, characters: () => [] });
    h.portraitDeps.base = `http://127.0.0.1:${(imgSrv.address() as { port: number }).port}`;
    await h.vault.init(); // the list moves, so a portrait that failed against the closed default port is asked again
    const host = h.host;
    const wc = () => h.mainWindow.hostView()!.webContents;
    const J = JSON.stringify;
    const q = <T>(js: string) => page<T>(h, js);
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
    const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
    const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
    const rectOf = (sel: string) => q<{ x: number; y: number; w: number; h: number } | null>(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
    const moveTo = async (sel: string): Promise<boolean> => { const r = await rectOf(sel); if (!r) return false; wc().sendInputEvent({ type: 'mouseMove', x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2) }); return true; };
    const away = (): void => { wc().sendInputEvent({ type: 'mouseMove', x: 640, y: 520 }); };
    const press = (keyCode: string): void => { wc().focus(); wc().sendInputEvent({ type: 'keyDown', keyCode }); wc().sendInputEvent({ type: 'keyUp', keyCode }); };
    const route = () => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
    type Card = { b: string | null; tags: string[]; kv: string[]; btn: string | null; lbl: string | null; rows: string[] };
    const card = () => q<Card | null>(`(() => { const c = document.querySelector('.hcard'); if (!c) return null; return {
      b: c.querySelector('.hh b')?.textContent ?? null, tags: [...c.querySelectorAll('.hh .tag')].map(t => t.className + '|' + t.textContent.trim()),
      kv: [...c.querySelectorAll('.kv b')].map(b => b.textContent), btn: c.querySelector('.btn')?.textContent.trim() ?? null,
      lbl: c.querySelector(':scope > .lbl')?.textContent ?? null, rows: [...c.querySelectorAll('.hl')].map(r => r.textContent.trim()) }; })()`);
    const cardGone = async (): Promise<boolean> => { away(); return until(3_000, async () => !(await exists('.hcard'))); };
    const hoverCard = async (sel: string): Promise<Card | null> => {
      await cardGone();
      if (!(await moveTo(sel))) return null;
      return (await until(4_000, () => exists('.hcard'))) ? card() : null;
    };
    const redrawn = (f: (() => Promise<boolean>)) => until(8_000, f);
    // The dialog a round opens is closed the way a user would (Done, Cancel or Later); a test that ends its round with the host's cancel calls this.
    const dismissWizard = async (): Promise<void> => {
      if (!(await until(2_000, () => exists('.scrim .dlg')))) return;
      await q(`(() => { const b = [...document.querySelectorAll('.scrim .dlg-f .btn')].find(x => ['Done', 'Cancel', 'Later'].includes(x.textContent.trim())); b?.click(); return true; })()`);
      await until(5_000, async () => !(await exists('.scrim')) && !h.layer.isRaised('main'));
    };
    const endRound = async (): Promise<void> => { await h.rounds.cancel(); await until(8_000, () => h.rounds.currentView() === null); await dismissWizard(); };
    const sizeTo = async (w: number, mode: string): Promise<boolean> => {
      h.main()!.setBounds(onPrimary({ x: 100, y: 100, width: w, height: 740 }));
      return until(5_000, async () => (await q<string | undefined>(`document.querySelector('.win').dataset.mode`)) === mode);
    };

    check('UI-load', await until(15_000, () => loaded(h)) && await until(15_000, () => booted(h)));
    // 2026-11-10: the plugin's name in "Asked by <name>." is drawn as text (no markup from a name) and capped at 40 characters with an ellipsis (the wizard's own note)
    {
      const r = await page<{ markup: boolean; short: string; long: string; longLen: number; html: string }>(h, `(async () => { const m = await import('./js/wizard.js');
        const a = m.askedByNote('<b>Evil</b><img src=x onerror=1>'), b = m.askedByNote('Z'.repeat(500)), c = m.askedByNote('Fixture Characters');
        return { markup: a.querySelector('b, img') !== null, html: a.querySelector('span').textContent, short: c.querySelector('span').textContent, long: b.querySelector('span').textContent, longLen: [...b.querySelector('span').textContent].length }; })()`);
      check('UI-chars-asked-by-text-capped: "Asked by <name>." draws a name as text only (<b>, <img> stay words) and cuts a 500-character name to 40 characters with an ellipsis',
        !r.markup && r.html === 'Asked by <b>Evil</b><img src=x onerror=1>.' && r.short === 'Asked by Fixture Characters.'
        && r.long === `Asked by ${'Z'.repeat(39)}\u2026.` && r.longLen === 'Asked by .'.length + 40, J(r));
    }
    // 2026-11-10: a request that reaches the page before it boots is acted on once, and the LAST request wins whatever its kind (characters.show then view.show: the view; view.show then
    // characters.show: the Characters page with its focus; overview.show last: the overview). The class is the page's own (renderer-src/afterboot.ts), driven here without a reload.
    {
      const seq = await page<string[]>(h, `(async () => { const { AfterBoot, charactersAfter } = await import('./js/afterboot.js'); const J = JSON.stringify, out = [];
        const run = f => { const a = new AfterBoot(); f(a); const first = a.take(); out.push(J(first), J(a.take())); };
        run(a => { a.set(charactersAfter(undefined)); a.set({ kind: 'view', id: 'p.x' }); });
        run(a => { a.set({ kind: 'view', id: 'p.x' }); a.set(charactersAfter(90000001)); });
        run(a => { a.set({ kind: 'view', id: 'p.x' }); a.set({ kind: 'overview' }); });
        run(a => { a.set(charactersAfter(90000001)); a.set(charactersAfter(undefined)); });
        run(() => {});
        return out; })()`);
      check('UI-afterboot-last-event-wins: before the page boots the last of characters.show, view.show and overview.show is the one acted on, once',
        J(seq) === J(['{"kind":"view","id":"p.x"}', 'null', '{"kind":"characters","focus":90000001}', 'null', '{"kind":"overview"}', 'null', '{"kind":"characters"}', 'null', 'null', 'null']), J(seq));
    }
    // a known state: the groups of this run, the first expanded, the second collapsed
    for (const g of h.groups.list()) h.groups.remove(g.id);
    const main = h.groups.create('Main'), miners = h.groups.create('Miners');
    const setGroups = (a: number[], b: number[]): void => { h.groups.setMembers(main.id, a.map(CID)); h.groups.setMembers(miners.id, b.map(CID)); };
    setGroups([1, 2, 3, 4, 5], [6, 7]);
    h.charactersModel.collapse(main.id, 'chips', false);
    h.charactersModel.collapse(miners.id, 'chips', true);
    check('UI-size-wide', await sizeTo(1590, 'g3'));
    // the fake ESI answers: wait for the presence data the cards show (online, place, ship, last seen)
    const hasPresence = (): boolean => {
      const v = h.charactersModel.view();
      const one = v.characters.find(c => c.id === CID(1)), four = v.characters.find(c => c.id === CID(4));
      const whole = (c: typeof one): boolean => !!c && !!c.presence.ship && /Test System, Test Region/.test(c.presence.location ?? ''); // the place and the names the cards show
      return v.characters.length === 7 && one?.presence.online === true && whole(one) && !!one.presence.onlineFor && four?.presence.online === false && !!four.presence.lastSeen && whole(four);
    };
    check('UI-fake-presence', await until(120_000, hasPresence));
    const chipsDrawn = () => until(8_000, async () => (await count('.top .grp .chip[data-id]')) === 5);

    // UI-chip-portrait / UI-card-portrait: an image beside the first name, the label unchanged, the failed one dashed
    {
      const shown = await until(8_000, async () => (await count('.top .chip[data-id] .av.px .pi img')) >= 4);
      const imgs = await q<string[]>(`[...document.querySelectorAll('.top .chip[data-id] .av.px .pi img')].map(i => i.getAttribute('src') ?? '')`);
      check('UI-chip-portrait: the chips show data: images', shown && imgs.every(u => u.startsWith('data:image/png;base64,')), J(imgs.length));
      check('UI-chip-portrait: the failed one shows dashed initials', await until(8_000, async () => (await count(`.top .chip[data-id="${CID(3)}"] .av.px.fl .ini`)) === 1));
      check('UI-chip-portrait: the label stays name and state', await q<boolean>(`document.querySelector('.top .chip[data-id="${CID(1)}"]')?.getAttribute('aria-label') === 'Pilot ${PILOT_NUMBERS[0]}, online'`));
      check('UI-chip-portrait: the first name sits in .nm', J(await texts(`.top .chip[data-id="${CID(1)}"] .nm`)).length > 2);
      // look-alike first names (all the fixtures start with "Pilot"): the chip shows the full nickname in a wide .nm
      check('UI-chip-portrait: look-alike first names show the full nickname', J(await texts(`.top .chip[data-id="${CID(1)}"] .nm.w`)) === J([`Pilot ${PILOT_NUMBERS[0]}`]));
    }

    // UI-chips-groups
    check('UI-chips-groups', await chipsDrawn()
      && J(await texts('.top .grp .gl')) === J(['Main · 5']) && (await count('.top .grp .chip')) === 5
      && J(await texts('.top > .chip.coll')) === J(['Miners · 2 offline']), J(await texts('.top > .chip, .top .gl')));
    // UI-chip-online-dot: an online character's .av has .on, an offline chip is .chip.off, a re-authorisation chip is .chip.ra with a key
    check('UI-chip-online-dot', await q<boolean>(`(() => {
      const c = n => document.querySelector('.top .chip[data-id="' + (90000000 + n) + '"]');
      return c(1).querySelector('.av').classList.contains('on') && !c(1).classList.contains('off') && c(4).classList.contains('off') && !c(4).querySelector('.av').classList.contains('on')
        && c(5).classList.contains('ra') && !!c(5).querySelector('svg use[href="#i-key"]') && c(1).dataset.c === 'Pilot' && c(1).textContent.trim().endsWith('Pilot ${PILOT_NUMBERS[0]}');
    })()`));
    // The chips show the first word of the name; two of them share it, so the cards below carry the full names.

    // UI-chip-coll-toggle: a click expands Miners; the state persists over a reload; the label collapses it again
    await until(5_000, async () => (await exists('.top > .chip.coll')) && !h.layer.isRaised('main')); // drawn, and no layer still lowering
    await q(`(() => { window.__log = []; const call = window.evecyno.call; window.evecyno.call = (m, p) => { const r = call(m, p); if (m === 'characters.collapse') { window.__log.push('call'); r.then(() => window.__log.push('ok'), e => window.__log.push('err:' + (e && e.code))); } return r; }; window.__logOk = window.evecyno.call !== call; return true; })()`); // __logOk false: the bridge object is frozen and the diagnostic below stays empty
    const clicked = await click(h, '.top > .chip.coll');
    check('UI-chip-coll-toggle', await redrawn(async () => J(await texts('.top .grp .gl')) === J(['Main · 5', 'Miners · 2']) && (await count('.top > .chip.coll')) === 0),
      `clicked=${clicked} logOk=${await q('window.__logOk')} log=${J(await q('window.__log'))} chips=${J(await texts('.top > .chip, .top .gl'))}`);
    wc().reload();
    await sleep(500);
    const back = await until(15_000, () => loaded(h)) && await until(15_000, () => booted(h));
    check('UI-chip-coll-persisted', back && await redrawn(async () => J(await texts('.top .grp .gl')) === J(['Main · 5', 'Miners · 2'])));
    await q(`[...document.querySelectorAll('.top .gl')].find(g => g.textContent.startsWith('Miners')).click(); true`);
    check('UI-chip-coll-collapse', await redrawn(async () => J(await texts('.top > .chip.coll')) === J(['Miners · 2 offline'])) && (await count('.top .grp .chip[data-id]')) === 5);

    // UI-hcard-online: 400 ms of hover; not before
    await cardGone();
    await moveTo('.top .chip[data-id="90000001"]');
    await sleep(200);
    const early = await exists('.hcard');
    await sleep(130); // 330 ms: still not (a shorter delay than 400 ms fails here)
    const early2 = await exists('.hcard');
    const online = (await until(4_000, () => exists('.hcard'))) ? await card() : null;
    check('UI-hcard-delay', !early && !early2 && online !== null);
    check('UI-hcard-online', online !== null && online.b === 'Pilot One' && online.tags[0] === 'tag ok|Online' && online.tags[1] === 'tag|Main'
      && online.kv[0] === 'Test System, Test Region, null-sec' && online.kv[1] === 'Paladin, in space' && /^3 h 12 min online$/.test(online.kv[2] ?? '') && online.btn === null, J(online));
    { const r = await q<CursorReport>(cursorJs(['.chip[role="button"]', '.top .gl[role="button"]'])); check('UI-cursor', cursorOk(r), J(r)); }
    // the card lies inside the window and under the chip
    check('UI-hcard-placed', await q<boolean>(`(() => { const r = document.querySelector('.hcard').getBoundingClientRect(), c = document.querySelector('.top .chip[data-id="90000001"]').getBoundingClientRect();
      return r.width > 0 && r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight && r.top >= c.bottom; })()`));
    check('UI-hcard-leave', await cardGone());

    // UI-hcard-offline
    const off = await hoverCard('.top .chip[data-id="90000004"]');
    check('UI-hcard-offline', off !== null && off.b === 'Pilot Four' && off.tags[0] === 'tag|Offline' && /^Last seen 2 d/.test(off.kv[0] ?? '') && off.kv[1] === 'Test System, Test Region, null-sec' && off.kv[2] === 'Paladin, in space' && off.btn === null, J(off));

    // UI-hcard-not-shared: no location scope; the button starts the re-authorisation of this character
    const ns = await hoverCard('.top .chip[data-id="90000005"]');
    check('UI-hcard-not-shared', ns !== null && ns.b === 'Pilot Five' && ns.kv[0] === 'Location not shared' && ns.btn === 'Re-authorise', J(ns));
    const waitsBefore = fake.waits().length, openedBefore = opened.length;
    await click(h, '.hcard .btn');
    check('UI-hcard-reauth-starts', await until(8_000, () => fake.waits().length === waitsBefore + 1 && opened.length === openedBefore + 1 && h.rounds.currentView()?.kind === 'reauth' && h.rounds.currentView()?.expect === 'Pilot Five') // the round is for this character
      && await until(3_000, async () => !(await exists('.hcard'))));
    await endRound();
    check('UI-hcard-reauth-ends', await until(8_000, () => h.rounds.currentView() === null));

    // UI-hcard-group: the collapsed group's member list; the member with a dead sign-in reads "Re-auth"
    const grp = await hoverCard('.top > .chip.coll');
    check('UI-hcard-group', grp !== null && grp.lbl === 'Miners · 2 offline' && grp.rows.length === 2 && /Pilot Six\s*(Paladin)?$/.test(grp.rows[0]) && /Pilot Seven\s*Re-auth$/.test(grp.rows[1]), J(grp));
    check('UI-hcard-group-portrait: 26px portraits per member', await q<boolean>(`document.querySelectorAll('.hcard .hl .av.s26.px').length === 2`));
    check('UI-chip-coll-reauth', await q<boolean>(`!!document.querySelector('.top > .chip.coll.ra svg use[href="#i-key"]')`));
    await cardGone();

    // The keyboard: focus opens the card, Tab moves into its button, Escape gives the focus back to the chip, Enter on a chip shows the overview
    const key = (k: string, shift = false): void => { wc().focus(); wc().sendInputEvent({ type: 'keyDown', keyCode: k, ...(shift ? { modifiers: ['shift'] as 'shift'[] } : {}) }); wc().sendInputEvent({ type: 'keyUp', keyCode: k }); };
    const activeIs = (sel: string) => q<boolean>(`!!document.activeElement && document.activeElement.matches(${J(sel)})`);
    const chip = (n: number) => `.top .chip[data-id="${CID(n)}"]`;
    await q(`document.querySelector(${J(chip(4))}).focus(); true`);
    key('Tab');
    check('UI-hcard-focus-opens', await until(4_000, async () => (await exists('.hcard')) && (await card())?.b === 'Pilot Five') && await activeIs(chip(5)));
    check('UI-chip-aria', await q<boolean>(`(() => { const c = document.querySelector(${J(chip(5))}); return c.getAttribute('aria-expanded') === 'true' && /re-authorisation needed$/.test(c.getAttribute('aria-label'))
      && document.querySelector(${J(chip(1))}).getAttribute('aria-label').endsWith('online') && document.querySelector('.top .gl').getAttribute('aria-expanded') === 'true'; })()`));
    key('Tab');
    await sleep(500);
    check('UI-hcard-keyboard-into-card', await activeIs('.hcard .btn') && await exists('.hcard'));
    key('Escape');
    check('UI-hcard-escape-returns-focus', await until(3_000, async () => !(await exists('.hcard'))) && await activeIs(chip(5)));
    await sleep(300);
    check('UI-hcard-escape-stays-closed', !(await exists('.hcard')));
    await q(`document.querySelector(${J(chip(4))}).focus(); true`);
    key('Tab');
    await until(4_000, async () => (await exists('.hcard')) && (await card())?.b === 'Pilot Five');
    key('Tab');
    await until(2_000, () => activeIs('.hcard .btn'));
    const w5 = fake.waits().length;
    key('Return');
    check('UI-hcard-keyboard-reauth', await until(8_000, () => fake.waits().length === w5 + 1 && h.rounds.currentView()?.expect === 'Pilot Five'));
    await endRound();
    await until(8_000, () => h.rounds.currentView() === null);
    await cardGone();
    // Enter on the label collapses the group and the keyboard stays with that group; Enter on the collapsed chip expands it again
    await q(`document.querySelector('.top .gl').focus(); true`);
    key('Return');
    check('UI-chip-focus-kept-collapse', await until(5_000, () => activeIs(`.top > .chip.coll[data-group="${main.id}"]`)));
    key('Return');
    check('UI-chip-focus-kept-expand', await until(5_000, () => activeIs(`.top .gl[data-gl="${main.id}"]`)));
    await q(`document.activeElement.blur(); true`);
    await cardGone();

    // UI-chip-coll-on: a group with someone online is the chip with the stacked avatars and "<k> online"
    onlineNow.add(6);
    h.presence.refresh(CID(6));
    check('UI-chip-coll-on', await until(40_000, () => h.charactersModel.view().characters.find(c => c.id === CID(6))?.presence.online === true)
      && await redrawn(async () => (await count('.top > .chip.coll.on .stack .av.mini')) === 2)
      && await q<boolean>(`(() => { const c = document.querySelector('.top > .chip.coll.on'); return c.textContent.endsWith('Miners · 1 online') && [...c.querySelectorAll('.av.mini')].map(a => a.classList.contains('on')).join() === 'true,false'; })()`));
    // narrow: somebody is online in Miners, so its dot keeps the default colour (nobody online: the design's dim one)
    check('UI-chip-coll-on-narrow', await sizeTo(960, 'narrow') && await redrawn(async () => (await count('.top > .chip.coll .sd')) === 1)
      && await q<boolean>(`!document.querySelector('.top > .chip.coll .sd').hasAttribute('style') && document.querySelector('.top > .chip.coll').textContent.trim() === 'Miners · 2'`));
    await sizeTo(1590, 'g3');
    onlineNow.delete(6); // back to a group nobody is in for the checks that follow
    h.presence.refresh(CID(6));
    await until(40_000, () => h.charactersModel.view().characters.find(c => c.id === CID(6))?.presence.online === false);

    // UI-hcard-over-view: with a plugin view in the slot the card is drawn over its snapshot (the host layer is up) and the live view comes back
    await host.registry.activate(pid);
    check('UI-view-ready', await until(10_000, () => host.isReady(pid)));
    await click(h, '.rail .ri.host[title="Home"]');
    await until(3_000, () => exists('.tiles'));
    await q(`document.querySelector('.tile[data-id="${pid}"]').click(); true`);
    check('UI-view-open', await until(8_000, async () => host.isViewShown(pid) && await exists('.fh')));
    // The card never takes the keyboard from the plugin view the user is in
    const pwc = host.viewOf(pid)!.webContents;
    pwc.focus();
    const hadKeys = await until(3_000, () => pwc.isFocused());
    await cardGone(); // a pointer move while the plugin view has the keyboard, so the host page sees the pointer enter the chip
    await moveTo(chip(2));
    let upOverView = await until(3_000, async () => (await exists('.hcard')) && !host.isViewShown(pid));
    if (!upOverView) { await cardGone(); await moveTo(chip(2)); upOverView = await until(5_000, async () => (await exists('.hcard')) && !host.isViewShown(pid)); } // the first pointer move into a window whose keyboard is in another view can be swallowed by the test's synthetic input
    const diag = `card=${await exists('.hcard')} chipRect=${J(await rectOf(chip(2)))} route=${await route()} shown=${host.isViewShown(pid)}`;
    const heldDuring = !wc().isFocused(); // hiding the view drops its focus, but the card does not hand the keyboard to the host page; it comes back on close
    await cardGone();
    await until(3_000, () => host.isViewShown(pid));
    await sleep(300);
    check('UI-hcard-keeps-plugin-keyboard', hadKeys && upOverView && heldDuring && host.isViewShown(pid) && pwc.isFocused() && !wc().isFocused(),
      `${diag} had=${hadKeys} up=${upOverView} during=${heldDuring} shown=${host.isViewShown(pid)} plugin=${pwc.isFocused()} host=${wc().isFocused()}`);
    await moveTo(chip(2));
    check('UI-hcard-over-view', await until(5_000, async () => (await exists('.hcard')) && !host.isViewShown(pid) && await exists('.pv > img[data-repo-only="true"]')));
    press('Escape');
    check('UI-hcard-escape', await until(3_000, async () => !(await exists('.hcard')) && host.isViewShown(pid) && !(await exists('.pv > img'))));
    await cardGone();
    // Moving from one chip to the next hands the layer over; the live view does not come back in between
    let flashes = 0;
    const stop = setInterval(() => { if (host.isViewShown(pid)) flashes++; }, 20);
    await moveTo(chip(1));
    await until(5_000, async () => (await card())?.b === 'Pilot One');
    flashes = 0;
    await moveTo(chip(2));
    await until(5_000, async () => (await card())?.b === 'Pilot Two');
    await sleep(300);
    clearInterval(stop);
    check('UI-hcard-handoff-no-flicker', flashes === 0 && !host.isViewShown(pid) && (await card())?.b === 'Pilot Two', `flashes=${flashes}`);
    await cardGone();
    // a real click on a chip (or the rail, or the card's button) while a card is up and the plugin view had the keyboard: the click moved the
    // keyboard to the host page, and the card's close must not take it back for the view that is about to go.
    const openPluginView = async (): Promise<boolean> => {
      await click(h, '.rail .ri.host[title="Home"]');
      await until(3_000, () => exists('.tiles'));
      await q(`document.querySelector('.tile[data-id="${pid}"]').click(); true`);
      return until(8_000, async () => host.isViewShown(pid) && await exists('.fh') && !h.layer.isRaised('main'));
    };
    const hoverUp = async (sel: string, who: string): Promise<boolean> => {
      for (let i = 0; i < 2; i++) {
        await cardGone();
        await moveTo(sel);
        if (await until(i === 0 ? 3_000 : 5_000, async () => (await card())?.b === who)) return true;
      }
      return false;
    };
    const mouse = async (sel: string): Promise<void> => { // a native click moves the keyboard to the page first
      const r = (await rectOf(sel))!, x = Math.round(r.x + r.w / 2), y = Math.round(r.y + r.h / 2);
      wc().focus();
      wc().sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      wc().sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    };
    const hostHasKeys = async (): Promise<boolean> => { await sleep(500); return wc().isFocused() && !pwc.isFocused(); };
    pwc.focus();
    await until(3_000, () => pwc.isFocused());
    check('UI-hcard-click-chip-keeps-host-keyboard', await hoverUp(chip(3), 'Pilot Three') && await (async () => { await mouse(chip(3)); return until(5_000, async () => (await route()) === 'characters'); })() && await hostHasKeys());
    check('UI-hcard-route-change-keeps-host-keyboard', await openPluginView() && (pwc.focus(), await until(3_000, () => pwc.isFocused())) && await hoverUp(chip(2), 'Pilot Two')
      && await (async () => { await mouse('.rail .ri.host[title="Characters"]'); return until(5_000, async () => (await route()) === 'characters'); })() && await hostHasKeys());
    check('UI-hcard-button-keeps-host-keyboard', await openPluginView() && (pwc.focus(), await until(3_000, () => pwc.isFocused())) && await hoverUp(chip(5), 'Pilot Five'));
    const wb = fake.waits().length;
    await mouse('.hcard .btn');
    check('UI-hcard-button-click', await until(8_000, () => fake.waits().length === wb + 1 && h.rounds.currentView()?.expect === 'Pilot Five') && await until(3_000, async () => !(await exists('.hcard'))) && await hostHasKeys());
    await endRound();
    await until(8_000, () => h.rounds.currentView() === null);
    // closing a permission prompt (it raises the layer as its own popup and takes the keyboard) leaves the keyboard on the host page
    check('UI-prompt-close-keeps-host-keyboard', await openPluginView() && (pwc.focus(), await until(3_000, () => pwc.isFocused()))
      && await q<boolean>(`(async () => { const m = await import('./js/layer.js'); await m.withLayer(() => {}, true); window.__rel = m.releaseLayer; return true; })()`)
      && await until(3_000, () => wc().isFocused() && !host.isViewShown(pid))
      && await q<boolean>(`(() => { window.__rel(); return true; })()`) && await until(5_000, () => host.isViewShown(pid) && !h.layer.isRaised('main')) && await hostHasKeys());
    await openPluginView();
    // a chip click over the plugin view leaves the view (as Home does) and shows the overview
    await click(h, '.rail .ri.host[title="Home"]');
    await until(3_000, () => exists('.tiles'));

    // UI-chip-click-focus: the overview opens with that character focused
    await q(`window.__foc = []; window.evecyno.on('characters.changed', v => { if (v.focus !== undefined) window.__foc.push(v.focus); }); true`);
    await click(h, '.top .chip[data-id="90000003"]');
    check('UI-chip-click-focus', await until(5_000, async () => (await route()) === 'characters' && await q<boolean>(`document.querySelector('.rail .ri.host[title="Characters"]').classList.contains('on')`)
      && (await q<number[]>('window.__foc')).includes(CID(3))));
    check('UI-rail-characters', !(await q<boolean>(`document.querySelector('.rail .ri.host[title="Characters"]').hidden`)) && await q<boolean>(`!document.querySelector('.rail .ri.host[title="Home"]').classList.contains('on')`));
    await click(h, '.rail .ri.host[title="Home"]');
    check('UI-rail-home-back', await until(3_000, async () => (await route()) === 'home'));

    // The palette's character rows and its "Characters" host row show the overview too
    const palette = async (query: string, row: string): Promise<boolean> => {
      wc().focus();
      wc().sendInputEvent({ type: 'keyDown', keyCode: 'k', modifiers: ['control'] });
      wc().sendInputEvent({ type: 'keyUp', keyCode: 'k', modifiers: ['control'] });
      if (!(await until(3_000, () => exists('.pal')))) return false;
      await q(`(() => { const i = document.querySelector('.pal input'); i.value = ${J(query)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      if (!(await until(3_000, async () => (await texts('.pal .pr b')).includes(row)))) return false;
      return q<boolean>(`(() => { const r = [...document.querySelectorAll('.pal .pr')].find(e => e.querySelector('b')?.textContent === ${J(row)}); if (!r) return false; r.click(); return true; })()`);
    };
    check('UI-palette-characters-row', await palette('characters', 'Characters') && await until(5_000, async () => (await route()) === 'characters'));
    await click(h, '.rail .ri.host[title="Home"]');
    await until(3_000, async () => (await route()) === 'home');
    check('UI-palette-character-focus', await palette('Pilot Two', 'Pilot Two') && await until(8_000, async () => (await route()) === 'characters' && (await q<number[]>('window.__foc')).includes(CID(2))));
    await click(h, '.rail .ri.host[title="Home"]');
    await until(3_000, async () => (await route()) === 'home');

    // A character picked and then Home (or a plugin) at once: the late `characters.changed` of the focus never takes the page back to Characters.
    // `held` samples the route for 700 ms (the model's coalescing is 250 ms; the old code navigated on the first event and again on the one `showCharacters` caused).
    const held = async (want: () => Promise<boolean>): Promise<string> => {
      const end = Date.now() + 700;
      while (Date.now() < end) { if (!(await want())) return await route() ?? 'none'; await sleep(40); }
      return 'held';
    };
    await palette('Pilot Three', 'Pilot Three');
    await click(h, '.rail .ri.host[title="Home"]');
    check('UI-chars-focus-stays-palette: Home right after a palette character row stays on Home', await held(async () => (await route()) === 'home') === 'held', await route());
    await click(h, '.top .chip[data-id="90000003"]');
    await click(h, '.rail .ri.host[title="Home"]');
    check('UI-chars-focus-stays-chip: Home right after a chip stays on Home', await held(async () => (await route()) === 'home') === 'held', await route());
    await click(h, '.top .chip[data-id="90000002"]');
    await q(`document.querySelector('.rail .ri[data-id="${pid}"]')?.click(); true`); // the chip shows the overview at once, so the plugin comes from the rail
    check('UI-chars-focus-stays-chip-plugin: a plugin view right after a chip stays', await held(async () => (await route()) !== 'characters') === 'held' && await until(5_000, async () => host.isViewShown(pid) && (await route()) === 'plugin'), await route());
    await click(h, '.rail .ri.host[title="Home"]');
    await until(3_000, async () => (await route()) === 'home');

    // The event that carries the focus can go out before the overview is drawn: the answer of `characters.focusWindow` is held 700 ms here, so the model's flush (250 ms) falls
    // between the focus call and the page's mount. The page sends the focus again once it is drawn, so the row still ends up focused (the resend never navigates).
    {
      const ovw = h.overview as unknown as { focus: () => unknown };
      ovw.focus = () => new Promise<boolean>(r => setTimeout(() => r(false), 700));
      try {
        await click(h, '.rail .ri.host[title="Home"]');
        await until(3_000, async () => (await route()) === 'home');
        const onRow = (n: number) => q<boolean>(`document.querySelector('.orow[data-id="${CID(n)}"]')?.classList.contains('on') === true`);
        await palette('Pilot Five', 'Pilot Five');
        check('UI-chars-focus-late-palette: the focus event before the overview is drawn still marks the row', await until(6_000, async () => (await route()) === 'characters' && await onRow(5)), await route());
        await click(h, '.rail .ri.host[title="Home"]');
        await until(3_000, async () => (await route()) === 'home');
        await click(h, '.top .chip[data-id="90000001"]');
        check('UI-chars-focus-late-chip: the same for a chip', await until(6_000, async () => (await route()) === 'characters' && await onRow(1)), await route());
      } finally { delete (ovw as Partial<typeof ovw>).focus; }
      await click(h, '.rail .ri.host[title="Home"]');
      await until(3_000, async () => (await route()) === 'home');
    }

    // characters.open (API 1.17.0): a click in a plugin's view, then the call from its page: the main window shows the Characters page
    // focused on that pilot, or the re-authorisation dialog of that pilot. A copy of the fixture with `characters: all` is added for these checks and removed after.
    {
      const cid = 'dev.evecyno.test.uichars';
      const cdir = copyPlugin(FIXTURE, cid);
      const cmf = path.join(cdir, 'plugin.json');
      const cj = JSON.parse(fs.readFileSync(cmf, 'utf8')) as Record<string, unknown>;
      cj.name = 'Fixture Characters'; cj.engines = { 'eve-cyno-api': '^1.17' }; cj.permissions = { characters: 'all' };
      fs.writeFileSync(cmf, JSON.stringify(cj, null, 2));
      // A plugin's own calls go to the sidecar, whose test vault is empty: for these checks its vault.list is the scripted vault's (the one the host's views show), as
      // testmode-fitmanager's proxy does. The host reads its cynod at each call (ctx.cynod); the real one is put back after the block, whatever happens in it.
      const hc = host as unknown as { cynod: { call(m: string, p?: unknown): Promise<unknown> } };
      const realCynod = hc.cynod;
      hc.cynod = new Proxy(realCynod, {
        get: (t, k) => {
          if (k === 'call') return (m: string, p?: unknown) => (m === 'vault.list' ? fake.call(m, p) : t.call(m, p));
          const v = (t as unknown as Record<string | symbol, unknown>)[k];
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
      // What the dialog asks the round controller (a plugin's re-authorisation starts unpinned); the controller's own method is put back after the block.
      const reauthArgs: unknown[][] = [];
      const rr = h.rounds as unknown as { startReauth: (...a: unknown[]) => Promise<unknown> };
      const realStart = rr.startReauth.bind(h.rounds);
      rr.startReauth = (...a: unknown[]) => { reauthArgs.push(a); return realStart(...a); };
      try {
        const added = host.registry.addPluginDir(cdir).ok;
        await host.registry.activate(cid).catch(() => undefined);
        const ready = added && await until(10_000, () => host.isReady(cid));
        const viewOpen = async (): Promise<boolean> => {
          await click(h, '.rail .ri.host[title="Home"]');
          await until(3_000, () => exists(`.tile[data-id="${cid}"]`));
          await q(`document.querySelector('.tile[data-id="${cid}"]')?.click(); true`);
          return until(8_000, async () => host.isViewShown(cid) && !h.layer.isRaised('main'));
        };
        // A real click into the plugin's own view (its input-event earns the main page's credit), then the call from its page; an error comes back as text.
        const openFromPlugin = async (params: unknown): Promise<unknown> => {
          if (!(await viewOpen())) return 'no view';
          host.inputIn(cid, { type: 'mouseDown', x: 20, y: 20, button: 'left', clickCount: 1 });
          host.inputIn(cid, { type: 'mouseUp', x: 20, y: 20, button: 'left', clickCount: 1 });
          if (!(await until(2_000, () => host.os.mainCredits.has(cid)))) return 'no credit';
          return host.evalIn(cid, `(async () => { try { return await eveCyno.characters.open(${J(params)}); } catch (e) { return 'ERR ' + (e && e.code) + ': ' + (e && e.message); } })()`);
        };
        await q(`window.__foc = []; true`);
        const r1 = await openFromPlugin({ characterId: CID(4) });
        check('UI-chars-open-page: the main window shows the Characters page focused on that pilot', ready && r1 === true
          && await until(8_000, async () => (await route()) === 'characters' && (await q<number[]>('window.__foc')).includes(CID(4)) && !host.isViewShown(cid)), `${ready} ${J(r1)} ${await route()}`);
        // With the overview in its own window, that window comes forward focused on the pilot (the focus reaches the model, as a chip's does)
        await h.overview.open();
        const ow = () => h.overview.hostView()!.webContents;
        const owUp = await until(15_000, async () => { try { return (await ow().executeJavaScript('document.body.dataset.booted')) === 'true'; } catch { return false; } });
        check('UI-legal-foot-characters-window: the Characters window shows the FC disclaimer footer as the last child of .win, with the exact text', owUp && await ow().executeJavaScript(`(() => { const w = document.querySelector('.win'), f = w && w.lastElementChild; return !!f && f.matches('footer.legal-foot[role="contentinfo"]') && document.querySelectorAll('.legal-foot').length === 1 && f.textContent === 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.' && !f.hidden && f.getBoundingClientRect().height > 0; })()`));
        if (owUp) await ow().executeJavaScript(`window.__foc = []; window.evecyno.on('characters.changed', v => { if (v.focus !== undefined) window.__foc.push(v.focus); }); true`);
        const r3 = await openFromPlugin({ characterId: CID(2) });
        check('UI-chars-open-own-window: with the overview in its own window, that window shows the pilot focused', owUp && r3 === true
          && await until(8_000, async () => h.overview.isOpen() && ((await ow().executeJavaScript('window.__foc')) as number[]).includes(CID(2))), `${owUp} ${J(r3)}`);
        h.overview.close();
        await until(5_000, () => !h.overview.isOpen());
        const w0 = fake.waits().length, o0 = opened.length;
        const r2 = await openFromPlugin({ characterId: CID(5), reauth: true });
        check('UI-chars-open-reauth: the re-authorisation dialog of that pilot', r2 === true
          && await until(8_000, async () => fake.waits().length === w0 + 1 && opened.length === o0 + 1 && h.rounds.currentView()?.kind === 'reauth' && h.rounds.currentView()?.expect === 'Pilot Five' && await exists('.scrim .dlg')), J(r2));
        // The dialog names the plugin that asked, and the round starts unpinned (a later ensureScopes drops it when the pilot needs nothing)
        check('UI-chars-open-reauth-asked-by: the dialog says which plugin asked; the round is started unpinned', await until(5_000, () => q<boolean>(`(document.querySelector('.scrim .dlg')?.textContent ?? '').includes('Asked by Fixture Characters.')`))
          && J(reauthArgs.at(-1)) === J([CID(5), false, false]), `${J(reauthArgs)} ${await q<string>(`document.querySelector('.scrim .dlg')?.textContent ?? ''`)}`);
        await endRound();
      } finally {
        delete (rr as Partial<typeof rr>).startReauth;
        hc.cynod = realCynod;
        if (h.overview.isOpen()) { h.overview.close(); await until(5_000, () => !h.overview.isOpen()); }
        if (h.rounds.currentView() !== null) await endRound().catch(() => undefined);
        await host.registry.remove(cid).catch(() => undefined);
        host.grants.revoke(cid);
      }
      await click(h, '.rail .ri.host[title="Home"]');
      await until(5_000, async () => (await route()) === 'home' && !(await exists(`.tile[data-id="${cid}"]`)));
    }

    // UI-chips-overflow: 14 characters in one group at 1280 wide: the chips that fit, one "+N" that opens the overview
    fake.vaultFull = FOURTEEN;
    await h.vault.init();
    setGroups(FOURTEEN.map((_, i) => i + 1), []);
    check('UI-overflow-data', await until(10_000, () => h.charactersModel.view().characters.length === 14));
    const fitted = await redrawn(async () => (await count('.top .grp .chip.coll')) === 1);
    const shown = await count('.top .grp .chip[data-id]');
    const more = Number(((await texts('.top .grp .chip.coll'))[0] ?? '').replace('+', ''));
    check('UI-chips-overflow', fitted && shown >= 1 && shown < 14 && more === 14 - shown && J(await texts('.top .gl')) === J(['Main · 14']), `shown=${shown} more=${more}`);
    check('UI-chips-overflow-fits', await q<boolean>(`(() => { const t = document.querySelector('.top'), s = document.querySelector('.top .search').getBoundingClientRect(), g = document.querySelector('.top .grp').getBoundingClientRect();
      return g.right <= s.left && t.scrollWidth <= t.clientWidth + 1; })()`));
    await click(h, '.top .grp .chip.coll');
    check('UI-chips-overflow-opens-overview', await until(5_000, async () => (await route()) === 'characters'));
    await click(h, '.rail .ri.host[title="Home"]');

    // a 40 character group name (the label is wider than the 13 px body font says): the status items and the bell stay whole at both widths
    const LONG1 = 'Long group name for the fitting test one'.slice(0, 40), LONG2 = 'Long group name for the fitting test two'.slice(0, 40);
    h.groups.rename(main.id, LONG1);
    h.groups.rename(miners.id, LONG2);
    setGroups(FOURTEEN.slice(0, 7).map((_, i) => i + 1), [8, 9, 10, 11, 12, 13, 14]);
    h.charactersModel.collapse(miners.id, 'chips', true);
    const barWhole = () => q<boolean>(`(() => { const t = document.querySelector('.top'), tr = t.getBoundingClientRect(), b = document.querySelector('.top .ib[title="Notifications"]').getBoundingClientRect(), st = document.querySelector('.top .st').getBoundingClientRect(), sp = document.querySelector('.top .search, .top > .ib').getBoundingClientRect();
      return t.scrollWidth <= t.clientWidth + 1 && b.right <= tr.right && b.left >= st.right - 1 && st.left >= sp.right - 1 && st.width > 0 && [...t.children].every(c => c.hidden || c.getBoundingClientRect().right <= tr.right); })()`);
    for (const [w, mode] of [[1280, 'g3'], [960, 'narrow']] as const) {
      check(`UI-chips-long-name-${w}`, await sizeTo(w, mode) && await redrawn(async () => (await count('.top .grp')) >= 1) && await sleep(300).then(barWhole) && LONG1.length >= 38, `w=${w}`);
    }
    await sizeTo(1590, 'g3');
    // the top-level "+N": groups collapsed that do not fit even collapsed show the first ones that do, then "+N" for the rest
    const extra = ['three', 'four', 'five', 'six', 'seven'].map(n => h.groups.create(`Collapsed group number ${n}`));
    const spread = [[1, 2], [3, 4], [5, 6], [7, 8], [9, 10], [11, 12], [13, 14]];
    setGroups(spread[0], spread[1]);
    extra.forEach((g, i) => { h.groups.setMembers(g.id, spread[i + 2].map(CID)); h.charactersModel.collapse(g.id, 'chips', true); });
    h.charactersModel.collapse(main.id, 'chips', true);
    check('UI-chips-overflow-groups', await redrawn(async () => await q<boolean>(`(() => { const m = document.querySelector('.top > .chip.coll[data-more]'), k = document.querySelectorAll('.top > .chip.coll[data-group]').length; return !!m && k >= 1 && k < 7 && Number(m.textContent.replace('+', '')) === 14 - 2 * k; })()`))
      && await barWhole(), await q<string>(`[...document.querySelectorAll('.top > .chip')].map(c => c.textContent.trim().slice(-12)).join('|') + ' scroll=' + document.querySelector('.top').scrollWidth + '/' + document.querySelector('.top').clientWidth`));
    for (const g of extra) h.groups.remove(g.id);
    h.groups.rename(main.id, 'Main');
    h.groups.rename(miners.id, 'Miners');
    h.charactersModel.collapse(main.id, 'chips', false);

    // UI-chips-narrow: at 960 wide the chips are initials only (H:26); the re-authorisation chip keeps its key
    fake.vaultFull = SEVEN;
    await h.vault.init();
    setGroups([1, 2, 3, 4, 5], [6, 7]);
    check('UI-narrow-data', await until(10_000, () => h.charactersModel.view().characters.length === 7) && await sizeTo(960, 'narrow'));
    check('UI-chips-narrow', await redrawn(async () => (await count('.top .grp .gl')) === 0 && (await count('.top .grp > .av')) === 4)
      && await q<boolean>(`[...document.querySelectorAll('.top .grp > .av')].every(a => /^[A-Z]{2}$/.test(a.textContent.trim()) || !!a.querySelector('.pi img')) // initials, or the portrait once it has arrived (board 3)
        && [...document.querySelectorAll('.top .grp .chip')].every(c => c.classList.contains('ra') && !!c.querySelector(':scope > .av') && !!c.querySelector('svg use[href="#i-key"]'))
        && document.querySelectorAll('.top .chip[data-c]').length === 0`)
      && J(await texts('.top > .chip.coll')) === J(['Miners · 2']), J(await texts('.top .chip')));
    const nar = await hoverCard('.top .grp > .av');
    check('UI-hcard-narrow', nar !== null && nar.b !== null && nar.tags.length === 2, J(nar));
    { const r = await q<CursorReport>(cursorJs(['.top .grp > .av[role="button"]'])); check('UI-cursor-narrow', cursorOk(r), J(r)); }
    await cardGone();
    await sizeTo(1590, 'g3');

    // No characters: one dashed "Add characters" chip; a locked keychain: no chips at all
    fake.vaultFull = [];
    await h.vault.init();
    check('UI-chips-none', await redrawn(async () => (await count('.top .chip')) === 1) && await q<boolean>(`(() => { const c = document.querySelector('.top .chip.coll'); return !c.hidden && c.textContent.trim() === 'Add characters'; })()`));
    fake.vaultFull = SEVEN;
    await h.vault.init();
    h.vault.setState({ available: false, reason: 'keychain_unavailable' });
    check('UI-chips-vault-unavailable', await redrawn(async () => (await count('.top .chip')) === 0 && (await count('.top .grp')) === 0));
    h.vault.setState({ available: true });
    check('UI-chips-vault-back', await redrawn(async () => (await count('.top .grp .chip[data-id]')) === 5));

    // ---- the overview in the main window --------------------------------------------------------------------
    // Rows and cards, groups, the loading / paused / not-shared / empty / vault states, the Re-authorise buttons, the focus a chip asks for.
    // Real data where the product can make it (the scripted vault, the fake ESI); the states ESI cannot be made to give on demand (paused,
    // loading) are pushed to the page as a `characters.changed` event built from the real view.
    const model = h.charactersModel;
    // The checks from UI-ov-paused to UI-ov-repaint-rate draw pushed views (below). The presence service keeps polling the fake ESI meanwhile and each answer
    // moves the real view (asOf), so the host's own push could land between a pushed view and its check and draw the real values instead (the ui-characters
    // flake: UI-ov-error-card and UI-ov-error-dash showed live values 0.3 s after push(failing)). While `pushedViews` is on, a host push that moves only the
    // characters' presence or portraits is not sent; one that moves anything else (a focus, a group, the order, the mode, the vault) still is.
    const modelDeps = (model as unknown as { d: { emit: (v: ReturnType<typeof model.view>) => void } }).d;
    const hostEmit = modelDeps.emit;
    let pushedViews = false;
    let lastShape = '';
    modelDeps.emit = v => {
      const shape = J({ ...v, characters: v.characters.map(c => ({ ...c, presence: null, portrait: null })) });
      if (pushedViews && shape === lastShape) return;
      lastShape = shape;
      hostEmit(v);
    };
    let refreshes = 0;
    const origRefresh = model.refresh.bind(model);
    model.refresh = ((id?: number) => { refreshes++; return origRefresh(id); }) as typeof model.refresh;
    for (const g of h.groups.list()) model.collapse(g.id, 'overview', false);
    const vc = (n: number) => model.view().characters.find(c => c.id === CID(n))!;
    const cells = (n: number) => q<string[]>(`[...(document.querySelector('.orow[data-id="${CID(n)}"]')?.children ?? [])].filter(c => !c.matches('.ogrip')).map(c => c.textContent.trim())`); // the cells, not the reorder grip 
    const cellClass = (n: number, i: number) => q<string>(`[...(document.querySelector('.orow[data-id="${CID(n)}"]')?.children ?? [])].filter(c => !c.matches('.ogrip'))[${i}]?.className ?? ''`);
    const rowBtn = (n: number, kind = '.orow') => q<string | null>(`document.querySelector('${kind}[data-id="${CID(n)}"] .btn')?.textContent.trim() ?? null`);
    const cols = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.style.getPropertyValue('--cols') ?? ''`);
    const showHome = async (): Promise<void> => { await click(h, '.rail .ri.host[title="Home"]'); await until(3_000, async () => (await route()) === 'home'); };
    const showOverview = async (): Promise<boolean> => { await click(h, '.rail .ri.host[title="Characters"]'); return until(5_000, async () => (await route()) === 'characters' && (await exists('.fh .pname'))); };
    const rowsDrawn = (n: number) => until(8_000, async () => (await count('.orow[data-id]')) === n);
    const push = (v: unknown): void => { wc().send('host:event', 'characters.changed', v); };
    const clone = <T>(v: T): T => JSON.parse(J(v)) as T;
    const note = () => q<string | null>(`document.querySelector('.main > .mo-page > .note span')?.textContent ?? null`);
    const ghs = () => q<string[]>(`[...document.querySelectorAll('.gh')].map(g => g.querySelector('.gt').textContent + '|' + g.querySelector('.tag').className + '|' + g.querySelector('.tag').textContent.trim())`);

    // the chips tests changed the vault under the presence service: wait until every character has its values again
    check('UI-ov-presence', await until(180_000, () => {
      const cs = model.view().characters;
      const p1 = vc(1).presence, p4 = vc(4).presence;
      return cs.length === 7 && cs.every(c => c.presence.state !== 'loading') && !!p1.wallet && !!p1.location && !!p1.ship && !!p1.queue && !!p4.location && !!p4.ship;
    }));
    await showHome();
    const r0 = refreshes;
    check('UI-ov-open', await showOverview() && await rowsDrawn(7));
    // UI-ov-refresh-on-open: one characters.refresh per opening, not one per redraw
    await sleep(700);
    check('UI-ov-refresh-on-open', refreshes === r0 + 1, String(refreshes - r0));

    // UI-ov-rows-wide
    const pOne = vc(1).presence;
    const one = await cells(1);
    check('UI-ov-rows-wide', J(await texts('.orow.h > span')) === J(['', 'Character', 'Location', 'Ship', 'Wallet', 'Skill in training', 'Queue', '']) && await cols('.orow.h') === '38px 150px 210px 90px 90px 1fr 120px 100px'
      && await cols(`.orow[data-id="${CID(1)}"]`) === '38px 150px 210px 90px 90px 1fr 120px 100px'
      && one[1] === 'Pilot One' && one[2] === pOne.location && one[3] === pOne.ship && one[4] === pOne.wallet && /M ISK$/.test(one[4] ?? '') && one[6] === (pOne.queue?.text ?? '') && one[0] === 'PO', J(one));
    check('UI-ov-header', (await texts('.fh .pname'))[0] === 'Characters' && (await texts('.fh .psub'))[0] === '7 characters · 2 groups' && (await count('.fh .seg2 span[title]')) === 2
      && await q<boolean>(`document.querySelector('.fh .seg2 span[title="Rows"]').classList.contains('on')`) && await q<boolean>(`!document.querySelector('.fh .btn.g').hidden && document.querySelectorAll('.fh .ib').length === 1 && !!document.querySelector('.fh .ib[title="Open in its own window"]')`));
    // UI-ov-gh-counts
    check('UI-ov-gh-counts', J(await ghs()) === J(['Main · 5|tag ok|4 online', 'Miners · 2|tag|2 offline']), J(await ghs()));
    check('UI-ov-offline-row', await q<boolean>(`(() => { const r = n => document.querySelector('.orow[data-id="' + (90000000 + n) + '"]'); return !r(1).classList.contains('off') && r(4).classList.contains('off') && r(1).querySelector('.av').classList.contains('on') && !r(4).querySelector('.av').classList.contains('on'); })()`)
      && /last seen/.test((await cells(4))[2] ?? ''));
    // UI-ov-not-shared: Pilot Five has no location scope
    check('UI-ov-not-shared', (await cells(5))[2] === 'Not shared' && (await cellClass(5, 2)) === 'w' && (await cells(1))[2] !== 'Not shared');
    // UI-ov-reauth (wide): a dead sign-in and a missing scope both get the button; a healthy character none
    check('UI-ov-reauth-wide', (await rowBtn(7)) === 'Re-authorise' && (await rowBtn(5)) === 'Re-authorise' && (await rowBtn(1)) === null
      && await q<boolean>(`(() => { const b = document.querySelector('.orow[data-id="90000007"] .btn'); return b.scrollWidth <= b.clientWidth + 1 && b.getBoundingClientRect().right <= b.parentElement.getBoundingClientRect().right + 1; })()`),
      J(await q(`(() => { const b = document.querySelector('.orow[data-id="90000007"] .btn'); const r = b.getBoundingClientRect(), p = b.parentElement.getBoundingClientRect(); return [b.textContent.trim(), b.scrollWidth, b.clientWidth, Math.round(r.right), Math.round(p.right), Math.round(r.width)]; })()`)));
    const w0 = fake.waits().length, o0 = opened.length;
    await click(h, `.orow[data-id="${CID(7)}"] .btn`);
    check('UI-ov-reauth', await until(8_000, () => fake.waits().length === w0 + 1 && opened.length === o0 + 1 && h.rounds.currentView()?.kind === 'reauth'));
    await endRound();
    check('UI-ov-reauth-ends', await until(8_000, () => h.rounds.currentView() === null));

    // a row opens its hover card (C:15), Escape closes it, the row stays focused
    await click(h, `.orow[data-id="${CID(2)}"]`);
    const rc = await until(4_000, () => exists('.hcard')) ? await card() : null;
    check('UI-ov-row-card', rc !== null && rc.b === 'Pilot Two' && rc.btn === 'Open in Settings' && await q<boolean>(`document.querySelector('.orow[data-id="${CID(2)}"]').classList.contains('on')`), J(rc));
    press('Escape');
    check('UI-ov-row-card-escape', await until(3_000, async () => !(await exists('.hcard'))) && await q<boolean>(`document.querySelectorAll('.orow.on').length === 1`));
    await until(3_000, () => !h.layer.isRaised('main')); // the host lowers its layer a moment after the card went
    await click(h, `.orow[data-id="${CID(5)}"]`);
    const rn = await until(4_000, () => exists('.hcard')) ? await card() : null;
    check('UI-ov-row-card-not-shared', rn !== null && rn.kv[0] === 'Location not shared' && rn.btn === 'Re-authorise', J(rn));
    { const wR = fake.waits().length;
      await click(h, '.hcard .btn');
      check('UI-ov-row-card-reauth', await until(8_000, () => fake.waits().length === wR + 1 && h.rounds.currentView()?.kind === 'reauth'));
      await endRound();
      await until(8_000, () => h.rounds.currentView() === null); }
    press('Escape');
    await cardGone();

    // UI-ov-group-collapse: a collapsed group shows its header only; the state is the model's
    await click(h, `.gh[data-group="${main.id}"]`);
    check('UI-ov-group-collapse', await rowsDrawn(2) && (await count('.gh')) === 2 && (await count(`.orow[data-id="${CID(1)}"]`)) === 0
      && model.view().groups.find(g => g.id === main.id)?.overviewCollapsed === true && await q<boolean>(`document.querySelector('.gh[data-group="${main.id}"] svg use').getAttribute('href') === '#i-chr'`));
    await click(h, `.gh[data-group="${main.id}"]`);
    check('UI-ov-group-expand', await rowsDrawn(7));

    // UI-ov-cards: the Cards toggle; one .card per member plus the Add characters card; the mode persists
    await click(h, '.fh .seg2 span[title="Cards"]');
    const cardsOk = await until(5_000, async () => (await count('.cards')) === 2 && (await count('.card')) === 8);
    check('UI-ov-cards', cardsOk && (await count('.card[data-id]')) === 7 && (await count('.orow')) === 0
      && await q<boolean>(`(() => { const a = [...document.querySelectorAll('.card')].filter(c => !c.dataset.id); return a.length === 1 && !a[0].hidden && /Add characters/.test(a[0].textContent) && /One sign-in per character/.test(a[0].textContent); })()`)
      && await until(3_000, () => model.view().mode === 'cards'));
    const c1 = await q<string[]>(`[...document.querySelector('.card[data-id="${CID(1)}"]').querySelectorAll('.nm, .tag, .kv b, .sq .row span, .sq .lbl')].map(e => e.textContent.trim())`);
    check('UI-ov-card-fields', c1[0] === 'Pilot One' && c1[1] === 'Online' && c1[2] === pOne.location && c1[3] === pOne.ship && c1[4] === pOne.wallet && c1[c1.length - 1] === (pOne.queue?.text ?? ''), J(c1));
    check('UI-ov-card-offline', await q<boolean>(`(() => { const c = document.querySelector('.card[data-id="90000004"]'); return c.classList.contains('off') && c.querySelector('.tag').textContent.trim() === 'Offline' && !c.querySelector('.tag').classList.contains('ok'); })()`));
    check('UI-ov-reauth-card', (await rowBtn(5, '.card')) === 'Re-authorise' && (await rowBtn(7, '.card')) === 'Re-authorise' && (await rowBtn(1, '.card')) === null
      && (await q<string>(`document.querySelector('.card[data-id="${CID(5)}"] .kv b').textContent`)) === 'Not shared');
    { const wC = fake.waits().length;
      await click(h, `.card[data-id="${CID(7)}"] .btn`);
      check('UI-ov-reauth-card-starts', await until(8_000, () => fake.waits().length === wC + 1 && h.rounds.currentView()?.kind === 'reauth'));
      await endRound();
      await until(8_000, () => h.rounds.currentView() === null); }
    wc().reload();
    await sleep(500);
    check('UI-ov-mode-persists', await until(15_000, () => loaded(h)) && await until(15_000, () => booted(h)) && await showOverview() && await until(5_000, async () => (await count('.cards')) === 2));
    await click(h, '.fh .seg2 span[title="Rows"]');
    check('UI-ov-rows-back', await rowsDrawn(7) && await until(3_000, () => model.view().mode === 'rows'));

    // UI-ov-focus-shown: a focus sent while the overview is already shown (a chip, a palette row) is applied at once
    const rowOn = (n: number) => q<boolean>(`document.querySelector('.orow[data-id="${CID(n)}"]')?.classList.contains('on') === true`);
    await click(h, '.top .chip[data-id="90000004"]');
    check('UI-ov-focus-shown-chip', await until(6_000, () => rowOn(4)));
    await click(h, '.top .chip[data-id="90000002"]');
    check('UI-ov-focus-shown-moves', await until(6_000, () => rowOn(2)) && !(await rowOn(4)));
    model.collapse(miners.id, 'overview', true);
    check('UI-ov-miners-collapsed', await rowsDrawn(5));
    check('UI-ov-focus-shown-palette', await palette('Pilot Six', 'Pilot Six') && await until(8_000, () => rowOn(6)) && await rowsDrawn(7) && model.view().groups.find(g => g.id === miners.id)?.overviewCollapsed === false);
    // UI-ov-keyboard: a redraw gives the keyboard back to the control that had it (a group header, the Rows/Cards toggle)
    const active = () => q<string>(`(() => { const a = document.activeElement; return a && a.dataset && a.dataset.group ? 'g:' + a.dataset.group : a && a.dataset && a.dataset.id ? 'id:' + a.dataset.id : (a && a.getAttribute && a.getAttribute('title')) || (a ? a.tagName : ''); })()`);
    await q(`document.querySelector('.gh[data-group="${main.id}"]').focus(); true`);
    press('Enter');
    check('UI-ov-keyboard-group', await until(5_000, () => model.view().groups.find(g => g.id === main.id)?.overviewCollapsed === true) && await rowsDrawn(2) && await until(3_000, async () => (await active()) === `g:${main.id}`), await active());
    press('Enter');
    check('UI-ov-keyboard-group-back', await until(5_000, () => model.view().groups.find(g => g.id === main.id)?.overviewCollapsed === false) && await rowsDrawn(7) && await until(3_000, async () => (await active()) === `g:${main.id}`), await active());
    await q(`document.querySelector('.fh .seg2 span[title="Cards"]').focus(); true`);
    press('Enter');
    check('UI-ov-keyboard-mode', await until(5_000, async () => (await count('.cards')) === 2) && await until(3_000, async () => (await active()) === 'Cards'), await active());
    await q(`document.querySelector('.fh .seg2 span[title="Rows"]').focus(); true`);
    press('Enter');
    check('UI-ov-keyboard-mode-back', await rowsDrawn(7) && await until(3_000, async () => (await active()) === 'Rows'), await active());

    // ---- UI-ov-reorder: a character moves within its group by its grip; the keyboard lift, a real mouse drag, the stored order --------
    {
      const N = (n: number) => CID(n);
      const byGroup = () => q<Record<string, number[]>>(`(() => { const out = {}; let g = null; for (const el of document.querySelectorAll('.gh[data-group], .orow[data-id], .card[data-id]')) { if (el.matches('.gh')) { g = el.dataset.group; out[g] = []; } else if (g) out[g].push(Number(el.dataset.id) - 90000000); } return out; })()`);
      const mainRows = async () => J((await byGroup())[main.id] ?? []);
      const hostMain = () => J((model.view().groups.find(g => g.id === main.id)?.characterIds ?? []).map(id => id - 90_000_000));
      const live = () => q<string>(`document.querySelector('.stl[role="status"]')?.textContent ?? ''`);
      const grip = (n: number, kind = '.orow') => `${kind}[data-id="${N(n)}"] .ogrip`;
      const key = (keyCode: string, modifiers: ('alt' | 'shift')[] = []): void => { wc().focus(); wc().sendInputEvent({ type: 'keyDown', keyCode, modifiers }); wc().sendInputEvent({ type: 'keyUp', keyCode, modifiers }); };
      const focusOn = (sel: string) => q<boolean>(`(() => { const e = document.querySelector(${J(sel)}); e?.focus(); return !!e && document.activeElement === e; })()`);
      const hasFocus = (sel: string) => q<boolean>(`document.activeElement === document.querySelector(${J(sel)})`);
      const orderFile = path.join(app.getPath('userData'), 'character-order.json');

      check('UI-ov-reorder-grips: every row of a group of two or more has a keyboard grip', await q<boolean>(`(() => { const g = [...document.querySelectorAll('.orow[data-id] .ogrip')]; return g.length === 7 && g.every(x => x.tabIndex === 0 && x.getAttribute('role') === 'button' && x.title === 'Drag to reorder' && /^Reorder /.test(x.getAttribute('aria-label') ?? '') && x.getAttribute('aria-pressed') === 'false'); })()`));
      check('UI-ov-reorder-live: the live line is there, empty, before the first move', await q<boolean>(`(() => { const l = document.querySelector('.stl[role="status"]'); return !!l && l.textContent === '' && l.parentElement === document.querySelector('.fh').parentElement; })()`));
      // a press on the grip opens no card and selects no row
      {
        const g = (await centerOf(h, grip(3)))!;
        await pointerInput.move(h, g.x, g.y); await pointerInput.down(h, g.x, g.y); await pointerInput.up(h, g.x, g.y);
        await sleep(300);
        check('UI-ov-reorder-grip-click: a click on the grip opens no card and selects no row', !(await exists('.hcard')) && !(await q<boolean>(`!!document.querySelector('.orow.on[data-id="${N(3)}"]')`)));
        away();
      }
      // the keyboard: Space lifts, Down moves, Space drops; the grip keeps the keyboard; the live line says each step
      check('UI-ov-reorder-key-focus', await focusOn(grip(2)));
      key('Space');
      check('UI-ov-reorder-key-lift', await until(3_000, async () => (await q<boolean>(`document.querySelector('.orow[data-id="${N(2)}"]').classList.contains('lift') && document.querySelector(${J(grip(2))}).getAttribute('aria-pressed') === 'true'`)))
        && (await live()) === 'Lifted Pilot Two, position 2 of 5 in Main. Up and Down move it, Space or Enter drops it, Esc puts it back.', await live());
      key('Down');
      check('UI-ov-reorder-key-move', await until(3_000, async () => (await mainRows()) === J([1, 3, 2, 4, 5])) && (await live()) === 'Pilot Two, position 3 of 5 in Main. Space or Enter drops it, Esc puts it back.' && await hasFocus(grip(2)) && hostMain() === J([1, 2, 3, 4, 5]), `${await mainRows()} ${await live()}`);
      key('Down');
      check('UI-ov-reorder-key-move-again', await until(3_000, async () => (await mainRows()) === J([1, 3, 4, 2, 5])) && hostMain() === J([1, 2, 3, 4, 5]), await mainRows());
      key('Space');
      check('UI-ov-reorder-key-drop', await until(5_000, async () => hostMain() === J([1, 3, 4, 2, 5]) && (await live()) === 'Moved Pilot Two to position 4 of 5 in Main.')
        && await until(3_000, async () => (await mainRows()) === J([1, 3, 4, 2, 5]) && await hasFocus(grip(2)) && !(await q<boolean>(`!!document.querySelector('.orow.lift')`)))
        && await q<boolean>(`document.querySelector(${J(grip(2))}).getAttribute('aria-pressed') === 'false'`), `${hostMain()} ${await live()}`);
      // Esc puts it back; Home and End go to the ends; the first row cannot go up
      await focusOn(grip(5));
      key('Space'); key('Up'); key('Up');
      const mid = await mainRows();
      key('Escape');
      check('UI-ov-reorder-key-esc', mid === J([1, 3, 5, 4, 2]) && await until(3_000, async () => (await mainRows()) === J([1, 3, 4, 2, 5]) && (await live()) === 'Pilot Five put back at position 5 of 5 in Main.')
        && hostMain() === J([1, 3, 4, 2, 5]) && await hasFocus(grip(5)), `${mid} ${await live()}`);
      await focusOn(grip(1));
      key('Space'); key('Up');
      check('UI-ov-reorder-key-first', await until(3_000, async () => (await live()) === 'Pilot One is already first.'));
      key('End');
      check('UI-ov-reorder-key-end', await until(3_000, async () => (await mainRows()) === J([3, 4, 2, 5, 1]) && (await live()) === 'Pilot One, position 5 of 5 in Main. Space or Enter drops it, Esc puts it back.'), await mainRows());
      key('Home');
      check('UI-ov-reorder-key-home', await until(3_000, async () => (await mainRows()) === J([1, 3, 4, 2, 5])));
      key('Tab');
      check('UI-ov-reorder-key-tab-away: leaving the grip puts it back', await until(3_000, async () => (await live()) === 'Pilot One put back at position 1 of 5 in Main.' && !(await q<boolean>(`!!document.querySelector('.orow.lift')`))) && hostMain() === J([1, 3, 4, 2, 5]), await live());
      // the focus goes to the stop after the grip in the ORIGINAL arrangement: Pilot One's grip is first in its row, so the next stop is its row-mate or the next row (Pilot Three)
      check('UI-ov-reorder-key-tab-away-focus: the focus lands on the next stop of the original order (not on a row that moved)', await until(3_000, () => q<boolean>(`(() => { const a = document.activeElement; return !!a && a.matches('.orow[data-id="${N(3)}"], .orow[data-id="${N(1)}"] button, .orow[data-id="${N(1)}"] [tabindex="0"]'); })()`)), await q<string>(`document.activeElement?.outerHTML.slice(0, 80) ?? ''`));
      // the grip is the row's first child, so Tab order is what is drawn (the gutter first)
      check('UI-ov-reorder-grip-first: the grip is the first child of its row', await q<boolean>(`[...document.querySelectorAll('.orow[data-id]')].filter(r => r.querySelector('.ogrip')).every(r => r.firstElementChild.matches('.ogrip'))`));
      // a click without a key (a screen reader's Enter or Space in browse mode, detail 0) lifts and drops like the key
      await focusOn(grip(1));
      await sleep(600); // a click this soon after a key press on a grip is that key's own
      await q(`document.querySelector(${J(grip(1))}).click(); true`);
      check('UI-ov-reorder-sr-click-lift', await until(3_000, () => q<boolean>(`document.querySelector('.orow[data-id="${N(1)}"]').classList.contains('lift') && document.querySelector(${J(grip(1))}).getAttribute('aria-pressed') === 'true'`)));
      await q(`document.querySelector(${J(grip(1))}).click(); true`);
      check('UI-ov-reorder-sr-click-drop: a second click drops it (no double lift)', await until(3_000, () => q<boolean>(`!document.querySelector('.orow.lift') && document.querySelector(${J(grip(1))}).getAttribute('aria-pressed') === 'false'`)) && (await live()) === 'Pilot One stays at position 1 of 5 in Main.', await live());
      check('UI-ov-reorder-describedby: the grip says how it works', await q<boolean>(`/Space or Enter/.test(document.querySelector(${J(grip(1))}).getAttribute('aria-description') ?? '')`));
      // Alt + Down on a focused row moves it one place at once, as on a Home tile
      await focusOn(`.orow[data-id="${N(3)}"]`);
      key('Down', ['alt']);
      check('UI-ov-reorder-alt', await until(5_000, async () => hostMain() === J([1, 4, 3, 2, 5]) && (await live()) === 'Moved Pilot Three to position 3 of 5 in Main.'), `${hostMain()} ${await live()}`);
      await focusOn(`.orow[data-id="${N(3)}"]`);
      key('Up', ['alt']);
      check('UI-ov-reorder-alt-back', await until(5_000, async () => hostMain() === J([1, 3, 4, 2, 5])), hostMain());
      // Alt + Down on the grip itself: the focus stays on the same grip after the redraw
      await focusOn(grip(3));
      key('Down', ['alt']);
      check('UI-ov-reorder-alt-grip-focus: the focus stays on the same grip after an Alt move', await until(5_000, async () => hostMain() === J([1, 4, 3, 2, 5])) && await until(3_000, () => hasFocus(grip(3))), `${hostMain()} ${await q<string>(`document.activeElement?.className ?? ''`)}`);
      // a held key repeats: two steps in a row go out one after the other and both land
      await until(5_000, async () => (await mainRows()) === hostMain());
      await focusOn(grip(1));
      key('Down', ['alt']); key('Down', ['alt']);
      check('UI-ov-reorder-alt-serial: two quick Alt steps are applied one by one, both land', await until(5_000, async () => hostMain() === J([4, 3, 1, 2, 5])) && await until(3_000, () => hasFocus(grip(1))), hostMain());
      await focusOn(grip(1));
      key('Up', ['alt']); key('Up', ['alt']);
      await until(5_000, async () => hostMain() === J([1, 4, 3, 2, 5]));
      await focusOn(grip(3));
      key('Up', ['alt']);
      check('UI-ov-reorder-alt-grip-back', await until(5_000, async () => hostMain() === J([1, 3, 4, 2, 5])), hostMain());
      // the host refuses a reorder: the page goes back to the host's order and the line says so
      {
        const realReorder = model.reorder.bind(model);
        model.reorder = () => { throw Object.assign(new Error('refused'), { code: 'not_found' }); };
        await focusOn(grip(2));
        key('Down', ['alt']);
        const rolled = await until(5_000, async () => (await live()) === 'Pilot Two could not be moved.' && (await mainRows()) === J([1, 3, 4, 2, 5]));
        model.reorder = realReorder;
        check('UI-ov-reorder-refused: a refused reorder rolls back and the line says "could not be moved"', rolled && hostMain() === J([1, 3, 4, 2, 5]), `${await live()} ${await mainRows()}`);
      }
      // A host push the host sent before a reorder landed, read by the page while that reorder is in flight, carries the order from before it. The page
      // holds it; once the answer is in, the page must keep the order it sent, not draw the held one. Before the fix it drew the held (older) order until
      // the host's next push (up to 250 ms later), and an Alt step taken meanwhile sent that older order back: the ui-characters flake
      // (UI-ov-reorder-alt-serial [3,4,1,2,5], UI-ov-reorder-alt-grip-back [4,3,1,2,5]). Here the host's own pushes are held back, so the old drawing would stay.
      {
        const realEmit = modelDeps.emit;
        const realReorder = model.reorder.bind(model);
        modelDeps.emit = () => {};
        model.reorder = (ids: number[]) => { push(clone(model.view())); realReorder(ids); }; // the view from before this reorder reaches the page first
        const synced = await until(5_000, async () => (await mainRows()) === hostMain()); // the page starts from the host's order
        await focusOn(grip(4));
        key('Down', ['alt']);
        const landed = synced && await until(5_000, async () => hostMain() === J([1, 3, 2, 4, 5]) && (await live()) === 'Moved Pilot Four to position 4 of 5 in Main.');
        await sleep(600);
        const drawn = await mainRows();
        model.reorder = realReorder;
        modelDeps.emit = realEmit;
        check('UI-ov-reorder-held-push: a push older than the last reorder is not drawn once the answer is in', landed && drawn === J([1, 3, 2, 4, 5]), `synced=${synced} ${hostMain()} ${drawn} ${await live()}`);
        push(clone(model.view())); // the host's pushes held back above: the page draws the host's order again
        await until(5_000, async () => (await mainRows()) === hostMain());
        await focusOn(grip(4));
        key('Up', ['alt']);
        check('UI-ov-reorder-held-push-back', await until(5_000, async () => hostMain() === J([1, 3, 4, 2, 5]) && (await mainRows()) === J([1, 3, 4, 2, 5])), `${hostMain()} ${await mainRows()}`);
      }
      // A held Alt + Up runs past the top: row 3 of 5 takes two steps to be first, the other steps wait and then cannot move it. Before the fix the page
      // applied one waiting step per answer, so a step that moved nothing left the rest waiting with nothing in flight: every host push after it was held
      // and never drawn, until the user's next Alt step. All five key presses reach the page before the host answers the first reorder (this code sends
      // them in one turn of the main process), so four steps wait. A host-side reorder after the burst must be drawn.
      {
        await until(5_000, async () => (await mainRows()) === hostMain());
        await focusOn(grip(4));
        for (let i = 0; i < 5; i++) key('Up', ['alt']);
        const burst = await until(5_000, async () => hostMain() === J([4, 1, 3, 2, 5]) && (await mainRows()) === J([4, 1, 3, 2, 5]) && (await live()) === 'Pilot Four is already first.');
        await sleep(600); // the host's pushes from the two reorders are in
        model.reorder([1, 3, 4, 2, 5, 6, 7].map(N)); // a change the page did not make: the host pushes it within COALESCE_MS
        const drawn = await until(5_000, async () => hostMain() === J([1, 3, 4, 2, 5]) && (await mainRows()) === J([1, 3, 4, 2, 5]));
        check('UI-ov-reorder-burst-drain: steps past the top do not stall the page, a later host push is drawn', burst && drawn, `${hostMain()} ${await mainRows()} ${await live()}`);
      }
      // Two host pushes read while a reorder is in flight: the newer one replaces the held older one. A focus only the older one carried (the host
      // delivers a focus once) must still be drawn once the answer is in; before the fix the newer push dropped it.
      {
        const realReorder = model.reorder.bind(model);
        const target = (await rowOn(5)) ? 1 : 5; // a row not shown as focused yet
        const plain = clone(model.view());
        delete plain.focus;
        model.reorder = (ids: number[]) => { push({ ...plain, focus: N(target) }); push(plain); realReorder(ids); }; // both reach the page before the answer
        const synced = await until(5_000, async () => (await mainRows()) === hostMain());
        await focusOn(grip(4));
        key('Down', ['alt']);
        const landed = synced && await until(5_000, async () => hostMain() === J([1, 3, 2, 4, 5]) && (await live()) === 'Moved Pilot Four to position 4 of 5 in Main.');
        model.reorder = realReorder;
        check('UI-ov-reorder-held-focus: a focus carried only by an older held push is drawn once the answer is in', landed && await until(3_000, () => rowOn(target)), `synced=${synced} ${hostMain()} ${await mainRows()} on=${await q<string>(`document.querySelector('.orow.on')?.dataset.id ?? ''`)}`);
        await until(5_000, async () => (await mainRows()) === hostMain());
        await focusOn(grip(4));
        key('Up', ['alt']);
        check('UI-ov-reorder-held-focus-back', await until(5_000, async () => hostMain() === J([1, 3, 4, 2, 5]) && (await mainRows()) === J([1, 3, 4, 2, 5])), `${hostMain()} ${await mainRows()}`);
      }
      // the lift's colour and shadow follow the motion level (motion design: 120 ms at Full and Reduced, none at Off); this mode runs at the test default (Off)
      {
        const dur = () => q<string>(`getComputedStyle(document.querySelector('.orow[data-id="${N(4)}"]')).transitionDuration`);
        const level = async (m: string | null, want: RegExp): Promise<string> => {
          await q(`window.evecyno.call('appearance.set', { motion: ${JSON.stringify(m)} }).then(() => true)`);
          if (m !== null) await until(3_000, async () => (await q<string>(`document.documentElement.dataset.motion ?? ''`)) === m); // the attribute first: the duration follows it
          await until(3_000, async () => want.test(await dur()));
          return dur();
        };
        await focusOn(grip(4)); key('Space');
        await until(3_000, () => q<boolean>(`!!document.querySelector('.orow.lift')`));
        const full = await level('full', /0\.12s/), reduced = await level('reduced', /0\.12s/), off = await level('off', /^0s(, 0s)*$/);
        await level(null, /^0s(, 0s)*$/);
        key('Escape');
        check('UI-ov-reorder-reduced-motion: the lift transition is 120 ms at Full and Reduced and off at Off', /0\.12s/.test(full) && /0\.12s/.test(reduced) && /^0s(, 0s)*$/.test(off), `${full} | ${reduced} | ${off}`);
        await until(3_000, async () => !(await q<boolean>(`!!document.querySelector('.orow.lift')`)));
      }
      // a real mouse drag: Pilot One by its grip to the gap before Pilot Five
      {
        const g = (await centerOf(h, grip(1)))!;
        const r5 = (await rectOf(`.orow[data-id="${N(5)}"]`))!;
        await pointerInput.move(h, g.x, g.y); await pointerInput.down(h, g.x, g.y);
        check('UI-ov-reorder-drag-not-yet', !(await exists('.orow.lifted')));
        await pointerInput.glide(h, g.x, g.y, g.x, r5.y + 5);
        const during = await q<Record<string, unknown>>(`(() => { const l = document.querySelector('.orow.lifted'); return { lifted: document.querySelectorAll('.orow.lifted').length, noId: !!l && !l.hasAttribute('data-id'), fixed: !!l && getComputedStyle(l).position === 'fixed',
          slot: !!document.querySelector('.orow.slot[data-id="${N(1)}"]'), mark: !!document.querySelector('.orow[data-id="${N(5)}"] > .rmark:not(.b)'), marks: document.querySelectorAll('.rmark').length,
          hint: document.querySelector('.fh .hint')?.textContent ?? null, attr: document.documentElement.hasAttribute('data-tile-drag'), cursor: getComputedStyle(document.documentElement).cursor }; })()`);
        check('UI-ov-reorder-drag', during.lifted === 1 && during.noId === true && during.fixed === true && during.slot === true && during.mark === true && during.marks === 1 && during.attr === true && during.cursor === 'grabbing', J(during));
        check('UI-ov-reorder-drag-hint', during.hint === 'Drop to place Pilot One at position 4 of 5 in Main. Esc puts it back.', String(during.hint));
        await pointerInput.up(h, g.x, r5.y + 5);
        check('UI-ov-reorder-drag-drop', await until(5_000, async () => hostMain() === J([3, 4, 2, 1, 5]) && (await live()) === 'Moved Pilot One to position 4 of 5 in Main.') && await until(3_000, async () => (await mainRows()) === J([3, 4, 2, 1, 5])), `${hostMain()} ${await live()}`);
        check('UI-ov-reorder-drag-clean', await q<boolean>(`!document.querySelector('.orow.lifted, .orow.slot, .rmark, .fh .hint') && !document.documentElement.hasAttribute('data-tile-drag')`) && !(await exists('.hcard')));
      }
      // a pointercancel (a touch taken by the system) puts the character back; another pointer's cancel does not end the drag
      {
        const g = (await centerOf(h, grip(5)))!;
        const r1 = (await rectOf(`.orow[data-id="${N(3)}"]`))!;
        await pointerInput.move(h, g.x, g.y); await pointerInput.down(h, g.x, g.y);
        await pointerInput.glide(h, g.x, g.y, g.x, r1.y + 5);
        const active = await q<boolean>(`!!document.querySelector('.orow.lifted')`);
        await q(`document.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 987654, bubbles: true })); true`);
        await sleep(100);
        const stillOther = await q<boolean>(`!!document.querySelector('.orow.lifted')`);
        await q(`document.querySelector(${J(grip(5))})?.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })); document.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })); true`);
        const cleared = await until(3_000, async () => !(await exists('.orow.lifted')) && !(await exists('.orow.slot')) && !(await exists('.rmark')));
        await pointerInput.up(h, g.x, r1.y + 5);
        await sleep(300);
        check('UI-ov-reorder-drag-cancel: pointercancel restores the order; another pointer\'s cancel is ignored', active && stillOther && cleared && (await mainRows()) === J([3, 4, 2, 1, 5]) && hostMain() === J([3, 4, 2, 1, 5]), `${active} ${stillOther} ${cleared} ${await mainRows()}`);
      }
      // a drag never leaves its group: Pilot Six dragged over Main keeps the line in Miners; Esc puts it back
      {
        const g = (await centerOf(h, grip(6)))!;
        const r1 = (await rectOf(`.orow[data-id="${N(3)}"]`))!;
        await pointerInput.move(h, g.x, g.y); await pointerInput.down(h, g.x, g.y);
        await pointerInput.glide(h, g.x, g.y, g.x, r1.y + 5);
        const inMiners = await q<boolean>(`!!document.querySelector('.orow[data-id="${N(6)}"] > .rmark') && document.querySelectorAll('.rmark').length === 1`);
        key('Escape');
        const gone = await until(3_000, async () => !(await exists('.orow.lifted')) && !(await q<boolean>(`document.documentElement.hasAttribute('data-tile-drag')`)));
        await pointerInput.up(h, g.x, r1.y + 5);
        await sleep(300);
        check('UI-ov-reorder-drag-own-group: the line stays in its own group, Esc puts it back', inMiners && gone && J((await byGroup())[miners.id]) === J([6, 7]) && hostMain() === J([3, 4, 2, 1, 5]));
      }
      // the stored order: the file, the chips, a reload of the page
      const stored = (() => { try { return J(JSON.parse(fs.readFileSync(orderFile, 'utf8'))); } catch { return 'unreadable'; } })();
      check('UI-ov-reorder-file: <userData>/character-order.json holds the page\'s order', stored === J({ version: 1, ids: [3, 4, 2, 1, 5, 6, 7].map(N) }), stored.replace(/90{5}/g, ''));
      check('UI-ov-reorder-chips: the top bar chips follow the order', await until(5_000, async () => J(await q<number[]>(`[...document.querySelectorAll('.top .grp .chip[data-id]')].map(c => Number(c.dataset.id) - 90000000)`)) === J([3, 4, 2, 1, 5])));
      wc().reload();
      await sleep(500);
      check('UI-ov-reorder-persists: after a reload the page shows the stored order', await until(15_000, () => loaded(h)) && await until(15_000, () => booted(h)) && await showOverview() && await rowsDrawn(7)
        && await until(5_000, async () => (await mainRows()) === J([3, 4, 2, 1, 5])), await mainRows());
      // the cards view: Left moves a card one place earlier
      await click(h, '.fh .seg2 span[title="Cards"]');
      await until(5_000, async () => (await count('.card[data-id] .ogrip')) === 7);
      await focusOn(grip(4, '.card'));
      key('Space'); key('Left'); key('Space');
      check('UI-ov-reorder-cards-keyboard', await until(5_000, async () => hostMain() === J([4, 3, 2, 1, 5]) && (await live()) === 'Moved Pilot Four to position 1 of 5 in Main.'), `${hostMain()} ${await live()}`);
      await click(h, '.fh .seg2 span[title="Rows"]');
      model.reorder([1, 2, 3, 4, 5, 6, 7].map(N)); // the checks below expect the vault order back
      check('UI-ov-reorder-restored', await rowsDrawn(7) && await until(5_000, async () => (await mainRows()) === J([1, 2, 3, 4, 5])));
    }

    // UI-ov-paused: the ESI line with the time of the values; the rows keep their values and show their age
    pushedViews = true; // until UI-ov-repaint-rate: the host's presence-only pushes are held back (see modelDeps.emit)
    const base = clone(model.view());
    const at = Date.now() - 12 * 60_000 - 5_000;
    const hhmm = `${String(new Date(at).getHours()).padStart(2, '0')}:${String(new Date(at).getMinutes()).padStart(2, '0')}`;
    const paused = clone(base);
    const resume = Date.now() + 5 * 60_000;
    const hhmm2 = `${String(new Date(resume).getHours()).padStart(2, '0')}:${String(new Date(resume).getMinutes()).padStart(2, '0')}`;
    for (const c of paused.characters) { c.presence.state = 'paused'; c.presence.asOf = at; c.presence.pausedUntil = resume; }
    push(paused);
    check('UI-ov-paused', await until(4_000, async () => (await note()) === `ESI is paused, values are from ${hhmm}. Updates resume at ${hhmm2}; nothing to do.`)
      && (await cells(1))[7] === '12 min ago' && (await cells(4))[7] === '' && (await cells(1))[2] === pOne.location && (await cells(1))[4] === pOne.wallet, `${await note()} ${J(await cells(1))}`);
    // UI-ov-loading: names at once, the cells as skeletons, the note, the groups' "Loading" tag
    const loadingView = clone(base);
    for (const c of loadingView.characters) c.presence = { state: 'loading', error: null, asOf: null, pausedUntil: null, online: null, onlineFor: null, lastSeen: null, location: null, security: null, ship: null, shipWhere: null, wallet: null, skill: null, queue: null, notShared: [] };
    push(loadingView);
    check('UI-ov-loading', await until(4_000, async () => (await note())?.startsWith('First start: asking ESI') === true)
      && (await count('.orow[data-id] .skel')) === 7 * 5 - 2 && // the two rows with a Re-authorise button have no queue skeleton
       (await cells(1))[1] === 'Pilot One' && (await cells(1))[2] === ''
      && J(await ghs()) === J(['Main · 5|tag|Loading', 'Miners · 2|tag|Loading']) && !(await q<boolean>(`document.querySelector('.orow[data-id="${CID(1)}"]').classList.contains('off')`)), J(await ghs()));
    push(base);
    check('UI-ov-loaded-again', await until(4_000, async () => (await note()) === null && (await count('.skel')) === 0 && (await cells(1))[2] === pOne.location));

    // "Not shared" for the wallet and the skill queue (C:15 Kara, Ilse); an empty group; an ESI that cannot be reached
    const noShare = clone(base);
    { const p1 = noShare.characters.find(c => c.id === CID(1))!.presence; p1.notShared = ['queue', 'wallet']; p1.wallet = null; p1.skill = null; p1.queue = null; }
    push(noShare);
    check('UI-ov-not-shared-fields', await until(4_000, async () => (await cells(1))[4] === 'Not shared') && (await cells(1))[5] === 'Not shared' && (await cells(1))[6] === 'Not shared'
      && (await cellClass(1, 4)) === 'w' && (await cellClass(1, 5)) === 'w' && (await cellClass(1, 6)) === 'w', J(await cells(1)));
    const down = clone(base);
    for (const c of down.characters) c.presence.state = 'unavailable';
    push(down);
    check('UI-ov-unavailable', await until(4_000, async () => /cannot be reached/.test((await note()) ?? '')) && (await cells(1))[2] === pOne.location);
    push(base);
    await until(4_000, async () => (await note()) === null);
    // Reads that fail with nothing to show: the reason in the note, on each row and in the hover card; no skeleton, no "offline" count
    const ERR = 'Could not read from ESI: not found (404). Retrying.';
    const failing = clone(base);
    for (const c of failing.characters) c.presence = { state: 'error', error: ERR, asOf: null, pausedUntil: null, online: null, onlineFor: null, lastSeen: null, location: null, security: null, ship: null, shipWhere: null, wallet: null, skill: null, queue: null, notShared: [] };
    push(failing);
    check('UI-ov-error', await until(4_000, async () => (await note()) === ERR) && (await count('.orow[data-id] .skel')) === 0 && (await cells(1))[1] === 'Pilot One' && (await cells(1))[2] === 'Could not read' && (await cellClass(1, 2)) === 'w'
      && J(await ghs()) === J(['Main · 5|tag|ESI error', 'Miners · 2|tag|ESI error']), `${await note()} ${J(await cells(1))} ${J(await ghs())}`);
    check('UI-ov-error-card: the hover card says why', await hoverUp(chip(1), 'Pilot One') && (await card())?.kv.includes(ERR) === true, J((await card())?.kv));
    // Failed rows leave no blank cell: a dash in Ship, Wallet, Skill and Queue (location says "Could not read"); a card shows it too
    check('UI-ov-error-dash', J((await cells(1)).slice(3, 7)) === J(['\u2014', '\u2014', '\u2014', '\u2014']), J(await cells(1)));
    // Group tag with a mixed group: only a member known to be offline counts as offline; nobody known and one failed is "ESI error"; nobody known and none failed is loading
    {
      const mixed = clone(failing);
      const ids = mixed.groups.find(g => g.name === 'Miners')!.characterIds;
      const pres = (id: number) => mixed.characters.find(c => c.id === id)!.presence;
      pres(ids[1]).state = 'loading'; pres(ids[1]).error = null;
      push(mixed);
      check('UI-ov-gh-error-loading', await until(4_000, async () => J(await ghs()).includes('Miners · 2|tag|ESI error')), J(await ghs()));
      Object.assign(pres(ids[1]), { state: 'ok', error: null, online: false });
      push(mixed);
      check('UI-ov-gh-error-offline', await until(4_000, async () => J(await ghs()).includes('Miners · 2|tag|1 offline')), J(await ghs()));
      push(failing);
      await until(4_000, async () => J(await ghs()).includes('Miners · 2|tag|ESI error'));
    }
    await cardGone();
    // values kept from before: shown with their age, the reason in the note
    const keptView = clone(base);
    const keptAt = Date.now() - 12 * 60_000 - 5_000;
    for (const c of keptView.characters) { c.presence.state = 'stale'; c.presence.asOf = keptAt; c.presence.error = ERR; }
    push(keptView);
    check('UI-ov-error-last-known', await until(4_000, async () => (await note()) === ERR) && (await cells(1))[2] === pOne.location && (await cells(1))[7] === '12 min ago', `${await note()} ${J(await cells(1))}`);
    push(base);
    await until(4_000, async () => (await note()) === null);
    const haulers = h.groups.create('Haulers');
    model.collapse(haulers.id, 'overview', false);
    check('UI-ov-empty-group', await until(6_000, async () => J(await ghs()).includes('Haulers · 0|tag|Empty')) && (await q<string>(`document.querySelector('.note2')?.textContent ?? ''`)) === 'No characters in this group. Move some here in Settings, Characters.'
      && (await texts('.fh .psub'))[0] === '7 characters · 3 groups', J(await ghs()));
    h.groups.remove(haulers.id);
    await rowsDrawn(7);
    // UI-ov-keyboard-repaint: a repaint the host causes (the values move) keeps the keyboard on the row
    await q(`document.querySelector('.orow[data-id="${CID(2)}"]').focus(); true`);
    push(paused);
    check('UI-ov-keyboard-repaint', await until(4_000, async () => (await note())?.startsWith('ESI is paused') === true) && (await active()) === `id:${CID(2)}`, await active());
    press('Escape');
    push(base);
    await until(4_000, async () => (await note()) === null);

    // The overview's minute tick is captured (a test calls it itself): a real one landing inside a counting window would flake the checks below.
    await showHome();
    await q(`(() => { window.__ticks = []; const si = window.setInterval; window.setInterval = (f, ms, ...a) => { if (ms === 60000) { window.__ticks.push(f); return 0; } return si(f, ms, ...a); }; return true; })()`);
    check('UI-ov-remount', await showOverview() && await rowsDrawn(7));
    // One hover card per page, but the chips and the overview redraw on their own: neither closes the other's card
    const wallets = (v: typeof base, w: string) => { const c = clone(v); c.characters[0].presence.wallet = w; return c; };
    check('UI-card-chip-survives-overview-repaint', await hoverUp(chip(1), 'Pilot One') && await (async () => {
      push(wallets(base, '1 ISK')); // the overview's drawing changes, the chips' does not
      return until(4_000, async () => (await cells(1))[4] === '1 ISK');
    })() && (await card())?.b === 'Pilot One', J(await cells(1)));
    push(base);
    await cardGone();
    await until(4_000, async () => (await cells(1))[4] !== '1 ISK');
    await click(h, `.orow[data-id="${CID(2)}"]`);
    // the click focuses the row: the host answers with a focus and the overview repaints once (the card comes back over the new row); only then is the card a stable one
    await until(4_000, () => exists(`.orow.on[data-id="${CID(2)}"]`));
    // a row click draws the focus in place and leaves the signature current: the host's answer (a focus event) rebuilds nothing and the card stays the same element
    await q(`window.__paints = 0; (() => { const o = new MutationObserver(r => { window.__paints += r.length; }); o.observe(document.querySelector('.main > .mo-page'), { childList: true }); o.observe(document.querySelector('.main'), { childList: true }); })(); true`);
    check('UI-card-row-stable-after-click', await until(4_000, async () => (await card())?.b === 'Pilot Two') && await (async () => {
      await q(`window.__card = document.querySelector('.hcard'); true`);
      push(clone(base)); // a host event that changes nothing the overview draws
      await sleep(600);
      return (await q<number>('window.__paints')) === 0 && await q<boolean>(`document.querySelector('.hcard') === window.__card && !!document.querySelector('.orow.on')`);
    })(), `paints=${await q<number>('window.__paints')}`);
    check('UI-card-row-survives-chip-redraw', await until(4_000, async () => (await card())?.b === 'Pilot Two') && await (async () => {
      await q(`window.__card = document.querySelector('.hcard'); true`); // the very element: a close and reopen would make a new one
      const t = clone(base);
      t.groups[1].chipsCollapsed = !t.groups[1].chipsCollapsed; // the chips' drawing changes, the overview's does not
      push(t);
      return until(4_000, async () => (await count('.top .grp')) === (t.groups[1].chipsCollapsed ? 1 : 2));
    })() && await q<boolean>(`document.querySelector('.hcard') === window.__card`), `card=${await exists('.hcard')} grps=${await count('.top .grp')}`);
    push(base);
    // the minute tick (forced) rebuilds the rows, and the open card stays the very same element over the rebuilt row
    check('UI-card-survives-tick', await (async () => {
      await q(`window.__card = document.querySelector('.hcard'); window.__paints = 0; true`);
      await q(`window.__ticks.forEach(f => f()); true`);
      return (await until(4_000, async () => (await q<number>('window.__paints')) > 0)) && await q<boolean>(`document.querySelector('.hcard') === window.__card && document.querySelector('.hcard') !== null`)
        && await exists(`.orow.on[data-id="${CID(2)}"]`);
    })(), `paints=${await q<number>('window.__paints')}`);
    // the card moved with its row: it hangs from the new element
    check('UI-card-reanchored', await q<boolean>(`(() => { const r = document.querySelector('.orow.on'); return !!r && r.getAttribute('aria-expanded') === 'true' && r.isConnected; })()`));
    press('Escape');
    await until(3_000, async () => !(await exists('.hcard')));
    await until(4_000, async () => (await count('.top .grp')) === (base.groups[1].chipsCollapsed ? 1 : 2));
    // r1-m1: the keyboard inside a row's card (Tab from the row into its Re-authorise button) stays there over a repaint
    await click(h, `.orow[data-id="${CID(7)}"]`);
    await until(4_000, async () => (await card())?.b === 'Pilot Seven');
    await q(`document.querySelector('.orow[data-id="${CID(7)}"]').focus(); true`); // the synthetic click did not focus the row
    key('Tab');
    check('UI-card-keyboard-survives-repaint', await until(3_000, () => activeIs('.hcard .btn')) && await (async () => {
      await q(`window.__card = document.querySelector('.hcard'); true`);
      push(wallets(base, '3 ISK'));
      return until(4_000, async () => (await cells(1))[4] === '3 ISK');
    })() && await q<boolean>(`document.querySelector('.hcard') === window.__card`) && await activeIs('.hcard .btn'), `card=${await exists('.hcard')} same=${await q('document.querySelector(".hcard") === window.__card')} btn=${await activeIs('.hcard .btn')} act=${await active()} ${await q('document.activeElement.className + "|" + (document.querySelector(".hcard") ? document.querySelector(".hcard").textContent.slice(0,80) : "")')}`);
    push(base);
    press('Escape');
    await until(3_000, async () => !(await exists('.hcard')));
    await until(4_000, async () => (await cells(1))[4] !== '3 ISK');
    // A chip redraw between the press and the release of a real click waits for the release, so the click still reaches the chip
    let dbg = '';
    check('UI-chip-click-survives-redraw', await (async () => {
      const r = (await rectOf(chip(3)))!, x = Math.round(r.x + r.w / 2), y = Math.round(r.y + r.h / 2);
      wc().focus();
      wc().sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      const t = clone(base);
      t.groups[1].chipsCollapsed = !t.groups[1].chipsCollapsed; // the chips' drawing changes while the button is down
      push(t);
      await sleep(400);
      const held = await q<boolean>(`!!document.querySelector(${J(chip(3))})`) && (await count('.top .grp')) === (base.groups[1].chipsCollapsed ? 1 : 2); // still the old drawing
      wc().sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      const ran = await until(4_000, () => rowOn(3)), redrawn = await until(4_000, async () => (await count('.top .grp')) === (t.groups[1].chipsCollapsed ? 1 : 2)); // the click ran, then the redraw
      dbg = `held=${held} ran=${ran} redrawn=${redrawn}`;
      return held && ran;
    })(), dbg);
    push(base);
    await until(4_000, async () => (await count('.top .grp')) === (base.groups[1].chipsCollapsed ? 1 : 2));
    // the repaint rate: presence results that only move with the clock (minutes online, last seen, time left, the meter) rebuild nothing
    await q(`window.__paints = 0; (() => { const o = new MutationObserver(r => { window.__paints += r.length; }); o.observe(document.querySelector('.main > .mo-page'), { childList: true }); o.observe(document.querySelector('.main'), { childList: true }); })(); true`);
    for (let i = 1; i <= 6; i++) {
      const t = clone(base);
      for (const r of t.characters) {
        const bump = (x: string | null): string | null => (x === null ? null : x.replace(/\d+/g, m => String(Number(m) + i)));
        r.presence.onlineFor = bump(r.presence.onlineFor);
        r.presence.lastSeen = bump(r.presence.lastSeen);
        if (r.presence.skill) { r.presence.skill.left = bump(r.presence.skill.left)!; r.presence.skill.meter = Math.min(1, r.presence.skill.meter + 0.01 * i); }
        if (r.presence.queue) r.presence.queue.text = bump(r.presence.queue.text)!;
      }
      push(t);
      await sleep(120);
    }
    await sleep(300);
    const quiet = await q<number>('window.__paints');
    push(wallets(base, '2 ISK'));
    check('UI-ov-repaint-rate', quiet === 0 && await until(4_000, async () => (await q<number>('window.__paints')) > 0), `paints while only the clock moved: ${quiet}`);
    push(base);
    await until(4_000, async () => (await cells(1))[4] !== '2 ISK');
    pushedViews = false;
    push(clone(model.view())); // the presence pushes held back above: the page draws the host's values again

    // UI-ov-vault-unavailable: the keychain panel with Retry; an unreadable file adds "Set it aside and start empty"
    h.vault.setState({ available: false, reason: 'probing' });
    check('UI-ov-vault-probing', await until(5_000, async () => (await texts('.hp .hp-t'))[0] === 'Checking your keychain') && (await count('.hp .hp-b')) === 0);
    h.vault.setState({ available: false, reason: 'keychain_unavailable' });
    check('UI-ov-vault-unavailable', await until(5_000, async () => (await texts('.hp .hp-t'))[0] === 'Your keychain is locked' && (await count('.orow')) === 0)
      && J(await texts('.hp .hp-b .btn')) === J(['Retry']) && !(await exists('.hp.bad')) && await q<boolean>(`document.querySelector('.fh .btn.g').classList.contains('dis')`), J(await texts('.hp, .fh')));
    const retries0 = fake.calls.filter(c => c.method === 'vault.retry').length;
    await click(h, '.hp .hp-b .btn');
    check('UI-ov-vault-retry', await until(5_000, () => fake.calls.filter(c => c.method === 'vault.retry').length === retries0 + 1) && await rowsDrawn(7));
    fake.handlers['vault.setAside'] = () => true;
    h.vault.setState({ available: false, reason: 'vault_corrupt' });
    check('UI-ov-vault-corrupt', await until(5_000, async () => (await exists('.hp.bad')) && J(await texts('.hp .hp-b .btn')) === J(['Retry', 'Set it aside and start empty'])) && (await texts('.hp .hp-t'))[0] === 'Your character list could not be read', J(await texts('.hp .hp-b .btn')));
    const aside0 = fake.calls.filter(c => c.method === 'vault.setAside').length;
    await click(h, '.hp .hp-b .btn:not(.g)');
    check('UI-ov-vault-set-aside', await until(5_000, () => fake.calls.filter(c => c.method === 'vault.setAside').length === aside0 + 1) && await rowsDrawn(7));
    h.vault.setState({ available: true });
    await rowsDrawn(7);

    // UI-ov-hides-plugin-view: opening the overview from a plugin's full view hides that view (as Home does)
    await showHome();
    await q(`document.querySelector('.tile[data-id="${pid}"]').click(); true`);
    check('UI-ov-plugin-view-open', await until(8_000, async () => host.isViewShown(pid) && await exists('.pv')));
    check('UI-ov-hides-plugin-view', await showOverview() && await until(5_000, () => !host.isViewShown(pid)) && !(await exists('.pv')) && await rowsDrawn(7));
    // and the plugin's view comes back when it is opened again
    await showHome();
    await q(`document.querySelector('.tile[data-id="${pid}"]').click(); true`);
    check('UI-ov-plugin-view-back', await until(8_000, async () => host.isViewShown(pid) && await exists('.pv')));

    // a chip click shows the overview with that row focused; the host's own focus (the palette) opens a collapsed group first
    await showHome();
    await click(h, '.top .chip[data-id="90000003"]');
    check('UI-ov-focus-chip', await until(6_000, async () => (await route()) === 'characters' && await q<boolean>(`document.querySelector('.orow[data-id="90000003"]')?.classList.contains('on') === true`)));
    await showHome();
    model.collapse(miners.id, 'overview', true);
    model.focus(CID(6));
    await click(h, '.rail .ri.host[title="Characters"]'); // the host's focus alone no longer navigates: the palette's row does it (UI-palette-character-focus)
    check('UI-ov-focus-opens-group', await until(8_000, async () => (await route()) === 'characters' && await q<boolean>(`document.querySelector('.orow[data-id="90000006"]')?.classList.contains('on') === true`))
      && model.view().groups.find(g => g.id === miners.id)?.overviewCollapsed === false);

    // UI-ov-scrolls: more rows than the window shows stay reachable
    fake.vaultFull = FOURTEEN;
    await h.vault.init();
    setGroups(FOURTEEN.map((_, i) => i + 1), []);
    for (const g of h.groups.list()) model.collapse(g.id, 'overview', false);
    h.main()!.setBounds(onPrimary({ x: 100, y: 100, width: 1280, height: 520 }));
    await sleep(400);
    check('UI-ov-scrolls', await rowsDrawn(14) && await q<boolean>(`(() => { const b = document.querySelector('.orow.h').parentElement; if (!(b.scrollHeight > b.clientHeight) || getComputedStyle(b).overflowY !== 'auto') return false;
      b.scrollTop = b.scrollHeight; const rows = document.querySelectorAll('.orow[data-id]'), last = rows[rows.length - 1].getBoundingClientRect(); return last.bottom <= window.innerHeight; })()`));
    await q(`document.querySelector('.orow.h').parentElement.scrollTop = 0; true`);
    model.focus(CID(14));
    check('UI-ov-focus-scrolls', await until(6_000, () => rowOn(14)) && await until(3_000, () => q<boolean>(`(() => { const r = document.querySelector('.orow[data-id="${CID(14)}"]').getBoundingClientRect(); return r.bottom <= window.innerHeight && r.top >= 0; })()`)));
    await sizeTo(1590, 'g3');

    // UI-ov-rows-narrow: 960 wide, five columns and no Wallet or Queue; a re-authorisation row adds the button column (C:33)
    fake.vaultFull = SEVEN;
    await h.vault.init();
    setGroups([1, 2, 3, 4, 5], [6, 7]);
    for (const g of h.groups.list()) model.collapse(g.id, 'overview', false);
    check('UI-ov-narrow-data', await rowsDrawn(7) && await sizeTo(960, 'narrow'));
    check('UI-ov-rows-reauth-narrow', await until(5_000, async () => (await cols('.orow.h')) === '34px 150px 190px 90px 1fr 96px')
      && J(await texts('.orow.h > span')) === J(['', 'Character', 'Location', 'Ship', 'Skill in training', '']) && (await rowBtn(7)) === 'Re-auth' && (await rowBtn(5)) === 'Re-auth' && (await rowBtn(1)) === null
      && (await count('.orow[data-id] > :not(.ogrip)')) === 5 * 5 + 2 * 6 && (await count('.orow[data-id] .btn')) === 2, J(await texts('.orow.h > span')));
    const wN = fake.waits().length;
    await click(h, `.orow[data-id="${CID(5)}"] .btn`);
    check('UI-ov-reauth-narrow', await until(8_000, () => fake.waits().length === wN + 1 && h.rounds.currentView()?.kind === 'reauth'));
    await endRound();
    await until(8_000, () => h.rounds.currentView() === null);
    fake.vaultFull = [mk(1), mk(2), mk(3), mk(4), mk(6)];
    await h.vault.init();
    setGroups([1, 2, 3, 4], [6]);
    check('UI-ov-rows-narrow', await rowsDrawn(5) && await until(5_000, async () => (await cols('.orow.h')) === '34px 150px 190px 90px 1fr')
      && J(await texts('.orow.h > span')) === J(['', 'Character', 'Location', 'Ship', 'Skill in training']) && (await count('.orow[data-id] > :not(.ogrip)')) === 5 * 5 && (await cells(1)).length === 5
      && (await cells(1))[2] === pOne.location && (await cells(1))[3] === pOne.ship && (await cells(1))[4] === (pOne.skill ? `${pOne.skill.name} ${pOne.skill.left}` : ''), J(await cells(1)));
    await sizeTo(1590, 'g3');

    // UI-ov-empty: no characters, the "Add characters" panel alone 
    fake.vaultFull = [];
    await h.vault.init();
    check('UI-ov-empty', await until(6_000, async () => (await texts('.empty h2'))[0] === 'No characters yet' && (await count('.orow')) === 0 && (await count('.card')) === 0)
      && (await texts('.fh .psub'))[0] === '0 characters' && (await count('.fh .seg2')) === 0 && /Add characters/.test((await texts('.empty .btn'))[0] ?? ''));
    // a redraw of the same empty page (here a width change, which draws the overview again) keeps the `.empty` node, so its fade plays once
    await q(`(window.__emp = document.querySelector('.empty'), true)`);
    const sameEmpty = (): Promise<boolean> => q<boolean>(`!!window.__emp && document.querySelector('.empty') === window.__emp`);
    const keptNarrow = await sizeTo(960, 'narrow') && await sleep(500).then(sameEmpty);
    const keptWide = await sizeTo(1590, 'g3') && await sleep(500).then(sameEmpty);
    check('UI-ov-empty-kept', keptNarrow && keptWide, J([keptNarrow, keptWide]));
    fake.vaultFull = SEVEN;
    await h.vault.init();
    setGroups([1, 2, 3, 4, 5], [6, 7]);
    check('UI-ov-back', await rowsDrawn(7));
    // The real path (after the checks that push the view captured above: a vault reload changes what they compare with): a new character
    // whose presence routes answer 404 (the owner-eye harness) leaves the loading form within seconds
    const ERR404 = 'Could not read from ESI: not found (404). Retrying.';
    failing404.add(8);
    fake.vaultFull = [...SEVEN, mk(8)];
    await h.vault.init();
    setGroups([1, 2, 3, 4, 5, 8], [6, 7]); // in the expanded group
    const errorShown = await until(20_000, async () => (await count(`.orow[data-id="${CID(8)}"]`)) === 1 && (await count(`.orow[data-id="${CID(8)}"] .skel`)) === 0
      && (await cells(8))[2] === 'Could not read' && (await note()) === ERR404);
    check('UI-ov-error-real: a character whose reads answer 404 shows the reason, not skeletons', errorShown, `${await note()} ${J(await cells(8))} ${J(model.view().characters.find(c => c.id === CID(8))?.presence.state)}`);
    // the top bar's ESI item (2026-11-09): warn while host reads fail, with the counts in the tooltip; back to `ESI ok` once they answer or are gone
    const esiItem = `(() => { const e = document.querySelector('.top .st .sti[data-row="host:esi"]'); return e ? [e.textContent.trim(), e.style.getPropertyValue('--sc'), e.title] : null; })()`;
    check('UI-topbar-esi-failing: "ESI: some reads failing" in the warn colour, counts and reason in the tooltip, no name or id', await until(8_000, async () => {
      const r = await page<string[] | null>(h, esiItem);
      return !!r && r[0] === 'ESI: some reads failing' && r[1] === 'var(--c-warn)' && /^\d+ ESI reads? failing for 1 character: not found \(404\)\. Retrying\.$/.test(r[2]);
    }), J(await page(h, esiItem)));
    failing404.delete(8);
    fake.vaultFull = SEVEN;
    await h.vault.init();
    setGroups([1, 2, 3, 4, 5], [6, 7]);
    check('UI-ov-error-real-gone', await rowsDrawn(7) && await until(6_000, async () => (await note()) === null));
    check('UI-topbar-esi-ok-again', await until(8_000, async () => (await page<string[] | null>(h, esiItem))?.[0] === 'ESI ok' && (await page<string[] | null>(h, esiItem))?.[1] === 'var(--c-ok)'), J(await page(h, esiItem)));
    // leaving the overview stops it: Home draws, no overview listener redraws over it
    await showHome();
    const r1 = refreshes;
    check('UI-ov-home', await exists('.tiles') && !(await exists('.fh .seg2')));
    await showOverview();
    check('UI-ov-refresh-per-open', await until(3_000, () => refreshes === r1 + 1));
    // no real group: the header counts characters only (the virtual group is not a group)
    for (const g of h.groups.list()) h.groups.remove(g.id);
    check('UI-ov-no-groups-count', await until(6_000, async () => (await texts('.fh .psub'))[0] === '7 characters'), J(await texts('.fh .psub')));
    await showHome();

    // ---- the overview in its own window -----------------------------------------------------------------
    for (const g of h.groups.list()) h.groups.remove(g.id);
    const gA = h.groups.create('Main'), gB = h.groups.create('Miners');
    h.groups.setMembers(gA.id, [1, 2, 3, 4, 5].map(CID)); h.groups.setMembers(gB.id, [6, 7].map(CID));
    h.charactersModel.collapse(gA.id, 'overview', false); h.charactersModel.collapse(gB.id, 'overview', false);
    const ovWin = () => h.overview.window();
    const ovWc = () => h.overview.hostView()?.webContents;
    const oq = <T>(js: string): Promise<T> => ovWc()!.executeJavaScript(js) as Promise<T>;
    const oCount = (sel: string) => oq<number>(`document.querySelectorAll(${J(sel)}).length`);
    const oTexts = (sel: string) => oq<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
    const oClick = (sel: string) => oq<boolean>(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; e.click(); return true; })()`);
    const ovBooted = () => until(15_000, async () => { try { return !!ovWc() && (await oq<string | undefined>('document.body.dataset.booted')) === 'true'; } catch { return false; } });
    const nearTo = (a: number, b: number) => Math.abs(a - b) <= 2;
    await showOverview();
    check('UI-ovw-popout-button', await exists('.fh .ib[title="Open in its own window"]'));
    const winsBefore = BaseWindow.getAllWindows().length;
    await click(h, '.fh .ib[title="Open in its own window"]');
    check('UI-ovw-open', await until(15_000, () => h.overview.isOpen()) && await ovBooted()
      && J(await oTexts('.tb .nm.m, .tb .ctx')) === J(['EVE-CYNO', 'Characters']) && BaseWindow.getAllWindows().length === winsBefore + 1
      && await until(5_000, async () => (await route()) === 'home') && await exists('.tiles')
      && await until(10_000, async () => (await oCount('.orow[data-id]')) === 7) && (await oCount('.fh .seg2')) === 1 && (await oCount('.fh .ib[title="Open in its own window"]')) === 0,
      `route=${await route()} open=${h.overview.isOpen()} rows=${ovWc() ? await oCount('.orow[data-id]') : -1} seg=${ovWc() ? await oCount('.fh .seg2') : -1} tb=${ovWc() ? J(await oTexts('.tb .nm.m, .tb .ctx')) : ''} wins=${BaseWindow.getAllWindows().length - winsBefore}`);
    // C:30/C:31: the compact columns, and the short button column while a character needs re-authorisation
    check('UI-ovw-compact-columns', J(await oTexts('.orow.h > span')) === J(['', 'Character', 'Location', 'Ship', 'Skill in training', ''])
      && J(await oTexts(`.orow[data-id="${CID(7)}"] .btn`)) === J(['Re-auth']), J(await oTexts('.orow.h > span')));
    // the page shows no Maximise button, the window cannot be maximised through the host call either; pin, minimise work
    const maxRefused = await oq<string>(`window.evecyno.call('window.control', { action: 'maximize' }).then(() => 'ok', e => e.code)`);
    check('UI-ovw-no-maximise', (await oCount('.tb-b[title="Maximise"]')) === 0 && maxRefused === 'bad_params' && !ovWin()!.isMaximized(), maxRefused);
    await oClick('.tb-b[title="Always on top"]');
    check('UI-ovw-pin', await until(5_000, () => h.overview.pinned()) && await until(5_000, async () => (await oCount('.tb-b[title="Always on top"].on')) === 1));
    await oClick('.tb-b[title="Always on top"]');
    check('UI-ovw-unpin', await until(5_000, () => !h.overview.pinned()));
    await oClick('.tb-b[title="Minimise"]');
    check('UI-ovw-minimise', await until(5_000, () => ovWin()!.isMinimized()));
    // UI-ovw-rail-focus: while it is open the rail's Characters item focuses it and the main window keeps Home
    h.main()!.focus();
    await click(h, '.rail .ri.host[title="Characters"]');
    check('UI-ovw-rail-focus', await until(5_000, () => !ovWin()!.isMinimized() && ovWin()!.isFocused()) && (await route()) === 'home');
    // UI-ovw-geometry: it resizes and restores with the page filling it (the overview window's checks, minus Maximise)
    {
      const win = ovWin()!, view = h.overview.hostView()!;
      for (const [label, spot] of [['a', onPrimary({ x: 120, y: 90, width: 900, height: 700 })], ['b', onPrimary({ x: 160, y: 110, width: 620, height: 480 })], ['c', onPrimary({ x: 120, y: 90, width: 900, height: 700 })]] as const) {
        win.setBounds(spot);
        let why = '';
        const ok = await until(5_000, async () => {
          const p = await probeWindow(win, view.webContents, view);
          const tol = p.scale === 1 ? 0 : 2;
          const nr = (a: number, b: number) => Math.abs(a - b) <= tol;
          why = J({ bounds: p.bounds, content: p.content, inner: p.inner, view: p.view, max: p.maximized });
          return !p.maximized && nr(p.bounds.width, spot.width) && nr(p.bounds.height, spot.height) && nr(p.inner?.w ?? -99, p.content.width) && nr(p.inner?.h ?? -99, p.content.height)
            && view.webContents.getZoomFactor() === 1 && !!p.view && nr(p.view.width, p.content.width) && nr(p.view.height, p.content.height);
        });
        check(`UI-ovw-geometry-${label}`, ok, why);
      }
      win.minimize();
      await until(3_000, () => win.isMinimized());
      win.restore();
      check('UI-ovw-geometry-restore', await until(5_000, () => !win.isMinimized()) && await until(5_000, async () => { const p = await probeWindow(win, view.webContents, view); return !!p.view && nearTo(p.view.width, p.content.width) && nearTo(p.view.height, p.content.height); }));
    }
    // UI-ovw-presence-runs: the main window is hidden (the tray), the overview window is open: presence keeps polling; without it, it stops
    h.main()!.hide();
    check('UI-ovw-presence-runs', await until(5_000, () => h.mainWindow.boundsOf() === undefined) && h.presence.allowsCalls());
    // UI-ovw-wizard-in-main: "Add characters" shows the main window and asks it for the wizard
    await page<boolean>(h, `(async () => { const b = await import('./js/bridge.js'); window.__wiz = 0; b.on('wizard.open', () => { window.__wiz++; }); return true; })()`);
    await oClick('.fh .btn.g');
    check('UI-ovw-wizard-in-main', await until(8_000, () => !!h.main()?.isVisible()) && await until(5_000, async () => (await page<number>(h, 'window.__wiz')) === 1) && await until(8_000, () => exists('.scrim .dlg')));
    await dismissWizard();
    h.main()!.hide();
    await until(5_000, () => h.mainWindow.boundsOf() === undefined);
    // C:31: "Re-auth" in the own window brings the main window forward (the dialog is there); this window stays
    h.main()!.hide();
    await until(5_000, () => h.mainWindow.boundsOf() === undefined);
    const wR = fake.waits().length;
    await oClick(`.orow[data-id="${CID(7)}"] .btn`);
    check('UI-ovw-reauth-brings-main', await until(8_000, () => fake.waits().length === wR + 1 && h.rounds.currentView()?.kind === 'reauth') && await until(8_000, () => !!h.main()?.isVisible()) && h.overview.isOpen());
    await endRound();
    await until(8_000, () => h.rounds.currentView() === null);
    h.main()!.hide();
    await until(5_000, () => h.mainWindow.boundsOf() === undefined);
    // the pin: the spot below keeps it (the shield is checked in ui-prompt, UI-ovw-shield)
    await oClick('.tb-b[title="Always on top"]');
    await until(5_000, () => h.overview.pinned());
    h.main()!.show();
    await until(5_000, () => h.mainWindow.boundsOf() !== undefined);
    // spot and back
    ovWin()!.setBounds(onPrimary({ x: 210, y: 130, width: 700, height: 500 }));
    await sleep(300);
    h.windowState.flush();
    const spotNow = h.windowState.popout('view:characters');
    check('UI-ovw-spot-saved', !!spotNow && spotNow.open === true && spotNow.pinned === true && nearTo(spotNow.bounds.width, 700) && nearTo(spotNow.bounds.height, 500), J(spotNow));
    await oClick('.tb-b[title="Back to main window"]');
    check('UI-ovw-back', await until(8_000, () => !h.overview.isOpen()) && await until(8_000, async () => (await route()) === 'characters') && await rowsDrawn(7) && !!h.main()?.isVisible()
      && h.windowState.popout('view:characters')?.open === false, `route=${await route()}`);
    check('UI-ovw-back-presence', h.presence.allowsCalls());
    // reopen from the main window, close with the button: the main window keeps what it shows
    await click(h, '.fh .ib[title="Open in its own window"]');
    check('UI-ovw-reopen', await until(15_000, () => h.overview.isOpen()) && await ovBooted() && await until(5_000, async () => (await route()) === 'home'));
    const reopened = ovWin()!.getBounds();
    check('UI-ovw-reopen-spot', nearTo(reopened.width, 700) && nearTo(reopened.height, 500) && h.overview.pinned(), J(reopened));
    await oClick('.tb-b.x[title="Close"]');
    check('UI-ovw-close', await until(8_000, () => !h.overview.isOpen()) && (await route()) === 'home' && h.windowState.popout('view:characters')?.open === false);
    // UI-ovw-spot: a fresh window over a prepared windows.json reopens at its spot (the start); a quit keeps the flag
    {
      const dir = mkTemp('evecyno-ovw-');
      const file = path.join(dir, 'windows.json');
      const spot = onPrimary({ x: 230, y: 150, width: 640, height: 470 });
      fs.writeFileSync(file, JSON.stringify({ version: 1, popouts: { 'view:characters': { bounds: spot, open: true, pinned: false } } }));
      let quitting = false;
      const store = new WindowStateStore(file);
      const fresh = new HostViewWindow({ name: 'characters', title: 'EVE-Cyno - Characters', page: 'characters.html', server: h.server, background: () => h.appearance.windowColor(), state: store, screen: h.screen, main: h.mainWindow, layer: h.layer, forgetSlot: () => {}, quitting: () => quitting });
      await fresh.restoreAtStart();
      const fb = fresh.window()?.getBounds();
      check('UI-ovw-spot', fresh.isOpen() && !!fb && nearTo(fb.x, spot.x) && nearTo(fb.y, spot.y) && nearTo(fb.width, spot.width) && nearTo(fb.height, spot.height), J(fb));
      quitting = true;
      fresh.close();
      await until(5_000, () => !fresh.isOpen());
      check('UI-ovw-spot-quit-keeps-flag', store.popout('view:characters')?.open === true);
    }
    // UI-ovw-presence-stops-on-close: the main window is hidden and only the overview window keeps presence polling; closing it stops it
    {
      h.main()!.hide();
      await until(5_000, () => h.mainWindow.boundsOf() === undefined);
      await h.overview.open();
      const polling = await until(10_000, () => h.presence.allowsCalls());
      h.overview.close();
      check('UI-ovw-presence-stops-on-close', polling && await until(5_000, () => !h.presence.allowsCalls() && !h.overview.isOpen()));
      h.main()!.show();
      await until(5_000, () => h.mainWindow.boundsOf() !== undefined);
    }
    check('UI-ovw-presence-stops', await (async () => { h.main()!.hide(); return until(5_000, () => !h.mainWindow.boundsOf() && !h.presence.allowsCalls()); })());
    h.main()!.show();
    await until(5_000, () => h.mainWindow.boundsOf() !== undefined);
    // ---- the add-characters wizard and the re-authorisation dialog ----------------------------------------------
    // The dialog is the host page's; the rounds run on the scripted vault (FakeCynod answers vault.beginAdd / vault.wait), the browser is the stub
    // `openExternal`. Nothing here prints a name: the fake pilots only appear inside the page and in comparisons.
    {
      fake.vaultFull = [...SEVEN];
      await h.vault.init();
      if (!(await until(5_000, () => Promise.resolve(h.status.rows().some(r => r.id === 'vault.reauth'))))) await h.vault.ensureScopes();
      await click(h, '.rail .ri.host[title="Home"]');
      await until(3_000, async () => (await route()) === 'home');
      const dlgUp = () => exists('.scrim.below > .dlg');
      const dlgGone = () => until(8_000, async () => !(await exists('.scrim')) && !h.layer.isRaised('main'));
      const hdr = () => q<string>(`document.querySelector('.scrim .dlg-h .r')?.textContent ?? ''`);
      const h2 = () => q<string>(`document.querySelector('.scrim .dlg h2')?.textContent ?? ''`);
      const lead = () => q<string>(`document.querySelector('.scrim .dlg .lead')?.textContent ?? ''`);
      const bars = () => q<string>(`(() => { const s = [...document.querySelectorAll('.scrim .dlg .steps i')]; return s.filter(i => i.classList.contains('on')).length + '/' + s.length; })()`);
      const btns = () => texts('.scrim .dlg-f .btn');
      const dlgBtn = (label: string) => q<boolean>(`(() => { const b = [...document.querySelectorAll('.scrim .dlg-f .btn')].find(x => x.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
      const tmSecs = async (): Promise<number> => { const t = await q<string>(`document.querySelector('.scrim .ring .tm')?.textContent ?? ''`); const m = /^(\d\d):(\d\d)$/.exec(t); return m ? Number(m[1]) * 60 + Number(m[2]) : -1; };
      const emitWiz = (mode: 'add' | 'reauth'): void => { h.server.emit('wizard.open', { mode }, 'main'); };
      const sinceWaits = (n: number) => until(8_000, () => Promise.resolve(fake.waits().length === n + 1 && h.rounds.currentView() !== null));
      const queueSig = (): string => J(h.vault.queue().map(i => [i.characterId, i.state]));
      const starts: true[] = []; // one entry per add round the page started
      const origStart = h.rounds.startAdd.bind(h.rounds);
      h.rounds.startAdd = () => { starts.push(true); return origStart(); };
      const baseBegin = fake.beginAdd;
      let shortRound = 0;
      const timedBegin: typeof fake.beginAdd = p => { const b = baseBegin(p); return shortRound > 0 ? { ...b, deadline: Date.now() + shortRound } : b; };
      fake.beginAdd = timedBegin;
      fake.handlers['logs.localCharacters'] = () => [{ characterId: 91_000_001, name: 'Pilot Eight', authorised: false }, { characterId: 91_000_002, name: 'Pilot Nine', authorised: false }, { characterId: CID(1), name: 'Pilot One', authorised: true }];
      const hides: string[] = [], restores: string[] = [];
      const ovm = host.os.overlays;
      const hideAll = ovm.hideAll.bind(ovm), restoreAll = ovm.restoreAll.bind(ovm);
      ovm.hideAll = r => { hides.push(r); hideAll(r); };
      ovm.restoreAll = r => { restores.push(r); restoreAll(r); };
      const reasonHeld = (r: string): number => (ovm as unknown as { hidden: Map<string, number> }).hidden.get(r) ?? 0;
      const to3 = async (): Promise<boolean> => {
        const w = fake.waits().length;
        return await until(3_000, async () => (await h2()) === 'Sign in') && await dlgBtn('Sign in') && await sinceWaits(w) && await until(5_000, async () => (await h2()) === 'Waiting for the browser');
      };
      const nOpen0 = opened.length;
      // a real fixture overlay window: hidden while the dialog is up, back after
      const ovPid = 'dev.evecyno.test.ovl';
      const ovDir = copyPlugin(FIXTURE, ovPid);
      const ovMf = path.join(ovDir, 'plugin.json');
      const ovJ = JSON.parse(fs.readFileSync(ovMf, 'utf8')) as Record<string, unknown>;
      ovJ.id = ovPid; ovJ.name = 'Overlay fixture'; ovJ.permissions = { overlays: true }; ovJ.contributes = { overlays: [{ id: 'badge', entry: 'index.html' }] }; delete ovJ.background;
      fs.writeFileSync(ovMf, JSON.stringify(ovJ, null, 2));
      const OV_CLEAR = onPrimary({ x: 2000, y: 1100, width: 384, height: 216 }); // clear of every host window on the 2560x1440 headless display
      const ovAdded = host.registry.addPluginDir(ovDir).ok;
      let ovErr = '';
      if (ovAdded) { await ensureGrant(host.grants, new ScriptedPrompter([{ decision: 'allow' }]), host.registry.manifestOf(ovPid)!, {}); await host.registry.activate(ovPid).catch(() => {}); }
      const ovInfo = ovAdded ? await ovm.create(ovPid, { type: 'badge', bounds: OV_CLEAR }).catch((e: { code?: string; message?: string }) => { ovErr = `${e.code} ${e.message}`; return null; }) : null;
      const ovVisible = (): boolean => !!ovInfo && (((ovm as unknown as { items: Map<number, { win: { base: { isVisible(): boolean } } }> }).items.get(ovInfo.id))?.win.base.isVisible() ?? false);
      check('UI-wz-overlay-fixture', ovAdded && ovInfo !== null && await until(5_000, () => Promise.resolve(ovVisible())), `${ovAdded} ${ovErr}`);

      // End to end: an overlay over an EVE-Cyno window stays shown, focused or not (e3198a9: it is raised above the window, never hidden)
      {
        const ovId = ovInfo?.id ?? -1;
        const put = async (r: { x: number; y: number; width: number; height: number }): Promise<boolean> => { try { return await ovm.setBounds(ovPid, [{ id: ovId, bounds: r }]); } catch { return false; } };
        const over = (b: { x: number; y: number }) => ({ x: b.x + 60, y: b.y + 60, width: 384, height: 216 });
        // Focus changes are slow under load: poll to a long deadline and ask for the focus again every 2 s (one request can be dropped).
        const FOCUS_WAIT = 15_000;
        const focusWait = (win: { focus(): void; isFocused(): boolean } | undefined, want: boolean): Promise<boolean> => {
          let last = 0;
          return until(FOCUS_WAIT, () => { if (want && !win?.isFocused() && Date.now() - last > 2_000) { last = Date.now(); win?.focus(); } return Promise.resolve(win?.isFocused() === want); });
        };
        const stays = async (): Promise<boolean> => { await sleep(400); return ovVisible(); };
        const mainW = h.main()!;
        mainW.focus();
        const focusedMain = await until(5_000, () => Promise.resolve(mainW.isFocused()));
        const putMain = focusedMain && await put(over(mainW.getBounds()));
        const hidMain = putMain && await stays() && mainW.isFocused();
        check('UI-r22-over-focused-main-stays', hidMain, `focused=${focusedMain} put=${putMain} visible=${ovVisible()} mainFocused=${mainW.isFocused()} bounds=${JSON.stringify(mainW.getBounds())} ov=${JSON.stringify(ovInfo)}`);
        const away = new BrowserWindow({ width: 300, height: 100, show: true, x: 2200, y: 1300 });
        away.focus();
        check('UI-r22-focus-elsewhere-shows', await focusWait(away, true) && await until(FOCUS_WAIT, () => Promise.resolve(!mainW.isFocused())) && await until(FOCUS_WAIT, () => Promise.resolve(ovVisible())));
        mainW.focus();
        const rf = await until(5_000, () => Promise.resolve(mainW.isFocused()));
        check('UI-r22-refocus-stays', rf && await stays(), `refocused=${rf} visible=${ovVisible()}`);
        away.focus();
        await until(5_000, () => Promise.resolve(!mainW.isFocused()));
        check('UI-r22-clear-spot-shows', await put(OV_CLEAR) && await until(5_000, () => Promise.resolve(ovVisible())));
        await h.overview.open();
        const ow = h.overview.window();
        ow?.setBounds(onPrimary({ x: 1500, y: 500, width: 560, height: 400 })); // well clear of OV_CLEAR
        await until(5_000, () => Promise.resolve(ow?.getBounds().x === 1500));
        away.focus();
        const owBlurred = await until(FOCUS_WAIT, () => Promise.resolve(ow?.isFocused() === false && !mainW.isFocused()));
        check('UI-r22-unfocused-overview-shows', owBlurred && await put(over(ow!.getBounds())) && await until(FOCUS_WAIT, () => Promise.resolve(ovVisible())) && await stays());
        ow?.focus();
        const ovFocused = await focusWait(ow, true);
        check('UI-r22-over-focused-overview-stays', ovFocused && await stays());
        h.overview.close();
        check('UI-r22-overview-closed-shows', await until(8_000, () => Promise.resolve(!h.overview.isOpen())) && await until(5_000, () => Promise.resolve(ovVisible())));
        // a pop-out window follows the same rule: unfocused it leaves the overlay shown, focused it still leaves it shown
        void h.popouts.open(pid);
        await until(10_000, () => Promise.resolve(h.popouts.isOpen(pid)));
        const pw = h.popouts.window(pid);
        pw?.setBounds(onPrimary({ x: 1500, y: 500, width: 560, height: 400 }));
        await until(5_000, () => Promise.resolve(pw?.getBounds().x === 1500));
        await until(10_000, () => Promise.resolve(pw?.isFocused() === true)); // the new window takes the focus once its page has loaded: let it, then move the focus away
        await sleep(300);
        away.focus();
        const pwBlurred = await until(5_000, () => Promise.resolve(pw?.isFocused() === false));
        const pwPut = pwBlurred && await put(over(pw!.getBounds()));
        check('UI-r22-unfocused-popout-shows', pwPut && await until(5_000, () => Promise.resolve(ovVisible())) && await stays(), `${!!pw} ${pwBlurred} ${pwPut} ${ovVisible()}`);
        pw?.focus();
        check('UI-r22-over-focused-popout-stays', await until(5_000, () => Promise.resolve(pw?.isFocused() === true)) && await stays());
        h.popouts.close(pid);
        check('UI-r22-popout-closed-shows', await until(8_000, () => Promise.resolve(!h.popouts.isOpen(pid))) && await until(5_000, () => Promise.resolve(ovVisible())));
        away.destroy();
        check('UI-r22-parked', await put(OV_CLEAR) && await until(5_000, () => Promise.resolve(ovVisible())));
        mainW.focus();
        await until(5_000, () => Promise.resolve(mainW.isFocused()));
      }

      // UI-wz-steps / UI-wz-suggestions / UI-wz-overlays-hidden: "Add characters" in the overview opens the dialog below the title bar
      check('UI-wz-open', await showOverview() && await rowsDrawn(7) && await click(h, '.fh .btn.g') && await until(8_000, dlgUp));
      const switchNote = 'For a character of another game account choose Switch user on the EVE sign-in page, otherwise the browser signs in the same account again.';
      check('UI-wz-steps-1', (await hdr()) === 'EVE-Cyno host · step 1 of 3' && (await bars()) === '1/3' && (await h2()) === 'Sign in'
        && J(await texts('.scrim .dlg .note')) === J([switchNote]) && J(await btns()) === J(['Cancel', 'Sign in']), J(await btns()));
      check('UI-wz-no-account-step', !(await exists('.scrim .dlg .rad')));
      check('UI-wz-steps-1-scopes', await until(5_000, async () => (await texts('.scrim .dlg .req .d'))[0] === `${[...new Set(h.vault.addScopeIds().map(scopeLabel))].map((l, i) => i === 0 ? l : l.charAt(0).toLowerCase() + l.slice(1)).join(', ')}.`), (await texts('.scrim .dlg .req .d'))[0]);
      // a re-authorisation asked for (the overview window) while the add dialog sits on its first screen: a visible line, the dialog stays
      emitWiz('reauth');
      check('UI-wz-reauth-while-add', await until(5_000, async () => J(await texts('.scrim .dlg .note')).includes('Finish or cancel this dialog first, then ask again.')) && (await h2()) === 'Sign in' && h.rounds.currentView() === null, J(await texts('.scrim .dlg .note')));
      check('UI-wz-suggestions', await until(5_000, async () => J(await texts('.scrim .dlg .note2')) === J(['2 not authorised: Pilot Eight, Pilot Nine'])), J(await texts('.scrim .dlg .note2')));
      check('UI-wz-overlays-hidden', await until(3_000, () => Promise.resolve(!ovVisible())) && hides.includes('wizard') && reasonHeld('wizard') === 1 && h.layer.isRaised('main') && await q<boolean>(`document.querySelector('.top').inert && document.querySelector('.shell').inert`), `${hides} ${reasonHeld('wizard')}`);
      const w0 = fake.waits().length;
      check('UI-wz-steps-2', await dlgBtn('Sign in') && await sinceWaits(w0) && await until(5_000, async () => (await h2()) === 'Waiting for the browser') && (await hdr()) === 'EVE-Cyno host · step 2 of 3' && (await bars()) === '2/3'
        && opened.length === nOpen0 + 1 && starts.length === 1 && J(await btns()) === J(['Cancel', 'Skip']));
      // UI-wz-countdown
      const s1 = await tmSecs();
      await sleep(1_300);
      const s2 = await tmSecs();
      check('UI-wz-countdown', s1 >= 178 && s1 <= 180 && s2 < s1 && s2 >= s1 - 3, `${s1} ${s2}`);
      check('UI-wz-ring', await q<boolean>(`+document.querySelector('.scrim .ring circle:nth-of-type(2)').getAttribute('stroke-dashoffset') >= 0`));
      check('UI-wz-round1-no-switch-user', !J(await texts('.scrim .dlg .note')).includes('Switch user'), J(await texts('.scrim .dlg .note')));
      // UI-wz-reopen
      check('UI-wz-reopen', await q<boolean>(`(() => { const b = [...document.querySelectorAll('.scrim .dlg .note b')].find(x => x.textContent === 'Reopen the sign-in page'); if (!b) return false; b.click(); return b.getAttribute('role') === 'button'; })()`)
        && await until(5_000, () => Promise.resolve(opened.length === nOpen0 + 2)), String(opened.length - nOpen0));
      // UI-wz-busy: a second start while one is open shows the line ("Add characters" again)
      check('UI-wz-busy-host', await h.rounds.startAdd().then(() => false, (e: { code?: string }) => e.code === 'busy'));
      starts.length = 0;
      emitWiz('add');
      check('UI-wz-busy', await until(5_000, async () => J(await texts('.scrim .dlg .note')).includes('A sign-in is already open.')) && (await h2()) === 'Waiting for the browser', J(await texts('.scrim .dlg .note')));
      // UI-wz-keyboard: Tab stays in the dialog, Escape does nothing during a round
      await q(`document.querySelector('.scrim .dlg-f .btn').focus(); true`);
      let inside = true;
      for (let i = 0; i < 6; i++) { key('Tab'); await sleep(60); inside = inside && await q<boolean>(`!!document.activeElement.closest('.scrim .dlg')`); }
      key('Escape');
      await sleep(300);
      check('UI-wz-keyboard', inside && await dlgUp() && h.rounds.currentView() !== null && (await h2()) === 'Waiting for the browser');
      // UI-wz-skip: the round is cancelled, the row reads "Skipped"
      check('UI-wz-skip', await dlgBtn('Skip') && await until(8_000, async () => (await h2()) === 'Result') && fake.waits().length === 0 && h.rounds.currentView() === null
        && J(await texts('.scrim .dlg .hr .tag.warn')) === J(['Skipped']) && (await lead()) === 'Nothing added.' && (await hdr()) === 'EVE-Cyno host · step 3 of 3' && (await bars()) === '3/3' && J(await btns()) === J(['Sign in again', 'Done']), J(await btns()));
      // UI-wz-added: "Sign in again" starts a new add round at step 2; success shows the character
      const w1 = fake.waits().length;
      starts.length = 0;
      check('UI-wz-again', await dlgBtn('Sign in again') && await sinceWaits(w1) && await until(5_000, async () => (await h2()) === 'Waiting for the browser') && starts.length === 1);
      check('UI-wz-round2-header', (await hdr()) === 'EVE-Cyno host · round 2' && (await bars()) === '3/3', await hdr()); // The count never goes back from 3 of 3 to 2 of 3
      fake.vaultFull = [...SEVEN, mk(8)];
      fake.finishWait(fake.waits()[0], { character: { id: CID(8) } });
      check('UI-wz-added', await until(8_000, async () => (await h2()) === 'Result' && (await lead()) === '1 added, 1 skipped.')
        && await q<boolean>(`(() => { const r = [...document.querySelectorAll('.scrim .dlg .hr')].find(x => x.querySelector('.tag.ok')); return !!r && r.querySelector('.tag').textContent === 'Added' && r.querySelector('.gr b').textContent === 'Pilot Eight' && r.querySelector('.av').textContent.startsWith('PE'); })()`)
        && J(await btns()) === J(['Add another character', 'Done']), await lead());
      check('UI-wz-round2-result-header', (await hdr()) === 'EVE-Cyno host · round 2' && (await bars()) === '3/3', await hdr());
      // UI-wz-already: "Add another character" (a new add round at step 2); duplicate answers "Already added"
      const w2 = fake.waits().length;
      starts.length = 0;
      check('UI-wz-add-another', await dlgBtn('Add another character') && await sinceWaits(w2) && await until(5_000, async () => (await h2()) === 'Waiting for the browser') && starts.length === 1);
      // From the second round on (a character was added) the wait screen says how to reach another game account
      check('UI-wz-round2-switch-user', J(await texts('.scrim .dlg .note')) === J(['Each round times out after 3 minutes. Skip to keep the characters already added. Another game account? Choose Switch user on the EVE page. Browser tab closed? Reopen the sign-in page'])
        && await q<boolean>(`[...document.querySelectorAll('.scrim .dlg .note b')].map(b => b.textContent).join('|') === 'Switch user|Reopen the sign-in page'`), J(await texts('.scrim .dlg .note')));
      fake.finishWait(fake.waits()[0], { duplicate: true, character: { id: CID(1) } });
      check('UI-wz-already', await until(8_000, async () => (await h2()) === 'Result' && (await lead()) === '1 added, 1 already added, 1 skipped.')
        && await q<boolean>(`(() => { const r = [...document.querySelectorAll('.scrim .dlg .hr')].find(x => x.querySelector('.tag:not(.ok):not(.warn)')); return !!r && r.querySelector('.tag').textContent === 'Already added' && r.querySelector('.gr b').textContent === 'Pilot One'; })()`), await lead());
      // UI-wz-timeout: the round answers timeout at 00:00
      shortRound = 1_500;
      const w3 = fake.waits().length;
      check('UI-wz-timeout-start', await dlgBtn('Add another character') && await sinceWaits(w3) && await until(5_000, async () => (await h2()) === 'Waiting for the browser'));
      check('UI-wz-countdown-zero', await until(6_000, async () => (await tmSecs()) === 0));
      shortRound = 0;
      fake.finishWait(fake.waits()[0], { code: 'timeout' });
      check('UI-wz-timeout', await until(8_000, async () => (await h2()) === 'Result')
        && await q<boolean>(`[...document.querySelectorAll('.scrim .dlg .hr')].some(r => r.querySelector('.tag.warn')?.textContent === 'Skipped' && r.querySelector('.sub').textContent === 'Timed out, you can add later')`) && (await lead()) === '1 added, 1 already added, 2 skipped.', await lead());
      // Done closes the dialog, the overlays come back, the layer is lowered
      check('UI-wz-done', await dlgBtn('Done') && await dlgGone() && await until(3_000, () => Promise.resolve(ovVisible())) && restores.includes('wizard') && reasonHeld('wizard') === 0 && await q<boolean>(`!document.querySelector('.top').inert`));
      // UI-wz-cancel-skips: Cancel at step 3 skips the round and closes; the queue is untouched
      const qsig = queueSig();
      emitWiz('add');
      check('UI-wz-cancel-open', await until(8_000, dlgUp) && await to3());
      check('UI-wz-cancel-skips', await dlgBtn('Cancel') && await dlgGone() && await until(8_000, () => Promise.resolve(h.rounds.currentView() === null && fake.waits().length === 0)) && queueSig() === qsig && reasonHeld('wizard') === 0, `${qsig} ${queueSig()}`);
      // UI-wz-keychain: the keychain probe fails (it waits up to 15 s), the dialog says so and offers "Try again"
      fake.vaultStatus = { available: false, reason: 'keychain_unavailable' };
      emitWiz('add');
      await until(8_000, dlgUp);
      await until(3_000, async () => (await h2()) === 'Sign in');
      await dlgBtn('Sign in');
      check('UI-wz-starting', await until(5_000, async () => (await h2()) === 'Opening the browser') && J(await btns()) === J(['Cancel']) && (await texts('.scrim .ring .tm'))[0] === '--:--');
      check('UI-wz-keychain', await until(25_000, async () => (await h2()) === 'Your keychain is locked') && (await lead()) === 'Unlock your keychain, then try again.' && J(await btns()) === J(['Cancel', 'Try again'])
        && (await hdr()) === 'EVE-Cyno host · step 1 of 3' && h.rounds.currentView() === null, await h2());
      fake.vaultStatus = { available: true };
      const w4 = fake.waits().length;
      check('UI-wz-keychain-retry', await dlgBtn('Try again') && await sinceWaits(w4) && await until(5_000, async () => (await h2()) === 'Waiting for the browser'));
      // the other errors before a round (C:29): the port is busy, EVE SSO is unreachable
      await dlgBtn('Skip');
      await until(8_000, async () => (await h2()) === 'Result');
      for (const [code, title] of [['port_busy', 'The sign-in port is busy'], ['sso_unavailable', 'EVE sign-in is unreachable']] as const) {
        fake.beginAdd = () => { throw Object.assign(new Error('x'), { code }); };
        await dlgBtn(code === 'port_busy' ? 'Sign in again' : 'Try again');
        check(`UI-wz-error-${code}`, await until(8_000, async () => (await h2()) === title) && J(await btns()) === J(['Cancel', 'Try again']) && h.rounds.currentView() === null, await h2());
      }
      fake.beginAdd = timedBegin;
      await dlgBtn('Cancel');
      check('UI-wz-error-cancel', await dlgGone() && fake.waits().length === 0);

      // ---- re-authorisation ----
      // UI-wz-status-row: with pending items the status strip shows "Re-authorise 2"; a click opens the dialog in re-auth mode
      await h.vault.ensureScopes();
      const pend = h.vault.reauthCount();
      check('UI-wz-status-row', pend === 2 && await until(5_000, async () => J(await texts('.top .st .sti[data-row="vault.reauth"]')) === J(['Re-authorise 2'])), String(pend));
      const w5 = fake.waits().length;
      check('UI-wz-status-opens', await click(h, '.top .st .sti[data-row="vault.reauth"]') && await sinceWaits(w5) && await until(8_000, async () => (await h2()).startsWith('Pick Pilot ')) && h.rounds.currentView()?.kind === 'reauth');
      const first = h.rounds.currentView()!.expect!;
      check('UI-wz-reauth-queue', (await hdr()) === 'EVE-Cyno host · 1 of 2' && (await texts('.scrim .dlg .steplab'))[0] === 'Character 1 of 2' && (await h2()) === `Pick ${first}` && (await bars()) === '1/2'
        && (await texts('.scrim .dlg .hr .gr b'))[0] === first && (await texts('.scrim .dlg .hr .tag.warn'))[0] === 'Re-authorisation needed' && J(await btns()) === J(['Cancel', 'Skip']), await hdr());
      check('UI-wz-fatigue-not-shown', !(await exists('.scrim .pbox'))); // two characters, no grant behind them: the plain dialog
      const w6 = fake.waits().length;
      const fixed = first === 'Pilot Five' ? 5 : 7;
      fake.vaultFull = fake.vaultFull!.map(c => (c.id === CID(fixed) ? { ...c, scopes: std, needsReauth: false } : c)); // the sign-in gave the character what it lacked
      fake.finishWait(fake.waits()[0], { character: { id: CID(fixed) } });
      check('UI-wz-reauth-next', await until(8_000, async () => (await hdr()) === 'EVE-Cyno host · 2 of 2' && (await bars()) === '2/2') && fake.waits().length === w6 && (await texts('.scrim .dlg .steplab'))[0] === 'Character 2 of 2'
        && (await h2()) !== `Pick ${first}`, await hdr());
      // port_busy stops the chain with the message
      fake.finishWait(fake.waits()[0], { code: 'port_busy' });
      check('UI-wz-reauth-stops', await until(8_000, async () => (await h2()) === 'The sign-in port is busy') && h.rounds.currentView() === null && fake.waits().length === 0 && h.vault.queue().filter(i => i.state === 'pending').length === 1);
      await dlgBtn('Cancel');
      await dlgGone();
      // UI-wz-wrong-character: the item stays pending and the message names the expected character
      emitWiz('reauth');
      const w7 = fake.waits().length;
      check('UI-wz-reauth-reopen', await sinceWaits(w7) && await until(8_000, async () => (await h2()).startsWith('Pick Pilot ')));
      const expected = h.rounds.currentView()!.expect!;
      fake.finishWait(fake.waits()[0], { code: 'wrong_character' });
      check('UI-wz-wrong-character', await until(8_000, async () => (await h2()) === 'Wrong character') && (await lead()) === `You picked another character; pick ${expected}.` && h.vault.queue().filter(i => i.state === 'pending').length === 1
        && J(await btns()) === J(['Cancel', 'Skip', 'Sign in again']), await lead());
      const w8 = fake.waits().length;
      check('UI-wz-wrong-again', await dlgBtn('Sign in again') && await sinceWaits(w8) && await until(8_000, async () => (await h2()) === `Pick ${expected}`));
      // Skip in re-authorisation: the last item is skipped and the dialog shows the result
      check('UI-wz-reauth-skip', await dlgBtn('Skip') && await until(8_000, async () => (await h2()) === 'Result') && (await lead()) === 'Nothing re-authorised.' && J(await btns()) === J(['Done']), await lead());
      await dlgBtn('Done');
      check('UI-wz-reauth-skip-closed', await dlgGone() && h.rounds.currentView() === null);
      // Cancel in re-authorisation keeps the queue
      await h.vault.ensureScopes();
      emitWiz('reauth');
      await until(8_000, async () => (await h2()).startsWith('Pick Pilot '));
      await dlgBtn('Cancel');
      check('UI-wz-reauth-cancel', await dlgGone() && h.rounds.currentView() === null && h.vault.queue().some(i => i.state !== 'done'));

      // UI-wz-fatigue: one plugin's grant queues characters under the standard bundle
      const fid = 'dev.evecyno.test.fatigue';
      const fdir = copyPlugin(FIXTURE, fid);
      const mf = path.join(fdir, 'plugin.json');
      const mj = JSON.parse(fs.readFileSync(mf, 'utf8')) as Record<string, unknown>;
      mj.id = fid; mj.name = 'Fleet Helper'; mj.permissions = { characters: 'all', esi: ['esi-mail.read_mail.v1'] }; delete mj.background;
      fs.writeFileSync(mf, JSON.stringify(mj, null, 2));
      check('UI-wz-fatigue-plugin', host.registry.addPluginDir(fdir).ok);
      await ensureGrant(host.grants, new ScriptedPrompter([{ decision: 'allow' }]), host.registry.manifestOf(fid)!, {});
      const cause = await until(8_000, () => Promise.resolve(h.charactersModel.view().vault.queue.cause?.plugin === 'Fleet Helper'));
      const pendF = h.vault.reauthCount();
      check('UI-wz-fatigue-queue', cause && h.charactersModel.view().vault.queue.cause!.added >= 3 && h.vault.bundle() === 'standard', String(h.charactersModel.view().vault.queue.cause?.added));
      const addedF = h.charactersModel.view().vault.queue.cause?.added ?? 0;
      const swF = h.vault.switchQueueCount('allRead'); // The button shows what the switch queues; it can be more than the screen lists
      const swLabel = `Switch to all read-only access (${swF})`;
      await click(h, '.top .st .sti[data-row="vault.reauth"]');
      check('UI-wz-fatigue', await until(8_000, () => exists('.scrim .pbox')) && (await texts('.scrim .pbox b'))[0] === 'Fleet Helper' && (await h2()) === `Fleet Helper needs more access for ${addedF} characters.`
        && J(await btns()) === J(['Later', swLabel, `Re-authorise ${pendF}`]) && swF >= pendF && (await hdr()) === `EVE-Cyno host · ${pendF} queued` && fake.waits().length === 0, J(await btns()));
      // the headline count, the stacked initials and the names line are the same characters (the ones the grant queued, not every queued one)
      {
        const ids = h.vault.lastCause()?.characterIds ?? [];
        const all = h.vault.characters();
        const nm = ids.map(id => all.find(c => c.id === id)?.name ?? '');
        const wantLine = `${nm.slice(0, 5).join(', ')}${nm.length > 5 ? ` and ${nm.length - 5} more` : ''}`;
        const stackN = await q<number>(`document.querySelectorAll('.scrim .dlg .stack .av').length`);
        check('UI-wz-fatigue-names-match', ids.length === addedF && stackN === Math.min(6, addedF) && (await q<string>(`document.querySelector('.scrim .dlg .hr .sub')?.textContent ?? ''`)) === wantLine, `${ids.length} ${addedF} ${stackN}`);
      }
      await dlgBtn('Later');
      check('UI-wz-fatigue-later', await dlgGone() && h.rounds.currentView() === null && h.vault.reauthCount() === pendF);
      await click(h, '.top .st .sti[data-row="vault.reauth"]');
      await until(8_000, () => exists('.scrim .pbox'));
      const w9 = fake.waits().length;
      check('UI-wz-fatigue-switch', await dlgBtn(swLabel) && await until(8_000, () => Promise.resolve(h.vault.bundle() === 'allRead')) && await sinceWaits(w9)
        && await until(8_000, async () => (await h2()).startsWith('Pick Pilot ')) && h.vault.queue().filter(i => i.state !== 'done').length === swF, `${h.vault.bundle()} ${await h2()} ${swF} ${h.vault.queue().filter(i => i.state !== 'done').length}`);
      await dlgBtn('Cancel');
      await dlgGone();
      await h.vault.setBundle('standard');
      host.grants.revoke(fid); // the profile outlives the run: no grant and no queued item stays behind for the next one
      fake.vaultFull = [];
      await h.vault.init();
      await h.vault.ensureScopes();
      fake.vaultFull = [...SEVEN];
      check('UI-wz-end-clean', h.rounds.currentView() === null && fake.waits().length === 0 && reasonHeld('wizard') === 0 && !(await exists('.scrim')) && !h.layer.isRaised('main'));
      // When the cause is a write scope, "all read-only" clears nothing, so the fatigue screen offers the bundle that does
      {
        const wid = 'dev.evecyno.test.fatiguew';
        const wdir = copyPlugin(FIXTURE, wid);
        const wmf = path.join(wdir, 'plugin.json');
        const wj = JSON.parse(fs.readFileSync(wmf, 'utf8')) as Record<string, unknown>;
        wj.id = wid; wj.name = 'Waypoint Helper'; wj.permissions = { characters: 'all', esi: ['esi-ui.write_waypoint.v1'] }; delete wj.background;
        fs.writeFileSync(wmf, JSON.stringify(wj, null, 2));
        const wok = host.registry.addPluginDir(wdir).ok;
        await ensureGrant(host.grants, new ScriptedPrompter([{ decision: 'allow' }]), host.registry.manifestOf(wid)!, {});
        const wcause = await until(8_000, () => Promise.resolve(h.charactersModel.view().vault.queue.cause?.plugin === 'Waypoint Helper'));
        const swW = h.vault.switchQueueCount('everything');
        const wLabel = `Switch to everything, in-game actions too (${swW})`;
        await click(h, '.top .st .sti[data-row="vault.reauth"]');
        const wShown = await until(8_000, () => exists('.scrim .pbox'));
        const wBtns = await btns();
        check('UI-wz-fatigue-write-offers-everything', wok && wcause && wShown && wBtns.includes(wLabel) && !wBtns.some(b => b.startsWith('Switch to all read-only')), J(wBtns));
        check('UI-wz-fatigue-write-switch', await dlgBtn(wLabel) && await until(8_000, () => Promise.resolve(h.vault.bundle() === 'everything')) && await until(8_000, async () => (await h2()).startsWith('Pick Pilot ')), h.vault.bundle());
        await dlgBtn('Cancel');
        await dlgGone();
        await h.vault.setBundle('standard');
        host.grants.revoke(wid);
        fake.vaultFull = [];
        await h.vault.init();
        await h.vault.ensureScopes();
        fake.vaultFull = [...SEVEN];
      }
      // ---- Single re-authorisations, Skip on the stopped screens, a page that goes away, a request before the page is up ----
      {
        const outcomeText = (): Promise<string> => h2();
        const reset = async (list: typeof SEVEN): Promise<void> => {
          fake.vaultFull = [...list];
          await h.vault.init();
          await h.vault.ensureScopes();
        };
        const fix = (n: number): void => { fake.vaultFull = fake.vaultFull!.map(c => (c.id === CID(n) ? { ...c, scopes: std, needsReauth: false } : c)); };
        const pendingNames = (): string[] => h.vault.queue().filter(i => i.state === 'pending' || i.state === 'skipped').map(i => h.vault.characters().find(c => c.id === i.characterId)!.name);
        // One pending item and a start that takes long and fails (the keychain probe): the dialog shows the error, it does not close
        await reset([SEVEN[4]]);
        check('UI-wz-i1-setup', pendingNames().length === 1 && await until(5_000, async () => J(await texts('.top .st .sti[data-row="vault.reauth"]')) === J(['Re-authorise 1'])));
        fake.vaultStatus = { available: false, reason: 'keychain_unavailable' };
        await click(h, '.top .st .sti[data-row="vault.reauth"]');
        check('UI-wz-i1-starting', await until(8_000, async () => (await outcomeText()) === 'Opening the browser'));
        check('UI-wz-i1-error-not-dropped', await until(25_000, async () => (await outcomeText()) === 'Your keychain is locked') && J(await btns()) === J(['Cancel', 'Try again']), await outcomeText());
        fake.vaultStatus = { available: true };
        const wi1 = fake.waits().length;
        check('UI-wz-i1-try-again', await dlgBtn('Try again') && await sinceWaits(wi1) && await until(8_000, async () => (await outcomeText()) === 'Pick Pilot Five'));
        await dlgBtn('Cancel');
        await dlgGone();

        // a single re-authorisation from an overview row: the dialog shows a failure before the browser opens; the retries repeat that
        // character only and never chain
        await reset([...SEVEN]);
        fake.beginAdd = () => { throw Object.assign(new Error('x'), { code: 'port_busy' }); };
        check('UI-wz-i3-open', await showOverview() && await rowsDrawn(7));
        await click(h, `.orow[data-id="${CID(7)}"] .btn`);
        check('UI-wz-i3-error-screen', await until(8_000, async () => (await outcomeText()) === 'The sign-in port is busy') && J(await btns()) === J(['Cancel', 'Try again']), await outcomeText());
        fake.beginAdd = timedBegin;
        const wi2 = fake.waits().length;
        check('UI-wz-i2-try-again-same-start', await dlgBtn('Try again') && await sinceWaits(wi2) && h.rounds.currentView()?.expect === 'Pilot Seven' && (await outcomeText()) === 'Pick Pilot Seven');
        check('UI-wz-r1m1-single-no-next', J(await texts('.scrim .dlg-f .lbl')) === J([]), J(await texts('.scrim .dlg-f .lbl')));
        const wi3 = fake.waits().length - 1;
        fake.finishWait(fake.waits()[0], { code: 'timeout' });
        check('UI-wz-i2-timeout', await until(8_000, async () => (await outcomeText()) === 'Timed out') && J(await btns()) === J(['Cancel', 'Skip', 'Sign in again']));
        check('UI-wz-i2-again-same-character', await dlgBtn('Sign in again') && await sinceWaits(wi3) && h.rounds.currentView()?.expect === 'Pilot Seven');
        fix(7);
        fake.finishWait(fake.waits()[0], { character: { id: CID(7) } });
        check('UI-wz-i2-no-chain', await until(8_000, async () => (await outcomeText()) === 'Result' && (await lead()) === '1 re-authorised.') && fake.waits().length === 0 && h.rounds.currentView() === null && pendingNames().join() === 'Pilot Five', await lead());
        await dlgBtn('Done');
        await dlgGone();
        await click(h, '.rail .ri.host[title="Home"]');

        // Skip on a stopped screen skips the head item and the queue goes on; the waiting screen names the next character
        await reset([...SEVEN.slice(0, 4), SEVEN[4], SEVEN[5], SEVEN[6]]);
        const q0 = h.vault.reauthCount();
        const first0 = pendingNames()[0], second0 = pendingNames()[1];
        const wi4 = fake.waits().length;
        check('UI-wz-i4-open', q0 === 2 && await click(h, '.top .st .sti[data-row="vault.reauth"]') && await sinceWaits(wi4) && await until(8_000, async () => (await outcomeText()) === `Pick ${first0}`));
        const idx0 = Number(/(\d+) of/.exec(await hdr())?.[1]);
        check('UI-wz-m1-next', J(await texts('.scrim .dlg-f .lbl')) === J([`Next: ${second0}`]), J(await texts('.scrim .dlg-f .lbl')));
        fake.finishWait(fake.waits()[0], { code: 'timeout' });
        check('UI-wz-i4-timeout-screen', await until(8_000, async () => (await outcomeText()) === 'Timed out'));
        // r1-m5: the click is answered at once, while the host is still starting the next round (the sign-in start is held)
        fake.hang.add('vault.beginAdd');
        const skipBtn = (): Promise<string> => q<string>(`(() => { const b = [...document.querySelectorAll('.scrim .dlg-f .btn')].find(x => x.textContent.trim() === 'Skip'); return b ? (b.classList.contains('dis') ? 'dis' : 'on') : 'none'; })()`);
        const clickedSkip = await dlgBtn('Skip');
        check('UI-wz-r1m5-skip-shown-at-once', clickedSkip && await until(3_000, async () => (await skipBtn()) === 'dis' && (await lead()) === 'Skipping this character.') && queueSig().includes('skipped'), `${await skipBtn()} ${await lead()}`);
        fake.hang.delete('vault.beginAdd');
        fake.release();
        check('UI-wz-i4-skip-goes-on', clickedSkip && await until(8_000, async () => (await outcomeText()) === `Pick ${second0}`) && Number(/(\d+) of/.exec(await hdr())?.[1]) === idx0 + 1
          && h.vault.queue().some(i => i.state === 'skipped') && J(await texts('.scrim .dlg-f .lbl')) === J([]), await hdr());
        fake.finishWait(fake.waits()[0], { code: 'wrong_character' });
        check('UI-wz-i4-wrong-screen', await until(8_000, async () => (await outcomeText()) === 'Wrong character'));
        check('UI-wz-i4-skip-last', await dlgBtn('Skip') && await until(8_000, async () => (await outcomeText()) === 'Result') && (await lead()) === 'Nothing re-authorised.' && h.vault.queue().every(i => i.state !== 'pending'), await lead());
        // r1-m3: a re-authorisation asked for while the dialog shows a result is not dropped: the dialog switches to it
        const wm3 = fake.waits().length;
        h.server.emit('wizard.open', { mode: 'reauth', characterId: CID(7) }, 'main');
        check('UI-wz-r1m3-request-on-result', await sinceWaits(wm3) && await until(8_000, async () => (await outcomeText()) === 'Pick Pilot Seven') && h.rounds.currentView()?.expect === 'Pilot Seven' && J(await texts('.scrim .dlg-f .lbl')) === J([]), await outcomeText());
        await dlgBtn('Cancel');
        await dlgGone();

        // "Sign in again" inside a running chain keeps the run: A skipped, B timed out, the retry reopens B as 2 of 3 (not A as 1 of 3)
        await reset(SEVEN.slice(0, 3).map(c => ({ ...c, scopes: std.filter(sc => sc !== LOCATION_SCOPE) })));
        const [nA, nB] = pendingNames();
        const wn1 = fake.waits().length;
        check('UI-wz-n1-open', pendingNames().length === 3 && await click(h, '.top .st .sti[data-row="vault.reauth"]') && await sinceWaits(wn1) && await until(8_000, async () => (await outcomeText()) === `Pick ${nA}`) && (await hdr()) === 'EVE-Cyno host · 1 of 3', await hdr());
        check('UI-wz-n1-skip-a', await dlgBtn('Skip') && await until(8_000, async () => (await outcomeText()) === `Pick ${nB}`) && (await hdr()) === 'EVE-Cyno host · 2 of 3', await hdr());
        fake.finishWait(fake.waits()[0], { code: 'timeout' });
        check('UI-wz-n1-timeout', await until(8_000, async () => (await outcomeText()) === 'Timed out'));
        check('UI-wz-n1-retry-keeps-run', await dlgBtn('Sign in again') && await until(8_000, async () => (await outcomeText()) === `Pick ${nB}`) && (await hdr()) === 'EVE-Cyno host · 2 of 3', await hdr());
        await dlgBtn('Cancel');
        await dlgGone();
        await h.rounds.cancel().catch(() => {});

        // The main page goes away with the dialog up (a reload): the overlay-hide reason is cleared
        emitWiz('add');
        check('UI-wz-i5-up', await until(8_000, dlgUp) && reasonHeld('wizard') === 1);
        wc().reload();
        check('UI-wz-i5-restored', await until(8_000, () => Promise.resolve(reasonHeld('wizard') === 0)));
        check('UI-wz-i5-page-back', await until(15_000, () => loaded(h)) && await until(15_000, () => booted(h)) && !(await exists('.scrim')));

        // A request made while the page is still loading is delivered once it has loaded
        await reset([...SEVEN]);
        wc().reload();
        await sleep(30);
        h.status.run('vault.reauth');
        check('UI-wz-m14-pending-delivered', await until(15_000, () => dlgUp()) && ((await outcomeText()).startsWith('Pick Pilot ') || (await outcomeText()) === 'Opening the browser'), await outcomeText());
        await dlgBtn('Cancel');
        await dlgGone();
        // Below the fatigue threshold: a real grant that queues two characters does not show the screen
        {
          await reset([SEVEN[0], SEVEN[1]]);
          const tid = 'dev.evecyno.test.r24two';
          const tdir = copyPlugin(FIXTURE, tid);
          const tmf = path.join(tdir, 'plugin.json');
          const tj = JSON.parse(fs.readFileSync(tmf, 'utf8')) as Record<string, unknown>;
          tj.id = tid; tj.name = 'Fleet Helper Two'; tj.permissions = { characters: 'all', esi: ['esi-mail.read_mail.v1'] }; delete tj.background;
          fs.writeFileSync(tmf, JSON.stringify(tj, null, 2));
          const tAdded = host.registry.addPluginDir(tdir).ok;
          await ensureGrant(host.grants, new ScriptedPrompter([{ decision: 'allow' }]), host.registry.manifestOf(tid)!, {});
          const tCause = await until(8_000, () => Promise.resolve(h.charactersModel.view().vault.queue.cause?.plugin === 'Fleet Helper Two'));
          check('UI-wz-r24-two-queue', tAdded && tCause && h.charactersModel.view().vault.queue.cause!.added === 2 && h.vault.bundle() === 'standard', String(h.charactersModel.view().vault.queue.cause?.added));
          const wt = fake.waits().length;
          await click(h, '.top .st .sti[data-row="vault.reauth"]');
          check('UI-wz-r24-two', await sinceWaits(wt) && await until(8_000, async () => (await outcomeText()).startsWith('Pick Pilot ')) && !(await exists('.scrim .pbox')), await outcomeText());
          await dlgBtn('Cancel');
          await dlgGone();
          host.grants.revoke(tid);
          await reset([...SEVEN]);
        }
        // The busy branch: a start made elsewhere is open when the page's Sign in arrives; the page shows that round
        {
          emitWiz('add');
          await until(8_000, dlgUp);
          const onSignIn = await until(3_000, async () => (await outcomeText()) === 'Sign in');
          const busySeen: string[] = [];
          const viaPage = h.rounds.startAdd;
          h.rounds.startAdd = () => viaPage().catch((e: { code?: string }) => { busySeen.push(String(e.code)); throw e; });
          const wbz = fake.waits().length;
          const ext = origStart();
          const clicked = await dlgBtn('Sign in');
          await ext;
          check('UI-wz-busy-branch', onSignIn && clicked && await sinceWaits(wbz) && await until(8_000, async () => (await outcomeText()) === 'Waiting for the browser') && busySeen.join() === 'busy', `${busySeen.join()} ${await outcomeText()}`);
          h.rounds.startAdd = viaPage;
          await dlgBtn('Cancel');
          await dlgGone();
        }
        // A double Enter on "Try again" does not hit the Cancel of the starting screen that follows
        {
          fake.beginAdd = () => { throw Object.assign(new Error('x'), { code: 'port_busy' }); };
          emitWiz('add');
          await until(8_000, dlgUp);
          await until(3_000, async () => (await outcomeText()) === 'Sign in');
          await dlgBtn('Sign in');
          const onErr = await until(8_000, async () => (await outcomeText()) === 'The sign-in port is busy');
          fake.beginAdd = timedBegin;
          fake.hang.add('vault.beginAdd');
          wc().focus();
          const key = (): void => { wc().sendInputEvent({ type: 'keyDown', keyCode: 'Return' }); wc().sendInputEvent({ type: 'keyUp', keyCode: 'Return' }); };
          key();
          await sleep(60);
          key();
          await sleep(200);
          check('UI-wz-m7-double-enter', onErr && (await dlgUp()) && (await outcomeText()) === 'Opening the browser', await outcomeText());
          fake.hang.delete('vault.beginAdd');
          fake.release();
          check('UI-wz-m7-then-round', await until(8_000, async () => (await outcomeText()) === 'Waiting for the browser'));
          await dlgBtn('Cancel');
          await dlgGone();
        }
        // the palette rows open the dialog
        const paletteRow = async (row: string, prefix = false): Promise<boolean> => {
          wc().focus();
          wc().sendInputEvent({ type: 'keyDown', keyCode: 'k', modifiers: ['control'] });
          wc().sendInputEvent({ type: 'keyUp', keyCode: 'k', modifiers: ['control'] });
          if (!(await until(3_000, () => exists('.pal')))) return false;
          const match = `(e => e.querySelector('b')?.textContent ${prefix ? `?.startsWith(${J(row)})` : `=== ${J(row)}`})`;
          if (!(await until(3_000, async () => q<boolean>(`[...document.querySelectorAll('.pal .pr')].some(${match})`)))) return false;
          return q<boolean>(`(() => { const r = [...document.querySelectorAll('.pal .pr')].find(${match}); if (!r) return false; r.click(); return true; })()`);
        };
        check('UI-wz-palette-add', await paletteRow('Add characters') && await until(8_000, async () => (await dlgUp()) && (await outcomeText()) === 'Sign in'));
        await dlgBtn('Cancel');
        await dlgGone();
        const wi6 = fake.waits().length;
        check('UI-wz-palette-reauth', await paletteRow('Re-authorise ', true) && await sinceWaits(wi6) && await until(8_000, async () => (await outcomeText()).startsWith('Pick Pilot ')));
        await dlgBtn('Cancel');
        await dlgGone();
        fake.vaultFull = [];
        await h.vault.init();
        await h.vault.ensureScopes();
        fake.vaultFull = [...SEVEN];
      }
      // A pinned overview window that overlaps the main window drops its pin while the dialog is up (the dialog is never under it)
      {
        void h.overview.open();
        const ovw = (): Electron.BaseWindow | undefined => h.overview.window();
        const upOv = await until(15_000, () => Promise.resolve(h.overview.isOpen() && !!ovw()));
        await until(10_000, () => Promise.resolve(h.overview.boundsOf() !== undefined));
        const mb = h.main()!.getBounds();
        ovw()?.setBounds({ x: mb.x + 40, y: mb.y + 40, width: 500, height: 400 });
        ovw()?.setAlwaysOnTop(true, 'screen-saver');
        await until(5_000, () => Promise.resolve(h.overview.pinned()));
        emitWiz('add');
        const pinnedBefore = h.overview.pinned();
        const dropped = await until(8_000, async () => (await dlgUp()) && ovw()?.isAlwaysOnTop() === false);
        const hiddenOvl = await until(3_000, () => Promise.resolve(!ovVisible()));
        // r1-m4: the main window is closed with the dialog up: the overlays and the overview window's pin come back
        h.main()!.close();
        check('UI-wz-over-pinned-overview', upOv && dropped && await until(5_000, () => Promise.resolve(ovw()?.isAlwaysOnTop() === true && h.overview.pinned())), `${upOv} ${dropped} pinned=${pinnedBefore} ov=${J(h.overview.boundsOf())} main=${J(h.mainWindow.boundsOf())}`);
        check('UI-wz-r1m4-close-main-restores', hiddenOvl && await until(8_000, () => Promise.resolve(h.main() === undefined)) && await until(5_000, () => Promise.resolve(reasonHeld('wizard') === 0 && ovVisible())), `${hiddenOvl} ${reasonHeld('wizard')} ${ovVisible()}`);
        await h.openMain();
        check('UI-wz-r1m4-page-back', await until(15_000, () => Promise.resolve(loaded(h))) && await until(15_000, () => booted(h)) && !(await exists('.scrim')) && !h.layer.isRaised('main'));
        h.overview.close();
        await until(8_000, () => Promise.resolve(!h.overview.isOpen()));
      }
      ovm.closeAll(ovPid);
      host.grants.revoke(ovPid);
      ovm.hideAll = hideAll;
      ovm.restoreAll = restoreAll;
      h.rounds.startAdd = origStart;
      fake.beginAdd = baseBegin;
    }

    check('UI-no-name-in-console', leaks().length === 0, leaks().join(' | '));
  } catch (e) { check('UI-characters-run', false, String((e as Error)?.stack ?? e).slice(0, 400)); }
  clearTimeout(timer);
  if (failed.length > 0) return done(false, failed.join(', '));
  done(true); // prints TEST_PASS
}

// ---- ui-themes: theme packages through the host calls, the served stylesheet and attributes, every page and window following a switch ----

type CallReply = { ok: true; r: unknown } | { ok: false; code: string; message: string };
const LIGHT_ID = 'dev.evecyno.test.light';
const LIGHT_KEY = `pkg:${LIGHT_ID}/day`;
const LIGHT_BG = '#dce0e8'; // the fixture's --c-window
const CYNO_BG = '#030507';

export async function runUiThemesTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 240_000);
  // No host page (found by its URL) may log a CSP refusal or a themes.css message.
  let consoleBad: string[] = [];
  app.on('web-contents-created', (_e, wc) => {
    wc.on('console-message', (ev: unknown) => {
      if (!wc.getURL().startsWith('eve-host://app/')) return;
      const m = String((ev as { message?: unknown }).message ?? '');
      if (m.includes('themes.css') || m.includes('Content Security Policy')) consoleBad.push(m.slice(0, 160));
    });
  });
  try {
    const FIX = path.join(__dirname, '..', 'test', 'fixtures', 'themes');
    const userData = app.getPath('userData');
    const themesDir = path.join(userData, 'themes');
    fs.rmSync(themesDir, { recursive: true, force: true });
    fs.rmSync(path.join(userData, 'appearance.json'), { force: true });
    clearWindowSpots();
    // A second valid package, cloned from the light fixture under another id.
    const tmp = mkTemp('evecyno-ui-thm-');
    const light2Id = 'dev.evecyno.test.light2';
    const light2 = path.join(tmp, 'light2');
    fs.mkdirSync(light2);
    const lj = JSON.parse(fs.readFileSync(path.join(FIX, LIGHT_ID, 'theme.json'), 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(path.join(light2, 'theme.json'), JSON.stringify({ ...lj, id: light2Id }));
    fs.copyFileSync(path.join(FIX, LIGHT_ID, 'LICENSE'), path.join(light2, 'LICENSE'));
    const lightFile = path.join(FIX, LIGHT_ID, 'theme.json');
    const light2File = path.join(light2, 'theme.json');

    const pid = 'dev.evecyno.test.ui';
    const dst = copyPlugin(FIXTURE, pid);
    const dst2 = copyPlugin(FIXTURE2, 'dev.evecyno.test.ui2');
    let nextPick: () => Promise<string | null> = async () => null;
    const h = await start({ hidden: false, dirs: [path.dirname(dst), path.dirname(dst2)], prompter: allowAll(), themeFile: () => nextPick() });
    const host = h.host;
    check('UI-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    const main = h.main()!;
    const mainWc = () => h.mainWindow.hostView()!.webContents;
    const popWc = () => h.popouts.hostView(pid)?.webContents;
    const toastWc = () => h.toasts.open()[0]?.view.webContents;
    const ovWc = () => h.overview.hostView()?.webContents;
    const js = <T>(wc: WebContents | undefined, code: string): Promise<T> => (wc ? wc.executeJavaScript(code) as Promise<T> : Promise.reject(new Error('no page')));
    const attr = (wc: WebContents | undefined, name: string) => js<string | null>(wc, `document.documentElement.getAttribute(${JSON.stringify(name)})`).catch(() => 'ERR');
    const linkHref = (wc: WebContents | undefined) => js<string | null>(wc, `document.querySelector('link[href^="themes.css"]')?.getAttribute('href') ?? null`).catch(() => 'ERR');
    const windowVar = (wc: WebContents | undefined) => js<string>(wc, `getComputedStyle(document.documentElement).getPropertyValue('--c-window').trim()`).catch(() => 'ERR');
    const pageBooted = async (wc: WebContents | undefined) => { try { return (await js<string | undefined>(wc, 'document.body.dataset.booted')) === 'true'; } catch { return false; } };
    const callOn = (wc: WebContents | undefined, method: string, params: unknown = {}) => js<CallReply>(wc,
      `window.evecyno.call(${JSON.stringify(method)}, ${JSON.stringify(params)}).then(r => ({ ok: true, r }), e => ({ ok: false, code: e && e.code, message: e && e.message }))`);
    /** A real click first (a trusted input event gives the page its user activation), then the call. */
    const gestureCall = async (method: string, params: unknown = {}): Promise<CallReply> => {
      const wc = mainWc();
      await js(wc, `(() => { const d = document.createElement('div'); d.id = '__gesture'; d.style.cssText = 'position:fixed;inset:0;z-index:2147483647'; document.body.appendChild(d); })()`);
      wc.sendInputEvent({ type: 'mouseDown', x: 50, y: 50, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x: 50, y: 50, button: 'left', clickCount: 1 });
      await sleep(150);
      try { return await callOn(wc, method, params); } finally { await js(wc, `document.getElementById('__gesture')?.remove()`).catch(() => {}); }
    };
    const okResult = (r: CallReply): string | undefined => (r.ok ? (r.r as { result?: string }).result : undefined);
    const bg = (w: { getBackgroundColor(): string } | undefined) => w?.getBackgroundColor().toLowerCase();
    const popUp = () => { const wc = popWc(); return !!wc && !wc.isLoading() && wc.getURL().startsWith('eve-host://app/popout.html'); };
    const popReady = async () => await until(10_000, popUp) && await until(10_000, () => pageBooted(popWc()));
    const pagesTheme = async (key: string, wcs: (WebContents | undefined)[]) => (await Promise.all(wcs.map(w => attr(w, 'data-theme')))).every(v => v === key);

    // The fixture plugin supplies the pop-out.
    await host.registry.activate(pid);
    check('UI-ready', await until(10_000, () => host.isReady(pid)));
    await h.popouts.open(pid);
    check('UI-thm-popout-up', await popReady());

    // UI-thm-default-cyno: a fresh profile.
    check('UI-thm-default-cyno', await attr(mainWc(), 'data-theme') === 'cyno' && await attr(mainWc(), 'data-density') === 'normal' && await attr(mainWc(), 'data-accent') === null
      && bg(main) === CYNO_BG && nativeTheme.themeSource === 'dark', `${await attr(mainWc(), 'data-theme')} ${bg(main)} ${nativeTheme.themeSource}`);
    check('UI-thm-rev-injected', await attr(mainWc(), 'data-css-rev') === String(h.appearance.css().rev) && await linkHref(mainWc()) === 'themes.css');

    // UI-thm-first-event-css: the first change after load is a package add, then a switch. The pages hold the new sheet and its values within 1 s.
    const rev0 = h.appearance.css().rev;
    nextPick = async () => lightFile;
    const added = await gestureCall('appearance.addFile');
    check('UI-thm-add-first', okResult(added) === 'added', JSON.stringify(added));
    const rev1 = h.appearance.css().rev;
    check('UI-thm-css-rev-bumped', rev1 !== rev0);
    const sw = await callOn(mainWc(), 'appearance.set', { theme: LIGHT_KEY });
    check('UI-thm-first-event-set', sw.ok);
    const first = async (wc: WebContents | undefined) => await linkHref(wc) === `themes.css?v=${rev1}` && await windowVar(wc) === LIGHT_BG && await attr(wc, 'data-theme') === LIGHT_KEY;
    check('UI-thm-first-event-css', await until(1_000, async () => await first(mainWc()) && await first(popWc())),
      `${await linkHref(mainWc())} ${await windowVar(mainWc())} / ${await linkHref(popWc())} ${await windowVar(popWc())}`);
    check('UI-thm-css-rev-live', await linkHref(mainWc()) === `themes.css?v=${rev1}` && await linkHref(popWc()) === `themes.css?v=${rev1}`);

    // UI-thm-no-stale-revert: a stylesheet-changing call (add) and a switch within 200 ms. The pages show the switch target at 1.0 s and at 2.0 s.
    nextPick = async () => light2File;
    const add2 = await gestureCall('appearance.addFile');
    const t0 = Date.now(); // the first call has returned: the switch follows within 200 ms, samples are taken 1.0 s and 2.0 s after t0
    const sw2 = await callOn(mainWc(), 'appearance.set', { theme: 'cyno' });
    check('UI-thm-no-stale-revert-calls', okResult(add2) === 'added' && sw2.ok && Date.now() - t0 < 200, `${Date.now() - t0} ms ${JSON.stringify([add2, sw2])}`);
    const rev2 = h.appearance.css().rev;
    const sample = async () => ({ m: [await attr(mainWc(), 'data-theme'), await attr(mainWc(), 'data-accent')], p: [await attr(popWc(), 'data-theme'), await attr(popWc(), 'data-accent')] });
    await sleep(Math.max(0, 1_000 - (Date.now() - t0)));
    const s1 = await sample();
    await sleep(Math.max(0, 2_000 - (Date.now() - t0)));
    const s2 = await sample();
    const target = JSON.stringify({ m: ['cyno', null], p: ['cyno', null] });
    check('UI-thm-no-stale-revert', JSON.stringify(s1) === target && JSON.stringify(s2) === target, JSON.stringify([s1, s2]));
    check('UI-thm-css-rev-live-2', rev2 !== rev1 && await linkHref(mainWc()) === `themes.css?v=${rev2}` && await linkHref(popWc()) === `themes.css?v=${rev2}`);

    // UI-thm-set-applies: main window, a pop-out, an overview window and a toast are open; a pure switch repaints all of them within 1 s.
    h.toasts.setSnapshot(async () => null);
    host.notifications.post({ kind: 'host' }, { title: 'Theme check' });
    await until(8_000, async () => { const t = h.toasts.open()[0]; return !!t && t.shown && await pageBooted(t.view.webContents); });
    await h.overview.open();
    await until(10_000, async () => { const wc = ovWc(); return !!wc && !wc.isLoading() && wc.getURL().startsWith('eve-host://app/characters.html') && await pageBooted(wc); });
    const wcs = () => [mainWc(), popWc(), toastWc(), ovWc()];
    const before = await Promise.all(wcs().map(linkHref));
    const rev3 = h.appearance.css().rev;
    const sw3 = await callOn(mainWc(), 'appearance.set', { theme: LIGHT_KEY });
    check('UI-thm-set-calls', sw3.ok && wcs().every(w => !!w));
    const wins = () => [main, h.popouts.window(pid), h.toasts.open()[0]?.win, h.overview.window()];
    const applied = async () => {
      const now = await Promise.all(wcs().map(linkHref));
      const linksOk = now.every((v, i) => v === `themes.css?v=${rev3}` || v === before[i]);
      return await pagesTheme(LIGHT_KEY, wcs()) && linksOk && wins().every(w => bg(w) === LIGHT_BG) && nativeTheme.themeSource === 'light';
    };
    check('UI-thm-sheet-loaded', (await Promise.all(wcs().map(w => js<boolean>(w, `document.querySelector('link[href^="themes.css"]')?.sheet != null`).catch(() => false)))).every(Boolean));
    check('UI-thm-set-applies', await until(1_000, applied), JSON.stringify([await Promise.all(wcs().map(w => attr(w, 'data-theme'))), wins().map(bg), nativeTheme.themeSource]));

    // UI-thm-served-attrs / UI-thm-css-served: the host serves what the service holds.
    {
      const page = await session.defaultSession.fetch('eve-host://app/index.html');
      const tag = /<html[^>]*>/i.exec(await page.text())?.[0] ?? '';
      check('UI-thm-served-attrs', tag.includes(`data-theme="${LIGHT_KEY}"`) && tag.includes('data-density="normal"'), tag.slice(0, 200));
      // The rail choice goes out next to the theme (main.ts's getter): absent while closed, on the next request once the main window opens it
      const htmlTag = async () => /<html[^>]*>/i.exec(await (await session.defaultSession.fetch('eve-host://app/index.html')).text())?.[0] ?? '';
      const railOn = await callOn(mainWc(), 'home.rail', { open: true });
      const tagOn = await htmlTag();
      const railOff = await callOn(mainWc(), 'home.rail', { open: false });
      const tagOff = await htmlTag();
      check('UI-rail-served-attr', !tag.includes('data-rail') && railOn.ok && tagOn.includes('data-rail="open"') && tagOn.includes(`data-theme="${LIGHT_KEY}"`)
        && railOff.ok && !tagOff.includes('data-rail') && !h.host.prefs.railOpen(), `${tagOn} ${tagOff}`.slice(0, 400));
      const css = await session.defaultSession.fetch('eve-host://app/themes.css');
      const body = await css.text();
      check('UI-thm-css-served', (css.headers.get('content-type') ?? '').startsWith('text/css') && css.headers.get('content-security-policy') === HOST_CSP
        && body.includes(`[data-theme="${LIGHT_KEY}"]`), `${css.headers.get('content-type')} ${body.length}`);
    }

    // UI-thm-new-window-no-flash: a new pop-out's window has the light colour before it is shown.
    h.popouts.close(pid);
    await until(5_000, () => !h.popouts.isOpen(pid));
    {
      const known = new Set(BaseWindow.getAllWindows().map(w => w.id));
      const opening = h.popouts.open(pid);
      let seen: { visible: boolean; color: string | undefined } | undefined;
      for (const t = Date.now(); !seen && Date.now() - t < 5_000;) {
        const w = BaseWindow.getAllWindows().find(x => !known.has(x.id) && x.getTitle().startsWith('EVE-Cyno - '));
        if (w) seen = { visible: w.isVisible(), color: bg(w) }; else await new Promise<void>(r => setImmediate(r));
      }
      await opening;
      check('UI-thm-new-window-no-flash', !!seen && !seen.visible && seen.color === LIGHT_BG, JSON.stringify(seen));
      await popReady();
    }

    // The view and the licence.
    {
      const v = await callOn(mainWc(), 'appearance.view');
      const view = v.ok ? v.r as { theme: string; chosen: string; fallback: boolean; densityAvailable: boolean; themes: { key: string; packageId: string | null }[];
        packages: { id: string; source: string; themes: number; license: string | null; hasLicenseText: boolean }[]; offers: { id: string }[]; readOnly: boolean } : undefined;
      const pkg = view?.packages.find(p => p.id === LIGHT_ID);
      check('UI-thm-view', !!view && view.theme === LIGHT_KEY && view.chosen === LIGHT_KEY && !view.fallback && !view.densityAvailable && !view.readOnly
        && view.themes[0].key === 'cyno' && view.themes.some(t => t.key === LIGHT_KEY && t.packageId === LIGHT_ID)
        && pkg?.source === 'added' && pkg.themes === 1 && pkg.license === 'MIT' && pkg.hasLicenseText
        && view.offers.some(o => o.id === 'dev.evecyno.theme.catppuccin'), JSON.stringify(view)?.slice(0, 300));
      const lic = await callOn(mainWc(), 'appearance.license', { id: LIGHT_ID });
      check('UI-thm-license', lic.ok && (lic.r as { spdx: string | null }).spdx === 'MIT' && String((lic.r as { text: string | null }).text).includes('MIT License'));
      const unk = await callOn(mainWc(), 'appearance.license', { id: 'dev.example.nope' });
      const non = await callOn(mainWc(), 'appearance.license', { id: 7 });
      check('UI-thm-license-ids', !unk.ok && unk.code === 'not_found' && !non.ok && non.code === 'bad_params');
    }

    // Adding: the gesture, a refused package, a linked licence, one picker at a time. A reloaded page has no user activation.
    mainWc().reloadIgnoringCache();
    await sleep(300);
    check('UI-thm-reloaded', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    await h.appearance.remove(light2Id);
    nextPick = async () => light2File;
    const noGesture = await callOn(mainWc(), 'appearance.addFile');
    const withGesture = await gestureCall('appearance.addFile');
    check('UI-thm-add-gesture', !noGesture.ok && noGesture.code === 'not_permitted' && okResult(withGesture) === 'added', JSON.stringify([noGesture, withGesture]));

    const listing = () => fs.readdirSync(themesDir).sort().join(',');
    {
      const listed = listing();
      nextPick = async () => path.join(FIX, 'dev.evecyno.test.badsyntax', 'theme.json');
      const r = await gestureCall('appearance.addFile');
      check('UI-thm-add-invalid', !r.ok && r.code === 'bad_params' && r.message.includes('themes[0].roles.--c-fg') && listing() === listed, JSON.stringify(r));
    }
    if (process.platform !== 'win32') {
      const dir = path.join(tmp, 'linked');
      fs.mkdirSync(dir);
      fs.copyFileSync(lightFile, path.join(dir, 'theme.json'));
      fs.writeFileSync(path.join(tmp, 'elsewhere.txt'), 'x');
      fs.symlinkSync(path.join(tmp, 'elsewhere.txt'), path.join(dir, 'LICENSE'));
      const listed = listing();
      nextPick = async () => path.join(dir, 'theme.json');
      const r = await gestureCall('appearance.addFile');
      check('UI-thm-add-symlink', !r.ok && r.code === 'bad_params' && r.message.includes('LICENSE: not a readable regular file') && listing() === listed, JSON.stringify(r));
    }
    {
      let release: (v: string | null) => void = () => {};
      let waiting = false;
      nextPick = () => new Promise<string | null>(r => { release = r; waiting = true; });
      const firstCall = gestureCall('appearance.addFile');
      await until(3_000, () => waiting);
      const second = await gestureCall('appearance.addFile');
      release(null);
      const settled = await firstCall;
      check('UI-thm-add-busy', !second.ok && second.code === 'busy' && okResult(settled) === 'cancelled', JSON.stringify([second, settled]));
    }

    // UI-thm-remove-active: removing the active package sends every page back to Cyno at once.
    {
      const r = await callOn(mainWc(), 'appearance.remove', { id: LIGHT_ID });
      const gone = async () => await pagesTheme('cyno', [mainWc(), popWc(), ovWc()]) && bg(main) === CYNO_BG && bg(h.popouts.window(pid)) === CYNO_BG && bg(h.overview.window()) === CYNO_BG && nativeTheme.themeSource === 'dark';
      const v = await callOn(mainWc(), 'appearance.view');
      check('UI-thm-remove-active', r.ok && await until(1_000, gone) && v.ok && (v.r as { chosen: string }).chosen === 'cyno', JSON.stringify(r));
    }

    // UI-thm-missing-fallback: the chosen theme's folder is gone at the next start; Cyno applies, the choice is kept, and it comes back with the folder.
    {
      nextPick = async () => lightFile;
      await gestureCall('appearance.addFile');
      await callOn(mainWc(), 'appearance.set', { theme: LIGHT_KEY });
      const restart = async () => {
        await Promise.all([mainWc(), popWc()].map(w => js(w, 'window.__old = 1')));
        h.restartAppearance();
        await sleep(300);
        return await until(15_000, async () => (await Promise.all([mainWc(), popWc()].map(w => js<boolean>(w, 'window.__old === undefined').catch(() => false)))).every(Boolean))
          && await until(10_000, () => booted(h)) && await until(10_000, () => pageBooted(popWc()));
      };
      fs.rmSync(path.join(themesDir, LIGHT_ID), { recursive: true, force: true });
      const up = await restart();
      const v = h.appearance.effective();
      const view = await callOn(mainWc(), 'appearance.view');
      check('UI-thm-missing-fallback', up && v.key === 'cyno' && v.fallback && view.ok && (view.r as { fallback: boolean; chosen: string }).fallback
        && (view.r as { chosen: string }).chosen === LIGHT_KEY && await attr(mainWc(), 'data-theme') === 'cyno' && bg(main) === CYNO_BG);
      fs.cpSync(path.join(FIX, LIGHT_ID), path.join(themesDir, LIGHT_ID), { recursive: true });
      const up2 = await restart();
      check('UI-thm-missing-restored', up2 && h.appearance.effective().key === LIGHT_KEY && !h.appearance.effective().fallback && await attr(mainWc(), 'data-theme') === LIGHT_KEY && bg(main) === LIGHT_BG);
    }

    // The plugin page reads the theme (`theme.get`), hears `theme.changed`, and its `prefers-color-scheme` follows the scheme.
    {
      const scheme = (light: boolean) => host.evalIn(pid, `matchMedia('(prefers-color-scheme: light)').matches === ${light}`);
      const sw = await callOn(mainWc(), 'appearance.set', { theme: 'cyno' });
      const g0 = await host.evalIn(pid, 'eveCyno.theme.get()') as { id: string; scheme: string; colors: Record<string, string>; fonts: Record<string, string> } | undefined;
      check('API-theme-get', sw.ok && g0?.id === 'cyno' && g0.scheme === 'dark' && g0.colors.background === '#06080c' && g0.colors.text === '#e8eef7' && g0.colors.own === '#ff8c3d'
        && !('accent' in g0.colors) && Object.keys(g0.colors).length === 12 && g0.fonts.display.includes('Space Grotesk'), JSON.stringify(g0)?.slice(0, 200));
      check('UI-thm-plugin-scheme-dark', await until(3_000, async () => (await scheme(false)) === true));
      await host.evalIn(pid, 'window.__thm = []; eveCyno.theme.onChanged(t => window.__thm.push(t)); true');
      const t0 = Date.now();
      const sw2 = await callOn(mainWc(), 'appearance.set', { theme: LIGHT_KEY });
      const heard = await until(1_000, async () => ((await host.evalIn(pid, 'window.__thm.length')) as number) >= 1);
      const ev = await host.evalIn(pid, 'window.__thm[0]') as { id: string; scheme: string; colors: Record<string, string> } | undefined;
      check('API-theme-changed', sw2.ok && heard && Date.now() - t0 < 1_500 && ev?.scheme === 'light' && ev.id === LIGHT_KEY && ev.colors.background === h.appearance.pluginInfo('c-intel').colors.background
        && ev.colors.own === h.appearance.pluginInfo('c-intel').colors.own, JSON.stringify(ev)?.slice(0, 200));
      check('UI-thm-plugin-scheme', await until(3_000, async () => (await scheme(true)) === true));
      const g1 = await host.evalIn(pid, 'eveCyno.theme.get()') as { id: string } | undefined;
      check('API-theme-get-follows', g1?.id === LIGHT_KEY);
      await callOn(mainWc(), 'appearance.set', { theme: 'cyno' });
      check('UI-thm-plugin-scheme-back', await until(3_000, async () => (await scheme(false)) === true));

      // `own` is the plugin's own palette colour, on both paths. dev.evecyno.test.ui2 has no `color`, so its class comes from its id (c-ai, violet);
      // the first fixture is c-intel (orange), which is also the fallback class, so only a second class can tell the two apart.
      const pid2 = 'dev.evecyno.test.ui2';
      await host.registry.activate(pid2);
      check('UI-thm-second-ready', await until(10_000, () => host.isReady(pid2)));
      const own = (id: string, _theme: 'cyno' | 'light') => host.evalIn(id, 'eveCyno.theme.get().then(t => t.colors.own)') as Promise<string>;
      const [o1, o2] = [await own(pid, 'cyno'), await own(pid2, 'cyno')];
      check('API-theme-get-own-per-plugin', o1 === h.appearance.pluginInfo('c-intel').colors.own && o2 === h.appearance.pluginInfo('c-ai').colors.own && o1 !== o2 && o2 === '#bc98f9', `${o1} ${o2}`);
      for (const id of [pid, pid2]) await host.evalIn(id, 'window.__thm = []; eveCyno.theme.onChanged(t => window.__thm.push(t)); true');
      await callOn(mainWc(), 'appearance.set', { theme: LIGHT_KEY });
      const heard2 = await until(1_000, async () => (await Promise.all([pid, pid2].map(id => host.evalIn(id, 'window.__thm.length') as Promise<number>))).every(n => n >= 1));
      const ev1 = await host.evalIn(pid, 'window.__thm[0].colors.own') as string;
      const ev2 = await host.evalIn(pid2, 'window.__thm[0].colors.own') as string;
      check('API-theme-changed-own-per-plugin', heard2 && ev1 === h.appearance.pluginInfo('c-intel').colors.own && ev2 === h.appearance.pluginInfo('c-ai').colors.own && ev1 !== ev2
        && ev2 === await own(pid2, 'light'), `${ev1} ${ev2}`);
      // a change that leaves every plugin's theme as it was (a bundled package turned on) sends no theme.changed
      for (const id of [pid, pid2]) await host.evalIn(id, 'window.__thm.length = 0; true');
      const add = await callOn(mainWc(), 'appearance.addBundled', { id: 'dev.evecyno.theme.catppuccin' });
      await sleep(600);
      const counts = await Promise.all([pid, pid2].map(id => host.evalIn(id, 'window.__thm.length') as Promise<number>));
      check('API-theme-unchanged-sends-nothing', add.ok && counts.every(n => n === 0), JSON.stringify([add.ok, counts]));
      await callOn(mainWc(), 'appearance.remove', { id: 'dev.evecyno.theme.catppuccin' });
      await callOn(mainWc(), 'appearance.set', { theme: 'cyno' });
    }

    // UI-thm-bad-params and UI-thm-main-only.
    {
      const code = async (m: string, p: unknown, wc: WebContents | undefined = mainWc()) => { const r = await callOn(wc, m, p); return r.ok ? 'ok' : r.code; };
      const bad = [await code('appearance.set', { theme: 'pkg:../x' }), await code('appearance.set', { fonts: { display: 'comic' } }), await code('appearance.remove', {})];
      const nf = [await code('appearance.set', { theme: 'pkg:dev.example.nope/x' }), await code('appearance.set', { accent: 'nope' })];
      check('UI-thm-bad-params', bad.every(c => c === 'bad_params') && nf.every(c => c === 'not_found'), JSON.stringify([bad, nf]));
      const before = h.appearance.effective().key;
      const fromPop = await code('appearance.set', { theme: 'cyno' }, popWc());
      check('UI-thm-main-only', fromPop === 'not_permitted' && h.appearance.effective().key === before, fromPop);
    }

    // UI-thm-nested-foreign-accent: a Latte preview (with an accent) nested in a Mocha page keeps Latte's values, not Mocha's variant values.
    {
      const CAT = 'dev.evecyno.theme.catppuccin';
      const add = await callOn(mainWc(), 'appearance.addBundled', { id: CAT });
      const sw = await callOn(mainWc(), 'appearance.set', { theme: `pkg:${CAT}/mocha`, accent: 'mauve' });
      const mochaUp = add.ok && sw.ok && await until(2_000, async () => await attr(mainWc(), 'data-theme') === `pkg:${CAT}/mocha` && await js<boolean>(mainWc(), `document.querySelector('link[href^="themes.css"]')?.sheet != null`).catch(() => false));
      const ice = (sel: string) => js<string>(mainWc(), `(() => { const d = document.createElement('div'); d.id = '__nest'; d.setAttribute('data-theme', ${JSON.stringify(`pkg:${CAT}/latte`)}); d.setAttribute('data-accent', 'mauve');
        document.body.appendChild(d); const s = document.createElement('span'); s.setAttribute('data-accent', 'mauve'); d.appendChild(s);
        const v = getComputedStyle(${sel === 'span' ? 's' : 'd'}).getPropertyValue('--c-ice').trim(); d.remove(); return v; })()`).catch(() => 'ERR');
      const [nested, swatch, outer] = [await ice('div'), await ice('span'), await js<string>(mainWc(), `getComputedStyle(document.documentElement).getPropertyValue('--c-ice').trim()`).catch(() => 'ERR')];
      check('UI-thm-nested-foreign-accent', mochaUp && nested.toLowerCase() === '#8839ef' && swatch.toLowerCase() === '#8839ef' && outer.toLowerCase() === '#cba6f7', JSON.stringify([mochaUp, nested, swatch, outer]));
      await callOn(mainWc(), 'appearance.remove', { id: CAT });
      await callOn(mainWc(), 'appearance.set', { theme: 'cyno' });
    }

    // Settings > Appearance through the real page (UI-app-*).
    await appearancePageChecks({ h, check, fixtures: FIX, themesDir, setPick: f => { nextPick = f; }, pages: () => [mainWc(), popWc(), ovWc()] });
    await motionChecks({ h, check, fixtures: FIX, themesDir, setPick: f => { nextPick = f; }, pages: () => [mainWc(), popWc(), ovWc()] });

    // ---- Light mode across the host windows (Catppuccin Latte) ---------------------------------------------------------------
    {
      const CAT = 'dev.evecyno.theme.catppuccin';
      const LATTE = `pkg:${CAT}/latte`, MOCHA = `pkg:${CAT}/mocha`;
      const toRgb = (hex: string): string => `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
      const cs = (wc: WebContents | undefined, sel: string, prop: string) => js<string>(wc, `getComputedStyle(document.querySelector(${JSON.stringify(sel)}))[${JSON.stringify(prop)}]`).catch(() => 'ERR');
      const scheme = (wc: WebContents | undefined) => js<string>(wc, `getComputedStyle(document.documentElement).colorScheme`).catch(() => 'ERR');
      const SCAN = `(() => { const bad = /^rgba?\\((3, 5, 7|6, 8, 12|11, 15, 23)(,|\\))/; const out = []; for (const e of document.querySelectorAll('*')) { const own = e.closest('[data-theme]'); if (own && own !== document.documentElement) continue; const s = getComputedStyle(e); for (const p of ['color', 'backgroundColor']) if (bad.test(s[p])) out.push(e.tagName.toLowerCase() + '.' + String(e.getAttribute('class') ?? '') + ':' + p); } return out.slice(0, 8); })()`;
      const literals = (wc: WebContents | undefined) => js<string[]>(wc, SCAN).catch(() => ['ERR']);
      if (!h.themes.list().some(p => p.id === CAT)) await h.appearance.addBundled(CAT);
      if (!popWc()) { await h.popouts.open(pid); await popReady(); }
      await h.overview.open();
      await until(10_000, async () => { const wc = ovWc(); return !!wc && !wc.isLoading() && wc.getURL().startsWith('eve-host://app/characters.html') && await pageBooted(wc); });
      await callOn(mainWc(), 'appearance.set', { theme: LATTE });
      await until(3_000, async () => await pagesTheme(LATTE, [mainWc(), popWc(), ovWc()]));
      await sleep(300);

      // UI-lm-main
      const mainRead = [await scheme(mainWc()), await cs(mainWc(), 'body', 'backgroundColor'), await cs(mainWc(), '.tb', 'backgroundColor'), await cs(mainWc(), 'body', 'color')];
      check('UI-lm-main', mainRead[0] === 'light' && mainRead[1] === toRgb('#dce0e8') && mainRead[2] === toRgb('#e6e9ef') && mainRead[3] === toRgb('#4c4f69'), JSON.stringify(mainRead));

      // The no-literal scan reads the computed `color` and `background-color` of every element rendered, with no pointer over anything, on Home, Characters, each Settings page,
      // the pop-out, the overview and a toast, and fails on Cyno's three surface colours wherever they came from (template, script or rule). It does not see `color-mix()` results,
      // borders, shadows, SVG paint, hover or opened states (menus, dialogs, the palette), nor the inside of a nested theme preview in Appearance (which draws another theme on
      // purpose; those elements are skipped). The colour literals of the CSS and of the page templates are guarded statically by PAR-d5-literals in selftest-parity.
      const found: string[] = [];
      const visit = async (sel: string, tag: string): Promise<void> => { if (await click(h, sel)) { await sleep(350); for (const l of await literals(mainWc())) found.push(`${tag} ${l}`); } else found.push(`${tag} (no control)`); };
      await visit('.rail .ri.host[title="Home"]', 'home');
      await visit('.rail .ri.host[title="Characters"]', 'characters');
      await click(h, '.rail .ri.host[title="Settings"]');
      await until(5_000, async () => (await js<boolean>(mainWc(), `!!document.querySelector('.snav')`)));
      for (const pg of await js<string[]>(mainWc(), `[...document.querySelectorAll('.snav .si')].map(s => s.dataset.page)`)) await visit(`.snav .si[data-page="${pg}"], .stabs span[data-page="${pg}"]`, `settings:${pg}`);
      for (const l of await literals(popWc())) found.push(`popout ${l}`);
      for (const l of await literals(ovWc())) found.push(`overview ${l}`);

      // A toast: the native colour, the page colours, the scheme, the scan.
      h.toasts.setSnapshot(async () => null);
      host.notifications.post({ kind: 'host' }, { title: 'Light check', body: 'Latte toast' });
      const toastUp = await until(8_000, async () => { const t = h.toasts.open()[0]; return !!t && t.shown && await pageBooted(t.view.webContents); });
      check('UI-lm-toast-up', toastUp);
      for (const l of await literals(toastWc())) found.push(`toast ${l}`);
      check('UI-lm-no-cyno-literal', found.length === 0, found.slice(0, 6).join(' | '));
      // Positive control: the scan sees a Cyno colour set through the style object (the CSP allows that).
      await js(mainWc(), `(() => { const d = document.createElement('div'); d.id = '__lit'; d.style.backgroundColor = 'rgb(11, 15, 23)'; document.body.appendChild(d); })()`);
      const control = await literals(mainWc());
      await js(mainWc(), `document.getElementById('__lit')?.remove()`).catch(() => {});
      check('UI-lm-no-cyno-literal-control', control.some(x => x.includes('backgroundColor')) && (await literals(mainWc())).length === 0, JSON.stringify(control));
      const LB = '#dce0e8';
      check('UI-lm-native', [main, h.popouts.window(pid), h.toasts.open()[0]?.win, h.overview.window()].every(w => !!w && bg(w) === LB), JSON.stringify([main, h.popouts.window(pid), h.toasts.open()[0]?.win, h.overview.window()].map(bg)));
      // The toast head is accent text, so it reads the text role --c-ice-text (2026-11-09 contrast round), not --c-ice;
      // a probe in the toast resolves the role to the colour the head must have.
      const tcol = await js<{ bg: string; ice: string; iceText: string; th: string; fg: string; title: string }>(toastWc(), `(() => { const v = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim(); const t = document.querySelector('.toast'); const p = document.createElement('span'); p.style.color = 'var(--c-ice-text)'; t.appendChild(p); const iceText = getComputedStyle(p).color; p.remove(); return { bg: getComputedStyle(t).backgroundColor, ice: v('--c-ice'), iceText, th: getComputedStyle(t.querySelector('.th3')).color, fg: v('--c-fg'), title: getComputedStyle(t.querySelector('.bd > b')).color }; })()`).catch(() => null);
      check('UI-lm-toast', !!tcol && tcol.bg === toRgb('#e6e9ef') && !!tcol.iceText && tcol.th === tcol.iceText && tcol.ice.toLowerCase() === '#8839ef' && tcol.title === toRgb(tcol.fg) && tcol.fg.toLowerCase() === '#4c4f69', JSON.stringify(tcol));
      const schemes = await Promise.all([mainWc(), popWc(), toastWc(), ovWc()].map(scheme));
      check('UI-lm-scroll', schemes.every(v => v === 'light'), JSON.stringify(schemes));

      // UI-lm-ring: the sign-in countdown ring of the wizard templates takes its colours from the theme (SVG attributes do not resolve var(); the template sets them as style).
      {
        const ring = await js<{ track: string; arc: string; line: string; ice: string }>(mainWc(), `(() => {
          const probe = v => { const e = document.createElement('i'); e.style.color = 'var(' + v + ')'; document.body.appendChild(e); const c = getComputedStyle(e).color; e.remove(); return c; };
          const host = document.createElement('div'); host.appendChild(document.querySelector('template[data-t="wz-step2"]').content.cloneNode(true)); document.body.appendChild(host);
          const [t, a] = host.querySelectorAll('svg circle'); const r = { track: getComputedStyle(t).stroke, arc: getComputedStyle(a).stroke, line: probe('--c-line'), ice: probe('--c-ice') };
          host.remove(); return r; })()`).catch(() => null);
        check('UI-lm-ring', !!ring && ring.track === ring.line && ring.arc === ring.ice && ring.arc !== 'rgb(74, 214, 245)' && ring.track !== 'rgb(42, 58, 85)', JSON.stringify(ring));
      }

      // Light-mode design items (2026-10-22, Claude Design): each check reads the live computed style under Latte, Mocha and Cyno; Cyno must render as before.
      {
        const onTheme = async (key: string) => { await callOn(mainWc(), 'appearance.set', { theme: key }); return until(3_000, async () => await pagesTheme(key, [mainWc()])); };
        const probe = `const probe = v => { const e = document.createElement('i'); e.style.color = 'var(' + v + ')'; document.body.appendChild(e); const c = getComputedStyle(e).color; e.remove(); return c; };`;
        // UI-lm-stripes: the undrawable-settings slab (pf-undrawable) draws its stripes in --c-frame and --c-stripe-a.
        const stripes = () => js<{ bg: string; frame: string; stripe: string }>(mainWc(), `(() => { ${probe}
          const host = document.createElement('div'); host.appendChild(document.querySelector('template[data-t="pf-undrawable"]').content.cloneNode(true)); document.body.appendChild(host);
          const r = { bg: getComputedStyle(host.querySelector('.slab')).backgroundImage, frame: probe('--c-frame'), stripe: probe('--c-stripe-a') }; host.remove(); return r; })()`).catch(() => null);
        const CYNO_STRIPES = 'repeating-linear-gradient(135deg, rgb(8, 11, 17) 0px, rgb(8, 11, 17) 12px, rgb(10, 14, 21) 12px, rgb(10, 14, 21) 24px)';
        const follows = (s: { bg: string; frame: string; stripe: string } | null) => !!s && s.bg === `repeating-linear-gradient(135deg, ${s.frame} 0px, ${s.frame} 12px, ${s.stripe} 12px, ${s.stripe} 24px)`;
        // UI-lm-scrim: the real command palette (Ctrl+K in the main page; palette.ts clones the template's scrim) dims with --c-scrim-soft.
        const key = (keyCode: string, modifiers: ('control' | 'shift')[] = []) => { const wc = mainWc(); wc.focus(); wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers }); wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers }); };
        const palScrim = async (): Promise<{ scrim: string; role: string } | null> => {
          key('k', ['control']);
          if (!await until(3_000, async () => await js<boolean>(mainWc(), `!!document.querySelector('.pal')`).catch(() => false))) return null;
          const r = await js<{ scrim: string; role: string }>(mainWc(), `(() => { const e = document.createElement('i'); e.style.backgroundColor = 'var(--c-scrim-soft)'; document.body.appendChild(e);
            const role = getComputedStyle(e).backgroundColor; e.remove(); const s = document.querySelector('.pal').previousElementSibling;
            return { scrim: s && s.classList.contains('scrim') ? getComputedStyle(s).backgroundColor : 'no scrim', role }; })()`).catch(() => null);
          key('Escape');
          await until(3_000, async () => await js<boolean>(mainWc(), `!document.querySelector('.pal')`).catch(() => false));
          return r;
        };
        const CYNO_SCRIM = 'rgba(3, 5, 8, 0.55)';
        // UI-lm-focus: a button, a select and a tile reached with the keyboard (Tab, so :focus-visible matches) draw the 2 px --c-focus ring, not
        // Chromium's default ring (outline-style auto) that the host CSS left them before; tiles 3 px off, buttons and selects 2 px off.
        type Ring = { el: string; active: boolean; visible: boolean; style: string; width: string; color: string; offset: string };
        const rings = async (): Promise<{ focus: string; rings: Ring[] } | null> => {
          const made = await js<boolean>(mainWc(), `(() => { const box = document.createElement('div'); box.id = '__fr'; Object.assign(box.style, { position: 'fixed', left: '120px', top: '160px', zIndex: '99', display: 'flex', gap: '14px' });
            const mk = (cls, text) => { const e = document.createElement(cls === 'tile' ? 'div' : 'span'); if (cls) e.className = cls; e.tabIndex = 0; e.textContent = text; box.appendChild(e); return e; };
            mk('', 'start'); mk('btn', 'Save'); mk('sel', 'Figtree').style.width = '120px'; const t = mk('tile', ''); t.style.width = '160px'; t.style.minHeight = '40px';
            document.body.appendChild(box); box.firstChild.focus(); return document.activeElement === box.firstChild; })()`).catch(() => false);
          if (!made) return null;
          const out: Ring[] = [];
          for (const cls of ['btn', 'sel', 'tile']) {
            key('Tab');
            await sleep(80);
            out.push(await js<Ring>(mainWc(), `(() => { const e = document.querySelector('#__fr .${cls}'); const s = getComputedStyle(e);
              return { el: '${cls}', active: document.activeElement === e, visible: e.matches(':focus-visible'), style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor, offset: s.outlineOffset }; })()`));
          }
          const focus = await js<string>(mainWc(), `(() => { ${probe} const f = probe('--c-focus'); document.getElementById('__fr').remove(); return f; })()`).catch(() => 'ERR');
          return { focus, rings: out };
        };
        const ringsOk = (r: { focus: string; rings: Ring[] } | null, want: string) => !!r && r.focus === want && r.rings.length === 3 &&
          r.rings.every(x => x.active && x.visible && x.style === 'solid' && x.width === '2px' && x.color === want && x.offset === (x.el === 'tile' ? '3px' : '2px'));
        const fLatte = await rings();
        check('UI-lm-focus', ringsOk(fLatte, toRgb('#1e66f5')), JSON.stringify(fLatte));
        // UI-lm-focus-all (2026-10-23): Tab reaches a sample of every focusable host control class, in its real container, and each draws
        // the 2 px --c-focus ring (2 px outside; tiles 3 px; rows, tabs, segments and lists 2 px inside); a field (.inp) shows focus as its border in
        // --c-focus, its input drawing none, as the pages build it. Then a real Tab walk through the open pages (main, overview, pop-out): every
        // control it reaches draws the ring, or is a field or the palette's input.
        type Reach = { k: string; visible: boolean; style: string; width: string; color: string; offset: string; inset: boolean; tile: boolean; field: string | null; pal: boolean };
        const INSET_SEL = '.snav .si, .stabs span, .seg2 span, .hr, .ni, .orow, .gh, .dlg-l';
        const reachJs = `(() => { const e = document.activeElement; if (!e || e === document.body || e === document.documentElement) return null; const s = getComputedStyle(e); const f = e.closest('.inp');
          return { k: e.dataset.k || (e.tagName.toLowerCase() + [...e.classList].map(c => '.' + c).join('')), visible: e.matches(':focus-visible'), style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor,
            offset: s.outlineOffset, inset: e.matches(${JSON.stringify(INSET_SEL)}), tile: e.matches('.tile'), field: f ? getComputedStyle(f).borderTopColor : null, pal: !!e.closest('.pi') }; })()`;
        const tabOn = (wc: WebContents) => { wc.focus(); wc.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' }); };
        const ringed = (r: Reach, want: string) => r.pal || (r.field !== null ? r.field === want && r.style === 'none' :
          r.visible && r.style === 'solid' && r.width === '2px' && r.color === want && r.offset === (r.inset ? '-2px' : r.tile ? '3px' : '2px'));
        const SAMPLES = 'chip search ib sti perm av gl ri tile qa btn sel tog row lk lnk acc opt thm card sub si stabs seg2 hr ni orow gh dlg-l inp'.split(' ');
        const sampleWalk = async (): Promise<Reach[] | null> => {
          const made = await js<boolean>(mainWc(), `(() => { const box = document.createElement('div'); box.id = '__fa';
            Object.assign(box.style, { position: 'fixed', left: '80px', top: '90px', right: '80px', zIndex: '99', display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'center', padding: '10px', background: 'var(--c-void)' });
            const el = (tag, cls, k, parent) => { const e = document.createElement(tag); if (cls) e.className = cls; if (k) { e.dataset.k = k; e.tabIndex = 0; e.textContent = k; } (parent || box).appendChild(e); return e; };
            const wrap = (cls, tag) => el(tag || 'div', cls, '', box);
            const top = wrap('top'); for (const c of ['chip', 'search', 'ib', 'sti', 'perm']) el('span', c, c, top);
            const grp = el('span', 'grp', '', top); el('span', 'av', 'av', grp); el('span', 'gl', 'gl', grp);
            el('div', 'ri', 'ri', wrap('rail'));
            const tile = el('div', 'tile', 'tile', wrap('tiles')); tile.style.width = '120px';
            for (const c of ['qa', 'btn', 'sel', 'tog', 'row']) el('span', c, c, box);
            el('a', 'lk', 'lk'); el('span', 'lnk', 'lnk');
            for (const c of ['acc', 'opt', 'thm', 'card']) el('div', c, c, box);
            el('div', 'sub', 'sub', wrap('gr'));
            el('div', 'si', 'si', wrap('snav')); el('span', '', 'stabs', wrap('stabs')); el('span', '', 'seg2', wrap('seg2', 'span'));
            for (const c of ['hr', 'ni', 'orow', 'gh', 'dlg-l']) el('div', c, c, box).style.width = '110px';
            const inp = wrap('inp', 'span'); inp.style.width = '140px'; const i = document.createElement('input'); i.dataset.k = 'inp';
            i.style.cssText = 'flex:1;min-width:0;background:none;border:0;outline:0;color:inherit;font:inherit'; inp.appendChild(i);
            const start = el('span', '', 'start'); box.prepend(start); document.body.appendChild(box); start.focus(); return document.activeElement === start; })()`).catch(() => false);
          if (!made) return null;
          const out: Reach[] = [];
          for (let i = 0; i < SAMPLES.length; i++) { tabOn(mainWc()); await sleep(60); const r = await js<Reach | null>(mainWc(), reachJs).catch(() => null); if (r) out.push(r); }
          await js(mainWc(), `document.getElementById('__fa')?.remove()`).catch(() => {});
          return out;
        };
        const realWalk = async (wc: WebContents | undefined, n: number): Promise<Reach[]> => {
          if (!wc || wc.isDestroyed()) return [];
          await js(wc, `(() => { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); return true; })()`).catch(() => {});
          const out: Reach[] = [];
          for (let i = 0; i < n && !wc.isDestroyed(); i++) { tabOn(wc); await sleep(50); const r = await js<Reach | null>(wc, reachJs).catch(() => null); if (r) out.push(r); }
          return out;
        };
        const LATTE_RING = toRgb('#1e66f5');
        const sw = await sampleWalk();
        const swBad = (sw ?? []).filter(r => !ringed(r, LATTE_RING));
        check('UI-lm-focus-all', !!sw && JSON.stringify(sw.map(r => r.k)) === JSON.stringify(SAMPLES) && swBad.length === 0, sw ? (swBad.length ? JSON.stringify(swBad.slice(0, 4)) : sw.map(r => r.k).join(' ')) : 'no sample box');
        // The main page as it stands (a Settings page), its Appearance page, and the overview window. Not the toast: its window is not focusable (it never
        // takes the keyboard focus from the game), so no key reaches it; nor the pop-out, whose host page has no control here (its buttons and badges
        // are .ib and .perm, sampled above).
        const route0 = await js<string | undefined>(mainWc(), `document.querySelector('.main')?.dataset.route`).catch(() => undefined);
        const walks: [string, Reach[]][] = [['main', await realWalk(mainWc(), 40)]];
        await click(h, '.snav .si[data-page="appearance"], .stabs span[data-page="appearance"]');
        const onApp = await until(5_000, async () => await js<boolean>(mainWc(), `!!document.querySelector('.spage .thm-grid .thm')`).catch(() => false));
        walks.push(['appearance', onApp ? await realWalk(mainWc(), 60) : []], ['overview', await realWalk(ovWc(), 24)]);
        const page0 = route0?.startsWith('settings:') ? route0.slice('settings:'.length) : '';
        if (page0 && page0 !== 'appearance') await click(h, `.snav .si[data-page="${page0}"], .stabs span[data-page="${page0}"]`);
        const walkBad = walks.flatMap(([w, rs]) => rs.filter(r => !ringed(r, LATTE_RING)).map(r => `${w}: ${JSON.stringify(r)}`));
        const reached = [...new Set(walks.flatMap(([w, rs]) => rs.map(r => `${w}:${r.k.split('.').slice(0, 2).join('.')}`)))];
        const NEED = ['main:span.chip', 'main:span.search', 'main:span.ib', 'main:div.ri', 'main:div.si', 'main:span.btn', 'appearance:div.thm', 'appearance:a.lk', 'appearance:div.acc',
          'appearance:span.sel', 'overview:span.btn'];
        check('UI-lm-focus-walk', NEED.every(x => reached.includes(x)) && walkBad.length === 0, walkBad.slice(0, 3).join(' | ') || reached.join(' ') + ' || route ' + route0);
        const sLatte = await stripes(), pLatte = await palScrim();
        check('UI-lm-stripes', follows(sLatte) && sLatte!.frame === toRgb('#e6e9ef') && sLatte!.stripe === toRgb('#dce0e8') && sLatte!.bg !== CYNO_STRIPES, JSON.stringify(sLatte));
        check('UI-lm-scrim', !!pLatte && pLatte.scrim === pLatte.role && pLatte.scrim.startsWith('rgba(76, 79, 105, 0.3') && pLatte.scrim !== CYNO_SCRIM, JSON.stringify(pLatte));
        const sMocha = await onTheme(MOCHA) ? await stripes() : null, pMocha = await palScrim(), fMocha = await rings();
        check('UI-lm-focus-mocha', ringsOk(fMocha, toRgb('#b4befe')), JSON.stringify(fMocha));
        check('UI-lm-stripes-mocha', follows(sMocha) && sMocha!.frame === toRgb('#181825') && sMocha!.stripe === toRgb('#11111b'), JSON.stringify(sMocha));
        check('UI-lm-scrim-mocha', !!pMocha && pMocha.scrim === pMocha.role && pMocha.scrim.startsWith('rgba(17, 17, 27, 0.55'), JSON.stringify(pMocha));
        // UI-lm-alert-red: with the red (or maroon) accent the alert moves from red to peach, so it stands out from the accent, and the Intel plugin colour
        // (the orange slot, peach) moves to sky, so the alert stands out from it too (the selftest's ALERT-* hold the distances); read from the live page:
        // an alert pip's colour, the accent and a .c-intel element's plugin colour.
        const alertOf = async (key: string, accent: string) => {
          await callOn(mainWc(), 'appearance.set', { theme: key, accent });
          await until(3_000, async () => await attr(mainWc(), 'data-accent') === accent);
          return js<{ ice: string; bad: string; pip: string; intel: string }>(mainWc(), `(() => { ${probe} const p = document.createElement('span'); p.className = 'pip alert'; const ri = document.createElement('div'); ri.className = 'ri'; ri.appendChild(p);
            const t = document.createElement('i'); t.className = 'c-intel'; t.style.color = 'var(--pc)'; ri.appendChild(t);
            document.body.appendChild(ri); const r = { ice: probe('--c-ice'), bad: probe('--c-bad'), pip: getComputedStyle(p).backgroundColor, intel: getComputedStyle(t).color }; ri.remove(); return r; })()`).catch(() => null);
        };
        const aMocha = await alertOf(MOCHA, 'red'), aMochaMaroon = await alertOf(MOCHA, 'maroon'), aLatte = await alertOf(LATTE, 'red');
        check('UI-lm-alert-red', !!aMocha && aMocha.ice === toRgb('#f38ba8') && aMocha.bad === toRgb('#fab387') && aMocha.pip === aMocha.bad && aMocha.intel === toRgb('#89dceb') &&
          !!aMochaMaroon && aMochaMaroon.ice === toRgb('#eba0ac') && aMochaMaroon.bad === toRgb('#fab387') && aMochaMaroon.intel === toRgb('#89dceb'), JSON.stringify([aMocha, aMochaMaroon]));
        check('UI-lm-alert-red-latte', !!aLatte && aLatte.ice === toRgb('#d20f39') && aLatte.bad === toRgb('#fe640b') && aLatte.pip === aLatte.bad && aLatte.intel === toRgb('#04a5e5'), JSON.stringify(aLatte));
        await callOn(mainWc(), 'appearance.set', { theme: LATTE, accent: 'mauve' });
        await callOn(mainWc(), 'appearance.set', { theme: MOCHA, accent: 'sky' });
        await until(3_000, async () => await attr(mainWc(), 'data-accent') === 'sky');
        const sCyno = await onTheme('cyno') ? await stripes() : null, pCyno = await palScrim(), fCyno = await rings();
        check('UI-lm-focus-cyno', ringsOk(fCyno, toRgb('#4ad6f5')), JSON.stringify(fCyno));
        check('UI-lm-stripes-cyno', !!sCyno && sCyno.bg === CYNO_STRIPES, JSON.stringify(sCyno));
        check('UI-lm-scrim-cyno', !!pCyno && pCyno.scrim === CYNO_SCRIM && pCyno.role === CYNO_SCRIM, JSON.stringify(pCyno));
        await onTheme(LATTE);
      }

      // UI-lm-switch-live: Mocha, Latte, Cyno with a pop-out, the overview window and a toast open; each page recolours and is not reloaded.
      h.toasts.closeAll();
      await until(5_000, () => h.toasts.open().length === 0);
      host.notifications.post({ kind: 'host' }, { title: 'Live switch', body: 'Recolour check' });
      await until(8_000, async () => { const t = h.toasts.open()[0]; return !!t && t.shown && await pageBooted(t.view.webContents); });
      const live = [mainWc, popWc, toastWc, ovWc];
      // "Not reloaded": a page's webContents id and a stamp set on its document (a reload makes a new document, without the stamp).
      const stamp = `${Date.now()}-${Math.random()}`;
      for (const f of live) await js(f(), `window.__lm = ${JSON.stringify(stamp)}`);
      const identity = (): Promise<string[]> => Promise.all(live.map(async f => { const wc = f(); return wc ? `${wc.id}:${await js<string | null>(wc, 'window.__lm ?? null').catch(() => 'ERR')}` : 'none'; }));
      const before0 = await identity();
      const seen: string[] = [];
      let allFollow = true;
      const MOCHA_BG = '#11111b';
      for (const key of [MOCHA, LATTE, 'cyno']) {
        await callOn(mainWc(), 'appearance.set', { theme: key });
        const want = key === MOCHA ? MOCHA_BG : (key === LATTE ? LB : CYNO_BG);
        const ok = await until(1_500, async () => await pagesTheme(key, live.map(f => f())) && [main, h.popouts.window(pid), h.toasts.open()[0]?.win, h.overview.window()].every(w => !!w && bg(w) === want)
          && (await Promise.all(live.map(f => cs(f(), 'body', 'backgroundColor')))).every(v => v === toRgb(want)));
        seen.push(`${key.split('/').pop()}:${ok}`);
        allFollow = allFollow && ok;
      }
      const after0 = await identity();
      check('UI-lm-switch-live', allFollow && after0.every(v => !v.endsWith(':null') && !v.endsWith(':ERR') && v !== 'none') && JSON.stringify(before0) === JSON.stringify(after0), JSON.stringify([seen, before0, after0]));
      // Negative control: a reloaded overview page is a new document, and the identity helper must say so.
      const ovBefore = ovWc();
      const reloaded = new Promise<void>(r => ovBefore!.once('did-finish-load', () => r()));
      ovBefore!.reload();
      await reloaded;
      await until(10_000, () => pageBooted(ovWc()));
      const after1 = await identity();
      check('UI-lm-switch-live-control', JSON.stringify(after1) !== JSON.stringify(after0) && after1[3].endsWith(':null') && after1.slice(0, 3).join() === after0.slice(0, 3).join(), JSON.stringify(after1) + ` old-counter=${await js<number>(ovWc(), `performance.getEntriesByType('navigation').length`)}`);
      // UI-lm-load-during-switch: the theme changes after the main page's document was served but before its script listens (the event reaches nobody);
      // the page asks the host for the current appearance and ends on the new theme.
      {
        const wc = mainWc();
        wc.once('did-navigate', () => { void Promise.resolve(h.appearance.set({ theme: LATTE })); });
        wc.reload();
        const up = await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h));
        const ok = up && await until(3_000, async () => await attr(mainWc(), 'data-theme') === LATTE && await cs(mainWc(), 'body', 'backgroundColor') === toRgb(LB));
        check('UI-lm-load-during-switch', ok, JSON.stringify([up, await attr(mainWc(), 'data-theme')]));
      }
      h.toasts.closeAll();
      await callOn(mainWc(), 'appearance.set', { theme: 'cyno' });
      await sleep(300);
      await h.appearance.remove(CAT);
    }

    // No CSP or themes.css load error on any host page.
    check('UI-thm-console-clean', consoleBad.length === 0, consoleBad.slice(0, 3).join(' | '));
    // Positive control: an inline <style> in a host page breaks the CSP, and the listener must record it.
    consoleBad = [];
    await js(mainWc(), `(() => { const s = document.createElement('style'); s.id = '__csp'; s.textContent = 'body{}'; document.head.appendChild(s); })()`);
    check('UI-thm-console-control', await until(3_000, () => consoleBad.some(m => m.includes('Content Security Policy'))), consoleBad.join(' | '));
    await js(mainWc(), `document.getElementById('__csp')?.remove()`).catch(() => {});

    // a window group whose recolour throws must not stop the other groups or the event.
    {
      const real = h.popouts.recolor.bind(h.popouts);
      h.popouts.recolor = () => { throw new Error('seam'); };
      await callOn(mainWc(), 'appearance.set', { theme: 'cyno' });
      const ok = await until(1_000, async () => bg(main) === CYNO_BG && await attr(mainWc(), 'data-theme') === 'cyno' && await attr(popWc(), 'data-theme') === 'cyno');
      h.popouts.recolor = real;
      check('UI-thm-recolor-isolated', ok && bg(h.overview.window()) === CYNO_BG);
    }
  } catch (e) { check('UI-thm-run', false, String((e as Error)?.message ?? e).slice(0, 300)); }
  clearTimeout(timer);
  if (failed.length > 0) return done(false, failed.join(', '));
  done(true); // prints TEST_PASS
}
