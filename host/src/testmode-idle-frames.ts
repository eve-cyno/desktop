// --test=idle-frames (test builds only; a `./test.sh --perf` step, never part of the headless gate): an idle main window presents no frames.
// Loops at idle: UI-mo-idle counted running animations (UI-mo-idle); this counts the frames the compositor presents, for 30 s,
// at Full, on Home and on Settings. A control runs first: an injected infinite animation must produce >= 5 frames in 2 s on both counters (the frame subscription and the CDP DrawFrame trace), or the step fails loudly.
// The first control injected a <style> element, which the host page's CSP blocks: the loop never ran and the counters read 0 (PC --perf, 2026-11-19); the loop is now set through the CSSOM.
// Nothing here prints a character name or id.
import type { WebContents } from 'electron';
import type { ProductHandle, StartProduct } from './testmode-tray';
import { booted, loaded, page, reporter, until } from './testmode-ui';
import { allowAll, done } from './testmodes';
import { attachDebugger, endEmulation } from './testmode-motion';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
/** The settle time after a page change before counting (first paint and entry transitions end inside it). */
export const SETTLE_MS = 2_000;
/** The frame a new subscription asks for arrives inside this; it is not counted. */
const SUBSCRIBE_MS = 500;
/** The idle window the plan fixes. */
export const WINDOW_MS = 30_000;
/** The control: a loop injected on purpose. It must present at least this many frames in CONTROL_MS. */
const CONTROL_MS = 2_000;
const CONTROL_MIN = 5;

/** Presented (dirty) frames of `wc` in `ms`, from the compositor's frame subscription (it counts under Xvfb too: 60 frames in 2 s for the forced loop, 2026-11-19). */
export async function presentedFrames(wc: WebContents, ms: number): Promise<number> {
  let n = 0;
  let counting = false;
  wc.beginFrameSubscription(true, () => { if (counting) n++; });
  try { await sleep(SUBSCRIBE_MS); counting = true; await sleep(ms); } finally { wc.endFrameSubscription(); }   // the subscription itself asks for one frame: it is not the page's
  return n;
}

/** `Animation.animationStarted` events in `ms` (CDP); null when the debugger cannot attach. */
export async function animationsStarted(wc: WebContents, ms: number): Promise<number | null> {
  let n = 0;
  const onMsg = (_e: unknown, method: string): void => { if (method === 'Animation.animationStarted') n++; };
  try {
    attachDebugger(wc);
    wc.debugger.on('message', onMsg);
    await wc.debugger.sendCommand('Animation.enable');
    await sleep(ms);
    await wc.debugger.sendCommand('Animation.disable');
    return n;
  } catch { return null; } finally { wc.debugger.removeListener('message', onMsg); }
}

/** `DrawFrame` events of the trace (CDP Tracing, category `disabled-by-default-devtools.timeline.frame`) in `ms`, all views of the app: the compositor's own draw count, independent of the display's refresh rate (0 is 0). null when tracing cannot run. */
export async function drawnFrames(wc: WebContents, ms: number): Promise<number | null> {
  let n = 0;
  let counting = false;
  const onMsg = (_e: unknown, method: string, params?: { value?: Array<{ name?: string }> }): void => {
    if (method === 'Tracing.dataCollected' && counting) for (const ev of params?.value ?? []) if (ev.name === 'DrawFrame') n++;
  };
  try {
    attachDebugger(wc);
    wc.debugger.on('message', onMsg);
    await wc.debugger.sendCommand('Tracing.start', { traceConfig: { includedCategories: ['disabled-by-default-devtools.timeline.frame'] }, transferMode: 'ReportEvents' });
    await sleep(SUBSCRIBE_MS);   // starting the trace is not the page's frame
    counting = true;
    await sleep(ms);
    const complete = new Promise<void>(r => { const f = (_e: unknown, m: string): void => { if (m === 'Tracing.tracingComplete') { wc.debugger.removeListener('message', f); r(); } }; wc.debugger.on('message', f); });
    await wc.debugger.sendCommand('Tracing.end');
    await Promise.race([complete, sleep(10_000)]);
    return n;
  } catch { return null; } finally { wc.debugger.removeListener('message', onMsg); }
}

/** A loop the way the product writes one: it runs only where `--loop` says so (Full), so it is the defect this guards against, a loop that runs while idle at Full.
 *  It is set through the CSSOM: the host page's CSP forbids an injected <style> element, which left the first version of this control with no animation at all. */
