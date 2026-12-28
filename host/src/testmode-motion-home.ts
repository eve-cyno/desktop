// Motion checks: home (the Home tile). A running plugin's tile whose summary changes is patched in place and flips `data-rev`; a change of severity
// also toggles `.alert` on the same element; any other change rebuilds the tile with no `data-rev`.
// Each check restores the level to "follow the system" when it ends.
// The Home reorder FLIP: UI-mo-m2-slide, UI-mo-m2-reduced, UI-mo-off-m2, UI-mo-m2-rollback.
// Loading and empty states: UI-mo-m7-wait, UI-mo-m7-skel, UI-mo-m7-empty-once, UI-mo-off-m7.
import type { WebContents } from 'electron';
import { centerOf, mouse, until } from './testmode-ui';
import { durations, followSystem, restore, running, setLevel, settled, type Level, type MotionCtx } from './testmode-motion';

const J = JSON.stringify;
const run = <T>(wc: WebContents, code: string): Promise<T> => wc.executeJavaScript(code) as Promise<T>;

type Snap = { cls: string; same: boolean; rev: string | null; alert: boolean; title: string; sev: string | null };

export async function homeChecks(c: MotionCtx): Promise<void> {
  const { h, check } = c;
  const wc = h.mainWindow.hostView()!.webContents;
  const q = <T>(js: string) => run<T>(wc, js);
  followSystem(c);
  try {
    await q(`document.querySelector('.rail .ri.host[title="Home"]')?.click(), true`);
    if (!(await until(5_000, () => q<boolean>(`!!document.querySelector('.tiles .tile[data-id]')`)))) { check('UI-mo-m1-home', false, 'no tile'); return; }
    // A tile whose plugin runs: the first one with no state box (`.sbox`).
    const id = await q<string | null>(`document.querySelector('.tiles .tile[data-id]:not(:has(.sbox)) .tt')?.closest('.tile')?.dataset.id ?? null`);
    if (!id) { check('UI-mo-m1-home', false, await q<string>(`[...document.querySelectorAll('.tiles .tile')].map(t => t.className + '|' + t.innerHTML.slice(0, 400)).join('\\n')`)); return; }
    const sel = `.tile[data-id="${id}"]`;
    const mark = () => q(`(document.querySelector(${J(sel)}).__mo = 'm1', true)`);
    const snap = () => q<Snap>(`(() => { const t = document.querySelector(${J(sel)}); return { cls: t?.className ?? '', same: t?.__mo === 'm1', rev: t?.getAttribute('data-rev') ?? null, alert: !!t?.classList.contains('alert'),
      title: t?.querySelector('.tt')?.textContent ?? '', sev: t?.querySelector('.sev')?.textContent ?? null }; })()`);
    let n = 0;
    const push = async (severity: 'normal' | 'alert', title?: string): Promise<Snap | null> => {
      const t = title ?? `Motion probe ${++n}`;
      h.host.contributions.setSummary(id, { title: t, lines: ['one', 'two'], severity });
      return (await until(6_000, async () => (await snap()).title === t)) ? snap() : null; // the tile applies one update per 2 s
    };
    const swap = async (level: Level): Promise<void> => {
      await setLevel(c, level);
      await push('normal'); // settle on a known summary at the level
      await mark();
      const before = (await snap()).rev;
      const s = await push('normal');
      const d = await durations(wc, `${sel} .tt`);
      const exp = level === 'off' ? 0 : 0.12;
      check(`UI-mo-m1-swap-${level}`, !!s && s.same && s.rev !== null && s.rev !== before && !!d && d.animation[0] === exp, J([before, s, d]));
      const a = await push('alert');
      const da = await durations(wc, sel, '::after');
      const expA = level === 'full' ? 0.24 : level === 'reduced' ? 0.12 : 0;
      check(`UI-mo-m1-alert-${level}`, !!a && a.same && a.alert && !!da && da.transition[0] === expA, J([a, da]));
      if (level === 'off') {
        const r = await running(wc, `${sel}, ${sel} *`);
        const dd = await durations(wc, `${sel} .tt`);
        check('UI-mo-off-home', !!dd && dd.animation[0] === 0 && r.count === 0, J([r, dd]));
      }
      await push('normal');
    };
    for (const level of ['full', 'reduced', 'off'] as const) await swap(level);

    // A reorder replays nothing: once the fade is over `data-rev` is gone, so a tile the order pass puts back (moved before its first sibling and back) starts no animation.
    await setLevel(c, 'full');
    await push('normal');
    await new Promise(r => setTimeout(r, 900));
    const gone = (await snap()).rev === null;
    // Moved to the other end of the grid (the end, or the front for the last tile) and put back: both moves are real, the index changes each time.
    const moved = await q<boolean>(`(() => { const t = document.querySelector(${J(sel)}), g = t.parentElement, at = () => [...g.children].indexOf(t), i0 = at(), next = t.nextElementSibling;
      if (g.children.length < 2) return false;
      if (next) g.append(t); else g.insertBefore(t, g.firstElementChild);
      const i1 = at(); g.insertBefore(t, next); return i1 !== i0 && at() === i0; })()`);
    await new Promise(r => setTimeout(r, 50));
    const rr = await running(wc, `${sel}, ${sel} *`);
    check('UI-mo-m1-reorder-quiet', gone && moved && rr.count === 0, J([gone, moved, rr]));
    await m2Checks(c, wc);
    await m7Checks(c, wc);

    // A change that is not a summary rebuilds the tile as before: a new element, no data-rev. (A disable and a re-enable of the plugin.)
    await setLevel(c, 'full');
    await push('normal');
    await mark();
    await run(wc, `window.evecyno.call('plugin.enable', ${J({ id, on: false })}).then(() => true, () => false)`);
    const off = await until(5_000, async () => (await snap()).same === false);
    const s = await snap();
    check('UI-mo-m1-rebuild', off && s.rev === null, J(s));
    await run(wc, `window.evecyno.call('plugin.enable', ${J({ id, on: true })}).then(() => true, () => false)`);
    await until(10_000, async () => h.host.isReady(id));
  } finally {
    await restore(c);
  }
}

