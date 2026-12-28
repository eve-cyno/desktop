// Motion checks: busy. The title bar mark rests until the host works (`.tb.busy`), and the loops that exist today follow the level.
// Each check restores the level to "follow the system" when it ends.
import type { WebContents } from 'electron';
import type { MotionCtx } from './testmode-motion';
import { attachDebugger, endEmulation, followSystem, restore, running, setLevel, type Level } from './testmode-motion';
import { until } from './testmode-ui';
import { OVERVIEW_WINDOW } from './hostui/characters';

const J = JSON.stringify;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const run = <T>(wc: WebContents, code: string): Promise<T> => wc.executeJavaScript(code) as Promise<T>;

// The portrait placeholder (`.av.px.ld`) and a lifted row (`.orow.lift`, `.card.lift`) are drawn by the characters views, not by Home, so no check of the main page ever had
// one on screen: that is why `UI-mo-off-allowed` passed while the placeholder still swept its gradient by `pf-sh` (the keyframe's name matched no allowed prefix, but nothing
// ran on the page to be named). The probe below puts both on the page, as the characters rows draw them; nothing is allowed to run at Off.
const O4_PROBE = `(() => { const d = document.createElement('div'); d.id = '__mo_o4'; d.style.cssText = 'position:absolute;left:0;top:0;width:200px;height:120px;pointer-events:none';
  d.innerHTML = '<span class="av xl px ld"></span><div class="orow lift">row</div><div class="card lift">card</div>'; document.body.append(d); return true; })()`;

/** The state of every animation of the first element matching `selector` (optionally one pseudo-element): 'running', 'paused', ... */
function states(wc: WebContents, selector: string, pseudo: string | null = null): Promise<string[]> {
  return run(wc, `(() => document.getAnimations().filter(a => a.effect && a.effect.target && a.effect.target.matches(${J(selector)}) && (a.effect.pseudoElement || null) === ${J(pseudo)}).map(a => a.playState))()`);
}

/** How many `Animation.animationStarted` events a page raises in `ms` (CDP). null when the debugger cannot attach. */
async function animationsStarted(wc: WebContents, ms: number): Promise<number | null> {
  let n = 0;
  const onMsg = (_e: unknown, method: string): void => { if (method === 'Animation.animationStarted') n++; };
  try {
    attachDebugger(wc); // the harness detaches it in endEmulation
    wc.debugger.on('message', onMsg);
    await wc.debugger.sendCommand('Animation.enable');
    await sleep(ms);
    await wc.debugger.sendCommand('Animation.disable');
    return n;
  } catch { return null; } finally { wc.debugger.removeListener('message', onMsg); }
}

