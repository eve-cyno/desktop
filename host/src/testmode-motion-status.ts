// Motion checks: status (the top bar's status area). An item whose tone changes keeps its
// element, flips `data-rev` and sends one ring (`mo-ring`, `--dur-cue`); a text-only change moves nothing. The test changes the ESI row through `StatusModel.rows`
// (the same row the presence service drives), so the real status.changed path runs. Each check restores the level to "follow the system" when it ends.
import type { WebContents } from 'electron';
import type { StatusRow } from '../shared/hostui';
import { until } from './testmode-ui';
import { durations, followSystem, restore, running, setLevel, type Level, type MotionCtx } from './testmode-motion';

const J = JSON.stringify;
const run = <T>(wc: WebContents, code: string): Promise<T> => wc.executeJavaScript(code) as Promise<T>;

type Snap = { same: boolean; rev: string | null; text: string; sc: string };
const SEL = `.top .st .sti[data-row="host:esi"]`;

export async function statusChecks(c: MotionCtx): Promise<void> {
  const { h, check } = c;
  const wc = h.mainWindow.hostView()!.webContents;
  const q = <T>(js: string) => run<T>(wc, js);
  const orig = h.status.rows.bind(h.status);
  let extra: StatusRow[] = []; // host and plugin rows the check adds to the real list
  let mode: { text: string; tone: 'ok' | 'warn' } = { text: 'ESI ok', tone: 'ok' };
  h.status.rows = () => [...orig().filter(r => !extra.some(e => e.id === r.id)).map(r => r.id === 'host:esi' ? { ...r, text: mode.text, tone: mode.tone } : r), ...extra];
  const snap = () => q<Snap | null>(`(() => { const e = document.querySelector(${J(SEL)}); return e ? { same: e.__mo === 'm8', rev: e.getAttribute('data-rev'), text: e.textContent.trim(), sc: e.style.getPropertyValue('--sc') } : null; })()`);
  const set = async (text: string, tone: 'ok' | 'warn'): Promise<Snap | null> => {
    mode = { text, tone };
    h.status.changed();
    return (await until(5_000, async () => (await snap())?.text === text)) ? snap() : null;
  };
  const done: boolean[] = []; // the verdicts of the per-level ring checks, for the aggregate
  const rcheck = (name: string, ok: boolean, detail?: string): void => { done.push(ok); check(name, ok, detail); };
  followSystem(c);
  try {
    if (!(await until(5_000, async () => (await snap()) !== null))) { check('UI-mo-m8-ring', false, 'no ESI row'); return; }
    const ring = async (level: Level): Promise<void> => {
      await setLevel(c, level);
      await set('ESI ok', 'ok');
      await q(`(document.querySelector(${J(SEL)}).__mo = 'm8', true)`);
      const before = (await snap())?.rev ?? null;
      const s = await set('ESI: some reads failing', 'warn');
      const dot = await durations(wc, `${SEL} .sd`);
      const dr = await durations(wc, `${SEL} .sd`, '::after');
      const t = level === 'full' ? 0.24 : level === 'reduced' ? 0.12 : 0;
      const a = level === 'full' ? 0.48 : 0;
      rcheck(`UI-mo-m8-ring-${level}`, !!s && s.same && s.rev !== null && s.rev !== before && !!dot && dot.transition[0] === t && !!dr && dr.animation[0] === a, J([before, s, dot, dr]));
      if (level === 'full') {
        // Only the ring's own animations count: the 240 ms colour transition on `.sd` runs at the same moment and is not the ring.
        const r = await running(wc, `${SEL} .sd::after, ${SEL} .sd`);
        const rings = r.names.filter(n => n === 'mo-ring' || n === 'mo-ring-b');
        rcheck('UI-mo-m8-ring-runs', rings.length > 0, J(r));
      }
      if (level === 'off') {
        const r = await running(wc, `${SEL}, ${SEL} *`);
        rcheck('UI-mo-off-status', r.count === 0, J(r));
      }
    };
    for (const level of ['full', 'reduced', 'off'] as const) await ring(level);
    check('UI-mo-m8-ring', done.length === 5 && done.every(Boolean), J(done));

    // A text-only change: the same element, no flip, nothing runs.
    await setLevel(c, 'full');
    await set('ESI ok', 'ok');
    await until(2_000, async () => (await running(wc, `${SEL}, ${SEL} *`)).count === 0);
    await q(`(document.querySelector(${J(SEL)}).__mo = 'm8', true)`);
    const before = (await snap())?.rev ?? null;
    const t = await set('ESI ok, again', 'ok');
    const r = await running(wc, `${SEL}, ${SEL} *`);
    check('UI-mo-m8-steady', !!t && t.same && t.rev === before && r.count === 0, J([before, t, r]));

    // A host row that appears after the first draw rings once; a re-render rings nothing; a plugin row that appears rings nothing; the first draw rings nothing.
    const ROW = (id: string) => `.top .st .sti[data-row="${id}"]`;
    const revs = () => q<(string | null)[]>(`[...document.querySelectorAll('.top .st .sti')].map(e => e.getAttribute('data-rev'))`);
    const gone = (id: string) => until(2_000, async () => (await q<string | null>(`document.querySelector(${J(ROW(id))})?.getAttribute('data-rev') ?? null`)) === null);
    const rev = (id: string) => q<string | null>(`document.querySelector(${J(ROW(id))})?.getAttribute('data-rev') ?? null`);
    const add = async (...rows: StatusRow[]): Promise<void> => { extra = rows; h.status.changed(); await until(5_000, async () => (await q<boolean>(`!!document.querySelector(${J(ROW(rows[rows.length - 1]!.id))})`))); };
    const host: StatusRow = { id: 'host:sidecar', text: 'Service stopped', tone: 'bad' };
    const plug: StatusRow = { id: 'plugin:mo-probe', text: 'Probe', tone: 'ok', pluginId: 'mo-probe', colorClass: 'c-fit' };
    await setLevel(c, 'full');
    await add(host);
    const appeared = await rev(host.id);
    check('UI-mo-m8-new-row-rings', appeared === 'a' || appeared === 'b', J(appeared));
    check('UI-mo-m8-new-row-clears', await gone(host.id), J(await revs()));
    h.status.changed(); // the same rows again
    await new Promise(r => setTimeout(r, 200));
    check('UI-mo-m8-redraw-quiet', (await revs()).every(x => x === null), J(await revs()));
    await add(host, plug);
    await new Promise(r => setTimeout(r, 100));
    check('UI-mo-m8-plugin-row-quiet', (await rev(plug.id)) === null && (await q<boolean>(`!!document.querySelector(${J(ROW(plug.id))})`)), J(await revs()));
    // The first draw: a new `initStatus` (its own first draw) draws the current rows (the sidecar row among them) into a detached bar; nothing in it rings.
    const first = await q<{ rows: number; revs: (string | null)[]; err?: string }>(`(async () => { try {
      const src = document.querySelector('script[type=module]')?.src; const url = src ? src.replace(/[^/]*$/, 'status.js') : null;
      if (!url) return { rows: -1, revs: [] };
      const m = await import(url);
      const win = document.createElement('div'); win.innerHTML = '<div class="top"><div class="st"></div></div>';
      await m.initStatus(win);
      const l = [...win.querySelectorAll('.st .sti')];
      return { rows: l.length, revs: l.map(e => e.getAttribute('data-rev')) };
    } catch (e) { return { rows: -2, revs: [], err: String(e && e.message || e) }; } })()`);
    check('UI-mo-m8-first-draw-quiet', first.rows >= 2 && first.revs.every(x => x === null), J(first));
    extra = [];
  } finally {
    h.status.rows = orig;
    h.status.changed();
    await restore(c);
  }
}
