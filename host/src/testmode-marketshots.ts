// --test=market-shots (opt-in, test builds only; scripts/market-shots.sh starts it, never a test.sh step): the Marketplace screenshot generator.
// It runs one plugin of plugins/ in the real host, built and shipped as its own folder, against FAKE data only (tools/fake-eve gamelogs, tools/fake-assets-esi, tools/fake-sso) and writes
// NN-<slug>.png plus shots.json (`[{file, caption, backdrop}]`) into EVECYNO_SHOTS_OUT. scripts/market-shots.sh encodes the PNGs to WebP and writes the manifest.
//   EVECYNO_SHOTS_PLUGIN   the plugin to shoot (abyss, miningledger, intel, miningoverlay; industry and thera reuse their screenshot walks inside scripts/market-shots.sh and never start this mode)
//   EVECYNO_SHOTS_OUT      the output folder (scripts/market-shots.sh sets it)
// `backdrop: true` marks an overlay window: its PNG is placed on a plain backdrop by the script and never on game imagery.
// Abyss: its own fake EVE (one pilot, "P01", control file EVECYNO_SHOTS_CONTROL) writes the game lines the room needs; the NPC names are the plugin's public game-data ones.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { BaseWindow, app } from 'electron';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import { allowAll, copyPlugin, done, mkTemp } from './testmodes';
import { ROOM1 } from './testmode-abyss';
import { AiSettingsStore } from './ai/settings';
import { VaultSecrets } from './ai/secrets';
import { DataApiBroker } from './ai/dataapi';
import { startFakeAi, toolReply } from './fakeai';
import { LogFeeder, line } from './testmode-gamelog-gen';

const J = JSON.stringify;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
// This test host has no appearance service, so `theme.get` answers with the design's dark theme (the plugin page reads its colours from it).
const THEME: ThemeInfo = {
  id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal', motion: 'full', radius: 2,
  colors: { window: '#080b11', background: '#0b0f17', surface: '#121a28', raised: '#1b2638', line: '#2a3a55', text: '#e8eef7', textMuted: '#8595b0', textDim: '#7e8da9', ok: '#6ed878', warn: '#ffb84d', bad: '#ff5b6a', own: '#7d8bff' },
  fonts: { display: 'sans-serif', body: 'sans-serif', mono: 'monospace' },
};

export interface Shot { file: string; caption: string; backdrop: boolean }

async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>, every = 100): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await ok()) return;
    if (Date.now() >= end) break;
    await sleep(every);
  }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

/** A PNG of a web contents; capturePage answers empty or fails while a surface is being created, so a few tries. */
async function grab(wc: () => Electron.WebContents, file: string, rect?: Electron.Rectangle): Promise<void> {
  let last: unknown = new Error('empty capture');
  for (let i = 0; i < 20; i++) {
    try { const img = rect === undefined ? await wc().capturePage() : await wc().capturePage(rect); if (!img.isEmpty()) { fs.writeFileSync(file, img.toPNG()); return; } } catch (e) { last = e; }
    await sleep(150);
  }
  throw new Error(`no picture for ${path.basename(file)}: ${String((last as Error)?.message ?? last)}`);
}