export async function busyChecks(c: MotionCtx): Promise<void> {
  const { h, check } = c;
  const main = h.mainWindow.hostView()!.webContents;
  const emit = (event: string, payload: unknown): void => { h.server.emit(event as never, payload as never, 'main'); };
  const others = (): WebContents[] => c.pages().filter((w): w is WebContents => !!w && !w.isDestroyed() && w !== main && w.getURL().startsWith('eve-host://app/'));
  const busy = (): Promise<boolean> => run(main, `document.querySelector('.tb').classList.contains('busy')`);
  const markStates = (): Promise<string[]> => states(main, '.tb .cyno-mark');
  followSystem(c);
  try {
    // UI-mo-idle: Home, nothing works, Full: the page runs no animation for 5 s and starts none (the stand-in for "frames produced: 0").
    await setLevel(c, 'full');
    await run(main, `document.querySelector('.ri.host[title="Home"]')?.click(); true`);
    await sleep(600);
    const idleNow = await running(main);
    const started = await animationsStarted(main, 5_000);
    const idleAfter = await running(main);
    check('UI-mo-idle', !(await busy()) && idleNow.count === 0 && idleAfter.count === 0 && started === 0, J([idleNow, idleAfter, started]));

    // UI-mo-busy: a real plugin's view going through starting, restarting and ready turns the bar busy and the mark pulses (Full); Reduced and Off hold it still;
    // it clears when the view is ready. The fixture is a running plugin driven through the host's plugin service (a suspend and a start, then a crash and the host's own
    // restart), so no page rebuild can drop it. The page records every class change of `.tb` with a MutationObserver (no sample can miss a state) and, for each
    // `view.state` event, whether the bar was busy right after the event (the bar's listener is the first one, so it has run): no timing, no retry.
    const pid = await run<string | null>(main, `document.querySelector('.tiles .tile[data-id]:not(:has(.sbox))')?.dataset.id ?? null`);
    const levels: Array<['full' | 'reduced' | 'off', boolean]> = [['full', true], ['reduced', false], ['off', false]];
    const seen: unknown[] = [];
    let ok = pid !== null;
    const arm = (wc: WebContents, main: boolean): Promise<boolean> => run(wc, `(() => { const tb = document.querySelector('.tb'), rec = window.__moBusy = { seq: [tb.classList.contains('busy')], pulse: [], ev: [] };
      rec.obs = new MutationObserver(() => { const b = tb.classList.contains('busy'); if (b === rec.seq[rec.seq.length - 1]) return; rec.seq.push(b);
        if (b) rec.pulse.push([...(tb.querySelector('.cyno-mark')?.getAnimations() ?? [])].map(a => a.animationName + ':' + a.playState)); });
      rec.obs.observe(tb, { attributes: true, attributeFilter: ['class'] });
      if (${main}) rec.off = window.evecyno.on('view.state', d => rec.ev.push([d.pluginId, d.state, tb.classList.contains('busy')]));
      return true; })()`);
    type BusyRec = { seq: boolean[]; pulse: string[][]; ev: Array<[string, string, boolean]> };
    const disarm = (wc: WebContents): Promise<BusyRec> => run(wc, `(() => { const r = window.__moBusy; r.obs.disconnect(); if (typeof r.off === 'function') r.off(); return { seq: r.seq, pulse: r.pulse, ev: r.ev }; })()`);
    const pass = async (lvl: 'full' | 'reduced' | 'off', runs: boolean): Promise<[unknown[], boolean]> => {
      const host = c.h.host;
      await setLevel(c, lvl);
      await sleep(300);
      await host.restart(pid!); // resets the plugin's restart count (three automatic restarts at most per start)
      await until(10_000, async () => host.isReady(pid!) && !(await busy()));
      const side = others();
      await arm(main, true);
      for (const w of side) await arm(w, false);
      // starting: a parked plugin is started again
      await host.registry.suspend(pid!);
      await host.restart(pid!);
      const started = await until(10_000, async () => host.isReady(pid!));
      // restarting: a crash, then the host's own restart
      await host.crash(pid!).catch(() => undefined);
      const restarted = await until(15_000, async () => host.isReady(pid!) && (await run<{ ev: BusyRec["ev"] }>(main, `({ ev: window.__moBusy.ev })`)).ev.some(e => e[1] === 'restarting'));
      await until(5_000, async () => !(await busy()));
      await sleep(300);
      const rec = await disarm(main);
      const rest = await Promise.all(side.map(async w => (await disarm(w)).seq.some(Boolean)));
      const after = await running(main);
      const mine = rec.ev.filter(e => e[0] === pid);
      const busyOn = (st: string): boolean => { const l = mine.filter(e => e[1] === st); return l.length > 0 && l.every(e => e[2]); };
      const sawStates = mine.some(e => e[1] === 'starting') && mine.some(e => e[1] === 'restarting') && mine.some(e => e[1] === 'ready');
      const readyOff = mine.filter(e => e[1] === 'ready').every(e => !e[2]);
      const pulses = rec.pulse.length > 0 && rec.pulse.every(l => l.some(x => x === 'cyno-pulse:running') === runs && (runs || l.every(x => !x.endsWith(':running'))));
      const seqOk = rec.seq[0] === false && rec.seq[rec.seq.length - 1] === false && rec.seq.includes(true);
      return [[lvl, started, restarted, rec.seq, rec.pulse, mine.map(e => `${e[1]}:${e[2]}`), rest, after.count],
        started && restarted && sawStates && busyOn('starting') && busyOn('restarting') && readyOff && seqOk && pulses && rest.every(b => !b) && after.count === 0];
    };
    if (pid) for (const [lvl, runs] of levels) {
      const [row, good] = await pass(lvl, runs);
      seen.push(row);
      ok = ok && good;
    }
    // The other sources: a sign-in round (it goes to the main window and the Characters window, as the host sends it; only the main bar may go busy), the app
    // update downloading, and the home list as the truth about views: a plugin the list shows ready is not working, even when its ready event came before the first read.
    await setLevel(c, 'full');
    const emitBoth = (event: string, payload: unknown): void => { emit(event, payload); h.server.emit(event as never, payload as never, OVERVIEW_WINDOW); };
    emitBoth('round.state', { round: { roundId: 'motion-busy-round', kind: 'add', deadline: Date.now() + 60_000, scopes: [] } });
    const roundOn = await until(2_000, busy);
    const roundOthers = await Promise.all(others().map(w => run<boolean>(w, `!!document.querySelector('.tb.busy')`)));
    emitBoth('round.state', { round: null });
    const roundOff = await until(2_000, async () => !(await busy()));
    // The round also opens the sign-in dialog on the pages that listen (a round the page did not start is shown as its own). Its Cancel ignores presses for 500 ms
    // after the screen is drawn (kept as it is), so Cancel is pressed until the dialog is gone.
    for (const w of [main, ...others()]) {
      await until(3_000, () => run<boolean>(w, `!!document.querySelector('.scrim .dlg')`)); // it opens after the page has mounted it
      await until(8_000, async () => {
        await run(w, `[...document.querySelectorAll('.scrim .dlg .btn')].find(b => b.textContent.trim() === 'Cancel')?.click(), true`);
        return run<boolean>(w, `!document.querySelector('.scrim')`);
      });
    }
    emit('updates.app.changed', { version: '0', kind: 'installer', auto: true, check: true, latest: null, channel: 'stable', state: { phase: 'downloading', version: '9.9.9', received: 1, total: 2 } });
    const updOn = await until(2_000, busy);
    emit('updates.app.changed', { version: '0', kind: 'installer', auto: true, check: true, latest: null, channel: 'stable', state: { phase: 'ready', version: '9.9.9' } });
    const updOff = await until(2_000, async () => !(await busy()));
    // A list that says starting turns the bar busy; the same list with the plugin ready turns it off (the set is rebuilt from the list, not only added to).
    const real = await run<Array<{ id: string; state: string }>>(main, `window.evecyno.call('home.list', {})`);
    let listOn = false, listOff = false;
    if (real.length > 0) {
      emit('home.changed', real.map((i, n) => (n === 0 ? { ...i, state: 'starting' } : { ...i, state: 'ready' })));
      listOn = await until(2_000, busy);
      emit('home.changed', real.map(i => ({ ...i, state: 'ready' })));
      listOff = await until(2_000, async () => !(await busy()));
      emit('home.changed', real);
    }
    const lists = real.length > 0 && listOn && listOff;
    check('UI-mo-busy', ok && updOn && updOff && roundOn && roundOff && roundOthers.every(b => !b) && lists, J([seen, updOn, updOff, [roundOn, roundOthers, roundOff], [real.length, listOn, listOff]]));

    // UI-mo-loops: the loops that exist today (`.i.spin`, `.watch::before`, an About mark `.cyno-mark.pulse` outside the bar) run in Full and rest in Reduced and Off.
    const loopsAt = async (lvl: 'full' | 'reduced' | 'off'): Promise<string[][]> => {
      await setLevel(c, lvl);
      await run(main, `(() => { const w = document.createElement('div'); w.id = '__mo_loops'; w.innerHTML = '<span class="watch">w</span><svg class="i spin"></svg><span class="cyno-mark pulse"></span>'; document.body.append(w); return true; })()`);
      await sleep(250);
      const out = [await states(main, '#__mo_loops .watch', '::before'), await states(main, '#__mo_loops .i.spin'), await states(main, '#__mo_loops .cyno-mark')];
      await run(main, `document.getElementById('__mo_loops')?.remove(); true`);
      return out;
    };
    const [fullL, redL, offL] = [await loopsAt('full'), await loopsAt('reduced'), await loopsAt('off')];
    const every = (l: string[][], want: (s: string) => boolean): boolean => l.every(x => x.length > 0 && x.every(want));
    check('UI-mo-loops', every(fullL, s => s === 'running') && every(redL, s => s === 'paused') && every(offL, s => s === 'paused'), J([fullL, redL, offL]));

    // UI-mo-off-allowed: at Off nothing runs on the main page, with a loading portrait and a lifted row on screen.
    await setLevel(c, 'off');
    await run(main, O4_PROBE);
    await sleep(200);
    const offRun = await running(main);
    check('UI-mo-off-allowed', offRun.count === 0 && offRun.names.length === 0, J(offRun));

    // UI-mo-o4-off: the portrait placeholder takes the loading opacity pulse (no `pf-sh` sweep at any level): Full runs it, Reduced and Off rest it; the lifted row's transition is
    // 120 ms at Full and Reduced and 0 at Off.
    const o4 = async (lvl: Level): Promise<{ anims: string[]; lift: string[]; run: number }> => {
      await setLevel(c, lvl);
      await sleep(250);
      return run(main, `(() => { const q = s => document.querySelector('#__mo_o4 ' + s), tr = e => [...new Set(getComputedStyle(e).transitionDuration.split(',').map(x => x.trim()))].join();
        return { anims: q('.av').getAnimations().map(a => a.animationName + ':' + a.playState), lift: [tr(q('.orow')), tr(q('.card'))], run: document.getAnimations().filter(a => a.playState === 'running' && a.effect?.target?.closest?.('#__mo_o4')).length }; })()`);
    };
    const [o4f, o4r, o4o] = [await o4('full'), await o4('reduced'), await o4('off')];
    check('UI-mo-o4-off',
      J(o4f.anims) === J(['mo-wait:running']) && J(o4f.lift) === J(['0.12s', '0.12s'])
      && J(o4r.anims) === J(['mo-wait:paused']) && J(o4r.lift) === J(['0.12s', '0.12s'])
      && J(o4o.anims) === J(['mo-wait:paused']) && J(o4o.lift) === J(['0s', '0s']) && o4o.run === 0, J([o4f, o4r, o4o]));
    await run(main, `document.getElementById('__mo_o4')?.remove(), true`);
  } finally {
    await run(main, `document.getElementById('__mo_o4')?.remove(), true`).catch(() => undefined);
    endEmulation();
    await restore(c);
  }
}
