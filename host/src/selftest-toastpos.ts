// Node-only self-test of the toast position: the OS settings fields, the work-area rule, the stack and the monitor list.
// node dist/selftest-toastpos.js. Pure functions; the real windows are driven by `--test=ui-notify` and `--test=ui-toastpos`.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { OS_DEFAULTS, OsSettings } from './ossettings';
import { stackHeight, stackRects, toastArea, toastColumn, type ScreenDisplay, type ToastPos } from './toastanchor';
import { monitorsView, previewBoxes } from './monitors.gen';
import { selftest } from './selfcheck';

const suite = selftest('toastpos');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const j = (v: unknown): string => JSON.stringify(v);

// ---- OS-toast-*: the three fields in os-settings.json ---------------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-toastpos-'));
  const old = path.join(dir, 'old.json');
  fs.writeFileSync(old, JSON.stringify({ closeToTray: false, startHidden: true, hotkeyPath: 'portal', extraWindowClasses: ['gimp'] })); // a file from before the setting
  const a = new OsSettings(old);
  a.load();
  check('OS-toast-defaults: an old file gives game, br and no monitor', a.get().toastScreen === 'game' && a.get().toastCorner === 'br' && a.get().toastMonitor === null && a.get().closeToTray === false);
  check('OS-toast-defaults: OS_DEFAULTS says the same', OS_DEFAULTS.toastScreen === 'game' && OS_DEFAULTS.toastCorner === 'br' && OS_DEFAULTS.toastMonitor === null);
  const code = (p: unknown): string => { try { a.set(p as never); return 'ok'; } catch (e) { return (e as { code?: string }).code ?? 'error'; } };
  check('OS-toast-bad: corner x, screen tv and monitor {} are each bad_params', code({ toastCorner: 'x' }) === 'bad_params' && code({ toastScreen: 'tv' }) === 'bad_params' && code({ toastMonitor: {} }) === 'bad_params');
  check('OS-toast-bad: more wrong monitors', code({ toastMonitor: { id: 1, label: 'a', width: 0, height: 5 } }) === 'bad_params' && code({ toastMonitor: { id: 1.5, label: 'a', width: 5, height: 5 } }) === 'bad_params'
    && code({ toastMonitor: { id: 1, label: 5, width: 5, height: 5 } }) === 'bad_params' && code({ toastMonitor: 'DP-1' }) === 'bad_params' && code({ toastCorner: 7 }) === 'bad_params');
  check('OS-toast-bad: nothing changed by the refused ones', a.get().toastCorner === 'br' && a.get().toastScreen === 'game' && a.get().toastMonitor === null);
  a.set({ toastScreen: 'monitor', toastCorner: 'tl', toastMonitor: { id: 7, label: 'DP-2', width: 2560, height: 1440 } });
  const b = new OsSettings(old);
  b.load();
  check('OS-toast-roundtrip: the three fields survive a restart; picked fields only', j(b.get().toastMonitor) === j({ id: 7, label: 'DP-2', width: 2560, height: 1440 }) && b.get().toastScreen === 'monitor' && b.get().toastCorner === 'tl');
  const patch = { toastMonitor: { id: 7, label: 'DP-2', width: 2560, height: 1440, extra: 1 } };
  a.set(patch as never);
  check('OS-toast-picked: an unknown key of the monitor is dropped', j(a.get().toastMonitor) === j({ id: 7, label: 'DP-2', width: 2560, height: 1440 }));
  const m = a.get();
  m.toastMonitor!.id = 99;
  check('OS-toast-copy: get() hands out a copy', a.get().toastMonitor?.id === 7);
  a.set({ toastMonitor: { id: 7, label: 'DP-2', width: 2560, height: 1440, n: 3 } });
  check('OS-toast-n: the number the monitor had is kept; a bad one is bad_params', a.get().toastMonitor?.n === 3 && code({ toastMonitor: { id: 7, label: 'DP-2', width: 5, height: 5, n: 0 } }) === 'bad_params');
  a.set({ toastMonitor: null });
  check('OS-toast-null: the monitor can be cleared', a.get().toastMonitor === null);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---- TA-*: the work-area rule and the stack --------------------------------------------------------------------------------------------
{
  const disp = (id: number, x: number, label: string, primary = false, w = 1920, h = 1080): ScreenDisplay => ({ id, label, bounds: { x, y: 0, width: w, height: h }, workArea: { x, y: 0, width: w, height: h - 40 }, scaleFactor: 1, primary });
  const ds = [disp(1, 0, 'DP-1', true), disp(2, 1920, 'DP-2'), disp(3, 3840, 'HDMI-1')];
  const col = { width: 420, height: 480 };
  type R = { x: number; y: number; width: number; height: number };
  const pos = (p: Partial<ToastPos> = {}): ToastPos => ({ screen: 'game', corner: 'br', monitor: null, ...p });
  const area = (o: { client?: R | null; host?: R | null; main?: R | null; avoid?: R | null; pos?: ToastPos; displays?: ScreenDisplay[] }) =>
    toastArea({ displays: o.displays ?? ds, main: o.main ?? null, client: o.client ?? null, host: o.host ?? null, avoid: o.avoid ?? null, column: col, pos: o.pos ?? pos() });
  const on = (n: number): R => ({ x: ds[n - 1].bounds.x + 200, y: 200, width: 800, height: 600 });
  const wa = (n: number): R => ds[n - 1].workArea;

  check('TA-game-client: the client on display 2 gives display 2', j(area({ client: on(2), main: on(1), host: on(3) }).area) === j(wa(2)));
  check('TA-game-host-focus: no client and a focused pop-out on display 3 gives display 3', j(area({ host: on(3), main: on(1) }).area) === j(wa(3)));
  check('TA-game-main: neither gives the display of the main window', j(area({ main: on(2) }).area) === j(wa(2)));
  check('TA-game-primary: nothing at all gives the primary', j(area({}).area) === j(wa(1)) && j(area({ displays: [ds[1], ds[0]] }).area) === j(wa(1)));
  check('TA-sidecar-down: no snapshot with a focused main window gives its display', j(area({ client: null, host: on(2), main: on(2) }).area) === j(wa(2)));
  check('TA-main: the main window on display 2 gives display 2 even with the client on display 1', j(area({ pos: pos({ screen: 'main' }), main: on(2), client: on(1) }).area) === j(wa(2)));
  check('TA-main: no main window gives the primary', j(area({ pos: pos({ screen: 'main' }), client: on(2) }).area) === j(wa(1)));
  const mon = (id: number, label: string, w = 1920, h = 1080) => pos({ screen: 'monitor', monitor: { id, label, width: w, height: h } });
  check('TA-monitor: matched by id', j(area({ pos: mon(3, 'whatever') }).area) === j(wa(3)) && !area({ pos: mon(3, 'whatever') }).missing);
  check('TA-monitor-match-label: after an id change, matched by label and size', j(area({ pos: mon(40, 'DP-2') }).area) === j(wa(2)) && !area({ pos: mon(40, 'DP-2') }).missing);
  check('TA-monitor-match-label: another size is no match', area({ pos: mon(40, 'DP-2', 2560, 1440) }).missing);
  const gone = area({ pos: mon(40, 'DELL', 2560, 1440), client: on(2) });
  check('TA-monitor-missing: no match gives the primary with missing', j(gone.area) === j(wa(1)) && gone.missing);
  check('TA-monitor-none: no monitor chosen is not missing', j(area({ pos: pos({ screen: 'monitor' }) }).area) === j(wa(1)) && !area({ pos: pos({ screen: 'monitor' }) }).missing);
  check('TA-monitor-unlabelled: the generated name "Display 2" matches too', j(area({ pos: mon(40, 'Display 2'), displays: [disp(1, 0, '', true), disp(2, 1920, '')] }).area) === j(wa(2)));

  const area0 = { x: 0, y: 0, width: 1920, height: 1040 };
  check('TA-stack-br: newest at the corner, 12 between, 40 side and 50 bottom', j(stackRects(area0, 'br', [120, 160])) === j([{ x: 1460, y: 870, width: 420, height: 120 }, { x: 1460, y: 698, width: 420, height: 160 }]), j(stackRects(area0, 'br', [120, 160])));
  check('TA-stack-tr: 40 from the top, older ones below', j(stackRects(area0, 'tr', [120, 160])) === j([{ x: 1460, y: 40, width: 420, height: 120 }, { x: 1460, y: 172, width: 420, height: 160 }]), j(stackRects(area0, 'tr', [120, 160])));
  check('TA-stack-bl: x is 40, y as br', j(stackRects(area0, 'bl', [120, 160])) === j([{ x: 40, y: 870, width: 420, height: 120 }, { x: 40, y: 698, width: 420, height: 160 }]));
  check('TA-stack-tl: x is 40, y as tr', j(stackRects(area0, 'tl', [120, 160])) === j([{ x: 40, y: 40, width: 420, height: 120 }, { x: 40, y: 172, width: 420, height: 160 }]));
  const off = { x: 1920, y: -200, width: 1280, height: 720 };
  check('TA-stack-offset: an area away from the origin moves the stack with it', j(stackRects(off, 'br', [100])) === j([{ x: 1920 + 1280 - 40 - 420, y: -200 + 720 - 50 - 100, width: 420, height: 100 }]));
  check('TA-stack-empty: no toasts, no rectangles', stackRects(area0, 'br', []).length === 0);
  const tight = { x: 0, y: 0, width: 800, height: 300 };
  check('TA-stack-held: a stack taller than the area stays inside its top edge', stackRects(tight, 'br', [200, 200]).every(r => r.y >= 0));
  for (const c of ['tl', 'tr', 'bl', 'br'] as const) {
    const r = stackRects({ x: 0, y: 0, width: 1366, height: 728 }, c, [240, 240, 240]);
    check(`TA-stack-held: three 240 toasts at ${c} stay inside a 728 high area`, r.every(x => x.y >= 0 && x.y + x.height <= 728), j(r.map(x => x.y + x.height)));
  }
  check('TA-stack-held: one toast taller than the area starts at the top edge at every corner', (['tl', 'tr', 'bl', 'br'] as const).every(c => stackRects(tight, c, [420])[0].y === 0));
  check('TA-column: the prompt column is the live stack, at least three first-size toasts (504)', toastColumn([], 3, 160).height === 504 && toastColumn([160, 160], 3, 160).height === 504 && toastColumn([300, 300, 300], 3, 160).height === 924 && toastColumn([], 3, 160).width === 420);
  check('TA-stack-height: three first-size toasts stand 504 with the gaps', stackHeight([160, 160, 160]) === 504 && stackHeight([]) === 0 && stackHeight([100]) === 100, String(stackHeight([160, 160, 160])));

  // a prompt window over the chosen corner of the game display: the stack goes to the next area
  const prompt: R = { x: 1920 + 1920 - 40 - 420 - 10, y: 400, width: 600, height: 560 }; // over display 2's bottom right column
  const moved = area({ client: on(2), main: on(3), avoid: prompt });
  check('TA-avoid-prompt: the prompt over the game display moves the stack to the next area (the main window\'s display)', j(moved.area) === j(wa(3)), j(moved.area));
  check('TA-avoid-prompt: a prompt over every area gives the primary', j(area({ client: on(2), avoid: { x: -5000, y: -5000, width: 20000, height: 20000 } }).area) === j(wa(1)));
  check('TA-avoid-corner: the column of the chosen corner decides (a prompt at the right is no problem for a left corner)', j(area({ client: on(2), avoid: prompt, pos: pos({ corner: 'tl' }) }).area) === j(wa(2)));
  check('TA-avoid-clear: a prompt far from the corner changes nothing', j(area({ client: on(2), avoid: { x: 1930, y: 10, width: 300, height: 200 } }).area) === j(wa(2)));
  // the stack of three default toasts stands 504 DIP with the gaps: a prompt ending in the gap band (between 480 and 504 above the bottom offset) blocks it
  const stackCol = { width: 420, height: stackHeight([160, 160, 160]) };
  const bandTop = wa(1).y + wa(1).height - 50 - stackCol.height; // 486: where the third toast starts
  const inBand: R = { x: 1500, y: bandTop - 200 + 10, width: 300, height: 200 }; // ends 10 inside the third toast
  const live = toastArea({ displays: ds, main: on(1), client: null, host: null, avoid: inBand, column: stackCol, pos: pos() });
  check('TA-avoid-gap: a prompt edge in the band the 12 DIP gaps add moves the stack off display 1', j(live.area) !== j(wa(1)) && j(live.area) === j(wa(2)), j(live.area));
  check('TA-avoid-monitor: a chosen monitor goes to the next area too, and is not missing', j(area({ pos: mon(2, 'DP-2'), avoid: prompt, main: on(3) }).area) === j(wa(1)) && !area({ pos: mon(2, 'DP-2'), avoid: prompt }).missing);
}

