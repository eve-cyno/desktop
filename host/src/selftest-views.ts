// Node-only self-test of the view helpers: slot geometry and memory pressure (no Electron): node dist/selftest-views.js
import { PRESSURE, availableFraction, pressureVictims } from './memwatch';
import { slotBounds } from './slotgeom';
import { HostUiServer } from './hostui/server';
import type { IpcEvt } from './hostui/server';
import { registerViewSlot } from './viewslot';
import { textZoom } from './textzoom';
import { scaleRect } from './textsize';
import { makeWake } from './wake';
import type { HostReply, WindowId } from '../shared/hostui';
import { selftest } from './selfcheck';

const suite = selftest('views');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const no = () => { throw new Error('unused'); };
const near = (a: number | null, b: number) => a !== null && Math.abs(a - b) < 1e-9;

{
  const r = slotBounds({ left: 52.4, top: 90.6, right: 1280, bottom: 800 });
  check('GEOM-slot-round', JSON.stringify(r) === JSON.stringify({ x: 52, y: 91, width: 1228, height: 709 }), JSON.stringify(r));
  const a = slotBounds({ left: 0, top: 0, right: 300.5, bottom: 100 });
  const b = slotBounds({ left: 300.5, top: 0, right: 600, bottom: 100 });
  check('GEOM-shared-edge', a.x + a.width === b.x, JSON.stringify([a, b]));
}
{
  const meminfo = 'MemTotal:       16384000 kB\nMemFree:          100000 kB\nMemAvailable:     819200 kB\nBuffers: 1 kB\n';
  check('MEM-linux', near(availableFraction('linux', () => meminfo, no), 0.05) && 0.05 < PRESSURE);
  check('MEM-windows', near(availableFraction('win32', no, () => ({ total: 8_000_000, free: 2_000_000 })), 0.25));
  check('MEM-unreadable', availableFraction('linux', no, no) === null && availableFraction('win32', no, no) === null
    && availableFraction('linux', () => 'garbage', no) === null);
}
{
  const p = (id: string, o: Partial<{ state: string; background: boolean; shown: boolean; held: boolean }> = {}) =>
    ({ id, state: 'running', background: false, shown: false, held: false, ...o });
  const v = pressureVictims([p('a'), p('b', { state: 'suspended' }), p('c', { background: true }), p('d', { shown: true }), p('e', { held: true }), p('f', { state: 'starting' }), p('g')]);
  check('MEM-victims', JSON.stringify(v) === JSON.stringify(['a', 'g']), JSON.stringify(v));
  // A background plugin is a victim only when its manifest opted in (suspendUnderPressure) and it has been idle; hidden and unheld as for any plugin.
  const q = (id: string, o: Partial<{ releasable: boolean; idle: boolean; shown: boolean; held: boolean }>) => ({ ...p(id, { background: true }), ...o });
  const bg = pressureVictims([q('m1', { releasable: true, idle: true }), q('m2', { releasable: true, idle: false }), q('m3', { releasable: false, idle: true }), q('m4', { releasable: true, idle: true, shown: true }), q('m5', { releasable: true, idle: true, held: true }), q('m6', { idle: true })]);
  check('MEM-victims-background-opt-in', JSON.stringify(bg) === JSON.stringify(['m1']), JSON.stringify(bg));
}