const LOOP_ON = `(() => { const m = document.querySelector('.tb .cyno-mark'); if (!m) return false; m.style.setProperty('animation', 'cyno-pulse 3s infinite', 'important'); m.style.setProperty('animation-play-state', 'var(--loop)', 'important'); return true; })()`;
const LOOP_OFF = `(() => { const m = document.querySelector('.tb .cyno-mark'); if (m) { m.style.removeProperty('animation'); m.style.removeProperty('animation-play-state'); } return true; })()`;

export async function runIdleFramesTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const report = reporter(failed);
  const check = (name: string, ok: boolean, extra = ''): void => report(name, ok, extra);
  let h0: ProductHandle | undefined;
  const timer = setTimeout(() => done(false, 'timeout'), 240_000);
  try {
    h0 = await start({ hidden: false, dirs: [], prompter: allowAll() });
    const h = h0;
    const J = JSON.stringify;
    h.main()!.setBounds({ x: 100, y: 100, width: 1280, height: 900 });
    check('IF-load', await until(15_000, () => loaded(h)) && await until(15_000, () => booted(h)));
    const wc = h.mainWindow.hostView()!.webContents;
    const js = (code: string) => page<unknown>(h, code);

    // Full, set explicitly: a test build starts at Off (themes/wire.ts), where every loop is paused and the count would prove nothing. The page must read `data-motion="full"` before any count.
    h.appearance.setTestDefault(null);
    await js(`window.evecyno.call('appearance.set', { motion: 'full' }).then(() => true, () => false)`);
    const atFull = await until(5_000, async () => (await js(`document.documentElement.getAttribute('data-motion')`)) === 'full');
    check('IF-full', atFull, String(await js(`document.documentElement.getAttribute('data-motion')`)));
    if (!atFull) throw new Error('the page is not at Full: nothing below would measure the idle loops');
    const goto = async (title: string): Promise<void> => { await js(`document.querySelector('.rail .ri.host[title=${J(title)}]')?.click(); true`); await sleep(SETTLE_MS); };

    // IF-control: the counter sees a loop. Without this a count of 0 below could mean a broken subscription.
    await goto('Home');
    check('IF-loop-on', (await js(LOOP_ON)) === true && ((await js(`document.getAnimations().length`)) as number) > 0, 'the control loop is running');
    const t0 = await js(`document.getAnimations().map(x => x.currentTime)`) as number[];
    const [looped, drawn] = await Promise.all([presentedFrames(wc, CONTROL_MS), drawnFrames(wc, CONTROL_MS)]);
    const t1 = await js(`document.getAnimations().map(x => x.currentTime)`) as number[];
    await js(LOOP_OFF);
    const advanced = t0.length > 0 && t1.length === t0.length && t1.every((t, i) => t > t0[i]);
    check('IF-control', looped >= CONTROL_MIN && (drawn ?? 0) >= CONTROL_MIN && advanced, J({ subscribed: looped, drawFrames: drawn, ms: CONTROL_MS, want: CONTROL_MIN, animationTimeAdvanced: advanced }));
    if (looped < CONTROL_MIN || (drawn ?? 0) < CONTROL_MIN || !advanced) throw new Error('the counters did not see the forced loop: every idle 0 below would prove nothing');

    for (const [name, title] of [['home', 'Home'], ['settings', 'Settings']] as const) {
      await goto(title);
      const [frames, drawFrames, started] = await Promise.all([presentedFrames(wc, WINDOW_MS), drawnFrames(wc, WINDOW_MS), animationsStarted(wc, WINDOW_MS)]);
      check(`IF-idle-${name}`, frames === 0 && drawFrames === 0 && started === 0, J({ frames, drawFrames, animationsStarted: started, ms: WINDOW_MS }));
    }
  } catch (e) {
    check('IF-run', false, String((e as Error)?.message ?? e));
  } finally {
    try { if (h0) await page(h0, `window.evecyno.call('appearance.set', { motion: null }).then(() => true, () => false)`); h0?.appearance.setTestDefault('off'); } catch { /* the run ends anyway */ }
    endEmulation();
    clearTimeout(timer);
  }
  done(failed.length === 0, failed.length ? `failed: ${failed.join(', ')}` : '');
}