/**
 * Alt + Right on the first tile moves it one place later (the keyboard path of `applyOrder`). The page code runs inside one evaluation so the transition's
 * first frame is read before any frame passes. A refused reorder (the host's `prefs.setOrder` throws) is rolled back by the order pass of the next render and slides too.
 */
async function m2Checks(c: MotionCtx, wc: WebContents): Promise<void> {
  const { h, check } = c;
  const prefs = h.host.prefs as unknown as { setOrder(ids: string[]): void };
  const setOrder = prefs.setOrder.bind(prefs);
  const refuse = { on: false, delay: 0 };
  prefs.setOrder = (ids: string[]) => { if (refuse.on) { const end = Date.now() + refuse.delay; while (Date.now() < end) { /* the host answers late: the page is mid-slide when the refusal lands */ } throw new Error('refused'); } setOrder(ids); };
  const orderNow = (): Promise<string[]> => run<string[]>(wc, `[...document.querySelectorAll('.tiles > .tile[data-id]')].map(t => t.dataset.id)`);
  const orig = await orderNow();
  // The press's own `home.reorder` and its `home.changed` land within a few frames; the reset waits for them, then lets the slide it causes end (`.mo-move` lasts 240 ms).
  const pause = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));
  const reset = async (): Promise<void> => { await pause(400); refuse.on = false; setOrder(orig); await until(6_000, async () => J(await orderNow()) === J(orig)); await pause(400); };
  try {
    if (orig.length < 2) { check('UI-mo-m2-slide', false, `${orig.length} tiles`); return; }
    // One press: what the page shows right after the handler ran, before any frame.
    const press = (id?: string, key = 'ArrowRight'): Promise<{ ids: string[]; mo: string[]; inline: string[]; tr: string[]; start: string[]; focus: boolean; before: Record<string, [number, number]>; after: Record<string, [number, number]> }> => run(wc, `(() => {
      const grid = document.querySelector('.tiles'), tiles = () => [...grid.querySelectorAll(':scope > .tile[data-id]')];
      const box = () => Object.fromEntries(tiles().map(t => { const r = t.getBoundingClientRect(); return [t.dataset.id, [Math.round(r.left), Math.round(r.top)]]; }));
      const first = ${J(id ?? null)} ? tiles().find(x => x.dataset.id === ${J(id ?? null)}) : tiles()[0], before = box();
      first.focus();
      first.dispatchEvent(new KeyboardEvent('keydown', { key: ${J(key)}, altKey: true, bubbles: true, cancelable: true }));
      const t = tiles(), others = t.filter(x => x !== first);
      return { ids: t.map(x => x.dataset.id), mo: t.filter(x => x.classList.contains('mo-move')).map(x => x.dataset.id), inline: t.map(x => x.style.transform),
        tr: others.map(x => getComputedStyle(x).transitionProperty + ' ' + getComputedStyle(x).transitionDuration), start: t.map(x => getComputedStyle(x).transform),
        focus: document.activeElement === first, before, after: box() };
    })()`);
    const level = async (l: Level): Promise<boolean> => { await setLevel(c, l); return until(3_000, async () => (await run<string>(wc, `document.documentElement.dataset.motion ?? ''`)) === l); };

    // Full: the neighbours slide.
    await level('full');
    await new Promise(r => setTimeout(r, 300));
    const f = await press();
    const moved = f.ids[1] === orig[0] && f.ids[0] === orig[1];
    const slid = f.mo.length >= 1 && f.mo.includes(orig[1]);
    const trOk = f.tr.some(x => x.startsWith('transform ') && /^transform 0\.18s/.test(x));
    const offset = f.start[f.ids.indexOf(orig[1])] !== 'none' && f.start[f.ids.indexOf(orig[1])] !== 'matrix(1, 0, 0, 1, 0, 0)';
    const ok1 = await settled(wc, '.tiles .tile');
    await new Promise(r => setTimeout(r, 120));
    const end = await run<{ mo: number; tf: string[]; boxes: Record<string, [number, number]>; focus: string }>(wc, `(() => { const g = document.querySelector('.tiles'), t = [...g.querySelectorAll(':scope > .tile[data-id]')];
      return { mo: t.filter(x => x.classList.contains('mo-move') || x.style.transform !== '').length, tf: t.map(x => getComputedStyle(x).transform), focus: document.activeElement?.closest?.('.tile')?.dataset.id ?? '',
        boxes: Object.fromEntries(t.map(x => { const r = x.getBoundingClientRect(); return [x.dataset.id, [Math.round(r.left), Math.round(r.top)]]; })) }; })()`);
    const cell = end.boxes[orig[1]]?.[0] === f.before[orig[0]]?.[0] && end.boxes[orig[1]]?.[1] === f.before[orig[0]]?.[1];
    check('UI-mo-m2-slide', moved && slid && trOk && offset && f.focus && ok1 && end.mo === 0 && end.tf.every(x => x === 'none') && cell && end.focus === orig[0], J([f, end, ok1]));
    await reset();

    // Reduced and Off: the cells are taken at once, nothing is set.
    for (const [lv, name] of [['reduced', 'UI-mo-m2-reduced'], ['off', 'UI-mo-off-m2']] as const) {
      await level(lv);
      const r = await press();
      const cells = r.after[orig[1]]?.[0] === r.before[orig[0]]?.[0] && r.after[orig[1]]?.[1] === r.before[orig[0]]?.[1];
      const run0 = await running(wc, '.tiles .tile');
      check(name, r.ids[0] === orig[1] && r.mo.length === 0 && r.inline.every(x => x === '') && r.start.every(x => x === 'none') && cells && r.focus && run0.count === 0, J([r, run0]));
      await reset();
    }

    // The page's recorder for the checks below: every `.mo-move` added or removed (with the time), and every tile's box on each frame.
    const arm = (): Promise<boolean> => run(wc, `(() => { const g = document.querySelector('.tiles'), tiles = () => [...g.querySelectorAll(':scope > .tile[data-id]')];
      const rec = window.__m2r = { mo: [], fr: [], stop: false };
      rec.obs = new MutationObserver(list => { const next = new Map(); for (let i = list.length - 1; i >= 0; i--) { const m = list[i], el = m.target; if (!el.dataset || !el.dataset.id) continue;
        const was = (m.oldValue || '').split(' ').includes('mo-move'), is = next.has(el) ? next.get(el) : el.classList.contains('mo-move'); next.set(el, was);
        if (!was && is) rec.mo.push([el.dataset.id, '+', performance.now()]); if (was && !is) rec.mo.push([el.dataset.id, '-', performance.now()]); } });
      rec.obs.observe(g, { attributes: true, attributeFilter: ['class'], attributeOldValue: true, subtree: true });
      const tick = ts => { if (rec.stop) return; rec.fr.push([ts, Object.fromEntries(tiles().map(t => { const r = t.getBoundingClientRect(); return [t.dataset.id, [r.left, r.top]]; }))]); requestAnimationFrame(tick); };
      requestAnimationFrame(tick); return true; })()`);
    type Rec = { mo: [string, '+' | '-', number][]; fr: [number, Record<string, [number, number]>][] };
    const disarm = (): Promise<Rec> => run(wc, `(window.__m2r.stop = true, window.__m2r.obs.disconnect(), { mo: window.__m2r.mo, fr: window.__m2r.fr })`);
    // The largest distance a tile moved between two frames, as a share of what a steady slide over that time would cover plus a margin: > 1 is a jump.
    // `capAfter` (the time of the rollback): the first frame drawn after it is held to at most two 60 Hz frames of travel, whatever its own length (a long frame under load must not widen it).
    const jumpOf = (r: Rec, pitch: number, capAfter?: number): number => {
      let worst = 0;
      for (let i = 1; i < r.fr.length; i++) {
        const first = capAfter !== undefined && r.fr[i][0] > capAfter && r.fr[i - 1][0] <= capAfter;
        const dt = first ? Math.min(r.fr[i][0] - r.fr[i - 1][0], 34) : r.fr[i][0] - r.fr[i - 1][0];
        for (const [id, p] of Object.entries(r.fr[i][1])) { const q0 = r.fr[i - 1][1][id]; if (!q0) continue; worst = Math.max(worst, Math.hypot(p[0] - q0[0], p[1] - q0[1]) / (pitch * (dt / 180) * 2.5 + 6)); }
      }
      return worst;
    };
    const pitchOf = (b: Record<string, [number, number]>): number => Math.hypot(b[orig[1]][0] - b[orig[0]][0], b[orig[1]][1] - b[orig[0]][1]);
    const boxesNow = (): Promise<Record<string, [number, number]>> => run(wc, `Object.fromEntries([...document.querySelectorAll('.tiles > .tile[data-id]')].map(t => { const r = t.getBoundingClientRect(); return [t.dataset.id, [r.left, r.top]]; }))`);
    const home = await boxesNow();
    const close = (a: Record<string, [number, number]>, b: Record<string, [number, number]>): boolean => orig.every(id => Math.abs(a[id][0] - b[id][0]) <= 1 && Math.abs(a[id][1] - b[id][1]) <= 1);

    // A refused reorder: the host answers ~90 ms late, mid-slide. The tiles go back without a jump (each tile's box right after the rollback is where it was drawn
    // a frame before, within one frame of a steady slide), only additions of `.mo-move` are logged, and the end boxes are the original cells.
    await level('full');
    await pause(300);
    await arm();
    refuse.on = true;
    refuse.delay = 90;
    const p = await press();
    const back = await until(4_000, async () => J(await orderNow()) === J(orig));
    await pause(500);
    refuse.delay = 0;
    const rb = await disarm();
    const adds2 = rb.mo.filter(x => x[1] === '+');
    const jump = jumpOf(rb, pitchOf(home), adds2.length >= 2 ? adds2[adds2.length - 1][2] : undefined); // the last addition is the rollback's slide
    const adds = rb.mo.filter(x => x[1] === '+').length;
    check('UI-mo-m2-rollback', p.ids[0] === orig[1] && back && adds >= 2 && jump <= 1.5 && close(await boxesNow(), home), J({ ids: p.ids, back, adds, jump }));
    refuse.on = false;
    await reset();

    // Two presses 150 ms apart (right, then the same tile left): no tile loses `.mo-move` before its own slide (180 ms) is over, however many timers were started.
    await level('full');
    await pause(300);
    await arm();
    await press();
    await pause(150);
    await press(orig[0], 'ArrowLeft'); // the tile that just moved goes back while the slide is under way
    await pause(700);
    const dp = await disarm();
    const early: string[] = [];
    for (const [id, kind, t] of dp.mo) {
      if (kind !== '-' || dp.mo.some(x => x[0] === id && x[1] === '+' && Math.abs(x[2] - t) < 2)) continue; // a removal the same flip undoes (the class is cleared, then added again) is not a cut
      const lastAdd = dp.mo.filter(x => x[0] === id && x[1] === '+' && x[2] <= t).map(x => x[2]).pop();
      if (lastAdd !== undefined && t - lastAdd < 180) early.push(`${id.slice(-6)} ${Math.round(t - lastAdd)} ms`);
    }
    check('UI-mo-m2-double-press', dp.mo.some(x => x[1] === '+') && early.length === 0 && jumpOf(dp, pitchOf(home)) <= 1.5, J({ early, n: dp.mo.length, jump: jumpOf(dp, pitchOf(home)) }));
    await reset();

    // A drop: the dragged tile takes its cell at once (it was the lifted clone a moment ago); only the tiles it passed slide.
    await level('full');
    await pause(300);
    const grip = await centerOf(h, `.tiles > .tile[data-id="${orig[0]}"] .tgrip`);
    const tgt = await centerOf(h, `.tiles > .tile[data-id="${orig[1]}"]`);
    const wid = await run<number>(wc, `document.querySelector('.tiles > .tile[data-id="${orig[1]}"]').getBoundingClientRect().width`);
    const target = tgt ? { x: tgt.x + wid * 0.3, y: tgt.y } : null; // the right half of the next tile: the dragged tile is dropped after it
    if (!grip || !target) check('UI-mo-m2-drag', false, `grip ${J(grip)} target ${J(target)}`);
    else {
      await arm();
      await mouse.down(h, grip.x, grip.y);
      await mouse.glide(h, grip.x, grip.y, target.x, target.y);
      await pause(100);
      await mouse.up(h, target.x, target.y);
      await until(4_000, async () => (await orderNow())[0] !== orig[0]);
      await pause(500);
      const dd = await disarm();
      const dragged = dd.mo.filter(x => x[0] === orig[0] && x[1] === '+').length;
      const passed = dd.mo.filter(x => x[0] !== orig[0] && x[1] === '+').length;
      check('UI-mo-m2-drag', (await orderNow())[0] !== orig[0] && dragged === 0 && passed >= 1, J({ dragged, passed, order: (await orderNow()).map(x => x.slice(-6)) }));
    }
    // A tile that comes back before the others is placed, not slid: it is inserted at the grid end first, and the reorder slide is for the same tiles in a new order.
    if (orig.length >= 2) {
      await level('full');
      await reset();
      const real = await run<Array<{ id: string }>>(wc, `window.evecyno.call('home.list', {})`);
      const mid = orig[0]; // the first tile comes back at the grid end first
      const emit = (list: unknown[]): void => { h.server.emit('home.changed' as never, list as never, 'main'); };
      emit(real.filter(i => i.id !== mid));
      const gone = await until(5_000, () => run<boolean>(wc, `!document.querySelector('.tiles > .tile[data-id=${J(mid)}]')`));
      await run(wc, `(() => { window.__m2add = []; const o = new MutationObserver(rs => { for (const r of rs) if (r.type === 'attributes' && r.target.classList?.contains('mo-move')) window.__m2add.push(r.target.dataset.id); });
        o.observe(document.querySelector('.tiles'), { attributes: true, attributeFilter: ['class'], subtree: true }); window.__m2o = o; return true; })()`);
      emit(real);
      const back = await until(5_000, () => run<boolean>(wc, `!!document.querySelector('.tiles > .tile[data-id=${J(mid)}]')`));
      await pause(400);
      const rec = await run<{ add: string[]; ids: string[] }>(wc, `(() => { window.__m2o.disconnect(); return { add: window.__m2add, ids: [...document.querySelectorAll('.tiles > .tile[data-id]')].map(t => t.dataset.id) }; })()`);
      check('UI-mo-m2-new-tile', gone && back && rec.add.length === 0 && J(rec.ids) === J(orig), J(rec));
    }
  } finally {
    refuse.on = false;
    refuse.delay = 0;
    prefs.setOrder = setOrder;
    await reset();
  }
}

