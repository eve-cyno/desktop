// Node-only self-test of the window spot store and the placement rules (no Electron): node dist/selftest-windowstate.js
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DisplayInfo, Rect } from '@eve-cyno/plugin-api';
import { restoreGate } from './restoregate';
import { WindowStateStore, displayOf, modeFor, placeWindow } from './windowstate';
import { MinFollower, applyWindowMin, growTarget, workAreaOf } from './windowmin';
import { regrowOnce } from './regrow';
import type { MinWindow } from './windowmin';
import { selftest } from './selfcheck';

const suite = selftest('windowstate');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const disp = (id: number, x: number, w: number, h: number, primary = false): DisplayInfo =>
  ({ id, bounds: { x, y: 0, width: w, height: h }, workArea: { x, y: 0, width: w, height: h - 40 }, scaleFactor: 1, primary });
const A = disp(1, 0, 1920, 1080, true), B = disp(2, 1920, 1920, 1080);
const MIN = { width: 960, height: 600 };
const fb = (d: DisplayInfo) => ({ display: d, size: { width: 1280, height: 800 } });
const within = (r: Rect, a: Rect) => r.x >= a.x && r.y >= a.y && r.x + r.width <= a.x + a.width && r.y + r.height <= a.y + a.height;

{
  const r = placeWindow({ x: 5000, y: 100, width: 1000, height: 700 }, [A], fb(A), MIN);
  check('WS-restore-missing-display', r.x === Math.round((1920 - 1280) / 2) && r.y === Math.round((1040 - 800) / 2) && r.width === 1280 && r.height === 800, JSON.stringify(r));
}
{
  // PO-restore-missing-display: a pop-out spot on a monitor that is gone opens centred on the main window's display (here B), at 640x480.
  const POP = { width: 360, height: 240 };
  const main = displayOf({ x: 2100, y: 50, width: 1200, height: 800 }, [A, B]);
  const r = placeWindow({ x: 9000, y: 100, width: 700, height: 500 }, [A, B], { display: main!, size: { width: 640, height: 480 } }, POP);
  check('PO-restore-missing-display', main === B && within(r, B.workArea) && r.width === 640 && r.height === 480
    && r.x === B.workArea.x + Math.round((1920 - 640) / 2) && r.y === Math.round((1040 - 480) / 2), JSON.stringify(r));
  check('PO-display-of', displayOf({ x: 5000, y: 0, width: 100, height: 100 }, [A, B]) === undefined && displayOf({ x: 1800, y: 0, width: 400, height: 300 }, [A, B]) === B);
}
{
  const r = placeWindow({ x: 1920 - 600, y: 100, width: 1000, height: 700 }, [A, B], fb(B), MIN); // 600 of 1000 on A
  check('WS-restore-straddle', within(r, A.workArea) && r.width === 1000, JSON.stringify(r));
}
{
  const r = placeWindow({ x: 0, y: 0, width: 3000, height: 2000 }, [A], fb(A), MIN);
  check('WS-clamp-size', r.width === 1920 && r.height === 1040 && within(r, A.workArea), JSON.stringify(r));
}
{
  const tiny = placeWindow({ x: 10, y: 10, width: 300, height: 200 }, [A], fb(A), MIN);
  const small = placeWindow(undefined, [A], { display: A, size: { width: 100, height: 100 } }, MIN);
  check('WS-min-size', tiny.width >= 960 && tiny.height >= 600 && small.width >= 960 && small.height >= 600, JSON.stringify([tiny, small]));
}
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-ws-'));
  try {
    const file = path.join(dir, 'windows.json');
    fs.writeFileSync(file, '{ not json');
    const s = new WindowStateStore(file);
    check('WS-corrupt', s.main() === undefined && s.popout('x') === undefined && !fs.existsSync(file) && fs.readdirSync(dir).some(f => f.startsWith('windows.json.corrupt-')));
    const spot = { bounds: { x: 1, y: 2, width: 1000, height: 700 }, maximized: true, pinned: false };
    s.setMain(spot); s.setPopout('p', { bounds: { x: 3, y: 4, width: 500, height: 400 }, open: true });
    check('WS-throttled', !fs.existsSync(file)); // nothing written until the delay or flush()
    s.flush();
    const back = new WindowStateStore(file);
    check('WS-roundtrip', JSON.stringify(back.main()) === JSON.stringify(spot) && back.popout('p')?.open === true && back.popout('nope') === undefined);
    back.setPopout('p', null); back.flush();
    check('WS-popout-removed', new WindowStateStore(file).popout('p') === undefined);
    fs.writeFileSync(file, JSON.stringify({ version: 1, main: { bounds: { x: 'a' } }, popouts: {} }));
    check('WS-bad-spot-dropped', new WindowStateStore(file).main() === undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
{
  // A locked windows.json is not "no file": it is not overwritten, and the spots set meanwhile are written over its own once it can be read.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-ws-'));
  try {
    const file = path.join(dir, 'windows.json');
    const spot = (x: number) => ({ bounds: { x, y: 0, width: 800, height: 600 } });
    fs.writeFileSync(file, JSON.stringify({ version: 1, main: spot(7), popouts: { old: spot(1), gone: spot(2) } }));
    const bytes = fs.readFileSync(file);
    let on = true;
    const io = { win32: true, sleep: () => {}, readFileSync: (f: string, enc: 'utf8') => { if (on) throw Object.assign(new Error('locked'), { code: 'EBUSY' }); return fs.readFileSync(f, enc); } };
    const s = new WindowStateStore(file, io);
    s.setPopout('new', spot(3));
    const stuck = s.flush();
    check('WS-busy-forever-file-untouched', !stuck && fs.readFileSync(file).equals(bytes));
    on = false;
    s.setPopout('gone', null);
    const ok = s.flush();
    const back = new WindowStateStore(file);
    check('WS-busy-then-free-old-plus-changes', ok && back.main()?.bounds.x === 7 && back.popout('old')?.bounds.x === 1 && back.popout('new')?.bounds.x === 3 && back.popout('gone') === undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
{
  const low = disp(3, 0, 1920, 560, true); // work area 520 high, below min.height
  const r = placeWindow({ x: 10, y: 400, width: 1000, height: 700 }, [low], fb(low), MIN);
  const c = placeWindow(undefined, [low], fb(low), MIN);
  check('WS-min-over-area', r.y >= low.workArea.y && r.x >= low.workArea.x && c.y >= low.workArea.y && c.x >= low.workArea.x, JSON.stringify([r, c]));
}
check('WS-mode', modeFor(1199) === 'narrow' && modeFor(1200) === 'g3' && modeFor(1599) === 'g3' && modeFor(1600) === 'g4');

{
  // PO-open-list: the plugins whose spot says open reopen at start
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-ws-'));
  try {
    const b = { x: 1, y: 2, width: 640, height: 480 };
    const st = new WindowStateStore(path.join(dir, 'windows.json'));
    st.setPopout('a.b.c', { bounds: b, open: true }); st.setPopout('d.e.f', { bounds: b, open: false }); st.setPopout('g.h.i', { bounds: b });
    check('PO-open-list', JSON.stringify(st.openPopouts()) === '["a.b.c"]');
    // UI-ovw-spot (store side): the overview window's spot lives under `view:characters`; it reopens at start but is no plugin's pop-out
    st.setPopout('view:characters', { bounds: b, pinned: true, open: true });
    check('OVW-spot-open-list', JSON.stringify(st.openViews()) === '["view:characters"]' && JSON.stringify(st.openPopouts()) === '["a.b.c"]');
    st.flush();
    const again = new WindowStateStore(path.join(dir, 'windows.json'));
    check('OVW-spot-persists', JSON.stringify(again.popout('view:characters')) === JSON.stringify({ bounds: b, pinned: true, open: true }));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

{
  // PO-hidden-start-defers: nothing is restored until the main window is first opened, then once
  let n = 0;
  const g = restoreGate(() => { n++; });
  const before = n;
  g.mainOpened(); g.mainOpened();
  check('PO-hidden-start-defers', before === 0 && n === 1);
}

{
  // TS-min: the minimum at a step is the base times the step, rounded up, capped at the work area; a smaller window grows (setMinimumSize alone does not, under openbox)
  const fake = (r: Rect, over: Partial<MinWindow> = {}) => {
    const log: string[] = [];
    let b = { ...r };
    const w: MinWindow = {
      setMinimumSize: (x, y) => { log.push(`min ${x}x${y}`); }, getBounds: () => ({ ...b }), setSize: (x, y) => { log.push(`size ${x}x${y}`); b = { ...b, width: x, height: y }; },
      setBounds: nb => { log.push(`bounds ${nb.x},${nb.y} ${nb.width}x${nb.height}`); b = { ...nb }; },
      isMaximized: () => false, isFullScreen: () => false, isMinimized: () => false, isDestroyed: () => false, ...over,
    };
    return { w, log, bounds: () => b };
  };
  const BIG = disp(1, 0, 2560, 1440, true), SMALL = disp(2, 0, 1366, 768, true);
  check('TS-min-workarea', workAreaOf({ x: 10, y: 10, width: 100, height: 100 }, [A, B]) === A.workArea && workAreaOf({ x: 9000, y: 0, width: 50, height: 50 }, [A, B]) === A.workArea && workAreaOf(undefined, []) === undefined);
  check('TS-min-grow-target', growTarget({ x: 100, y: 100, width: 1280, height: 800 }, { width: 1440, height: 900 }, BIG.workArea)?.width === 1440
    && growTarget({ x: 100, y: 100, width: 1500, height: 950 }, { width: 1440, height: 900 }, BIG.workArea) === undefined
    && JSON.stringify(growTarget({ x: 2000, y: 600, width: 1000, height: 700 }, { width: 1440, height: 900 }, BIG.workArea)) === JSON.stringify({ x: 1120, y: 500, width: 1440, height: 900 }));
  {
    const f = fake({ x: 100, y: 100, width: 1280, height: 800 });
    const m = applyWindowMin(f.w, { width: 960, height: 600 }, 150, [BIG]);
    check('TS-min-apply-150', JSON.stringify(m) === '{"width":1440,"height":900}' && f.log.join('|') === 'min 1440x900|size 1440x900', f.log.join('|'));
  }
  {
    const f = fake({ x: 100, y: 100, width: 1280, height: 800 });
    applyWindowMin(f.w, { width: 960, height: 600 }, 100, [BIG]);
    check('TS-min-apply-100-no-grow', f.log.join('|') === 'min 960x600', f.log.join('|'));
  }
  {
    const f = fake({ x: 0, y: 0, width: 1300, height: 700 }, { isMaximized: () => true });
    applyWindowMin(f.w, { width: 960, height: 600 }, 150, [BIG]);
    check('TS-min-maximised-not-grown', f.log.join('|') === 'min 1440x900', f.log.join('|'));
  }
  {
    // 150 % on a 1366x768 display (work area 1366x728): the minimum is capped at the work area, never above it
    const f = fake({ x: 0, y: 0, width: 1200, height: 700 });
    const m = applyWindowMin(f.w, { width: 960, height: 600 }, 150, [SMALL]);
    check('TS-min-capped', m.width === 1366 && m.height === 728 && f.bounds().width === 1366 && f.bounds().height === 728, JSON.stringify([m, f.bounds()]));
  }
  {
    // a window of the pin layer grows through expectResize and by size only (a move would be undone by KWin and drifts at fractional scales)
    const calls: string[] = [];
    const f = fake({ x: 2000, y: 600, width: 1000, height: 700 });
    applyWindowMin(f.w, { width: 960, height: 600 }, 150, [BIG], { active: () => true, expectResize: () => { calls.push('expect'); } });
    check('TS-min-pin-layer', calls.join() === 'expect' && f.log.join('|') === 'min 1440x900|size 1440x900', f.log.join('|'));
    const g = fake({ x: 100, y: 100, width: 1000, height: 700 });
    applyWindowMin(g.w, { width: 960, height: 600 }, 150, [BIG], { active: () => false, expectResize: () => { calls.push('wrong'); } });
    check('TS-min-pin-layer-off', !calls.includes('wrong'));
  }
  {
    const f = fake({ x: 2000, y: 600, width: 1000, height: 700 });
    applyWindowMin(f.w, { width: 960, height: 600 }, 150, [BIG]);
    check('TS-min-shift-inside', f.log.join('|') === 'min 1440x900|bounds 1120,500 1440x900', f.log.join('|'));
  }
  check('TS-min-destroyed', (() => { const f = fake({ x: 0, y: 0, width: 10, height: 10 }, { isDestroyed: () => true }); applyWindowMin(f.w, { width: 960, height: 600 }, 150, [BIG]); return f.log.length === 0; })());

  // TS-follow: the minimum follows the display the window is on. 150 % on a large display, then the window is dragged onto a 1366x768
  // display: once the moves rest, the minimum is capped at that work area (the user can shrink the window to fit) and the steps that fit are asked again.
  {
    const LARGE = disp(1, 0, 2560, 1440, true), LAPTOP = disp(2, 2560, 1366, 768);
    let displays = [LARGE, LAPTOP];
    const f = fake({ x: 100, y: 100, width: 1440, height: 900 });
    const timers: (() => void)[] = [];
    let busy = false, heard = 0, destroyed = false;
    const w: MinWindow = { ...f.w, isDestroyed: () => destroyed };
    const fol = new MinFollower(w, {
      base: { width: 960, height: 600 }, size: () => 150, displays: () => displays, busy: () => busy, onDisplay: () => { heard++; },
      after: fn => { timers.push(fn); return () => { const i = timers.indexOf(fn); if (i >= 0) timers.splice(i, 1); }; },
    });
    const fire = (): void => { const t = timers.shift(); t?.(); };
    fol.apply();
    check('TS-follow-apply: on the large display the minimum is 1440x900', f.log.join('|') === 'min 1440x900' && heard === 0, f.log.join('|'));
    f.log.length = 0;
    w.setBounds({ x: 2600, y: 0, width: 1440, height: 900 }); f.log.length = 0; // the drag: the window is on the laptop now
    fol.moved(); fol.moved(); fol.moved();
    check('TS-follow-moves-rest-first: a burst of moves arms one check and sets nothing yet', timers.length === 1 && f.log.length === 0 && heard === 0, `${timers.length} ${f.log.join('|')}`);
    fire();
    check('TS-follow-moved-to-small-display: the minimum is capped at the 1366x728 work area, the window is not grown, the fits are asked again',
      f.log.join('|') === 'min 1366x728' && heard === 1 && f.bounds().width === 1440, `${f.log.join('|')} heard ${heard}`);
    f.log.length = 0;
    w.setSize(1366, 728); f.log.length = 0; // the user shrinks it to the screen: the minimum allows it now
    w.setBounds({ x: 2700, y: 0, width: 1366, height: 728 }); f.log.length = 0;
    fol.moved(); fire();
    check('TS-follow-same-display-quiet: a move within the same display changes nothing', f.log.length === 0 && heard === 1, f.log.join('|'));
    w.setBounds({ x: 100, y: 100, width: 1366, height: 728 }); f.log.length = 0; // back onto the large display, during a host drag
    busy = true;
    fol.moved(); fire();
    check('TS-follow-waits-for-the-drag: while a host drag runs the check waits (armed again), nothing is set', timers.length === 1 && f.log.length === 0 && heard === 1, `${timers.length} ${f.log.join('|')}`);
    busy = false; fire();
    check('TS-follow-back-on-large: the minimum is 1440x900 again and the smaller window grows to it', f.log.join('|') === 'min 1440x900|size 1440x900' && heard === 2, f.log.join('|'));
    f.log.length = 0;
    fol.displaysChanged();
    check('TS-follow-displays-unchanged-quiet', f.log.length === 0 && heard === 2, f.log.join('|'));
    displays = [{ ...LARGE, workArea: { x: 0, y: 0, width: 2560, height: 800 } }, LAPTOP]; // the work area shrinks (a panel, a resolution change)
    fol.displaysChanged();
    check('TS-follow-displays-changed: the minimum follows the new work area at once', f.log.join('|') === 'min 1440x800' && heard === 3, f.log.join('|'));
    f.log.length = 0;
    fol.moved(); fol.dispose();
    check('TS-follow-dispose-cancels', timers.length === 0);
    displays = [LAPTOP]; destroyed = true;
    fol.displaysChanged();
    check('TS-follow-destroyed-quiet', f.log.length === 0 && heard === 3, f.log.join('|'));
  }
  {
    // A minimised window: Windows reports its bounds near -32000, which is no display; the check waits for the restore, and apply() tells Settings when the work area changed under it.
    const LARGE = disp(1, 0, 2560, 1440, true), LAPTOP = disp(2, 2560, 1366, 768);
    const f = fake({ x: 2600, y: 0, width: 1440, height: 900 });   // on the laptop display: the fallback of a window on no display is the primary one, so a wrong read shows
    let minimised = false, heard = 0;
    const w: MinWindow = { ...f.w, isMinimized: () => minimised };
    const fol = new MinFollower(w, { base: { width: 960, height: 600 }, size: () => 150, displays: () => [LARGE, LAPTOP], onDisplay: () => { heard++; }, after: fn => { fn(); return () => undefined; } });
    fol.apply(); f.log.length = 0;
    minimised = true; w.setBounds({ x: -32000, y: -32000, width: 1440, height: 900 }); f.log.length = 0;
    fol.displaysChanged(); fol.moved();
    check('TS-follow-minimised-quiet: a minimised window (bounds near -32000) is not checked: no minimum set, no ask', f.log.length === 0 && heard === 0, `${f.log.join('|')} heard ${heard}`);
    minimised = false; w.setBounds({ x: 100, y: 100, width: 1440, height: 900 }); f.log.length = 0;   // restored on the large display
    fol.displaysChanged();
    check('TS-follow-restored-follows: after the restore the work area it is on is followed and Settings asked', f.log.join('|') === 'min 1440x900' && heard === 1, `${f.log.join('|')} heard ${heard}`);
    // apply() (a text size change) on a window whose work area changed since the last look also asks
    w.setBounds({ x: 2600, y: 0, width: 1440, height: 900 }); f.log.length = 0;
    fol.apply();
    check('TS-follow-apply-asks-when-the-work-area-changed: apply() calls onDisplay when the stored work area changed', heard === 2, `heard ${heard}`);
    fol.apply();
    check('TS-follow-apply-quiet-when-unchanged: apply() on the same work area does not ask', heard === 2, `heard ${heard}`);
  }
  {
    // X11: the unmaximize event comes before getBounds shows the restored size. The regrow run at the event sees the maximised bounds and grows nothing; the one-shot runs it again on the next resize.
    const BIGD = disp(1, 0, 2560, 1440, true);
    const f = fake({ x: 0, y: 0, width: 2560, height: 1400 });   // still the maximised bounds
    const listeners = new Set<() => void>();
    const timers: (() => void)[] = [];
    const ew = { on: (_e: 'resize', fn: () => void) => { listeners.add(fn); }, off: (_e: 'resize', fn: () => void) => { listeners.delete(fn); } };
    const fol = new MinFollower(f.w, { base: { width: 960, height: 600 }, size: () => 150, displays: () => [BIGD] });
    const later = regrowOnce(ew, () => fol.apply(), fn => { timers.push(fn); return () => { const i = timers.indexOf(fn); if (i >= 0) timers.splice(i, 1); }; });
    fol.apply(); f.log.length = 0;
    fol.apply(); later.arm();   // the unmaximize handler: regrow now (old bounds), then arm
    check('TS-regrow-first-sees-old-bounds: the regrow at the event grows nothing, one listener and one timer wait', !f.log.some(l => l.startsWith('size')) && listeners.size === 1 && timers.length === 1, f.log.join('|'));
    f.w.setBounds({ x: 100, y: 100, width: 1000, height: 700 }); f.log.length = 0;   // the restored size arrives
    [...listeners].forEach(fn => fn());                                              // the next resize event
    check('TS-regrow-on-next-resize: the window grows to the minimum, the one-shot is gone', f.log.join('|') === 'min 1440x900|size 1440x900' && listeners.size === 0 && timers.length === 0, f.log.join('|'));
    f.w.setBounds({ x: 100, y: 100, width: 1000, height: 700 }); f.log.length = 0;
    [...listeners].forEach(fn => fn());
    check('TS-regrow-one-shot: a later resize does nothing', f.log.length === 0, f.log.join('|'));
    later.arm(); later.arm();
    check('TS-regrow-rearm-replaces: arming twice leaves one listener and one timer', listeners.size === 1 && timers.length === 1, `${listeners.size} ${timers.length}`);
    f.log.length = 0; timers[0]();
    check('TS-regrow-timer: with no resize the timer runs it once and removes the listener', listeners.size === 0 && timers.length === 0 && f.log.join('|') === 'min 1440x900|size 1440x900', `${listeners.size} ${f.log.join('|')}`);
    later.arm(); later.clear();
    check('TS-regrow-cleared-on-close: clear() removes listener and timer', listeners.size === 0 && timers.length === 0);
  }
}

suite.end();
process.exit();
