// Motion checks: toast. The test notification's toast window at a bottom corner (`mo-rise` 180 ms) and at a top corner
// (`data-edge="top"`, `mo-drop`); Reduced fades in 120 ms, Off in 0. Each check restores the level to "follow the system" when it ends.
import type { WebContents } from 'electron';
import { until } from './testmode-ui';
import { durations, followSystem, restore, setLevel, type Level, type MotionCtx } from './testmode-motion';

const J = JSON.stringify;
const run = <T>(wc: WebContents, code: string): Promise<T> => wc.executeJavaScript(code) as Promise<T>;

export async function toastChecks(c: MotionCtx): Promise<void> {
  const { h, check } = c;
  const main = h.mainWindow.hostView()!.webContents;
  const page = (): WebContents | undefined => h.toasts.open()[0]?.view.webContents;
  followSystem(c);
  try {
    h.toasts.setSnapshot(async () => null); // never read real EVE windows
    const corner = async (cn: 'br' | 'tr'): Promise<boolean> => run<boolean>(main, `window.evecyno.call('toastpos.set', { screen: 'main', corner: ${J(cn)} }).then(() => true, () => false)`);
    const show = async (): Promise<WebContents | undefined> => {
      h.toasts.closeAll();
      await until(5_000, async () => h.toasts.open().length === 0);
      h.host.notifications.sample();
      await until(8_000, async () => { const p = page(); try { return !!p && (await run<string | undefined>(p, 'document.body.dataset.booted')) === 'true'; } catch { return false; } });
      return page();
    };
    for (const level of ['full', 'reduced', 'off'] as const satisfies readonly Level[]) {
      await setLevel(c, level);
      const dur = level === 'full' ? 0.18 : level === 'reduced' ? 0.12 : 0;
      for (const cn of ['br', 'tr'] as const) {
        if (level !== 'full' && cn === 'tr') continue; // the edge hook is level independent: one top-corner pass is enough
        await corner(cn);
        const p = await show();
        const edge = p ? await run<string | null>(p, `document.querySelector('.toast')?.getAttribute('data-edge') ?? null`) : 'none';
        const d = p ? await durations(p, '.toast') : null;
        const name = p ? await run<string>(p, `getComputedStyle(document.querySelector('.toast')).animationName`) : '';
        const wantName = cn === 'tr' ? 'mo-drop' : 'mo-rise';
        const ok = !!p && !!d && d.animation[0] === dur && (cn === 'tr' ? edge === 'top' : edge === null) && (level === 'off' || name === wantName);
        check(`UI-mo-m6-in-${cn}-${level}`, ok, J([edge, d, name]));
      }
    }
    h.toasts.closeAll();
  } finally {
    await run(main, `window.evecyno.call('toastpos.set', { screen: 'game', corner: 'br' }).then(() => true, () => false)`).catch(() => false);
    await restore(c);
  }
}
