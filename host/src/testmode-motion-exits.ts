// Motion checks: exits. A dialog scrim, the answered permission prompt and a toast leave by the design's 120 ms
// `.mo-leave` fade instead of vanishing: the scrim stays in the DOM for --dur-1 + 30 ms with `inert` and its pointer off, then goes; a toast gets `toast.leave`
// and its window closes 150 ms later (0 at Off, where nothing waits). TRUST PATH: a leaving Allow or Deny never counts, and the next prompt still arms for
// the unchanged 500 ms. Each check restores the level to "follow the system" when it ends.
import type { WebContents } from 'electron';
import type { PromptView } from '../shared/hostui';
import { until } from './testmode-ui';
import { followSystem, restore, setLevel, settled, type Level, type MotionCtx } from './testmode-motion';

const J = JSON.stringify;
const run = <T>(wc: WebContents, code: string): Promise<T> => wc.executeJavaScript(code) as Promise<T>;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const ARM_MS = 500;

type Leave = { seen: boolean; inert: boolean; pe: string; anim: string; dur: number; goneAt: number; startAt: number; pressed: number; dis: number };

export async function exitChecks(c: MotionCtx): Promise<void> {
  const { h, check } = c;
  const wc = h.mainWindow.hostView()!.webContents;
  const q = <T>(js: string) => run<T>(wc, js);
  const run1 = Date.now().toString(36);
  const view = (tag: string): PromptView => ({
    id: h.prompts.reserve(), pluginId: `dev.evecyno.test.mo9${tag}${run1}`, name: `Motion ${tag}`, author: 'Vael Industries', version: '1.0.0', colorClass: 'c-intel', kind: 'runtime',
    lines: [], unchanged: [], charactersAsked: false,
  });
  const show = (v: PromptView) => h.prompts.enqueue(v.pluginId, v, v.id) as Promise<{ decision: string }>;
  const dlgUp = (v: PromptView) => until(10_000, () => Promise.resolve(h.prompts.current()?.id === v.id)).then(ok => ok && until(5_000, async () => q<boolean>(`!!document.querySelector('.scrim .dlg')`)));
  const gone = () => until(8_000, async () => h.prompts.current() === null && await q<boolean>(`!document.querySelector('.scrim')`));
  followSystem(c);
  try {
    for (const level of ['full', 'reduced', 'off'] as const satisfies readonly Level[]) {
      await setLevel(c, level);
      const v = view(`leave${level}`);
      const answer = show(v);
      const up = await dlgUp(v);
      await settled(wc, '.scrim');
      await settled(wc, '.scrim.below > .dlg');
      await sleep(ARM_MS + 100); // armed: a press would count if the dialog were live
      // The observer records the first leave frame (class, inert, pointer, fade) and presses the leaving Allow and Deny twice (a synthetic click, which an inert
      // node still receives from a script). The contextBridge object is frozen, so wrapping evecyno.call would fail silently (testmode-ui.ts, UI-chip-coll-toggle):
      // instead each press reads the synchronous side effect of the page's answer(): setDisabled puts `.dis` on every `.dlg-f .btn` before the IPC. A live
      // answer() would dim the fading dialog's buttons; the guard keeps them undimmed.
      await q(`(() => {
        const R = window.__mo9 = { seen: false, inert: false, pe: '', anim: '', dur: 0, goneAt: 0, startAt: 0, pressed: 0, dis: 0 };
        const press = () => { for (const b of document.querySelectorAll('.scrim.mo-leave .dlg-f .btn')) { b.click(); R.pressed++; if (b.classList.contains('dis') || b.getAttribute('aria-disabled') === 'true') R.dis++; } };
        const ob = new MutationObserver(() => {
          const s = document.querySelector('.scrim.mo-leave');
          if (s && !R.seen) { R.seen = true; R.startAt = performance.now(); const cs = getComputedStyle(s); R.inert = s.inert; R.pe = cs.pointerEvents; R.anim = cs.animationName; R.dur = parseFloat(cs.animationDuration); press(); setTimeout(press, 40); }
          if (!document.querySelector('.scrim') && !R.goneAt) { R.goneAt = performance.now(); ob.disconnect(); }
        });
        ob.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        return true;
      })()`);
      h.prompts.answer(v.id, { decision: 'deny' });
      await answer.catch(() => undefined);
      await gone();
      await sleep(120);
      const r = await q<Leave>(`window.__mo9`);
      const stayed = r.goneAt - r.startAt;
      const want = 120;
      const ok = up && (level === 'off'
        ? !r.seen && r.goneAt > 0
        : r.seen && r.inert && r.pe === 'none' && r.anim === 'mo-out' && Math.round(r.dur * 1000) === want && stayed >= 120 && stayed <= 400);
      check(`UI-mo-m4-leave-${level}`, ok, J([up, r, stayed]));
      // TRUST PATH: the presses on the leaving prompt never reached answer() (no button went `.dis`); at Off there is no leave frame to press, so the press count is 0.
      check(`UI-mo-m5-leave-nocount-${level}`, r.dis === 0 && (level === 'off' ? r.pressed === 0 : r.pressed >= 2), J([r.dis, r.pressed]));
    }

    // The arm after a leave is the unchanged 500 ms: a prompt shown while the previous one fades is armed 500 ms after its own draw, and a press earlier does nothing.
    await setLevel(c, 'full');
    const a = view('arma'), b = view('armb');
    const pa = show(a);
    await dlgUp(a);
    await settled(wc, '.scrim .dlg');
    // The observer sees B's dialog the moment it is drawn: whether A's scrim still fades beside it (else the overlap is not tested), and presses A's fading buttons
    // in that same task; no button of either dialog may go `.dis` (an answer() would dim them).
    await q(`(() => {
      const R = window.__mo9o = { overlap: false, pressed: 0, dis: 0 };
      const ob = new MutationObserver(() => {
        if (R.overlap || !document.querySelector('.scrim:not(.mo-leave) .dlg')) return;
        if (!document.querySelector('.scrim.mo-leave')) return;
        R.overlap = true;
        for (const b of document.querySelectorAll('.scrim.mo-leave .dlg-f .btn')) { b.click(); R.pressed++; if (b.classList.contains('dis')) R.dis++; }
        ob.disconnect();
      });
      ob.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
      return true;
    })()`);
    h.prompts.answer(a.id, { decision: 'deny' });
    await pa.catch(() => undefined);
    const pb = show(b);
    const upB = await until(10_000, () => Promise.resolve(h.prompts.current()?.id === b.id)) && await until(5_000, async () => q<boolean>(`!!document.querySelector('.scrim:not(.mo-leave) .dlg')`)); // the previous scrim may still fade
    const arm = await q<number>(`(() => { const t = Number(document.body.dataset.promptArmed ?? 0); return t - performance.now(); })()`);
    await q(`(() => { document.querySelectorAll('.scrim:not(.mo-leave) .dlg-f .btn').forEach(b => b.click()); return true; })()`);
    const early = h.prompts.current()?.id === b.id;
    const o = await q<{ overlap: boolean; pressed: number; dis: number }>(`window.__mo9o`);
    const aDis = await q<number>(`document.querySelectorAll('.scrim .dlg-f .btn.dis').length`);
    check('UI-mo-m5-leave-arm', upB && early && o.overlap && o.pressed >= 2 && o.dis === 0 && aDis === 0 && arm > ARM_MS - 150 && arm <= ARM_MS + 20, J([upB, early, o, aDis, arm]));
    await sleep(ARM_MS);
    if (h.prompts.current()) h.prompts.answer(h.prompts.current()!.id, { decision: 'deny' });
    await pb.catch(() => undefined);
    await gone();

    // a toast leaves by `toast.leave`, then its window closes 150 ms later (0 at Off); the others take their places at once.
    h.toasts.setSnapshot(async () => null); // never read real EVE windows
    const booted = async (n: number): Promise<boolean> => until(8_000, async () => {
      const t = h.toasts.open();
      if (t.length < n) return false;
      try { return (await Promise.all(t.map(x => run<string | undefined>(x.view.webContents, 'document.body.dataset.booted')))).every(x => x === 'true') && t.every(x => x.shown); } catch { return false; }
    });
    for (const level of ['full', 'reduced', 'off'] as const) {
      await setLevel(c, level);
      h.toasts.closeAll();
      await until(5_000, async () => h.toasts.open().length === 0);
      h.host.notifications.sample();
      await booted(1);
      h.host.notifications.sample();
      const two = await booted(2);
      await sleep(400);
      const [older, newer] = h.toasts.open();
      const oldBox = older.win.getBounds();
      await run(newer.view.webContents, `window.__mo9t = { leave: false }; new MutationObserver(() => { if (document.querySelector('.toast.mo-leave')) window.__mo9t.leave = true; }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['class'] }); true`);
      const t0 = Date.now();
      void run(newer.view.webContents, `window.evecyno.call('toast.dismiss', { id: ${J(newer.id)} }).then(() => true, () => false)`).catch(() => undefined); // not awaited: at Off the window is gone before the reply
      const openNow = await until(1_000, async () => h.toasts.open().length === 1);
      const openAt = Date.now() - t0;
      const moved = await until(1_000, async () => older.win.getBounds().y !== oldBox.y);
      const movedAt = Date.now() - t0;
      const leaveSeen = level === 'off' ? false : await until(300, () => run<boolean>(newer.view.webContents, `window.__mo9t.leave`).catch(() => false));
      const closed = await until(1_500, async () => newer.win.isDestroyed());
      const closedAt = Date.now() - t0;
      if (level !== 'off') check(`UI-mo-m6-leave-${level}`, two && openNow && openAt < 150 && moved && movedAt < 150 && leaveSeen && closed && closedAt >= 140 && closedAt <= 500, J([two, openNow, openAt, moved, movedAt, leaveSeen, closed, closedAt]));
      else check('UI-mo-m6-leave-off', two && openNow && moved && !leaveSeen && closed && closedAt < 140, J([two, openNow, moved, leaveSeen, closed, closedAt]));
    }
    h.toasts.closeAll();
  } finally {
    for (let i = 0; i < 4 && h.prompts.current(); i++) h.prompts.answer(h.prompts.current()!.id, { decision: 'deny' });
    h.toasts.closeAll();
    await restore(c);
  }
}
