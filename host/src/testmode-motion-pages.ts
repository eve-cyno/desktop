// Motion checks: page and tab changes. A rail click puts the new page body in one `div.mo-page` child of `.main` (it
// rises and fades in, the old one goes at once; the chrome never moves); in Settings the `.snav` and its `.snav-mark` stay and the mark slides, the page
// flips `data-rev`; a narrow window keeps its `.stabs` and the tab highlight changes at once; the plugin view page rises as a host frame while the
// native view is placed at its final box at once. UI-mo-m3-page, UI-mo-m3-snav, UI-mo-m3-narrow, UI-mo-m3-view, UI-mo-off-pages.
// Each check restores the level to "follow the system" when it ends.
import type { WebContents } from 'electron';
import { click, page, until } from './testmode-ui';
import { slotBounds } from './slotgeom';
import { durations, followSystem, restore, running, setLevel, type Level, type MotionCtx } from './testmode-motion';

const J = JSON.stringify;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
// The rise of a page body and the slide of the mark, per level: `--dur-2` (180 ms) at Full, 120 ms at Reduced (the mark's transition is x `--motion`, so 0), 0 at Off.
const RISE: Record<Level, number> = { full: 0.18, reduced: 0.12, off: 0 };
const SLIDE: Record<Level, number> = { full: 0.18, reduced: 0, off: 0 };
const LEVELS: readonly Level[] = ['full', 'reduced', 'off'];

