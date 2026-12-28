// Motion checks: surfaces. A tile menu (`mo-pop` from the anchor corner, `--mo-origin`, placement measured on the untransformed
// box), the palette (`mo-drop`), a confirm dialog (scrim `mo-in`, `.dlg` `mo-rise`) and an Off pop-out. Each check restores the level to "follow the system" when it ends.
import type { WebContents } from 'electron';
import { click, until } from './testmode-ui';
import { durations, followSystem, restore, running, setLevel, settled, type Level, type MotionCtx } from './testmode-motion';

const J = JSON.stringify;
const run = <T>(wc: WebContents, code: string): Promise<T> => wc.executeJavaScript(code) as Promise<T>;

const LEVELS: readonly Level[] = ['full', 'reduced', 'off'];
/** Seconds: [menu, palette, scrim, dialog] per level (Reduced fades everything in 120 ms, Off in 0). */
const WANT: Record<Level, [number, number, number, number]> = { full: [0.12, 0.18, 0.18, 0.24], reduced: [0.12, 0.12, 0.12, 0.12], off: [0, 0, 0, 0] };

export async function surfaceChecks(c: MotionCtx): Promise<void> {
  const { h, check } = c;
  const wc = h.mainWindow.hostView()!.webContents;
  const q = <T>(js: string) => run<T>(wc, js);
  followSystem(c);
  try {
    await q(`document.querySelector('.rail .ri.host[title="Home"]')?.click(), true`);
    const id = (await until(5_000, () => q<boolean>(`!!document.querySelector('.tiles .tile[data-id]')`))) ? await q<string | null>(`document.querySelector('.tiles .tile[data-id]').dataset.id`) : null;
    const closeAll = async (): Promise<void> => {
      await q(`(() => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); document.body.click(); /* a real press is followed by its click: the one a closing menu swallows */ document.querySelector('.scrim .pal, .pal')?.closest('.win')?.querySelector(':scope > .scrim')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); document.querySelectorAll('.win > .scrim').forEach(s => s.remove()); return true; })()`);
      await until(2_000, () => q<boolean>(`!document.querySelector('.menu, .pal')`));
    };
    for (const level of LEVELS) {
      await setLevel(c, level);
      await until(1_000, () => q<boolean>(`document.documentElement.getAttribute('data-motion') === ${J(level)}`));
      const want = WANT[level];

      // UI-mo-m4-menu
      if (!id) check(`UI-mo-m4-menu-${level}`, false, 'no tile');
      else {
        // Opened in the window's bottom right corner: the clamp has to move the menu, and it measures the box while `mo-pop` still scales it (96 % at Full).
        await q(`document.querySelector('.tile[data-id="${id}"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: window.innerWidth - 2, clientY: window.innerHeight - 2 })), true`);
        const up = await until(5_000, () => q<boolean>(`!!document.querySelector('.win > .menu')`));
        const d = up ? await durations(wc, '.win > .menu') : null;
        const done = up && await settled(wc, '.win > .menu');
        const late = up ? await q<number[]>(`(() => { const r = document.querySelector('.win > .menu').getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom, window.innerWidth, window.innerHeight]; })()`) : [];
        const origin = up ? await q<string>(`document.querySelector('.win > .menu').style.getPropertyValue('--mo-origin')`) : '';
        // The settled box lies inside the window, 4 px (+-1) from its bottom right corner (the clamp measured the scaled box at Full and left it up to 10 px past the edge; it once wrote window coordinates into the padded `.win`, 2 px low), and grows from there.
        const inside = late.length === 6 && [late[4] - late[2], late[5] - late[3]].every(m => m >= 3 && m <= 5) && late[0] >= 4 && late[1] >= 4;
        check(`UI-mo-m4-menu-${level}`, up && !!d && d.animation[0] === want[0] && origin === '100% 100%' && done && inside, J([d, origin, late]));
        if (level === 'off') { const r = await running(wc, '.win > .menu'); check('UI-mo-off-menu', r.count === 0, J(r)); }
        await closeAll();
      }

      // UI-mo-m4-pal
      await q(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true })), true`);
      const pal = await until(5_000, () => q<boolean>(`!!document.querySelector('.pal input')`));
      const dp = pal ? await durations(wc, '.pal') : null;
      check(`UI-mo-m4-pal-${level}`, pal && !!dp && dp.animation[0] === want[1], J(dp));
      await closeAll();

      // UI-mo-m4-dlg: a real confirm dialog from the page's own template, on the scrim of a dialog.
      await q(`(() => { const s = document.createElement('div'); s.className = 'scrim'; s.id = 'mo-dlg'; s.append(document.querySelector('template[data-t="set-dlg-remove"]').content.cloneNode(true)); document.querySelector('.win').append(s); return true; })()`);
      const ds = await durations(wc, '#mo-dlg'), dd = await durations(wc, '#mo-dlg .dlg');
      check(`UI-mo-m4-dlg-${level}`, !!ds && !!dd && ds.animation[0] === want[2] && dd.animation[0] === want[3], J([ds, dd]));
      await q(`document.getElementById('mo-dlg')?.remove(), true`);
    }

    // UI-mo-m4-under: the plugin view's header menu and its permission list sit 4 px under their opener, right edges together (`under()` in menus.ts: `r.bottom + 4`),
    // measured after the pop has settled, at Full and at Off.
    const live = await q<string | null>(`document.querySelector('.tiles .tile[data-id]:not(:has(.sbox))')?.dataset.id ?? null`);
    if (!live) check('UI-mo-m4-under', false, 'no running plugin');
    else {
      await q(`document.querySelector('.rail .ri.host[title="Home"]')?.click(), true`);
      await until(3_000, () => q<boolean>(`!!document.querySelector('.tiles .tile[data-id="${live}"]')`));
      await click(h, `.tiles .tile[data-id="${live}"]`);
      const opened = await until(5_000, () => q<boolean>(`document.querySelector('.main')?.dataset.route === 'plugin' && !!document.querySelector('.fh .ib[title="Menu"]') && !!document.querySelector('.fh .perm')`));
      const gaps: unknown[] = [['opened', opened, await q<string>(`document.querySelector('.main')?.dataset.route + '|' + !!document.querySelector('.fh .ib[title="Menu"]') + '|' + !!document.querySelector('.fh .perm')`)]];
      let good = opened;
      for (const level of ['full', 'off'] as const) {
        await setLevel(c, level);
        await until(1_000, () => q<boolean>(`document.documentElement.getAttribute('data-motion') === ${J(level)}`));
        for (const opener of ['.fh .ib[title="Menu"]', '.fh .perm']) {
          await until(2_000, async () => (await running(wc, '.main > .mo-page, .main > .mo-page *')).count === 0); // the page has risen: the opener stands where the menu is placed
          await new Promise(r => setTimeout(r, 300));
          await click(h, opener);
          const up = await until(3_000, () => q<boolean>(`!!document.querySelector('.menu')`)); // the first click must open it: no retry
          if (up) await settled(wc, '.menu');
          const m = up ? await q<{ gap: number; edge: number; w: number } | null>(`(() => { const o = document.querySelector(${J(opener)}).getBoundingClientRect(), m = document.querySelector('.menu').getBoundingClientRect();
            return { gap: m.top - o.bottom, edge: m.right - o.right, w: m.width }; })()`) : null;
          gaps.push([level, opener, m]);
          good = good && !!m && Math.abs(m.gap - 4) <= 0.5 && Math.abs(m.edge) <= 0.5 && m.w > 0;
          await closeAll();
        }
      }
      check('UI-mo-m4-under', good, J(gaps));

      // UI-mo-m4-under-rise: a menu opened while the page is still rising stands 4 px under where the opener ends up (the opener's box without the page's 8 px shift, as the plugin slot is measured).
      await setLevel(c, 'full');
      await until(1_000, () => q<boolean>(`document.documentElement.getAttribute('data-motion') === 'full'`));
      await until(2_000, async () => (await running(wc, '.main > .mo-page, .main > .mo-page *')).count === 0);
      await q(`(() => { const pg = document.querySelector('.main > .mo-page'); pg.style.animation = 'none'; void pg.offsetWidth; pg.style.animation = 'mo-rise 10s var(--ease-out) paused'; return true; })()`); // held in its first frame, 8 px low
      await click(h, '.fh .ib[title="Menu"]');
      const upR = await until(3_000, () => q<boolean>(`!!document.querySelector('.menu')`));
      const rise = upR ? await q<{ shift: number; gap: number }>(`(() => { const pg = document.querySelector('.main > .mo-page'), shift = new DOMMatrixReadOnly(getComputedStyle(pg).transform).f;
        const o = document.querySelector('.fh .ib[title="Menu"]').getBoundingClientRect(), m = document.querySelector('.menu').getBoundingClientRect(); return { shift, gap: m.top - (o.bottom - shift) }; })()`) : null;
      check('UI-mo-m4-under-rise', upR && !!rise && rise.shift > 7 && Math.abs(rise.gap - 4) <= 0.5, J(rise));
      await closeAll();
      await q(`(() => { const pg = document.querySelector('.main > .mo-page'); if (pg) pg.style.animation = ''; return true; })()`);
      await q(`document.querySelector('.rail .ri.host[title="Home"]')?.click(), true`);
    }

    // UI-mo-off-popout: at Off a pop-out's menu and dialog run nothing above 0 s.
    await setLevel(c, 'off');
    const pop = c.pages()[1];
    if (!pop || pop.isDestroyed()) check('UI-mo-off-popout', false, 'no pop-out page');
    else {
      await until(1_000, () => run<boolean>(pop, `document.documentElement.getAttribute('data-motion') === 'off'`));
      await run(pop, `(() => { const d = document.createElement('div'); d.id = 'mo-probe'; d.setAttribute('aria-hidden', 'true'); d.style.cssText = 'position:absolute;left:-9999px;visibility:hidden';
        d.innerHTML = '<div class="menu"></div><div class="scrim"><div class="dlg"></div></div>'; document.body.append(d); return true; })()`);
      const m = await durations(pop, '#mo-probe .menu'), s = await durations(pop, '#mo-probe .scrim'), g = await durations(pop, '#mo-probe .dlg');
      await run(pop, `document.getElementById('mo-probe')?.remove(), true`);
      check('UI-mo-off-popout', !!m && !!s && !!g && [m, s, g].every(x => x.animation[0] === 0), J([m, s, g]));
    }
  } finally {
    await restore(c);
  }
}
