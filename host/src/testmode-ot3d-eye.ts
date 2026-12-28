// --test=owner-eye-ot3d (test builds only; OPT-IN, never a test.sh step): the owner-eye screenshot walk of the two UIs changed after a round of hand testing.
//   Part d1: the SHIPPED Multi-client plugin (plugins/multiclient/dist, built without --dev), Settings, Statuses section: the Hold times rows.
//   Part d2: the SHIPPED Map plugin (plugins/map/dist), the route menu and its toasts with an offline character.
// Both run in the real PluginHost on a fresh temporary profile. Nothing here reads a real profile, token or network.
//   FAKED in d1: nothing (the real cynod; no EVE window exists, which the Statuses section does not need).
//   FAKED in d2: the three characters Alpha, Beta and Gamma Fixture are signed in through the fake SSO (tools/fake-sso) into the real vault; the cynod calls
//   `windows.snapshot` (Alpha and Beta have an EVE window, Gamma has none, so Gamma is offline; a lever flips Beta), `windows.watch`, `esi.get` of the location
//   (every pilot is in C-N4OD) and `esi.setWaypoint` (recorded, nothing sent) are answered by this file. The sends themselves run through the real host code
//   (gesture credit by a real mouse press, the scope check, the batch loop); the groups come from a real GroupsStore in a temporary folder.
// Every state is photographed in four variants: wide (1300x900) and narrow (700x800), dark and light; the compact density of the plugin pages is its own state.
//   Output: EVECYNO_OWNER_EYE_OUT (scripts/owner-eye.sh ot3d sets it): NN-STATE-<wide|narrow>-<dark|light>.png, facts-<part>.jsonl (measurements of every shot), log.txt.
//   Parts: EVECYNO_OT3D_PARTS=d1 or d2 (default d1; scripts/owner-eye.sh ot3d runs one process per part: two PluginHosts do not share a process).
//   Run it with: scripts/owner-eye.sh ot3d [out-dir]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BaseWindow } from 'electron';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import type { Cynod } from './cynod';
import { GroupsStore } from './groups';
import { PluginHost } from './plugins';
import { waitVaultUsable } from './vaultwait';
import { allowAll, copyPlugin, done } from './testmodes';
import { FX, fakeOrigin } from './testmode-fitmanager';
import { fakeControl } from './testmode-fitmanager-eye';

