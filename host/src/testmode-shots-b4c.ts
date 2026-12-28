// The settings and Home part of --test=ui-shots: Settings > Hotkeys and thumbnails, Notifications, Privacy and Plugins, the plugin's settings form, Home with
// twelve plugins (and the rail's More menu), the tile reorder and the plugin icons. It runs last in the gallery, on the same product: it takes the gallery's
// fixture plugins away first and adds its own (temp copies of fixtures; no real plugin, no clipboard, no browser). The hotkey backend, the tray watcher and
// the display list are the test seams the gallery's `start` call passes in. Nothing here prints a name or an id.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { screen, type WebContents } from 'electron';
import { centerOf, click, mouse, page, until, FIXTURE, shotBaseTheme, shotRemoveCatppuccin } from './testmode-ui';
import type { ProductHandle } from './testmode-tray';
import type { ScreenDisplay } from './toastanchor';
import { OS_DEFAULTS } from './ossettings';
import { emptyGranted, type GrantRecord } from './grants';
import { MANY } from './testmode-home';
import type { Rect } from '@eve-cyno/plugin-api';

const onPrimary = <T extends { x: number; y: number }>(b: T): T => { const wa = screen.getPrimaryDisplay().workArea; return { ...b, x: wa.x + b.x, y: wa.y + b.y }; }; // spots on the primary display, not the empty corner of a multi-monitor desktop
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const FX = path.join(__dirname, '..', 'test', 'fixtures', 'plugins');
const MC_FIXTURE = 'dev.evecyno.test.multiclient';
const PRIV = path.join(FX, 'dev.evecyno.test.privacy');
const CLIP = path.join(FX, 'dev.evecyno.test.clipboard');
const SETTINGS = path.join(FX, 'dev.evecyno.test.settings');
const BADSCHEMA = path.join(FX, 'dev.evecyno.test.badschema');

export interface B4cShotCtx {
  h: ProductHandle;
  check: (name: string, ok: boolean, extra?: string) => void;
  /** The directory the `installedDir` seam points at (the uninstall guard accepts only plugins below it). */
  installedDir: string;
  /** The `displays` seam: null means the real displays. */
  setDisplays: (d: ScreenDisplay[] | null) => void;
  setSize: (w: number, hh: number) => Promise<boolean>;
  /** A shot of the main page named `<name>-<size>`; with an id, that plugin's snapshot fills the view slot. */
  mainShot: (name: string, id?: string) => Promise<void>;
  /** Copies a fixture under an id with a name, colour and icon, and registers it. */
  add: (id: string, o: { src?: string; name: string; color: string; icon: string; perms?: Record<string, unknown> }) => void;
  preGrant: (id: string) => Promise<void>;
  /** Shot-specific input and the page's current state. */
  wc: () => WebContents;
}

