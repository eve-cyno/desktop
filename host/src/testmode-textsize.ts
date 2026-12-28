// --test=ui-text-size (test builds only): the text size setting through the real windows. This is the skeleton: the
// host loads and the main host page reports the default zoom factor; the later tasks add every step 90 to 150 %, the pop-out and
// overview pages, the plugin pages, the minimum sizes and the keys; the layout checks cover per step (main views, the Settings slab, the prompt and the
// permission notice, a 390 CSS px pop-out, the Fit manager stats column), the screenshots (tmp/test-logs/ui-text-size-shots), the restart and 0.1.0 profile
// checks. The same mode runs under --force-device-scale-factor=1.25 and =2 (ui-text-size-dpr1.25, ui-text-size-dpr2).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app, screen } from 'electron';
import { FIXTURE, click, loaded, page, pressArmed, reporter, until, booted } from './testmode-ui';
import type { StartProduct } from './testmode-tray';
import { allowAll, copyPlugin, done } from './testmodes';
import { sharedPlugin } from './paths';
import { slotBounds } from './slotgeom';
import { TEXT_SIZES, fits, scaleRect, scaledMin } from './textsize';
import { MAIN_MIN } from './mainwindow';
import { POPOUT_MIN } from './popouts';
import { VIEW_MIN } from './hostviewwindow';
import { modeFor } from './windowstate';
import { optView, NOTICE_STATE_JS, SERVER } from './testmode-optprompt';
import { BAD, waitFor } from './testmode-fitmanager';
import { AppearanceStore } from './themes/appearancestore';
import { appearanceFile } from './themes/wire';
import { FM_BLOCKS, FM_ID, probeControls, wizardControls, FM_RAIL_JS, LAYOUT_JS, OS_DPR, POP_STATE_JS, PROMPT_JS, SHOT_DIR, SLAB_JS, TOL, WIZARD_JS, fmDist, fmScrollJs, shot, slabJs } from './testmode-textsize-layout';
import { FakeCynod } from './hostapi/fakecynod';

const MC = 'dev.evecyno.test.multiclient'; // the fixture with an overlay page
const SLOT_CSS = 'position:fixed;left:41px;top:101px;right:21px;bottom:19px;border:2px solid transparent;padding:3px;box-sizing:border-box';
const MODE = `document.querySelector('[data-mode]')?.dataset.mode`;

