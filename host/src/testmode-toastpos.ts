// --test=ui-toastpos (test builds only): the toast position setting through the real host calls and the real toast
// windows. One screen is split into fake displays (two, then three for the page checks) by the `displays` seam (every window stays on the real screen), so the display rules
// show: the game's display, the main window's, a chosen monitor and a monitor that was unplugged. Nothing here prints a name or an id.
import { loaded, page, reporter, until, booted, clearWindowSpots, click, centerOf, mouse, cursorJs, cursorOk, FIXTURE, type CursorReport } from './testmode-ui';
import type { ProductHandle, StartProduct } from './testmode-tray';
import { stackRects, type ScreenDisplay } from './toastanchor';
import type { ToastPosView } from '../shared/hostui';
import { allowAll, copyPlugin, done } from './testmodes';
import * as path from 'node:path';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
type R = { x: number; y: number; width: number; height: number };

export async function runUiToastPosTest(start: StartProduct): Promise<void> {
  const failed: string[] = [];
  const check = reporter(failed);
  const timer = setTimeout(() => done(false, 'timeout'), 240_000);
  try {
    clearWindowSpots();
    const id = 'dev.evecyno.test.ui';
    const dst = copyPlugin(FIXTURE, id);
    let fake: ScreenDisplay[] | null = null;
    let hRef: ProductHandle | undefined;
    const h = (hRef = await start({ hidden: false, dirs: [path.dirname(dst)], prompter: allowAll(), displays: () => fake ?? hRef?.screen.displays() ?? [] }));
    const center = h.host.notifications;
    const q = <T>(js: string) => page<T>(h, js);
    h.toasts.setSnapshot(async () => null);
    check('UI-load', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)));
    h.host.os.settings.set({ toastScreen: 'game', toastCorner: 'br', toastMonitor: null }); // the test profile outlives a run

    const real = h.screen.displays().find(d => d.primary) ?? h.screen.displays()[0];
    const half = Math.floor(real.bounds.width / 2), bar = Math.min(40, Math.floor(real.bounds.height / 20));
    const disp = (n: number, x: number, w: number, primary: boolean, label = `Fake-${n}`): ScreenDisplay => ({ id: 900 + n, label, bounds: { x, y: real.bounds.y, width: w, height: real.bounds.height }, workArea: { x, y: real.bounds.y, width: w, height: real.bounds.height - bar }, scaleFactor: 1, primary });
    const d1 = disp(1, real.bounds.x, half, true), d2 = disp(2, real.bounds.x + half, real.bounds.width - half, false);
    fake = [d1, d2];
    h.main()!.setBounds({ x: real.bounds.x + 100, y: real.bounds.y + 100, width: 900, height: 700 }); // wholly on the first fake display
    await sleep(300);

    const toasts = () => h.toasts.open();
    const closeToasts = async () => { h.toasts.closeAll(); await until(5_000, () => toasts().length === 0); };
    const k = process.platform === 'win32' ? real.scaleFactor : 1; // Windows converts the snapshot's pixels with the real screen
    const clientOn2 = { windows: [{ id: 5, kind: 'client' as const, title: '', character: '', x: Math.round((d2.bounds.x + 50) * k), y: Math.round((real.bounds.y + 50) * k), w: Math.round(400 * k), h: Math.round(300 * k), minimized: false }], active: 5 };
    const call = <T>(m: string, p: unknown = {}) => q<T>(`window.evecyno.call(${JSON.stringify(m)}, ${JSON.stringify(p)}).then(v => ({ ok: true, v }), e => ({ ok: false, code: e.code }))`);
    // the corner of the first/newest toast, as the point of its own corner (x of the near edge, y of the near edge)
    const place = async (title: string, n = 1): Promise<R[]> => {
      await closeToasts();
      for (let i = 0; i < n; i++) center.post({ kind: 'host' }, { title: `${title} ${i}` });
      await until(8_000, () => toasts().filter(t => t.shown).length === n);
      await sleep(400);
      return toasts().map(t => t.win.getBounds());
    };
    const close = (a: number, b: number) => Math.abs(a - b) <= 2;
    const at = (b: R | undefined, area: R, corner: 'tl' | 'tr' | 'bl' | 'br') => !!b
      && close(b.x, corner === 'tl' || corner === 'bl' ? area.x + 40 : area.x + area.width - 40 - 420)
      && close(corner === 'tl' || corner === 'tr' ? b.y : b.y + b.height, corner === 'tl' || corner === 'tr' ? area.y + 40 : area.y + area.height - 50);

    // the page hears toastpos.changed
    await q(`window.__tp = []; window.evecyno.on('toastpos.changed', v => window.__tp.push(v)); true`);

    // ---- the defaults: the game's display (no client: the main window's), bottom right -------------------------------------------------------
    const v0 = await call<{ ok: boolean; v: ToastPosView }>('toastpos.get');
    check('UI-tp-get', v0.ok && v0.v.screen === 'game' && v0.v.corner === 'br' && v0.v.monitors.length === 2 && v0.v.monitors[0].name === 'Fake-1' && v0.v.monitors[1].where === 'right' && v0.v.chosen === null && v0.v.missing === null, JSON.stringify(v0));
    const b0 = await place('Default');
    check('UI-tp-default', at(b0[0], d1.workArea, 'br'), JSON.stringify([b0[0], d1.workArea]));

    // ---- game: the client's display wins ---------------------------------------------------------------------------------------------------
    h.toasts.setSnapshot(async () => clientOn2);
    const b1 = await place('Game');
    check('UI-tp-game-client', at(b1[0], d2.workArea, 'br'), JSON.stringify([b1[0], d2.workArea]));

    // ---- main: the main window's display, whatever the client does -------------------------------------------------------------------------
    const set1 = await call<{ ok: boolean }>('toastpos.set', { screen: 'main' });
    const b2 = await place('Main');
    check('UI-tp-main', set1.ok && at(b2[0], d1.workArea, 'br'), JSON.stringify([b2[0], d1.workArea]));
    check('UI-tp-changed-event', await until(3_000, () => q<boolean>(`window.__tp.length >= 1 && window.__tp[window.__tp.length - 1].screen === 'main'`)));

    // ---- corners: the stack grows away from the corner ------------------------------------------------------------------------------------
    for (const c of ['tl', 'tr', 'bl', 'br'] as const) {
      const ok = await call<{ ok: boolean }>('toastpos.set', { screen: 'main', corner: c });
      const bs = await place(`Corner ${c}`, 2);
      const newest = bs[bs.length - 1], older = bs[0];
      const grows = c === 'tl' || c === 'tr' ? older.y > newest.y : older.y < newest.y;
      check(`UI-tp-corner-${c}`, ok.ok && at(newest, d1.workArea, c) && grows && close(Math.abs(older.y - newest.y), (c === 'tl' || c === 'tr' ? newest.height : older.height) + 12), JSON.stringify(bs));
    }

    // ---- monitor: the chosen one, even with the client elsewhere ------------------------------------------------------------------------------
    const set2 = await call<{ ok: boolean }>('toastpos.set', { screen: 'monitor', monitor: 2, corner: 'bl' });
    const b3 = await place('Monitor');
    const v1 = await call<{ ok: boolean; v: ToastPosView }>('toastpos.get');
    check('UI-tp-monitor', set2.ok && at(b3[0], d2.workArea, 'bl') && v1.v.chosen === 2 && v1.v.missing === null, JSON.stringify([b3[0], v1.v.chosen]));
    const noMon = await call<{ ok: boolean; code: string }>('toastpos.set', { monitor: 9 });
    check('UI-tp-set-not-found', !noMon.ok && noMon.code === 'not_found');
    const badCorner = await call<{ ok: boolean; code: string }>('toastpos.set', { corner: 'x' });
    check('UI-tp-set-bad-params', !badCorner.ok && badCorner.code === 'bad_params' && h.host.os.settings.get().toastCorner === 'bl');

    // ---- an unplugged monitor: the primary, and the page is told ---------------------------------------------------------------------------------
    const before = await q<number>(`window.__tp.length`);
    fake = [d1];
    h.screenChanged();
    const v2 = await call<{ ok: boolean; v: ToastPosView }>('toastpos.get');
    const b4 = await place('Missing');
    check('UI-tp-monitor-missing', v2.v.missing?.name === 'Fake-2' && v2.v.chosen === null && at(b4[0], d1.workArea, 'bl'), JSON.stringify([v2.v.missing, b4[0]]));
    check('UI-tp-display-event', await until(3_000, () => q<boolean>(`window.__tp.length > ${before} && window.__tp[window.__tp.length - 1].missing?.name === 'Fake-2' && window.__tp[window.__tp.length - 1].monitors.length === 1`)));
    fake = [d1, disp(7, d2.bounds.x, d2.bounds.width, false, 'Fake-2')]; // back, under another id: found by name and size
    h.screenChanged();
    const b5 = await place('Back');
    check('UI-tp-monitor-back-by-label', at(b5[0], d2.workArea, 'bl'), JSON.stringify([b5[0], d2.workArea]));

    // ---- Test notification: one toast, never listed, never muted ---------------------------------------------------------------------------
    await closeToasts();
    h.host.os.settings.set({ toastScreen: 'game', toastCorner: 'tr' });
    h.toasts.setSnapshot(async () => clientOn2);
    const listed = JSON.stringify(center.list()), unread = center.unread();
    h.host.prefs.setMuted(id, true); // a mute changes nothing for the sample
    const t = await call<{ ok: boolean; v: { monitor: string; corner: string } }>('toastpos.test');
    await until(8_000, () => toasts().filter(x => x.shown).length === 1);
    await sleep(300);
    check('UI-tp-test', t.ok && t.v.monitor === '2 Fake-2' && t.v.corner === 'tr' && toasts().length === 1 && at(toasts()[0].win.getBounds(), d2.workArea, 'tr'), JSON.stringify([t, toasts().length]));
    const shownText = toasts().length === 1 ? await toasts()[0].view.webContents.executeJavaScript(`(document.querySelector('.bd > b')?.textContent ?? '') + '|' + (document.querySelector('.bd > div')?.textContent ?? '')`) as string : '';
    check('UI-tp-test-text', shownText.startsWith('Test notification'), shownText);
    check('UI-tp-test-not-listed', JSON.stringify(center.list()) === listed && center.unread() === unread && (await q<string>(`(() => { const n = document.querySelector('.top .ib[title="Notifications"] .n'); return !n || n.hidden ? '0' : n.textContent; })()`)) === String(unread));
    h.host.prefs.setMuted(id, false);
    const denied = await toasts()[0]?.view.webContents.executeJavaScript(`window.evecyno.call('toastpos.get', {}).then(() => 'ok', e => e.code)`);
    check('UI-tp-toast-page-refused', denied === 'not_permitted', String(denied));
    await closeToasts();

    // ---- the Settings > Notifications page  ---------------------------------------------------------------------
    const J = JSON.stringify;
    const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
    const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
    const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
    const texts = (sel: string) => q<string[]>(`[...document.querySelectorAll(${J(sel)})].map(e => e.textContent.trim())`);
    const clickText = (sel: string, label: string) => q<boolean>(`(() => { const e = [...document.querySelectorAll(${J(sel)})].find(x => x.textContent.trim().startsWith(${J(label)})); if (!e) return false; e.click(); return true; })()`);
    const d3 = disp(3, real.bounds.x + real.bounds.width, 1920, false, 'Fake-3'); // a third monitor right of the screen (nothing is placed on it but toasts of the checks)
    const three = [d1, d2, d3];
    fake = three;
    h.screenChanged();
    h.host.os.settings.set({ toastScreen: 'game', toastCorner: 'br', toastMonitor: null });
    h.toasts.setSnapshot(async () => null);
    h.main()!.setBounds({ x: real.bounds.x + 100, y: real.bounds.y + 100, width: 1280, height: 760 });
    const sizeTo = async (w: number, mode: string): Promise<boolean> => {
      h.main()!.setBounds({ x: real.bounds.x + 100, y: real.bounds.y + 100, width: w, height: 760 });
      return until(5_000, async () => (await q<string | undefined>(`document.querySelector('.win').dataset.mode`)) === mode);
    };
    const openPage = async (): Promise<boolean> => (await click(h, '.rail .ri.host[title="Settings"]')) && (await until(5_000, () => exists('.snav .si[data-page="notifications"]')))
      && (await click(h, '.snav .si[data-page="notifications"]')) && (await until(5_000, () => exists('.spage .g2c .opt')));
    const monLine = (n: number): string => { const m = three.slice().sort((a, b) => a.bounds.x - b.bounds.x)[n - 1]; return `${n} · ${m.label} · ${m.bounds.width} x ${m.bounds.height} · ${n === 1 ? 'primary' : 'right'}`; };
    const bellCount = () => q<string>(`(() => { const n = document.querySelector('.top .ib[title="Notifications"] .n'); return !n || n.hidden ? '0' : n.textContent; })()`);

    check('UI-nt-size-wide', await until(5_000, async () => (await q<string | undefined>(`document.querySelector('.win')?.dataset.mode`)) === 'g3'));
    check('UI-nt-open', await openPage() && (await text1('.snav .si.on')) === 'Notifications' && (await text1('.spage h1')) === 'Notifications');
    check('UI-nt-default', (await texts('.spage .opt.on b')).join() === 'Follow the game' && (await text1('.spage .opt.on .tag')) === 'Default' && await exists('.cpk .cn-br.on')
      && (await text1('.spage .slab .note span')) === 'The notice "EVE-Cyno\'s background service stopped" cannot follow the game: the service that lists the game windows is down then. It shows by the EVE-Cyno window, or on the primary monitor, unless you chose a monitor.'
      && (await text1('.spage > p')) === 'Where EVE-Cyno shows its notifications. To mute a plugin, use Plugins.' && (await text1('.spage .lbl')) === 'Notification position'
      && (await count('.spage .opt')) === 3 && !(await exists('.spage .mons')), await texts('.spage .opt.on b').then(x => x.join()));
    check('UI-nt-main', await clickText('.spage .opt', 'By the EVE-Cyno window') && await until(3_000, async () => h.host.os.settings.get().toastScreen === 'main' && (await texts('.spage .opt.on b')).join() === 'By the EVE-Cyno window')
      && !(await exists('.spage .slab .note')));
    await h.mainWindow.hostView()!.webContents.reload();
    check('UI-nt-main-reload', await until(15_000, () => loaded(h)) && await until(10_000, () => booted(h)) && await openPage() && await until(3_000, async () => (await texts('.spage .opt.on b')).join() === 'By the EVE-Cyno window'));

    check('UI-nt-monitor-pick', await clickText('.spage .opt', 'A chosen monitor') && await until(3_000, async () => (await text1('.spage .sel')) === monLine(1)) && await exists('.spage .opt.on .btn') && (await text1('.spage .opt.on .btn')) === 'Identify', await text1('.spage .sel'));
    check('UI-nt-monitor-menu', await click(h, '.spage .sel') && await until(2_000, () => exists('.spage .menu')) && (await text1('.spage .menu .mh')) === 'Monitors' && (await count('.spage .menu .mi')) === 3
      && (await texts('.spage .menu .mi')).join('|') === [monLine(1) + 'Primary', monLine(2), monLine(3)].join('|') && (await text1('.spage .menu .mi[data-n="1"] .tag')) === 'Primary' && (await count('.spage .menu .tag')) === 1, J([await q<string>(`document.querySelector('.spage .opt.on')?.outerHTML.slice(0, 1500)`), await texts('.spage .menu .mi'), await text1('.spage .menu .mh'), await count('.spage .menu .tag'), await text1('.spage .menu .mi[data-n="1"] .tag')]));
    check('UI-nt-monitor-choose', await until(2_000, () => exists('.spage .menu')) && await click(h, '.spage .menu .mi[data-n="2"]') && await until(3_000, async () => h.host.os.settings.get().toastMonitor?.id === d2.id && (await text1('.spage .sel')) === monLine(2) && !(await exists('.spage .menu')))
      && (await count('.spage .mons .mon')) === 3 && (await q<string>(`[...document.querySelectorAll('.spage .mons .mon.on')].map(e => e.dataset.n).join()`)) === '2');
    // the boxes keep a 4 px gap, every one inside the frame
    const boxes = await q<{ l: number; t: number; r: number; b: number; n: string }[]>(`(() => { const f = document.querySelector('.spage .mons').getBoundingClientRect(); return [...document.querySelectorAll('.spage .mons .mon')].map(e => { const r = e.getBoundingClientRect(); return { l: r.left - f.left, t: r.top - f.top, r: r.right - f.left, b: r.bottom - f.top, n: e.dataset.n }; }); })()`);
    const frame = await q<{ w: number; h: number }>(`(() => { const f = document.querySelector('.spage .mons'); return { w: f.clientWidth, h: f.clientHeight }; })()`);
    const gaps: number[] = [];
    for (let i = 0; i < boxes.length; i++) for (let k = i + 1; k < boxes.length; k++) {
      const a = boxes[i], b = boxes[k];
      const rowGap = Math.max(b.l - a.r, a.l - b.r), colGap = Math.max(b.t - a.b, a.t - b.b);
      if (Math.min(a.b, b.b) > Math.max(a.t, b.t) && rowGap >= 0 && rowGap < 20) gaps.push(rowGap);
      if (Math.min(a.r, b.r) > Math.max(a.l, b.l) && colGap >= 0 && colGap < 20) gaps.push(colGap);
    }
    check('UI-nt-monitor-gaps', boxes.length === 3 && gaps.length >= 1 && gaps.every(g => Math.abs(g - 4) <= 1.5) && boxes.every(b => b.l >= 0 && b.t >= 0 && b.r <= frame.w && b.b <= frame.h), J({ boxes, gaps, frame }));

    // Real key events on the focused control (Escape closes the picker; Ctrl+K opens the palette from the picker, Identify and a menu item)
    const wcm = () => h.mainWindow.hostView()!.webContents;
    const key = async (k: string, mods: ('control')[] = []): Promise<void> => { wcm().sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: mods }); wcm().sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: mods }); await sleep(150); };
    const focusOn = (sel: string) => q<boolean>(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; e.focus(); return document.activeElement === e; })()`);
    const activeFocus = () => q<string>(`document.activeElement?.dataset?.focus ?? ''`);
    const menuUp = () => until(2_000, () => exists('.spage .menu'));
    const menuGone = () => until(2_000, async () => !(await exists('.spage .menu')));
    const openMenu = async (): Promise<boolean> => { if (!(await exists('.spage .menu'))) await click(h, '.spage .sel'); return menuUp(); };
    const paletteUp = () => exists('.pal');
    const closePalette = async (): Promise<void> => { await key('Escape'); await until(2_000, async () => !(await paletteUp())); };
    await openMenu();
    check('UI-nt-monitor-esc', await focusOn('.spage .sel') && (await key('Escape'), await menuGone()) && (await activeFocus()) === 'monitor-sel');
    await openMenu();
    check('UI-nt-monitor-esc-item', await focusOn('.spage .menu .mi[data-n="3"]') && (await key('Escape'), await menuGone()) && (await activeFocus()) === 'monitor-sel', await activeFocus());
    check('UI-nt-ctrl-k-sel', await focusOn('.spage .sel') && (await key('K', ['control']), await until(2_000, paletteUp)));
    await closePalette();
    check('UI-nt-ctrl-k-identify', await focusOn('.spage .opt.on .btn') && (await key('K', ['control']), await until(2_000, paletteUp)));
    await closePalette();
    await openMenu();
    check('UI-nt-ctrl-k-item', await focusOn('.spage .menu .mi[data-n="3"]') && (await key('K', ['control']), await until(2_000, paletteUp)));
    await closePalette();
    if (!(await exists('.spage .menu'))) await openMenu();
    check('UI-nt-monitor-key-pick', await focusOn('.spage .menu .mi[data-n="3"]') && (await key('Return'), await until(3_000, async () => h.host.os.settings.get().toastMonitor?.id === d3.id && !(await exists('.spage .menu')))) && (await activeFocus()) === 'monitor-sel', await activeFocus());
    // the Primary tag and the check on one row lie like the design: the tag before the check, both at the right end
    await call('toastpos.set', { monitor: 1 });
    await until(3_000, async () => (await text1('.spage .sel')) === monLine(1));
    await openMenu();
    const rows = await q<{ tagR: number; chkL: number; chkR: number; miR: number } | null>(`(() => { const mi = document.querySelector('.spage .menu .mi[data-n="1"]'); if (!mi) return null; const t = mi.querySelector('.tag').getBoundingClientRect(), c = mi.querySelector('svg').getBoundingClientRect(), m = mi.getBoundingClientRect(); return { tagR: t.right, chkL: c.left, chkR: c.right, miR: m.right }; })()`);
    check('UI-nt-menu-primary-chosen', !!rows && rows.chkL - rows.tagR >= 0 && rows.chkL - rows.tagR < 16 && rows.miR - rows.chkR < 16, J(rows));
    // a click on the layout does not re-send the option's set (the open picker stays)
    check('UI-nt-layout-click-inert', await click(h, '.spage .mons .mon[data-n="2"]') && await sleep(300).then(() => exists('.spage .menu')));
    // a real click outside the open picker closes it and acts (Identify, a corner)
    const pressAt = async (sel: string): Promise<boolean> => { const c = await centerOf(h, sel); if (!c) return false; await mouse.move(h, c.x, c.y); await mouse.down(h, c.x, c.y); await mouse.up(h, c.x, c.y); return true; };
    check('UI-nt-outside-click-identify', await pressAt('.spage .opt.on .btn') && await until(3_000, async () => !(await exists('.spage .menu')) && (await count('.spage .mons .mon.idf')) === 3));
    await until(5_000, async () => (await count('.spage .mons .mon.idf')) === 0);
    await openMenu();
    check('UI-nt-outside-click-corner', await pressAt('.spage .cpk .cn-tr') && await until(3_000, async () => !(await exists('.spage .menu')) && h.host.os.settings.get().toastCorner === 'tr' && await exists('.spage .cn-tr.on')));
    await call('toastpos.set', { corner: 'br' });
    check('UI-nt-column-live', h.toasts.column().height === 504 && h.toasts.column().width === 420, J(h.toasts.column()));
    await call('toastpos.set', { monitor: 3 });
    await until(3_000, async () => (await text1('.spage .sel')) === monLine(3));

    // an unplugged monitor: the page says so and a test toast lands on the primary
    await call('toastpos.set', { monitor: 3 });
    await until(3_000, async () => (await text1('.spage .sel')) === monLine(3));
    fake = [d1, d2];
    h.screenChanged();
    check('UI-nt-missing', await until(4_000, async () => (await text1('.spage .sel')) === '3 · Fake-3 · not connected')
      && (await text1('.spage .stl.warn')) === 'Fake-3 is not connected. Notifications use the primary monitor until it is back.' && await exists('.spage .mons .mon.gone') && (await count('.spage .mons .mon')) === 3
      && (await q<string>(`[...document.querySelectorAll('.spage .mons .mon.on')].map(e => e.dataset.n).join()`)) === '1', await text1('.spage .sel'));
    await closeToasts();
    check('UI-nt-missing-test', await click(h, '.spage .hr .btn') && await until(8_000, () => toasts().filter(t => t.shown).length === 1) && await sleep(400).then(() => at(toasts()[0]?.win.getBounds(), d1.workArea, 'br')) && (await text1('.spage .stl.ice')) === 'Sample shown on 1 Fake-1, bottom right.', J(toasts().map(t => t.win.getBounds())));
    await closeToasts();
    // one display left: the Screen slab collapses to its one-display state
    fake = [d1];
    h.screenChanged();
    check('UI-nt-one', await until(4_000, async () => !(await exists('.spage .opt'))) && (await text1('.spage .slab .hr .gr')) === 'One monitor is connected: notifications show on it. The choice comes back when you connect another.'
      && (await texts('.spage .slab h4')).join() === 'Screen,Corner');
    fake = three;
    h.screenChanged();
    check('UI-nt-back', await until(4_000, async () => (await text1('.spage .sel')) === monLine(3)));

    // Unplug monitor 1 of 3: the others are renumbered, so the gone one shows its name only
    await call('toastpos.set', { monitor: 1 });
    await until(3_000, async () => (await text1('.spage .sel')) === monLine(1));
    fake = [d2, d3];
    h.screenChanged();
    check('UI-nt-missing-renumbered', await until(4_000, async () => (await text1('.spage .sel')) === 'Fake-1 · not connected') && (await text1('.spage .mons .mon.gone')) === 'Fake-1' && (await text1('.spage .stl.warn')).startsWith('Fake-1 is not connected'), await text1('.spage .sel'));
    fake = three;
    h.screenChanged();
    await until(4_000, async () => (await text1('.spage .sel')) === monLine(1));
    await call('toastpos.set', { monitor: 3 });
    await until(3_000, async () => (await text1('.spage .sel')) === monLine(3));

    // Identify: every box shows its number for three seconds, in the page only
    const t0 = Date.now();
    check('UI-nt-identify', await click(h, '.spage .opt.on .btn') && await until(2_000, async () => (await count('.spage .mons .mon.idf')) === 3)
      && (await q<string>(`[...document.querySelectorAll('.spage .mons .mon.idf')].map(e => e.dataset.n).join()`)) === '1,2,3' && (await text1('.spage .opt.on .stl.ice')) === 'Each number matches its screen in the layout above.');
    check('UI-nt-identify-ends', await until(5_000, async () => (await count('.spage .mons .mon.idf')) === 0) && Date.now() - t0 >= 2_500 && !(await exists('.spage .opt.on .stl.ice')), String(Date.now() - t0));

    // Corner
    check('UI-nt-corner', await click(h, '.spage .cpk .cn-tl') && await until(3_000, async () => h.host.os.settings.get().toastCorner === 'tl' && await exists('.spage .cn-tl.on'))
      && (await q<number>(`document.querySelectorAll('.spage .cpk b.on').length`)) === 1 && (await text1('.spage .cpk + div b')) === 'Top left' && !(await exists('.spage .cpk + div .tag'))
      && (await text1('.spage .cpk + div .sub')) === 'New notifications stack downwards from the top left.');
    // Test notification: one toast window at the first rectangle of the stack, the line under the button, the panel untouched
    await call('toastpos.set', { screen: 'main' });
    await until(3_000, async () => (await texts('.spage .opt.on b')).join() === 'By the EVE-Cyno window');
    await closeToasts();
    const unread2 = center.unread(), listed2 = JSON.stringify(center.list()), bell = await bellCount();
    check('UI-nt-test', await click(h, '.spage .hr .btn') && await until(8_000, () => toasts().filter(t => t.shown).length === 1) && await sleep(400).then(() => true), J(toasts().length));
    const sb = toasts()[0]?.win.getBounds();
    const want = sb ? stackRects(d1.workArea, 'tl', [sb.height])[0] : undefined;
    check('UI-nt-test-where', !!sb && !!want && close(sb.x, want.x) && close(sb.y, want.y) && toasts().length === 1, J([sb, want]));
    check('UI-nt-test-line', await until(3_000, async () => (await text1('.spage .stl.ice')) === 'Sample shown on 1 Fake-1, top left.') && center.unread() === unread2 && JSON.stringify(center.list()) === listed2 && (await bellCount()) === bell);
    const openHidden = toasts().length === 1 ? await toasts()[0].view.webContents.executeJavaScript(`[...document.querySelectorAll('.bd .btn')].map(b => b.hidden).join()`) as string : '';
    check('UI-nt-test-no-open', openHidden === 'true,true,false', openHidden);
    await closeToasts();
    check('UI-nt-sent-clears', await click(h, '.spage .cpk .cn-tr') && await until(3_000, async () => !(await exists('.spage .stl.ice')) && (await text1('.spage .hr .note2')) === 'Shows a sample where notifications will appear.'));
    // A choice the host refuses (os-settings.json cannot be written) keeps the old one and says so under its slab, until the next choice
    {
      const settings = h.host.os.settings as unknown as { set: (p: unknown) => void };
      const realSet = settings.set;
      settings.set = () => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }); };
      const REF = 'The notification position could not be saved. Try again.';
      const lineIn = (n: number) => q<string>(`document.querySelectorAll('.spage .g2c > .slab')[${n}]?.querySelector('.stl.warn')?.textContent.trim() ?? ''`);
      check('UI-nt-set-refused-corner', await click(h, '.spage .cpk .cn-bl') && await until(3_000, async () => (await lineIn(1)) === REF) && (await lineIn(0)) === '' && await exists('.spage .cn-tr.on') && !(await exists('.spage .cn-bl.on'))
        && h.host.os.settings.get().toastCorner === 'tr', `${await lineIn(0)}|${await lineIn(1)}`);
      check('UI-nt-set-refused-screen', await clickText('.spage .opt', 'Follow the game') && await until(3_000, async () => (await lineIn(0)) === REF) && (await lineIn(1)) === ''
        && (await texts('.spage .opt.on b')).join() === 'By the EVE-Cyno window' && h.host.os.settings.get().toastScreen === 'main', `${await lineIn(0)}|${await lineIn(1)}`);
      settings.set = realSet;
      check('UI-nt-set-refused-clears', await click(h, '.spage .cpk .cn-bl') && await until(3_000, async () => h.host.os.settings.get().toastCorner === 'bl' && await exists('.spage .cn-bl.on') && (await lineIn(0)) === '' && (await lineIn(1)) === ''));
    }

    // a plugin's toast follows the corner: 40 from the side and from the top, the next one 12 below
    h.toasts.setSnapshot(async () => clientOn2);
    await call('toastpos.set', { screen: 'game', corner: 'tr' });
    await closeToasts();
    const src = { kind: 'plugin' as const, pluginId: id, name: 'Intel', colorClass: 'c-intel' };
    center.post(src, { title: 'Plugin one' });
    await until(8_000, () => toasts().filter(t => t.shown).length === 1);
    center.post(src, { title: 'Plugin two' });
    await until(8_000, () => toasts().filter(t => t.shown).length === 2);
    await sleep(500);
    const pb = toasts().map(t => t.win.getBounds()).sort((a, b) => a.y - b.y);
    check('UI-nt-plugin-toast-offsets', pb.length === 2 && close(pb[1].x, d2.workArea.x + d2.workArea.width - 40 - 420) && close(pb[0].x, d2.workArea.x + d2.workArea.width - 40 - 420) && close(pb[0].y, d2.workArea.y + 40) && close(pb[1].y, pb[0].y + pb[0].height + 12), J(pb));
    await closeToasts();
    h.toasts.setSnapshot(async () => null);

    // Narrow
    await call('toastpos.set', { screen: 'game', corner: 'br' });
    check('UI-nt-narrow', await sizeTo(960, 'narrow') && await until(5_000, async () => (await text1('.stabs span.on')) === 'Notifications') && (await until(5_000, () => exists('.spage.n1 .g2c .opt')))
      && (await texts('.spage .slab h4')).join('|') === 'Notification position · screen|Notification position · corner' && !(await exists('.spage > p')), (await texts('.spage .slab h4')).join('|'));
    check('UI-nt-narrow-corner', await click(h, '.spage .cpk .cn-bl') && await until(3_000, () => Promise.resolve(h.host.os.settings.get().toastCorner === 'bl')) && await exists('.spage .cn-bl.on'));
    await sizeTo(1280, 'g3');
    check('UI-nt-cursor', await until(5_000, () => exists('.spage .g2c .opt')) && await (async () => { const r = await q<CursorReport>(cursorJs(['.snav .si', '.spage .opt', '.spage .btn'])); return cursorOk(r); })());

    await closeToasts();
    h.toasts.setSnapshot(async () => null);
    h.host.os.settings.set({ toastScreen: 'game', toastCorner: 'br', toastMonitor: null });
    fake = null;
    clearTimeout(timer);
    done(failed.length === 0, failed.join(', '));
  } catch (e) {
    clearTimeout(timer);
    console.log('FAIL UI-toastpos-run:', String((e as Error)?.stack ?? e).slice(0, 400));
    done(false, 'crashed');
  }
}