type Timing = { delay: number; fill: string; duration: number; opacity: string; at: number } | null;

/**
 * The Home first-start tile (`tile-first`) is drawn from a list that has one plugin starting with no summary yet. Its `.wait` wrapper hides the skeleton for 300 ms at every
 * level (read from the animation's own timing, not the wall clock) and fades it in over 180 / 120 / 0 ms; the `.skel` lines pulse only at Full. An empty Home (no plugin
 * installed) keeps its `.empty` node across redraws, so the fade plays once.
 */
async function m7Checks(c: MotionCtx, wc: WebContents): Promise<void> {
  const { h, check } = c;
  const q = <T>(js: string) => run<T>(wc, js);
  const emit = (list: unknown[]): void => { h.server.emit('home.changed' as never, list as never, 'main'); };
  const real = await q<Array<Record<string, unknown> & { id: string }>>(`window.evecyno.call('home.list', {})`);
  if (real.length === 0) { check('UI-mo-m7-wait', false, 'no plugin'); return; }
  const shownId = await q<string | null>(`document.querySelector('.tiles .tile[data-id]:not(:has(.sbox))')?.dataset.id ?? null`);
  const base = real.find(i => i.id === shownId) ?? real[0]; // a plugin whose tile is on the page
  const first = { ...base, state: 'starting', tile: undefined, popped: false };
  const sel = `.tiles .tile[data-id="${first.id}"]`;
  const level = async (l: Level): Promise<boolean> => { await setLevel(c, l); return until(3_000, async () => (await q<string>(`document.documentElement.dataset.motion ?? ''`)) === l); };
  try {
    const want: Record<Level, number> = { full: 180, reduced: 120, off: 0 };
    const out: unknown[] = [];
    let waitOk = true, skelOk = true, offOk = true;
    let contentOk = true;
    const content: unknown[] = [];
    for (const lvl of ['full', 'reduced', 'off'] as const) {
      await level(lvl);
      emit(real);
      await until(5_000, () => q<boolean>(`!document.querySelector('${sel} .wait')`));
      // The observer is up before the list is sent: it pauses the mark's animation inside its 300 ms delay the moment the tile is inserted (a finished animation with fill backwards
      // drops out of `getAnimations()`, so a read after a poll could see none) and records its timing then.
      await q(`(() => { window.__m7w = null; const SEL = ${J(sel)}; const o = new MutationObserver(() => { const w = document.querySelector(SEL + ' .wait'); if (!w || window.__m7w) return;
        const a = w.getAnimations({ subtree: false })[0]; if (!a) { window.__m7w = { none: true }; o.disconnect(); return; } const tm = a.effect.getTiming(); a.pause(); a.currentTime = 100;
        window.__m7w = { delay: tm.delay, fill: tm.fill, duration: tm.duration, opacity: getComputedStyle(w).opacity, at: a.currentTime, skel: [...w.querySelectorAll('.skel')].flatMap(e => e.getAnimations().map(x => x.animationName + ':' + x.playState)) }; o.disconnect(); });
        o.observe(document.querySelector('.main'), { childList: true, subtree: true }); window.__m7o = o; return true; })()`);
      emit(real.map(i => (i.id === first.id ? first : i)));
      if (!(await until(5_000, () => q<boolean>(`!!document.querySelector('${sel} .wait .skel')`)))) { waitOk = false; out.push([lvl, 'no .wait', await q<string>(`(document.querySelector('${sel}')?.outerHTML ?? 'no tile ' + [...document.querySelectorAll('.tiles .tile')].length).slice(0, 300)`), JSON.stringify(first).slice(0, 300)]); continue; }
      await until(5_000, () => q<boolean>(`!!window.__m7w`));
      const rec = await q<(NonNullable<Timing> & { skel: string[] }) | { none: true } | null>(`(window.__m7o?.disconnect(), window.__m7w)`);
      const t: Timing = rec && !('none' in rec) ? rec : null;
      const skel = rec && !('none' in rec) ? rec.skel : [];
      const wantSkel = lvl === 'full' ? 'mo-wait:running' : 'mo-wait:paused';
      const w = !!t && t.delay === 300 && t.fill === 'backwards' && t.duration === want[lvl] && t.opacity === '0' && t.at === 100;
      const sk = skel.length === 4 && skel.every(x => x === wantSkel);
      waitOk = waitOk && w;
      skelOk = skelOk && sk;
      out.push([lvl, t, skel]);
      if (lvl === 'off') {
        // At Off the mark appears once the 300 ms have passed and nothing runs after it (the delay is a wait, not motion).
        await q(`document.querySelector('${sel} .wait').getAnimations()[0]?.play(), true`);
        await new Promise(r => setTimeout(r, 450));
        const r = await running(wc, `${sel}, ${sel} *`);
        const op = await q<string>(`getComputedStyle(document.querySelector('${sel} .wait')).opacity`);
        offOk = r.count === 0 && op === '1';
        out.push(['off-after', r, op]);
      }
      // Content in: the plugin's first summary replaces the skeleton tile, and the new tile's parts fade in over 120 ms (Full and Reduced) or at once (Off), as a patched tile's do.
      const withTile = { ...first, state: 'running', tile: { title: 'Content in', lines: ['first line'], severity: 'normal', asOf: new Date().toISOString() } };
      emit(real.map(i => (i.id === first.id ? withTile : i)));
      await until(5_000, () => q<boolean>(`!!document.querySelector('${sel} .tt') && !document.querySelector('${sel} .wait')`));
      const cin = await q<{ rev: string | null; d: number; n: number }>(`(() => { const t = document.querySelector('${sel}'), tt = t.querySelector('.tt'); return { rev: t.getAttribute('data-rev'), d: parseFloat(getComputedStyle(tt).animationDuration), n: tt.getAnimations().length }; })()`);
      content.push([lvl, cin]);
      contentOk = contentOk && cin.rev !== null && cin.d === (lvl === 'off' ? 0 : 0.12) && (lvl === 'off' || cin.n === 1);
    }
    check('UI-mo-m7-content', contentOk, J(content));
    check('UI-mo-m7-wait', waitOk, J(out));
    check('UI-mo-m7-skel', skelOk, J(out));
    check('UI-mo-off-m7', offOk, J(out));
    emit(real);

    // UI-mo-m7-empty-once: three `home.changed` with nothing installed: the same `.empty` element, never removed, so one animation.
    await level('full');
    emit([]);
    const up = await until(5_000, () => q<boolean>(`!!document.querySelector('.main .empty')`));
    await q(`(() => { const e = document.querySelector('.main .empty'); e.__mo = 'm7'; window.__m7 = { gone: 0 }; const o = new MutationObserver(l => { for (const m of l) for (const n of m.removedNodes) if (n === e || n.contains?.(e)) window.__m7.gone++; });
      o.observe(document.querySelector('.main'), { childList: true, subtree: true }); window.__m7.obs = o; return true; })()`);
    for (let i = 0; i < 3; i++) { emit([]); await new Promise(r => setTimeout(r, 80)); }
    const res = await q<{ same: boolean; gone: number; n: number }>(`(() => { window.__m7.obs.disconnect(); const e = document.querySelector('.main .empty'); return { same: e?.__mo === 'm7', gone: window.__m7.gone, n: e ? e.getAnimations().length : -1 }; })()`);
    check('UI-mo-m7-empty-once', up && res.same && res.gone === 0 && res.n <= 1, J(res));
  } finally {
    emit(real);
    await until(5_000, () => q<boolean>(`!!document.querySelector('.tiles .tile[data-id]:not(:has(.sbox))')`));
    await restore(c);
  }
}