/** One plugin's window: a main page of the given width whose height follows its content (no scrollbar, no empty strip), the host in it. */
interface Stage { win: BaseWindow; host: PluginHost; id: string; width: number }
async function stage(cynod: Cynod, id: string, short: string, width: number, extra: Partial<ConstructorParameters<typeof PluginHost>[3]> = {}): Promise<Stage> {
  const src = path.resolve(__dirname, '..', '..', 'plugins', short, 'dist', id);
  if (!fs.existsSync(path.join(src, 'plugin.json'))) throw new Error(`plugin not built (node plugins/${short}/scripts/build.mjs)`);
  const win = new BaseWindow({ width, height: 700, title: `EVE-Cyno ${short} shots`, useContentSize: true });
  const host = new PluginHost(win, cynod, () => undefined, { prompter: allowAll(), ...extra });
  host.themeFor = () => THEME;
  host.grants.revoke(id);
  fs.rmSync(path.join(app.getPath('userData'), 'plugins', id), { recursive: true, force: true });
  if ((await host.open(copyPlugin(src, id), { x: 0, y: 0, width, height: 700 })) === null) throw new Error('the plugin did not load');
  await waitFor('the main page', 15_000, () => host.isReady(id));
  return { win, host, id, width };
}
const evalMain = async <T>(st: Stage, expr: string): Promise<T | null> => {
  try { return await st.host.evalIn(st.id, `(() => { try { return (${expr}); } catch (e) { return null; } })()`) as T | null; } catch { return null; }
};
/** Size the main page's view to its content: the lowest bottom edge of the page's elements, then the height of the window; true when the page then has no scrollbar. */
async function fitHeight(st: Stage, minH = 320, maxH = 2400): Promise<number> {
  const view = st.host.viewOf(st.id)!;
  let h = 1400;
  for (let i = 0; i < 4; i++) {
    st.win.setContentSize(st.width, h);
    view.setBounds({ x: 0, y: 0, width: st.width, height: h });
    await sleep(500);
    const need = await evalMain<number>(st, `Math.ceil(Math.max(...[...document.querySelectorAll('body *')].filter(e => { const s = getComputedStyle(e); return s.position !== 'fixed' && s.display !== 'none' && e.getBoundingClientRect().height > 0; }).map(e => e.getBoundingClientRect().bottom + scrollY)))`);
    if (need === null || !Number.isFinite(need)) break;
    const next = Math.min(maxH, Math.max(minH, need + 16));
    if (next === h) break;
    h = next;
  }
  st.win.setContentSize(st.width, h);
  view.setBounds({ x: 0, y: 0, width: st.width, height: h });
  await sleep(600);
  return h;
}
/** The main page cropped to one element (a JS expression that yields it) and its page margin: the whole page is laid out first (fitHeight), so no scrollbar and no element is cut. */
async function grabElement(st: Stage, file: string, elExpr: string, o: { pad?: number; padTop?: number; minH?: number; fromTop?: boolean } = {}): Promise<void> {
  const pad = o.pad ?? 12, minH = o.minH ?? 320;
  await fitHeight(st);
  const r = await evalMain<{ top: number; height: number }>(st, `(() => { const e = ${elExpr}; if (!e) return null; const b = e.getBoundingClientRect(); return { top: b.top + scrollY, height: b.height }; })()`);
  if (r === null) throw new Error(`no element for ${path.basename(file)}`);
  const total = st.win.getContentBounds().height;
  const y = o.fromTop === true ? 0 : Math.max(0, Math.floor(r.top - (o.padTop ?? pad))), h = Math.min(total - y, Math.max(minH, Math.ceil(r.top + r.height + pad - y)));
  await grab(() => st.host.viewOf(st.id)!.webContents, file, { x: 0, y, width: st.width, height: h });
}
const press = (st: Stage, sel: string, text?: string): Promise<boolean | null> =>
  evalMain<boolean>(st, `(() => { const b = [...document.querySelectorAll(${J(sel)})].find(x => ${text === undefined ? 'true' : `x.textContent.trim() === ${J(text)}`}); if (!b) return false; b.click(); return true; })()`);