async function slots(): Promise<void> {
  type Win = { name: string };
  let handler: ((e: IpcEvt, ...a: unknown[]) => unknown) | undefined;
  const server = new HostUiServer({ handle: (_c, fn) => { handler = fn; } });
  server.attach({ id: 1, send: () => {} }, 'main');
  server.attach({ id: 2, send: () => {} }, 'popout:x');
  const win1: Win = { name: 'main' };
  let w1: Win | undefined = win1;
  const placed = new Map<string, Win>();
  let visibleCalls = 0;
  type Bounds = { x: number; y: number; width: number; height: number };
  const lastBounds = new Map<string, Bounds>();
  const host = {
    placeView: (id: string, t: { win: unknown; bounds: unknown } | null) => { if (t) { placed.set(id, t.win as Win); lastBounds.set(id, t.bounds as Bounds); } else placed.delete(id); },
    setViewVisible: () => { visibleCalls++; },
    placedWindow: (id: string) => placed.get(id) as never,
  };
  const vs = registerViewSlot(server, host, (id: WindowId) => (id === 'main' ? (w1 as never) : undefined));
  const call = async (wc: number, pluginId: string | null, rect: unknown): Promise<HostReply> =>
    await handler!({ sender: { id: wc }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, 'view.slot', { pluginId, rect }) as HostReply;
  const r = (l: number, t: number, rr: number, b: number) => ({ left: l, top: t, right: rr, bottom: b });

  check('VS-current-none', vs.currentIn('main') === null);
  await call(1, 'a', r(0, 0, 100, 100));
  check('VS-places-and-shows', placed.get('a') === win1 && visibleCalls === 1);
  check('VS-current-in', vs.currentIn('main') === 'a' && vs.currentIn('popout:x') === null);
  await call(1, 'a', r(0, 0, 200, 120)); // a resize of the slot: the view is not un-hidden
  check('VS-resize-keeps-hidden', visibleCalls === 1);
  vs.forget('main'); // the window closed (or its page reloaded): the same plugin's next report is a change again
  await call(1, 'a', r(0, 0, 200, 120));
  check('VS-forget-shows-again', visibleCalls === 2 && vs.currentIn('main') === 'a');
  await call(1, 'b', r(0, 0, 100, 100)); // another plugin: the first is parked, the new one shown
  check('VS-switch-parks-previous', !placed.has('a') && placed.get('b') === win1 && visibleCalls === 3);

  placed.set('b', { name: 'popout' }); // a pop-out took b
  await call(1, 'b', r(0, 0, 300, 300));
  await call(1, null, null);
  check('VS-popout-not-pulled', placed.get('b')?.name === 'popout');
  await call(1, 'c', r(0, 0, 100, 100)); await call(1, 'b', r(0, 0, 100, 100)); // c parked after b
  check('VS-foreign-view-kept', placed.get('b')?.name === 'popout' && placed.get('c') === undefined);

  w1 = undefined; // the main window is closing
  await call(1, 'd', r(0, 0, 100, 100));
  check('VS-closing-window-ignored', !placed.has('d'));
  w1 = win1;

  // Text size: the host page reports CSS px; the view is placed in window DIP (edges times the factor). Two slots sharing an edge keep it shared.
  const reset = (): void => { textZoom.set(100); };
  try {
    textZoom.set(110);
    await call(1, 'f', r(10, 20, 113, 77));
    const f = lastBounds.get('f')!;
    check('VS-scaled-by-factor', f.x === 11 && f.y === 22 && f.width === Math.round(113 * 1.1) - 11 && f.height === Math.round(77 * 1.1) - 22, JSON.stringify(f));
    // The page does not report a CSS rect that did not change, so a factor change places the view again from the last rect.
    textZoom.set(125);
    const f125 = lastBounds.get('f')!;
    check('VS-refactor-replaces-last-rect: no new report, the view follows the new factor', JSON.stringify(f125) === JSON.stringify(slotBounds(scaleRect(r(10, 20, 113, 77), 1.25))), JSON.stringify(f125));
    placed.set('f', { name: 'popout' }); // a pop-out took it: this page's last rect must not pull it back
    textZoom.set(150);
    check('VS-refactor-skips-a-view-placed-elsewhere', JSON.stringify(lastBounds.get('f')) === JSON.stringify(f125) && placed.get('f')?.name === 'popout', JSON.stringify(lastBounds.get('f')));
    placed.set('f', win1);
    textZoom.set(125);
    await call(1, 'g', r(0, 0, 33, 40)); const left = lastBounds.get('g')!;
    await call(1, 'h', r(33, 0, 90, 40)); const right = lastBounds.get('h')!;
    check('VS-scaled-shared-edge', left.x + left.width === right.x, JSON.stringify([left, right]));
    textZoom.set(100);
    await call(1, 'i', r(10, 20, 113, 77));
    check('VS-factor-100-unchanged', JSON.stringify(lastBounds.get('i')) === JSON.stringify({ x: 10, y: 20, width: 103, height: 57 }));
  } finally { reset(); }

  const bad = [r(10, 0, 5, 10), r(0, 10, 10, 5), r(0, 0, NaN, 1), 'x'];
  const replies = await Promise.all(bad.map(x => call(1, 'e', x)));
  check('VS-bad-rect', replies.every(x => !x.ok && x.error.code === 'bad_params') && !placed.has('e'), JSON.stringify(replies.map(x => x.ok)));
}

// The layer is asked before the view is shown; a slot change is announced; a pop-out page moves only its own plugin.
async function slotHooks(): Promise<void> {
  let handler: ((e: IpcEvt, ...a: unknown[]) => unknown) | undefined;
  const server = new HostUiServer({ handle: (_c, fn) => { handler = fn; } });
  server.attach({ id: 1, send: () => {} }, 'main');
  server.attach({ id: 2, send: () => {} }, 'popout:p.q.r');
  const log: string[] = [];
  const placed = new Map<string, unknown>();
  const host = {
    placeView: (id: string, t: { win: unknown } | null) => { if (t) placed.set(id, t.win); else placed.delete(id); },
    setViewVisible: (id: string) => { log.push(`show:${id}`); },
    placedWindow: (id: string) => placed.get(id) as never,
  };
  const winOf = { name: 'w' };
  const vs = registerViewSlot(server, host, () => winOf as never, { onSlot: (_w, id) => { log.push(`layer:${id}`); }, onChange: w => { log.push(`change:${w}`); } });
  const call = async (wc: number, pluginId: string | null, rect: unknown): Promise<HostReply> =>
    await handler!({ sender: { id: wc }, senderFrame: { url: 'eve-host://app/index.html', parent: null } }, 'view.slot', { pluginId, rect }) as HostReply;
  const r = { left: 0, top: 0, right: 10, bottom: 10 };
  await call(1, 'a', r);
  check('VS-layer-before-show', log.join() === 'layer:a,show:a,change:main', log.join());
  log.length = 0;
  await call(1, 'a', { ...r, right: 20 });
  check('VS-no-change-no-event', log.join() === 'layer:a', log.join()); // a resize: not a change
  await call(1, null, null);
  check('VS-change-on-release', log.includes('change:main') && vs.currentIn('main') === null, log.join());
  await call(1, 'b', r);
  log.length = 0;
  vs.forget('main');
  check('VS-change-on-forget', log.join() === 'change:main', log.join());
  const other = await call(2, 'someone.else.x', r);
  const own = await call(2, 'p.q.r', r);
  check('VS-popout-own-plugin-only', !other.ok && other.error.code === 'bad_params' && own.ok && vs.currentIn('popout:p.q.r') === 'p.q.r' && !placed.has('someone.else.x'));
}

async function wakes(): Promise<void> {
  const log: string[] = [];
  let state: string | undefined = 'stopped';
  const wake = makeWake({ restart: async () => { throw Object.assign(new Error('x'), { code: 'unavailable' }); }, state: () => state, fail: id => { log.push(`fail:${id}`); }, log: c => { log.push(`log:${c}`); } });
  await wake('a');
  check('WAKE-failure-marks-crashed', log.join() === 'log:unavailable,fail:a', log.join());
  log.length = 0; state = 'disabled'; // switched off or denied meanwhile: logged, but not a crash
  await wake('a');
  check('WAKE-disabled-is-not-a-crash', log.join() === 'log:unavailable', log.join());
  log.length = 0;
  await makeWake({ restart: async () => {}, state: () => 'running', fail: id => { log.push(id); }, log: c => { log.push(c); } })('a');
  check('WAKE-success-is-quiet', log.length === 0);
}

slots().then(slotHooks).then(wakes).then(() => {
  suite.end();
});
