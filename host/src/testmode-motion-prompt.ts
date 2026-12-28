// Motion checks: permission prompt. The prompt's entrance comes from the ported motion CSS (title bar tint over --dur-3,
// `.ctx.rq` `mo-in` over --dur-2, `.scrim.below > .dlg` `mo-drop` over --dur-3: 240/180/240 ms in Full, 120 ms in Reduced, 0 in Off), while the Allow arming stays
// the existing 500 ms at every level and never waits for an animation. A next prompt of a queue drops again; its scrim does not fade again.
// Each check restores the level to "follow the system" when it ends.
import type { WebContents } from 'electron';
import type { PromptView } from '../shared/hostui';
import { until } from './testmode-ui';
import { durations, followSystem, restore, setLevel, settled, type Level, type MotionCtx } from './testmode-motion';

const J = JSON.stringify;
const run = <T>(wc: WebContents, code: string): Promise<T> => wc.executeJavaScript(code) as Promise<T>;

const LEVELS: readonly Level[] = ['full', 'reduced', 'off'];
/** Seconds: [title bar tint, `.ctx.rq`, dialog] per level. */
const WANT: Record<Level, [number, number, number]> = { full: [0.24, 0.18, 0.24], reduced: [0.12, 0.12, 0.12], off: [0, 0, 0] };
const ARM_MS = 500;