export async function b4cShots(c: B4cShotCtx): Promise<void> {
  const { h, check } = c;
  const host = h.host;
  const J = JSON.stringify;
  const q = <T>(js: string) => page<T>(h, js);
  const exists = (sel: string) => q<boolean>(`!!document.querySelector(${J(sel)})`);
  const count = (sel: string) => q<number>(`document.querySelectorAll(${J(sel)}).length`);
  const text1 = (sel: string) => q<string>(`document.querySelector(${J(sel)})?.textContent.trim() ?? ''`);
  const clickText = (sel: string, label: string) => q<boolean>(`(() => { const e = [...document.querySelectorAll(${J(sel)})].find(x => x.textContent.trim().startsWith(${J(label)})); if (!e) return false; e.click(); return true; })()`);
  const route = () => q<string | undefined>(`document.querySelector('.main')?.dataset.route`);
  const key = async (keyCode: string, modifiers: ('alt' | 'control')[] = []): Promise<void> => {
    c.wc().focus();
    c.wc().sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    c.wc().sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await sleep(200);
  };
  const scrollTo = (sel: string) => q<boolean>(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; e.scrollIntoView({ block: 'start' }); return true; })()`);
  const settingsPage = async (name: string): Promise<boolean> => {
    if (!(await route())?.startsWith('settings:')) await click(h, '.rail .ri.host[title="Settings"]');
    if (!(await until(5_000, () => exists(`.snav .si[data-page="${name}"], .stabs span[data-page="${name}"]`)))) return false;
    await click(h, `.snav .si[data-page="${name}"], .stabs span[data-page="${name}"]`);
    return until(5_000, async () => (await route()) === `settings:${name}`);
  };
  const home = async (): Promise<void> => { await click(h, '.rail .ri.host[title="Home"]'); await until(5_000, () => exists('.tiles')); };

  // ---- the gallery's plugins go; this part has its own ----------------------------------------------------------------------------------------
  for (const e of host.registry.list()) await host.registry.remove(e.id); // the gallery's plugins, the prompt shots' too
  host.os.settings.set({ ...OS_DEFAULTS, extraWindowClasses: [], hotkeyPath: 'x11' }); // the test profile outlives a run
  const run = Date.now().toString(36);
  const ids: string[] = [];
  const reg = (id: string) => { ids.push(id); return id; };

  // ---- Settings > Hotkeys and thumbnails ---------------------------------------------------------------------------------------------------------
  // Its own id: saved thumbnail spots live in the shared test profile under the plugin id, so the fixture's real id would meet the spots of the multiclient
  // and ui-hotkeys modes (and leave this run's for them).
  const MC = `dev.evecyno.test.shmc${run}`;
  c.add(MC, { src: path.join(FX, MC_FIXTURE), name: 'Multiclient test', color: '#b6d957', icon: 'grid' }); reg(MC);
  await c.preGrant(MC);
  await host.registry.activate(MC);
  await until(10_000, async () => host.isReady(MC));
  host.os.overlays.forgetSaved(MC); // before seeding: the profile outlives a run
  const bindings = await host.os.hotkeys.register(MC, () => undefined, [
    { id: 'alpha', chord: 'Control+Shift+F9', label: 'Cycle group Alpha' },
    { id: 'beta', chord: 'Control+Alt+F10', label: 'Cycle group Beta' },
    { id: 'gamma', chord: 'Control+Shift+F9', label: 'Cycle group Gamma' },
    { id: 'delta', chord: 'Control+F14', label: 'Cycle group Delta' },
    { id: 'eps', chord: 'Control+Shift', label: 'Cycle group Epsilon' },
  ]);
  for (const [key_, y] of [['k1', 40], ['k2', 290]] as const) {
    const bounds: Rect = onPrimary({ x: 1610, y, width: 412, height: 232 });
    const o = await host.os.overlays.create(MC, { type: 'thumb', key: key_, bounds });
    await host.os.overlays.setBounds(MC, [{ id: o.id, bounds }]);
  }
  host.os.overlays.closeAll(MC); // the spots are saved with the plugin's store
  // With EVE windows about (the gate) the plugin's own page saves spots of its own too, so only the two spots made here are required.
  check('SHOT-b4c-hotkeys-fixture', bindings.length === 5 && bindings[0].ok === true && ['k1', 'k2'].every(k => host.os.overlays.savedLayout(MC).some(e => e.key === k)), J(bindings));
  check('SHOT-b4c-hotkeys-size', await c.setSize(1280, 800));
  const hkOpen = await settingsPage('hotkeys') && await until(5_000, () => exists('.spage .slab .tog'));
  check('SHOT-b4c-hotkeys-open', hkOpen);
  if (hkOpen) {
    await c.mainShot('b4c-hotkeys-top');
    const states = await until(5_000, async () => (await count(`.spage .slab[data-plugin="${MC}"] .hr[data-state]`)) === 5) && await scrollTo(`.spage .slab[data-plugin="${MC}"]`);
    check('SHOT-b4c-hotkeys-states', states);
    if (states) await c.mainShot('b4c-hotkeys-states');
    check('SHOT-b4c-hotkeys-narrow-size', await c.setSize(960, 600));
    await scrollTo('.spage h1');
    await c.mainShot('b4c-hotkeys-narrow');
  }
  await c.setSize(1280, 800);
  host.os.overlays.forgetSaved(MC); // the spots live in the shared test profile: none is left for the next mode
  check('SHOT-b4c-hotkeys-spots-forgotten', host.os.overlays.savedLayout(MC).length === 0, JSON.stringify(host.os.overlays.savedLayout(MC)));

  // ---- Settings > Notifications: the default, a chosen monitor (three fake displays), narrow ------------------------------------------------------
  {
    const real = h.screen.displays().find(d => d.primary) ?? h.screen.displays()[0];
    const third = Math.floor(real.bounds.width / 3), bar = Math.min(40, Math.floor(real.bounds.height / 20));
    const disp = (n: number, x: number, w: number, primary: boolean): ScreenDisplay => ({ id: 900 + n, label: `Fake-${n}`, bounds: { x, y: real.bounds.y, width: w, height: real.bounds.height }, workArea: { x, y: real.bounds.y, width: w, height: real.bounds.height - bar }, scaleFactor: 1, primary });
    const three = [disp(1, real.bounds.x, third, true), disp(2, real.bounds.x + third, third, false), disp(3, real.bounds.x + 2 * third, real.bounds.width - 2 * third, false)];
    c.setDisplays(three);
    h.screenChanged();
    host.os.settings.set({ toastScreen: 'game', toastCorner: 'br', toastMonitor: null });
    const ntOpen = await settingsPage('notifications') && await until(5_000, () => exists('.spage .g2c .opt'));
    check('SHOT-b4c-notifications-open', ntOpen);
    if (ntOpen) {
      await c.mainShot('b4c-notifications-default');
      const picked = await clickText('.spage .opt', 'A chosen monitor') && await until(3_000, () => exists('.spage .sel'))
        && await click(h, '.spage .sel') && await until(2_000, () => exists('.spage .menu')) && await click(h, '.spage .menu .mi[data-n="2"]')
        && await until(3_000, async () => (await count('.spage .mons .mon')) === 3 && !(await exists('.spage .menu')));
      check('SHOT-b4c-notifications-monitor', picked);
      if (picked) {
        await c.mainShot('b4c-notifications-monitor');
        check('SHOT-b4c-notifications-narrow-size', await c.setSize(960, 600));
        await c.mainShot('b4c-notifications-narrow');
      }
    }
    await c.setSize(1280, 800);
    host.os.settings.set({ toastScreen: 'game', toastCorner: 'br', toastMonitor: null });
    c.setDisplays(null);
    h.screenChanged();
  }

  // ---- Settings > Privacy: controls, a revoke confirm, narrow -------------------------------------------------------------------------------------
  const ALPHA = reg(`dev.evecyno.test.shpa${run}`), BETA = reg(`dev.evecyno.test.shpb${run}`), CLIPID = reg(`dev.evecyno.test.shpc${run}`);
  c.add(ALPHA, { src: PRIV, name: 'Intel Relay', color: '#ff8c3d', icon: 'radar' });
  // The second copy is a denied update of the same manifest without the game-logs part (its record exists first): its Allow rows show.
  {
    const m = host.registry.manifestOf(ALPHA)!;
    const rec: GrantRecord = { pluginId: BETA, version: m.version, decidedAt: '2026-01-01T00:00:00Z', deniedVersion: m.version, background: true, granted: { ...emptyGranted(), characters: 'all', esi: m.permissions.esi ?? [], network: m.permissions.network ?? [] } };
    host.grants.set(rec);
  }
  c.add(BETA, { src: PRIV, name: 'Corp Ledger', color: '#7d8bff', icon: 'book' });
  c.add(CLIPID, { src: CLIP, name: 'Paste Helper', color: '#5fd0a8', icon: 'box' });
  await c.preGrant(ALPHA); await c.preGrant(CLIPID);
  await host.registry.activate(ALPHA); await host.registry.activate(CLIPID);
  host.prefs.setOrder([ALPHA, CLIPID, MC]);
  const pvOpen = await settingsPage('privacy') && await until(5_000, () => exists('.spage .slab[data-plugin]'));
  check('SHOT-b4c-privacy-open', pvOpen);
  if (pvOpen) {
    const revNet = `.spage .slab[data-plugin="${ALPHA}"] .pr2[data-kind="network"] .lnk.bad`;
    const row = await centerOf(h, `.spage .slab[data-plugin="${ALPHA}"] .pr2[data-kind="network"]`);
    if (row) await mouse.move(h, row.x, row.y);
    check('SHOT-b4c-privacy-reveal', !!row && await until(3_000, async () => (await q<string>(`getComputedStyle(document.querySelector(${J(revNet)})).opacity`)) === '1'));
    await c.mainShot('b4c-privacy-controls');
    const cfm = `.spage .slab[data-plugin="${ALPHA}"] .menu.cfm`;
    const confirm = await click(h, revNet) && await until(3_000, () => exists(cfm));
    check('SHOT-b4c-privacy-confirm', confirm);
    if (confirm) await c.mainShot('b4c-privacy-revoke-confirm');
    await click(h, `${cfm} .cfm-f .btn`);
    await until(3_000, async () => !(await exists(cfm)));
    await mouse.move(h, 2, 2);
    check('SHOT-b4c-privacy-narrow-size', await c.setSize(960, 600));
    await scrollTo('.spage h1');
    await c.mainShot('b4c-privacy-narrow');
    await c.setSize(1280, 800);
  }

  // ---- Settings > Plugins: the row actions, the uninstall confirm, narrow; and the plugin's settings form -------------------------------------------
  const install = (src: string, id: string, name: string, color: string): string => {
    const dir = path.join(c.installedDir, id);
    fs.cpSync(src, dir, { recursive: true });
    const f = path.join(dir, 'plugin.json');
    const m = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
    m.id = id; m.name = name; m.color = color; m.icon = 'spark';
    fs.writeFileSync(f, JSON.stringify(m, null, 2));
    return dir;
  };
  const PA = reg(`dev.evecyno.test.shia${run}`), PS = reg(`dev.evecyno.test.shis${run}`);
  const dirA = install(FIXTURE, PA, 'Route Alerts', '#e07ad0'), dirS = install(SETTINGS, PS, 'Scout Settings', '#bc98f9');
  check('SHOT-b4c-installed-add', host.registry.addPluginDir(dirA).ok === true && host.registry.addPluginDir(dirS).ok === true);
  await c.preGrant(PA); await c.preGrant(PS);
  await host.registry.activate(PA); await host.registry.activate(PS);
  await until(10_000, async () => host.isReady(PA) && host.isReady(PS));
  host.prefs.setOrder([PA, PS, ALPHA, CLIPID, MC]);
  const cell = (id: string, col: string) => `.spage .tbl > div[data-plugin="${id}"][data-col="${col}"]`;
  const pgOpen = await settingsPage('plugins') && await until(5_000, () => exists(`.spage .tbl > div[data-plugin="${PA}"]`));
  check('SHOT-b4c-plugins-open', pgOpen);
  if (pgOpen) {
    const menu = await click(h, `${cell(PA, 'act')} .ib[title="More"]`) && await until(5_000, () => exists('.menu .mi'));
    check('SHOT-b4c-plugins-actions', menu);
    if (menu) await c.mainShot('b4c-plugins-actions');
    await key('Escape');
    await until(3_000, async () => !(await exists('.menu')));
    const dlg = '.scrim .dlg';
    const confirm = await click(h, `${cell(PA, 'act')} .ib[title="Uninstall"]`) && await until(5_000, () => exists(dlg));
    check('SHOT-b4c-plugins-uninstall', confirm);
    if (confirm) await c.mainShot('b4c-plugins-uninstall-confirm');
    await click(h, `${dlg} .dlg-f .btn`);
    await until(3_000, async () => !(await exists(dlg)));
    check('SHOT-b4c-plugins-narrow-size', await c.setSize(960, 600));
    await c.mainShot('b4c-plugins-narrow');
    await c.setSize(1280, 800);

    // the form: pristine, two errors on top of an edit, narrow
    const fld = (i: number) => `.spage .slab .fld:nth-child(${i})`;
    const type = (sel: string, v: string) => q<boolean>(`(() => { const e = document.querySelector(${J(sel)}); e.value = ${J(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const formOpen = await click(h, `${cell(PS, 'act')} .btn[aria-label^="Settings of"]`) && await until(5_000, async () => (await route()) === `settings:plugins/${PS}`) && await until(5_000, () => exists('.spage .sph .pname'));
    check('SHOT-b4c-form-open', formOpen && (await count('.spage .fld')) >= 5);
    if (formOpen) {
      await c.mainShot('b4c-form');
      await click(h, `${fld(3)} .tog`);
      await type(`${fld(1)} input`, '');
      await type(`${fld(2)} input`, '14');
      const errs = await until(5_000, async () => (await count('.spage .fld.bad')) === 2);
      check('SHOT-b4c-form-error', errs);
      if (errs) {
        await c.mainShot('b4c-form-error');
        check('SHOT-b4c-form-narrow-size', await c.setSize(960, 600));
        await c.mainShot('b4c-form-narrow');
        await c.setSize(1280, 800);
      }
      await clickText('.spage .ffoot .btn', 'Revert');
      await until(3_000, async () => (await count('.spage .fld.ed')) === 0);
    }
    await click(h, '.spage .sph .btn');
    await until(5_000, async () => (await route()) === 'settings:plugins');
  }

  // ---- light mode (2026-10-22, Claude Design): Cyno, Latte and Mocha (the bundled Catppuccin package) ------------------------------------------------
  // A plugin whose settings schema cannot be drawn shows the striped slab (item 4) with its Report button reached by Tab (the --c-focus ring, item 1);
  // then the command palette over it (its scrim, item 3). The red accent's alert (item 2) is in the gallery's lm-home-*-red-alert-tile shots.
  {
    const CAT = 'dev.evecyno.theme.catppuccin';
    const PB = reg(`dev.evecyno.test.shib${run}`);
    const dirB = install(BADSCHEMA, PB, 'Broken Schema', '#cbb94c');
    const bAdded = host.registry.addPluginDir(dirB).ok === true;
    await c.preGrant(PB);
    await host.registry.activate(PB);
    check('SHOT-lm-undrawable-add', bAdded && await until(10_000, () => host.isReady(PB)));
    const added = !h.themes.list().some(p => p.id === CAT);
    if (added) await h.appearance.addBundled(CAT);
    for (const [t, tag] of [['cyno', 'cyno'], [`pkg:${CAT}/latte`, 'latte'], [`pkg:${CAT}/mocha`, 'mocha']] as const) {
      await h.appearance.set({ theme: t });
      const themed = await until(3_000, async () => (await q<string | null>(`document.documentElement.getAttribute('data-theme')`)) === t);
      await sleep(400);
      const open = themed && await settingsPage('plugins') && await until(5_000, () => exists(`${cell(PB, 'act')} .btn[aria-label^="Settings of"]`)) &&
        await click(h, `${cell(PB, 'act')} .btn[aria-label^="Settings of"]`) && await until(5_000, () => exists('.spage .hp.bad .hp-b .btn'));
      check(`SHOT-lm-undrawable-${tag}`, open);
      if (!open) continue;
      await q<boolean>(`(document.activeElement && document.activeElement.blur && document.activeElement.blur(), true)`);
      let ringed = false;
      for (let i = 0; i < 40 && !ringed; i++) {
        await key('Tab');
        ringed = await q<boolean>(`(() => { const e = document.activeElement; return !!e && e.matches('.spage .hp-b .btn[data-focus="report"]:focus-visible'); })()`);
      }
      check(`SHOT-lm-focus-${tag}`, ringed);
      await c.mainShot(`lm-undrawable-focus-${tag}`);
      await key('k', ['control']);
      const pal = await until(3_000, () => exists('.pal'));
      check(`SHOT-lm-palette-${tag}`, pal);
      if (pal) await c.mainShot(`lm-palette-${tag}`);
      await key('Escape');
      await until(3_000, async () => !(await exists('.pal')));
    }
    await shotBaseTheme(h);
    if (added) await shotRemoveCatppuccin(h);
    await settingsPage('plugins');
  }

  // ---- Home with twelve plugins: wide, narrow with the rail's More menu ------------------------------------------------------------------------------
  for (const e of host.registry.list()) await host.registry.remove(e.id);
  const many = MANY.map(f => ({ ...f, id: `dev.evecyno.test.sh12${f.id.split('home-')[1]}${run}` }));
  for (const f of many) c.add(f.id, { name: f.name, color: f.color, icon: f.icon ?? 'plugin' });
  for (const f of many) await c.preGrant(f.id);
  for (const f of many) await host.registry.activate(f.id);
  host.prefs.setOrder(many.map(f => f.id));
  await until(20_000, async () => many.every(f => host.isReady(f.id)));
  check('SHOT-b4c-home12-size', await c.setSize(1280, 800));
  await home();
  const tiles = await until(10_000, async () => (await count('.tile[data-id]')) === 12);
  check('SHOT-b4c-home12-tiles', tiles, String(await count('.tile[data-id]')));
  await c.mainShot('b4c-home12');
  check('SHOT-b4c-home12-narrow-size', await c.setSize(960, 600));
  await home();
  const more = await until(8_000, () => exists('.rail .ri[title$="more plugins"]')) && await click(h, '.rail .ri[title$="more plugins"]') && await until(5_000, () => exists('.win > .menu'));
  check('SHOT-b4c-home12-more', more);
  if (more) await c.mainShot('b4c-home12-more');
  await key('Escape');
  await until(3_000, async () => !(await exists('.win > .menu')));

  // ---- the tile reorder: a drag in progress, and the keyboard move -----------------------------------------------------------------------------------
  check('SHOT-b4c-reorder-size', await c.setSize(1280, 800));
  await home();
  await until(8_000, async () => (await count('.tile[data-id]')) === 12);
  const grip = (id: string) => centerOf(h, `.tile[data-id="${id}"] .tgrip`);
  {
    const g = await grip(many[1].id);
    const to = await q<{ x: number; y: number } | null>(`(() => { const r = document.querySelector('.tile[data-id="${many[4].id}"]')?.getBoundingClientRect(); return r ? { x: r.left + 6, y: r.top + r.height / 2 } : null; })()`);
    let dragging = false;
    if (g && to) {
      await mouse.move(h, g.x, g.y); await mouse.down(h, g.x, g.y); await mouse.glide(h, g.x, g.y, to.x, to.y);
      dragging = await until(3_000, async () => (await count('.tile.lifted')) === 1 && (await count('.tile.slot')) === 1);
    }
    check('SHOT-b4c-reorder-dragging', dragging);
    if (dragging) await c.mainShot('b4c-reorder-dragging');
    await key('Escape'); // puts the tile back
    if (to) await mouse.up(h, to.x, to.y);
    await until(3_000, async () => (await count('.tile.lifted')) === 0);
    await mouse.move(h, 2, 2);
  }
  {
    const focused = await q<boolean>(`(() => { const t = document.querySelector('.tile[data-id="${many[0].id}"]'); if (!t) return false; t.focus(); return document.activeElement === t; })()`);
    await key('Right', ['alt']);
    const moved = focused && await until(5_000, async () => /moved to 2 of 12/.test(await text1('.main > .mo-page > .stl')));
    check('SHOT-b4c-reorder-keyboard', moved, await text1('.main > .mo-page > .stl'));
    if (moved) await c.mainShot('b4c-reorder-keyboard');
    await key('Left', ['alt']);
    await q(`document.activeElement?.blur(); true`);
  }

  // ---- the plugin icons: a tile (and the rail) with an icon the host does not have, and the full view header ---------------------------------------------
  {
    const star = many[0].id; // `starmap` is not a host icon: the generic one shows on the tile, the rail and the header
    await home();
    await scrollTo(`.tile[data-id="${star}"]`);
    const tileOk = await until(3_000, () => exists(`.tile[data-id="${star}"] .ti use`));
    check('SHOT-b4c-icons-tile', tileOk);
    if (tileOk) await c.mainShot('b4c-icons-tile');
    await q(`document.querySelector('.tile[data-id="${star}"]').click(); true`);
    const header = await until(8_000, async () => host.isViewShown(star) && await exists('.fh .pd + svg use'));
    check('SHOT-b4c-icons-header', header);
    if (header) await c.mainShot('b4c-icons-header', star);
    await q(`document.querySelector('.fh .btn')?.click(); true`);
    await until(5_000, async () => !(await exists('.fh')));
    await until(5_000, async () => !(await exists('.pv > img')));
  }

  // ---- the profile outlives the run ----------------------------------------------------------------------------------------------------------------
  for (const f of many) await host.registry.remove(f.id);
  host.prefs.setOrder([]);
  host.os.settings.set({ ...OS_DEFAULTS, extraWindowClasses: [] });
  await home();
}
