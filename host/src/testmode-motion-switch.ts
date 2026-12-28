// Motion checks: the switch (Settings > Appearance > Motion). `UI-mo-switch-*`, `UI-mo-levels` and `UI-mo-off-settings`.
// Each check ends with the level set to "follow the system" and the test default (Off) put back.
import type { WebContents } from 'electron';
import { click, page, until } from './testmode-ui';
import { durations, emulateReduce, endEmulation, followSystem, restore, running, setLevel, type Level, type MotionCtx } from './testmode-motion';

const J = JSON.stringify;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

const LEVELS: readonly Level[] = ['full', 'reduced', 'off'];
const NAME: Record<Level, string> = { full: 'Full', reduced: 'Reduced', off: 'Off' };

export async function switchChecks(c: MotionCtx): Promise<void> {
  const { h, check } = c;
  const q = <T>(js: string) => page<T>(h, js);
  const main = (): WebContents => h.mainWindow.hostView()!.webContents;
  const hostPages = (): WebContents[] => c.pages().filter((w): w is WebContents => !!w && !w.isDestroyed() && w.getURL().startsWith('eve-host://app/'));
  const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
  const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
  const pageLevels = async (): Promise<(string | null)[]> => Promise.all(hostPages().map(wc => wc.executeJavaScript(`document.documentElement.getAttribute('data-motion')`).catch(() => 'ERR') as Promise<string | null>));
  const allAre = (want: string, ms = 1_500): Promise<boolean> => until(ms, async () => { const l = await pageLevels(); return l.length > 0 && l.every(x => x === want); });
  const openPage = async (): Promise<boolean> => {
    const route = (): Promise<string | undefined> => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
    if ((await route()) !== 'settings:appearance') {
      if (!(await exists('.snav .si[data-page="appearance"]'))) await click(h, '.rail .ri.host[title="Settings"]');
      if (!(await until(5_000, () => exists('.snav .si[data-page="appearance"], .stabs span[data-page="appearance"]')))) return false;
      await click(h, '.snav .si[data-page="appearance"], .stabs span[data-page="appearance"]');
    }
    return until(5_000, () => exists('.spage [data-mo-set="full"]'));
  };
  const state = () => q<{ on: string[]; src: string; ice: boolean; followDis: boolean; desc: string; note: string }>(`(() => { const s = document.querySelector('.spage [data-mo-src]'); if (!s) return { on: [], src: '', ice: false, followDis: true, desc: '', note: '' };
    const slab = s.closest('.slab'); const grs = slab.querySelectorAll('.hr .gr.sub');
    return { on: [...slab.querySelectorAll('.seg2 [data-mo-set].on')].map(e => e.textContent.trim()), src: s.textContent.trim(), ice: s.classList.contains('ice'),
      followDis: slab.querySelector('.btn[data-mo-set="system"]').classList.contains('dis'), desc: slab.querySelector('[data-mo-desc]').textContent.trim(), note: grs[grs.length - 1].textContent.trim() }; })()`);
  const pick = (v: string) => click(h, `.spage [data-mo-set="${v}"]`);
  const settleOn = (v: Level): Promise<boolean> => until(2_000, async () => (await state()).on.join() === NAME[v]);

  followSystem(c);
  try {
    const opened = await openPage();
    check('UI-mo-switch-open', opened && (await exists('.spage .slab [data-mo-src]')));
    await emulateReduce(main(), false);

    // UI-mo-switch-pick: each level moves `.on`, the tag reads "Yours", Follow is enabled and every open host page follows.
    const picked: string[] = [];
    for (const v of LEVELS) {
      await pick(v);
      const ok = await settleOn(v) && await allAre(v);
      const s = await state();
      if (!(ok && s.src === 'Yours' && s.ice && !s.followDis)) picked.push(`${v}: ${J(s)} ${J(await pageLevels())}`);
    }
    check('UI-mo-switch-pick', picked.length === 0, picked.join(' | '));

    // UI-mo-switch-follow: back to the system: the tag reads "System", the button is disabled, the level is the emulated system's.
    await click(h, '.spage .btn[data-mo-set="system"]');
    const sys = await until(2_000, async () => (await state()).src === 'System');
    const s1 = await state();
    const fullAgain = await allAre('full');
    await emulateReduce(main(), true);
    const red = await allAre('reduced') && await settleOn('reduced');
    const s2 = await state();
    await emulateReduce(main(), false);
    const back = await allAre('full') && await settleOn('full');
    check('UI-mo-switch-follow', sys && s1.followDis && !s1.ice && fullAgain && red && s2.src === 'System' && s2.followDis && back, J([s1, s2]));

    // UI-mo-switch-texts: the design's three states, plus the unstyled default.
    const texts: string[] = [];
    const expect = (label: string, s: Awaited<ReturnType<typeof state>>, on: string, src: string, ice: boolean, followDis: boolean, desc: string): void => {
      if (s.on.join() !== on || s.src !== src || s.ice !== ice || s.followDis !== followDis || s.desc !== desc) texts.push(`${label}: ${J(s)}`);
    };
    expect('default', await state(), 'Full', 'System', false, true, 'Surfaces fade and move a few pixels. The Map eases to a system. Follows your system.');
    await emulateReduce(main(), true);
    await until(1_500, async () => (await state()).on.join() === 'Reduced');
    expect('system-reduced', await state(), 'Reduced', 'System', false, true, 'Changes fade in place. Nothing travels, nothing loops. Your system asks for reduced motion.');
    await pick('off');
    await settleOn('off');
    expect('by-hand-off', await state(), 'Off', 'Yours', true, false, 'Every change is instant.');
    await pick('full');
    await settleOn('full');
    expect('full-against-system', await state(), 'Full', 'Yours', true, false, 'Surfaces fade and move a few pixels. The Map eases to a system. Your system asks for reduced motion; your choice here wins in EVE-Cyno.');
    // the system setting changes while a stored choice exists: no level moves, the open page still redraws its system line
    await emulateReduce(main(), false);
    await until(1_500, async () => (await state()).desc === 'Surfaces fade and move a few pixels. The Map eases to a system.');
    expect('full-system-cleared', await state(), 'Full', 'Yours', true, false, 'Surfaces fade and move a few pixels. The Map eases to a system.');
    await emulateReduce(main(), true);
    await until(1_500, async () => (await state()).desc.endsWith('wins in EVE-Cyno.'));
    expect('full-system-asks-again', await state(), 'Full', 'Yours', true, false, 'Surfaces fade and move a few pixels. The Map eases to a system. Your system asks for reduced motion; your choice here wins in EVE-Cyno.');
    const note = (await state()).note;
    if (note !== 'Reduced shows every change by colour and a short fade in place: nothing travels, nothing loops. Off makes every change instant. The Map has its own switch in Settings, Plugins, Map.') texts.push(`note: ${note}`);
    await emulateReduce(main(), false);
    await click(h, '.spage .btn[data-mo-set="system"]');
    check('UI-mo-switch-texts', texts.length === 0, texts.join(' | '));

    // UI-mo-levels: real classes in a hidden probe per level.
    const probe = async (): Promise<void> => { await q(`(() => { document.getElementById('mo-probe')?.remove(); const d = document.createElement('div'); d.id = 'mo-probe'; d.setAttribute('aria-hidden', 'true'); d.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden;pointer-events:none';
      d.innerHTML = '<div class="dlg"></div><div class="toast"></div><div class="tile alert"></div><div class="sti" data-rev="a"><span class="sd"></span></div>'; document.body.append(d); })()`); };
    const read = async (): Promise<{ dlg: number; toast: number; tile: number; ring: number; motion: string; loop: string } | null> => {
      const dlg = await durations(main(), '#mo-probe .dlg');
      const toast = await durations(main(), '#mo-probe .toast');
      const tile = await durations(main(), '#mo-probe .tile', '::after');
      const ring = await durations(main(), '#mo-probe .sti .sd', '::after');
      const vars = await q<{ motion: string; loop: string } | null>(`(() => { const e = document.querySelector('#mo-probe'); if (!e) return null; const s = getComputedStyle(e); return { motion: s.getPropertyValue('--motion').trim(), loop: s.getPropertyValue('--loop').trim() }; })()`);
      if (!dlg || !toast || !tile || !ring || !vars) return null;
      return { dlg: dlg.animation[0], toast: toast.animation[0], tile: tile.transition[0], ring: ring.animation[0], ...vars };
    };
    const WANT: Record<Level, { dlg: number; toast: number; tile: number; ring: number; motion: string; loop: string }> = {
      full: { dlg: 0.24, toast: 0.18, tile: 0.24, ring: 0.48, motion: '1', loop: 'running' },
      reduced: { dlg: 0.12, toast: 0.12, tile: 0.12, ring: 0, motion: '0', loop: 'paused' },
      off: { dlg: 0, toast: 0, tile: 0, ring: 0, motion: '0', loop: 'paused' },
    };
    const bad: string[] = [];
    for (const v of LEVELS) {
      await setLevel(c, v);
      await allAre(v);
      await probe();
      const got = await read();
      if (!got || J(got) !== J(WANT[v])) bad.push(`${v}: ${J(got)}`);
    }
    await q(`document.getElementById('mo-probe')?.remove()`);
    check('UI-mo-levels', bad.length === 0, bad.join(' | '));

    // UI-mo-off-settings: at Off, after a level change and a page change in Settings, nothing runs and no transition has a duration.
    await setLevel(c, 'off');
    await allAre('off');
    await click(h, '.snav .si[data-page="characters"], .stabs span[data-page="characters"]');
    await until(3_000, async () => !(await exists('.spage [data-mo-set="full"]')));
    await openPage();
    await sleep(100);
    const run = await running(main());
    const timed = await q<string[]>(`[...document.querySelectorAll('.main *')].filter(e => getComputedStyle(e).transitionDuration.split(',').some(x => parseFloat(x) > 0)).slice(0, 5).map(e => e.tagName + '.' + e.className)`);
    check('UI-mo-off-settings', run.count === 0 && timed.length === 0, J([run, timed]));
  } finally {
    endEmulation();
    await restore(c);
  }
}
