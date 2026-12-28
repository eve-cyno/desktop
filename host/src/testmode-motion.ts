// The motion level through the real pages: the harness the motion checks share, and the `UI-mo-attr-*`
// checks of the level itself. `--test=ui-themes` runs `motionChecks` after `appearancePageChecks`.
//
// Test builds run every existing GUI mode at motion Off (the service's test default, `EVE_CYNO_TEST_MOTION=follow` turns it off), so those
// modes stay deterministic under load. A check that tests motion itself calls `followSystem` first, which clears that default, and puts it
// back with `restore` when it ends. Each check ends with the level set to "follow the system".
import type { WebContents } from 'electron';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import type { PluginHost } from './plugins';
import type { AppearanceCtx } from './testmode-appearance';
import { until } from './testmode-ui';
import { switchChecks } from './testmode-motion-switch';
import { busyChecks } from './testmode-motion-busy';
import { homeChecks } from './testmode-motion-home';
import { pageChecks } from './testmode-motion-pages';
import { statusChecks } from './testmode-motion-status';
import { surfaceChecks } from './testmode-motion-surfaces';
import { toastChecks } from './testmode-motion-toast';
import { promptChecks } from './testmode-motion-prompt';
import { exitChecks } from './testmode-motion-exits';

export type MotionCtx = AppearanceCtx;
export type Level = 'full' | 'reduced' | 'off';

const J = JSON.stringify;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

const run = <T>(wc: WebContents, code: string): Promise<T> => wc.executeJavaScript(code) as Promise<T>;
const open = (c: MotionCtx): WebContents[] => c.pages().filter((w): w is WebContents => !!w && !w.isDestroyed() && w.getURL().startsWith('eve-host://app/'));
const mainPage = (c: MotionCtx): WebContents => c.h.mainWindow.hostView()!.webContents;

/** The level (or null: follow the system) stored through the host call, as the Settings page does. */
export async function setLevel(c: MotionCtx, level: Level | null): Promise<boolean> {
  const r = await run<{ ok: boolean }>(mainPage(c), `window.evecyno.call('appearance.set', ${J({ motion: level })}).then(() => ({ ok: true }), () => ({ ok: false }))`);
  return r.ok;
}

/** The first checks of a motion run: clears the test default (Off) so "follow the system" really follows it. Pair with `restore`. */
export function followSystem(c: MotionCtx): void { c.h.appearance.setTestDefault(null); }
/** Puts the test default back (existing GUI modes run at Off) and the stored choice to "follow". */
export async function restore(c: MotionCtx): Promise<void> { await setLevel(c, null); c.h.appearance.setTestDefault('off'); }

let levelSeq = 0;
/** The host level of a plugin test host (one with no appearance service): `themeFor` answers `base` with `motion: level` and every page gets `theme.changed` (the name differs each time: the host does not resend an identical theme). Returns nothing: a check puts the level back by calling it again. */
export function setPluginLevel(host: PluginHost, base: () => ThemeInfo, level: Level | null): void {
  const tag = ++levelSeq;
  host.themeFor = () => { const { motion: _drop, ...rest } = base(); return level === null ? { ...rest, name: `${rest.name} m${tag}` } as ThemeInfo : { ...rest, name: `${rest.name} m${tag}`, motion: level }; };
  host.broadcast('theme.changed', id => host.themeOf(id));
}