const MC = 'dev.evecyno.multiclient';
const MAP = 'dev.evecyno.map';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const J = JSON.stringify;
async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>, every = 50): Promise<void> {
  const end = Date.now() + ms;
  for (;;) { if (await ok()) return; if (Date.now() >= end) break; await sleep(every); }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

type Scheme = 'dark' | 'light';
type Density = 'normal' | 'compact';
const SIZES = [{ tag: 'wide', w: 1300, h: 900 }, { tag: 'narrow', w: 700, h: 800 }] as const;
const SCHEMES: Scheme[] = ['dark', 'light'];
const FONTS = { display: 'sans-serif', body: 'sans-serif', mono: 'monospace' };
const theme = (scheme: Scheme, density: Density, name: string): ThemeInfo => scheme === 'dark'
  ? { id: 'cyno', name, scheme, density, motion: 'full', radius: 2, fonts: FONTS,
      colors: { window: '#030507', background: '#06080c', surface: '#0b0f17', raised: '#121a28', line: '#2a3a55', text: '#e8eef7', textMuted: '#8595b0', textDim: '#7e8da9', ok: '#6ed878', warn: '#ffb84d', bad: '#ff5b6a', own: '#7d8bff' } }
  : { id: 'cyno', name, scheme, density, motion: 'full', radius: 6, fonts: FONTS,
      colors: { window: '#dce0e8', background: '#eff1f5', surface: '#e6e9ef', raised: '#ccd0da', line: '#acb0be', text: '#4c4f69', textMuted: '#5c5f77', textDim: '#6c6f85', ok: '#40a02b', warn: '#df8e1d', bad: '#d20f39', own: '#1e66f5' } };

export async function runOt3dEyeTest(cynod: Cynod) {
  const out = path.resolve(process.env.EVECYNO_OWNER_EYE_OUT || path.join(__dirname, '..', 'tmp', 'owner-eye-ot3d'));
  fs.mkdirSync(out, { recursive: true });
  const part = process.env.EVECYNO_OT3D_PARTS || 'd1';
  if (part !== 'd1' && part !== 'd2') return done(false, 'EVECYNO_OT3D_PARTS is d1 or d2');
  const base = part === 'd1' ? 0 : 100;
  for (const f of fs.readdirSync(out)) {
    const m = /^(\d+)-.*\.png$/.exec(f);
    if ((m && Number(m[1]) >= base && Number(m[1]) < base + 100) || f === `facts-${part}.jsonl` || f === `fail-${part}.png`) fs.rmSync(path.join(out, f));
  }
  const log = (s: string): void => { fs.appendFileSync(path.join(out, 'log.txt'), `[${part}] ${s}\n`); console.log('EYE ' + s); };
  setTimeout(() => { log('TIMEOUT'); done(false, 'timeout'); }, Number(process.env.EVECYNO_EYE_LIMIT_MS || 420_000));
  const ID = part === 'd1' ? MC : MAP;
  const src = path.resolve(__dirname, '..', '..', 'plugins', part === 'd1' ? 'multiclient' : 'map', 'dist', ID);
  if (!fs.existsSync(path.join(src, 'plugin.json'))) return done(false, `plugin not built (node plugins/${part === 'd1' ? 'multiclient' : 'map'}/scripts/build.mjs)`);
  if (fs.existsSync(path.join(src, 'engine', 'fake.js'))) return done(false, 'dist holds a development build: build without --dev');

  const tmpDir = fs.mkdtempSync(path.join(process.env.EVECYNO_TEST_USER_DATA || out, 'ot3d-'));
  // ---- d2 fakes: the windows and the ESI calls the Map reads; everything else reaches the real cynod -------------------------------------------------
  type SnapWin = { id: number; kind: 'client'; title: string; character: string; x: number; y: number; w: number; h: number; minimized: boolean };
  const lever = { betaOnline: true, waypoints: [] as { characterId: number; destinationId: number }[], system: 0 };
  const snapshot = (): { windows: SnapWin[]; active: number } => {
    const mk = (id: number, name: string): SnapWin => ({ id, kind: 'client', title: `EVE - ${name}`, character: name, x: 0, y: 0, w: 800, h: 600, minimized: false });
    return { windows: [mk(101, FX.alpha.name), ...(lever.betaOnline ? [mk(102, FX.beta.name)] : [])], active: 101 };
  };
  const snapHandlers: ((d: unknown) => void)[] = [];
  const reply = (status: number, body: unknown) => ({ status, body, pages: null, lastModified: Date.now(), etag: null, expiresAt: null, fromCache: false });
  const fakeCall = async (method: string, params?: unknown): Promise<unknown> => {
    if (method === 'windows.snapshot') return snapshot();
    if (method === 'windows.watch') return null;
    if (method === 'esi.get') {
      const p = params as { characterId: number; path: string };
      if (/\/location\/?$/.test(p.path)) return reply(200, { solar_system_id: lever.system });
    }
    if (method === 'esi.setWaypoint') {
      const p = params as { characterId: number; destinationId: number };
      lever.waypoints.push({ characterId: p.characterId, destinationId: p.destinationId });
      return null;
    }
    return cynod.call(method, params);
  };
  const useCynod = part === 'd2'
    ? new Proxy(cynod, {
      get(t, k) {
        if (k === 'call') return fakeCall;
        if (k === 'on') return (ev: string, fn: (d: unknown) => void) => ev === 'windows.snapshot' ? void snapHandlers.push(fn) : (t as unknown as { on(e: string, f: unknown): unknown }).on(ev, fn);
        const v = (t as unknown as Record<string | symbol, unknown>)[k];
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    })
    : cynod;
  const pushWindows = (): void => { for (const h of snapHandlers) h(snapshot()); };

  const win = new BaseWindow({ width: 1300, height: 900, title: 'EVE-Cyno owner-eye ot3d' });
  let groups: GroupsStore | undefined;
  if (part === 'd2') groups = new GroupsStore(path.join(tmpDir, 'groups.json'));
  const host = new PluginHost(win, useCynod, () => {}, { prompter: allowAll(), isBuiltIn: id => id === ID, ...(groups ? { groups } : {}) });
  let look = { scheme: 'dark' as Scheme, density: 'normal' as Density }, themeSeq = 0;
  host.themeFor = () => theme(look.scheme, look.density, `Cyno ${themeSeq}`);
  const js = <T>(code: string): Promise<T> => host.evalIn(ID, code) as Promise<T>;
  const facts: string[] = [];
  let seq = base;
  let wide = { w: 1300, h: 900 };

  async function setLook(scheme: Scheme, density: Density = 'normal'): Promise<void> {
    if (look.scheme === scheme && look.density === density) return;
    look = { scheme, density }; themeSeq++;
    host.broadcast('theme.changed', id => host.themeOf(id));
    await sleep(450);
  }
  async function setSize(w: number, h: number): Promise<void> {
    wide = { w, h };
    host.viewOf(ID)!.setBounds({ x: 0, y: 0, width: w, height: h });
    await sleep(500);
  }
  async function grab(file: string): Promise<void> {
    let last: unknown = new Error('no capture');
    for (let i = 0; i < 20; i++) {
      try { const img = await host.viewOf(ID)!.webContents.capturePage(); if (!img.isEmpty()) { fs.writeFileSync(path.join(out, file), img.toPNG()); return; } last = new Error('empty capture'); } catch (e) { last = e; }
      await sleep(100);
    }
    throw last;
  }
  const failures: string[] = [];
  /** Runs `reach` (the state) in all four variants (or the density's own): sets size and scheme first, reaches the state, photographs it, records facts. */
  async function state(slug: string, reach: () => Promise<void>, measure: () => Promise<unknown>, density: Density = 'normal', after: () => Promise<void> = async () => {}): Promise<void> {
    seq++;
    const nn = String(seq).padStart(2, '0');
    for (const s of SIZES) for (const sc of SCHEMES) {
      const tag = `${s.tag}-${sc}`;
      try {
        await setLook(sc, density);
        await setSize(s.w, s.h);
        await reach();
        await sleep(250);
        const file = `${nn}-${slug}-${tag}.png`;
        const f = await measure();
        await grab(file);
        facts.push(J({ slug, variant: tag, file, ...(f as object) }));
        log(`SHOT ${file}`);
        await after();
      } catch (e) {
        const msg = String((e as Error)?.message ?? e);
        failures.push(`${slug} ${tag}: ${msg}`);
        log(`FAIL ${slug} ${tag}: ${msg}`);
        try { await grab(`fail-${part}.png`); } catch { /* none */ }
      }
    }
    await setLook('dark', 'normal');
  }

  // ---- part d1: Multi-client, Statuses, Hold times --------------------------------------------------------------------------------------------------
  async function partD1(): Promise<void> {
    const mcReload = async (seed: string): Promise<void> => {
      // the settings stored first (a function of the default status settings), then the page again; an empty seed means the defaults
      await js(`(async () => { await eveCyno.storage.delete({ key: 'status-settings' }); if (${J(seed)} !== '') { const m = await import('./logic/statussettings.js'); const s = m.defaultStatusSettings(); (${seed || '() => {}'})(s); await eveCyno.storage.set({ key: 'status-settings', value: s }); } return true; })()`);
      await js(`location.reload()`);
      await sleep(700);
      await waitFor('the page ready', 30_000, () => host.isReady(MC));
      await waitFor('the settings view', 20_000, () => js<boolean>(`document.querySelector('[data-t="profile-bar"]') !== null`));
      await waitFor('the Statuses section', 10_000, () => js<boolean>(`document.querySelector('[data-t="sec-statuses"] [data-t="hold-row"]') !== null || document.querySelector('[data-t="statuses-nopermission"]') !== null`));
      if (await js<boolean>(`document.querySelector('[data-t="statuses-nopermission"]') !== null`)) throw new Error('the Statuses section says it lacks the Game events permission');
    };
    const scrollTo = (what: 'hold' | 'chips'): Promise<unknown> => js(`(() => { const h = [...document.querySelectorAll('h3.mc-sh')].find(x => x.textContent.trim() === ${J(what === 'hold' ? 'Hold times' : 'Chips on thumbnails')}); h.scrollIntoView({ block: 'start' }); return true; })()`);
    const measure = (): Promise<unknown> => js(`(() => {
      const rows = [...document.querySelectorAll('[data-t="hold-row"]')].map(r => { const i = r.querySelector('input'), lbl = r.querySelector('.mc-lbl'), b = r.getBoundingClientRect();
        return { chip: r.getAttribute('data-chip'), label: (r.querySelector('.mc-lbl') || r).textContent.trim().replace(/\\s+/g, ' ').slice(0, 140), value: i.value, disabled: i.disabled, invalid: i.getAttribute('aria-invalid'), title: r.getAttribute('title'),
          lblClipped: lbl ? lbl.scrollWidth > lbl.clientWidth + 1 : null, rowRight: Math.round(b.right), rowTop: Math.round(b.top), rowBottom: Math.round(b.bottom), inputRight: Math.round(i.getBoundingClientRect().right) }; });
      const line = [...document.querySelectorAll('[data-t="sec-statuses"] [data-t="status-res"]')].map(x => x.textContent.trim().replace(/\\s+/g, ' '));
      const note = document.querySelector('[data-t="hold-note"]');
      const de = document.documentElement;
      return { holdNote: note ? note.textContent.trim() : null, resLines: line, rows, hOverflow: de.scrollWidth > de.clientWidth + 1, innerWidth, density: document.documentElement.getAttribute('data-density') || document.body.getAttribute('data-density') };
    })()`);
    const types = (chip: string, v: string): Promise<unknown> => js(`(() => { const i = document.querySelector('[data-t="hold-${chip}"]'); i.focus(); i.value = ${J(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const holdAria = (chip: string): Promise<string | null> => js<string | null>(`document.querySelector('[data-t="hold-${chip}"]').getAttribute('aria-invalid')`);
    await host.open(copyPlugin(src, MC), { x: 0, y: 0, width: 1300, height: 900 }).then(id => { if (id === null) throw new Error('the Multi-client plugin did not load'); });
    await waitFor('the page ready', 30_000, () => host.isReady(MC));
    log('d1 plugin up');

    await state('holds-default', async () => { await mcReload(''); await scrollTo('hold'); }, measure);
    await state('holds-invalid-5', async () => {
      await mcReload(''); await scrollTo('hold'); await types('tackled', '5');
      await waitFor('aria-invalid on Tackled', 3000, async () => (await holdAria('tackled')) === 'true');
      await scrollTo('hold'); await js(`document.querySelector('[data-t="hold-tackled"]').focus()`);
    }, measure);
    await state('holds-show-statuses-off', async () => { await mcReload('s => { s.show = false; }'); await scrollTo('hold'); }, measure);
    await state('holds-chip-hidden', async () => { await mcReload('s => { s.chips.miningStalled = false; }'); await scrollTo('hold'); }, measure);
    // the toggle itself, through the page (the chip row of Mining stalled): the chips part of the section, then the holds
    await state('holds-chip-hidden-by-click', async () => {
      await mcReload('');
      await js(`(() => { const b = document.querySelector('[data-t="chip-row"][data-chip="miningStalled"] [data-t="chip-on"]'); b.click(); return true; })()`);
      await waitFor('the Mining stalled hold disabled', 5000, () => js<boolean>(`document.querySelector('[data-t="hold-miningStalled"]').disabled`));
      await scrollTo('chips');
    }, async () => ({ ...(await measure() as object), chipsScroll: true }));
    // the result of that toggle: the same click, then the Hold times rows with Mining stalled disabled in view
    await state('holds-chip-hidden-by-click-hold-row', async () => {
      await mcReload('');
      await js(`(() => { const b = document.querySelector('[data-t="chip-row"][data-chip="miningStalled"] [data-t="chip-on"]'); b.click(); return true; })()`);
      await waitFor('the Mining stalled hold disabled', 5000, () => js<boolean>(`document.querySelector('[data-t="hold-miningStalled"]').disabled`));
      await scrollTo('hold');
    }, measure);
    await state('holds-compact', async () => { await mcReload(''); await scrollTo('hold'); }, measure, 'compact');
    await state('holds-saved-reload', async () => {
      await mcReload('');
      await types('tackled', '45');
      await waitFor('45 stored', 5000, async () => (await js<{ holdS?: { tackled?: number } } | null>(`eveCyno.storage.get({ key: 'status-settings' })`))?.holdS?.tackled === 45);
      await js(`location.reload()`); await sleep(700);
      await waitFor('the page ready', 30_000, () => host.isReady(MC));
      await waitFor('the settings view', 20_000, () => js<boolean>(`document.querySelector('[data-t="hold-tackled"]') !== null`));
      await scrollTo('hold');
    }, measure);
  }

  // ---- part d2: Map route menu -----------------------------------------------------------------------------------------------------------------------
  async function partD2(): Promise<void> {
    // the fixture characters, signed in through the fake SSO into the real vault with the scopes the Map asks for
    fakeOrigin();
    const usable = await waitVaultUsable(m => cynod.call(m), Date.now, ms => sleep(ms), 20_000);
    if (!usable.ok) throw new Error(`the vault is not usable: ${usable.reason}`);
    for (const c of [FX.alpha, FX.beta, FX.gamma]) {
      await fakeControl({ next: c.id });
      const begun = await cynod.call<{ attemptId: string; authorizeUrl: string }>('vault.beginAdd', { scopes: ['esi-location.read_location.v1', 'esi-ui.write_waypoint.v1'] });
      const u = new URL(begun.authorizeUrl);
      const waiting = cynod.call<{ code?: string; character?: { id: number } }>('vault.wait', { attemptId: begun.attemptId });
      const a = await fetch(new URL(u.pathname + u.search, fakeOrigin()), { redirect: 'manual' });
      const loc = a.headers.get('location');
      if (a.status !== 302 || loc === null) throw new Error(`the fake authorize answered ${a.status}`);
      await (await fetch(new URL(loc))).text();
      const res = await waiting;
      if (res.code || res.character?.id !== c.id) throw new Error(`the sign-in of fixture ${c.id} failed`);
    }
    const g = groups!.create('Fixture crew');
    for (const c of [FX.alpha, FX.beta, FX.gamma]) groups!.moveMember(c.id, g.id);

    type Uni = { ids: ArrayLike<number>; x2: Float64Array; y2: Float64Array; byId: Map<number, number>; names: string[] };
    const esm = new Function('u', 'return import(u)') as (u: string) => Promise<{ decodePack(b: Uint8Array, v: string): Uni }>;
    const uni = (await esm(pathToFileURL(path.join(src, 'data', 'pack.js')).href)).decodePack(fs.readFileSync(path.resolve(__dirname, '..', 'data', 'sde.universe', 'universe.json')), 'eye');
    const idOf = (n: string): number => { const i = uni.names.indexOf(n); if (i < 0) throw new Error(`no system ${n}`); return uni.ids[i]; };
    const JITA = idOf('Jita');
    lever.system = idOf('C-N4OD');

    const attr = (hook: string, name: string): Promise<string | null> => js<string | null>(`document.querySelector('[data-t="${hook}"]').getAttribute('${name}')`);
    const count = (hook: string): Promise<number> => js<number>(`document.querySelectorAll('[data-t="${hook}"]').length`);
    const click = (hook: string): Promise<unknown> => js(`document.querySelector('[data-t="${hook}"]').click()`);
    const setValue = (hook: string, text: string): Promise<unknown> => js(`(() => { const i = document.querySelector('[data-t="${hook}"]'); i.value = ${J(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const screenOf = async (id: number): Promise<{ x: number; y: number }> => {
      const i = uni.byId.get(id)!;
      const cam = (await attr('canvas', 'data-camera'))!.split(' ').map(Number);
      const r = await js<{ left: number; top: number }>(`(() => { const r = document.querySelector('[data-t="canvas"]').getBoundingClientRect(); return { left: r.left, top: r.top }; })()`);
      return { x: Math.round(r.left + uni.x2[i] * cam[0] + cam[1]), y: Math.round(r.top - uni.y2[i] * cam[0] + cam[2]) };
    };
    const wc = (): Electron.WebContents => host.viewOf(MAP)!.webContents;
    const mods = (m: ('shift' | 'control')[]) => m;
    const press = (p: { x: number; y: number }, button: 'left' | 'right', m: ('shift' | 'control')[] = []): void => {
      if (!wc().isFocused()) wc().focus();
      host.inputIn(MAP, { type: 'mouseDown', x: p.x, y: p.y, button, clickCount: 1, modifiers: mods(m) });
      host.inputIn(MAP, { type: 'mouseUp', x: p.x, y: p.y, button, clickCount: 1, modifiers: mods(m) });
    };
    const move = (p: { x: number; y: number }): void => { if (!wc().isFocused()) wc().focus(); wc().sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y, globalX: p.x, globalY: p.y, movementX: 1, movementY: 1 }); };
    /** A real click on the centre of the first element matching `sel` (the host credits a real press as a user gesture; a script click earns none). */
    const realClick = async (sel: string): Promise<void> => {
      const at = await js<{ x: number; y: number } | null>(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }; })()`);
      if (at === null) throw new Error(`nothing to click at ${sel}`);
      move(at); await sleep(60); press(at, 'left');
    };
    const toastText = (): Promise<string | null> => js<string | null>(`(() => { const t = document.querySelector('[data-t="toast"]'); return t ? t.innerText.replace(/\\s+/g, ' ').trim() : null; })()`);

    await host.open(copyPlugin(src, MAP), { x: 0, y: 0, width: 1300, height: 900 }).then(id => { if (id === null) throw new Error('the map did not load'); });
    await waitFor('the map ready', 20_000, async () => { try { return (await attr('map', 'data-state')) === 'ready'; } catch { return false; } }, 100);
    log('d2 map up');

    const prep = async (): Promise<void> => {
      await waitFor('the map ready', 15_000, async () => (await attr('map', 'data-state')) === 'ready', 100);
      await click('tab-universe');
      await waitFor('the universe view', 4000, async () => (await attr('map', 'data-view')) === 'universe');
      if (!(await js<boolean>(`document.querySelector('[data-t="route-clear"]').hidden`))) await click('route-clear');
      if ((await count('toast')) > 0) await click('toast-close');
      for (const b of ['btn-route', 'btn-layers', 'btn-links', 'btn-chars']) if ((await attr(b, 'aria-pressed')) === 'true') await click(b);
      await setValue('route-from', 'C-N4OD');
      await js(`document.querySelector('[data-t="canvas"]').focus()`);
      wc().focus();
      await sleep(500);
      if ((await count('menu')) > 0) { wc().sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc().sendInputEvent({ type: 'keyUp', keyCode: 'Escape' }); await sleep(150); }
    };
    const openMenu = async (): Promise<void> => {
      await prep();
      press(await screenOf(JITA), 'right');
      await waitFor('the menu', 4000, async () => (await count('menu')) === 1, 50);
      await sleep(200);
    };
    const openSub = async (rowId: string, childSel: string): Promise<void> => {
      await realClick(`[data-t="menu-row"][data-id="${rowId}"]`);
      await waitFor('the submenu', 4000, async () => (await js<number>(`document.querySelectorAll(${J(childSel)}).length`)) > 0, 50);
      await sleep(250);
    };
    const closeMenu = async (): Promise<void> => { if ((await count('menu')) > 0) { wc().sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc().sendInputEvent({ type: 'keyUp', keyCode: 'Escape' }); await sleep(200); } };
    const closeToast = async (): Promise<void> => { if ((await count('toast')) > 0) { await click('toast-close'); await sleep(200); } };
    const follow = async (id: number): Promise<void> => {
      if ((await attr('btn-chars', 'aria-pressed')) !== 'true') await click('btn-chars');
      await waitFor('the character row', 5000, () => js<boolean>(`document.querySelector('li.map-char[data-id="${id}"] .map-char-main') !== null`));
      if ((await js<string | null>(`document.querySelector('li.map-char[data-id="${id}"]').getAttribute('data-follow')`)) !== '1') await js(`document.querySelector('li.map-char[data-id="${id}"] .map-char-main').click()`);
      await sleep(400);
      await click('btn-chars');
      await sleep(300);
    };
    const measureMenu = (): Promise<unknown> => js(`(() => {
      const m = document.querySelector('[data-t="menu"]'), de = document.documentElement;
      const rect = e => { const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)]; };
      const kids = [...document.querySelectorAll('[data-t="menu-child"]')].map(k => { const nm = k.querySelector('span[title]'); return { id: k.getAttribute('data-id'), name: nm ? nm.textContent : k.textContent.trim().slice(0, 40), disabled: k.getAttribute('aria-disabled') === 'true', why: (k.querySelector('.map-cm-why') || {}).textContent || null, off: k.querySelector('.map-pt') ? k.querySelector('.map-pt').getAttribute('data-state') : null, nameClipped: nm ? nm.scrollWidth > nm.clientWidth + 1 : null, detail: (k.querySelector('kbd') || {}).textContent || null, rect: rect(k) }; });
      const rows = [...document.querySelectorAll('[data-t="menu-row"]')].map(r => ({ id: r.getAttribute('data-id'), label: r.firstElementChild.textContent, disabled: r.getAttribute('aria-disabled') === 'true', why: (r.querySelector('.map-cm-why') || {}).textContent || null }));
      const menus = [...document.querySelectorAll('[data-t="menu"], .map-cm')].map(rect);
      return { rows, kids, menuRects: menus, view: [innerWidth, innerHeight], hOverflow: de.scrollWidth > de.clientWidth + 1, toast: (document.querySelector('[data-t="toast"]') || {}).innerText || null };
    })()`);
    const measureToast = async (): Promise<unknown> => ({ ...(await measureMenu() as object), toastText: await toastText(),
      toastBox: await js(`(() => { const t = document.querySelector('[data-t="toast"]'); if (!t) return null; const b = t.getBoundingClientRect(); const p = t.querySelector('p'); return { rect: [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)], kind: t.getAttribute('data-kind'), role: t.getAttribute('role'), acts: [...t.querySelectorAll('button[data-t^="toast-"]')].map(x => x.textContent.trim() + (x.getAttribute('aria-disabled') === 'true' ? ' (disabled)' : '')), textClipped: p ? p.scrollWidth > p.clientWidth + 1 : null }; })()`) });

    // 1: the character submenu, Gamma offline
    await state('char-submenu-offline', async () => { await openMenu(); await openSub('route.send.char', '[data-t="menu-child"]'); }, measureMenu, 'normal', closeMenu);
    // 2: Ctrl+click with the offline character followed
    await state('ctrl-click-offline-followed', async () => {
      await closeToast(); await prep(); await follow(FX.gamma.id); await prep();
      const p = await screenOf(JITA); move(p); await sleep(60); press(p, 'left', ['control']);
      await waitFor('the toast', 4000, async () => (await toastText()) !== null);
    }, measureToast, 'normal', closeToast);
    // 3: group send, Gamma left out
    const groupSend = async (): Promise<void> => {
      lever.waypoints.length = 0;
      await closeToast(); await openMenu(); await openSub('route.send.group', '[data-t="menu-child"][data-id^="group:"]');
      await realClick('[data-t="menu-child"][data-id^="group:"]');
      await waitFor('the sent toast', 6000, async () => /Left out/.test((await toastText()) ?? ''));
    };
    lever.betaOnline = true; pushWindows();
    await state('group-send-left-out', groupSend, async () => ({ ...(await measureToast() as object), waypointCalls: lever.waypoints.length }), 'normal', closeToast);
    // 4: partial Undo (Beta went offline after the send)
    await state('partial-undo', async () => {
      lever.betaOnline = true; pushWindows(); await sleep(300);
      await groupSend();
      lever.betaOnline = false; pushWindows(); await sleep(400);
      await realClick('[data-t="toast-undo"]');
      await waitFor('the undo toast', 6000, async () => /ndo|ndid|ndone|offline/i.test((await toastText()) ?? '') && !/Left out, offline: Gamma Fixture$/.test((await toastText()) ?? ''), 100);
      await sleep(300);
    }, measureToast, 'normal', async () => { await closeToast(); lever.betaOnline = true; pushWindows(); });

    // 5: no windows grant: the same menu with nothing disabled
    await host.stop(MAP);
    const dir = copyPlugin(src, MAP);
    const mf = path.join(dir, 'plugin.json');
    const man = JSON.parse(fs.readFileSync(mf, 'utf8'));
    delete man.permissions.windows;
    fs.writeFileSync(mf, JSON.stringify(man, null, 2));
    if ((await host.open(dir, { x: 0, y: 0, width: 1300, height: 900 })) === null) throw new Error('the copy without windows did not load');
    await waitFor('the map ready', 20_000, async () => { try { return (await attr('map', 'data-state')) === 'ready'; } catch { return false; } }, 100);
    await state('no-windows-grant', async () => { await openMenu(); await openSub('route.send.char', '[data-t="menu-child"]'); }, measureMenu, 'normal', closeMenu);
  }

  try {
    if (part === 'd1') await partD1(); else await partD2();
  } catch (e) { log(`CRASH ${String((e as Error)?.stack ?? e)}`); failures.push(`crash: ${String((e as Error)?.message ?? e)}`); }
  fs.writeFileSync(path.join(out, `facts-${part}.jsonl`), facts.join('\n') + '\n');
  log(`DONE ${seq - base} states, ${facts.length} shots, ${failures.length} failures`);
  done(failures.length === 0, failures.length ? failures.slice(0, 3).join(' | ') : undefined);
  void wide;
}