// ---- MON-*: the monitor list and the preview ---------------------------------------------------------------------------------------------
{
  const d = (id: number, x: number, y: number, w: number, h: number, primary = false, label = '') => ({ id, label, bounds: { x, y, width: w, height: h }, primary });
  const three = [d(10, 0, 0, 2560, 1440, true, 'DP-1'), d(11, 2560, 0, 1920, 1080), d(12, 1200, -1080, 1920, 1080, false, 'HDMI-1')];
  const v = monitorsView(three);
  check('MON-view: displays at x 0, 2560 and 1200 are numbered 1, 3, 2', v.map(m => m.id).join() === '10,12,11' && v.map(m => m.n).join() === '1,2,3', v.map(m => `${m.n}:${m.id}`).join());
  check('MON-view: names are the label or "Display <n>"', v.map(m => m.name).join('|') === 'DP-1|HDMI-1|Display 3');
  check('MON-view: where is primary, above and right', v.map(m => m.where).join() === 'primary,above,right' && v.map(m => m.primary).join() === 'true,false,false', v.map(m => m.where).join());
  check('MON-view: size and bounds are the display\'s', v[0].width === 2560 && v[0].height === 1440 && j(v[2].bounds) === j({ x: 2560, y: 0, width: 1920, height: 1080 }));
  const row = monitorsView([d(1, 0, 0, 1920, 1080, true), d(2, -1920, 0, 1920, 1080), d(3, 0, 1080, 1920, 1080)]);
  check('MON-view: left and below; equal left edges go top to bottom', row.map(m => `${m.id}:${m.where}`).join() === '2:left,1:primary,3:below', row.map(m => `${m.id}:${m.where}`).join());
  check('MON-view: no display, no monitors; one display is the primary', monitorsView([]).length === 0 && monitorsView([d(1, 0, 0, 800, 600)])[0].where === 'primary');
  check('MON-view: a blank label reads "Display <n>"', monitorsView([d(1, 0, 0, 800, 600, true, '  ')])[0].name === 'Display 1');

  const boxes = previewBoxes(v, 300, 120);
  const overlap = (a: (typeof boxes)[0], b: (typeof boxes)[0]) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
  let touching = false;
  for (let i = 0; i < boxes.length; i++) for (let k = i + 1; k < boxes.length; k++) if (overlap(boxes[i], boxes[k])) touching = true;
  check('MON-preview: no two boxes overlap', !touching, j(boxes));
  check('MON-preview: the layout fits the box', boxes.every(b => b.left >= 0 && b.top >= 0 && b.left + b.width <= 300 && b.top + b.height <= 120), j(boxes));
  check('MON-preview: every box keeps its display\'s aspect', boxes.every((b, i) => Math.abs(b.width / b.height - v[i].width / v[i].height) < 0.06 * (v[i].width / v[i].height)), j(boxes));
  check('MON-preview: the layout is as big as the box allows', Math.max(...boxes.map(b => b.left + b.width)) - Math.min(...boxes.map(b => b.left)) >= 295 || Math.max(...boxes.map(b => b.top + b.height)) - Math.min(...boxes.map(b => b.top)) >= 115);
  check('MON-preview: places keep their relation (the above one is over the primary, the right one is right of it)', boxes[1].top < boxes[0].top && boxes[2].left > boxes[0].left);
  const one = previewBoxes([v[0]], 200, 100);
  check('MON-preview: a single monitor is centred', one.length === 1 && one[0].width <= 200 && one[0].height <= 100 && Math.abs(one[0].left * 2 + one[0].width - 200) <= 1 && Math.abs(one[0].top * 2 + one[0].height - 100) <= 1, j(one));
  check('MON-preview: nothing in, nothing out', previewBoxes([], 100, 100).length === 0);
}

suite.end();
process.exit();