async function abyssShots(cynod: Cynod, out: string): Promise<Shot[]> {
  const ID = 'dev.evecyno.abyss';
  const CONTROL = process.env.EVECYNO_SHOTS_CONTROL ?? '', PILOT = (process.env.EVECYNO_SHOTS_PILOTS ?? '').split(',').filter(Boolean)[0] ?? '';
  if (CONTROL === '' || PILOT === '') throw new Error('EVECYNO_SHOTS_CONTROL and EVECYNO_SHOTS_PILOTS name the fake EVE');
  const st = await stage(cynod, ID, 'abyss', 760);
  const host = st.host;
  const main = async <T>(expr: string): Promise<T | null> => { try { return await host.evalIn(ID, `(() => { try { return (${expr}); } catch (e) { return null; } })()`) as T | null; } catch { return null; } };
  const ovId = async (): Promise<number | null> => {
    const l = await host.evalIn(ID, `eveCyno.overlays.list().then(l => l.filter(o => o.type === 'hud').map(o => o.id), () => [])`) as number[];
    return l[0] ?? null;
  };
  await waitFor('one overlay', 20_000, async () => (await ovId()) !== null);
  const id = (await ovId())!;
  const ov = async <T>(expr: string): Promise<T | null> => { try { return await host.evalInOverlay(id, `(() => { try { return (${expr}); } catch (e) { return null; } })()`) as T | null; } catch { return null; } };
  const log = async (bodies: string[]): Promise<void> => {
    await waitFor('the control file free', 3000, () => !fs.existsSync(CONTROL));
    const into = 1000 - (Date.now() % 1000);
    if (Date.now() % 1000 > 80) await sleep(into + 10); // one log second for the whole batch
    fs.writeFileSync(`${CONTROL}.tmp`, bodies.map(b => `log ${PILOT} ${b}\n`).join(''));
    fs.renameSync(`${CONTROL}.tmp`, CONTROL);
  };
  const hit = (name: string, hp: number): string => `(combat) ${String(hp)} from ${name} - Hits`;
  const press = (group: string, label: string): Promise<boolean | null> =>
    main<boolean>(`(() => { const b = [...document.querySelectorAll('[data-t="${group}"] button')].find(x => x.textContent.trim() === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
  await waitFor('the no-run state', 20_000, async () => (await ov<string>(`document.querySelector('[data-t="empty"] b')?.textContent ?? null`)) === 'No Abyssal run yet');
  // Room 1 of the fixture's pattern (the plugin's own recorded run shape): five types, several volleys, so the kill order has something to order
  const lines: string[] = [];
  for (const [name, n] of [...ROOM1.every2s, ...ROOM1.every5s]) for (let i = 0; i < n; i++) lines.push(hit(name, 60 + 4 * i));
  await log(lines);
  await waitFor('rows in the overlay', 30_000, async () => ((await ov<number>(`document.querySelectorAll('[data-t="row"]').length`)) ?? 0) >= 3);
  if ((await press('tier', '4')) !== true) throw new Error('the Tier picker was not found');
  if ((await press('weather', 'Electrical')) !== true) throw new Error('the Weather picker was not found');
  await waitFor('tier and weather stored', 10_000, async () => (await main<string>(`document.querySelector('[data-t="tier"] [aria-pressed="true"]')?.textContent ?? null`)) === '4');
  await sleep(1500); // the overlay redraws with the pick
  const shots: Shot[] = [];
  const overlayPng = '01-room-list.png', settingsPng = '02-tier-weather.png';
  const overlayPage = (host as unknown as { overlayPages: Map<number, { view: { webContents: Electron.WebContents } }> }).overlayPages.get(id);
  if (overlayPage === undefined) throw new Error('no overlay page');
  await grab(() => overlayPage.view.webContents, path.join(out, overlayPng));
  shots.push({ file: overlayPng, caption: 'The overlay lists the NPCs of your Abyssal room with counts and kill order.', backdrop: true });
  await grabElement(st, path.join(out, settingsPng), `[...document.querySelectorAll('section.ab-sec')].find(x => x.querySelector('h3')?.textContent === 'Your run')`, { padTop: 0 }); // no margin above: 12 px up showed the border of the section above
  shots.push({ file: settingsPng, caption: 'Pick your tier and weather; the table shows what each weather does.', backdrop: false });
  return shots;
}

/** The fake EVE of the run: its control file and pilots (EVECYNO_SHOTS_CONTROL, EVECYNO_SHOTS_PILOTS), and a feeder that writes game lines for them. */
function fakeEve(): { feeder: LogFeeder; pilots: string[] } {
  const CONTROL = process.env.EVECYNO_SHOTS_CONTROL ?? '', pilots = (process.env.EVECYNO_SHOTS_PILOTS ?? '').split(',').filter(Boolean);
  if (CONTROL === '' || pilots.length < 3) throw new Error('EVECYNO_SHOTS_CONTROL and EVECYNO_SHOTS_PILOTS (three pilots) name the fake EVE');
  const sendControl = async (text: string): Promise<void> => {
    await waitFor('the control file free', 3000, () => !fs.existsSync(CONTROL));
    fs.writeFileSync(`${CONTROL}.tmp`, text);
    fs.renameSync(`${CONTROL}.tmp`, CONTROL);
  };
  return { feeder: new LogFeeder(sendControl, i => pilots[i]), pilots };
}

async function miningLedgerShots(cynod: Cynod, out: string): Promise<Shot[]> {
  const ID = 'dev.evecyno.miningledger';
  const VELDSPAR = 1230, PRICE = 12.5, TRITANIUM = 34, TRIT_PRICE = 5; // Veldspar reprocesses to Tritanium
  const tmp = mkTemp('evecyno-shots-ml-');
  const fake = await startFakeAi();
  const settings = new AiSettingsStore(path.join(tmp, 'ai', 'settings.json'));
  settings.setDataKeySet(true);
  const vault = { async call<T>(method: string, params?: unknown): Promise<T> {
    const p = params as { ns?: string; id?: string } | null;
    if (method === 'vault.secretGet' && p?.ns === 'producta' && p.id === 'default') return { value: 'pa-key-shots-fake' } as T;
    throw Object.assign(new Error('unscripted'), { code: 'unsupported' });
  } };
  const dataApi = new DataApiBroker({ base: fake.base, secrets: new VaultSecrets(vault), settings, log: () => undefined });
  for (let i = 0; i < 10; i++) {
    fake.script('POST', '/v1/tool/get_average_prices', toolReply('get_average_prices', '', {
      as_of: '2026-10-31', source: 'ESI /markets/prices', prices: [{ type_id: VELDSPAR, name: 'Veldspar', average_isk: PRICE }, { type_id: TRITANIUM, name: 'Tritanium', average_isk: TRIT_PRICE }], unresolved: [],
    }));
    fake.script('POST', '/v1/tool/get_market_price', toolReply('get_market_price', '', {
      type_id: VELDSPAR, region_id: 10000002, market: 'The Forge', hub: 'jita', best_sell_isk: PRICE, sell_orders: 40, best_buy_isk: PRICE, buy_orders: 30,
    }));
    // Script order, not by type: Veldspar then Tritanium (the order the plugin asks in).
    fake.script('POST', '/v1/tool/get_market_price', toolReply('get_market_price', '', {
      type_id: TRITANIUM, region_id: 10000002, market: 'The Forge', hub: 'jita', best_sell_isk: TRIT_PRICE, sell_orders: 40, best_buy_isk: TRIT_PRICE, buy_orders: 30,
    }));
  }
  const { feeder } = fakeEve();
  for (let i = 0; i < 2; i++) { for (let k = 0; k < 6; k++) feeder.put(i, line.mined(900 + 70 * k)); feeder.mining(i, 3000, { cycles: 60, extras: true }); }
  const st = await stage(cynod, ID, 'miningledger', 820, { dataApi });
  const state = () => evalMain<string>(st, `document.querySelector('[data-t="ml"] .ml-state')?.getAttribute('data-s') ?? null`);
  await waitFor('mining', 40_000, async () => (await state()) === 'mining', 200);
  await waitFor('ore units', 90_000, async () => {
    const t = await evalMain<string>(st, `document.querySelector('[data-t="totals"] .ml-total:nth-child(3) b')?.textContent ?? null`); // tiles: ISK, Reprocessed, Ore
    return t !== null && Number(t.replace(/\D/g, '')) >= 1500;
  }, 500);
  await waitFor('the rates', 150_000, async () => (await evalMain<string>(st, `document.querySelector('[data-t="ml"]')?.getAttribute('data-rate-mining') ?? ''`)) !== '', 500);
  await sleep(1500);
  const shots: Shot[] = [];
  const rows = `document.querySelector('ul.ml-rows')`;
  await grabElement(st, path.join(out, '01-session.png'), rows, { fromTop: true });
  shots.push({ file: '01-session.png', caption: 'Mining Ledger totals your session for each pilot and shows what the haul reprocesses into.', backdrop: false });
  if ((await press(st, '[data-t="row-toggle"]')) !== true) throw new Error('no row to open');
  await waitFor('the ore table', 10_000, async () => (await evalMain<boolean>(st, `document.querySelector('[data-t="ore-block"]') !== null`)) === true);
  await sleep(500);
  await grabElement(st, path.join(out, '02-ores.png'), rows, { fromTop: true });
  shots.push({ file: '02-ores.png', caption: 'Open a pilot to see each ore: units, volume, ISK and the products it reprocesses into.', backdrop: false });
  await feeder.stopAll();
  return shots;
}

async function miningOverlayShots(cynod: Cynod, out: string): Promise<Shot[]> {
  const ID = 'dev.evecyno.miningoverlay';
  const { feeder } = fakeEve();
  const st = await stage(cynod, ID, 'miningoverlay', 760);
  const ovList = async (): Promise<{ id: number; type: string }[]> => {
    const r = await st.host.evalIn(ID, `eveCyno.overlays.list().then(l => l, () => [])`);
    return Array.isArray(r) ? r as { id: number; type: string }[] : [];
  };
  await waitFor('one overlay', 20_000, async () => (await ovList()).some(o => o.type === 'list'));
  const id = (await ovList()).find(o => o.type === 'list')!.id;
  const ov = async <T>(expr: string): Promise<T | null> => { try { return await st.host.evalInOverlay(id, `(() => { try { return (${expr}); } catch (e) { return null; } })()`) as T | null; } catch { return null; } };
  // a hull for every pilot (a type id of the plugin's hull table), so that the rows show a hold share
  const hull = async (): Promise<number> => (await evalMain<number>(st, `(() => { let n = 0; for (const s of document.querySelectorAll('[data-t="hull-select"]')) { s.value = '17478'; s.dispatchEvent(new Event('change', { bubbles: true })); n++; } return n; })()`)) ?? 0;
  for (let i = 0; i < 3; i++) feeder.mining(i, 3000, { cycles: 60 });
  await waitFor('three rows mining', 90_000, async () => ((await ov<number>(`document.querySelectorAll('[data-t="row"][data-state="mining"]').length`)) ?? 0) >= 3, 200);
  await waitFor('three hull picks', 30_000, async () => (await hull()) >= 3);
  for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++) feeder.put(i, line.mined(9000 + 3000 * i + 500 * k));
  await waitFor('hold shares', 30_000, async () => ((await ov<number>(`[...document.querySelectorAll('[data-t="row"] [data-t="hold-text"] b')].filter(b => /^~\\d+%$/.test(b.textContent)).length`)) ?? 0) >= 3, 200);
  await sleep(2000);
  const shots: Shot[] = [];
  const page = (st.host as unknown as { overlayPages: Map<number, { view: { webContents: Electron.WebContents } }> }).overlayPages.get(id);
  if (page === undefined) throw new Error('no overlay page');
  await grab(() => page.view.webContents, path.join(out, '01-overlay.png'));
  shots.push({ file: '01-overlay.png', caption: 'The overlay shows one row per mining pilot: state, yield and how full the hold is.', backdrop: true });
  const sec = (h: string): string => `[...document.querySelectorAll('h1,h2,h3')].find(x => x.textContent.trim() === ${J(h)})?.parentElement`;
  await grabElement(st, path.join(out, '02-hulls.png'), sec('Hold per character'));
  shots.push({ file: '02-hulls.png', caption: 'Pick a hull for each pilot so that the overlay can estimate how full the hold is.', backdrop: false });
  await grabElement(st, path.join(out, '03-overlay-window.png'), sec('Overlay window'));
  shots.push({ file: '03-overlay-window.png', caption: 'Place the overlay in any screen corner, then set its size, opacity and density.', backdrop: false });
  await feeder.stopAll();
  return shots;
}

async function intelShots(cynod: Cynod, out: string): Promise<Shot[]> {
  const ID = 'dev.evecyno.intel', MAP = 'dev.evecyno.map';
  const fake = await startFakeAi();
  const dataApi = new DataApiBroker({ base: fake.base, secrets: {} as VaultSecrets, settings: { get: () => ({ dataKeySet: false }) } as unknown as AiSettingsStore, log: () => undefined });
  const win = new BaseWindow({ width: 1000, height: 700, title: 'EVE-Cyno Intel shots', useContentSize: true });
  const host = new PluginHost(win, cynod, () => undefined, { prompter: allowAll(), isBuiltIn: id => id === ID || id === MAP, dataApi, openLink: async () => undefined });
  host.themeFor = () => THEME;
  for (const id of [ID, MAP]) { host.grants.revoke(id); fs.rmSync(path.join(app.getPath('userData'), 'plugins', id), { recursive: true, force: true }); }
  const root = path.resolve(__dirname, '..', '..', 'plugins');
  for (const [short, id] of [['map', MAP], ['intel', ID]] as const) if (!fs.existsSync(path.join(root, short, 'dist', id, 'plugin.json'))) throw new Error(`plugin not built (node plugins/${short}/scripts/build.mjs)`);
  const bounds = { x: 0, y: 0, width: 1000, height: 700 };
  if ((await host.open(copyPlugin(path.join(root, 'map', 'dist', MAP), MAP), bounds)) === null) throw new Error('the map did not load');
  await waitFor('the map page', 15_000, () => host.isReady(MAP));
  if ((await host.open(copyPlugin(path.join(root, 'intel', 'dist', ID), ID), { ...bounds, x: bounds.width + 100 })) === null) throw new Error('intel did not load');
  await waitFor('the intel page', 15_000, () => host.isReady(ID));
  const js = <T>(code: string): Promise<T> => host.evalIn(ID, code) as Promise<T>;
  const mapJs = <T>(code: string): Promise<T> => host.evalIn(MAP, code) as Promise<T>;
  win.show();
  await mapJs(`document.querySelector('[data-t="canvas"]').setAttribute('data-probe', '1')`);
  await waitFor('the map to load', 20_000, () => mapJs<boolean>(`!document.querySelector('[data-t="tab-universe"]').disabled`));
  await mapJs(`document.querySelector('[data-t="tab-universe"]').click()`);
  await mapJs(`(() => { for (const b of document.querySelectorAll('[data-t="filter-kind"]')) if (b.getAttribute('aria-pressed') === 'true') b.click(); })()`);
  await waitFor('the feed', 15_000, () => js<boolean>(`document.querySelector('[data-t="feed"]') !== null`));
  const rings = async (): Promise<number> => Number(((await mapJs<string | null>(`document.querySelector('[data-t="canvas"]').getAttribute('data-frame')`)) ?? '0 0 0').split(' ')[2]);
  const count = (): Promise<number> => js<number>(`document.querySelectorAll('[data-t="feed-row"]').length`);
  const paste = (text: string): Promise<unknown> => js(`(() => { document.querySelector('[data-t="paste-text"]').value = ${J(text)}; document.querySelector('[data-t="paste"]').requestSubmit(); })()`);
  // reports without any pilot name: system, count, ships
  await paste('G95F-H +11 3 hurricane 2 sabre gate');
  await waitFor('one row', 5_000, async () => (await count()) === 1);
  await paste('00GD-D +4 2 vexor');
  await waitFor('two rows', 5_000, async () => (await count()) === 2);
  await paste('9-VO0Q +1 1 sabre');
  await waitFor('three rows', 5_000, async () => (await count()) === 3);
  try { await waitFor('rings on the map', 10_000, async () => (await rings()) >= 1); } catch (e) {
    throw new Error(`${(e as Error).message}; frame ${await mapJs<string | null>(`document.querySelector('[data-t="canvas"]')?.getAttribute('data-frame') ?? null`)}; band ${await js<string>(`document.querySelector('[data-t="band-map"]')?.getAttribute('data-state') ?? ''`)}; result ${await js<string>(`document.querySelector('[data-t="paste-result"]')?.textContent ?? ''`)}; mapbody ${(await mapJs<string>(`document.body.innerText.slice(0, 200)`)).replace(/\\s+/g, ' ')}`);
  }
  await sleep(1500);
  await sleep(1500);
  const shots: Shot[] = [];
  host.setViewVisible(ID, true);
  host.placeView(ID, { win, bounds: { x: 0, y: 0, width: 760, height: 380 } });
  await waitFor('the intel page to have a size', 5_000, () => js<boolean>('innerHeight > 0 && innerWidth > 0'));
  await sleep(800);
  await grab(() => host.viewOf(ID)!.webContents, path.join(out, '01-feed.png'));
  shots.push({ file: '01-feed.png', caption: 'Paste intel lines and the feed lists each report with its system, count and ships.', backdrop: false });
  host.placeView(ID, null);
  host.setViewVisible(ID, false);
  // zoom on the three rings (a wheel turn at the cluster)
  for (let i = 0; i < 6; i++) { host.inputIn(MAP, { type: 'mouseWheel', x: 272, y: 343, deltaX: 0, deltaY: 240 } as never); await sleep(250); }
  host.inputIn(MAP, { type: 'mouseMove', x: 700, y: 640 });
  await sleep(1200);
  await grab(() => host.viewOf(MAP)!.webContents, path.join(out, '02-map.png'));
  shots.push({ file: '02-map.png', caption: 'Every report is a ring on the map at its system, so you see where the threat is.', backdrop: false });
  return shots;
}

export async function runMarketShotsTest(cynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), 540_000);
  const which = process.env.EVECYNO_SHOTS_PLUGIN ?? '';
  const out = process.env.EVECYNO_SHOTS_OUT ?? '';
  if (out === '') return done(false, 'EVECYNO_SHOTS_OUT names no folder');
  try {
    fs.mkdirSync(out, { recursive: true });
    let shots: Shot[];
    if (which === 'abyss') shots = await abyssShots(cynod, out);
    else if (which === 'miningledger') shots = await miningLedgerShots(cynod, out);
    else if (which === 'intel') shots = await intelShots(cynod, out);
    else if (which === 'miningoverlay') shots = await miningOverlayShots(cynod, out);
    else return done(false, `plugin "${which}" has no scripted shots yet`);
    fs.writeFileSync(path.join(out, 'shots.json'), `${JSON.stringify(shots, null, 2)}\n`);
    console.log(`SHOTS ${which} ${shots.length}`);
    done(true);
  } catch (e) { done(false, String((e as Error)?.message ?? e)); }
}