const attached = new Map<WebContents, boolean>();
/** `prefers-reduced-motion` emulation on one page (CDP `Emulation.setEmulatedMedia`, as `UI-ov-reorder-reduced-motion` does). It lasts while the debugger stays attached. */
export async function emulateReduce(wc: WebContents, on: boolean): Promise<boolean> {
  try {
    attachDebugger(wc);
    await wc.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: on ? 'reduce' : 'no-preference' }] });
    return true;
  } catch { return false; }
}
/** Attaches the debugger to a page unless it is attached; one this harness attached is detached by `endEmulation`, so no check leaves it on a page. */
export function attachDebugger(wc: WebContents): void {
  if (!wc.debugger.isAttached()) { wc.debugger.attach('1.3'); attached.set(wc, true); }
}
/** Ends every emulation this harness started. */
export function endEmulation(): void {
  for (const wc of attached.keys()) { try { if (!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach(); } catch { /* the page is gone */ } }
  attached.clear();
}

/** The running animations of the page (`document.getAnimations()` in play state `running`), optionally of the elements matching `selector`, with their names. */
export function running(wc: WebContents, selector?: string): Promise<{ count: number; names: string[] }> {
  return run(wc, `(() => { const sel = ${J(selector ?? null)}; const list = document.getAnimations().filter(a => a.playState === 'running' && (!sel || (a.effect && a.effect.target && a.effect.target.matches && a.effect.target.matches(sel))));
    return { count: list.length, names: list.map(a => a.animationName || a.transitionProperty || a.id || '?') }; })()`);
}

/** The computed animation and transition durations (seconds, one entry per listed value) of the first element matching `selector`, optionally of a pseudo-element. */
export function durations(wc: WebContents, selector: string, pseudo?: string): Promise<{ animation: number[]; transition: number[] } | null> {
  return run(wc, `(() => { const e = document.querySelector(${J(selector)}); if (!e) return null; const s = getComputedStyle(e, ${J(pseudo ?? null)});
    const n = v => v.split(',').map(x => parseFloat(x)); return { animation: n(s.animationDuration), transition: n(s.transitionDuration) }; })()`);
}

/** Waits until the animations of the element matching `selector` have finished (1 s cap). True when none runs at the end. */
export async function settled(wc: WebContents, selector: string): Promise<boolean> {
  const idle = async (): Promise<boolean> => (await running(wc, selector)).count === 0;
  return until(1_000, idle);
}

export async function motionChecks(c: MotionCtx): Promise<void> {
  await attrChecks(c);
  await switchChecks(c);
  await busyChecks(c);
  await homeChecks(c);
  await pageChecks(c);
  await statusChecks(c);
  await surfaceChecks(c);
  await toastChecks(c);
  await promptChecks(c);
  await exitChecks(c);
}

async function attrChecks(c: MotionCtx): Promise<void> {
  const { check } = c;
  const levels = async (): Promise<(string | null)[]> => Promise.all(open(c).map(wc => run<string | null>(wc, `document.documentElement.getAttribute('data-motion')`).catch(() => 'ERR')));
  const allAre = async (want: string, ms = 1_000): Promise<boolean> => until(ms, async () => { const l = await levels(); return l.length > 0 && l.every(x => x === want); });
  const main = mainPage(c);
  // An existing GUI mode runs at Off until a check asks to follow the system.
  check('UI-mo-test-default-off', await allAre('off', 2_000) && c.h.appearance.effective().motionChoice === null, J(await levels()));
  followSystem(c);
  try {
    await setLevel(c, null);
    // UI-mo-attr-default: no stored choice, no emulated reduce.
    await emulateReduce(main, false);
    const dflt = await allAre('full', 2_000);
    check('UI-mo-attr-default', dflt && open(c).length > 0, J(await levels()));

    // UI-mo-attr-system: the emulated system setting reaches every page within 1 s, and goes back when the emulation ends.
    const on = await emulateReduce(main, true);
    const reduced = on && await allAre('reduced');
    await emulateReduce(main, false);
    const back = await allAre('full');
    check('UI-mo-attr-system', reduced && back, J([reduced, back, await levels()]));

    // UI-mo-attr-stored: a stored Off wins over the emulated system; null follows again.
    await emulateReduce(main, true);
    const set = await setLevel(c, 'off');
    await sleep(150);
    const stored = set && await allAre('off');
    await emulateReduce(main, false);
    await sleep(150);
    const still = await allAre('off');
    await setLevel(c, null);
    await emulateReduce(main, true);
    const follows = await allAre('reduced');
    await emulateReduce(main, false);
    const fullAgain = await allAre('full');
    check('UI-mo-attr-stored', stored && still && follows && fullAgain, J([stored, still, follows, fullAgain]));
  } finally {
    endEmulation();
    await restore(c);
  }
}