export async function promptChecks(c: MotionCtx): Promise<void> {
  const { h, check } = c;
  const wc = h.mainWindow.hostView()!.webContents;
  const q = <T>(js: string) => run<T>(wc, js);
  const run1 = Date.now().toString(36);
  const view = (tag: string): PromptView => ({
    id: h.prompts.reserve(), pluginId: `dev.evecyno.test.mo5${tag}${run1}`, name: `Motion ${tag}`, author: 'Vael Industries', version: '1.0.0', colorClass: 'c-intel', kind: 'runtime',
    lines: [], unchanged: [], charactersAsked: false,
  });
  const show = (v: PromptView) => h.prompts.enqueue(v.pluginId, v, v.id) as Promise<{ decision: string }>;
  const dlgUp = (v: PromptView) => until(10_000, () => Promise.resolve(h.prompts.current()?.id === v.id)).then(ok => ok && until(5_000, async () => q<boolean>(`!!document.querySelector('.scrim .dlg')`)));
  const gone = () => until(8_000, async () => h.prompts.current() === null && await q<boolean>(`!document.querySelector('.scrim')`));
  followSystem(c);
  try {
    for (const level of LEVELS) {
      await setLevel(c, level);
      const want = WANT[level];
      const v = view(`in${level}`);
      // Records when the dialog is drawn (the page clock), before the prompt is asked.
      await q(`(() => { window.__mo5 = { at: 0 }; new MutationObserver((_m, ob) => { if (document.querySelector('.scrim .dlg')) { window.__mo5.at = performance.now(); ob.disconnect(); } }).observe(document.body, { childList: true, subtree: true }); return true; })()`);
      const answer = show(v);
      const up = await dlgUp(v);
      const tb = await durations(wc, '.tb');
      const rq = await durations(wc, '.tb .ctx.rq');
      const dlg = await durations(wc, '.scrim.below > .dlg');
      const dlgName = await q<string>(`getComputedStyle(document.querySelector('.scrim.below > .dlg')).animationName`).catch(() => '');
      const tbOk = !!tb && tb.transition.length > 0 && tb.transition.every(t => t === want[0]);
      check(`UI-mo-m5-in-${level}`, up && tbOk && rq?.animation[0] === want[1] && dlg?.animation[0] === want[2] && (level === 'off' || dlgName === 'mo-drop'), J([up, tb, rq, dlg, dlgName]));
      // The arming: the same 500 ms at every level. A press at draw + 300 ms is ignored and one at draw + 520 ms counts.
      const r = await q<{ armed: number; at: number }>(`(async () => {
        const at = window.__mo5.at, armed = Number(document.body.dataset.promptArmed ?? 0);
        const wait = async (t) => { while (performance.now() < at + t) await new Promise(r => setTimeout(r, 10)); };
        const btn = () => [...document.querySelectorAll('.scrim .dlg-f .btn')].find(b => b.textContent.trim() === 'Allow') ?? document.querySelector('.scrim .dlg-f .btn:last-child');
        await wait(300); btn().click();
        return { armed, at };
      })()`);
      // A gate that let the early press through answers within a few ms: wait ~150 ms for it, so a broken gate fails here and not as a throw in the press below.
      const early = await Promise.race([answer.then(a => a.decision), new Promise<null>(res => setTimeout(() => res(null), 150))]);
      const stillUp = h.prompts.current()?.id === v.id && early === null;
      check(`UI-mo-m5-arm-${level}`, Math.abs(r.armed - r.at - ARM_MS) <= 20 && stillUp, J([r.armed - r.at, stillUp, early]));
      await q(`(async () => { const at = window.__mo5.at; while (performance.now() < at + 520) await new Promise(r => setTimeout(r, 10));
        (([...document.querySelectorAll('.scrim .dlg-f .btn')].find(b => b.textContent.trim() === 'Allow')) ?? document.querySelector('.scrim .dlg-f .btn:last-child'))?.click(); return true; })()`);
      const dec = await Promise.race([answer.then(a => a.decision), new Promise<string>(res => setTimeout(() => res('none'), 3_000))]);
      check(`UI-mo-m5-arm-press-${level}`, dec === 'allow', dec);
      if (h.prompts.current()) h.prompts.answer(h.prompts.current()!.id, { decision: 'deny' });
      await gone();
    }
    // The channel picker fits its window while the dialog still moves 8 px (mo-rise / mo-drop): the fit measures the untransformed box, so Full, Reduced and Off
    // end with the same hidden parts, list height and body scroll for the same short window.
    const sigs: Record<string, string> = {};
    for (const level of LEVELS) {
      await setLevel(c, level);
      const v = { ...view(`fit${level}`), kind: 'channels', channels: { seen: ['Extra Intel'], picked: Array.from({ length: 12 }, (_, i) => `Channel ${i + 1}`) } } as PromptView;
      const answer = show(v);
      const up = await dlgUp(v);
      // The dialog is held at frame 0 of its move (8 px off at Full and Reduced), then the window gets shorter and the fit runs again after its 150 ms: a fit that
      // measured the transformed box would hide parts the same dialog at Off keeps.
      await q(`(() => { for (const a of document.getAnimations()) if (a.effect?.target && a.effect.target.closest?.('.scrim')) { a.pause(); a.currentTime = 0; } return true; })()`);
      await q(`(() => { const s = document.querySelector('.scrim'); s.style.height = '430px'; window.dispatchEvent(new Event('resize')); return true; })()`);
      await new Promise(r => setTimeout(r, 450));
      sigs[level] = up ? await q<string>(`(() => { const d = document.querySelector('.scrim .dlg'), b = d.querySelector('.dlg-b'), l = d.querySelector('.list, .rl, .ch-list');
        return JSON.stringify(['.rl2', '.pbox', '.lead'].map(x => d.querySelector(x)?.style.display ?? '-').concat([b.classList.contains('scroll'), b.style.maxHeight, l ? l.style.height : '-'])); })()`) : 'no dialog';
      if (h.prompts.current()) h.prompts.answer(h.prompts.current()!.id, { decision: 'deny' });
      await answer.catch(() => undefined);
      await gone();
    }
    check('UI-mo-m5-fit', sigs.full !== 'no dialog' && sigs.full === sigs.reduced && sigs.reduced === sigs.off, J(sigs));
    // The next prompt of a queue drops again; the scrim and its fade stay.
    await setLevel(c, 'full');
    const a = view('qa'), b = view('qb');
    const pa = show(a); void show(b);
    const upA = await dlgUp(a);
    await settled(wc, '.scrim');
    await settled(wc, '.scrim.below > .dlg');
    await q(`(() => { const s = document.querySelector('.scrim'); s.dataset.moMark = 'same'; window.__mo5q = document.querySelector('.scrim .dlg'); return true; })()`);
    await new Promise(r => setTimeout(r, 650));
    h.prompts.answer(a.id, { decision: 'deny' });
    await pa.catch(() => undefined);
    const upB = await until(8_000, () => Promise.resolve(h.prompts.current()?.id === b.id)) && await until(5_000, () => q<boolean>(`document.querySelector('.scrim .dlg') !== window.__mo5q`));
    const s = await q<{ same: boolean; scrimAnim: number; dlgName: string; dlgAnims: number }>(`(() => {
      const sc = document.querySelector('.scrim'); const d = document.querySelector('.scrim.below > .dlg');
      const run = e => document.getAnimations().filter(x => x.playState === 'running' && x.effect && x.effect.target === e);
      return { same: sc?.dataset.moMark === 'same', scrimAnim: run(sc).length, dlgName: getComputedStyle(d).animationName, dlgAnims: run(d).length };
    })()`);
    check('UI-mo-m5-queue', upA && upB && s.same && s.scrimAnim === 0 && s.dlgName === 'mo-drop' && s.dlgAnims === 1, J(s));
    await new Promise(r => setTimeout(r, 650));
    if (h.prompts.current()) h.prompts.answer(h.prompts.current()!.id, { decision: 'deny' });
    await gone();
  } finally {
    for (let i = 0; i < 4 && h.prompts.current(); i++) h.prompts.answer(h.prompts.current()!.id, { decision: 'deny' });
    await restore(c);
  }
}