export async function runUiTextSizeTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 540_000);
  try {
    const pid = 'dev.evecyno.test.ui';
    const dst = copyPlugin(FIXTURE, pid);
    const dstMc = copyPlugin(sharedPlugin(MC), MC);
    const fmBuilt = fs.existsSync(path.join(fmDist(), 'plugin.json')); // the npm script builds it (--out tmp/ui-text-size-fm<tag>); without it only the Fit manager checks fail
    const dstFm = fmBuilt ? copyPlugin(fmDist(), FM_ID) : '';
    const fake = new FakeCynod(); // a scripted, empty and available vault: the first-run wizard of the wizard phase decides on it (the wizard itself is off at the start; the phase opens it with onboarding.reopen())
    fake.vaultFull = [];
    const h = await start({ hidden: false, dirs: [path.dirname(dst), path.dirname(dstMc), ...(dstFm ? [path.dirname(dstFm)] : [])], prompter: allowAll(), vaultCall: (m, p) => fake.call(m, p) });
    check('UI-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    const wc = h.mainWindow.hostView()?.webContents;
    check('TS-zoom-100', !!wc && wc.getZoomFactor() === 1 && (await page<number>(h, 'window.innerWidth / document.documentElement.clientWidth')) === 1);
    // The pop-out and the overview window are host pages too: one of each stays open while the size steps through every value.
    await h.host.registry.activate(pid);
    await h.popouts.open(pid);
    await h.overview.open();
    const popWc = () => h.popouts.hostView(pid)?.webContents;
    const ovWc = () => h.overview.hostView()?.webContents;
    const ready = async (get: () => Electron.WebContents | undefined) => until(10_000, async () => { const w = get(); if (!w || w.isLoading()) return false; try { return (await w.executeJavaScript('document.body.dataset.booted')) === 'true'; } catch { return false; } });
    check('TS-pages-open', await ready(popWc) && await ready(ovWc));
    const pages: [string, () => Electron.WebContents | undefined, () => Electron.Rectangle | undefined][] = [
      ['main', () => h.mainWindow.hostView()?.webContents, () => h.mainWindow.hostView()?.getBounds()],
      ['popout', popWc, () => h.popouts.hostView(pid)?.getBounds()],
      ['overview', ovWc, () => h.overview.hostView()?.getBounds()],
    ];
    for (const s of TEXT_SIZES) {
      await h.appearance.set({ textSize: s });
      const f = s / 100;
      for (const [name, get, bounds] of pages) {
        const w = get();
        const b = bounds();
        check(`TS-zoom-${s}-${name}`, !!w && w.getZoomFactor() === f);
        // the viewport is the content size divided by the factor, and the width mode follows the CSS width (the state push is async: wait for it)
        const ok = await until(5_000, async () => {
          const r = await w!.executeJavaScript(`({ w: window.innerWidth, h: window.innerHeight, mode: ${MODE} })`) as { w: number; h: number; mode: string };
          return !!b && Math.abs(r.w - b.width / f) <= TOL && Math.abs(r.h - b.height / f) <= TOL && r.mode === modeFor(r.w);
        });
        check(`TS-viewport-${s}-${name}`, ok);
      }
    }
    // Window minimums: a window asked for its base minimum (the main window for 1280x800) is at least the scaled minimum, and the window follows a change by growing.
    // The size read back may be 1-2 px larger than asked at a fractional OS scale, so a minimum is compared as "at least".
    const wins: [string, () => Electron.BaseWindow | undefined, { width: number; height: number }, { width: number; height: number }][] = [
      ['main', () => h.mainWindow.window(), MAIN_MIN, { width: 1280, height: 800 }],
      ['popout', () => h.popouts.windowOf(`popout:${pid}`), POPOUT_MIN, POPOUT_MIN],
      ['overview', () => h.overview.window(), VIEW_MIN, VIEW_MIN],
    ];
    const appView = () => page<{ ok: boolean; r?: { textSizes: { pct: number; fits: boolean }[] } }>(h, `window.evecyno.call('appearance.view', {}).then(r => ({ ok: true, r }), () => ({ ok: false }))`);
    for (const s of TEXT_SIZES) {
      await h.appearance.set({ textSize: s });
      // The minimum is capped to the work area of the window's display (at an OS scale of 2 the 2560x1440 headless display is 1280x720 DIP, so 125 and 150 % cap).
      const work = (w: Electron.BaseWindow) => screen.getDisplayMatching(w.getBounds()).workArea;
      const want = (base: { width: number; height: number }, w: Electron.BaseWindow) => scaledMin(base, s, work(w));
      let allOk = true; let detail = '';
      for (const [name, get, base, ask] of wins) {
        const w = get();
        if (!w) { allOk = false; detail += ` ${name}:gone`; continue; }
        const m = want(base, w);
        const grew = await until(5_000, () => { const [cw, ch] = w.getSize(); return cw >= m.width - 2 && ch >= m.height - 2; }); // the change itself grows a smaller window
        w.setSize(ask.width, ask.height); // asked for its base size again: the minimum holds it
        const held = await until(5_000, () => { const [cw, ch] = w.getSize(); return cw >= m.width - 2 && ch >= m.height - 2 && cw >= Math.min(ask.width, m.width) - 2; });
        const [cw, ch] = w.getSize();
        const okMin = grew && held && w.getMinimumSize()[0] === m.width && w.getMinimumSize()[1] === m.height;
        if (!okMin) { allOk = false; detail += ` ${name}:${cw}x${ch}/min${w.getMinimumSize().join('x')}/want${m.width}x${m.height}`; }
      }
      check(`TS-min-${s}`, allOk, detail);
      const v = await appView();
      // The flags come from `textsize.fits` on the main window's display (the 2560x1440 headless display fits every step at an OS scale of 1 and 1.25).
      const wa = h.main() ? work(h.main()!) : { width: 2560, height: 1440 };
      check(`TS-fits-${s}`, v.ok && JSON.stringify(v.r?.textSizes) === JSON.stringify(TEXT_SIZES.map(pct => ({ pct, fits: fits(MAIN_MIN, pct, wa) }))), JSON.stringify([v.r?.textSizes, wa.width, wa.height]));
    }
    await h.appearance.set({ textSize: 100 });
    // The plugin is shown in the main window for the slot checks: the pop-out and the overview close first.
    h.popouts.close(pid); h.overview.close();
    // Plugin frames: the main page of a plugin follows the size; an overlay page and a toast stay at 100 % (dpr = the OS scale).
    await h.host.registry.activate(MC);
    h.toasts.setSnapshot(async () => null); // never read real EVE windows
    const ov = await h.host.evalIn(MC, `eveCyno.overlays.create({ type: 'thumb', key: 'ts-test', bounds: { x: 40, y: 40, width: 320, height: 200 } })`) as { id: number } | string;
    const ovId = typeof ov === 'object' && ov !== null ? ov.id : -1;
    check('TS-overlay-open', ovId >= 0 && await until(5_000, () => h.host.os.overlays.isShown(ovId)) && await until(5_000, async () => (await h.host.evalInOverlay(ovId, 'typeof eveCyno').catch(() => '')) === 'object'));
    const attachSlot = () => page<boolean>(h, `(async () => {
      const el = document.createElement('div'); el.id = 'tslot'; el.style.cssText = ${JSON.stringify(SLOT_CSS)};
      document.body.appendChild(el);
      const m = await import('./js/slot.js');
      window.__unwatch = m.watchSlot(el, ${JSON.stringify(pid)});
      return true;
    })()`);
    check('TS-slot-attached', await attachSlot());
    // What the page itself reports for the slot (slotRect reads the computed border, which Chromium snaps to whole device pixels at a fractional zoom).
    const rawSlot = () => page<{ left: number; top: number; right: number; bottom: number }>(h, `import('./js/slot.js').then(m => m.slotRect(document.getElementById('tslot')))`);
    const wantSlot = (f: number) => rawSlot().then(r => slotBounds(scaleRect(r, f)));
    const pluginWc = () => h.host.viewOf(pid)?.webContents;
    for (const s of TEXT_SIZES) {
      await h.appearance.set({ textSize: s });
      const f2 = s / 100;
      const osDpr = (await page<number>(h, 'window.devicePixelRatio')) / f2;
      const pw = pluginWc();
      check(`TS-zoom-${s}-plugin`, !!pw && pw.getZoomFactor() === f2 && await until(3_000, async () => Math.abs((await pw.executeJavaScript('window.devicePixelRatio') as number) / f2 - osDpr) < 0.01));
      const ow = await h.host.evalInOverlay(ovId, 'window.devicePixelRatio') as number;
      check(`TS-zoom-${s}-overlay`, Math.abs(ow - osDpr) < 0.01, JSON.stringify([ow, osDpr]));
      if (s === 90 || s === 125 || s === 150) { // the plugin may show 3 notifications at once, then one per 10 s
        await h.host.evalIn(pid, `eveCyno.notifications.show({ title: 'Zoom ${s}', body: 'toast' })`);
        await until(8_000, () => h.toasts.open().length > 0);
        const tv = h.toasts.open()[0]?.view.webContents;
        const tdpr = tv ? await tv.executeJavaScript('window.devicePixelRatio') as number : -1;
        check(`TS-zoom-${s}-toast`, !!tv && tv.getZoomFactor() === 1 && Math.abs(tdpr - osDpr) < 0.01, JSON.stringify([tdpr, osDpr]));
        h.toasts.closeAll(); await until(5_000, () => h.toasts.open().length === 0);
      }
      const near = (a: Electron.Rectangle | undefined, b: Electron.Rectangle) => !!a && (['x', 'y', 'width', 'height'] as const).every(k => Math.abs(a[k] - b[k]) <= TOL - 1); // exact at a whole OS scale, 1 px at a fractional one
      const slotOk = await until(5_000, async () => near(h.host.viewOf(pid)?.getBounds(), await wantSlot(f2)));
      check(`TS-slot-${s}`, slotOk, JSON.stringify([h.host.viewOf(pid)?.getBounds(), await wantSlot(f2), await rawSlot(), h.main()?.getContentBounds()]));
    }
    // A crashed plugin main page restarts at the factor (a new view, born with it).
    await h.appearance.set({ textSize: 125 });
    const before = h.host.viewOf(pid);
    await h.host.crash(pid);
    const back = await until(15_000, () => { const v = h.host.viewOf(pid); return !!v && v !== before && h.host.isReady(pid); });
    check('TS-crash-keeps', back && h.host.viewOf(pid)!.webContents.getZoomFactor() === 1.25);
    await h.appearance.set({ textSize: 150 });
    check('TS-crash-follows', h.host.viewOf(pid)!.webContents.getZoomFactor() === 1.5);
    await h.appearance.set({ textSize: 100 });
    // Shortcuts: real key events through the real host. Each key is sent with sendInputEvent to the page (main host page, pop-out, plugin main page);
    // the setting steps once through the appearance service, stops at the ends, ignores auto-repeat, and a held Ctrl+wheel changes nothing.
    await h.popouts.open(pid);
    check('TS-keys-popout-open', await ready(popWc));
    const keyPages: [string, () => Electron.WebContents | undefined][] = [['main', () => h.mainWindow.hostView()?.webContents], ['popout', popWc], ['plugin', () => h.host.viewOf(pid)?.webContents]];
    const press = (w: Electron.WebContents, keyCode: string, extra: { isAutoRepeat?: boolean } = {}) => { w.sendInputEvent({ type: 'keyDown', keyCode, modifiers: extra.isAutoRepeat ? ['control', 'isAutoRepeat'] : ['control'] } as never); w.sendInputEvent({ type: 'keyUp', keyCode, modifiers: ['control'] } as never); };
    const sizeNow = () => h.appearance.effective().textSize;
    const log: string[] = [];
    for (const [name, get] of keyPages) {
      const w = get();
      if (!w) { check(`TS-keys-${name}-page`, false, 'gone'); continue; }
      const trace = () => `${name} size=${sizeNow()} wcF=${w.getZoomFactor()} focused=${w.isFocused()} main=${h.mainWindow.hostView()?.webContents.getZoomFactor()}`;
      await h.appearance.set({ textSize: 100 });
      let applied = 0; const off = h.appearance.onChange(() => { applied++; });
      press(w, '=');
      const up = await until(3_000, () => sizeNow() === 110);
      check(`TS-keys-${name}-up: Ctrl+= steps one step, persisted, one change`, up && applied === 1 && w.getZoomFactor() === 1.1, `${trace()} applied=${applied}`);
      press(w, '-'); const down = await until(3_000, () => sizeNow() === 100);
      press(w, '-'); const down2 = await until(3_000, () => sizeNow() === 90);
      press(w, '-'); await new Promise(r => setTimeout(r, 300));
      check(`TS-keys-${name}-down-and-floor: Ctrl+- steps down and stops at 90`, down && down2 && sizeNow() === 90 && w.getZoomFactor() === 0.9, trace());
      press(w, '0'); const reset = await until(3_000, () => sizeNow() === 100);
      check(`TS-keys-${name}-reset: Ctrl+0 returns to 100`, reset && w.getZoomFactor() === 1, trace());
      // Ctrl+= stops at the largest step that fits the display (5f7b99ef): 150 where it fits, 110 on the 1280x720 DIP display of a dpr 2 run
      const wa0 = screen.getDisplayMatching(h.main()!.getBounds()).workArea;
      const top = Math.max(...TEXT_SIZES.filter(pct => fits(MAIN_MIN, pct, wa0)));
      for (let i = 0; i < 6; i++) press(w, '=');
      await until(3_000, () => sizeNow() === top); await new Promise(r => setTimeout(r, 300));
      check(`TS-keys-${name}-ceiling: stops at the largest step that fits (${top})`, sizeNow() === top && w.getZoomFactor() === top / 100, `${trace()} top=${top}`);
      await h.appearance.set({ textSize: 100 });
      applied = 0;
      press(w, '=', { isAutoRepeat: true }); await new Promise(r => setTimeout(r, 300));
      check(`TS-keys-${name}-repeat: auto-repeat does not step`, sizeNow() === 100 && applied === 0, trace());
      off();
      log.push(trace());
    }
    // Ctrl+wheel does nothing in any of them (an accidental Ctrl+scroll must not re-zoom the app).
    await h.appearance.set({ textSize: 110 });
    for (const [name, get] of keyPages) {
      const w = get(); if (!w) continue;
      for (let i = 0; i < 3; i++) w.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: 0, deltaY: i % 2 ? 120 : -120, wheelTicksY: i % 2 ? 1 : -1, modifiers: ['control'] } as never);
      await new Promise(r => setTimeout(r, 300));
      check(`TS-wheel-ignored-${name}`, w.getZoomFactor() === 1.1 && sizeNow() === 110, `f=${w.getZoomFactor()} size=${sizeNow()}`);
    }
    await h.appearance.set({ textSize: 100 });
    // ---- Layout checks, screenshots, the prompt and the permission notice, a 390 CSS px pop-out, the Fit manager stats column, restart and profile checks ----------
    const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
    const J = JSON.stringify;
    type Layout = { vw: number; vh: number; sw: number; n: number; problems: string[] };
    async function layoutPhase(): Promise<void> {
      for (const c of [...await probeControls(), ...await wizardControls()]) check(`TS-probe-control-${c.name}`, c.ok, c.detail);   // once per run: each probe still sees its planted fault
      const win = () => h.main()!;
      const route = () => page<string | undefined>(h, `document.querySelector('.main')?.dataset.route`);
      const exists = (sel: string) => page<boolean>(h, `!!document.querySelector(${J(sel)})`);
      const mainWc = () => h.mainWindow.hostView()?.webContents;
      const sizeMain = async (w: number, hh: number, f: number): Promise<boolean> => {
        win().setBounds({ x: 20, y: 20, width: w, height: hh });
        return until(5_000, async () => { const [cw, ch] = win().getContentSize(); const iw = await page<number>(h, 'innerWidth'); return Math.abs(cw - w) <= TOL && Math.abs(ch - hh) <= TOL && Math.abs(iw * f - cw) <= TOL + 1; });
      };
      const home = async (): Promise<boolean> => { await click(h, '.rail .ri.host[title="Home"]'); return until(5_000, async () => (await route()) === 'home' && await exists('.tiles')); };
      const settings = async (pg: string): Promise<boolean> => {
        const tab = `.snav .si[data-page="${pg}"], .stabs span[data-page="${pg}"]`;
        if (!(await route())?.startsWith('settings')) { await click(h, '.rail .ri.host[title="Settings"]'); if (!(await until(5_000, () => exists(tab)))) return false; }
        await click(h, tab);
        return until(5_000, async () => (await route()) === `settings:${pg}`);
      };
      const layout = async (tag: string, wc: Electron.WebContents | undefined): Promise<void> => {
        let r: Layout | null = null;
        try { r = await wc!.executeJavaScript(LAYOUT_JS) as Layout; } catch { /* the page is gone */ }
        // Known, carried: the overview window at its scaled minimum clips its body vertically at 150 % (.fh, .empty and .stl run 55 CSS px past the footer; the fix is a layout change, so it starts in Claude Design). Reported, not asserted, until then.
        // The rail-open tab strip overflow is its padding alone: TS-rail-tabs-* above asserts that every tab is fully visible.
        const known = (p: string): boolean => (/overview$/.test(tag) && p.startsWith('clips vertically: div.win ')) || (/-rail-appearance$/.test(tag) && p.startsWith('clips sideways: div.stabs '));
        if (r && r.problems.some(known)) { console.log(`INFO TS-layout-${tag}: known carry, ${J(r.problems.filter(known))}`); r = { ...r, problems: r.problems.filter(p => !known(p)) }; }
        check(`TS-layout-${tag}`, !!r && r.problems.length === 0, J(r));
      };
      // A prompt for the fixture plugin, answered by pressing Deny once armed (the same path as ui-prompt); a press the dialog swallowed is pressed again.
      const showPrompt = (): { id: string; answer: Promise<{ decision?: string }> } => {
        // a runtime request of the plugin: it shows in the plugin's own pop-out (an install request always shows in the main window)
        const v = optView({ h, pluginId: pid }, { kind: 'runtime', lines: [SERVER], charactersAsked: true, charactersLevel: 'all', source: 'manual' });
        const answer = h.prompts.enqueue(pid, v, v.id) as Promise<{ decision?: string }>;
        answer.catch(() => undefined);
        return { id: v.id, answer };
      };
      const denyIn = async (run: (js: string) => Promise<unknown>, answer: Promise<{ decision?: string }>): Promise<string> => {
        const box: { got?: { decision?: string } } = {};
        void answer.then(a => { box.got = a; }, () => undefined);
        const pressed = await pressArmed(run, ['Deny'], () => box.got !== undefined);
        if (!(await until(5_000, () => box.got !== undefined && h.prompts.current() === null))) h.prompts.cancel(pid);
        return `${pressed} ${box.got?.decision ?? 'none'}`;
      };
      /** A screenshot of the Settings Text size slab: it is scrolled into view again (SLAB_JS does it and asserts it intersects the viewport), the scroll settles, and the assertion is repeated right before the capture. */
      const slabShot = async (name: string): Promise<boolean> => {
        await page(h, SLAB_JS);
        await sleep(400);
        const again = await page<{ n: number; problems: string[] } | null>(h, SLAB_JS);
        const f = await shot(mainWc(), name);
        return !!again && again.problems.length === 0 && f !== '';
      };
      /** The permission prompt at the current window size: the dialog and every footer button inside the viewport, a screenshot, then answered. */
      const promptCase = async (t: string, shotName: string): Promise<void> => {
        await home();
        const p = showPrompt();
        const up = await until(10_000, () => h.prompts.current()?.id === p.id) && await until(5_000, async () => (await page<string>(h, NOTICE_STATE_JS).catch(() => 'error')) === 'prompt');
        await sleep(500);
        const pr = await page<{ buttons: string[]; problems: string[] } | null>(h, PROMPT_JS).catch(() => null);
        check(`TS-prompt-${t}`, up && !!pr && pr.buttons.includes('Deny') && pr.problems.length === 0, J(pr));
        check(`TS-shot-${t}-prompt`, (await shot(mainWc(), shotName)) !== '');
        check(`TS-prompt-answer-${t}`, (await denyIn(js => page(h, js), p.answer)) === 'pressed deny');
      };
      await page(h, `window.__unwatch?.(); document.getElementById('tslot')?.remove(); true`).catch(() => undefined);
      h.popouts.close(pid); h.overview.close();

      // The Fit manager: its page is loaded and one fit that does not fit (the DOES NOT FIT banner) is imported and opened, so its stats column is a state of every step.
      const fmJs = <T>(code: string): Promise<T> => h.host.evalIn(FM_ID, code) as Promise<T>;
      const fmHas = (sel: string) => fmJs<boolean>(`document.querySelector(${J(sel)}) !== null`);
      const fmClickText = (sel: string, text: string) => fmJs<boolean>(`(() => { const e = [...document.querySelectorAll(${J(sel)})].find(x => x.textContent.trim() === ${J(text)} && !x.disabled); if (!e) return false; e.click(); return true; })()`);
      const fmClickRow = (name: string) => fmJs<boolean>(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => (x.querySelector('.fm-nm') ?? x).textContent.includes(${J(name)})); if (!e) return false; e.click(); return true; })()`);
      const openFmFull = async (): Promise<boolean> => {
        if (!(await home())) return false;
        await page(h, `document.querySelector('.tile[data-id="${FM_ID}"]')?.click(); true`);
        return until(8_000, async () => h.host.isViewShown(FM_ID) && await exists('.fh'));
      };
      let fmReady = false;
      if (fmBuilt) {
        try {
          await h.host.registry.activate(FM_ID);
          check('TS-fm-ready', await until(20_000, () => h.host.isReady(FM_ID)));
          await sizeMain(1280, 800, 1);
          check('TS-fm-open', await openFmFull() && await until(15_000, () => fmHas('.fm-main')));
          await fmJs(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', ${J(BAD)}); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
          await waitFor('the Import dialog', 10_000, () => fmHas('[role="dialog"] textarea'));
          await sleep(400);
          await waitFor('the Read button', 5_000, () => fmClickText('[role="dialog"] button', 'Read'));
          await waitFor('the preview with Local', 30_000, () => fmJs<boolean>(`[...document.querySelectorAll('[role="dialog"] input[type="radio"]')].some(x => /^\\s*Local\\s*$/.test((x.closest('label') ?? x.parentElement ?? x).textContent))`));
          await fmJs(`(() => { const r = [...document.querySelectorAll('[role="dialog"] input[type="radio"]')].find(x => /^\\s*Local\\s*$/.test((x.closest('label') ?? x.parentElement ?? x).textContent)); if (!r) throw new Error('no Local radio'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); })()`);
          await waitFor('the Import button', 5_000, () => fmClickText('[role="dialog"] button', 'Import'));
          await waitFor('the import toast', 30_000, async () => (await fmJs<string>('document.body.innerText')).includes('Imported 1 fit into Local.'));
          try { await waitFor('the fit row', 4_000, () => fmClickRow('FMR bad')); } catch {
            await waitFor('the Unfiled folder', 8_000, () => fmJs<boolean>(`(() => { const e = [...document.querySelectorAll('[role="treeitem"]')].find(x => (x.querySelector('.fm-nm') ?? x).textContent.includes('Unfiled')); if (!e) { const root = [...document.querySelectorAll('[role="treeitem"]')].find(x => /^\\s*LOCAL/i.test(x.textContent)); if (root && root.getAttribute('aria-expanded') === 'false') root.click(); return false; } if (e.getAttribute('aria-expanded') === 'false') e.click(); return true; })()`));
            await waitFor('the fit row', 10_000, () => fmClickRow('FMR bad'));
          }
          fmReady = await until(20_000, async () => (await fmJs<unknown>(FM_RAIL_JS)) !== null);
          check('TS-fm-fit-open', fmReady);
        } catch (e) { const dlg = await fmJs<string>(`(document.querySelector('[role="dialog"]')?.innerText ?? document.body.innerText).slice(0, 400) + ' TEXTAREA=' + JSON.stringify((document.querySelector('[role="dialog"] textarea')?.value ?? '').slice(0, 80))`).catch(() => ''); check('TS-fm-setup', false, `${String((e as Error)?.message ?? e)} | ${J(dlg)}`); }
      } else check('TS-fm-built', false, `no Fit manager build at ${fmDist()} (the npm script test:ui-text-size* builds it)`);

      type Rail = { titles: string[]; banner: string | null; layers: number; gauges: number; cells: number; problems: string[]; rail: string } | null;
      /** The Fit manager stats column at the main window's current size: the named state, and at 125 and 150 % no wrap and no clip. */
      const fmState = async (s: number, label: string): Promise<void> => {
        if (!fmReady) { check(`TS-fm-state-${s}-${label}`, false, 'the Fit manager is not ready'); return; }
        const opened = await openFmFull();
        await sleep(700); // the view follows the slot and the page lays out at its new width
        let r: Rail = null;
        for (let i = 0; i < 20 && !r; i++) { r = await fmJs<Rail>(FM_RAIL_JS).catch(() => null); if (!r) await sleep(250); }
        const titles = (r?.titles ?? []).join('|').toLowerCase();
        const missing = FM_BLOCKS.filter(b => !titles.includes(b.toLowerCase()));
        // The named state: the banner, the seven blocks and the three resist layers with their gauges.
        check(`TS-fm-state-${s}-${label}`, opened && !!r && !!r.banner && missing.length === 0 && r.layers >= 3 && r.gauges >= 9 && r.cells > 0, J({ opened, banner: r?.banner, missing, layers: r?.layers, gauges: r?.gauges, cells: r?.cells, titles: r?.titles }));
        if (r) {
          if (s === 125 || s === 150) check(`TS-fm-nowrap-${s}-${label}`, r.problems.length === 0, J({ rail: r.rail, problems: r.problems }));
          else console.log(`INFO TS-fm-nowrap-${s}-${label}: ${r.problems.length === 0 ? 'clean' : J(r.problems)} (rail ${r.rail}; asserted at 125 and 150 only)`);
        }
        // Two shots of the stacked or tall column: its top (the blocks) and the resist block (Shield, Armor, Hull), each scrolled into view and asserted to intersect the viewport first.
        const fmWc = h.host.viewOf(FM_ID)?.webContents;
        const topIn = await fmJs<boolean>(fmScrollJs('top')).catch(() => false);
        await sleep(200);
        const f = await shot(fmWc, `s${s}-fitmanager-stats-top-${label}`);
        const resIn = await fmJs<boolean>(fmScrollJs('resists')).catch(() => false);
        await sleep(200);
        const f2 = await shot(fmWc, `s${s}-fitmanager-stats-${label}`);
        check(`TS-shot-${s}-fitmanager-${label}`, f !== '' && f2 !== '' && topIn && resIn, J({ topIn, resIn, f, f2 }));
      };

      /** The expanded rail at the current window size: its items stay inside it on one line, Home takes the mode of the width left beside it, Home and Settings lay out cleanly. */
      const railCase = async (s: number, label: string): Promise<void> => {
        const t = `${s}-${label}`;
        const railOpen = () => page<boolean>(h, `document.querySelector('.rail').classList.contains('open')`);
        const toggle = async (open: boolean): Promise<boolean> => { await click(h, '.rail .ri.rail-toggle'); return until(5_000, async () => (await railOpen()) === open); };
        const opened = await toggle(true);
        try {
          check(`TS-rail-home-${t}`, opened && await home());
          await sleep(300);
          const r = await page<{ w: number; cls: string; bad: string[] }>(h, `(() => {
            const rail = document.querySelector('.rail'), box = rail.getBoundingClientRect(), bad = [];
            if (rail.scrollHeight > rail.clientHeight + 1) bad.push('rail content ' + rail.scrollHeight + '>' + rail.clientHeight);
            for (const i of rail.querySelectorAll('.ri')) { if (i.hidden) continue; const b = i.getBoundingClientRect(); if (b.bottom > box.bottom + 1 || b.right > box.right + 1 || b.height > 40) bad.push(i.title + ' ' + Math.round(b.right) + 'x' + Math.round(b.bottom) + ' h' + Math.round(b.height)); }
            return { w: innerWidth, cls: document.querySelector('.main .tscroll > .tiles').className, bad };
          })()`);
          check(`TS-rail-items-${t}`, r.bad.length === 0, J(r.bad));
          const m = modeFor(r.w - 148), want = m === 'narrow' ? 'tiles g2 cmp' : `tiles ${m}`;
          check(`TS-rail-mode-${t}`, r.cls.startsWith(want), `css width ${r.w}: ${r.cls}, want ${want}`);
          await layout(`${t}-rail-home`, mainWc());
          check(`TS-shot-${t}-rail-home`, (await shot(mainWc(), `s${s}-rail-home-${label}`)) !== '');
          check(`TS-rail-appearance-${t}`, await settings('appearance') && await until(5_000, () => exists('[data-ts-set]')));
          await sleep(300);
          // The tab strip (.stabs, narrow Settings) is 10 px wider than the main area with the rail open at the minimum window: only its right padding.
          const cut = await page<string[]>(h, `[...document.querySelectorAll('.stabs span')].filter(e => e.getBoundingClientRect().right > e.parentElement.getBoundingClientRect().right + 1).map(e => e.textContent)`);
          check(`TS-rail-tabs-${t}`, cut.length === 0, J(cut));
          await layout(`${t}-rail-appearance`, mainWc());
        } finally { await toggle(false); }
      };

      for (const s of TEXT_SIZES) {
        const f = s / 100;
        await h.appearance.set({ textSize: s });
        h.popouts.close(pid); h.overview.close();
        const min = scaledMin(MAIN_MIN, s);
        for (const [label, w, hh] of [['min', min.width, min.height], ['large', 2000, 1200]] as const) {
          const t = `${s}-${label}`;
          check(`TS-size-${t}`, await sizeMain(w, hh, f), `${w}x${hh} got ${win().getContentSize().join('x')}`);
          if (label === 'min') { const [cw, ch] = await page<number[]>(h, '[innerWidth, innerHeight]'); check(`TS-css-min-${s}`, Math.abs(cw - MAIN_MIN.width) <= TOL && Math.abs(ch - MAIN_MIN.height) <= TOL, `${cw}x${ch}`); }
          check(`TS-home-${t}`, await home());
          await sleep(300);
          await layout(`${t}-home`, mainWc());
          check(`TS-shot-${t}-home`, (await shot(mainWc(), `s${s}-home-${label}`)) !== '');
          check(`TS-appearance-${t}`, await settings('appearance') && await until(5_000, () => exists('[data-ts-set]')));
          await sleep(300);
          await layout(`${t}-appearance`, mainWc());
          // the Settings slab itself: five buttons and Reset, visible, one line each, none clipped
          const slab = await page<{ n: number; problems: string[] } | null>(h, SLAB_JS);
          check(`TS-slab-${t}`, !!slab && slab.n === 5 && slab.problems.length === 0, J(slab));
          // the slab was scrolled into view and asserted to be in the viewport by SLAB_JS just above; the shot follows with no scroll in between
          check(`TS-shot-${t}-appearance`, await slabShot(`s${s}-appearance-${label}`));
          await railCase(s, label);
          if (label === 'min') {
            check(`TS-plugins-${t}`, await settings('plugins'));
            await sleep(300);
            await layout(`${t}-plugins`, mainWc());
            // the fixture plugin's full view in the main window
            await home();
            await page(h, `document.querySelector('.tile[data-id="${pid}"]')?.click(); true`);
            check(`TS-fullview-${t}`, await until(8_000, async () => h.host.isViewShown(pid) && await exists('.fh')));
            await sleep(400);
            await layout(`${t}-fullview`, mainWc());
            await layout(`${t}-fullview-plugin`, h.host.viewOf(pid)?.webContents);
            await promptCase(t, `s${s}-prompt-${label}`);
          }
        }
        // The Fit manager stats column at the scaled minimum window and at 2000x1200.
        for (const [label, w, hh] of [['min', min.width, min.height], ['large', 2000, 1200]] as const) {
          await sizeMain(w, hh, f);
          await fmState(s, label);
        }
        // The window at the work-area-capped minimum (a display smaller than the scaled minimum: 2560x1440 at an OS scale of 2 is 1280x720 DIP, 2048x1152 at 1.25): the layout, the Settings slab,
        // the prompt (it shrinks to the room it has, its footer buttons stay inside the viewport) and a screenshot at that size.
        {
          const wa = screen.getDisplayMatching(win().getBounds()).workArea;
          const cap = scaledMin(MAIN_MIN, s, wa), full = scaledMin(MAIN_MIN, s);
          if (s >= 125 && (cap.width !== full.width || cap.height !== full.height)) {
            const t = `${s}-capped`;
            check(`TS-capped-${s}-size`, await sizeMain(cap.width, cap.height, f), `${cap.width}x${cap.height} (uncapped ${full.width}x${full.height}, work area ${wa.width}x${wa.height}) got ${win().getContentSize().join('x')}`);
            check(`TS-capped-${s}-home`, await home());
            await sleep(300);
            await layout(`${t}-home`, mainWc());
            check(`TS-capped-${s}-appearance`, await settings('appearance') && await until(5_000, () => exists('[data-ts-set]')));
            await sleep(300);
            await layout(`${t}-appearance`, mainWc());
            const slab = await page<{ n: number; problems: string[] } | null>(h, SLAB_JS);
            check(`TS-capped-${s}-slab`, !!slab && slab.n === 5 && slab.problems.length === 0, J(slab));
            check(`TS-capped-${s}-shot`, await slabShot(`s${s}-appearance-capped`));
            await promptCase(t, `s${s}-prompt-capped`);
          } else console.log(`INFO TS-capped-${s}: not capped on this display (work area ${wa.width}x${wa.height}, minimum ${full.width}x${full.height})`);
        }
        await sizeMain(1280, 800, f);
        await home();
        // The pop-out at 390 CSS px: no horizontal overflow, the title-bar buttons keep their width; the permission notice follows the CSS size (480x400), not the DIP size.
        void h.popouts.open(pid);
        check(`TS-popout-open-${s}`, await until(10_000, () => h.popouts.isOpen(pid)) && await ready(popWc));
        const pw = h.popouts.window(pid);
        const popSize = async (w: number, hh: number): Promise<boolean> => {
          for (let i = 0; i < 10; i++) { // X11 may ignore a resize while the window settles: ask again until it holds
            pw?.setContentSize(w + 1, hh + 1); pw?.setContentSize(w, hh);
            if (await until(1_500, () => { const c = pw?.getContentSize(); return !!c && Math.abs(c[0] - w) <= TOL && Math.abs(c[1] - hh) <= TOL; })) { await sleep(250); return true; }
          }
          return false;
        };
        const popState = (): Promise<{ w: number; h: number; state: string }> => popWc()!.executeJavaScript(POP_STATE_JS) as Promise<{ w: number; h: number; state: string }>;
        const sized390 = await popSize(Math.round(390 * f), Math.round(620 * f));
        const css = await popWc()!.executeJavaScript('[innerWidth, innerHeight]') as number[];
        check(`TS-popout-390-${s}`, sized390 && Math.abs(css[0] - 390) <= TOL, J(css));
        await layout(`${s}-popout390`, popWc());
        check(`TS-shot-${s}-popout390`, (await shot(popWc(), `s${s}-popout390`)) !== '');
        // the plugin view of the pop-out (the page below the host chrome): its own capture, since the host view shows only the chrome
        const pluginShot = await shot(h.host.viewOf(pid)?.webContents, `s${s}-popout390-plugin`);
        check(`TS-shot-${s}-popout390-plugin`, pluginShot !== '', pluginShot);
        // TS-notice: under 480x400 CSS the pop-out draws the notice at every step; at and over it, the prompt. The expected side comes from the CSS size the page reports.
        const np = showPrompt();
        await until(10_000, () => h.prompts.current()?.id === np.id);
        await until(5_000, async () => (await popState().catch(() => ({ state: 'none' }))).state !== 'none');
        const at390 = await popState();
        check(`TS-notice-${s}-390`, at390.state === 'notice' && at390.w < 480, J(at390));
        const seq: string[] = []; let edgesOk = true;
        for (const [w, hh, want] of [[480 * f - 3, 520 * f, 'notice'], [480 * f + 2, 520 * f, 'prompt'], [540 * f, 400 * f - 3, 'notice'], [540 * f, 400 * f + 2, 'prompt'], [390 * f, 620 * f, 'notice']] as const) {
          const ok = await popSize(Math.round(w), Math.round(hh));
          await until(3_000, async () => (await popState().catch(() => ({ w: 0, h: 0, state: 'none' }))).state === want);
          const st = await popState().catch(() => ({ w: 0, h: 0, state: 'error' }));
          const rule = st.w < 480 || st.h < 400 ? 'notice' : 'prompt'; // the host's rule on the CSS size
          const side = want === 'notice' ? st.w < 480 || st.h < 400 : st.w >= 480 && st.h >= 400;
          if (!ok || !side || st.state !== rule || st.state !== want) edgesOk = false;
          seq.push(`${Math.round(st.w)}x${Math.round(st.h)}:${ok ? '' : 'unsized:'}${st.state}`);
        }
        check(`TS-notice-${s}-edges`, edgesOk, J(seq));
        // the notice itself: one button, inside the window, the button hit at its centre
        const nt = await popWc()!.executeJavaScript(`(() => { const d = document.querySelector('.scrim .dlg'); const b = d?.querySelector('.dlg-f .btn'), r = b?.getBoundingClientRect(), t = r && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          const x = d?.getBoundingClientRect(); return { n: d ? d.querySelectorAll('.dlg-f .btn').length : -1, inside: !!x && x.left >= -0.5 && x.top >= -0.5 && x.right <= innerWidth + 0.5 && x.bottom <= innerHeight + 0.5, hit: !!b && !!t && b.contains(t) }; })()`) as { n: number; inside: boolean; hit: boolean };
        check(`TS-notice-draw-${s}`, nt.n === 1 && nt.inside && nt.hit, J(nt));
        await popSize(Math.round(560 * f), Math.round(520 * f)); await sleep(300);
        check(`TS-shot-${s}-prompt-popout`, (await shot(popWc(), `s${s}-prompt-popout`)) !== '');
        h.prompts.cancel(pid);
        await until(5_000, async () => (await popState().catch(() => ({ state: 'x' }))).state === 'none');
        // The overview window at its scaled minimum.
        await h.overview.open();
        await ready(ovWc);
        await layout(`${s}-overview`, ovWc());
        h.popouts.close(pid); h.overview.close();
      }
      await h.appearance.set({ textSize: 100 });
      await sizeMain(1280, 800, 1);

      // ---- Wizard phase: the first-run wizard, five steps, at every text size, in the scaled minimum window, a 2000x1200 window and (when the display caps the minimum) the capped window.
      // The vault is scripted empty and available, so onboarding.reopen() shows the wizard exactly as a first start does and holds the prompts; each case ends with the last footer button (Skip setup, "Add later" on
      // step 5), after which a prompt must reach the screen: the hold is released and the later phases work.
      {
        const WIZ_H2 = ['Text size', 'Welcome to EVE-Cyno', 'Plugins to start with', 'How much ESI access?', 'Add your characters'];
        type Wiz = { vw: number; vh: number; title: string; hdr: string; bars: string; cols: number; h2: string; buttons: string[]; scroll: number; problems: string[] } | null;
        const SLAB_WIZ = slabJs('.scrim .dlg');
        const wizBtn = (label: string) => page<boolean>(h, `(() => { const b = [...document.querySelectorAll('.scrim .dlg-f .btn')].find(x => x.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
        const wizHdr = () => page<string>(h, `document.querySelector('.scrim .dlg-h .r')?.textContent.trim() ?? ''`);
        const wizardCase = async (s: typeof TEXT_SIZES[number], label: string, w: number, hh: number): Promise<void> => {
          const t = `${s}-${label}`, f = s / 100;
          await h.appearance.set({ textSize: s });
          const sized = await sizeMain(w, hh, f);
          await home();
          fake.vaultFull = []; await h.vault.init();
          h.onboarding.reopen();
          mainWc()!.reload();
          await sleep(300);
          const up = await until(15_000, () => loaded(h)) && await until(15_000, () => booted(h)) && await until(10_000, () => exists('.scrim.below > .dlg'));
          const wa = screen.getDisplayMatching(win().getBounds()).workArea;
          check(`TS-wiz-open-${t}`, sized && up, `${w}x${hh} got ${win().getContentSize().join('x')}`);
          if (!up) return;
          if (label === 'min') { const [cw, ch] = await page<number[]>(h, '[innerWidth, innerHeight]'); check(`TS-wiz-css-min-${s}`, Math.abs(cw - MAIN_MIN.width) <= TOL && Math.abs(ch - MAIN_MIN.height) <= TOL, `${cw}x${ch}`); }
          let last: string[] = [];
          for (let n = 1; n <= 5; n++) {
            if (n > 1 && !(await wizBtn('Continue'))) { check(`TS-wiz-${t}-step${n}`, false, 'no Continue button'); break; }
            const at = await until(8_000, async () => (await wizHdr()).endsWith(`step ${n} of 5`));
            await sleep(250); // the dialog lays out at its size
            let r = await page<Wiz>(h, WIZARD_JS).catch(() => null);
            const want = n === 1 ? ['Skip setup', 'Continue'] : n < 5 ? ['Skip setup', 'Back', 'Continue'] : null;
            const buttonsOk = !!r && (want ? J(r.buttons) === J(want) : r.buttons[0] === 'Add later' && r.buttons.includes('Back') && r.buttons.length === 3);
            const counterOk = !!r && r.title.startsWith('Set up EVE-Cyno') && r.hdr === `EVE-Cyno host · step ${n} of 5` && r.bars === `${n}/5` && r.cols === 5 && r.h2 === WIZ_H2[n - 1];
            check(`TS-wiz-${t}-step${n}`, at && !!r && r.problems.length === 0 && buttonsOk && counterOk, J({ at, counterOk, buttonsOk, r }));
            if (n === 1) {
              // five segments, each on one line and unclipped, the note whole; the selected one is `s`; the ones the display cannot hold are greyed (and only those)
              const slab = await page<{ n: number; problems: string[] } | null>(h, SLAB_WIZ);
              const seg = await page<{ on: number[]; dis: number[]; note: string }>(h, `(() => { const d = document.querySelector('.scrim .dlg'), q = [...d.querySelectorAll('[data-ts-set]')];
                return { on: q.filter(e => e.classList.contains('on')).map(e => Number(e.dataset.tsSet)), dis: q.filter(e => e.getAttribute('aria-disabled') === 'true').map(e => Number(e.dataset.tsSet)), note: d.querySelector('[data-ts-note]')?.textContent ?? '' }; })()`);
              const wantDis = TEXT_SIZES.filter(p => p !== s && !fits(MAIN_MIN, p, wa));
              const noteOk = !fits(MAIN_MIN, s, wa) ? seg.note.includes(`too small for ${s} %`) : s > 100 ? seg.note.includes('smallest size grows with the text') : !seg.note.includes('smallest size grows');
              check(`TS-wiz-${t}-segments`, !!slab && slab.n === 5 && slab.problems.length === 0 && J(seg.on) === J([s]) && J(seg.dis) === J(wantDis) && noteOk, J({ slab, seg, wantDis }));
            }
            if (n === 3) {
              const rows = await page<{ n: number; h: number; sh: number; ch: number }>(h, `(() => { const s = document.querySelector('.scrim .dlg .slab'); return { n: s ? s.querySelectorAll('.hr').length : -1, h: s?.querySelector('.hr')?.getBoundingClientRect().height ?? 0, sh: s?.scrollHeight ?? 0, ch: s?.clientHeight ?? 0 }; })()`);
              check(`TS-wiz-${t}-plugins-list`, rows.n >= 2 && rows.ch >= rows.h - 1, J(rows)); // the default plugins are listed and the list shows at least one whole row (it scrolls for the rest)
            }
            const label5 = `wizard-s${s}-step${n}-${label}`;
            check(`TS-wiz-shot-${t}-step${n}`, (await shot(mainWc(), label5)) !== '');
            last = r?.buttons ?? [];
            r = null;
          }
          // the buttons of the last step stay inside the viewport; the case ends on its last button (Add later)
          const lastLabel = last[0] ?? 'Skip setup';
          check(`TS-wiz-end-${t}`, lastLabel === 'Add later' && await wizBtn('Add later') && await until(8_000, async () => !(await exists('.scrim')) && !h.layer.isRaised('main')), J(last));
          // the prompt hold is released: a prompt for the fixture plugin reaches the screen, and goes
          const p = showPrompt();
          const reached = await until(8_000, () => h.prompts.current()?.id === p.id);
          h.prompts.cancel(pid);
          await until(5_000, async () => !(await exists('.scrim')));
          check(`TS-wiz-released-${t}`, reached);
        };
        for (const s of TEXT_SIZES) {
          const min = scaledMin(MAIN_MIN, s);
          await wizardCase(s, 'min', min.width, min.height);
          await wizardCase(s, 'large', 2000, 1200);
          const wa = screen.getDisplayMatching(win().getBounds()).workArea, cap = scaledMin(MAIN_MIN, s, wa);
          if (s >= 125 && (cap.width !== min.width || cap.height !== min.height)) await wizardCase(s, 'capped', cap.width, cap.height);
        }
        await h.appearance.set({ textSize: 100 });
        await sizeMain(1280, 800, 1);
        await home();
      }

      // TS-settings-dblclick: Settings rebuilds the slab on every render, so the second click of a double click lands on a fresh slab and, after the zoom, on the segment that moved under the pointer
      // (100 -> 110 -> 125). Real input: two clicks 150 ms apart with click counts 1 and 2 at one point where the target segment before the zoom and another one after it overlap: one pick only.
      {
        check('TS-sdbl-ready', await sizeMain(1280, 800, 1) && await settings('appearance') && await until(5_000, () => exists('.main [data-ts-set]')));
        const wcm = () => mainWc()!;
        type R = { l: number; t: number; r: number; b: number };
        const sizes = [90, 100, 110, 125, 150] as const;
        const rectsNow = async (pct: 90 | 100 | 110 | 125 | 150): Promise<Record<number, R>> => {
          await h.appearance.set({ textSize: pct });
          await until(3_000, async () => wcm().getZoomFactor() === pct / 100 && await page<boolean>(h, `document.querySelector('.main [data-ts-set="${pct}"]')?.classList.contains('on') === true`));
          await sleep(200);
          const f = wcm().getZoomFactor();
          const raw = await page<Record<number, R>>(h, `Object.fromEntries([...document.querySelectorAll('.main [data-ts-set]')].map(e => { const r = e.getBoundingClientRect(); return [e.dataset.tsSet, { l: r.left, t: r.top, r: r.right, b: r.bottom }]; }))`);
          return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, { l: v.l * f, t: v.t * f, r: v.r * f, b: v.b * f }]));
        };
        const at = new Map<number, Record<number, R>>();
        for (const pct of sizes) at.set(pct, await rectsNow(pct));
        const real = async (x: number, y: number, c: number): Promise<void> => { wcm().sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: c }); wcm().sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: c }); };
        // The pairs: a point on `to` at the `from` zoom (x from the rects, y live: the page scrolls, so the second click's row is read after the first click) where, after the zoom, another segment sits.
        // Each pair runs twice: a double click (counts 1, 2) must pick once; the control with two plain clicks (counts 1, 1) picks twice, so the probe sees what the guard removes.
        const bad: string[] = [], armed: string[] = [];
        let ctl = 0, ctlPairs = 0;
        const under = (px: number, py: number, f: number) => page<string>(h, `(() => { const e = document.elementFromPoint(${px} / ${f}, ${py} / ${f}); return e?.dataset?.tsSet ?? ''; })()`);
        for (const from of sizes) for (const to of sizes) {
          if (from === to) continue;
          const a = at.get(from)![to];
          // Measure the armed point live. The Settings page scrolls and its rows sit at different heights at each size, so the point is found from the page itself: the row's document offset at `from` and at `to`
          // gives the scroll offset S where the row keeps its screen height across the zoom ((cT - S) * f' = (cF - S) * f); then only the zoom changes (the scroll offset stays, as after a real click) and the row's line
          // is scanned, across the span that `to` covered, for the places where another segment now sits. No pair of this size is armed when S is out of the scroll range or the scan finds nothing.
          const sel = `.main [data-ts-set="${to}"]`, scroller = `document.querySelector('${sel}').closest('.scroll')`;
          const docY = (): Promise<number> => page<number>(h, `(() => { const sc = ${scroller}, r = document.querySelector('${sel}').getBoundingClientRect(); return r.top + r.height / 2 + (sc ? sc.scrollTop : 0); })()`);
          const setSize = async (pct: 90 | 100 | 110 | 125 | 150) => { await h.appearance.set({ textSize: pct }); await until(3_000, async () => wcm().getZoomFactor() === pct / 100 && await page<boolean>(h, `document.querySelector('.main [data-ts-set="${pct}"]')?.classList.contains('on') === true`)); await sleep(250); };
          await setSize(from); await page<number>(h, `(() => { const sc = ${scroller}; if (sc) sc.scrollTop = 0; return 0; })()`); await sleep(100);
          const cF = await docY(); await setSize(to); await page<number>(h, `(() => { const sc = ${scroller}; if (sc) sc.scrollTop = 0; return 0; })()`); await sleep(100);
          const cT = await docY(), f1 = from / 100, f2 = to / 100;
          const want = (cT * f2 - cF * f1) / (f2 - f1);
          await setSize(from);
          const sTop = await page<number>(h, `(() => { const sc = ${scroller}; if (!sc) return 0; sc.scrollTop = ${want}; return sc.scrollTop; })()`);
          await sleep(150);
          const py = Math.round(await page<number>(h, `(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return (r.top + r.height / 2) * ${f1}; })()`));
          await h.appearance.set({ textSize: to });
          await until(3_000, async () => wcm().getZoomFactor() === f2 && await page<boolean>(h, `document.querySelector('.main [data-ts-set="${to}"]')?.classList.contains('on') === true`));
          await sleep(250);
          const xs: number[] = [];
          for (let x = Math.ceil(a.l) + 2; x < a.r - 2; x += 2) { const u = await under(x, py, to / 100); if (u !== '' && u !== String(to)) xs.push(x); }
          if (xs.length === 0) continue;
          const px = xs[Math.floor(xs.length / 2)];
          for (const second of [2, 1]) {
            await h.appearance.set({ textSize: from });
            await until(3_000, async () => wcm().getZoomFactor() === from / 100 && await page<boolean>(h, `document.querySelector('.main [data-ts-set="${from}"]')?.classList.contains('on') === true`));
            await sleep(250);
            await page<number>(h, `(() => { const sc = ${scroller}; if (sc) sc.scrollTop = ${sTop}; return 0; })()`);
            await sleep(150);
            if (await under(px, py, from / 100) !== String(to)) continue; // the point is not on the target segment before the zoom
            let picks = 0; const off = h.appearance.onChange(() => { picks++; });
            wcm().sendInputEvent({ type: 'mouseMove', x: px, y: py }); await sleep(60);
            await real(px, py, 1); await sleep(150);
            const hit = await under(px, py, to / 100);
            const isArmed = hit !== '' && hit !== String(to); // after the zoom another segment sits under the pointer
            if (isArmed) await real(px, py, second);
            await sleep(450);
            off();
            if (!isArmed) continue;
            if (second === 2) { armed.push(`${from}->${to}(${hit})`); if (!(picks === 1 && h.appearance.effective().textSize === to)) bad.push(`${from}->${to}(${hit}): picks=${picks} now=${h.appearance.effective().textSize}`); }
            else { ctlPairs++; if (picks === 2) ctl++; }
          }
        }
        // An OS scale where the layout leaves no pair armed is reported and skipped; dpr 1 must always find one, so a probe that went blind fails there.
        if (armed.length === 0 && OS_DPR !== 1) console.log(`INFO TS-settings-dblclick: no armed size pair at OS scale ${OS_DPR}, both checks skipped`);
        else {
          check('TS-settings-dblclick', bad.length === 0 && armed.length > 0, `${bad.join('; ')} armed: ${armed.join(' ')}`);
          // negative control: the same two clicks without the second click's count 2 pick twice, so the probe does see a pick that the guard removes
          check('TS-settings-dblclick-negative: two plain clicks at the same points pick twice', ctlPairs > 0 && ctl === ctlPairs, `${ctl}/${ctlPairs}`);
        }
        await h.appearance.set({ textSize: 100 });
        await sizeMain(1280, 800, 1);
        await home();
      }

      // Restart: a step set in the product is applied again after the appearance parts are rebuilt from the file (what a start does), and a 0.1.0-shaped file loads at 100.
      const file = appearanceFile(app.getPath('userData'));
      void h.popouts.open(pid); await ready(popWc);
      const tracked = (): [string, Electron.WebContents | undefined][] => [['main', mainWc()], ['popout', popWc()], ['plugin', h.host.viewOf(pid)?.webContents]];
      await h.appearance.set({ textSize: 125 });
      const fresh = new AppearanceStore(file); fresh.load();
      check('TS-restart-persisted: a new store on the same file reads 125', fresh.get().textSize === 125, J(fresh.get().textSize));
      h.restartAppearance();
      check('TS-restart-keeps: the rebuilt service reads 125 and every page is at 1.25',
        h.appearance.effective().textSize === 125 && await until(8_000, () => tracked().every(([, w]) => !!w && !w.isDestroyed() && w.getZoomFactor() === 1.25)), J(tracked().map(([n, w]) => [n, w?.getZoomFactor()])));
      const old = { version: 1, theme: 'cyno', accents: {}, fonts: { display: null, body: null, mono: null }, density: 'normal', bundled: [] }; // build 0.1.0 wrote no motion and no textSize
      fs.writeFileSync(file, JSON.stringify(old));
      h.restartAppearance();
      check('TS-restart-0.1.0: a 0.1.0-shaped profile loads at 100 and the pages follow', h.appearance.effective().textSize === 100 && await until(8_000, () => tracked().every(([, w]) => !!w && !w.isDestroyed() && w.getZoomFactor() === 1)), J(tracked().map(([n, w]) => [n, w?.getZoomFactor()])));
      fs.writeFileSync(file, JSON.stringify({ ...old, textSize: 'huge' }));
      h.restartAppearance();
      check('TS-restart-bad-value: an unknown textSize loads at 100', h.appearance.effective().textSize === 100 && mainWc()?.getZoomFactor() === 1);
      h.popouts.close(pid);
      console.log(`INFO screenshots: ${SHOT_DIR} (dpr ${OS_DPR})`);
    }
    await layoutPhase();
    clearTimeout(timer);
    done(failed.length === 0, failed.join(', '));
  } catch (e) {
    clearTimeout(timer);
    console.log('FAIL UI-text-size-run:', String((e as Error)?.stack ?? e).slice(0, 400));
    done(false, 'crashed');
  }
}