export async function pageChecks(c: MotionCtx): Promise<void> {
  const { h, check } = c;
  const wc: WebContents = h.mainWindow.hostView()!.webContents;
  const q = <T>(js: string) => page<T>(h, js);
  const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
  const route = () => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
  const rail = async (title: string, want: (r: string | undefined) => boolean): Promise<boolean> => {
    await click(h, `.rail .ri.host[title="${title}"]`);
    return until(5_000, async () => want(await route()));
  };
  const toHome = (): Promise<boolean> => rail('Home', r => r === 'home');
  const toSettings = (): Promise<boolean> => rail('Settings', r => !!r && r.startsWith('settings:'));
  const mark = (sel: string, tag: string) => q(`(document.querySelector(${J(sel)}).__mo = ${J(tag)}, true)`);
  const same = (sel: string, tag: string) => q<boolean>(`document.querySelector(${J(sel)})?.__mo === ${J(tag)}`);
  const box = (sel: string) => q<number[] | null>(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
  const near = (a: number[] | null, b: number[] | null): boolean => !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) < 0.6);
  const pageSettled = async (): Promise<boolean> => until(1_500, async () => (await running(wc, '.main > .mo-page, .main > .mo-page *, .snav-mark, .spage')).count === 0);
  const startBounds = h.main()!.getBounds();
  const sizeTo = async (w: number, mode: string): Promise<boolean> => {
    h.main()!.setBounds({ ...startBounds, width: w });
    return until(5_000, async () => (await q<string | undefined>(`document.querySelector('.win').dataset.mode`)) === mode);
  };

  followSystem(c);
  try {
    // UI-mo-m3-page: Home to Settings to Home. Each pick makes a new `.mo-page` (the only child of `.main`) that plays `mo-rise` for the level's time; the title bar
    // and the rail have no animation; a redraw of the page that is already shown keeps its `.mo-page`.
    const bad: string[] = [];
    for (const level of LEVELS) {
      await setLevel(c, level);
      if (!(await toHome())) { bad.push(`${level}: no Home`); continue; }
      await mark('.main > .mo-page', 'home');
      if (!(await toSettings())) { bad.push(`${level}: no Settings`); continue; }
      const one = await q<number>(`document.querySelectorAll('.main > .mo-page').length`) === 1 && await q<number>(`document.querySelector('.main').children.length`) === 1;
      const fresh = !(await same('.main > .mo-page', 'home'));
      const d = await durations(wc, '.main > .mo-page');
      const tb = await durations(wc, '.tb'), rl = await durations(wc, '.rail');
      await pageSettled();
      await mark('.main > .mo-page', 'settings');
      if (!(await toHome())) { bad.push(`${level}: no Home again`); continue; }
      const dc = await durations(wc, '.main > .mo-page');
      const freshC = !(await same('.main > .mo-page', 'settings'));
      await pageSettled();
      await mark('.main > .mo-page', 'home2');
      await toHome(); // the same page again: nothing is rebuilt, nothing replays
      const kept = await same('.main > .mo-page', 'home2');
      const top = await durations(wc, '.top'); // the top bar is chrome: it never animates
      // Characters: the host's `overview.show` (the rail item brings the Characters window forward here, so the page's own route is driven by the event the host sends to main).
      await mark('.main > .mo-page', 'home3');
      h.server.emit('overview.show' as never, undefined as never, 'main');
      const onChars = await until(5_000, async () => (await route()) === 'characters');
      const ch = onChars ? await durations(wc, '.main > .mo-page') : null;
      const freshCh = onChars && !(await same('.main > .mo-page', 'home3'));
      await pageSettled();
      await toHome();
      const ok = one && fresh && freshC && !!top && top.animation.every(x => x === 0) && freshCh && !!ch && ch.animation[0] === RISE[level] && !!d && d.animation[0] === RISE[level] && !!dc && dc.animation[0] === RISE[level] && !!tb && tb.animation.every(x => x === 0) && !!rl && rl.animation.every(x => x === 0) && kept;
      if (!ok) bad.push(`${level}: ${J({ one, fresh, freshC, d, dc, tb, rl, kept, top, ch, freshCh })}`);
    }
    check('UI-mo-m3-page', bad.length === 0, bad.join(' | '));

    // UI-mo-m3-snav: a section pick keeps the `.snav` (and the whole shell), the mark's box is the picked item's box once it has settled, `.spage` flips `data-rev`,
    // and the mark's transition is 180 ms at Full, 0 at Reduced and Off. (Fail-first: red on the shell rebuild this task replaces: the `.snav` element changed.)
    const badNav: string[] = [];
    for (const level of LEVELS) {
      await setLevel(c, level);
      if (!(await toSettings()) || !(await until(3_000, () => exists('.snav .snav-mark')))) { badNav.push(`${level}: no snav`); continue; }
      await click(h, '.snav .si[data-page="characters"]');
      await until(3_000, async () => (await route()) === 'settings:characters');
      await pageSettled();
      await mark('.snav', 'nav');
      await mark('.spage', 'pg');
      const first = await q<string | null>(`document.querySelector('.snav').firstElementChild.className`);
      const dtr = await durations(wc, '.snav-mark');
      const seen: string[] = [];
      for (const pg of ['privacy', 'appearance', 'characters']) {
        const rev0 = await q<string | null>(`document.querySelector('.spage').getAttribute('data-rev')`);
        await click(h, `.snav .si[data-page="${pg}"]`);
        await until(3_000, async () => (await route()) === `settings:${pg}`);
        const rev1 = await q<string | null>(`document.querySelector('.spage').getAttribute('data-rev')`);
        const anim = await durations(wc, '.spage');
        await pageSettled();
        const m = await box('.snav-mark'), on = await box('.snav .si.on');
        const at = await q<string>(`document.querySelector('.snav-mark').style.getPropertyValue('--at')`);
        const idx = await q<number>(`[...document.querySelectorAll('.snav .si:not([hidden])')].findIndex(e => e.classList.contains('on'))`);
        const kept = await same('.snav', 'nav') && await same('.spage', 'pg');
        const hl = await q<string>(`getComputedStyle(document.querySelector('.snav .si.on')).boxShadow`);
        const good = kept && near(m, on) && !!rev1 && rev1 !== rev0 && Number(at) === idx && !!anim && anim.animation[0] === RISE[level] && hl === 'none';
        if (!good) seen.push(`${pg}: ${J({ kept, m, on, rev0, rev1, at, idx, anim, hl })}`);
      }
      if (first !== 'snav-mark' || !dtr || dtr.transition[0] !== SLIDE[level] || seen.length > 0) badNav.push(`${level}: ${J({ first, dtr })} ${seen.join(' ; ')}`);
    }
    check('UI-mo-m3-snav', badNav.length === 0, badNav.join(' | '));

    // UI-mo-m3-narrow: the narrow window keeps its `.stabs`, the picked tab is `.on` at once (no mark, no slide), the page body flips `data-rev` and rises.
    await setLevel(c, 'full');
    const badNarrow: string[] = [];
    if (await sizeTo(960, 'narrow') && await toSettings() && await until(3_000, () => exists('.stabs span[data-page]'))) {
      await click(h, '.stabs span[data-page="characters"]');
      await until(3_000, async () => (await route()) === 'settings:characters');
      await pageSettled();
      await mark('.stabs', 'tabs');
      const rev0 = await q<string | null>(`document.querySelector('.spage').getAttribute('data-rev')`);
      await click(h, '.stabs span[data-page="privacy"]');
      await until(3_000, async () => (await route()) === 'settings:privacy');
      const onNow = await q<string[]>(`[...document.querySelectorAll('.stabs span.on')].map(e => e.textContent.trim())`);
      const rev1 = await q<string | null>(`document.querySelector('.spage').getAttribute('data-rev')`);
      const anim = await durations(wc, '.spage');
      const noMark = !(await exists('.snav-mark'));
      if (!(await same('.stabs', 'tabs')) || J(onNow) !== J(['Privacy']) || !rev1 || rev1 === rev0 || !anim || anim.animation[0] !== RISE.full || !noMark) badNarrow.push(J({ onNow, rev0, rev1, anim, noMark }));
    } else badNarrow.push('no narrow Settings');
    check('UI-mo-m3-narrow', badNarrow.length === 0, badNarrow.join(' | '));
    await sizeTo(startBounds.width, 'g3').catch(() => false);
    h.main()!.setBounds(startBounds);
    await sleep(100);

    // UI-mo-m3-view: the plugin view page. The header and the frame are in one `.mo-page` and rise with it (checked on a real view when one runs). The slot of the
    // plugin's native view is the final box from the first report: a slot element sits in a `.mo-page` held at the first frame of its rise (8 px low), and
    // `slotRect` (what `watchSlot` reports) equals its box once the rise is gone, while the element's own `getBoundingClientRect()` is 8 px lower.
    await setLevel(c, 'full');
    await toHome();
    const s = await q<{ rose: number; low: number; held: number[]; final: number[] }>(`(async () => {
      const pg = document.createElement('div'); pg.className = 'mo-page'; pg.id = 'm3pg'; pg.style.cssText = 'position:absolute;inset:60px 40px 40px 40px;animation-play-state:paused';
      const el = document.createElement('div'); el.style.cssText = 'flex:1;border:2px solid #888;margin:10px 12px';
      pg.append(el); document.querySelector('.main').append(pg);
      const m = await import('./js/slot.js');
      const rose = new DOMMatrixReadOnly(getComputedStyle(pg).transform).f;
      const held = m.slotRect(el), raw = el.getBoundingClientRect().top + 2;
      pg.style.animation = 'none';
      const f = m.slotRect(el);
      pg.remove();
      return { rose, low: raw - f.top, held: [held.left, held.top, held.right, held.bottom], final: [f.left, f.top, f.right, f.bottom] }; })()`);
    check('UI-mo-m3-view-slot', s.rose > 7.5 && Math.abs(s.low - 8) < 0.01 && J(s.held) === J(s.final), J(s));
    const live = await q<string | null>(`document.querySelector('.tiles .tile[data-id]:not(:has(.sbox))')?.dataset.id ?? null`);
    // A live plugin must run in this mode (ui-themes starts two fixture plugins): without one the check fails instead of skipping.
    if (!live) check('UI-mo-m3-view', false, 'no running plugin in this mode');
    else {
      // The host's own record: every placement of the live plugin's view from the click on (the first one is what the user could see while the page rises).
      const placed: Array<{ x: number; y: number; width: number; height: number }> = [];
      const host = h.host as unknown as { placeView(id: string, t: { win: unknown; bounds: { x: number; y: number; width: number; height: number } } | null): void };
      const placeView = host.placeView;
      host.placeView = function (this: unknown, id: string, t: { win: unknown; bounds: { x: number; y: number; width: number; height: number } } | null): void {
        if (id === live && t) placed.push({ ...t.bounds });
        return placeView.call(this, id, t);
      };
      let opened = false, first: { x: number; y: number; width: number; height: number } | null = null;
      try {
        await click(h, `.tiles .tile[data-id="${live}"]`);
        opened = await until(5_000, async () => (await route()) === 'plugin');
        await until(3_000, async () => placed.length > 0);
        first = placed[0] ?? null;
      } finally { host.placeView = placeView; }
      await pageSettled();
      const fin = await q<{ left: number; top: number; right: number; bottom: number } | null>(`(() => { const e = document.querySelector('.main > .mo-page .pv'); if (!e) return null; const r = e.getBoundingClientRect(), s = getComputedStyle(e); return { left: r.left + parseFloat(s.borderLeftWidth), top: r.top + parseFloat(s.borderTopWidth), right: r.right - parseFloat(s.borderRightWidth), bottom: r.bottom - parseFloat(s.borderBottomWidth) }; })()`); // the padding box, as the host's slot reports it
      const want = fin ? slotBounds(fin) : null;
      const settledB = await until(3_000, async () => !!want && J(h.host.viewOf(live)?.getBounds()) === J(want));
      const rose = !!first && !!want && J(first) === J(want); // the first placement is already the final box, not 8 px low; no placement fails
      const head = await q<boolean>(`!!document.querySelector('.main > .mo-page > .fh') && !!document.querySelector('.main > .mo-page > div:not(.fh) > .pv') && document.querySelectorAll('.main > *').length === 1`);
      check('UI-mo-m3-view', opened && head && settledB && rose, J({ opened, head, first, want, settledB }));
      await toHome();
    }

    // UI-mo-off-pages: at Off nothing runs after a page change and a section pick, and no page or mark transition has a duration.
    await setLevel(c, 'off');
    await until(3_000, async () => (await q<string>(`document.documentElement.dataset.motion ?? ''`)) === 'off');
    // Transitions the earlier checks started under the old level (a rail item's colour after a plugin opened and closed) end first; this wait is before the page change, so it hides nothing the change does.
    await until(2_000, async () => (await running(wc)).count === 0);
    await toHome();
    await toSettings();
    await click(h, '.snav .si[data-page="privacy"]');
    await until(3_000, async () => (await route()) === 'settings:privacy');
    await sleep(80);
    // Nothing runs, asserted at once (no grace wait: an animation shorter than a grace would pass): each running one is named with its target, and the chrome (rail, top bar,
    // title bar) is covered as well as the page.
    const run = await running(wc);
    const who = run.count === 0 ? [] : await q<string[]>(`document.getAnimations().filter(a => a.playState === 'running').map(a => (a.animationName || a.transitionProperty || '?') + ' on ' + ((a.effect && a.effect.target && a.effect.target.tagName) || '?') + '.' + ((a.effect && a.effect.target && a.effect.target.className) || ''))`);
    const timed = await q<string[]>(`[...document.querySelectorAll('.main, .main *, .rail, .rail *, .top, .top *, .tb, .tb *')].filter(e => getComputedStyle(e).transitionDuration.split(',').some(x => parseFloat(x) > 0) || getComputedStyle(e).animationName !== 'none' && getComputedStyle(e).animationDuration.split(',').some(x => parseFloat(x) > 0)).slice(0, 8).map(e => e.tagName + '.' + e.className)`);
    check('UI-mo-off-pages', run.count === 0 && timed.length === 0, J([run, who, timed]));
  } finally {
    h.main()!.setBounds(startBounds);
    await restore(c);
  }
}
